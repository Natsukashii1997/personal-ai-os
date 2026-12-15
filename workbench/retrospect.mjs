// 运行按开工日归入北京时间自然日。一次续办仍有自己的耗时，不能当作一次新的首发。
import { handoffEvidence } from './handoff-evidence.mjs';
import { pullSources } from './execution.mjs';
import { summarizeWork } from './works.mjs';
import { labelOf } from './public/standard-plan.js';
import { formatBeijingDate } from './public/time.js';
import { hash } from './journal.mjs';

const DAY = 86_400_000;
export const windowStart = (at, days) =>
  Date.parse(formatBeijingDate(at) + 'T00:00:00+08:00') - (days - 1) * DAY;
const count = (rows, test) => rows.filter(test).length;
const total = (rows, field) => rows.reduce((n, x) => n + x[field], 0);
const terminal = new Set(['completed', 'stopped', 'cancelled', 'failed', 'skipped']);
const known = r => ['done', 'review', 'parked', 'owner', 'time', 'fail', 'stop'].includes(r.outcome);
const valid = (r, at) => Number.isFinite(Date.parse(r.startedAt)) && Date.parse(r.startedAt) <= at &&
  (terminal.has(r.status) ? Date.parse(r.endedAt) >= Date.parse(r.startedAt) && Date.parse(r.endedAt) <= at
    : ['running', 'waiting', 'queued'].includes(r.status) && !r.endedAt);

// 分步只看实际派出的子引擎组合。相同版本重复出现不拆组；未派出与版本缺失分开。
function childVersions(children) {
  if (!children.length) return 'none';
  const versions = children.map(c => c.run.version);
  if (versions.some(v => !Number.isSafeInteger(v) || v < 1)) return null;
  return [...new Set(versions)].sort((a, b) => a - b).join('+');
}

function runFact(tree, at) {
  const { run, children, night } = tree;
  const input = run.input;
  const handoff = handoffEvidence(tree);
  const summary = summarizeWork(tree, { handoff });
  const trial = labelOf(input?.id).startsWith('试跑');
  const source = input?.resume != null ? 'resume' : trial ? 'trial' : 'first';
  const nodes = [tree, ...children];
  const childEngines = summary.workflow === 'task' ? childVersions(children) : undefined;
  const issue = typeof input?.id !== 'string' || !input.id || typeof input.project !== 'string' || !input.project ||
    !Number.isSafeInteger(run.version) || run.version < 1 || childEngines === null || handoff?.issue ||
    nodes.some(n => !valid(n.run, at)) ||
    children.some(c => c.run.parentRunId !== run.runId || c.run.workflow !== 'paios-dev') ||
    (night && (night.workflow !== 'paios-night' || night.runId !== run.parentRunId || !valid(night, at)));
  const changes = handoff?.issue ? [] : handoff?.changes ?? [];
  const sent = count(changes, x => x.host && !x.previousUntil);
  const host = handoff?.issue ? 'unknown' : night ? 'night' : sent ? 'mixed' : input?.autoloop === true ? 'host'
    : input?.autoloop === false ? 'on' : 'unknown';
  const steps = nodes.flatMap(n => n.steps);
  const agents = steps.filter(s => s.kind === 'agent');
  const waits = steps.filter(s => s.kind === 'sleep' && /^main-wait-\d+$/.test(s.name) && s.status === 'completed');
  const badWait = waits.some(w => !(Date.parse(w.startedAt) >= Date.parse(run.startedAt)
    && Date.parse(w.endedAt) >= Date.parse(w.startedAt) && Date.parse(w.endedAt) <= at));
  const pulls = [];
  for (const n of nodes.filter(n => n.run.workflow === 'paios-dev')) {
    const urls = new Set(pullSources(n).map(s => s.toLowerCase()));
    if (urls.size !== 1) continue;
    const steps = n.steps.filter(s => s.kind === 'agent');
    pulls.push({ url: [...urls][0], reviews: count(steps, s => /^review-\d/.test(s.name)), fixes: count(steps, s => /^fix-\d/.test(s.name)) });
  }
  return {
    id: run.runId, start: Date.parse(run.startedAt), end: Date.parse(run.endedAt) || null,
    kind: summary.workflow, childEngines, engine: Number.isSafeInteger(run.version) ? run.version : null,
    version: labelOf(input?.id) || (input?.handoff === true ? '内置版' : '无版本标记'),
    source, host, outcome: issue ? 'unverified' : summary.outcome,
    children: children.length, sent, back: count(changes, x => !x.host && !x.expired),
    expired: count(changes, x => x.expired), changed: count(changes, x => x.previousUntil),
    reviews: count(agents, s => /^review-\d/.test(s.name)),
    fixes: count(agents, s => /^fix-\d/.test(s.name)),
    blocked: agents.some(s => typeof s.result?.blocked === 'string' && s.result.blocked.trim()),
    unknownChecks: count(steps, s => /^main-check-\d+$/.test(s.name) && s.status === 'completed' && s.result?.state === 'unknown'),
    waitMs: badWait ? null : waits.reduce((n, w) => n + Date.parse(w.endedAt) - Date.parse(w.startedAt), 0),
    pulls,
  };
}

export function facts({ trees, nights }, at, readThrough = at) {
  if (!Number.isFinite(readThrough) || readThrough < at) throw new Error('读取时间待核对');
  const rows = trees.map(t => runFact(t, at));
  const ids = new Set();
  for (const r of [...rows, ...nights.map(n => ({ id: n.runId, start: Date.parse(n.startedAt) }))]) {
    if (typeof r.id !== 'string' || !/^[A-Za-z0-9_:-]{1,128}$/.test(r.id) || ids.has(r.id) || !Number.isFinite(r.start) || r.start > readThrough) throw new Error('运行时间或编号待核对');
    ids.add(r.id);
  }
  const parents = Map.groupBy(trees, t => t.run.parentRunId);
  const shifts = nights.map(n => {
    const tasks = parents.get(n.runId)?.length ?? 0;
    return { start: Date.parse(n.startedAt), tasks, aligned: valid(n, at) && n.status === 'completed' && n.result?.items === tasks };
  });
  // 统计和观察都只看到基准时刻之前及当时的数据，稍后开工的首发下次再读。
  return { rows: rows.filter(r => r.start <= at), shifts: shifts.filter(s => s.start <= at) };
}

// 指标只描述可观察的事件。分母为同类、已结束且能判定的首发，不把试跑和续办拿来下判断。
const rules = [
  { id: 'rework', title: '把返修检查提前到提交前', track: 'flow', measure: '至少两次返修',
    test: r => r.fixes >= 2,
    try: '打开样本看退回意见，选一条反复遗漏的验收条件，下次同版提交前先自查。保留独立审查。' },
  { id: 'blocked', title: '派出前核对执行条件', track: 'flow', measure: '执行方交回受阻',
    test: r => r.blocked,
    try: '先查原报告区分额度、环境和任务边界。下次先核对相关条件，再决定是否换执行方。' },
  { id: 'checks', title: '先排查主干结果为何读不到', track: 'flow', measure: '主干检查曾返回未知',
    test: r => r.unknownChecks > 0,
    try: '对照合并时间、实际检查完成时间与设备唤醒记录。不要把等待查询算成检查失败或模型耗时。' },
  { id: 'stop', title: '交给托管前写清下一步怎样继续', track: 'host', measure: '曾托管且停在中途',
    test: r => ['owner', 'parked', 'time', 'fail', 'stop'].includes(r.outcome),
    try: '先看停在哪一步。交出前补齐可核对的交付条件和所需答复，保留本人确认点。混合运行不能单凭终态归因给托管。' },
  { id: 'thinking', title: '先说清什么证据会改变判断', track: 'flow', measure: '有意见需要补证据',
    test: r => r.supplement,
    try: '准备评审时列出可查来源和能推翻判断的条件。保留反方意见，别靠少记意见降低比例。' },
];

const hosted = r => ['mixed', 'night', 'host'].includes(r.host);
const eligible = (r, rule) => r.source === 'first' && known(r) && r.host !== 'unknown' &&
  (rule.track !== 'host' || hosted(r)) && (rule.id === 'thinking' ? r.kind === 'thinking' : r.kind !== 'thinking');
// 日报以首发运行为单位。候选以目标为单位，沿用相同的五个触发条件。
export function matchedRules(row) {
  return rules.filter(rule => eligible(row, rule) && rule.test(row))
    .map(({ id, track, measure }) => ({ rule: id, track, failure: measure }));
}
const versionKey = r => [r.kind, r.engine, r.version, r.host, ...(r.kind === 'task' ? [r.childEngines] : [])].join('/');

// 先排除能确定属于别组的首发。模式、子版本缺失或分步尚未派完时，不能把它静默丢出分母。
function comparable(r, card) {
  if (r.source !== 'first' || r.kind !== card.kind || r.engine !== card.engine || r.version !== card.version) return false;
  if (r.host !== 'unknown' && r.host !== card.host) return false;
  return r.kind !== 'task' || r.childEngines === card.childEngines || r.childEngines === null || !r.end;
}
const policy = rule => hash([1, rule.id, rule.measure, rule.try]);

function sample(rows, rule) {
  return { n: rows.length, hits: count(rows, rule.test), done: count(rows, r => r.outcome === 'done') };
}

function suggestions(rows) {
  rows = [...rows].sort((a, b) => a.id.localeCompare(b.id));
  const output = [];
  for (const rule of rules) {
    const groups = Map.groupBy(rows.filter(r => eligible(r, rule)), versionKey);
    for (const [key, group] of groups) {
      const hits = group.filter(rule.test);
      if (!hits.length) continue;
      const { test, ...copy } = rule;
      const { kind, engine, version, host, childEngines } = group[0];
      output.push({ ...copy, kind, engine, version, host, childEngines, key, policy: policy(rule),
        baseline: sample(group, rule), examples: hits.map(r => r.id),
        token: hash([policy(rule), key, group]), ids: group.map(x => x.id) });
    }
  }
  return output.sort((a, b) => b.baseline.hits - a.baseline.hits || a.token.localeCompare(b.token));
}

export function observe(card, rows, at, sameTime) {
  const rule = rules.find(r => r.id === card.id);
  if (!rule || policy(rule) !== card.policy) return { status: 'changed' };
  const set = new Set(card.ids);
  const before = rows.filter(r => r.kind === card.kind && set.has(r.id));
  if (suggestions(before).find(c => c.key === card.key && c.id === card.id)?.token !== card.token)
    return { status: 'changed' };
  const existing = sameTime && new Set(sameTime);
  const after = rows.filter(r => (r.start > at || (r.start === at && existing && !existing.has(r.id))) &&
    !set.has(r.id) && comparable(r, card));
  const usable = after.filter(r => versionKey(r) === card.key && eligible(r, rule));
  const next = sample(usable, rule), base = card.baseline;
  // 不足五次只给数字。即使样本够，也只陈述比例，不能推断这次尝试造成了结果。
  const status = after.length !== usable.length ? 'incomplete'
    : Math.min(base.n, next.n) < 5 ? 'few'
    : next.done * base.n < base.done * next.n ? 'worse'
    : next.hits * base.n < base.hits * next.n ? 'lower' : 'notLower';
  return { status, next, excluded: after.length - usable.length, before, after };
}

export function recap(data, at, days) {
  const from = windowStart(at, days);
  const inside = r => r.start >= from && r.start <= at;
  const rows = data.rows.filter(inside);
  const shifts = data.shifts.filter(inside);
  const thinking = data.thinking?.filter(inside) ?? null;
  const all = rows.concat(thinking ?? []).sort((a, b) => b.start - a.start || a.id.localeCompare(b.id));
  const byPull = new Map();
  for (const row of rows) for (const p of row.pulls) {
    const item = byPull.get(p.url) ?? { url: p.url, reviews: 0, fixes: 0, ids: [] };
    item.reviews += p.reviews;
    item.fixes += p.fixes;
    if (!item.ids.includes(row.id)) item.ids.push(row.id);
    byPull.set(p.url, item);
  }
  const pulls = [...byPull.values()].sort((a, b) => b.reviews - a.reviews);
  const totals = {
    runs: rows.length, done: count(rows, r => r.outcome === 'done'), children: total(rows, 'children'),
    first: count(rows, r => r.source === 'first'), trials: count(rows, r => r.source === 'trial'),
    resumes: count(rows, r => r.source === 'resume'), pending: count(rows, r => !known(r)),
    fixes: total(rows, 'fixes'), reviews: total(rows, 'reviews'), unknownChecks: total(rows, 'unknownChecks'),
    waitMs: rows.some(r => r.waitMs === null) ? null : total(rows, 'waitMs'),
    hosted: count(rows, hosted), mixed: count(rows, r => r.host === 'mixed'), nights: shifts.length,
    nightRuns: count(rows, r => r.host === 'night'), uncertainNights: count(shifts, s => !s.aligned),
    unknownMode: count(rows, r => r.host === 'unknown'), sent: total(rows, 'sent'), back: total(rows, 'back'),
    expired: total(rows, 'expired'), changed: total(rows, 'changed'),
    thinking: thinking && { count: thinking.length, decided: count(thinking, known) },
  };
  return { from, at, days, totals, rows: all, pulls, suggestions: suggestions(all) };
}
