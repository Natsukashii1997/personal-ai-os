// 图片就绪检查：截图前等页面上某个选择器选中的每张 img 真的加载完、解码完、有固有尺寸。
// 只看「连拍两张一样」不够：图片响应还没回来时，画面本身就是稳定的（#107 首次三张图缺图标就是这样截下来的）。
//
// 用法：await imagesReady(page, '#wfViz img', { timeout: 10_000 })
//   page 是 tests/helpers/chrome.mjs 的 openPage 返回的对象（只用它的 run）。
//   全部就绪时返回 [{ src, width, height }]；否则在 timeout 内抛错，错误的 reason 是「缺失」「解码失败」「超时」之一，
//   消息里写明选择器、第几张、src 和原因，超时还写等了多少毫秒。
// 每一轮都按选择器重新查当前节点，不记旧节点：节点被换掉、同一节点换了 src，都只认现在页面上的那些。
// 404、坏字节这类已经确定的失败当场报，不等到超时；只有还在加载的才等。

// 在页面里跑一轮（budget：这一轮最多用多少毫秒，解码和查状态码都在它以内）
const PROBE = `async (sel, budget) => {
  const start = performance.now(), left = () => Math.max(0, budget - (performance.now() - start));
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const within = (p, ms) => Promise.race([p.then(() => 'ok', e => 'fail:' + (e && e.name || e)), wait(ms).then(() => 'slow')]);
  const list = [...document.querySelectorAll(sel)];
  if (!list.length) return { state: 'none' };
  const srcOf = e => e.currentSrc || e.src || e.getAttribute('src') || '';
  // HTTP 状态码从资源计时里读（同源才有，读不到就是 0）；加载失败的那一刻条目可能还没写进去，在 budget 内稍等
  const status = async url => {
    for (let i = 0; ; i += 1) {
      const e = performance.getEntriesByName(url, 'resource').at(-1);
      if (e && e.responseStatus) return e.responseStatus;
      if (i >= 15 || left() < 40) return 0;
      await wait(20);
    }
  };
  const pending = [];
  for (const [i, img] of list.entries()) {
    const src = srcOf(img);
    if (!(img instanceof HTMLImageElement)) return { state: 'fail', reason: '缺失', i, src, why: '选中的是 <' + img.tagName.toLowerCase() + '>，不是 img' };
    if (!img.getAttribute('src') && !img.getAttribute('srcset')) return { state: 'fail', reason: '缺失', i, src, why: 'img 没有 src' };
    if (!img.complete) { pending.push({ i, src, why: '请求还没完成' }); continue; }
    if (!img.naturalWidth || !img.naturalHeight) {
      const code = await status(src);
      if (code >= 400) return { state: 'fail', reason: '缺失', i, src, why: 'HTTP ' + code };
      if (code) return { state: 'fail', reason: '解码失败', i, src, why: 'HTTP ' + code + ' 但解不出图片（固有尺寸 ' + img.naturalWidth + '×' + img.naturalHeight + '）' };
      return { state: 'fail', reason: '缺失', i, src, why: '加载失败，读不到 HTTP 状态码，可能是缺失也可能是解码失败' };
    }
  }
  if (pending.length) return { state: 'pending', pending };
  // 都完成了：再逐张 decode()，确认真能画出来
  const decoded = await Promise.all(list.map(img => within(img.decode(), left())));
  for (const [i, r] of decoded.entries()) {
    if (r === 'slow') pending.push({ i, src: srcOf(list[i]), why: '解码还没完成' });
    else if (r !== 'ok') return { state: 'fail', reason: '解码失败', i, src: srcOf(list[i]), why: 'decode() 失败（' + r.slice(5) + '）' };
  }
  if (pending.length) return { state: 'pending', pending };
  // 解码要等，期间节点可能被换掉或改了 src：重新查一遍，和刚才逐个是同一批节点、仍然完好才算
  const again = [...document.querySelectorAll(sel)];
  const same = again.length === list.length && again.every((e, i) => e === list[i] && e.isConnected && e.complete && e.naturalWidth > 0 && e.naturalHeight > 0);
  if (!same) return { state: 'pending', pending: [{ i: 0, src: '', why: '检查途中节点被替换或改了地址' }] };
  return { state: 'ready', images: list.map(e => ({ src: srcOf(e), width: e.naturalWidth, height: e.naturalHeight })) };
}`;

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
const where = (selector, i, src) => `选择器 ${selector} 第 ${i + 1} 张，src ${src || '（空）'}`;

export async function imagesReady(page, selector, { timeout = 10_000, interval = 50 } = {}) {
  if (!page?.run) throw new TypeError('imagesReady 要的是 openPage 返回的页面对象');
  const end = Date.now() + timeout;
  let last = null;
  for (;;) {
    const left = end - Date.now();
    if (left <= 0) break;
    // 页面那头每轮都限时；万一调试通道本身卡住，这头也按剩余时间截断
    let timer;
    const r = await Promise.race([
      page.run(`(${PROBE})(${JSON.stringify(selector)}, ${Math.max(0, left - 20)})`),
      new Promise(ok => { timer = setTimeout(() => ok({ state: 'stuck' }), left + 200); }),
    ]).finally(() => clearTimeout(timer));
    if (r.state === 'ready') return r.images;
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
