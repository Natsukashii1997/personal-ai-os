// C1 只解释已经发生的事实。交回受阻、工作流额度判定和留下的改动分别核对。
// 不从停止文案推断未开工，不推算可重派次数，也不产生任何执行命令。
import { parseQuota, independentReviewers } from '../scripts/paios-lib.mjs';
import { isRunning } from './works.mjs';

const people = new Set(['claude', 'codex', 'antigravity']);
const time = x => typeof x === 'string' ? Date.parse(x) : NaN;
const attempt = /^(?:impl(?:-q\d+)?|fix-\d+|review-\d+(?:-ev)?|plan(?:-r?\d+)?|prog-\d+)(?:-\d+)?$/;
const edit = /^(impl|fix)(-|$)/;
const ask = /^ask-(impl|plan|plan-ok)-\d+$/;
const active = s => ['running', 'waiting'].includes(s.status);
const recorded = (s, start, end) => start <= time(s.startedAt) && time(s.startedAt) <= time(s.endedAt) && time(s.endedAt) <= end;

// 第 3 版（b980a83）和保留的第 4 版共用同一取值、等待和写入格式。
const legacyQuota = run => run.workflow === 'paios-dev' && [3,4].includes(run.version);
const legacyStage = /^(?:impl|review-[0-2]|fix-[01])$/;

// 调用本身和额度结论分开取证。旧版仅在命中时写一条 Void 步骤，不写不能反推未命中。
function quotaOf(run, call, next, q, end) {
  if (!q) return null;
  if (q.kind !== 'step' || q.status !== 'completed' ||
      !recorded(q, time(call.endedAt), next ? Math.min(end,time(next.startedAt)) : end) ||
      (time(q.startedAt) === time(call.endedAt) && !(call.ordinal < q.ordinal)) ||
      (next && time(q.endedAt) === time(next.startedAt) && !(q.ordinal < next.ordinal))) return null;
  if (legacyQuota(run)) {
    const stage = call.name.match(/^(.+)-[01]$/)?.[1];
    return legacyStage.test(stage) && q.result === null ? true : null;
  }
  const known = run.workflow === 'paios-dev' ? [5,6,7,8] : [1,2,3];
  return known.includes(run.version) && typeof q.result === 'boolean' ? q.result : null;
}

function incident(run, s, next, quota, start, end) {
  const failed = s.status === 'failed';
  const blocked = typeof s.result?.blocked === 'string' && !!s.result.blocked.trim();
  if (!failed && !blocked && !quota) return null;
  const valid = attempt.test(s.name) && recorded(s, start, end) && (!next || time(s.endedAt) <= time(next.startedAt));
  let kind = 'unknown';
  if (valid && failed && s.result == null) kind = 'failed';
  if (valid && !quota && s.status === 'completed' && blocked && edit.test(s.name)) kind = 'blocked';
  const hint = failed ? s.detail : s.result?.blocked;
  return {
    step: attempt.test(s.name) ? s.name : null, kind,
    who: people.has(s.who) ? s.who : null,
    ms: valid ? time(s.endedAt) - time(s.startedAt) : null,
    quota: kind === 'failed' ? quotaOf(run, s, next, quota, end) : null,
    hint: typeof hint === 'string' && parseQuota(hint, start).kind !== 'none',
  };
}

// 只读派出门实际返回的拒绝。没有工作流判定时，不能拿模型或用户说的“停班”代替。
function gate(s) {
  if (s?.kind !== 'step' || s.status !== 'completed') return null;
  const v = s.result;
  let reason;
  if (/^(?:impl(?:-q\d+)?|review-\d+(?:-ev)?|fix-\d+|plan(?:-r?\d+)?|prog-\d+)-avail-\d+$/.test(s.name) && v?.who === '' && Array.isArray(v.avail) && !v.avail.length) reason = v.stop;
  if (/^(?:tgate-\d+|due-\d+-\d+)$/.test(s.name) && v?.go === false) reason = v.why;
  if (s.name === 'merge-executor' && v?.merged === false) {
    if (v.code === 3) return 'owner';
    if (v.code === 9) reason = v.out;
  }
  if (typeof reason !== 'string') return null;
  if (/^夜班已停班(?:（|$)|^夜班开关已关$/.test(reason)) return 'halt';
  if (/^已[到过]当班截止时间$/.test(reason)) return 'deadline';
  if (reason === '等额度恢复已超过上限（6 小时或当班截止时间）') return 'quotaStop';
  if (/^首选(?:和备用都)?用不了/.test(reason)) return 'noPick';
  return null;
}

// tryAgentsV4 最多等待三次。只认同一阶段四次均无候补、三次睡眠均结束的完整尾段。
function legacyQuotaStop(steps) {
  const stage = steps.at(-1)?.name.match(/^(.+)-avail-3$/)?.[1];
  if (!legacyStage.test(stage)) return false;
  const tail = steps.slice(-7);
  return tail.length === 7 && tail.every((s,i) => {
    if (s.status !== 'completed' || (i && time(tail[i-1].endedAt) > time(s.startedAt))) return false;
    if (i % 2) return s.kind === 'sleep' && s.name === stage + '-quota-wait-' + (i-1)/2;
    const v = s.result;
    return s.kind === 'step' && s.name === stage + '-avail-' + i/2 &&
      Array.isArray(v?.avail) && !v.avail.length && Number.isFinite(v.waitMs) && v.waitMs >= 60000 &&
      !('who' in v) && !('stop' in v);
  });
}

function stateOf(run, steps, latest, row, at) {
  const last = steps.at(-1);
  const open = steps.filter(s => !s.endedAt);
  if (run.version < 1 || !Number.isSafeInteger(run.version) ||
      run.version > (run.workflow === 'paios-dev' ? 8 : 3)) return 'unknown';
  if (isRunning(run)) {
    if (!['running','waiting','queued'].includes(run.status) || !(time(run.startedAt) <= at)) return 'unknown';
    if (open.length === 1 && open[0] === last && active(last) && last.result == null &&
        steps.slice(0,-1).every(s => recorded(s, time(run.startedAt), time(last.startedAt)) && !active(s)) &&
        time(run.startedAt) <= time(last.startedAt) && time(last.startedAt) <= at) {
      if (last.kind === 'ask' && ask.test(last.name) && (run.workflow === 'paios-dev') === last.name.startsWith('ask-impl-')) return 'waiting';
      if (last.kind === 'sleep' && /-quota-wait-\d+$/.test(last.name)) return 'cooldown';
    }
    return 'active';
  }
  if (open.length || !(time(run.startedAt) <= time(run.endedAt) && time(run.endedAt) <= at) ||
      steps.some(s => !recorded(s, time(run.startedAt), time(run.endedAt)) || active(s))) return 'unknown';
  if (run.status === 'completed') {
    if (run.workflow === 'paios-task' && run.result?.outcome === 'waiting-owner') return 'owner';
    if (!latest && !row.reason && (row.outcome === 'done' || row.outcome === 'review')) return 'finished';
  }
  if (run.status === 'stopped' || run.workflow === 'paios-task' && run.status === 'completed') {
    if (legacyQuota(run)) {
      if (legacyQuotaStop(steps)) return 'quotaStop';
    } else {
      const stop = gate(last);
      if (stop) return stop;
    }
    // 可选补证与进度员即使失败，工作流也可能继续。只在确为最后派出时解释停止。
    if (latest && run.status === 'stopped' && latest.step && !/^(prog-)|-ev-/.test(latest.step)) {
      const tail = steps.slice(steps.findLastIndex(s => s.kind === 'agent') + 1);
      if (tail.every(s => s.kind === 'step' && s.status === 'completed' &&
          (s.name === latest.step + '-quota' || /-avail-\d+$|^pend-(impl|f\d+)$/.test(s.name)))) return latest.kind;
    }
    if (row.outcome === 'owner') return 'owner';
    const review = steps.findLast(s => s.kind === 'agent');
    if (review?.status === 'completed' && /^review-\d+-\d+$/.test(review.name) && review.result?.verdict === 'fix' &&
        (last === review || last.kind === 'step' && last.status === 'completed' &&
          last.name === 'fixgate-' + review.name.split('-')[1] && time(review.endedAt) <= time(last.startedAt))) return 'reviewFix';
  }
  return 'unknown';
}

export function diagnoseRun(node, row, at) {
  const { run } = node;
  const steps = node.steps.toSorted((a,b) => time(a.startedAt) - time(b.startedAt) || a.ordinal - b.ordinal);
  const calls = steps.filter(s => s.kind === 'agent');
  const checks = new Map(steps.filter(s => s.name.endsWith('-quota')).map(s => [s.name, s]));
  const issues = calls.map((s, i) => incident(run, s, calls[i + 1], checks.get(s.name + '-quota'),
    time(run.startedAt), run.endedAt ? Math.min(at, time(run.endedAt)) : at));
  const state = stateOf(run, steps, issues.at(-1), row, at);
  return { state, incidents: issues.filter(Boolean) };
}

// 当时的分支回读只证明曾经有改动，不能代替续办入口对当前分支、权限和独立审查方的检查。
function progress(node, row, unit) {
  if (row.kind === 'task') {
    const items = unit?.items ?? [];
    return { kind: 'plan', total: items.length, done: items.filter(i => i.done).length };
  }
  if (!row.url) return { kind: row.reason === '改动地址无效或冲突' ? 'conflict' : 'unknown' };
  const number = row.url.split('/').at(-1);
  if (row.bucket !== 'assigned' || !unit || unit.engineering === 'unverified') return { kind: 'clue', number };
  const proof = node.steps.find(s => s.name === (row.source === 'resume' ? 'resume-pr' : 'head-0'));
  return { kind: 'branch', number, sha: proof.result.sha };
}

function editors(node) {
  const prior = node.run.input?.resume?.touched;
  const calls = node.steps.filter(s => s.kind === 'agent' && edit.test(s.name));
  const actors = [...(Array.isArray(prior) ? prior : []), ...calls.map(s => s.who)];
  return [...new Set(actors.map(who => people.has(who) ? who : 'unknown'))];
}

// 逐运行回放。续办链接只认 A2 已核实的尝试链，不能拿后来成功的运行覆盖旧结果。
export function diagnosis(view, snapshot, at) {
  const nodes = new Map(snapshot.nodes.map(n => [n.run.runId, n]));
  const nights = new Set(snapshot.nights.map(n => n.runId));
  const units = new Map(view.units.flatMap(u => u.runs.map(id => [id, u])));
  const groups = new Map(view.goals.flatMap(g => g.members.map(id => [id, g])));
  const runs = view.rows.map(row => {
    const node = nodes.get(row.id);
    const { run } = node, input = run.input;
    const unit = units.get(row.id), goal = groups.get(unit?.id);
    const item = unit?.items.find(i => i.attempts.includes(row.id));
    const later = item?.attempts.slice(item.attempts.indexOf(row.id) + 1) ?? [];
    const origin = !run.parentRunId || nights.has(run.parentRunId)
      ? row.id : unit?.root ?? row.id;
    const initialHost = typeof input.autoloop === 'boolean' ? input.autoloop : null;
    const changes = row.changes.map(c => c.action);
    const due = input.until;
    const authors = editors(node);
    const evidence = diagnoseRun(node, row, at);
    // A2 另核最终审查语义和目标归属。旧报告有完成字样也不能覆盖明确冲突。
    if (evidence.state === 'finished' && (!unit || unit.engineering === 'unverified')) evidence.state = 'unknown';
    const reviewer = !authors.length || authors.includes('unknown') ? 'unknown' :
      independentReviewers([...people], authors).length ? 'unchecked' : 'none';
    return {
      id: row.id, origin, kind: row.kind, source: row.source, version: Number.isSafeInteger(row.version) ? row.version : null,
      started: time(run.startedAt), ended: time(run.endedAt), initialHost, changes,
      ...evidence, goalAgents: goal?.cost.agents ?? null,
      inProgress: isRunning(run),
      progress: progress(node, row, unit), editors: authors, reviewer, cost: row.cost,
      night: !!input.night, fixes: Number.isSafeInteger(input.fixes) && input.fixes >= 0 ? input.fixes : null,
      deadline: Number.isFinite(time(due)) ? time(due) : null, outcome: row.outcome ?? 'unknown',
      goal: goal?.id ?? null, doubtful: !goal || goal.paused || goal.withdrawn || !!row.reason && row.reason !== '没有可核对的 PR',
      later, from: row.resumedFrom ?? null,
    };
  });
  const incidents = runs.flatMap(r => r.incidents);
  const failed = incidents.filter(s => s.kind === 'failed');
  return { at, runs, requests: view.requests, total: view.total,
    failed: failed.length, quota: failed.filter(s => s.quota === true).length,
    noQuotaCheck: failed.filter(s => s.quota == null).length,
    blocked: incidents.filter(s => s.kind === 'blocked').length,
    uncertain: incidents.filter(s => s.kind === 'unknown').length };
}
