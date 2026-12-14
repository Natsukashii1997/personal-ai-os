import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, renameSync, readdirSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createWorkbenchApi } from '../workbench/server.mjs';
import { observe, recap, windowStart } from '../workbench/retrospect.mjs';
import { fakeWorkbench } from './helpers/fake-workbench.mjs';
import { devRun, nightRuns, makeT3Db, at, PR } from './helpers/t3-db.mjs';

function fixture(t, runs = [blocked('one')]) {
  const dir = mkdtempSync(join(os.tmpdir(), 'paios-results-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = makeT3Db(join(dir, 't3.sqlite'), { runs });
  const journal = join(dir, 'workbench/results');
  const clock = { time: at('7:00') };
  const reject = () => assert.fail('不派发、不联机、不发通知');
  const create = () => createWorkbenchApi({ homeDir: dir, dataDir: dir, t3DbPath: file, now: () => new Date(clock.time),
    github: { prs: reject }, sendFeishu: reject, runT3: reject }).results;
  const sql = q => {
    const db = new DatabaseSync(file);
    try { db.exec(q); } finally { db.close(); }
  };
  return { create, api: create(), clock, journal, file, sql };
}
function blocked(id, more = {}) {
  return devRun({ id, status: 'stopped', input: { ...devRun().input, id }, result: {}, prs: [],
    steps: [['impl-0', 'agent', at('0:00'), at('0:02'), { blocked: '不应外泄的原因' }]], ...more });
}
const begin = r => ({ revision: r.revision, days: r.days, from: r.from, action: 'start', token: r.suggestions[0].token });

test('北京时间统计含今天的自然日，不用滚动小时数，不接纳未知窗口', async t => {
  const now = Date.parse('2026-12-15T00:20:00+08:00');
  assert.equal(windowStart(now, 7), Date.parse('2026-12-09T00:00:00+08:00'));
  const { api, clock } = fixture(t, [blocked('before'), blocked('edge', { from: at('2:00'), to: at('2:10'), steps: [] })]);
  clock.time = new Date(now).toISOString();
  assert.deepEqual((await api.list(7)).rows.map(r => r.id), ['edge']);
  assert.equal((await api.list(30)).totals.runs, 2);
  await assert.rejects(api.list(8), { code: 'RESULTS_PERIOD' });
});

test('续办、试跑、首发分别统计。同一 PR 跨运行合并审查负担，未核准不算完成', async t => {
  const d = devRun();
  const runs = [d, devRun({ id: 'resume', input: { ...d.input, resume: { id: d.input.id, url: PR(7) } } }),
    devRun({ id: 'trial', input: { ...d.input, id: 'try-1-' + 'f'.repeat(32) } }),
    devRun({ id: 'unknown', steps: d.steps.filter(([s]) => !s.startsWith('review-')) })];
  const { totals: a, pulls, suggestions } = await fixture(t, runs).api.list();
  assert.deepEqual([a.runs, a.first, a.resumes, a.trials, a.done, a.pending], [4, 2, 1, 1, 3, 1]);
  assert.deepEqual([pulls.length, pulls[0].reviews, pulls[0].fixes, pulls[0].ids.length], [1, 6, 4, 4]);
  assert.deepEqual(suggestions, []);
});

test('夜班、分步和明确托管只各计一次，旧版缺少模式不推断托管，异常班次不报对齐', async t => {
  const runs = nightRuns();
  const f = fixture(t, [...runs, blocked('old', { input: { id: 'old', project: '/demo' } })]);
  const { totals: a, rows } = await f.api.list();
  assert.deepEqual([a.runs, a.children, a.nights, a.nightRuns, a.hosted, a.unknownMode, a.uncertainNights], [2, 2, 1, 1, 1, 1, 1]);
  assert.equal(rows.find(x => x.kind === 'task').host, 'night');
  f.sql(`UPDATE workflow_runs SET result_json='{"items":1}' WHERE run_id='night'`);
  assert.equal((await f.api.list()).totals.uncertainNights, 0);
});

test('查询未知后通过，等待单列，不冒充返修或失败。多来源 PR 矛盾不强行合并', async t => {
  const d = devRun();
  d.steps.splice(-1, 0, ['main-wait-0', 'sleep', at('0:33'), at('0:36')],
    ['main-check-1', 'step', at('0:36'), at('0:36'), { state: 'unknown' }]);
  const f = fixture(t, [d]);
  const r = await f.api.list();
  assert.deepEqual([r.totals.waitMs, r.totals.unknownChecks, r.totals.done, r.totals.fixes], [180000, 1, 1, 1]);
  assert.equal(r.suggestions[0].id, 'checks');
  f.sql(`UPDATE workflow_run_references SET url='${PR(45)}'`);
  const got = await f.api.list();
  assert.deepEqual([got.totals.done, got.pulls.length, got.totals.pending], [0, 0, 1]);
});

test('每日自动复盘同日重启和并发只留一条。失败不推进，恢复后补上，不写原文', async t => {
  const f = fixture(t);
  await Promise.all([f.api.daily(), f.api.daily()]);
  await f.create().daily();
  assert.equal((await f.api.list()).daily.length, 1);
  assert.deepEqual(readdirSync(f.journal), ['1.json']);
  assert.doesNotMatch(readFileSync(join(f.journal, '1.json'), 'utf8'), /不应外泄|\/repo|导出按钮/);
  f.clock.time = at('26:00');
  renameSync(f.file, f.file + '.moved');
  await f.api.daily();
  await assert.rejects(f.api.list(), { code: 'RESULTS_UNAVAILABLE' });
  renameSync(f.file + '.moved', f.file);
  const retry = await f.api.list();
  assert.ok(retry.error);
  assert.equal(retry.daily.length, 1);
  f.clock.time = at('26:16');
  await f.api.daily();
  assert.deepEqual((await f.api.list()).daily.map(e => e.day), ['2026-12-10', '2026-12-09']);
  assert.equal((await f.api.list()).error, '');
});

test('观察绑定服务端建议和样本，拒绝伪造、过时提交和重复写。失配时可撤回并保留原记录', async t => {
  const f = fixture(t);
  const a = await f.api.list();
  const change = begin(a);
  await assert.rejects(f.api.change({ ...change, token: '假' }), { code: 'RESULTS_CHANGED' });
  await assert.rejects(f.api.change({ ...change, from: a.from - 86400000 }), { code: 'RESULTS_CHANGED' });
  const responses = await Promise.allSettled([f.api.change({ ...change, baseline: { n: 45 } }), f.api.change(change)]);
  assert.equal(responses.filter(x => x.status === 'fulfilled').length, 1);
  const got = await f.create().list();
  assert.equal(got.watches[0].card.baseline.n, 1);
  assert.equal(got.watches[0].result.status, 'few');
  f.sql("UPDATE workflow_steps SET result_json='{}'");
  const stale = await f.api.list();
  assert.equal(stale.watches[0].result.status, 'changed');
  await f.api.change({ action: 'withdraw', key: got.watches[0].key, revision: got.revision });
  const after = await f.create().list();
  assert.ok(after.watches[0].until);
  assert.equal(after.watches[0].result, undefined);
  await assert.rejects(f.api.change({ ...change, revision: after.revision }), { code: 'RESULTS_CHANGED' });
  renameSync(join(f.journal, '2.json'), join(f.journal, '2.json.tmp'));
  await assert.rejects(f.api.list(), { code: 'RESULTS_DAMAGED' });
});

test('观察只比较开始后相同流程、版本和模式的首发。样本少、资料缺失和交付变差各自提示', () => {
  const at = Date.now();
  const row = (i, patch) => ({ id: String(i), kind: 'dev', start: at + i, source: 'first',
    engine: 8, version: '', host: 'on', blocked: i < 0, outcome: 'done', pulls: [], ...patch });
  const before = [-5, -4, -3, -2, -1].map(i => row(i));
  const [card] = recap({ rows: before, shifts: [] }, at, 7).suggestions;
  const rows = [...before, row(0), row(1), row(2), row(3), row(4), row(7, { source: 'resume' }),
    row(8, { version: '第 2 版' }), row(9, { engine: 9 }), row(10, { host: 'night' }), row(11, { source: 'trial' })];
  const stat = x => observe(card, x, at);
  assert.equal(stat(rows).status, 'few');
  assert.equal(stat([...rows, row(5, { outcome: 'unknown' })]).status, 'incomplete');
  assert.equal(stat([...rows, row(5, { outcome: 'parked' })]).status, 'worse');
  assert.equal(stat([...rows, row(5)]).status, 'lower');
  assert.equal(stat(rows.slice(1)).status, 'changed');
  assert.equal(stat([...before, ...[1, 2, 3, 4, 5].map(i => row(i, { blocked: true }))]).status, 'notLower');
});

test('工作台接口只允许观察、撤回。拒绝跨站写和客户端配置，不调用派发和通知', async t => {
  const w = await fakeWorkbench(t);
  const url = w.url + 'api/results';
  const send = origin => fetch(url, { method: 'POST', body: '{"action":"select","host":true}',
    headers: { 'Content-Type': 'application/json', ...(origin && { Origin: origin }) } });
  assert.equal((await fetch(url + '?days=8')).status, 400);
  const r = await (await fetch(url)).json();
  assert.ok(r.ok && r.totals.runs > 0);
  assert.equal((await send('https://example.com')).status, 403);
  assert.equal((await send()).status, 400);
  assert.deepEqual(w.log, []);
  assert.deepEqual(w.feishu, []);
});

test('两个工作台同时观察只有一个成功，既有日志的撤回不依赖 T3 在线', async t => {
  const f = fixture(t), other = f.create();
  const action = begin(await f.api.list());
  const res = await Promise.allSettled([f.api.change(action), other.change(action)]);
  assert.equal(res.filter(r => r.status === 'fulfilled').length, 1);
  const saved = await other.list();
  assert.equal(saved.watches.length, 1);
  renameSync(f.file, f.file + '.off');
  await f.api.change({ action: 'withdraw', key: saved.watches[0].key, revision: saved.revision });
  renameSync(f.file + '.off', f.file);
  assert.ok((await other.list()).watches[0].until);
});

test('旧版缺少模式和未结束的受阻运行只进总数，不能推荐观察', async t => {
  const f = fixture(t, [blocked('old', { input: { project: '/demo', id: 'old' } }),
    blocked('busy', { status: 'running', to: null })]);
  const r = await f.api.list();
  assert.deepEqual([r.totals.runs, r.totals.unknownMode, r.totals.pending], [2, 1, 1]);
  assert.deepEqual(r.suggestions, []);
});

test('自动复盘独立核对活动观察，撤回后不再追踪，旧快照不随撤回改变', async t => {
  const f = fixture(t);
  await f.api.change(begin(await f.api.list()));
  f.clock.time = at('26:00');
  await f.create().daily();
  const result = await f.api.list();
  assert.equal(result.daily[0].active.length, 1);
  const [w] = result.watches;
  assert.deepEqual(result.daily[0].active[0], { key: w.key, status: 'few', next: { n: 0, hits: 0, done: 0 }, excluded: 0 });
  await f.api.change({ action: 'withdraw', key: w.key, revision: result.revision });
  f.clock.time = at('50:00');
  await f.api.daily();
  const after = await f.create().list();
  assert.deepEqual(after.daily.map(s => s.active.length), [0, 1]);
  assert.deepEqual(after.daily[1].active, result.daily[0].active);
});

test('快照后到落盘前新开工的工程，重开后进入观察。同毫秒已在库的工程不重算', async t => {
  const f = fixture(t, [blocked('one'), blocked('busy', { status: 'running', from: at('7:00'), to: null, steps: [] })]);
  const { createResults } = await import('../workbench/results.mjs');
  const { readT3 } = await import('../workbench/t3-db.mjs');
  const action = begin(await f.api.list());
  const api = createResults({ dir: f.journal, now: () => new Date(f.clock.time), HttpError: Error,
    readDb: fn => readT3(f.file, fn), thinking: { async results() {
      for (const [id, start] of [['same', at('7:00')], ['later', at('7:01')]]) {
        f.sql(`INSERT INTO workflow_runs(run_id, workflow, version, input_json, status, started_at, ended_at)
          SELECT '${id}', workflow, version, json_set(input_json,'$.id','${id}'), 'stopped', '${start}', '${at('7:02')}'
          FROM workflow_runs WHERE run_id='one'`);
      }
      f.clock.time = at('7:03');
      return [];
    } } });
  await api.change(action);
  f.sql(`UPDATE workflow_runs SET status='stopped', ended_at='${at('7:04')}' WHERE run_id='busy'`);
  f.clock.time = at('7:05');
  const [watch] = (await f.create().list()).watches;
  assert.deepEqual(watch.result.after.map(r => r.id).sort(), ['later', 'same']);
  assert.equal(watch.result.next.n, 2);
  assert.equal(watch.asOf, Date.parse(at('7:00')));
  assert.equal(watch.at, at('7:03'));
});

test('只改分步子执行版本就应停止原对照，按实际版本组合分组，缺版本不出建议', async t => {
  const f = fixture(t, nightRuns());
  const first = await f.api.list();
  const stop = r => r.suggestions.find(c => c.id === 'stop');
  await f.api.change({ ...begin(first), token: stop(first).token });
  f.sql("UPDATE workflow_runs SET version=8 WHERE parent_run_id='job'");
  const newer = await f.create().list();
  assert.equal(newer.watches[0].result.status, 'changed');
  assert.notEqual(stop(newer).key, stop(first).key);
  f.sql("UPDATE workflow_runs SET version=7 WHERE run_id='job-2'");
  const mixed = await f.api.list();
  assert.equal(stop(mixed).childEngines, '7+8');
  const rows = [first, newer, mixed].map((r, i) => ({ ...r.rows[0], id: 'task' + i }));
  const groups = recap({ rows, shifts: [] }, first.at, 7).suggestions.filter(c => c.id === 'stop');
  assert.deepEqual(groups.map(c => c.baseline.n), [1, 1, 1]);
  const later = rows.map(r => ({ ...r, id: 'new-' + r.id, start: first.at + 1 }));
  for (const card of groups) assert.equal(observe(card, [...rows, ...later], first.at).next.n, 1);
  f.sql("UPDATE workflow_runs SET version=NULL WHERE run_id='job-1'");
  assert.equal(stop(await f.api.list()), undefined);
});

test('同版首发的模式未知时暂停对比，不把缺失记录当作触发占比下降', async t => {
  const f = fixture(t, [blocked('before'), blocked('missing', { input: { project: '/repo/demo', id: 'missing' } })]);
  const { rows, at } = await f.api.list();
  const item = (i, patch) => ({ ...rows.find(r => r.id === 'before'), id: String(i), start: at + i, ...patch });
  const before = [-5, -4, -3, -2, -1].map(i => item(i));
  const [card] = recap({ rows: before, shifts: [] }, at, 7).suggestions;
  const known = [...before, ...[1, 2, 3, 4, 5].map(i => item(i, { blocked: false }))];
  const unknown = { ...rows.find(r => r.id === 'missing'), start: at + 6 };
  assert.equal(unknown.host, 'unknown');
  for (const row of [unknown, { ...unknown, outcome: 'unverified' }]) {
    const x = observe(card, [...known, row], at);
    assert.deepEqual([x.status, x.next.n, x.excluded, x.after.length], ['incomplete', 5, 1, 6]);
  }
  for (const patch of [{ host: 'host' }, { engine: 9 }, { version: '第 2 版' }, { source: 'resume' }, { source: 'trial' }])
    assert.equal(observe(card, [...known, { ...unknown, ...patch }], at).status, 'lower');
});

test('取基准时间后、建 SQLite 快照前写入的首发留给后续观察，真未来时间仍拒绝', async t => {
  const f = fixture(t);
  const { readT3 } = await import('../workbench/t3-db.mjs');
  const action = begin(await f.api.list());
  const late = new Date(Date.parse(f.clock.time) + 1).toISOString();
  const newApi = createWorkbenchApi({ dataDir: join(f.journal, '../..'), homeDir: join(f.journal, '../..'),
    now: () => new Date(f.clock.time),
    readDb: fn => {
      f.clock.time = late;
      f.sql(`INSERT INTO workflow_runs(run_id, workflow, version, input_json, status, started_at, ended_at)
        SELECT 'new', workflow, version, json_set(input_json,'$.id','new'), 'stopped', '${late}', '${late}'
        FROM workflow_runs WHERE run_id='one';
        INSERT INTO workflow_steps(run_id, name, kind, status, started_at, ended_at, result_json)
        SELECT 'new', name, kind, status, '${late}', '${late}', result_json FROM workflow_steps WHERE run_id='one'`);
      return readT3(f.file, fn);
    },
  }).results;
  await newApi.change(action);
  const [watch] = (await f.create().list()).watches;
  assert.equal(watch.asOf, Date.parse(at('7:00')));
  assert.deepEqual(watch.card.ids, ['one']);
  assert.deepEqual(watch.result.after.map(r => r.id), ['new']);
  assert.deepEqual(watch.result.next, { hits: 1, n: 1, done: 0 });
  f.sql(`UPDATE workflow_runs SET started_at='${at('7:01')}' WHERE run_id='new'`);
  await assert.rejects(f.api.list(), { code: 'RESULTS_UNAVAILABLE' });
});
