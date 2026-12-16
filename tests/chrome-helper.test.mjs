// 页面测试的 Chrome 收尾：测试进程被强杀时看门 shell 收掉整组；清扫只删本测试建的、没人用的旧目录。不需要 Chrome。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GUARD, MARK, PREFIX, launchArgs, sweep } from './helpers/chrome.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const alive = pgid => { try { process.kill(-pgid, 0); return true; } catch { return false; } };

const HELPER = new URL('./helpers/chrome.mjs', import.meta.url).href;
// 子进程模拟一个测试：经看门起一个长跑进程（代替 Chrome），报出看门的编号；killAt 为 0 时报完马上强杀自己
const fakeTest = killNow => spawn(process.execPath, ['--input-type=module', '-e', `
  import fs from 'node:fs';
  const { guarded } = await import(${JSON.stringify(HELPER)});
  const g = guarded('sleep', ['60']);
  fs.writeSync(1, g.pid + '\\n');
  ${killNow ? "process.kill(process.pid, 'SIGKILL');" : 'setInterval(() => {}, 1000);'}
`], { stdio: ['ignore', 'pipe', 'inherit'] });
const guardOf = async (t, child) => {
  const pgid = Number(await new Promise(r => child.stdout.once('data', d => r(String(d).trim()))));
  t.after(() => { try { process.kill(-pgid, 'SIGKILL'); } catch { /* 已经关了 */ } });
  return pgid;
};
const gone = async pgid => { for (let i = 0; i < 30 && alive(pgid); i += 1) await sleep(100); return !alive(pgid); };

test('测试进程被强杀：看门 shell 两秒内连同它带起的进程整组关掉', async t => {
  const child = fakeTest(false), pgid = await guardOf(t, child);
  await sleep(300);
  assert.ok(alive(pgid), '看门和长跑进程应该已经起来');
  child.kill('SIGKILL');
  assert.ok(await gone(pgid), '测试进程没了，整组还活着');
});

test('看门刚起测试进程就被强杀：不留任何东西（连跑 5 次；碰不碰得到 shell 读父进程前那一刻看时机，确定的情形见下一条）', async t => {
  for (let i = 0; i < 5; i += 1) {
    const pgid = await guardOf(t, fakeTest(true));
    assert.ok(await gone(pgid), `第 ${i + 1} 次：测试进程先没了，看门 shell 或它带起的进程留下了`);
  }
});

test('看门 shell 起来时父进程已经不是那个测试进程（测试进程先死、shell 被系统接走）：不起长跑进程，直接退出', async t => {
  // 确定地造出这个局面：传进去的「测试进程」是一个活着但不是 shell 父进程的进程，只认编号还活着的写法会一直挂着
  const other = spawn('sleep', ['60'], { stdio: 'ignore' });
  t.after(() => other.kill('SIGKILL'));
  const g = spawn('/bin/sh', ['-c', GUARD, 'paios-chrome-guard', String(other.pid), 'sleep', '60'], { stdio: 'ignore', detached: true });
  t.after(() => { try { process.kill(-g.pid, 'SIGKILL'); } catch { /* 已经关了 */ } });
  assert.ok(await gone(g.pid), '父进程对不上，看门 shell 或它带起的进程还活着');
});

test('清扫：只删带标记、没人用、10 分钟没动的目录；别人的同前缀目录和刚建的都不碰', t => {
  // 其他套件加载 Chrome 助手也会清扫。不能让它在此处把目录做旧和启动占用进程之间删掉夹具。
  const previous = process.env.TMPDIR;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sweep-test-'));
  process.env.TMPDIR = root;
  t.after(() => {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const old = (Date.now() - 3_600_000) / 1000;
  const make = (marked, aged) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), PREFIX));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, 'x'), '');
    if (marked) fs.writeFileSync(path.join(dir, MARK), '');
    if (aged) fs.utimesSync(dir, old, old);
    return dir;
  };
  const mine = make(true, true), others = make(false, true), fresh = make(true, false), busy = make(true, true);
  const user = spawn('/bin/sh', ['-c', 'sleep 30; :', 'paios-chrome-guard', `--user-data-dir=${busy}`], { stdio: 'ignore' });
  t.after(() => user.kill('SIGKILL'));
  sweep();
  assert.ok(fs.existsSync(busy), '还有进程在用的目录不该碰');
  assert.equal(fs.existsSync(mine), false, '本测试留下的旧目录应该删掉');
  assert.ok(fs.existsSync(others), '没有标记的同前缀目录不该碰');
  assert.ok(fs.existsSync(fresh), '刚建的目录不该碰');
});

test('启动参数：不碰系统钥匙串（完整版 Chromium 在 macOS 上不带这两项会弹钥匙串密码框，#131）', () => {
  const args = launchArgs({ dir: '/nonexistent' });
  assert.ok(args.includes('--use-mock-keychain'), '缺 --use-mock-keychain');
  assert.ok(args.includes('--password-store=basic'), '缺 --password-store=basic');
  assert.equal(args.at(-1), 'about:blank', '起始页要放在最后');
});

test('启动参数：motion 两种取值下完整序列固定（除内核相关的 --headless=new）', () => {
  const fixed = ['--remote-debugging-port=0', '--user-data-dir=/d', '--no-first-run', '--no-sandbox', '--use-mock-keychain', '--password-store=basic', '--hide-scrollbars'];
  const strip = a => a.filter(x => x !== '--headless=new');
  assert.deepEqual(strip(launchArgs({ dir: '/d' })), [...fixed, '--force-prefers-reduced-motion', 'about:blank'], '默认（motion=false）要减弱动效');
  assert.deepEqual(strip(launchArgs({ dir: '/d', motion: false })), [...fixed, '--force-prefers-reduced-motion', 'about:blank']);
  assert.deepEqual(strip(launchArgs({ dir: '/d', motion: true })), [...fixed, 'about:blank'], 'motion=true 不加减弱动效');
});
