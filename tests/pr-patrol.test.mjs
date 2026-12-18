import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { createPrPatrol } from '../workbench/pr-patrol.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

test('巡视入口只在正式端口监听成功后复用现有的每分钟检查', () => {
  const server = new URL('../workbench/server.mjs', import.meta.url);
  const source = readFileSync(server, 'utf8');
  const entry = source.slice(source.indexOf('if (process.argv[1]')).replace('import.meta.url', 'moduleUrl');
  for (const port of [4317, 4318]) {
    let listen;
    const ticks = [], events = [];
    runInNewContext(entry, {
      moduleUrl: server.href, fileURLToPath, path, os: { homedir: () => '/test' },
      process: { argv: ['node', fileURLToPath(server)], env: { WORKBENCH_PORT: String(port) } },
      console: { log() {} }, DEFAULT_PORT: 4317,
      createWorkbenchServer: () => ({
        listen: (p, host, ready) => { listen = ready; },
        api: { results: { daily: async () => events.push('daily') } },
      }),
      createWatch: () => () => events.push('notify'),
      createPrPatrol: () => () => events.push('patrol'),
      setInterval: (fn, ms) => { assert.equal(ms, 60_000); ticks.push(fn); },
    });
    assert.deepEqual(events, []);
    listen();
    assert.equal(ticks.length, port === 4317 ? 1 : 0);
    ticks[0]?.();
    const once = ['notify', 'daily', 'patrol'];
    assert.deepEqual(events, port === 4317 ? [...once, ...once] : []);
  }
});

test('巡视入口仅启动固定的只读核查，运行跨分钟不重入，也不接收外部正文', () => {
  const child = new EventEmitter(), calls = [], logs = [];
  const patrol = createPrPatrol({
    start(...args) { calls.push(args); return child; },
    log: (...args) => logs.push(args),
  });
  patrol();
  patrol();
  assert.deepEqual(calls, [[
    '/usr/bin/python3', ['-B', path.join(root, 'scripts/pr_patrol.py'), '--tick'], { stdio: 'ignore' },
  ]]);
  child.emit('close', 0);
  patrol();
  assert.equal(calls.length, 2);
  assert.deepEqual(logs, []);
});

test('巡视入口隔离启动、退出和日志异常，迟到的关闭事件不影响下一轮', () => {
  const children = [], logs = [];
  let first = true;
  const patrol = createPrPatrol({
    start() {
      if (first) { first = false; throw new Error('启动细节'); }
      const child = new EventEmitter();
      children.push(child);
      return child;
    },
    log(...args) { logs.push(args); throw new Error('日志不可写'); },
  });
  patrol();
  patrol();
  children[0].emit('error', new Error('外部正文'));
  patrol();
  children[0].emit('close', 1);
  patrol();
  assert.equal(children.length, 2);
  children[1].emit('close', 2);
  patrol();
  children[2].emit('close', null, 'SIGTERM');
  patrol();
  children[3].emit('close', 0);
  assert.deepEqual(logs, Array.from({ length: 4 }, () => ['PR 巡视后的核查未完成']));
});

for (const file of ['pr_patrol_test.py', 'pr_receipts_test.py']) {
  test(`核查巡视和回执 · ${file}`, () => {
    const r = spawnSync(process.platform === 'darwin' ? '/usr/bin/python3' : 'python3',
      ['-B', '-m', 'unittest', 'discover', '-s', 'tests', '-p', file], { cwd: root, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /Ran [1-9]\d* tests? in /, `未运行 ${file}`);
  });
}
