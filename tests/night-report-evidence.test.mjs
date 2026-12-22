// 用独立编写的 T3 记录作对照，不能从待核对的报告反推预期结果。
import test from 'node:test';
import assert from 'node:assert/strict';
import { compareWithReport } from '../verify/check.mjs';

const date = '2026-12-12';
const at = '2026-12-12T20:55:00Z';
const until = '2026-12-12T23:00:00Z';
const pr = 'https://github.com/org/demo/pull/1';
const hold = { what: '改导航', why: '调整顺序', recommend: '先保留' };
const tuned = { kind: 'tuned', what: '字号', before: 'a.png', after: 'b.png', undo: '恢复字号' };
const summary = '提前收工（离收工还有 2 小时 5 分）：队列里没有能接着做的了，不是都做完了。按步骤算：共 4 步，合并 1，等你 1，放一边 1，跳过 1。';

function fixture() {
  const parent = { runId: 'night', workflow: 'paios-night', version: 5, status: 'completed', input: { date, until }, endedAt: at };
  const task = {
    outcome: 'waiting-owner', ended: '等常浩', decisions: [], blockers: [],
    steps: [
      { n: 1, title: '接口', status: 'done', prUrl: pr, merged: '已合并', reason: '' },
      { n: 3, title: '布局', status: 'waiting', prUrl: '', merged: '', reason: '等常浩' },
      { n: 4, title: '装机', status: 'skipped', prUrl: '', merged: '', reason: '布局未定' },
    ],
    pending: [{ step: 1, ...tuned }, { step: 1, ...hold }],
  };
  const runs = [
    parent,
    { runId: 'task', workflow: 'paios-task', parentRunId: 'night', parentWait: 'item-q-b', status: 'completed', result: task },
    { runId: 'first', workflow: 'paios-dev', parentRunId: 'task', parentWait: 'step-1', status: 'completed', result: { prUrl: pr, merged: '已合并', pending: [tuned, hold] } },
    { runId: 'dev', workflow: 'paios-dev', parentRunId: 'night', parentWait: 'item-q-a', status: 'stopped', detail: '放一边：未通过' },
  ];
  const steps = [
    ['mode', 'assigned'],
    ['apick-0', { item: { id: 'q-b', wf: 'task' }, why: '' }],
    ['gate-q-b', { go: true }], ['item-q-b', { outcome: 'completed', value: structuredClone(task) }],
    ['apick-1', { item: { id: 'q-a', wf: 'dev' }, why: '' }],
    ['gate-q-a', { go: true }], ['item-q-a', { outcome: 'stopped', reason: '放一边：未通过' }],
    ['pend-q-a', [hold]], ['apick-2', { item: null, why: '队列做完了' }],
    ['report', '夜班报告\n' + summary],
  ].map(([name, result]) => ({ name, result, status: 'completed', started_at: at, ended_at: at }));
  const report = {
    date, runId: 'night', mode: 'assigned', early: true, headline: summary,
    stepCounts: { total: 4, done: 1, waiting: 1, parked: 1, skipped: 1, pending: 0 },
    counts: { merged: 0, waitingOwner: 1, parked: 1, skipped: 0 },
    items: [
      { id: 'q-b', kind: 'task', status: 'waiting-owner', prUrl: pr, reason: '等常浩', steps: task.steps, decisions: [], blockers: [], pending: task.pending },
      { id: 'q-a', kind: 'dev', status: 'parked', reason: '放一边：未通过', pending: [hold] },
    ],
  };
  return { report: structuredClone(report), runs, steps };
}

function compare({ report, runs, steps, taskSteps = [] }) {
  return compareWithReport({
    dateKey: date, reportText: JSON.stringify(report), t3Status: 'ok',
    runsById: new Map(runs.map(r => [r.runId, r])), stepsByRun: new Map([['night', steps], ['task', taskSteps]]),
    mergedPrList: [{ url: pr, mergedAtBeijing: '2026-12-13 02:00:00' }],
    runGh: async () => { throw new Error('测试不访问网络'); },
  });
}

test('按取活轮次和原任务步骤核对，序号有间隔、对象字段调序均合法；旧版不强求新增字段', async () => {
  for (const version of [5, 4]) {
    const f = fixture();
    f.runs[0].version = version;
    f.steps.reverse();
    f.report.items[1].pending = [{ recommend: hold.recommend, why: hold.why, what: hold.what }];
    if (version === 4) {
      delete f.report.headline;
      delete f.report.stepCounts;
      for (const item of f.report.items) delete item.pending;
    }
    const result = await compare(f);
    assert.deepEqual(result.checks.filter(c => c.status !== '一致'), []);
  }
});

for (const [name, mutate] of [
  ['缺步骤计数', r => delete r.stepCounts],
  ['计数类型错', r => { r.stepCounts.done = '1'; }],
  ['标题数字错', r => { r.headline = r.headline.replace('合并 1', '合并 2'); }],
  ['冒称提前做完', r => { r.headline = '提前做完。' + r.headline.slice(r.headline.indexOf('按步骤')); }],
  ['剩余时间错', r => { r.headline = r.headline.replace('2 小时', '3 小时'); }],
  ['标题和数字一起编', r => { r.stepCounts.done++; r.headline = r.headline.replace('合并 1', '合并 2'); }],
  ['孙运行没交回挂起项', (r, f) => { delete f.runs[2].result.pending; }],
  ['父子一起编造第 999 步挂起项', (r, f) => {
    for (const obj of [r.items[0], f.runs[1].result, f.steps[3].result.value]) obj.pending.push({ ...hold, step: 999 });
  }],
  ['缺标题', r => delete r.headline],
  ['换了任务顺序', r => r.items.reverse()],
  ['重复没开工的步骤', r => r.items[0].steps.push(r.items[0].steps.at(-1))],
  ['步骤顺序错', r => r.items[0].steps.reverse()],
  ['挂起项顺序错', r => r.items[0].pending.reverse()],
  ['挂起项来源步骤错', r => { r.items[0].pending[1].step = 3; }],
  ['改后截图被替换', r => { r.items[0].pending[0].after = 'c.png'; }],
  ['未完成任务漏报挂起项', r => delete r.items[1].pending],
  ['停下的任务缺留存证据', (r, f) => { f.steps.find(s => s.name === 'pend-q-a').status = 'failed'; }],
  ['父步骤与子运行挂起项冲突', (r, f) => { f.runs[1].result.pending = []; }],
  ['无步骤的任务编出额外步骤', r => { r.items[1].steps = r.items[0].steps; }],
]) {
  test('第 5 版指派班要发现' + name, async () => {
    const f = fixture();
    mutate(f.report, f);
    const result = await compare(f);
    assert.equal(result.status, '不一致');
    assert.ok(result.mismatchCount > 0);
  });
}

test('整件未开工按没开始算，非空且零产出才警告；空班保留空标题', async () => {
  const f = fixture();
  f.runs.length = 1;
  f.steps = f.steps.filter(s => ['mode', 'apick-0', 'gate-q-b', 'apick-1', 'report'].includes(s.name));
  f.steps[2].result = { go: false, why: '已从今晚队列移除' };
  f.steps[3].result = { item: null, why: '队列做完了' };
  f.report.items = [{ id: 'q-b', kind: 'task', status: 'skipped', reason: '已从今晚队列移除' }];
  f.report.counts = { merged: 0, waitingOwner: 0, parked: 0, skipped: 1 };
  f.report.stepCounts = { total: 1, done: 0, waiting: 0, parked: 0, skipped: 0, pending: 1 };
  f.report.headline = '⚠ 这一晚没有产出：没有一步走完到确认合并（合没合以 PR 和主干为准）。离收工还有 2 小时 5 分就收工了，是因为队列里没有能接着做的，不是做完了。按步骤算：共 1 步，合并 0，等你 0，放一边 0，跳过 0，没开始 1。';
  f.steps.at(-1).result = f.report.headline + '\n夜班报告';
  assert.equal((await compare(f)).status, '一致');
  f.report.headline = f.report.headline.slice(f.report.headline.indexOf('按步骤'));
  assert.equal((await compare(f)).status, '不一致');
  f.steps.splice(1, 2);
  f.steps[1].name = 'apick-0';
  f.steps.at(-1).result = '夜班报告';
  f.report.items = [];
  f.report.stepCounts.total = f.report.stepCounts.pending = f.report.counts.skipped = 0;
  f.report.headline = '';
  assert.equal((await compare(f)).status, '一致');
});

test('一次做完也核对 pending，提早做完和到点结束各有对应首句', async () => {
  const f = fixture();
  f.runs.splice(1, 2);
  const result = { prUrl: pr, merged: '已合并', pending: [hold] };
  Object.assign(f.runs[1], { status: 'completed', result, detail: '' });
  f.steps = f.steps.filter(s => ['mode', 'apick-1', 'gate-q-a', 'item-q-a', 'apick-2', 'report'].includes(s.name));
  f.steps[1].name = 'apick-0';
  f.steps[3].result = { outcome: 'completed', value: result };
  f.steps[4].name = 'apick-1';
  f.report.items = [{ id: 'q-a', kind: 'dev', status: 'merged', prUrl: pr, pending: [hold] }];
  f.report.counts = { merged: 1, waitingOwner: 0, parked: 0, skipped: 0 };
  f.report.stepCounts = { total: 1, done: 1, waiting: 0, parked: 0, skipped: 0, pending: 0 };
  const suffix = '按步骤算：共 1 步，合并 1，等你 0，放一边 0，跳过 0。';
  f.report.headline = '提前做完：队列里的任务都做完了，时间没到就收工，没有去做待办。' + suffix;
  f.steps.at(-1).result = '夜班报告\n' + f.report.headline;
  assert.equal((await compare(f)).status, '一致');
  f.runs[0].input.until = at;
  f.report.early = false;
  f.report.headline = suffix;
  f.steps.at(-1).result = '夜班报告\n' + suffix;
  assert.equal((await compare(f)).status, '一致');
  f.report.items[0].pending = [];
  assert.equal((await compare(f)).status, '不一致');
});

test('报告步骤跨过分钟取整边界时，按起止范围核准剩余时间', async () => {
  const f = fixture();
  f.steps.at(-1).started_at = '2026-12-12T20:54:29Z';
  f.steps.at(-1).ended_at = '2026-12-12T20:54:31Z';
  assert.equal((await compare(f)).status, '一致');
  f.report.headline = summary.replace('5 分', '7 分');
  assert.equal((await compare(f)).status, '不一致');
});

test('错误分项列示，单独换序不把正确的摘要数字算成错报', async () => {
  const f = fixture();
  f.report.items.reverse();
  const result = await compare(f);
  assert.deepEqual(result.checks.filter(c => c.status !== '一致').map(c => c.target), ['night.items.order']);
});

test('任务返回值与父步骤的待确认项同时丢失时，仍能从完成步骤查出漏报', async () => {
  const f = fixture();
  f.report.items[0].pending = [];
  f.runs[1].result.pending = [];
  f.steps.find(s => s.name === 'item-q-b').result.value.pending = [];
  assert.equal((await compare(f)).status, '不一致');
});

test('跨截止时刻才写完报告，使用当次 T3 保存的收工文字辨认是否提前', async () => {
  const f = fixture();
  const r = f.steps.at(-1);
  r.started_at = new Date(Date.parse(until) - 1).toISOString();
  r.ended_at = new Date(Date.parse(until) + 1).toISOString();
  f.report.early = false;
  f.report.headline = summary.slice(summary.indexOf('按步骤算'));
  r.result = '夜班报告\n' + f.report.headline;
  assert.equal((await compare(f)).status, '一致');
  r.result = null;
  assert.equal((await compare(f)).status, '不一致');
});

test('指派班分步结果需要明确空数组，父子任一漏存都不能当作零件待定', async () => {
  for (const missing of ['none', 'parent', 'child', 'both']) {
    const f = fixture();
    const parent = f.steps.find(s => s.name === 'item-q-b').result.value;
    const child = f.runs[1].result;
    f.report.items[0].pending = parent.pending = child.pending = [];
    delete f.runs[2].result.pending; // 单步开发没有待定项时允许省略
    if (['parent', 'both'].includes(missing)) delete parent.pending;
    if (['child', 'both'].includes(missing)) delete child.pending;
    const result = await compare(f);
    assert.equal(result.checks.some(c => c.status === '不一致' && /pending/.test(c.target)), missing !== 'none', missing);
  }
});

test('到点没做完的清单照 T3 停止原因核对：写对算一致，漏写、写错、多写都要发现（#158）', async () => {
  const reason = '放一边：实现失败（已到当班截止时间（antigravity、claude、codex））';
  const cutFixture = () => {
    const f = fixture();
    const parentTask = f.steps.find(s => s.name === 'item-q-b').result.value;
    for (const t of [parentTask, f.runs[1].result, f.report.items[0]]) Object.assign(t.steps[2], { status: 'parked', reason });
    f.runs.push({ runId: 'fourth', workflow: 'paios-dev', parentRunId: 'task', parentWait: 'step-4', status: 'stopped', detail: reason });
    f.taskSteps = [{ name: 'pr-4', status: 'completed', result: { prUrl: '', pending: [] }, started_at: at, ended_at: at }];
    f.steps.find(s => s.name === 'apick-1').result.item.task = '精修设置页\n第二行不进标题';
    f.steps.find(s => s.name === 'item-q-a').result.reason = f.runs[3].detail = f.report.items[1].reason = reason;
    f.report.items[1].title = '精修设置页';
    f.steps.find(s => s.name === 'apick-2').result.why = '到点了';
    f.runs[0].input.until = at;
    f.report.early = false;
    f.report.stepCounts = { total: 4, done: 1, waiting: 1, parked: 2, skipped: 0, pending: 0 };
    f.report.headline = '按步骤算：共 4 步，合并 1，等你 1，放一边 2，跳过 0。到点没做完：第 4 步「装机」、「精修设置页」。';
    f.steps.at(-1).result = '夜班报告\n' + f.report.headline;
    return f;
  };
  const good = await compare(cutFixture());
  assert.deepEqual(good.checks.filter(c => c.status !== '一致'), []);
  for (const [from, to] of [['到点没做完：第 4 步「装机」、「精修设置页」。', ''], ['第 4 步', '第 3 步'], ['、「精修设置页」', ''], ['「精修设置页」。', '「精修设置页」、「别的」。']]) {
    const f = cutFixture();
    f.report.headline = f.report.headline.replace(from, to);
    assert.deepEqual((await compare(f)).checks.filter(c => c.status !== '一致').map(c => c.target), ['headline'], from);
  }
  const plain = fixture();
  plain.report.headline += '到点没做完：第 4 步「装机」。';
  assert.equal((await compare(plain)).status, '不一致');
});
