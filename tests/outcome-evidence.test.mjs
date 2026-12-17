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
  const criteria = [c, ...pairs.map(([id]) => ({ ...c, dimension: id, id,
    ...(id === 'quality' && { window: { from: 2, until: 10 } }) }))];
  const view = rows => read(rows, [{ ...plan, criteria }]).versions[0];
  const ok = handback('controls');
  const rows = pairs.map(([criterion, source]) => ({ ...base, criterion, source, ref: source, verdict: 'pass',
    ...(criterion === 'quality' && { coverage: { from: 2, until: 10 } }) }));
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
      assert.deepEqual(result.investment, { ...spent, complete: true, pending: [] });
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
  assert.equal(result.versions[0].trace[0].reason, 'version-mismatch');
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
  assert.deepEqual(v.trace, [{ ...trace, reason: 'started-before-confirmation' }]);
  const reported = after([{ ...one, trust: 'reported' }]);
  assert.equal(reported.investment.runs, 0);
  assert.equal(reported.investment.complete, false);
  assert.equal(reported.versions[0].investment.complete, false);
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

const end = { goal, actor: 'owner', type: 'withdraw', ref: 'stop', seq: 2, at: 50, seenAt: 50 };
function work(id, start, at) {
  return { ...base, at, seenAt: at, ref: id, source: 'development',
    run: { id, item: c.object, start, end: at, status: 'completed', steps: [['review-0', start, at, 1, 'pass']],
      proof: { reviewed: c.version, merged: c.version, checked: 'head', commit: 'head', checks: 'passing' } } };
}

test('撤回、关闭或换版的当刻起，旧版新开工只计投入，不证明交付。已在途与迟到原件分别保留', () => {
  for (const decision of [end, { ...end, type: 'close' },
    { ...plan, ...end, type: 'confirm', goal: { ...goal, version: 'plan-2' } }]) {
    for (const start of [50, 60]) {
      const r = read([work('after', start, 80)], [plan, decision]);
      assert.equal(r.versions[0].results.engineering, 'missing');
      assert.equal(r.versions[0].trace[0].reason, 'started-after-end');
      assert.deepEqual(r.versions[0].criteria[0].pending, ['after']);
      assert.equal(r.investment.runs, 1);
      assert.equal(r.investment.wallMs, 80 - start);
      if (decision.type === 'confirm') assert.equal(r.versions[1].results.engineering, 'missing');
    }
    for (const row of [work('in-flight', 49, 80), { ...work('early', 10, 30), seenAt: 80 }])
      assert.equal(read([row], [plan, decision]).versions[0].results.engineering, 'met');
  }
  const late = [plan, { ...end, seenAt: 90 }], rows = [work('start', 51, 70)];
  assert.equal(read(rows, late, 89).versions[0].results.engineering, 'met');
  assert.equal(read(rows, late, 90).versions[0].results.engineering, 'missing');
});

test('交回缺少开工时间按交回时点核对。独立的实际使用事实可以后补，不能重开旧版', () => {
  const h = handback('controls');
  const ds = [{ ...plan, criteria: [c, { ...c, id: 'use', dimension: 'adoption' }] }, end];
  const runtime = { ...base, criterion: 'use', ref: 'later', source: 'runtime', verdict: 'pass', at: 75, seenAt: 80 };
  const r = read([{ ...h, at: 50, seenAt: 80 }, runtime], ds);
  assert.equal(r.active, null);
  assert.equal(r.versions[0].results.engineering, 'missing');
  assert.equal(r.versions[0].results.adoption, 'met');
  assert.equal(read([{ ...h, seenAt: 80 }], ds).versions[0].results.engineering, 'met');
});

test('后续质量须约定观察时段且核实覆盖全期。早报、只覆盖尾段、未来覆盖、试跑均不足', () => {
  const window = { from: 30, until: 80 };
  const q = { ...c, dimension: 'quality', window };
  const good = { ...base, source: 'followup', verdict: 'pass', at: 80, seenAt: 85, coverage: window };
  const state = (rows, asOf = 100, criterion = q) =>
    read(rows, [{ ...plan, criteria: [criterion] }], asOf).versions[0].results.quality;
  assert.equal(state([good], 84), 'missing');
  assert.equal(state([good], 85), 'met');
  assert.equal(state([good], 100, { ...q, window: undefined }), 'missing');
  for (const patch of [{ at: 40, seenAt: 40 }, { coverage: undefined }, { coverage: { from: 31, until: 80 } },
    { coverage: { from: 30, until: 79 } }, { coverage: { from: 30, until: 81 } }, { mode: 'trial' }])
    assert.equal(state([{ ...good, ...patch }]), 'missing');
  const failure = { ...good, ref: 'incident', at: 45, seenAt: 46, verdict: 'fail', coverage: undefined };
  assert.equal(state([failure], 46), 'unmet');
  assert.equal(state([{ ...failure, at: 29 }]), 'missing');
  assert.equal(state([{ ...failure, trust: 'reported' }]), 'missing');
  assert.equal(state([failure, good]), 'conflict');
  for (const invalid of [{ from: 80, until: 80 }, { from: 4, until: 1 }, { from: 0 }, { from: -1, until: 2 }])
    assert.throws(() => state([], 100, { ...q, window: invalid }), /观察/);
});

test('已核投入保留小计，未核投入使该版和总计不完整。错项目、未到达不影响完整性', () => {
  const known = work('earlier', 10, 20), unknown = { ...work('later', 30, 45), trust: 'reported', seenAt: 60 };
  const other = { ...unknown, project: 'elsewhere' };
  const before = read([known, unknown], [plan], 59);
  assert.equal(before.investment.complete, true);
  assert.deepEqual(before.investment, read([known, other]).investment);
  const changed = { ...plan, ...end, type: 'confirm', goal: { ...goal, version: 'plan-2' } };
  const mixed = read([known, unknown, unknown], [plan, changed]);
  assert.deepEqual(mixed.investment, { ...before.investment, complete: false, pending: [
    { goalVersion: goal.version, project: c.project, chain: c.chain, object: c.object, version: c.version, refs: ['later'] }
  ] });
  assert.deepEqual(mixed.versions[0].investment.pending, mixed.investment.pending);
  assert.deepEqual(mixed.versions.map(v => v.investment.complete), [false, true]);
  assert.deepEqual(mixed.versions[0].criteria[0].pending, ['later']);
  const verified = read([known, { ...unknown, trust: 'verified' }]);
  assert.equal(verified.investment.complete, true);
  assert.equal(verified.investment.runs, 2);
  assert.equal(verified.investment.wallMs, 25);
});

test('重放只改变首次可见时间取最早值，重复顺序无关。真正的内容冲突仍拒收', () => {
  const row = work('same', 10, 20), copy = { ...row, seenAt: 60 };
  const later = { ...plan, seenAt: 30 };
  assert.deepEqual(read([copy, row], [later, plan]), read([row], [plan]));
  assert.deepEqual(read([row, copy], [plan, later]), read([row], [plan]));
  assert.deepEqual(read([copy, row], [later, plan], 25), read([row], [plan], 25));
  assert.throws(() => read([row, { ...copy, trust: 'reported' }]), /冲突/);
  assert.throws(() => read([row], [plan, { ...later, statement: '另一目的' }]), /冲突/);
});

test('确认前已结束的开发保留线索，不归入该版预算。转述不能代替本人验收', () => {
  const late = { ...plan, at: 30, seenAt: 30 };
  const r = read([work('prior', 5, 20)], [late]);
  assert.equal(r.investment.runs, 0);
  assert.equal(r.versions[0].results.engineering, 'missing');
  assert.equal(r.versions[0].trace[0].reason, 'before-confirmation');
  assert.equal(r.versions[0].trace[0].ref, 'prior');
  const sign = { ...plan, criteria: [{ ...c, dimension: 'acceptance' }] };
  const quote = { ...base, source: 'owner', verdict: 'pass', trust: 'reported' };
  assert.equal(read([quote], [sign]).versions[0].results.acceptance, 'missing');
});

test('期满后补报期内故障仍未满足，和全期通过并存时冲突。不能使用未来才可见的报告', () => {
  const window = { from: 400, until: 700 };
  const ds = [{ ...plan, criteria: [{ ...c, dimension: 'quality', window }] }];
  const pass = { ...base, source: 'followup', verdict: 'pass', ref: 'full', at: 701, seenAt: 701, coverage: window };
  const fail = { ...pass, verdict: 'fail', ref: 'incident', seenAt: 750, coverage: { from: 550, until: 560 } };
  const check = (evidence, at = 1000) => read(evidence, ds, at).versions[0].criteria[0];
  assert.equal(check([pass, fail], 749).status, 'met');
  assert.equal(check([fail], 750).status, 'unmet');
  assert.equal(check([pass, fail]).status, 'conflict');
  assert.deepEqual(check([fail, pass, fail]), check([pass, fail]));
  assert.deepEqual(check([pass, fail]).refs, ['full', 'incident']);
  for (const [from, until] of [[390, 400], [690, 701], [700, 700], [400, 500]])
    assert.equal(check([{ ...fail, coverage: { from, until } }]).status, 'unmet');
  for (const patch of [{ coverage: { from: 200, until: 399 }, at: 440 }, { coverage: { from: 701, until: 701 } },
    { coverage: undefined }, { mode: 'trial' }, { trust: 'reported' }, { version: 'other' }])
    assert.equal(check([{ ...fail, ...patch }]).status, 'missing');
  assert.equal(check([{ ...fail, coverage: undefined, at: 600 }]).status, 'unmet');
});

test('失败区间损坏或晚于报告时间不能回退为点事件，也不能给全期通过放行', () => {
  const ds = [{ ...plan, criteria: [{ ...c, dimension: 'quality', window: { from: 10, until: 40 } }] }];
  const pass = { ...base, ref: 'full', source: 'followup', verdict: 'pass', at: 50, seenAt: 60,
    coverage: { from: 10, until: 40 } };
  for (const coverage of [null, { from: 15 }, { from: 18, until: 17 }, { from: 19, until: 25 }]) {
    const fail = { ...pass, ref: 'unclear', verdict: 'fail', at: 20, coverage };
    for (const rows of [[fail], [fail, pass]]) assert.equal(read(rows, ds).versions[0].results.quality, 'missing');
  }
});

test('同引用、新引用追加核实均只计一次，不倒填首见时点。投入和标准同时解除待核', () => {
  const a = work('first', 5, 10), b = work('second', 20, 30);
  const earlier = { ...b, trust: 'reported', seenAt: 35 };
  for (const ref of [b.ref, 'checked']) {
    const later = { ...b, ref, seenAt: 55 };
    const rows = [later, earlier, a, earlier, later];
    assert.deepEqual(read(rows, [plan], 54), read([a, earlier], [plan], 54));
    const result = read(rows, [plan], 55), v = result.versions[0];
    assert.deepEqual(read([...rows].reverse(), [plan], 55), result);
    assert.deepEqual(result.investment, read([a, b]).investment);
    assert.deepEqual(v.investment, result.investment);
    assert.equal(result.investment.runs, 2);
    assert.equal(result.investment.complete, true);
    assert.deepEqual(v.criteria[0].pending, []);
    assert.deepEqual(v.criteria[0].refs, [a.ref, ref].sort());
    assert.deepEqual(v.trace.map(x => [x.trust, x.seenAt]), [['verified', 10], ['reported', 35], ['verified', 55]]);
  }
});

test('补证不得借用同一时段的其他事实。原引用改事实或倒退仍拒收，待核同一运行的多个引用合列', () => {
  const a = work('origin', 20, 30), earlier = { ...a, trust: 'reported' };
  const signed = { ...a, seenAt: 40 };
  const changed = { ...signed, run: { ...a.run, status: 'stopped' } };
  assert.throws(() => read([earlier, changed]), /冲突/);
  assert.throws(() => read([signed, { ...earlier, seenAt: 60 }]), /冲突/);
  for (const patch of [{ project: 'else' }, { chain: 'else' }, { mode: 'trial' }, { version: 'else' },
    { criterion: 'else' }, { goal: { ...goal, version: 'v2' } }, { run: changed.run },
    { run: { ...a.run, steps: [['review-0', 20, 30, 1, 'fix']] } }]) {
    const v = read([earlier, { ...signed, ...patch, ref: 'other' }]);
    assert.equal(v.investment.complete, false);
    assert.deepEqual(v.investment.pending[0].refs, ['origin']);
    assert.ok(v.versions[0].criteria[0].pending.includes('origin'));
  }
  const copies = [earlier, { ...earlier, ref: 'another' }];
  const pending = read(copies).investment.pending;
  assert.equal(pending.length, 1);
  assert.deepEqual(pending[0].refs, ['another', 'origin']);
  assert.deepEqual(read([...copies, signed]).investment.pending, []);
});

test('原运行编号另有不相容原件时，同区间的别名不能消除待核。正常别名仍只计一次', () => {
  const a = work('A', 5, 20), b = work('B', 5, 20), other = { ...work('A', 30, 45), ref: 'other' };
  const earlier = { ...a, trust: 'reported' };
  assert.deepEqual(read([earlier, b]).investment, read([b]).investment);
  const r = read([earlier, b, other]);
  assert.equal(r.investment.runs, 2);
  assert.equal(r.investment.complete, false);
  assert.deepEqual(r.versions[0].criteria[0].pending, ['A']);
  assert.deepEqual(read([other, b, earlier]), r);
});

test('同一编号可追加缺少的起点和部分证明，已给出的事实不能变。残缺信息不能借其他编号转正', () => {
  const a = work('A', 10, 20);
  const sparse = { ...a, trust: 'reported', run: { id: 'A', item: a.run.item, end: 20,
    proof: { reviewed: c.version, merged: c.version } } };
  for (const ref of ['A', 'signed']) {
    const proof = { ...a, ref, seenAt: 50 };
    assert.deepEqual(read([sparse, proof]).investment, read([proof]).investment);
    assert.deepEqual(read([sparse, proof]).versions[0].criteria[0].pending, []);
    assert.equal(read([sparse, proof], [plan], 49).investment.complete, false);
  }
  const changed = { ...sparse, run: { ...sparse.run, proof: { reviewed: 'other' } } };
  assert.throws(() => read([changed, { ...a, seenAt: 50 }]), /冲突/);
  assert.equal(read([changed, { ...a, ref: 'signed' }]).investment.complete, false);
  assert.equal(read([sparse, work('B', 10, 20)]).investment.complete, false);
});
