// 只重放 tryAgents 内的一轮选择。选谁由此前的调用、额度与本次取值决定，绝不从下一条调用倒推。
// 阶段内的次数不是整个任务的剩余额度。T3 自身重试、返修、答复后重做和续办都不当作换家。
import { boundWait, independentReviewers } from '../scripts/paios-lib.mjs';

const people = ['codex','claude','antigravity'];
const stage = /^(impl(?:-q[1-3])?|review-\d+(?:-ev)?|fix-\d+|plan(?:-2|-r[01])?|prog-\d+)-(?:avail-|quota-wait-)?\d+(?:-quota)?$/;
const ms = Date.parse;
const stops = new Map([
  ['夜班已停班','halt'], ['夜班开关已关','halt'], ['已到当班截止时间','deadline'],
  ['等额度恢复已超过上限（6 小时或当班截止时间）','limit'],
]);

function roster(run, phase, previous) {
  const p = run.input, first = p.implementer ?? 'claude';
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
  if (!order.length || !Array.isArray(v?.avail) || !Number.isSafeInteger(v.waitMs) || v.waitMs<0 ||
      typeof v.stop !== 'string' || v.who !== (v.avail[0] ?? '') ||
      (run.input.until != null && !Number.isFinite(due))) return null;
  const left = order.filter(w=>!tried.has(w));
  if (v.avail.some((w,i)=>!left.includes(w) || (i && left.indexOf(w)<=left.indexOf(v.avail[i-1])))) return null;
  if (v.stop) {
    const cause = stops.get(v.stop);
    if (!cause || v.who || v.waitMs || (cause==='halt' && !run.input.night) ||
        (cause==='deadline' && !(due<=end)) ||
        (cause==='limit' && (!left.length || !boundWait(Infinity,end,due,waited).giveUp))) return null;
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

const past = (s,prev,end) => s && ms(prev.endedAt)<=ms(s.startedAt) &&
  (ms(prev.endedAt)!==ms(s.startedAt) || prev.ordinal<s.ordinal) &&
  ms(s.startedAt)<=ms(s.endedAt) && ms(s.endedAt)<=end;
const closed = r => Number.isFinite(r.ended) && !r.inProgress && ['completed','stopped','failed','cancelled'].includes(r.status);
const unknown = (step,cause='missing') => ({step,cause,expected:'unknown',actual:'unknown',agree:false});

function replay(run, r, phase, entries, previous, incidents, end) {
  const events = [];
  const ctx = {run,order:roster(run,phase,previous),tried:new Set(),used:0,waited:0};
  let prev = previous.at(-1) ?? {endedAt:run.startedAt,ordinal:-1}, failed;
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
      past(sel,prev,end) && predict(sel,ctx);
    const step = failed ?? phase+'-avail-'+n;
    if (!pick) { events.push(unknown(step)); return events; }
    if (pick.expected==='stop') { stop(step,pick.cause); return events; }
    const next = entries[i++];
    const wait = pick.expected==='wait';
    const name = phase+(wait?'-quota-wait-':'-')+n;
    const open = r.inProgress && next && !next.endedAt && ['running','waiting'].includes(next.status) &&
      ms(sel.endedAt)<=ms(next.startedAt) && ms(next.startedAt)<=end && i===entries.length && !r.after;
    const valid = next?.name===name && (open || past(next,sel,end));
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
    if (incident?.kind!=='failed' || incident.quota==null || q?.name!==name+'-quota' || !past(q,next,end)) {
      events.push(unknown(name)); return events;
    }
    if (!incident.quota) ctx.tried.add(next.who);
    prev = q;
    failed = name;
  }
  stop(failed ?? phase+'-quota-wait-23','limit');
  return events;
}

export function attemptsOf({run,steps}, report, at) {
  const r = {...report,status:run.status};
  const events = [], issues = new Map(r.incidents.map(s=>[s.step,s]));
  const modern = (r.kind==='task'?[1,2,3]:[5,6,7,8]).includes(run.version);
  const end = run.endedAt ? ms(run.endedAt) : at;
  const ordered = steps.toSorted((a,b)=>ms(a.startedAt)-ms(b.startedAt)||a.ordinal-b.ordinal);
  const calls = ordered.filter(s=>s.kind==='agent');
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
    for (const [phase,entries] of byStage) {
      if (!entries.some(s=>issues.has(s.name) || s.kind==='sleep' || s.result?.stop)) continue;
      // 不能跨过别的阶段、提问或真实调用，把更晚的同名步骤当作紧接着的恢复。
      const first = ordered.indexOf(entries[0]), last = ordered.indexOf(entries.at(-1));
      const segment = ordered.slice(first,last+1);
      if (segment.some(s=>!entries.includes(s) && !s.name.startsWith('relay-'))) {
        if (!entries.some(s=>issues.has(s.name))) events.push(unknown(entries[0].name));
        continue;
      }
      const before = ordered.slice(0,first).filter(s=>s.kind==='agent');
      const after = ordered.slice(last+1).some(s=>['agent','ask'].includes(s.kind) || s.name.endsWith('/start'));
      events.push(...replay(run,{...r,after},phase,entries,before,issues,end));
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
