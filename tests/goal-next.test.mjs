import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { goalNext } from '../workbench/goal-next.mjs';

const sample = name => JSON.parse(readFileSync(new URL('./fixtures/objectives/' + name + '.json', import.meta.url)));
const target = { project: 'desk', id: 'ship' };
const goal = { ...target, version: 'p1' };
const item = (id, version = 'v1', chain = 'lane') => ({
  id, project: 'app', object: id, chain, version, dimension: 'engineering', required: true, description: 'check ' + id
});
const first = item('first');
const plan = { goal, type: 'confirm', actor: 'owner', ref: 'plan', seq: 1, at: 0, seenAt: 0,
  statement: '交付', deadline: null, budget: { runs: 10, wallMs: null }, criteria: [first] };
const scope = ({ id, project, chain, object, version }) => ({ goal, criterion: id, project, chain, object, version });
const permit = (c = first, patch = {}) => ({ ...scope(c), at: 1, seenAt: 1, ref: 'permit-' + c.id,
  decision: 'allow', state: 'ready', ...patch });
const next = (evidence = [], patch = {}) => goalNext(target, { asOf: 100, complete: true,
  decisions: [plan], permissions: [permit()], reviews: [], evidence, ...patch });

test('原单已认领、父完子停，优先回查缺失产物。未认领则先核认领，不给重派许可', () => {
  const b = { ...scope(first), ...sample('B'), at: 2, seenAt: 3, ref: 'receipt',
    source: 'handback', trust: 'verified', mode: 'actual' };
  const result = next([b]);
  assert.equal(result.status, 'missing');
  assert.equal(result.primary.kind, 'verify-original');
  assert.deepEqual(result.primary.refs, ['receipt']);
  assert.ok(result.primary.reasons.includes('claimed-no-artifact'));
  assert.equal(result.primary.object, 'first');
  assert.ok(next([{ ...b, worker: { ...b.worker, claim: null } }]).primary.reasons.includes('claim-unknown'));
  assert.doesNotMatch(JSON.stringify(result), /redispatch|dispatchTask|execute/);
});


function series(keys, versions) {
  const segments = keys.map(sample);
  const { required, chain, mode } = segments[0];
  const criteria = required.map(id => item(id, versions[id], chain));
  const evidence = segments.flatMap(s => s.runs.map(run => ({ ...scope(criteria.find(c => c.id === run.item)),
    source: 'development', ref: run.id, run, trust: 'verified', mode: mode === 'trial' ? 'trial' : 'actual',
    at: run.end, seenAt: run.end })));
  const snapshot = { decisions: [{ ...plan, criteria }], asOf: segments.at(-1).until,
    permissions: criteria.map((c, i) => permit(c, { state: i ? 'check' : 'ready' })) };
  return { evidence, snapshot };
}

test('分时追加。首次保留缺口，再次耗尽提示换做法，最后不重做已交付的第一项', () => {
  const keys = [], expected = sample('expected');
  for (const key of ['A1', 'A2', 'A5']) {
    keys.push(key);
    const { evidence, snapshot } = series(keys, { first: 'v5', second: 'pending' });
    const result = next(evidence, snapshot);
    assert.equal(result.investment.wallMs, expected[key].wallMs);
    assert.equal(result.items.some(i => i.reasons.includes('fix-limit')), expected[key].pause);
    assert.deepEqual(result.items.map(i => i.criterion), expected[key].missing);
    assert.deepEqual(next([...evidence, ...evidence].reverse(), snapshot), result);
    if (key === 'A2') {
      assert.equal(result.status, 'stop');
      assert.equal(result.primary.kind, 'change-approach');
      assert.deepEqual(result.primary.refs, ['d1', 'd2']);
    }
    if (key === 'A5') {
      assert.equal(result.primary.criterion, 'second');
      assert.equal(result.primary.kind, 'verify-result');
    }
  }
});

test('分步试跑只在两项工程交齐后提交验收，未推断其他维度', () => {
  for (const keys of [['C1'], ['C1', 'C2']]) {
    const { evidence, snapshot } = series(keys, { first: 'v1', second: 'v2' });
    const r = next(evidence, snapshot);
    assert.equal(r.primary.kind, keys.length === 1 ? 'verify-result' : 'submit-for-acceptance');
    assert.equal(r.status, keys.length === 1 ? 'missing' : 'stop');
    assert.equal(r.results.adoption, 'unknown');
    assert.equal(r.results.acceptance, 'unknown');
    assert.equal(r.results.quality, 'unknown');
  }
});

const work = (id, start, end, reason = 'fix-limit', c = first) => ({
  ...scope(c), ref: id, source: 'development', at: end, seenAt: end, trust: 'verified', mode: 'actual',
  run: { id, item: c.object, status: 'stopped', start, end, reason, steps: [['review-0', start, end, 1, 'fix']] }
});
const a = work('a', 5, 15), b = work('b', 25, 35), d = work('d', 45, 55);

test('没有目标、读半批、权限缺失或错范围都不能给可做。撤回按当时可见时点生效', () => {
  assert.equal(next([], { decisions: [] }).status, 'missing');
  assert.equal(next([], { complete: false }).status, 'missing');
  const allowed = next();
  assert.equal(allowed.status, 'ready');
  assert.equal(allowed.primary.kind, 'consider-work');
  for (const patch of [{ project: 'x' }, { chain: 'x' }, { object: 'x' }, { version: 'x' },
    { criterion: 'x' }, { goal: { ...goal, version: 'other' } }, { seenAt: 101 }, { decision: 'deny' }])
    assert.equal(next([], { permissions: [permit(first, patch)] }).status, 'forbidden');
  assert.equal(next([], { permissions: [] }).status, 'forbidden');
  const lost = permit(first, { at: 40, seenAt: 70, ref: 'ban', decision: 'withdraw' });
  for (const permissions of [[permit(), lost], [lost, permit(), permit()]]) {
    assert.equal(next([], { asOf: 69, permissions }).status, 'ready');
    assert.equal(next([], { asOf: 70, permissions }).status, 'forbidden');
  }
  const withdraw = { ...plan, seq: 2, at: 50, seenAt: 90, type: 'withdraw', ref: 'undo' };
  const decisions = [withdraw, plan];
  assert.equal(next([], { decisions, asOf: 89 }).status, 'ready');
  const stopped = next([a], { decisions, asOf: 90 });
  assert.equal(stopped.status, 'forbidden');
  assert.equal(stopped.investment.runs, 1);
  assert.equal(stopped.primary.kind, 'no-action');
  assert.equal(next([], { decisions: [{ ...plan, seq: 2 }] }).status, 'missing');
});

test('等待说明等谁、等什么、何时核实。禁止优先，同一项同时记录缺证、停止及在途原因', () => {
  const wait = { who: 'owner', what: 'scope', checkAt: 140 };
  for (const state of ['dependency', 'owner', 'in-flight']) {
    const out = next([], { permissions: [permit(first, { state, wait })] });
    assert.equal(out.status, 'wait');
    assert.deepEqual(out.primary.wait, wait);
  }
  const permissions = [permit(first, { state: 'in-flight', wait, decision: 'deny' })];
  const result = next([a, b, { ...d, trust: 'reported' }], { permissions, decisions: [{ ...plan, budget: { runs: 2, wallMs: 20 } }] });
  assert.equal(result.status, 'forbidden');
  for (const cause of ['no-permission', 'incomplete-cost', 'run-limit', 'time-limit', 'in-flight', 'fix-limit'])
    assert.ok(result.primary.reasons.includes(cause), cause);
  assert.equal(result.primary.kind, 'no-action');
});

test('到期和预算等号边界停止。总投入跨版，旧版待核不能用新版小计证明有余', () => {
  for (const patch of [{ budget: { runs: 1, wallMs: null } }, { budget: { runs: null, wallMs: 10 } }, { deadline: 100 }])
    assert.equal(next([a], { decisions: [{ ...plan, ...patch }] }).status, 'stop');
  const v2 = { ...goal, version: 'p2' };
  const decisions = [plan, { ...plan, goal: v2, seq: 2, ref: 'new', at: 30, seenAt: 30, budget: { runs: 1, wallMs: null } }];
  assert.equal(next([a], { decisions }).status, 'forbidden');
  const permissions = [permit(first, { goal: v2, at: 31, seenAt: 31 })];
  assert.equal(next([a], { decisions, permissions }).status, 'stop');
  const unverified = next([{ ...a, trust: 'reported' }], { decisions, permissions });
  assert.equal(unverified.status, 'missing');
  assert.ok(unverified.primary.reasons.includes('incomplete-cost'));
});

test('普通重试区分独立终态与步骤尝试。别名、跨项和未知终态不伪造连续耗尽', () => {
  const retry = { ...b, run: { ...b.run, reason: 'retry' } };
  const alias = { ...a, ref: 'copy', run: { ...a.run, id: 'copy' } };
  assert.equal(next([a, alias]).status, 'ready');
  assert.equal(next([a, retry, d]).status, 'ready');
  assert.equal(next([a, b, { ...d, run: { ...d.run, reason: 'retry' } }]).status, 'ready');
  assert.equal(next([a, { ...b, run: { ...b.run, steps: [['review-0', 25, 35, 12, 'fix']] } }]).status, 'stop');
  assert.equal(next([a, { ...b, run: { ...b.run, reason: null } }, d]).status, 'missing');
  assert.equal(next([a, work('overlap', 10, 20)]).status, 'missing');
  const second = item('second');
  assert.equal(next([a, work('other', 25, 35, 'retry', second), d],
    { decisions: [{ ...plan, criteria: [first, second] }], permissions: [permit(), permit(second)] }).status, 'stop');
});
