// 同一个 A2 快照既给候选归因，也给试验分组。范围只用派出时可见的条件。
// 是否失败、发生续办、换家或交接都不决定能否进入分母。
import { mainDecision } from '../scripts/paios-lib.mjs';
import { hash } from './journal.mjs';
import { originalRequest, receipt } from './goal-evidence.mjs';
import { originalTask, FOOTER, labelOf } from './public/standard-plan.js';
import { checkedMainCommit, mainCheck, mainState } from './execution.mjs';

const unique = xs => [...new Set(xs)].sort();
const supported = ['claude','codex','antigravity'];
const time = t => typeof t === 'string' ? Date.parse(t) : NaN;
const digest = x => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);

// 版本号只用于找到原目录项。派出当时已选用、试跑核准、实际首选和附加要求还要吻合。
function versionAt(flow, task, p, engine, start, source) {
  const tag = labelOf(p.id);
  const version = tag ? flow?.versions.find(v => tag === '第 ' + v.number + ' 版') : flow?.versions[0];
  if (!version || task == null) return null;
  const selected = flow.selections.filter(e=>e.at <= start).at(-1);
  if (!tag) {
    if (!p.handoff) return 'legacy';
    if (selected && selected.key!=='builtin') return null;
    return 'builtin';
  }
  const append = version.acceptance ? FOOTER + version.acceptance : '';
  if (source !== 'receipt' || p.handoff !== true || !digest(version.key) || !version.verified ||
      !(time(version.verified.at) <= selected?.at) || selected.key !== version.key ||
      engine !== version.engine || version.implementer !== p.implementer ||
      task !== originalTask({id:p.id,task}) + append) return null;
  return version.key;
}

// 未开工回执只有脱敏范围。保留相同项目和原文下的派出偏离，不把异项目或异正文算进来。
function hasPending(p, kind, task, pending) {
  if (task == null || !pending.length) return false;
  const project = hash(p.project);
  const candidates = pending.filter(r => r.project === project);
  return candidates.length > 0 && supported.some(implementer => {
    const input = {...p, task, implementer};
    const direct = receipt(input,kind,'start').scope;
    const queue = receipt(input,kind,null).scope;
    return candidates.some(r => r.scope === direct || r.scope === queue);
  });
}

// 同一个派出范围用于历史对照和派单前匹配，正文只进入摘要。
export function scopeKey(match, engine, p, queued, extra, limits, acceptance) {
  return hash([match, engine, p.merge, p.autoloop, p.handoff ?? false, p.fixes,
    !!p.night, !!queued, extra, limits, acceptance]);
}

export function attributes(view, snapshot, report, catalog, only) {
  const nodes = new Map(snapshot.nodes.map(n=>[n.run.runId,n]));
  const nights = new Map(snapshot.nights.map(n=>[n.runId,n]));
  const rows = new Map(view.rows.map(r=>[r.id,r]));
  const units = new Map(view.units.map(u=>[u.id,u]));
  const revisions = Map.groupBy(view.history.flatMap(h=>h.before.concat(h.after)
    .map(g=>({id:g.id, request:h.request}))),x=>x.id);
  const signals = Map.groupBy(report.exceptions,x=>x.goal);
  const facts = [];
  for (const g of view.goals) {
    if (only && !only.has(g.id)) continue;
    const members = g.members.map(id=>units.get(id)).filter(Boolean);
    if (!members.length) continue;
    const runs = unique(members.flatMap(u=>u.runs)).map(k=>rows.get(k));
    const steps = runs.flatMap(r=>nodes.get(r.id).steps);
    const roots = members.map(u=>nodes.get(u.root).run).sort((a,b)=>time(a.startedAt)-time(b.startedAt));
    const root = roots[0], p = root.input, kind = rows.get(root.runId).kind, start = time(root.startedAt);
    const {task,queued} = originalRequest(root,kind,nights.get(root.parentRunId));
    const version = versionAt(catalog[kind],task,p,root.version,start,members[0].source);
    // 正文相同是保守的规模与风险代理。缺少更细的预分组时不从标题猜测任务类型。
    const text = task == null ? null : originalTask({id:p.id,task});
    const match = hash([members[0].project,kind,text]);
    const limits = [p.until, p.handoffUntil, p.softUntil].map(t=>t ? time(t)-start : null);
    const scope = scopeKey(match,root.version,p,queued,task == null ? null : p.task.slice(task.length),
      limits,task?.slice(text?.length));
    const dev = runs.filter(r=>r.kind==='dev' && r.source !== 'resume');
    const actors = unique(dev.flatMap(r=>{
      const impl = nodes.get(r.id).steps.filter(s=>s.kind==='agent' && /^impl-\d/.test(s.name));
      return impl.some(s=>s.status==='completed' && s.threadId && s.result && !s.result.blocked)
        ? impl.map(s=>s.who || 'unknown') : ['unknown'];
    }));
    const child = kind === 'task' ? unique(dev.map(r=>r.version)).join('+') || null : 'none';
    const flags = signals.get(g.id) ?? [];
    const first = dev.flatMap(r=>nodes.get(r.id).steps.filter(s=>s.kind==='agent' &&
      /^impl-/.test(s.name) && s.threadId && s.status==='completed' && s.result && !s.result.blocked));
    const executedAt = first.length ? Math.min(...first.map(s=>time(s.startedAt))) : null;
    // B1 留下的是历史线索，没有逐项销项凭据。其他件少报一条不能替这条解除风险。
    const critical = flags.some(e=>e.permission || e.levels?.some(level=>level==='P0' || level==='P1') ||
      e.reason==='本人退回') ||
      steps.some(s=>s.name==='revert-confirm' || /^main-check-/.test(s.name) && mainState(s)==='failing');
    const valid = (!actors.length || Number.isFinite(executedAt)) && !g.paused && !g.withdrawn && members.length === 1 && members.length === g.members.length &&
      !!version && typeof p.autoloop==='boolean' && (kind!=='dev'||typeof p.merge==='boolean') &&
      !members.some(u=>u.quality==='follow-up') && supported.includes(p.implementer) && limits.every(t=>t==null || t>=0) &&
      runs.every(r=>r.bucket!=='shared' && r.version>=1 && (r.source!=='resume' ||
        r.version === dev[0]?.version)) && actors.every(x=>supported.includes(x));
    const end = runs.every(r=>Number.isFinite(time(r.endedAt))) ? Math.max(...runs.map(r=>time(r.endedAt))) : null;
    const stamp = hash([g.stamp,g.paused,g.withdrawn,revisions.get(g.id),version,flags]);
    const factsFor = { id:g.id, root:root.runId, start, end, stamp, kind, match, scope, version,
      pending:hasPending(p,kind,task,view.pending),
      engine:root.version, child, provider:p.implementer, actors, executedAt, trial:members.some(u=>u.mode==='trial'),
      state:g.engineering, valid, cost:g.cost, handoffs:members.flatMap(u=>u.changes).length,
      answers:members.reduce((n,u)=>n+u.answers,0), problems:flags.length, critical,
      unknown:steps.filter(s=>/^main-check-\d+$/.test(s.name) && mainState(s)==='unknown').length,
      resume:runs.filter(r=>r.source==='resume').reduce((n,r)=>n+r.cost.agents,0) };
    facts.push(factsFor);
  }
  return { facts, nodes, rows };
}

// 手动核对的原件来自本机独立留存的 GitHub Actions 回读。服务不联网、不收客户端给出的耗时或分数。
export function timingSource(fact, data) {
  if (!fact || !fact.valid || fact.state!=='done' || fact.kind!=='dev' || fact.resume) return null;
  const {steps} = data.nodes.get(fact.root);
  const pr = data.rows.get(fact.root).url;
  const repo = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/[1-9]\d*$/.exec(pr)?.[1];
  const final = steps.find(s=>s.name==='merged-verify-final'), last = mainCheck(steps);
  if (!repo || !last || mainState(last)!=='passing' || !final || !checkedMainCommit(steps,final,last) ||
      steps.some(s=>s.name==='revert-confirm')) return null;
  const phases = steps.filter(s=>/^main-(?:check|wait)-\d+$/.test(s.name));
  const queries = [], waits = [];
  let previous = time(steps.findLast(s=>/^main-sha-\d+$/.test(s.name))?.endedAt);
  for (const step of phases) {
    const index=queries.length;
    const expected=waits.length===index?'main-wait-':'main-check-';
    if (index>=8 || step.name!==expected+index) return null;
    const start = time(step.startedAt), end = time(step.endedAt);
    if (!(previous<=start && start<=end && end<=fact.end) || step.status!=='completed') return null;
    if (step.kind==='sleep' && step.name.startsWith('main-wait-')) waits.push(end-start);
    else if (step.kind==='step' && step.name.startsWith('main-check-')) {
      const state=mainState(step);
      if (!['none','pending','cancelled','unknown','passing'].includes(state) ||
          mainDecision(state,index)!==(step===last?'green':'continue')) return null;
      queries.push({start,end,state});
    } else return null;
    previous = end;
  }
  if (!queries.length || !waits.length || queries.at(-1).state!=='passing') return null;
  return {repo,pr:Number(pr.split('/').at(-1)),sha:final.result.mergeSha,queries,waits};
}

export function checkTiming(src, receipt) {
  const {run,job}=receipt ?? {};
  if (!src || !run || !job || typeof run.repo!=='string' || run.repo.toLowerCase()!==src.repo ||
      run.event!=='push' || run.name!=='ci' || job.workflow_name!=='ci' || job.name!=='check' ||
      run.id!==job.run_id || ![run.id,job.id].every(n=>Number.isSafeInteger(n)&&n>0) ||
      ![run,job].every(x=>x.head_sha===src.sha && x.head_branch==='main' &&
        x.status==='completed' && x.conclusion==='success' && x.run_attempt===1) ||
      run.html_url!=='https://github.com/'+run.repo+'/actions/runs/'+run.id ||
      job.html_url!==run.html_url+'/job/'+job.id) return null;
  const from = time(job.started_at), to = time(job.completed_at), seen = src.queries.at(-1).end;
  if (!(time(run.run_started_at)<=from && from<to && to<=time(run.updated_at) && to<=seen)) return null;
  const unknown = src.queries.filter(q=>q.state==='unknown');
  return { source:hash(receipt), pr:src.pr, sha:src.sha, run:run.id, job:job.id, from, to,
    jobMs:to-from, queryMs:src.queries.reduce((v,q)=>v+q.end-q.start,0),
    waitMs:src.waits.reduce((a,b)=>a+b,0), sleepMs:null, lagMs:seen-to,
    unknown:unknown.length, explained:unknown.filter(q=>q.start>=to+1000).length };
}
