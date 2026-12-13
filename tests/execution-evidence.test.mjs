import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildWork, summarizeWork, reportText } from '../workbench/works.mjs';
import { loadWorkflows } from './helpers/fake-t3.mjs';
import { devRun, at } from './helpers/t3-db.mjs';

// 不靠报告自己定义的节点顺序制造反例，直接改 T3 的逐步记录。
function sample() {
  const { steps, from, to, ...r } = devRun();
  const tree = {
    run: { ...r, runId: r.id, version: 7, status: 'completed', startedAt: from, endedAt: to },
    steps: steps.map(([name, kind, startedAt, endedAt, result, extra]) => ({ name, kind, startedAt, endedAt, status: 'completed', result, ...extra })),
    refs: [], children: [],
  };
  return tree;
}
const step = (tree, name) => tree.steps.find(s => s.name === name);
const omit = (tree, re) => { tree.steps = tree.steps.filter(s => !re.test(s.name)); };

test('最后一次返修后独立通过，合入同一版，主干通过，才确认整件完成', () => {
  const tree = sample();
  assert.equal(buildWork(tree).report.ok, true);
  step(tree, 'main-check-0').result.state = 'failing';
  tree.steps.push({ ...step(tree, 'main-check-0'), name: 'revert-confirm', result: { ok: true, ancestor: true, state: 'passing' } });
  const recovered = buildWork(tree);
  assert.equal(recovered.report.ok, true);
  assert.equal(recovered.report.check[1][1], '通过');
});

for (const [title, change, reason] of [
  ['只留下返修', t => omit(t, /^review/), /审查.*记录/],
  ['先合并再审查', t => Object.assign(step(t, 'review-1-0'), { startedAt: at('0:34'), endedAt: at('0:35') }), /顺序/],
  ['审查时还在改', t => { step(t, 'fix-0-0').endedAt = at('0:26'); }, /顺序/],
  ['最后一轮是自己审', t => { step(t, 'review-1-0').who = 'claude'; }, /独立/],
  ['审查者曾接手', t => { t.run.input.resume = { touched: ['codex'] }; }, /独立/],
  ['不知道谁改了', t => { step(t, 'impl-0').who = null; }, /身份/],
  ['最后一轮退回', t => { step(t, 'review-1-0').result.verdict = 'fix'; }, /审查.*通过/],
  ['审查中断', t => { step(t, 'review-1-0').status = 'failed'; }, /审查.*通过/],
  ['换版', t => { step(t, 'merged-verify-final').result.sha = 'b'.repeat(40); }, /版本.*不一致/],
  ['合并前换版', t => { step(t, 'pre-merge-1').result.info.sha = 'c'.repeat(40); }, /版本.*不一致/],
  ['缺受审版本', t => omit(t, /^head/), /版本.*记录/],
  ['缺回读', t => omit(t, /^merged-verify/), /版本.*记录/],
  ['主干结果不明', t => { step(t, 'main-check-0').result.state = 'unknown'; }, /主干.*不明/],
  ['主干不通过', t => { step(t, 'main-check-0').result.state = 'failing'; }, /主干.*通过/],
  ['缺主干', t => omit(t, /^main-check/), /主干.*记录/],
]) test('已合并但不能确认做完 · ' + title, () => {
  const t = sample();
  change(t);
  t.steps.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const w = buildWork(t);
  assert.equal(w.report.ok, false);
  assert.equal(w.outcome, 'unverified');
  assert.equal(summarizeWork(t).outcome, w.outcome);
  assert.match(w.report.lead, reason);
  assert.match(reportText(w), /待核对/);
  assert.doesNotMatch(reportText(w), /一步没落|已做完|审查一次通过/);
  assert.equal(w.report.check[0][1], '#7 已合并');
});

test('历史版本只保留能证实的结果，没有当时的字段不判错', () => {
  const t = sample();
  t.run.version = 3;
  omit(t, /^(head-|pre-merge|merged-verify|main-check)/);
  const w = buildWork(t);
  assert.match(w.report.lead, /主干.*记录/);
  assert.match(w.report.lead, /版本.*记录/);
  assert.doesNotMatch(w.report.lead, /违规|不一致|没通过/);
  assert.equal(w.report.check[0][1], '#7 已合并');
  assert.equal(w.report.ok, false);
});

test('从计划到整件报告必须逐步核实每个子任务，不能只信父任务的 done', () => {
  const sub = sample();
  sub.run.input.id = 'job-s1';
  const s = { n: 1, title: '改页面', status: 'done', prUrl: sub.run.result.prUrl, merged: '已合并' };
  const t = {
    run: { ...sub.run, workflow: 'paios-task', version: 3, input: { id: 'job', autoloop: false }, result: { outcome: 'done', steps: [s] } },
    steps: [
      { name: 'plan-0', kind: 'agent', status: 'completed', result: { steps: [{ title: s.title, goal: s.title, acceptance: '能打开', dependsOn: [] }] }, startedAt: at('-1:50'), endedAt: at('-1:55') },
      { name: 'ask-plan-ok-0', kind: 'ask', status: 'completed', result: { choice: '按这个拆' }, startedAt: at('-1:55'), endedAt: at('0:00') },
      { name: 'step-1', kind: 'wait', status: 'completed', result: { outcome: 'completed', value: sub.run.result }, startedAt: at('0:00'), endedAt: at('0:40') },
    ], children: [sub], refs: [],
  };
  assert.equal(buildWork(t).report.ok, true);
  const noAnswer = structuredClone(t);
  noAnswer.steps[1].result = null;
  assert.equal(buildWork(noAnswer).report.ok, false);
  step(sub, 'review-1-0').who = 'claude';
  assert.match(buildWork(t).report.lead, /第 2 步.*独立/);
  t.children = [];
  assert.equal(buildWork(t).report.ok, false);
  s.status = 'skipped';
  assert.equal(buildWork(t).report.ok, false);
});

test('分步推进第 3 版在场超时只留一次待处理，托管卡住不杜撰代定，答过才算确认', async () => {
  for (const mode of ['timeout', 'block', 'manual', 'host']) {
    let now = Date.parse(at('0:00'));
    const steps = ['第一项改动', '第二项改动'].map(title => ({ title, goal: title, acceptance: '可独立验收', dependsOn: [] }));
    const questions = mode === 'block' ? [{ q: '是否改变目标？', recommendation: '不改', blocksAll: true }] : [];
    const f = loadWorkflows('./workflows/paios.ts', {
      now: () => now += 50,
      agent: name => ({ outcome: 'done', value: name.startsWith('plan') ? { steps, questions } : { finished: false, decisions: [], adjust: false, summary: '继续', steps: [] } }),
      ask: () => { if (mode === 'timeout') { now += 43_200_000; return null; } return { choice: '按这个拆' }; },
      sh: () => ({ code: 0, out: 'https://github.com/test/project.git\n' }),
      invoke: () => ({ outcome: 'completed', value: { merged: '已合并', prUrl: '', pending: [] } }),
    });
    await f.run('paios-task', { id: 'demo', task: '两项改动', project: '/dummy', autoloop: ['block', 'host'].includes(mode) }, 3);
    const r = f.records[0];
    const w = buildWork({ run: { ...r, runId: r.id, startedAt: r.from, endedAt: r.to }, steps: r.steps.map(s => ({ ...s, status: s.failed ? 'failed' : 'completed', startedAt: s.from, endedAt: s.to })), children: [], refs: [] });
    const d = w.report;
    assert.equal(d.quota.you, mode === 'manual' ? '确认 1 次' : undefined, mode);
    assert.equal(d.handled.filter(h => h.q.startsWith('代你定了')).length, mode === 'host' ? 1 : 0, mode);
    if (mode === 'timeout' || mode === 'block') {
      assert.equal(d.st, '等你定');
      assert.equal(d.pending.length, 1);
      assert.equal(d.pending[0].planOnly, true);
      assert.equal(d.aside.length, 0);
      assert.equal(d.spans.some(s => s.a === 'you'), false);
    }
  }
});
