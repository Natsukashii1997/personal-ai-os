// 逐轮重放 taskBody。开工门编号是循环轮次 k，派发编号是计划步骤 n。
// 核对正常派发和解释救援后的子运行走同一条路径，不能只看后来的启动记录。
import { isDeepStrictEqual } from 'node:util';
import { childIssue } from './execution.mjs';
import { applyPlanQuestions, applyProgress, needProgress, needRescue, nextStep, stateSig,
  stepResult, validateSteps } from '../scripts/paios-lib.mjs';

const done = (s,name,kind='step') => s?.name===name && s.kind===kind && s.status==='completed';
const dispatch = s => /^(tgate-|relay-step-|step-|pr-)/.test(s.name);
const live = r => !r.endedAt && ['running','waiting'].includes(r.status);

export function progressCheck(tree,children,verified) {
  const {run} = tree, p = run.input;
  const relay = run.version===3 && p.handoff===true;
  const paired = new Set(), pending = new Set();
  let plan, adjusts=0, asked='', k=0;

  // 只有末件允许尚未交回。此时只证实它在本轮启动，不用它推断完成或批准再派。
  function inFlight(kid,n,start,wait) {
    const name='step-'+n, id=p.id+'-s'+n;
    return live(run) && live(kid) && kid.parentWait===name && start.result===kid.runId &&
      kid.input?.project===p.project && kid.input?.id===id && kid.key==='dev/'+id+'/' &&
      Date.parse(start.startedAt)<=Date.parse(kid.startedAt) && Date.parse(kid.startedAt)<=Date.parse(start.endedAt) &&
      (!wait || wait.name===name && wait.kind==='wait' && live(wait) && wait.result==null);
  }

  function invoke(n,gap,final) {
    const chain = gap.filter(dispatch);
    if (!chain.every(s=>verified.has(s))) return false;
    const name = 'step-'+n, gate = chain.shift();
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
    if (!done(start,name+'/start')) return false;
    const matches = children.filter(c=>c.run.parentWait===name || c.run.runId===start.result);
    const kid = matches[0]?.run;
    if (matches.length!==1 || paired.has(kid.runId) || kid.parentRunId!==run.runId ||
        kid.workflow!=='paios-dev' || kid.version!==({1:6,2:7,3:8})[run.version] ||
        kid.input?.autoloop!==host || (kid.input.handoffRoot??null)!==(relay?run.runId:null)) return false;
    if (final && live(kid)) return !chain.length && inFlight(kid,n,start,wait);
    if (!done(wait,name,'wait') || childIssue(tree,kid,n,gate,wait) ||
        !(Date.parse(kid.startedAt)<=Date.parse(kid.endedAt)) ||
        !['completed','stopped','failed','cancelled'].includes(kid.status) || wait.result?.outcome!==kid.status ||
        (kid.status==='completed' && !isDeepStrictEqual(wait.result.value,kid.result))) return false;
    const own = kid.status!=='completed' && run.version>=2 ? chain.shift() : null;
    if ((kid.status!=='completed' && run.version>=2 && !done(own,'pr-'+n)) || chain.length) return false;
    const updated = stepResult(plan,n,wait.result,own?.result?.pr,own?.result?.pending);
    plan = run.version===1 ? updated : nextStep(updated).steps;
    paired.add(kid.runId);
    return final || needProgress(plan,adjusts);
  }

  function enter(phase,gap,prev,entries) {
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
    if (!n) {
      if (run.version===1 || gap.some(dispatch) || !needRescue(plan,adjusts,asked)) return false;
      // 后面还有子运行时先暂存救援判断，直到同一轮回放能将它们全部解释清楚。
      if (paired.size!==children.length) for (const s of entries) pending.add(s.name);
    } else if (!invoke(n,gap,false)) return false;
    asked = stateSig(plan);
    k++;
    const answer = entries.find(s=>s.kind==='agent' && s.status==='completed');
    if (answer) {
      const pg = answer.result;
      // 缺失字段不能当作进度员明确选择了照旧执行。
      if (paired.size!==children.length && (typeof pg?.finished!=='boolean' || typeof pg.adjust!=='boolean' ||
          typeof pg.summary!=='string' || !Array.isArray(pg.steps) || !Array.isArray(pg.decisions))) return false;
      ({steps:plan,adjusts} = applyProgress(plan,pg,adjusts,n));
    }
    return true;
  }

  // 每有后续派发就必须经过上一轮的进度判断。所以最后一个进度阶段后至多余下一件。
  function finish(tail) {
    if (tail.some(s=>s.kind==='ask' || s.kind==='agent')) return false;
    if (paired.size===children.length) return !tail.some(s=>s.name.startsWith('step-'));
    if (k>=24 || children.length!==paired.size+1) return false;
    const n = nextStep(plan).next?.n;
    return !!n && invoke(n,tail,true);
  }
  return {enter,pending,finish};
}
