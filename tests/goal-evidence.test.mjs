import test from 'node:test';
import assert from 'node:assert/strict';
import { devRun, PR, at } from './helpers/t3-db.mjs';
import { composeStepTask, fixBudget, validateSteps } from '../scripts/paios-lib.mjs';

const now = Date.parse(at('8:00'));
const step = (name, kind, a, b, result, who) => ({
  name, kind, status: 'completed', startedAt: a.includes('T') ? a : at(a), endedAt: b.includes('T') ? b : at(b), attempts: 1, result, who
});
function development(id, num = 7) {
  const x = devRun();
  const url = PR(num);
  const steps = x.steps.map(([name, kind, a, b, r, extra]) =>
    step(name, kind, a, b, r?.prUrl ? { ...r, prUrl: url } : r, extra?.who));
  steps.splice(2, 0, step('head-0', 'step', '0:10', '0:10', { ok: true, state: 'OPEN', sha: 'c'.repeat(40) }));
  steps.unshift(step('repo-full', 'step', '0:00', '0:00', 'someone/demo'));
  return { steps, refs: [{ url }], run: { workflow: x.workflow, version: 8, runId: id, key: 'dev/' + id + '/',
    input: { ...x.input, id, merge: true }, startedAt: x.from, endedAt: x.to, status: 'completed', result: { ...x.result, prUrl: url } } };
}
async function facts(nodes, more = {}) {
  const { goalFacts } = await import('../workbench/goal-evidence.mjs');
  return goalFacts({ nodes, nights: [], ...more }, now);
}
function split() {
  const raw = [1, 2, 3].map(n => ({ title: '步骤' + n, goal: '目标' + n, acceptance: '检查' + n }));
  const plan = validateSteps(raw).steps.map(s => ({ ...s, status: 'pending' }));
  const a = development('task-s1');
  a.run.parentRunId = 'p';
  a.run.parentWait = 'step-1';
  const input = { project: a.run.input.project, id: 'task', task: '私有任务原文', autoloop: false };
  a.run.input.task = composeStepTask(input.task, plan, plan[0], '');
  a.run.input.autoloop = false;
  a.run.input.implementer = 'claude';
  a.run.input.fixes = fixBudget(plan, 1);
  const parent = { run: { runId: 'p', version: 3, workflow: 'paios-task', key: 'task/task/', input,
    startedAt: at('-1:00'), endedAt: at('1:30'), status: 'completed', result: { outcome: 'done',
      steps: [{ n: 1, title: raw[0].title, status: 'done', prUrl: PR(7) }] } },
    steps: [step('plan-0', 'agent', '-1:00', '-1:10', { steps: raw, questions: [] }),
      step('ask-plan-ok-0', 'ask', '-1:11', '-1:15', { choice: '按这个拆' }),
      step('tgate-0', 'step', '-1:50', '-1:51', { go: true }),
      step('step-1/start', 'step', '-1:58', '0:01', a.run.runId),
      step('step-1', 'wait', '0:02', '0:41', { outcome: 'completed', value: a.run.result })] };
  return [parent, a];
}

test('A2 原计划三项，父结果只列第一项，仍显示三项且不能核准整件完成', async () => {
  const [parent, child] = split();
  const { units: [g] } = await facts([parent, child]);
  assert.equal(g.items.length, 3);
  assert.equal(g.items[0].done, true);
  assert.equal(g.engineering, 'unverified');
  assert.equal(g.original, 'done');
  assert.ok(!JSON.stringify(g).includes('私有任务原文'));
});

test('A2 进度员调整只接替第三步，第二步被移除仍在原范围，交付标识沿用', async () => {
  const [parent, child] = split();
  parent.steps.push(step('prog-0-0', 'agent', '0:42', '0:50', { adjust: true, steps: [{ deliverable: 3, approach: '换实现' }] }));
  const { units: [g] } = await facts([parent, child]);
  assert.deepEqual(g.items.map(x => [x.key, x.step]), [[1, 1], [2, 2], [3, 4]]);
  assert.equal(g.items[1].dropped, true);
  assert.equal(g.versions.at(-1).by, 'prog-0-0');
  assert.notEqual(g.engineering, 'done');
});

test('A2 完整开发与无 PR 同文尝试独立，未能核实的成本不消失，重复导入不改变结果', async () => {
  const a = development('one'), b = development('two');
  b.refs = []; b.steps = b.steps.slice(0, 3); b.steps.at(-1).result = { blocked: '等候' };
  b.run.result = null; b.run.status = 'stopped';
  const r = await facts([a, b]);
  assert.equal(r.units.length, 2);
  assert.equal(r.units.find(x => x.root === 'one').engineering, 'done');
  assert.equal(r.units.find(x => x.root === 'two').engineering, 'incomplete');
  assert.equal(r.total.agents, 5);
  assert.deepEqual(await facts([b, a, structuredClone(b)]), r);
});

test('A2 只审不合依据独立审查和前后版本，不信任返回文字', async () => {
  const a = development('one');
  a.run.input.merge = false; a.run.result.merged = '按要求不合并';
  a.steps = a.steps.slice(0, a.steps.findIndex(s => s.name.startsWith('checks')));
  assert.notEqual((await facts([a])).units[0].engineering, 'done');
  a.steps.push(step('head-1-b', 'step', '0:31', '0:32', { ...a.steps.at(-2).result }));
  assert.equal((await facts([a])).units[0].engineering, 'done');
  a.steps.at(-2).who = 'claude';
  assert.notEqual((await facts([a])).units[0].engineering, 'done');
});

test('A2 同 PR 多根运行只列共享，不把同一次投入算给两件目标', async () => {
  const r = await facts([development('one'), development('two')]);
  assert.equal(r.shared.agents, 8);
  assert.equal(r.units.reduce((n, x) => n + x.cost.agents, 0), 0);
  assert.equal(r.total.agents, 8);
  assert.ok(r.units.every(x => x.engineering !== 'done'));
});

test('A2 原始回执只认同一运行、项目和请求，换项目、改正文和改键不能退回历史推定', async () => {
  const { receipt, goalId, goalFacts } = await import('../workbench/goal-evidence.mjs');
  const a = development('one'), rec = receipt(a.run.input, 'dev', 'one');
  const check = () => goalFacts({ nodes: [a], nights: [] }, now, new Map([[rec.request, rec]])).units[0];
  assert.equal(check().source, 'receipt');
  for (const change of [{ project: '/else' }, { task: '改过' }, { handoff: true }, { id: 'other' }]) {
    const original = a.run.input;
    a.run.input = { ...original, ...change };
    a.run.key = 'dev/' + a.run.input.id + '/';
    const u = check();
    assert.equal(u.source, 'conflict');
    assert.equal(u.id, goalId(rec));
    assert.equal(u.engineering, 'unverified');
    a.run.input = original;
  }
});

test('A2 夜班映射还原原编号与睡前答复边界，必须有真实派出，缺失或篡改不能放行', async () => {
  const { receipt, goalId, goalFacts } = await import('../workbench/goal-evidence.mjs');
  const date = '2026-12-08', id = 'night-' + date + '-q-x';
  const a = development(id), p = a.run.input;
  const rec = receipt({ ...p, id: 'x' }, 'dev', null);
  const item = { id: 'q-x', source: 'queue', issue: '', project: p.project, task: p.task,
    implementer: p.implementer, wf: 'dev', answers: '照旧' };
  Object.assign(p, { night: date, autoloop: true, task: p.task + '\n\n常浩睡前答复：\n照旧' });
  Object.assign(a.run, { parentRunId: 'shift', parentWait: 'item-q-x' });
  const shift = { runId: 'shift', input: { date }, version: 5, workflow: 'paios-night', startedAt: at('-1:00'), endedAt: at('3:00'),
    steps: [step('apick-0', 'step', '-1:01', '-1:02', { item, why: '' }),
      step('item-q-x/start', 'step', '-1:59', '0:00', id), step('item-q-x', 'wait', '0:00', '0:42', { outcome: 'completed' })] };
  const check = () => goalFacts({ nodes: [a], nights: [shift] }, now, new Map([[rec.request, rec]])).units[0];
  assert.equal(check().source, 'receipt');
  assert.equal(check().id, goalId(rec));
  assert.equal(check().engineering, 'done');
  p.task = p.task.replace('答复', '随笔');
  assert.equal(check().source, 'conflict');
  p.task = p.task.replace('随笔', '答复');
  const history = () => goalFacts({ nodes: [a], nights: [shift] }, now).units[0];
  assert.equal(history().engineering, 'done');
  const original = p.task;
  for (const text of [original.replace('照旧', '改动'), original + '追加', item.task]) {
    p.task = text;
    assert.equal(check().source, 'conflict');
    assert.equal(check().engineering, 'unverified');
    assert.equal(history().engineering, 'unverified');
  }
  p.task = original;
  const picked = shift.steps[0];
  for (const change of [{ id: 'q-y' }, { answers: '不是这个答复' }, { task: '任务被替换' }, { wf: 'task' },
    { project: '/other' }, { source: 'issue' }, { implementer: 'codex' }, { handoff: true }]) {
    picked.result.item = { ...item, ...change };
    assert.equal(check().source, 'conflict');
    assert.equal(history().engineering, 'unverified');
  }
  picked.result.item = item;
  p.autoloop = false;
  assert.equal(history().engineering, 'unverified');
  p.autoloop = true;
  picked.result.why = '已停班';
  assert.equal(check().source, 'conflict');
  picked.result.why = '';
  shift.steps.push({ ...picked, name: 'apick-1' });
  assert.equal(check().engineering, 'unverified');
  shift.steps.pop();
  const ok = check();
  picked.endedAt = at('0:05');
  assert.equal(check().engineering, 'unverified');
  picked.endedAt = at('-1:03');
  assert.equal(check().engineering, 'done');
  assert.notEqual(check().evidence, ok.evidence);
  assert.ok(!JSON.stringify(check()).includes(item.answers));
  shift.steps.shift();
  assert.equal(check().engineering, 'unverified');
  assert.equal(history().engineering, 'unverified');
  // 指派即使没有答复也要核对取活原件，不能把运行正文当作原件。
  p.task = item.task;
  for (const version of [4, 5]) {
    shift.version = version;
    assert.equal(check().source, 'conflict');
    assert.equal(history().engineering, 'unverified');
  }
  picked.result.item = { ...item, answers: '' };
  shift.steps.unshift(picked);
  assert.equal(check().source, 'receipt');
  assert.equal(history().engineering, 'done');
  const mode = step('mode', 'step', '-1:00', '-1:01', 'backlog');
  shift.steps.unshift(mode);
  assert.equal(check().engineering, 'unverified');
  mode.result = 'assigned';
  assert.equal(check().engineering, 'done');
  shift.steps.splice(2, 1);
  assert.equal(check().engineering, 'unverified');
});

test('A2 旧夜班和测试模式沿用原派发，指派模式、丢失模式或来源矛盾不走旧版兼容', async () => {
  const { goalFacts } = await import('../workbench/goal-evidence.mjs');
  const date = '2026-12-08', id = 'night-' + date + '-q-x';
  const a = development(id);
  Object.assign(a.run, { version: 5, parentRunId: 'shift', parentWait: 'item-q-x' });
  a.run.input.night = date;
  delete a.run.input.autoloop;
  const shift = { runId: 'shift', version: 3, workflow: 'paios-night', input: { date },
    startedAt: at('-1:00'), endedAt: at('3:00'), steps: [
      step('item-q-x/start', 'step', '-1:59', '0:00', id), step('item-q-x', 'wait', '0:00', '0:42', { outcome: 'completed' })] };
  const check = () => goalFacts({ nodes: [a], nights: [shift] }, now).units[0];
  assert.equal(check().engineering, 'done');
  const mode = step('mode', 'step', '-1:01', '-1:02', 'backlog');
  for (const version of [4, 5]) {
    shift.version = version;
    assert.equal(check().engineering, 'unverified');
    shift.steps.unshift(mode);
    assert.equal(check().engineering, 'done');
    a.run.input.autoloop = true;
    assert.equal(check().engineering, 'unverified');
    delete a.run.input.autoloop;
    mode.result = 'assigned';
    assert.equal(check().engineering, 'unverified');
    mode.result = 'backlog';
    shift.steps.shift();
  }
});

test('A2 对应 PR 出现身份不明的续办时，不把旧交付继续算成可核准', async () => {
  const a = development('a'), b = development('b');
  b.run.input.resume = { url: PR(7), id: 'a', touched: ['claude'] };
  const r = await facts([a, b]);
  assert.equal(r.units.length, 1);
  assert.equal(r.units[0].engineering, 'unverified');
  assert.deepEqual(r.loose, ['b']);
});
