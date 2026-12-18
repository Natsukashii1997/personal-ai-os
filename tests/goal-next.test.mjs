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

test('耗尽后不能仅靠换编号或漏写独立性放行。非耗尽终态须有明确独立证据', () => {
  for (const reason of ['review-failed', 'retry']) {
    const last = work('last', 40, 50, reason);
    delete last.run.independent;
    for (const run of [last.run, { ...last.run, independent: null }, { ...last.run, independent: false }]) {
      const result = next([a, b, { ...last, run }]);
      assert.equal(result.status, 'missing');
      assert.ok(result.primary.reasons.includes('unknown-run'));
      assert.deepEqual(result.candidates, []);
    }
    assert.equal(next([a, b, { ...last, run: { ...last.run, independent: true } }]).status, 'ready');
  }
});

const ticket = { ...scope(first), ...sample('B'), source: 'handback', ref: 'ticket',
  trust: 'verified', mode: 'actual', at: 8, seenAt: 9 };
const end = { ...scope(first), order: ticket.order.id, worker: ticket.worker.id, status: 'terminated',
  noFurtherAction: true, ref: 'closed', trust: 'verified', mode: 'actual', at: 50, seenAt: 60 };

test('已核实终止只结清对应委托。另有工程交齐才提交验收，错版终止也不冒充交付', () => {
  const proof = delivered('done');
  for (const version of [first.version, 'old']) {
    const pending = { ...ticket, version }, closure = { ...end, version };
    const input = [pending, proof], patch = { settlements: [closure] };
    assert.equal(next(input).status, 'missing');
    assert.equal(next(input, { ...patch, asOf: 59 }).status, 'missing');
    const settled = next(input, { ...patch, asOf: 60 });
    assert.equal(settled.primary.kind, 'submit-for-acceptance');
    assert.deepEqual(settled.primary.refs, ['done']);
    assert.deepEqual(settled.settlements, [{ original: 'ticket', proof: 'closed', goalVersion: 'p1' }]);
    assert.equal(next([pending], patch).results.engineering, 'missing');
    assert.notEqual(next([pending], patch).primary.kind, 'submit-for-acceptance');
    for (const bad of [{ worker: 'another' }, { order: 'else' }, { status: 'stopped' }, { noFurtherAction: false },
      { project: 'x' }, { chain: 'x' }, { object: 'x' }, { criterion: 'x' }, { version: 'wrong' },
      { goal: { ...goal, version: 'else' } }, { mode: 'trial' }, { trust: 'reported' }, { at: 7 }])
      assert.equal(next(input, { settlements: [{ ...closure, ...bad }] }).status, 'missing');
    assert.equal(next([...input, { ...pending, at: 70, seenAt: 80, ref: 'late' }], patch).status, 'missing');
    assert.deepEqual(next(input, { settlements: [closure, closure], asOf: 60 }), settled);
    assert.equal(next(input, { settlements: [closure, { ...closure, noFurtherAction: false }] }).status, 'missing');
  }
});

const running = { ...ticket, order: { ...ticket.order, status: 'running', outcome: null },
  worker: { ...ticket.worker, status: 'running' } };
const inFlight = permit(first, { state: 'in-flight', order: ticket.order.id, worker: ticket.worker.id,
  wait: { who: 'worker', what: 'result', checkAt: 150 } });
const withdrawal = { goal, actor: 'owner', seq: 2, type: 'withdraw', at: 35, seenAt: 45, ref: 'withdrawal' };

test('撤回或关闭禁止开工，但旧委托仍列为核查项。仅有在途许可时也保留出处', () => {
  for (const type of ['withdraw', 'close']) {
    const cfg = { decisions: [plan, { ...withdrawal, type }], permissions: [inFlight] };
    for (const evidence of [[running], []]) {
      const out = next(evidence, cfg);
      assert.equal(out.status, 'forbidden');
      assert.equal(out.primary.kind, 'no-action');
      assert.deepEqual(out.primary.refs, ['withdrawal']);
      assert.deepEqual(out.candidates, []);
      assert.equal(out.items.length, 1);
      assert.equal(out.items[0].kind, 'verify-original');
      assert.equal(out.items[0].goalVersion, 'p1');
      assert.ok(out.items[0].refs.includes(inFlight.ref));
      if (evidence.length) assert.ok(out.items[0].refs.includes('ticket'));
      assert.equal(next(evidence, { ...cfg, asOf: 44 }).status, 'wait');
      assert.deepEqual(next(evidence, { ...cfg, settlements: [end] }).items, []);
    }
    assert.deepEqual(next([], { decisions: cfg.decisions }).items, []);
  }
});

const g2 = { ...goal, version: 'p2' };
const nextPlan = { ...plan, seq: 2, goal: g2, at: 40, seenAt: 40, ref: 'confirm-2' };
const fresh = (c = first) => permit(c, { goal: g2, ref: 'allow-2', at: 41, seenAt: 41 });

test('换版、重开、更名不隐藏在途原单。新版许可不能结旧单，旧版终结不能证明新版交付', () => {
  for (const c of [first, { ...first, id: 'renamed', version: 'v2', chain: 'other' }]) {
    const current = { ...nextPlan, criteria: [c] };
    for (const decisions of [[plan, current], [plan, withdrawal, { ...current, seq: 3 }]]) {
      const cfg = { decisions, permissions: [inFlight, fresh(c)] };
      for (const evidence of [[running], []]) {
        const out = next(evidence, cfg);
        assert.equal(out.primary.kind, 'verify-original');
        assert.equal(out.primary.goalVersion, 'p1');
        assert.deepEqual(out.candidates, []);
        assert.ok(!out.items.some(i => i.status === 'ready' && i.object === c.object));
        assert.equal(next(evidence, { ...cfg, settlements: [{ ...end, goal: g2 }] }).status, 'missing');
        const free = next(evidence, { ...cfg, settlements: [end] });
        assert.equal(free.status, 'ready');
        assert.equal(free.results.engineering, 'missing');
        assert.equal(free.active, 'p2');
        assert.deepEqual(next([...evidence, ...evidence], { ...cfg, decisions: [...decisions].reverse(),
          permissions: [...cfg.permissions].reverse() }), out);
      }
      const done = delivered('new', c);
      done.goal = g2;
      Object.assign(done, { at: 90, seenAt: 90 });
      Object.assign(done.run, { start: 55, end: 90, steps: [['review-0', 55, 90, 1, 'pass']] });
      assert.equal(next([running, done], cfg).primary.kind, 'verify-original');
      assert.equal(next([running, done], { ...cfg, settlements: [end] }).primary.kind, 'submit-for-acceptance');
      assert.equal(next([{ ...running, goal: { ...goal, id: 'else' } }], { decisions, permissions: [fresh(c)] }).status, 'ready');
    }
  }
});

test('历史试跑或确认前开工只留出处，有合规运行后不再遮挡停机条件或永久卡住', () => {
  const cfg = { decisions: [{ ...plan, at: 4, seenAt: 4 }], permissions: [permit(first, { at: 5, seenAt: 5 })] };
  for (const old of [work('early', 2, 6), { ...work('try', 4, 5), mode: 'trial' }]) {
    assert.equal(next([old], cfg).status, 'missing');
    const valid = next([old, b], cfg);
    assert.equal(valid.status, 'ready');
    assert.ok(valid.primary.refs.includes(old.ref));
    assert.equal(next([old, b, d], cfg).status, 'stop');
  }
  assert.equal(next([a, b, { ...d, mode: 'trial' }]).primary.kind, 'change-approach');
  assert.equal(next([a, b, { ...d, mode: 'trial' }]).investment.runs, 3);
});

test('次数与时长上限均按同一目标累计投入比较，换版提高总上限后只恢复剩余预算', () => {
  const evaluate = (runs, wallMs) => next([a, b], { decisions: [plan, { ...nextPlan, budget: { runs, wallMs } }],
    permissions: [fresh()] });
  assert.deepEqual(evaluate(2, 20).primary.reasons, ['run-limit', 'time-limit']);
  assert.equal(evaluate(3, 21).status, 'ready');
  assert.equal(evaluate(3, 21).investment.runs, 2);
  assert.equal(evaluate(3, 21).investment.wallMs, 20);
});

test('没有本项许可不额外推断结果待核；真实缺口的原单核查仍保留', () => {
  const cfg = { permissions: [permit(first, { chain: 'unrelated' })] };
  assert.deepEqual(next([], cfg).primary.reasons, ['no-permission']);
  assert.equal(next([ticket], cfg).primary.check, 'verify-original');
  assert.ok(next([], { permissions: [permit(first, { state: 'check' })] }).primary.reasons.includes('check-result'));
});

test('试跑、转述、错子运行和同刻终结不能盖住真实委托。新活动按发生时点重开核查', () => {
  const { scope: s, order, worker, retest } = sample('controls');
  const c = { ...first, ...s };
  const ok = { ...scope(c), source: 'handback', ref: 'actual', at: 70, seenAt: 71, trust: 'verified',
    mode: 'actual', order, worker, retest };
  const pending = { ...running, ...scope(c), order: { ...running.order, id: order.id, child: worker.id },
    worker: { ...running.worker, id: worker.id, claim: worker.id, parent: order.id } };
  const cfg = { decisions: [{ ...plan, criteria: [c] }], permissions: [permit(c)] };
  assert.equal(next([pending, ok], cfg).primary.kind, 'submit-for-acceptance');
  for (const patch of [{ mode: 'trial' }, { trust: 'reported' }])
    assert.equal(next([pending, { ...ok, ...patch }], cfg).primary.kind, 'verify-original');
  const done = delivered('elsewhere');
  for (const extra of [{ worker: { ...ticket.worker, id: 'someone' } },
    { order: { ...ticket.order, child: 'someone' } }, { at: 50, seenAt: 95 }]) {
    const rows = [done, ticket, { ...ticket, ref: 'reopened', ...extra }];
    assert.equal(next(rows, { settlements: [end] }).primary.kind, 'verify-original');
  }
});

test('同版交齐、许可换新均不能隐藏只有在途记录的原单。结清出处只属于对应项目和标准', () => {
  const newer = permit(first, { at: 25, seenAt: 25, ref: 'newer' });
  const cfg = { permissions: [inFlight, newer] };
  for (const rows of [[], [delivered('done')]]) {
    assert.equal(next(rows, cfg).primary.kind, 'verify-original');
    assert.equal(next(rows, { ...cfg, settlements: [end] }).status, rows.length ? 'stop' : 'ready');
    assert.equal(next(rows, { permissions: [inFlight] }).status, 'wait');
  }
  const extra = { ...ticket, project: 'another', ref: 'irrelevant' };
  assert.doesNotMatch(JSON.stringify(next([extra], { settlements: [{ ...end, project: 'another' }] })), /irrelevant/);
});

test('错版终结须能对回原在途许可。无单号许可只接受明确指向当时许可原件的终结记录', () => {
  const rows = [delivered('done'), { ...ticket, version: 'wrong' }];
  const terminated = { ...end, version: 'wrong' };
  const cfg = { permissions: [inFlight], settlements: [terminated] };
  assert.equal(next(rows, cfg).primary.kind, 'submit-for-acceptance');
  assert.equal(next(rows, { ...cfg, settlements: [end] }).status, 'missing');
  const unknown = { ...inFlight };
  delete unknown.order;
  const reopen = { decisions: [plan, nextPlan], permissions: [unknown, fresh()] };
  for (const flightRef of [undefined, 'other', fresh().ref])
    assert.equal(next([], { ...reopen, settlements: [{ ...end, flightRef }] }).status, 'missing');
  assert.equal(next([], { ...reopen, settlements: [{ ...end, flightRef: unknown.ref }] }).status, 'ready');
});

test('同刻未结和完成互相矛盾时先查原单，较晚的合格交回才能结清。试跑失败不掩盖实际交齐', () => {
  const { scope: s, order, worker, retest } = sample('controls'), c = { ...first, ...s };
  const done = { ...scope(c), order, worker, retest, ref: 'returned', at: 70, seenAt: 71, trust: 'verified',
    mode: 'actual', source: 'handback' };
  const open = { ...done, ref: 'active', order: { ...order, status: 'running' },
    worker: { ...worker, status: 'running', bundle: null }, retest: null };
  const cfg = { decisions: [{ ...plan, criteria: [c] }], permissions: [permit(c)] };
  assert.equal(next([open, done], cfg).primary.kind, 'verify-original');
  assert.equal(next([done, done], cfg).primary.kind, 'submit-for-acceptance');
  assert.equal(next([open, { ...done, at: 71 }], cfg).primary.kind, 'submit-for-acceptance');
  assert.equal(next([delivered('ok'), { ...ticket, mode: 'trial' }]).primary.kind, 'submit-for-acceptance');
});

test('终结同刻或更晚仍有后续动作，要核原单。未核反证能阻止结清，不能当作终结', () => {
  const rows = [ticket, delivered('delivered')];
  const again = { ...end, ref: 'rechecked', at: 80, seenAt: 90 };
  for (const trust of ['verified', 'reported']) {
    for (const change of [{ noFurtherAction: false }, { status: 'running' }]) {
      for (const at of [end.at, 70]) {
        const adverse = { ...end, ...change, trust, at, seenAt: 75, ref: 'active' };
        const settlements = [adverse, end, { ...end, ref: 'copy' }];
        assert.equal(next(rows, { settlements, asOf: 74 }).primary.kind, 'submit-for-acceptance');
        const blocked = next(rows, { settlements, asOf: 75 });
        assert.equal(blocked.primary.kind, 'verify-original');
        assert.ok(blocked.primary.reasons.includes('settlement-conflict'));
        assert.ok(blocked.primary.refs.includes(adverse.ref));
        assert.deepEqual(blocked.settlements, []);
        assert.deepEqual(blocked.candidates, []);
        assert.deepEqual(next(rows, { settlements: [...settlements, ...settlements].reverse() }), blocked);
        assert.equal(next(rows, { settlements: [...settlements, { ...again, trust: 'reported' }] }).status, 'missing');
        const cleared = next(rows, { settlements: [...settlements, again] });
        assert.equal(cleared.primary.kind, 'submit-for-acceptance');
        assert.deepEqual(cleared.settlements.map(s => s.proof), ['rechecked']);
      }
    }
  }
});

test('在途许可、旧委托核查共用冲突规则。换版不新开，撤回不藏单，试跑和他单不混入', () => {
  const f = { ...inFlight, worker: ticket.worker.id };
  const adverse = { ...end, ref: 'activity', at: 70, seenAt: 75, status: 'running' };
  const settlements = [end, adverse];
  for (const evidence of [[], [ticket]]) {
    const active = next(evidence, { permissions: [f], settlements });
    assert.equal(active.primary.kind, 'verify-original');
    assert.ok(active.primary.refs.includes('activity'));
    for (const decision of [withdrawal, nextPlan]) {
      const cfg = { decisions: [plan, decision], permissions: [f, fresh()], settlements };
      const out = next(evidence, cfg);
      assert.equal(out.status, decision === withdrawal ? 'forbidden' : 'missing');
      assert.deepEqual(out.candidates, []);
      assert.equal(out.items[0].kind, 'verify-original');
      assert.ok(out.items[0].reasons.includes('settlement-conflict'));
      assert.deepEqual(out.settlements, []);
    }
  }
  for (const patch of [{ order: 'other' }, { worker: 'other' }, { goal: g2 }, { version: 'else' }, { criterion: 'b' },
    { project: 'another' }, { chain: 'different' }, { object: 'different' }, { mode: 'trial' }, { at: 49 }]) {
    const out = next([ticket, delivered('ok')], { settlements: [{ ...adverse, ...patch }, end] });
    assert.equal(out.primary.kind, 'submit-for-acceptance');
    assert.deepEqual(out.settlements.map(s => s.proof), ['closed']);
  }
});

test('不能靠终结原件自己证明子运行身份。许可缺子运行时要有可核对的原始委托链', () => {
  const f = { ...inFlight };
  delete f.worker;
  const newer = permit(first, { ref: 'newer', at: 35, seenAt: 35 });
  for (const permitRow of [f, { ...f, order: undefined }]) {
    const permissions = [permitRow, newer];
    const proof = { ...end, flightRef: f.ref };
    for (const worker of [ticket.worker.id, 'random']) {
      const out = next([delivered('done')], { permissions, settlements: [{ ...proof, worker }] });
      assert.equal(out.primary.kind, 'verify-original');
      assert.deepEqual(out.settlements, []);
    }
    const linked = { ...ticket, flightRef: f.ref };
    const rows = [delivered('done'), linked];
    assert.equal(next(rows, { permissions, settlements: [proof] }).primary.kind, 'submit-for-acceptance');
    const wrong = next(rows, { permissions, settlements: [{ ...proof, worker: 'random' }] });
    assert.equal(wrong.status, 'missing');
    assert.deepEqual(wrong.settlements, []);
    assert.equal(next([{ ...linked, trust: 'reported' }, delivered('done')],
      { permissions, settlements: [proof] }).status, 'missing');
  }
});

test('更晚的合格交回不能抹掉另一张单或另一个子运行，二者完全相符才可结清', () => {
  const { scope: s, order, worker, retest } = sample('controls'), c = { ...first, ...s };
  const pending = { ...ticket, ...scope(c) };
  const cfg = { decisions: [{ ...plan, criteria: [c] }], permissions: [permit(c)] };
  for (const parent of [ticket.order.id, 'elsewhere']) {
    for (const child of [ticket.worker.id, 'someone']) {
      const checked = { ...scope(c), ref: 'returned', at: 60, seenAt: 61, source: 'handback', trust: 'verified', mode: 'actual',
        order: { ...order, id: parent, child }, worker: { ...worker, id: child, parent, claim: child }, retest };
      const expected = parent === ticket.order.id && child === ticket.worker.id ? 'submit-for-acceptance' : 'verify-original';
      assert.equal(next([pending, checked], cfg).primary.kind, expected);
      assert.equal(next([checked, pending], cfg).primary.kind, expected);
    }
  }
});

test('合格交回后同一原单出现反证仍须先核实，更新的合格交回或终结可以解除', () => {
  const { scope: s, order, worker, retest } = sample('controls'), c = { ...first, ...s };
  const done = { ...scope(c), order, worker, retest, ref: 'done', at: 30, seenAt: 35, source: 'handback',
    trust: 'verified', mode: 'actual' };
  const closed = { ...end, ...scope(c), order: order.id, worker: worker.id };
  const active = { ...closed, ref: 'later', status: 'running', at: 70, seenAt: 70 };
  const cfg = { decisions: [{ ...plan, criteria: [c] }], permissions: [permit(c)], settlements: [closed, active] };
  assert.equal(next([done], cfg).primary.kind, 'verify-original');
  assert.equal(next([done], { ...cfg, settlements: [active] }).primary.kind, 'verify-original');
  assert.equal(next([done, { ...done, ref: 'again', at: 85, seenAt: 90 }], cfg).primary.kind, 'submit-for-acceptance');
  const resolved = { ...closed, ref: 'new', at: 80, seenAt: 81 };
  assert.equal(next([done], { ...cfg, settlements: [closed, active, resolved] }).primary.kind, 'submit-for-acceptance');
});

test('未标独立性的审查失败先核对，已核实完成的开发运行不为另一单增加未知运行理由', () => {
  const failed = work('failed', 5, 10, 'review-failed');
  const done = delivered('done');
  delete failed.run.independent;
  delete done.run.independent;
  assert.ok(next([failed]).primary.reasons.includes('unknown-run'));
  const out = next([done, ticket]);
  assert.equal(out.primary.kind, 'verify-original');
  assert.deepEqual(out.primary.reasons, ['claimed-no-artifact']);
});

test('同一在途许可对应多个子运行或多个原单时不能按输入先后猜归属', () => {
  const { scope: s, order, worker, retest } = sample('controls'), c = { ...first, ...s };
  const gate = permit(c, { state: 'in-flight', order: order.id, at: 2, seenAt: 3 });
  const latest = permit(c, { ref: 'latest', at: 80, seenAt: 80 });
  const returned = (ref, parent, child) => ({ ...scope(c), ref, flightRef: gate.ref, at: 40, seenAt: 45,
    source: 'handback', mode: 'actual', trust: 'verified', order: { ...order, id: parent, child },
    worker: { ...worker, id: child, parent, claim: child }, retest });
  const one = returned('one', order.id, worker.id);
  for (const [flight, other] of [[gate, returned('two', order.id, 'else')],
    [{ ...gate, order: undefined }, returned('three', 'other', worker.id)]]) {
    const cfg = { decisions: [{ ...plan, criteria: [c] }], permissions: [flight, latest] };
    assert.equal(next([one], cfg).primary.kind, 'submit-for-acceptance');
    assert.equal(next([one, other], cfg).primary.kind, 'verify-original');
    assert.deepEqual(next([one, other], cfg), next([other, one], cfg));
  }
});
