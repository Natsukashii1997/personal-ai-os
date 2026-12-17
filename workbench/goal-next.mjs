// 纯建议。调用者提供同一时点的完整快照，核实来源及权限，不注册执行入口。
import { isDeepStrictEqual } from 'node:util';
import { objectiveReport } from './outcome-evidence.mjs';
import { instant, named, visible } from './objectives.mjs';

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
    if (other.at === last.at && !isDeepStrictEqual(facts, other)) return null;
  return last;
}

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
  const s = row.coverage;
  if (!instant(s?.from) || !instant(s?.until) || s.from > s.until || s.until > row.at) return true;
  return s.from <= c.window.until && s.until >= c.window.from;
}

function assess(c, rows, gate, cost, limits, asOf, plan) {
  const { id: criterion, project, object, chain, version } = c;
  const item = { criterion, project, object, chain, version, refs: refs(rows), pending: c.pending, permission: gate?.ref ?? null };
  const matching = rows.filter(r => matches(c, r));
  const unresolved = matching.some(r => pendingFailure(c, r));
  if (c.status === 'met' && !unresolved) return null;
  const forbidden = [], missing = [], stop = [...limits], waiting = [];
  if (gate?.decision !== 'allow') forbidden.push('no-permission');
  if (!cost.complete) missing.push('incomplete-cost');
  if (c.status === 'conflict') missing.push('conflict');
  if (unresolved) missing.push('pending-counterevidence');
  if (c.dimension !== 'engineering' && c.status !== 'met' && !['owner', 'in-flight', 'dependency'].includes(gate?.state))
    missing.push('check-' + c.dimension);
  const facts = matching.filter(r => r.trust === 'verified');
  const receipts = matching.filter(r => r.source === 'handback' && c.dimension === 'engineering');
  const wrong = (!matching.length && rows.length) || receipts.some(r =>
    [r.worker?.bundle, r.retest].some(part => part && !matches(c, part)));
  if (wrong) missing.push('version-mismatch');
  missing.push(...new Set(receipts.map(r => r.trust === 'verified' ? receipt(r) : 'unverified-return').sort()));
  const attempts = facts.filter(r => r.source === 'development' && c.dimension === 'engineering');
  const runs = recent(attempts.filter(r => r.run.start >= plan.at && r.mode === 'actual'));
  if (c.dimension === 'engineering' && matching.length && !runs.length && !receipts.length) missing.push('check-run');
  if (runs.at(-1)?.status === 'completed' && c.status === 'missing') missing.push('check-proof');
  if (runs.some(r => r.status === 'stopped' && !['fix-limit', 'retry', 'review-failed'].includes(r.reason)))
    missing.push('unknown-termination');
  if (runs.length === 2) {
    if (runs[0].end > runs[1].start) missing.push('overlapping-runs');
    else if (runs.every(r => r.status === 'stopped' && r.reason === 'fix-limit')) stop.push('fix-limit');
  }
  if (['owner', 'in-flight', 'dependency'].includes(gate?.state)) {
    const w = gate.wait;
    if (named(w?.who) && named(w?.what) && instant(w?.checkAt) && w.checkAt > asOf) {
      waiting.push(gate.state);
      item.wait = { who: w.who, what: w.what, checkAt: w.checkAt };
    } else missing.push('check-wait');
  } else if (gate?.state !== 'ready') missing.push('check-result');

  item.reasons = [...forbidden, ...missing, ...stop, ...waiting];
  if (forbidden.length) return { ...item, status: 'forbidden', kind: 'no-action' };
  if (missing.length) return { ...item, status: 'missing', kind: wrong ? 'verify-version' : receipts.length ? 'verify-original' : 'verify-result' };
  if (stop.length) return { ...item, status: 'stop', kind: stop.includes('fix-limit') ? 'change-approach' : 'check-limits' };
  if (waiting.length) return { ...item, status: 'wait', kind: 'wait' };
  return { ...item, status: 'ready', kind: 'consider-work', reasons: ['within-scope'] };
}

function outcome(primary, items = [], report) {
  const current = report?.versions.at(-1);
  return { status: primary.status, primary, items, active: report?.active ?? null,
    investment: report?.investment ?? null, results: current?.results ?? null };
}

const unknown = reason => outcome({ status: 'missing', kind: 'verify-input', reasons: [reason], refs: [] });

export function goalNext(target, snapshot) {
  if (snapshot?.complete !== true || !Array.isArray(snapshot.permissions) || !Array.isArray(snapshot.reviews))
    return unknown('incomplete-input');
  let report, rows, permissions;
  const { asOf } = snapshot;
  try {
    report = objectiveReport(target, snapshot);
    if (report.active === null) {
      const ended = report.versions.at(-1)?.endedBy;
      if (!ended) return unknown('no-confirmation');
      return outcome({ status: 'forbidden', kind: 'no-action', reasons: [report.state], refs: [ended.ref] }, [], report);
    }
    const { plan } = report.versions.at(-1);
    const include = r => visible(r, asOf) && onPlan(plan, r);
    rows = snapshot.evidence.filter(include);
    permissions = snapshot.permissions.filter(include);
  } catch {
    return unknown('invalid-input');
  }
  const { plan, criteria } = report.versions.at(-1);
  const stopped = limits(plan, report.investment, asOf);
  const items = criteria.filter(c => c.required).map(c => {
    const scoped = rows.filter(r => c.id === r.criterion && c.project === r.project && c.chain === r.chain && c.object === r.object);
    return assess(c, scoped, permissionFor(c, permissions), report.investment, stopped, asOf, plan);
  }).filter(Boolean);
  if (!items.length && !report.investment.complete) return outcome({
    status: 'missing', kind: 'verify-investment', reasons: ['incomplete-cost'],
    refs: [...new Set(report.investment.pending.flatMap(p => p.refs))].sort()
  }, [], report);
  // 不同项分别判断，禁止一项不能隐藏另一项可独立核对的原件。
  for (const status of ['stop', 'missing', 'ready', 'wait', 'forbidden']) {
    const primary = items.find(i => i.status === status);
    if (primary) return outcome(primary, items, report);
  }
  return outcome({ status: 'stop', kind: 'submit-for-acceptance', reasons: ['satisfied'], refs: refs(rows) }, [], report);
}
