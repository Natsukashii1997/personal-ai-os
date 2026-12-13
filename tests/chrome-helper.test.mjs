// 页面测试的 Chrome 收尾：测试进程被强杀时看门 shell 收掉整组；清扫只删本测试建的、没人用的旧目录。不需要 Chrome。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GUARD, MARK, PREFIX, sweep } from './helpers/chrome.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const alive = pgid => { try { process.kill(-pgid, 0); return true; } catch { return false; } };

test('测试进程被强杀：看门 shell 两秒内连同它带起的进程整组关掉', async t => {
  // 子进程模拟一个测试：经看门起一个长跑进程（代替 Chrome），报出看门的编号，然后挂着
  const child = spawn(process.execPath, ['-e', `
    const { spawn } = require('node:child_process');
    const g = spawn('/bin/sh', ['-c', ${JSON.stringify(GUARD)}, 'paios-chrome-guard', 'sleep', '60'], { stdio: 'ignore', detached: true });
    console.log(g.pid); setInterval(() => {}, 1000);
  `], { stdio: ['ignore', 'pipe', 'inherit'] });
  const pgid = Number(await new Promise(r => child.stdout.once('data', d => r(String(d).trim()))));
  t.after(() => { try { process.kill(-pgid, 'SIGKILL'); } catch { /* 已经关了 */ } });
  await sleep(300);
  assert.ok(alive(pgid), '看门和长跑进程应该已经起来');
  child.kill('SIGKILL');
  for (let i = 0; i < 30 && alive(pgid); i += 1) await sleep(100);
  assert.equal(alive(pgid), false, '测试进程没了，整组还活着');
});

test('清扫：只删带标记、没人用、10 分钟没动的目录；别人的同前缀目录和刚建的都不碰', t => {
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
