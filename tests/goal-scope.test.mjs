import test from 'node:test';
import assert from 'node:assert/strict';
import { devRun, PR, at } from './helpers/t3-db.mjs';
import { composeStepTask, fixBudget, validateSteps } from '../scripts/paios-lib.mjs';
import { goalFacts } from '../workbench/goal-evidence.mjs';

const now = Date.parse(at('2:00'));
const step = (name, kind, a, b, result, who) => ({ name, kind, status: 'completed',
  startedAt: a.includes('T') ? a : at(a), endedAt: b.includes('T') ? b : at(b), result, who });
const facts = (nodes, reviews = []) => goalFacts({ nodes, nights: [], reviews }, now);
const delivery = nodes => facts(nodes).units[0].engineering;
const initial = () => ({ steps: [{ title: '验收', goal: '核对', acceptance: '结果一致' }], questions: [] });

function task(version = 3, text = '总任务') {
  const payload = initial();
  const plan = validateSteps(payload.steps).steps;
  const x = devRun();
  const input = { ...x.input, id: 'task-s1', merge: true, task: composeStepTask(text, plan, plan[0], '') };
  if (version === 1) input.task = input.task.replace('核对\n\n验收', '核对\n验收');
  else input.fixes = fixBudget(plan, 1);
  const steps = x.steps.map(([name, kind, a, b, r, extra]) => step(name, kind, a, b, r, extra?.who));
  steps.splice(2, 0, step('head-0', 'step', '0:10', '0:10', { ok: true, state: 'OPEN', sha: 'c'.repeat(40) }));
  steps.unshift(step('repo-full', 'step', '0:00', '0:00', 'someone/demo'));
  const child = { steps, refs: [{ url: PR(7) }], run: { workflow: x.workflow, version: version + 5, runId: 'child',
    key: 'dev/task-s1/', input, startedAt: x.from, endedAt: x.to, status: 'completed', result: x.result,
    parentRunId: 'parent', parentWait: 'step-1' } };
  const parent = { run: { workflow: 'paios-task', version, runId: 'parent', key: 'task/task/',
    input: { project: input.project, task: '总任务', id: 'task', autoloop: false },
    startedAt: at('-1:00'), endedAt: at('1:00'), status: 'completed', result: { outcome: 'done',
      steps: [{ n: 1, title: '验收', status: 'done', prUrl: PR(7) }] } },
    steps: [step('plan-0', 'agent', '-1:01', '-1:03', payload, 'claude'),
      ...(version === 3 ? [step('ask-plan-ok-0', 'ask', '-1:30', '-1:32', { choice: '按这个拆' })] : []),
      step('tgate-0', 'step', '-1:50', '-1:51', { go: true }),
      step('step-1/start', 'step', '-1:58', '0:01', 'child'),
      step('step-1', 'wait', '0:02', '0:41', { outcome: 'completed', value: x.result })] };
  return [parent, child];
}

test('A2 三版分步各按派发时的确认点、正文和预算核对', () => {
  for (const v of [1, 2, 3]) assert.equal(delivery(task(v)), 'done', '版本 ' + v);
  const old = task(1);
  old[1].run.input.fixes = 3;
  assert.notEqual(delivery(old), 'done');
});

test('A2 完整交付记录不能替代整件阻塞、计划依据、有效的派发与原始终态', () => {
  for (const [reason, change] of Object.entries({
    整件阻塞: p => p.steps[0].result.questions.push({ q: '待定', recommendation: '无', blocksAll: true }),
    缺初始拆解: p => { p.steps[0].name = 'plan-2-0'; },
    无据改计划: p => p.steps.splice(1, 0, step('plan-2-0', 'agent', '-1:04', '-1:05', initial())),
    拦截: p => { p.steps[2].result.go = false; },
    过晚放行: p => { p.steps[2].endedAt = at('0:10'); },
    换执行方: (_, c) => { c.run.input.implementer = 'codex'; },
    开托管: (_, c) => { c.run.input.autoloop = true; },
    改截止: (_, c) => { c.run.input.softUntil = at('1:00'); },
    等待结果冲突: p => { p.steps.at(-1).result.value = {}; },
    终态矛盾: p => { p.run.result.outcome = 'parked'; },
  })) {
    const nodes = task();
    change(...nodes);
    assert.notEqual(delivery(nodes), 'done', reason);
  }
});

test('A2 拆解问题、无效拆解纠正和本人重拆分别保留原始依据', () => {
  const nodes = task(3, '总任务\n\n常浩的答复（问：沿用吗）：按推荐：沿用');
  const [p] = nodes;
  p.steps[0].result.questions.push({ q: '沿用吗', recommendation: '沿用', blocksAll: true });
  p.steps.splice(1, 0, step('ask-plan-0', 'ask', '-1:04', '-1:05', { choice: '按推荐' }),
    step('plan-2-0', 'agent', '-1:06', '-1:07', initial()));
  assert.equal(delivery(nodes), 'done');
  p.steps.splice(1, 1);
  assert.notEqual(delivery(nodes), 'done');
  const retry = task();
  retry[0].steps[0].result.steps = [];
  retry[0].steps.splice(1, 0, step('plan-2-0', 'agent', '-1:06', '-1:07', initial()));
  assert.equal(delivery(retry), 'done');
  const again = task(3, '总任务\n\n常浩看过上一次的拆法，要求重拆：改法\n上一次拆成：1. 验收');
  again[0].steps[1].name = 'ask-plan-ok-1';
  again[0].steps.splice(1, 0, step('ask-plan-ok-0', 'ask', '-1:04', '-1:05', { choice: '再拆一次', reason: '改法' }),
    step('plan-r0-0', 'agent', '-1:06', '-1:07', initial()));
  assert.equal(delivery(again), 'done');
  const { versions } = facts(again).units[0];
  assert.equal(versions.length, 2);
  assert.equal(versions[0].effectiveAt, undefined);
  assert.equal(versions[1].approvedBy, 'ask-plan-ok-1');
  assert.equal(versions[1].effectiveAt, at('-1:32'));
  again[0].steps[1].result.reason = '';
  assert.notEqual(delivery(again), 'done');
});

test('A2 两版独立审查允许有依据的返修，核实指定执行方和唯一原件', () => {
  const review = ({ version = 3, reviewer = 'codex', reviewers = ['codex'], extra = {}, twice = false } = {}) => {
    const value = { summary: '应补证据', verdict: 'fix', issues: ['少一步'], ...extra };
    const run = { runId: 'review', workflow: 'paios-review', version, status: 'completed',
      input: { project: '/repo', label: '独立审查', brief: '检查结果', reviewers },
      result: { ...value, reviewer }, startedAt: at('0:00'), endedAt: at('1:00') };
    const steps = [step('review-0', 'agent', '0:01', '0:05', value, reviewer)];
    if (twice) steps.push(step('review-1', 'agent', '0:06', '0:10', value, reviewer));
    return facts([], [{ run, steps }]).reviews[0].engineering;
  };
  assert.equal(review({ version: 2 }), 'done');
  for (const version of [2, 3]) {
    assert.equal(review({ version, extra: { verdict: 'pass', issues: [] } }), 'done');
    assert.equal(review({ version, extra: { verdict: 'pass', issues: ['P1：未修复'] } }), 'unverified');
  }
  assert.equal(review({ extra: { hardList: false } }), 'done');
  assert.equal(review({ reviewer: 'claude', reviewers: ['codex', 'claude'] }), 'done');
  for (const bad of [{ reviewer: 'claude' }, { reviewer: 'other', reviewers: ['other'] }, { twice: true },
    { extra: { hardList: 'false' } }, { version: 2, extra: { hardList: true } }]) assert.equal(review(bad), 'unverified');
});

test('A2 只审不合，补核硬清单不能代替完整审查或更换最终审查人', () => {
  const [, c] = task();
  const { run, steps } = c;
  run.parentRunId = run.parentWait = null;
  run.input.merge = false;
  run.result.merged = '按要求不合并';
  steps.splice(steps.findIndex(s => s.name.startsWith('checks')));
  const review = steps.at(-1);
  const read = step('head-1-b', 'step', '0:32', '0:33', steps.at(-2).result);
  steps.push(step('review-1-ev-0', 'agent', '0:30', '0:31', review.result, 'antigravity'), read);
  assert.equal(delivery([c]), 'done');
  review.result.issues = ['P1：仍有阻断'];
  assert.notEqual(delivery([c]), 'done');
  review.result.issues = [];
  run.result.reviewer = 'antigravity';
  assert.notEqual(delivery([c]), 'done');
  run.result.reviewer = 'codex';
  review.result = { verdict: 'pass' };
  assert.notEqual(delivery([c]), 'done');
});

test('A2 子任务与另一个目标共用 PR 时两边都留引用、暂停核准，投入只在共享项计一次', () => {
  const [parent, child] = task();
  const other = structuredClone(child);
  Object.assign(other.run, { parentRunId: null, parentWait: null, runId: 'second', key: 'dev/second/' });
  other.run.input.id = 'second';
  const r = facts([parent, child, other]);
  assert.equal(r.units.length, 2);
  for (const u of r.units) {
    assert.equal(u.engineering, 'unverified');
    assert.equal(u.items[0].url, PR(7));
    assert.equal(u.items[0].done, false);
  }
  assert.equal(r.shared.agents, 8);
  assert.equal(r.units[0].cost.agents, 1);
  assert.equal(r.units[1].cost.agents, 0);
  assert.equal(r.total.agents, 9);
});

test('A2 最后审查说通过但仍列问题，保留分步原报告和成本，不能核准交付', () => {
  const nodes = task();
  const before = facts(nodes);
  nodes[1].steps.find(s => s.name === 'review-1-0').result.issues = ['P1：实际未解决'];
  const after = facts(nodes), [unit] = after.units;
  assert.equal(unit.original, 'done');
  assert.equal(unit.engineering, 'unverified');
  assert.equal(unit.items[0].done, false);
  assert.deepEqual(before.total, after.total);
});
