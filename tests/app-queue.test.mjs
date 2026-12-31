// 页面总调度 workbench/public/app.js：排进夜班队列、还没开工的一件，从侧栏点开、刷新、现在就开、被移走时各是什么样。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CHROME, openPage } from './helpers/chrome.mjs';
import { fakeWorkbench } from './helpers/fake-workbench.mjs';

const skip = CHROME || process.env.CI ? false : '本机没有 Chrome';

test('排着队还没开工的一件：侧栏能点开，刷新停在原处，现在就开走夜班开关，移走后如实说', { skip }, async t => {
  const w = await fakeWorkbench(t), p = await openPage(t, { width: 1440, height: 900 });
  assert.equal(await (await fetch(`${w.url}app.js`)).text(), fs.readFileSync(new URL('../workbench/public/app.js', import.meta.url), 'utf8'), '测的就是仓库里这一份');
  await p.go(w.url);
  await p.until('侧栏', () => p.has('[data-work="queue-k1"]'));
  assert.equal(await p.run(`document.querySelectorAll('#runSide [data-work^="queue-"]').length`), 2);
  await p.run(`document.querySelector('[data-work="queue-k1"]').click()`);
  await p.until('排队页', () => p.has('.exec-pill.queue'));
  assert.equal(await p.run('location.hash'), '#/queue-k1');
  assert.match(await p.text('.exec-h'), /还没开托管/);
  assert.match(await p.text('.queue b'), /托管队列第 1 件/);
  await p.go(`${w.url}#/queue-k1`);
  await p.until('刷新以后停在原处', () => p.has('.exec-pill.queue'));

  await p.click('[data-ff]');
  await p.until('夜班开关打开', () => w.store.get('paios/autoloop')?.on === true);
  assert.equal(w.store.get('paios/autoloop').mode, 'assigned');

  w.store.delete('paios/queue/k1');
  await p.refresh();
  await p.until('移走以后', async () => /已经不在.*里了/.test(await p.text('#s3live')));
  assert.deepEqual(p.errors, []);
});
