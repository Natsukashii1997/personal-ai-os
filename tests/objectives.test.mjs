import test from 'node:test';
import assert from 'node:assert/strict';
import { objectiveAt } from '../workbench/objectives.mjs';

const target = { project: 'east', id: 'one' };
const goal = { ...target, version: 'v1' };
const criterion = { id: 'build', description: '同版检查通过', dimension: 'engineering',
  project: 'app', chain: 'original', object: 'package', version: 'r1', required: true };
const open = { type: 'confirm', seq: 1, at: 10, seenAt: 12, actor: 'owner', ref: 'decision-1', goal,
  statement: '完成两个项目的核对', deadline: 80, budget: { runs: 2, wallMs: null },
  criteria: [criterion, { ...criterion, id: 'check', project: 'other', required: false, reason: '首批不含' }] };
const stop = { goal, type: 'withdraw', seq: 2, at: 20, seenAt: 25, actor: 'owner', ref: 'decision-2' };
const change = { ...open, seq: 3, at: 30, seenAt: 31, ref: 'decision-3', goal: { ...goal, version: 'v2' } };
const read = (events, asOf = 50) => objectiveAt(target, events, asOf);

test('缺确认时不从工程倒推目标。跨项目同号、未来确认不串入历史', () => {
  assert.equal(read([], 0).state, 'unknown');
  assert.equal(read([open], 11).state, 'unknown');
  const other = { ...stop, goal: { ...goal, project: 'west' } };
  assert.equal(read([other, open, stop], 24).state, 'active');
  const v = read([open, stop], 25);
  assert.equal(v.state, 'withdrawn');
  assert.equal(v.active, null);
  assert.deepEqual(v.versions, [{ plan: open, endedBy: stop }]);
  v.versions[0].plan.criteria[0].version = 'mutated';
  assert.equal(criterion.version, 'r1');
});

test('改版、关闭与撤回均终止旧版。新决定先到不能跳过缺口，也不能倒序覆盖', () => {
  const v = read([change, open, stop, structuredClone(open), stop]);
  assert.deepEqual(v, read([open, stop, change]));
  assert.equal(v.active, 'v2');
  assert.equal(v.versions.length, 2);
  assert.equal(read([open, { ...stop, type: 'close' }]).state, 'closed');
  assert.equal(read([open, { ...change, seq: 2 }]).versions[0].endedBy.ref, change.ref);
  assert.throws(() => read([open, change]), /缺段/);
  assert.throws(() => read([open, { ...stop, seenAt: 45 }, change], 31), /缺段/);
  assert.throws(() => read([open, stop, { ...change, goal }]), /复用/);
  assert.throws(() => read([open, stop, { ...stop, type: 'close' }]), /冲突/);
  assert.throws(() => read([open, { ...stop, goal: change.goal }]), /版本/);
});

test('没有本人确认、范围不明、空标准、预算缺失等坏输入不能形成有效版本', () => {
  for (const patch of [{ actor: 'assistant' }, { ref: ' ' }, { deadline: undefined }, { budget: { runs: 1 } },
    { statement: '' }, { budget: { runs: -1, wallMs: 1 } }, { at: 13 }, { criteria: [] },
    { criteria: [criterion, criterion] }, { criteria: [{ ...criterion, version: '' }] },
    { criteria: [criterion, { ...criterion, id: 'omit', required: false }] }])
    assert.throws(() => read([{ ...open, ...patch }]));
});
