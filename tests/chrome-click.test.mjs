// 点弹窗里的按钮：弹窗自带的样式表打开时才加载，没加载完就按下会点空（#190）。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { CHROME, openPage } from './helpers/chrome.mjs';

const PAGE = `<!doctype html><title>x</title><script>addEventListener('load', () => {
  const d = document.createElement('dialog');
  d.innerHTML = '<link rel="stylesheet" href="/late.css"><button id="b">点我</button>';
  document.body.append(d); d.showModal();
  addEventListener('mousedown', e => { window.pressed = { on: e.target.id, styled: !!d.querySelector('link').sheet }; });
});</script><body></body>`;

test('弹窗的样式表还没到就不按下；到了以后按新位置点中', { skip: CHROME || process.env.CI ? false : '本机没有 Chrome' }, async t => {
  let release;
  const held = new Promise(r => { release = r; });
  const server = http.createServer(async (req, res) => {
    if (req.url !== '/late.css') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(PAGE); return; }
    await held;
    res.writeHead(200, { 'content-type': 'text/css' });
    res.end('#b { position: fixed; left: 600px; top: 500px; }');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => { release(); server.closeAllConnections(); server.close(); });
  const p = await openPage(t);
  await p.go(`http://127.0.0.1:${server.address().port}/`, `!!document.querySelector('dialog[open]')`);
  const clicked = p.click('#b');
  // 鼠标已经移到按钮上，说明助手量过位置了；样式没到，这时不能按
  await p.until('鼠标移到按钮上', () => p.run(`document.querySelector('#b').matches(':hover')`));
  release();
  await clicked;
  assert.deepEqual(await p.run('window.pressed'), { on: 'b', styled: true });
});
