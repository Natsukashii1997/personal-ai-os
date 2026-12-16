// 原工作流和 SQLite 真读写，T3、时钟、执行方、仓库与 store 均隔离。两种路径用同一句话。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadWorkflows } from './helpers/fake-t3.mjs';
import { makeT3Db } from './helpers/t3-db.mjs';
import { readT3 } from '../workbench/t3-db.mjs';

const reason = '额度用完，usage limit，retry in 2 hours';
async function replay(t, firstFails, over = {}) {
  let clock = Date.parse('2026-12-15T14:00:00Z');
  const machine = loadWorkflows('workflows/paios.ts', {
    now: () => ++clock,
    sh(cmd, args) {
      assert.equal(cmd, 'git');
      assert.deepEqual(args.slice(-3), ['remote', 'get-url', 'origin']);
      return { code: 0, out: 'https://github.com/someone/demo.git' };
    },
    agent(name) {
      if (firstFails && name === 'impl-0') return { outcome: 'failed', reason };
      return { outcome: 'done', value: { summary: '受阻', blocked: reason, prUrl: '' } };
    },
  });
  const input = { id: 'job', project: '/repo/demo', task: '原请求', implementer: 'claude', autoloop: true, fixes: 1, ...over };
  const result = await machine.run('paios-dev', input, 8, 'dev/job/');
  assert.equal(result.outcome, 'stopped');
  assert.equal(machine.started.length, 0);
  const dir = mkdtempSync(join(tmpdir(), 'c1-replay-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = makeT3Db(join(dir, 't3.sqlite'), { runs: machine.records.map(r => ({ ...r, steps:
    r.steps.map(s => [s.name, s.kind, s.from, s.to, s.result, { who: s.who, failed: s.failed }]) })) });
  const snapshot = readT3(file, db => db.costs({ forGoals: true }));
  assert.equal(snapshot.nodes.length, 1);
  return { snapshot, store: machine.store, at: clock };
}

for (const failed of [true, false]) test('原流程同文重放 · ' + (failed ? '调用失败触发额度判定并换家' : '交回受阻直接停止'), async t => {
  const { snapshot, store } = await replay(t, failed);
  const { steps, run } = snapshot.nodes[0];
  const calls = steps.filter(s => s.kind === 'agent');
  assert.deepEqual(calls.map(s => s.status), failed ? ['failed','completed'] : ['completed']);
  assert.equal(calls.at(-1).result.blocked, reason);
  assert.deepEqual(steps.filter(s => s.name.endsWith('-quota')).map(s => s.result), failed ? [true] : []);
  assert.equal(store.has('paios/quota/claude'), failed);
  assert.ok(!steps.some(s => s.name === 'open-pr'));
  assert.equal(run.input.fixes, 1);
  if (failed) assert.notEqual(calls[0].who, calls[1].who);
});
