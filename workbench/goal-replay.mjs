// 只读。上游提供核实过的身份、权限及首次可见时间。本模块不授予权限或执行建议。
import { createHash } from 'node:crypto';
import { belongsTo, instant, named, visible } from './objectives.mjs';
import { goalNext } from './goal-next.mjs';
import { objectiveReport } from './outcome-evidence.mjs';

const actions = new Map(Object.entries({
  'consider-work': '按已核范围考虑推进', 'no-action': '禁止开工，保留原单核查', wait: '等待并按约复查',
  'verify-version': '核对原单和实际产物版', 'verify-original': '回查原委托，不重派',
  'verify-investment': '补齐历史投入依据', 'verify-result': '核实尚缺结果', 'verify-input': '核对输入和确认出处',
  'check-limits': '核实预算与期限', 'change-approach': '暂停，缩小范围或换做法',
  'submit-for-acceptance': '提交验收，等待本人确认'
}));

function describe(report, result) {
  const { primary, items } = result;
  const criteria = (report.versions.at(-1)?.criteria ?? []).map(c => ({
    id: c.id, version: c.version, description: c.description, dimension: c.dimension,
    status: c.status, refs: c.refs, pending: c.pending
  }));
  const refs = new Set([result.planRef, ...primary.refs, ...items.flatMap(i => [i.permission, ...i.refs, ...(i.reviewRefs ?? [])]),
    ...criteria.flatMap(c => [...c.refs, ...c.pending]), ...result.settlements.flatMap(s => [s.original, s.proof])]);
  const blockers = items.flatMap(i => i.status === 'ready' ? [] :
    [{ criterion: i.criterion, version: i.goalVersion ?? result.active, reasons: i.reasons, refs: i.refs }]);
  return { criteria, refs: [...refs].filter(Boolean).sort(), blockers, next: actions.get(primary.kind) ?? '核对依据',
    reasons: primary.reasons, status: result.status, results: result.results };
}

const groups = ['decisions', 'evidence', 'permissions', 'reviews', 'settlements'];
const parse = value => typeof value === 'string' ? JSON.parse(value) : value;
const byKey = (a, b) => a < b ? -1 : a > b ? 1 : 0;

// 仅接收 JSON 值。指纹用来发现损坏和串批，不能替代来源认证。
function stable(value) {
  if (Array.isArray(value)) return Array.from(value, stable);
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype)
    return Object.fromEntries(Object.keys(value).sort().map(k => [k, stable(value[k])]));
  if (value === null || Number.isFinite(value) || ['string', 'boolean'].includes(typeof value)) return value;
  throw Error('记录非 JSON');
}
const encode = value => JSON.stringify(stable(value));
const hash = value => createHash('sha256').update(encode(value)).digest('hex');

function collect(target, group, rows, asOf) {
  const unique = new Map();
  for (const row of rows) {
    if (!visible(row, asOf) || !belongsTo(target, row.goal)) continue;
    if (!named(row.ref)) throw Error('缺少原件');
    if (group !== 'decisions' && (![row.project, row.chain, row.object, row.criterion].every(named) ||
      !['verified', 'reported'].includes(row.trust) || !['actual', 'trial'].includes(row.mode))) throw Error('归属不明');
    const { seenAt, ...facts } = row;
    const key = encode(facts);
    if (!unique.has(key) || unique.get(key).seenAt > seenAt) unique.set(key, stable(row));
  }
  return [...unique.keys()].sort(byKey).map(k => unique.get(k));
}

function restore(target, saved) {
  if (saved === null) return null;
  const { digest, ...state } = parse(saved);
  if (state.v !== 1 || encode(state.target) !== encode(target) || !instant(state.asOf) ||
    !groups.every(g => Array.isArray(state[g])) || hash(state) !== digest) throw Error('无法恢复');
  return { ...state, digest };
}

function unknown(checkpoint, reason, refs = []) {
  return { status: 'unknown', reason, refs, checkpoint, progress: null, result: null };
}

// 每个增量都由来源声明已读全、原始条数和上一个成功摘要。迟到的事实在首次可见那批补入。
// 只持久化完整状态，忽略未来输入，截点到达时须重新提供。不能用旧结论代替一次失败的读。
export function replayGoal(target, input, saved = null) {
  let checkpoint = null;
  try {
    checkpoint = restore(target, saved);
    const batch = parse(input);
    if (batch.complete !== true || !instant(batch.asOf) || batch.asOf < (checkpoint?.asOf ?? 0) ||
      !groups.every(g => Array.isArray(batch[g])) || batch.count !== groups.reduce((n, g) => n + batch[g].length, 0))
      return unknown(checkpoint, 'incomplete-input');
    const state = { v: 1, target: stable(target), asOf: batch.asOf };
    for (const g of groups) state[g] = collect(target, g, [...(checkpoint?.[g] ?? []), ...batch[g]], state.asOf);
    const digest = hash(state);
    if (batch.previous !== (checkpoint?.digest ?? null) && digest !== checkpoint?.digest)
      return unknown(checkpoint, 'prefix-mismatch');
    const snapshot = { ...state, complete: true };
    const report = objectiveReport(target, snapshot);
    const result = goalNext(target, snapshot);
    if (result.primary.reasons.includes('invalid-input')) return unknown(checkpoint, 'invalid-input');
    return { status: 'ok', checkpoint: { ...state, digest }, result, progress: describe(report, result) };
  } catch {
    return unknown(checkpoint, 'invalid-input');
  }
}
