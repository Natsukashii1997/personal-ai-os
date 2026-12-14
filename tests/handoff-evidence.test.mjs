import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildWork, summarizeWork } from '../workbench/works.mjs';
import { handoffEvidence } from '../workbench/handoff-evidence.mjs';
import { ENGINE } from '../workbench/public/standard-plan.js';
import { devRun, at } from './helpers/t3-db.mjs';

const until = at('1:00');
const request = revision => revision ? String(revision).repeat(64) : '';
function stamp(point, turn, t, host = false, revision = 0, limit = '') {
  return { kind: 'step', name: 'relay-' + point, startedAt: t, endedAt: t, status: 'completed',
    result: { root: 'parent', taskId: 'job', turn, point, at: t, host, target: host, until: host ? until : '', limit, revision, request: request(revision) } };
}
function dev() {
  const { steps, from, to, ...r } = devRun();
  return {
    run: { ...r, runId: 'parent', key: 'dev/job/', version: 8, status: 'completed', startedAt: from, endedAt: to, input: { ...r.input, handoff: true, id: 'job', merge: true } },
    steps: [stamp('open', 1, from), stamp('impl-0', 2, from, true, 3),
      ...steps.map(([name, kind, startedAt, endedAt, result, extra]) => ({ name, kind, startedAt, endedAt, status: 'completed', result, ...extra }))],
    children: [], refs: [],
  };
}
function task(host) {
  const sub = dev(), t0 = at('-1:35'), t1 = at('-1:40'), t2 = at('-1:45'), t3 = at('-1:50');
  const item = { n: 1, title: '改页面', status: 'done', prUrl: sub.run.result.prUrl, merged: '已合并' };
  Object.assign(sub.run, { runId: 'child', key: 'dev/job-s1/', parentRunId: 'parent', parentWait: 'step-1' });
  sub.run.input = { id: 'job-s1', project: '/repo/demo', handoffRoot: 'parent', autoloop: !host, merge: true };
  const v = host ? 2 : 1;
  sub.steps.splice(0, 2, stamp('job-s1-impl-0', 5, sub.run.startedAt, !host, v));
  return {
    run: { runId: 'parent', key: 'task/job/', version: 3, workflow: 'paios-task', status: 'completed', startedAt: t0, endedAt: at('0:41'),
      input: { id: 'job', project: '/repo/demo', autoloop: false, handoff: true }, result: { outcome: 'done', steps: [item] } },
    steps: [
      stamp('open', 1, t0),
      { name: 'plan-0', kind: 'agent', status: 'completed', result: { steps: [{ title: item.title, goal: item.title, acceptance: '能打开', dependsOn: [] }] }, startedAt: t0, endedAt: t1 },
      stamp('questions', 2, t1), stamp('confirm', 3, t2, host, +host),
      ...(host ? [] : [{ name: 'ask-plan-ok-0', kind: 'ask', status: 'completed', result: { choice: '按这个拆' }, startedAt: t2, endedAt: t3 }]),
      { name: 'tgate-0', kind: 'step', status: 'completed', result: { go: true, why: '' }, startedAt: t3, endedAt: t3 },
      stamp('step-1', 4, t3, !host, v),
      { name: 'step-1/start', kind: 'step', status: 'completed', result: 'child', startedAt: sub.run.startedAt, endedAt: sub.run.startedAt },
      { name: 'step-1', kind: 'wait', status: 'completed', result: { outcome: 'completed', value: sub.run.result }, startedAt: at('0:01'), endedAt: sub.run.endedAt },
    ], children: [sub], refs: [],
  };
}
const step = (t, name) => t.steps.find(s => s.name === name);

test('收工或放在一边时，只有取值没有派出，不能把接回请求写成生效', () => {
  for (const ended of ['已到截止时间', '夜班已停班']) {
    const t = task(true);
    Object.assign(t.run.result, { outcome: 'parked', ended, steps: [{ n: 1, title: '改页面', status: 'pending' }] });
    t.children = [];
    t.steps = t.steps.filter(s => !s.name.startsWith('step-') && s.name !== 'tgate-0');
    t.steps.push({ ...t.steps.at(-1), name: 'tgate-0', result: { go: false, why: ended } });
    const w = buildWork(t);
    assert.equal(w.outcome, ended.includes('截止') ? 'time' : 'parked');
    assert.equal(handoffEvidence(t).last?.point, 'confirm');
    assert.equal(w.mode, 'host');
    assert.deepEqual(w.events.filter(e => e.handoff).map(e => e.ti), ['交给托管']);
    assert.equal(w.report.adjustments.length, 1);
    assert.ok(!w.report.handled.some(x => x.undo?.includes('按这个拆法')));
  }
});

test('派发失败、错位或缺少真子运行时，保留前次生效历史，不认本次接回', () => {
  for (const change of [
    t => { t.steps = t.steps.filter(s => s.name !== 'step-1/start'); },
    t => { step(t, 'step-1/start').status = 'failed'; },
    t => { t.children = []; },
    t => { t.children[0].run.input.autoloop = true; },
    t => { t.children[0].run.startedAt = at('0:02'); },
    t => { step(t, 'tgate-0').result.go = false; },
    t => { t.steps = t.steps.filter(s => s.name !== 'tgate-0'); },
  ]) {
    const t = task(true);
    Object.assign(t.run.result, { outcome: 'parked', ended: '停下' });
    change(t);
    const w = buildWork(t);
    assert.equal(handoffEvidence(t).last?.point, 'confirm', String(change));
    assert.equal(w.mode, 'host');
    assert.deepEqual(w.events.filter(e => e.handoff).map(e => e.ti), ['交给托管']);
    assert.equal(w.report.adjustments.length, 1);
    assert.ok(!w.report.handled.some(x => x.undo?.includes('按这个拆法')), String(change));
  }
});

test('两种取值顺序都需开工门放行且存在对应派发，不能从工作流结果倒推放行', () => {
  const t = task(false);
  const i = t.steps.findIndex(s => s.name === 'tgate-0');
  [t.steps[i], t.steps[i + 1]] = [t.steps[i + 1], t.steps[i]];
  assert.equal(buildWork(t).report.ok, true);
  step(t, 'tgate-0').result.go = false;
  assert.equal(buildWork(t).report.ok, false);
  assert.equal(handoffEvidence(t).last?.point, 'confirm');
  t.steps = t.steps.filter(s => s.name !== 'tgate-0');
  assert.equal(buildWork(t).report.ok, false);
});

test('实施取值与真实派发之间不提前生效，执行方已开始时无需等结束', () => {
  const t = dev(), impl = step(t, 'impl-0');
  t.steps.splice(2);
  Object.assign(t.run, { status: 'running', endedAt: null, result: null });
  assert.equal(handoffEvidence(t).last?.point, 'open');
  assert.equal(buildWork(t).mode, 'on');
  assert.equal(buildWork(t).events.filter(e => e.handoff).length, 0);
  t.steps.push({ ...impl, status: 'running', endedAt: null, result: null, who: null });
  assert.equal(handoffEvidence(t).last?.point, 'open');
  assert.equal(handoffEvidence(t).issue, undefined);
  t.steps.at(-1).threadId = 'thread-1';
  assert.equal(handoffEvidence(t).last?.point, 'impl-0');
  assert.equal(buildWork(t).mode, 'host');
  assert.equal(buildWork(t).events.filter(e => e.handoff).length, 1);
  t.steps[2] = impl;
  t.steps.push(impl);
  assert.equal(handoffEvidence(t).last?.point, 'open');
});

test('分步里的实施取值也要等真实派发，尚未派出就停下不记录切换', () => {
  const t = task(false), sub = t.children[0];
  Object.assign(t.run.result, { outcome: 'parked', ended: '停下' });
  Object.assign(sub.run, { status: 'stopped', result: null });
  sub.steps = [stamp('job-s1-impl-0', 5, sub.run.startedAt, false, 2)];
  const w = buildWork(t);
  assert.equal(handoffEvidence(t).last?.point, 'step-1');
  assert.equal(w.mode, 'host');
  assert.equal(w.report.adjustments.length, 1);
});

test('两次派发之间先接回再交给托管，只读记录实际调整的原截止和新截止，过期另记', () => {
  const t = task(false), sub = t.children[0], prior = step(t, 'relay-step-1').result;
  const next = sub.steps[0].result;
  Object.assign(next, { revision: 3, request: request(3), until: at('2:00') });
  const w = buildWork(t);
  assert.equal(w.report.ok, true);
  assert.equal(w.mode, 'host');
  assert.equal(w.report.adjustments.length, 2);
  const deadline = w.report.adjustments[1];
  assert.match(deadline.q, /托管截止/);
  assert.match(deadline.full, /2026-12-08 23:00.*2026-12-09 00:00/);
  assert.ok(!deadline.undo && !deadline.id);
  assert.equal(w.events.filter(e => e.handoff && /截止/.test(e.ti)).length, 1);
  assert.equal(w.report.quota.you, '确认 1 次');
  assert.ok(!w.report.handled.some(x => x.undo));
  next.until = '2026-12-08T23:00:30+08:00';
  assert.match(buildWork(t).report.adjustments[1].full, /23:00.*23:00:30/);
  next.until = '2026-12-08T23:00:00+08:00';
  assert.equal(buildWork(t).report.adjustments.length, 1);
  prior.until = at('0:00');
  Object.assign(next, { revision: 1, request: request(1), host: false, target: false, until: '' });
  assert.match(buildWork(t).report.adjustments[1].q, /到期/);
});

test('默认引擎升级到 9 和 4，仍按原格式核对第 8 版实施和第 3 版分步及子运行', () => {
  const previous = { ...ENGINE };
  try {
    Object.assign(ENGINE, { dev: 9, task: 4 });
    for (const t of [dev(), task(true), task(false)]) assert.equal(buildWork(t).report.ok, true);
    const wrong = task(true);
    wrong.children[0].run.version = 9;
    assert.equal(buildWork(wrong).report.ok, false);
  } finally { Object.assign(ENGINE, previous); }
});

test('生效的单件托管不冒充夜班，过程和报告只读，接力不会增减本人确认或撤回入口', () => {
  const t = dev(), w = buildWork(t);
  assert.equal(w.report.ok, true);
  assert.equal(w.mode, 'host');
  assert.equal(w.modeLabel, '托管');
  assert.equal(w.report.modeLabel, w.modeLabel);
  assert.equal(summarizeWork(t).mode, w.mode);
  assert.equal(w.report.quota.you, undefined);
  assert.equal(w.events.filter(e => e.k === 'ms' && /托管/.test(e.ti)).length, 1);
  assert.equal(w.report.adjustments.length, 1);
  assert.match(w.report.adjustments[0].q, /托管/);
  assert.match(w.report.adjustments[0].full, /2026-12-08 22:00，托管截止 2026-12-08 23:00/);
  assert.ok(!w.report.adjustments[0].undo && !w.report.adjustments[0].id);
  assert.ok(!w.report.handled.some(x => x.undo));
});

test('按确认点归属拆法，后续切换不改变本人答复或代定，子运行共用父任务的交接序号', () => {
  for (const host of [true, false]) {
    const w = buildWork(task(host));
    assert.equal(w.report.ok, true, JSON.stringify(w.issues));
    assert.equal(w.mode, host ? 'on' : 'host');
    assert.equal(w.report.quota.you, host ? undefined : '确认 1 次');
    const adopted = w.report.handled.filter(x => x.undo?.includes('按这个拆法'));
    assert.equal(adopted.length, +host);
    if (host) assert.equal(adopted[0].t, at('-1:45'));
    assert.equal(w.report.adjustments.length, host ? 2 : 1);
  }
});

test('白天父输入省略夜班参数，T3 子派发显式落为 null 时可以核对，不能额外带入夜班或截止', () => {
  const t = task(false), p = t.children[0].run.input;
  Object.assign(p, { night: null, softUntil: null });
  assert.equal(buildWork(t).report.ok, true);
  for (const [field, value] of [['night', '2026-12-08'], ['softUntil', until]]) {
    p[field] = value;
    assert.equal(buildWork(t).report.ok, false);
    p[field] = null;
  }
});

test('夜班截止后同版自动回到在场，原始截止不变，已派出的工作仍可交付', () => {
  const t = dev(), end = at('0:00');
  const id = 'night-2026-12-08-q-job';
  Object.assign(t.run.input, { id, autoloop: true, night: '2026-12-08', handoffUntil: end });
  Object.assign(t.run, { parentRunId: 'night', parentWait: 'item-q-job', key: 'dev/' + id + '/' });
  t.night = { runId: 'night', workflow: 'paios-night', input: { date: t.run.input.night, until: end } };
  t.run.startedAt = at('-1:59');
  t.steps[0] = stamp('open', 1, t.run.startedAt, true, 0, end);
  t.steps[0].result.until = end;
  t.steps[1] = stamp('impl-0', 2, end, false, 0, end);
  t.steps[0].result.taskId = t.steps[1].result.taskId = id;
  const w = buildWork(t);
  assert.equal(w.report.ok, true, JSON.stringify(w.issues));
  assert.equal(w.mode, 'on');
  assert.match(w.report.adjustments[0].q, /到期/);
  const early = structuredClone(t);
  early.steps[1] = stamp('impl-0', 2, t.run.startedAt, false, 0, end);
  early.steps[1].result.taskId = id;
  assert.equal(buildWork(early).report.ok, false);
  assert.equal(buildWork({ ...t, night: null }).report.ok, false);
  assert.equal(buildWork({ ...t, run: { ...t.run, parentWait: 'item-q-other' } }).report.ok, false);
  t.night.input.until = until;
  assert.equal(buildWork(t).report.ok, false);
});

test('实际问题仍等本人，答完、换家各取一次模式，同一毫秒有序，跳过的额度轮次不算派出', () => {
  const t = dev(), when = t.run.startedAt;
  const impl = step(t, 'impl-0');
  const ask = { name: 'ask-impl-0', kind: 'ask', status: 'completed', result: { choice: '按推荐' }, startedAt: when, endedAt: when };
  const first = { ...impl, endedAt: when, result: { question: '放哪', recommendation: '右上角' } };
  impl.name = 'impl-q1-2';
  t.steps.splice(2, 0, first, ask, stamp('impl-q1-0', 3, when, false, 4),
    { ...first, name: 'impl-q1-0', status: 'failed', result: null }, stamp('impl-q1-2', 4, when, false, 4));
  const w = buildWork(t);
  assert.equal(w.report.ok, true, JSON.stringify(w.issues));
  assert.equal(w.report.quota.you, '确认 1 次');
  assert.equal(w.report.adjustments.length, 2);
  const live = structuredClone(t);
  live.steps.splice(4);
  Object.assign(live.run, { status: 'waiting', endedAt: null, result: null });
  Object.assign(live.steps.at(-1), { status: 'waiting', endedAt: null, result: null });
  const waiting = buildWork(live, { questions: [{ runId: 'parent', wait: ask.name, title: '放哪' }] });
  assert.equal(waiting.outcome, 'wait');
  assert.equal(waiting.mode, 'host');
  assert.equal(waiting.events.at(-1).st, 'wait');
  for (const name of ['ask-impl-0', 'relay-impl-q1-0', 'relay-impl-q1-2']) {
    const copy = structuredClone(t);
    copy.steps = copy.steps.filter(s => s.name !== name);
    assert.equal(buildWork(copy).report.ok, false, name);
  }
});

test('本人要求重拆后仍由本人确认，原问题和重拆答复不得被后来交给托管覆盖', () => {
  const t = task(false), ask = step(t, 'ask-plan-ok-0'), plan = step(t, 'plan-0');
  const before = { ...ask, startedAt: plan.endedAt, endedAt: plan.endedAt };
  t.steps.splice(3, 0, { ...before, name: 'ask-plan-0', result: { choice: '按推荐' } },
    { ...plan, name: 'plan-2-0', startedAt: plan.endedAt });
  plan.result = { ...plan.result, questions: [{ q: '放哪', recommendation: '右上角' }] };
  t.steps.splice(t.steps.indexOf(ask), 0,
    { ...ask, endedAt: ask.startedAt, result: { choice: '再拆一次', reason: '先做接口' } },
    { ...plan, name: 'plan-r0-0', startedAt: ask.startedAt, endedAt: ask.startedAt, result: { steps: plan.result.steps } });
  ask.name = 'ask-plan-ok-1';
  const w = buildWork(t);
  assert.equal(w.report.ok, true, JSON.stringify(w.issues));
  assert.equal(w.report.quota.you, '确认 3 次');
  assert.equal(w.mode, 'host');
  assert.ok(!w.report.handled.some(x => x.undo));
  for (const name of ['ask-plan-0', 'ask-plan-ok-0', 'plan-r0-0', 'ask-plan-ok-1']) {
    const copy = structuredClone(t);
    copy.steps = copy.steps.filter(s => s.name !== name);
    assert.equal(buildWork(copy).report.ok, false, name);
  }
});

test('托管后仍有必须本人定的问题，三轮后正常停下，保留已生效的交接', () => {
  const t = dev(), at0 = t.run.startedAt;
  Object.assign(t.run, { status: 'stopped', detail: '等常浩：还有一件要本人定', result: null });
  t.steps.splice(2);
  for (let q = 0; q <= 3; q++) {
    const name = q ? 'impl-q' + q + '-0' : 'impl-0';
    if (q) t.steps.push(stamp(name, q + 2, at0, true, 3));
    const base = { status: 'completed', startedAt: at0, endedAt: at0 };
    t.steps.push({ ...base, kind: 'agent', name, who: 'claude', result: { question: '放哪', recommendation: '右上角' } });
    if (q < 3) t.steps.push({ ...base, kind: 'ask', name: 'ask-impl-' + q, result: { choice: '按推荐' } });
  }
  const w = buildWork(t);
  assert.equal(w.outcome, 'owner');
  assert.equal(w.report.quota.you, '确认 3 次');
  assert.equal(w.report.ok, false);
  assert.equal(w.modeLabel, '托管');
  assert.equal(w.report.adjustments.length, 1);
});

test('缺失、串单、时序错误或模式冲突都不能认定交付，不掩盖实际合并', () => {
  for (const change of [
    t => { t.steps.shift(); }, t => { t.steps.splice(1, 1); },
    t => { delete t.run.input.handoff; },
    t => { t.run.key = 'dev/other/'; }, t => { t.run.version = 7; },
    t => { t.steps[0] = stamp('open', 1, t.run.startedAt, true, 1); },
    t => { t.steps[1].result.taskId = 'other'; }, t => { t.steps[0].result.root = 'other'; },
    t => { t.steps[1].result.turn++; }, t => { t.steps[1].result.point = 'open'; },
    t => { t.steps[1].result.at = at('0:10'); }, t => { t.steps[1].endedAt = at('0:01'); },
    t => { t.steps[1].result.target = false; }, t => { t.steps[1].kind = 'ask'; },
    t => { t.steps[1].result.request = ''; }, t => { t.steps[1].result.until = at('0:00'); },
    t => { t.steps[1].result.revision = 0; t.steps[1].result.request = ''; },
    t => { t.steps[1].status = 'failed'; }, t => { t.steps.push(t.steps[1]); },
  ]) {
    const t = dev();
    change(t);
    const w = buildWork(t);
    assert.equal(w.report.ok, false, String(change));
    assert.equal(w.outcome, 'unverified');
    assert.match(w.report.lead, /交接/);
    assert.equal(w.report.live, '已合并');
  }
});

test('分步交接不能越过确认、认领别的子运行或用最后一次接回掩盖中途模式错误', () => {
  for (const change of [
    t => { t.steps.splice(2, 1); }, t => { t.steps.splice(3, 1); },
    t => { step(t, 'relay-step-1').result.revision = 0; },
    t => { t.steps.splice(4, 0, step(task(false), 'ask-plan-ok-0')); },
    t => { t.children[0].run.input.autoloop = true; },
    t => { t.children[0].run.input.handoffRoot = 'other'; },
    t => { t.children[0].steps[0].result.turn = 1; },
    t => { t.children[0].steps[0].name = 'relay-other-s1-impl-0'; },
    t => { t.children[0].steps[0].result.request = 'f'.repeat(64); },
    t => { t.children[0].steps.shift(); },
  ]) {
    const t = task(true);
    change(t);
    const w = buildWork(t);
    assert.equal(w.report.ok, false, String(change));
    assert.ok(!w.report.handled.some(x => x.undo?.includes('按这个拆法')));
  }
  const missing = task(false);
  missing.steps.splice(4, 1);
  assert.equal(buildWork(missing).report.ok, false);
});

test('复盘只统计真实生效的交出和接回，不把子运行再算一次，未实际派出不算接回', async () => {
  const { facts, recap } = await import('../workbench/retrospect.mjs');
  const tree = task(true);
  const now = Date.parse(at('1:30'));
  const read = () => recap(facts({ trees: [tree], nights: [] }, now), now, 7).totals;
  const a = read();
  assert.deepEqual([a.runs, a.children, a.hosted, a.sent, a.back, a.done], [1, 1, 1, 1, 1, 1]);
  tree.run.result.outcome = 'parked';
  tree.steps = tree.steps.filter(x => !x.name.startsWith('step-'));
  tree.children = [];
  const b = read();
  assert.deepEqual([b.runs, b.children, b.sent, b.back, b.done], [1, 0, 1, 0, 0]);
});

test('分步托管观察区分未派出，后续子任务的接力凭据矛盾时不能放行比较', async () => {
  const { facts, recap, observe } = await import('../workbench/retrospect.mjs');
  const tree = task(true);
  const now = Date.parse(at('1:30'));
  const row = () => facts({ trees: [tree], nights: [] }, now).rows[0];
  tree.run.result.outcome = 'parked';
  const baseline = row();
  const card = recap({ rows: [baseline], shifts: [] }, now, 7).suggestions.find(c => c.id === 'stop');
  assert.equal(card.childEngines, '8');
  tree.children[0].steps[0].result.root = 'other';
  const conflict = { ...row(), start: now + 1, id: 'later' };
  assert.equal(conflict.host, 'unknown');
  assert.equal(observe(card, [baseline, conflict], now).status, 'incomplete');
  tree.steps = tree.steps.filter(s => !s.name.startsWith('step-'));
  tree.children = [];
  const empty = { ...row(), start: now + 2, id: 'empty' };
  assert.equal(empty.childEngines, 'none');
  assert.equal(observe(card, [baseline, empty], now).after.length, 0);
});
