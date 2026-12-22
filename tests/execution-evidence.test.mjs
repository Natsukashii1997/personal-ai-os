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
  tree.steps.push({ ...step(tree, 'main-check-0'), name: 'revert-confirm', result: { ok: true, ancestor: true, head: 'c'.repeat(40), state: 'passing' } });
  const recovered = buildWork(tree);
  assert.equal(recovered.report.ok, true);
  assert.equal(recovered.report.check[1][1], '通过');
  for (const bad of [{ head: '' }, { ancestor: false }, { ok: false }, { state: 'unknown' }]) {
    const copy = structuredClone(tree);
    Object.assign(step(copy, 'revert-confirm').result, bad);
    assert.equal(buildWork(copy).report.ok, false);
  }
});

// 按负责人设置派的看型号（#165）。样例里写代码的是 Claude，把审查也换成 Claude
test('同一家的另一个型号审，算独立审查；同型号、说不清型号的照旧不算', () => {
  const pick = model => ({ who: 'claude', model }), only = model => ({ first: pick(model), backup: null });
  const ok = (roles, change = () => {}) => {
    const t = sample();
    t.run.version = 8;
    step(t, 'review-1-0').who = 'claude';
    if (roles) t.steps.unshift({ name: 'roles', kind: 'step', status: 'completed', startedAt: t.run.startedAt, endedAt: t.run.startedAt, result: { why: '', roles } });
    change(t);
    return !JSON.stringify(buildWork(t)).includes('最后一轮不是独立审查');
  };
  const other = { plan: only('a'), impl: only('a'), review: only('b') };
  assert.equal(ok(other), true);
  assert.equal(ok({ ...other, review: only('a') }), false);
  assert.equal(ok(null), false);
  assert.equal(ok(other, t => { t.run.input.resume = { touched: ['claude'] }; }), false);
  // 只认引擎真用过的那份：锁定的看输入，没锁定的看 roles 步骤，第 7 版从不看；不合规的当没有，不抛错
  assert.equal(ok(null, t => { Object.assign(t.run.input, { rolesLocked: true, roles: other }); }), true);
  assert.equal(ok(null, t => { t.run.input.roles = other; }), false);
  assert.equal(ok(other, t => { t.run.input.rolesLocked = true; }), false);
  assert.equal(ok(other, t => { t.run.version = 7; }), false);
  for (const roles of ['坏的', { impl: only('a') }, { ...other, impl: { first: pick('a'), backup: pick('b') } }]) assert.equal(ok(null, t => { Object.assign(t.run.input, { rolesLocked: true, roles }); }), false);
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
  ['主干查了另一版', t => { step(t, 'main-sha-0').result = 'd'.repeat(40); }, /主干.*提交/],
  ['缺合并提交', t => { delete step(t, 'merged-verify-final').result.mergeSha; }, /主干.*提交/],
  ['缺主干版本', t => omit(t, /^main-sha/), /主干.*提交/],
  ['检查未开始', t => omit(t, /^checks/), /合并前检查/],
  ['检查失败', t => { step(t, 'checks-1-0').result.checks = 'failing'; }, /合并前检查/],
  ['没有检查', t => { step(t, 'checks-1-0').result.checks = 'none'; }, /合并前检查/],
  ['检查轮次不对', t => { step(t, 'checks-1-0').name = 'checks-0-0'; }, /合并前检查/],
  ['检查比合并还晚', t => { step(t, 'checks-1-0').endedAt = at('0:34'); }, /合并前检查/],
  ['检查的改动不符', t => { step(t, 'checks-1-0').result.url = 'https://github.com/other/demo/pull/7'; }, /地址/],
  ['改动地址冲突', t => { t.refs.push({ url: 'https://github.com/someone/demo/pull/70' }); }, /地址/],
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
  Object.assign(sub.run, { version: 8, parentRunId: 'parent', parentWait: 'step-1', key: 'dev/job-s1/' });
  const s = { n: 1, title: '改页面', status: 'done', prUrl: sub.run.result.prUrl, merged: '已合并' };
  const t = {
    run: { runId: 'parent', workflow: 'paios-task', status: 'completed', startedAt: at('-1:50'), endedAt: at('0:40'), version: 3, input: { id: 'job', project: '/repo/demo', autoloop: false }, result: { outcome: 'done', steps: [s] } },
    steps: [
      { name: 'plan-0', kind: 'agent', status: 'completed', result: { steps: [{ title: s.title, goal: s.title, acceptance: '能打开', dependsOn: [] }] }, startedAt: at('-1:50'), endedAt: at('-1:55') },
      { name: 'ask-plan-ok-0', kind: 'ask', status: 'completed', result: { choice: '按这个拆' }, startedAt: at('-1:55'), endedAt: at('0:00') },
      { name: 'step-1/start', kind: 'step', status: 'completed', result: sub.run.runId, startedAt: at('0:00'), endedAt: at('0:00') },
      { name: 'step-1', kind: 'wait', status: 'completed', result: { outcome: 'completed', value: sub.run.result }, startedAt: new Date(Date.parse(at('0:00')) + 12).toISOString(), endedAt: at('0:40') },
    ], children: [sub], refs: [],
  };
  assert.equal(buildWork(t).report.ok, true);
  for (const change of [
    r => { r.input.id = 'other-s1'; }, r => { r.key = 'dev/other-s1/'; },
    r => { r.input.project = '/repo/other'; }, r => { r.parentWait = 'step-2'; },
    r => { r.parentRunId = 'other'; }, r => { r.runId = 'wrong-run'; },
    r => { r.endedAt = at('0:41'); },
    (_, x) => { step(x, 'step-1/start').startedAt = step(x, 'step-1/start').endedAt = at('0:01'); step(x, 'step-1').startedAt = at('0:02'); },
    (_, x) => omit(x, /start$/),
  ]) {
    const copy = structuredClone(t);
    change(copy.children[0].run, copy);
    assert.equal(buildWork(copy).report.ok, false, String(change));
  }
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

test('没有可追溯的改动地址只保留合并事实，只有引用时可以核实', () => {
  const t = sample();
  for (const item of [t.run, ...t.steps]) if (item.result?.prUrl) item.result.prUrl = '';
  assert.equal(buildWork(t).report.ok, false);
  assert.match(buildWork(t).report.lead, /地址/);
  assert.deepEqual(buildWork(t).report.check[0], ['PR', '有合并记录，地址待核对', null]);
  assert.doesNotMatch(JSON.stringify(buildWork(t).report.fig), /没有开 PR/);
  t.refs.push({ url: 'https://github.com/someone/demo/pull/7' });
  assert.equal(buildWork(t).report.ok, true);
});

test('外部提前合并不强求执行器检查，缺失执行器但合并前仍开放则不能确认', () => {
  const t = sample();
  omit(t, /^(merge-executor|checks-)/);
  assert.equal(buildWork(t).report.ok, false);
  step(t, 'pre-merge-1').result.info.state = 'MERGED';
  assert.equal(buildWork(t).report.ok, true);
});

test('只展示本件工程的早报漏项，同前缀的其他条目不能混入', () => {
  const t = sample();
  t.night = { key: 'night/2026-12-12/' };
  t.run.input.id = 'night-2026-12-12-q-a';
  const checks = ['漏报已取条目 (q-a)', '漏报子运行 (dev-ok)', '漏报已取条目 (q-a1)', '漏报子运行 (dev-ok1)']
    .map((target, i) => ({ target, detail: '问题' + i, status: '不一致' }));
  const d = buildWork(t, { verify: { reportComparison: { checks } } }).report;
  assert.deepEqual(d.check.filter(row => row[0] === '早报漏报').map(row => row[2]), ['问题0', '问题1']);
});

test('进度员复述本人答复或重拆过程也不能标为代定和允许撤回', async () => {
  let now = Date.parse(at('0:00'));
  const steps = ['第一项改动', '第二项改动'].map(title => ({ title, goal: title, acceptance: '可独立验收', dependsOn: [] }));
  const answer = '用旧版吗？：常浩答「按推荐：是」';
  const f = loadWorkflows('./workflows/paios.ts', {
    now: () => now += 50,
    agent: name => ({ outcome: 'done', value: name.startsWith('plan')
      ? { steps, questions: name === 'plan-0' ? [{ q: '用旧版吗？', recommendation: '是', blocksAll: true }] : [] }
      : { finished: false, decisions: [answer, '拆解不合格（空），让拆解员重拆了一次', '选蓝色'], adjust: true, summary: '继续', steps: [] } }),
    ask: name => ({ choice: name.startsWith('ask-plan-ok') ? '按这个拆' : '按推荐' }),
    sh: () => ({ code: 0, out: 'https://github.com/test/project.git\n' }),
    invoke: () => ({ outcome: 'completed', value: { merged: '已合并', prUrl: '', pending: [] } }),
  });
  await f.run('paios-task', { id: 'demo', task: '两项改动', project: '/dummy', autoloop: false }, 3);
  const r = f.records[0];
  assert.equal(r.result.decisions.filter(x => x === answer).length, 2);
  const w = buildWork({ run: { ...r, runId: r.id, startedAt: r.from, endedAt: r.to }, steps: r.steps.map(s => ({ ...s, status: 'completed', startedAt: s.from, endedAt: s.to })), children: [], refs: [] });
  assert.equal(w.report.quota.you, '确认 2 次');
  assert.deepEqual(w.report.handled.filter(h => h.undo).map(h => h.undo), ['选蓝色']);
  assert.deepEqual(w.report.adjustments.map(x => x.full), ['进度员想调整剩余步骤，被拒：没有拆出任何步骤']);
});

for (const drop of [false, true]) test('分步报告分清本人答复、代定、转述和' + (drop ? '被去掉的步骤' : '调整被拒的原因'), async () => {
  let now = Date.parse(at('0:00'));
  const steps = ['入口', '报告', '导出'].map(title => ({ title, goal: title, acceptance: title + '能打开', dependsOn: [] }));
  const f = loadWorkflows('./workflows/paios.ts', {
    now: () => now += 50,
    agent: name => ({ outcome: 'done', value: name.startsWith('plan') ? {
      steps, questions: name === 'plan-0' ? [{ q: '用哪版？', recommendation: '沿用旧版', blocksAll: true }] : [],
    } : {
      finished: false, summary: '核对进度', adjust: name === 'prog-0-0',
      decisions: name === 'prog-0-0' ? ['常浩已经决定沿用旧版', '选蓝色'] : [],
      steps: drop ? [{ ...steps[1], deliverable: 2, approach: '先整理报告' }] : [],
    } }),
    ask: name => ({ choice: name.startsWith('ask-plan-ok') ? '按这个拆' : '按推荐' }),
    sh: () => ({ code: 0, out: 'https://github.com/test/project.git\n' }),
    invoke: () => ({ outcome: 'completed', value: { merged: '已合并', prUrl: '', pending: [] } }),
  });
  await f.run('paios-task', { id: 'demo', task: '改三项', project: '/dummy', autoloop: false }, 3);
  const r = f.records[0];
  const note = r.result.decisions.find(x => x.startsWith('进度员'));
  assert.match(note, drop ? /去掉了第 3 步「导出」，这一步没有做/ : /被拒：没有拆出任何步骤/);
  const w = buildWork({ run: { ...r, runId: r.id, startedAt: r.from, endedAt: r.to }, steps: r.steps.map(s => ({ ...s, status: 'completed', startedAt: s.from, endedAt: s.to })), children: [], refs: [] });
  assert.equal(w.report.quota.you, '确认 2 次');
  assert.deepEqual(w.report.adjustments.map(x => x.full), [note]);
  assert.equal(w.report.adjustments.some(x => x.id || x.undo), false);
  assert.deepEqual(w.report.handled.filter(h => h.undo).map(h => h.undo), ['选蓝色']);
  assert.deepEqual(w.events.filter(e => e.k === 'dg').map(e => e.full), ['选蓝色']);
  assert.equal(w.events.filter(e => e.k === 'cp' && e.st === 'done').length, 2);
  assert.ok(w.events.some(e => e.full === '常浩已经决定沿用旧版' && e.k === 'ev'));
});
