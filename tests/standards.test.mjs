import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { originalTask } from '../workbench/public/standard-plan.js';
import { createWorkbenchApi } from '../workbench/server.mjs';
import { fakeWorkbench } from './helpers/fake-workbench.mjs';
import { CHROME, openPage } from './helpers/chrome.mjs';

const fields = { workflow: 'dev', name: '核对字段', note: '先检查兼容性', acceptance: '验证新旧输入', implementer: 'codex', revision: 'initial' };
const post = async (w, route, body) => {
  const response = await fetch(w.url + 'api/standards/' + route, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
  return response.json();
};

test('两个服务同时保存只有一个能成功，重启可读，旧页面、畸形输入、断档和损坏均不覆盖', async t => {
  const w = await fakeWorkbench(t);
  const dataDir = join(w.dir, 'data'), dir = join(dataDir, 'workbench/standards');
  const api = () => createWorkbenchApi({ dataDir, runT3: () => assert.fail('本地版本管理不能调用 T3') }).standards;
  for (const patch of [{ workflow: 'research' }, { implementer: 'gpt' }, { name: '  ' }, { note: null }, { acceptance: 'a'.repeat(1501) }])
    await assert.rejects(api().save({ ...fields, ...patch }), { code: 'STANDARD_INVALID' });
  const writes = await Promise.allSettled([api().save(fields), api().save({ ...fields, name: '第二个窗口' })]);
  assert.equal(writes.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal(writes.find(x => x.status === 'rejected').reason.code, 'STANDARD_CHANGED');
  const c = await api().read();
  assert.deepEqual(c, writes.find(x => x.status === 'fulfilled').value);
  await assert.rejects(api().save(fields), { code: 'STANDARD_CHANGED' });
  const next = await api().save({ ...fields, revision: c.revision, name: '另一版', implementer: 'antigravity' });
  assert.deepEqual(next.dev.versions[1], c.dev.versions[1]);
  assert.deepEqual(next.dev.versions.map(v => v.number), [0, 1, 2]);
  assert.deepEqual(readdirSync(dir).sort(), ['1.json', '2.json']);
  writeFileSync(join(dir, '.DS_Store'), '');
  assert.deepEqual(await api().read(), next);
  const file = join(dir, '1.json'), copy = readFileSync(file, 'utf8');
  renameSync(file, file + '.tmp');
  await assert.rejects(api().read(), { code: 'STANDARD_DAMAGED' });
  for (const bad of ['{"event":', copy.replace('验证新旧输入', '不同的要求')]) {
    writeFileSync(file, bad);
    await assert.rejects(api().save({ ...fields, revision: next.revision }), { code: 'STANDARD_DAMAGED' });
    assert.equal(readFileSync(file, 'utf8'), bad);
  }
});

test('保存新版不带执行方时沿用所复制的那一版，没有那一版就用当前选用的；带了照旧生效', async t => {
  const w = await fakeWorkbench(t), { implementer, ...rest } = fields;
  const a = await post(w, 'save', fields);
  assert.equal(a.dev.versions[1].implementer, 'codex');
  const b = await post(w, 'save', { ...rest, revision: a.revision, standard: a.dev.versions[1].key });
  assert.equal(b.dev.versions[2].implementer, 'codex');
  const c = await post(w, 'save', { ...rest, revision: b.revision });
  assert.equal(c.dev.versions[3].implementer, 'claude');
});

test('预览校验项目和完整长度，不信客户端的核准与执行方，失败不派单也不改变当前版本', async t => {
  const w = await fakeWorkbench(t);
  const saved = await post(w, 'save', { ...fields, verified: true, project: '/private', task: '绝不能保存的任务' });
  const standard = saved.dev.versions[1].key;
  const body = { workflow: 'dev', standard, id: 'sample-a', task: '试一次', project: '/repo/paios', revision: saved.revision };
  assert.doesNotMatch(JSON.stringify(saved), /private|绝不能保存/);
  assert.equal((await post(w, 'select', body)).error.code, 'TRIAL_REQUIRED');
  assert.equal((await post(w, 'preview', { ...body, project: '/outside' })).error.code, 'PROJECT_NOT_ALLOWED');
  assert.equal((await post(w, 'preview', { ...body, task: 'x'.repeat(20000) })).error.code, 'STANDARD_INVALID');
  assert.equal((await post(w, 'preview', { ...body, implementer: 'claude' })).implementer, 'codex');
  assert.equal((await post(w, 'trial', body)).error.code, 'PREVIEW_REQUIRED');
  assert.deepEqual(w.log, []);
  const { preview } = await post(w, 'preview', body);
  const attempt = await post(w, 'trial', { ...body, confirm: preview, merge: false, autoloop: true });
  assert.equal(w.sent('start').length, 1);
  assert.deepEqual([attempt.payload.merge, attempt.payload.autoloop, attempt.payload.implementer], [true, false, 'codex']);
  const c = await (await fetch(w.url + 'api/standards')).json();
  const check = { ...body, revision: c.revision, id: attempt.id, runId: 'dev-ok' };
  assert.equal((await post(w, 'verify', check)).error.code, 'TRIAL_UNKNOWN');
  land(w, attempt.payload, 'gap');
  assert.equal((await post(w, 'verify', check)).error.code, 'TRIAL_INCOMPLETE');
  assert.equal((await post(w, 'select', check)).error.code, 'TRIAL_REQUIRED');
  assert.deepEqual(w.feishu, []);
});

// 用刚派出的输入把临时库里的示例转为对应运行。gap 缺审查，dev-ok 有完整交付证据。
function land(w, input, runId = 'dev-ok') {
  const db = new DatabaseSync(join(w.dir, 't3.sqlite'));
  try {
    db.prepare('UPDATE workflow_runs SET input_json=?,version=8,idempotency_key=? WHERE run_id=?')
      .run(JSON.stringify(input), `dev/${input.id}/`, runId);
  } finally { db.close(); }
}

const skip = CHROME || process.env.CI ? false : '本机没有 Chrome';
for (const [width, height] of [[1440, 900], [1280, 800]]) test(`浏览器 ${width}：保存、预览、确认派一次、核准、选择、刷新派单与回退`, { skip }, async t => {
  const w = await fakeWorkbench(t), p = await openPage(t, { width, height });
  const click = k => p.click(`#standards [data-do="${k}"]`);
  const side = async () => {
    await p.mouse('mouseMoved', { x: 50, y: 450 });
    await p.click('#navSettings');
    await p.until('打开版本管理', () => p.has('#standards[open] .std-list'));
    assert.ok(await p.run('document.querySelector("#standards").scrollWidth <= document.querySelector("#standards").clientWidth'));
  };
  await p.go(w.url);
  await p.click('#ta'); await p.type('原有草稿');
  await side();
  await click('new');
  for (const k of ['name', 'note', 'acceptance']) {
    await p.click(`#standards [name="${k}"]`);
    await p.type(fields[k]);
  }
  // 执行方不在版本里选了（#161），沿用所复制那一版的
  assert.equal(await p.has('#standards [data-agent]'), false);
  await click('save');
  await click('test');
  await p.click('#standards [name="task"]'); await p.type('核对接口');
  await click('preview');
  await p.until('显示风险', () => p.has('#standards .std-warn'));
  assert.match(await p.text('#standards .std-warn'), /合并/);
  assert.match(await p.text('#standards .std-main'), /验证新旧输入/);
  assert.deepEqual(w.log, []);
  await click('confirm');
  await p.until('派出试跑', () => w.sent('start').length === 1);
  const input = w.sent('start')[0][2];
  assert.match(input.id, /^try-1-/);
  land(w, input);
  await p.go(w.url);
  assert.equal(await p.value('#ta'), '原有草稿');
  await side();
  await p.click('[data-ver="1"]');
  assert.ok(!await p.has('[data-do="select"]'));
  assert.match(await p.text('[data-do="report"]'), /查看试跑/);
  await click('verify'); await click('select');
  await p.until('启用', async () => (await p.text('[data-ver="1"]')).includes('正在用'));
  await click('close');
  await p.go(w.url);
  await p.click('#send');
  await p.until('模版带版本', async () => (await p.text('#wfMeta')).includes('第 1 版'));
  assert.match(await p.text('#wfMeta'), /Claude/);
  await p.click('#start');
  await p.until('正常开始', () => w.sent('start').length === 2);
  const sent = w.sent('start')[1][2];
  assert.equal(sent.implementer, 'claude');
  assert.equal(sent.task, '原有草稿\n\n【本版验收要求】\n验证新旧输入');
  await p.go(w.url);
  await side();
  await p.click('[data-ver="0"]');
  assert.match(await p.text('[data-do="select"]'), /回退到内置版/);
  await click('select');
  await p.until('内置版生效', async () => (await p.text('[data-ver="0"]')).includes('正在用'));
  assert.equal(w.sent('start').length, 2);
  assert.deepEqual(p.errors, []);
});

test('用夜班任务重新起草只剥离旧版本要求，保留睡前答复', () => {
  const id = 'night-2026-12-08-q-std-1-' + 'a'.repeat(32);
  const answers = '\n\n常浩睡前答复：\n问：导出放哪\n答：按推荐：放右上角';
  const task = '补导出\n\n【本版验收要求】\n兼容旧版' + answers;
  assert.equal(originalTask({ id, task }), '补导出' + answers);
  assert.equal(originalTask({ id: 'legacy', task }), task);
});

for (const lost of ['唯一记录', '整个目录', '最后一条']) test(`丢失${lost}时不返回旧状态或内置版，也不能直接另存覆盖`, async t => {
  const w = await fakeWorkbench(t);
  const dataDir = join(w.dir, 'data'), dir = join(dataDir, 'workbench/standards');
  const api = () => createWorkbenchApi({ dataDir }).standards;
  assert.equal((await api().read()).dev.selected, 0);
  const c = await api().save(fields);
  if (lost === '最后一条') await api().save({ ...fields, revision: c.revision, name: '第二版' });
  const target = lost === '整个目录' ? dir : join(dir, lost === '唯一记录' ? '1.json' : '2.json');
  renameSync(target, target + '.tmp');
  await assert.rejects(api().read(), { code: 'STANDARD_DAMAGED' });
  await assert.rejects(api().save(fields), { code: 'STANDARD_DAMAGED' });
  renameSync(target + '.tmp', target);
  assert.equal((await api().read()).dev.versions.length, lost === '最后一条' ? 3 : 2);
});
