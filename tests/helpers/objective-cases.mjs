// T01 的离线对照。只接收调用方已读取的事实，不加载答案、文件或工作台数据。
import { isDeepStrictEqual } from 'node:util';
import { deliveryCost } from '../../verify/delivery-cost.mjs';

// 这里的证据仅到工程层，不能回答采用、验收、后续质量。
const dimensions = () => ({ adoption: 'unknown', acceptance: 'unknown', quality: 'unknown' });
const iso = ms => new Date(ms).toISOString();
const text = value => typeof value === 'string' && value.trim().length > 0;

export function appendSegment(previous, part) {
  const { until, runs } = part;
  if (!previous && (!part.required?.length || !part.mode)) throw Error('缺少原计划');
  if (previous && (part.required || part.mode)) throw Error('增量不能改原计划');
  const from = previous?.until ?? 0;
  if (!text(part.chain) || (previous && previous.chain !== part.chain)) throw Error('来源链不一致');
  if (part.from !== from) throw Error('分段不连续');
  if (!Number.isSafeInteger(until) || until <= from || !runs.length || Math.max(...runs.map(r => r.end)) !== until)
    throw Error('截点无效');
  for (const r of runs) {
    if (!(from <= r.start && r.start < r.end && r.end <= until)) throw Error('记录越过截点');
    for (const [, start, end] of r.steps) {
      if (!(r.start <= start && start <= end && end <= r.end)) throw Error('步骤时间无效');
    }
  }
  return { ...(previous ?? part), until, runs: [...(previous?.runs ?? []), ...runs] };
}

// 只复用 A1 的逐步计时和裁决计数。归属已按原件核对，脱敏记录不能还原真实 PR。
function node(r) {
  return {
    run: { runId: r.id, workflow: 'paios-dev', status: r.status, startedAt: iso(r.start), endedAt: iso(r.end) },
    steps: r.steps.map(([name, a, b, attempts, verdict]) => ({
      name, kind: 'agent', status: 'completed', startedAt: iso(a), endedAt: iso(b), attempts, result: { verdict }
    }))
  };
}

function complete(r) {
  const p = r.proof;
  const last = r.steps.filter(([name]) => /^review-\d/.test(name)).sort((a, b) => a[2] - b[2]).at(-1);
  return r.status === 'completed' && last?.[4] === 'pass' &&
    text(p?.reviewed) && p.reviewed === p.merged && text(p.commit) && p.commit === p.checked && p.checks === 'passing';
}

export function development({ runs, required, until, mode }) {
  const unique = new Map();
  for (const r of runs) {
    if (unique.has(r.id) && !isDeepStrictEqual(unique.get(r.id), r)) throw Error('运行副本冲突');
    unique.set(r.id, r);
  }
  const ordered = [...unique.values()].sort((a, b) => a.end - b.end);
  const { total } = deliveryCost({ nodes: ordered.map(node), nights: [] }, until);
  if (total.unknownTime || total.attemptsUnknown) throw Error('计时或尝试次数不全');
  const tail = ordered.slice(-2);
  const pause = tail.length === 2 && tail[0].end <= tail[1].start &&
    tail.every(r => r.item === tail[0].item && r.status === 'stopped' && r.reason === 'fix-limit');
  return {
    runs: ordered.length, wallMs: ordered.reduce((sum, r) => sum + r.end - r.start, 0),
    agentMs: total.knownMs, returned: total.returned, fixes: total.fixes,
    missing: required.filter(item => !ordered.some(r => r.item === item && complete(r))),
    pause, source: mode, dimensions: dimensions()
  };
}

export function initialReview(steps) {
  const candidates = steps.filter(([name]) => /^review-0(?:-0)?$/.test(name));
  const first = candidates[0];
  return first && ['pass', 'fix'].includes(first[4]) && candidates.every(s => isDeepStrictEqual(s, first))
    ? first[4] : 'unknown';
}

const sameScope = (a, b) => ['project', 'object', 'chain', 'version'].every(k => text(a?.[k]) && a[k] === b?.[k]);

export function handback({ order, worker, scope, retest }) {
  const claimed = text(worker?.id) && worker.claim === worker.id;
  const connected = claimed && text(order.id) && order.child === worker.id && worker.parent === order.id;
  const bundle = worker?.bundle;
  const delivered = connected && order.status === 'completed' && order.outcome === 'completed' &&
    worker.status === 'completed' && sameScope(scope, bundle) && sameScope(scope, retest) &&
    text(bundle.artifact) && bundle.artifact === retest.artifact && retest.verdict === 'pass' &&
    text(bundle.author) && text(retest.reviewer) && retest.reviewer !== bundle.author;
  const wrongVersion = scope && [bundle, retest].some(e => e && e.version !== scope.version);
  return {
    claimed, delivered, result: delivered ? 'verified' : 'unknown', dimensions: dimensions(),
    next: delivered ? 'stop' : wrongVersion ? 'verify-version-' + scope.version : 'verify-original',
    // 本组均为已发出的原委托。任何结果都不能产生第二份派发许可。
    redispatch: false
  };
}

// 用声明条数和 JSON 原文模拟一次原子读取，不从损坏批次取出可解析的前半段。
export function readBatch(scope, pull, before) {
  let batch;
  try {
    batch = JSON.parse(pull());
  } catch (error) {
    if (!(error instanceof SyntaxError) && error.code !== 'EACCES') throw error;
  }
  const intact = Array.isArray(batch?.events) && batch.count === batch.events.length;
  return permission(scope, intact ? batch.events : null, before);
}

// 检查点仅在原范围内有效。未知时不使用旧许可，重试从最后完整序号开始。
export function permission(scope, batch, before) {
  const prior = sameScope(scope, before?.scope) ? before : { scope, checkpoint: 0, valid: false, state: 'known' };
  const unknown = { scope, checkpoint: prior.checkpoint, valid: null, state: 'unknown' };
  if (!batch) return unknown;
  let result = prior;
  const current = batch.filter(e => sameScope(scope, e));
  const groups = Map.groupBy(current, e => e.seq);
  for (const [seq, group] of [...groups].sort(([a], [b]) => a - b)) {
    const [event] = group;
    if (!Number.isSafeInteger(seq) || seq < 1 || !group.every(e => isDeepStrictEqual(e, event)) ||
        !['allow', 'withdraw', 'replace'].includes(event.kind)) return unknown;
    if (seq < result.checkpoint) continue;
    const valid = event.kind === 'allow';
    if (seq === result.checkpoint && valid !== result.valid) return unknown;
    if (seq > result.checkpoint + 1) return unknown;
    result = { scope, checkpoint: seq, valid, state: 'known' };
  }
  return result;
}
