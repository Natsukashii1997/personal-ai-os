// 纯计算。调用方提供已分清原件与转述的完整快照，不能把用户输入直接标成 verified。
// owner + verified 要求上游已核验本人验收原件和出处。AI 总结、转述只能标 reported。
// 此处不鉴别自然语言或认证身份。T03 须先查 active 及 investment.complete，不能从小计推断预算有余。
// goal 指向目标版本。project / chain / object / version 指向具体交付物，criterion 指向单条标准。
import { isDeepStrictEqual } from 'node:util';
import { deliveryCost } from '../verify/delivery-cost.mjs';
import { belongsTo, dimensions, instant, named, objectiveAt, rememberFirst, visible } from './objectives.mjs';

const fields = ['project', 'chain', 'object', 'version'];
const inScope = (c, r) => c.id === r.criterion && c.project === r.project && c.chain === r.chain && c.object === r.object;
const matches = (c, row) => fields.every(k => c[k] === row?.[k]);
const key = (...values) => JSON.stringify(values);
const ordered = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const iso = n => new Date(n).toISOString();
const sources = new Map([
  ['development', 'engineering'], ['handback', 'engineering'],
  ['runtime', 'adoption'], ['owner', 'acceptance'], ['followup', 'quality']
]);

// 只接受实际开发子运行。计时、裁决、步骤重试沿用原交付核算。父运行和等待不叠加。
function development(row) {
  const r = row.run;
  if (!named(r?.id) || r.item !== row.object || !instant(r.start) || r.start >= r.end || r.end !== row.at ||
      !['stopped', 'completed'].includes(r.status) || !Array.isArray(r.steps) || !r.steps.length)
    throw Error('开发运行缺少身份、步骤或时间');
  const reviews = [];
  for (const [name, a, b, attempts, verdict] of r.steps) {
    if (!named(name) || !instant(a) || !instant(b) || a < r.start || b < a || b > r.end ||
        !Number.isSafeInteger(attempts) || attempts < 1) throw Error('开发步骤无效');
    if (/^review-\d/.test(name)) reviews.push({ end: b, verdict });
  }
  const last = reviews.reduce((t, x) => Math.max(t, x.end), -1);
  const p = r.proof;
  if (r.status !== 'completed' || !reviews.length || reviews.some(x => x.end === last && x.verdict !== 'pass') ||
      p?.reviewed !== row.version || p.merged !== row.version || !named(p.commit) || p.commit !== p.checked)
    return 'missing';
  return p.checks === 'passing' ? 'met' : p.checks === 'failing' ? 'unmet' : 'missing';
}

function handback(row) {
  const { order, worker: w, retest } = row;
  const b = w?.bundle;
  if (!named(order?.id) || !named(w?.id) || order.id === w.id || w.parent !== order.id || order.child !== w.id ||
      w.id !== w.claim || order.status !== 'completed' || order.outcome !== 'completed' ||
      w.status !== 'completed' || !matches(row, b) || !matches(row, retest) ||
      !named(b.artifact) || b.artifact !== retest.artifact || !named(b.author) ||
      !named(retest.reviewer) || b.author === retest.reviewer) return 'missing';
  return verdict(retest.verdict);
}

const verdict = v => v === 'pass' ? 'met' : v === 'fail' ? 'unmet' : 'missing';

// 质量必须有事前约定的观察时段。期内已发生的明确失败立即生效。
// 通过须由同一份已核原件覆盖全期。可见性保证 coverage.until ≤ at ≤ seenAt ≤ asOf。
function quality(row, window) {
  if (!window) return 'missing';
  const { from, until } = window;
  if (row.verdict === 'fail') return from <= row.at && row.at <= until ? 'unmet' : 'missing';
  const span = row.coverage;
  return row.verdict === 'pass' && instant(span?.from) && instant(span?.until) &&
    span.from <= from && until <= span.until && span.until <= row.at ? 'met' : 'missing';
}

// 资格按发生时间核对。开发在版本结束前已开工的允许补交；委托交回没有开工时间，保守按交回时点。
// 采用、本人验收和后续质量独立保留旧版事实，不会重开目标或结转到新版。
function timing(row, plan, endedBy) {
  if (row.at < plan.at) return 'before-confirmation';
  if (!endedBy) return;
  if (row.source === 'development' && row.run?.start >= endedBy.at) return 'started-after-end';
  if (row.source === 'handback' && row.at >= endedBy.at) return 'handback-after-end';
}

function judge(row, criterion, plan, endedBy) {
  if (row.trust !== 'verified') return 'missing';
  const engineering = row.source === 'development' ? development(row) : null;
  if (criterion.version !== row.version || sources.get(row.source) !== criterion.dimension) return 'missing';
  if (timing(row, plan, endedBy)) return 'missing';
  if (engineering) return row.run.start < plan.at ? 'missing' : engineering;
  if (row.source === 'handback') return handback(row);
  if (row.mode !== 'actual') return 'missing';
  return row.source === 'followup' ? quality(row, criterion.window) : verdict(row.verdict);
}

// 同一运行只计一次。换编号且同项同区间时须核对全部事实，冲突不得选一份继续核算。
function investment(rows, asOf) {
  const ids = new Map(), intervals = new Map();
  let complete = true;
  for (const row of rows) {
    if (row.source !== 'development') continue;
    if (row.trust !== 'verified') {
      complete = false;
      continue;
    }
    const { id, steps, ...run } = row.run;
    const facts = { ...run, goal: row.goal, mode: row.mode, version: row.version,
      steps: steps.toSorted(([a], [b]) => ordered(a, b)) };
    const identity = key(row.project, row.chain, id);
    const interval = key(row.project, row.chain, row.object, run.start, run.end);
    for (const [index, k] of [[ids, identity], [intervals, interval]]) {
      if (index.has(k) && !isDeepStrictEqual(index.get(k), facts)) throw Error('运行副本冲突');
      index.set(k, facts);
    }
  }
  // 复合键只用于归并。给旧计时器分配本次计算内唯一、格式合法的编号。
  const nodes = [...intervals.values()].map((r, index) => ({
    run: { runId: 'local-' + index, workflow: 'paios-dev', status: r.status, startedAt: iso(r.start), endedAt: iso(r.end) },
    steps: r.steps.map(([name, a, b, attempts, result]) => ({
      name, kind: 'agent', status: 'completed', startedAt: iso(a), endedAt: iso(b), attempts, result: { verdict: result }
    }))
  }));
  const { total } = deliveryCost({ nodes, nights: [] }, asOf);
  const wallMs = [...intervals.values()].reduce((n, r) => n + r.end - r.start, 0);
  if (total.unknownTime || total.attemptsUnknown || !Number.isSafeInteger(wallMs) || !Number.isSafeInteger(total.knownMs))
    throw Error('投入不完整');
  return { complete, runs: nodes.length, wallMs, agentMs: total.knownMs, returned: total.returned, fixes: total.fixes };
}

function check(c, rows, plan, endedBy) {
  if (!c.required) return { ...c, status: 'excluded', refs: [], pending: [] };
  const refs = new Set(), pending = new Set(), answers = new Set();
  for (const row of rows) {
    if (!inScope(c, row)) continue;
    const result = judge(row, c, plan, endedBy);
    if (result === 'missing') pending.add(row.ref);
    else {
      refs.add(row.ref);
      answers.add(result);
    }
  }
  const status = answers.size > 1 ? 'conflict' : [...answers][0] ?? 'missing';
  return { ...c, status, refs: [...refs].sort(), pending: [...pending].sort() };
}

function summarize(criteria) {
  if (!criteria.length) return 'unknown';
  const states = new Set(criteria.map(c => c.status));
  for (const status of ['conflict', 'unmet', 'missing', 'met']) if (states.has(status)) return status;
  return 'excluded';
}

// 不推断下一步。缺证保留所缺对象与版本。决定不完整或快照损坏时抛错，调用方不可当成空批。
// 已撤回或换版的结果仍可追溯，旧版在途投入照计，但不能变成新版的成绩。
export function objectiveReport(target, { decisions, evidence, asOf }) {
  const history = objectiveAt(target, decisions, asOf);
  if (!Array.isArray(evidence)) throw Error('结果快照不完整');
  const records = new Map();
  for (const row of evidence) {
    if (!visible(row, asOf) || !belongsTo(target, row.goal)) continue;
    if (![row.criterion, row.ref, ...fields.map(k => row[k])].every(named) ||
        !sources.has(row.source) || !['verified', 'reported'].includes(row.trust) ||
        !['actual', 'trial'].includes(row.mode)) throw Error('证据身份、来源或可信程度缺失');
    const id = key(row.project, row.chain, row.ref, row.criterion, row.goal.version);
    rememberFirst(records, id, row, '同一证据引用冲突');
  }
  const spent = [];
  const versions = history.versions.map(({ plan, endedBy }) => {
    const scoped = [...records.values()].filter(r => r.goal.version === plan.goal.version &&
      plan.criteria.some(c => c.required && inScope(c, r) && (r.source !== 'development' || c.dimension === 'engineering')));
    // 确认前已结束的记录只供回查，不能据此倒推归属或扣减新预算。
    const rows = scoped.filter(r => r.at >= plan.at);
    // 做错产物版本仍然消耗了原目标预算。只在逐条判定时检查产物版本。
    const criteria = plan.criteria.map(c => check(c, rows, plan, endedBy));
    spent.push(...rows);
    const results = Object.fromEntries(dimensions.map(d => [d, summarize(criteria.filter(c => c.dimension === d))]));
    // 留查证线索，不把原始步骤、委托正文或交付物带入结果。
    const trace = scoped.map(row => {
      const { project, chain, object, version, criterion, ref, source, trust, mode, at, seenAt } = row;
      const reason = timing(row, plan, endedBy);
      return { project, chain, object, version, criterion, ref, source, trust, mode, at, seenAt, ...(reason && { reason }) };
    }).sort((a, b) => a.at - b.at || ordered(key(a), key(b)));
    return { plan, endedBy, criteria, results, trace, investment: investment(rows, asOf) };
  });
  return { ...history, versions, investment: investment(spent, asOf) };
}
