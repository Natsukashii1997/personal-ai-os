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
  trust: 'verified', mode: 'actual', decision: 'allow', state: 'ready', ...patch });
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
  run: { id, item: c.object, status: 'stopped', start, end, reason, independent: true, steps: [['review-0', start, end, 1, 'fix']] }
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

function delivered(id, c = first) {
  const row = work(id, 15, 30, null, c);
  row.run.status = 'completed';
  row.run.steps[0][4] = 'pass';
  row.run.proof = { reviewed: c.version, merged: c.version, commit: 'abc', checked: 'abc', checks: 'passing' };
  return row;
}

test('未核的期内故障阻止整单放行。期外与错版线索不阻塞，通过不替代本人验收', () => {
  const window = { from: 10, until: 40 };
  const q = { ...item('check'), dimension: 'quality', window };
  const ok = { ...scope(q), source: 'followup', verdict: 'pass', coverage: window, trust: 'verified',
    ref: 'weekly', mode: 'actual', at: 70, seenAt: 70 };
  const hint = { ...ok, ref: 'claim', verdict: 'fail', coverage: { from: 35, until: 37 }, trust: 'reported', seenAt: 90 };
  const cfg = { decisions: [{ ...plan, criteria: [q] }], permissions: [permit(q)] };
  assert.equal(next([ok, hint], { ...cfg, asOf: 89 }).primary.kind, 'submit-for-acceptance');
  const pending = next([hint, ok], cfg);
  assert.equal(pending.results.quality, 'met');
  assert.equal(pending.status, 'missing');
  assert.deepEqual(pending.primary.pending, ['claim']);
  for (const patch of [{ version: 'wrong' }, { coverage: { from: 45, until: 46 } }, { mode: 'trial' }])
    assert.equal(next([ok, { ...hint, ...patch }], cfg).status, 'stop');
  assert.ok(next([ok, { ...hint, trust: 'verified' }], cfg).primary.reasons.includes('conflict'));
  const owner = { ...item('accept'), dimension: 'acceptance' };
  const both = { decisions: [{ ...plan, criteria: [first, owner] }], permissions: [permit(), permit(owner)] };
  assert.equal(next([delivered('ok')], both).primary.kind, 'verify-result');
  assert.equal(next([delivered('ok')], both).primary.criterion, 'accept');
  const original = { ...scope(owner), source: 'owner', verdict: 'pass', trust: 'verified',
    ref: 'signed', mode: 'actual', at: 55, seenAt: 65 };
  assert.equal(next([delivered('ok'), original, { ...original, ref: 'quoted', trust: 'reported' }], both).status, 'stop');
});

test('已核小计、错版、确认前开工、缺合入证明都不能放行。有原件补证后能解除', () => {
  const ok = delivered('ok');
  const missing = next([ok, { ...d, trust: 'reported' }]);
  assert.equal(missing.status, 'missing');
  assert.equal(missing.primary.kind, 'verify-investment');
  assert.equal(next([ok, { ...d, trust: 'reported' }, { ...d, seenAt: 80 }]).status, 'stop');
  assert.equal(next([{ ...ok, version: 'old' }]).primary.kind, 'verify-version');
  assert.equal(next([{ ...ok, run: { ...ok.run, proof: null } }]).status, 'missing');
  assert.equal(next([ok], { decisions: [{ ...plan, at: 20, seenAt: 20 }],
    permissions: [permit(first, { at: 21, seenAt: 21 })] }).status, 'missing');
  assert.equal(next([{ ...a, mode: 'trial' }]).status, 'missing');
});

test('同一目标按动作独立判断。禁止、核对、等待并存时只优先核原委托，清单保留所有理由', () => {
  const second = item('other'), third = item('in-flight');
  const b = { ...scope(second), ...sample('B'), at: 20, seenAt: 30, ref: 'child',
    source: 'handback', trust: 'verified', mode: 'actual' };
  const result = next([b], { decisions: [{ ...plan, criteria: [first, second, third] }],
    permissions: [permit(first, { decision: 'deny' }), permit(second),
      permit(third, { state: 'owner', wait: { who: 'owner', what: 'scope', checkAt: 120 } })] });
  assert.equal(result.primary.criterion, 'other');
  assert.deepEqual(result.items.map(i => i.status), ['forbidden', 'missing', 'wait']);
  const fixed = { ...b, ...sample('controls'), ...scope(second) };
  assert.equal(next([fixed], { decisions: [{ ...plan, criteria: [second] }], permissions: [permit(second)] }).primary.kind, 'verify-version');
});

const review = (ref, at, patch = {}) => ({ ...scope(first), ref, at, seenAt: at, observation: 'source-' + ref,
  status: 'checked', trust: 'verified', progress: [], ...patch });

test('有效复查须有新原件。改编号重放、失败读取、未来材料、另一项及转述不能凑满两轮', () => {
  const one = review('one', 10), two = review('two', 20, { seenAt: 90 });
  const copies = [one, { ...one, seenAt: 40 }, { ...one, ref: 'copy' }, review('error', 30, { status: 'failed' }),
    review('other', 35, { object: 'else' }), review('rumor', 32, { trust: 'reported' })];
  const before = next([], { reviews: [...copies, two], asOf: 89 });
  assert.ok(!before.primary.reasons.includes('no-progress'));
  const after = next([], { reviews: [...copies, two] });
  assert.ok(after.primary.reasons.includes('no-progress'));
  assert.deepEqual(next([], { reviews: [...copies, two].reverse() }), after);
  const stop = next([], { reviews: [one, two] });
  assert.equal(stop.status, 'stop');
  assert.equal(stop.primary.kind, 'change-approach');
  assert.deepEqual(stop.primary.reviewRefs, ['one', 'two']);
  assert.ok(stop.primary.resume.includes('change-method'));
  assert.equal(next([], { reviews: [one, { ...one, observation: 'changed' }] }).status, 'missing');
  assert.equal(next([], { reviews: [one, { ...one, at: 90, seenAt: 90, ref: 'another' }] }).status, 'ready');
});

test('只认三类首次可见的进展。复用进展原件或只改方法不重置连续轮次', () => {
  for (const type of ['accepted', 'unblocked', 'evidence']) {
    const progress = [{ type, ref: 'receipt' }];
    const rows = [review('a', 10), review('b', 20), review('c', 30, { progress })];
    assert.equal(next([], { reviews: rows }).status, 'ready');
    rows.push(review('d', 40, { progress }), review('e', 50, { progress, method: 'another' }));
    assert.equal(next([], { reviews: rows }).status, 'stop');
    assert.equal(next([], { reviews: [...rows, review('f', 60, { progress: [{ type, ref: 'new' }] })] }).status, 'ready');
  }
});

test('阻塞、方法与证据集合都没变，不重复上一条建议。改变证据或方法再评估', () => {
  const context = { blocker: 'build', method: 'split', basis: ['one', 'two'] };
  const reviews = [review('one', 15, { suggested: 'consider-work', ...context })];
  const run = patch => next([], { permissions: [permit(first, { ...context, ...patch })], reviews });
  assert.equal(run({ basis: ['two', 'one', 'two'] }).status, 'wait');
  assert.ok(run({}).primary.reasons.includes('unchanged'));
  assert.equal(run({ method: 'isolate' }).status, 'ready');
  assert.equal(run({ basis: ['updated'] }).status, 'ready');
  assert.equal(run({ blocker: 'lint' }).status, 'ready');
});

test('可做只列最优先三件，按确认顺序选唯一优先项，与输入排列无关', () => {
  const criteria = ['one', 'two', 'three', 'four'].map(id => item(id));
  const config = { decisions: [{ ...plan, criteria }], permissions: criteria.map(c => permit(c)).reverse() };
  const r = next([], config);
  assert.deepEqual(r.candidates.map(i => i.criterion), ['one', 'two', 'three']);
  assert.equal(r.primary.criterion, 'one');
  assert.equal(r.items.length, 4);
  assert.deepEqual(next([], { ...config, permissions: [...config.permissions].reverse() }), r);
});

test('缺少可信许可、过期、同刻冲突及跨版重放都不放行。晚到旧许可不盖撤回', () => {
  const deny = permit(first, { ref: 'stop', at: 35, seenAt: 40, decision: 'withdraw' });
  for (const permissions of [
    [permit(first, { trust: 'reported' })], [permit(first, { mode: 'trial' })],
    [permit(first, { validUntil: 100 })], [permit(first, { validUntil: 'later' })],
    [deny, permit(first, { at: 35, seenAt: 45 })], [permit(first, { at: 10, seenAt: 50 }), deny],
    [permit(), permit(first, { ref: 'new', at: 30, seenAt: 50, decision: 'unknown' })]
  ]) {
    const out = next([], { permissions });
    assert.equal(out.status, 'forbidden');
    assert.deepEqual(out.candidates, []);
    assert.deepEqual(next([], { permissions: [...permissions].reverse() }), out);
  }
  assert.equal(next([], { permissions: [permit(first, { validUntil: 101 })] }).status, 'ready');
});

test('未知独立性、失败读取、损坏投入、末审缺证不得当成可继续执行', () => {
  const retry = { ...b, run: { ...b.run, reason: 'retry' } };
  delete retry.run.independent;
  assert.equal(next([a, retry, d]).status, 'missing');
  assert.equal(next([a, { ...b, run: { ...b.run, independent: false } }]).status, 'missing');
  assert.equal(next([], { reviews: [review('failed', 10, { status: 'failed' })] }).status, 'missing');
  assert.equal(next([a, { ...a, run: { ...a.run, reason: 'other' } }]).status, 'missing');
  assert.equal(next([{ ...a, run: null }]).status, 'missing');
  const wrong = { ...b, version: 'old' };
  assert.equal(next([a, wrong]).primary.kind, 'verify-version');
  assert.equal(next([a, { ...b, mode: 'trial' }]).status, 'missing');
});

test('故障线索仅在实际观察期内影响决策。缺少当期证明、确认前结果与当前结果分别判断', () => {
  const c = { ...item('q'), dimension: 'quality', window: { from: 10, until: 40 } };
  const p = { ...scope(c), source: 'followup', mode: 'actual', trust: 'verified', ref: 'ok', at: 60, seenAt: 60,
    verdict: 'pass', coverage: c.window };
  const cfg = { decisions: [{ ...plan, criteria: [c] }], permissions: [permit(c)] };
  const issue = { ...p, trust: 'reported', ref: 'negative', verdict: 'fail', at: 61, seenAt: 65 };
  delete issue.coverage;
  assert.equal(next([issue, p], cfg).status, 'stop');
  assert.equal(next([{ ...issue, at: 30 }, p], cfg).status, 'missing');
  assert.equal(next([{ ...issue, coverage: null }, p], cfg).status, 'missing');
});

test('正常交回应能提交验收。撤回时保留投入与终止出处，已交齐也不恢复许可', () => {
  const { scope: s, order, worker, retest } = sample('controls');
  const c = { ...first, ...s };
  const row = { ...scope(c), source: 'handback', ref: 'done', at: 50, seenAt: 51, trust: 'verified', mode: 'actual',
    order, worker, retest };
  const cfg = { decisions: [{ ...plan, criteria: [c] }], permissions: [permit(c)] };
  assert.equal(next([row], cfg).primary.kind, 'submit-for-acceptance');
  for (const type of ['close', 'withdraw']) {
    const out = next([row], { ...cfg, decisions: [...cfg.decisions, { ...plan, type, seq: 2, at: 52, seenAt: 60, ref: 'close' }] });
    assert.equal(out.status, 'forbidden');
    assert.deepEqual(out.primary.refs, ['close']);
    assert.equal(out.results.engineering, 'met');
  }
});

test('一项中的旧交回不能掩盖另一笔委托。只认相同原单和子运行的后续核实原件', () => {
  const { scope: s, order, worker, retest } = sample('controls'), c = { ...first, ...s };
  const cfg = { decisions: [{ ...plan, criteria: [c] }], permissions: [permit(c)] };
  const ok = { ...scope(c), order, worker, retest, ref: 'ok', at: 15, seenAt: 15, trust: 'verified',
    mode: 'actual', source: 'handback' };
  const pending = { ...ok, ...sample('B'), ref: 'unfinished', at: 40, seenAt: 40, retest: null };
  const later = { ...ok, order: { ...order, id: pending.order.id, child: pending.worker.id },
    worker: { ...worker, id: pending.worker.id, claim: pending.worker.id, parent: pending.order.id },
    ref: 'returned', at: 70, seenAt: 71 };
  assert.equal(next([ok, pending], cfg).primary.kind, 'verify-original');
  assert.equal(next([later, pending, ok], { ...cfg, asOf: 70 }).status, 'missing');
  assert.equal(next([pending, later, ok], cfg).primary.kind, 'submit-for-acceptance');
  const other = { ...pending, version: 'old' };
  assert.equal(next([work('a', 3, 12, 'fix-limit', c), other], cfg).primary.kind, 'verify-version');
  assert.equal(next([ok, other], cfg).status, 'missing');
});

test('没有质量观察期时保留缺证，未核反证不能导致读取异常', () => {
  const c = { ...first, dimension: 'quality' };
  const row = { ...scope(c), source: 'followup', at: 50, seenAt: 60, mode: 'actual', trust: 'reported',
    verdict: 'fail', coverage: { from: 25, until: 26 }, ref: 'hint' };
  assert.equal(next([row], { decisions: [{ ...plan, criteria: [c] }] }).status, 'missing');
});

test('同一权限引用改写不能恢复许可。缺证独立核对保留，撤销不隐藏原单线索', () => {
  const deny = permit(first, { decision: 'withdraw', at: 5, seenAt: 5 });
  const changed = permit(first, { at: 6, seenAt: 6 });
  assert.equal(next([], { permissions: [deny, changed] }).status, 'forbidden');
  const b = { ...scope(first), ...sample('B'), at: 2, seenAt: 3, ref: 'ticket',
    source: 'handback', trust: 'verified', mode: 'actual' };
  const r = next([b], { permissions: [deny] });
  assert.equal(r.status, 'forbidden');
  assert.equal(r.primary.kind, 'no-action');
  assert.equal(r.primary.check, 'verify-original');
  assert.deepEqual(r.candidates, []);
});

test('确知原委托仍在途时等待，复核到期先查原单。父完子停不能沿用等待', () => {
  const wait = { who: 'worker', what: 'receipt', checkAt: 60 };
  const b = { ...scope(first), ...sample('B'), at: 2, seenAt: 3, ref: 'ticket',
    source: 'handback', trust: 'verified', mode: 'actual' };
  const open = { ...b, order: { ...b.order, status: 'running', outcome: null }, worker: { ...b.worker, status: 'running' } };
  const permissions = [permit(first, { state: 'in-flight', wait, order: b.order.id })];
  const config = { permissions, asOf: 59 };
  const waiting = next([open], config);
  assert.equal(waiting.status, 'wait');
  assert.deepEqual(waiting.primary.wait, wait);
  assert.equal(next([open], { permissions, asOf: 60 }).primary.kind, 'verify-original');
  assert.equal(next([b], config).status, 'missing');
  assert.equal(next([{ ...open, worker: { ...open.worker, claim: null } }], config).status, 'missing');
});

test('重复建议无法核对上下文先查证。试跑复查不能替代两轮有效核对，失败重读后才能解除', () => {
  const one = review('one', 10, { suggested: 'consider-work', blocker: 'b', method: 'm', basis: ['x'] });
  assert.equal(next([], { reviews: [one] }).status, 'missing');
  assert.equal(next([], { reviews: [review('a', 10), review('b', 20, { mode: 'trial' })] }).status, 'ready');
  const failed = review('f', 15, { status: 'failed' });
  assert.equal(next([], { reviews: [failed, review('ok', 30, { progress: [{ type: 'accepted', ref: 'verified' }] })] }).status, 'ready');
  const dup = [review('x', 10, { observation: 'obs' }), review('alias', 10, { observation: 'obs' })];
  assert.deepEqual(next([], { reviews: dup }), next([], { reviews: dup.reverse() }));
});

test('达成只引用实际支撑的标准。别的项目和排除项不能贡献结果出处或出现在输出里', () => {
  const ok = delivered('pass');
  const out = next([ok, { ...ok, project: 'another', ref: 'private' }]);
  assert.deepEqual(out.primary.refs, ['pass']);
  assert.doesNotMatch(JSON.stringify(out), /private/);
  assert.equal(out.planRef, 'plan');
});
