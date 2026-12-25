import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { replayGoal } from '../workbench/goal-replay.mjs';

const fx = name => JSON.parse(readFileSync(new URL('./fixtures/objectives/' + name + '.json', import.meta.url)));
const target = { project: 'atlas', id: 'report' };
const goal = { ...target, version: 'g1' };
const item = (id, version = 'v2') => ({ id, version, project: 'app', chain: 'main', object: id,
  description: id + ' 工程交付', required: true, dimension: 'engineering' });
const first = item('first');
const plan = { goal, seq: 1, type: 'confirm', actor: 'owner', ref: 'start', at: 1, seenAt: 1,
  statement: '交齐必交项', deadline: null, budget: { runs: 10, wallMs: null }, criteria: [first] };
const scope = ({ id, project, object, chain, version }) =>
  ({ goal, criterion: id, project, object, chain, version, mode: 'actual', trust: 'verified' });
const permit = c => ({ ...scope(c), ref: 'allow-' + c.id, at: 2, seenAt: 2, state: 'ready', decision: 'allow' });
const page = (rows = {}, asOf = 100, previous = null) => {
  const groups = { decisions: [], permissions: [], evidence: [], reviews: [], settlements: [], ...rows };
  return { ...groups, complete: true, asOf, previous, count: Object.values(groups).reduce((n, a) => n + a.length, 0) };
};
const start = { decisions: [plan], permissions: [permit(first)] };
const replay = (rows, at) => replayGoal(target, page(rows, at));

test('只读进度单列出标准和核对出处。没有确认不能倒推开工', () => {
  const r = replay(start);
  assert.equal(r.status, 'ok');
  assert.equal(r.result.primary.kind, 'consider-work');
  assert.equal(r.progress.criteria[0].description, 'first 工程交付');
  assert.equal(r.progress.criteria[0].status, 'missing');
  assert.ok(r.progress.refs.includes('allow-first'));
  assert.equal(r.progress.next, '按已核范围考虑推进');
  assert.equal(replay({ permissions: start.permissions }).result.status, 'missing');
});

test('完整前缀才交检查点。重开、迟到、乱序和重复回放与一次全算逐字相同', () => {
  const revoke = { ...permit(first), decision: 'deny', ref: 'revoked', at: 8, seenAt: 12 };
  const late = { ...permit(first), ref: 'old', at: 6, seenAt: 20 };
  const full = { ...start, permissions: [late, ...start.permissions, revoke, revoke] };
  const before = replay(full, 11);
  assert.equal(before.result.status, 'ready');
  assert.deepEqual(before, replay(start, 11));
  assert.equal(replay(full, 12).result.status, 'forbidden');
  const saved = JSON.stringify(before.checkpoint);
  const fresh = replayGoal(target, page({ permissions: [revoke, late] }, 20, before.checkpoint.digest), saved);
  assert.equal(fresh.result.status, 'forbidden');
  assert.equal(JSON.stringify(fresh), JSON.stringify(replay(full, 20)));
  assert.equal(JSON.stringify(before.checkpoint), saved);
});

test('拒读、断尾、漏批、数量不对和损坏不前移，不复用旧许可；只接受本目标的有效检查点', () => {
  const old = replay(start, 8).checkpoint;
  const valid = page({}, 12, old.digest);
  for (const batch of [{ ...valid, complete: false }, { ...valid, count: 1 }, { ...valid, previous: null },
    { ...valid, asOf: 3 }, { ...valid, permissions: undefined }, JSON.stringify(valid).slice(0, -2), null,
    page({ decisions: [{ ...plan, ref: 'late', seq: 3 }] }, 12, old.digest)]) {
    const out = replayGoal(target, batch, old);
    assert.equal(out.status, 'unknown');
    assert.deepEqual(out.checkpoint, old);
    assert.equal(out.result, null);
  }
  for (const cp of [{ ...old, asOf: 3 }, '{', { ...old, digest: 'changed' }]) {
    const out = replayGoal(target, valid, cp);
    assert.equal(out.status, 'unknown');
    assert.equal(out.checkpoint, null);
  }
  assert.equal(replayGoal({ ...target, id: 'another' }, valid, old).checkpoint, null);
  assert.equal(replayGoal(target, JSON.stringify(valid), JSON.stringify(old)).result.status, 'ready');
});

const failed = { ...scope(first), ...fx('B'), source: 'handback', at: 3, seenAt: 3, ref: 'claim', version: 'v1' };
const fixed = { ...scope(first), source: 'development', at: 30, seenAt: 30, ref: 'fixed',
  run: { id: 'dev', item: first.object, status: 'completed', start: 15, end: 30, reason: null,
    independent: true, steps: [['review-0', 15, 30, 1, 'pass']],
    proof: { reviewed: first.version, merged: first.version, commit: 'abc', checked: 'abc', checks: 'passing' } } };
const end = { ...scope(first), at: 40, seenAt: 40, ref: 'ended', status: 'terminated',
  noFurtherAction: true, worker: failed.worker.id, order: failed.order.id, version: failed.version };
const more = { ...end, status: 'running', at: 45, seenAt: 50, noFurtherAction: false, ref: 'active' };
const complete = { ...start, evidence: [failed, fixed], settlements: [end] };

test('同单同子跨版反证不能被结清掩盖，不能用标准版补实际版。矛盾未读全时不推进', () => {
  const prior = replay(complete, 49);
  assert.equal(prior.result.primary.kind, 'submit-for-acceptance');
  for (const change of [{ version: first.version }, { goal: { ...goal, version: 'g2' } }, { version: null },
    { trust: 'reported', version: 'other' }, { criterion: 'second' }]) {
    const objection = { ...more, ...change };
    assert.deepEqual(replay({ ...complete, settlements: [objection, end] }, 49), prior);
    const out = replayGoal(target, page({ settlements: [objection] }, 50, prior.checkpoint.digest), prior.checkpoint);
    assert.equal(out.status, 'unknown');
    assert.equal(out.reason, 'verify-original-version');
    assert.ok(out.refs.includes('active') && out.refs.includes('claim'));
    assert.equal(out.result, null);
    assert.deepEqual(out.checkpoint, prior.checkpoint);
  }
  const held = replay({ ...complete, settlements: [more, end] });
  assert.equal(held.result.primary.kind, 'verify-version');
  assert.ok(held.result.primary.reasons.includes('settlement-conflict'));
  const newer = { ...end, at: 55, seenAt: 55, ref: 'rechecked' };
  assert.equal(replay({ ...complete, settlements: [more, newer, end] }).result.primary.kind, 'submit-for-acceptance');
});

test('独立的链、项目、对象和试跑不构成跨版反证；在途许可也要核实原版本', () => {
  for (const patch of [{ project: 'other' }, { chain: 'another' }, { object: 'other' }, { mode: 'trial' }]) {
    const altered = { ...more, version: 'other', ...patch };
    assert.equal(replay({ ...complete, settlements: [end, altered] }).result.primary.kind, 'submit-for-acceptance');
  }
  const flight = { ...permit(first), state: 'in-flight', order: end.order, worker: end.worker };
  const input = { ...start, evidence: [fixed], permissions: [flight], settlements: [{ ...end, version: first.version }] };
  assert.equal(replay(input).result.primary.kind, 'submit-for-acceptance');
  assert.equal(replay({ ...input, settlements: [...input.settlements, more] }).status, 'unknown');
  assert.equal(replay({ ...input, settlements: [{ ...more, version: first.version }] }).status, 'unknown');
});

test('原委托和合格交回分开核对，只有工程交齐。错版、撤回和换版不复用旧成果', () => {
  const { scope: scopeData, order, worker, retest } = fx('controls');
  const c = { ...first, ...scopeData };
  const ok = { ...scope(c), order, worker, retest, at: 5, seenAt: 6, ref: 'ok', source: 'handback' };
  const input = { decisions: [{ ...plan, criteria: [c] }], permissions: [permit(c)], evidence: [ok] };
  const r = replay(input);
  assert.equal(r.result.primary.kind, 'submit-for-acceptance');
  assert.equal(r.progress.results.engineering, 'met');
  for (const k of ['acceptance', 'adoption', 'quality']) assert.notEqual(r.progress.results[k], 'met');
  assert.equal(replay({ ...input, evidence: [{ ...ok, version: 'v1' }] }).result.primary.kind, 'verify-version');
  const cancel = { goal, ref: 'cancel', seq: 2, type: 'withdraw', actor: 'owner', at: 11, seenAt: 13 };
  const held = replay({ ...start, evidence: [failed], decisions: [plan, cancel] });
  assert.equal(held.result.status, 'forbidden');
  assert.ok(held.progress.refs.includes('claim'));
  const newGoal = { ...goal, version: 'g2' };
  const replacement = { ...plan, goal: newGoal, seq: 2, at: 20, seenAt: 20, ref: 'next' };
  const later = { ...start, decisions: [replacement, plan], evidence: [failed],
    permissions: [{ ...permit(first), goal: newGoal, at: 22, seenAt: 22 }] };
  assert.equal(replay(later).result.primary.kind, 'verify-original');
  assert.equal(replay({ ...later, settlements: [end] }).result.status, 'ready');
});

test('封存案例分批重开与整段逐点重算一致。父完子停不交付，两次耗尽才暂停，试跑不推定采用', () => {
  const b = replay({ ...start, evidence: [{ ...failed, version: first.version }] });
  assert.equal(b.result.primary.kind, 'verify-original');
  assert.ok(b.progress.reasons.includes('claimed-no-artifact'));
  assert.equal(b.result.candidates.length, 0);
  const expected = fx('expected');
  for (const keys of [['A1', 'A2', 'A5'], ['C1', 'C2']]) {
    const trial = keys[0] === 'C1';
    const criteria = fx(keys[0]).required.map((id, i) => ({
      ...item(id, (trial ? ['v1', 'v2'] : ['v5', 'pending'])[i]), chain: fx(keys[0]).chain }));
    const setup = { decisions: [{ ...plan, at: 0, seenAt: 0, criteria }],
      permissions: criteria.map((c, i) => ({ ...permit(c), state: i ? 'check' : 'ready' })) };
    const batches = keys.map(k => fx(k).runs.map(run => ({ ...scope(criteria.find(c => c.id === run.item)),
      source: 'development', ref: run.id, run, at: run.end, seenAt: run.end, mode: trial ? 'trial' : 'actual' })));
    let checkpoint = null;
    for (const [i, k] of keys.entries()) {
      const at = fx(k).until;
      const batch = page({ ...(i ? {} : setup), evidence: batches[i] }, at, checkpoint?.digest);
      const out = replayGoal(target, batch, checkpoint ? JSON.stringify(checkpoint) : null);
      const all = replay({ ...setup, evidence: [...batches.flat(), ...batches.flat()].reverse() }, at);
      assert.equal(out.status, 'ok');
      assert.equal(JSON.stringify(out), JSON.stringify(all));
      assert.deepEqual(out, replayGoal(target, batch, checkpoint));
      assert.deepEqual(out, replayGoal(target, { ...batch, previous: out.checkpoint.digest }, out.checkpoint));
      assert.equal(replayGoal(target, batch, out.checkpoint).status, 'unknown');
      assert.equal(out.result.investment.wallMs, expected[k].wallMs);
      assert.deepEqual(out.progress.criteria.filter(c => c.status !== 'met').map(c => c.id), expected[k].missing);
      assert.equal(out.result.primary.kind === 'change-approach', expected[k].pause);
      if (k === 'A1') assert.equal(out.result.items.find(i => i.criterion === 'first').status, 'ready');
      if (k === 'A5') assert.equal(out.result.primary.criterion, 'second');
      if (k === 'C2') {
        assert.equal(out.progress.results.engineering, 'met');
        assert.notEqual(out.progress.results.adoption, 'met');
      }
      checkpoint = out.checkpoint;
    }
  }
});

test('不完整的撤权不能以错版被略过；同号的别项目不得进入本目标的进度单', () => {
  const old = replay(start, 9).checkpoint;
  const revoked = { ...permit(first), at: 10, seenAt: 10, ref: 'revoked', version: null, decision: 'deny' };
  const batch = page({ permissions: [revoked] }, 11, old.digest);
  assert.deepEqual(replayGoal(target, batch, old).checkpoint, old);
  assert.equal(replayGoal(target, batch, old).result, null);
  const foreign = { ...permit(first), ref: 'other', goal: { ...goal, project: 'different' } };
  const out = replay({ decisions: [plan], permissions: [foreign] });
  assert.equal(out.result.status, 'forbidden');
  assert.equal(out.progress.refs.includes('other'), false);
  assert.equal(replay({ ...start, permissions: [{ ...permit(first), chain: 'different' }] }).result.status, 'forbidden');
});

test('序号、截止时刻和摘要相同也不能用任意错误的上一批编号重新读取可做建议', () => {
  const old = replay(start, 9).checkpoint;
  const bad = page({}, 9, 'f'.repeat(64));
  assert.equal(replayGoal(target, bad, old).status, 'unknown');
});
