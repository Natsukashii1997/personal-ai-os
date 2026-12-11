#!/usr/bin/env node
// 释放 Claude 桌面应用里闲置会话的后台进程（每个连同插件服务常驻约 0.8GB；应用自带的回收在本机基本不出手，见 issue #45）。
// 只停下面每一条都满足的会话，停的只是进程：会话记录、侧栏位置、PR 都不动，下次有人发消息时应用按记录重新拉起。
//   1. 由 Claude 桌面应用拉起：父进程是应用的启动外壳、祖父进程是应用本身（终端里自己开的 claude 不碰），也不是运行本脚本的那个会话；
//   2. 这一轮已经结束：记录里最后一条消息是 AI 的正常收尾（end_turn）。卡在工具调用中间的会话一停，
//      正在做的那一步被硬切断、结果不明（2026-12-08 实测，docs/LESSONS.md L-09），所以绝不碰；记录末尾看不懂的也不碰；
//   3. 记录（含子代理记录）超过 --idle-hours 小时（默认 2，最少 1）没写入；
//   4. 没有还在跑的后台活：名下没有终端子进程（后台命令、监视器都靠它跑）；记录里启动过的后台子代理、工作流都已收到结束通知；
//      定时唤醒（/loop）已过点；没建过会话内定时任务（CronCreate）。
// 停之前核两遍：进程还是原来那个（命令行一字不差、启动时刻对得上），记录的大小和修改时间都没变；否则这次不停。
// 停后等主进程和名下子进程都退出，不强杀。
// 用法：
//   node scripts/idle-sessions.mjs [--idle-hours N]          只列出会停哪些、留哪些和原因，不动手
//   node scripts/idle-sessions.mjs --apply [--idle-hours N]  真停；有会话停失败（含名下子进程没退出）时退出码 1
//   node scripts/idle-sessions.mjs install|uninstall|status  每 30 分钟自动跑一次 --apply（launchd，cn.personal-ai-os.idle-sessions）
// 日志：~/Library/Application Support/personal-ai-os/logs/idle-sessions.log
// 测试用环境变量：IDLE_SESSIONS_PROJECTS_DIR、IDLE_SESSIONS_LAUNCHCTL、IDLE_SESSIONS_LAUNCHCTL_TIMEOUT_MS、IDLE_SESSIONS_LAUNCH_AGENTS_DIR、
//   IDLE_SESSIONS_LOG_DIR、IDLE_SESSIONS_RETRY_MS、IDLE_SESSIONS_TEST_FAULT
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const LABEL = 'cn.personal-ai-os.idle-sessions';
export const INTERVAL_SECONDS = 1800;
const APP_COMM = /\/Claude\.app\/Contents\/MacOS\/Claude$/;
const WRAP_COMM = /\/Claude\.app\/Contents\/Helpers\/disclaimer$/;
const SESSION_COMM = /\/claude\.app\/Contents\/MacOS\/claude$/;
const SESSION_ID = /--(?:resume|session-id)[= ]([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/;
const SHELLS = new Set(['zsh', 'bash', 'sh', 'fish', 'dash', 'tcsh', 'csh', 'ksh', 'pwsh', 'powershell']);
// 监视器（Monitor）单次最长 30 分钟，WebSocket 方式没有子进程可看；阈值不低于 1 小时，记录 1 小时没动时它必然已经结束
export const MIN_IDLE_HOURS = 1;
// 跑在会话进程内部的后台活（后台子代理、工作流）没有子进程可看，只能按记录里「启动 / 结束通知」配对判断。
// 后台命令和监视器是会话进程底下的真实子进程，以「有没有终端子进程」为准：它们的结束通知并不总会写进记录
// （2026-12-08 实测：一个会话两条后台测试 14:42、14:55 就跑完了，记录里始终没有结束通知）。
// 启动语句只认后台工具返回结果的开头，正文里引用的不算
const TASK_STARTS = [
  /^Async agent launched successfully\.[\s\S]*?agentId: ([\w-]+)/,
  /^Workflow launched in background\. Task ID: ([\w-]+)/,
];
const TASK_END = /^<task-notification>\s*<task-id>([\w-]+)<\/task-id>[\s\S]*?<status>(completed|failed|stopped|killed)<\/status>/;
const WAKEUP_GRACE_MS = 10 * 60000;
const TAIL_BYTES = 512 * 1024;
const HOME = os.homedir();
const env = process.env;
const PROJECTS_DIR = env.IDLE_SESSIONS_PROJECTS_DIR || path.join(HOME, '.claude/projects');
const LOG_DIR = env.IDLE_SESSIONS_LOG_DIR || path.join(HOME, 'Library/Application Support/personal-ai-os/logs');
const AGENTS_DIR = env.IDLE_SESSIONS_LAUNCH_AGENTS_DIR || path.join(HOME, 'Library/LaunchAgents');
const LAUNCHCTL = env.IDLE_SESSIONS_LAUNCHCTL || 'launchctl';
const RETRY_MS = Number(env.IDLE_SESSIONS_RETRY_MS || 250);
const PLIST = path.join(AGENTS_DIR, `${LABEL}.plist`);
const SCRIPT = fileURLToPath(import.meta.url);

// 「pid ppid [运行时长] 路径」每行一个；路径里可以有空格，所以只切前面几段。运行时长是 ps 的 etime（[[天-]时:]分:秒）
export function parseEtime(s) {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(s || '');
  return m ? ((Number(m[1] || 0) * 24 + Number(m[2] || 0)) * 60 + Number(m[3])) * 60 + Number(m[4]) : null;
}

export function parseProcs(commText, argsText) {
  const args = new Map();
  for (const line of argsText.split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (m) args.set(Number(m[1]), m[2]);
  }
  const procs = [];
  for (const line of commText.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(?:((?:\d+-)?(?:\d+:)?\d+:\d+)\s+)?(.*)$/.exec(line);
    if (m) procs.push({ pid: Number(m[1]), ppid: Number(m[2]), uptime: parseEtime(m[3]), comm: m[4].trim(), args: args.get(Number(m[1])) || '' });
  }
  return procs;
}

// 记录末尾：最后一条消息是 AI 的正常收尾才算这一轮结束。读的是文件末尾一段，只有开头那行可能被截断（truncated）；
// 其余任何一行读不懂（包括写到一半的最后一行）都算看不懂
export function turnState(tailText, { truncated = false } = {}) {
  const lines = tailText.split('\n');
  if (truncated) lines.shift();
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  const recs = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    try { recs.push(JSON.parse(line)); } catch { return 'unknown'; } // 窗口里任何一行读不懂都不判
  }
  for (let i = recs.length - 1; i >= 0; i--) {
    const rec = recs[i];
    if (rec.type === 'user') return 'busy';
    if (rec.type !== 'assistant') continue;
    const msg = rec.message || {};
    const content = Array.isArray(msg.content) ? msg.content : [];
    if (content.some((c) => c && c.type === 'tool_use')) return 'busy';
    return msg.stop_reason === 'end_turn' ? 'ended' : 'unknown';
  }
  return 'unknown';
}

// 整份记录里还没结束的后台活：启动过、没收到结束通知的任务编号；还没到点的定时唤醒；会话内定时任务。
// 只算 since（当前进程启动时刻）之后记下的：这些活都挂在进程底下，进程换过一次，之前的早已跟着没了（只是没留下结束通知）
export function pendingWork(texts, now, since = 0) {
  const started = new Set();
  const ended = new Set();
  let wakeAt = 0;
  let cron = false;
  for (const text of texts) {
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let rec;
      try { rec = JSON.parse(line); } catch { return ['记录里有读不懂的行，判断不了有没有后台活']; } // 读不懂就不停（12-08 查近 7 天 920 个记录文件，0 行读不懂）
      if (rec.type !== 'user' && rec.type !== 'assistant') continue; // 请求副本（api-request-blob）等没有时间戳，会把旧内容再算一遍
      const at = Date.parse(rec.timestamp || '');
      if (Number.isFinite(at) && at < since) continue;
      const raw = rec.message?.content;
      if (rec.type === 'user') {
        const bodies = typeof raw === 'string' ? [raw] : Array.isArray(raw) ? raw.filter((x) => x?.type === 'text').map((x) => x.text || '') : [];
        for (const t of bodies) { const m = TASK_END.exec(t.trimStart()); if (m) ended.add(m[1]); }
      }
      const content = Array.isArray(raw) ? raw : [];
      for (const c of content) {
        if (c?.type === 'tool_use' && c.name === 'CronCreate') cron = true;
        if (c?.type === 'tool_use' && c.name === 'ScheduleWakeup') {
          if (c.input?.stop) continue; // 取消（stop）不清掉已安排的唤醒：宁可多留到过点，也不误停
          const fire = at + Number(c.input?.delaySeconds || 0) * 1000;
          wakeAt = Number.isFinite(fire) ? Math.max(wakeAt, fire) : Infinity;
        }
        if (c?.type === 'tool_result') {
          const body = typeof c.content === 'string' ? c.content
            : Array.isArray(c.content) ? c.content.map((x) => x?.text || '').join('\n') : '';
          for (const re of TASK_STARTS) { const m = re.exec(body.trimStart()); if (m) started.add(m[1]); }
        }
      }
    }
  }
  const tasks = [...started].filter((id) => !ended.has(id));
  const reasons = [];
  if (tasks.length) reasons.push(`还有 ${tasks.length} 个后台任务没结束（${tasks.join('、')}）`);
  if (wakeAt && now < wakeAt + WAKEUP_GRACE_MS) reasons.push('定时唤醒还没过点');
  if (cron) reasons.push('建过会话内定时任务，停了会丢');
  return reasons;
}

function readTail(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, TAIL_BYTES + 1); // 多读窗口前一个字节：它是换行符，说明开头那行是完整的
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    if (size <= TAIL_BYTES) return { text: buf.toString('utf8'), truncated: false };
    return { text: buf.subarray(1).toString('utf8'), truncated: buf[0] !== 0x0a };
  } finally { fs.closeSync(fd); }
}

// 遍历时任何读取错误都抛出（这一轮就不停这个会话）；只有 optional 的根目录不存在时算空
function walk(p, fn, { optional = false } = {}) {
  let st;
  try { st = fs.statSync(p); } catch (e) { if (optional && e.code === 'ENOENT') return; throw e; }
  fn(p, st);
  if (st.isDirectory()) for (const name of fs.readdirSync(p)) walk(path.join(p, name), fn);
}

// 记录和它的子代理目录：最新修改时间，以及判断前后比对用的指纹（每个文件的大小和修改时间）
export function snapshot(file) {
  let latest = 0;
  const parts = [];
  for (const [p, optional] of [[file, false], [file.slice(0, -6), true]]) {
    walk(p, (q, st) => {
      if (!st.isFile()) return; // 目录一新建文件修改时间就变，只看文件
      latest = Math.max(latest, st.mtimeMs);
      parts.push(`${q}:${st.size}:${st.mtimeMs}`);
    }, { optional });
  }
  if (!parts.length) throw new Error(`读不到 ${file}`);
  return { latest, print: parts.sort().join('|') };
}

function subagentTexts(file) {
  const texts = [];
  walk(file.slice(0, -6), (q, st) => { if (st.isFile() && q.endsWith('.jsonl')) texts.push(fs.readFileSync(q, 'utf8')); }, { optional: true });
  return texts;
}

export function indexTranscripts(projectsDir) {
  const idx = new Map();
  let dirs = [];
  try { dirs = fs.readdirSync(projectsDir); } catch { return idx; }
  for (const d of dirs) {
    const dir = path.join(projectsDir, d);
    let names = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const n of names) if (n.endsWith('.jsonl')) idx.set(n.slice(0, -6), path.join(dir, n));
  }
  return idx;
}

// 记录里最近一条带工作目录的，取最后一段当项目名（日志给人看）
function workdir(tailText) {
  const m = [...tailText.matchAll(/"cwd":"([^"]+)"/g)].pop();
  return m ? path.basename(m[1]) : '';
}

// 列出应用拉起的会话进程，并给出每个的判断。now、idleHours、selfPid 由调用方给，便于测试
export function survey({ procs, transcripts, now, idleHours, selfPid = process.pid }) {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const children = new Map();
  for (const p of procs) {
    if (!children.has(p.ppid)) children.set(p.ppid, []);
    children.get(p.ppid).push(p);
  }
  const ancestors = new Set();
  for (let q = byPid.get(selfPid), hops = 0; q && hops < 64; q = byPid.get(q.ppid), hops++) ancestors.add(q.pid);
  const fromApp = (p) => {
    const wrap = byPid.get(p.ppid);
    const app = wrap && byPid.get(wrap.ppid);
    return Boolean(wrap && app && WRAP_COMM.test(wrap.comm) && APP_COMM.test(app.comm) && /--input-format stream-json/.test(p.args));
  };
  const hasShell = (pid) => (children.get(pid) || []).some((c) => SHELLS.has(path.basename(c.comm)) || hasShell(c.pid));
  const descendants = (pid) => (children.get(pid) || []).flatMap((c) => [c.pid, ...descendants(c.pid)]);
  const out = [];
  for (const p of procs) {
    if (!SESSION_COMM.test(p.comm) || !fromApp(p)) continue;
    const id = SESSION_ID.exec(p.args)?.[1];
    const row = { pid: p.pid, comm: p.comm, args: p.args, startedAt: p.uptime == null ? null : now - p.uptime * 1000, id: id || '', reason: '', stop: false, idleHours: null, project: '', print: '' };
    out.push(row);
    if (ancestors.has(p.pid)) { row.reason = '运行本脚本的就是这个会话'; continue; }
    if (!id) { row.reason = '命令行里没有会话编号，判断不了'; continue; }
    const file = transcripts.get(id);
    if (!file) { row.reason = '找不到会话记录'; continue; }
    try {
      const snap = snapshot(file);
      const tail = readTail(file);
      row.print = snap.print;
      row.project = workdir(tail.text) || path.basename(path.dirname(file));
      row.idleHours = (now - snap.latest) / 3600000;
      const state = turnState(tail.text, { truncated: tail.truncated });
      if (state !== 'ended') { row.reason = state === 'busy' ? '这一轮还没结束（正在干活或卡在工具调用中间）' : '记录末尾看不出这一轮结束没有'; continue; }
      if (row.idleHours < idleHours) { row.reason = `${row.idleHours.toFixed(1)} 小时前还有动静`; continue; }
      const since = row.startedAt == null ? 0 : row.startedAt - 60000; // 留一分钟余量，算不出启动时刻就全算
      const pending = pendingWork([fs.readFileSync(file, 'utf8'), ...subagentTexts(file)], now, since);
      if (pending.length) { row.reason = pending.join('；'); continue; }
      if (hasShell(p.pid)) { row.reason = '有终端子进程在跑（后台命令或监视器）'; continue; }
    } catch (e) {
      row.reason = `读会话记录出错：${e.message}`;
      continue;
    }
    row.stop = true;
    row.kids = descendants(p.pid);
    row.reason = `这一轮已结束，${row.idleHours.toFixed(1)} 小时没动`;
  }
  return out;
}

function liveArgs(pid) {
  const head = spawnSync('ps', ['-ww', '-o', 'etime=', '-o', 'comm=', '-p', String(pid)], { encoding: 'utf8' });
  const args = spawnSync('ps', ['-ww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
  if (head.status !== 0 || args.status !== 0) return null;
  const m = /^\s*(\S+)\s+(.*)$/.exec(head.stdout.trim());
  const uptime = m && parseEtime(m[1]);
  return m ? { comm: m[2].trim(), args: args.stdout.trim(), startedAt: uptime == null ? null : Date.now() - uptime * 1000 } : null;
}

// 进程还是判断时那一个：可执行文件、完整命令行一字不差，启动时刻差不过 5 秒（ps 的运行时长只精确到秒）
function sameProcess(row, live) {
  if (!live || live.comm !== row.comm || live.args !== row.args) return false;
  if (row.startedAt == null || live.startedAt == null) return false;
  return Math.abs(live.startedAt - row.startedAt) <= 5000;
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

// 动手前再核一次：进程还是原来那个、记录一点没变、这一轮仍是结束的；任何一样对不上或读不到就不停。停完等它真退出
// 记录和判断时一点没变、这一轮仍是结束的；变了返回原因，没变返回 null
function recordChanged(row, file) {
  try {
    if (snapshot(file).print !== row.print) return '记录刚有新写入，这次不停';
    const tail = readTail(file);
    if (turnState(tail.text, { truncated: tail.truncated }) !== 'ended') return '这一轮又开始了，这次不停';
    return null;
  } catch {
    return '读不到会话记录，这次不停';
  }
}

// 动手前：进程身份 → 记录 → 进程身份 → 记录（最后这次紧挨着发信号），任何一次对不上或读不到就不停。
// 最后一次记录复核到发信号之间仍有极短窗口，没法和应用互斥，见 PR #49「已知剩余风险」。
// 停完等主进程退出，再等它名下的子进程（插件服务）也退出，内存才算真放出来
export async function stopOne(row, { transcripts, kill = process.kill, isAlive = alive, procInfo = liveArgs, waitMs = 15000, kidsWaitMs = 5000, stepMs = 250 }) {
  const gone = { ok: false, skipped: true, text: '进程已经换了或不在了，这次不停' };
  const file = transcripts.get(row.id);
  if (!sameProcess(row, procInfo(row.pid))) return gone;
  let why = recordChanged(row, file);
  if (why) return { ok: false, skipped: true, text: why };
  if (!sameProcess(row, procInfo(row.pid))) return gone;
  why = recordChanged(row, file);
  if (why) return { ok: false, skipped: true, text: why };
  try { kill(row.pid, 'SIGTERM'); } catch (e) { return { ok: false, text: `发停止信号失败：${e.message}` }; }
  const wait = async (ms, done) => {
    for (let t = 0; t < ms; t += stepMs) {
      if (done()) return true;
      await new Promise((r) => setTimeout(r, stepMs));
    }
    return done();
  };
  if (!(await wait(waitMs, () => !isAlive(row.pid)))) return { ok: false, text: `发了停止信号，${waitMs / 1000} 秒内没退出` };
  const kids = row.kids || [];
  if (!(await wait(kidsWaitMs, () => kids.every((k) => !isAlive(k))))) {
    return { ok: false, text: `主进程已停，但名下还有 ${kids.filter((k) => isAlive(k)).length} 个子进程没退出` };
  }
  return { ok: true, text: kids.length ? `已停（名下 ${kids.length} 个子进程也已退出）` : '已停' };
}

function readProcs() {
  const comm = execFileSync('ps', ['-axww', '-o', 'pid=', '-o', 'ppid=', '-o', 'etime=', '-o', 'comm='], { encoding: 'utf8' });
  const args = execFileSync('ps', ['-axww', '-o', 'pid=', '-o', 'command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return parseProcs(comm, args);
}

function stamp() {
  return new Date().toLocaleString('zh-CN', { hour12: false });
}

// 跑一轮：返回给人看的文字和停失败的个数。只列出时一个信号都不发
export async function runOnce({ apply, idleHours, procs, transcripts, now = Date.now(), selfPid = process.pid, ...stopDeps }) {
  const rows = survey({ procs, transcripts, now, idleHours, selfPid });
  const lines = [];
  let stopped = 0;
  let failed = 0;
  for (const r of rows.filter((x) => x.stop)) {
    let text = '会停（这次只列出，没动手）';
    if (apply) {
      const res = await stopOne(r, { transcripts, ...stopDeps });
      text = res.text;
      if (res.ok) stopped++;
      else if (!res.skipped) failed++;
    }
    lines.push(`  停 ${r.id.slice(0, 8)} ${r.project}：${r.reason} → ${text}`);
  }
  for (const r of rows.filter((x) => !x.stop)) lines.push(`  留 ${r.id.slice(0, 8) || r.pid} ${r.project}：${r.reason}`);
  const head = apply
    ? `${stamp()} 会话进程 ${rows.length} 个，停了 ${stopped} 个${failed ? `，${failed} 个没停成` : ''}`
    : `${stamp()} 会话进程 ${rows.length} 个，符合条件 ${rows.filter((x) => x.stop).length} 个（只列出）`;
  return { text: [head, ...lines].join('\n'), failed };
}

export function renderPlist({ node, script, logDir }) {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const log = esc(path.join(logDir, 'idle-sessions.log'));
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>${esc(node)}</string><string>${esc(script)}</string><string>--apply</string></array>
  <key>StartInterval</key><integer>${INTERVAL_SECONDS}</integer>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>${log}</string>
  <key>StandardErrorPath</key><string>${log}</string>
</dict>
</plist>
`;
}

const domain = () => `gui/${process.getuid()}`;
// 单次 launchctl 最多等 10 秒；超时时 status 为 null，查询按「出错」处理，装卸按「失败」处理
const launchctl = (...a) => spawnSync(LAUNCHCTL, a, { encoding: 'utf8', timeout: Number(env.IDLE_SESSIONS_LAUNCHCTL_TIMEOUT_MS || 10000) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 0 = 装着，113 = 确认没有这个服务；别的退出码是查询本身出错，不能当成没装
function serviceState() {
  const r = launchctl('print', `${domain()}/${LABEL}`);
  if (r.status === 0) return { state: 'loaded', out: r.stdout };
  if (r.status === 113) return { state: 'absent', out: '' };
  throw new Error(`launchctl print 查询出错（${r.error ? r.error.code || r.error.message : `退出码 ${r.status}`}）`);
}

async function unload() {
  if (serviceState().state === 'absent') return false;
  launchctl('bootout', `${domain()}/${LABEL}`);
  for (let i = 0; i <= 40; i++) { // bootout 是异步的（全局坑 G-18）；等满之后再查最后一次
    let st;
    try { st = serviceState().state; } catch { throw new Error(`已请求卸载 ${LABEL}，但查不到它现在的状态；配置文件已保留`); }
    if (st === 'absent') return true;
    if (i < 40) await sleep(RETRY_MS);
  }
  throw new Error(`卸载 ${LABEL} 超时：等了一阵仍查得到，配置文件已保留`);
}

// 'ok'：装上了；'failed'：三次都明确失败；'unknown'：超时了，launchd 可能已经收下，交给调用方回查
async function bootstrap(plist) {
  for (let i = 0; i < 3; i++) {
    const r = launchctl('bootstrap', domain(), plist);
    if (r.status === 0) return 'ok';
    if (r.status === null) return 'unknown';
    await sleep(RETRY_MS);
  }
  return 'failed';
}

// 装上之后要等到 launchctl print 确认，才算装好；没有「装上就跑」（RunAtLoad），第一次真停在 30 分钟后
async function install() {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.mkdirSync(AGENTS_DIR, { recursive: true });
  const tmp = `${PLIST}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, renderPlist({ node: process.execPath, script: SCRIPT, logDir: LOG_DIR }));
  const lint = spawnSync('plutil', ['-lint', tmp], { encoding: 'utf8' });
  if (!lint.error && lint.status !== 0) { fs.rmSync(tmp, { force: true }); throw new Error(`生成的 plist 没过 plutil -lint：${lint.stdout}${lint.stderr}`); }
  const backup = fs.existsSync(PLIST) ? fs.readFileSync(PLIST) : null;
  let wasLoaded;
  try {
    if (!backup && serviceState().state === 'loaded') throw new Error(`launchd 里装着 ${LABEL}，却找不到它的配置文件 ${PLIST}，状态不明，什么都没动，需要人工核验`);
    wasLoaded = await unload();
  } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  // 旧任务已卸下：从这里起任何一步失败，都要先确认新任务没留在 launchd 里，再把原样恢复
  // （原来装着就重新装上，原来没装就保持没装）；确认不了就一个文件都不动，报结果未知
  const restore = async (what) => {
    const keep = `配置文件保持现状（${PLIST}），安装结果未知，需要人工核验`;
    let st;
    try { st = serviceState().state; } catch { throw new Error(`${what}；查不清新任务有没有装上，${keep}`); }
    if (st === 'loaded') {
      try { await unload(); } catch (e) { throw new Error(`${what}；新任务已经装上，卸载没能确认（${e.message}），${keep}`); }
    }
    let note;
    try {
      if (backup) { fault('restore'); fs.writeFileSync(PLIST, backup); } else fs.rmSync(PLIST, { force: true });
      note = backup ? '已换回原配置' : '已删掉新配置';
    } catch (e) {
      throw new Error(`${what}；恢复原配置也失败（${e.message}），${PLIST} 现在的内容不可信，任务没装上，需要人看`);
    }
    if (!wasLoaded) throw new Error(`${what}；${note}（原来就没装上，保持没装上）`);
    const back = await bootstrap(PLIST);
    const tail = { ok: '并重新装上', failed: '，但原配置也没装上，需要人看', unknown: '，重新装原配置的结果未知，需要人工核验' }[back];
    throw new Error(`${what}；${note}${tail}`);
  };
  try { fault('rename'); fs.renameSync(tmp, PLIST); } catch (e) {
    fs.rmSync(tmp, { force: true });
    return restore(`新配置写不进去（${e.message}）`);
  }
  const res = await bootstrap(PLIST);
  let confirmed = false;
  if (res === 'ok') { try { confirmed = serviceState().state === 'loaded'; } catch { /* 当成没确认 */ } }
  if (confirmed) {
    console.log(`已装上 ${LABEL}：每 ${INTERVAL_SECONDS / 60} 分钟跑一次，第一次在 ${INTERVAL_SECONDS / 60} 分钟后；日志 ${path.join(LOG_DIR, 'idle-sessions.log')}`);
    console.log(`要马上跑一次：launchctl kickstart ${domain()}/${LABEL}`);
    return;
  }
  return restore({ ok: '新配置装上后查不到', failed: '新配置三次都装不上', unknown: '新配置装的时候 launchctl 超时' }[res]);
}

// 只给测试用的故障注入：IDLE_SESSIONS_TEST_FAULT=rename、restore，可用逗号同时给
function fault(step) {
  if ((env.IDLE_SESSIONS_TEST_FAULT || '').split(',').includes(step)) throw new Error(`测试注入：${step} 失败`);
}

async function uninstall() {
  await unload();
  fs.rmSync(PLIST, { force: true });
  console.log(`已卸下 ${LABEL}`);
}

function status() {
  const { state, out } = serviceState();
  if (state === 'absent') { console.log('launchd：没装上'); return 1; }
  const field = (k) => new RegExp(`^\\s*${k} = (.*)$`, 'm').exec(out)?.[1];
  const code = field('last exit code');
  console.log(`launchd：已装上，状态 ${field('state') ?? '未知'}，跑过 ${field('runs') ?? '未知'} 次，上次退出码 ${code ?? '未知'}`);
  const log = path.join(LOG_DIR, 'idle-sessions.log');
  if (fs.existsSync(log)) {
    const last = fs.readFileSync(log, 'utf8').trimEnd().split('\n').reverse().find((l) => /^\S.*会话进程/.test(l));
    console.log(`最近一次：${last || '日志里还没有记录'}`);
  }
  // launchctl print 的文字格式不是稳定接口：只认得出的几种情况算正常，其余一律当结果不明返回 1
  if (/last terminating signal/.test(out)) return 1; // 上次被信号中断
  if (field('state') === 'running') return 0;         // 正在跑
  if (field('runs') === '0') return 0;                // 装上后还没跑过
  return code !== undefined && /^0$/.test(code.trim()) ? 0 : 1; // 上次正常退出；异常退出或看不出来都算 1
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(SCRIPT)) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf('--idle-hours');
  const cmd = argv.find((a, k) => !a.startsWith('--') && !(i >= 0 && k === i + 1));
  const idleHours = i >= 0 ? Number(argv[i + 1]) : 2;
  try {
    if (cmd === 'install') await install();
    else if (cmd === 'uninstall') await uninstall();
    else if (cmd === 'status') process.exitCode = status();
    else if (!cmd) {
      if (!(idleHours >= MIN_IDLE_HOURS)) throw new Error(`--idle-hours 不能小于 ${MIN_IDLE_HOURS}（监视器单次最长 30 分钟，没有子进程可看，靠这个下限兜住）`);
      const r = await runOnce({ apply: argv.includes('--apply'), idleHours, procs: readProcs(), transcripts: indexTranscripts(PROJECTS_DIR) });
      console.log(r.text);
      if (r.failed) process.exitCode = 1;
    } else { console.error('用法：idle-sessions.mjs [--apply] [--idle-hours N] | install | uninstall | status'); process.exitCode = 2; }
  } catch (e) {
    console.error(`${stamp()} 出错：${e.message}`);
    process.exitCode = 1;
  }
}
