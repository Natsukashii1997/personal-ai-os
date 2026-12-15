// 分母在实际派出前确定。结论只描述这一批，不授权执行、推广、恢复或从步骤推算费用。
import { sum } from '../verify/delivery-cost.mjs';

export const DAY = 86_400_000;
export const SIZE = 5, WINDOW = 30 * DAY, DUE = 7 * DAY, FOLLOW = 7 * DAY;
const order = (a,b) => a.start - b.start || a.id.localeCompare(b.id);
export function batch(rows, since, known, until) {
  const prior = new Set(known);
  return rows.filter(x => x.start >= since && x.start < until && !prior.has(x.id)).sort(order).slice(0,SIZE);
}

const median = xs => xs.length ? (xs[Math.floor(xs.length/2)] + xs[Math.floor((xs.length-1)/2)]) / 2 : null;

// 试跑与日常分开列示，但投入字段和每件比较始终用同一份定义。
export function investment(rows) {
  const total = sum(rows);
  for (const key of ['resume','answers','problems'])
    total[key] = rows.reduce((n,x) => n + x[key],0);
  return total;
}

function increased(before,after,setup) {
  return Object.keys(before.cost).some(key =>
    (after.cost[key] + (setup ? setup[key] : 0))*before.delivered > before.cost[key]*after.delivered);
}

function describe(p, rows, after, at) {
  const n = rows.length;
  // 按期交齐是单位代价的分母。耗时另外核对所有交齐件，不能把拖得最久的件滤掉。
  const times = rows.filter(x => x.state === 'done' && x.end != null && x.end >= x.start && x.end <= at)
    .map(x => x.end - x.start).sort((a,b) => a-b);
  const timely = times.filter(t => t <= DUE);
  const late = times.slice(timely.length).reverse();
  const values = rows.map(x => p.metric === 'unresolved' ? x.unknown - (x.proof?.explained ?? 0)
    : p.metric === 'answers' ? x.answers : x.cost[p.metric]);
  const acted = x => p.mode === 'practice' ? !!x.proof === after
    : x.version === (after ? p.next : p.base) && x.provider === (after ? p.to : p.from) &&
      x.actors.length === 1 && x.actors[0] === x.provider;
  const cost = investment(rows);
  const unfinished = rows.filter(x=>x.valid && x.state==='incomplete');
  return { n, delivered: timely.length, late, incomplete: unfinished.length, executed: rows.filter(acted).length,
    completedMs: times.toReversed(), onTimeMs: timely.toReversed(),
    value: timely.length && values.every(Number.isFinite) ? values.reduce((a,b) => a+b,0) / timely.length : null,
    cost, resume: cost.resume, answers: cost.answers, problems: cost.problems,
    onTimeMedianMs: median(timely), onTimeMaxMs: timely.at(-1) ?? null,
    medianMs: median(times), slowestMs: times.at(-1) ?? null,
    oldestOpenMs: Math.max(0,...unfinished.map(x=>at-x.start)),
    immature: rows.filter(x=>at < x.start + DUE + FOLLOW).length,
    unknown: rows.filter(x => !x.valid || x.state === 'unverified' || x.cost.unknownTime || x.cost.attemptsUnknown ||
      x.handoffs || (x.end==null ? x.state!=='incomplete' : !(x.start<=x.end && x.end<=at))).length };
}

export function compare(plan, a, b, at, setup=null) {
  const before = describe(plan,a,false,at), after = describe(plan,b,true,at);
  const result = (outcome, reason) => ({outcome, reason, before, after,
    difference: before.value == null || after.value == null ? null : before.value - after.value});
  const unknown = reason => result('insufficient',reason);
  const all = a.concat(b);
  if (b.some(x=>x.critical)) return result('worse','新批次出现严重质量、退回或权限线索，停止推荐并查原件');
  if (a.length !== SIZE || b.length !== SIZE || new Set(all.map(x=>x.id)).size !== 2*SIZE)
    return unknown('每组需要五件独立目标，不能跨组补齐');
  if (before.immature || after.immature) return unknown('尚未到达统一交付与复查期限');
  if (!before.unknown && after.incomplete > before.incomplete)
    return result('worse','已核实的未交齐目标增加');
  if (before.unknown || after.unknown || all.some(x=>x.child !== a[0].child || x.child == null))
    return unknown('目标、交接、执行环境或成本依据待核对');
  if (after.delivered < before.delivered) return result('worse','按期交齐的目标减少');
  for (const [key,name] of [['late','超期'],['onTimeMs','按期'],['completedMs','全部交齐']]) {
    // 时长均按从长到短排列，逐顺位核对。没有对应旧顺位时由交齐数与超期数约束。
    const slower=after[key].findIndex((ms,i)=>i<before[key].length && ms>before[key][i]);
    if (slower>=0) return result('worse',name+'组由慢到快第 '+(slower+1)+' 件交付周期变长');
  }
  if (after.late.length > before.late.length) return result('worse','超期完成的目标增加');
  if (!before.delivered || !after.delivered || before.value == null || after.value == null)
    return unknown('无合格交付或指标未知，不能计算单位代价');
  if (after.value > before.value) return result('worse','每件按期交付的主指标上升');
  if (increased(before,after) ||
      after.onTimeMedianMs > before.onTimeMedianMs || after.onTimeMaxMs > before.onTimeMaxMs ||
      after.medianMs > before.medianMs || after.slowestMs > before.slowestMs)
    return result('worse','每件合格交付的全程投入、质量风险或交付周期上升');
  if (after.incomplete) return unknown('仍有未交齐的目标，保留实际年龄和全部成本');
  if (before.executed !== SIZE || after.executed !== SIZE ||
      plan.mode === 'versions' && (plan.from === plan.to || plan.base === plan.next))
    return unknown('实际实施不完整，或两组没有形成预定差异');
  if (before.value - after.value < plan.minimum) return result('flat','未达到事前约定的最小改善');
  if (setup) {
    if (setup.missing || !setup.cost) return unknown('前置试跑投入未知');
    if (setup.critical) return unknown('前置试跑出现严重质量、退回或权限线索，停止推荐并查原件');
    if (increased(before,after,setup.cost)) return unknown('计入前置试跑后，推广投入还未抵平');
    const net = before.value - after.value - setup.cost[plan.metric]/after.delivered;
    if (!(net >= plan.minimum)) return unknown('计入前置试跑后，净改善未达到约定门槛');
  }
  return result('limited','这一批可核实的行为指标达到门槛，仍需独立复现，资源和因果未证实');
}
