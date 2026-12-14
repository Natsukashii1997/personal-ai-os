// 图片就绪检查：截图前等页面上某个选择器选中的每张 img 真的加载完、解码完、有固有尺寸。
// 只看「连拍两张一样」不够：图片响应还没回来时，画面本身就是稳定的（#107 首次三张图缺图标就是这样截下来的）。
//
// 用法：await imagesReady(page, '#wfViz img', { timeout: 10_000 })
//   page 是 tests/helpers/chrome.mjs 的 openPage 返回的对象（用它的 run 和 imageRequests）。
//   全部就绪时返回 [{ src, width, height }]；否则在 timeout 内抛错，错误的 reason 是「缺失」「解码失败」「超时」之一，
//   消息里写明选择器、第几张、src 和原因，超时还写等了多少毫秒。
// 每一轮都按选择器重新查当前节点，不记旧节点：节点被换掉、同一节点换了 src，都只认现在页面上的那些。
// 凡是要等的（解码、等 Chrome 的请求记录），等完先核对节点和地址没变再采用结果；变了就作废这一轮，重新查当前节点。
// 404、坏字节这类已经确定的失败当场报，不等到超时；只有还在加载的才等。
// 加载失败的图分「缺失」还是「解码失败」，只看 Chrome 自己那次请求收到了什么（openPage 记下的状态码、失败原因），
// 不另外再取一次：另取的结果可能和 Chrome 收到的不一样。取证前后都核对还是同一个节点、同一次加载，换过就作废重查。
// 同一地址，普通 img 和带 crossorigin 的 img 是两次请求（加载方式 no-cors / cors），结果可以不同：只认和这张图加载方式相同的请求。
// 页面上还有同址同方式的别的 img 时，分不清哪次请求是这张的：最近几次结果一致才采用，不一致就报「分不清」，不冒认别人的结果。
// 同址同方式还有请求没完成时先等它完成（同样受下面 RECORD_WAIT 的上限约束），免得拿上一次的结果当这一次。

// 在页面里跑一轮（budget：这一轮最多用多少毫秒，解码在它以内）
// key：节点的 src、srcset、当前实际地址和 crossorigin，任一变了都算换了图（改 crossorigin 会按另一种方式重新加载）
// 每个节点在页面里有个编号（id），每次 load / error 事件把它的加载次数（gen）加一：同址换节点、同一节点重新加载，都认得出来
const MARK = `(() => window.__paiosImageReady ??= (() => {
  const s = { ids: new WeakMap(), gens: new WeakMap(), n: 0 };
  const bump = e => { if (e.target instanceof HTMLImageElement) s.gens.set(e.target, (s.gens.get(e.target) || 0) + 1); };
  document.addEventListener('load', bump, true);
  document.addEventListener('error', bump, true);
  s.id = e => { if (!s.ids.has(e)) s.ids.set(e, ++s.n); return s.ids.get(e); };
  s.gen = e => s.gens.get(e) || 0;
  return s;
})())()`;
const KEY = `e => JSON.stringify([e.getAttribute('src'), e.getAttribute('srcset'), e.currentSrc, e.crossOrigin])`;
// 这张图实际要加载的地址，一律按页面地址解析成绝对地址：file: 页面上被跨域规则拦下的图，Chrome 给的 currentSrc 是没解析的相对地址（实测）
const SRC = `e => { const u = e.currentSrc || e.src || e.getAttribute('src') || ''; try { return u && new URL(u, document.baseURI).href; } catch { return u; } }`;
// 这张图的加载方式，和 Chrome 请求记录里的 mode 对得上：带 crossorigin（无论 anonymous 还是 use-credentials）是 cors
const MODE = `e => e.crossOrigin === null ? 'no-cors' : 'cors'`;
// 页面上（整个文档，不只选择器选中的）同址同方式的别的 img 有几张：它们的请求和这张的混在一起，分不清哪次是谁的
const PEERS = `(e, srcOf, modeOf) => [...document.images].filter(o => o !== e && srcOf(o).split('#')[0] === srcOf(e).split('#')[0] && modeOf(o) === modeOf(e)).length`;

const PROBE = `async (sel, budget) => {
  const mark = ${MARK}, keyOf = ${KEY}, modeOf = ${MODE}, peersOf = ${PEERS}, srcOf = ${SRC};
  const start = performance.now(), left = () => Math.max(0, budget - (performance.now() - start));
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const within = (p, ms) => Promise.race([p.then(() => 'ok', e => 'fail:' + (e && e.name || e)), wait(ms).then(() => 'slow')]);
  const query = () => [...document.querySelectorAll(sel)];
  const list = query();
  if (!list.length) return { state: 'none' };
  // 第一个和刚才不一样的位置（节点换了、地址换了、个数变了），用来说明这一轮为什么作废
  const moved = (keys, extra = () => true) => {
    const now = query();
    const k = list.findIndex((e, i) => now[i] !== e || !e.isConnected || keyOf(e) !== keys[i] || !extra(e));
    if (k >= 0) return { i: k, src: srcOf(now[k] ?? list[k]) };
    return now.length !== list.length ? { i: list.length, src: srcOf(now[list.length] ?? list.at(-1)) } : null;
  };
  const stale = m => ({ state: 'pending', pending: [{ ...m, why: '检查途中节点被替换或改了地址' }] });
  const pending = [];
  for (const [i, img] of list.entries()) {
    const src = srcOf(img);
    if (!(img instanceof HTMLImageElement)) return { state: 'fail', reason: '缺失', i, src, why: '选中的是 <' + img.tagName.toLowerCase() + '>，不是 img' };
    if (!img.getAttribute('src') && !img.getAttribute('srcset')) return { state: 'fail', reason: '缺失', i, src, why: 'img 没有 src' };
    if (!img.complete) { pending.push({ i, src, why: '请求还没完成' }); continue; }
    // 加载失败：交给 Node 那头按 Chrome 这次请求的记录分清缺失还是解码失败，带上节点编号和加载次数，取证完再核对
    if (!img.naturalWidth || !img.naturalHeight) return { state: 'broken', i, src, key: keyOf(img), id: mark.id(img), gen: mark.gen(img), mode: modeOf(img), peers: peersOf(img, srcOf, modeOf) };
  }
  if (pending.length) return { state: 'pending', pending };
  // 都完成了：再逐张 decode()，确认真能画出来。先记下每张的地址，解码完核对没变才采用结果
  const keys = list.map(keyOf);
  const decoded = await Promise.all(list.map(img => within(img.decode(), left())));
  const m = moved(keys, e => e.complete);
  if (m) return stale(m);
  for (const [i, r] of decoded.entries()) {
    if (r === 'slow') pending.push({ i, src: srcOf(list[i]), why: '解码还没完成' });
    else if (r !== 'ok') return { state: 'fail', reason: '解码失败', i, src: srcOf(list[i]), why: 'decode() 失败（' + r.slice(5) + '）' };
  }
  if (pending.length) return { state: 'pending', pending };
  const flat = list.findIndex(e => !e.naturalWidth || !e.naturalHeight);
  if (flat >= 0) return { state: 'pending', pending: [{ i: flat, src: srcOf(list[flat]), why: '解码后固有尺寸为 0' }] };
  return { state: 'ready', images: list.map(e => ({ src: srcOf(e), width: e.naturalWidth, height: e.naturalHeight })) };
}`;

// 取证完再看页面上是不是还是那个节点、那次加载、仍然失败、同址同方式的别的 img 张数没变：是就返回它现在是第几张，否则返回 -1（这一轮作废）
const STILL_BROKEN = `(sel, id, gen, key, peers) => {
  const mark = ${MARK}, keyOf = ${KEY}, modeOf = ${MODE}, peersOf = ${PEERS}, srcOf = ${SRC};
  return [...document.querySelectorAll(sel)].findIndex(e => e instanceof HTMLImageElement && mark.ids.get(e) === id && mark.gen(e) === gen
    && keyOf(e) === key && e.complete && (!e.naturalWidth || !e.naturalHeight) && peersOf(e, srcOf, modeOf) === peers);
}`;

// 按 Chrome 这次请求收到的东西分「缺失」还是「解码失败」；record 是 openPage 记下的 { status, error }
function classify(src, record) {
  const local = src.startsWith('file:');
  if (record.status >= 400) return { reason: '缺失', why: `HTTP ${record.status}` };
  if (record.status > 0) return { reason: '解码失败', why: local ? '本地文件读到了但解不出图片' : `HTTP ${record.status} 但解不出图片` };
  if (/ERR_FILE_NOT_FOUND/.test(record.error)) return { reason: '缺失', why: `本地文件不存在（${record.error}）` };
  if (record.error) return { reason: '缺失', why: `加载失败（${record.error}）` };
  return { reason: '解码失败', why: 'Chrome 读完了但没有状态码，解不出图片' };
}

const MODE_NAME = { cors: '带 crossorigin', 'no-cors': '普通' };
const UNSURE = '分不清缺失和解码失败';
// 从这个地址的请求记录里找出这张图自己的那次。r 是页面那头报上来的 { src, mode, peers }，requests 是 imageRequests 的结果。
// 返回 { wait: true }（还要等），或 { reason, why }（可以下结论；来源不足时也给结论，但写明分不清，不带任何一次的状态码）
function attribute(r, { done, open }) {
  const same = x => x.mode === r.mode, kind = MODE_NAME[r.mode];
  if (open.some(same)) return { wait: true, why: `加载失败，同址${kind}方式还有请求没完成，${UNSURE}` };
  const mine = done.filter(same);
  if (!mine.length) {
    return { wait: true, why: done.length ? `加载失败，Chrome 只有这个地址另一种加载方式的请求记录，不算这张的，${UNSURE}` : `加载失败，Chrome 没有这张图的请求记录，${UNSURE}` };
  }
  // 页面上还有 peers 张同址同方式的 img：最近 peers + 1 次请求里哪次是这张的说不准，结果一致才采用
  const recent = mine.slice(-(r.peers + 1)).map(x => classify(r.src, x));
  if (recent.every(c => c.reason === recent[0].reason)) {
    if (!r.peers) return recent.at(-1);
    return { reason: recent[0].reason, why: `页面上同址${kind}方式还有 ${r.peers} 张，最近 ${recent.length} 次请求都是这样：${[...new Set(recent.map(c => c.why))].join('、')}` };
  }
  return { reason: '缺失', why: `加载失败，页面上同址${kind}方式还有 ${r.peers} 张，最近 ${recent.length} 次请求结果不一，不知道哪次是这张的，${UNSURE}` };
}

export class ImageNotReady extends Error {
  constructor(reason, message, { selector, index = null, src = '' } = {}) {
    super(message);
    this.name = 'ImageNotReady';
    this.reason = reason;
    this.selector = selector;
    this.index = index;
    this.src = src;
  }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
// 调页面，万一调试通道本身卡住，过了 ms 毫秒就当作没回应（返回 stuck）
const ask = async (page, expr, ms, stuck) => {
  let timer;
  return Promise.race([page.run(expr), new Promise(ok => { timer = setTimeout(() => ok(stuck), ms); })]).finally(() => clearTimeout(timer));
};
const where = (selector, i, src) => `选择器 ${selector} 第 ${i + 1} 张，src ${src || '（空）'}`;

// Chrome 的请求记录和页面事件走同一条调试通道，通常页面看到加载失败时记录已经到了；没到就稍等，最多等这么久
const RECORD_WAIT = 1_000;

export async function imagesReady(page, selector, { timeout = 10_000, interval = 50 } = {}) {
  if (!page?.run || !page?.imageRequests) throw new TypeError('imagesReady 要的是 openPage 返回的页面对象');
  const end = Date.now() + timeout;
  let last = null;
  for (;;) {
    const left = end - Date.now();
    if (left <= 0) break;
    // 页面那头每轮都限时；万一调试通道本身卡住，这头也按剩余时间截断
    const r = await ask(page, `(${PROBE})(${JSON.stringify(selector)}, ${Math.max(0, left - 20)})`, left + 200, { state: 'stuck' });
    if (r.state === 'ready') return r.images;
    if (r.state === 'broken') {
      // 取证：这个地址上、和这张图加载方式相同的那次图片请求。data: 地址不走网络，内容就在地址里，解不出就是解码失败
      let c = r.src.startsWith('data:') ? { reason: '解码失败', why: 'data: 地址的内容解不出图片' } : null;
      for (const until = Math.min(end, Date.now() + RECORD_WAIT); !c; await sleep(20)) {
        const a = attribute(r, await page.imageRequests(r.src));
        // 等到上限还要等，就不再等了：按来源不足报，原因里写明缺什么
        if (!a.wait) c = a;
        else if (Date.now() >= until) c = { reason: '缺失', why: a.why };
      }
      // 取证完核对：还是那个节点、那次加载、仍然失败，才报；节点被换掉或重新加载过，这份证据作废，接着查当前节点
      const i = await ask(page, `(${STILL_BROKEN})(${JSON.stringify(selector)}, ${r.id}, ${r.gen}, ${JSON.stringify(r.key)}, ${r.peers})`, Math.max(0, end - Date.now()) + 200, null);
      if (i === null) { last = { state: 'stuck' }; continue; }
      if (i >= 0) throw new ImageNotReady(c.reason, `图片${c.reason}：${where(selector, i, r.src)}；${c.why}`, { selector, index: i, src: r.src });
      last = { state: 'pending', pending: [{ i: r.i, src: r.src, why: '检查途中节点被替换或重新加载' }] };
      continue;
    }
    if (r.state === 'fail') {
      throw new ImageNotReady(r.reason, `图片${r.reason}：${where(selector, r.i, r.src)}；${r.why}`, { selector, index: r.i, src: r.src });
    }
    last = r;
    await sleep(Math.min(interval, Math.max(0, end - Date.now())));
  }
  if (!last || last.state === 'none') throw new ImageNotReady('缺失', `图片缺失：等了 ${timeout} 毫秒，选择器 ${selector} 没有匹配到任何节点`, { selector });
  if (last.state === 'stuck') throw new ImageNotReady('超时', `图片超时：等了 ${timeout} 毫秒，页面没有回应就绪检查（选择器 ${selector}）`, { selector });
  const first = last.pending[0];
  const all = last.pending.map(x => `${where(selector, x.i, x.src)}（${x.why}）`).join('；');
  throw new ImageNotReady('超时', `图片超时：等了 ${timeout} 毫秒仍未就绪：${all}`, { selector, index: first.i, src: first.src });
}
