// 仅重放 taskBody 的进度员调用条件。串行时间和本人答复由 recovery-attempts 独立核对。
// 开工门编号是循环轮次 k，派发编号是计划步骤 n。重拆、跳过和救援时二者并不相等。
import { isDeepStrictEqual } from 'node:util';
import { childIssue } from './execution.mjs';
import { applyPlanQuestions, applyProgress, needProgress, needRescue, nextStep, stateSig,
  stepResult, validateSteps } from '../scripts/paios-lib.mjs';

const done = (s,name,kind='step') => s?.name===name && s.kind===kind && s.status==='completed';
const dispatch = s => /^(tgate-|relay-step-|step-|pr-)/.test(s.name);

// 每一轮候补取值前先还原这一轮的真实交回。无门、无派发、无等待仅允许原流程的救援。
export function progressCheck(tree,children,verified) {
  const {run} = tree, p = run.input;
  const relay = run.version===3 && p.handoff===true;
  const paired = new Set();
  const gateOk = (g,k) => done(g,'tgate-'+k) && g.result?.go===true && g.result.why==='';
  const belongs = kid => kid.workflow==='paios-dev' && kid.version===({1:6,2:7,3:8})[run.version] &&
    kid.parentRunId===run.runId && (kid.input?.handoffRoot??null)===(relay?run.runId:null);
  function modeFor(name,mode) {
    if (!relay) return p.autoloop!==false;
    const value = mode?.result;
    if (!done(mode,'relay-'+name) || value?.point!==name || value.root!==run.runId ||
        value.taskId!==p.id || typeof value.host!=='boolean') return null;
    return value.host;
  }
  // 同一份快照也有后续轮次。只有可独立定位到本轮结束之后的真实启动，才从本轮核对中排除。
  // 这里不把后续运行记为已配对，轮到它时仍要逐项核实计划、门、启动、等待和交回。
  function later(kid,last,next) {
    const name = kid.parentWait, n = /^step-([1-9]\d*)$/.exec(name)?.[1];
    if (!n || !belongs(kid) || !last.endedAt || children.some(c=>c.run!==kid && c.run.parentWait===name)) return false;
    const id = p.id+'-s'+n;
    const starts = tree.steps.filter(s=>s.name===name+'/start' || (s.name.endsWith('/start') && s.result===kid.runId));
    const [start] = starts;
    if (starts.length!==1 || start.name!==name+'/start' || start.result!==kid.runId || !verified.has(start)) return false;
    const prior = tree.steps.slice(0,tree.steps.indexOf(start)).filter(dispatch);
    const host = modeFor(name,relay ? prior.pop() : null);
    const gate = prior.pop(), round = Number(gate?.name.slice(6));
    if (host===null || kid.input?.autoloop!==host || !Number.isInteger(round) || round<k || round>=24 ||
        !gateOk(gate,round) || !verified.has(gate) || gate.ordinal<=last.ordinal) return false;
    // 调整后能开工的第一步必须在紧接的轮次发出。k 是轮次，不是步骤号。
    if ((round===k)!==(next.n===Number(n))) return false;
    return start.ordinal>last.ordinal && Date.parse(last.endedAt)<=Date.parse(start.startedAt) &&
      Date.parse(start.startedAt)<=Date.parse(kid.startedAt) && Date.parse(kid.startedAt)<=Date.parse(start.endedAt) &&
      kid.input?.project===p.project && kid.input?.id===id && kid.key==='dev/'+id+'/';
  }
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
      if (!gateOk(gate,k) ||
          gap.slice(gap.indexOf(gate)+1).some(s=>s.kind==='ask' || s.name==='relay-confirm')) return false;
      const host = modeFor(name,relay ? chain.shift() : null);
      if (host===null) return false;
      const start = chain.shift(), wait = chain.shift();
      if (!done(start,name+'/start') || !done(wait,name,'wait')) return false;
      const matches = children.filter(c=>c.run.parentWait===name || c.run.runId===start.result);
      const kid = matches[0]?.run;
      if (matches.length!==1 || !belongs(kid) ||
          kid.input?.autoloop!==host ||
          childIssue(tree,kid,n,gate,wait) || !(Date.parse(kid.startedAt)<=Date.parse(kid.endedAt)) ||
          !['completed','stopped','failed','cancelled'].includes(kid.status) || wait.result?.outcome!==kid.status ||
          (kid.status==='completed' && !isDeepStrictEqual(wait.result.value,kid.result))) return false;
      const own = kid.status!=='completed' && run.version>=2 ? chain.shift() : null;
      if ((kid.status!=='completed' && run.version>=2 && !done(own,'pr-'+n)) || chain.length) return false;
      const updated = stepResult(plan,n,wait.result,own?.result?.pr,own?.result?.pending);
      plan = run.version===1 ? updated : nextStep(updated).steps;
      if (!needProgress(plan,adjusts) || paired.has(kid.runId)) return false;
      paired.add(kid.runId);
    }
    asked = stateSig(plan);
    k++;
    // 返修和候补重试仍是一轮。已完成的调整只影响后续轮次。
    const answer = entries.find(s=>s.kind==='agent' && s.status==='completed');
    if (answer) ({steps:plan,adjusts} = applyProgress(plan,answer.result,adjusts,n));
    if (!n && paired.size!==children.length) {
      const next = nextStep(plan).next;
      const rest = children.filter(c=>!paired.has(c.run.runId));
      if (!next || !rest.some(c=>c.run.parentWait==='step-'+next.n) ||
          !rest.every(c=>later(c.run,entries.at(-1),next))) return false;
    }
    return true;
  };
}
