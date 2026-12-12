// 用本机的 Chrome 打开真页面来测：无头运行，经调试端口发真实的鼠标和键盘事件，不装任何依赖。
// 找不到 Chrome 就返回 null，测试跳过；CI 上必须有（见 pages.test.mjs），免得悄悄不跑。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CHROME = [process.env.CHROME_BIN, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(p => p && fs.existsSync(p)) ?? null;
const sleep = ms => new Promise(r => setTimeout(r, ms));

// offline：这些域名的请求一律拦掉（如在线字体），页面每次都用同样的替补，不看网络脸色。
// 用调试接口拦，不用 --host-resolver-rules：走代理时域名在代理那边解析，那个参数拦不住（2026-12-12 实测）
export async function openPage(t, { width = 1440, height = 900, motion = false, offline = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paios-chrome-'));
  const proc = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--no-sandbox', '--hide-scrollbars', ...(motion ? [] : ['--force-prefers-reduced-motion']), 'about:blank'], { stdio: 'ignore', detached: true });
  t.after(async () => {
    // Chrome 有一串子进程，只关主进程的话它们还会往临时目录里写：连同整组一起关，再等目录删得掉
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
