import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { makeT3Db, at, devRun } from './helpers/t3-db.mjs';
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
      step('step-1', 'wait', 12, 21, { outcome: 'stopped' }),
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
  assert.equal(deliveryCost(readT3(path, d => d.costs()), now).total.attemptsUnknown, 2);
  const db = new DatabaseSync(path);
  try { db.exec('ALTER TABLE workflow_steps ADD COLUMN attempts INTEGER DEFAULT 2'); } finally { db.close(); }
  const before = readT3(path, d => d.results());
  const r = deliveryCost(readT3(path, d => d.costs()), now);
  assert.equal(r.total.failed, 2);
  assert.equal(r.total.retried, 2);
  assert.equal(r.buckets.unassigned.knownMs, 120000);
  assert.deepEqual(readT3(path, d => d.results()), before);
  const damage = new DatabaseSync(path);
  try {
    for (const table of ['workflow_runs', 'workflow_steps']) {
      damage.exec("UPDATE " + table + " SET result_json = '{'");
      assert.throws(() => readT3(path, d => d.costs()), /无法解析/);
      damage.exec('UPDATE ' + table + ' SET result_json = NULL');
    }
  } finally { damage.close(); }
});

function pair() {
  const [p, first] = split();
  const second = dev('job-s2', pr + '0', 30);
  Object.assign(second.run, { parentRunId: 'parent', parentWait: 'step-2' });
  p.run.result.steps.push({ n: 2, status: 'parked', prUrl: pr + '0' });
  p.run.endedAt = stamp(45);
  p.steps.push(step('step-2/start', 'step', 29, 31, second.run.runId), step('step-2', 'wait', 32, 42, { outcome: 'stopped' }));
  return [p, first, second];
}

test('两个子任务各开一份改动，父协调不重复摊给两份改动，反向派出证据不能遗失', () => {
  const [p, first, second] = pair();
  const r = report(p, first, second);
  assert.equal(r.pulls.length, 2);
  assert.deepEqual(r.pulls.map(x => x.cost.agents), [3, 3]);
  assert.equal(r.total.agents, 7);
  assert.ok(r.rows.every(x => x.root === 'parent'));
  // 父侧仍然保留派出记录。不能把脱落的子运行当作另一次顶层首发。
  delete first.run.parentRunId;
  delete first.run.parentWait;
  const after = report(p, first, second);
  assert.equal(after.rows[1].bucket, 'unassigned');
  assert.equal(after.rows[2].bucket, 'assigned');
  assert.equal(after.rows[2].root, 'parent');
  assert.deepEqual(after.pulls.map(x => [x.url, x.cost.agents, x.cost.knownMs]), [[pr + '0', 3, 420000]]);
  assert.equal(after.total.agents, 7);
});

test('分步按各自凭据核算，错版、派出缺失、重复认领或结束冲突不牵连另一份改动', () => {
  for (const change of [
    (p, a) => a.run.version = 7,
    (p, a) => a.run.input.project = 'wrong',
    p => p.steps.splice(2, 1),
    p => p.steps[3].result.outcome = 'completed',
    p => p.steps[2].result = 'wrong',
    (p, a, b, all) => all.push({ ...structuredClone(a), run: { ...a.run, runId: 'another' } }),
    (p, a, b, all) => all.splice(1, 1),
  ]) {
    const all = pair();
    change(...all, all);
    const r = report(...all);
    assert.deepEqual(r.pulls.map(x => x.url), [pr + '0'], String(change));
    assert.ok(r.rows.filter(x => x.kind === 'dev' && x.url === pr).every(x => !x.root));
  }
  const [p, a, b] = pair();
  p.steps.pop();
  const r = report(p, a, b);
  assert.deepEqual(r.pulls.map(x => x.url), [pr]);
  assert.equal(r.rows[2].bucket, 'unassigned');
});

test('拆解和确认约束全部子任务，上一条等待没有匹配的子运行也不能越过时间边界', () => {
  for (const change of [
    p => p.steps[1].result = null,
    p => p.run.key = 'task/other/',
    p => p.steps[3].endedAt = stamp(30),
    p => p.steps[1].endedAt = stamp(30),
  ]) {
    const [p, , b] = pair();
    change(p);
    assert.equal(report(p, b).pulls.length, 0, String(change));
  }
});

function trialSplit() {
  const [p, c] = split();
  const trial = 'try-2-' + 'a'.repeat(32);
  p.run.input.id = trial;
  p.run.key = 'task/' + trial + '/';
  c.run.input.id = trial + '-s1';
  c.run.key = 'dev/' + c.run.input.id + '/';
  return [p, c];
}

test('试跑子运行没有 PR 仍保留核实过的来源，不靠编号后缀或错误派出继承', () => {
  const [p, c] = trialSplit();
  c.refs = [];
  c.steps = [step('impl-0', 'agent', 11, 12, { blocked: '未开改动' })];
  delete p.run.result.steps[0].prUrl;
  const r = report(p, c);
  assert.equal(r.rows[1].bucket, 'unassigned');
  assert.equal(r.rows[1].source, 'trial');
  assert.equal(r.rows[1].root, null);
  assert.equal(r.pulls.length, 0);
  assert.equal(r.total.agents, 2);
  p.steps[2].result = 'other';
  assert.notEqual(report(p, c).rows[1].source, 'trial');
});

test('时间与交接异常不冒充本人答复，合法的失败步骤仍保留，不把未知尝试次数当作一次', () => {
  const blocked = dev('a');
  blocked.steps.push(step('ask-impl-0', 'ask', 19, 19, { choice: '' }));
  blocked.steps.at(-2).status = 'failed';
  blocked.steps.push(step('relay-impl-0', 'step', 10, 11, { host: true }));
  const r = report(blocked);
  assert.equal(r.rows[0].answers, 0);
  assert.deepEqual(r.rows[0].changes, []);
  assert.equal(r.total.failed, 1);
  assert.equal(r.total.attemptsUnknown, 3);
  assert.equal(r.buckets.unassigned.knownMs, 420000);
});

test('不把损坏的分支回读、伪造的等待、错误版本或不完整的时间证据当成归属', () => {
  for (const change of [
    (p, c) => c.steps[2].kind = 'sleep',
    (p, c) => c.steps[2].startedAt = stamp(10),
    (p, c) => c.run.version = 99,
    (p, c) => c.run.version = 7,
    p => p.run.version = 11,
    (p, c) => c.run.parentWait = '',
    p => p.steps[2].kind = 'agent',
    p => p.steps[3].kind = 'agent',
    p => p.steps[1].endedAt = stamp(11),
    (p, c) => c.run.endedAt = null,
    (p, c) => c.steps[1].startedAt = '2026-12-09T00:00:00Z',
  ]) {
    const [p, c] = split();
    change(p, c);
    const r = report(p, c);
    assert.equal(r.rows.find(x => x.id === c.run.runId).bucket, 'unassigned', String(change));
  }
});

test('原运行先存在，续办不能向前认领或和前次续办重叠，重复来源也不能猜', () => {
  const a = dev('a'), b = dev('b', pr, 30, 'a'), c = dev('c', pr, 35, 'a');
  assert.equal(report(a, dev('b', pr, 5, 'a')).buckets.unassigned.agents, 3);
  assert.equal(report(a, b, c).rows.at(-1).bucket, 'unassigned');
  const duplicate = structuredClone(a);
  duplicate.run.runId = 'different';
  assert.equal(report(a, duplicate, b).rows.at(-1).bucket, 'unassigned');
});

test('T04 要求重拆后采用新拆法，同毫秒落盘按记录顺序核对，问答不计 Agent 时长', () => {
  const [p, c] = split();
  p.steps[1].result = { choice: '再拆一次', reason: '小一点' };
  p.steps.splice(2, 0, step('plan-r0-0', 'agent', 8, 9, { steps: [{ n: 1 }] }),
    step('ask-plan-ok-1', 'ask', 9, 9, { choice: '按这个拆' }));
  p.steps.forEach((s, i) => s.ordinal = i);
  const r = report(p, c);
  assert.equal(r.rows[0].answers, 2);
  assert.equal(r.rows[0].cost.knownMs, 360000);
  assert.equal(r.rows[1].root, 'parent');
  p.steps.reverse();
  assert.deepEqual(report(p, c), r);
  p.steps.find(s => s.name === 'ask-plan-ok-1').result.choice = '再拆一次';
  assert.equal(report(p, c).rows[1].root, null);
});

test('夜班仅认本班派出及等待记录，执行方不能充当另一件工作的父任务', () => {
  const item = dev('night-2026-12-08-q-a');
  Object.assign(item.run, { parentRunId: 'night', parentWait: 'item-q-a' });
  Object.assign(item.run.input, { night: '2026-12-08', autoloop: true });
  const night = { runId: 'night', workflow: 'paios-night', input: { date: item.run.input.night },
    startedAt: stamp(0), endedAt: stamp(40), steps: [step('item-q-a/start', 'step', 9, 11, item.run.runId),
      step('item-q-a', 'wait', 12, 22, { outcome: 'stopped' })] };
  const testNight = n => deliveryCost({ nodes: [item], nights: [n] }, now).rows[0];
  assert.equal(testNight(night).bucket, 'assigned');
  for (const change of [n => n.steps[0].endedAt = stamp(9), n => n.steps[1].result.outcome = 'completed',
    n => n.steps[0].result = 'different', n => n.input.date = '2026-12-09', n => n.steps.pop()]) {
    const copy = structuredClone(night);
    change(copy);
    assert.equal(testNight(copy).bucket, 'unassigned');
  }
  delete item.run.input.night;
  assert.equal(testNight(night).bucket, 'unassigned');
  const b = dev('b', pr, 30, 'a');
  b.run.parentRunId = 'r-a';
  assert.equal(report(dev('a'), b).rows[1].root, null);
});

test('父侧补查的地址不能覆盖子运行，缺少子运行证据也不能借父侧地址认领', () => {
  const [p, c] = split();
  p.steps.push(step('pr-1', 'step', 22, 23, { pr: pr + '0' }));
  assert.equal(report(p, c).rows[1].root, null);
  c.refs = [];
  c.steps = [step('impl-0', 'agent', 11, 12, { blocked: '未开改动' })];
  const r = report(p, c);
  assert.equal(r.rows[1].url, null);
  assert.equal(r.pulls.length, 0);
  assert.equal(r.buckets.unassigned.agents, 1);
  assert.equal(r.buckets.assigned.agents, 1);
});

test('只有真实交接才算生效，已验证、已登记但未派发单列，伪造记录不冒充本人', () => {
  const d = dev('a');
  Object.assign(d.run.input, { handoff: true, autoloop: false, merge: true });
  const root = d.run.runId, taskId = 'a', until = stamp(45);
  const request = createHash('sha256').update(JSON.stringify([root, 1, 0, true, until])).digest('hex');
  const cmd = { runId: 'cmd', workflow: 'paios-handoff', version: 1, status: 'completed',
    key: 'handoff/' + root + '/' + request + '/' + Date.parse(stamp(14)),
    input: { root, taskId, turn: 1, revision: 0, request, target: true, until, expires: Date.parse(stamp(14)) },
    steps: [step('owner', 'step', 10, 10, d.run.input.project), step('change-mode', 'step', 10, 10, true)] };
  const open = { root, taskId, turn: 1, point: 'open', at: stamp(10), host: false, target: false, until: '', limit: '', revision: 0, request: '' };
  const next = { ...open, point: 'impl-0', turn: 2, at: stamp(11), host: true, target: true, until, revision: 1, request };
  d.steps[1].who = 'codex';
  d.steps.splice(1, 0, step('relay-open', 'step', 10, 10, open), step('relay-impl-0', 'step', 11, 11, next));
  d.steps.forEach((s, i) => s.ordinal = i);
  const get = () => deliveryCost({ nodes: [d], nights: [], commands: [cmd] }, now);
  assert.equal(get().rows[0].changes[0].action, '交出');
  assert.equal(get().requests[0].state, '已生效');
  d.steps.splice(3);
  assert.equal(get().rows[0].changes.length, 0);
  assert.equal(get().requests[0].state, '已登记，未见生效');
  cmd.steps[1].result = false;
  assert.equal(get().requests[0].state, '已验证，未见登记');
  cmd.input.target = false;
  assert.equal(get().requests[0].state, '待核对');
});

test('T01 最后一次续办通过，只改变本次的结果，旧运行继续停放', () => {
  const runs = [dev('a'), ...[1, 2, 3, 4].map(i => dev('resume' + i, pr, 10 + 20 * i, 'a'))];
  const last = runs.at(-1);
  const full = devRun();
  Object.assign(last.run, { status: 'completed', endedAt: stamp(136), result: { ...full.result, prUrl: pr } });
  const offset = t => (Date.parse(t) - Date.parse(full.from)) / 60000 + 92;
  last.steps = last.steps.slice(0, 2).concat(full.steps.map(([name, kind, from, to, result, extra]) =>
    ({ ...step(name, kind, offset(from), offset(to), result?.prUrl ? { ...result, prUrl: pr } : result), ...extra })));
  const r = report(...runs);
  assert.deepEqual(r.rows.map(x => x.outcome), ['parked', 'parked', 'parked', 'parked', 'done']);
  assert.equal(r.pulls[0].runs.length, 5);
  assert.equal(r.pulls[0].resumed.agents, 13);
});

test('T03 同文换执行方、换项目或相同毫秒开工均不能凭文字自动归并', () => {
  const first = dev('a'), next = dev('b', pr), other = dev('c', pr.replace('example', 'elsewhere'));
  first.run.input.implementer = 'claude';
  next.run.input.implementer = 'codex';
  first.refs = [];
  first.steps = [step('impl-0', 'agent', 11, 12, { blocked: '没有提交' })];
  const r = report(first, next, other);
  assert.equal(r.pulls.length, 2);
  assert.equal(r.rows[0].root, null);
  assert.equal(r.rows[1].root, 'r-b');
  assert.equal(r.rows[2].root, 'r-c');
  assert.deepEqual(report(other, next, first), r);
});

test('历史第 1、2 版的 impl 与 impl-fallback 均为实现，失败与接替分开保留', () => {
  for (const version of [1, 2]) {
    const old = dev('legacy');
    old.run.version = version;
    old.steps = [step('impl', 'agent', 10, 11, null), step('impl-fallback', 'agent', 11, 15, { prUrl: pr })];
    old.steps[0].status = 'failed';
    const r = report(old);
    assert.equal(r.total.impl, 2);
    assert.equal(r.total.other, 0);
    assert.equal(r.total.failed, 1);
    assert.equal(r.buckets.unassigned.knownMs, 300000);
    assert.equal(r.rows[0].url, pr);
  }
});

test('核实的试跑来源不因父侧 PR 冲突或成本时间异常而丢失，反向派发冲突独立阻断', () => {
  for (const mode of ['time', 'pr', 'reverse', 'both']) {
    const [p, c] = trialSplit();
    if (mode === 'pr') p.run.result.steps[0].prUrl = pr + '0';
    if (mode === 'time' || mode === 'both') c.steps.at(-1).endedAt = null;
    const badLink = mode === 'reverse' || mode === 'both';
    if (badLink) p.steps.push(step('step-2/start', 'step', 22, 23, c.run.runId));
    const r = report(p, c);
    const child = r.rows[1];
    assert.equal(child.source, badLink ? 'first' : 'trial', mode);
    assert.equal(child.bucket, 'unassigned', mode);
    assert.equal(child.root, null);
    assert.equal(r.total.agents, 4);
    assert.equal(r.pulls.length, 0);
    if (mode === 'pr') assert.equal(child.reason, '父子改动地址不一致');
    if (mode === 'time') assert.equal(child.cost.unknownTime, 1);
  }
});
