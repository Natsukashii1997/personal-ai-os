import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkbenchApi } from '../workbench/server.mjs';

// 全部替身。队列与运行只存在内存里，允许模拟真实 T3 已经接单但响应丢失。
const input = { project: '/repo/demo', task: '给导出加进度', id: 'demo-item', workflow: 'dev' };
const out = data => ({ stdout: JSON.stringify(data) });
function machine() {
  const runs = [], queue = new Map(), signals = [], questions = [];
  const entries = prefix => [...queue].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value }));
  const works = () => runs.map(run => ({ run, children: [], steps: [], refs: [] }));
  const f = { runs, signals, questions, queue, lose: false, calls: 0 };
  f.api = createWorkbenchApi({
    homeDir: '/__dispatch_test__', personalAiOsPath: input.project,
    github: { prs: async () => ({}) }, sendFeishu: async () => assert.fail('不发消息'),
    readDb: fn => fn({ works, work: id => works().find(t => t.run.runId === id), nights: () => [], store: entries }),
    runT3: async a => {
      if (a[1] === 'questions') return out(questions);
      if (a[1] === 'signal') { signals.push(JSON.parse(a.at(-1))); questions.length = 0; return out({}); }
      if (a[1] === 'list') return out(runs);
      if (a[1] === 'start') {
        f.calls++;
        const run = { runId: 'run-' + f.calls, workflow: a[2], input: JSON.parse(a[4]), idempotencyKey: a[6], startedAt: new Date().toISOString(), status: 'running' };
        runs.push(run);
        if (f.lose) throw new Error('回包丢了');
        return out({ run });
      }
      if (a[1] === 'store' && a[2] === 'list') return out(entries(a[3]));
      if (a[1] === 'store' && a[2] === 'set') { queue.set(a[3], JSON.parse(a[4])); return out({}); }
      assert.fail('未约定的调用 ' + a[1]);
    },
  });
  return f;
}

test('现在做：启动答复丢失能重试，同号改任务、执行方、工作流或项目时不能冒领先前的运行', async () => {
  const m = machine();
  m.lose = true;
  await assert.rejects(m.api.dispatchNow(input), /回包丢了/);
  m.lose = false;
  assert.equal((await m.api.dispatchNow(input)).run.runId, 'run-1');
  for (const changes of [{ task: '换了一件' }, { implementer: 'codex' }, { workflow: 'task' }]) {
    await assert.rejects(m.api.dispatchNow({ ...input, ...changes }), { code: 'ID_CONFLICT' });
  }
  m.runs[0].input.project = '/repo/another';
  await assert.rejects(m.api.dispatchNow(input), { code: 'ID_CONFLICT' });
  assert.equal(m.calls, 1);
});

test('排了托管的活不能再按原编号或换编号立即开工，重试入队仍只有一份', async () => {
  const m = machine();
  await m.api.enqueueTask(input);
  await assert.rejects(m.api.dispatchNow(input), { code: 'ID_CONFLICT' });
  await assert.rejects(m.api.dispatchNow({ ...input, id: 'another' }), { code: 'TASK_ACTIVE' });
  await assert.rejects(m.api.enqueueTask({ ...input, id: 'another' }), { code: 'TASK_ACTIVE' });
  assert.equal((await m.api.enqueueTask(input)).deduplicated, true);
  assert.deepEqual([m.calls, m.queue.size], [0, 1]);
});

test('同一任务同时点现在做和排队，只能有一份进 T3', async () => {
  const m = machine();
  const results = await Promise.allSettled([m.api.dispatchNow(input), m.api.enqueueTask(input)]);
  assert.equal(results.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal(m.calls + m.queue.size, 1);
});

test('白天已开工不能换号再入夜班。收工后允许用户另开新任务，旧编号仍不能复用', async () => {
  const m = machine();
  await m.api.dispatchNow(input);
  await assert.rejects(m.api.enqueueTask({ ...input, id: 'fresh' }), { code: 'TASK_ACTIVE' });
  Object.assign(m.runs[0], { status: 'completed', endedAt: new Date().toISOString() });
  await assert.rejects(m.api.enqueueTask(input), { code: 'ID_CONFLICT' });
  await m.api.enqueueTask({ ...input, id: 'fresh' });
  assert.equal(m.queue.size, 1);
});

test('夜班已取走并移出队列的任务，重试不能再次开工或排到下一晚', async () => {
  const m = machine(), id = 'night-2026-12-12-q-' + input.id;
  m.runs.push({ runId: 'night-item', workflow: 'paios-dev', key: 'dev/' + id + '/', input: { ...input, id, autoloop: true }, status: 'completed', endedAt: new Date().toISOString() });
  await assert.rejects(m.api.enqueueTask(input), { code: 'ID_CONFLICT' });
  await assert.rejects(m.api.dispatchNow(input), { code: 'ID_CONFLICT' });
  assert.deepEqual([m.calls, m.queue.size], [0, 0]);
});

function ask(m, choices, recommendation, runId = 'run-1') {
  m.questions.push({ runId, name: 'ask-impl-0', request: { title: '用哪个？', choices, data: { recommendation } } });
  return { runId, wait: 'ask-impl-0' };
}
test('未归属提问不能按推荐或直接发送，推荐反排、文字推荐、重复和不明的选项分开处理', async () => {
  const m = machine();
  const alien = ask(m, ['甲', '乙'], '乙', 'external');
  assert.equal((await m.api.getState()).waits[0].recommendedChoice, null);
  await assert.rejects(m.api.answerQuestion({ ...alien, choice: '乙' }), { code: 'QUESTION_NOT_OWNED' });
  m.questions.length = 0;
  await m.api.dispatchNow(input);
  for (const [choices, rec, expected] of [
    [['甲', '乙'], '乙', '乙'],
    [['换个做法', '按推荐'], '先做甲', '按推荐'],
    [[{ label: '大', value: 'big' }, { label: '小', value: 'small' }], '小', 'small'],
    [['甲', '乙'], '丙', null], [['甲', '乙'], '', null], [['甲', '甲'], '甲', null],
  ]) {
    ask(m, choices, rec);
    assert.equal((await m.api.getState()).waits[0].recommendedChoice, expected);
    m.questions.length = 0;
  }
  assert.deepEqual(m.signals, []);
});

test('按推荐发回之前重读归属、选项和推荐，不能用旧页面代答已变化的问题', async () => {
  const m = machine();
  await m.api.dispatchNow(input);
  const q = ask(m, ['甲', '乙'], '乙');
  await assert.rejects(m.api.answerQuestion({ ...q, choice: '甲', recommended: '甲' }), { code: 'RECOMMENDATION_CHANGED' });
  await assert.rejects(m.api.answerQuestion({ ...q, choice: '甲', recommended: '乙' }), { code: 'RECOMMENDATION_CHANGED' });
  assert.equal((await m.api.answerQuestion({ ...q, choice: '乙', recommended: '乙' })).verified, true);
  assert.deepEqual(m.signals, [{ choice: '乙' }]);
});

test('过期页面没带原建议，不执行快捷答题，空预检建议不会写入队列', async () => {
  const m = machine();
  await m.api.dispatchNow(input);
  const q = ask(m, ['按推荐', '换个做法'], '有变化');
  await assert.rejects(m.api.answerQuestion({ ...q, choice: '按推荐' }), { code: 'RECOMMENDATION_CHANGED' });
  assert.equal(m.signals.length, 0);
  const id = 'another-id';
  await m.api.enqueueTask({ ...input, id, task: '检查另一件事' });
  m.queue.set('paios/precheck/' + id, { questions: [{ q: '做什么', recommendation: '' }] });
  const { versions } = await m.api.getState();
  await assert.rejects(m.api.startAssigned({
    until: new Date(Date.now() + 3600000).toISOString(), precheck: { versions },
    answers: { [id]: [{ q: '做什么', choice: 'recommend' }] },
  }), { code: 'NO_RECOMMENDATION' });
  assert.equal(m.queue.get('paios/queue/' + id).answers, '');
  assert.equal(m.queue.has('paios/autoloop'), false);
});
