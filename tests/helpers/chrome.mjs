// 用无头浏览器打开真页面来测：经调试端口发真实的鼠标和键盘事件，不装任何依赖。
// 找不到就返回 null，测试跳过，并提示怎么装；CI 上必须有（见 pages.test.mjs），免得悄悄不跑。
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LOAD_BINDING, pageRecorder } from './image-ready.mjs';

// 只用不是日常 Chrome 的无头内核（Playwright 装过的 chrome-headless-shell），macOS 上找不到也不退回日常 Chrome：用日常那个时，
// 无头实例会被系统当成「正在运行的 Chrome」，之后点链接都送进这个看不见的实例里，它退出时还会弹「已不能再打开」（agent-kit 全局坑 G-55）。
// /usr/bin 下的两个给 Linux 的 CI 用。
// 缓存位置照 Playwright 的规则：设了 PLAYWRIGHT_BROWSERS_PATH 就只看它（0 表示装在项目依赖里，本仓库没有依赖，不看）；
// 否则按系统只看一处：macOS 看 ~/Library/Caches，其他看 XDG_CACHE_HOME（默认 ~/.cache），免得在 Linux 上挑中别的系统的缓存。
const playwrightRoots = () => {
  const custom = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (custom) return custom === '0' ? [] : [custom];
  return [process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Caches/ms-playwright') : path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'ms-playwright')];
};
const headlessShell = () => {
  for (const root of playwrightRoots().filter(d => fs.existsSync(d))) {
    const builds = fs.readdirSync(root).filter(n => /^chromium_headless_shell-\d+$/.test(n)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
    for (const b of builds) for (const sub of fs.readdirSync(path.join(root, b))) {
      const bin = path.join(root, b, sub, 'chrome-headless-shell');
      if (fs.existsSync(bin)) return bin;
    }
  }
  return null;
};
export const CHROME = [process.env.CHROME_BIN, headlessShell(), '/usr/bin/google-chrome', '/usr/bin/chromium'].find(p => p && fs.existsSync(p)) ?? null;
if (!CHROME) console.error('找不到无头浏览器，页面测试会跳过。先运行 npx playwright install chromium-headless-shell，或用 CHROME_BIN 指定');
const sleep = ms => new Promise(r => setTimeout(r, ms));
export const PREFIX = 'paios-chrome-';
// chrome-headless-shell 本身就是无头的另一套实现，不认 --headless=new；只有完整 Chrome 才加这个参数
const HEADLESS = CHROME?.endsWith('chrome-headless-shell') ? [] : ['--headless=new'];

// 本文件建的配置目录里放一个标记文件，收拾时只认带它的，不碰同名前缀的别人的目录。
export const MARK = '.paios-test-chrome';

// 收拾以前被打断的测试留下的配置目录（进程由下面的看门 shell 关，这里不杀任何进程）：
// 只删 带标记文件、是真目录不是链接、没有任何进程命令行在用、10 分钟没动的；看不了进程列表就一个都不删。
export const sweep = () => {
  let args;
  try { args = execFileSync('ps', ['-A', '-o', 'args='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }); } catch { return; }
  for (const name of fs.readdirSync(os.tmpdir()).filter(n => n.startsWith(PREFIX))) {
    const dir = path.join(os.tmpdir(), name);
    try {
      const st = fs.lstatSync(dir);
      if (!st.isDirectory() || !fs.existsSync(path.join(dir, MARK)) || args.includes(`--user-data-dir=${dir}`) || Date.now() - st.mtimeMs < 600_000) continue;
      fs.rmSync(dir, { recursive: true, force: true });
    } catch { /* 别人刚删或还在写，下次再收 */ }
  }
};
if (CHROME) sweep();

// 看门：Chrome 不直接由测试进程起，而是由一个小 shell 带着起。测试进程一没（Ctrl-C、超时被杀、强杀，t.after 来不及跑），
// 它一秒内把整组关掉；Chrome 自己退了也一样收尾。
// 测试进程的编号由参数传进来，每次都核对「我现在的父进程还是它」：测试进程在 shell 起来前就死了时，
// shell 读到的父进程已经换成系统进程，这时一个都不起直接退出；编号被别的进程复用也认不错。
export const GUARD = 'p=$1; shift; own() { [ "$(ps -o ppid= -p $$ 2>/dev/null | tr -d " ")" = "$p" ]; }; own || exit 0; "$@" & c=$!; while own && kill -0 "$c" 2>/dev/null; do sleep 1; done; kill -9 0';
export const guarded = (cmd, args) => spawn('/bin/sh', ['-c', GUARD, 'paios-chrome-guard', String(process.pid), cmd, ...args], { stdio: 'ignore', detached: true });

// 启动参数单独导出，测试直接核对。
// --use-mock-keychain、--password-store=basic：不碰系统钥匙串。用 CHROME_BIN 指定完整版 Chromium（如 Playwright 缓存里的
// Google Chrome for Testing）时，不带这两项在 macOS 上一启动就弹「Chromium Safe Storage」钥匙串密码框（#131）。Playwright 自己启动时也带前一项。
export const launchArgs = ({ dir, motion = false }) => [...HEADLESS, '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--no-sandbox', '--use-mock-keychain', '--password-store=basic', '--hide-scrollbars', ...(motion ? [] : ['--force-prefers-reduced-motion']), 'about:blank'];

// 给 Chrome 发调试命令、等回音。到点没回就报错，写明是哪个命令；连接断了，在等的全部马上报错。
// 没有时限的话，Chrome 少回一次，整份检查就一直挂到被掐，日志里也看不出卡在哪一步（#202）
export function replies(post, ms = 60_000) {
  const waiting = new Map();
  let seq = 0, gone = '';
  const end = (id, how, v) => { const w = waiting.get(id); if (!w) return; waiting.delete(id); clearTimeout(w.timer); w[how](v); };
  return {
    send(method, params = {}) {
      const id = ++seq;
      const p = new Promise((ok, no) => {
        if (gone) { no(new Error(`${gone}，${method} 没发出去`)); return; }
        waiting.set(id, { ok, no, method, timer: setTimeout(() => end(id, 'no', new Error(`Chrome ${ms / 1000} 秒没回：${method}${params.expression ? `（${String(params.expression).slice(0, 120)}）` : ''}`)), ms) });
        post(JSON.stringify({ id, method, params }));
      });
      p.catch(() => {}); // 测试先失败收场时，在等的没人接，不另外报一次
      return p;
    },
    // 已经报过超时的又回来了：不理
    got: d => end(d.id, ...(d.error ? ['no', new Error(d.error.message)] : ['ok', d.result])),
    lost: why => { gone = why; for (const [id, w] of [...waiting]) end(id, 'no', new Error(`${why}，在等 ${w.method}`)); },
  };
}

// 取页面的调试地址、建连接，也都有时限：对方收了连接却不回话时不干等
export const askPage = async (port, ms = 5000) => (await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(ms) })).json()).find(x => x.type === 'page');
export const connect = (url, ms = 15_000) => new Promise((resolve, reject) => {
  const ws = new WebSocket(url), late = setTimeout(() => { reject(new Error(`${ms / 1000} 秒没连上 Chrome 的调试接口`)); ws.close(); }, ms);
  ws.onopen = () => { clearTimeout(late); resolve(ws); };
  ws.onerror = () => { clearTimeout(late); reject(new Error('连不上 Chrome 的调试接口')); };
});

// imageRecords：图片请求记录的上限（已完成、在途各这么多条），见下文；只有测上限时才调小。
// offline：这些域名的请求一律拦掉（如在线字体），页面每次都用同样的替补，不看网络脸色。
// 用调试接口拦，不用 --host-resolver-rules：走代理时域名在代理那边解析，那个参数拦不住（2026-12-12 实测）
export async function openPage(t, { width = 1440, height = 900, motion = false, offline = [], imageRecords = 500, patience } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), PREFIX));
  fs.writeFileSync(path.join(dir, MARK), '');
  const proc = guarded(CHROME, launchArgs({ dir, motion }));
  t.after(async () => {
    // Chrome 有一串子进程，只关主进程的话它们还会往临时目录里写：连同看门的 shell 整组一起关，再等目录删得掉
    const gone = proc.exitCode !== null || proc.signalCode !== null ? null : new Promise(r => proc.once('exit', r));
    try { process.kill(-proc.pid, 'SIGKILL'); } catch { /* 已经自己退了 */ }
    await gone;
    for (let i = 0; ; i += 1) { try { fs.rmSync(dir, { recursive: true, force: true }); return; } catch (err) { if (i === 50) throw err; await sleep(100); } }
  });
  const portFile = path.join(dir, 'DevToolsActivePort');
  let target;
  for (const end = Date.now() + 45_000; Date.now() < end && !target;) {
    await sleep(100);
    try { target = await askPage(fs.readFileSync(portFile, 'utf8').split('\n')[0]); } catch { /* 还没起来 */ }
  }
  if (!target) throw new Error('Chrome 45 秒没起来');
  const ws = await connect(target.webSocketDebuggerUrl);
  const { send, got, lost: dropped } = replies(x => ws.send(x), patience), errors = [];
  ws.onclose = () => dropped('和 Chrome 的连接断了');
  // Chrome 自己发出的图片请求：加载方式、收到的状态码、失败原因，按完成先后记下。
  // 图片就绪检查（image-ready.mjs）判「缺失」还是「解码失败」只认这里，不另外再取一次（另取的结果可能和 Chrome 收到的不一样）。
  // 加载方式 mode：'cors'（img 带 crossorigin）或 'no-cors'（普通 img）。同一地址两种方式是两次请求、结果可以不同，按方式分开才不会张冠李戴。
  // 以网络层实际发出的 Sec-Fetch-Mode 为准（http/https 有）；file: 没有这一项，看请求头里有没有 Origin（实测带 crossorigin 才有）。
  // 不留原始地址：只留发起地址（去掉片段）的 SHA-256 摘要当匹配键，跳转后的地址不记；请求头只拿来定 mode，不保存任何头、Cookie 或正文。
  // 有界：已完成和在途的各最多 imageRecords 条，超出丢最早的，并把丢过记录的匹配键记下（也有上限，再超就当作全部不全），
  // 就绪检查查到这些键时按「来源不足」报，不拿剩下的记录冒认。主框架换了文档就清空（页面里的加载记录也是每个文档重来）。
  // 加载记录：页面里每张图每次加载开始（start）、落定（end）时经 binding 报来 { 文档标记, 节点编号, 第几次加载 }（见 image-ready.mjs 的 pageRecorder），
  // 这里记下那一刻已完成的图片请求数（每条已完成记录带完成序号 seq）。这次加载用的请求一定在开始之后、落定之前完成，
  // 就绪检查只在 seq 落在这两个数之间的请求里找，不按次数或先后配对。开始记录同一次加载只留最早那一声。
  // 只存这三样和一个数，开始、落定各最多 imageRecords 条，超出丢最早的（丢了开始只是少个下界，丢了落定就当没有绑定证据）。
  // 插进文档引起的开始（how 为 insert）不一定早于这次取图（解析器、预加载扫描器在插入前就取了），另记那一刻已发出的图片请求数，
  // 查的时候核对：那一刻同址同方式有请求在途，才当下界用；没有在途的，那一刻是 loading=lazy（lazy）也当下界用（请求插入之后才发），
  // 否则不用下界（见 image-ready.mjs 开头）。
  const inflight = new Map(), finished = [], early = new Map(), byKey = new Map(), lost = new Set(), started = new Map(), settled = new Map();
  let lostAll = false, completed = 0, sent = 0;
  const keyOf = u => createHash('sha256').update(String(u).split('#')[0]).digest('hex');
  const header = (h, name) => Object.entries(h ?? {}).find(([k]) => k.toLowerCase() === name)?.[1];
  const bucket = k => { if (!byKey.has(k)) byKey.set(k, { done: [], open: new Set() }); return byKey.get(k); };
  const tidy = k => { const b = byKey.get(k); if (b && !b.done.length && !b.open.size) byKey.delete(k); };
  const lose = k => { if (lostAll) return; lost.add(k); if (lost.size > imageRecords) { lost.clear(); lostAll = true; } };
  const reset = () => { inflight.clear(); finished.length = 0; early.clear(); byKey.clear(); lost.clear(); lostAll = false; started.clear(); settled.clear(); };
  const loadKey = ({ doc, id, gen }) => `${doc}:${id}:${gen}`;
  const landed = payload => {
    let v;
    try { v = JSON.parse(payload); } catch { return; }
    if (typeof v?.doc !== 'string' || v.doc.length > 64 || !Number.isInteger(v.id) || !Number.isInteger(v.gen) || !['start', 'end'].includes(v.at)) return;
    if (v.how !== undefined && !['change', 'insert'].includes(v.how)) return;
    if (v.lazy !== undefined && v.lazy !== true) return;
    // 开始那一声的 gen 是当时已落定的次数，这次加载落定后是 gen + 1
    const [map, k] = v.at === 'start' ? [started, loadKey({ ...v, gen: v.gen + 1 })] : [settled, loadKey(v)];
    if (map === started && started.has(k)) return;
    map.delete(k); map.set(k, map === started ? { at: completed, sent, insert: v.how === 'insert', lazy: v.how === 'insert' && v.lazy === true } : completed);
    if (map.size > imageRecords) map.delete(map.keys().next().value);
  };
  const settle = (id, error) => {
    const r = inflight.get(id);
    if (!r) return;
    inflight.delete(id); r.error = error; r.seq = ++completed; finished.push(r);
    const b = bucket(r.key); b.open.delete(r); b.done.push(r);
    // 同一匹配键下也是先完成的在前，最早那条一定在它自己那一格的最前面
    if (finished.length > imageRecords) { const old = finished.shift(); byKey.get(old.key)?.done.shift(); lose(old.key); tidy(old.key); }
  };
  const network = (method, p) => {
    if (method === 'Network.requestWillBeSent' && p.type === 'Image') {
      // 同一个请求跳转时会再来一次，只认第一次（发起地址）
      if (inflight.has(p.requestId)) return;
      // sent：第几个发出的图片请求（核对插入引起的开始用）
      const r = { id: p.requestId, key: keyOf(p.request.url), mode: early.get(p.requestId) ?? (header(p.request.headers, 'origin') === undefined ? 'no-cors' : 'cors'), status: 0, error: '', sent: ++sent };
      early.delete(p.requestId);
      inflight.set(p.requestId, r); bucket(r.key).open.add(r);
      // 挂着不回的请求也不能无限攒：超出就丢最早的在途记录
      if (inflight.size > imageRecords) { const [oldId, old] = inflight.entries().next().value; inflight.delete(oldId); byKey.get(old.key)?.open.delete(old); lose(old.key); tidy(old.key); }
    }
    else if (method === 'Network.requestWillBeSentExtraInfo') {
      const mode = header(p.headers, 'sec-fetch-mode');
      if (!mode) return;
      const r = inflight.get(p.requestId) ?? finished.findLast(x => x.id === p.requestId);
      // 这条网络层信息可能比 requestWillBeSent 先到：先存着，最多留 imageRecords 条（别的类型的请求也会来）
      if (r) r.mode = mode; else { early.set(p.requestId, mode); if (early.size > imageRecords) early.delete(early.keys().next().value); }
    }
    else if (method === 'Network.responseReceived' && inflight.has(p.requestId)) inflight.get(p.requestId).status = p.response.status;
    else if (method === 'Network.loadingFinished') settle(p.requestId, '');
    else if (method === 'Network.loadingFailed') settle(p.requestId, [p.errorText, p.blockedReason, p.corsErrorStatus && `CORS：${p.corsErrorStatus.corsError}`].filter(Boolean).join('，'));
  };
  ws.onmessage = m => {
    const d = JSON.parse(m.data);
    if (d.id) got(d); else if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text);
    else if (d.method?.startsWith('Network.')) network(d.method, d.params);
    else if (d.method === 'Page.frameNavigated' && !d.params.frame.parentId) reset();
    else if (d.method === 'Runtime.bindingCalled' && d.params.name === LOAD_BINDING) landed(d.params.payload);
  };
  const run = async expression => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  await send('Page.enable');
  // 每个新文档一开头就装上页面里的图片加载记录（不记地址），每次加载落定经 binding 报到这里，见上文 settled
  await send('Runtime.enable');
  await send('Runtime.addBinding', { name: LOAD_BINDING });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: pageRecorder() });
  await send('Network.enable');
  if (offline.length) await send('Network.setBlockedURLs', { urls: offline.map(h => `*://${h}/*`) });
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });

  const q = JSON.stringify;
  const has = s => run(`!!document.querySelector(${q(s)})`);
  const text = s => run(`document.querySelector(${q(s)})?.textContent ?? ''`);
  // 等到条件成立；到点还不成立就报出在等什么
  const until = async (what, cond, ms = 10_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await cond()) return;
    throw new Error(`等了 ${ms / 1000} 秒还没有：${what}`);
  };
  const spot = s => run(`(() => { const e = document.querySelector(${q(s)}); if (!e) return null; e.scrollIntoView({ block: 'center', behavior: 'instant' }); const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, hit = document.elementFromPoint(x, y); return { x, y, off: e.disabled === true, hit: !!hit && e.contains(hit), styled: [...(e.closest('dialog')?.querySelectorAll('link[rel=stylesheet]') ?? [])].every(l => l.sheet) }; })()`);
  const mouse = (type, p) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, ...(type === 'mouseMoved' ? {} : { button: 'left', clickCount: 1 }) });
  // 真的点：先把鼠标移过去（侧栏要悬停才展开），等它露出来、没被挡住、不是灰的，再按下
  // 弹窗自带的样式表打开时才加载，生效那一下按钮会挪走：等它加载完再量位置，不然会点空（#190）
  const click = async s => {
    await until(`能点到 ${s}`, async () => { const p = await spot(s); if (!p) return false; await mouse('mouseMoved', p); return p.hit && !p.off && p.styled; });
    const p = await spot(s);
    await mouse('mousePressed', p);
    await mouse('mouseReleased', p);
  };
  return {
    run, has, text, until, click, mouse, errors,
    // 从某个地址发起的图片请求：done 是已完成的，先完成的在前；open 是还没完成的；lossy 表示这个地址的记录超出上限丢过。
    // 给了 load（{ doc, id, gen, mode }，某张图的某次加载和它的加载方式）且有它的落定记录时 bound 为真，done 只含它开始之后（有可用的开始记录时）、落定之前完成的请求。
    // 每条 { mode, status, error }，status 0 表示没收到响应，不含地址。只查这个地址自己那一格，返回的是拷贝
    imageRequests: (url, load) => {
      const k = keyOf(url), b = byKey.get(k), copy = ({ mode, status, error }) => ({ mode, status, error });
      const upTo = load ? settled.get(loadKey(load)) : undefined, bound = upTo !== undefined, st = bound ? started.get(loadKey(load)) : undefined;
      let from = st?.at || 0;
      if (st?.insert) {
        // 那一刻同址同方式有请求在途（已发出、还没完成；没完成的没有 seq）。没有就是这张的请求可能早已完成，也可能还没发。
        // Chrome 同一页面里同址同方式的在途请求会共用（2026-12-14 实测，响应头带 no-store 也共用），这张的请求若早已完成，
        // 在途的只能是它完成之后才另发的：要在插入前发出、插入时还在途、又赶在这张落定前完成，才会认错，窗口极窄，见 CURRENT.md 遗留
        const live = b ? [...b.done, ...b.open].filter(x => x.mode === load.mode && x.sent <= st.sent && !(x.seq <= st.at)) : [];
        // 还没发：那一刻是 loading=lazy 的图，请求要等插入之后才发（Chrome 实测，见 image-ready.mjs 开头），照用这个下界。
        // 那一刻没有在途的，之前发出的同址同方式请求都已完成，下界之后完成的就是插入之后才发出的；一条都没有就报分不清，不退回看以前的
        if (!live.length && !st.lazy) from = 0;
      }
      const done = b ? b.done.filter(x => !bound || (x.seq > from && x.seq <= upTo)) : [];
      return { done: done.map(copy), open: b ? [...b.open].map(copy) : [], lossy: lostAll || lost.has(k), bound };
    },
    type: s => send('Input.insertText', { text: s }),
    value: s => run(`document.querySelector(${q(s)}).value`),
    // ready：页面读完的标志，默认是真工作台的项目名出来了；打开定稿页这类别的页面时换成它自己的
    go: async (to, ready = `!!document.querySelector('#projName')?.textContent`) => { await send('Page.navigate', { url: 'about:blank' }); await until('空白页', () => run(`location.href === 'about:blank'`)); await send('Page.navigate', { url: to }); await until('页面读完', () => run(`document.readyState === 'complete' && ${ready}`), 40_000); },
    // 切走标签页再回来会马上刷新一次，不用干等定时器
    refresh: async () => { await run(`document.dispatchEvent(new Event('visibilitychange'))`); await sleep(400); },
    // 截当前窗口里看到的样子（页面自己滚过也照实截）
    shot: async () => Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'),
    file: async (s, file) => { const { root } = await send('DOM.getDocument'); const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: s }); await send('DOM.setFileInputFiles', { nodeId, files: [file] }); },
  };
}
