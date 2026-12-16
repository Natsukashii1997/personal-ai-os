import { journal, hash } from './journal.mjs';
import { facts, observe, recap, windowStart } from './retrospect.mjs';
import { formatBeijingDate } from './public/time.js';

const period = days => days === 7 || days === 30;
const same = (a, b) => a.key === b.key && a.id === b.id;

// 复盘只写本机日志，依赖中没有派发、改版本、改托管或发通知的入口。
export function createResults({ dir, now, HttpError, readDb, thinking, candidates, comparisons, methods }) {
  const fail = (code, status, message) => { throw new HttpError(status, code, message); };
  const invalid = () => fail('RESULTS_DAMAGED', 500, '复盘日志不完整，请核对原记录');
  const stale = () => fail('RESULTS_CHANGED', 409, '复盘依据或观察已变化，请刷新后再核对');
  const log = journal({ dir, now, invalid, stale,
    writeError: () => fail('RESULTS_WRITE', 500, '本机未能完整保存，请重开核对'),
    initial: () => ({ daily: [], watches: [] }),
    apply(c, { event, checksum }) {
      if (checksum !== hash([c.revision, event]) || !Number.isFinite(Date.parse(event.at))) invalid();
      const { type, day, card } = event;
      if (type === 'daily') {
        if (day !== formatBeijingDate(event.at) || c.daily.some(x => x.day === day)) invalid();
        c.daily.push(event);
      } else if (type === 'start') {
        if (!card?.baseline || !period(event.days) || c.watches.some(x => !x.until && same(x.card, card))) invalid();
        if ('asOf' in event && (!Number.isSafeInteger(event.asOf) || event.asOf > Date.parse(event.at) ||
          windowStart(event.asOf, event.days) !== event.from || !Array.isArray(event.sameTime))) invalid();
        c.watches.push({ ...event, key: checksum });
      } else if (type === 'withdraw') {
        const watch = c.watches.find(x => x.key === event.key);
        if (!watch || watch.until) invalid();
        watch.until = event.at;
      } else invalid();
      c.count++;
      c.revision = checksum;
    },
  });

  async function collect(since, at, cycle) {
    let data;
    try {
      if (cycle) cycle.attempted = true;
      const snapshot = readDb(db => db.results(cycle));
      if (cycle) cycle.asOf = now().getTime();
      // 取基准时间后、建立快照前也可能开工。仅用读取结束时间校验是否来自未来。
      data = facts(snapshot, at, now().getTime());
    } catch { fail('RESULTS_UNAVAILABLE', 503, '运行记录读不全，本次未能复盘'); }
    if (cycle && !cycle.failed) {
      try {
        cycle.notes = await thinking.results(0, at);
        data.thinking = cycle.notes.filter(t => t.start >= since);
        return data;
      } catch { cycle.failed = true; }
    }
    try { data.thinking = await thinking.results(since, at); }
    catch { data.thinking = null; }
    return data;
  }

  async function load(c, days, cycle) {
    if (!period(days)) fail('RESULTS_PERIOD', 400, '请选择近 7 天或 30 天');
    const at = now().getTime();
    const since = c.watches.filter(x => !x.until && x.card.kind === 'thinking')
      .reduce((start, w) => Math.min(start, w.from), windowStart(at, days));
    const data = await collect(since, at, cycle);
    const report = recap(data, at, days);
    const watches = c.watches.map(w => {
      if (w.until) return w;
      const rows = w.card.kind === 'thinking' ? data.thinking : data.rows;
      const result = rows ? observe(w.card, rows, w.asOf ?? Date.parse(w.at), w.sameTime) : { status: 'unavailable' };
      return { ...w, result };
    });
    const daily = c.daily.slice(-7).reverse();
    return { ...report, watches: watches.reverse(), revision: c.revision, daily, error: lastError };
  }

  // 页面确认后重读来源并重建卡片。撤回只结束本次观察，即使首次样本已失效也能撤回。
  async function change(body) {
    if (!['start', 'withdraw'].includes(body?.action)) fail('RESULTS_ACTION', 400, '只能开始或撤回观察');
    const c = await log.read();
    if (body.revision !== c.revision) stale();
    if (body.action === 'withdraw') {
      if (!c.watches.some(x => x.key === body.key && !x.until)) stale();
      await log.append(c, { type: 'withdraw', key: body.key });
    } else {
      const report = await load(c, body.days);
      const card = report.suggestions.find(x => x.token === body.token);
      if (body.from !== report.from || report.from !== windowStart(now().getTime(), body.days) ||
        !card || c.watches.some(x => !x.until && same(x.card, card))) stale();
      // 观察从取基准的快照开始。日志 at 只记写入时间，读评审期间可能已有工程启动。
      // 同一毫秒内按快照中已有的编号区分，包含当时尚未结束、未入选基准的运行。
      const sameTime = report.rows.filter(r => r.kind === card.kind && r.start === report.at).map(r => r.id);
      await log.append(c, { type: 'start', days: body.days, from: report.from, asOf: report.at, sameTime, card });
    }
    const saved = await log.read();
    if (saved.revision !== c.revision) stale();
    return { revision: saved.revision };
  }

  // 共用正式工作台的分钟检查。每天首个成功周期一次，重启查重，失败只在既有周期内延后重试。
  let lastDay, lastError = '', retryAt = 0;
  async function daily(cycle, release) {
    const at = now().getTime(), day = formatBeijingDate(at);
    if (lastDay === day || at < retryAt) return;
    try {
      const c = await log.read();
      if (!c.daily.some(x => x.day === day)) {
        const { from, totals, suggestions, watches, at: asOf } = await load(c, 7, cycle);
        release?.();
        if (!totals.thinking || formatBeijingDate(asOf) !== day || formatBeijingDate(now()) !== day) throw new Error();
        const active = watches.filter(w => !w.until).map(({ key, result }) =>
          ({ key, status: result.status, next: result.next, excluded: result.excluded }));
        // 日报只留分组、数字和当时的建议，原文和运行清单不进入后台日志。
        await log.append(c, { type: 'daily', day, from, asOf, totals, active,
          suggestions: suggestions.map(({ ids, examples, ...card }) => card) });
        if ((await log.read()).revision !== c.revision) stale();
      }
      lastDay = day;
      lastError = '';
    } catch {
      lastError = '自动复盘未能确认完成，保留上次记录，稍后重试';
      retryAt = at + 15 * 60_000;
    }
  }

  let queue = Promise.resolve();
  function serial(fn) {
    const next = queue.then(fn);
    queue = next.catch(() => {});
    return next;
  }
  return {
    list: (days = 7) => serial(async () => load(await log.read(), days)),
    change: body => serial(() => change(body)),
    daily: () => serial(async () => {
      if (!candidates) return daily();
      // 快照就绪即可并行算候选和对照，原日报完成后才核对日界和发布，不能跨午夜沿用。
      const { promise, resolve } = Promise.withResolvers();
      const cycle = { ready: promise };
      cycle.published = daily(cycle, resolve).finally(resolve);
      await Promise.all([cycle.published, candidates.daily(cycle), comparisons?.daily(cycle), methods?.daily(cycle)]);
    }),
  };
}
