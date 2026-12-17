import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { objectiveReport } from '../workbench/outcome-evidence.mjs';

const sample = name => JSON.parse(readFileSync(new URL('./fixtures/objectives/' + name + '.json', import.meta.url)));
const target = { project: 'desk', id: 'release' };
const goal = { ...target, version: 'plan-1' };
const c = { ...sample('controls').scope, id: 'build', description: '原件通过核对', dimension: 'engineering', required: true };
const plan = { goal, type: 'confirm', actor: 'owner', seq: 1, ref: 'approve', at: 0, seenAt: 0,
  statement: '交齐并验证使用情况', deadline: null, budget: { runs: 8, wallMs: null }, criteria: [c] };
const base = { goal, project: c.project, chain: c.chain, object: c.object, version: c.version, criterion: c.id,
  source: 'handback', ref: 'bundle', mode: 'actual', trust: 'verified', at: 10, seenAt: 10 };
const handback = name => {
  const { order, worker, retest } = sample(name);
  return { ...base, order, worker, retest };
};
const read = (evidence, decisions = [plan], asOf = 100) => objectiveReport(target, { decisions, evidence, asOf });
const item = rows => read(rows).versions[0].criteria[0];
const empty = { adoption: 'unknown', acceptance: 'unknown', quality: 'unknown' };

test('B 原委托父完子停、无认领、自证或错版都缺证。同版独立复测只支持工程', () => {
  const b = handback('B');
  assert.equal(b.order.status, 'completed');
  assert.equal(b.worker.status, 'stopped');
  assert.equal(item([b]).status, 'missing');
  const ok = handback('controls');
  assert.deepEqual(read([ok]).versions[0].results, { engineering: 'met', ...empty });
  for (const patch of [{ parent: 'else' }, { claim: null }, { status: 'stopped' }, { bundle: null }])
    assert.equal(item([{ ...ok, worker: { ...ok.worker, ...patch } }]).status, 'missing');
  for (const patch of [{ reviewer: ok.worker.bundle.author }, { artifact: 'other' }, { version: 'old' }])
    assert.equal(item([{ ...ok, retest: { ...ok.retest, ...patch } }]).status, 'missing');
});

test('同号同产物跨目标、跨项目、错链、错对象、错版本或错标准不能串用', () => {
  const ok = handback('controls');
  for (const field of ['project', 'chain', 'object', 'version', 'criterion']) {
    const other = { ...ok, [field]: 'different', ref: 'other' };
    assert.equal(item([other]).status, 'missing', field);
    assert.deepEqual(item([other, ok]).refs, ['bundle']);
    if (field === 'criterion') continue;
    for (const entry of ['retest', 'bundle']) {
      const bad = structuredClone(ok);
      (entry === 'retest' ? bad.retest : bad.worker.bundle)[field] = 'different';
      assert.equal(item([bad]).status, 'missing');
    }
  }
  for (const field of ['project', 'id', 'version'])
    assert.equal(item([{ ...ok, goal: { ...goal, [field]: 'other' } }]).status, 'missing');
  const west = { ...c, id: 'west', project: 'west' };
  const both = read([ok], [{ ...plan, criteria: [c, west] }]).versions[0];
  assert.deepEqual(both.criteria.map(x => x.status), ['met', 'missing']);
  assert.equal(both.results.engineering, 'missing');
  assert.equal(both.criteria[1].version, west.version);
});

test('采用、本人验收、后续质量分别有正反证。转述、试跑、错来源不补齐，矛盾不能按最后一条覆盖', () => {
  const pairs = [['adoption', 'runtime'], ['acceptance', 'owner'], ['quality', 'followup']];
  const criteria = [c, ...pairs.map(([id]) => ({ ...c, dimension: id, id }))];
  const view = rows => read(rows, [{ ...plan, criteria }]).versions[0];
  const ok = handback('controls');
  const rows = pairs.map(([criterion, source]) => ({ ...base, criterion, source, ref: source, verdict: 'pass' }));
  assert.deepEqual(view([ok]).results, { engineering: 'met', adoption: 'missing', acceptance: 'missing', quality: 'missing' });
  for (const row of rows) {
    const d = row.criterion;
    assert.equal(view([row]).results[d], 'met');
    assert.equal(view([row]).results.engineering, 'missing');
    for (const patch of [{ mode: 'trial' }, { trust: 'reported' }, { source: 'handback' }, { verdict: 'unknown' }])
      assert.equal(view([{ ...row, ...patch }]).results[d], 'missing');
    const fail = { ...row, verdict: 'fail', ref: 'negative' };
    assert.equal(view([fail]).results[d], 'unmet');
    assert.equal(view([fail, row, row]).results[d], 'conflict');
    assert.deepEqual(view([row, fail]), view([fail, row]));
  }
  assert.deepEqual(Object.values(view([ok, ...rows]).results), Array(4).fill('met'));
  const omitted = { ...c, required: false, reason: '确认本轮排除' };
  assert.equal(read([ok], [{ ...plan, criteria: [omitted, criteria[1]] }]).versions[0].results.engineering, 'excluded');
});

test('证据到达前不可见，确认前的证据不能追认，引用冲突或输入损坏时拒绝出结论', () => {
  const ok = handback('controls');
  const later = { ...ok, seenAt: 40 };
  assert.equal(read([later], [plan], 39).versions[0].results.engineering, 'missing');
  assert.deepEqual(read([later, later], [plan], 40), read([later], [plan], 40));
  assert.equal(read([ok], [{ ...plan, at: 11, seenAt: 11 }]).versions[0].results.engineering, 'missing');
  assert.throws(() => read([ok, { ...ok, trust: 'reported' }]), /冲突/);
  for (const patch of [{ seenAt: 1 }, { ref: '' }, { trust: null }, { source: 'guess' }, { version: '' }, { mode: null }])
    assert.throws(() => read([{ ...ok, ...patch }]));
  assert.throws(() => read(null), /快照/);
});

// 原样例没有长期目标版本。在测试中显式给出确认范围和要核的产物版本，不从运行结果反填。
function fixture(first, versions) {
  const { chain, mode, required } = first;
  const criteria = required.map(id => ({ ...c, chain, object: id, id, version: versions[id] }));
  const decisions = [{ ...plan, criteria }];
  function rows(part) {
    return part.runs.map(run => ({ ...base, run, chain: part.chain, criterion: run.item, object: run.item,
      version: versions[run.item], source: 'development', ref: run.id, mode: mode === 'trial' ? 'trial' : 'actual',
      at: run.end, seenAt: run.end }));
  }
  return { decisions, rows };
}

for (const [parts, versions] of [[['A1', 'A2', 'A5'], { first: 'v5', second: 'pending' }],
  [['C1', 'C2'], { first: 'v1', second: 'v2' }]]) {
  test(parts.join(' → ') + ' 只追加当时可见的开发记录，逐项对照原缺口、实际投入和四个结果维度', () => {
    const expected = sample('expected'), evidence = [];
    const f = fixture(sample(parts[0]), versions);
    for (const name of parts) {
      const part = sample(name);
      evidence.push(...f.rows(part));
      const result = read(evidence, f.decisions, part.until);
      const { missing, pause, ...spent } = expected[name];
      assert.deepEqual(result.investment, spent);
      const v = result.versions[0];
      assert.deepEqual(v.criteria.filter(x => x.status !== 'met').map(x => x.id), missing);
      assert.deepEqual(v.results, { engineering: missing.length ? 'missing' : 'met', ...empty });
      assert.deepEqual(read([...evidence, ...evidence].reverse(), f.decisions, part.until), result);
    }
  });
}

test('交回原件的父子必须是两个不同运行，不能用同一编号自证', () => {
  const h = handback('controls');
  h.order.id = h.worker.parent = h.worker.id;
  assert.equal(item([h]).status, 'missing');
});

const first = sample('C1');
const f = fixture(first, { first: 'v1', second: 'v2' });
const [one] = f.rows(first);
const after = (rows, decisions = f.decisions) => read(rows, decisions, first.until + 100);
test('同一项错版仍计入既有投入，异项目或异链不计。主干错版和末审不通过均不能交齐', () => {
  const wrong = structuredClone(one);
  wrong.version = wrong.run.proof.reviewed = wrong.run.proof.merged = 'older';
  const result = after([wrong]);
  assert.equal(result.investment.runs, 1);
  assert.equal(result.versions[0].criteria[0].status, 'missing');
  assert.deepEqual(result.versions[0].criteria[0].pending, [wrong.ref]);
  for (const field of ['project', 'chain', 'object'])
    assert.equal(after([{ ...one, [field]: 'other' }]).investment.runs, 0);
  for (const field of ['merged', 'reviewed', 'checked', 'commit']) {
    const r = structuredClone(one);
    r.run.proof[field] = 'old';
    assert.equal(after([r]).versions[0].criteria[0].status, 'missing');
  }
  const bad = structuredClone(one);
  bad.run.steps.at(-1)[4] = 'fix';
  assert.equal(after([bad]).versions[0].criteria[0].status, 'missing');
});

test('换编号重播、重排步骤只计一次，同号改写和同一时段证据冲突拒绝核算', () => {
  const alias = structuredClone(one);
  alias.ref = alias.run.id = 'copy';
  alias.run.steps.reverse();
  assert.deepEqual(after([one, alias]).investment, after([one]).investment);
  alias.run.proof.merged = 'wrong';
  assert.throws(() => after([alias, one]), /运行副本冲突/);
  alias.run.id = one.run.id;
  alias.run.start -= 1;
  assert.throws(() => after([one, alias]), /运行副本冲突/);
});

test('换目标版本、撤回、重开均保留既有结果和实际投入，迟到的旧证据不能补新标准', () => {
  const [initial] = f.decisions;
  const next = { ...initial, goal: { ...goal, version: 'plan-2' }, seq: 2, ref: 'change',
    at: first.until + 1, seenAt: first.until + 2 };
  const stop = { ...next, type: 'withdraw', seq: 3, ref: 'withdraw', at: first.until + 3, seenAt: first.until + 3 };
  const resume = { ...next, goal: { ...goal, version: 'plan-3' }, seq: 4, ref: 'resume',
    at: first.until + 4, seenAt: first.until + 4 };
  const late = { ...one, seenAt: first.until + 5 };
  const history = [next, initial, stop];
  const a = after([late], history);
  assert.equal(a.active, null);
  assert.equal(a.state, 'withdrawn');
  assert.deepEqual(a.versions.map(v => v.criteria[0].status), ['met', 'missing']);
  const b = after([late], [...history, resume]);
  assert.equal(b.active, resume.goal.version);
  assert.deepEqual(b.versions.map(v => v.criteria[0].status), ['met', 'missing', 'missing']);
  assert.deepEqual(b.investment, after([one]).investment);
  assert.deepEqual(b.versions.map(v => v.investment.runs), [1, 0, 0]);
});

test('旧运行跨确认时刻结束保留投入，不追认工程。核对线索只带出处、时间、身份和可信度', () => {
  const late = { ...f.decisions[0], at: one.run.start + 1, seenAt: one.run.start + 1 };
  const result = after([one], [late]);
  assert.equal(result.investment.runs, 1);
  const v = result.versions[0];
  assert.equal(v.criteria[0].status, 'missing');
  const { goal: original, run, ...trace } = one;
  assert.deepEqual(v.trace, [trace]);
  assert.equal(after([{ ...one, trust: 'reported' }]).investment.runs, 0);
});

test('有明确失败证据标未满足，未完成与未核来源不当作失败。损坏的开发记录拒绝入账', () => {
  const failed = structuredClone(one);
  failed.run.proof.checks = 'failing';
  assert.equal(after([failed]).versions[0].criteria[0].status, 'unmet');
  failed.run.status = 'stopped';
  assert.equal(after([failed]).versions[0].criteria[0].status, 'missing');
  for (const patch of [{ id: '' }, { item: 'other' }, { steps: [] }, { end: first.until + 1 },
    { steps: [['review-1', 1, first.until + 1, 1, 'pass']] }])
    assert.throws(() => after([{ ...one, run: { ...one.run, ...patch } }]), /开发/);
});
