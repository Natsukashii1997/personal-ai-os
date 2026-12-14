// 图片就绪检查：截图前等页面上某个选择器选中的每张 img 真的加载完、解码完、有固有尺寸。
// 只看「连拍两张一样」不够：图片响应还没回来时，画面本身就是稳定的（#107 首次三张图缺图标就是这样截下来的）。
//
// 用法：await imagesReady(page, '#wfViz img', { timeout: 10_000 })
//   page 是 tests/helpers/chrome.mjs 的 openPage 返回的对象（用它的 run 和 imageRequests）。
//   全部就绪时返回 [{ src, width, height }]；否则在 timeout 内抛错，错误的 reason 是「缺失」「解码失败」「超时」之一，
//   消息里写明选择器、第几张、src 和原因，超时还写等了多少毫秒。选择器里属性的值也可能带签名，报错里写的是脱敏后的（见 safeSelector）。
//   返回值、报错消息和报错的 src 字段里的地址都脱敏过（见 safeSrc）：查询串、账号密码、片段和 data: 的内容不写出来，
//   路径默认也不写，只留来源（签名也可能放在路径里，第十次审查）。调用方核实过某些路径不含签名（如测试夹具自己的路由），
//   可以传 showPath(地址)：传入的是去掉查询串、片段、账号密码后的地址，返回 true 的才写出路径。
// 每一轮都按选择器重新查当前节点，不记旧节点：节点被换掉、同一节点换了 src，都只认现在页面上的那些。
// 凡是要等的（解码、等 Chrome 的请求记录），等完先核对节点和地址没变再采用结果；变了就作废这一轮，重新查当前节点。
// 404、坏字节这类已经确定的失败当场报，不等到超时；只有还在加载的才等。
// 加载失败的图分「缺失」还是「解码失败」，只看 Chrome 自己那次请求收到了什么（openPage 记下的状态码、失败原因），
// 不另外再取一次：另取的结果可能和 Chrome 收到的不一样。取证前后都核对还是同一个节点、同一次加载，换过就作废重查。
// 同一地址，普通 img 和带 crossorigin 的 img 是两次请求（加载方式 no-cors / cors），结果可以不同：只认和这张图加载方式相同的请求。
// 同址同方式有好几次请求时，只认能绑定这张图这一次加载的证据（页面经调试通道报给 openPage，它记下那一刻 Chrome 已完成多少次图片请求）：
// - 落定：这次加载的 load / error 事件到了文档上，或到了已有编号的节点自己身上（移出文档时）。这次加载用的请求一定在这之前完成（上界）。
// - 开始：这张图换了地址、插进文档等会引起加载的变化，而且当时还没加载完（complete 为假）。这次加载用的请求一定在这之后才完成（下界）。
//   当时已经加载完的不报：那次加载的请求可能早就完成了，拿它当下界会把真正那次排除掉。
//   属性变化（换地址、改 picture 的 source 等）引起的开始可靠：观察器的回调排在这次取图之前。插进文档引起的开始不一定：
//   解析器、预加载扫描器、先设地址后插入的脚本在插入之前就取图了，请求可能已经完成，只是 load / error 还没派发
//   （推送前检查里偶发，2026-12-14 用慢脚本卡住解析器稳定复现）。所以插入引起的开始标成 insert，openPage 那头先核对：
//   那一刻同址同方式确实有请求在途，才当下界用。没有在途的，可能是请求早已完成（预加载），也可能是还没发（延迟加载）：
//   插入那一刻是 loading=lazy 的图，Chrome 要等它进了文档、到了视口附近才取图，预加载扫描器也不提前取（2026-12-14 实测，
//   见 image-ready 测试第九次审查那几条），这次的请求一定在插入之后才发出，照样当下界用（第九次审查）；
//   不是 lazy 的不用下界，候选变多、结果不一报「分不清」。
// 候选只有落在这两个时刻之间完成的同址同方式请求：结果都一样就照报，不一样就报「分不清」，
// 不带任何一次的状态码，不冒认别人的结果。不按次数或先后去配对：页面外的请求（没挂到页面上的 new Image()）、
// 几张图共用一次在途请求、别的 img 收到结果又被移走，都会让两边次数碰巧相等却对错位（第五次审查）。
// 没有这份落定记录时（记录超出上限被丢、节点拿到编号前在文档外加载），退回只看同址同方式的全部请求：还有没完成的先等（受 RECORD_WAIT 约束），
// 全都一样才照报，不一样报「分不清」。
// 页面上同址同方式还有别的 img 时不用这两个时刻去绑，退回看同址同方式的全部请求，结果不一就报「分不清」（0a508ea 原断言）：
// 按这次加载去绑只用在已移走或页面外的同址图上。
// 看不到落定：页面看到这张图有会引起重新加载的变化（改 src 等属性、picture 里的 source，只算实测会重新加载的，见 pageRecorder 前的清单），之后却没看到它落定
// （例如节点移出文档后重载，节点上先注册的处理器调了 stopImmediatePropagation()，后挂的监听收不到），
// 就确认不了现在这次加载是哪一次：旧证据一律作废，等一小会儿仍看不到就报「分不清」，不带状态码（第七次审查）。
// 文档身份：页面里的加载记录每个文档一份，带一个只属于这个文档的随机标记；取证前后都核对还是同一个文档，导航过就作废重查。
//
// 可选截帧（#110）：await imagesReady(page, '#wfViz img', { timeout, capture: () => page.shot() }) 返回 { images, frame }，
//   images 和不截帧时的返回值一样，frame 是 capture() 的结果。不传 capture 时行为和返回值都和原来一样。
//   就绪那一刻（同一次页面调用里，解码核对之后）记下一份指纹：文档标记，选中的每个节点按次序的编号、加载次数、
//   看到的会引起重新加载的变化次数、移出文档的次数、src / srcset / 当前地址 / crossorigin、complete 和固有尺寸。
//   截完再记一份：完全一样这一帧才算数；不一样只丢这一帧，在原截止时间内重新核验当前节点（等加载、核解码、报缺失）再截。
//   同址换新节点（编号不同）、换地址或同址重载（变化次数、加载次数）、移出又插回（移出次数）都会让指纹变。
//   capture 抛错原样上报，不重试；不回应或丢帧后截止时间到了，报「超时」。截止时间从调用开始算，重截不延长：
//   核验结果送回时已过截止时间就不再截，截完的核对过了截止时间才有结论也不采用。
//   解码前后各记一次指纹：等别的图解码期间某张图同址重载完，它的解码结果属于上一次加载，这一轮作废、重新解码。
//   前后两份指纹只看得到两头：截图期间临时加进一张匹配的图、截完又移走，两头一样，帧里却可能画着没核验过的图。
//   所以就绪那一刻（和指纹同一次页面调用）另开一个观察器，看整个文档的节点和属性变化，每次变化后按选择器重查一遍，
//   匹配到的节点或次序和就绪时有一次不同就记下（只记第一次，之后变回来也不抹掉），截完核对时一并看；记过就丢这一帧（#111 第二次审查）。
//   页面在同一个任务里加了又删、浏览器没机会画出来的，观察器回调时已经复原，不算。观察器在截完的核对里断开。
//   截帧路径上，核验的失败结论（缺失、解码失败）到截止时间之后才得出的，同样不采用，按「超时」报（#111 第二次审查）。
//   取证途中每次等待返回后都先看截止时间，到点就不再取证或核对，直接报「超时」，不再多等一次页面调用的余量（#111 第三次审查）。

// 这张图实际要加载的地址，一律按页面地址解析成绝对地址：file: 页面上被跨域规则拦下的图，Chrome 给的 currentSrc 是没解析的相对地址（实测）
const SRC = `e => { const u = e.currentSrc || e.src || e.getAttribute('src') || ''; try { return u && new URL(u, document.baseURI).href; } catch { return u; } }`;
// 这张图的加载方式，和 Chrome 请求记录里的 mode 对得上：带 crossorigin（无论 anonymous 还是 use-credentials）是 cors
const MODE = `e => e.crossOrigin === null ? 'no-cors' : 'cors'`;
// key：节点的 src、srcset、当前实际地址和 crossorigin，任一变了都算换了图（改 crossorigin 会按另一种方式重新加载）
const KEY = `e => JSON.stringify([e.getAttribute('src'), e.getAttribute('srcset'), e.currentSrc, e.crossOrigin])`;

// 页面里的加载记录：一个只属于这个文档的随机标记（doc），每个节点一个编号（id），每次 load / error 事件把它的加载次数（gen）加一，
// 并经调试通道的 binding（LOAD_BINDING，openPage 装）报一声 { at: 'end', doc, id, gen }；开始一次新加载时报 { at: 'start', doc, id, gen }
// （gen 是当时已落定的次数，这次加载落定后是 gen + 1）。openPage 记下每一声那一刻 Chrome 已完成的图片请求数。
// 会引起加载的变化（HTML 规范里 img 的 relevant mutations，按 Chrome 逐项实测为准，2026-12-14）：
// - img 的 src、srcset、sizes：一设就重新加载，设成同一个值也算；crossorigin（不写 / anonymous / use-credentials）、
//   referrerpolicy（认不得的值算空）：状态真变了才算，写成同一状态（如 '' 改 'anonymous'）不重新加载；img 的 media、type、width 不算。
// - picture 的直接子节点 source 增删（Chrome 比规范宽：source 在 img 前后都算）、它的 srcset、sizes、media、type（同值也算）；
//   source 的 src、crossorigin、width、height 不算；套在别的元素里的 source 不算。
// - img 进出 picture。picture 自己的属性、picture 里的注释、文本和别的元素都不算（第八次审查：追加一条注释被当成重载，丢了有效证据）。
// - img 插进文档：只报开始，不算变化（见下文）。
// 看漏了不要紧，只是少一个下界，候选变多、更容易报「分不清」，不会认错；多算了却会让「看不到落定」误报，所以只算上面这些。
// 移出文档的节点照样会加载（同址重设 src、改 picture 里的 source），可它的 load / error 传不到文档上：只在文档上计次，
// 插回后加载次数不变，旧那次的落定记录会被当成这次的证据（第六次审查：文档里 404、移出后同址重载拿到 200 坏字节再插回，误报 404）。
// 所以节点一拿到编号（第一次报开始、落定，或就绪检查查到它），就在节点自己身上也挂 load / error，并用同一个观察器看它自己的属性；
// 移出文档的子树（含 img 的）也接着看，移出期间改 picture 里的 source 也看得到。同一个事件在窗口、文档和节点上各到一次，按事件对象只计一次。
// 节点自己身上的监听可能收不到：页面在它之前注册的处理器调了 stopImmediatePropagation()（在文档里时文档上的捕获先到，不受影响）。
// 所以另记一个数：拿到编号后看到几次会引起重新加载的变化（changes），每次落定时记下当时看到第几次（acked）。
// 两者不等就是有一次加载没看到落定，确认不了现在这次是哪一次，就绪检查不用旧证据（见文件开头「看不到落定」）。
// 插进普通父节点、移出文档本身不引起重新加载，不算变化：只是挪了位置的图仍按那次报。拿到编号之前就发生的加载不计，那时还没有它的落定记录，不会被冒认。
// 不记地址：节点、编号、次数都存在以节点为键的 WeakMap 里，节点被移走、回收后跟着消失，没有随页面加载次数增长的列表。
// openPage 在每个文档一开头就装好它；没装上时就绪检查当场补装，之前的加载没有落定记录，按「没有落定记录」处理。
export const LOAD_BINDING = '__paiosImageLoad';
export const pageRecorder = () => `(() => window.__paiosImageReady ??= (() => {
  const s = { ids: new WeakMap(), gens: new WeakMap(), seen: new WeakMap(), acks: new WeakMap(), outs: new WeakMap(), n: 0,
    doc: Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2) + '.' + Math.round(performance.timeOrigin * 1000).toString(36) };
  const ATTRS = ['src', 'srcset', 'sizes', 'crossorigin', 'referrerpolicy', 'media', 'type'];
  const WATCH = { subtree: true, childList: true, attributes: true, attributeFilter: ATTRS, attributeOldValue: true };
  // 拿到编号的节点：自己身上挂 load / error，自己的属性也看着，移出文档后的加载照样计次（见上文）
  s.id = e => {
    if (!s.ids.has(e)) {
      s.ids.set(e, ++s.n);
      e.addEventListener('load', bump);
      e.addEventListener('error', bump);
      own.observe(e, { attributes: true, attributeFilter: ATTRS, attributeOldValue: true });
    }
    return s.ids.get(e);
  };
  s.gen = e => s.gens.get(e) || 0;
  s.changes = e => s.seen.get(e) || 0;
  s.acked = e => s.acks.get(e) || 0;
  // 移出文档（或在文档里挪位置）的次数：只记已有编号的节点，截帧前后比对用（移出又插回，节点、地址、加载次数都没变，画面却可能没有它）
  s.moved = e => s.outs.get(e) || 0;
  const tell = (at, e, how, lazy) => { const f = window.${LOAD_BINDING}; if (typeof f === 'function') try { f(JSON.stringify({ at, doc: s.doc, id: s.id(e), gen: s.gen(e), ...(how ? { how } : {}), ...(lazy ? { lazy } : {}) })); } catch {} };
  // 同一个事件可能在窗口、文档（捕获）和节点自己身上各到一次：按事件对象只计一次
  const counted = new WeakSet();
  const bump = ev => {
    const e = ev.target;
    if (!(e instanceof HTMLImageElement) || counted.has(ev)) return;
    counted.add(ev);
    s.gens.set(e, s.gen(e) + 1);
    s.acks.set(e, s.changes(e));
    tell('end', e);
  };
  // 窗口上的捕获最先到（error 会经过窗口；load 不经过窗口，文档上的捕获最先到），比页面自己挂的都早
  for (const t of [window, document]) { t.addEventListener('load', bump, true); t.addEventListener('error', bump, true); }
  // how：'change' 是属性变化引起的（可靠），'insert' 是插进文档或插进 picture 引起的（请求可能早已发出，见文件开头）
  // lazy：插进文档那一刻是 loading=lazy（这次的请求要等插入之后才发，见文件开头）
  const start = (e, how) => { if (e instanceof HTMLImageElement && !e.complete) tell('start', e, how, how === 'insert' && e.loading === 'lazy'); };
  // relevant：这次变化会引起重新加载（见上文实测清单）；只记已有编号的节点
  // announce：报不报开始。移出文档的 picture 里的变化只计变化、不报开始（和上一版一样只有落定这个上界，候选含以前的请求，结果不一报「分不清」）
  const touch = (e, relevant, announce = true, how = 'change') => { if (!(e instanceof HTMLImageElement)) return; if (relevant && s.ids.has(e)) s.seen.set(e, s.changes(e) + 1); if (announce) start(e, how); };
  const imgs = n => n instanceof HTMLImageElement ? [n] : n instanceof Element ? [...n.getElementsByTagName('img')] : [];
  const kids = pic => [...pic.children].filter(n => n instanceof HTMLImageElement);
  const POLICIES = ['no-referrer', 'no-referrer-when-downgrade', 'same-origin', 'origin', 'strict-origin', 'origin-when-cross-origin', 'strict-origin-when-cross-origin', 'unsafe-url'];
  const stateOf = (name, v) => name === 'crossorigin' ? (v === null ? 'none' : v.toLowerCase() === 'use-credentials' ? 'use-credentials' : 'anonymous')
    : POLICIES.includes(String(v).toLowerCase()) ? String(v).toLowerCase() : '';
  const imgReloads = (name, before, after) => ['src', 'srcset', 'sizes'].includes(name)
    || (['crossorigin', 'referrerpolicy'].includes(name) && stateOf(name, before) !== stateOf(name, after));
  const SOURCE_ATTRS = ['srcset', 'sizes', 'media', 'type'];
  // 文档里的节点会被两个观察器各看到一次，变化计两次、开始报两声都不要紧：落定时一并确认，开始只留最早那一声（openPage 那头）
  const onChange = list => {
    // 每条属性记录改成了什么：同一批里同一节点同一属性的下一条记录的旧值，没有下一条就是现在的值
    const after = new Map(), later = new Map();
    for (let k = list.length - 1; k >= 0; k -= 1) {
      const r = list[k];
      if (r.type !== 'attributes') continue;
      if (!later.has(r.target)) later.set(r.target, new Map());
      const m = later.get(r.target);
      after.set(r, m.has(r.attributeName) ? m.get(r.attributeName) : r.target.getAttribute(r.attributeName));
      m.set(r.attributeName, r.oldValue);
    }
    for (const r of list) {
      const t = r.target;
      if (r.type === 'attributes') {
        if (t instanceof HTMLImageElement) { if (imgReloads(r.attributeName, r.oldValue, after.get(r))) touch(t, true); }
        else if (t instanceof HTMLSourceElement && t.parentElement instanceof HTMLPictureElement && SOURCE_ATTRS.includes(r.attributeName)) {
          for (const e of kids(t.parentElement)) touch(e, true, t.parentElement.isConnected);
        }
        // picture 自己的属性、不在 picture 里的 source 的属性：不引起加载
      } else if (t instanceof HTMLPictureElement) {
        const nodes = [...r.addedNodes, ...r.removedNodes];
        // 增删 source：picture 里每张 img 都重新选图；img 自己进出 picture：它重新加载；注释、文本、别的元素：不算
        if (nodes.some(n => n instanceof HTMLSourceElement)) for (const e of kids(t)) touch(e, true, t.isConnected);
        for (const n of r.removedNodes) if (n instanceof HTMLImageElement) touch(n, true, t.isConnected);
        for (const n of r.addedNodes) if (n instanceof HTMLImageElement) touch(n, true, t.isConnected, 'insert'); else for (const e of imgs(n)) touch(e, false, true, 'insert');
      }
      else for (const n of r.addedNodes) for (const e of imgs(n)) touch(e, false, true, 'insert');
      // 移出文档的子树接着看，移出期间的变化（含 picture 里的 source）照样计
      for (const n of r.removedNodes) if (!n.isConnected && imgs(n).length) own.observe(n, WATCH);
      // 移出次数：文档里的节点会被两个观察器各看到一次，多计不要紧（截帧只比前后是否相同）
      for (const n of r.removedNodes) for (const e of imgs(n)) if (s.ids.has(e)) s.outs.set(e, s.moved(e) + 1);
    }
  };
  const own = new MutationObserver(onChange);
  new MutationObserver(onChange).observe(document, WATCH);
  return s;
})())()`;
const MARK = pageRecorder();

// 页面上（文档里）和这张同址同方式的别的 img 有几张
const PEERS = `(e, srcOf, modeOf) => [...document.images].filter(o => o !== e && srcOf(o).split('#')[0] === srcOf(e).split('#')[0] && modeOf(o) === modeOf(e)).length`;

// 截帧用的指纹（见文件开头「可选截帧」）：每个节点一项，先给没编号的节点编上号（之后它的变化、移出才计得到）
const STAMP = `(mark, keyOf, list) => ({ doc: mark.doc, items: list.map(e => e instanceof HTMLImageElement
  ? JSON.stringify([mark.id(e), mark.gen(e), mark.changes(e), mark.moved(e), keyOf(e), e.complete, e.naturalWidth, e.naturalHeight]) : 'not-img') })`;

// 截图窗口的观察（见文件开头「可选截帧」）：就绪时开，返回编号；截完的核对按编号取结论并断开。
// changed 是第一次和就绪时不同的位置 { i, src }，没变过是 null。调用方没来核对的（截图函数抛错、不回应），
// 同时开着的到上限就断开最早那个，不随调用次数增长
const OPEN_WINDOW = `(mark, srcOf, sel, list) => {
  const w = mark.windows ??= { n: 0, open: new Map() };
  while (w.open.size >= 8) { const [k, old] = w.open.entries().next().value; old.ob.disconnect(); w.open.delete(k); }
  const o = { changed: null };
  o.look = () => {
    if (o.changed) return;
    const now = [...document.querySelectorAll(sel)];
    const n = Math.max(now.length, list.length);
    let k = 0;
    while (k < n && now[k] === list[k]) k += 1;
    if (k === n) return;
    const e = now[k] ?? list[k] ?? list.at(-1);
    o.changed = { i: k, src: e instanceof HTMLImageElement ? srcOf(e) : '' };
  };
  o.ob = new MutationObserver(o.look);
  o.ob.observe(document, { subtree: true, childList: true, attributes: true });
  const id = ++w.n;
  w.open.set(id, o);
  return id;
}`;

const PROBE = `async (sel, budget, stamped) => {
  const mark = ${MARK}, keyOf = ${KEY}, modeOf = ${MODE}, srcOf = ${SRC}, peersOf = ${PEERS}, stampOf = ${STAMP}, openWindow = ${OPEN_WINDOW};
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
    // 加载失败：交给 Node 那头按 Chrome 这次请求的记录分清缺失还是解码失败，带上文档标记、节点编号、加载次数、看到的变化次数
    // 和同址同方式的别的 img 张数，取证完再核对。blind：有一次重新加载没看到落定（见文件开头「看不到落定」）
    if (!img.naturalWidth || !img.naturalHeight) {
      const id = mark.id(img);
      return { state: 'broken', i, src, key: keyOf(img), doc: mark.doc, id, gen: mark.gen(img), seen: mark.changes(img), blind: mark.changes(img) !== mark.acked(img), mode: modeOf(img), peers: peersOf(img, srcOf, modeOf) };
    }
  }
  if (pending.length) return { state: 'pending', pending };
  // 都完成了：再逐张 decode()，确认真能画出来。先记下每张的地址，解码完核对没变才采用结果
  const keys = list.map(keyOf);
  // 截帧时另记解码前的指纹：等别的图解码期间，某张图可能同址重新加载完（地址、节点都没变），它的解码结果属于上一次加载，
  // 不能给这次加载盖章；前后指纹不一样就作废这一轮，下一轮重新解码（#111 审查）。不截帧时不记，行为和原来一样
  const before = stamped ? stampOf(mark, keyOf, list) : null;
  const decoded = await Promise.all(list.map(img => within(img.decode(), left())));
  const m = moved(keys, e => e.complete);
  if (m) return stale(m);
  if (before) {
    const k = stampOf(mark, keyOf, list).items.findIndex((x, j) => x !== before.items[j]);
    if (k >= 0) return { state: 'pending', pending: [{ i: k, src: srcOf(list[k]), why: '解码途中重新加载过' }] };
  }
  for (const [i, r] of decoded.entries()) {
    if (r === 'slow') pending.push({ i, src: srcOf(list[i]), why: '解码还没完成' });
    else if (r !== 'ok') return { state: 'fail', reason: '解码失败', i, src: srcOf(list[i]), why: 'decode() 失败（' + r.slice(5) + '）' };
  }
  if (pending.length) return { state: 'pending', pending };
  const flat = list.findIndex(e => !e.naturalWidth || !e.naturalHeight);
  if (flat >= 0) return { state: 'pending', pending: [{ i: flat, src: srcOf(list[flat]), why: '解码后固有尺寸为 0' }] };
  return { state: 'ready', images: list.map(e => ({ src: srcOf(e), width: e.naturalWidth, height: e.naturalHeight })), ...(stamped ? { stamp: stampOf(mark, keyOf, list), win: openWindow(mark, srcOf, sel, list) } : {}) };
}`;

// 截完这一帧后页面上的指纹，和每个节点现在的地址（只用来在报错里指出第几张、按 safeSrc 脱敏后写）；
// swapped 是截图窗口里匹配节点第一次变动的位置（没变过是 null）。找不到那个观察（换过文档、被挤掉）的，当作变过
const RESTAMP = `(sel, win) => {
  const mark = ${MARK}, keyOf = ${KEY}, srcOf = ${SRC}, stampOf = ${STAMP};
  const list = [...document.querySelectorAll(sel)];
  const o = mark.windows?.open.get(win);
  let swapped = { i: 0, src: '' };
  if (o) { if (o.ob.takeRecords().length) o.look(); o.look(); o.ob.disconnect(); mark.windows.open.delete(win); swapped = o.changed; }
  return { ...stampOf(mark, keyOf, list), srcs: list.map(e => e instanceof HTMLImageElement ? srcOf(e) : ''), swapped };
}`;

// 页面上是不是还是那个文档、那个节点、那次加载、仍然失败：是就返回它现在是第几张，否则返回 -1（这一轮作废）。
// 文档标记不同就是换过文档：新文档里节点编号、加载次数、地址都可能和旧的一样，不能只比这些。
// 看到的变化次数变了（取证途中又重新加载过，落定可能看不到）、同址同方式的别的 img 张数变了，也作废
const STILL_BROKEN = `(sel, doc, id, gen, key, seen, peers) => {
  const mark = ${MARK}, keyOf = ${KEY}, modeOf = ${MODE}, srcOf = ${SRC}, peersOf = ${PEERS};
  if (mark.doc !== doc) return -1;
  return [...document.querySelectorAll(sel)].findIndex(e => e instanceof HTMLImageElement && mark.ids.get(e) === id && mark.gen(e) === gen
    && mark.changes(e) === seen && keyOf(e) === key && e.complete && (!e.naturalWidth || !e.naturalHeight) && peersOf(e, srcOf, modeOf) === peers);
}`;

// 地址脱敏：报错、返回值里只写来源。查询串（常带签名）、账号密码、片段不写，解析不了的整个隐去。
// 路径也可能带签名（如 /sig/<签名>/a.png），默认隐去；调用方给了 showPath、它对这个地址明确返回 true 的才写（第十次审查）。
// data: 只写媒体类型，而且只写下面认得的几种：格式不对（缺逗号等）或类型不认得的，连类型一起隐去，免得把未验证的原文带出去（第七次审查）
const DATA_TYPES = new Set(['', 'image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp', 'image/avif', 'image/apng', 'image/bmp',
  'image/svg+xml', 'image/x-icon', 'image/vnd.microsoft.icon', 'text/plain']);
export function safeSrc(src, showPath) {
  if (!src) return '';
  if (/^data:/i.test(src)) {
    const m = src.includes(',') ? /^data:([^,;]*)[;,]/i.exec(src) : null, type = m?.[1].trim().toLowerCase();
    return `data:${m && DATA_TYPES.has(type) ? type : ''}…（内容已隐去）`;
  }
  try {
    const u = new URL(src);
    if (u.protocol === 'blob:') return 'blob:…（已隐去）';
    const bare = `${u.protocol}//${u.host}${u.pathname}`;
    let shown = u.pathname === '/';
    if (!shown && typeof showPath === 'function') try { shown = showPath(bare) === true; } catch { shown = false; }
    return `${shown ? bare : `${u.protocol}//${u.host}/…（路径已隐去）`}${u.search ? '?…（查询串已隐去）' : ''}`;
  } catch { return '（地址解析不了，已隐去）'; }
}

// 选择器脱敏：调用方可能按含签名的地址选图（如 img[src="https://cdn/a.png?sig=…"]），原样写进报错就把签名带出去了（第十一次审查）。
// 原选择器只在页面里查节点时用；报错消息、报错对象的 selector 字段里一律写脱敏后的。
// 属性选择器的值（[名 = 值]，带不带引号都算）和别处的引号字符串都换掉：能解析成 http(s)、file、data、blob 绝对地址的按 safeSrc 写，
// 其余（相对地址、普通文字）一律隐去，不猜哪些不含签名；空值照写。只有这些位置能放任意文字，标签名、类名、id 原样写。
// 值按完整的 CSS 写法读（第十二次审查）：十六进制转义后面可以跟一个空白（\r\n 算一个），这个空白属于转义、不是值的结束，
// CSS.escape 给数字开头的值生成的就是这种（如 \34 04/…）。读不准的（引号没配对、方括号没闭合、值后面还有不认得的东西、
// 末尾单个反斜杠等）不猜：从那个属性选择器起整段隐去，只留前面已经读准的结构。注释（/* */）里也能放任意文字，换成占位。
// 注释在 CSS 里出现在任意两个记号之间（值前、值后、大小写标记前后都算），注释里的 ] 不是属性结尾，
// 无引号的值读到 /* 就结束（第十三次审查：原来把注释里的 ] 当属性结尾，后半段原样写出去）
const URL_PROTOCOLS = new Set(['http:', 'https:', 'file:', 'data:', 'blob:']);
// CSS 转义（CSS Syntax 第 4.3.7 节）：反斜杠后 1–6 位十六进制再加至多一个空白，或反斜杠后任一字符；返回转义的长度，不是转义返回 0
const ESCAPE = /\\(?:[0-9a-fA-F]{1,6}(?:\r\n|[ \t\n\r\f])?|[\s\S])/y;
const escapeAt = (s, k) => { ESCAPE.lastIndex = k; return ESCAPE.exec(s)?.[0].length ?? 0; };
const cssUnescape = s => s.replace(/\\([0-9a-fA-F]{1,6})(?:\r\n|[ \t\n\r\f])?|\\([\s\S])/g, (_, hex, ch) => {
  if (ch !== undefined) return ch === '\n' ? '' : ch;
  const n = parseInt(hex, 16);
  return n && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '�';
});
const safeValue = (raw, showPath) => {
  const v = cssUnescape(raw);
  if (!v) return '';
  try { if (URL_PROTOCOLS.has(new URL(v).protocol)) return safeSrc(v, showPath); } catch {}
  return '…（已隐去）';
};
const CSS_WS = /[ \t\n\r\f]/;
// 逐字读选择器：out 是脱敏后的写法，values 是读到的每个值的原文；sure 为假时 out 已从读不准的那个属性起整段隐去
function parseSelector(s, showPath) {
  const values = [];
  let out = '', i = 0, attr = -1; // attr：当前属性选择器在 out 里的起点，-1 是不在属性选择器里
  const unsure = () => ({ out: `${attr >= 0 ? out.slice(0, attr) : out}…（其余已隐去）`, values, sure: false });
  // 读一个引号字符串，返回收尾引号之后的位置；没闭合、有未转义的换行、末尾单个反斜杠都返回 -1
  const str = k => {
    const q = s[k];
    for (k += 1; k < s.length;) {
      if (s[k] === q) return k + 1;
      if (s[k] === '\\') { const n = escapeAt(s, k); if (!n) return -1; k += n; } else if (/[\n\r\f]/.test(s[k])) return -1; else k += 1;
    }
    return -1;
  };
  // 读一个注释，返回收尾之后的位置；k 处不是注释返回 0，没收尾返回 -1。注释正文记进 values，报错消息里也一并隐去
  const comment = k => {
    if (!s.startsWith('/*', k)) return 0;
    const end = s.indexOf('*/', k + 2);
    if (end < 0) return -1;
    values.push(s.slice(k + 2, end));
    out += '/*…*/';
    return end + 2;
  };
  // 跳过空白和注释（空白照写、注释换成占位），返回之后的位置；注释没收尾返回 -1
  const gap = k => {
    while (k < s.length) {
      if (CSS_WS.test(s[k])) out += s[k++];
      else { const n = comment(k); if (n < 0) return -1; if (!n) break; k = n; }
    }
    return k;
  };
  const quoted = () => {
    const end = str(i);
    if (end < 0) return false;
    const raw = s.slice(i + 1, end - 1);
    values.push(raw);
    out += s[i] + safeValue(raw, showPath) + s[i];
    i = end;
    return true;
  };
  while (i < s.length) {
    const ch = s[i];
    if (ch === '"' || ch === "'") { if (!quoted()) return unsure(); }
    // 注释里能放任意文字：换成占位；没收尾的算读不准
    else if (s.startsWith('/*', i)) { i = comment(i); if (i < 0) return unsure(); }
    else if (ch === '\\') { const n = escapeAt(s, i); if (!n) return unsure(); out += s.slice(i, i + n); i += n; }
    else if (ch === '[') { if (attr >= 0) return unsure(); attr = out.length; out += ch; i += 1; }
    else if (ch === ']') { attr = -1; out += ch; i += 1; }
    else if (attr >= 0 && ch === '=') {
      out += ch;
      i += 1;
      i = gap(i);
      if (i < 0) return unsure();
      if (s[i] === '"' || s[i] === "'") { if (!quoted()) return unsure(); }
      else {
        // 无引号的值：读到未转义的空白、] 或注释开头，转义整个读（十六进制转义后面那个空白属于转义）
        let k = i;
        while (k < s.length && !CSS_WS.test(s[k]) && s[k] !== ']' && !s.startsWith('/*', k)) {
          if (s[k] === '\\') { const n = escapeAt(s, k); if (!n) return unsure(); k += n; }
          else if (s[k] === '"' || s[k] === "'" || s[k] === '[') return unsure();
          else k += 1;
        }
        if (k === i) return unsure();
        values.push(s.slice(i, k));
        out += safeValue(s.slice(i, k), showPath);
        i = k;
      }
      // 值后面只能是空白或注释、可选的大小写标记 i 或 s、再是空白或注释、再是 ]；别的都算读不准
      i = gap(i);
      if (i < 0) return unsure();
      if (/[iIsS]/.test(s[i] ?? '') && (i + 1 >= s.length || CSS_WS.test(s[i + 1]) || s[i + 1] === ']' || s.startsWith('/*', i + 1))) {
        out += s[i];
        i = gap(i + 1);
        if (i < 0) return unsure();
      }
      if (s[i] !== ']') return unsure();
      out += ']';
      i += 1;
      attr = -1;
    } else { out += ch; i += 1; }
  }
  return attr >= 0 ? unsure() : { out, values, sure: true };
}
export function safeSelector(selector, showPath) {
  return parseSelector(String(selector ?? ''), showPath).out;
}

// 页面那头抛出的错误（如选择器写错，Chrome 的报错消息里会原样带上选择器）：不原样往外抛，
// 原选择器和其中每个值（原文和解开转义后的）都换成脱敏后的写法，不保留原错误对象（cause、stack 里也有原文）。
// 选择器读不准时不知道值从哪到哪，页面那头的消息整段隐去
function scrubbed(err, selector, shown) {
  let msg = String(err?.message ?? err ?? '');
  const { values: raws, sure } = parseSelector(String(selector ?? ''));
  if (!sure) msg = '页面那头的报错内容已隐去（选择器读不准，可能带签名）';
  else {
    const values = raws.filter(Boolean).flatMap(raw => [raw, cssUnescape(raw), JSON.stringify(raw).slice(1, -1)]);
    // 先把整段选择器换成占位，再逐个隐去值（只隐去 3 个字符以上的，太短的会把消息里的普通字也换掉，整段选择器那步已覆盖常见写法），最后把占位换回脱敏写法
    const HOLE = '\u0000选择器\u0000';
    for (const part of [selector, JSON.stringify(String(selector)).slice(1, -1)]) if (part) msg = msg.split(String(part)).join(HOLE);
    for (const v of values.sort((a, b) => b.length - a.length)) if (v.length >= 3) msg = msg.split(v).join('…（已隐去）');
    msg = msg.split(HOLE).join(shown);
  }
  const e = new Error(`就绪检查出错（选择器 ${shown}）：${msg}`);
  if (typeof err?.name === 'string') e.name = err.name;
  e.selector = shown;
  return e;
}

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
const unsure = why => ({ reason: '缺失', why: `加载失败，${why}，${UNSURE}` });
// 从这个地址的请求记录里找出这张图这一次加载用的那次请求。
// r 是页面那头报上来的 { src, mode, peers, blind }，requests 是 imageRequests(src, 这次加载) 的结果 { done, open, lossy, bound }：
// bound 为真时 done 只含这次加载开始之后（有开始记录时）、落定之前完成的请求，否则是这个地址的全部已完成请求。
// 页面上同址同方式还有别的 img（peers）时不用 bound，按全部请求判。
// 返回 { wait: true, why }（还要等），或 { reason, why }（可以下结论；来源不足时也给结论，但写明分不清，不带任何一次的状态码）
function attribute(r, requests) {
  const { done, open, lossy } = requests, bound = requests.bound && !r.peers;
  const same = x => x.mode === r.mode, kind = MODE_NAME[r.mode];
  // 有一次重新加载没看到落定：现在这次是哪一次确认不了，旧证据都不用；落定可能还在路上，先等（等到上限仍是这样就按这句报）
  if (r.blind) return { wait: true, why: `加载失败，这张图之后又重新加载过、没看到那次加载落定，确认不了是哪次请求，${UNSURE}` };
  // 这个地址的请求记录超过上限丢过：丢掉的可能正是这张的那次
  if (lossy) return unsure(`这个地址的请求记录超出上限被丢弃过，可能缺了这张图那次`);
  const mine = done.filter(same);
  if (bound) {
    // 落定之后才完成或还没完成的请求不可能是这次加载的，等也没用
    if (!mine.length) return unsure(`这张这次加载期间，Chrome 没有记下同址${kind}方式完成的请求`);
  } else {
    if (open.some(same)) return { wait: true, why: `加载失败，同址${kind}方式还有请求没完成，${UNSURE}` };
    if (!mine.length) {
      return { wait: true, why: done.length ? `加载失败，Chrome 只有这个地址另一种加载方式的请求记录，不算这张的，${UNSURE}` : `加载失败，Chrome 没有这张图的请求记录，${UNSURE}` };
    }
  }
  const all = mine.map(x => classify(r.src, x));
  // 候选请求的结果完全一样（类别和依据都一样，如都是 HTTP 404）：不管哪次是这张的，结论都一样
  if (all.every(c => c.why === all[0].why)) {
    if (all.length === 1) return all[0];
    return { reason: all[0].reason, why: `同址${kind}方式 ${all.length} 次请求都是这样：${all[0].why}` };
  }
  // 结果不一：没有能绑到其中某一次的证据，不按次数或先后去配，不写任何一次的状态码或失败原因。
  // 类别都一样、只是依据不同（如 HTTP 404 和 HTTP 410 都是缺失）时，类别照报，依据报分不清（第十次审查）
  const ctx = r.peers ? `页面上同址${kind}方式还有 ${r.peers} 张，${all.length} 次请求结果不一，不知道哪次是这张的`
    : bound ? `这张这次加载期间同址${kind}方式完成了 ${all.length} 次请求、结果不一，绑不到是哪一次`
      : `同址${kind}方式 ${all.length} 次请求结果不一，没有这张这次加载的落定记录，绑不到是哪一次`;
  if (all.every(c => c.reason === all[0].reason)) return { reason: all[0].reason, why: `加载失败，${ctx}；几次都属「${all[0].reason}」，分不清这张收到的是哪一次的状态码或失败原因` };
  return unsure(ctx);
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
const where = (selector, i, src, showPath) => `选择器 ${selector} 第 ${i + 1} 张，src ${safeSrc(src, showPath) || '（空）'}`;

// Chrome 的请求记录和页面事件走同一条调试通道，通常页面看到加载失败时记录已经到了；没到就稍等，最多等这么久
const RECORD_WAIT = 1_000;

// 选择器只在页面里查节点时用原文；对外的每个出口（就绪检查自己的报错、页面那头抛出的错误）都只写脱敏后的（见 safeSelector）
export async function imagesReady(page, selector, { timeout = 10_000, interval = 50, showPath, capture } = {}) {
  if (!page?.run || !page?.imageRequests) throw new TypeError('imagesReady 要的是 openPage 返回的页面对象');
  if (capture !== undefined && typeof capture !== 'function') throw new TypeError('imagesReady 的 capture 要是截图函数');
  const shown = safeSelector(selector, showPath);
  const end = Date.now() + timeout;
  try {
    if (!capture) return await check(page, selector, shown, { timeout, end, interval, showPath });
    return await framed(page, selector, shown, capture, { timeout, end, interval, showPath });
  } catch (err) {
    // 截图函数自己的错误原样上报（它是调用方的，不经页面那头）
    if (err instanceof CaptureFailed) throw err.err;
    throw err instanceof ImageNotReady ? err : scrubbed(err, selector, shown);
  }
}

class CaptureFailed { constructor(err) { this.err = err; } }
const CHANGED = '被替换、增减、移动或重新加载';

// 就绪后截一帧，截完核对指纹（见文件开头「可选截帧」）；变了只丢这一帧，按原截止时间 end 重新核验再截
async function framed(page, selector, shown, capture, opts) {
  const { timeout, end, showPath } = opts;
  let dropped = null;
  // 到点了：写明卡在哪一步，此前丢过帧的补一句丢帧原因（第几张、脱敏地址）
  const late = what => new ImageNotReady('超时', `图片超时：等了 ${timeout} 毫秒，${what}（选择器 ${shown}）${dropped ? `；此前截图期间${where(shown, dropped.i, dropped.src, showPath)}${CHANGED}，那一帧已丢弃` : ''}`,
    dropped ? { selector: shown, index: dropped.i, src: safeSrc(dropped.src, showPath) } : { selector: shown });
  for (;;) {
    // 丢过帧、截止时间已到：不再核验，报截图期间变了（不报「没有匹配到节点」）
    if (dropped && end - Date.now() <= 0) {
      throw new ImageNotReady('超时', `图片超时：等了 ${timeout} 毫秒，截图期间${where(shown, dropped.i, dropped.src, showPath)}${CHANGED}，截止前没拿到有效画面`, { selector: shown, index: dropped.i, src: safeSrc(dropped.src, showPath) });
    }
    let ready;
    try { ready = await check(page, selector, shown, { ...opts, stamped: true }); } catch (err) {
      if (!(err instanceof ImageNotReady)) throw err;
      // 失败结论（缺失、解码失败）到截止时间之后才得出：不采用，按超时报（截止时间对核验的结论同样有效，#111 第二次审查）
      if (err.reason !== '超时' && Date.now() >= end) throw late(`核验到截止时间之后才得出结论，没有采用`);
      // 丢过帧之后核验不过：照报核验的结论，超时的补一句此前丢帧的原因（第几张、脱敏地址），别的原样
      if (!dropped || err.reason !== '超时') throw err;
      throw new ImageNotReady('超时', `${err.message}；此前截图期间${where(shown, dropped.i, dropped.src, showPath)}${CHANGED}，那一帧已丢弃`, { selector: err.selector, index: err.index, src: err.src });
    }
    const { images, stamp, win } = ready;
    // 截止时间对截图同样有效：核验回来时已经到点，不再截（#111 审查：就绪结果在截止后才送到，仍去截图并采用）
    if (Date.now() >= end) throw late(`就绪核验到截止时间才完成，没有截图`);
    let timer;
    const frame = await Promise.race([
      Promise.resolve().then(capture).then(v => ({ v }), err => { throw new CaptureFailed(err); }),
      new Promise(ok => { timer = setTimeout(() => ok(null), Math.max(0, end - Date.now())); }),
    ]).finally(() => clearTimeout(timer));
    if (!frame) throw new ImageNotReady('超时', `图片超时：等了 ${timeout} 毫秒，截图函数没有回应（选择器 ${shown}）`, { selector: shown });
    const now = await ask(page, `(${RESTAMP})(${JSON.stringify(selector)}, ${win})`, Math.max(0, end - Date.now()) + 200, null);
    const same = now && !now.swapped && now.doc === stamp.doc && now.items.length === stamp.items.length && now.items.every((x, k) => x === stamp.items[k]);
    // 截完核对到截止时间之后才有结论：这一帧不采用，报超时（截止时间不因核对延长）
    if (Date.now() > end) throw late(`截图后的核对到截止时间才完成，那一帧没有采用`);
    if (same) return { images, frame: frame.v };
    // 指纹变了（或页面没回应、核对不了）：这一帧作废，记下第一个变了的位置，报超时时用
    // 现在比就绪时多出节点的，指向多出来的第一张；页面没回应的，地址写空
    // 截图窗口里匹配节点变动过（如临时加进一张又移走）：指向第一次变动的那张
    if (now?.swapped && now.doc === stamp.doc) { dropped = now.swapped; continue; }
    const j = !now || now.doc !== stamp.doc ? 0 : stamp.items.findIndex((x, k) => now.items[k] !== x), i = j >= 0 ? j : stamp.items.length;
    dropped = { i, src: now ? now.srcs[i] ?? now.srcs.at(-1) ?? '' : '' };
  }
}

async function check(page, selector, shown, { timeout, end, interval, showPath, stamped = false }) {
  let last = null;
  // 截帧路径上，加载失败的那张取证时每次等待（就绪探针、请求记录、取证核对）返回后先看截止时间：到点就不再接着取证或核对，
  // 直接报超时，不再多等下一次页面调用的余量（#111 第三次审查）。不截帧的路径不看，行为不变
  const overdue = r => {
    if (stamped && Date.now() >= end) throw new ImageNotReady('超时', `图片超时：等了 ${timeout} 毫秒，${where(shown, r.i, r.src, showPath)} 加载失败，核验到截止时间之后还在取证，没有采用`, { selector: shown, index: r.i, src: safeSrc(r.src, showPath) });
  };
  for (;;) {
    const left = end - Date.now();
    if (left <= 0) break;
    // 页面那头每轮都限时；万一调试通道本身卡住，这头也按剩余时间截断
    const r = await ask(page, `(${PROBE})(${JSON.stringify(selector)}, ${Math.max(0, left - 20)}${stamped ? ', true' : ''})`, left + 200, { state: 'stuck' });
    if (r.state === 'ready') {
      const images = r.images.map(x => ({ ...x, src: safeSrc(x.src, showPath) }));
      return stamped ? { images, stamp: r.stamp, win: r.win } : images;
    }
    if (r.state === 'broken') {
      overdue(r);
      // 核对页面上还是那个文档、那个节点、那次加载、仍然失败（返回第几张；-1 是变过；null 是页面没回应）
      const still = () => ask(page, `(${STILL_BROKEN})(${JSON.stringify(selector)}, ${JSON.stringify(r.doc)}, ${r.id}, ${r.gen}, ${JSON.stringify(r.key)}, ${r.seen}, ${r.peers})`, Math.max(0, end - Date.now()) + 200, null);
      // 取证：这个地址上、和这张图加载方式相同、能绑到这一次加载的请求。data: 地址不走网络，内容就在地址里，解不出就是解码失败
      let c = r.src.startsWith('data:') ? { reason: '解码失败', why: 'data: 地址的内容解不出图片' } : null;
      for (const until = Math.min(end, Date.now() + RECORD_WAIT); !c; await sleep(20)) {
        // 页面上同址同方式还有别的 img：不按这次加载筛，取这个地址的全部请求（见 attribute）
        const a = attribute(r, await page.imageRequests(r.src, r.peers ? undefined : { doc: r.doc, id: r.id, gen: r.gen, mode: r.mode }));
        overdue(r);
        // 等到上限还要等，就不再等了：按来源不足报，原因里写明缺什么
        if (!a.wait) c = a;
        else if (Date.now() >= until) c = { reason: '缺失', why: a.why };
        // 要接着等的，先看这张还在不在；换过就不再等，重查当前节点
        else { const k = await still(); overdue(r); if (!(k >= 0)) break; }
      }
      // 取证完核对：还是那个文档、那个节点、那次加载、仍然失败，才报；变过就作废这份证据，接着查当前节点
      const i = c && await still();
      if (c) overdue(r);
      if (c && i === null) { last = { state: 'stuck' }; continue; }
      if (c && i >= 0) throw new ImageNotReady(c.reason, `图片${c.reason}：${where(shown, i, r.src, showPath)}；${c.why}`, { selector: shown, index: i, src: safeSrc(r.src, showPath) });
      last = { state: 'pending', pending: [{ i: r.i, src: r.src, why: '检查途中节点被替换或重新加载' }] };
      continue;
    }
    if (r.state === 'fail') {
      throw new ImageNotReady(r.reason, `图片${r.reason}：${where(shown, r.i, r.src, showPath)}；${r.why}`, { selector: shown, index: r.i, src: safeSrc(r.src, showPath) });
    }
    last = r;
    await sleep(Math.min(interval, Math.max(0, end - Date.now())));
  }
  if (!last || last.state === 'none') throw new ImageNotReady('缺失', `图片缺失：等了 ${timeout} 毫秒，选择器 ${shown} 没有匹配到任何节点`, { selector: shown });
  if (last.state === 'stuck') throw new ImageNotReady('超时', `图片超时：等了 ${timeout} 毫秒，页面没有回应就绪检查（选择器 ${shown}）`, { selector: shown });
  const first = last.pending[0];
  const all = last.pending.map(x => `${where(shown, x.i, x.src, showPath)}（${x.why}）`).join('；');
  throw new ImageNotReady('超时', `图片超时：等了 ${timeout} 毫秒仍未就绪：${all}`, { selector: shown, index: first.i, src: safeSrc(first.src, showPath) });
}
