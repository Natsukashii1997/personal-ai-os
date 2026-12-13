// scripts/workbench-service.sh：用假 launchctl / curl 测 install、uninstall、status 的命令和结果，不碰真实 launchd
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts/workbench-service.sh');
const LABEL = 'cn.personal-ai-os.workbench';
const UID = String(process.getuid());
// 认页面靠标题：从真页面读，页面改了标题、脚本没跟上就变红
const TITLE = /<title>(.*?)<\/title>/.exec(fs.readFileSync(path.join(ROOT, 'workbench/public/index.html'), 'utf8'))[1];
const PAGE = `<head><title>${TITLE}</title></head>`;

// 假 launchctl：调用记进 calls.log；state/loaded 存在表示已装上；
// bootout 后 print 还能查到 state/lag 次（模拟异步卸载）；bootstrap 先失败 state/fails 次；
// state/errat 存在时，前 errat 次 print 正常，之后的 print 都报查询出错（退出码 112）
const FAKE_LAUNCHCTL = `#!/bin/bash
D="$(dirname "$0")/../state"
echo "$*" >> "$D/calls.log"
num() { [ -f "$D/$1" ] && cat "$D/$1" || echo 0; }
case "$1" in
  print)
    [ -f "$D/printerr" ] && exit 1
    if [ -f "$D/errat" ]; then n=$(num errat); [ "$n" -le 0 ] && exit 112; echo $((n-1)) > "$D/errat"; fi
    if [ -f "$D/printerr2" ] && [ -f "$D/printed" ]; then exit 112; fi
    touch "$D/printed"
    [ -f "$D/loaded" ] || exit 113
    n=$(num lagleft); if [ "$n" -gt 0 ]; then echo $((n-1)) > "$D/lagleft"; [ "$n" -eq 1 ] && rm -f "$D/loaded"; fi
    if [ -f "$D/notrunning" ]; then echo "	state = waiting"; else echo "	state = running"; echo "	pid = 4242"; fi; exit 0 ;;
  bootout) if [ "$(num lag)" -gt 0 ]; then cp "$D/lag" "$D/lagleft"; else rm -f "$D/loaded"; fi; exit 0 ;;
  bootstrap)
    n=$(num fails); if [ "$n" -gt 0 ]; then echo $((n-1)) > "$D/fails"; exit 5; fi
    touch "$D/loaded"; exit 0 ;;
esac
exit 0
`;

function setup({ loaded = false, lag = 0, fails = 0, curlExit = 0, running = true, page = PAGE, listener = '4242' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paios-svc-'));
  const bin = path.join(dir, 'bin');
  const state = path.join(dir, 'state');
  fs.mkdirSync(bin); fs.mkdirSync(state);
  fs.writeFileSync(path.join(bin, 'launchctl'), FAKE_LAUNCHCTL, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'curl'), `#!/bin/bash\necho "$*" >> "$(dirname "$0")/../state/curl.log"\n[ ${curlExit} -eq 0 ] && echo '${page}'\nexit ${curlExit}\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'lsof'), `#!/bin/bash\necho "$*" >> "$(dirname "$0")/../state/lsof.log"\n${listener ? `echo ${listener}` : 'exit 1'}\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(state, 'calls.log'), '');
  if (loaded) fs.writeFileSync(path.join(state, 'loaded'), '');
  if (!running) fs.writeFileSync(path.join(state, 'notrunning'), '');
  if (lag) fs.writeFileSync(path.join(state, 'lag'), String(lag));
  if (fails) fs.writeFileSync(path.join(state, 'fails'), String(fails));
  const env = {
    PATH: process.env.PATH, HOME: dir,
    WORKBENCH_LAUNCHCTL: path.join(bin, 'launchctl'), WORKBENCH_CURL: path.join(bin, 'curl'), WORKBENCH_LSOF: path.join(bin, 'lsof'), WORKBENCH_PLUTIL: '',
    WORKBENCH_LAUNCH_AGENTS_DIR: path.join(dir, 'LaunchAgents'), WORKBENCH_LOG_DIR: path.join(dir, 'logs'),
    WORKBENCH_NODE: '/opt/node/bin/node', WORKBENCH_T3: '/opt/t3/bin/t3', WORKBENCH_WAIT_STEP: '0', WORKBENCH_WAIT_TRIES: '3',
    LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', // 照本机终端的 UTF-8 环境跑：自带 bash 3.2 在这里会把中文标点读进变量名
    HTTPS_PROXY: 'http://127.0.0.1:8086', HTTP_PROXY: 'http://127.0.0.1:8086', NO_PROXY: 'localhost,127.0.0.1',
  };
  // 按文档的用法直接执行（走脚本自己的 #!/bin/bash，本机是 bash 3.2），不借 PATH 里的新版 bash
  const run = (cmd, extra = {}) => spawnSync(SCRIPT, [cmd], { env: { ...env, ...extra }, encoding: 'utf8' });
  const calls = () => fs.readFileSync(path.join(state, 'calls.log'), 'utf8').trim().split('\n').filter(Boolean);
  const plist = path.join(dir, 'LaunchAgents', `${LABEL}.plist`);
  return { dir, run, calls, plist, state };
}

// 按 plist 结构取根字典的键值：去掉注释后逐个标签走，只收第一层 <dict> 里的 key 和紧跟的值（嵌套 dict、array 跳过）
function rootDictEntries(xml) {
  const out = {};
  let depth = 0;
  let key = null;
  for (const [, close, name, self, text] of xml.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<(\/?)([A-Za-z]+)\b[^>]*?(\/?)>([^<]*)/g)) {
    const container = name === 'dict' || name === 'array';
    if (close) { if (container) depth--; continue; }
    if (depth === 1) {
      if (name === 'key') key = text;
      else if (key !== null) { out[key] = { type: name, text: self ? '' : text }; key = null; }
    }
    if (container && !self) depth++;
  }
  return out;
}

test('rootDictEntries：注释掉、写进嵌套字典（含带空白的开标签、多层嵌套）的键都不算根字典的', () => {
  const wrap = (body) => `<?xml version="1.0"?><!DOCTYPE plist><plist version="1.0"><dict>${body}</dict></plist>`;
  const hit = { type: 'string', text: 'Interactive' };
  assert.deepEqual(rootDictEntries(wrap('<key>A</key><dict><key>B</key><true/></dict><key>ProcessType</key><string>Interactive</string>')).ProcessType, hit);
  assert.equal(rootDictEntries(wrap('<!-- <key>ProcessType</key><string>Interactive</string> -->')).ProcessType, undefined);
  assert.equal(rootDictEntries(wrap('<key>Env</key><dict ><key>ProcessType</key><string>Interactive</string></dict>')).ProcessType, undefined);
  assert.equal(rootDictEntries(wrap('<key>Env</key><dict><key>X</key><dict><key>Y</key><string>1</string></dict><key>ProcessType</key><string>Interactive</string></dict>')).ProcessType, undefined);
  assert.equal(rootDictEntries(wrap('<key>Args</key><array><dict><key>ProcessType</key><string>Interactive</string></dict></array>')).ProcessType, undefined);
  assert.deepEqual(rootDictEntries(wrap('<key>KeepAlive</key><true/><key>ProcessType</key><string>Interactive</string>')).KeepAlive, { type: 'true', text: '' });
});

test('install：模板填好绝对路径、代理两套写进 LaunchAgents，再 bootstrap 并确认装上', () => {
  const s = setup();
  const r = s.run('install');
  assert.equal(r.status, 0, r.stderr);
  const xml = fs.readFileSync(s.plist, 'utf8');
  assert.doesNotMatch(xml, /\{\{/);
  assert.match(xml, /<string>\/opt\/node\/bin\/node<\/string><string>[^<]*\/workbench\/server\.mjs<\/string>/);
  assert.match(xml, new RegExp(`<key>WorkingDirectory</key><string>${ROOT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</string>`));
  assert.match(xml, /<key>PATH<\/key><string>\/opt\/t3\/bin:\/opt\/node\/bin:\/opt\/homebrew\/bin:/);
  assert.match(xml, /<key>https_proxy<\/key><string>http:\/\/127\.0\.0\.1:8086<\/string>/);
  assert.match(xml, /<key>HTTPS_PROXY<\/key><string>http:\/\/127\.0\.0\.1:8086<\/string>/);
  assert.match(xml, /<key>KeepAlive<\/key><true\/>/);
  // 不写 ProcessType，launchd 默认限流，机器忙时调 t3 超时（L-06）。只认根字典里的：注释掉或写进嵌套字典都不生效
  assert.deepEqual(rootDictEntries(xml).ProcessType, { type: 'string', text: 'Interactive' });
  assert.ok(fs.existsSync(path.join(s.dir, 'logs')));
  // 先查装没装、bootstrap，再用一次查询确认在跑、4317 由它的进程监听、页面是工作台（直连、HTTP 出错算不通）
  assert.deepEqual(s.calls(), [`print gui/${UID}/${LABEL}`, `bootstrap gui/${UID} ${s.plist}`, `print gui/${UID}/${LABEL}`]);
  assert.equal(fs.readFileSync(path.join(s.state, 'curl.log'), 'utf8').trim(), '-sf --noproxy * --max-time 3 http://127.0.0.1:4317/');
  assert.equal(fs.readFileSync(path.join(s.state, 'lsof.log'), 'utf8').trim(), '-nP -iTCP:4317 -sTCP:LISTEN -t');
  assert.match(r.stdout, /已装上 cn\.personal-ai-os\.workbench（.*进程 4242），工作台 http:\/\/127\.0\.0\.1:4317\/ 能打开/);
  assert.match(xml, /<key>WORKBENCH_PORT<\/key><string>4317<\/string>/);
  assert.equal(fs.readdirSync(path.join(s.dir, 'LaunchAgents')).length, 1); // 没留临时文件
});

test('重复 install：先 bootout，等 print 查不到了才 bootstrap（异步卸载，G-18）', () => {
  const s = setup({ loaded: true, lag: 2 });
  const r = s.run('install');
  assert.equal(r.status, 0, r.stderr);
  const c = s.calls();
  const out = c.indexOf(`bootout gui/${UID}/${LABEL}`);
  const boot = c.findIndex(x => x.startsWith('bootstrap '));
  assert.ok(out >= 0 && boot > out);
  // bootout 之后、bootstrap 之前至少查了 3 次（两次还在、一次查不到）
  assert.ok(c.slice(out + 1, boot).filter(x => x.startsWith('print ')).length >= 3);
});

// 等待上限 3 次（WORKBENCH_WAIT_TRIES=3）：bootout 后 print 还查得到 lag 次。
// lag=2 在等待中途卸完；lag=3 在最后一次等待里卸完，要再查一次才知道；lag=4 是真没卸完
test('卸载等待：最后一次等待里卸完也算成功，重新安装和卸载都照常完成', () => {
  for (const lag of [2, 3]) {
    const re = setup({ loaded: true, lag });
    const r = re.run('install');
    assert.equal(r.status, 0, `lag=${lag} 重新安装：${r.stderr}`);
    const c = re.calls();
    const out = c.indexOf(`bootout gui/${UID}/${LABEL}`);
    const boot = c.findIndex(x => x.startsWith('bootstrap '));
    assert.ok(out >= 0 && boot > out, `lag=${lag}：bootout 之后才 bootstrap`);
    // 查到 lag 次还在、再一次查不到，才去 bootstrap
    assert.equal(c.slice(out + 1, boot).filter(x => x.startsWith('print ')).length, lag + 1);

    const un = setup({ loaded: true, lag });
    fs.mkdirSync(path.dirname(un.plist), { recursive: true });
    fs.writeFileSync(un.plist, '<plist/>');
    const u = un.run('uninstall');
    assert.equal(u.status, 0, `lag=${lag} 卸载：${u.stderr}`);
    assert.match(u.stdout, /已卸下/);
    assert.ok(!fs.existsSync(un.plist));
  }
});

test('卸载等待：真没卸完仍报超时，重新安装不提前 bootstrap、卸载不删 plist', () => {
  const re = setup({ loaded: true, lag: 4 });
  const r = re.run('install');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /卸载 cn\.personal-ai-os\.workbench 超时/);
  assert.ok(!re.calls().some(x => x.startsWith('bootstrap')));

  const un = setup({ loaded: true, lag: 4 });
  fs.mkdirSync(path.dirname(un.plist), { recursive: true });
  fs.writeFileSync(un.plist, '<plist/>');
  const u = un.run('uninstall');
  assert.notEqual(u.status, 0);
  assert.match(u.stderr, /超时/);
  assert.ok(fs.existsSync(un.plist));
});

test('卸载等待：最后补的那次查询出错，照样报查询出错，不当成卸完', () => {
  // 卸载前查 1 次 + bootout 后 3 次都还在，第 5 次（等满后补查）出错
  for (const cmd of ['install', 'uninstall']) {
    const s = setup({ loaded: true, lag: 3 });
    fs.mkdirSync(path.dirname(s.plist), { recursive: true });
    fs.writeFileSync(s.plist, '<plist/>');
    fs.writeFileSync(path.join(s.state, 'errat'), '4');
    const r = s.run(cmd);
    assert.notEqual(r.status, 0, cmd);
    assert.match(r.stderr, /查询出错（退出码 112）/, cmd);
    assert.equal(s.calls().filter(x => x.startsWith('print ')).length, 5, cmd);
    assert.ok(!s.calls().some(x => x.startsWith('bootstrap')), cmd);
    assert.ok(fs.existsSync(s.plist), cmd);
  }
});

test('bootstrap 失败会重试，三次都失败非零退出并写明怎么手动装', () => {
  const ok = setup({ fails: 2 });
  assert.equal(ok.run('install').status, 0);
  assert.equal(ok.calls().filter(x => x.startsWith('bootstrap ')).length, 3);
  const bad = setup({ fails: 3 });
  const r = bad.run('install');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /bootstrap 三次都失败.*launchctl bootstrap gui\//);
  assert.ok(fs.existsSync(bad.plist)); // plist 留着，手动 bootstrap 用得上
});

test('装上了但等不到在跑或页面打不开：非零退出并指向日志', () => {
  const waiting = setup({ running: false });
  const r = waiting.run('install');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /没等到它在跑.*workbench\.log/);
  const down = setup({ curlExit: 22 });
  assert.notEqual(down.run('install').status, 0);
});

test('端口被别的程序占着、或页面不是工作台：装机不算成功，status 也报不对', () => {
  const taken = setup({ listener: '999' });
  const r = taken.run('install');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /端口可能被别的程序占着/);
  const takenStatus = setup({ loaded: true, listener: '999' });
  const st = takenStatus.run('status');
  assert.equal(st.status, 1);
  assert.match(st.stdout, /4317 不是这个任务在监听/);
  const other = setup({ page: '<title>别的页面</title>' });
  assert.notEqual(other.run('install').status, 0);
  const otherStatus = setup({ loaded: true, page: 'Found. Redirecting' });
  assert.equal(otherStatus.run('status').status, 1);
  // 标题不对、正文里提到工作台：不算
  const mention = setup({ loaded: true, page: `<title>服务提示</title><p>${TITLE} 暂时不可用</p>` });
  assert.equal(mention.run('status').status, 1);
  const embedded = setup({ loaded: true, page: `<head><title>服务提示</title></head><script>var s = "<title>${TITLE}</title>";</script>` });
  assert.equal(embedded.run('status').status, 1);
  const upper = setup({ loaded: true, page: `<HEAD><TITLE>服务提示</TITLE></HEAD><script>var s = "<title>${TITLE}</title>";</script>` });
  assert.equal(upper.run('status').status, 1);
  const noTitle = setup({ loaded: true, page: `<head></head><script>var s = "<title>${TITLE}</title>";</script>` });
  assert.equal(noTitle.run('status').status, 1);
  const upperOk = setup({ loaded: true, page: `<HEAD><TITLE>${TITLE}</TITLE></HEAD>` });
  assert.equal(upperOk.run('status').status, 0);
});

test('首页很长、标题之后还有大量内容：照样判为工作台（整页读完再比对，不被管道提前关闭打断）', () => {
  const big = PAGE + '\n' + 'x'.repeat(200000);
  const s = setup({ loaded: true });
  // 假 curl 分两段吐出长页面，第二段前停一下，模拟真实服务分块返回
  fs.writeFileSync(path.join(s.dir, 'page.html'), big);
  fs.writeFileSync(path.join(s.dir, 'bin', 'curl'), `#!/bin/bash\nhead -c 100 "${path.join(s.dir, 'page.html')}"\nsleep 0.2\ntail -c +101 "${path.join(s.dir, 'page.html')}"\n`, { mode: 0o755 });
  for (let i = 0; i < 3; i++) assert.equal(s.run('status').status, 0);
});

test('第一次查询成功、后面查询出错：照样报查询出错，不当成还没就绪；status 只查一次', () => {
  const s = setup({ loaded: true });
  fs.writeFileSync(path.join(s.state, 'printerr2'), '');
  assert.equal(s.run('status').status, 0); // 状态、进程都取自同一次查询
  assert.equal(s.calls().filter(x => x.startsWith('print ')).length, 1);
  const r = s.run('install');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /查询出错（退出码 112）/);
  assert.ok(!s.calls().some(x => x.startsWith('bootstrap')));
});

test('launchctl 查询本身出错（不是「没有这个服务」）：不卸、不删 plist，非零退出', () => {
  const s = setup();
  assert.equal(s.run('install').status, 0);
  fs.writeFileSync(path.join(s.state, 'printerr'), '');
  const r = s.run('uninstall');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /查询出错/);
  assert.ok(fs.existsSync(s.plist));
  assert.ok(!s.calls().some(x => x.startsWith('bootout')));
  const again = s.run('install');
  assert.notEqual(again.status, 0);
  assert.ok(!s.calls().slice(-2).some(x => x.startsWith('bootstrap')));
});

test('uninstall：装着就 bootout 并删 plist；没装也不报错', () => {
  const s = setup();
  s.run('install');
  const r = s.run('uninstall');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(s.plist));
  assert.ok(s.calls().includes(`bootout gui/${UID}/${LABEL}`));
  const fresh = setup();
  assert.equal(fresh.run('uninstall').status, 0);
  assert.ok(!fresh.calls().some(x => x.startsWith('bootout')));
});

test('status：装上、在跑、端口通才退出 0；任一不对退出 1', () => {
  const s = setup({ loaded: true });
  const ok = s.run('status');
  assert.equal(ok.status, 0, ok.stdout);
  assert.match(ok.stdout, /已装上，状态 running/);
  assert.match(ok.stdout, /4317 由这个任务监听/);
  assert.match(ok.stdout, /http:\/\/127\.0\.0\.1:4317\/ 是工作台/);
  assert.match(fs.readFileSync(path.join(s.state, 'curl.log'), 'utf8'), /http:\/\/127\.0\.0\.1:4317\//);
  const waiting = setup({ loaded: true, running: false });
  const w = waiting.run('status');
  assert.equal(w.status, 1);
  assert.match(w.stdout, /状态 waiting/);
  const down = setup({ loaded: true, curlExit: 7 });
  assert.equal(down.run('status').status, 1);
  const none = setup();
  const r = none.run('status');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /没装上/);
});

test('node 不是绝对路径就拒绝安装；路径里的 & 等字符按 XML 转义', () => {
  const s = setup();
  const r = s.run('install', { WORKBENCH_NODE: 'node' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /绝对路径/);
  assert.equal(s.calls().length, 0);
  const amp = setup();
  assert.equal(amp.run('install', { WORKBENCH_NODE: '/opt/a&b/node' }).status, 0);
  assert.match(fs.readFileSync(amp.plist, 'utf8'), /<string>\/opt\/a&amp;b\/node<\/string>/);
});

test('生成的 plist 过 plutil -lint（本机有 plutil 时）', (t) => {
  let plutil = '';
  try { plutil = execSync('command -v plutil', { encoding: 'utf8', shell: '/bin/bash' }).trim(); } catch {}
  if (!plutil) { t.skip('没有 plutil（非 macOS）'); return; }
  const s = setup();
  const r = s.run('install', { WORKBENCH_PLUTIL: plutil });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(spawnSync(plutil, ['-lint', s.plist]).status, 0);
});

test('参数不对打印用法并退出 2', () => {
  const r = setup().run('restart');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /用法/);
});
