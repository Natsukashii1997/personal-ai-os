// 原工作流和 SQLite 真读写，T3、时钟、执行方、仓库与 store 均隔离。两种路径用同一句话。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadWorkflows } from './helpers/fake-t3.mjs';
import { makeT3Db } from './helpers/t3-db.mjs';
import { diagnosis } from '../workbench/diagnosis.mjs';
import { goalFacts } from '../workbench/goal-evidence.mjs';
import { readT3 } from '../workbench/t3-db.mjs';

const reason = '额度用完，usage limit，retry in 2 hours';
async function replay(t, firstFails, over = {}, version = 8, failure = reason) {
  let clock = Date.parse('2026-12-15T14:00:00Z');
  const machine = loadWorkflows('workflows/paios.ts', {
    now: () => ++clock,
    sh(cmd, args) {
      assert.equal(cmd, 'git');
      assert.deepEqual(args.slice(-3), ['remote', 'get-url', 'origin']);
      return { code: 0, out: 'https://github.com/someone/demo.git' };
    },
    agent(name) {
      if (firstFails && name === 'impl-0') return { outcome: 'failed', reason: failure };
      return { outcome: 'done', value: { summary: '受阻', blocked: reason, prUrl: '' } };
    },
  });
  const input = { id: 'job', project: '/repo/demo', task: '原请求', implementer: 'claude', autoloop: true, fixes: 1, ...over };
  const result = await machine.run('paios-dev', input, version, 'dev/job/');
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


function explain({ snapshot, at }) {
  const view = goalFacts(snapshot, at);
  view.goals = view.units.map(u => ({ id: u.id, members: [u.id], cost: u.cost, paused: u.engineering === 'unverified' }));
  const before = structuredClone({ view, snapshot });
  const first = diagnosis(view, snapshot, at);
  assert.deepEqual(first, diagnosis(view, snapshot, at));
  assert.deepEqual({ view, snapshot }, before);
  assert.equal(JSON.stringify(first).includes('原请求'), false);
  return first;
}

test('交回同样的额度描述，只有引擎确认的那次调用失败才计入额度判定', async t => {
  for (const failed of [false, true]) {
    const trial = await replay(t, failed);
    const report = explain(trial), [r] = report.runs;
    assert.equal(r.progress.kind, 'unknown');
    assert.equal(r.state, 'blocked');
    assert.equal(r.incidents.at(-1).hint, true);
    assert.equal(r.incidents.at(-1).quota, null);
    assert.equal(report.quota, +failed);
    assert.equal(report.failed, +failed);
    assert.equal(report.blocked, 1);
    assert.equal(report.total.agents, failed ? 2 : 1);
    assert.equal(JSON.stringify(report).includes('2 hours'), false);
    if (failed) assert.equal(r.incidents[0].quota, true);
  }
});

test('截止和关闭夜班在执行前拦下，不计作调用失败', async t => {
  for (const [over, state] of [[{ until: '2026-12-14T00:00:00Z' }, 'deadline'], [{ night: '2026-12-15' }, 'halt']]) {
    const trial = await replay(t, false, over);
    const r = explain(trial);
    assert.equal(r.runs[0].state, state);
    assert.equal(r.total.agents, 0);
    assert.equal(r.failed, 0);
  }
});

test('同名额度步骤早于失败、晚于下次调用、缺失或类型不符都不能确认额度', async t => {
  const orig = await replay(t, true);
  for (const mutate of [
    (q, calls) => q.startedAt = calls[0].startedAt,
    (q, calls) => q.endedAt = calls[1].endedAt,
    q => q.result = 'true', q => q.name = 'review-0-0-quota', q => q.status = 'failed',
  ]) {
    const trial = structuredClone(orig);
    const { steps } = trial.snapshot.nodes[0];
    mutate(steps.find(s => s.name === 'impl-0-quota'), steps.filter(s => s.kind === 'agent'));
    assert.equal(explain(trial).quota, 0);
  }
});

test('第 4 版额度写入没有返回值，实际失败与随后正常交回受阻分别计数', async t => {
  const trial = await replay(t, true, {}, 4);
  assert.ok(trial.store.has('paios/quota/claude'));
  const { steps } = trial.snapshot.nodes[0];
  const q = steps.find(s => s.name === 'impl-0-quota');
  assert.equal(q.result, null);
  const d = explain(trial);
  assert.deepEqual([d.failed,d.quota,d.blocked,d.uncertain], [1,1,1,0]);
  assert.equal(d.runs[0].incidents[0].quota, true);
  const previous = structuredClone(trial);
  previous.snapshot.nodes[0].run.version = 3;
  assert.equal(explain(previous).quota, 1);
  for (const change of [
    s => s.result = true, s => s.status = 'failed', s => s.startedAt = steps[0].startedAt,
    s => s.endedAt = steps.at(-1).endedAt, s => s.kind = 'sleep', s => s.name = 'impl-1-quota',
  ]) {
    const other = structuredClone(trial);
    change(other.snapshot.nodes[0].steps.find(s => s.name === q.name));
    const out = explain(other);
    assert.deepEqual([out.failed,out.quota,out.noQuotaCheck], [1,0,1]);
  }
});

test('第 4 版普通失败未见额度写入，直接交回额度文字也不算调用失败', async t => {
  for (const failed of [true,false]) {
    const trial = await replay(t, failed, {}, 4, '连接中断');
    assert.equal(trial.store.has('paios/quota/claude'),false);
    const d = explain(trial);
    assert.deepEqual([d.failed,d.noQuotaCheck,d.quota,d.blocked], [+failed,+failed,0,1]);
    assert.equal(d.runs[0].state,'blocked');
  }
});

test('新版空返回或不支持的版本均不采信额度，失败本身仍保留', async t => {
  const sample = await replay(t, true);
  for (const change of [
    (n,q) => q.result = null,
    n => n.run.version = 99,
  ]) {
    const trial = structuredClone(sample);
    const node = trial.snapshot.nodes[0];
    change(node,node.steps.find(s => s.name === 'impl-0-quota'));
    const d = explain(trial);
    assert.deepEqual([d.failed,d.noQuotaCheck,d.quota], [1,1,0]);
  }
});

test('同名判定重复仍由原始成本账拒绝整份快照', async t => {
  const trial = await replay(t, true);
  const { steps } = trial.snapshot.nodes[0];
  steps.push({ ...steps.find(s => s.name === 'impl-0-quota') });
  assert.throws(() => explain(trial), /步骤身份缺失或重复/);
});

test('恢复核对沿用真实工作流派出顺序，反复读取也不会追加调用',async t=>{
  const { attemptsOf } = await import('../workbench/recovery-attempts.mjs');
  for (const [fail,over,expect] of [[true,{},['continue','stop']],[false,{},['stop']],
    [false,{night:'2026-12-15'},['stop']],[false,{until:'2026-12-14T00:00:00Z'},['stop']]]) {
    const trial = await replay(t,fail,over);
    const [run] = explain(trial).runs;
    const before = structuredClone(trial);
    for (let i=0;i<2;i++) {
      const events = attemptsOf(trial.snapshot.nodes[0],run,trial.at);
      assert.deepEqual(events.map(e=>e.expected),expect);
      assert.ok(events.every(e=>e.agree));
    }
    assert.deepEqual(trial,before);
  }
});
