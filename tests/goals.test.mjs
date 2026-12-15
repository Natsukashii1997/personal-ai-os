import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkbenchApi } from '../workbench/server.mjs';
import { devRun, PR, at, makeT3Db } from './helpers/t3-db.mjs';
import { DatabaseSync } from 'node:sqlite';

function dev(id, number, project = '/repo/demo') {
  const x = devRun({ id, key: 'dev/' + id + '/' });
  x.input = { ...x.input, id, project, merge: true };
  x.steps.unshift(['repo-full', 'step', at('0:00'), at('0:00'), 'someone/demo'],
    ['head-0', 'step', at('0:10'), at('0:10'), { ok: true, state: 'OPEN', sha: 'c'.repeat(40) }]);
  return JSON.parse(JSON.stringify(x).replaceAll(PR(7), PR(number)));
}

async function fixture(t, runs = [dev('a', 7), dev('b', 8), dev('c', 9, '/repo/x')]) {
  const homeDir = await mkdtemp(join(tmpdir(), 'goals-'));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const file = makeT3Db(join(homeDir, 'db'), { runs });
  const reopen = () => createWorkbenchApi({ homeDir, dataDir: homeDir, t3DbPath: file,
    now: () => new Date(at('5:00')), runT3: () => assert.fail('禁止调用 T3') }).goals;
  return { api: reopen(), dir: join(homeDir, 'workbench/goals'), file, reopen };
}
function command(view, action, request, other = {}) {
  return { action, request, id: view.units[0].id, revision: view.revision, evidence: view.evidence,
    basis: 'issue-12', ...other };
}
test('A2 同文分立，跨项目拒绝，合并、核准、解除、撤回、重开均保留快照与成本', async t => {
  const { api, reopen, dir } = await fixture(t);
  const v = await api.list(), [a, b, c] = v.units;
  assert.equal(v.goals.length, 3);
  assert.ok(v.goals.every(g => g.engineering === 'done' && !g.paused));
  await assert.rejects(api.change(command(v, 'link', 'reject', { member: c.id })), { code: 'GOALS_CHANGED' });
  const merge = command(v, 'link', 'join', { member: b.id });
  const [z, retry] = await Promise.all([api.change(merge), api.change(merge)]);
  assert.equal(retry.revision, z.revision);
  assert.equal(z.history.length, 1);
  assert.equal(z.goals.length, 2);
  assert.equal(z.goals.find(g => g.id === a.id).cost.agents, 8);
  assert.equal(z.goals.find(g => g.id === a.id).paused, true);
  assert.equal(z.history[0].before.length, 2);
  assert.equal(z.history[0].after.length, 1);
  await assert.rejects(api.change({ ...merge, basis: 'issue-13' }), { code: 'GOALS_CHANGED' });
  await assert.rejects(api.change(command(v, 'verify', 'stale')), { code: 'GOALS_CHANGED' });
  const ok = await reopen().change(command(z, 'verify', 'check'));
  assert.equal(ok.goals.find(g => g.id === a.id).paused, false);
  const split = await api.change(command(ok, 'unlink', 'split', { member: b.id }));
  assert.equal(split.goals.filter(g => g.paused).length, 2);
  const restored = await api.change(command(split, 'undo', 'restore', { undoOf: 'split' }));
  assert.equal(restored.goals.length, 2);
  const closed = await api.change(command(restored, 'withdraw', 'close'));
  assert.equal(closed.goals.find(g => g.id === a.id).withdrawn, true);
  await assert.rejects(api.change(command(closed, 'verify', 'closed')), { code: 'GOALS_CHANGED' });
  const opened = await api.change(command(closed, 'reopen', 'open'));
  assert.equal(opened.goals.find(g => g.id === a.id).paused, true);
  assert.equal(opened.goals.reduce((n, g) => n + g.cost.agents, 0), v.total.agents);
  assert.deepEqual(opened.history[0], z.history[0]);
  assert.equal((await readFile(join(dir, '1.json'), 'utf8')).includes('导出按钮'), false);
});
test('A2 只接受有出处的修订，拒绝伪造通过和旧快照，依据改变自动暂停，损坏不能补写', async t => {
  const { api, dir, file } = await fixture(t);
  const v = await api.list();
  for (const extra of [{ basis: '' }, { engineering: 'done' }, { acceptance: 'done' }, { cost: {} }])
    await assert.rejects(api.change(command(v, 'verify', 'no', extra)), { code: 'GOALS_INPUT' });
  const x = await api.change(command(v, 'verify', 'first'));
  const db = new DatabaseSync(file);
  db.exec("DELETE FROM workflow_steps WHERE run_id='a' AND name='main-check-0'");
  db.close();
  await assert.rejects(api.change(command(x, 'verify', 'again')), { code: 'GOALS_CHANGED' });
  const drift = await api.list();
  assert.equal(drift.goals.find(g => g.id === v.units[0].id).paused, true);
  assert.equal(drift.history[0].after[0].engineering, 'done');
  await assert.rejects(api.change(command(drift, 'verify', 'missing')), { code: 'GOALS_CHANGED' });
  await unlink(join(dir, '1.json'));
  await assert.rejects(api.list(), { code: 'GOALS_DAMAGED' });
  await assert.rejects(api.change(command(x, 'verify', 'other')), { code: 'GOALS_DAMAGED' });
});
test('A2 打回只影响后续质量，签收不推断正式采用或业务验收', async t => {
  const { api, dir } = await fixture(t);
  let view = await api.list();
  view = await api.change(command(view, 'verify', 'check'));
  for (const status of ['reject', 'pass']) {
    await writeFile(join(dir, '../marks.json'), JSON.stringify({ works: { a: { sign: { status, at: at('2:00') } } } }));
    const changed = await api.list();
    assert.equal(changed.units[0].sign.status, status);
    assert.equal(changed.units[0].quality, status === 'reject' ? 'rejected' : 'unknown');
    assert.equal(changed.units[0].adoption, 'unknown');
    assert.equal(changed.units[0].acceptance, 'unknown');
    assert.equal(changed.goals.find(g => g.id === view.units[0].id).paused, true);
  }
});

test('A2 即时派发丢回执后同号补记，排队幂等，目标日志损坏也不重派、不改原参数', async t => {
  const { dir, file } = await fixture(t, []);
  const dataDir = join(dir, '../..');
  const project = '/repo/demo', task = '目标内的私人内容';
  const input = { project, task, id: 'job1', workflow: 'dev' };
  const commands = [], runs = [], queue = [];
  const out = value => ({ stdout: JSON.stringify(value) });
  const api = createWorkbenchApi({ dataDir, t3DbPath: file, homeDir: dataDir, personalAiOsPath: project,
    runT3: async a => {
      if (a[1] === 'list') return out(runs);
      if (a[1] === 'store' && a[2] === 'list') return out(queue);
      if (a[1] === 'store' && a[2] === 'set') {
        queue.push({ key: a[3], value: JSON.parse(a[4]) });
        return out({});
      }
      if (a[1] !== 'start') assert.fail('不能派其他动作');
      commands.push(a);
      const run = { workflow: a[2], input: JSON.parse(a[4]), key: a[6], runId: 'run' + commands.length,
        startedAt: at('0:00'), endedAt: at('1:00'), status: 'completed' };
      runs.push(run);
      if (commands.length === 1) throw Error('回执丢失');
      return out({ run });
    } });
  await assert.rejects(api.dispatchNow(input), /回执丢失/);
  assert.equal((await api.dispatchNow(input)).deduplicated, true);
  const first = await api.goals.list();
  await api.dispatchNow(input);
  assert.equal((await api.goals.list()).revision, first.revision);
  assert.deepEqual(runs[0].input, { project, task, id: 'job1', implementer: 'claude', merge: true, autoloop: false });
  assert.equal(runs[0].key, 'dev/job1/');
  const queued = { ...input, task: '明晚再做', id: 'night-q', workflow: 'task' };
  await api.enqueueTask(queued);
  await api.enqueueTask(queued);
  assert.equal((await api.goals.list()).pending.length, 2);
  assert.equal(queue.length, 1);
  assert.equal(queue[0].value.task, queued.task);
  assert.ok(!(await readFile(join(dir, '1.json'), 'utf8')).includes(task));
  await unlink(join(dir, '1.json'));
  const other = { ...input, id: 'other', task: '独立工程' };
  assert.equal((await api.dispatchNow(other)).deduplicated, false);
  assert.equal((await api.dispatchNow(other)).deduplicated, true);
  assert.equal(commands.length, 2);
  await assert.rejects(api.goals.list(), { code: 'GOALS_DAMAGED' });
});

test('A2 同一修订两种操作只有一笔，来源缺失不让旧结论复活', async t => {
  const { api, file } = await fixture(t);
  const v = await api.list();
  const results = await Promise.allSettled(['verify', 'withdraw'].map(a => api.change(command(v, a, a))));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 'GOALS_CHANGED');
  const db = new DatabaseSync(file);
  db.exec("DELETE FROM workflow_runs WHERE run_id='a'");
  db.close();
  const missing = await api.list();
  assert.ok(missing.goals.find(g => g.id === v.units[0].id).paused);
  assert.equal(missing.history.length, 1);
  await rm(file);
  await assert.rejects(api.list(), { code: 'GOALS_UNAVAILABLE' });
});

test('A2 纠错核准后仍可撤回，不能撤掉已经被后续改组替代的旧修订', async t => {
  const { api } = await fixture(t);
  const v = await api.list(), b = v.units[1].id;
  const first = await api.change(command(v, 'link', 'one', { member: b }));
  const check = await api.change(command(first, 'verify', 'two'));
  const reverted = await api.change(command(check, 'undo', 'three', { undoOf: 'one' }));
  assert.equal(reverted.goals.length, 3);
  assert.equal(reverted.goals.filter(g => g.paused).length, 2);
  await assert.rejects(api.change(command(reverted, 'undo', 'four', { undoOf: 'one' })), { code: 'GOALS_CHANGED' });
});
