import test from 'node:test';
import assert from 'node:assert/strict';
import { candidateReport } from '../workbench/candidate-cases.mjs';
import { hash } from '../workbench/journal.mjs';
import { sum } from '../verify/delivery-cost.mjs';

function sample() {
  const total = sum([]);
  const rows = [], nodes = [], goals = [], units = [];
  const view = { rows, units, goals, loose: [], pending: [], thinking: [], requests: [], reviews: [], total, shared: sum([]), unlinked: sum([]) };
  function add(id, { host = false, outcome = 'done', fixes = 0, prior, engine = 8, source = 'first' } = {}) {
    const cost = { ...sum([]), agents: fixes + 1, fixes, knownMs: (fixes + 1) * 15 };
    const row = { kind: 'dev', version: engine, id, outcome, bucket: 'assigned', cost, source: prior ? 'resume' : source };
    const node = { run: { runId: id, input: { project: '/private/test', id, autoloop: host, task: '不能复制' } }, steps: [] };
    nodes.push(node);
    rows.push(row);
    Object.assign(total, sum(rows));
    if (!prior) {
      const unit = { id, root: id, project: hash('project'), mode: source, original: outcome, runs: [id],
        changes: [], quality: 'unknown', items: [{ done: outcome === 'done' }] };
      units.push(unit);
      goals.push({ id, members: [id], stamp: hash(id), cost, engineering: outcome === 'done' ? 'done' : 'incomplete' });
    } else {
      const unit = units.find(u => u.id === prior);
      unit.runs.push(id);
      goals.find(g => g.id === prior).cost = sum(rows.filter(r => unit.runs.includes(r.id)));
    }
    return { node, row };
  }
  const get = () => candidateReport(view, { nodes, nights: [] });
  return { view, nodes, add, get };
}
const event = (name, result, kind = 'agent') => ({ kind, name, status: 'completed', result,
  startedAt: '2026-12-15T07:00:00Z', endedAt: '2026-12-15T07:00:01Z' });
const review = (n, text) => event('review-' + n + '-0', { verdict: 'fix', issues: [text], summary: '不能复制' });

test('同一目标的续办和多个退回不算独立样本，退回次数、返修与归因分开', () => {
  const { get, add, view, nodes } = sample();
  const a = add('first', { fixes: 1, host: true, outcome: 'parked' });
  const b = add('again', { prior: 'first', fixes: 1 });
  a.node.steps.push(review(0, '原验收遗漏了不能复制'), review(1, '本轮新增的问题'));
  b.node.steps.push(review(0, '没有明确来源'));
  const r = get();
  const c = r.cards.find(x => x.rule === 'rework');
  assert.equal(c.count, 1);
  assert.equal(c.cost.agents, 4);
  assert.equal(c.cost.fixes, 2);
  assert.deepEqual(c.cases[0].returns.map(x => x.clue).sort(), ['original','introduced','unknown'].sort());
  assert.equal(c.cases[0].resume.fixes, 1);
  assert.equal(c.avoidable, null);
  assert.equal(r.primary.flow, c.key);
  assert.equal(r.primary.host, r.cards.find(x => x.rule === 'stop').key);
  assert.deepEqual(r.total, view.total);
  assert.doesNotMatch(JSON.stringify(r), /不能复制|private/);
  for (const card of r.cards) for (const key of ['change','alternative','counter','verify','until','restore','benefit'])
    assert.ok(card[key]?.length, key);
  nodes.reverse(); view.rows.reverse(); a.node.steps.reverse();
  assert.deepEqual(get(), r);
  b.node.steps[0].result.issues = ['新反例'];
  assert.notEqual(get().primary.flow, r.primary.flow);
});

test('同类聚合，分开工作流版本和模式，试跑、未核对和撤销的成本仍留在总数', () => {
  const { get, add, view } = sample();
  add('a', { fixes: 2 }); add('b', { fixes: 2 });
  add('c', { engine: 7, fixes: 9 }); add('d', { host: true, fixes: 4 });
  add('e', { fixes: 19, source: 'trial' }); add('f', { fixes: 2 }); add('g', { fixes: 7 });
  view.goals[5].paused = true;
  view.goals[6].withdrawn = true;
  const r = get();
  assert.deepEqual(r.cards.map(c => c.count), [2,1,1]);
  assert.equal(r.cards[0].cost.agents, 6);
  assert.equal(r.gaps.length, 3);
  assert.deepEqual(r.total, view.total);
  view.goals.reverse(); view.units.reverse();
  assert.deepEqual(get(), r);
});

test('未知主干只给查证提议，等候与查询分开。未真实托管、思维取舍不全不能作为正常样本', () => {
  const { get, add, view } = sample();
  const { node, row } = add('one', { outcome: 'owner' });
  row.blocked = true;
  node.steps.push(event('impl-0', { blocked: '不能复制' }), event('main-check-0', { state: 'unknown' }, 'step'),
    event('main-wait-0', null, 'sleep'));
  view.requests.push({ root:'one', state:'已登记，未见生效' });
  view.thinking.push({id:'case',kind:'thinking',outcome:'unverified',supplement:true});
  const r = get();
  assert.equal(r.primary.host, null);
  assert.deepEqual(r.cards.map(c => c.rule).sort(), ['blocked','checks']);
  const checks = r.cards.find(c => c.rule === 'checks').cases[0].checks;
  assert.deepEqual([checks.unknown, checks.waitMs, checks.queryMs], [1,1000,1000]);
  assert.equal(checks.deviceSleepMs, null);
  view.thinking[0] = { ...view.thinking[0], outcome:'done', evidence:hash('note') };
  assert.equal(get().cards.filter(c => c.rule === 'thinking').length,1);
});

test('质量风险独列，未命中规则的异常和缺证仍可查，空白证据不给改法', () => {
  const { get, add, view } = sample();
  assert.deepEqual(get().cards, []);
  add('quality', { fixes: 5 });
  view.units[0].quality = 'rejected';
  view.goals[0].paused = true;
  add('case', {outcome:'fail'});
  add('withdrawn', {outcome:'parked', host:true});
  view.goals[2].withdrawn = true;
  const r = get();
  assert.equal(r.exceptions[0].goal, 'quality');
  assert.ok(r.gaps.some(g => g.goal === 'case'));
  assert.deepEqual(r.cards, []);
});

test('反证随同范围重评，外项目不干扰。两轨交叉只记一份目标成本', () => {
  const { add, get, view } = sample();
  add('one', { host: true, fixes: 2, outcome: 'owner' });
  const initial = get();
  assert.equal(initial.coverage.affected, 1);
  assert.equal(initial.affected.agents, 3);
  add('unrelated', { host: true });
  view.units.at(-1).project = hash('elsewhere');
  assert.deepEqual(get().primary, initial.primary);
  add('control', { host: true });
  const changed = get();
  assert.notEqual(changed.primary.flow, initial.primary.flow);
  assert.notEqual(changed.primary.host, initial.primary.host);
  assert.deepEqual(changed.cards[0].other, ['control']);
  assert.equal(changed.affected.agents, 3);
  assert.equal(changed.total.agents, 5);
});

test('同一目标核准合并后的多次首发只计一次。多版本不得靠取第一条进入同组', () => {
  const { add, view, get } = sample();
  add('one', { fixes: 1 }); add('two', { fixes: 1 });
  view.goals.pop();
  Object.assign(view.goals[0], { members: ['one', 'two'], cost: sum(view.rows) });
  assert.equal(get().cards[0].count, 1);
  assert.equal(get().cards[0].cost.agents, 4);
  view.rows[1].version++;
  assert.equal(get().cards.length, 0);
  assert.equal(get().gaps.length, 1);
});

test('只按已交回意见标注严重风险，未知结论不当通过，普通文字和步骤名不外露', () => {
  const { add, get } = sample();
  const { node } = add('x', { fixes: 2 });
  node.steps.push(event('review-0-0', { verdict: 'pass', issues: [], summary: '未发现 P0 或越权' }));
  assert.equal(get().exceptions.length, 0);
  node.steps.push(review(1, 'P0：需要核对'), review(2, 'P1：越权'), review(3, '本轮新增且原验收遗漏'));
  node.steps.push(event('review-4-不能复制', { verdict: 'fix', issues: ['不能复制'] }));
  const report = get();
  assert.equal(report.exceptions.length, 2);
  assert.doesNotMatch(JSON.stringify(report), /不能复制/);
  assert.equal(report.cards[0].cases[0].returns.find(x => x.step === 'review-3-0').clue, 'unknown');
});

test('同目标的重叠等待不重复相加，单独审查和未归属运行的严重风险也可定位', () => {
  const { add, get, view, nodes } = sample();
  const { node } = add('a');
  node.steps.push(event('main-check-0', 'unknown', 'step'), event('main-wait-0', null, 'sleep'),
    event('main-wait-1', null, 'sleep'));
  const b = add('b');
  b.node.steps.push(review(0, 'P0：有质量问题'));
  view.goals.pop(); view.units.pop(); view.loose.push('b');
  const r = get();
  assert.equal(r.cards[0].cases[0].checks.waitMs, 1000);
  assert.equal(r.exceptions[0].run, 'b');
  const testReview = { run: { runId: 'r' }, steps: [review(0, 'P1：越权')] };
  view.reviews.push({ run: 'r', engineering: 'done', verdict: 'fix' });
  const q = candidateReport(view, { nodes, nights: [], reviews: [testReview] });
  assert.ok(q.exceptions.some(e => e.run === 'r'));
});

test('同一批证据跨日与重开不造新条目，模式或反证变化后原键失效', () => {
  const { add, get, view, nodes } = sample();
  add('a', { fixes: 2 });
  const r = get();
  const snap = structuredClone({ nodes, nights: [] });
  const later = candidateReport(structuredClone(view), snap);
  assert.deepEqual(r, later);
  snap.nodes[0].run.input.implementer = 'codex';
  assert.notEqual(candidateReport(view, snap).primary.flow, r.primary.flow);
  view.units[0].sign = { status: 'reject' };
  assert.equal(get().primary.flow, null);
  assert.equal(get().exceptions.length, 1);
});

test('同版号却不同验收要求不合并，未覆盖的非执行步骤故障不消失', () => {
  const { add, get } = sample();
  const x = add('a', { fixes: 3 }), y = add('b', { fixes: 4 });
  for (const [i, sample] of [x, y].entries()) {
    sample.node.run.input.id = 'std-2-' + String(i).repeat(32);
    sample.node.run.input.task = '任务\n\n【本版验收要求】\n不能复制' + i;
  }
  add('c').node.steps.push({ ...event('extra-0', {}, 'step'), status: 'failed' });
  const r = get();
  assert.deepEqual(r.cards.map(c => c.count), [1,1]);
  assert.ok(r.gaps.some(g => g.goal === 'c' && g.failures[0].kind === 'step'));
  assert.doesNotMatch(JSON.stringify(r), /不能复制/);
});

test('个人版任务内的睡前答复字样不能截去后面的验收条件，也不能让不同方法混在一起', () => {
  const { add, get } = sample();
  for (const letter of ['a','b']) {
    const {node} = add('std-1-' + letter.repeat(32), { fixes: 2 });
    node.run.input.task += '\n\n常浩睡前答复：\n原文引用\n\n【本版验收要求】\n' + letter;
  }
  const cards = get().cards;
  assert.equal(cards.length, 2);
  assert.notEqual(cards[0].scope.acceptance, cards[1].scope.acceptance);
});

test('同模板只在原任务正文、启用接力与实际模式相同时计入反例', () => {
  for (const suffix of ['', '\n\n【本版验收要求】\n都要验收']) {
    const { add, get } = sample();
    const make = (id, text, handoff, fixes = 0) => {
      const { node } = add(id, { fixes });
      Object.assign(node.run.input, { id: 'std-1-' + id.repeat(32), handoff, task: text + suffix });
    };
    make('a','不能复制原件甲',true,2);
    const initial = get().primary.flow;
    make('b','不能复制原件乙',true);
    make('c','不能复制原件甲',false);
    assert.equal(get().primary.flow, initial);
    make('d','不能复制原件甲',true);
    assert.deepEqual(get().cards[0].other, ['d']);
    assert.doesNotMatch(JSON.stringify(get()),/不能复制/);
  }
});

test('普通 P1 质量异常和权限线索分别定位，保留原件指纹，不输出正文', () => {
  const {add, get} = sample();
  const { node }=add('important');
  node.steps.push(review(0,'P1：交付数据完整性存在问题，不能复制'),review(1,'[P1] 越权'),
    review(2,'P10 说明'),review(3,'[P0] 发布不一致'),review(4,'越权操作'));
  const risks=get().exceptions;
  assert.equal(risks.length,4);
  const byStep = n => risks.find(e=>e.step==='review-'+n+'-0');
  assert.deepEqual(byStep(0).levels,['P1']);
  assert.equal(byStep(0).permission,false);
  assert.equal(byStep(0).evidence,hash(node.steps[0].result));
  assert.equal(byStep(1).permission,true);
  assert.deepEqual(byStep(3).levels,['P0']);
  assert.deepEqual(byStep(4).levels,[]);
  assert.doesNotMatch(JSON.stringify(risks), /不能复制|交付数据/);
});
