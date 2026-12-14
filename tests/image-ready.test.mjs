// 图片就绪检查（tests/helpers/image-ready.mjs）的独立测试：真实 Chrome + 本机 HTTP 夹具，不连外网。
// 夹具能挂起图片响应、返回 404、返回坏字节、永不返回；页面上的图片节点由测试自己插入和替换。
// 背景：模版页截图曾在图标还没加载完时就截了（连拍两张一样就放行），见 #107、#108。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import util from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { CHROME, openPage } from './helpers/chrome.mjs';
import * as ready from './helpers/image-ready.mjs';

const { imagesReady: checkImages, safeSrc } = ready;

const skip = CHROME || process.env.CI ? false : '本机没有 Chrome';
// 每条测试都显式限时，远小于 node --test 的默认上限；就绪检查自己的等待更短
const LIMIT = { skip, timeout: 30_000 };
const sleep = ms => new Promise(r => setTimeout(r, ms));
// 第十次审查：就绪检查默认不写路径（签名可能放在路径里），调用方核实过的才写。夹具路由和测试临时目录里的文件名都是测试自己起的、
// 不含签名，下面核实后写出路径，原有按完整路径比的断言照旧；默认行为（不核实）和不合形状的路径见「路径里带签名」那几条。
// file: 夹具按本次测试登记的文件精确放行（第十一次审查：原来按形状匹配，临时目录含空格、中文时地址是百分号编码，正则不认，
// 好图通过就绪检查后在原有的完整地址断言处失败）：把地址转回文件路径，和 localFixture 登记的比
const localFiles = new Set();
const fixturePath = href => /^https?:\/\/127\.0\.0\.1:\d+\/(ok|hold|hold404|404|broken|never|mode|seq|order|gatecors|flip|share)\/[\w.-]+$/.test(href)
  || (href.startsWith('file:') && (() => { try { return localFiles.has(fileURLToPath(href)); } catch { return false; } })());
// 建一个 file: 夹具目录：files 是 { 文件名: 内容 }，内容为 null 的只登记不建（测试里要报「不存在」或中途才写的文件）
function localFixture(t, files, parent = os.tmpdir()) {
  const dir = fs.mkdtempSync(path.join(parent, 'paios-image-ready-')), mine = Object.keys(files).map(name => path.join(dir, name));
  for (const f of mine) localFiles.add(f);
  for (const [name, body] of Object.entries(files)) if (body !== null) fs.writeFileSync(path.join(dir, name), body);
  t.after(() => { for (const f of mine) localFiles.delete(f); fs.rmSync(dir, { recursive: true, force: true }); });
  return { dir, url: name => pathToFileURL(path.join(dir, name)).href };
}
const PAGE_HTML = '<!doctype html><body style="margin:0;background:#fff"><div id="box"></div></body>';
const imagesReady = (page, selector, opts = {}) => checkImages(page, selector, { showPath: fixturePath, ...opts });

// 造一张纯色 PNG（8 位 RGB），只用 Node 自带的压缩
const crc = buf => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
const chunk = (kind, body) => { const len = Buffer.alloc(4), sum = Buffer.alloc(4), head = Buffer.from(kind, 'latin1'); len.writeUInt32BE(body.length); sum.writeUInt32BE(crc(Buffer.concat([head, body]))); return Buffer.concat([len, head, body, sum]); };
function png(width, height, [r, g, b]) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [r, g, b]).flat())]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(height).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}
const RED = png(40, 30, [220, 30, 30]);
// 坏字节：PNG 文件头对、后面是乱码，浏览器收完了但解不出来
const BROKEN = Buffer.concat([RED.subarray(0, 16), Buffer.alloc(64, 0x5a)]);

// 本机夹具：/hold/<名字> 挂起，直到测试调 release(名字)；/never 永不返回；/404；/broken；/ok
// 下面两种按来者分：带浏览器标识（Mozilla）的是 Chrome 自己取图，不带的是别的程序（Node）另取一次。
// /flip/<名字>：Chrome 来取给 404，别的程序来取给一张好图（「另取的结果和 Chrome 收到的不一样」）。
// /seq/<名字>：Chrome 第 1 次来取给 404，之后给 200 坏字节；别的程序来取就挂起，release 后给 404。
// /mode/<普通>-<crossorigin>.png：同一地址按加载方式给不同结果（见路由里的注释），hits 记下每次的方式和结果。
// /order/<标签>_<第 1 次>_<之后>.png：Chrome 第 1 次来取给第一种结果，之后给第二种（4xx 状态码如 404、410，bad 即 200 坏字节，ok），hits 记次数。
// /hold404/<名字>：挂起，直到测试调 release(名字)，然后给 404。
// /share/<名字>：Chrome 第 1 次来取给 200 坏字节；之后来的都挂起，release(名字) 时一起给 404。
// /gatecors/<名字>：允许任意来源跨域（不许带凭据）。第 1 次来取挂起，release(名字) 后给 200 坏字节；之后来的马上给 200 坏字节。
// /imgpage?src=<地址>：页面里只有一张 class="ico" 的 img，地址由测试给（测导航到同址新文档）。
// /parsed/<名字>?src=<地址>：同上，但 img 前面有一段 600 毫秒才回来的同步脚本（/slowjs）卡住解析器，预加载扫描器先把图取完，解析器之后才把 img 插进文档。
// 用另起一个端口的夹具当跨源图片站：跨源又没有 Timing-Allow-Origin，页面里读不到状态码
async function fixture(t) {
  const held = new Map(), arrived = new Map(), open = new Set(), hits = new Map();
  // 同一个名字可以有好几处在等，到了一起通知
  const waitArrive = name => new Promise(r => { if (held.has(name)) r(); else arrived.set(name, [...(arrived.get(name) ?? []), r]); });
  const arrive = name => { for (const r of arrived.get(name) ?? []) r(); arrived.delete(name); };
  const server = http.createServer((req, res) => {
    open.add(res);
    res.on('close', () => open.delete(res));
    const url = new URL(req.url, 'http://x'), [, kind, name] = url.pathname.split('/');
    const image = body => { res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' }); res.end(body); };
    if (kind === 'slowjs') setTimeout(() => { res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' }); res.end('window.slowDone = true;'); }, 600);
    else if (kind === 'parsed') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(`<!doctype html><body style="margin:0;background:#fff"><script src="/slowjs/${name}"></script><div id="box"><img class="ico" src="${url.searchParams.get('src').replace(/[<>"&]/g, '')}"></div></body>`); }
    else if (kind === 'imgpage') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(`<!doctype html><body style="margin:0;background:#fff"><div id="box"><img class="ico" src="${url.searchParams.get('src').replace(/[<>"&]/g, '')}"></div></body>`); }
    else if (kind === 'page') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end('<!doctype html><body style="margin:0;background:#fff"><div id="box"></div></body>'); }
    else if (kind === 'ok') image(RED);
    else if (kind === 'broken') image(BROKEN);
    else if (kind === '404') { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); }
    else if (kind === 'never') { /* 永不返回，收尾时断开 */ }
    else if (kind === 'hold') { held.set(name, () => image(RED)); arrive(name); }
    else if (kind === 'share') {
      const n = (hits.get(name) ?? 0) + 1;
      hits.set(name, n);
      if (n === 1) image(BROKEN);
      else { const before = held.get(name); held.set(name, () => { before?.(); res.writeHead(404, { 'content-type': 'text/plain', 'cache-control': 'no-store' }); res.end('not found'); }); arrive(name); }
    }
    else if (kind === 'gatecors') {
      const n = (hits.get(name) ?? 0) + 1, send = () => { res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store', 'access-control-allow-origin': '*' }); res.end(BROKEN); };
      hits.set(name, n);
      if (n === 1) { held.set(name, send); arrive(name); } else send();
    }
    else if (kind === 'hold404') { held.set(name, () => { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); }); arrive(name); }
    else if (kind === 'order') {
      const n = (hits.get(name) ?? 0) + 1, [, first, rest] = name.replace(/\.png$/, '').split('_'), pick = n === 1 ? first : rest;
      hits.set(name, n);
      if (/^4\d\d$/.test(pick)) { res.writeHead(Number(pick), { 'content-type': 'text/plain', 'cache-control': 'no-store' }); res.end('not found'); }
      else image(pick === 'ok' ? RED : BROKEN);
    }
    else if ((kind === 'flip' || kind === 'seq') && /Mozilla/.test(req.headers['user-agent'] ?? '')) {
      const n = (hits.get(name) ?? 0) + 1;
      hits.set(name, n);
      if (kind === 'seq' && n > 1) image(BROKEN);
      else { res.writeHead(404, { 'content-type': 'text/plain', 'cache-control': 'no-store' }); res.end('not found'); }
    }
    else if (kind === 'flip') image(RED);
    else if (kind === 'seq') { held.set(name, () => { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); }); arrive(name); }
    else if (kind === 'mode') {
      // /mode/<普通>-<crossorigin>.png：按 Chrome 这次请求的加载方式（Sec-Fetch-Mode）给不同结果，每样取值是 404、bad（200 坏字节）、ok
      const [plain, cors] = name.replace(/\.png$/, '').split('-'), pick = req.headers['sec-fetch-mode'] === 'cors' ? cors : plain;
      hits.set(name, [...(hits.get(name) || []), [req.headers['sec-fetch-mode'], pick]]);
      const head = { 'cache-control': 'no-store', 'access-control-allow-origin': '*' };
      if (pick === '404') { res.writeHead(404, { ...head, 'content-type': 'text/plain' }); res.end('not found'); }
      else { res.writeHead(200, { ...head, 'content-type': 'image/png' }); res.end(pick === 'ok' ? RED : BROKEN); }
    }
    else { res.writeHead(500); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  // 挂起和永不返回的请求、Chrome 留着的长连接一并断开，收尾不等
  t.after(async () => { for (const res of open) res.destroy(); const closed = new Promise(r => server.close(r)); server.closeAllConnections(); await closed; });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    waitArrive,
    hits: name => hits.get(name) ?? 0,
    release: name => { const send = held.get(name); assert.ok(send, `夹具没收到 /hold/${name} 的请求`); send(); },
  };
}

async function setup(t) {
  const f = await fixture(t), p = await openPage(t, { width: 400, height: 300 });
  await p.go(`${f.base}/page`, `!!document.querySelector('#box')`);
  // 页面读完以后再插图片：图片挂着时 document 不会到 complete，go() 会一直等
  const put = html => p.run(`document.querySelector('#box').innerHTML = ${JSON.stringify(html)}`);
  return { f, p, put };
}

// 等夹具收到某个请求，最多等 ms 毫秒，免得实现不对时干等到测试总超时
const arrive = (f, name, ms = 5_000) => { let timer; return Promise.race([f.waitArrive(name), new Promise((_, no) => { timer = setTimeout(() => no(new Error(`${ms} 毫秒内夹具没收到 ${name} 的请求`)), ms); })]).finally(() => clearTimeout(timer)); };
// 等页面里的条件成立（如解码被拦住、地址换好了）
const pageUntil = async (p, expr, what, ms = 5_000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (await p.run(expr)) return; assert.fail(`${ms} 毫秒内没等到：${what}`); };
// 在页面里拦住 decode()：带 data-gate 的 img 第一次 decode 不落定，直到测试调 gates[名字].ok() 或 .no()；
// 之后再 decode 照常走浏览器自己的。每次调用都记下当时的地址，看就绪检查到底解码了哪张
const GATE = `(() => { window.gates = {}; window.decodedLog = []; const orig = HTMLImageElement.prototype.decode;
  HTMLImageElement.prototype.decode = function () { window.decodedLog.push(this.currentSrc || this.src); const g = this.dataset.gate;
    if (g && !window.gates[g]) return new Promise((ok, no) => { window.gates[g] = { ok, no }; }); return orig.call(this); }; })()`;

// 看一个 Promise 现在是不是还没落定
const state = promise => { const s = { done: false, error: null, value: null }; promise.then(v => { s.done = true; s.value = v; }, e => { s.done = true; s.error = e; }); return s; };
const rejects = async (promise, parts) => {
  const err = await promise.then(() => null, e => e);
  assert.ok(err, '应该报错，却放行了');
  for (const part of parts) assert.ok(err.message.includes(part), `报错里应该有「${part}」，实际是：${err.message}`);
  return err;
};

test('图片响应挂起时，连拍两张一模一样，就绪检查也不放行；放行响应、解码完、有固有尺寸才通过', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  await put(`<img class="ico" src="${f.base}/hold/a" style="display:block;width:40px;height:30px">`);
  await f.waitArrive('a');
  // 画面已经稳定：两张连拍逐像素相同。只看这一点就会提前截图（#107 的成因）
  const s1 = await p.shot(); await sleep(200); const s2 = await p.shot();
  assert.ok(s1.equals(s2), '图片挂着时画面应该是稳定的，前提不成立');
  const waiting = state(imagesReady(p, '.ico', { timeout: 15_000 }));
  await sleep(800);
  assert.equal(waiting.done, false, `响应还挂着，就绪检查却已经落定：${waiting.error?.message ?? '放行了'}`);
  f.release('a');
  const t0 = Date.now();
  while (!waiting.done && Date.now() - t0 < 10_000) await sleep(20);
  assert.equal(waiting.error, null, waiting.error?.message);
  assert.equal(waiting.done, true);
  assert.deepEqual(waiting.value.map(x => [x.width, x.height]), [[40, 30]]);
  assert.ok(waiting.value[0].src.endsWith('/hold/a'));
  // 页面上真的画出来了
  assert.deepEqual(await p.run(`(() => { const i = document.querySelector('.ico'); return [i.complete, i.naturalWidth, i.naturalHeight]; })()`), [true, 40, 30]);
  assert.equal((await p.shot()).equals(s2), false, '通过以后图片应该已经画在画面上');
});

test('多张图片：只要有一张还在加载就不放行，全部就绪才通过', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  await put(`<img class="ico" src="${f.base}/ok/1"><img class="ico" src="${f.base}/hold/b"><img class="ico" src="${f.base}/ok/2">`);
  await f.waitArrive('b');
  const waiting = state(imagesReady(p, '.ico', { timeout: 15_000 }));
  await sleep(600);
  assert.equal(waiting.done, false, '第 2 张还挂着就放行了');
  f.release('b');
  const got = await imagesReady(p, '.ico', { timeout: 5_000 });
  assert.equal(got.length, 3);
  while (!waiting.done) await sleep(20);
  assert.equal(waiting.error, null, waiting.error?.message);
});

test('404：报「缺失」，带 src、选择器和第几张，不等到超时', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  await put(`<img class="ico" src="${f.base}/ok/1"><img class="ico" src="${f.base}/404/gone.png">`);
  const t0 = Date.now();
  const err = await rejects(imagesReady(p, '.ico', { timeout: 8_000 }), ['缺失', `${f.base}/404/gone.png`, '.ico', '第 2 张', '404']);
  assert.equal(err.reason, '缺失');
  assert.ok(Date.now() - t0 < 5_000, `404 应该很快报出，实际用了 ${Date.now() - t0} 毫秒`);
});

test('选择器一个节点都没匹配到：到点报「缺失」，写明选择器和等了多久', LIMIT, async t => {
  const { p } = await setup(t);
  const t0 = Date.now();
  const err = await rejects(imagesReady(p, '#wfViz img', { timeout: 1_000 }), ['缺失', '#wfViz img', '1000 毫秒']);
  assert.equal(err.reason, '缺失');
  assert.ok(Date.now() - t0 < 4_000, `应该在约 1 秒后报出，实际用了 ${Date.now() - t0} 毫秒`);
});

test('没写 src 的 img（浏览器把它当作已完成）：报「缺失」', LIMIT, async t => {
  const { p, put } = await setup(t);
  await put('<img class="ico" alt="空">');
  await rejects(imagesReady(p, '.ico', { timeout: 2_000 }), ['缺失', '没有 src', '第 1 张']);
});

test('坏字节（200 但解不出图）：报「解码失败」，带 src，不等到超时', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  await put(`<img class="ico" src="${f.base}/broken/x.png">`);
  const t0 = Date.now();
  const err = await rejects(imagesReady(p, '.ico', { timeout: 8_000 }), ['解码失败', `${f.base}/broken/x.png`, '第 1 张']);
  assert.equal(err.reason, '解码失败');
  assert.ok(Date.now() - t0 < 5_000, `解码失败应该很快报出，实际用了 ${Date.now() - t0} 毫秒`);
});

test('永不返回：到点报「超时」，带 src 和等待时长，按时结束', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  await put(`<img class="ico" src="${f.base}/never/n.png">`);
  const t0 = Date.now();
  const err = await rejects(imagesReady(p, '.ico', { timeout: 1_500 }), ['超时', `${f.base}/never/n.png`, '1500 毫秒', '第 1 张']);
  const took = Date.now() - t0;
  assert.equal(err.reason, '超时');
  assert.ok(took >= 1_500 && took < 4_000, `应该在约 1.5 秒时报出，实际用了 ${took} 毫秒`);
});

test('节点替换：旧节点已就绪、换成还在加载的新节点，要等新节点；新节点就绪才通过', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  await put(`<img class="ico" src="${f.base}/ok/old">`);
  assert.equal((await imagesReady(p, '.ico', { timeout: 5_000 })).length, 1, '旧节点应该先就绪');
  await put(`<img class="ico" src="${f.base}/hold/new">`);
  await f.waitArrive('new');
  const waiting = state(imagesReady(p, '.ico', { timeout: 15_000 }));
  await sleep(600);
  assert.equal(waiting.done, false, '新节点还在加载，却因为旧节点就绪过放行了');
  f.release('new');
  while (!waiting.done) await sleep(20);
  assert.equal(waiting.error, null, waiting.error?.message);
  assert.ok(waiting.value[0].src.endsWith('/hold/new'), `通过的应该是新节点，实际是 ${waiting.value[0].src}`);
});

test('节点替换：等待中原节点被换掉，原节点的响应先到也不放行，只认当前节点', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  // 原节点不挂在页面上也要保留引用，否则请求会被取消，演不出「过期节点先就绪」
  await p.run(`window.keep = []`);
  await put(`<img class="ico" src="${f.base}/hold/first">`);
  await f.waitArrive('first');
  const waiting = state(imagesReady(p, '.ico', { timeout: 15_000 }));
  await sleep(300);
  await p.run(`window.keep.push(document.querySelector('.ico'))`);
  await put(`<img class="ico" src="${f.base}/hold/second">`);
  await f.waitArrive('second');
  f.release('first');
  assert.deepEqual(await p.run(`(async () => { const i = window.keep[0]; for (let k = 0; k < 100 && !(i.complete && i.naturalWidth); k += 1) await new Promise(r => setTimeout(r, 20)); return [i.isConnected, i.complete, i.naturalWidth]; })()`), [false, true, 40], '原节点应该已经加载完、但已离开页面');
  await sleep(400);
  assert.equal(waiting.done, false, '原节点（已被替换）加载完就放行了');
  f.release('second');
  while (!waiting.done) await sleep(20);
  assert.equal(waiting.error, null, waiting.error?.message);
  assert.ok(waiting.value[0].src.endsWith('/hold/second'));
});

test('节点替换：旧节点已就绪、新节点 404，要报「缺失」并指向新节点', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  await put(`<img class="ico" src="${f.base}/ok/old">`);
  await imagesReady(p, '.ico', { timeout: 5_000 });
  await put(`<img class="ico" src="${f.base}/404/new.png">`);
  const err = await rejects(imagesReady(p, '.ico', { timeout: 8_000 }), ['缺失', `${f.base}/404/new.png`]);
  assert.ok(!err.message.includes('/ok/old'), `报错不该指向旧节点：${err.message}`);
});

test('同一节点换 src：新地址还在加载时不放行，就绪后报的是新地址', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  await put(`<img class="ico" src="${f.base}/ok/old">`);
  await imagesReady(p, '.ico', { timeout: 5_000 });
  await p.run(`document.querySelector('.ico').src = ${JSON.stringify(`${f.base}/hold/swap`)}`);
  await f.waitArrive('swap');
  const waiting = state(imagesReady(p, '.ico', { timeout: 15_000 }));
  await sleep(600);
  assert.equal(waiting.done, false, '新地址还挂着就放行了');
  f.release('swap');
  while (!waiting.done) await sleep(20);
  assert.equal(waiting.error, null, waiting.error?.message);
  assert.ok(waiting.value[0].src.endsWith('/hold/swap'));
});

test('选择器选中的不是 img：直接报错，不当作就绪', LIMIT, async t => {
  const { p, put } = await setup(t);
  await put('<span class="ico">x</span>');
  await rejects(imagesReady(p, '.ico', { timeout: 2_000 }), ['不是 img', '第 1 张']);
});

test('跨源图片（页面里读不到状态码）：404 报「缺失」、坏字节报「解码失败」，都带 src', LIMIT, async t => {
  const { p, put } = await setup(t);
  const x = await fixture(t);
  await put(`<img class="ico" src="${x.base}/404/c.png">`);
  const missing = await rejects(imagesReady(p, '.ico', { timeout: 8_000 }), ['缺失', `${x.base}/404/c.png`, 'HTTP 404']);
  assert.equal(missing.reason, '缺失');
  await put(`<img class="ico" src="${x.base}/broken/c.png">`);
  const broken = await rejects(imagesReady(p, '.ico', { timeout: 8_000 }), ['解码失败', `${x.base}/broken/c.png`]);
  assert.equal(broken.reason, '解码失败');
});

// 原模版对照里定稿页是 file:// 打开的，图标也是本地文件：读不到 HTTP 状态码，要另外分清「文件不在」和「文件在但坏了」
async function localBasics(t, parent) {
  const { url } = localFixture(t, { 'page.html': PAGE_HTML, 'good.png': RED, 'bad.png': BROKEN, 'nope.png': null }, parent);
  const p = await openPage(t, { width: 400, height: 300 });
  await p.go(url('page.html'), `!!document.querySelector('#box')`);
  const put = html => p.run(`document.querySelector('#box').innerHTML = ${JSON.stringify(html)}`);

  await put('<img class="ico" src="good.png">');
  assert.deepEqual((await imagesReady(p, '.ico', { timeout: 5_000 })).map(x => [x.src, x.width, x.height]), [[url('good.png'), 40, 30]]);

  await put('<img class="ico" src="good.png"><img class="ico" src="nope.png">');
  const missing = await rejects(imagesReady(p, '.ico', { timeout: 5_000 }), ['缺失', url('nope.png'), '第 2 张', '不存在']);
  assert.equal(missing.reason, '缺失');

  await put('<img class="ico" src="bad.png">');
  const t0 = Date.now();
  const broken = await rejects(imagesReady(p, '.ico', { timeout: 5_000 }), ['解码失败', url('bad.png'), '第 1 张']);
  assert.equal(broken.reason, '解码失败');
  assert.ok(Date.now() - t0 < 3_000, `解码失败应该很快报出，实际用了 ${Date.now() - t0} 毫秒`);
}
test('本地 file:// 页面：文件不存在报「缺失」、文件在但字节坏了报「解码失败」，完好的放行', LIMIT, t => localBasics(t));

// 第十一次审查（二）：临时目录含空格、中文（TMPDIR 这样设时）地址是百分号编码，原来按形状放行的正则不认，
// 好图通过就绪检查后在上面同一组完整地址断言处失败。现在按登记的夹具文件精确放行，同一组断言原样再跑一遍
test('本地 file:// 页面在含空格和中文的目录里：同一组断言照过，地址按登记的夹具文件写全', LIMIT, async t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'paios 图片 夹具 '));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  assert.match(pathToFileURL(parent).href, /%20.*%E5%9B%BE/, '前提：目录地址里有百分号编码的空格和中文');
  await localBasics(t, parent);
});

// 取证时机：就绪检查看到图片加载失败后，去读 Chrome 这次请求的记录。下面几条在它读记录的那一刻动手脚：
// 先把记录拍下来，再替换节点，最后把替换前的记录交回去，演「拿到的证据属于已经被换掉的节点」
const atEvidence = (p, act) => {
  let done = false;
  return { ...p, imageRequests: async (...args) => { const snap = p.imageRequests(...args); if (!done) { done = true; await act(); } return snap; } };
};

test('取证期间原节点被换掉：不报原节点的失败，改等当前节点', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  const x = await fixture(t);
  await put(`<img class="ico" src="${x.base}/404/g.png">`);
  await pageUntil(p, `(i => i.complete && !i.naturalWidth)(document.querySelector('.ico'))`, '跨源图片加载失败');
  const page = atEvidence(p, async () => { await put(`<img class="ico" src="${f.base}/hold/new">`); await arrive(f, 'new'); });
  const waiting = state(imagesReady(page, '.ico', { timeout: 15_000 }));
  await arrive(f, 'new');
  await sleep(500);
  assert.equal(waiting.done, false, `原节点已经不在页面上，却按它的结果落定了：${waiting.error?.message ?? '放行了'}`);
  f.release('new');
  while (!waiting.done) await sleep(20);
  assert.equal(waiting.error, null, waiting.error?.message);
  assert.ok(waiting.value[0].src.endsWith('/hold/new'), `通过的应该是新节点，实际是 ${waiting.value[0].src}`);
});

// 审查意见：另取一次的结果和 Chrome 收到的不一样时，不能按另取的结果下结论
test('Chrome 取图收到 404、别的程序再取会拿到好图：按 Chrome 那次报「缺失」，不误报「解码失败」', LIMIT, async t => {
  const { p, put } = await setup(t);
  const x = await fixture(t);
  await put(`<img class="ico" src="${x.base}/flip/a.png">`);
  const err = await rejects(imagesReady(p, '.ico', { timeout: 8_000 }), ['缺失', `${x.base}/flip/a.png`, 'HTTP 404', '第 1 张']);
  assert.equal(err.reason, '缺失', err.message);
  assert.equal(x.hits('a.png'), 1, '前提：Chrome 只取过一次');
});

// 审查意见：同一地址换了新节点，旧节点那次的 404 不能套到新节点上；新节点收到的是 200 坏字节，应报「解码失败」
test('同址换节点：旧节点 404 的证据作废，新节点收到坏字节报「解码失败」', LIMIT, async t => {
  const { p, put } = await setup(t);
  const x = await fixture(t);
  const src = `${x.base}/seq/s.png`;
  await put(`<img class="ico" id="old" src="${src}">`);
  await pageUntil(p, `(i => i.complete && !i.naturalWidth)(document.querySelector('#old'))`, '旧节点收到 404');
  // 换成同一地址的新节点，等 Chrome 第 2 次取图（200 坏字节）落定、新节点也加载失败
  const swap = async () => {
    await put(`<img class="ico" id="new" src="${src}">`);
    await pageUntil(p, `(i => !!i && i.complete && !i.naturalWidth)(document.querySelector('#new'))`, '新节点收到坏字节');
    assert.equal(x.hits('s.png'), 2, '前提：Chrome 为新节点又取了一次');
  };
  // 不管就绪检查在哪一步取证（读 Chrome 的记录，或者自己另取一次），都在取证途中换节点
  x.waitArrive('s.png').then(async () => { await swap(); x.release('s.png'); }, () => {});
  const err = await rejects(imagesReady(atEvidence(p, swap), '.ico', { timeout: 8_000 }), ['解码失败', src, '第 1 张']);
  assert.equal(err.reason, '解码失败', `旧节点的 404 被套到了新节点上：${err.message}`);
  assert.ok(!err.message.includes('404'), `报错不该带旧节点那次的 404：${err.message}`);
});

test('解码期间原节点被换掉、原节点解码失败：不报原节点，改等当前节点', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  await p.run(GATE);
  await put(`<img class="ico" data-gate="a" src="${f.base}/ok/a">`);
  const waiting = state(imagesReady(p, '.ico', { timeout: 15_000 }));
  await pageUntil(p, `!!window.gates.a`, '就绪检查开始解码原节点');
  await put(`<img class="ico" src="${f.base}/hold/new">`);
  await arrive(f, 'new');
  await p.run(`window.gates.a.no(new DOMException('拦下的解码失败', 'EncodingError'))`);
  await sleep(500);
  assert.equal(waiting.done, false, `原节点已经不在页面上，却按它的解码结果落定了：${waiting.error?.message ?? '放行了'}`);
  f.release('new');
  while (!waiting.done) await sleep(20);
  assert.equal(waiting.error, null, waiting.error?.message);
  assert.ok(waiting.value[0].src.endsWith('/hold/new'), `通过的应该是新节点，实际是 ${waiting.value[0].src}`);
});

test('另一张还在解码时，同一节点换成已加载好的新地址：不沿用旧地址的解码结果，新地址也要解码', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  await p.run(GATE);
  await put(`<img class="ico" id="first" src="${f.base}/ok/a"><img class="ico" data-gate="b" src="${f.base}/ok/b">`);
  const waiting = state(imagesReady(p, '.ico', { timeout: 15_000 }));
  await pageUntil(p, `!!window.gates.b && window.decodedLog.some(s => s.endsWith('/ok/a'))`, '两张都开始解码');
  // 第 1 张在第 2 张解码途中换地址，等新地址加载完、有固有尺寸（「已加载好的新地址」）
  await p.run(`document.querySelector('#first').src = ${JSON.stringify(`${f.base}/ok/c`)}`);
  await pageUntil(p, `(i => i.complete && i.naturalWidth > 0 && i.currentSrc.endsWith('/ok/c'))(document.querySelector('#first'))`, '第 1 张换成新地址并加载完');
  assert.equal(await p.run(`window.decodedLog.some(s => s.endsWith('/ok/c'))`), false, '前提：新地址此时还没被解码过');
  await p.run(`window.gates.b.ok()`);
  while (!waiting.done) await sleep(20);
  assert.equal(waiting.error, null, waiting.error?.message);
  assert.ok(waiting.value[0].src.endsWith('/ok/c'), `第 1 张应该报新地址，实际是 ${waiting.value[0].src}`);
  assert.equal(await p.run(`window.decodedLog.some(s => s.endsWith('/ok/c'))`), true, '放行前没有解码新地址，沿用了旧地址的解码结果');
});

// 第三次审查：同一地址上一张普通 img、一张 crossorigin img，Chrome 各发一次请求、各收到不同结果。
// 只按地址取最后一次记录，会把后到的那次套到另一张上。两种结果分配、两种插入先后都要各报各的
const ADD = (id, src, cors) => `new Promise(r => { const im = document.createElement('img'); im.id = ${JSON.stringify(id)}; im.className = 'ico';
  ${cors ? `im.crossOrigin = ${JSON.stringify(cors)};` : ''} im.onload = im.onerror = () => r(true); im.src = ${JSON.stringify(src)}; document.querySelector('#box').append(im); })`;
const reasonOf = async (p, sel) => imagesReady(p, sel, { timeout: 5_000 }).then(() => '放行', e => e);

for (const [plain, cors] of [['404', 'bad'], ['bad', '404']]) for (const corsFirst of [false, true]) {
  test(`同址两张图：普通那张收到 ${plain}、crossorigin 那张收到 ${cors}，${corsFirst ? 'crossorigin 先插' : '普通先插'}，各报各的`, LIMIT, async t => {
    const { p, put } = await setup(t);
    const x = await fixture(t);
    const name = `${plain}-${cors}.png`, src = `${x.base}/mode/${name}`;
    await put('');
    for (const id of corsFirst ? ['c', 'n'] : ['n', 'c']) await p.run(ADD(id, src, id === 'c' && 'anonymous'));
    assert.deepEqual(x.hits(name).map(h => h.join(' ')).sort(), ['cors ' + cors, 'no-cors ' + plain].sort(), '前提：Chrome 按两种方式各取了一次');
    const want = code => code === '404' ? ['缺失', 'HTTP 404'] : ['解码失败', 'HTTP 200'];
    for (const [id, code] of [['n', plain], ['c', cors]]) {
      const err = await reasonOf(p, `#${id}`);
      assert.ok(err instanceof Error, `#${id} 不该放行`);
      const [reason, why] = want(code), other = want(code === '404' ? 'bad' : '404')[1];
      assert.equal(err.reason, reason, `#${id} 被套上了另一张的结果：${err.message}`);
      assert.ok(err.message.includes(why) && !err.message.includes(other), `#${id} 的依据应该是 ${why}：${err.message}`);
    }
  });
}

// 0a508ea 原断言（第七次审查要求恢复）：同址同方式的两张图都还在页面上、结果不一，报「分不清」、不带状态码。
// 按这张这次加载的先后去绑，只用在已移走或页面外的同址图上（见下文那几条）
test('同址同加载方式的两张图都在页面上、Chrome 两次结果不一样：分不清是哪次就不冒认', LIMIT, async t => {
  const { p, put } = await setup(t);
  const x = await fixture(t);
  const src = `${x.base}/seq/twin.png`;
  await put('');
  await p.run(ADD('a', src));
  await p.run(ADD('b', src));
  assert.equal(x.hits('twin.png'), 2, '前提：Chrome 为两张各取了一次（第 1 次 404、第 2 次坏字节）');
  for (const id of ['a', 'b']) {
    const err = await reasonOf(p, `#${id}`);
    assert.ok(err instanceof Error, `#${id} 不该放行`);
    assert.ok(err.message.includes('分不清'), `#${id} 不该认领某一次请求的结果：${err.message}`);
    assert.ok(!/HTTP \d/.test(err.message), `#${id} 报错里不该带某一次的状态码：${err.message}`);
  }
});

// 第五次审查：确实绑不上的情形。两张都带 crossorigin（一张匿名、一张带凭据），Chrome 按两次请求取、记录里同是 cors 方式；
// 匿名那张的请求挂着时，带凭据那张的请求先完成（被跨域规则拦下）。匿名那张加载期间完成了两次结果不一的请求，报分不清、不带状态码
test('这张加载期间另有一次同址同方式的请求完成、结果不一：绑不上是哪一次，报分不清，不带状态码', LIMIT, async t => {
  const { p, put } = await setup(t);
  const x = await fixture(t);
  const src = `${x.base}/gatecors/amb.png`;
  await put('');
  await p.run(`(() => { const im = document.createElement('img'); im.id = 'a'; im.className = 'ico'; im.crossOrigin = 'anonymous'; im.src = ${JSON.stringify(src)}; document.querySelector('#box').append(im); })()`);
  await arrive(x, 'amb.png');
  await p.run(ADD('c', src, 'use-credentials'));
  assert.equal(x.hits('amb.png'), 2, '前提：带凭据那张没有共用匿名那张的在途请求，Chrome 另取了一次');
  x.release('amb.png');
  await pageUntil(p, `(i => i.complete && !i.naturalWidth)(document.querySelector('#a'))`, '匿名那张收到坏字节');
  await p.run(`document.querySelector('#c').remove()`);
  const err = await reasonOf(p, '#a');
  assert.ok(err instanceof Error, '不该放行');
  assert.ok(err.message.includes('分不清'), `不该认领其中一次的结果：${err.message}`);
  assert.ok(!/HTTP \d|CORS/.test(err.message), `报错里不该带某一次的状态码或失败原因：${err.message}`);
});

test('同址只剩一张：另一种加载方式的请求不算它的，自己那次请求的结果照报', LIMIT, async t => {
  const { p, put } = await setup(t);
  const x = await fixture(t);
  const src = `${x.base}/mode/404-bad.png`;
  await put('');
  await p.run(ADD('n', src));
  await p.run(ADD('c', src, 'use-credentials'));
  await p.run(`document.querySelector('#c').remove()`);
  // 普通那张收到 404；后来的 crossorigin（带凭据）请求被跨域规则拦下，只按地址取最后一次会被误判
  const err = await reasonOf(p, '.ico');
  assert.equal(err.reason, '缺失', err.message);
  assert.ok(err.message.includes('HTTP 404'), err.message);
});

test('取证途中把同一节点改成 crossorigin（同址重新加载）：旧那次的 404 作废，按新加载放行', LIMIT, async t => {
  const { p, put } = await setup(t);
  const x = await fixture(t);
  const src = `${x.base}/mode/404-ok.png`;
  await put('');
  await p.run(ADD('n', src));
  const page = atEvidence(p, () => p.run(`(i => new Promise(r => { i.onload = i.onerror = () => r(true); i.crossOrigin = 'anonymous'; }))(document.querySelector('#n'))`));
  const images = await imagesReady(page, '.ico', { timeout: 8_000 });
  assert.deepEqual(images.map(i => [i.width, i.height]), [[40, 30]]);
  assert.deepEqual(x.hits('404-ok.png').map(h => h.join(' ')), ['no-cors 404', 'cors ok']);
});

test('本地 file:// 页面同址两张：普通那张坏字节报「解码失败」，crossorigin 那张被 Chrome 拦下报「缺失」，两种先后都对', LIMIT, async t => {
  const { url } = localFixture(t, { 'page.html': PAGE_HTML, 'bad.png': BROKEN });
  const p = await openPage(t, { width: 400, height: 300 });
  await p.go(url('page.html'), `!!document.querySelector('#box')`);
  for (const corsFirst of [false, true]) {
    await p.run(`document.querySelector('#box').innerHTML = ''`);
    for (const id of corsFirst ? ['c', 'n'] : ['n', 'c']) await p.run(ADD(id, 'bad.png', id === 'c' && 'anonymous'));
    const plain = await reasonOf(p, '#n'), cors = await reasonOf(p, '#c');
    assert.equal(plain.reason, '解码失败', `普通那张（${corsFirst ? 'crossorigin 先插' : '普通先插'}）：${plain.message}`);
    assert.equal(cors.reason, '缺失', `crossorigin 那张（${corsFirst ? 'crossorigin 先插' : '普通先插'}）：${cors.message}`);
    assert.ok(cors.message.includes('CORS'), `应写明是被跨域规则拦下：${cors.message}`);
  }
});

test('取证时同址同加载方式一直有请求没完成：最多等 1 秒，不冒认，报分不清', LIMIT, async t => {
  const { p, put } = await setup(t);
  const x = await fixture(t);
  await put(`<img class="ico" src="${x.base}/404/w.png">`);
  await pageUntil(p, `(i => i.complete && !i.naturalWidth)(document.querySelector('.ico'))`, '图片收到 404');
  // 让取证时永远看到一个同址同方式、还没完成的请求
  const page = { ...p, imageRequests: async (url, ...rest) => { const r = await p.imageRequests(url, ...rest); return { ...r, bound: false, open: [...r.open, { mode: 'no-cors' }] }; } };
  const t0 = Date.now();
  const err = await rejects(imagesReady(page, '.ico', { timeout: 8_000 }), ['分不清', `${x.base}/404/w.png`]);
  assert.ok(!err.message.includes('HTTP 404'), err.message);
  assert.ok(Date.now() - t0 < 3_000, `应在 1 秒左右结束，实际用了 ${Date.now() - t0} 毫秒`);
});

// 第四次审查：同址同方式的另一张图收到别的结果后被移走，页面上只剩这张，只按「页面上还剩几张」会把另一张的结果套过来。
// 第五次审查：按页面事件先后对第几次请求也不可靠，改为只认这张这次加载开始之后、落定之前完成的请求。两种结果分配、两种插入先后都要对
const DETACHED = src => `new Promise(r => { const im = new Image(); (window.keepImgs ??= []).push(im); im.onload = im.onerror = () => r(true); im.src = ${JSON.stringify(src)}; })`;
const want = code => code === '404' ? ['缺失', 'HTTP 404'] : ['解码失败', 'HTTP 200'];

for (const [first, rest] of [['404', 'bad'], ['bad', '404']]) for (const targetFirst of [true, false]) {
  test(`同址同方式：另一张收到别的结果后被移走，${targetFirst ? '这张先加载' : '这张后加载'}（先 ${first} 后 ${rest}），按这张这次加载报`, LIMIT, async t => {
    const { p, put } = await setup(t);
    const x = await fixture(t);
    const name = `rm${targetFirst ? 1 : 2}_${first}_${rest}.png`, src = `${x.base}/order/${name}`;
    await put('');
    for (const id of targetFirst ? ['t', 'o'] : ['o', 't']) await p.run(ADD(id, src));
    await p.run(`document.querySelector('#o').remove()`);
    assert.equal(x.hits(name), 2, '前提：Chrome 为两张各取了一次');
    const mine = targetFirst ? first : rest, [reason, why] = want(mine), other = want(mine === '404' ? 'bad' : '404')[1];
    const err = await reasonOf(p, '#t');
    assert.ok(err instanceof Error, '不该放行');
    assert.equal(err.reason, reason, `被套上了移走那张的结果：${err.message}`);
    assert.ok(err.message.includes(why) && !err.message.includes(other), `依据应该是 ${why}：${err.message}`);
  });
}

for (const pageFirst of [true, false]) {
  test(`同址同方式还有页面外的请求（没挂到页面上的 new Image()）且结果不一，${pageFirst ? '这张先' : '页面外的先'}：按这张这次加载报，不套页面外那次`, LIMIT, async t => {
    const { p, put } = await setup(t);
    const x = await fixture(t);
    const name = `out${pageFirst ? 1 : 2}_404_bad.png`, src = `${x.base}/order/${name}`;
    await put('');
    if (pageFirst) { await p.run(ADD('t', src)); await p.run(DETACHED(src)); } else { await p.run(DETACHED(src)); await p.run(ADD('t', src)); }
    assert.equal(x.hits(name), 2, '前提：Chrome 取了两次（一次 404、一次坏字节）');
    const t0 = Date.now();
    const err = await reasonOf(p, '#t');
    assert.ok(err instanceof Error, '不该放行');
    // 第五次审查前，这两条按「两边次数对不上」报分不清；现在能绑到这张这次加载：这张先就是第 1 次（404），页面外的先就是第 2 次（坏字节）
    const [reason, why] = want(pageFirst ? '404' : 'bad'), other = want(pageFirst ? 'bad' : '404')[1];
    assert.equal(err.reason, reason, `被套上了页面外那次的结果：${err.message}`);
    assert.ok(err.message.includes(why) && !err.message.includes(other), `依据应该是 ${why}：${err.message}`);
    assert.ok(Date.now() - t0 < 4_000, `应在等记录的上限内结束，实际用了 ${Date.now() - t0} 毫秒`);
  });
}

for (const [first, rest] of [['404', 'bad'], ['bad', '404']]) {
  test(`取证途中又来一张同址同方式的图、收到 ${rest} 后被移走：这份证据作废重查，仍按这张这次加载（${first}）报`, LIMIT, async t => {
    const { p, put } = await setup(t);
    const x = await fixture(t);
    const name = `mid_${first}_${rest}.png`, src = `${x.base}/order/${name}`;
    await put('');
    await p.run(ADD('t', src));
    const page = atEvidence(p, async () => { await p.run(ADD('o', src)); await p.run(`document.querySelector('#o').remove()`); });
    const err = await reasonOf(page, '#t');
    assert.equal(x.hits(name), 2, '前提：取证途中 Chrome 为新来的那张又取了一次');
    const [reason, why] = want(first), other = want(rest)[1];
    assert.ok(err instanceof Error, '不该放行');
    assert.equal(err.reason, reason, err.message);
    assert.ok(err.message.includes(why) && !err.message.includes(other), `依据应该是 ${why}：${err.message}`);
  });
}

test('本地 file:// 同址同方式：文件在两次加载之间变了，另一张被移走后各按自己那次报（缺失、解码失败两种先后）', LIMIT, async t => {
  const { dir, url } = localFixture(t, { 'page.html': PAGE_HTML, 'flip.png': null });
  const p = await openPage(t, { width: 400, height: 300 });
  await p.go(url('page.html'), `!!document.querySelector('#box')`);
  const file = path.join(dir, 'flip.png');
  for (const missingFirst of [true, false]) {
    await p.run(`document.querySelector('#box').innerHTML = ''`);
    if (missingFirst) fs.rmSync(file, { force: true }); else fs.writeFileSync(file, BROKEN);
    await p.run(ADD('t', 'flip.png'));
    if (missingFirst) fs.writeFileSync(file, BROKEN); else fs.rmSync(file, { force: true });
    await p.run(ADD('o', 'flip.png'));
    await p.run(`document.querySelector('#o').remove()`);
    const err = await reasonOf(p, '#t');
    assert.ok(err instanceof Error, '不该放行');
    assert.equal(err.reason, missingFirst ? '缺失' : '解码失败', `${missingFirst ? '先缺后坏' : '先坏后缺'}：${err.message}`);
    assert.ok(missingFirst ? err.message.includes('不存在') : !err.message.includes('不存在'), err.message);
  }
});

// 第五次审查：没挂到页面上的 new Image() 先收到 200 坏字节，随后页面上两张同址同方式的图共用一次在途请求、都收到 404。
// Chrome 两次请求、页面上两次落定，次数相等；移走后落定的那张，只按先后对会把 new Image() 那次的 200 套到剩下那张上
test('页面外的请求先完成、两张图共用一次在途 404，移走后落定的那张：剩下那张按自己加载期间的 404 报，不套页面外那次的 200', LIMIT, async t => {
  const { p, put } = await setup(t);
  const x = await fixture(t);
  const src = `${x.base}/share/sh.png`;
  await put('');
  await p.run(DETACHED(src));
  assert.equal(x.hits('sh.png'), 1, '前提：页面外的 new Image() 先取到 200 坏字节');
  await p.run(`window.fired = []; for (const id of ['a', 'b']) { const im = document.createElement('img'); im.id = id; im.className = 'ico';
    im.onerror = () => window.fired.push(id); im.src = ${JSON.stringify(src)}; document.querySelector('#box').append(im); }`);
  await arrive(x, 'sh.png');
  await sleep(200);
  x.release('sh.png');
  await pageUntil(p, `window.fired.length === 2`, '两张都收到 404');
  assert.equal(x.hits('sh.png'), 2, '前提：页面上两张共用一次在途请求（Chrome 一共只取了两次）');
  const [kept, later] = await p.run(`window.fired`);
  await p.run(`document.querySelector('#${later}').remove()`);
  const err = await reasonOf(p, `#${kept}`);
  assert.ok(err instanceof Error, '不该放行');
  assert.equal(err.reason, '缺失', `被套上了 new Image() 那次的结果：${err.message}`);
  assert.ok(err.message.includes('HTTP 404') && !err.message.includes('HTTP 200'), `依据应该是这张加载期间那次 404：${err.message}`);
});

// 第五次审查：取证返回前导航到同址坏图的新文档，新旧首张图的节点编号、加载次数和地址都相同，旧文档的 404 不能冒充新文档的坏图
test('取证途中导航到同址的新文档：旧文档那次的 404 作废，按新文档这张这次加载报「解码失败」', LIMIT, async t => {
  const x = await fixture(t), p = await openPage(t, { width: 400, height: 300 });
  const page = `${x.base}/imgpage?src=${encodeURIComponent('/order/nav_404_bad.png')}`, failed = `(i => !!i && i.complete && !i.naturalWidth)(document.querySelector('.ico'))`;
  await p.go(page, failed);
  const nav = atEvidence(p, () => p.go(page, failed));
  const err = await reasonOf(nav, '.ico');
  assert.equal(x.hits('nav_404_bad.png'), 2, '前提：两个文档各取了一次（先 404、后坏字节）');
  assert.ok(err instanceof Error, '不该放行');
  assert.equal(err.reason, '解码失败', `旧文档的 404 冒充了新文档的结果：${err.message}`);
  assert.ok(err.message.includes('HTTP 200') && !err.message.includes('HTTP 404'), err.message);
});

// 第五次审查：页面端的加载记录也不能留原始地址（带 ?sig= 的图 load / error 之后被移走，签名不能还在页面内存里）
test('带签名的图片加载完或失败后被移走：页面端的加载记录里不留原始地址', LIMIT, async t => {
  const { p, put } = await setup(t);
  const x = await fixture(t);
  const SECRET = 'SIG-fedcba9876543210';
  await put(['ok/r.png', '404/r.png', 'broken/r.png'].map(r => `<img class="ico" src="${x.base}/${r}?sig=${SECRET}">`).join(''));
  await pageUntil(p, `[...document.querySelectorAll('.ico')].every(i => i.complete)`, '三张都落定');
  await put('');
  const strings = await p.run(`(() => { const out = [], seen = new Set();
    const walk = v => { if (typeof v === 'string') { out.push(v); return; } if (!v || typeof v !== 'object' || seen.has(v) || v instanceof Node || v instanceof WeakMap) return; seen.add(v);
      if (v instanceof Map) for (const [k, w] of v) { walk(k); walk(w); } else if (v instanceof Set || Array.isArray(v)) for (const w of v) walk(w); else for (const w of Object.values(v)) walk(w); };
    walk(window.__paiosImageReady); return out; })()`);
  const hit = strings.filter(s => s.includes(SECRET) || s.includes('/r.png'));
  assert.deepEqual(hit, [], `页面端的加载记录里留了原始地址：${hit.join('；')}`);
});

// 第四次审查：带签名参数的图片地址不能留在请求记录、报错消息、报错字段和返回值里
test('带签名的地址：请求记录不留原始地址，报错消息、src 字段和返回值都隐去查询串，data: 不写内容', LIMIT, async t => {
  const { p, put } = await setup(t);
  const x = await fixture(t);
  const SECRET = 'SIG-0123456789abcdef', q = `?sig=${SECRET}&exp=1`;
  for (const [route, reason] of [['404/s.png', '缺失'], ['broken/s.png', '解码失败']]) {
    const raw = `${x.base}/${route}${q}`;
    await put(`<img class="ico" src="${raw}">`);
    const err = await rejects(imagesReady(p, '.ico', { timeout: 5_000 }), [reason, `${x.base}/${route}?…`]);
    assert.equal(err.reason, reason);
    for (const [what, text] of [['报错消息', err.message], ['src 字段', err.src], ['报错对象', JSON.stringify(err)]]) assert.ok(!text.includes(SECRET), `${what}里留了签名：${text}`);
    const rec = p.imageRequests(raw);
    assert.equal(rec.done.length, 1, '前提：按原地址仍查得到 Chrome 那次请求');
    const dump = JSON.stringify(rec);
    assert.ok(!dump.includes(SECRET) && !dump.includes(route), `请求记录里留了原始地址：${dump}`);
  }
  await put(`<img class="ico" src="${x.base}/ok/s.png${q}#frag">`);
  const [ok] = await imagesReady(p, '.ico', { timeout: 5_000 });
  assert.equal(ok.src, `${x.base}/ok/s.png?…（查询串已隐去）`);
  await put(`<img class="ico" src="${x.base}/never/s.png${q}">`);
  const slow = await rejects(imagesReady(p, '.ico', { timeout: 800 }), ['超时', `${x.base}/never/s.png?…`]);
  assert.ok(!slow.message.includes(SECRET) && !slow.src.includes(SECRET), slow.message);
  const payload = BROKEN.toString('base64');
  await put(`<img class="ico" src="data:image/png;base64,${payload}">`);
  const bad = await rejects(imagesReady(p, '.ico', { timeout: 5_000 }), ['解码失败', 'data:image/png…']);
  assert.ok(!bad.message.includes(payload.slice(0, 24)) && !bad.src.includes(payload.slice(0, 24)), bad.message);
});

// 第四次审查：挂着不回的图片请求不能无限攒；超出上限丢掉的正好是这张那次时，不拿剩下的冒认
test('挂起的图片请求超过上限：在途记录有界，丢掉的正好是这张的那次时报分不清', LIMIT, async t => {
  const f = await fixture(t), p = await openPage(t, { width: 400, height: 300, imageRecords: 5 });
  await p.go(`${f.base}/page`, `!!document.querySelector('#box')`);
  const target = `${f.base}/hold404/cap.png`, never = i => `${f.base}/never/cap${i}.png`;
  await p.run(`document.querySelector('#box').innerHTML = ${JSON.stringify(`<img id="t" src="${target}">`)}`);
  await arrive(f, 'cap.png');
  await p.run(`document.querySelector('#box').insertAdjacentHTML('beforeend', ${JSON.stringify(Array.from({ length: 8 }, (_, i) => `<img src="${never(i)}">`).join(''))})`);
  const t0 = Date.now();
  while (p.imageRequests(never(7)).open.length === 0 && Date.now() - t0 < 5_000) await sleep(20);
  const open = [target, ...Array.from({ length: 8 }, (_, i) => never(i))].map(u => p.imageRequests(u));
  assert.equal(open.reduce((n, r) => n + r.open.length, 0), 5, `在途记录应该正好留到上限 5 条：${JSON.stringify(open)}`);
  assert.deepEqual([open[0].open.length, open[0].lossy], [0, true], '最早那条（这张图的）应被丢掉并记为不全');
  f.release('cap.png');
  await pageUntil(p, `(i => i.complete && !i.naturalWidth)(document.querySelector('#t'))`, '这张图收到 404');
  const err = await rejects(imagesReady(p, '#t', { timeout: 5_000 }), ['分不清', '超出上限']);
  assert.ok(!/HTTP \d/.test(err.message), err.message);
});

// 第六次审查：同一个 img 在文档里收到 404，移出文档后同址重新加载、收到 200 坏字节，再插回去。
// 文档外的 load / error 传不到文档上，只按文档上的事件计次，加载次数不变，旧那次的落定记录会继续被当成这次的证据，误报旧的 HTTP 404。
// 两种重新加载：同一节点重设 src（这张的属性变化看得到，能绑到移出期间那次，报「解码失败」）；
// 节点在 <picture> 里、移出后改的是 source（看不到这次加载从什么时候开始，绑不上，报分不清且不带状态码）。
// 两个时机：插回之后才检查；检查取证途中移出、重载、插回
const RELOAD = {
  img: { html: src => `<img class="ico" id="t" src="${src}">`,
    reload: `(t => new Promise(r => { t.onload = t.onerror = () => r(true); t.src = t.getAttribute('src'); }))(document.querySelector('#t'))` },
  picture: { html: src => `<picture id="pic"><source srcset="${src}"><img class="ico" id="t" src="/ok/fallback.png"></picture>`,
    reload: `(t => new Promise(r => { t.onload = t.onerror = () => r(true); const s = t.parentElement.querySelector('source'); s.srcset = s.getAttribute('srcset'); }))(document.querySelector('#t'))` },
  // 第八次审查收窄了「会引起重新加载的变化」，referrerpolicy 状态真变了实测会重新加载，留作对照（img 后面追加 source 的对照见下面吞掉事件那组）
  referrer: { html: src => `<img class="ico" id="t" src="${src}">`,
    reload: `(t => new Promise(r => { t.onload = t.onerror = () => r(true); t.referrerPolicy = 'no-referrer'; }))(document.querySelector('#t'))` },
};
const RELOAD_NAME = { img: '重设 src', picture: '改 picture 的 source', pictureAfter: 'img 后面追加 source', referrer: '改 referrerpolicy' };
for (const kind of Object.keys(RELOAD)) for (const during of [false, true]) {
  const own = kind === 'img' || kind === 'referrer';
  test(`同一节点 404 后移出文档、同址重载收到坏字节再插回（${RELOAD_NAME[kind]}，${during ? '取证途中' : '插回后检查'}）：旧那次的 404 作废${own ? '，按这次报「解码失败」' : '，绑不上报分不清'}`, LIMIT, async t => {
    const { p, put } = await setup(t);
    const x = await fixture(t);
    const name = `back${kind}${during ? 1 : 2}_404_bad.png`, src = `${x.base}/order/${name}`, { html, reload } = RELOAD[kind];
    await put(html(src));
    await pageUntil(p, `(i => !!i && i.complete && !i.naturalWidth)(document.querySelector('#t'))`, '在文档里收到 404');
    const outer = own ? '#t' : '#pic';
    const cycle = async () => {
      await p.run(`window.parked = document.querySelector(${JSON.stringify(outer)}); window.parked.remove()`);
      await p.run(`(t => ${reload.replace(`document.querySelector('#t')`, 't')})(window.parked.matches('img') ? window.parked : window.parked.querySelector('img'))`);
      await p.run(`document.querySelector('#box').append(window.parked)`);
      assert.equal(x.hits(name), 2, '前提：移出文档期间 Chrome 同址又取了一次（第 2 次给 200 坏字节）');
    };
    let page = p;
    if (during) page = atEvidence(p, cycle); else await cycle();
    const err = await reasonOf(page, '#t');
    if (during) assert.equal(x.hits(name), 2, '前提：取证途中完成了移出、重载、插回');
    assert.ok(err instanceof Error, '不该放行');
    assert.ok(!err.message.includes('HTTP 404'), `移出文档期间重载过，还在拿旧那次的 404 当证据：${err.message}`);
    if (own) {
      assert.equal(err.reason, '解码失败', err.message);
      assert.ok(err.message.includes('HTTP 200') && !err.message.includes('分不清'), `依据应该是移出期间那次 200：${err.message}`);
    } else {
      assert.ok(err.message.includes('分不清'), `看不到这次加载从何时开始，不该认领其中一次：${err.message}`);
      assert.ok(!/HTTP \d|CORS/.test(err.message), `报错里不该带某一次的状态码：${err.message}`);
    }
  });
}

// 第七次审查：节点上先注册的 onerror 调了 stopImmediatePropagation()，节点移出文档后同址重载那次的 error
// 到不了后挂的监听（文档上的也收不到），加载次数不变，旧那次的落定记录会被当成这次的证据，误报旧的 HTTP 404。
// 看不到那次落定就确认不了当前这次加载：旧证据作废，报分不清、不带状态码。
// 对照两种不该作废的：同样吞掉事件但一直在文档里、没有重载（文档上的捕获在节点之前，照样看得到）；移出又插回但没有重载
const EAT = `onerror="event.stopImmediatePropagation(); window.eaten = (window.eaten || 0) + 1"`;
// 第八次审查收窄了「会引起重新加载的变化」后加两种对照：img 后面追加 source（规范不算，Chrome 实测重新选图、同址再取一次）、
// referrerpolicy 状态真变了。事件被吞时只能靠变化计数发现这次重载，漏算就会拿旧那次的 404 当证据
const EAT_RELOAD = {
  img: `(t => { t.src = t.getAttribute('src'); })(window.parked)`,
  picture: `(s => { s.srcset = s.getAttribute('srcset'); })(window.parked.querySelector('source'))`,
  pictureAfter: `(pic => { const s = document.createElement('source'); s.srcset = '/ok/later.png'; pic.append(s); })(window.parked)`,
  referrer: `(t => { t.referrerPolicy = 'no-referrer'; })(window.parked)`,
};
for (const kind of Object.keys(EAT_RELOAD)) for (const during of [false, true]) {
  test(`节点上先注册的 onerror 吞掉事件：404 后移出文档、同址重载收到坏字节再插回（${RELOAD_NAME[kind]}，${during ? '取证途中' : '插回后检查'}）：旧那次的 404 作废，报分不清、不带状态码`, LIMIT, async t => {
    const { p, put } = await setup(t);
    const x = await fixture(t);
    const own = kind === 'img' || kind === 'referrer';
    const name = `eat${kind}${during ? 1 : 2}_404_bad.png`, src = `${x.base}/order/${name}`;
    await put(own ? `<img class="ico" id="t" ${EAT} src="${src}">`
      : `<picture id="pic"><source srcset="${src}"><img class="ico" id="t" ${EAT} src="/ok/fallback.png"></picture>`);
    await pageUntil(p, `window.eaten === 1`, '在文档里收到 404');
    const outer = own ? '#t' : '#pic';
    const cycle = async () => {
      await p.run(`window.parked = document.querySelector(${JSON.stringify(outer)}); window.parked.remove()`);
      await p.run(EAT_RELOAD[kind]);
      await pageUntil(p, `window.eaten === 2`, '移出文档期间同址重载、error 被先注册的处理器吞掉');
      await p.run(`document.querySelector('#box').append(window.parked)`);
      assert.equal(x.hits(name), 2, '前提：移出文档期间 Chrome 同址又取了一次（第 2 次给 200 坏字节）');
    };
    let page = p;
    if (during) page = atEvidence(p, cycle); else await cycle();
    const err = await reasonOf(page, '#t');
    if (during) assert.equal(x.hits(name), 2, '前提：取证途中完成了移出、重载、插回');
    assert.ok(err instanceof Error, '不该放行');
    assert.ok(!err.message.includes('HTTP 404'), `移出文档期间重载过、没看到那次落定，还在拿旧那次的 404 当证据：${err.message}`);
    assert.ok(err.message.includes('分不清'), `确认不了当前这次加载，不该认领其中一次：${err.message}`);
    assert.ok(!/HTTP \d|CORS/.test(err.message), `报错里不该带某一次的状态码：${err.message}`);
  });
}

for (const moved of [false, true]) {
  test(`节点上先注册的 onerror 吞掉事件、${moved ? '移出又插回但' : '一直在文档里'}没有重载：仍按那次报「缺失」HTTP 404`, LIMIT, async t => {
    const { p, put } = await setup(t);
    const x = await fixture(t);
    await put(`<img class="ico" id="t" ${EAT} src="${x.base}/404/eat.png">`);
    await pageUntil(p, `window.eaten === 1`, '在文档里收到 404');
    if (moved) await p.run(`(t => { t.remove(); document.querySelector('#box').append(t); })(document.querySelector('#t'))`);
    const err = await reasonOf(p, '#t');
    assert.ok(err instanceof Error, '不该放行');
    assert.equal(err.reason, '缺失', err.message);
    assert.ok(err.message.includes('HTTP 404') && !err.message.includes('分不清'), `没有重载，那次 404 就是这张这次加载的：${err.message}`);
  });
}

// 第七次审查：data: 地址缺逗号又没有分号时，原来把整个未验证的字符串当媒体类型写进报错消息和 src 字段。
// 格式不对的 data: 一律整体隐去，格式对的也只留形如「类型/子类型」的媒体类型
test('格式无效的 data: 地址：报错消息和 src 字段里不带地址里的任何内容（纯函数）', () => {
  const MARK = 'SYNTH-MARK-7f3e';
  for (const bad of [`data:${MARK}`, `data:${MARK};base64`, `data:image/${MARK}`, `data:${MARK},x`, `data:image/png${MARK},x`, `DATA:${MARK}`, `data:image/png;${MARK}`]) {
    const out = safeSrc(bad);
    assert.ok(!out.includes(MARK), `${JSON.stringify(bad)} 脱敏后还带着原文：${out}`);
    assert.ok(out.startsWith('data:') && out.includes('已隐去'), out);
  }
  assert.equal(safeSrc('data:image/png;base64,AAAA'), 'data:image/png…（内容已隐去）');
  assert.equal(safeSrc('data:image/svg+xml,<svg/>'), 'data:image/svg+xml…（内容已隐去）');
  assert.equal(safeSrc('data:,abc'), 'data:…（内容已隐去）');
});

test('格式无效的 data: 地址在真实 Chrome 里加载失败：报错消息、src 字段和报错对象都不带地址内容', LIMIT, async t => {
  const { p, put } = await setup(t);
  const MARK = 'SYNTH-MARK-c41d';
  await put(`<img class="ico" src="data:${MARK}">`);
  const err = await rejects(imagesReady(p, '.ico', { timeout: 5_000 }), ['data:']);
  for (const [what, text] of [['报错消息', err.message], ['src 字段', err.src], ['报错对象', JSON.stringify(err)]]) assert.ok(!text.includes(MARK), `${what}里带出了 data: 地址的内容：${text}`);
});

// 第八次审查：把 <picture> 里所有子节点变化都算成重新加载，HTTP 200 坏图落定后只追加一条 HTML 注释，
// 请求和 error 事件仍各一次，却被当成「有一次重新加载没看到落定」，丢掉有效证据、约 1 秒后报分不清。
// 只算真会引起重新加载的变化（2026-12-14 在 Chrome 里逐项实测）：增删 picture 的直接子节点 source、改它的 srcset / sizes / media / type，
// img 进出 picture，img 的 src / srcset / sizes（改成同一个值也算），crossorigin、referrerpolicy 状态真变了。
// 下面这些实测都不重新加载、不发请求，不该作废证据：
const UNRELATED = {
  注释: `pic.append(document.createComment('x'))`,
  其余无关变化: `pic.append(' '); pic.append(document.createElement('span')); pic.insertBefore(document.createComment('y'), img);
    pic.setAttribute('media', 'x'); pic.setAttribute('type', 'x'); img.setAttribute('media', 'x'); img.setAttribute('type', 'x'); img.setAttribute('width', '10');
    img.setAttribute('referrerpolicy', 'bogus'); const s = pic.querySelector('source'); s.setAttribute('src', '/ok/q.png'); s.setAttribute('crossorigin', ''); s.setAttribute('width', '10');
    const d = document.createElement('div'); d.innerHTML = '<source srcset="/ok/k.png">'; pic.append(d);`,
};
for (const [what, act] of Object.entries(UNRELATED)) for (const during of [false, true]) {
  test(`picture 里的图 HTTP 200 坏字节落定后，又有和加载无关的变化（${what}，${during ? '取证途中' : '检查之前'}）：证据照用，报「解码失败」`, LIMIT, async t => {
    const { p, put } = await setup(t);
    const x = await fixture(t);
    const name = `pic${what === '注释' ? 'c' : 'm'}${during ? 1 : 2}_bad_bad.png`;
    await put(`<picture id="pic"><source srcset="${x.base}/order/${name}"><img class="ico" id="t" referrerpolicy="" src="/ok/fallback.png"></picture>`);
    await pageUntil(p, `(i => !!i && i.complete && !i.naturalWidth)(document.querySelector('#t'))`, '收到 200 坏字节');
    const mutate = async () => {
      await p.run(`(() => { const pic = document.querySelector('#pic'), img = document.querySelector('#t'); ${act} })()`);
      await sleep(300);
    };
    let page = p;
    if (during) page = atEvidence(p, mutate); else await mutate();
    const started = Date.now(), err = await reasonOf(page, '#t');
    assert.equal(x.hits(name), 1, '前提：这些变化没让 Chrome 再取一次');
    assert.ok(err instanceof Error, '不该放行');
    assert.equal(err.reason, '解码失败', err.message);
    assert.ok(err.message.includes('HTTP 200') && !err.message.includes('分不清'), `只有一次加载、一次请求，证据不该作废：${err.message}`);
    assert.ok(Date.now() - started < 900, `证据齐全不该干等：用了 ${Date.now() - started} 毫秒`);
  });
}

// 推送前检查里偶发：页面在 img 插进文档时报「开始」，可解析器（和预加载扫描器）在插入之前就取图了，机器一忙请求先完成、
// 「开始」后到，这张自己那次请求被当成「开始之前完成的」排除掉，报成分不清（2026-12-14 加压复现，上一版 18 次红 1 次）。
// 这里用一段慢的同步脚本卡住解析器，让预加载先把图取完、再插入，稳定复现这个先后
test('解析器插入 img 之前预加载已经取完图（插入时报的「开始」晚于请求完成）：仍按这张这次加载报「解码失败」', LIMIT, async t => {
  const x = await fixture(t), p = await openPage(t, { width: 400, height: 300 });
  const src = `/order/parsed_bad_bad.png`;
  await p.go(`${x.base}/parsed/a?src=${encodeURIComponent(src)}`, `window.slowDone === true && (i => !!i && i.complete && !i.naturalWidth)(document.querySelector('.ico'))`);
  const err = await reasonOf(p, '.ico');
  assert.equal(x.hits('parsed_bad_bad.png'), 1, '前提：只取了一次');
  assert.ok(err instanceof Error, '不该放行');
  assert.equal(err.reason, '解码失败', err.message);
  assert.ok(err.message.includes('HTTP 200') && !err.message.includes('分不清'), `这张这次加载只有一次请求，不该被「开始」排除：${err.message}`);
});


// 第九次审查：上一版插进文档时报的「开始」那一刻同址同方式没有在途请求就不当下界，可「插入时还没发请求」也是这样：
// 移走已失败的同址旧图，再插入视口外的 loading=lazy 新图，滚动后它才取图，旧图那次请求被算进候选、结果不一，报成分不清。
// Chrome 实测（2026-12-14）：loading=lazy 的图不在文档里、插在视口 3000px 外都不取图，预加载扫描器也不提前取（视口内的也不取），
// 要等插进文档、进到视口附近才发请求，所以插入时是 lazy 的，这次加载的请求一定在插入之后才发出。两种结果先后、视口内外都要对
const LAZY = (id, src, far) => `(() => { const box = document.querySelector('#box'), gap = document.createElement('div'); gap.style.height = '${far ? 20000 : 0}px';
  const im = document.createElement('img'); im.id = ${JSON.stringify(id)}; im.className = 'ico'; im.loading = 'lazy'; im.width = 10; im.height = 10; im.src = ${JSON.stringify(src)}; box.append(gap, im); })()`;
const failed = sel => `(i => !!i && i.complete && !i.naturalWidth)(document.querySelector(${JSON.stringify(sel)}))`;
for (const [first, rest] of [['404', 'bad'], ['bad', '404']]) for (const far of [true, false]) {
  test(`同址同方式：旧图收到 ${first} 后被移走，再插入${far ? '视口外的延迟加载新图、滚动后才取图' : '视口内的延迟加载新图'}（收到 ${rest}）：按新图这次加载报`, LIMIT, async t => {
    const { p, put } = await setup(t);
    const x = await fixture(t);
    const name = `lazy${far ? 1 : 2}_${first}_${rest}.png`, src = `${x.base}/order/${name}`;
    await put('');
    await p.run(ADD('o', src));
    await p.run(`document.querySelector('#o').remove()`);
    await p.run(LAZY('t', src, far));
    if (far) {
      await sleep(500);
      assert.equal(x.hits(name), 1, '前提：插入时新图还没发请求');
      await p.run(`document.querySelector('#t').scrollIntoView({ block: 'center', behavior: 'instant' })`);
    }
    await pageUntil(p, failed('#t'), '新图加载失败');
    assert.equal(x.hits(name), 2, '前提：新图另取了一次');
    const [reason, why] = want(rest), other = want(first)[1];
    const err = await reasonOf(p, '#t');
    assert.ok(err instanceof Error, '不该放行');
    assert.equal(err.reason, reason, `被套上了移走那张的结果或报成分不清：${err.message}`);
    assert.ok(err.message.includes(why) && !err.message.includes(other) && !err.message.includes('分不清'), `依据应该是 ${why}：${err.message}`);
  });
}

// 来源不足不冒认：延迟加载的新图插入之后、取图之前，页面外又有一次同址同方式的请求（结果不同），两次都在这张这次加载期间完成，
// 插入这个下界分不开它们，报分不清、不带状态码
test('延迟加载的新图插入后、滚动取图前，页面外另有一次同址同方式的请求且结果不一：报分不清，不带状态码', LIMIT, async t => {
  const { p, put } = await setup(t);
  const x = await fixture(t);
  const name = 'lazyout_404_bad.png', src = `${x.base}/order/${name}`;
  await put('');
  await p.run(LAZY('t', src, true));
  await sleep(500);
  assert.equal(x.hits(name), 0, '前提：插入时新图还没发请求');
  await p.run(DETACHED(src));
  await p.run(`document.querySelector('#t').scrollIntoView({ block: 'center', behavior: 'instant' })`);
  await pageUntil(p, failed('#t'), '新图加载失败');
  assert.equal(x.hits(name), 2, '前提：页面外一次（404）、新图一次（坏字节）');
  const err = await reasonOf(p, '#t');
  assert.ok(err instanceof Error, '不该放行');
  assert.ok(err.message.includes('分不清'), `不该认领其中一次的结果：${err.message}`);
  assert.ok(!/HTTP \d/.test(err.message), `报错里不该带某一次的状态码：${err.message}`);
});

// 第十次审查（一）：签名也可能放在路径里（如 /sig/<签名>/a.png），原来脱敏只去查询串，路径原样进了返回值、报错的 src 字段和报错消息。
// 现在默认只写来源、路径隐去；调用方核实过的路径（showPath 明确返回 true）才写
test('路径里带签名的地址：默认不写路径，showPath 不认、出错或不是明确的 true 也不写（纯函数）', () => {
  const SECRET = 'PATHSIG-5e1f0a9c';
  const raw = `https://cdn.example.test/sig/${SECRET}/a.png?exp=1#frag`;
  assert.equal(safeSrc(raw), 'https://cdn.example.test/…（路径已隐去）?…（查询串已隐去）');
  for (const showPath of [() => false, () => 'yes', () => { throw new Error('x'); }, 'not-a-function']) assert.ok(!safeSrc(raw, showPath).includes(SECRET), String(showPath));
  assert.equal(safeSrc(raw, href => href === `https://cdn.example.test/sig/${SECRET}/a.png`), `https://cdn.example.test/sig/${SECRET}/a.png?…（查询串已隐去）`, '核实过才写，传进去的地址不带查询串和片段');
  assert.equal(safeSrc('file:///Users/someone/secret-dir/a.png'), 'file:///…（路径已隐去）');
  assert.equal(safeSrc('https://user:pw@cdn.example.test/'), 'https://cdn.example.test/');
});

test('路径里带签名的地址在真实 Chrome 里：放行、缺失、解码失败、超时，返回值、报错消息、src 字段和报错对象都不带路径', LIMIT, async t => {
  const { p, put } = await setup(t);
  const x = await fixture(t);
  const SECRET = 'PATHSIG-9b2d7c41';
  const hidden = `${x.base}/…（路径已隐去）`;
  // 不核实路径（默认），以及核实了但地址不合夹具形状（多一层路径），都不写
  for (const [how, check] of [['默认', (pg, sel, o) => checkImages(pg, sel, o)], ['夹具核实不认', imagesReady]]) {
    const leak = (what, text) => assert.ok(!text.includes(SECRET), `${how}：${what}里留了路径签名：${text}`);
    await put(`<img class="ico" src="${x.base}/ok/${SECRET}/a.png">`);
    const [ok] = await check(p, '.ico', { timeout: 5_000 });
    assert.equal(ok.src, hidden, `${how}：返回值`);
    for (const [route, reason] of [['404', '缺失'], ['broken', '解码失败']]) {
      await put(`<img class="ico" src="${x.base}/${route}/${SECRET}/a.png">`);
      const err = await rejects(check(p, '.ico', { timeout: 5_000 }), [reason, hidden]);
      assert.equal(err.reason, reason);
      assert.equal(err.src, hidden);
      for (const [what, text] of [['报错消息', err.message], ['报错对象', JSON.stringify(err)]]) leak(what, text);
    }
    await put(`<img class="ico" src="${x.base}/never/${SECRET}/a.png">`);
    const slow = await rejects(check(p, '.ico', { timeout: 800 }), ['超时', hidden]);
    for (const [what, text] of [['报错消息', slow.message], ['src 字段', slow.src], ['报错对象', JSON.stringify(slow)]]) leak(what, text);
  }
});

// 第十次审查（二）：原来只比错误类别，候选请求同属「缺失」就当结果一致，把几次的状态码都写进报错（如「HTTP 404、HTTP 410」），
// 认领了其中不属于这张的那次。现在状态码或失败原因不一样也算结果不一：绑不上就报分不清，不写任何一次的状态码，类别都一样时类别照报
for (const [first, rest] of [['404', '410'], ['410', '404']]) {
  test(`同址同方式两张图都在页面上、Chrome 先给 ${first} 后给 ${rest}：都算缺失，但分不清哪次是哪张的，不写状态码`, LIMIT, async t => {
    const { p, put } = await setup(t);
    const x = await fixture(t);
    const name = `twin4_${first}_${rest}.png`, src = `${x.base}/order/${name}`;
    await put('');
    await p.run(ADD('a', src));
    await p.run(ADD('b', src));
    assert.equal(x.hits(name), 2, '前提：Chrome 为两张各取了一次');
    for (const id of ['a', 'b']) {
      const err = await reasonOf(p, `#${id}`);
      assert.ok(err instanceof Error, `#${id} 不该放行`);
      assert.equal(err.reason, '缺失', err.message);
      assert.ok(err.message.includes('分不清'), `#${id} 不该认领某一次请求的结果：${err.message}`);
      assert.ok(!/HTTP \d/.test(err.message) && !/HTTP \d/.test(JSON.stringify(err)), `#${id} 报错里不该带某一次的状态码：${err.message}`);
    }
  });
}

test('延迟加载的新图插入后、取图前，页面外另有一次同址同方式的请求，两次分别是 404 和 410：报缺失、分不清，不写状态码', LIMIT, async t => {
  const { p, put } = await setup(t);
  const x = await fixture(t);
  const name = 'lazyout4_404_410.png', src = `${x.base}/order/${name}`;
  await put('');
  await p.run(LAZY('t', src, true));
  await sleep(500);
  assert.equal(x.hits(name), 0, '前提：插入时新图还没发请求');
  await p.run(DETACHED(src));
  await p.run(`document.querySelector('#t').scrollIntoView({ block: 'center', behavior: 'instant' })`);
  await pageUntil(p, failed('#t'), '新图加载失败');
  assert.equal(x.hits(name), 2, '前提：页面外一次（404）、新图一次（410）');
  const err = await reasonOf(p, '#t');
  assert.ok(err instanceof Error, '不该放行');
  assert.equal(err.reason, '缺失', err.message);
  assert.ok(err.message.includes('分不清'), `不该认领其中一次的结果：${err.message}`);
  assert.ok(!/HTTP \d/.test(err.message), `报错里不该带某一次的状态码：${err.message}`);
});

// 第十一次审查（一）：调用方按含签名的地址选图（img[src="…"]）时，src 已隐去，原选择器却原样写进报错消息和报错对象的 selector 字段。
// 现在原选择器只在页面里查节点时用，对外一律写脱敏后的：属性值能解析成绝对地址的按地址脱敏写，其余值隐去
test('选择器脱敏（纯函数）：属性值和引号字符串换成脱敏写法，结构照写', () => {
  const SECRET = 'SELSIG-3f9c1d27';
  assert.equal(typeof ready.safeSelector, 'function', '应导出 safeSelector');
  const { safeSelector } = ready;
  assert.equal(safeSelector('#wfViz img'), '#wfViz img');
  assert.equal(safeSelector(`img[src="https://cdn.example.test/sig/${SECRET}/a.png?sig=${SECRET}"]`), 'img[src="https://cdn.example.test/…（路径已隐去）?…（查询串已隐去）"]');
  assert.equal(safeSelector(`img[src="https://cdn.example.test/a/b.png?sig=${SECRET}"]`, () => true), 'img[src="https://cdn.example.test/a/b.png?…（查询串已隐去）"]', '路径核实过才写，查询串照样隐去');
  for (const raw of [`img[src='/rel/${SECRET}.png']`, `img[src=${SECRET}]`, `img[ data-k = "${SECRET}" i]`, `img:not([src*="${SECRET}"])`, `img[*|src=${SECRET}]`,
    `img[src$="\\53 ELSIG-3f9c1d27"]`, `img[src="https://cdn.example.test/${SECRET}`, `img[src="a.png?sig=${SECRET}"]`]) {
    const shown = safeSelector(raw);
    assert.ok(!shown.includes(SECRET) && !shown.includes('3f9c1d27'), `${raw} → ${shown}`);
    assert.ok(shown.startsWith('img'), shown);
  }
  assert.equal(safeSelector('img[alt=""]'), 'img[alt=""]', '空值照写');
});

test('按含签名地址的选择器选图在真实 Chrome 里：缺失、解码失败、超时、没匹配、选择器写错，报错消息、selector 字段和报错对象都不带签名', LIMIT, async t => {
  const { p, put } = await setup(t);
  const x = await fixture(t);
  const SECRET = 'SELSIG-8a4e6b02';
  const leak = (how, what, text) => assert.ok(!String(text).includes(SECRET), `${how}：${what}里留了选择器里的签名：${text}`);
  const clean = (how, err) => {
    assert.ok(err instanceof Error, `${how}：应该报错`);
    for (const [what, text] of [['报错消息', err.message], ['selector 字段', err.selector], ['报错对象', JSON.stringify(err)],
      ['完整打印', util.inspect(err, { depth: 5 })], ['stack', err.stack]]) leak(how, what, text);
  };
  for (const [how, check] of [['默认', (pg, sel, o) => checkImages(pg, sel, o)], ['夹具核实', imagesReady]]) {
    for (const [route, reason] of [['404', '缺失'], ['broken', '解码失败']]) {
      const src = `${x.base}/${route}/${SECRET}/a.png?sig=${SECRET}`;
      await put(`<img class="ico" src="${src}">`);
      const err = await rejects(check(p, `img[src="${src}"]`, { timeout: 5_000 }), [reason, '选择器 img[src="']);
      assert.equal(err.reason, reason, err.message);
      clean(`${how} ${route}`, err);
    }
    const slowSrc = `${x.base}/never/${SECRET}/a.png?sig=${SECRET}`;
    await put(`<img class="ico" src="${slowSrc}">`);
    clean(`${how} 超时`, await rejects(check(p, `img[src='${slowSrc}']`, { timeout: 800 }), ['超时']));
    clean(`${how} 没匹配`, await rejects(check(p, `img[src="${x.base}/ok/${SECRET}/a.png?sig=${SECRET}"]`, { timeout: 300 }), ['没有匹配到任何节点']));
    // 选择器写错（认不得的伪类）：Chrome 抛的 SyntaxError 消息里原样带着选择器，原来直接透出去
    const bad = await check(p, `img[src="${x.base}/ok/${SECRET}/a.png?sig=${SECRET}"]:paios-bogus`, { timeout: 2_000 }).then(() => null, e => e);
    assert.ok(bad && !(bad instanceof ready.ImageNotReady), `${how}：选择器写错应该抛页面那头的错：${bad?.message}`);
    assert.ok(bad.message.includes('就绪检查出错'), bad.message);
    clean(`${how} 选择器写错`, bad);
  }
});

// 第十二次审查：CSS 十六进制转义后面可以跟一个空白（如 CSS.escape 给数字开头的值生成的 \34 04），它属于转义、不是值的结束。
// 原来扫无引号属性值时遇到这个空白就当值结束，空白后面的签名原样写进报错。现在按完整的 CSS 属性值脱敏，解析不确定的从那个属性起整段隐去
test('选择器脱敏（纯函数）：转义后的空白属于转义，无引号的值整段隐去；解析不确定的从那个属性起整段隐去', () => {
  const { safeSelector } = ready;
  const SECRET = 'SELSIG-5d7b2e91';
  const gone = (raw, why) => { const shown = safeSelector(raw); assert.ok(!shown.includes(SECRET) && !shown.includes('5d7b2e91'), `${why}：${raw} → ${shown}`); return shown; };
  // CSS.escape('404/<签名>.png?sig=<签名>') 的写法：数字开头转成 \34 加一个空格
  assert.equal(gone(`img[src=\\34 04\\/${SECRET}\\.png\\?sig\\=${SECRET}]`, 'CSS.escape 的写法'), 'img[src=…（已隐去）]');
  assert.equal(gone(`img[src=\\34 04\\/${SECRET} i]`, '带大小写标记'), 'img[src=…（已隐去） i]');
  for (const ws of ['\t', '\n', '\r\n', '\f']) gone(`img[src=\\34${ws}04\\/${SECRET}]`, `转义后跟 ${JSON.stringify(ws)}`);
  gone(`img[src=\\000034 ${SECRET}]`, '六位转义后跟空格');
  gone(`img[src=\\34 04\\/${SECRET}]:not([alt=\\31 ${SECRET}])`, '两个属性');
  // 解析不确定：值后面还有不认得的东西、引号没配对、方括号没闭合、方括号里又开方括号、末尾单个反斜杠
  for (const raw of [`img[src=a ${SECRET}]`, `img[src=a"${SECRET}"]`, `img[src=${SECRET}`, `img[src=\\34 ${SECRET}`, `img[src="a" ${SECRET}]`,
    `img[src=[${SECRET}]]`, `img[src=a\\`, `img[src="a\n${SECRET}"]`, `img[src= \\34 04 ${SECRET} ]`]) {
    const shown = gone(raw, '解析不确定');
    assert.ok(shown.startsWith('img'), `属性之前的结构照写：${shown}`);
    assert.ok(shown.endsWith('…（其余已隐去）'), `从那个属性起整段隐去：${raw} → ${shown}`);
  }
  // 注释里能放任意文字：属性内外都不原样写
  assert.equal(gone(`img/*${SECRET}*/.ico`, '注释'), 'img/*…*/.ico');
  gone(`img[src=a/*${SECRET}*/]`, '值里的注释');
  assert.equal(gone(`img[src=/*x*/"${SECRET}"]`, '值前的注释'), 'img[src=/*…*/"…（已隐去）"]');
  assert.ok(gone(`img/*${SECRET}`, '注释没收尾').endsWith('…（其余已隐去）'));
  // 属性之外的转义照写，不影响后面的结构
  assert.equal(safeSelector('#\\31 23 img.ico'), '#\\31 23 img.ico');
  assert.equal(safeSelector('img[src="https://cdn.example.test/a.png"] , img[alt=x]'), 'img[src="https://cdn.example.test/…（路径已隐去）"] , img[alt=…（已隐去）]');
});

// 第十三次审查：注释里的 ] 不是属性结尾。原来扫无引号的值时把注释里的 ] 当属性结尾，注释后半段原样写进报错消息、selector 字段和报错对象。
// 现在注释出现在值前、值后、大小写标记前后都按注释读，换成占位；注释没收尾、注释隔开两段值的从那个属性起整段隐去
test('选择器脱敏（纯函数）：注释里的 ] 不当属性结尾，值前值后、大小写标记前后的注释都换成占位', () => {
  const { safeSelector } = ready;
  const SECRET = 'SELSIG-7e2b40c3';
  const gone = (raw, why) => { const shown = safeSelector(raw); assert.ok(!shown.includes(SECRET) && !shown.includes('7e2b40c3') && !shown.includes('测试标记'), `${why}：${raw} → ${shown}`); return shown; };
  assert.equal(gone('img[src=a/*]测试标记*/]', '审查给的写法'), 'img[src=…（已隐去）/*…*/]');
  assert.equal(gone(`img[src=a/*]${SECRET}*/]`, '值后注释带 ]'), 'img[src=…（已隐去）/*…*/]');
  assert.equal(gone(`img[src=/*]${SECRET}*/a]`, '值前注释带 ]'), 'img[src=/*…*/…（已隐去）]');
  assert.equal(gone(`img[src=a /*]${SECRET}*/ i /*]${SECRET}*/]`, '大小写标记前后的注释'), 'img[src=…（已隐去） /*…*/ i /*…*/]');
  assert.equal(gone(`img[src=a/*]${SECRET}*/s]`, '注释直接接大小写标记'), 'img[src=…（已隐去）/*…*/s]');
  assert.equal(gone(`img[src="https://cdn.example.test/a.png"/*]${SECRET}*/]`, '引号值后的注释'), 'img[src="https://cdn.example.test/…（路径已隐去）"/*…*/]');
  assert.equal(gone(`img/*]${SECRET}*/[alt=x]`, '属性前的注释带 ]'), 'img/*…*/[alt=…（已隐去）]');
  assert.equal(gone(`img[src/*]${SECRET}*/=a]`, '属性名后的注释带 ]'), 'img[src/*…*/=…（已隐去）]');
  // 读不准：注释没收尾、注释隔开两段值、注释后不是大小写标记
  for (const raw of [`img[src=a/*]${SECRET}`, `img[src=a/*]x*/${SECRET}]`, `img[src=/*]${SECRET}`, `img[src=a i/*]${SECRET}`, `img[src=a/*x*/ is ${SECRET}]`]) {
    const shown = gone(raw, '读不准');
    assert.ok(shown.endsWith('…（其余已隐去）'), `从那个属性起整段隐去：${raw} → ${shown}`);
  }
});

test('选择器里的注释带 ] 和签名在真实 Chrome 里：缺失、解码失败、没匹配、选择器写错，报错消息、selector 字段和报错对象都不带注释内容', LIMIT, async t => {
  const { p, put } = await setup(t);
  const SECRET = 'SELSIG-b85d1f46';
  const clean = (how, err) => {
    assert.ok(err instanceof Error, `${how}：应该报错`);
    for (const [what, text] of [['报错消息', err.message], ['selector 字段', err.selector], ['报错对象', JSON.stringify(err)],
      ['完整打印', util.inspect(err, { depth: 5 })], ['stack', err.stack]]) {
      assert.ok(!String(text).includes(SECRET) && !String(text).includes('测试标记'), `${how}：${what}里留了注释内容：${text}`);
    }
  };
  for (const [route, reason] of [['404', '缺失'], ['broken', '解码失败']]) {
    const rel = `${route}/a.png`;
    await put(`<img class="ico" src="${rel}">`);
    const esc = await p.run(`CSS.escape(${JSON.stringify(rel)})`);
    // 值前、值后、大小写标记后、属性之外各放一段带 ] 的注释；Chrome 照样选中这张图
    const sels = [`img[src=${esc}/*]测试标记 ${SECRET}*/]`, `img[src=/*]${SECRET}*/${esc}]`, `img[src=${esc} /*]${SECRET}*/ i/*]${SECRET}*/]`, `img/*]${SECRET}*/[src=${esc}]`];
    for (const sel of sels) {
      assert.equal(await p.run(`document.querySelectorAll(${JSON.stringify(sel)}).length`), 1, `Chrome 应该选中这张图：${sel}`);
      for (const [how, check] of [['默认', (pg, s, o) => checkImages(pg, s, o)], ['夹具核实', imagesReady]]) {
        const err = await rejects(check(p, sel, { timeout: 5_000 }), [reason, '/*…*/']);
        assert.equal(err.reason, reason, err.message);
        assert.ok(!err.selector.includes('其余已隐去'), `能读准的不该整段隐去：${err.selector}`);
        clean(`${how} ${route} ${sel.slice(0, 12)}`, err);
        const bad = await check(p, `${sel}:paios-bogus`, { timeout: 2_000 }).then(() => null, e => e);
        assert.ok(bad && !(bad instanceof ready.ImageNotReady), `${how}：选择器写错应该抛页面那头的错：${bad?.message}`);
        assert.ok(bad.message.includes('就绪检查出错'), bad.message);
        clean(`${how} 选择器写错`, bad);
      }
    }
  }
  for (const [how, check] of [['默认', (pg, s, o) => checkImages(pg, s, o)], ['夹具核实', imagesReady]]) {
    clean(`${how} 没匹配`, await rejects(check(p, `img[src=nothing/*]测试标记 ${SECRET}*/]`, { timeout: 300 }), ['没有匹配到任何节点']));
  }
});

test('按 CSS.escape 生成的选择器选数字开头的带签名相对地址在真实 Chrome 里：404 和选择器写错，报错消息、selector 字段和报错对象都不带签名', LIMIT, async t => {
  const { p, put } = await setup(t);
  const SECRET = 'SELSIG-c41a9e70';
  // 页面在 <夹具>/page，相对地址 404/… 落到夹具的 404 路由；选择器用 Chrome 自己的 CSS.escape 生成
  const rel = `404/${SECRET}/a.png?sig=${SECRET}`;
  await put(`<img class="ico" src="${rel}">`);
  const sel = await p.run(`'img[src=' + CSS.escape(${JSON.stringify(rel)}) + ']'`);
  assert.ok(sel.startsWith('img[src=\\34 04'), `CSS.escape 应给数字开头的值生成带空格的十六进制转义：${sel}`);
  assert.equal(await p.run(`document.querySelectorAll(${JSON.stringify(sel)}).length`), 1, '选择器在 Chrome 里应该选中这张图');
  const clean = (how, err) => {
    assert.ok(err instanceof Error, `${how}：应该报错`);
    for (const [what, text] of [['报错消息', err.message], ['selector 字段', err.selector], ['报错对象', JSON.stringify(err)],
      ['完整打印', util.inspect(err, { depth: 5 })], ['stack', err.stack]]) assert.ok(!String(text).includes(SECRET), `${how}：${what}里留了签名：${text}`);
  };
  for (const [how, check] of [['默认', (pg, s, o) => checkImages(pg, s, o)], ['夹具核实', imagesReady]]) {
    const err = await rejects(check(p, sel, { timeout: 5_000 }), ['缺失', 'HTTP 404', '选择器 img[src=…（已隐去）]']);
    assert.equal(err.reason, '缺失', err.message);
    assert.equal(err.selector, 'img[src=…（已隐去）]');
    clean(`${how} 404`, err);
    const bad = await check(p, `${sel}:paios-bogus`, { timeout: 2_000 }).then(() => null, e => e);
    assert.ok(bad && !(bad instanceof ready.ImageNotReady), `${how}：选择器写错应该抛页面那头的错：${bad?.message}`);
    assert.ok(bad.message.includes('就绪检查出错'), bad.message);
    clean(`${how} 选择器写错`, bad);
  }
});
