// 每个北京时间自然日只追加一次。目录中只留摘要和指纹，展示时从原件重建，旧条目不授予执行权。
import { journal, hash } from './journal.mjs';
import { candidateReport } from './candidate-cases.mjs';
import { formatBeijingDate } from './public/time.js';

const digest = x => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);
const count = n => Number.isSafeInteger(n) && n >= 0;

function freeze(report, known, day, asOf) {
  const added = report.cards.filter(c => !known.has(c.key)).map(c => ({
    key: c.key, method: c.method, evidence: c.evidence, rule: c.rule, track: c.track,
    count: c.count, agents: c.cost.agents, knownMs: c.cost.knownMs,
  }));
  return { v: 1, day, asOf, added, keys: report.cards.map(c => c.key), primary: report.primary,
    coverage: report.coverage, agents: report.total.agents, affected: report.affected.agents,
    gaps: report.gaps.length, exceptions: report.exceptions.length, fingerprint: hash(report) };
}

export function createCandidates({ dir, now, HttpError, goals }) {
  const fail = (code, status, message) => { throw new HttpError(status, code, message); };
  const invalid = () => fail('CANDIDATES_DAMAGED', 500, '候选记录不完整，请核对本机原件');
  const stale = () => fail('CANDIDATES_CHANGED', 409, '候选记录有变化，请重新核对');
  const log = journal({ dir, now, invalid, stale, recoverable: true,
    writeError: () => fail('CANDIDATES_WRITE', 500, '本机未能完整保存候选记录'),
    initial: () => ({ days: new Map(), known: new Map() }),
    apply(c, { event: e, checksum }) {
      if (e.v !== 1 || checksum !== hash([c.revision, e]) || !Number.isSafeInteger(e.asOf) ||
          !(e.asOf <= Date.parse(e.at)) || formatBeijingDate(e.asOf) !== e.day ||
          formatBeijingDate(e.at) !== e.day || c.days.has(e.day) || !digest(e.fingerprint) ||
          !Array.isArray(e.added) || !Array.isArray(e.keys) || new Set(e.keys).size !== e.keys.length ||
          ![e.coverage.goals, e.coverage.eligible, e.coverage.excluded, e.coverage.affected,
            e.coverage.totalRuns, e.coverage.thinking, e.gaps, e.exceptions, e.agents, e.affected].every(count) ||
          e.coverage.goals !== e.coverage.eligible + e.coverage.excluded || e.affected > e.agents) invalid();
      const fresh = e.keys.filter(k => !c.known.has(k));
      if (fresh.length !== e.added.length) invalid();
      for (const [i, item] of e.added.entries()) {
        if (fresh[i] !== item.key || !digest(item.method) || !digest(item.evidence) ||
            item.key !== hash([item.method, item.evidence]) ||
            !['rework','blocked','checks','stop','thinking'].includes(item.rule) ||
            item.track !== (item.rule === 'stop' ? 'host' : 'flow') ||
            ![item.count, item.agents, item.knownMs].every(count) || !item.count) invalid();
        c.known.set(item.key, item);
      }
      for (const track of ['flow','host']) {
        const first = e.keys.find(key => c.known.get(key).track === track) ?? null;
        if (e.primary[track] !== first) invalid();
      }
      c.days.set(e.day, e);
      c.revision = checksum;
      c.count++;
    },
  });

  let lastDay, error = '', retryAt = 0;
  function compute(cycle) {
    cycle.computing ??= fromSnapshot(cycle);
    return cycle.computing;
  }
  async function fromSnapshot(cycle) {
    await cycle.ready;
    if (cycle.failed || (cycle.attempted && !cycle.snapshot)) fail('CANDIDATES_UNAVAILABLE', 503, '本次快照不完整');
    cycle.view = await goals.forCandidates(cycle);
    cycle.report = candidateReport(cycle.view, cycle.snapshot);
    return cycle.report;
  }
  async function list() {
    const c = await log.read();
    const report = await compute({});
    return { ...report, daily: [...c.days.values()].slice(-7).reverse(), error,
      unseen: report.cards.filter(x => !c.known.has(x.key)).map(x => x.key) };
  }
  async function daily(cycle) {
    const at = now().getTime(), day = formatBeijingDate(at);
    if (lastDay === day || at < retryAt) return;
    try {
      const c = await log.read({ finishPending: true });
      if (!c.days.has(day)) {
        const report = await compute(cycle);
        await cycle.published;
        if (formatBeijingDate(cycle.asOf) !== day || formatBeijingDate(now()) !== day) stale();
        await log.append(c, freeze(report, c.known, day, cycle.asOf));
        const saved = await log.read();
        if (saved.revision !== c.revision || !saved.days.has(day)) stale();
      }
      lastDay = day;
      error = '';
    } catch {
      error = '候选日检未能确认完成，保留上次记录，稍后重试';
      retryAt = now().getTime() + 15 * 60_000;
    }
  }
  // 避免 GET 读到发布中间态。候选的磁盘操作不占用派单锁。
  let queue = Promise.resolve();
  function serial(fn) {
    const next = queue.then(fn);
    queue = next.catch(() => {});
    return next;
  }
  return { list: () => serial(list), daily: cycle => serial(() => daily(cycle)),
    forComparisons: async cycle => {
      if (!cycle.report) await compute(cycle);
      return cycle;
    } };
}
