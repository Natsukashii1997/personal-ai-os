// 模版页、排队页、版本说明画的负责人跟着「负责人」设置走（#163）。服务是真的，T3 是假的，只能算「替身通过」。
// 没有设置时和定稿逐像素一样，由 tests/decided-ui.test.mjs 守着。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dirname, join } from 'node:path';
import { crewOf } from '../workbench/roles.mjs';
import { CHROME, openPage } from './helpers/chrome.mjs';
import { fakeWorkbench } from './helpers/fake-workbench.mjs';

const pick = (who, model) => ({ who, model });
const OPUS = pick('claude', 'claude-opus-5-6'), FABLE = pick('claude', 'claude-fable-5-2'), SOL = pick('codex', 'gpt-6.2-sol'), NEON = pick('antigravity', 'gemini-4-neon');
const role = (first, backup = null) => ({ first, backup });
const ALL_CLAUDE = { plan: role(OPUS), impl: role(OPUS), review: role(FABLE) };
const MIXED = { plan: role(SOL), impl: role(NEON), review: role(OPUS) };

test('平时由谁做：取首选；审查首选就是写代码的那个型号时算备用；没设置过是空', () => {
  assert.equal(crewOf(null), null);
  assert.deepEqual(crewOf(ALL_CLAUDE), { plan: 'claude', impl: 'claude', review: 'claude' });
  assert.deepEqual(crewOf(MIXED), { plan: 'codex', impl: 'antigravity', review: 'claude' });
  assert.equal(crewOf({ ...ALL_CLAUDE, review: role(OPUS, SOL) }).review, 'codex');
});

const skip = CHROME || process.env.CI ? false : '本机没有 Chrome';
for (const [width, height] of [[1440, 900], [1280, 800]]) test(`浏览器 ${width}：三处图标和设置一致，换人后当场重画，设置坏了退回默认画法`, { skip }, async t => {
  const w = await fakeWorkbench(t), file = join(w.dir, 'data/workbench/roles.json');
  const put = text => { fs.mkdirSync(dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  const caches = join(w.dir, '.t3/caches');
  fs.mkdirSync(caches, { recursive: true });
  for (const [name, ids] of [['claudeAgent', ['claude-opus-5-6', 'claude-fable-5-2']], ['codex', ['gpt-6.2-sol']], ['antigravity', ['gemini-4-neon']]]) fs.writeFileSync(join(caches, `${name}.json`), JSON.stringify({ status: 'ready', models: ids.map(slug => ({ slug, name: slug })) }));
  const save = roles => put(JSON.stringify({ version: 1, roles }));
  const p = await openPage(t, { width, height });
  const flow = () => p.run(`[...document.querySelectorAll('#wfViz .cap')].map(e => e.textContent.trim() + ':' + e.dataset.a).join(' ')`);
  const joined = () => p.run(`[...document.querySelectorAll('#wfAgents [data-ag]')].map(e => e.dataset.ag).join(' ')`);
  const shows = (what, read, want) => p.until(what, async () => (await read()) === want);
  const template = async () => { await p.go(w.url); await p.click('#ta'); await p.type('修一处'); await p.click('#send'); await p.until('流程图', () => p.has('#wfViz .cap')); };
  const wf = id => p.click(`.wfr[data-wf="${id}"]`);
  const list = () => p.run(`[...document.querySelectorAll('#standards .std-main ol li')].map(e => e.children[1].textContent + ':' + e.children[3].textContent).join(' ')`);
  const act = x => p.click(`#standards [data-do="${x}"]`);

  await template();
  await shows('没设置过照原来画', flow, '实现:claude 审查:codex 合并:sys 主干检查:sys');

  save(ALL_CLAUDE);
  assert.deepEqual((await w.state()).roles, { plan: 'claude', impl: 'claude', review: 'claude' });
  await template();
  await shows('审查跟着设置', flow, '实现:claude 审查:claude 合并:sys 主干检查:sys');
  assert.equal(await joined(), 'claude sys');
  await wf('task');
  await shows('分步推进', flow, '拆解:claude 方案评审:gpt 接口线:claude 界面线:claude 汇合审查:claude 合并:sys 主干检查:sys');
  // 还没接上工作流的几条不归负责人设置管
  await wf('hotfix');
  await shows('紧急修 Bug 不变', flow, '复现定位:claude 最小修复:claude 回归验证:codex');
  await wf('dev');

  // 版本说明；在同一个弹窗里换人保存，切回来和底下的模版页都当场换
  await p.mouse('mouseMoved', { x: 50, y: 450 });
  await p.click('#navSettings');
  await shows('版本说明', list, '实现:Claude 审查:Claude 合并:工作台 主干检查:工作台');
  await act('roles');
  await p.until('负责人页签', () => p.has('[data-role="review-first-codex"]'));
  await p.click('#standards [data-role="review-first-codex"]');
  await act('save-roles');
  await p.until('已保存', async () => (await p.text('#standards')).includes('已保存'));
  await p.click('#standards [data-kind="dev"]');
  await shows('切回来的版本说明', list, '实现:Claude 审查:Codex 合并:工作台 主干检查:工作台');
  await shows('底下的模版页', flow, '实现:claude 审查:codex 合并:sys 主干检查:sys');
  await p.run(`document.querySelector('#standards').close()`);

  save(MIXED);
  await template();
  await shows('换成三家', flow, '实现:antigravity 审查:claude 合并:sys 主干检查:sys');
  await p.mouse('mouseMoved', { x: 50, y: 450 });
  await p.click('#navSettings');
  await p.until('弹窗', () => p.has('#standards[open]'));
  await p.click('#standards [data-kind="task"]');
  await shows('分步推进的版本说明', list, '拆解:Codex 实现:Antigravity 审查:Claude 合并:工作台 主干检查:工作台 进度核对:Codex');
  await p.run(`document.querySelector('#standards').close()`);

  // 排队页：还没开工，按现在的设置画；约好的一件同一套
  await p.go(`${w.url}#/queue-k1`);
  const icons = sel => p.run(`[...document.querySelectorAll('${sel} .hq-row')].map(e => e.querySelector('.hq-name').textContent + ':' + e.querySelectorAll('.hq-who > *').length + (e.querySelector('.hq-who').innerHTML.match(/claude|codex|antigravity|gpt/i)?.[0].toLowerCase() ?? '')).join(' ')`);
  await p.until('排队页', () => p.has('#s3live .hq-row'));
  assert.match(await icons('#s3live'), /^实现:1antigravity 审查:1claude /);
  const booked = await p.run(`import('/queue.js').then(m => { const d = document.createElement('div'); d.innerHTML = m.bookedView({ id: 'b1', workflow: 'task', implementer: 'claude', task: '改一处', from: new Date(Date.now() + 36e5).toISOString(), until: new Date(Date.now() + 72e5).toISOString() }, { plan: 'codex', impl: 'antigravity', review: 'claude' });
    return [...d.querySelectorAll('.hq-row')].map(e => e.querySelector('.hq-name').textContent + ':' + e.querySelectorAll('.hq-who > *').length).join(' '); })`);
  assert.match(booked, /^拆解:1 方案评审:1 实现:1 审查:1 /);

  put('坏的');
  assert.equal((await w.state()).roles, null);
  await template();
  await shows('设置坏了退回默认画法', flow, '实现:claude 审查:codex 合并:sys 主干检查:sys');
  assert.deepEqual(p.errors, []);
});
