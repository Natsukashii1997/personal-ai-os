// 只重放 tryAgents 内的一轮选择。选谁由此前的调用、额度与本次取值决定，绝不从下一条调用倒推。
// 阶段内的次数不是整个任务的剩余额度。T3 自身重试、返修、答复后重做和续办都不当作换家。
import { progressCheck } from './recovery-progress.mjs';
import { boundWait, independentReviewers, planProblems, validateSteps, applyPlanQuestions } from '../scripts/paios-lib.mjs';

const people = ['codex','claude','antigravity'];
const stage = /^(impl(?:-q[1-3])?|review-\d+(?:-ev)?|fix-\d+|plan(?:-2|-r[01])?|prog-\d+)-(?:avail-|quota-wait-)?\d+(?:-quota)?$/;
const ms = Date.parse;
const stops = new Map([
  ['夜班已停班','halt'], ['夜班开关已关','halt'], ['已到当班截止时间','deadline'],
  ['等额度恢复已超过上限（6 小时或当班截止时间）','limit'],
]);

function roster(run, phase, previous, picked) {
  const p = run.input, first = p.implementer ?? 'claude';
  if (picked) return []; // 按负责人设置派的（#160）不适用旧的候补顺序，留作待核对
  if (!people.includes(first)) return [];
  if (run.workflow === 'paios-task') return /^(plan|prog)/.test(phase) ? [...new Set([first,...people])] : [];
  if (phase.startsWith('impl')) return [...new Set([first, first === 'claude' ? 'antigravity' : 'claude', ...people])];
  const prior = p.resume?.touched ?? [];
  if (!Array.isArray(prior)) return [];
  const touched = [...new Set([...prior,...previous.filter(s=>/^(impl|fix)-/.test(s.name)).map(s=>s.who)])];
  if (!touched.length || touched.some(w=>!people.includes(w))) return [];
  const reviewers = independentReviewers(people,touched);
  if (phase.startsWith('review')) return reviewers;
  if (!phase.startsWith('fix')) return [];
  const reviewer = previous.findLast(s=>s.status==='completed' && /^review-\d+-\d+$/.test(s.name))?.who;
  if (!reviewers.includes(reviewer)) return [];
  return [...touched,...reviewers.filter(w=>w!==reviewer),reviewer];
}

// 此时尚未看下一步。冷却表不存历史全貌，只核本次可用集合、不重试普通失败者以及原有上限。
function predict(sel, ctx) {
  const v = sel.result, { order, tried, used, waited, run } = ctx;
  const start = ms(sel.startedAt), end = ms(sel.endedAt);
  const due = ms(run.input.until);
  // 2026-12-22 起步骤内也按 softUntil 收工。更早的记录带着它却不受限，只用来核对到点停下，不倒推旧派发有误。
  const soft = Number.isFinite(due) ? due : ms(run.input.softUntil);
  if (!order.length || !Array.isArray(v?.avail) || !Number.isSafeInteger(v.waitMs) || v.waitMs<0 ||
      typeof v.stop !== 'string' || v.who !== (v.avail[0] ?? '') ||
      (run.input.until != null && !Number.isFinite(due))) return null;
  const left = order.filter(w=>!tried.has(w));
  if (v.avail.some((w,i)=>!left.includes(w) || (i && left.indexOf(w)<=left.indexOf(v.avail[i-1])))) return null;
  if (v.stop) {
    const cause = stops.get(v.stop);
    if (!cause || v.who || v.waitMs || (cause==='halt' && !run.input.night) ||
        (cause==='deadline' && !(soft<=end)) ||
        (cause==='limit' && (!left.length || !boundWait(Infinity,end,soft,waited).giveUp))) return null;
    return { expected:'stop', cause };
  }
  if (due<=start) return null;
  if (v.who) {
    if (v.waitMs) return null;
    return used>=3 ? {expected:'stop',cause:'limit'} : {expected:'continue',who:v.who};
  }
  if (!v.waitMs) return !left.length ? {expected:'stop',cause:'spent'} : null;
  const cap = boundWait(Infinity,start,due,waited);
  if (!left.length || cap.giveUp || v.waitMs<15000 || v.waitMs>cap.ms) return null;
  return {expected:'wait',waitMs:v.waitMs};
}

// 同一运行内，时间和 SQLite 原始写入次序都须成立。0 仅用于运行起点。
export const follows = (s,prev) => Number.isSafeInteger(s?.ordinal) && Number.isSafeInteger(prev?.ordinal) &&
  prev.ordinal>=0 && prev.ordinal<s.ordinal && ms(prev.endedAt)<=ms(s.startedAt);
const past = (s,prev,end) => follows(s,prev) && ms(s.startedAt)<=ms(s.endedAt) && ms(s.endedAt)<=end;
const closed = r => Number.isFinite(r.ended) && !r.inProgress && ['completed','stopped','failed','cancelled'].includes(r.status);
const unknown = (step,cause='missing') => ({step,cause,expected:'unknown',actual:'unknown',agree:false});

const present = s => typeof s==='string' && !!s.trim();
const choice = a => a?.choice==='按推荐' || a?.choice==='换个做法' && present(a.reason);
const isAsk = s => s.kind==='ask' || s.name.startsWith('ask-');

// 回放只比较同一运行的串行步骤，不把不同运行的序号当作父子凭据。
// 取值和调用之间还可能夹着模式取值，确认和下一轮取值之间还有派发与等待。
export function serialSteps({run,steps},at,verified) {
  const end = run.endedAt ? Math.min(at,ms(run.endedAt)) : at;
  let prev = {endedAt:run.startedAt,ordinal:0};
  for (const s of steps) {
    const start = /^step-\d+\/start$/.test(s.name), mode = s.name.startsWith('relay-');
    if (!start && !mode && !isAsk(s) && !stage.test(s.name) && !/^(step|tgate|pr)-\d+$/.test(s.name)) continue;
    if ((mode || start) && (s.kind!=='step' || s.status!=='completed' || !s.endedAt)) return false;
    if (start && (!/^step-[1-9]\d*\/start$/.test(s.name) || !present(s.result))) return false;
    if (s.endedAt ? !past(s,prev,end) :
        run.endedAt || !['running','waiting'].includes(s.status) || !follows(s,prev) || !(ms(s.startedAt)<=end)) return false;
    verified?.add(s);
    prev = s;
  }
  return true;
}

// 先核对跨阶段的本人取舍，再看这轮第一次取值。不能用后来成功的调用证明当时已答复。
function entryAllowed(run,phase,gap,prev,entry,end) {
  const asks = gap.filter(isAsk);
  let last = prev;
  for (const s of asks) {
    if (!last || s.kind!=='ask' || s.status!=='completed' || !past(s,last,end)) return false;
    last = s;
  }
  if (asks.length && !past(entry,last,end)) return false;
  const p = run.input, task = run.workflow==='paios-task';
  const question = prev?.result?.question;
  const answered = prev?.kind==='agent' && prev.status==='completed' && !!prev.threadId &&
    ms(run.startedAt)<=ms(prev.startedAt) && ms(prev.startedAt)<=ms(prev.endedAt);
  if (!task) {
    const relay = run.version===8 && !p.resume && (p.handoff===true || p.handoffRoot);
    const needsAnswer = present(question) && !prev.result.blocked && (p.autoloop===false || relay);
    if (!phase.startsWith('impl-q')) return !asks.length && !needsAnswer;
    const q = Number(phase.at(-1))-1;
    const preceding = q ? 'impl-q'+q : 'impl';
    return [7,8].includes(run.version) && answered && needsAnswer && prev.name.match(stage)?.[1]===preceding &&
      asks.length===1 && asks[0].name==='ask-impl-'+q && choice(asks[0].result);
  }
  const plan = prev?.name.match(stage)?.[1];
  if (!phase.startsWith('plan-') && !(phase.startsWith('prog-') && plan?.startsWith('plan'))) return !asks.length;
  const qs = prev?.result?.questions;
  if (!answered || !Array.isArray(qs) || qs.some(q=>!q)) return false;
  // 首次拆解问答和拆法确认可分属两种模式。重拆后不重新取确认模式。
  let prior = prev;
  const mode = point => {
    if (run.version!==3 || p.handoff!==true) return p.autoloop!==false;
    const s = gap.find(x=>x.name==='relay-'+point), v = s?.result;
    if (s?.kind!=='step' || s.status!=='completed' || v?.root!==run.runId || v.taskId!==p.id ||
        v.point!==point || typeof v.host!=='boolean' || !past(s,prior,end) || !past(asks[0]??entry,s,end)) return null;
    prior = s;
    return v.host;
  };
  if (plan==='plan') {
    const host = mode('questions');
    if (host===null) return false;
    const count = host ? 0 : Math.min(qs.length,3);
    if (count) return phase==='plan-2' && asks.length===count &&
      asks.every((s,i)=>s.name==='ask-plan-'+i && choice(s.result));
    // 原工作流还允许自动纠正一次不合格的拆解，不能凭缺少提问反推是此路径。
    if (phase==='plan-2') return !asks.length && run.version>=2 && Array.isArray(prev.result.steps) &&
      planProblems(prev.result.steps,qs).length>0;
  } else if (phase==='plan-2') return false;
  const checked = validateSteps(prev.result.steps);
  if (!checked.ok || applyPlanQuestions(checked.steps,qs).whole) return false;
  const host = plan?.startsWith('plan-r') ? false : mode('confirm');
  if (host===null) return false;
  const again = phase.startsWith('plan-r');
  if (host || run.version!==3) return !again && !asks.length;
  const k = ['plan','plan-2'].includes(plan) ? 0 : plan==='plan-r0' ? 1 : plan==='plan-r1' ? 2 : -1;
  const a = asks[0]?.result;
  if (k<0 || asks.length!==1 || asks[0].name!=='ask-plan-ok-'+k) return false;
  if (again) return phase==='plan-r'+k && a?.choice==='再拆一次' && present(a.reason);
  return a?.choice==='按这个拆'; // 是否应派出、是否已交回，在进入进度员阶段前另核。
}

function replay(run, r, phase, entries, previous, incidents, end, verified, picked) {
  const events = [];
  const ctx = {run,order:roster(run,phase,previous,picked),tried:new Set(),used:0,waited:0};
  let prev = previous.at(-1) ?? {endedAt:run.startedAt,ordinal:0}, failed;
  let i = 0;
  const stop = (step,cause) => {
    // 可选的进度员或硬清单补证失败后还能继续别的阶段。其余停止不能和后续调用并存。
    const optional = phase.startsWith('prog-') || phase.endsWith('-ev');
    const agree = i===entries.length && closed(r) && (optional || !r.after) &&
      (cause!=='blocked' || r.state==='blocked' && step===r.lastCall);
    events.push({step,cause,used:ctx.used,expected:'stop',actual:agree?'stop':entries[i]?.kind==='agent'?'continue':'unknown',agree});
  };
  for (let n=0;n<24;n++) {
    const sel = entries[i++];
    const pick = sel?.name===phase+'-avail-'+n && sel.kind==='step' && sel.status==='completed' &&
      verified.has(sel) && past(sel,prev,end) && predict(sel,ctx);
    const step = failed ?? phase+'-avail-'+n;
    if (!pick) { events.push(unknown(step)); return events; }
    if (pick.expected==='stop') { stop(step,pick.cause); return events; }
    const next = entries[i++];
    const wait = pick.expected==='wait';
    const name = phase+(wait?'-quota-wait-':'-')+n;
    const open = r.inProgress && next && !next.endedAt && ['running','waiting'].includes(next.status) &&
      follows(next,sel) && ms(next.startedAt)<=end && i===entries.length && !r.after;
    const valid = next?.name===name && verified.has(next) && (open || past(next,sel,end));
    const agree = !!(valid && (wait
      ? next.kind==='sleep' && (open || next.status==='completed' && ms(next.endedAt)-ms(next.startedAt)>=pick.waitMs)
      : next.kind==='agent' && next.threadId && next.who===pick.who &&
        (open || ['completed','failed'].includes(next.status))));
    if (failed || wait || n>0 || !agree) {
      events.push({step,used:ctx.used,available:sel.result.avail,cause:wait?'cooldown':failed?'failed':'awaken',...pick,
        actual:agree?pick.expected:'unknown',observed:people.includes(next?.who)?next.who:null,agree});
    }
    if (!agree || open) return events;
    failed = null;
    prev = next;
    if (wait) { ctx.waited+=pick.waitMs; continue; }
    ctx.used++;
    const incident = incidents.get(next.name);
    if (next.status==='completed') {
      if (incident?.kind==='blocked') stop(name,'blocked');
      else if (incident || i!==entries.length) events.push(unknown(name));
      return events;
    }
    const q = entries[i++];
    // 复用 C1 对同名、版本、类型、顺序的核对。不能用返回原话补出额度命中。
    if (incident?.kind!=='failed' || incident.quota==null || q?.name!==name+'-quota' || !verified.has(q) || !past(q,next,end)) {
      events.push(unknown(name)); return events;
    }
    if (!incident.quota) ctx.tried.add(next.who);
    prev = q;
    failed = name;
  }
  stop(failed ?? phase+'-quota-wait-23','limit');
  return events;
}

export function attemptsOf({run,steps}, report, at, children=[]) {
  const r = {...report,status:run.status};
  const events = [], issues = new Map(r.incidents.map(s=>[s.step,s]));
  const modern = (r.kind==='task'?[1,2,3]:[5,6,7,8]).includes(run.version);
  const end = run.endedAt ? ms(run.endedAt) : at;
  const ordered = steps.toSorted((a,b)=>ms(a.startedAt)-ms(b.startedAt)||a.ordinal-b.ordinal);
  const calls = ordered.filter(s=>s.kind==='agent');
  const picked = !!run.input.roles || ordered.some(s=>s.name==='roles' && s.result?.roles);
  r.lastCall = calls.at(-1)?.name;
  // 第 2 版（b210008）只给实现失败一次固定候补，不读取新版可用集合。
  if (r.kind==='dev' && run.version===2 && issues.get('impl')?.kind==='failed') {
    const [call,next] = calls, [first,who] = roster(run,'impl',[]);
    if (call?.name==='impl' && first && call.who===first && run.key==='dev/'+run.input.id+'/') {
      const agree = !!(next?.name==='impl-fallback' && next.threadId && next.who===who &&
        ['completed','failed'].includes(next.status) && past(next,call,Math.min(end,at)));
      events.push({step:'impl',cause:'failed',used:1,expected:'continue',who,actual:agree?'continue':'unknown',agree});
    }
  }
  if (modern && ms(run.startedAt)<=end && end<=at && run.key===r.kind+'/'+run.input.id+'/') {
    const byStage = Map.groupBy(ordered.filter(s=>stage.test(s.name)),s=>s.name.match(stage)[1]);
    // 只用通过核对的前缀。坏记录之后不再认定吻合，之前已知的预期不能被实际结果覆盖。
    const verified = new Set();
    serialSteps({run,steps:ordered},at,verified);
    const progress = progressCheck({run,steps:ordered},children,verified);
    let allowed = true, cursor = 0;
    for (const [phase,entries] of byStage) {
      // 不能跨过别的阶段、提问或真实调用，把更晚的同名步骤当作紧接着的恢复。
      const first = ordered.indexOf(entries[0]), last = ordered.indexOf(entries.at(-1));
      const segment = ordered.slice(first,last+1);
      const before = ordered.slice(0,first).filter(s=>s.kind==='agent');
      const gap = ordered.slice(cursor,first);
      const prog = phase.startsWith('prog-');
      allowed &&= verified.has(entries[0]) && entryAllowed(run,phase,gap,before.at(-1),entries[0],end) &&
        !segment.some(isAsk) && (!prog || progress.enter(phase,gap,before.at(-1),entries));
      cursor = last+1;
      const reportable = entries.some(s=>issues.has(s.name) || s.kind==='sleep' || s.result?.stop);
      // 进度员首选直接成功也要核实，才能认定下一轮有推进计划的依据。
      if (!reportable && !prog) continue;
      if (!allowed || segment.some(s=>!entries.includes(s) && !s.name.startsWith('relay-'))) {
        if (prog) allowed = false;
        if (reportable && !entries.some(s=>issues.has(s.name))) events.push(unknown(entries[0].name));
        continue;
      }
      const after = ordered.slice(last+1).some(s=>['agent','ask'].includes(s.kind) || s.name.endsWith('/start'));
      const checked = replay(run,{...r,after},phase,entries,before,issues,end,verified,picked);
      if (reportable) events.push(...checked);
      if (prog && after && (!verified.has(entries.at(-1)) || !entries.at(-1).endedAt ||
          checked.some(e=>!e.agree))) allowed = false;
    }
    if (progress.pending.size && (!allowed || !progress.finish(ordered.slice(cursor)))) {
      for (const [i,event] of events.entries()) {
        if (progress.pending.has(event.step)) events[i]=unknown(event.step);
      }
    }
  }
  for (const incident of r.incidents) {
    if (events.some(e=>e.step===incident.step)) continue;
    // 旧版候补选择格式不同。只确认确已交回受阻且就此停下的末次调用。
    if (!modern && r.kind==='dev' && [1,2,3,4].includes(run.version) && incident.kind==='blocked' &&
        r.state==='blocked' && ordered.findLast(s=>s.kind==='agent')?.name===incident.step) {
      events.push({step:incident.step,cause:'blocked',expected:'stop',actual:'stop',agree:true});
    } else events.push(unknown(incident.step,modern?'missing':'legacy'));
  }
  if (r.state==='waiting') events.push({cause:'owner',expected:'wait',actual:'wait',agree:true});
  if (!events.length && ['deadline','halt','quotaStop'].includes(r.state))
    events.push({cause:r.state,expected:'stop',actual:'stop',agree:true});
  return events.map(e=>({...e,id:r.id,incident:issues.get(e.step)}));
}
