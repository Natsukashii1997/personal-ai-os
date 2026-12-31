// 约好时间的托管（#186）：每件单独约，到点派出一次；派不出去写明原因再试，过了最晚时间才放弃。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWorkbenchApi } from '../workbench/server.mjs';
import { defaultHostUntil } from '../workbench/public/time.js';

const START = '2026-12-31T10:00:00+08:00', job = { project: '/repo/demo', task: '给导出加进度', id: 'demo-item', workflow: 'dev' };
const FROM = '2027-01-02T14:30:00+08:00', UNTIL = '2027-01-03T07:00:00+08:00';
const out = data => ({ stdout: JSON.stringify(data) });
function machine(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paios-booked-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const f = { dir, runs: [], queue: new Map(), clock: new Date(START), down: null, lose: false };
  const entries = prefix => [...f.queue].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value }));
  const works = () => f.runs.map(run => ({ run, children: [], steps: [], refs: [] }));
  f.make = () => createWorkbenchApi({
    homeDir: dir, personalAiOsPath: job.project, now: () => new Date(f.clock), github: { prs: async () => ({}) }, sendFeishu: async () => {},
    readDb: fn => fn({ works, work: id => works().find(x => x.run.runId === id), nights: () => [], store: entries }),
    runT3: async a => {
      if (f.down) throw new Error(f.down);
      if (a[1] === 'list') return out(f.runs);
      if (a[1] === 'questions') return out([]);
      if (a[1] === 'store') return out(a[2] === 'list' ? entries(a[3]) : (f.queue.set(a[3], JSON.parse(a[4])), {}));
      const run = { runId: `run-${f.runs.length + 1}`, workflow: a[2], input: JSON.parse(a[4]), idempotencyKey: a[6], startedAt: f.clock.toISOString(), status: 'running' };
      f.runs.push(run);
      if (f.lose) { f.lose = false; throw new Error('回包丢了'); }
      return out({ run });
    },
  });
  f.api = f.make();
  f.at = t2 => { f.clock = new Date(t2); };
  f.list = async () => (await f.api.getState()).booked;
  return f;
}

test('现在开始：直接按托管派出，写明到几点；不进夜班队列，也不留约定', async t => {
  const m = machine(t);
  const got = await m.api.booked.host(job);
  assert.equal(got.run.runId, 'run-1');
  const { autoloop, handoff, handoffUntil, until, night, merge } = m.runs[0].input;
  assert.deepEqual([autoloop, handoff, handoffUntil, until, night, merge], [true, true, '2027-01-01T07:00:00+08:00', undefined, undefined, true]);
  assert.deepEqual([await m.list(), m.queue.size], [[], 0]);
});

test('约个时间：没到点不动，到点派出一次就清掉；重启工作台不丢', async t => {
  const m = machine(t);
  await m.api.booked.host({ ...job, from: FROM, until: UNTIL });
  m.at('2027-01-02T14:29:59+08:00');
  await m.api.booked.tick();
  assert.equal(m.runs.length, 0);
  m.api = m.make();
  assert.deepEqual((await m.list()).map(x => [x.id, x.from, x.until]), [[job.id, FROM, UNTIL]]);
  m.at(FROM);
  await Promise.all([m.api.booked.tick(), m.api.booked.tick()]);
  await m.api.booked.tick();
  assert.deepEqual(m.runs.map(r => [r.idempotencyKey, r.input.autoloop, r.input.handoffUntil]), [[`dev/${job.id}/`, true, UNTIL]]);
  assert.deepEqual(await m.list(), []);
});

test('同一件只占一处：约了就不能再直接派、再排队、换编号再约；同编号再约是改时间', async t => {
  const m = machine(t);
  await m.api.booked.host({ ...job, from: FROM, until: UNTIL });
  for (const go of [m.api.dispatchNow, m.api.enqueueTask, m.api.booked.host]) await assert.rejects(go({ ...job, id: 'another', from: FROM }), { code: 'TASK_ACTIVE' });
  await assert.rejects(m.api.dispatchNow(job), { code: 'TASK_ACTIVE' });
  await assert.rejects(m.api.booked.host({ ...job, task: '换了一件', from: FROM }), { code: 'ID_CONFLICT' });
  const later = '2027-01-04T09:00:00+08:00';
  assert.equal((await m.api.booked.host({ ...job, from: later })).deduplicated, true);
  assert.deepEqual((await m.list()).map(x => [x.from, x.until]), [[later, '2027-01-05T07:00:00+08:00']]);
  await m.api.booked.host({ ...job, id: 'second', task: '另一件', from: FROM });
  assert.deepEqual((await m.list()).map(x => x.id), ['second', job.id], '先开工的排前面');
  assert.equal(m.runs.length, 0);
});

test('时间不对不收：过去的、超过一个月的、结束早于开始或超过 24 小时的', async t => {
  const m = machine(t);
  for (const from of ['2026-12-31T09:59:00+08:00', '2027-03-01T09:00:00+08:00', '乱写']) await assert.rejects(m.api.booked.host({ ...job, from }), { code: 'BOOK_FROM' });
  for (const until of [FROM, '2027-01-03T14:31:00+08:00', '乱写']) await assert.rejects(m.api.booked.host({ ...job, from: FROM, until }), { code: 'BOOK_UNTIL' });
  assert.deepEqual([await m.list(), m.runs.length], [[], 0]);
});

test('到点派不出去：写明原因，每分钟再试；回包丢了也不会开两件', async t => {
  const m = machine(t);
  await m.api.booked.host({ ...job, from: FROM, until: UNTIL });
  m.at(FROM);
  m.down = 'T3 没在运行';
  await m.api.booked.tick();
  assert.match((await m.list())[0].problem, /T3 没在运行/);
  m.down = null;
  m.lose = true;
  await m.api.booked.tick();
  assert.deepEqual([m.runs.length, await m.list()], [1, []], '当场认回已经开工的那一件');
  await m.api.booked.tick();
  assert.equal(m.runs.length, 1);
});

test('回包丢了但已经开工：现在开始认得回来；取消如实说没取消；过了最晚时间也不报没开工', async t => {
  const m = machine(t);
  await m.api.booked.host({ ...job, from: FROM, until: UNTIL });
  m.lose = true;
  assert.equal((await m.api.booked.startNow(job.id)).run.runId, 'run-1');
  assert.deepEqual([m.runs.length, await m.list()], [1, []]);

  // 丢了回包又没认回来（T3 随后也连不上），约定还在
  for (const [id, after] of [['second', '取消'], ['third', '过点']]) {
    await m.api.booked.host({ ...job, id, task: `任务 ${id}`, from: FROM, until: UNTIL });
    m.runs.push({ runId: `run-${id}`, workflow: 'paios-dev', status: 'running', startedAt: START, idempotencyKey: `dev/${id}/`, input: { ...job, id, task: `任务 ${id}`, implementer: 'claude', merge: true, autoloop: true, handoff: true, handoffUntil: UNTIL } });
    m.down = 'T3 没在运行';
    if (after === '取消') await assert.rejects(m.api.booked.remove(id), { code: 'BOOK_STARTED' });
    else { m.at('2027-01-04T09:00:00+08:00'); await m.api.booked.tick(); }
    assert.deepEqual(await m.list(), [], `${after}：约定清掉，没有留下「没开工」`);
    assert.deepEqual((await m.api.look(START)).missed, []);
    m.down = null;
  }
  assert.equal(m.runs.length, 3, '没有多派');
});

test('读不了 T3 的运行记录时不敢说取消成功，约定留着', async t => {
  const m = machine(t);
  await m.api.booked.host({ ...job, from: FROM, until: UNTIL });
  const works = m.runs;
  m.runs = null;
  await assert.rejects(m.api.booked.remove(job.id));
  m.runs = works;
  assert.equal((await m.list()).length, 1);
});

test('醒来时还没过最晚时间就照常开工；过了就不开，留着写明原因，通知一次', async t => {
  const m = machine(t);
  await m.api.booked.host({ ...job, from: FROM, until: UNTIL });
  await m.api.booked.host({ ...job, id: 'second', task: '另一件', from: FROM, until: '2027-01-02T20:00:00+08:00' });
  m.at('2027-01-02T23:00:00+08:00');
  await m.api.booked.tick();
  assert.deepEqual(m.runs.map(r => r.input.id), [job.id]);
  const [left] = await m.list();
  assert.equal(left.id, 'second');
  assert.ok(left.missed && left.problem);
  const { missed } = await m.api.look(new Date(FROM).toISOString());
  assert.equal(missed.length, 1);
  assert.match(missed[0].text, /另一件/);
  m.at('2027-01-02T23:01:00+08:00');
  await m.api.booked.tick();
  assert.equal((await m.api.look(new Date(FROM).toISOString())).missed[0].id, missed[0].id, '同一次错过只有一个编号');
  // 错过的也能现在开始：原来的结束时间已过，换成默认的
  await m.api.booked.startNow('second');
  assert.equal(m.runs[1].input.handoffUntil, defaultHostUntil(m.clock));
  assert.deepEqual(await m.list(), []);
});

test('取消：交回任务原文，到点不再开工；已经不在的如实说', async t => {
  const m = machine(t);
  await m.api.booked.host({ ...job, from: FROM });
  assert.deepEqual(await m.api.booked.remove(job.id), { removed: job.id, task: job.task, project: job.project, workflow: 'dev' });
  m.at(FROM);
  await m.api.booked.tick();
  assert.equal(m.runs.length, 0);
  await assert.rejects(m.api.booked.remove(job.id), { code: 'BOOK_GONE' });
  await assert.rejects(m.api.booked.startNow(job.id), { code: 'BOOK_GONE' });
});

test('约定记录坏了：不当成空的，不覆盖，也不拦别的数据', async t => {
  const m = machine(t), file = path.join(m.dir, 'Library/Application Support/personal-ai-os/workbench/booked.json');
  await m.api.booked.host({ ...job, from: FROM });
  assert.ok(fs.existsSync(file));
  fs.writeFileSync(file, '{坏');
  const state = await m.api.getState();
  assert.deepEqual(state.booked, []);
  assert.match(state.errors.booked, /读不了约好的托管/);
  assert.deepEqual((await m.api.look(START)).missed, [], '别的通知照发');
  await assert.rejects(m.api.booked.host({ ...job, id: 'second', task: '另一件', from: FROM }));
  assert.equal(fs.readFileSync(file, 'utf8'), '{坏');
});
