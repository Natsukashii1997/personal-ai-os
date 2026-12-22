// 流程页和报告写明实际用的型号（#169）：名字取自 T3 的线程记录，读不到就照旧写哪一家；步骤记录和证据指纹不受影响
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readT3 } from '../workbench/t3-db.mjs';
import { buildWork, modelName } from '../workbench/works.mjs';
import { CHROME, openPage } from './helpers/chrome.mjs';
import { fakeWorkbench } from './helpers/fake-workbench.mjs';
import { at, devRun, makeT3Db } from './helpers/t3-db.mjs';

const OPUS = { who: 'claude', model: 'claude-opus-5-6' }, FABLE = { who: 'claude', model: 'claude-fable-5-2' };
// 把一件活的写和审换成指定的人；edit 改单独几步
const cast = (writer, reviewer) => devRun().steps.map(s => (s[1] !== 'agent' ? s : [...s.slice(0, 5), /^review/.test(s[0]) ? reviewer : writer]));
// 同一家的两个型号互审要有负责人设置，核对时才认它是独立审查
const pick = x => ({ first: x, backup: null });
const solo = (over = {}) => devRun({ version: 8, steps: cast(OPUS, FABLE), ...over, input: { ...devRun().input, rolesLocked: true, roles: { plan: pick(OPUS), impl: pick(OPUS), review: pick(FABLE) } } });
function open(t, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paios-models-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = makeT3Db(path.join(dir, 't3.sqlite'), { runs: [run] });
  return { file, ...readT3(file, db => { const tree = db.work(run.id); return { tree, models: db.models(tree.steps.map(s => s.threadId)) }; }) };
}

test('型号编号换成页面上的短名，和「负责人」页签一致；认不出的原样写', () => {
  const names = { 'claude-opus-5-6': 'Opus 5.6', 'claude-fable-5-2': 'Fable 5.2', 'claude-sonnet-5': 'Sonnet 5', 'claude-haiku-4-5-20251001': 'Haiku 4.5', 'claude-opus-5-6[1m]': 'Opus 5.6',
    'gpt-6.2-sol': 'GPT-6.2 Sol', 'gpt-6-astra': 'GPT-6 Astra', 'gemini-4-neon': 'Gemini 4 Neon', whatever: 'whatever' };
  assert.deepEqual(Object.fromEntries(Object.keys(names).map(k => [k, modelName(k)])), names);
});

test('全程 Claude：交接、退回、报告都写得出是哪个型号', t => {
  const { tree, models } = open(t, solo()), w = buildWork(tree, { models });
  assert.deepEqual(w.events.filter(e => e.k === 'ho').map(e => [e.ti, e.nm, e.toNm]), [
    ['交给 Fable 5.2 审查', 'Opus 5.6', 'Fable 5.2'], ['退回给 Opus 5.6 修', 'Fable 5.2', 'Opus 5.6'], ['交给 Fable 5.2 审查', 'Opus 5.6', 'Fable 5.2']]);
  assert.match(w.report.lead, /审查退回 2 条，Opus 5\.6 都修完了/);
  assert.equal(w.report.fig.find(f => f[2] === '问题拦在合并前')[3], 'Fable 5.2 退回，Opus 5.6 修完');
  assert.deepEqual(w.report.fig.find(f => f[2] === '上手的执行方').slice(0, 4), [1, '家', '上手的执行方', 'Opus 5.6、Fable 5.2']);
  assert.equal(w.report.handled.at(-1).q, 'Fable 5.2 退回的 2 条，已经修完');
  assert.deepEqual(w.report.spans.map(s => s.nm), ['Opus 5.6', 'Fable 5.2', 'Opus 5.6', 'Fable 5.2']);
});

test('换人、在跑和停下等你定，也写型号', t => {
  const steps = [['impl-0', 'agent', at('0:00'), at('0:05'), null, { ...OPUS, failed: 'usage limit' }], ['impl-1', 'agent', at('0:05'), undefined, null, { who: 'antigravity', model: 'gemini-4-neon' }]];
  const a = open(t, devRun({ status: 'running', to: undefined, result: null, prs: [], steps })), w = buildWork(a.tree, { models: a.models });
  const e = w.events.find(x => x.k === 'err');
  assert.deepEqual([e.ti, e.nx], ['Opus 5.6 没做完', '换 Gemini 4 Neon 接着做']);
  assert.deepEqual([w.now.a, w.now.nm, w.now.t], ['antigravity', 'Gemini 4 Neon', '在实现']);
  // 挂起的事写实现的那个型号；写和审同一家时不能写成审查的
  const b = open(t, solo({ result: { ...devRun().result, pending: [{ kind: 'found', what: '导出的文件名要不要带日期', why: '现在分不清' }] } }));
  assert.equal(buildWork(b.tree, { models: b.models }).report.pending[0].from, 'Opus 5.6 · 实现时发现');
});

test('读不到型号就照旧写哪一家；型号不进步骤记录', t => {
  const named = open(t, solo()), plain = open(t, solo({ steps: cast({ who: 'claude' }, { who: 'claude' }) }));
  assert.deepEqual(plain.models, {});
  assert.deepEqual(named.tree, plain.tree, '步骤记录要算证据指纹，多一个字段都会变');
  assert.deepEqual(buildWork(plain.tree, { models: plain.models }), buildWork(named.tree));
  assert.equal(buildWork(named.tree).events.find(e => e.k === 'ho').ti, '交给 Claude 审查');
  // 老库没有这一列、内容坏了，都不能拖垮整页
  const db = new DatabaseSync(named.file);
  db.exec("UPDATE orchestration_v2_projection_threads SET payload_json='{坏的'");
  assert.deepEqual(readT3(named.file, x => x.models(['th-dev-ok-impl-0'])), {});
  db.exec('ALTER TABLE orchestration_v2_projection_threads DROP COLUMN payload_json');
  db.close();
  assert.deepEqual(readT3(named.file, x => x.models(['th-dev-ok-impl-0'])), {});
});

const skip = CHROME ? false : '本机没有 Chrome';
for (const [width, height] of [[1440, 900], [1280, 800]]) test(`浏览器 ${width}：流程页和报告写型号，名字不挤不截断`, { skip }, async t => {
  const LONG = [{ who: 'codex', model: 'gpt-6.3-astra' }, { who: 'antigravity', model: 'gemini-4-hydrogen' }];
  const project = '/repo/paios', w = await fakeWorkbench(t, { done: [{ id: 'duo', project, run: solo({ id: 'duo' }) }, { id: 'long', project, run: { steps: cast(...LONG) } }] });
  const p = await openPage(t, { width, height });
  const names = () => p.run(`[...document.querySelectorAll('#s4 .rp-ln .who>span:last-child')].map(e => e.innerText)`);
  // 名字整个落在自己那一格里，不压到右边的条，也不高出这一行
  const fits = () => p.run(`document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('#s4 .rp-ln')].every(r => { const n = r.querySelector('.who>span:last-child').getBoundingClientRect(), t = r.querySelector('.trk').getBoundingClientRect(), b = r.getBoundingClientRect(); return n.right <= t.left && n.top >= b.top && n.bottom <= b.bottom; })`);
  await p.go(`${w.url}#/duo/report`);
  await p.until('报告出来', () => p.has('#s4 .rp-ln'));
  assert.deepEqual(await names(), ['Opus 5.6\nFable 5.2']);
  assert.ok(await fits());
  await p.click('#s4 [data-back]');
  await p.until('流程出来', () => p.has('#s3 .hoff'));
  assert.equal(await p.run(`document.querySelector('#s3 .hoff').innerText.replace(/\\s+/g, ' ').trim()`), 'Opus 5.6 Fable 5.2');
  assert.ok(await p.run('document.documentElement.scrollWidth <= innerWidth'));
  await p.go(`${w.url}#/long/report`);
  await p.until('报告出来', () => p.has('#s4 .rp-ln'));
  assert.deepEqual(await names(), ['Gemini 4 Hydrogen', 'GPT-6.3 Astra']);
  assert.ok(await fits());
  assert.deepEqual(p.errors, []);
});
