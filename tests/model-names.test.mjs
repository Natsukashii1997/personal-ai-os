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
import { at, devRun, makeT3Db, nightRuns } from './helpers/t3-db.mjs';

const OPUS = { who: 'claude', model: 'claude-opus-5-6' }, FABLE = { who: 'claude', model: 'claude-fable-5-2' };
// 把一件活的写和审换成指定的人；edit 改单独几步
const cast = (writer, reviewer) => devRun().steps.map(s => (s[1] !== 'agent' ? s : [...s.slice(0, 5), /^review/.test(s[0]) ? reviewer : writer]));
// 同一家的两个型号互审要有负责人设置，核对时才认它是独立审查
const pick = x => ({ first: x, backup: null });
const solo = (over = {}) => devRun({ version: 8, steps: cast(OPUS, FABLE), ...over, input: { ...devRun().input, rolesLocked: true, roles: { plan: pick(OPUS), impl: pick(OPUS), review: pick(FABLE) } } });
function open(t, run, runs = [run]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paios-models-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = makeT3Db(path.join(dir, 't3.sqlite'), { runs });
  return { file, ...readT3(file, db => { const tree = db.work(run.id); return { tree, models: db.models([tree, ...tree.children].flatMap(n => n.steps.map(s => s.threadId))) }; }) };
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

test('名字优先用 T3 清单里的叫法，和「负责人」页签一个样；清单里没有的照编号换', t => {
  const { tree, models } = open(t, devRun({ steps: cast({ who: 'antigravity', model: 'gemini-pro-orchestrator' }, { who: 'codex', model: 'gpt-5-old' }) }));
  const w = buildWork(tree, { models, names: { 'gemini-pro-orchestrator': 'Orchestrator (Carbon)' } });
  assert.equal(w.events.find(e => e.k === 'ho').nm, 'Orchestrator (Carbon)');
  assert.equal(w.events.find(e => e.k === 'ho').toNm, 'GPT-5 Old');
});

test('审查时拦下的写审查的型号，实现时停下的写实现的；认不出是谁的不写型号', t => {
  const stopped = detail => { const x = open(t, solo({ status: 'stopped', detail, result: null, steps: cast(OPUS, FABLE).slice(0, 3) })); return buildWork(x.tree, { models: x.models }).report.pending[0].from; };
  assert.equal(stopped('等常浩：审查方（claude）判定碰到了硬清单或要常浩定的事（导航）：P1：导航少了一项，PR 保留'), 'Fable 5.2 · 审查时拦下');
  assert.equal(stopped('等常浩：要不要保留旧按钮'), 'Opus 5.6 · 实现时停下');
  const x = open(t, solo({ steps: cast({ who: 'someone', model: 'claude-opus-5-6' }, FABLE) }));
  assert.equal(buildWork(x.tree, { models: x.models }).events.find(e => e.ti === '实现做完').nm, undefined);
});

test('分步推进：拆解、看进度和每一步的子运行都写型号', t => {
  const M = { claude: 'claude-opus-5-6', codex: 'gpt-6.2-sol', antigravity: 'gemini-4-neon' };
  const runs = nightRuns().map(r => ({ ...r, steps: r.steps?.map(s => (s[1] === 'agent' ? [...s.slice(0, 5), { ...s[5], model: M[s[5].who] }] : s)) }));
  const { tree, models } = open(t, runs.find(r => r.id === 'job'), runs), w = buildWork(tree, { models });
  const NAME = { claude: 'Opus 5.6', codex: 'GPT-6.2 Sol', antigravity: 'Gemini 4 Neon' }, by = w.events.filter(e => NAME[e.a]);
  assert.ok(by.some(e => e.ti === '拆解完成') && by.some(e => e.ti === '看了一眼整体进度') && by.some(e => e.ti === '实现做完' && e.s > 0), by.map(e => e.ti).join('、'));
  for (const e of by) assert.equal(e.nm, NAME[e.a], e.ti);
  for (const s of w.report.spans.filter(s => NAME[s.a])) assert.equal(s.nm, NAME[s.a]);
});

const skip = CHROME ? false : '本机没有 Chrome';
const NEON = { who: 'antigravity', model: 'gemini-4-neon' }, SOL = { who: 'codex', model: 'gpt-6.2-sol' }, OUT = { failed: 'usage limit reached' };
const agent = (name, from, to, who, value = null) => [name, 'agent', at(from), at(to), value, who];
const pass = { verdict: 'pass', issues: [], summary: '没有新问题' }, made = { summary: '做完了', blocked: '' };
const tail = devRun().steps.slice(6), after = (...head) => [...head, ...tail];
// 放得最满的几种：一家两个长名、额度用完带小字、一家三个以上型号
const FULL = {
  long: after(agent('impl-0', '0:00', '0:08', { ...NEON, model: 'gemini-4-hydrogen' }, made), agent('review-0-0', '0:08', '0:16', { who: 'codex', model: 'gpt-6.3-astra' }, pass)),
  pair: after(agent('impl-0', '0:00', '0:08', { ...NEON, model: 'gemini-4-carbon' }, made), agent('review-0-0', '0:08', '0:16', NEON, pass)),
  quota: after(agent('impl-0', '0:00', '0:04', { ...OPUS, ...OUT }), agent('impl-1', '0:04', '0:10', SOL, made), agent('review-0-0', '0:10', '0:16', FABLE, pass)),
  neon: after(agent('impl-0', '0:00', '0:04', { ...NEON, ...OUT }), agent('impl-1', '0:04', '0:10', SOL, made), agent('review-0-0', '0:10', '0:16', FABLE, pass)),
  many: after(agent('impl-0', '0:00', '0:04', { ...OPUS, ...OUT }), agent('impl-1', '0:04', '0:10', { who: 'claude', model: 'claude-sonnet-5-6' }, made), agent('review-0-0', '0:10', '0:16', FABLE, pass)),
};
for (const [width, height] of [[1440, 900], [1280, 800]]) test(`浏览器 ${width}：流程页和报告写型号，名字不挤不截断`, { skip }, async t => {
  const project = '/repo/paios', w = await fakeWorkbench(t, { liveModel: 'claude-opus-5-6', done: [{ id: 'duo', project, run: solo({ id: 'duo' }) }, ...Object.entries(FULL).map(([id, steps]) => ({ id, project, run: { steps } }))] });
  const p = await openPage(t, { width, height });
  const names = () => p.run(`[...document.querySelectorAll('#s4 .rp-ln .who>span:last-child')].map(e => e.innerText)`);
  // 名字整个落在自己那一格里：不压到右边的条，不高出这一行；超宽的只许是写明的那几个
  const cut = () => p.run(`[...document.querySelectorAll('#s4 .rp-ln .nm')].filter(e => e.scrollWidth > e.clientWidth).map(e => e.title)`);
  const fits = () => p.run(`document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('#s4 .rp-ln')].every(r => { const n = r.querySelector('.who>span:last-child').getBoundingClientRect(), t = r.querySelector('.trk').getBoundingClientRect(), b = r.getBoundingClientRect(); return n.right <= t.left && n.top >= b.top && n.bottom <= b.bottom; })`);
  const report = async id => { await p.go(`${w.url}#/${id}/report`); await p.until('报告出来', () => p.has('#s4 .rp-ln')); assert.ok(await fits(), id); };
  await report('duo');
  assert.deepEqual(await names(), ['Opus 5.6\nFable 5.2']);
  assert.match(await p.run(`document.querySelector('#s4 .trk i').title`), /^Opus 5\.6 \d\d:\d\d–/);
  await p.click('#s4 [data-back]');
  await p.until('流程出来', () => p.has('#s3 .hoff'));
  assert.equal(await p.run(`document.querySelector('#s3 .hoff').innerText.replace(/\\s+/g, ' ').trim()`), 'Opus 5.6 Fable 5.2');
  assert.ok(await p.run('document.documentElement.scrollWidth <= innerWidth'));
  for (const [id, want, over] of [
    ['long', ['Gemini 4 Hydrogen', 'GPT-6.3 Astra'], ['Gemini 4 Hydrogen']], ['pair', ['Gemini 4 Carbon\nGemini 4 Neon'], []],
    ['quota', ['Opus 5.6\nFable 5.2\n额度用完', 'GPT-6.2 Sol'], []], ['neon', ['Fable 5.2', 'Gemini 4 Neon\n额度用完', 'GPT-6.2 Sol'], []],
    ['many', ['Opus 5.6\n等 3 个型号\n额度用完'], []]]) {
    await report(id);
    assert.deepEqual(await names(), want, id);
    assert.deepEqual(await cut(), over, id);
  }
  // 在跑的：大标题写型号，右栏小卡放不下，写哪一家
  await p.go(`${w.url}#/live`);
  await p.until('大标题写型号', async () => (await p.text('#s3 .exec-h')) === 'Opus 5.6 在实现');
  assert.equal(await p.text('#s3 .hr3 .h1 b'), 'Claude 在实现');
  assert.deepEqual(p.errors, []);
});
