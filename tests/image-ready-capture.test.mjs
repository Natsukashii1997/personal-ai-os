// 图片就绪检查的可选截帧（tests/helpers/image-ready.mjs 的 capture 选项）独立测试：真实 Chrome + 本机 HTTP 夹具，不连外网。
// 背景（#110）：就绪之后到拿到截图之间，图片可能被同址新节点替换、换成 404、或同一节点重新加载。
// 只有截图前后页面上仍是那批已核验的节点、同一次加载，这一帧才算数；变了只丢这一帧，在原截止时间内对当前节点重新核验再截。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import util from 'node:util';
import zlib from 'node:zlib';
import { CHROME, openPage } from './helpers/chrome.mjs';
import { imagesReady as checkImages, ImageNotReady } from './helpers/image-ready.mjs';
import { readPng } from './helpers/png.mjs';

const skip = CHROME || process.env.CI ? false : '本机没有 Chrome';
const LIMIT = { skip, timeout: 30_000 };
const sleep = ms => new Promise(r => setTimeout(r, ms));
// 夹具路由是测试自己起的、不含签名，核实后写出路径；「未知地址」那条不传，看默认隐去
const fixturePath = href => /^http:\/\/127\.0\.0\.1:\d+\/(ok|hold|404)\/[\w.-]+$/.test(href);
const imagesReady = (page, selector, opts = {}) => checkImages(page, selector, { showPath: fixturePath, ...opts });

const crc = buf => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
const chunk = (kind, body) => { const len = Buffer.alloc(4), sum = Buffer.alloc(4), head = Buffer.from(kind, 'latin1'); len.writeUInt32BE(body.length); sum.writeUInt32BE(crc(Buffer.concat([head, body]))); return Buffer.concat([len, head, body, sum]); };
function png(width, height, [r, g, b]) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [r, g, b]).flat())]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(height).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}
const RED = png(40, 30, [220, 30, 30]);

// 本机夹具：/ok/<名字> 马上给红图；/404/<名字> 给 404；/hold/<名字> 每次来取都挂起，release(名字) 放行最近那次（给红图），
// count(名字) 是 /hold/<名字> 收到过几次请求。图片允许任意来源跨域，带 crossorigin 的 img 也能加载。
// Chrome 实测（2026-12-14，本机 chrome-headless-shell）：同一文档里已加载完的地址，响应带 no-store 也照样复用——
// 同址插入新节点、同一节点把 src 设成同一个值，都不再发请求、立刻 complete；换了加载方式（加 crossorigin）才重新取图。
// 所以「新节点要重新等加载」「同一节点同址重载」都用加 crossorigin 演
async function fixture(t) {
  const held = new Map(), counts = new Map(), open = new Set();
  const server = http.createServer((req, res) => {
    open.add(res);
    res.on('close', () => open.delete(res));
    const [, kind, name] = new URL(req.url, 'http://x').pathname.split('/');
    const image = () => { res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store', 'access-control-allow-origin': '*' }); res.end(RED); };
    if (kind === 'page') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end('<!doctype html><body style="margin:0;background:#fff"><div id="box"></div></body>'); }
    else if (kind === 'ok') image();
    else if (kind === '404') { res.writeHead(404, { 'content-type': 'text/plain', 'cache-control': 'no-store' }); res.end('not found'); }
    else if (kind === 'hold') { counts.set(name, (counts.get(name) ?? 0) + 1); held.set(name, image); }
    else { res.writeHead(500); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(async () => { for (const res of open) res.destroy(); const closed = new Promise(r => server.close(r)); server.closeAllConnections(); await closed; });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    count: name => counts.get(name) ?? 0,
    release: name => { const send = held.get(name); assert.ok(send, `夹具没收到 /hold/${name} 的请求`); held.delete(name); send(); },
  };
}

async function setup(t) {
  const f = await fixture(t), p = await openPage(t, { width: 400, height: 300 });
  await p.go(`${f.base}/page`, `!!document.querySelector('#box')`);
  const put = html => p.run(`document.querySelector('#box').innerHTML = ${JSON.stringify(html)}`);
  return { f, p, put };
}
const until = async (cond, what, ms = 5_000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (await cond()) return; assert.fail(`${ms} 毫秒内没等到：${what}`); };
const state = promise => { const s = { done: false, error: null, value: null }; promise.then(v => { s.done = true; s.value = v; }, e => { s.done = true; s.error = e; }); return s; };
const failOf = promise => promise.then(() => assert.fail('应该报错，却放行了'), e => e);
// 截图里 (x, y) 那一点是不是红图的颜色
const redAt = (shot, x, y) => { const { width, px } = readPng(shot), k = (y * width + x) * 4; return Math.abs(px[k] - 220) < 8 && Math.abs(px[k + 1] - 30) < 8 && Math.abs(px[k + 2] - 30) < 8; };
// 截帧时记下：第几次截、当时页面上那张图的标记和加载状态、真截图
const recorder = (p, during = async () => {}) => {
  const calls = [];
  const capture = async () => {
    const n = calls.length + 1;
    const at = await p.run(`[...document.querySelectorAll('.ico')].map(e => [e.dataset.v, e.complete, e.naturalWidth])`);
    const shot = await p.shot();
    calls.push({ n, at });
    await during(n);
    return { n, at, shot };
  };
  return { calls, capture };
};

test('不传截帧选项：返回值和改前一样是数组；传了返回 { images, frame }，images 与不截帧时相同', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  await put(`<img class="ico" src="${f.base}/ok/a" style="display:block;width:40px;height:30px"><img class="ico" src="${f.base}/ok/b">`);
  const plain = await imagesReady(p, '.ico', { timeout: 5_000 });
  assert.ok(Array.isArray(plain));
  assert.deepEqual(plain, [{ src: `${f.base}/ok/a`, width: 40, height: 30 }, { src: `${f.base}/ok/b`, width: 40, height: 30 }]);
  const { calls, capture } = recorder(p);
  const got = await imagesReady(p, '.ico', { timeout: 5_000, capture });
  assert.deepEqual(Object.keys(got).sort(), ['frame', 'images']);
  assert.deepEqual(got.images, plain);
  assert.equal(calls.length, 1, '页面没变，只该截一次');
  assert.equal(got.frame.n, 1);
  assert.ok(redAt(got.frame.shot, 20, 15), '截下的画面里应该已经画出图片');
});

test('截图期间同址换成新节点（Chrome 复用已加载的图，新节点立刻完成）：丢弃旧帧，核验新节点后再截，只采用新帧', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  const img = v => `<img class="ico" data-v="${v}" src="${f.base}/ok/s" style="display:block;width:40px;height:30px">`;
  await put(img('old'));
  const { calls, capture } = recorder(p, async n => { if (n === 1) await put(img('new')); });
  const { frame, images } = await imagesReady(p, '.ico', { timeout: 5_000, capture });
  assert.equal(calls.length, 2, '第 1 帧截的是旧节点，应该丢掉重截');
  assert.deepEqual(calls[0].at, [['old', true, 40]]);
  assert.equal(frame.n, 2, '应该采用第 2 帧');
  assert.deepEqual(frame.at, [['new', true, 40]], '第 2 帧截图时页面上应是已就绪的新节点');
  assert.ok(redAt(frame.shot, 20, 15), '第 2 帧里应该画出了新节点的图');
  assert.deepEqual(images, [{ src: `${f.base}/ok/s`, width: 40, height: 30 }]);
});

test('截图期间同址换成要重新取图的新节点（加 crossorigin）：新节点加载完之前不截，加载完才截，只采用新帧', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  const img = (v, cors) => `<img class="ico" data-v="${v}"${cors ? ' crossorigin="anonymous"' : ''} src="${f.base}/hold/s" style="display:block;width:40px;height:30px">`;
  await put(img('old', false));
  await until(() => f.count('s') === 1, '旧节点的请求');
  f.release('s');
  const { calls, capture } = recorder(p, async n => { if (n === 1) { await put(img('new', true)); await until(() => f.count('s') === 2, '新节点的请求'); } });
  const waiting = state(imagesReady(p, '.ico', { timeout: 15_000, capture }));
  await until(() => calls.length === 1, '第 1 次截图');
  await sleep(800);
  assert.equal(waiting.done, false, `新节点还在加载就落定了：${waiting.error?.message ?? '放行了'}`);
  assert.equal(calls.length, 1, '新节点还在加载时不该再截');
  f.release('s');
  await until(() => waiting.done, '就绪检查落定', 10_000);
  assert.equal(waiting.error, null, waiting.error?.message);
  const { frame, images } = waiting.value;
  assert.equal(calls.length, 2);
  assert.equal(frame.n, 2, '应该采用第 2 帧，第 1 帧截的是旧节点');
  assert.deepEqual(frame.at, [['new', true, 40]], '第 2 帧截图时页面上应是已就绪的新节点');
  assert.deepEqual(calls[0].at, [['old', true, 40]]);
  assert.ok(redAt(frame.shot, 20, 15), '第 2 帧里应该画出了新节点的图');
  assert.deepEqual(images, [{ src: `${f.base}/hold/s`, width: 40, height: 30 }]);
});

for (const how of ['换成新节点', '同一节点改地址']) {
  test(`截图期间第 2 张${how}成 404：拒绝旧帧，报「缺失」并指向新图（固定选择器、序号、脱敏地址）`, LIMIT, async t => {
    const { f, p, put } = await setup(t);
    await put(`<img class="ico" src="${f.base}/ok/a"><img class="ico" src="${f.base}/ok/b">`);
    const bad = `${f.base}/404/gone.png?sig=SECRET-Q`;
    const { calls, capture } = recorder(p, async n => {
      if (n !== 1) return;
      if (how === '换成新节点') await p.run(`document.querySelectorAll('.ico')[1].replaceWith(Object.assign(document.createElement('img'), { className: 'ico', src: ${JSON.stringify(bad)} }))`);
      else await p.run(`document.querySelectorAll('.ico')[1].src = ${JSON.stringify(bad)}`);
    });
    const t0 = Date.now();
    const err = await failOf(imagesReady(p, '.ico', { timeout: 8_000, capture }));
    assert.ok(err instanceof ImageNotReady, err.message);
    assert.equal(err.reason, '缺失');
    assert.equal(err.selector, '.ico');
    assert.equal(err.index, 1);
    assert.equal(err.src, `${f.base}/404/gone.png?…（查询串已隐去）`);
    for (const part of ['缺失', '.ico', '第 2 张', `${f.base}/404/gone.png?…（查询串已隐去）`, 'HTTP 404']) assert.ok(err.message.includes(part), `报错里应该有「${part}」：${err.message}`);
    assert.ok(!util.inspect(err).includes('SECRET-Q'), '报错对象里不该有查询串原文');
    assert.equal(calls.length, 1, '新图 404，不该再截');
    assert.ok(Date.now() - t0 < 5_000, `404 应该很快报出，实际用了 ${Date.now() - t0} 毫秒`);
  });
}

test('截图期间同一节点同址重新加载（加 crossorigin）、截止前没完成：不能通过，按原截止时间报「超时」', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  await put(`<img class="ico" src="${f.base}/hold/r" style="display:block;width:40px;height:30px">`);
  await until(() => f.count('r') === 1, '第一次请求');
  f.release('r');
  const { calls, capture } = recorder(p, async n => {
    if (n !== 1) return;
    await p.run(`document.querySelector('.ico').crossOrigin = 'anonymous'`);
    await until(() => f.count('r') === 2, '同址重新加载的请求');
  });
  const t0 = Date.now();
  const err = await failOf(imagesReady(p, '.ico', { timeout: 2_000, capture }));
  const took = Date.now() - t0;
  assert.ok(err instanceof ImageNotReady, err.message);
  assert.equal(err.reason, '超时');
  for (const part of ['超时', '2000 毫秒', '.ico', '第 1 张', `${f.base}/hold/r`, '截图期间']) assert.ok(err.message.includes(part), `报错里应该有「${part}」：${err.message}`);
  assert.equal(calls.length, 1, '重新加载没完成，不该再截');
  assert.ok(took >= 2_000 && took < 2_800, `应该在约 2 秒时报出，实际用了 ${took} 毫秒`);
});

test('截图函数抛错：原错误对象直接上报，页面同时变了也不重试吞掉', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  await put(`<img class="ico" src="${f.base}/ok/a">`);
  const boom = new Error('截图通道断了');
  let calls = 0;
  const capture = async () => { calls += 1; await put(`<img class="ico" src="${f.base}/ok/a">`); throw boom; };
  const t0 = Date.now();
  const err = await failOf(imagesReady(p, '.ico', { timeout: 5_000, capture }));
  assert.equal(err, boom, `应该原样上报截图函数的错误，实际是：${err?.message}`);
  assert.equal(calls, 1);
  assert.ok(Date.now() - t0 < 2_000, `截图出错应该马上报，实际用了 ${Date.now() - t0} 毫秒`);
});

test('截图函数不回应：按原截止时间报「超时」', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  await put(`<img class="ico" src="${f.base}/ok/a">`);
  let calls = 0;
  const t0 = Date.now();
  const err = await failOf(imagesReady(p, '.ico', { timeout: 1_500, capture: () => { calls += 1; return new Promise(() => {}); } }));
  const took = Date.now() - t0;
  assert.ok(err instanceof ImageNotReady, err.message);
  assert.equal(err.reason, '超时');
  for (const part of ['超时', '1500 毫秒', '截图', '.ico']) assert.ok(err.message.includes(part), `报错里应该有「${part}」：${err.message}`);
  assert.equal(calls, 1);
  assert.ok(took >= 1_500 && took < 2_100, `应该在约 1.5 秒时报出，实际用了 ${took} 毫秒`);
});

test('丢过一帧后第 2 次截图不回应：截止时间从开始算，不因重截延长', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  await put(`<img class="ico" src="${f.base}/ok/a">`);
  let calls = 0;
  const capture = async () => {
    calls += 1;
    if (calls === 1) { await sleep(1_000); await put(`<img class="ico" src="${f.base}/ok/a">`); return 'old'; }
    return new Promise(() => {});
  };
  const t0 = Date.now();
  const err = await failOf(imagesReady(p, '.ico', { timeout: 2_000, capture }));
  const took = Date.now() - t0;
  assert.ok(err instanceof ImageNotReady, err.message);
  assert.equal(err.reason, '超时');
  // 截图途中到点也要写明此前丢帧的原因，和别处到点一样（#155：原来只写「截图函数没有回应」，
  // 「每次截图都碰上节点被换」那条在截止时间碰巧落在截图途中时因此偶发失败）
  for (const part of ['超时', '2000 毫秒', '截图函数没有回应', '截图期间', '.ico', '第 1 张', `${f.base}/ok/a`, '那一帧已丢弃']) assert.ok(err.message.includes(part), `报错里应该有「${part}」：${err.message}`);
  assert.equal(err.index, 0);
  assert.equal(err.src, `${f.base}/ok/a`);
  assert.equal(calls, 2, '第 1 帧应被丢弃、第 2 次截图才挂住');
  assert.ok(took >= 2_000 && took < 2_600, `应该在开始后约 2 秒报出，实际用了 ${took} 毫秒`);
});

test('每次截图都碰上节点被换：不沿用任何一帧，到原截止时间报「超时」并写明截图期间被换', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  await put(`<img class="ico" src="${f.base}/ok/a">`);
  let calls = 0;
  const capture = async () => { calls += 1; await put(`<img class="ico" src="${f.base}/ok/a">`); return calls; };
  const t0 = Date.now();
  const err = await failOf(imagesReady(p, '.ico', { timeout: 1_500, capture }));
  const took = Date.now() - t0;
  assert.ok(err instanceof ImageNotReady, err.message);
  assert.equal(err.reason, '超时');
  for (const part of ['超时', '1500 毫秒', '截图期间', '.ico', '第 1 张', `${f.base}/ok/a`]) assert.ok(err.message.includes(part), `报错里应该有「${part}」：${err.message}`);
  assert.ok(calls >= 2, `应该丢过帧、重截过，实际截了 ${calls} 次`);
  assert.ok(took >= 1_500 && took < 2_100, `应该在约 1.5 秒时报出，实际用了 ${took} 毫秒`);
});

test('截图期间节点移出又插回（同一节点、地址没变）：这一帧也作废，重新核验后再截', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  await put(`<img class="ico" data-v="x" src="${f.base}/ok/a">`);
  const { calls, capture } = recorder(p, async n => {
    if (n === 1) await p.run(`(() => { const e = document.querySelector('.ico'), box = document.querySelector('#box'); e.remove(); box.append(e); })()`);
  });
  const got = await imagesReady(p, '.ico', { timeout: 5_000, capture });
  assert.equal(calls.length, 2, '节点移出过，第 1 帧可能没画出它，应该重截');
  assert.equal(got.frame.n, 2);
});

test('未知地址：截图期间换成带签名路径的 404 图，报错消息、src 字段和报错对象都不带路径和查询串', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  await put(`<img class="ico" src="${f.base}/ok/a">`);
  const bad = `${f.base}/404/SIG-PATH-77.png?token=SIG-QUERY-88`;
  const capture = async () => { await p.run(`document.querySelector('.ico').src = ${JSON.stringify(bad)}`); return 1; };
  // 不传 showPath：默认不写路径
  const err = await failOf(checkImages(p, '.ico', { timeout: 5_000, capture }));
  assert.equal(err.reason, '缺失');
  assert.equal(err.src, `${f.base}/…（路径已隐去）?…（查询串已隐去）`);
  for (const secret of ['SIG-PATH-77', 'SIG-QUERY-88']) {
    assert.ok(!err.message.includes(secret), `报错消息不该有 ${secret}：${err.message}`);
    assert.ok(!util.inspect(err).includes(secret), `报错对象不该有 ${secret}`);
  }
  // 截图期间被换、截止前没拿到有效帧的超时报错，同样不写未知路径
  const hidden = `${f.base}/ok/SIG-PATH-99`;
  await put(`<img class="ico" src="${hidden}">`);
  const again = async () => { await put(`<img class="ico" src="${hidden}">`); return 1; };
  const late = await failOf(checkImages(p, '.ico', { timeout: 1_000, capture: again }));
  assert.equal(late.reason, '超时');
  assert.ok(late.message.includes('截图期间'), late.message);
  assert.ok(!util.inspect(late).includes('SIG-PATH-99') && !late.message.includes('SIG-PATH-99'), `超时报错不该有未知路径：${late.message}`);
});

// 把页面调用包一层，按调用内容加延时，演「页面结果在截止时间之后才送回」（真实 Chrome 里页面那头早就算完了）
const delayed = (p, wait) => ({ run: async expr => { const r = await p.run(expr); await sleep(wait(expr)); return r; }, imageRequests: (...a) => p.imageRequests(...a) });
const isRestamp = expr => expr.includes('srcs:');

test('就绪核验的结果在截止时间之后才送回：不再截图，按原截止时间报「超时」（#111 审查）', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  await put(`<img class="ico" src="${f.base}/ok/a">`);
  await imagesReady(p, '.ico', { timeout: 5_000 });
  let calls = 0;
  const t0 = Date.now();
  const err = await failOf(imagesReady(delayed(p, () => 150), '.ico', { timeout: 100, capture: () => { calls += 1; return 'late'; } }));
  const took = Date.now() - t0;
  assert.ok(err instanceof ImageNotReady, err.message);
  assert.equal(err.reason, '超时');
  for (const part of ['超时', '100 毫秒', '没有截图', '.ico']) assert.ok(err.message.includes(part), `报错里应该有「${part}」：${err.message}`);
  assert.equal(calls, 0, '截止时间过了还去截图');
  assert.ok(took < 600, `应该在截止后很快报出，实际用了 ${took} 毫秒`);
});

test('截完的核对在截止时间之后才有结论：那一帧不采用，报「超时」（#111 审查）', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  await put(`<img class="ico" src="${f.base}/ok/a">`);
  await imagesReady(p, '.ico', { timeout: 5_000 });
  let calls = 0;
  const t0 = Date.now();
  // 只拖慢截完之后的那次核对，让它在截止后约 100 毫秒、页面调用的余量之内送回
  const page = delayed(p, expr => isRestamp(expr) ? Math.max(0, t0 + 900 - Date.now()) : 0);
  const err = await failOf(imagesReady(page, '.ico', { timeout: 800, capture: () => { calls += 1; return 'frame'; } }));
  const took = Date.now() - t0;
  assert.ok(err instanceof ImageNotReady, err.message);
  assert.equal(err.reason, '超时');
  for (const part of ['超时', '800 毫秒', '没有采用', '.ico']) assert.ok(err.message.includes(part), `报错里应该有「${part}」：${err.message}`);
  assert.equal(calls, 1);
  assert.ok(took >= 800 && took < 1_400, `应该在约 0.9 秒时报出，实际用了 ${took} 毫秒`);
});

test('等第 2 张解码期间第 1 张同址重新加载完：不沿用上一次加载的解码结果，重新解码后才截（#111 审查）', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  await put(`<img class="ico" src="${f.base}/ok/a"><img class="ico" src="${f.base}/ok/b">`);
  await until(() => p.run(`[...document.querySelectorAll('.ico')].every(e => e.complete && e.naturalWidth > 0)`), '两张图加载完');
  // 第 1 张：每次 decode() 记下当时它收到过几次 load；第 2 张：第一次 decode() 挂住，等测试放行
  await p.run(`(() => {
    const [a, b] = document.querySelectorAll('.ico'), dec = HTMLImageElement.prototype.decode;
    window.__loads = 0; window.__decodes = [];
    a.addEventListener('load', () => { window.__loads += 1; });
    a.decode = function () { window.__decodes.push(window.__loads); return dec.call(this); };
    let held = false;
    b.decode = function () { if (held) return dec.call(this); held = true; return new Promise(r => { window.__release = () => r(); }); };
  })()`);
  const calls = [];
  const capture = async () => { calls.push(await p.run(`window.__decodes.slice()`)); return calls.length; };
  const waiting = state(imagesReady(p, '.ico', { timeout: 8_000, capture }));
  await until(() => p.run(`typeof window.__release === 'function'`), '第 2 张开始解码');
  assert.deepEqual(await p.run(`window.__decodes.slice()`), [0], '第 1 张应该已按第一次加载解码过');
  await p.run(`(() => { const a = document.querySelector('.ico'); a.src = a.src; })()`);
  await until(() => p.run(`window.__loads === 1 && document.querySelector('.ico').complete`), '第 1 张同址重新加载完');
  await p.run(`window.__release()`);
  await until(() => waiting.done, '就绪检查落定', 8_000);
  assert.equal(waiting.error, null, waiting.error?.message);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], [0, 1], '截图前应该按重新加载后的那次重新解码第 1 张，不能沿用上一次加载的解码结果');
  assert.equal(waiting.value.frame, 1);
});

// 截图时临时加进一张匹配的图、截完又移走：截图前后两次查到的节点一样，只有截图窗口里的观察看得到（#111 第二次审查）
const flash = (p, cls, src) => p.run(`(() => { const e = Object.assign(document.createElement('img'), { className: ${JSON.stringify(cls)}, src: ${JSON.stringify(src)} });
  e.dataset.v = 'tmp'; e.style.cssText = 'display:block;width:40px;height:30px'; document.querySelector('#box').append(e); })()`);
const unflash = p => p.run(`document.querySelector('[data-v="tmp"]').remove()`);

test('截图时临时加进一张匹配的未核验图、截完又移走：前后查到的节点相同，这一帧也丢弃，重截后才采用（#111 第二次审查）', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  await put(`<img class="ico" data-v="x" src="${f.base}/ok/a" style="display:block;width:40px;height:30px">`);
  const calls = [];
  const capture = async () => {
    const n = calls.length + 1;
    if (n === 1) await flash(p, 'ico', `${f.base}/hold/t`);
    const at = await p.run(`[...document.querySelectorAll('.ico')].map(e => e.dataset.v)`);
    const shot = await p.shot();
    if (n === 1) await unflash(p);
    calls.push({ n, at });
    return { n, at, shot };
  };
  const got = await imagesReady(p, '.ico', { timeout: 5_000, capture });
  assert.deepEqual(calls[0].at, ['x', 'tmp'], '第 1 帧截图时页面上应多出那张临时图');
  assert.equal(calls.length, 2, '第 1 帧里有没核验过的图，应该丢掉重截');
  assert.equal(got.frame.n, 2);
  assert.deepEqual(got.frame.at, ['x']);
  assert.deepEqual(got.images, [{ src: `${f.base}/ok/a`, width: 40, height: 30 }]);
});

test('截图时临时加进又移走的是不匹配选择器的图：这一帧照常采用，不因无关变化丢帧', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  await put(`<img class="ico" src="${f.base}/ok/a">`);
  let calls = 0;
  const capture = async () => { calls += 1; await flash(p, 'other', `${f.base}/hold/u`); await unflash(p); return calls; };
  const got = await imagesReady(p, '.ico', { timeout: 5_000, capture });
  assert.equal(calls, 1, '无关的图进出不该让这一帧作废');
  assert.equal(got.frame, 1);
});

test('丢帧后核验到截止时间之后才得出「缺失」：不采用这个迟到的结论，按原截止时间报「超时」（#111 第二次审查）', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  await put(`<img class="ico" src="${f.base}/ok/a"><img class="ico" src="${f.base}/ok/b">`);
  await imagesReady(p, '.ico', { timeout: 5_000 });
  let calls = 0, slow = false, t0 = 0;
  // 丢帧之后的核验（页面那头的就绪探针和取证核对）拖到截止后约 70 毫秒才送回；截完的那次核对不拖
  const page = delayed(p, expr => slow && !isRestamp(expr) ? Math.max(0, t0 + 870 - Date.now()) : 0);
  const capture = async () => {
    calls += 1;
    if (calls === 1) {
      await p.run(`document.querySelectorAll('.ico')[1].src = ${JSON.stringify(`${f.base}/404/late.png`)}`);
      // 等新图加载失败落定，丢帧后的那次核验才会走到「缺失」的取证，而不是「还在加载」
      await until(() => p.run(`(e => e.complete && !e.naturalWidth)(document.querySelectorAll('.ico')[1])`), '新图 404 落定');
      slow = true;
    }
    return calls;
  };
  t0 = Date.now();
  const err = await failOf(imagesReady(page, '.ico', { timeout: 800, capture }));
  const took = Date.now() - t0;
  assert.ok(err instanceof ImageNotReady, err.message);
  assert.equal(err.reason, '超时', `迟到的结论不该采用：${err.message}`);
  for (const part of ['超时', '800 毫秒', '截止时间之后', '没有采用', '.ico', '第 2 张', `${f.base}/404/late.png`]) assert.ok(err.message.includes(part), `报错里应该有「${part}」：${err.message}`);
  assert.equal(err.index, 1);
  assert.equal(calls, 1);
  assert.ok(took >= 800 && took < 1_500, `应该在约 0.9 秒时报出，实际用了 ${took} 毫秒`);
});

// 页面调用按内容分流：就绪探针拖到 probeAt 时刻才送回，取证核对（STILL_BROKEN）一律不回应，别的照常
const isProbe = expr => expr.includes('async (sel, budget, stamped)');
const isStill = expr => expr.includes('seen, peers) =>');
const lateProbe = (p, probeAt) => ({
  run: async expr => {
    if (isStill(expr)) return new Promise(() => {});
    const r = await p.run(expr);
    if (isProbe(expr)) await sleep(Math.max(0, probeAt() - Date.now()));
    return r;
  },
  imageRequests: (...a) => p.imageRequests(...a),
});

test('就绪探针在截止后才送回「加载失败」、之后的取证核对不回应：不再取证，到点直接报「超时」，不多等核对的余量（#111 第三次审查）', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  await put(`<img class="ico" src="${f.base}/404/gone.png">`);
  await until(() => p.run(`(e => e.complete && !e.naturalWidth)(document.querySelector('.ico'))`), '404 图加载失败落定');
  let calls = 0, t0 = 0;
  const page = lateProbe(p, () => t0 + 170);
  t0 = Date.now();
  const err = await failOf(imagesReady(page, '.ico', { timeout: 100, capture: () => { calls += 1; return 'frame'; } }));
  const took = Date.now() - t0;
  assert.ok(err instanceof ImageNotReady, err.message);
  assert.equal(err.reason, '超时');
  for (const part of ['超时', '100 毫秒', '截止时间之后', '没有采用', '.ico', '第 1 张', `${f.base}/404/gone.png`]) assert.ok(err.message.includes(part), `报错里应该有「${part}」：${err.message}`);
  assert.equal(err.index, 0);
  assert.equal(calls, 0, '没就绪不该截图');
  // 探针约 170 毫秒送回；改前还要再等取证核对的 200 毫秒余量（约 390 毫秒才报）
  assert.ok(took >= 160 && took < 320, `探针送回后应该马上报出，实际用了 ${took} 毫秒`);
});

test('丢帧后就绪探针在截止后才送回「加载失败」、取证核对不回应：到点直接报「超时」并带上丢帧原因（#111 第三次审查）', LIMIT, async t => {
  const { f, p, put } = await setup(t);
  await put(`<img class="ico" src="${f.base}/ok/a"><img class="ico" src="${f.base}/ok/b">`);
  await imagesReady(p, '.ico', { timeout: 5_000 });
  let calls = 0, slow = false, t0 = 0;
  const page = lateProbe(p, () => slow ? t0 + 870 : 0);
  const capture = async () => {
    calls += 1;
    if (calls === 1) {
      await p.run(`document.querySelectorAll('.ico')[1].src = ${JSON.stringify(`${f.base}/404/late2.png`)}`);
      await until(() => p.run(`(e => e.complete && !e.naturalWidth)(document.querySelectorAll('.ico')[1])`), '新图 404 落定');
      slow = true;
    }
    return calls;
  };
  t0 = Date.now();
  const err = await failOf(imagesReady(page, '.ico', { timeout: 800, capture }));
  const took = Date.now() - t0;
  assert.ok(err instanceof ImageNotReady, err.message);
  assert.equal(err.reason, '超时');
  for (const part of ['超时', '800 毫秒', '截止时间之后', '没有采用', '第 2 张', `${f.base}/404/late2.png`, '那一帧已丢弃']) assert.ok(err.message.includes(part), `报错里应该有「${part}」：${err.message}`);
  assert.equal(err.index, 1);
  assert.equal(calls, 1);
  assert.ok(took >= 860 && took < 1_020, `探针送回后应该马上报出，实际用了 ${took} 毫秒`);
});

test('capture 不是函数：直接报参数错', async () => {
  await assert.rejects(checkImages({ run: () => {}, imageRequests: () => {} }, '.ico', { capture: 'shot' }), TypeError);
});
