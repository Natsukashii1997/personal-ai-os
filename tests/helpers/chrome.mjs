// 用本机的 Chrome 打开真页面来测：无头运行，经调试端口发真实的鼠标和键盘事件，不装任何依赖。
// 找不到 Chrome 就返回 null，测试跳过；CI 上必须有（见 pages.test.mjs），免得悄悄不跑。
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 首选不是日常 Chrome 的无头内核（Playwright 装过的 chrome-headless-shell）：用日常那个 Chrome 时，
// 测试漏关的无头实例会被系统当成「正在运行的 Chrome」，之后点链接都送进这个看不见的实例里。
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
export const CHROME = [process.env.CHROME_BIN, headlessShell(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(p => p && fs.existsSync(p)) ?? null;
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

// offline：这些域名的请求一律拦掉（如在线字体），页面每次都用同样的替补，不看网络脸色。
// 用调试接口拦，不用 --host-resolver-rules：走代理时域名在代理那边解析，那个参数拦不住（2026-12-12 实测）
export async function openPage(t, { width = 1440, height = 900, motion = false, offline = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), PREFIX));
  fs.writeFileSync(path.join(dir, MARK), '');
  const proc = guarded(CHROME, [...HEADLESS, '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--no-sandbox', '--hide-scrollbars', ...(motion ? [] : ['--force-prefers-reduced-motion']), 'about:blank']);
  t.after(async () => {
    // Chrome 有一串子进程，只关主进程的话它们还会往临时目录里写：连同看门的 shell 整组一起关，再等目录删得掉
    const gone = proc.exitCode !== null || proc.signalCode !== null ? null : new Promise(r => proc.once('exit', r));
    try { process.kill(-proc.pid, 'SIGKILL'); } catch { /* 已经自己退了 */ }
    await gone;
    for (let i = 0; ; i += 1) { try { fs.rmSync(dir, { recursive: true, force: true }); return; } catch (err) { if (i === 50) throw err; await sleep(100); } }
  });
  const portFile = path.join(dir, 'DevToolsActivePort');
  let target;
  for (let i = 0; i < 450 && !target; i += 1) {
    await sleep(100);
    try { target = (await (await fetch(`http://127.0.0.1:${fs.readFileSync(portFile, 'utf8').split('\n')[0]}/json`)).json()).find(x => x.type === 'page'); } catch { /* 还没起来 */ }
  }
  if (!target) throw new Error('Chrome 45 秒没起来');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  const waiting = new Map(), errors = [];
  // Chrome 自己发出的图片请求：每个请求经过的地址（含跳转）、加载方式、收到的状态码、失败原因，按完成先后记下最近 500 个。
  // 图片就绪检查（image-ready.mjs）判「缺失」还是「解码失败」只认这里，不另外再取一次（另取的结果可能和 Chrome 收到的不一样）。
  // 加载方式 mode：'cors'（img 带 crossorigin）或 'no-cors'（普通 img）。同一地址两种方式是两次请求、结果可以不同，按方式分开才不会张冠李戴。
  // 以网络层实际发出的 Sec-Fetch-Mode 为准（http/https 有）；file: 没有这一项，看请求头里有没有 Origin（实测带 crossorigin 才有）。
  // 请求头只拿来定 mode，不保存任何头、Cookie 或正文。
  const inflight = new Map(), finished = [], early = new Map();
  const bare = u => String(u).split('#')[0];
  const header = (h, name) => Object.entries(h ?? {}).find(([k]) => k.toLowerCase() === name)?.[1];
  const settle = (id, error) => { const r = inflight.get(id); if (!r) return; inflight.delete(id); r.error = error; finished.push(r); if (finished.length > 500) finished.shift(); };
  const network = (method, p) => {
    if (method === 'Network.requestWillBeSent' && p.type === 'Image') {
      const r = inflight.get(p.requestId);
      if (r) r.urls.push(bare(p.request.url));
      else { inflight.set(p.requestId, { id: p.requestId, urls: [bare(p.request.url)], mode: early.get(p.requestId) ?? (header(p.request.headers, 'origin') === undefined ? 'no-cors' : 'cors'), status: 0, error: '' }); early.delete(p.requestId); }
    }
    else if (method === 'Network.requestWillBeSentExtraInfo') {
      const mode = header(p.headers, 'sec-fetch-mode');
      if (!mode) return;
      const r = inflight.get(p.requestId) ?? finished.findLast(x => x.id === p.requestId);
      // 这条网络层信息可能比 requestWillBeSent 先到：先存着，最多留 500 条（别的类型的请求也会来）
      if (r) r.mode = mode; else { early.set(p.requestId, mode); if (early.size > 500) early.delete(early.keys().next().value); }
    }
    else if (method === 'Network.responseReceived' && inflight.has(p.requestId)) inflight.get(p.requestId).status = p.response.status;
    else if (method === 'Network.loadingFinished') settle(p.requestId, '');
    else if (method === 'Network.loadingFailed') settle(p.requestId, [p.errorText, p.blockedReason, p.corsErrorStatus && `CORS：${p.corsErrorStatus.corsError}`].filter(Boolean).join('，'));
  };
  let seq = 0;
  ws.onmessage = m => {
    const d = JSON.parse(m.data);
    if (d.id) { const [ok, no] = waiting.get(d.id); waiting.delete(d.id); if (d.error) no(new Error(d.error.message)); else ok(d.result); } else if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text);
    else if (d.method?.startsWith('Network.')) network(d.method, d.params);
  };
  const send = (method, params = {}) => new Promise((ok, no) => { seq += 1; waiting.set(seq, [ok, no]); ws.send(JSON.stringify({ id: seq, method, params })); });
  const run = async expression => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  await send('Page.enable');
  await send('Runtime.enable');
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
  const spot = s => run(`(() => { const e = document.querySelector(${q(s)}); if (!e) return null; e.scrollIntoView({ block: 'center', behavior: 'instant' }); const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, hit = document.elementFromPoint(x, y); return { x, y, off: e.disabled === true, hit: !!hit && e.contains(hit) }; })()`);
  const mouse = (type, p) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, ...(type === 'mouseMoved' ? {} : { button: 'left', clickCount: 1 }) });
  // 真的点：先把鼠标移过去（侧栏要悬停才展开），等它露出来、没被挡住、不是灰的，再按下
  const click = async s => {
    await until(`能点到 ${s}`, async () => { const p = await spot(s); if (!p) return false; await mouse('mouseMoved', p); return p.hit && !p.off; });
    const p = await spot(s);
    await mouse('mousePressed', p);
    await mouse('mouseReleased', p);
  };
  return {
    run, has, text, until, click, mouse, errors,
    // 从某个地址发起的图片请求（跳转前的第一个地址就是它）：done 是已完成的，先完成的在前；open 是还没完成的。
    // 每条 { urls, mode, status, error }，status 0 表示没收到响应。返回的是拷贝，之后的记录不会改到它
    imageRequests: url => {
      const mine = r => r.urls[0] === bare(url), copy = ({ id, ...r }) => ({ ...r, urls: [...r.urls] });
      return { done: finished.filter(mine).map(copy), open: [...inflight.values()].filter(mine).map(copy) };
    },
    type: s => send('Input.insertText', { text: s }),
    value: s => run(`document.querySelector(${q(s)}).value`),
    // ready：页面读完的标志，默认是真工作台的项目名出来了；打开定稿页这类别的页面时换成它自己的
    go: async (to, ready = `!!document.querySelector('#projName')?.textContent`) => { await send('Page.navigate', { url: 'about:blank' }); await until('空白页', () => run(`location.href === 'about:blank'`)); await send('Page.navigate', { url: to }); await until('页面读完', () => run(`document.readyState === 'complete' && ${ready}`)); },
    // 切走标签页再回来会马上刷新一次，不用干等定时器
    refresh: async () => { await run(`document.dispatchEvent(new Event('visibilitychange'))`); await sleep(400); },
    // 截当前窗口里看到的样子（页面自己滚过也照实截）
    shot: async () => Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'),
    file: async (s, file) => { const { root } = await send('DOM.getDocument'); const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: s }); await send('DOM.setFileInputFiles', { nodeId, files: [file] }); },
  };
}
