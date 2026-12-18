// 只读建议。调用者事先核实原件，传 T02 的 decisions / evidence / asOf 和以下同一截点的输入。
// complete 只在全批读取完毕时为 true，读失败不复用旧许可。permissions、reviews 按同一
// goal、criterion、project、chain、object、version 提供 at、seenAt、ref，空数组表示已查且没有。
// permissions 是每项的独立授权和进度摘要。只有 verified + actual + allow 才能建议工作。
// ready 表示已核无在途和依赖，check 表示先查结果，其余等待状态需注明 who / what / checkAt。
// reviews 仅记原件可追溯的复查。suggested 记录上次建议，blocker / method / basis 用于防重复。
// 本模块没有执行、发通知和写入能力。primary 是一个优先建议，items 保留各项原因及回查线索。
import { isDeepStrictEqual } from 'node:util';
import { objectiveReport } from './outcome-evidence.mjs';
import { belongsTo, instant, named, rememberFirst, visible } from './objectives.mjs';

const matches = (scope, row) => ['project', 'chain', 'object', 'version'].every(k => scope[k] === row?.[k]);
const refs = rows => [...new Set(rows.map(r => r.ref))].sort();

function receipt(row) {
  const { order, worker } = row;
  if (!named(worker?.id) || !named(order?.id) || order.child !== worker.id || worker.parent !== order.id ||
      order.id === worker.id || worker.claim !== worker.id) return 'claim-unknown';
  return named(worker.bundle?.artifact) ? 'verify-return' : 'claimed-no-artifact';
}

// T02 已核对同号和同区间的事实。这里仅按当前项归并同次运行的引用，不把步骤 attempts 当新运行。
function recent(rows) {
  const runs = new Map();
  for (const { run } of rows) runs.set([run.start, run.end].join('/'), run);
  return [...runs.values()].sort((a, b) => a.end - b.end || a.start - b.start).slice(-2);
}

const onPlan = (plan, row) => row.goal?.project === plan.goal.project && row.goal.id === plan.goal.id &&
  row.goal.version === plan.goal.version && row.at >= plan.at;
const sameItem = (c, r) => c.id === r.criterion && matches(c, r);

// 已核对的权限摘要按生效时刻取最新值。晚到的旧许可不能盖掉撤回，同刻冲突不放行。
function permissionFor(c, permissions) {
  const rows = permissions.filter(r => sameItem(c, r));
  const last = rows.sort((a, b) => b.at - a.at)[0];
  if (!last || !named(last.ref)) return null;
  const { seenAt, ...facts } = last;
  for (const { seenAt, ...other } of rows)
    if ((other.ref === last.ref || other.at === last.at) && !isDeepStrictEqual(facts, other)) return null;
  return last;
}

// 新版预算是同一目标的总上限。换版、撤回后重开不归零，抬高上限也只增加差额。
function limits(plan, cost, asOf) {
  const stopped = [];
  if (plan.deadline !== null && asOf >= plan.deadline) stopped.push('deadline');
  if (plan.budget.runs !== null && cost.runs >= plan.budget.runs) stopped.push('run-limit');
  if (plan.budget.wallMs !== null && cost.wallMs >= plan.budget.wallMs) stopped.push('time-limit');
  return stopped;
}

// 已核通过与尚未核实的反证可以并存。期外、错版、试跑的线索不推翻实测。
function pendingFailure(c, row) {
  if (!c.pending.includes(row.ref) || row.mode !== 'actual' || row.trust !== 'reported') return false;
  if (c.dimension === 'engineering') return row.source === 'handback' && row.retest?.verdict === 'fail';
  if (row.verdict !== 'fail') return false;
  if (c.dimension === 'acceptance') return row.source === 'owner';
  if (c.dimension === 'adoption') return row.source === 'runtime';
  if (row.source !== 'followup') return false;
  if (!c.window) return true;
  const s = row.coverage;
  if (s === undefined) return c.window.from <= row.at && row.at <= c.window.until;
  if (!instant(s?.from) || !instant(s?.until) || s.from > s.until || s.until > row.at) return true;
  return s.from <= c.window.until && s.until >= c.window.from;
}

// observation 是本次独立核对的原件标识，ref 是引用。重复引用和换名转述不能增加轮次。
// progress 仅接收上游已核实的新签收、依赖解除或关键原件标识。重复报同一原件不算进展。
const progressKinds = ['accepted', 'unblocked', 'evidence'];
const order = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const basis = r => Array.isArray(r.basis) && r.basis.every(named) ? [...new Set(r.basis)].sort() : null;

function reviewHistory(rows, gate) {
  const observations = new Map(), byRef = new Map(), seen = new Set();
  let latest, repeated, failedAt = -1, stale = [];
  for (const row of rows.filter(r => r.trust === 'verified' && r.mode !== 'trial').sort((a, b) => a.at - b.at || order(a.ref, b.ref))) {
    if (row.status !== 'checked') {
      failedAt = row.at;
      continue;
    }
    const { ref, observation, at, seenAt, progress, ...data } = row;
    if (!named(ref) || !named(observation) || !Array.isArray(progress) ||
        progress.some(p => !named(p?.ref) || !progressKinds.includes(p.type))) return { invalid: true };
    const facts = { ...data, basis: basis(row), progress: progress.map(p => [p.type, p.ref]).sort((a, b) =>
      order(a[0], b[0]) || order(a[1], b[1])) };
    if (byRef.has(ref) && byRef.get(ref) !== observation) return { invalid: true };
    byRef.set(ref, observation);
    if (observations.has(observation)) {
      if (!isDeepStrictEqual(facts, observations.get(observation))) return { invalid: true };
      continue;
    }
    if (latest?.at === at) return { invalid: true };
    observations.set(observation, facts);
    const advanced = progress.some(p => !seen.has(p.ref));
    for (const p of progress) seen.add(p.ref);
    if (advanced) {
      stale = [];
      repeated = null;
    } else stale.push(ref);
    if (row.suggested === 'consider-work') repeated = row;
    latest = row;
  }
  if (repeated && ![repeated, gate].every(r => named(r?.method) && named(r.blocker) && basis(r))) return { invalid: true };
  const unchanged = repeated && repeated.method === gate.method && repeated.blocker === gate.blocker &&
    isDeepStrictEqual(basis(repeated), basis(gate));
  return { stale: stale.slice(-2), unchanged, failed: failedAt >= (latest?.at ?? 0) };
}

// settlements 是可选的终结原件，不计作交付。沿用原委托的目标版、标准和实际产物版，
// order / worker 为原单号和子运行号。无单号的在途许可还要用 flightRef 指向许可原件。
// 旧版结束后的交回不再计成绩。结清须严格晚于未结事实和已知反证，且已核实无后续动作。
// 在途许可须有子运行号，缺失时只能用已核实的同单回执补齐。无单号时回执也须带 flightRef。
// 不接收同引用改写，较晚发生的新活动仍需核对。仅回传已用原件的引用。
function settlementProofs(target, records, asOf) {
  if (!Array.isArray(records)) throw Error('委托终结快照无效');
  const index = new Map();
  for (const r of records) {
    if (!visible(r, asOf) || !belongsTo(target, r.goal)) continue;
    if (!named(r.ref)) throw Error('终结原件缺少引用');
    rememberFirst(index, JSON.stringify([r.goal.version, r.ref]), r, '同一终结原件冲突');
  }
  // 先按完整委托身份归组，再核对发生时序。反向转述只触发核对，不算已证实的结果。
  const actual = [...index.values()].filter(r => r.mode === 'actual' && named(r.order) && named(r.worker) &&
    r.order !== r.worker && (r.trust === 'verified' || r.trust === 'reported'));
  const key = (r, parent, child) => JSON.stringify([r.goal.version, r.criterion, r.project,
    r.chain, r.object, r.version, parent, child]);
  const terminal = r => r.status === 'terminated' && r.noFurtherAction === true;
  const adverse = actual.filter(r => !terminal(r) &&
    (r.trust === 'verified' || r.noFurtherAction === false || (named(r.status) && r.status !== 'terminated')));
  const byOrder = Map.groupBy(adverse, r => key(r, r.order, r.worker));
  const objections = (r, parent, child) => (byOrder.get(key(r, parent, child)) ?? []).filter(a => a.at >= r.at);
  const eligible = actual.filter(r => r.trust === 'verified' && terminal(r))
    .map(r => ({ ...r, blockedBy: objections(r, r.order, r.worker) }))
    .sort((a, b) => b.at - a.at || order(a.ref, b.ref));
  return { eligible, objections };
}

// 回执与在途许可共用结清规则。只有严格晚于反证的已核原件才能恢复。
function stillOpen(row, proof, used, conflicts) {
  if (!proof) return true;
  if (proof.blockedBy.length) {
    conflicts.push(proof, ...proof.blockedBy);
    return true;
  }
  used.add(JSON.stringify({ original: row.ref, proof: proof.ref, goalVersion: row.goal.version }));
  return false;
}

function removeSettled(rows, proofs, used, conflicts) {
  return rows.filter(r => {
    if (r.source !== 'handback' || r.mode !== 'actual' || !r.order || !r.worker ||
        r.order.child !== r.worker.id || r.worker.parent !== r.order.id) return true;
    const match = proofs.eligible.find(p => p.goal.version === r.goal.version && p.criterion === r.criterion && matches(r, p) &&
      p.order === r.order.id && p.worker === r.worker.id && p.at > r.at && p.ref !== r.ref);
    if (!match) conflicts.push(...proofs.objections(r, r.order.id, r.worker.id));
    return stillOpen(r, match, used, conflicts);
  });
}

// 一笔通过只消除同一委托同一子运行的旧缺口。引用由 T02 核定，不能靠编号或时间猜测已交回。
function openReceipts(c, rows, proofs) {
  if (c.dimension !== 'engineering') return [];
  const actualPass = c.status === 'met' && rows.some(r => r.mode === 'actual' && c.refs.includes(r.ref));
  const receipts = rows.filter(r => r.source === 'handback' && !(actualPass && r.mode === 'trial'));
  const valid = receipts.filter(r => matches(c, r) && r.trust === 'verified' && c.refs.includes(r.ref));
  return receipts.filter(r => {
    if (valid.some(v => v.order.id === r.order?.id && v.worker.id === r.worker?.id &&
        v.at > r.at && v.version === r.version && v.mode === r.mode)) return false;
    // 工程已交回也不能掩盖同单同刻或更晚出现的实际活动。
    return !valid.includes(r) || (r.mode === 'actual' && proofs.objections(r, r.order.id, r.worker.id).length > 0);
  });
}

const inScope = (c, r) => c.id === r.criterion && c.project === r.project && c.chain === r.chain && c.object === r.object;

// 即使目标已经撤回，曾经核实的在途事实依然需要原单结果。许可更新本身不能结单。
function openFlights(c, permissions, rows, proofs, used, conflicts) {
  const flights = permissions.filter(p => sameItem(c, p) && p.state === 'in-flight' &&
    p.mode === 'actual' && p.trust === 'verified' && named(p.ref));
  return flights.filter(f => {
    // 终结记录不得为自己证明子运行身份。原许可缺失的编号只能从已核的双向原单链补齐。
    const same = rows.filter(r => r.source === 'handback' && r.mode === 'actual' && r.trust === 'verified' &&
      named(r.order?.id) && named(r.worker?.id) && r.order.child === r.worker.id && r.worker.parent === r.order.id &&
      (named(f.order) ? r.order.id === f.order : r.flightRef === f.ref) && (!named(f.worker) || r.worker.id === f.worker));
    const worker = named(f.worker) ? f.worker : same[0]?.worker.id;
    if (!worker || same.some(r => r.worker.id !== worker || r.order.id !== same[0].order.id)) return true;
    if (same.some(r => c.refs.includes(r.ref) && r.at > f.at)) return false;
    // 无单号时必须显式追到许可原件。做错产物版时用同单同子运行的原件核对实际版。
    const proof = proofs.eligible.find(p => p.goal.version === f.goal.version && inScope(c, p) &&
      (named(f.order) ? p.order === f.order : p.flightRef === f.ref && same.every(r => r.order.id === p.order)) &&
      worker === p.worker && p.at > f.at && p.ref !== f.ref &&
      (p.version === f.version || same.some(r => r.version === p.version)));
    return stillOpen(f, proof, used, conflicts);
  });
}

function priorChecks(report, evidence, permissions, proofs, used) {
  const items = [];
  for (const { plan, criteria, endedBy } of report.versions) {
    if (!endedBy) continue;
    const prior = permissions.filter(r => onPlan(plan, r));
    for (const c of criteria) {
      if (!c.required || c.dimension !== 'engineering') continue;
      const rows = evidence.filter(r => onPlan(plan, r) && inScope(c, r) && r.mode === 'actual' && r.source === 'handback');
      const conflicts = [];
      const open = removeSettled(openReceipts(c, rows, proofs), proofs, used, conflicts);
      const flights = openFlights(c, prior, rows, proofs, used, conflicts);
      if (!open.length && !flights.length) continue;
      const { project, chain, object, version } = c;
      items.push({ project, chain, object, version, criterion: c.id, goalVersion: plan.goal.version,
        status: 'missing', kind: 'verify-original', check: 'verify-original',
        reasons: conflicts.length ? ['prior-delegation', 'settlement-conflict'] : ['prior-delegation'],
        refs: refs([...open, ...flights, ...conflicts]) });
    }
  }
  return items;
}

// 步骤重试不影响连续性。封存耗尽原件按不同区间归并，打断连续性须明确独立。
// 同期重叠、原因不明、来源未核均先回查，不能默认为一次新机会。
function checkRuns(c, matching, receipts, plan, missing, stop) {
  const attempts = matching.filter(r => r.trust === 'verified' && r.source === 'development');
  const runs = recent(attempts.filter(r => r.run.start >= plan.at && r.mode === 'actual'));
  if (matching.length && !runs.length && !receipts.length) missing.push('check-run');
  if (runs.at(-1)?.status === 'completed' && c.status === 'missing') missing.push('check-proof');
  const latest = runs.at(-1)?.end ?? -1;
  const excluded = attempts.some(r => (r.mode !== 'actual' || r.run.start < plan.at) && r.at >= latest);
  const uncertain = runs.some(r => r.independent !== true &&
    !(r.independent === undefined && r.status === 'stopped' && r.reason === 'fix-limit'));
  if (uncertain) missing.push('unknown-run');
  if (runs.some(r => r.status === 'stopped' && !['fix-limit', 'retry', 'review-failed'].includes(r.reason)))
    missing.push('unknown-termination');
  if (runs.length === 2 && !uncertain) {
    if (runs[0].end > runs[1].start) missing.push('overlapping-runs');
    else if (runs.every(r => r.status === 'stopped' && r.reason === 'fix-limit')) stop.push('fix-limit');
  }
  // 只有不合格的近况时不据此放行。不得遮住后续合规运行、已核停止条件。
  if (excluded && !stop.length) missing.push('ineligible-run');
}

function assess(c, rows, gate, reviews, context) {
  const { cost, limits, asOf, plan, proofs, used, permissions } = context;
  const { id: criterion, project, object, chain, version } = c;
  const conflicts = [];
  const flights = c.dimension === 'engineering' ? openFlights(c, permissions, rows, proofs, used, conflicts) : [];
  const open = openReceipts(c, rows, proofs);
  const receipts = removeSettled(open, proofs, used, conflicts);
  const settled = new Set(open.filter(r => !receipts.includes(r)).map(r => r.ref));
  rows = rows.filter(r => !settled.has(r.ref));
  const item = { criterion, project, object, chain, version, refs: refs([...rows, ...flights, ...conflicts]),
    pending: c.pending.filter(ref => !settled.has(ref)), permission: gate?.ref ?? null };
  const matching = rows.filter(r => matches(c, r));
  const unresolved = matching.some(r => pendingFailure(c, r));
  if (c.status === 'met' && !unresolved && !receipts.length && !flights.length) return null;
  const forbidden = [], missing = [], stop = [...limits], waiting = [];
  if (gate?.decision !== 'allow' || gate.trust !== 'verified' || gate.mode !== 'actual') forbidden.push('no-permission');
  if (gate?.validUntil !== undefined && (!instant(gate.validUntil) || asOf >= gate.validUntil)) forbidden.push('expired');
  if (!cost.complete) missing.push('incomplete-cost');
  if (c.status === 'conflict') missing.push('conflict');
  if (conflicts.length) missing.push('settlement-conflict');
  if (unresolved) missing.push('pending-counterevidence');
  if (c.dimension !== 'engineering' && c.status !== 'met' && !['owner', 'in-flight', 'dependency'].includes(gate?.state))
    missing.push('check-' + c.dimension);
  const wrong = rows.some(r => !matches(c, r)) || receipts.some(r =>
    [r.worker?.bundle, r.retest].some(part => part && !matches(c, part)));
  if (wrong) missing.push('version-mismatch');
  if (flights.some(f => gate?.state !== 'in-flight' || (f.ref !== gate.ref && (!f.order || f.order !== gate.order))))
    missing.push('unresolved-delegation');
  const unfinished = receipts.filter(r => !(gate?.state === 'in-flight' && gate.order === r.order?.id &&
    r.trust === 'verified' && r.mode === 'actual' && r.order?.status === 'running' && r.worker?.status === 'running' &&
    receipt(r) === 'claimed-no-artifact'));
  missing.push(...new Set(unfinished.map(r => r.trust === 'verified' ? receipt(r) : 'unverified-return').sort()));
  // 已经交齐时只追未核委托，不再推断下一次开发运行的资格。
  if (c.dimension === 'engineering' && c.status !== 'met') checkRuns(c, matching, receipts, plan, missing, stop);
  if (['owner', 'in-flight', 'dependency'].includes(gate?.state)) {
    const w = gate.wait;
    if (named(w?.who) && named(w?.what) && instant(w?.checkAt) && w.checkAt > asOf) {
      waiting.push(gate.state);
      item.wait = { who: w.who, what: w.what, checkAt: w.checkAt };
    } else missing.push('check-wait');
  } else if (gate && gate.state !== 'ready') missing.push('check-result');

  const history = reviewHistory(reviews, gate);
  if (history.invalid) missing.push('review-conflict');
  else {
    if (history.failed) missing.push('review-unavailable');
    item.reviewRefs = history.stale;
    if (history.stale.length === 2) stop.push('no-progress');
    if (history.unchanged) {
      waiting.push('unchanged');
      item.wait ??= { who: 'reviewer', what: 'new-evidence-or-method', on: 'facts-change' };
    }
  }
  const change = stop.includes('fix-limit') || stop.includes('no-progress');
  if (stop.length) item.resume = [
    ...(limits.length ? ['confirm-limits'] : []),
    ...(change ? ['reduce-scope', 'change-method', 'abandon'] : [])
  ];
  item.reasons = [...forbidden, ...missing, ...stop, ...waiting];
  if (missing.length) item.check = wrong ? 'verify-version' : receipts.length || flights.length ? 'verify-original' : 'verify-result';
  if (forbidden.length) return { ...item, status: 'forbidden', kind: 'no-action' };
  if (missing.length) return { ...item, status: 'missing', kind: item.check };
  if (stop.length) return { ...item, status: 'stop', kind: change ? 'change-approach' : 'check-limits' };
  if (waiting.length) return { ...item, status: 'wait', kind: 'wait' };
  return { ...item, status: 'ready', kind: 'consider-work', reasons: ['within-scope'] };
}

function outcome(primary, items = [], report) {
  const current = report?.versions.at(-1);
  const candidates = primary.status === 'ready' ? items.filter(i => i.status === 'ready').slice(0, 3) : [];
  return { status: primary.status, primary, candidates, items, settlements: report?.settlements ?? [], active: report?.active ?? null, planRef: current?.plan.ref ?? null,
    investment: report?.investment ?? null, results: current?.results ?? null };
}

const unknown = reason => outcome({ status: 'missing', kind: 'verify-input', reasons: [reason], refs: [] });

export function goalNext(target, snapshot) {
  if (snapshot?.complete !== true || !Array.isArray(snapshot.permissions) || !Array.isArray(snapshot.reviews))
    return unknown('incomplete-input');
  let report, rows, permissions, reviews, prior, proofs;
  const used = new Set();
  const { asOf } = snapshot;
  try {
    report = objectiveReport(target, snapshot);
    const { settlements = [] } = snapshot;
    proofs = settlementProofs(target, settlements, asOf);
    const evidence = snapshot.evidence.filter(r => visible(r, asOf));
    const gates = snapshot.permissions.filter(r => visible(r, asOf));
    prior = priorChecks(report, evidence, gates, proofs, used);
    if (report.active === null) {
      report.settlements = [...used].sort().map(s => JSON.parse(s));
      const ended = report.versions.at(-1)?.endedBy;
      if (!ended) return unknown('no-confirmation');
      return outcome({ status: 'forbidden', kind: 'no-action', reasons: [report.state], refs: [ended.ref] }, prior, report);
    }
    const { plan } = report.versions.at(-1);
    const include = r => visible(r, asOf) && onPlan(plan, r);
    rows = evidence.filter(r => onPlan(plan, r));
    permissions = gates.filter(r => onPlan(plan, r));
    reviews = snapshot.reviews.filter(include);
  } catch {
    return unknown('invalid-input');
  }
  const { plan, criteria } = report.versions.at(-1);
  const stopped = limits(plan, report.investment, asOf);
  const context = { plan, cost: report.investment, limits: stopped, asOf, proofs, permissions, used };
  const items = criteria.filter(c => c.required).map(c => {
    const scoped = rows.filter(r => inScope(c, r));
    const item = assess(c, scoped, permissionFor(c, permissions), reviews.filter(r => sameItem(c, r)), context);
    // 旧单独立列出。即使改了标准、产物版或执行链，也不给同一项目对象开第二次工。
    if (item?.status === 'ready' && prior.some(i => i.project === c.project && i.object === c.object)) return null;
    return item;
  }).filter(Boolean);
  items.unshift(...prior);
  report.settlements = [...used].sort().map(s => JSON.parse(s));
  if (!items.length && !report.investment.complete) return outcome({
    status: 'missing', kind: 'verify-investment', reasons: ['incomplete-cost'],
    refs: [...new Set(report.investment.pending.flatMap(p => p.refs))].sort()
  }, [], report);
  // 不同项分别判断，禁止一项不能隐藏另一项可独立核对的原件。
  for (const status of ['stop', 'missing', 'ready', 'wait', 'forbidden']) {
    const primary = items.find(i => i.status === status);
    if (primary) return outcome(primary, items, report);
  }
  return outcome({ status: 'stop', kind: 'submit-for-acceptance', reasons: ['satisfied', ...stopped],
    refs: [...new Set(criteria.filter(c => c.required).flatMap(c => c.refs))].sort() }, [], report);
}
