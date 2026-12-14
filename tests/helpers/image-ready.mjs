import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

// 图片就绪检查：截图前等页面上某个选择器选中的每张 img 真的加载完、解码完、有固有尺寸。
// 只看「连拍两张一样」不够：图片响应还没回来时，画面本身就是稳定的（#107 首次三张图缺图标就是这样截下来的）。
//
// 用法：await imagesReady(page, '#wfViz img', { timeout: 10_000 })
//   page 是 tests/helpers/chrome.mjs 的 openPage 返回的对象（只用它的 run）。
//   全部就绪时返回 [{ src, width, height }]；否则在 timeout 内抛错，错误的 reason 是「缺失」「解码失败」「超时」之一，
//   消息里写明选择器、第几张、src 和原因，超时还写等了多少毫秒。
// 每一轮都按选择器重新查当前节点，不记旧节点：节点被换掉、同一节点换了 src，都只认现在页面上的那些。
// 凡是要等的（查状态码、解码），等完先核对节点和地址没变再采用结果；变了就作废这一轮，重新查当前节点。
// 404、坏字节这类已经确定的失败当场报，不等到超时；只有还在加载的才等。
// 页面里读不到状态码时（file:// 定稿、跨源图片），由 Node 这头核对：本地文件看在不在，http 地址自己取一次状态码。

// 在页面里跑一轮（budget：这一轮最多用多少毫秒，解码和查状态码都在它以内）
// key：节点的 src、srcset 和当前实际地址，三者任一变了都算换了图
const PROBE = `async (sel, budget) => {
  const start = performance.now(), left = () => Math.max(0, budget - (performance.now() - start));
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const within = (p, ms) => Promise.race([p.then(() => 'ok', e => 'fail:' + (e && e.name || e)), wait(ms).then(() => 'slow')]);
  const query = () => [...document.querySelectorAll(sel)];
  const srcOf = e => e.currentSrc || e.src || e.getAttribute('src') || '';
  const keyOf = e => JSON.stringify([e.getAttribute('src'), e.getAttribute('srcset'), e.currentSrc]);
  const list = query();
  if (!list.length) return { state: 'none' };
  // HTTP 状态码从资源计时里读（同源才有，读不到就是 0）；加载失败的那一刻条目可能还没写进去，在 budget 内稍等
  const status = async url => {
    for (let i = 0; ; i += 1) {
      const e = performance.getEntriesByName(url, 'resource').at(-1);
      if (e && e.responseStatus) return e.responseStatus;
      if (i >= 15 || left() < 40) return 0;
      await wait(20);
    }
  };
  // 第一个和刚才不一样的位置（节点换了、地址换了、个数变了），用来说明这一轮为什么作废
  const moved = (keys, extra = () => true) => {
    const now = query();
    const k = list.findIndex((e, i) => now[i] !== e || !e.isConnected || keyOf(e) !== keys[i] || !extra(e));
    if (k >= 0) return { i: k, src: srcOf(now[k] ?? list[k]) };
    return now.length !== list.length ? { i: list.length, src: srcOf(now[list.length] ?? list.at(-1)) } : null;
  };
  const stale = m => ({ state: 'pending', pending: [{ ...m, why: '检查途中节点被替换或改了地址' }] });
  const pending = [];
  let broken = null;
  for (const [i, img] of list.entries()) {
    const src = srcOf(img);
    if (!(img instanceof HTMLImageElement)) return { state: 'fail', reason: '缺失', i, src, why: '选中的是 <' + img.tagName.toLowerCase() + '>，不是 img' };
    if (!img.getAttribute('src') && !img.getAttribute('srcset')) return { state: 'fail', reason: '缺失', i, src, why: 'img 没有 src' };
    if (!img.complete) { pending.push({ i, src, why: '请求还没完成' }); continue; }
    if ((!img.naturalWidth || !img.naturalHeight) && !broken) broken = { i, img, src, key: keyOf(img) };
  }
  if (broken) {
    const code = await status(broken.src);
    // 等状态码期间节点可能被换掉或改了地址：还是同一个节点、同一个地址、仍然加载失败，才采用
    const { img, key } = broken, i = query().indexOf(img);
    if (i < 0 || !img.isConnected || keyOf(img) !== key || !img.complete || (img.naturalWidth && img.naturalHeight)) return stale({ i: broken.i, src: broken.src });
    const src = broken.src;
    if (code >= 400) return { state: 'fail', reason: '缺失', i, src, why: 'HTTP ' + code };
    if (code) return { state: 'fail', reason: '解码失败', i, src, why: 'HTTP ' + code + ' 但解不出图片（固有尺寸 ' + img.naturalWidth + '×' + img.naturalHeight + '）' };
    return { state: 'unknown', i, src, key };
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

// Node 这头核对完以后，再看页面上是不是还有这张图（同一地址、仍然加载失败）：有就返回它现在是第几张，没有返回 -1
const STILL_BROKEN = `(sel, key) => {
  const keyOf = e => JSON.stringify([e.getAttribute('src'), e.getAttribute('srcset'), e.currentSrc]);
  return [...document.querySelectorAll(sel)].findIndex(e => e instanceof HTMLImageElement && keyOf(e) === key && e.complete && (!e.naturalWidth || !e.naturalHeight));
}`;

// 页面里读不到状态码时，分清「缺失」和「解码失败」：本地文件看在不在，http 地址由 Node 自己取一次（限时 ms 毫秒）
async function classify(src, ms) {
  let url;
  try { url = new URL(src); } catch { return { reason: '缺失', why: '地址无法解析' }; }
  if (url.protocol === 'file:') {
    let st;
    try { st = fs.statSync(fileURLToPath(url)); } catch (err) { return { reason: '缺失', why: err.code === 'ENOENT' ? '本地文件不存在' : `本地文件读不到（${err.code ?? err.message}）` }; }
    if (!st.isFile()) return { reason: '缺失', why: '本地路径不是文件' };
    return { reason: '解码失败', why: `本地文件存在（${st.size} 字节）但解不出图片` };
  }
  if (url.protocol === 'data:') return { reason: '解码失败', why: 'data: 地址的内容解不出图片' };
  if (url.protocol === 'http:' || url.protocol === 'https:') {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(Math.max(1, ms)) });
      await res.body?.cancel();
      if (res.status >= 400) return { reason: '缺失', why: `HTTP ${res.status}` };
      return { reason: '解码失败', why: `HTTP ${res.status} 但解不出图片` };
    } catch (err) {
      if (err.name === 'TimeoutError') return { reason: '缺失', why: `加载失败，${Math.max(1, ms)} 毫秒内没取到状态码` };
      return { reason: '缺失', why: `加载失败（${err.cause?.code ?? err.name}）` };
    }
  }
  return { reason: '缺失', why: `加载失败，${url.protocol} 地址分不清缺失和解码失败` };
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

export async function imagesReady(page, selector, { timeout = 10_000, interval = 50 } = {}) {
  if (!page?.run) throw new TypeError('imagesReady 要的是 openPage 返回的页面对象');
  const end = Date.now() + timeout;
  let last = null;
  for (;;) {
    const left = end - Date.now();
    if (left <= 0) break;
    // 页面那头每轮都限时；万一调试通道本身卡住，这头也按剩余时间截断
    const r = await ask(page, `(${PROBE})(${JSON.stringify(selector)}, ${Math.max(0, left - 20)})`, left + 200, { state: 'stuck' });
    if (r.state === 'ready') return r.images;
    if (r.state === 'unknown') {
      // 核对也按剩余时间截断；核对完页面上还是这张图、仍然失败，才报；否则这一轮作废，接着查当前节点
      const c = await classify(r.src, Math.max(1, end - Date.now()));
      const i = await ask(page, `(${STILL_BROKEN})(${JSON.stringify(selector)}, ${JSON.stringify(r.key)})`, Math.max(0, end - Date.now()) + 200, null);
      if (i === null) { last = { state: 'stuck' }; continue; }
      if (i >= 0) throw new ImageNotReady(c.reason, `图片${c.reason}：${where(selector, i, r.src)}；${c.why}`, { selector, index: i, src: r.src });
      last = { state: 'pending', pending: [{ i: r.i, src: r.src, why: '检查途中节点被替换或改了地址' }] };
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
