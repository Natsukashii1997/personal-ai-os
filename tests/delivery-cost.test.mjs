import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { makeT3Db, at } from './helpers/t3-db.mjs';
import { readT3 } from '../workbench/t3-db.mjs';
import { deliveryCost } from '../verify/delivery-cost.mjs';

const now = Date.parse(at('6:00'));
const stamp = m => new Date(Date.parse(at('0:00')) + m * 60_000).toISOString();
const pr = 'https://github.com/example/app/pull/7';
const read = { ok: true, state: 'OPEN', sha: 'a'.repeat(40) };
const step = (name, kind, from, to, result) => ({
  name, kind, startedAt: stamp(from), endedAt: stamp(to), status: 'completed', result,
});
function dev(id, url = pr, start = 10, origin) {
  const repo = url.split('/').slice(3, 5).join('/');
  const input = { id, project: repo, task: '不应输出的正文' };
  if (origin) input.resume = { id: origin, url, touched: ['claude'] };
  const run = { workflow: 'paios-dev', version: 8, runId: 'r-' + id, key: 'dev/' + id + '/', input,
    startedAt: stamp(start), endedAt: stamp(start + 10), status: 'stopped' };
  const steps = [step('repo-full', 'step', start, start, repo)];
  if (origin) steps.push(step('resume-pr', 'step', start, start + 1, read));
  steps.push(step('impl-0', 'agent', start + 1, start + 3, { prUrl: url }),
    step('head-0', 'step', start + 3, start + 4, read),
    step('review-0-0', 'agent', start + 4, start + 6, { verdict: 'fix' }),
    step('fix-0-0', 'agent', start + 6, start + 9, { prUrl: url }));
  return { run, steps, refs: [{ url }] };
}
const report = (...nodes) => deliveryCost({ nodes, nights: [] }, now);
function split() {
  const child = dev('job-s1');
  Object.assign(child.run, { parentRunId: 'parent', parentWait: 'step-1' });
  const parent = {
    run: { runId: 'parent', workflow: 'paios-task', version: 3, key: 'task/job/', status: 'completed',
      startedAt: stamp(0), endedAt: stamp(25), input: { id: 'job', project: 'example/app', autoloop: false },
      result: { outcome: 'parked', steps: [{ n: 1, status: 'parked', prUrl: pr }] } },
    refs: [], steps: [
      step('plan-0', 'agent', 0, 5, { steps: [{ n: 1 }] }),
      step('ask-plan-ok-0', 'ask', 5, 8, { choice: '按这个拆' }),
      step('step-1/start', 'step', 9, 11, child.run.runId),
      step('step-1', 'step', 12, 21, { outcome: 'stopped' }),
    ],
  };
  return [parent, child];
}

test('T01 同一改动五次开发，原状态、四次续办、审查退回与实际返修独立保留', () => {
  const nodes = [dev('a'), ...[1, 2, 3, 4].map(i => dev('next' + i, pr.replace('example', 'EXAMPLE'), 10 + 15 * i, 'a'))];
  for (const n of nodes.slice(1)) n.run.input.project = 'example/app';
  nodes[4].steps.pop();
  const before = structuredClone(nodes);
  const r = report(...nodes);
  assert.deepEqual(nodes, before);
  assert.equal(r.pulls.length, 1);
  assert.equal(r.pulls[0].url, pr);
  assert.equal(r.pulls[0].runs.length, 5);
  assert.equal(r.pulls[0].cost.reviews, 5);
  assert.equal(r.pulls[0].cost.returned, 5);
  assert.equal(r.pulls[0].cost.fixes, 4);
  assert.equal(r.pulls[0].resumed.fixes, 3);
  assert.equal(r.rows[0].outcome, 'parked');
  assert.ok(r.rows.every(x => x.root === 'r-a'));
  assert.ok(!JSON.stringify(r).includes('不应输出'));
});

test('T02 分步父协调单列，派发可早于等待，续办回到原父，跨日不截断', () => {
  const [p, c] = split();
  const r = report(p, c, dev('resume', pr, 130, 'job-s1'));
  assert.equal(r.rows[0].answers, 1);
  assert.equal(r.rows[0].cost.knownMs, 300000);
  assert.equal(r.rows[2].root, 'parent');
  assert.equal(r.pulls[0].cost.agents, 6);
  assert.equal(r.total.agents, 7);
  assert.equal(r.total.knownMs, 19 * 60000);
  assert.equal(r.buckets.assigned.agents, 7);
});

test('T02 同号跨仓不合并，多个来源目标共用 PR 单列且不能分摊', () => {
  const r = report(dev('a'), dev('b'), dev('c', pr.replace('example', 'other')));
  assert.equal(r.pulls.length, 2);
  assert.equal(r.buckets.shared.agents, 6);
  assert.equal(r.buckets.assigned.agents, 3);
  assert.equal(r.total.agents, 9);
  assert.ok(r.rows.slice(0, 2).every(x => !x.root));
});

test('T03 同文、无 PR、受阻不借用别人的交付，失败也保留时长', () => {
  const bad = dev('bad');
  bad.refs = [];
  bad.steps = [step('impl-0', 'agent', 11, 12, { blocked: '受阻原文' })];
  const r = report(bad, dev('retry', pr, 33));
  assert.equal(r.buckets.unassigned.knownMs, 60000);
  assert.equal(r.rows[0].blocked, true);
  assert.equal(r.rows[0].url, null);
  assert.equal(r.pulls[0].cost.agents, 3);
  assert.ok(!JSON.stringify(r).includes('受阻原文'));
});

test('T04 重复导入和乱序不影响结果，不按同名、线程或尝试次数增减步骤', () => {
  const [p, c] = split();
  for (const s of c.steps) Object.assign(s, { attempts: 2, threadId: 'same' });
  const r = report(p, c);
  assert.equal(r.total.agents, 4);
  assert.equal(r.total.retried, 3);
  c.steps.reverse();
  assert.deepEqual(report(c, p, structuredClone(c)), r);
  const conflict = structuredClone(c);
  conflict.steps[0].endedAt = stamp(18);
  assert.throws(() => report(c, conflict), /冲突/);
  c.steps.push(structuredClone(c.steps[0]));
  assert.throws(() => report(p, c), /重复/);
});

test('T04 缺失、倒序、越界和未来时间不作零耗时，其他有效步骤不丢失', () => {
  for (const end of [null, 'invalid', stamp(11), stamp(22), stamp(500)]) {
    const node = dev('x');
    node.steps.at(-1).endedAt = end;
    const r = report(node);
    assert.equal(r.total.agents, 3);
    assert.equal(r.total.unknownTime, 1);
    assert.equal(r.total.knownMs, 240000);
    assert.ok(r.rows[0].reason);
  }
});

test('子运行身份、派出顺序、交接与多处地址有误都不能认领，原成本仍可见', () => {
  for (const breakIt of [
    (p, c) => c.run.parentRunId = 'orphan',
    (p, c) => c.run.parentWait = 'step-9',
    (p, c) => c.run.input.project = 'other',
    (p, c) => c.run.key = 'dev/other-s1/',
    (p, c) => c.run.input.id = 'other-s1',
    p => p.steps[2].result = 'wrong',
    p => p.steps[2].startedAt = stamp(11),
    p => p.steps[3].endedAt = stamp(19),
    p => p.steps[1].result = null,
    p => p.run.result.steps[0].prUrl = pr + '0',
    (p, c) => c.run.input.handoffRoot = 'wrong',
    (p, c) => c.refs.push({ url: pr.replace('app', 'other') }),
  ]) {
    const [p, c] = split();
    breakIt(p, c);
    const r = report(p, c);
    assert.equal(r.total.agents, 4);
    assert.equal(r.rows.find(x => x.id === c.run.runId).bucket, 'unassigned', String(breakIt));
  }
});

test('续办没有唯一的原任务、项目、分支回读和地址证据时不进入已归属统计', () => {
  for (const change of [
    t => t.run.input.resume.id = 'wrong',
    t => t.run.input.resume.url = pr + '0',
    t => t.run.input.project = 'other',
    t => t.run.key = 'dev/wrong/',
    t => t.steps[0].result = 'other/app',
    t => t.steps[1].result = { ...read, ok: false },
    t => t.steps[1].result = { ...read, state: 'CLOSED' },
    t => t.steps[1].endedAt = stamp(40),
    t => t.steps.splice(1, 1),
  ]) {
    const next = dev('b', pr, 30, 'a');
    change(next);
    const r = report(dev('a'), next);
    assert.equal(r.buckets.unassigned.agents, 3, String(change));
    assert.equal(r.buckets.assigned.agents, 3);
    assert.equal(r.total.agents, 6);
  }
});

test('真实 SQLite 只读快照，包含孤儿、失败和重试信息，原复盘结果不变', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cost-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = { id: 'one', workflow: 'paios-dev', input: { id: 'one', project: 'example/app' },
    from: stamp(0), to: stamp(10), status: 'stopped', steps: [['impl-0', 'agent', stamp(1), stamp(2), {}, { failed: 'failed' }]] };
  const path = makeT3Db(join(dir, 'data.sqlite'), { runs: [run, { ...run, parent: 'gone', id: 'orphan' }] });
  const db = new DatabaseSync(path);
  try { db.exec('ALTER TABLE workflow_steps ADD COLUMN attempts INTEGER DEFAULT 2'); } finally { db.close(); }
  const before = readT3(path, d => d.results());
  const r = deliveryCost(readT3(path, d => d.costs()), now);
  assert.equal(r.total.failed, 2);
  assert.equal(r.total.retried, 2);
  assert.equal(r.buckets.unassigned.knownMs, 120000);
  assert.deepEqual(readT3(path, d => d.results()), before);
});
