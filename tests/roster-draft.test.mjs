// 名册刷新后草稿原来的项目失效（被移出名册、改成禁写）：草稿留着，不替他改投别的项目，在场和托管都拦住；
// 他在项目弹层里明确选一个能写的项目才继续。真的 Chrome、真的工作台服务、临时名册、编的 T3，不碰真实名册和托管（#98）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CHROME, openPage } from './helpers/chrome.mjs';
import { fakeWorkbench } from './helpers/fake-workbench.mjs';

const skip = CHROME || process.env.CI ? false : '本机没有 Chrome';

// A、B 两个都能写的项目；B 和替身里的 personal-ai-os 同路径，名册里就只有这两个
const A = { id: 'alpha', name: 'Alpha', path: '/repo/alpha', github: 'o/alpha' };
const B = { id: 'beta', name: 'Beta', path: '/repo/paios', github: 'o/beta' };
const ISSUE = { repo: 'o/alpha', number: 123, title: '修好导出按钮', url: 'https://github.com/o/alpha/issues/123' };
const LOST = '原来的项目无法派单，请先核对项目名册';
const roster = (w, list) => fs.writeFileSync(path.join(w.dir, 'projects.json'), JSON.stringify({ projects: list }));
const stored = (p, k) => p.run(`JSON.parse(localStorage.getItem('paios.${k}'))`);
// 换了名册以后等页面真的读到新名册（A 从弹层里没了）再往下点
const reload = async (w, p, list) => { roster(w, list); await p.refresh(); await p.until('读到新名册', async () => !await p.has('#projList [data-path="/repo/alpha"]')); };
const writes = w => w.log.filter(([k, key]) => k === 'start' || (k === 'set' && /^paios\/(queue|autoloop)/.test(key)));

async function open(t, list) {
  const w = await fakeWorkbench(t, { issues: [ISSUE] }), p = await openPage(t);
  roster(w, list);
  await p.go(w.url);
  return { w, p };
}

// 从 TODO 推荐里选 A 的 #123，进设置页
async function pickTodo(p) {
  await p.click('.chip[data-k="0"]');
  await p.until('推荐里有 A 的待办', async () => (await p.text('#recs')).includes(ISSUE.title));
  await p.click('#recs .rec[data-j="0"]');
  assert.equal(await p.value('#ta'), ISSUE.title);
  assert.equal(await stored(p, 'project'), A.path);
  await p.click('#send');
  await p.until('设置页', () => p.has('#s2.show'));
}

const mode = async (p, m) => { await p.click(`.mode-opt[data-m="${m}"]`); await p.until(`切到${m}`, () => p.has(`.mode-opt[data-m="${m}"][aria-checked="true"]`)); };

// 点开始：一个写操作都不发出去，页面说原来的项目派不了
async function blocked(w, p, where) {
  const before = writes(w).length;
  await p.run(`document.querySelector('#toast').textContent = ''`);
  await p.click('#start');
  await p.until(`${where}：提示原来的项目派不了`, async () => (await p.text('#toast')) === LOST);
  await new Promise(r => setTimeout(r, 600));
  assert.equal(writes(w).length, before, `${where}：派单、排队、预检、托管开关都不能动`);
  assert.ok(await p.has('#s2.show'), `${where}：停在设置页`);
}

for (const [name, after] of [['被移出名册', [B]], ['改成禁写', [{ ...A, write_allowed: false }, B]]]) {
  test(`名册刷新后原项目${name}：推荐草稿不改投 B，在场托管都拦住，刷新、重进照样拦；明确选 B 以后在场托管都派给 B`, { skip }, async t => {
    const { w, p } = await open(t, [A, B]);
    await pickTodo(p);
    const idea = await stored(p, 'idea');
    assert.match(idea.task, /#123/);

    await reload(w, p, after);
    await mode(p, 'on');
    await blocked(w, p, '在场');
    await mode(p, 'host');
    await blocked(w, p, '托管');
    assert.equal(await p.text('#s2Task'), ISSUE.title, '设置页上的任务原样');
    assert.equal(await stored(p, 'project'), A.path, '存着的项目还是 A');
    assert.deepEqual(await stored(p, 'idea'), idea, '待办的完整说明原样留着');
    assert.equal(await stored(p, 'draft'), ISSUE.title);

    // 刷新页面直接回设置页
    await p.go(`${w.url}#/setup`);
    await p.until('刷新后回到设置页', () => p.has('#s2.show'));
    await mode(p, 'host');
    await blocked(w, p, '刷新后托管');
    await mode(p, 'on');
    await blocked(w, p, '刷新后在场');

    // 回到首页再从顶上「模版」进来
    await p.go(w.url);
    assert.equal(await p.value('#ta'), ISSUE.title, '首页输入框里草稿还在');
    assert.equal(await p.text('#projName'), name === '改成禁写' ? 'Alpha' : 'alpha', '项目按钮上还是原来的 A，没换成 B');
    await p.click('.steps [data-step="2"]');
    await p.until('重进设置页', () => p.has('#s2.show'));
    await blocked(w, p, '重进后在场');
    assert.equal(await stored(p, 'project'), A.path);

    // 明确选 B：托管排一件，再写一件普通的在场派
    await p.go(w.url);
    await p.click('#projBtn');
    await p.until('项目弹层', () => p.has('#projPop.show'));
    assert.ok(!await p.has(`#projList [data-path="${A.path}"]`), '弹层里没有派不了的 A');
    await p.click(`#projList [data-path="${B.path}"]`);
    assert.equal(await stored(p, 'project'), B.path);
    await p.click('#send');
    await p.until('设置页', () => p.has('#s2.show'));
    await mode(p, 'host');
    await p.click('#start');
    await p.until('排进托管', () => p.has('.exec-pill.queue'));
    const queued = w.sent('set').filter(([, k]) => k.startsWith('paios/queue/')).map(x => x[2]);
    assert.equal(queued.length, 1);
    assert.equal(queued[0].project, B.path);
    assert.match(queued[0].task, /修好导出按钮/);

    await p.go(w.url);
    await p.click('#ta');
    await p.type('给 Beta 写一份说明');
    await p.click('#send');
    await p.until('设置页', () => p.has('#s2.show'));
    await mode(p, 'on');
    await p.click('#start');
    await p.until('在场派出', () => w.sent('start').some(([, wf]) => wf === 'paios-dev'));
    const [, , input] = w.sent('start').find(([, wf]) => wf === 'paios-dev');
    assert.deepEqual([input.project, input.task], [B.path, '给 Beta 写一份说明']);
    assert.deepEqual(p.errors, []);
  });
}

test('名册刷新后原项目被移出：自己写的普通草稿同样不改投，在场托管都拦住；点新建丢掉草稿后换成第一个能写的', { skip }, async t => {
  const { w, p } = await open(t, [B, A]);
  await p.click('#projBtn');
  await p.click(`#projList [data-path="${A.path}"]`);
  await p.click('#ta');
  await p.type('普通草稿：整理 Alpha 的导出');
  await p.click('#send');
  await p.until('设置页', () => p.has('#s2.show'));
  await reload(w, p, [B]);
  await blocked(w, p, '在场');
  await mode(p, 'host');
  await blocked(w, p, '托管');
  assert.equal(await stored(p, 'project'), A.path);
  assert.equal(await stored(p, 'draft'), '普通草稿：整理 Alpha 的导出');
  // 他自己点「新建」丢掉草稿：和刷新页面一样换成第一个能写的
  await p.click('#navNew');
  await p.until('新建以后换成第一个能写的', async () => (await p.text('#projName')) === 'Beta');
  assert.equal(await stored(p, 'project'), B.path);
  assert.deepEqual(p.errors, []);
});

test('没有草稿：头一次进来默认第一个能写的项目；存着的项目失效也照旧换成第一个能写的', { skip }, async t => {
  const { w, p } = await open(t, [{ ...A, write_allowed: false }, B, { id: 'gamma', name: 'Gamma', path: '/repo/gamma' }]);
  assert.equal(await p.text('#projName'), 'Beta');
  assert.equal(await stored(p, 'project'), B.path);
  await p.click('#projBtn');
  await p.click('#projList [data-path="/repo/gamma"]');
  await reload(w, p, [B]);
  await p.until('换成第一个能写的', async () => (await p.text('#projName')) === 'Beta');
  assert.equal(await stored(p, 'project'), B.path);
  assert.deepEqual(p.errors, []);
});

// 同一项目同一件任务后台会去重，在场和托管各用一份新的工作台
for (const m of ['on', 'host']) {
  test(`原项目一直能写：推荐草稿${m === 'host' ? '托管' : '在场'}照常派给 A，正文是待办的完整说明`, { skip }, async t => {
    const { w, p } = await open(t, [A, B]);
    await pickTodo(p);
    const task = (await stored(p, 'idea')).task;
    await mode(p, m);
    await p.click('#start');
    if (m === 'host') {
      await p.until('排进托管', () => p.has('.exec-pill.queue'));
      const [queued] = w.sent('set').filter(([, k]) => k.startsWith('paios/queue/')).map(x => x[2]);
      assert.deepEqual([queued.project, queued.task], [A.path, task]);
      assert.equal(w.store.get('paios/autoloop').on, true, '托管开关照常打开');
    } else {
      await p.until('在场派出', () => w.sent('start').some(([, wf]) => wf === 'paios-dev'));
      const [, , input] = w.sent('start').find(([, wf]) => wf === 'paios-dev');
      assert.deepEqual([input.project, input.task], [A.path, task]);
    }
    assert.deepEqual(p.errors, []);
  });
}
