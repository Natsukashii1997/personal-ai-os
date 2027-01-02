// 约好时间的托管：每件单独约，到点由常驻工作台派出去（#186）。存在本机，不放进 T3 的夜班队列，免得被夜班取走。
// 派出去用的是同一个任务编号，T3 认得出重复，所以开工和删记录之间断电也不会开两件。
import fs from 'node:fs/promises';
import path from 'node:path';
import { originalTask } from './public/standard-plan.js';
import { defaultHostUntil, normalizeBeijingUntil } from './public/time.js';

const DAY = 86_400_000, MAX_AHEAD = 31 * DAY;

export function createBooked({ file, now, HttpError, lock, prepare, validate, clash, start, started }) {
  const fail = (code, message, status = 400) => { throw new HttpError(status, code, message); };
  async function read() {
    try { return JSON.parse(await fs.readFile(file, 'utf8')).items; } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw new Error(`读不了约好的托管（${file}）：${err.message}`);
    }
  }
  async function save(items) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(`${file}.tmp`, JSON.stringify({ items }, null, 1));
    await fs.rename(`${file}.tmp`, file);
  }
  // 开始不填就是现在；结束不填按默认。托管最长 24 小时，和中途交给托管同一条线
  function span(body) {
    const at = now().getTime(), from = body?.from ? normalizeBeijingUntil(body.from) : null;
    if (body?.from && !(Date.parse(from) > at && Date.parse(from) <= at + MAX_AHEAD)) fail('BOOK_FROM', '约的时间已经过了，或者超过一个月，请重新选');
    const begin = from ? Date.parse(from) : at;
    const until = body?.until ? normalizeBeijingUntil(body.until) : defaultHostUntil(new Date(begin));
    const ms = Date.parse(until);
    if (!(ms > begin && ms <= begin + DAY)) fail('BOOK_UNTIL', '托管到几点要在开始以后的 24 小时内，请重新选');
    return { from, until };
  }
  const find = (items, id) => items.find(x => x.id === id) ?? fail('BOOK_GONE', '这一件已经不在约好的托管里，可能已经开工', 404);

  // 点「开始托管」或「约好托管」
  const host = body => lock(async () => {
    const input = { ...await prepare(body), handoff: true }, { from, until } = span(body), items = await read();
    if (!from) {
      const got = await start(input, until);
      if (items.some(x => x.id === input.id)) await save(items.filter(x => x.id !== input.id));
      return got;
    }
    const { id, project, task, implementer, workflow, picks } = input;
    const hit = items.find(x => x.id === id);
    // 同一件再约一次：没变就当重复点击，时间变了就改时间
    if (hit && !(hit.project === project && hit.task === task && hit.workflow === workflow)) fail('ID_CONFLICT', '该任务编号已被另一件约好的任务占用，请刷新后重试', 409);
    await clash(input, items.filter(x => x !== hit));
    // 从推荐里选的记住是哪一件，取消时一起还回去，再约、再派才不会又推荐一遍
    const idea = [body?.idea?.work, body?.idea?.aside].every(x => typeof x === 'string') ? { work: body.idea.work, aside: body.idea.aside, ...(body.idea.workflow === 'report' && { workflow: 'report' }) } : hit?.idea;
    const item = { id, project, task, implementer, workflow, from, until, addedAt: hit?.addedAt ?? now().toISOString(), ...(idea && { idea }), ...(picks && { picks }) };
    await save([...items.filter(x => x !== hit), item].sort((a, b) => Date.parse(a.from) - Date.parse(b.from)));
    return { item, deduplicated: !!hit };
  });
  const remove = id => lock(async () => {
    const items = await read(), item = find(items, id);
    if (await settled(item)) fail('BOOK_STARTED', '这一件刚才已经开工，没有取消。请到流程页看它的进度', 409);
    await save(items.filter(x => x !== item));
    return { removed: id, task: originalTask(item), project: item.project, workflow: item.workflow, ...(item.idea && { idea: item.idea }), ...(item.picks && { picks: item.picks }) };
  });
  const drop = async id => save((await read()).filter(x => x.id !== id));
  async function launch(item, until) {
    const { task, project, implementer, workflow, id, roles } = await validate(item);
    const go = () => start({ task, project, implementer, workflow, id, roles, handoff: true }, until);
    let got;
    // 回包丢了不等于没开工：T3 里已经有这一件，就再认领一次，拿回它的运行编号
    try { got = await go(); } catch (err) { if (!started(id)) throw err; got = await go(); }
    await drop(id);
    return got;
  }
  // T3 里已经在做的，这条约定就作废：认领上再清掉，不能当成没开工。读不了 T3 的记录会直接报错，不当成没有
  async function settled(item) {
    if (!started(item.id)) return false;
    try { await launch(item, item.until); } catch { await drop(item.id); }
    return true;
  }
  // 不等了，现在就开。原来的结束时间离现在超过一天，或者已经过了，就换成默认的
  const startNow = id => lock(async () => {
    const item = find(await read(), id), left = Date.parse(item.until) - now().getTime();
    return launch(item, left > 0 && left <= DAY ? item.until : defaultHostUntil(now()));
  });

  // 每分钟看一次：到点的派出去。派不出去就把原因写在这一件上，下一分钟再试，过了最晚时间才放弃
  let busy = false;
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      const due = x => !x.missed && Date.parse(x.from) <= now().getTime();
      for (const { id } of (await read()).filter(due)) {
        await lock(async () => {
          // 排队等锁的工夫可能已经取消、改了时间，或者点了现在就开始
          const items = await read(), item = items.find(x => x.id === id);
          if (!item || !due(item)) return;
          const note = async x => { if (x.problem !== item.problem || x.missed) await save(items.map(y => (y === item ? { ...item, ...x } : y))); };
          if (Date.parse(item.until) <= now().getTime()) {
            if (!await settled(item)) await note({ missed: now().toISOString(), problem: item.problem ?? '到点时电脑没醒着，或者工作台没开' });
            return;
          }
          try { await launch(item, item.until); } catch (err) { await note({ problem: err.message }); }
        });
      }
    } finally { busy = false; }
  }
  return { read, host, remove, startNow, tick };
}
