// 已核对的本人决定，和工作台既有的工程归组分开。只读完整前缀，不签发开工许可。
// 所有时间是同一时基的毫秒数。at 是发生时间，seenAt 是本地首次能看到原件的时间。
import { isDeepStrictEqual } from 'node:util';

export const dimensions = Object.freeze(['engineering', 'adoption', 'acceptance', 'quality']);
export const named = value => typeof value === 'string' && value.trim() !== '' && value === value.trim();
export const instant = n => Number.isSafeInteger(n) && n >= 0 && n <= 8640000000000000;

export function visible(record, asOf) {
  if (!instant(asOf) || !instant(record?.seenAt)) throw Error('缺少可见时间');
  if (record.seenAt > asOf) return false;
  if (!instant(record.at) || record.at > record.seenAt) throw Error('原件时间无效');
  return true;
}

// 只合并已经可见、除首次可见时间外完全一致的副本。不得让迟到的副本推迟历史。
export function rememberFirst(index, key, record, conflict) {
  const prior = index.get(key);
  if (prior && !isDeepStrictEqual({ ...prior, seenAt: record.seenAt }, record)) throw Error(conflict);
  if (!prior || record.seenAt < prior.seenAt) index.set(key, record);
}

export function belongsTo(target, goal) {
  if (![target?.project, target?.id, goal?.project, goal?.id, goal?.version].every(named))
    throw Error('缺少目标身份或版本');
  return target.project === goal.project && target.id === goal.id;
}

// 目标版本与各产物版本是两层身份。范围直接列在逐条标准上，可包含多个项目。
function checkPlan({ statement, deadline, at, budget, criteria }) {
  const limit = n => n === null || (Number.isSafeInteger(n) && n >= 0);
  if (!named(statement) || !(deadline === null || (instant(deadline) && deadline >= at)) ||
      !limit(budget?.runs) || !limit(budget?.wallMs)) throw Error('要求、期限或预算缺失');
  if (!Array.isArray(criteria) || !criteria.some(c => c?.required === true)) throw Error('缺少必交标准');
  const ids = new Set();
  for (const c of criteria) {
    if (![c?.id, c?.description, c?.project, c?.chain, c?.object, c?.version].every(named) ||
        !dimensions.includes(c.dimension) || ids.has(c.id)) throw Error('标准身份、范围或维度无效');
    if (typeof c.required !== 'boolean' || (!c.required && !named(c.reason))) throw Error('范围外须有确认依据');
    // 观察时段由确认的标准指定，不套用其他试验的天数。旧标准未约定时仍能读，但无法确认质量。
    if (c.dimension === 'quality' && c.window != null) {
      const { from, until } = c.window;
      if (!instant(from) || !instant(until) || from < at || from >= until) throw Error('质量观察时段无效');
    }
    ids.add(c.id);
  }
}

// 输入是按目标编号的决定流。高序号不能跨过缺口，撤回、关闭后重开必须换版本。
// 只要有歧义就拒绝整个前缀。调用方须保留旧检查点并报未知，不得沿用先前的有效状态。
export function objectiveAt(target, decisions, asOf) {
  if (!named(target?.project) || !named(target.id) || !instant(asOf) || !Array.isArray(decisions))
    throw Error('目标查询无效');
  const sequence = new Map();
  for (const d of decisions) {
    if (!visible(d, asOf) || !belongsTo(target, d.goal)) continue;
    if (d.actor !== 'owner' || !named(d.ref) || !Number.isSafeInteger(d.seq) || d.seq < 1)
      throw Error('决定缺少本人确认出处或序号');
    rememberFirst(sequence, d.seq, d, '同序号的决定冲突');
  }
  const versions = new Map();
  let active = null, state = 'unknown', last = 0;
  for (let i = 1; i <= sequence.size; i++) {
    const d = sequence.get(i);
    if (!d || d.at < last) throw Error('决定缺段或时间倒退');
    last = d.at;
    const key = d.goal.version;
    if (d.type === 'confirm') {
      checkPlan(d);
      if (versions.has(key)) throw Error('不能复用旧目标版本');
      if (active) versions.get(active).endedBy = d;
      versions.set(key, { plan: d, endedBy: null });
      active = key;
      state = 'active';
    } else if (['withdraw', 'close'].includes(d.type) && active === key) {
      versions.get(key).endedBy = d;
      active = null;
      state = d.type === 'withdraw' ? 'withdrawn' : 'closed';
    } else throw Error('决定类型或目标版本不符');
  }
  return structuredClone({ state, active, sequence: sequence.size, versions: [...versions.values()] });
}
