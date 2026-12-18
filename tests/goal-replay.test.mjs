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
