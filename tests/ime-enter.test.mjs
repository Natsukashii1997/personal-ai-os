// 输入法确认用的回车不能当成发送（#180）。桌面应用是 WebKit：先发 compositionend，再发回车的 keydown，
// 那时 isComposing 已是 false，只有 keyCode 229 说明这个键归输入法。Chrome 是反过来的顺序，两种都在这里回放。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHROME, openPage } from './helpers/chrome.mjs';
import { fakeWorkbench } from './helpers/fake-workbench.mjs';

const skip = CHROME || process.env.CI ? false : '本机没有 Chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const KINDS = {
  'WebKit 顺序（选字结束在前）': { keyCode: 229, isComposing: false },
  'Chrome 顺序（还在选字）': { keyCode: 229, isComposing: true },
};
// 返回 true 表示页面拦下了这个键（当成自己的操作处理了）
const press = (p, sel, key, init) => p.run(`!document.querySelector(${JSON.stringify(sel)}).dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify({ key, bubbles: true, cancelable: true, ...init })}))`);
const ENTER = { keyCode: 13, isComposing: false };

for (const [name, ime] of Object.entries(KINDS)) {
  test(`首页：输入法的回车不提交、不选项目，方向键留给选字，单独的回车照常提交；${name}`, { skip }, async t => {
    const w = await fakeWorkbench(t), p = await openPage(t);
    await p.go(w.url);
    await p.click('#ta');
    await p.type('把ai');
    assert.equal(await press(p, '#ta', 'Enter', ime), false);
    await sleep(900); // 提交动画 620 毫秒以后才翻页
    assert.equal(await p.has('#s2.show'), false, '确认拼音不能提交');
    assert.equal(await p.value('#ta'), '把ai');

    await p.run(`(() => { const ta = document.querySelector('#ta'); ta.value = ''; ta.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await p.type('@');
    await p.until('项目弹层', () => p.has('#projPop.show #projList .opt'));
    for (const key of ['ArrowDown', 'Enter']) assert.equal(await press(p, '#ta', key, ime), false, `${key} 归输入法`);
    assert.equal(await p.value('#ta'), '@', '确认拼音不能顺手选中项目');

    await p.run(`(() => { const ta = document.querySelector('#ta'); ta.value = '把ai'; ta.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    assert.equal(await press(p, '#ta', 'Enter', ENTER), true);
    await p.until('设置页', () => p.has('#s2.show'));
    assert.deepEqual(p.errors, []);
  });

  test(`过程页的答复框：输入法的回车不把答复发出去，单独的回车才发；${name}`, { skip }, async t => {
    const w = await fakeWorkbench(t), p = await openPage(t);
    await p.go(w.url);
    await p.click('#waitBtn');
    const row = await p.run(`[...document.querySelectorAll('#waitList .wait')].findIndex(e => e.textContent.includes('按这个拆法'))`);
    await p.click(`#waitList .wait:nth-child(${row + 1}) [data-wgo]`);
    await p.until('过程页的确认卡', () => p.has('.cpa'));
    // 答复框只在要写理由的选项上出现；这里放一份同样编号的，测的是真页面挂在 #s3 上的按键处理
    await p.run(`(() => {
      const box = document.createElement('div');
      box.innerHTML = '<input id="cpOwn"><button type="button" data-cpown>发送</button>';
      document.querySelectorAll('#cpOwn, [data-cpown]').forEach(e => e.remove());
      document.querySelector('#s3').prepend(box);
      window.ownClicks = 0;
      box.querySelector('button').addEventListener('click', e => { e.stopPropagation(); window.ownClicks += 1; });
    })()`);
    assert.equal(await press(p, '#cpOwn', 'Enter', ime), false);
    assert.equal(await p.run('window.ownClicks'), 0, '确认拼音不能发答复');
    assert.equal(await press(p, '#cpOwn', 'Enter', ENTER), true);
    assert.equal(await p.run('window.ownClicks'), 1);
  });

  test(`设置页的预检回答：输入法的回车不保存、Esc 不关框，单独的回车才保存；${name}`, { skip }, async t => {
    const w = await fakeWorkbench(t), p = await openPage(t);
    await p.go(w.url);
    await p.run(`(() => { document.querySelector('#customAnsBox').classList.add('show'); window.saves = 0; document.querySelector('#customAnsSave').addEventListener('click', e => { e.stopImmediatePropagation(); window.saves += 1; }, true); })()`);
    assert.equal(await press(p, '#customAnsInput', 'Enter', ime), false);
    await press(p, '#customAnsInput', 'Escape', ime);
    assert.equal(await p.run('window.saves'), 0, '确认拼音不能保存');
    assert.ok(await p.has('#customAnsBox.show'), '取消选字不能关掉回答框');
    assert.equal(await press(p, '#customAnsInput', 'Enter', ENTER), true);
    assert.equal(await p.run('window.saves'), 1);
  });
}
