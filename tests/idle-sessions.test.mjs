// scripts/idle-sessions.mjs：用假进程表、临时会话记录、假 launchctl 测「停哪些、留哪些」和安装卸载，不碰真实进程和 launchd
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseProcs, parseEtime, turnState, pendingWork, indexTranscripts, survey, stopOne, runOnce, renderPlist, LABEL } from '../scripts/idle-sessions.mjs';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../scripts/idle-sessions.mjs');
const HOUR = 3600000;
const APP = '/Applications/Claude.app/Contents/MacOS/Claude';
const WRAP = '/Applications/Claude.app/Contents/Helpers/disclaimer';
const CLI = '/Users/x/Library/Application Support/Claude/claude-code/2.1.335/abc/claude.app/Contents/MacOS/claude';
const id = (n) => `${String(n).padStart(8, '0')}-aaaa-bbbb-cccc-dddddddddddd`;
const J = (o) => JSON.stringify(o);

const ended = J({ type: 'assistant', cwd: '/Users/x/work/demo-app', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: '做完了' }] } });
const midTool = J({ type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'Bash', input: {} }] } });
const asking = J({ type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'AskUserQuestion', input: {} }] } });
const userMsg = J({ type: 'user', message: { content: '再做一件' } });
const trailer = J({ type: 'system', subtype: 'stop_hook_summary' });
const result = (text) => J({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', content: text }] } });
const notice = (tid, status) => J({ type: 'user', message: { content: `<task-notification>\n<task-id>${tid}</task-id>\n<output-file>/x</output-file>\n<status>${status}</status>\n</task-notification>` } });
const wakeup = (minutesAgo, delaySeconds, now) => J({ type: 'assistant', timestamp: new Date(now - minutesAgo * 60000).toISOString(), message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'ScheduleWakeup', input: { delaySeconds } }] } });

function fixture(sessions, { now = Date.now(), selfUnder } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-sessions-'));
  const proj = path.join(dir, '-Users-x-work-demo');
  fs.mkdirSync(proj);
  const comm = ['1 0 /sbin/launchd', `100 1 ${APP}`];
  const args = ['1 /sbin/launchd', `100 ${APP}`];
  sessions.forEach((s, i) => {
    const sid = id(i);
    const file = path.join(proj, `${sid}.jsonl`);
    fs.writeFileSync(file, s.raw ?? s.lines.join('\n') + '\n');
    const t = new Date(now - s.idle * HOUR);
    fs.utimesSync(file, t, t);
    if (s.subagent) {
      fs.mkdirSync(path.join(proj, sid, 'subagents'), { recursive: true });
      const sub = path.join(proj, sid, 'subagents', 'agent-1.jsonl');
      fs.writeFileSync(sub, s.subagent.lines.join('\n') + '\n');
      const st = new Date(now - s.subagent.idle * HOUR);
      fs.utimesSync(sub, st, st);
    }
    const wrap = 200 + i * 10, cli = wrap + 1;
    if (s.deep) { // 桌面应用终端里手动起的 claude：应用 → 外壳 → zsh → claude
      comm.push(`${wrap} 100 ${WRAP}`, `${wrap + 5} ${wrap} /bin/zsh`, `${cli} ${wrap + 5} 02-00:00:00 ${CLI}`);
      args.push(`${wrap} ${WRAP} --pgroup -- /bin/zsh`, `${wrap + 5} /bin/zsh -l`, `${cli} ${CLI} --output-format stream-json --input-format stream-json --resume=${sid}`);
      return;
    }
    comm.push(`${wrap} ${s.terminal ? 1 : 100} ${WRAP}`, `${cli} ${wrap} 02-00:00:00 ${CLI}`, `${cli + 1} ${cli} /usr/local/bin/node`);
    args.push(`${wrap} ${WRAP} --pgroup -- ${CLI}`, `${cli} ${CLI} --output-format stream-json --input-format stream-json ${s.noId ? '' : `--resume=${sid}`}`, `${cli + 1} node mcp-server.js`);
    if (s.shell) { const sh = s.shell === true ? '/bin/zsh' : s.shell; comm.push(`${cli + 2} ${cli + 1} ${sh}`); args.push(`${cli + 2} ${sh} -c sleep 100`); }
  });
  if (selfUnder !== undefined) {
    const cli = 200 + selfUnder * 10 + 1;
    comm.push(`900 ${cli} /bin/zsh`, `901 900 /usr/local/bin/node`);
    args.push('900 /bin/zsh -c node idle-sessions.mjs', '901 node idle-sessions.mjs --apply');
  }
  return { procs: parseProcs(comm.join('\n'), args.join('\n')), transcripts: indexTranscripts(dir), now, dir, selfPid: selfUnder !== undefined ? 901 : 99999 };
}

const byId = (rows, n) => rows.find((r) => r.id === id(n));

test('只停「这一轮已结束、超过阈值没动、没有后台活」的应用会话', () => {
  const now = Date.now();
  const f = fixture([
    { lines: [userMsg, ended, trailer], idle: 5 },                                // 0 停
    { lines: [userMsg, midTool], idle: 30 },                                      // 1 卡在工具中间：留
    { lines: [ended, userMsg], idle: 9 },                                         // 2 用户消息还没处理：留
    { lines: [userMsg, ended], idle: 1 },                                         // 3 刚动过：留
    { lines: [userMsg, ended], idle: 5, shell: true },                            // 4 有终端子进程：留
    { lines: [userMsg, ended], idle: 5, subagent: { lines: [ended], idle: 0.2 } }, // 5 子代理还在写：留
    { lines: [J({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'CronCreate' }] } }), userMsg, ended], idle: 5 }, // 6 会话内定时任务：留
    { lines: [userMsg, ended], idle: 5, terminal: true },                         // 7 终端里开的：不算
    { lines: [userMsg, ended], idle: 5, noId: true },                             // 8 没有会话编号：留
    { lines: ['不是 JSON', trailer], idle: 5 },                                   // 9 看不懂：留
    { lines: [userMsg, asking], idle: 30 },                                       // 10 等用户回答提问：留
    { lines: [userMsg, ended], idle: 5, deep: true },                             // 11 应用终端里手动起的：不算
    { lines: [J({ type: 'system' }), '{坏行', userMsg, ended], idle: 5 },         // 12 窗口里有读不懂的行：留
    { raw: ['{坏行在窗口外', J({ type: 'system', note: 'x'.repeat(600 * 1024) }), userMsg, ended, ''].join('\n'), idle: 5 }, // 13 读取窗口以外有坏行：留
    { lines: [userMsg, ended], idle: 5, subagent: { idle: 5, lines: [ended, '{子代理记录坏行'] } }, // 14 子代理记录有坏行：留
    { lines: [userMsg, ended], idle: 5, shell: '/usr/local/bin/pwsh' },         // 15 PowerShell 后台命令：留
  ], { now });
  const rows = survey({ ...f, idleHours: 2 });
  assert.equal(rows.length, 14, '终端里开的会话不该出现在名单里');
  assert.match(byId(rows, 15).reason, /终端子进程/);
  assert.equal(byId(rows, 11), undefined, '应用终端里手动起的 claude 不算应用会话');
  assert.match(byId(rows, 12).reason, /看不出/);
  assert.match(byId(rows, 13).reason, /读不懂的行/, '512KiB 窗口以外的坏行也要拦（启动回执可能就在那里）');
  assert.match(byId(rows, 14).reason, /读不懂的行/);
  assert.deepEqual(rows.filter((r) => r.stop).map((r) => r.id), [id(0)]);
  assert.match(byId(rows, 1).reason, /没结束/);
  assert.match(byId(rows, 2).reason, /没结束/);
  assert.match(byId(rows, 3).reason, /还有动静/);
  assert.match(byId(rows, 4).reason, /终端子进程/);
  assert.match(byId(rows, 5).reason, /还有动静/);
  assert.match(byId(rows, 6).reason, /定时任务/);
  assert.match(rows.find((r) => !r.id).reason, /会话编号/);
  assert.match(byId(rows, 9).reason, /看不出/);
  assert.match(byId(rows, 10).reason, /没结束/);
});

test('后台活：子代理、工作流按记录配对；后台命令以有没有终端子进程为准；正文里引用的启动语句不算', () => {
  const f = fixture([
    { lines: [result('Command did not complete within its 600s timeout and was moved to the background (ID: bwait1). Output…'), ended], idle: 5, shell: true },
    { lines: [result('Command running in background with ID: bdone2. Output…'), ended], idle: 5 },
    { lines: [result('grep 输出：Async agent launched successfully.\nagentId: other9'), ended], idle: 5 },
    { lines: [ended], idle: 5, subagent: { idle: 5, lines: [result('Async agent launched successfully.\nagentId: asub3 (internal ID)')] } },
    { lines: [result('Monitor started (task mon4, expires in 10m…)'), notice('mon4', 'completed'), result('Workflow launched in background. Task ID: wf5\nSummary: x'), ended], idle: 5 },
    { lines: [result('Workflow launched in background. Task ID: wf6\nSummary: x'), J({ type: 'api-request-blob', message: { content: [{ type: 'text', text: '<task-notification><task-id>wf6</task-id><status>completed</status>' }] } }), J({ type: 'user', message: { content: '转述一下：<task-notification><task-id>wf6</task-id><status>completed</status>' } }), J({ type: 'assistant', message: { content: [{ type: 'text', text: '<task-notification><task-id>wf6</task-id><status>completed</status>' }] } }), ended], idle: 5 },
  ]);
  const rows = survey({ ...f, idleHours: 2 });
  assert.match(byId(rows, 0).reason, /终端子进程/);
  assert.equal(byId(rows, 1).stop, true, '后台命令早跑完、没有子进程了，缺结束通知也不该永远留着');
  assert.equal(byId(rows, 2).stop, true, '命令输出里引用别人的启动语句，不能把会话永远卡住');
  assert.match(byId(rows, 3).reason, /asub3/, '子代理记录里启动的后台任务也要算');
  assert.match(byId(rows, 4).reason, /wf5/);
  assert.doesNotMatch(byId(rows, 4).reason, /mon4/);
  assert.match(byId(rows, 5).reason, /wf6/, '请求副本和引用里的结束字样不算结束通知');
});

test('进程换过之后，旧进程留下的后台任务、定时唤醒、定时任务不再算数', () => {
  const now = Date.now();
  const old = (o) => J({ ...JSON.parse(o), timestamp: new Date(now - 30 * HOUR).toISOString() });
  const texts = [[old(result('Async agent launched successfully.\nagentId: dead1')), old(J({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'CronCreate' }] } })), old(wakeup(0, 200000, now)), J({ type: 'api-request-blob', message: { content: [{ type: 'tool_result', content: 'Async agent launched successfully.\nagentId: blob1' }] } }), ended].join('\n')];
  assert.equal(pendingWork(texts, now, 0).length, 3, '不知道进程何时启动时全算');
  assert.deepEqual(pendingWork(texts, now, now - 2 * HOUR), [], '进程 2 小时前才启动，30 小时前的都不算');
  const comm = `5 1 01-00:00:03 ${CLI}\n6 5 12:34 /bin/zsh\n7 5 /bin/zsh`;
  const [a, b, c] = parseProcs(comm, '');
  assert.deepEqual([a.uptime, a.comm], [86403, CLI]);
  assert.deepEqual([b.uptime, c.uptime, c.comm], [754, null, '/bin/zsh']);
});

test('定时唤醒：还没过点（含 10 分钟余量）的留着，过点的放行', () => {
  const now = Date.now();
  const f = fixture([
    { lines: [wakeup(15, 1500, now), ended], idle: 0.25 }, // 25 分钟后才醒
    { lines: [wakeup(40, 600, now), ended], idle: 0.6 },   // 30 分钟前就该醒了
    { lines: [wakeup(20, 900, now), ended], idle: 0.3 },   // 5 分钟前该醒，还在 10 分钟余量里
  ], { now });
  const rows = survey({ ...f, idleHours: 0.2 });
  assert.match(byId(rows, 0).reason, /定时唤醒/);
  assert.equal(byId(rows, 1).stop, true);
  assert.match(byId(rows, 2).reason, /定时唤醒/, '刚过点的唤醒可能正在路上，余量内不停');
  const cancel = J({ type: 'assistant', timestamp: new Date(now).toISOString(), message: { content: [{ type: 'tool_use', name: 'ScheduleWakeup', input: { stop: true } }] } });
  assert.match(pendingWork([[wakeup(1, 600, now), cancel].join('\n')], now).join(), /定时唤醒/, '取消不清掉已安排的唤醒，宁可多留');
});

test('turnState：只容许读取窗口开头被截断；末尾半截不往前找旧收尾', () => {
  assert.equal(turnState([userMsg, ended, trailer, ''].join('\n')), 'ended');
  assert.equal(turnState([userMsg, midTool].join('\n')), 'busy');
  assert.equal(turnState([ended, userMsg].join('\n')), 'busy');
  assert.equal(turnState(J({ type: 'assistant', message: { stop_reason: null, content: [{ type: 'text' }] } })), 'unknown');
  assert.equal(turnState([userMsg, ended, asking.slice(0, 40)].join('\n')), 'unknown', '写到一半的提问不能让上一轮的收尾放行');
  assert.equal(turnState(['"半截开头"}', userMsg, ended].join('\n'), { truncated: true }), 'ended');
});

test('读取窗口恰好从一行开头起算时，不丢这行完整的收尾', () => {
  const head = J({ type: 'system', note: 'x'.repeat(4096) }) + '\n';
  const tail = '\n' + trailer + '\n';
  const empty = J({ type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: '' }] } });
  const body = J({ type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'y'.repeat(512 * 1024 - Buffer.byteLength(empty + tail)) }] } });
  assert.equal(Buffer.byteLength(body + tail), 512 * 1024, '收尾这行正好从窗口第一个字节开始');
  const f = fixture([{ raw: head + body + tail, idle: 5 }]);
  assert.equal(survey({ ...f, idleHours: 2 })[0].stop, true);
});

test('子代理目录读不了时这一轮不停', { skip: process.getuid() === 0 }, () => {
  const f = fixture([{ lines: [userMsg, ended], idle: 5, subagent: { lines: [ended], idle: 5 } }]);
  const sub = f.transcripts.get(id(0)).slice(0, -6);
  fs.chmodSync(sub, 0o600); // 能列出里面有什么，但读不了里面文件的信息
  try {
    const [row] = survey({ ...f, idleHours: 2 });
    assert.equal(row.stop, false);
    assert.match(row.reason, /读会话记录出错/);
  } finally { fs.chmodSync(sub, 0o755); }
});

test('运行本脚本的会话不停，即使它看起来闲着', () => {
  const f = fixture([{ lines: [userMsg, ended], idle: 5 }], { selfUnder: 0 });
  const [row] = survey({ ...f, idleHours: 2 });
  assert.equal(row.stop, false);
  assert.match(row.reason, /运行本脚本/);
});

test('阈值可调；项目名取记录里的工作目录最后一段', () => {
  const f = fixture([{ lines: [userMsg, ended], idle: 5 }]);
  assert.equal(survey({ ...f, idleHours: 2 })[0].stop, true);
  assert.equal(survey({ ...f, idleHours: 6 })[0].stop, false);
  assert.equal(survey({ ...f, idleHours: 2 })[0].project, 'demo-app');
});

function stopper(row, over = {}) {
  const calls = [];
  let living = true;
  return {
    calls,
    deps: {
      kill: (pid, sig) => { calls.push([pid, sig]); living = false; },
      isAlive: () => living,
      procInfo: () => ({ comm: row.comm, args: row.args, startedAt: row.startedAt }),
      stepMs: 1,
      ...over,
    },
  };
}

test('stopOne：核对无误才发停止信号，并等到退出', async () => {
  const f = fixture([{ lines: [userMsg, ended], idle: 5 }]);
  const row = survey({ ...f, idleHours: 2 })[0];
  const s = stopper(row);
  const r = await stopOne(row, { transcripts: f.transcripts, ...s.deps });
  assert.equal(r.ok, true);
  assert.match(r.text, /^已停（名下 1 个子进程也已退出）$/);
  assert.deepEqual(s.calls, [[row.pid, 'SIGTERM']], '只给会话主进程发信号，子进程等它自己带走');
});

test('stopOne：最后一次核对进程身份时用户刚发来消息，紧挨着发信号前的记录复核要拦住', async () => {
  const f = fixture([{ lines: [userMsg, ended], idle: 5 }]);
  const row = survey({ ...f, idleHours: 2 })[0];
  const file = f.transcripts.get(row.id);
  let n = 0;
  const s = stopper(row, { procInfo: () => { if (++n === 2) fs.appendFileSync(file, userMsg + '\n'); return { comm: row.comm, args: row.args, startedAt: row.startedAt }; } });
  const r = await stopOne(row, { transcripts: f.transcripts, ...s.deps });
  assert.equal(n, 2);
  assert.equal(r.skipped, true);
  assert.deepEqual(s.calls, []);
});

test('stopOne：主进程退了、名下子进程没退，报失败不报已停', async () => {
  const f = fixture([{ lines: [userMsg, ended], idle: 5 }]);
  const row = survey({ ...f, idleHours: 2 })[0];
  let killed = false;
  const r = await stopOne(row, { transcripts: f.transcripts, ...stopper(row).deps, kill: () => { killed = true; }, isAlive: (pid) => !killed || pid !== row.pid, kidsWaitMs: 5 });
  assert.equal(r.ok, false);
  assert.ok(!r.skipped);
  assert.match(r.text, /还有 1 个子进程没退出/);
});

test('stopOne：判断后几秒内记录有新写入、记录没了、进程换了，都不发信号', async () => {
  for (const change of ['append', 'delete', 'pid', 'args', 'restart', 'late']) {
    const f = fixture([{ lines: [userMsg, ended], idle: 0.02 }]);
    const row = survey({ ...f, idleHours: 0.01 })[0];
    assert.equal(row.stop, true);
    const file = f.transcripts.get(row.id);
    const over = {};
    if (change === 'append') { const st = fs.statSync(file); fs.appendFileSync(file, trailer + '\n'); fs.utimesSync(file, st.atime, st.mtime); }
    if (change === 'delete') fs.rmSync(file);
    if (change === 'pid') over.procInfo = () => ({ comm: '/usr/bin/vim', args: 'vim notes.txt', startedAt: row.startedAt });
    if (change === 'args') over.procInfo = () => ({ comm: row.comm, args: row.args + ' --verbose', startedAt: row.startedAt });
    if (change === 'restart') over.procInfo = () => ({ comm: row.comm, args: row.args, startedAt: Date.now() });
    if (change === 'late') { let n = 0; over.procInfo = () => (n++ === 0 ? { comm: row.comm, args: row.args, startedAt: row.startedAt } : null); }
    const s = stopper(row, over);
    const r = await stopOne(row, { transcripts: f.transcripts, ...s.deps });
    assert.equal(r.ok, false, change);
    assert.equal(r.skipped, true, change);
    assert.deepEqual(s.calls, [], `${change} 时不该发信号`);
  }
});

test('stopOne：发信号失败或等不到退出时如实报失败，不改发强杀', async () => {
  const f = fixture([{ lines: [userMsg, ended], idle: 5 }]);
  const row = survey({ ...f, idleHours: 2 })[0];
  const sigs = [];
  const slow = await stopOne(row, { transcripts: f.transcripts, ...stopper(row).deps, kill: (_, sg) => sigs.push(sg), isAlive: () => true, waitMs: 5 });
  assert.equal(slow.ok, false);
  assert.ok(!slow.skipped);
  assert.match(slow.text, /没退出/);
  assert.deepEqual(sigs, ['SIGTERM']);
  const denied = await stopOne(row, { transcripts: f.transcripts, ...stopper(row).deps, kill: () => { throw new Error('EPERM'); } });
  assert.equal(denied.ok, false);
  assert.match(denied.text, /EPERM/);
});

test('runOnce：只列出时有候选也一个信号都不发；真停时失败会计数', async () => {
  const f = fixture([{ lines: [userMsg, ended], idle: 5 }]);
  const row = survey({ ...f, idleHours: 2 })[0];
  const s = stopper(row);
  const dry = await runOnce({ apply: false, idleHours: 2, ...f, ...s.deps });
  assert.match(dry.text, /符合条件 1 个（只列出）/);
  assert.deepEqual(s.calls, []);
  const bad = await runOnce({ apply: true, idleHours: 2, ...f, ...stopper(row).deps, isAlive: () => true, waitMs: 5 });
  assert.equal(bad.failed, 1);
  assert.match(bad.text, /1 个没停成/);
});

test('plist：后台档、每 30 分钟、带 --apply、node 用绝对路径、装上时不立刻跑', () => {
  const xml = renderPlist({ node: '/n/node', script: '/a & b/idle-sessions.mjs', logDir: '/l' });
  assert.match(xml, new RegExp(`<key>Label</key><string>${LABEL}</string>`));
  assert.match(xml, /<key>ProcessType<\/key><string>Background<\/string>/);
  assert.match(xml, /<key>StartInterval<\/key><integer>1800<\/integer>/);
  assert.doesNotMatch(xml, /RunAtLoad/, '装没装好还没确认时不能就开始真停');
  assert.match(xml, /<string>\/n\/node<\/string><string>\/a &amp; b\/idle-sessions.mjs<\/string><string>--apply<\/string>/);
  const lint = spawnSync('plutil', ['-lint', '-'], { input: xml, encoding: 'utf8' });
  if (lint.error?.code !== 'ENOENT') assert.equal(lint.status, 0, lint.stdout + lint.stderr);
});

// 假 launchctl：state/loaded 存在表示装着；printerr 让查询出错；bootout 后还能查到 state/lag 次；bootstrap 先失败 state/fails 次
const FAKE_LAUNCHCTL = `#!/bin/bash
D="$FAKE_STATE"
echo "$*" >> "$D/calls.log"
num() { [ -f "$D/$1" ] && cat "$D/$1" || echo 0; }
case "$1" in
  print)
    [ -f "$D/printerr" ] && exit 1
    [ -f "$D/loaded" ] || exit 113
    n=$(num lagleft); if [ "$n" -gt 0 ]; then echo $((n-1)) > "$D/lagleft"; [ "$n" -eq 1 ] && rm -f "$D/loaded"; fi
    [ -f "$D/hang" ] && sleep 5
    if [ -f "$D/running" ]; then printf '\\tstate = running\\n\\truns = 5\\n\\tlast exit code = (never exited)\\n'; exit 0; fi
    if [ -f "$D/neverrun" ]; then printf '\\tstate = not running\\n\\truns = 0\\n\\tlast exit code = (never exited)\\n'; exit 0; fi
    if [ -f "$D/unknown" ]; then printf '\\tstate = not running\\n\\truns = 2\\n\\tlast exit code = (never exited)\\n'; exit 0; fi
    if [ -f "$D/signal" ]; then printf '\\truns = 3\\n\\tlast exit code = (never exited)\\n\\tlast terminating signal = Terminated: 15\\n'; exit 0; fi
    printf '\\tstate = not running\\n\\truns = 2\\n\\tlast exit code = 0\\n'; exit 0 ;;
  bootout) [ -f "$D/bootouterr" ] && exit 5; if [ "$(num lag)" -gt 0 ]; then cp "$D/lag" "$D/lagleft"; else rm -f "$D/loaded"; fi; exit 0 ;;
  bootstrap) if [ -f "$D/bootstraphang" ]; then rm -f "$D/bootstraphang"; touch "$D/loaded"; [ -f "$D/hangthenprinterr" ] && touch "$D/printerr"; sleep 5; exit 0; fi
    n=$(num fails); if [ "$n" -gt 0 ]; then echo $((n-1)) > "$D/fails"; exit 5; fi; touch "$D/loaded"; exit 0 ;;
esac
exit 0
`;

function svc(state = {}, extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-sessions-svc-'));
  const st = path.join(dir, 'state');
  fs.mkdirSync(st);
  for (const [k, v] of Object.entries(state)) fs.writeFileSync(path.join(st, k), String(v));
  const bin = path.join(dir, 'launchctl');
  fs.writeFileSync(bin, FAKE_LAUNCHCTL, { mode: 0o755 });
  const agents = path.join(dir, 'agents');
  const env = { ...process.env, ...extraEnv, FAKE_STATE: st, IDLE_SESSIONS_LAUNCHCTL: bin, IDLE_SESSIONS_LAUNCH_AGENTS_DIR: agents, IDLE_SESSIONS_LOG_DIR: path.join(dir, 'logs'), IDLE_SESSIONS_RETRY_MS: '1' };
  const run = (cmd) => spawnSync(process.execPath, [SCRIPT, cmd], { env, encoding: 'utf8' });
  const plist = path.join(agents, `${LABEL}.plist`);
  const calls = () => (fs.existsSync(path.join(st, 'calls.log')) ? fs.readFileSync(path.join(st, 'calls.log'), 'utf8') : '');
  return { run, plist, st, calls, agents };
}

test('install：写好 plist 并装上；重复 install 先等旧的真卸完', () => {
  const s = svc();
  const a = s.run('install');
  assert.equal(a.status, 0, a.stderr);
  assert.match(fs.readFileSync(s.plist, 'utf8'), /<string>--apply<\/string>/);
  assert.ok(fs.existsSync(path.join(s.st, 'loaded')));
  fs.writeFileSync(path.join(s.st, 'lag'), '3');
  const b = s.run('install');
  assert.equal(b.status, 0, b.stderr);
  assert.equal((s.calls().match(/^bootout/mg) || []).length, 1);
  assert.equal((s.calls().match(/^bootstrap/mg) || []).length, 2);
});

test('install：新配置装不上时换回原配置并重新装上，报失败', () => {
  const s = svc();
  fs.mkdirSync(s.agents, { recursive: true });
  fs.writeFileSync(s.plist, '旧配置');
  fs.writeFileSync(path.join(s.st, 'loaded'), '');
  fs.writeFileSync(path.join(s.st, 'fails'), '3');
  const r = s.run('install');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /换回原配置并重新装上/);
  assert.equal(fs.readFileSync(s.plist, 'utf8'), '旧配置');
  assert.ok(fs.existsSync(path.join(s.st, 'loaded')));
});

test('install：原来没装上的旧配置，回退时只换回文件、不把它装上', () => {
  const s = svc({ fails: 3 });
  fs.mkdirSync(s.agents, { recursive: true });
  fs.writeFileSync(s.plist, '旧配置');
  const r = s.run('install');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /保持没装上/);
  assert.equal(fs.readFileSync(s.plist, 'utf8'), '旧配置');
  assert.ok(!fs.existsSync(path.join(s.st, 'loaded')));
});

test('uninstall：最后一次等待里卸完也算成功', () => {
  // 假 launchctl 在 bootout 之后前 lag 次查询仍报装着、第 lag+1 次才报没有；卸载循环共查 41 次（等 40 次），
  // lag=40 时只有等满之后那第 41 次能查到「没有」。去掉这最后一次查询，本测试变红（已验证）
  const s = svc({ loaded: '', lag: '40' });
  const r = s.run('uninstall');
  assert.equal(r.status, 0, r.stderr);
});

test('uninstall：查询出错或卸不掉时不删配置、不报已卸下', () => {
  const s = svc({ loaded: '', printerr: '' });
  fs.mkdirSync(s.agents, { recursive: true });
  fs.writeFileSync(s.plist, 'x');
  const r = s.run('uninstall');
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stdout, /已卸下/);
  assert.ok(fs.existsSync(s.plist));

  const s2 = svc({ loaded: '', bootouterr: '' });
  fs.mkdirSync(s2.agents, { recursive: true });
  fs.writeFileSync(s2.plist, 'x');
  const r2 = s2.run('uninstall');
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /超时/);
  assert.ok(fs.existsSync(s2.plist));

  const s3 = svc({ loaded: '', lag: '2' });
  const r3 = s3.run('uninstall');
  assert.equal(r3.status, 0, r3.stderr);
  assert.match(r3.stdout, /已卸下/);
});

test('install：卸下旧任务后新配置写不进去，原来装着的换回并重新装上；恢复也失败时如实报', () => {
  const s = svc({}, { IDLE_SESSIONS_TEST_FAULT: 'rename' });
  fs.mkdirSync(s.agents, { recursive: true });
  fs.writeFileSync(s.plist, '旧配置');
  fs.writeFileSync(path.join(s.st, 'loaded'), '');
  const r = s.run('install');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /写不进去.*已换回原配置并重新装上/);
  assert.equal(fs.readFileSync(s.plist, 'utf8'), '旧配置');
  assert.ok(fs.existsSync(path.join(s.st, 'loaded')));
  assert.deepEqual(fs.readdirSync(s.agents).filter((n) => n.includes('.tmp.')), [], '临时文件要清掉');

  const s2 = svc({}, { IDLE_SESSIONS_TEST_FAULT: 'rename' });
  const r2 = s2.run('install');
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /保持没装上/);
  assert.ok(!fs.existsSync(s2.plist));
  assert.ok(!fs.existsSync(path.join(s2.st, 'loaded')));

  const s3 = svc({ fails: 3 }, { IDLE_SESSIONS_TEST_FAULT: 'restore' });
  fs.mkdirSync(s3.agents, { recursive: true });
  fs.writeFileSync(s3.plist, '旧配置');
  fs.writeFileSync(path.join(s3.st, 'loaded'), '');
  const r3 = s3.run('install');
  assert.equal(r3.status, 1);
  assert.match(r3.stderr, /恢复原配置也失败.*需要人看/);
});

test('install：装新配置时 launchctl 超时，回查到新任务已装上，先卸掉它再换回原配置并重新装上', () => {
  const s = svc({ loaded: '', bootstraphang: '' }, { IDLE_SESSIONS_LAUNCHCTL_TIMEOUT_MS: '1500' });
  fs.mkdirSync(s.agents, { recursive: true });
  fs.writeFileSync(s.plist, '旧配置');
  const r = s.run('install');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /launchctl 超时；已换回原配置并重新装上/);
  assert.equal(fs.readFileSync(s.plist, 'utf8'), '旧配置');
  const calls = s.calls().split('\n');
  const bootouts = calls.map((c, k) => (c.startsWith('bootout') ? k : -1)).filter((k) => k >= 0);
  const boots = calls.map((c, k) => (c.startsWith('bootstrap') ? k : -1)).filter((k) => k >= 0);
  assert.equal(bootouts.length, 2, '旧任务卸一次，超时后回查到的新任务再卸一次');
  assert.equal(boots.length, 2);
  assert.ok(bootouts[1] > boots[0] && bootouts[1] < boots[1], '新任务卸掉之后才重新装原配置');
});

test('install：launchctl 超时后连状态都查不清，一个文件都不动，报结果未知', () => {
  const s = svc({ loaded: '', bootstraphang: '', hangthenprinterr: '' }, { IDLE_SESSIONS_LAUNCHCTL_TIMEOUT_MS: '1500' });
  fs.mkdirSync(s.agents, { recursive: true });
  fs.writeFileSync(s.plist, '旧配置');
  const r = s.run('install');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /查不清新任务有没有装上.*安装结果未知，需要人工核验/);
  assert.match(fs.readFileSync(s.plist, 'utf8'), /--apply/, '现场保留：磁盘上还是新配置，不擅自换回');
});

test('install：launchd 里装着却找不到配置文件时，什么都不动', () => {
  const s = svc({ loaded: '' });
  const r = s.run('install');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /找不到它的配置文件.*什么都没动/);
  assert.doesNotMatch(s.calls(), /bootout|bootstrap/);
  assert.ok(!fs.existsSync(s.plist));
});

test('launchctl 卡住时按超时报错，不当成没装、不删配置', () => {
  const s = svc({ loaded: '', hang: '' }, { IDLE_SESSIONS_LAUNCHCTL_TIMEOUT_MS: '1500' });
  fs.mkdirSync(s.agents, { recursive: true });
  fs.writeFileSync(s.plist, 'x');
  const r = s.run('uninstall');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /查询出错/);
  assert.ok(fs.existsSync(s.plist));
  assert.equal(s.run('status').status, 1);
});

test('status：装着且上次退出码 0 时返回 0；没装返回 1', () => {
  const s = svc({ loaded: '' });
  const a = s.run('status');
  assert.equal(a.status, 0, a.stderr);
  assert.match(a.stdout, /跑过 2 次，上次退出码 0/);
  assert.equal(svc().run('status').status, 1);
  assert.equal(svc({ loaded: '', signal: '' }).run('status').status, 1, '上次被信号中断不能报正常');
  assert.equal(svc({ loaded: '', running: '' }).run('status').status, 0, '正在跑');
  assert.equal(svc({ loaded: '', neverrun: '' }).run('status').status, 0, '装上后还没跑过');
  assert.equal(svc({ loaded: '', unknown: '' }).run('status').status, 1, '跑过、没在跑、却没有退出码：结果不明');
});

test('命令行：不带 --apply 只列出不动手；参数不对报错', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-sessions-cli-'));
  const env = { ...process.env, IDLE_SESSIONS_PROJECTS_DIR: dir };
  const a = spawnSync(process.execPath, [SCRIPT], { env, encoding: 'utf8' });
  assert.equal(a.status, 0, a.stderr);
  assert.match(a.stdout, /只列出/);
  const bad = spawnSync(process.execPath, [SCRIPT, '--idle-hours', '0.5'], { env, encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /不能小于 1/, '低于 1 小时会把还在监听的监视器所在会话停掉');
});
