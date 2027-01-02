// 项目没在 T3 里登记过（#200）：派活、排夜班前登记上，登不上当场说；没能启动的那一步认得出是哪一家。
// 说明里写明只要报告、不改代码的，默认就选「只交报告」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHROME, openPage } from './helpers/chrome.mjs';
import { fakeWorkbench } from './helpers/fake-workbench.mjs';
import { at, devRun, makeT3Db } from './helpers/t3-db.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readT3 } from '../workbench/t3-db.mjs';
import { buildWork } from '../workbench/works.mjs';

const call = async (w, url, body) => { const r = await fetch(`${w.url}${url}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, ...await r.json() }; };
const verbs = w => w.log.filter(x => ['project', 'start', 'set'].includes(x[0])).map(x => x[0]);
const job = (id, over) => ({ id, task: `改一处 ${id}`, project: '/repo/p1', workflow: 'dev', ...over });

test('没登记的先登记再派，登记过的不重复登记；删掉过的算没登记', async t => {
  const w = await fakeWorkbench(t, { t3Projects: [['/repo/p1', '2026-12-01T00:00:00.000Z']] });
  for (const id of ['job-a1', 'job-a2']) assert.equal((await call(w, 'api/dispatch', job(id))).status, 201);
  assert.deepEqual(verbs(w), ['project', 'start', 'start']);
  const [, verb, dir, flag, title] = w.log.find(x => x[0] === 'project');
  assert.deepEqual([verb, dir, flag], ['add', '/repo/p1', '--title']);
  assert.ok(title);
});

test('排进夜班也先登记；登记不成的不派、不排，说清是哪个项目', async t => {
  const w = await fakeWorkbench(t, { t3Projects: [] });
  w.failProject = true;
  for (const url of ['api/dispatch', 'api/host']) {
    const got = await call(w, url, job('job-b1'));
    assert.equal(got.error?.code, 'T3_PROJECT_MISSING', JSON.stringify(got));
    assert.match(got.error.message, /T3 里没有「.+」这个项目，登记也没成，没有派/);
  }
  assert.deepEqual(verbs(w).filter(x => x !== 'project'), []);
  w.failProject = false;
  const ok = await call(w, 'api/host', job('job-b1'));
  assert.ok(ok.status < 300, JSON.stringify(ok));
  // 登记在写进队列之前
  const at = f => w.log.findLastIndex(f), added = at(x => x[0] === 'project'), put = at(x => x[0] === 'set' && /^paios\/queue\/job-b1$/.test(x[1]));
  assert.ok(added >= 0 && put > added, JSON.stringify(w.log.map(x => x.slice(0, 2))));
});

test('读不到登记表时不拦，照常交给 T3', async t => {
  const w = await fakeWorkbench(t);
  assert.equal((await call(w, 'api/dispatch', job('job-c1'))).status, 201);
  assert.deepEqual(verbs(w), ['start']);
});

test('没能启动的那一步写得出是哪一家和原因，不出现 undefined；两条流程都一样', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paios-t3p-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lost = { failed: 'the agent could not be started: No project is registered at /repo/p1.', noThread: true };
  const pick = (who, avail) => ({ avail, who, waitMs: 0, stop: '' });
  const steps = [
    ['impl-avail-0', 'step', at('0:00'), at('0:00'), pick('antigravity', ['antigravity', 'claude'])], ['impl-0', 'agent', at('0:00'), at('0:01'), null, lost],
    ['impl-avail-1', 'step', at('0:01'), at('0:01'), pick('claude', ['claude'])], ['impl-1', 'agent', at('0:01'), at('0:02'), null, lost],
  ];
  const base = { status: 'stopped', detail: '放一边：实现失败', result: null, prs: [], to: at('0:02'), steps };
  const db = makeT3Db(path.join(dir, 't3.sqlite'), { runs: [devRun({ id: 'dev', ...base }), devRun({ id: 'rep', workflow: 'paios-report', version: 1, ...base })] });
  const works = readT3(db, x => x.works()).map(x => buildWork(x));
  assert.equal(works.length, 2);
  for (const w of works) {
    const errs = w.events.filter(e => e.k === 'err' && /没做完/.test(e.ti));
    assert.deepEqual(errs.map(e => [e.a, e.r, e.nx]), [['antigravity', 'T3 里没登记这个项目', '换 Claude 接着做'], ['claude', 'T3 里没登记这个项目', '']], w.wfName);
    assert.doesNotMatch(JSON.stringify(w), /undefined/);
  }
});

const skip = CHROME ? false : '本机没有无头 Chrome';
for (const [width, height] of [[1440, 900], [1280, 800]]) {
  test(`页面 ${width}：写明不改代码的默认选「只交报告」；自己改选过的不改回；换成要改代码的还原`, { skip }, async t => {
    const w = await fakeWorkbench(t), p = await openPage(t, { width, height });
    const on = () => p.run(`document.querySelector('.wfr[aria-checked="true"]')?.dataset.wf`);
    const enter = async text => {
      if (text) { await p.click('#ta'); await p.run(`document.execCommand('selectAll')`); await p.type(text); }
      await p.click('#send');
      await p.until('模版页', () => p.has('#s2.show'));
      return on();
    };
    const back = async () => { await p.click('#backToStep1'); await p.until('回首页', () => p.has('#s1:not(.done)')); };
    await p.go(w.url);
    assert.equal(await enter('看看登录页哪里不顺，不改代码'), 'report');
    await p.click('.wfr[data-wf="dev"]');
    await back();
    assert.equal(await enter(), 'dev');
    // 自己改选过以后又补了几个字：还是同一件，不改回
    await back();
    assert.equal(await enter('看看登录页哪里不顺，不改代码，手机号登录也看'), 'dev');
    await back();
    assert.equal(await enter('只要一份报告：首页慢在哪'), 'report');
    await back();
    assert.equal(await enter('给导出按钮加进度条'), 'dev');
    for (const text of ['修好支付回调超时，不改代码风格', '只写报告页的样式，别的页面先放着', '别只出一份报告，把缓存失效也修掉']) { await back(); assert.equal(await enter(text), 'dev', text); }
    for (const text of ['查一下磁盘为什么满了，不要改代码', '列出没人用的接口，不用改代码就行']) { await back(); assert.equal(await enter(text), 'report', text); await back(); assert.equal(await enter('给导出按钮加进度条'), 'dev'); }
    assert.deepEqual(p.errors, []);
  });

  test(`页面 ${width}：上一件自己改选过，换一件也写着不改代码的，照样默认选「只交报告」`, { skip }, async t => {
    const w = await fakeWorkbench(t), p = await openPage(t, { width, height });
    const on = () => p.run(`document.querySelector('.wfr[aria-checked="true"]')?.dataset.wf`);
    const enter = async text => {
      await p.click('#ta');
      await p.run(`document.execCommand('selectAll')`);
      await p.type(text);
      await p.click('#send');
      await p.until('模版页', () => p.has('#s2.show'));
      return on();
    };
    const back = async () => { await p.click('#backToStep1'); await p.until('回首页', () => p.has('#s1:not(.done)')); };
    await p.go(w.url);
    // 没派出去，直接换成另一件
    for (const [one, two] of [['把使用说明里的错字改掉，不要改代码', '查一下磁盘为什么满了，不要改代码'], ['只要一份报告：首页慢在哪', '只要一份报告：谁在占磁盘']]) {
      assert.equal(await enter(one), 'report');
      await p.click('.wfr[data-wf="dev"]');
      await back();
      assert.equal(await enter(two), 'report', two);
      await back();
      assert.equal(await enter('给导出按钮加进度条'), 'dev');
      await back();
    }
    // 派出去以后再写：哪怕字差不多，也是新的一件
    assert.equal(await enter('只改文案，不改代码'), 'report');
    await p.click('.wfr[data-wf="dev"]');
    await p.until('能开始', () => p.run(`!document.querySelector('#start').disabled`));
    await p.click('#start');
    await p.until('过程页', () => p.has('#s3.show'));
    await p.click('#navNew');
    await p.until('回首页', () => p.has('#s1:not(.done)'));
    assert.equal(await enter('只改文案，不改代码，首页也看'), 'report');
    assert.deepEqual(p.errors, []);
  });

  test(`页面 ${width}：点模版时正好赶上读完版本重画，不会点空`, { skip }, async t => {
    const w = await fakeWorkbench(t), p = await openPage(t, { width, height });
    await p.go(w.url);
    await p.click('#ta');
    await p.type('给导出按钮加进度条');
    await p.click('#send');
    await p.until('模版页', () => p.has('#s2.show'));
    await p.until('版本读完', () => p.run(`!document.querySelector('#start').disabled`));
    const at = await p.run(`(() => { const r = document.querySelector('.wfr[data-wf="task"] .wfr-name').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    await p.mouse('mouseMoved', at);
    await p.mouse('mousePressed', at);
    await p.run(`import('/setup.js').then(m => m.reloadStandards()).then(() => true)`);
    await p.mouse('mouseReleased', at);
    await p.until('选中分步推进', () => p.run(`document.querySelector('.wfr[aria-checked="true"]')?.dataset.wf === 'task'`));
    assert.deepEqual(p.errors, []);
  });
}
