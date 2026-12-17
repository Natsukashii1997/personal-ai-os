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
  const span = row.coverage;
  // fail 的 coverage 是已核实的故障持续区间，不是排查范围。无区间时才把 at 当作发生时点。
  if (row.verdict === 'fail') {
    if (span === undefined) return from <= row.at && row.at <= until ? 'unmet' : 'missing';
    if (!instant(span?.from) || !instant(span?.until) || span.from > span.until || span.until > row.at)
      return 'uncertain';
    return span.from <= until && span.until >= from ? 'unmet' : 'missing';
  }
  return row.verdict === 'pass' && instant(span?.from) && instant(span?.until) &&
    span.from <= from && until <= span.until && span.until <= row.at ? 'met' : 'missing';
}

// 资格按发生时间核对。开发在版本结束前已开工的允许补交；委托交回没有开工时间，保守按交回时点。
// 采用、本人验收和后续质量独立保留旧版事实，不会重开目标或结转到新版。
function exclusion(row, criterion, plan, endedBy) {
  if (row.at < plan.at) return 'before-confirmation';
  if (row.source === 'development') {
    if (row.run?.start < plan.at) return 'started-before-confirmation';
    if (endedBy && row.run?.start >= endedBy.at) return 'started-after-end';
  }
  if (endedBy && row.source === 'handback' && row.at >= endedBy.at) return 'handback-after-end';
  if (criterion.version !== row.version) return 'version-mismatch';
}

function judge(row, criterion, plan, endedBy) {
  if (row.trust !== 'verified') return 'missing';
  const engineering = row.source === 'development' ? development(row) : null;
  if (sources.get(row.source) !== criterion.dimension || exclusion(row, criterion, plan, endedBy)) return 'missing';
  if (engineering) return engineering;
  if (row.source === 'handback') return handback(row);
  if (row.mode !== 'actual') return 'missing';
  return row.source === 'followup' ? quality(row, criterion.window) : verdict(row.verdict);
}

// 先按范围和原运行起止定位，再比对事实。仅靠同一时段不能替另一个运行补证。
function runKey(row) {
  const r = row.run;
  const range = instant(r?.start) && r.start < row.at && r.end === row.at ? [r.start, r.end] : [row.ref];
  return key(row.goal.version, row.project, row.chain, row.object, row.version, ...range);
}

const runIdentity = row => key(row.project, row.chain, row.run?.id);
const sortedSteps = steps => Array.isArray(steps) ? steps.toSorted(([a], [b]) => ordered(a, b)) : steps;

function confirms(report, proof) {
  if (report.source !== 'development' || proof.source !== 'development' ||
      !named(report.run?.id) || !named(proof.run?.id)) return false;
  const { ref: oldRef, trust: reported, seenAt: seen, run: before, ...claim } = report;
  const { ref: newRef, trust: verified, seenAt: checked, run: after, ...record } = proof;
  if (!isDeepStrictEqual(claim, record)) return false;
  // 换编号须全部运行事实吻合。同一引用绝不允许变更编号。
  if (before.id !== after.id) {
    return oldRef !== newRef && isDeepStrictEqual({ ...before, id: after.id, steps: sortedSteps(before.steps) },
      { ...after, steps: sortedSteps(after.steps) });
  }
  // 同编号、同结束时点允许补齐转述缺失的事实。已提供的步骤、裁决和证明必须逐项相符。
  const { steps, proof: partial, ...known } = before;
  if (steps != null && !isDeepStrictEqual(sortedSteps(steps), sortedSteps(after.steps))) return false;
  if (partial != null && (typeof partial !== 'object' || Array.isArray(partial) ||
      !Object.entries(partial).every(([k, v]) => isDeepStrictEqual(after.proof?.[k], v)))) return false;
  return Object.entries(known).every(([k, v]) => isDeepStrictEqual(after[k], v));
}

// 原日志和追溯保留两条。核算和标准共用同一个补证结果。
// 先查原编号；若原编号另有不相容的已核事实，不能拿同时段的另一个编号冲销它。
function reconcile(rows) {
  const verified = rows.filter(r => r.source === 'development' && r.trust === 'verified');
  const byId = Map.groupBy(verified, runIdentity), byRange = Map.groupBy(verified, runKey);
  return rows.filter(r => {
    if (r.source !== 'development' || r.trust !== 'reported') return true;
    const candidates = byId.get(runIdentity(r)) ?? byRange.get(runKey(r));
    return !candidates?.some(proof => confirms(r, proof));
  });
}

// 同一运行只计一次。换编号且同项同区间时须核对全部事实，冲突不得选一份继续核算。
function investment(rows, asOf) {
  const ids = new Map(), intervals = new Map();
  const open = new Map();
  for (const row of rows) {
    if (row.source !== 'development') continue;
    if (row.trust !== 'verified') {
      const id = runKey(row);
      const { project, chain, object, version } = row;
      if (!open.has(id)) open.set(id, { goalVersion: row.goal.version, project, chain, object, version, refs: new Set() });
      open.get(id).refs.add(row.ref);
      continue;
    }
    const { id, steps, ...run } = row.run;
    const facts = { ...run, goal: row.goal, mode: row.mode, version: row.version,
      steps: sortedSteps(steps) };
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
  // 一项对应一个待核运行的线索。按已知区间归组，缺区间只按引用列出，不推算其时长。
  const pending = [...open.keys()].sort().map(id => {
    const item = open.get(id);
    return { ...item, refs: [...item.refs].sort() };
  });
  return { complete: pending.length === 0, pending, runs: nodes.length, wallMs, agentMs: total.knownMs, returned: total.returned, fixes: total.fixes };
}

function check(c, rows, plan, endedBy) {
  if (!c.required) return { ...c, status: 'excluded', refs: [], pending: [] };
  const refs = new Set(), pending = new Set(), answers = new Set();
  let uncertain = false;
  for (const row of rows) {
    if (!inScope(c, row)) continue;
    const result = judge(row, c, plan, endedBy);
    if (result === 'uncertain') uncertain = true;
    if (result === 'missing' || result === 'uncertain') pending.add(row.ref);
    else {
      refs.add(row.ref);
      answers.add(result);
    }
  }
  // 故障区间本身不可信时不报通过，也不把它算成已经证实的反例。
  const status = answers.size > 1 ? 'conflict' : answers.has('unmet') ? 'unmet' :
    uncertain || !answers.has('met') ? 'missing' : 'met';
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
    // 同引用仅开发转述允许追加原件。先按可信度各取最早可见副本，避免倒序输入改变结论。
    if (!records.has(id)) records.set(id, new Map());
    rememberFirst(records.get(id), row.trust, row, '同一证据引用冲突');
  }
  const visibleRows = [];
  for (const group of records.values()) {
    const report = group.get('reported'), proof = group.get('verified');
    if (report && proof && (proof.seenAt < report.seenAt || !confirms(report, proof))) throw Error('同一证据引用冲突');
    visibleRows.push(...group.values());
  }
  const effective = new Set(reconcile(visibleRows));
  const spent = [];
  const versions = history.versions.map(({ plan, endedBy }) => {
    const scoped = visibleRows.filter(r => r.goal.version === plan.goal.version &&
      plan.criteria.some(c => c.required && inScope(c, r) && (r.source !== 'development' || c.dimension === 'engineering')));
    // 确认前已结束的记录只供回查，不能据此倒推归属或扣减新预算。
    const rows = scoped.filter(r => r.at >= plan.at && effective.has(r));
    // 做错产物版本仍然消耗了原目标预算。只在逐条判定时检查产物版本。
    const criteria = plan.criteria.map(c => check(c, rows, plan, endedBy));
    spent.push(...rows);
    const results = Object.fromEntries(dimensions.map(d => [d, summarize(criteria.filter(c => c.dimension === d))]));
    // 留查证线索，不把原始步骤、委托正文或交付物带入结果。
    const trace = scoped.map(row => {
      const { project, chain, object, version, criterion, ref, source, trust, mode, at, seenAt } = row;
      const reason = exclusion(row, plan.criteria.find(c => c.id === criterion), plan, endedBy);
      return { project, chain, object, version, criterion, ref, source, trust, mode, at, seenAt, ...(reason && { reason }) };
    }).sort((a, b) => a.at - b.at || a.seenAt - b.seenAt || ordered(key(a), key(b)));
    return { plan, endedBy, criteria, results, trace, investment: investment(rows, asOf) };
  });
  return { ...history, versions, investment: investment(spent, asOf) };
}
