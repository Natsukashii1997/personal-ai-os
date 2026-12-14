import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renameSync } from 'node:fs';
import { join } from 'node:path';
import { CHROME, openPage } from './helpers/chrome.mjs';
import { fakeWorkbench } from './helpers/fake-workbench.mjs';

const skip = CHROME || process.env.CI ? false : '本机没有 Chrome';
for (const [width, height] of [[1440, 900], [1280, 800]]) {
  test(`结果 ${width}：保留草稿，切换时段，观察重开可撤回，原件可查，来源缺失可恢复`, { skip }, async t => {
    const w = await fakeWorkbench(t), p = await openPage(t, { width, height });
    const click = selector => p.click('#results ' + selector);
    const read = () => p.text('#results .result-body');
    async function open() {
      await p.mouse('mouseMoved', { x: 50, y: 450 });
      await p.click('#navResults');
      await p.until('结果已打开', () => p.has('#results[open] .result-stats'));
    }
    async function close() {
      await click('[data-close]');
      await p.until('返回原页面', async () => !await p.has('#results'));
    }
    await p.go(w.url);
    await p.click('#ta');
    await p.type('这段草稿先留着');
    await open();
    assert.match(await read(), /首发 5/);
    await click('[data-days="30"]');
    await p.until('切换到近 30 天', () => p.has('#results [data-days="30"][aria-pressed=true]'));
    await click('[data-tab="host"]');
    assert.match(await read(), /主动接回/);
    await click('article summary');
    assert.ok(await p.run(`['#results','.result-body','article'].every(s => {
      const el = document.querySelector('#results' + (s === '#results' ? '' : ' ' + s));
      return el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth;
    })`));
    await click('[data-start]');
    await p.until('观察中', () => p.has('#results [data-withdraw]'));
    await close();
    assert.equal(await p.value('#ta'), '这段草稿先留着');
    await p.go(w.url);
    await open();
    await click('[data-tab="watch"]');
    assert.match(await read(), /开始前 1\/1 次/);
    await click('[data-withdraw]');
    await p.until('已撤回', async () => (await read()).includes('已撤回'));
    await click('[data-tab="daily"]');
    assert.match(await read(), /还没有自动复盘/);
    const file = join(w.dir, 't3.sqlite');
    renameSync(file, file + '.off');
    await click('[data-refresh]');
    await p.until('提示来源不完整', async () => (await p.text('#results [role=status]')).includes('运行记录读不全'));
    assert.equal(await p.has('#results .result-stats'), false);
    renameSync(file + '.off', file);
    await click('[data-refresh]');
    await p.until('复盘恢复', async () => (await read()).includes('还没有自动复盘'));
    await click('[data-tab="watch"]');
    assert.match(await read(), /已撤回/);
    await click('[data-tab="flow"]');
    await click('details:has([data-open="dev-ok"]) summary');
    await click('details[open] [data-open="dev-ok"]');
    await p.until('打开原报告', () => p.run("location.hash === '#/dev-ok/report'"));
    assert.deepEqual(w.log, []);
    assert.deepEqual(w.feishu, []);
    assert.deepEqual(p.errors, []);
  });
}
