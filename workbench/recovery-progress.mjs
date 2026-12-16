// 仅重放 taskBody 的进度员调用条件。串行时间和本人答复由 recovery-attempts 独立核对。
// 开工门编号是循环轮次 k，派发编号是计划步骤 n。重拆、跳过和救援时二者并不相等。
import { isDeepStrictEqual } from 'node:util';
import { childIssue } from './execution.mjs';
import { applyPlanQuestions, applyProgress, needProgress, needRescue, nextStep, stateSig,
  stepResult, validateSteps } from '../scripts/paios-lib.mjs';

const done = (s,name,kind='step') => s?.name===name && s.kind===kind && s.status==='completed';
const dispatch = s => /^(tgate-|relay-step-|step-|pr-)/.test(s.name);

// 每一轮候补取值前先还原这一轮的真实交回。无门、无派发、无等待仅允许原流程的救援。
export function progressCheck(tree,children) {
  const {run} = tree, p = run.input;
  const relay = run.version===3 && p.handoff===true;
  let plan, adjusts=0, asked='', k=0;
  return (phase,gap,prev,entries) => {
    if (k>=24 || phase!=='prog-'+k) return false;
    if (!plan) {
      const first = validateSteps(prev?.result?.steps), qs = prev?.result?.questions;
      if (!first.ok || !Array.isArray(qs) || qs.some(q=>!q)) return false;
      const raw = first.steps.map(s=>({...s,status:'pending',prUrl:'',merged:'',reason:''}));
      const initial = applyPlanQuestions(raw,qs);
      if (initial.whole) return false;
      plan = initial.steps;
    }
    const nx = nextStep(plan), n = nx.next?.n ?? 0;
    plan = nx.steps;
    const chain = gap.filter(dispatch);
    if (!n) {
      if (run.version===1 || chain.length || !needRescue(plan,adjusts,asked)) return false;
    } else {
      const name = 'step-'+n;
      const gate = chain.shift();
      if (!done(gate,'tgate-'+k) || gate.result?.go!==true || gate.result.why!=='' ||
          gap.slice(gap.indexOf(gate)+1).some(s=>s.kind==='ask' || s.name==='relay-confirm')) return false;
      let host = p.autoloop!==false;
      if (relay) {
        const mode = chain.shift(), value = mode?.result;
        if (!done(mode,'relay-'+name) || value?.point!==name || value.root!==run.runId ||
            value.taskId!==p.id || typeof value.host!=='boolean') return false;
        host = value.host;
      }
      const start = chain.shift(), wait = chain.shift();
      if (!done(start,name+'/start') || !done(wait,name,'wait')) return false;
      const matches = children.filter(c=>c.run.parentWait===name || c.run.runId===start.result);
      const kid = matches[0]?.run;
      if (matches.length!==1 || kid.workflow!=='paios-dev' || kid.version!==({1:6,2:7,3:8})[run.version] ||
          kid.input?.autoloop!==host || (kid.input.handoffRoot??null)!==(relay?run.runId:null) ||
          childIssue(tree,kid,n,gate,wait) || !(Date.parse(kid.startedAt)<=Date.parse(kid.endedAt)) ||
          !['completed','stopped','failed','cancelled'].includes(kid.status) || wait.result?.outcome!==kid.status ||
          (kid.status==='completed' && !isDeepStrictEqual(wait.result.value,kid.result))) return false;
      const own = kid.status!=='completed' && run.version>=2 ? chain.shift() : null;
      if ((kid.status!=='completed' && run.version>=2 && !done(own,'pr-'+n)) || chain.length) return false;
      const updated = stepResult(plan,n,wait.result,own?.result?.pr,own?.result?.pending);
      plan = run.version===1 ? updated : nextStep(updated).steps;
      if (!needProgress(plan,adjusts)) return false;
    }
    asked = stateSig(plan);
    k++;
    // 返修和候补重试仍是一轮。已完成的调整只影响后续轮次。
    const answer = entries.find(s=>s.kind==='agent' && s.status==='completed');
    if (answer) ({steps:plan,adjusts} = applyProgress(plan,answer.result,adjusts,n));
    return true;
  };
}
