// 点弹窗里的按钮：弹窗自带的样式表打开时才加载，没加载完就按下会点空（#190）。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { CHROME, askPage, connect, openPage, replies } from './helpers/chrome.mjs';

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

// 少一次时限，Chrome 少回一次整份检查就挂到被掐（#202）
test('Chrome 一直不回：到点报错，写明是哪个命令、在跑什么；之后照常能用', { skip: CHROME || process.env.CI ? false : '本机没有 Chrome', timeout: 60_000 }, async t => {
  const p = await openPage(t, { patience: 3000 });
  await assert.rejects(p.run('new Promise(() => {})'), /^Error: Chrome 3 秒没回：Runtime\.evaluate（new Promise/);
  assert.equal(await p.run('1 + 1'), 2);
});

test('连接断了：在等的全部马上报错，之后再发也当场报；迟到的回音不理', { timeout: 10_000 }, async () => {
  const sent = [], r = replies(x => sent.push(JSON.parse(x)), 5000);
  const ok = r.send('A'), bad = r.send('B'), one = r.send('C'), two = r.send('D');
  r.got({ id: sent[0].id, result: 7 });
  r.got({ id: sent[1].id, error: { message: '不认识' } });
  assert.equal(await ok, 7);
  await assert.rejects(bad, /不认识/);
  r.lost('断了');
  await assert.rejects(one, /断了，在等 C/);
  await assert.rejects(two, /断了，在等 D/);
  await assert.rejects(r.send('E'), /断了，E 没发出去/);
  r.got({ id: sent[2].id, result: 1 });
  assert.equal(sent.length, 4);
});

test('对方收了连接却不回话：取调试地址、建连接都到点就报，不干等', { timeout: 10_000 }, async t => {
  const held = [], server = net.createServer(s => { s.on('error', () => {}); held.push(s); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => { held.forEach(s => s.destroy()); server.close(); });
  const { port } = server.address();
  await assert.rejects(askPage(port, 300), /timeout/i);
  await assert.rejects(connect(`ws://127.0.0.1:${port}/`, 300), /0\.3 秒没连上/);
});
