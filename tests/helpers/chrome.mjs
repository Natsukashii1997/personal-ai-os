// 用本机的 Chrome 打开真页面来测：无头运行，经调试端口发真实的鼠标和键盘事件，不装任何依赖。
// 找不到 Chrome 就返回 null，测试跳过；CI 上必须有（见 pages.test.mjs），免得悄悄不跑。
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 首选不是日常 Chrome 的无头内核（Playwright 装过的 chrome-headless-shell）：用日常那个 Chrome 时，
// 测试漏关的无头实例会被系统当成「正在运行的 Chrome」，之后点链接都送进这个看不见的实例里。
const headlessShell = () => {
  const root = [path.join(os.homedir(), 'Library/Caches/ms-playwright'), path.join(os.homedir(), '.cache/ms-playwright')].find(d => fs.existsSync(d));
  if (!root) return null;
  const builds = fs.readdirSync(root).filter(n => /^chromium_headless_shell-\d+$/.test(n)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  for (const b of builds) for (const sub of fs.readdirSync(path.join(root, b))) {
    const bin = path.join(root, b, sub, 'chrome-headless-shell');
    if (fs.existsSync(bin)) return bin;
  }
  return null;
};
export const CHROME = [process.env.CHROME_BIN, headlessShell(), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(p => p && fs.existsSync(p)) ?? null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const PREFIX = 'paios-chrome-';

// 收拾以前被打断的测试留下的：父进程已经没了的测试 Chrome 整组关掉；没有进程在用、10 分钟没动的配置目录删掉。
// 只认命令行里带本文件配置目录前缀的进程，别的会话正在跑的测试父进程还活着，不会被碰。
const sweep = () => {
  let rows;
  try { rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,pgid=,args='], { encoding: 'utf8' }).split('\n'); } catch { return; }
  const inUse = new Set();
  for (const row of rows) {
    const m = row.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/), dir = m?.[4].match(new RegExp(`--user-data-dir=(\\S*${PREFIX}\\w+)`))?.[1];
    if (!dir) continue;
    if (Number(m[2]) !== 1) { inUse.add(dir); continue; }
    try { process.kill(-Number(m[3]), 'SIGKILL'); } catch { try { process.kill(Number(m[1]), 'SIGKILL'); } catch { /* 已经退了 */ } }
  }
  for (const name of fs.readdirSync(os.tmpdir()).filter(n => n.startsWith(PREFIX))) {
    const dir = path.join(os.tmpdir(), name);
    try { if (!inUse.has(dir) && Date.now() - fs.statSync(dir).mtimeMs > 600_000) fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 别人刚删或还在写，下次再收 */ }
  }
};
if (CHROME) sweep();

// 看门：Chrome 不直接由测试进程起，而是由一个小 shell 带着起。测试进程一没（Ctrl-C、超时被杀、强杀，t.after 来不及跑），
// 它一秒内把整组 Chrome 关掉；Chrome 自己退了也一样收尾。
const GUARD = 'p=$PPID; "$@" & c=$!; while kill -0 "$p" 2>/dev/null && kill -0 "$c" 2>/dev/null; do sleep 1; done; kill -9 0';

// offline：这些域名的请求一律拦掉（如在线字体），页面每次都用同样的替补，不看网络脸色。
// 用调试接口拦，不用 --host-resolver-rules：走代理时域名在代理那边解析，那个参数拦不住（2026-12-12 实测）
export async function openPage(t, { width = 1440, height = 900, motion = false, offline = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), PREFIX));
  const proc = spawn('/bin/sh', ['-c', GUARD, 'paios-chrome-guard', CHROME, '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--no-sandbox', '--hide-scrollbars', ...(motion ? [] : ['--force-prefers-reduced-motion']), 'about:blank'], { stdio: 'ignore', detached: true });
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
  let seq = 0;
  ws.onmessage = m => {
    const d = JSON.parse(m.data);
    if (d.id) { const [ok, no] = waiting.get(d.id); waiting.delete(d.id); if (d.error) no(new Error(d.error.message)); else ok(d.result); } else if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text);
  };
  const send = (method, params = {}) => new Promise((ok, no) => { seq += 1; waiting.set(seq, [ok, no]); ws.send(JSON.stringify({ id: seq, method, params })); });
  const run = async expression => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  await send('Page.enable');
  await send('Runtime.enable');
  if (offline.length) { await send('Network.enable'); await send('Network.setBlockedURLs', { urls: offline.map(h => `*://${h}/*`) }); }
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
