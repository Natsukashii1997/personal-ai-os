import { isDeepStrictEqual } from 'node:util';

// 仅接收冻结台账的去标识字段。原始正文、扩展字段和旧分级不进入进度单。
const ref = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const maybeRef = value => value === null || ref(value);
const unique = values => Array.isArray(values) && values.every(ref) && new Set(values).size === values.length;
function check(valid) {
  if (!valid) throw new TypeError('历史批次不完整');
}

function index(list, size) {
  check(Array.isArray(list));
  const result = new Map();
  for (const record of list) {
    check(ref(record.id) && (!result.has(record.id) || isDeepStrictEqual(result.get(record.id), record)));
    result.set(record.id, record);
  }
  check(result.size === size);
  return result;
}

function timestamp(value) {
  const ms = Date.parse(value);
  check(Number.isSafeInteger(ms) && value === new Date(ms).toISOString());
  return ms;
}

function validateRow(row, asOf) {
  const start = timestamp(row.startedAt), end = timestamp(row.endedAt);
  check(start <= end && end <= asOf && Number.isSafeInteger(row.version) && row.version > 0 &&
    ['dev', 'task'].includes(row.kind) && ['stopped', 'completed'].includes(row.status) &&
    ['parked', 'owner', 'done', 'review', 'unverified', 'time'].includes(row.outcome) &&
    ['first', 'trial', 'resume'].includes(row.source) && ['assigned', 'unassigned'].includes(row.bucket) &&
    [row.root, row.pull, row.parent, row.resumedFrom].every(maybeRef) &&
    ['', '任务身份待核对', '仓库归属待核对', '没有可核对的 PR', '缺少分支回读'].includes(row.reason));
}

function validateUnit(unit, available) {
  check(ref(unit.project) && ref(unit.evidence) && unit.source === 'snapshot' &&
    ['first', 'trial'].includes(unit.mode) && unique(unit.runs) && unit.runs.includes(unit.root) &&
    Array.isArray(unit.items) && unit.items.length > 0);
  for (const id of unit.runs) check(available.delete(id));
  const items = unit.items.slice().sort((a, b) => a.step - b.step);
  for (const [i, item] of items.entries()) {
    check(item.step === i + 1 && ref(item.requirement) && maybeRef(item.pull) &&
      [item.review, item.dropped, item.skipped, item.done].every(v => typeof v === 'boolean') &&
      unique(item.attempts) && item.attempts.every(id => unit.runs.includes(id)));
  }
  return { ...unit, items };
}

// 同一交付物可以在一条续跑链中反复出现，不能给两个目标或两个不同步骤重复签收。
function progress(unit, rows) {
  const root = rows.get(unit.root), split = root.kind === 'task';
  const family = new Set(unit.runs);
  const used = new Set(split ? [unit.root] : []), pulls = new Set();
  const conflicts = new Set(), pending = [];
  if (root.source !== unit.mode || root.resumedFrom || rows.has(root.parent) || (!split && unit.items.length !== 1))
    conflicts.add('目标根与运行链不一致');
  for (const row of rows.values()) {
    if (!family.has(row.id)) {
      if (family.has(row.root) || family.has(row.parent) || family.has(row.resumedFrom))
        conflicts.add('目标链外存在未核对的运行');
      continue;
    }
    if (Object.hasOwn(row, 'project') && row.project !== unit.project) conflicts.add('运行与目标的项目不符');
    if (row.outcome === 'unverified' || (row.bucket === 'assigned'
      ? row.reason !== '' || row.root !== unit.root
      : row.reason !== '没有可核对的 PR' || row.root !== null || row.pull !== null))
      conflicts.add('项目归属或交付证据待核对');
  }
  const criteria = unit.items.map(item => {
    const attempts = item.attempts.map(id => rows.get(id));
    const first = attempts[0], last = attempts.at(-1);
    const stepPulls = new Set();
    let valid = !split || !item.review;
    for (const [i, row] of attempts.entries()) {
      if (used.has(row.id) || row.kind !== 'dev') valid = false;
      used.add(row.id);
      if (row.pull) stepPulls.add(row.pull);
      if (i === 0) {
        valid &&= row.source === unit.mode && !row.resumedFrom && (split
          ? row.parent === root.id && row.startedAt >= root.startedAt && row.endedAt <= root.endedAt
          : row.id === root.id);
      } else {
        valid &&= row.source === 'resume' && row.resumedFrom === first.id && !row.parent &&
          row.startedAt >= root.endedAt && row.startedAt >= attempts[i - 1].endedAt;
      }
    }
    for (const pull of stepPulls) {
      if (pulls.has(pull)) valid = false;
      pulls.add(pull);
    }
    valid &&= (last?.pull ?? null) === item.pull;
    if (!valid) conflicts.add('步骤 ' + item.step + ' 的归属、交付物或续跑链冲突');
    const proved = !!last?.pull && last.status === 'completed' && last.bucket === 'assigned' &&
      last.root === unit.root && !last.reason && last.outcome === (item.review ? 'review' : 'done');
    if (item.done !== proved && !item.skipped && !item.dropped)
      conflicts.add('步骤 ' + item.step + ' 的交付标记与末次运行不一致');
    const done = valid && proved && item.done && !item.dropped && !item.skipped;
    if (!done) pending.push('步骤 ' + item.step + ' 尚未交齐');
    return { step: item.step, requirement: item.requirement, review: item.review, done, refs: item.attempts.slice() };
  });
  if (used.size !== family.size) conflicts.add('存在未对应到原步骤的运行');
  for (const row of rows.values()) {
    if (!family.has(row.id) && pulls.has(row.pull)) conflicts.add('交付物归属不唯一');
  }
  if (split && !pending.length && (root.status !== 'completed' || root.outcome !== 'done') &&
    !criteria.some(c => c.refs.length > 1)) conflicts.add('父任务与逐项交付结果不一致');
  const engineering = conflicts.size ? 'unverified' : pending.length ? 'incomplete' : 'done';
  const next = { done: '核对采用和本人验收记录', incomplete: '核对原范围内未交齐的步骤',
    unverified: '先核对原运行链和交付依据' }[engineering];
  return { id: unit.id, project: unit.project, root: unit.root, evidence: unit.evidence, mode: unit.mode,
    engineering, criteria, refs: [...family].sort(), blockers: [...conflicts].sort().concat(pending),
    next: (unit.mode === 'trial' ? '仅为试跑记录，' : '') + next,
    mayWork: false, adoption: 'unknown', acceptance: 'unknown', quality: 'unknown' };
}

export function replayHistory(input) {
  try {
    const { complete, asOf, counts } = input;
    check(complete === true && Number.isSafeInteger(asOf) && asOf >= 0 && asOf <= 8640000000000000);
    const rows = index(input.rows, counts.rows), units = index(input.units, counts.units);
    for (const row of rows.values()) validateRow(row, asOf);
    check(Array.isArray(input.loose));
    const loose = [...new Set(input.loose)].sort();
    check(loose.length === counts.loose);
    const available = new Set(rows.keys());
    for (const id of loose) check(available.delete(id));
    const goals = [...units.keys()].sort().map(id => progress(validateUnit(units.get(id), available), rows));
    check(!available.size);
    return { status: 'ok', goals, loose };
  } catch {
    return { status: 'unknown', goals: [], loose: [], blockers: ['历史输入不完整、冲突或超出截止时间'] };
  }
}
