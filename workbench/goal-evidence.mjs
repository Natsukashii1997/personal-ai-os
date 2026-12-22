// A2 只从同一份 T3 快照还原交付。保留原运行结论和未归属项。不接单、不改记录。
import { isDeepStrictEqual } from 'node:util';
import { deliveryCost, sum } from '../verify/delivery-cost.mjs';
import { applyPlanQuestions, composeStepTask, fixBudget, nextStep, planProblems, taskOutcome, validateSteps } from '../scripts/paios-lib.mjs';
import { dispatchedText, taskSteps } from './works.mjs';
import { selfReviewed } from './execution.mjs';
import { handoffEvidence } from './handoff-evidence.mjs';
import { hash } from './journal.mjs';

const before = (a, b) => Date.parse(a?.endedAt) <= Date.parse(b?.startedAt);
const done = s => s?.status === 'completed' && Date.parse(s.startedAt) <= Date.parse(s.endedAt);
const sorted = steps => steps.toSorted((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt) ||
  a.ordinal - b.ordinal || a.name.localeCompare(b.name));
const answerMarker = '\n\n常浩睡前答复：\n';

// 只存比对用的指纹。夜班加上班期、q- 和睡前答复后，仍能回到同一入队请求。
export function receipt(p, kind, runId, origin = null) {
  const queued = runId === null;
  const request = hash([queued ? 'queue' : 'start', p.project, kind, p.id]);
  const scope = hash([p.task, p.implementer ?? 'claude', p.handoff ?? false, queued ? null : p.merge, queued ? null : p.autoloop]);
  return { request, ticket: hash(p.id), scope, length: p.task.length, project: hash(p.project), kind, runId, origin };
}
export const goalId = r => hash(['goal', r.request]);

// 指派模式的实际原件在同班 apick-N，预检和入队时都还可能没有睡前答复。
// 取活、整段派发正文和入队回执分别核对，不能见到分隔行就忽略后面的文字。
function queueText(run, kind, input, night) {
  if (!night) return null;
  const start = night.steps.find(s => s.name === run.parentWait + '/start');
  const picks = night.steps.filter(s => s.name.startsWith('apick-'));
  const modes = night.steps.filter(s => s.name === 'mode');
  const [mode] = modes;
  if (mode && (modes.length !== 1 || mode.kind !== 'step' || !done(mode) ||
      !(Date.parse(night.startedAt) <= Date.parse(mode.startedAt)) || !before(mode, start))) return null;
  if (!picks.length) {
    // 旧夜班没有指派模式。第 4、5 版仅明确的测试模式仍走旧开发流程，不带托管参数。
    if (kind !== 'dev' || input.autoloop != null || input.task.includes(answerMarker)) return null;
    if ([1, 2, 3].includes(night.version) && !mode) return input.task;
    return [4, 5].includes(night.version) && mode?.result === 'backlog' && run.version === 5 ? input.task : null;
  }
  if (mode && mode.result !== 'assigned') return null;
  const matches = picks.filter(s => s.result?.item?.id === 'q-' + input.id);
  const [pick] = matches, it = pick?.result?.item;
  if (matches.length !== 1 || !/^apick-\d+$/.test(pick.name) || pick.kind !== 'step' || !done(pick) ||
      !(Date.parse(night.startedAt) <= Date.parse(pick.startedAt)) || !before(pick, start) ||
      start.result !== run.runId || pick.result.why !== '' || input.autoloop !== true || (kind === 'dev' && input.merge !== true) ||
      it.source !== 'queue' || it.project !== input.project || it.wf !== kind ||
      it.implementer !== input.implementer || (it.handoff ?? false) !== (input.handoff ?? false) ||
      typeof it.task !== 'string' || (it.answers !== undefined && typeof it.answers !== 'string')) return null;
  const text = it.answers ? it.task + answerMarker + it.answers : it.task;
  return text === input.task ? it.task : null;
}

export function originalRequest(run, kind, night) {
  const p = run.input;
  const queued = p.night && p.id?.startsWith('night-' + p.night + '-q-');
  const input = queued ? { ...p, id: p.id.slice(('night-' + p.night + '-q-').length) } : p;
  const task = queued ? queueText(run, kind, input, night) : p.task;
  return { input, queued, task };
}

function match(run, kind, pending, byRun, byTicket, night) {
  const p = run.input;
  const { input, queued, task } = originalRequest(run, kind, night);
  const actual = receipt({ ...input, task: task ?? p.task }, kind, queued ? null : run.runId);
  const saved = byRun.get(run.runId) ?? pending.get(actual.request) ?? byTicket.get(actual.ticket);
  if (!saved) return { id: goalId(actual), request: actual.request, source: task === null ? 'conflict' : 'snapshot' };
  const ok = task !== null && saved.request === actual.request && saved.runId === actual.runId &&
    saved.scope === actual.scope && (!queued || (p.autoloop === true && run.parentWait === 'item-q-' + input.id &&
      (kind !== 'dev' || p.merge === true)));
  return { id: goalId(saved), request: saved.request, source: ok ? (saved.source ?? 'receipt') : 'conflict', origin: saved.origin };
}

const finalReview = steps => steps.findLast(s => s.kind === 'agent' && /^review-\d+-\d+$/.test(s.name));
const passWithIssues = v => v?.verdict === 'pass' && Array.isArray(v.issues) && v.issues.length > 0;

function reviewOnly({ run, steps }) {
  // 补核硬清单的 review-R-ev-N 不能代替独立审查，也不改变原审查人。
  const review = finalReview(steps);
  if (!done(review) || !validReview(review.result) || review.result.verdict !== 'pass' || run.result?.reviewer !== review.who ||
      !knownAgent(review.who) || run.input.merge !== false) return false;
  const authors = steps.filter(s => s.kind === 'agent' && /^(impl|fix)-/.test(s.name));
  const prior = run.input.resume?.touched ?? [];
  if (!Array.isArray(prior) || !prior.every(knownAgent) || (!authors.length && !prior.length) ||
      authors.some(s => !before(s, review) || !knownAgent(s.who)) ||
      selfReviewed({ run, steps }, review.who, authors.map(s => s.who), prior)) return false;
  const name = 'head-' + review.name.split('-')[1];
  const head = steps.find(s => s.name === name), check = steps.find(s => s.name === name + '-b');
  return [head, check].every(s => done(s) && s.kind === 'step' && s.result?.ok === true) &&
    before(head, review) && before(review, check) && head.result.state === 'OPEN' && /^[a-f0-9]{40}$/.test(head.result.sha) &&
    head.result.sha === check.result.sha && ['OPEN', 'MERGED', 'CLOSED'].includes(check.result.state);
}

const knownAgent = who => ['codex', 'claude', 'antigravity'].includes(who);
const present = value => typeof value === 'string' && value.trim().length > 0;
const validReview = v => ['pass', 'fix'].includes(v?.verdict) && typeof v.summary === 'string' &&
  Array.isArray(v.issues) && v.issues.every(s => typeof s === 'string') && !passWithIssues(v);

// 独立只读审查的交付物是有原件的结论。换家允许前面失败，但只认指定名单里最后一次成功的原件。
function standalone({ run, steps }, at) {
  const agents = sorted(steps).filter(s => s.kind === 'agent');
  const last = agents.at(-1), v = last?.result, p = run.input;
  // 没指定审查方时，按这次运行开工锁定的负责人设置（#160），没有设置才是原默认的两家
  const picks = steps.find(s => s.name === 'roles' && done(s))?.result?.roles?.review;
  const allowed = p?.reviewers ?? (picks ? [picks.first, picks.backup].filter(Boolean).map(x => x.who) : ['codex', 'antigravity']);
  const ok = run.workflow === 'paios-review' && [2, 3].includes(run.version) && done(run) && done(last) &&
    present(p?.project) && present(p.brief) && typeof p.label === 'string' &&
    Array.isArray(allowed) && allowed.every(knownAgent) && allowed.includes(last.who) &&
    agents.every(s => /^review-\d+$/.test(s.name) && (s.runId == null || s.runId === run.runId) &&
      (s === last || (s.status === 'failed' && before(s, last)))) &&
    Date.parse(run.startedAt) <= Date.parse(last.startedAt) && Date.parse(last.endedAt) <= Date.parse(run.endedAt) &&
    Date.parse(run.endedAt) <= at && validReview(v) &&
    (v.hardList === undefined || (run.version === 3 && typeof v.hardList === 'boolean')) &&
    isDeepStrictEqual({ ...v, reviewer: last.who }, run.result);
  return { run: run.runId, engineering: ok ? 'done' : 'unverified', verdict: ok ? v.verdict : null,
    evidence: hash([run.input, agents, run.result]) };
}

const spec = s => ({ key: s.key, step: s.n, requirement: hash([s.title, s.goal, s.acceptance, s.dependsOn, s.refs]),
  ...(s.dropped && { dropped: true }), ...(s.notNeeded && { skipped: true }) });
const active = steps => steps.filter(x => x.status !== 'replaced').map(spec);

// 与 taskBody 的顺序一致。先答问题再重拆（或纠正拆解错误），然后才可能是常浩要求重拆。
// 问题和拆法确认是两个独立取值点，日夜接力可能在这两处之间切换。
function planApproval({ run, steps }, relay, plans) {
  const [first] = plans;
  const qs = first?.result?.questions;
  if (!/^plan-\d+$/.test(first?.name) || !Array.isArray(qs) || qs.some(q => !q)) return null;
  const auto = run.input.autoloop !== false;
  const host = relay ? steps.find(s => s.name === 'relay-questions')?.result?.host : auto;
  const confirm = run.version === 3 && !(relay ? relay.confirm?.host : auto);
  const count = host ? 0 : Math.min(3, qs.length);
  const events = steps.filter(s => plans.includes(s) || s.kind === 'ask');
  if (events[0] !== first || events.some((s, i) => !done(s) || (i && !before(events[i - 1], s)))) return null;
  let pos = 1, plan = first;
  for (let i = 0; i < count; i++) {
    const answer = events[pos++], a = answer?.result;
    if (answer?.kind !== 'ask' || answer.name !== 'ask-plan-' + i || !(a?.choice === '按推荐' ||
        (a?.choice === '换个做法' && present(a.reason)))) return null;
  }
  const correction = /^plan-2-\d+$/.test(events[pos]?.name);
  if ((count && !correction) || (correction && events[pos].kind !== 'agent')) return null;
  if (correction) {
    if (!count && (run.version === 1 || !planProblems(first.result.steps, qs).length)) return null;
    plan = events[pos++];
  }
  for (let k = 0; k <= 2; k++) {
    const checked = validateSteps(plan?.result?.steps), questions = plan?.result?.questions;
    if (!checked.ok || !Array.isArray(questions) || questions.some(q => !q) ||
        applyPlanQuestions(checked.steps, questions).whole) return null;
    if (!confirm) return pos === events.length ? plan : null;
    const answer = events[pos++];
    if (answer?.kind !== 'ask' || answer.name !== 'ask-plan-ok-' + k) return null;
    if (answer.result?.choice === '按这个拆') return pos === events.length ? answer : null;
    if (answer.result?.choice !== '再拆一次' || !present(answer.result.reason)) return null;
    plan = events[pos++];
    if (!/^plan-r[01]-\d+$/.test(plan?.name) || !plan.name.startsWith('plan-r' + k + '-') ||
        !plans.includes(plan)) return null;
  }
  return null;
}

// 第 1 版（072576e）没有做法、参考上下文、挂起项或返修预算，原文在目标与验收间不留空行。
function originalText(total, steps, step) {
  const done = steps.filter(s => s.status === 'done');
  const lines = ['## 总任务（分步推进，你只做其中的第 ' + step.n + ' 步）', total, '', '## 已完成的步骤',
    ...(done.length ? done.map(s => '- 第 ' + s.n + ' 步「' + s.title + '」：' + (s.merged || '已合并') +
      (s.prUrl ? '（' + s.prUrl + '）' : '')) : ['- （还没有）']),
    '', '## 本步：第 ' + step.n + ' 步「' + step.title + '」', step.goal ? '目标：' + step.goal : '',
    '验收：' + step.acceptance, '', '只做这一步，别的步骤另有 PR，不要提前做；PR 正文写明这是第几步、验收怎么满足的。'];
  return lines.filter((x, i) => x || lines[i - 1] !== '').join('\n');
}

// 最终报告只有标题和状态。必交项必须回放原拆解、本人重拆与进度调整，不能用报告反推。
function scope(tree) {
  const { run, steps, children } = tree;
  const plans = steps.filter(s => s.kind === 'agent' && /^plan/.test(s.name) && done(s));
  const relay = handoffEvidence(tree);
  const versions = plans.map(s => ({ by: s.name, at: s.endedAt, items: active(validateSteps(s.result?.steps).steps),
    evidence: hash(s.result) }));
  const approved = planApproval(tree, relay, plans);
  if (approved) Object.assign(versions.at(-1), { approvedBy: approved.name, effectiveAt: approved.endedAt });
  const text = dispatchedText(tree);
  const gates = steps.filter(s => /^tgate-\d+$/.test(s.name));
  const legacy = run.version === 1;
  let valid = !!approved && !!text && !relay?.issue && done(run);
  let previous = approved, called = 0;
  const replayed = taskSteps(run, steps, children, (plan, n, kid) => {
    const { next, steps: current } = nextStep(plan);
    const start = steps.find(s => s.name === 'step-' + n + '/start');
    const wait = steps.find(s => s.name === 'step-' + n);
    const gate = gates[called++], p = kid?.run.input;
    if (next?.n !== n || !p || !done(gate) || gate.kind !== 'step' || gate.result?.go !== true ||
        !before(previous, gate) || !before(gate, start) || p.merge !== true ||
        p.implementer !== (run.input.implementer ?? 'claude') || p.until != null ||
        (!relay && p.autoloop !== (run.input.autoloop !== false)) ||
        (p.night ?? null) !== (run.input.night ?? null) ||
        (p.softUntil ?? null) !== (legacy ? null : run.input.until ?? null) ||
        (legacy ? p.fixes != null : p.fixes !== fixBudget(current, n)) ||
        p.task !== (legacy ? originalText(text, current, next) : composeStepTask(text, current, next, '')) ||
        (wait.result.outcome === 'completed' && !isDeepStrictEqual(wait.result.value, kid.run.result))) valid = false;
    previous = wait;
    if (!legacy && wait.result.outcome !== 'completed') {
      const own = steps.find(t => t.name === 'pr-' + n);
      if (!done(own) || own.kind !== 'step' || !before(wait, own) ||
          typeof own.result?.pr !== 'string' || !Array.isArray(own.result.pending)) valid = false;
      previous = own;
    }
  }, (s, old, ap) => {
    if (!before(previous, s) || s.kind !== 'agent') valid = false;
    previous = s;
    if (!isDeepStrictEqual(active(old), active(ap.steps)))
      versions.push({ by: s.name, at: s.endedAt, effectiveAt: s.endedAt, items: active(ap.steps), evidence: hash(s.result) });
  });
  const reported = run.result?.steps;
  valid &&= !!replayed.length && taskOutcome(replayed) === run.result?.outcome && called === children.length &&
    reported?.length === replayed.length && replayed.every((s, i) =>
      reported[i]?.n === s.n && reported[i].title === s.title && reported[i].status === s.status);
  return { versions, plan: replayed, valid, approval: approved?.name ?? null };
}

function unit(tree, row, rows, byId, receiptInfo) {
  const { run } = tree, split = row.kind === 'task';
  const { versions, plan, valid, approval } = split ? scope(tree) :
    { versions: [], plan: [{ n: 1, key: 1, goal: run.input.task }], valid: true, approval: null };
  // A1 的原运行结论和成本不动。最终审查自相矛盾时暂停目标核准，不牵连先前的正常返修。
  let contradictory = false;
  const items = plan.map(s => {
    const initial = split ? rows.find(r => r.parent === row.id && r.parentWait === 'step-' + s.n) : row;
    const attempts = initial ? [initial, ...rows.filter(r => r.resumedFrom === initial.id)] : [];
    const end = attempts.at(-1);
    const review = !split && run.input.merge === false;
    const disputed = end && passWithIssues(finalReview(byId.get(end.id).steps)?.result);
    if (disputed) contradictory = true;
    const done = !!end && !disputed && end.bucket === 'assigned' && !!end.url && !s.dropped && !s.notNeeded &&
      (review ? end.outcome === 'review' && reviewOnly(byId.get(end.id)) : end.outcome === 'done');
    return { ...spec(s), review, attempts: attempts.map(r => r.id), url: end?.url ?? null, done };
  });
  const urls = items.map(x => x.url).filter(Boolean);
  const conflict = !valid || contradictory || tree.children.some(c => !rows.some(r => r.id === c.run.runId)) ||
    receiptInfo.source === 'conflict' || new Set(urls).size !== urls.length ||
    rows.some(r => r.bucket !== 'assigned' && r.reason !== '没有可核对的 PR' || r.outcome === 'unverified');
  const complete = items.length && items.every(x => x.done) &&
    (!split || row.outcome === 'done' || items.some(x => x.attempts.length > 1));
  const answers = rows.reduce((v, r) => v + r.answers, 0);
  const resumed = rows.some(r => r.source === 'resume');
  const engineering = conflict ? 'unverified' : complete ? 'done' : 'incomplete';
  return { ...receiptInfo, project: hash(run.input.project), root: row.id, original: row.outcome ?? 'unknown',
    mode: row.source, runs: rows.map(r => r.id), cost: sum(rows.filter(r => r.bucket !== 'shared')),
    answers, changes: rows.flatMap(r => r.changes), versions, approval, items, engineering,
    autonomy: resumed ? 'resumed-unknown' : answers ? 'owner' : engineering === 'done' ? 'direct' : 'unknown',
    adoption: 'unknown', acceptance: 'unknown', quality: 'unknown',
    evidence: hash([rows.map(r => [r, byId.get(r.id)]), tree.night && [tree.night.runId, tree.night.version], tree.night?.steps.filter(s =>
      s.name === 'mode' || s.name === run.parentWait || s.name === run.parentWait + '/start' ||
      (s.name.startsWith('apick-') && 'item-' + s.result?.item?.id === run.parentWait))]) };
}

export function goalFacts(snapshot, at, pending = new Map()) {
  const goalRoots = new Map();
  const { rows, total, buckets, requests } = deliveryCost(snapshot, at, goalRoots);
  const receipts = [...pending.values()];
  const byRun = new Map(receipts.filter(r => r.runId).map(r => [r.runId, r]));
  const byTicket = new Map(receipts.map(r => [r.ticket, r]));
  const byId = new Map(snapshot.nodes.map(n => [n.run.runId, { ...n, steps: sorted(n.steps),
    refs: (n.refs ?? []).toSorted((a, b) => String(a.url).localeCompare(String(b.url)) || String(a.at).localeCompare(String(b.at))) }]));
  const nights = new Map(snapshot.nights.map(n => [n.runId, n]));
  const children = Map.groupBy([...byId.values()], n => n.run.parentRunId);
  const groups = Map.groupBy(rows, r => r.root ?? goalRoots.get(r.id));
  const doubtful = new Set(rows.filter(r => r.reason && r.url).map(r => r.url));
  const unresolved = new Set(rows.filter(r => r.source === 'resume' && !r.resumedFrom).map(r => {
    const p = byId.get(r.id).run.input;
    return hash([p.project, p.resume.id]);
  }));
  const units = [], used = new Set();
  for (const row of rows) {
    const node = byId.get(row.id), { run } = node, p = run.input;
    if (row.source === 'resume' || (row.parent && !nights.has(row.parent)) ||
        !p?.id || !p.project || typeof p.task !== 'string' || run.key !== row.kind + '/' + p.id + '/') continue;
    const info = match(run, row.kind, pending, byRun, byTicket, nights.get(row.parent));
    const family = groups.get(row.id) ?? [row];
    if (!family.includes(row)) family.unshift(row);
    const tree = { ...node, children: children.get(row.id) ?? [], night: nights.get(row.parent) };
    const u = unit(tree, row, family, byId, info);
    if (family.some(r => {
      const p = byId.get(r.id).run.input;
      return doubtful.has(r.url) || unresolved.has(hash([p.project, p.id]));
    })) u.engineering = 'unverified';
    units.push(u);
    for (const r of family) used.add(r.id);
  }
  for (const group of Map.groupBy(units, u => u.request).values()) {
    if (group.length > 1) for (const u of group) {
      u.id = hash(['conflict', u.id, u.root]); u.source = 'conflict'; u.engineering = 'unverified';
    }
  }
  const unlinked = rows.filter(r => !used.has(r.id) && r.bucket !== 'shared');
  const reviews = (snapshot.reviews ?? []).map(r => standalone(r, at));
  return { units, reviews, rows, total, requests, shared: buckets.shared, unlinked: sum(unlinked), loose: unlinked.map(r => r.id) };
}
