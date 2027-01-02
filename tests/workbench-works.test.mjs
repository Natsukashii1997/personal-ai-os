// 一件工程的过程和报告：从 T3 数据库（真实表结构、编的内容）读出来，到页面要的每个字段
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parsePr, createGithub } from '../workbench/github.mjs';
import { createWatch } from '../workbench/notify.mjs';
import { createWorkbenchApi, quotaLeft } from '../workbench/server.mjs';
import { readT3 } from '../workbench/t3-db.mjs';
import { activityLine, buildWork, reasonText, reportText, summarizeWork } from '../workbench/works.mjs';
import { mergedCheck } from '../scripts/paios-lib.mjs';
import { PR, at, devRun, makeT3Db, nightRuns } from './helpers/t3-db.mjs';

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paios-works-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const load = (t, spec) => { const file = makeT3Db(path.join(tmp(t), 't3.sqlite'), spec); return { file, works: () => readT3(file, db => db.works()), work: id => readT3(file, db => db.work(id)) }; };
const line = e => `${e.s}|${e.a}|${e.k}|${e.ti}`;

test('一次做完：每一步谁做、交给谁、退回几条、合并和主干检查，按时间排成过程', t => {
  const w = buildWork(load(t, { runs: [devRun()] }).work('dev-ok'));
  assert.deepEqual(w.events.map(line), [
    '0|sys|start|工程开始', '0|claude|ev|开始实现', '0|claude|ev|实现做完', '0|sys|ms|开了 PR #7', '1|claude|ho|交给 Codex 审查', '1|codex|ev|审查退回 2 条', '1|codex|ho|退回给 Claude 修',
    '1|claude|ev|2 条都修完', '1|claude|ho|交给 Codex 审查', '1|codex|ms|审查通过', '2|sys|ev|PR #7 的检查通过', '2|sys|ms|已合并', '3|sys|ms|主干检查通过', '3|sys|end|收工',
  ]);
  assert.equal(w.events[5].r, '失败时进度条停在半路；连点会导出两份');
  assert.equal(w.events[2].d, 10 * 60_000);
  assert.deepEqual(w.steps.map(s => [s.n, s.state]), [['实现', 'done'], ['审查', 'done'], ['合并', 'done'], ['主干检查', 'done']]);
  assert.equal(w.mode, 'on');
  assert.equal(w.outcome, 'done');
  assert.equal(w.title, '给导出按钮加上进度');
});

test('报告：数字从记录里算，拿不到的不写；没有「原来 / 现在」就列做成了什么', t => {
  const tree = load(t, { runs: [devRun()] }).work('dev-ok');
  const bare = buildWork(tree).report;
  assert.deepEqual(bare.h, ['给导出按钮加上进度，', 'PR #7 ', '已经合并'], '标题第一行说得出是哪件事');
  assert.equal(bare.lead, '审查退回 2 条，Claude 都修完了，合并以后主干检查也过了。');
  assert.deepEqual(bare.gain, []);
  assert.deepEqual(bare.out, ['导出时按钮上显示进度'], '和导语不说同一句话');
  assert.ok(!bare.fig.some(f => f[2] === '代码改动'), '没查到 GitHub 的改动行数就不显示这个数');
  assert.deepEqual(bare.fig.map(f => f[2]), ['问题拦在合并前', '上手的执行方', '走完的步骤']);
  assert.equal(bare.handled.at(-1).q, 'Codex 退回的 2 条，已经修完');
  assert.deepEqual(bare.check.map(c => c.slice(0, 3)), [['PR', '#7 已合并', null], ['主干检查', '通过', null]], '没查到 GitHub 时右边是空的，不当成一致');

  const pr = { state: 'MERGED', title: '导出按钮加进度', additions: 30, deletions: 4, files: 3, checks: { pass: 2, total: 2, state: 'passing' }, main: 'passing' };
  const full = buildWork(tree, { prs: { [PR(7).toLowerCase()]: pr } });
  assert.deepEqual(full.report.fig[0].slice(0, 4), ['+30', '−4', '代码改动', '3 个文件，PR #7 已合并']);
  assert.ok(full.report.check.every(([, a, b]) => a === b));
  assert.deepEqual(full.art.diff, { files: 3, add: 30, del: 4 });
});

test('报告字段：执行方按固定字段交回的标题、原来 / 现在、数字，优先用', t => {
  const report = { headline: ['导出时，', '', '看得到进度了'], lead: '原来点了没反应。', gain: [{ what: '点导出以后', before: '没反应', after: '有进度' }], figs: [{ value: 2, unit: '条', label: '新补的测试', note: '失败和连点' }] };
  const r = buildWork(load(t, { runs: [devRun({ result: { ...devRun().result, report } })] }).work('dev-ok')).report;
  assert.deepEqual(r.h, report.headline);
  assert.equal(r.lead, '原来点了没反应。');
  assert.deepEqual(r.gain, [['点导出以后', '没反应', '有进度']]);
  assert.deepEqual(r.fig[0].slice(0, 4), [2, '条', '新补的测试', '失败和连点']);
  assert.equal(r.fig.length, 3);
});

test('独立核对：工作流说合并了、GitHub 说没合并，如实对不上', t => {
  const tree = load(t, { runs: [devRun()] }).work('dev-ok');
  const c = buildWork(tree, { prs: { [PR(7).toLowerCase()]: { state: 'OPEN', main: null } } }).report.check;
  assert.deepEqual(c[0], ['PR', '#7 已合并', '#7 没合并']);
  const still = buildWork(tree, { prs: { [PR(7).toLowerCase()]: { state: 'MERGED', main: 'pending' } } }).report.check;
  assert.deepEqual(still[1], ['主干检查', '通过', null], '主干检查还在跑，不算对不上');
});

test('少走一步：没有审查就合并了，过程和报告都标出来', t => {
  const run = devRun();
  run.steps = run.steps.filter(([n]) => !/^(review|fix)/.test(n));
  const w = buildWork(load(t, { runs: [run] }).work('dev-ok'));
  assert.deepEqual(w.gaps, ['审查']);
  assert.equal(w.steps[1].state, 'gap');
  assert.deepEqual(w.report.gaps, ['审查']);
});

test('夜班的分步推进：每一步连同它的子运行排成一条线，换家、跳过、放一边都看得出来', t => {
  const { works, work } = load(t, { runs: nightRuns() });
  assert.deepEqual(works().map(x => x.run.runId), ['job'], '分步推进派出的子运行不算单独的工程');
  const w = buildWork(work('job'));
  assert.equal(w.nightDate, '2026-12-08');
  assert.equal(w.queueId, 'item1');
  assert.equal(w.mode, 'host');
  assert.deepEqual(w.steps.map(s => [s.n, s.state]), [['拆解', 'done'], ['改甲页', 'done'], ['改乙页', 'stop'], ['改丙页', 'skip']]);
  const second = w.events.filter(e => e.s === 2).map(line);
  assert.deepEqual(second, ['2|antigravity|ev|开始实现', '2|antigravity|err|Antigravity 没做完', '2|claude|err|Claude 没做完', '2|sys|err|这一步放一边', '2|sys|ms|收工']);
  const err = w.events.find(e => e.ti === 'Antigravity 没做完');
  assert.deepEqual([err.r, err.nx], ['做到一半中断了', '换 Claude 接着做']);
  assert.ok(w.events.some(e => e.k === 'dg' && e.full === '图标沿用现有的'));

  const r = w.report;
  assert.deepEqual(r.h, ['三个页面都改一遍，', '4 步走完 2 步，', '其余没做成'], '步数和过程页一样，拆解也算一步');
  assert.equal(r.lead, '1 步没做成，1 步没轮到。先停的是第 3 步，实现 3 小时没做完，停下了。');
  assert.match(r.full, /「改乙页」：实现失败：3 小时没做完，停下了/, '原文留着，悬停看得到');
  assert.deepEqual(r.pending.map(p => [p.q, p.why, p.cost, p.act]), [['甲页的标题要不要换成短的', '长标题会折行。', '推荐：换。', 'change']]);
  const tuned = r.handled.filter(h => h.q.startsWith('直接改了'));
  assert.deepEqual(tuned.map(h => h.q), ['直接改了：甲页圆角 28 改 24'], '没合并的那一步改的东西还在 PR 上，不算已经改了');
  assert.deepEqual(r.aside.map(a => a.q), ['改乙页', '改丙页']);
  assert.deepEqual(r.aside.map(a => a.r), ['第 3 步，实现 3 小时没做完，停下了', '第 4 步，前面的第 3 步没做成，没轮到它']);
  assert.deepEqual(r.miss, ['改乙页', '改丙页']);
  const spent = r.spans.filter(s => s.a === 'claude').reduce((n, s) => n + Date.parse(s.to) - Date.parse(s.from), 0);
  assert.equal(spent / 60_000, 10 + 7 + 180, '跨过零点的时长用完整时间戳算');
});

test('在跑：步骤照工作流同一套规则推出来，正在做什么、跑到哪一步看得到', t => {
  const runs = nightRuns().filter(r => r.id !== 'job-2');
  const job = runs.find(r => r.id === 'job');
  Object.assign(job, { to: undefined, status: 'running', result: null, steps: job.steps.filter(([n]) => n !== 'step-2').concat([['step-2', 'wait', at('0:41')]]) });
  runs.push({ id: 'job-2', workflow: 'paios-dev', key: 'dev/job-s2/', input: { id: 'job-s2' }, parent: 'job', status: 'running', from: at('0:41'), steps: [['impl-0', 'agent', at('0:41'), null, null, { who: 'codex' }]] });
  const w = buildWork(load(t, { runs }).work('job'));
  assert.equal(w.report, null);
  assert.deepEqual(w.steps.map(s => s.state), ['done', 'done', 'run', 'pend']);
  assert.deepEqual([w.now.a, w.now.t, w.now.threadId], ['codex', '在实现', 'th-job-2-impl-0']);
});

test('等你定：工作流停下提问时，过程停在这一条，推荐和选项以 T3 的提问为准；答完以后写明选了什么', t => {
  const ask = { prUrl: '', summary: '先做了不依赖它的', blocked: '', question: '用弹窗还是侧栏？', recommendation: '侧栏' };
  const steps = [['impl-0', 'agent', at('0:00'), at('0:10'), ask, { who: 'claude' }], ['ask-impl-0', 'ask', at('0:10')]];
  const open = devRun({ status: 'running', to: undefined, result: null, prs: [], steps });
  const q = { runId: 'dev-ok', wait: 'ask-impl-0', title: '用弹窗还是侧栏？', choices: [{ label: '按推荐', value: '按推荐' }], data: { recommendation: '侧栏' } };
  const tree = load(t, { runs: [open] }).work('dev-ok');
  const w = buildWork(tree, { questions: [q] }), e = w.events.at(-1);
  assert.deepEqual([e.k, e.st, e.q, e.rec, e.wait], ['cp', 'wait', '用弹窗还是侧栏？', '侧栏', 'ask-impl-0']);
  assert.equal(w.outcome, 'wait');
  assert.equal(buildWork(tree).events.at(-1).choices, undefined, 'T3 没在等这一条时不给选项，页面不摆按钮');
  assert.equal(summarizeWork(tree, { waiting: new Set(['dev-ok']) }).outcome, 'wait');

  steps[1] = ['ask-impl-0', 'ask', at('0:10'), at('0:13'), { choice: '换个做法', reason: '用整页' }];
  const done = buildWork(load(t, { runs: [devRun({ status: 'running', to: undefined, result: null, prs: [], steps })] }).work('dev-ok')).events.at(-1);
  assert.deepEqual([done.st, done.ti, done.ans], ['done', '用弹窗还是侧栏？', '换个做法：用整页']);
});

test('拆解后确认：在场时过程停在这一条，列出拆成哪几步；托管时自动通过，记成代定', t => {
  const runs = nightRuns(), job = runs.find(r => r.id === 'job');
  Object.assign(job, { version: 3, parent: null, status: 'running', to: undefined, result: null, steps: [job.steps[0], ['ask-plan-ok-0', 'ask', at('0:05')]], input: { ...job.input, night: undefined, autoloop: false } });
  const w = buildWork(load(t, { runs: [job] }).work('job')), e = w.events.at(-1);
  assert.deepEqual([e.k, e.st, e.q, e.facts], ['cp', 'wait', '按这个拆法往下做吗？', ['改甲页', '改乙页', '改丙页']]);
  assert.equal(w.steps[0].state, 'done');

  const night = nightRuns();
  night.find(r => r.id === 'job').version = 3;
  const hosted = buildWork(load(t, { runs: night }).work('job'));
  assert.ok(hosted.events.some(x => x.k === 'dg' && x.ti === '按这个拆法往下做，3 步'));
  assert.ok(hosted.report.handled.some(h => h.q === '代你定了：按这个拆法往下做，3 步'));
});

test('停止原因翻成人话；正在跑的命令只留看得懂的那一行；文字版报告能直接发', t => {
  assert.equal(reasonText('放一边：返修 2 次仍未通过审查，PR 保留 https://github.com/a/b/pull/52。最后一轮意见：x'), '返修 2 次仍未通过审查，PR #52 还留着。最后一轮意见：x');
  assert.deepEqual(activityLine({ type: 'command_execution', status: 'running', input: '/bin/zsh -lc \'A="x"\ncd /tmp\nnode --test tests/*.mjs\'' }), { text: '跑全部测试', raw: 'A="x"\ncd /tmp\nnode --test tests/*.mjs', cls: 'now' });
  assert.equal(activityLine({ type: 'file_change', status: 'completed', fileName: '/a/b/c.ts' }).text, '改 c.ts');
  const text = reportText(buildWork(load(t, { runs: nightRuns() }).work('job')));
  assert.match(text, /^没做成｜三个页面都改一遍\n4 步走完 2 步，其余没做成/);
  assert.match(text, /等你定 1 件：\n1\. 甲页的标题要不要换成短的/);
});

test('GitHub：一次问完一批；合并完、主干有结果的不再问；查不到给空、过一会再问', async () => {
  const node = { state: 'MERGED', title: 'x', additions: 1, deletions: 0, changedFiles: 1, mergeCommit: { statusCheckRollup: { state: 'SUCCESS' } }, commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS', contexts: { nodes: [{ conclusion: 'SUCCESS' }, { state: 'SUCCESS' }] } } } }] } };
  assert.deepEqual(parsePr(node).checks, { pass: 2, total: 2, state: 'passing' });
  let calls = 0, clock = 0, up = false;
  const g = createGithub({ now: () => clock, gh: async () => { calls += 1; if (!up) throw new Error('断网'); return JSON.stringify({ data: { p0: { pullRequest: node } } }); } });
  assert.deepEqual(await g.prs([PR(7)]), {});
  await g.prs([PR(7)]);
  assert.equal(calls, 1, '刚失败过，一分钟内不重复问');
  clock += 61_000;
  up = true;
  assert.equal((await g.prs([PR(7)]))[PR(7).toLowerCase()].main, 'passing');
  clock += 999_000;
  await g.prs([PR(7)]);
  assert.equal(calls, 2);
});

/* ───── 服务端 ───── */

function makeApi(t, { runs, store = {}, questions = [], online = true, now = at('6:00'), runT3, ...over }) {
  const dir = tmp(t), sent = [], started = [];
  let seq = 0;
  const live = new Map(Object.entries(store));
  const api = createWorkbenchApi({
    homeDir: dir, dataDir: path.join(dir, 'data'), personalAiOsPath: '/repo/paios', projectsPath: path.join(dir, 'projects.json'),
    t3DbPath: makeT3Db(path.join(dir, 't3.sqlite'), { runs, store }), now: () => new Date(now), randomHex: () => String(++seq).padStart(6, '0'),
    github: { prs: async urls => Object.fromEntries(urls.map(u => [u.toLowerCase(), { state: 'MERGED', main: null }])), issues: async () => [{ number: 3, title: '待办三', url: 'https://github.com/someone/demo/issues/3', repo: 'someone/demo' }] },
    sendFeishu: async text => { sent.push(text); },
    runT3: runT3 ?? (async args => {
      if (!online) throw Object.assign(new Error('No running T3 Code server uses /x'), { code: 'T3_EXEC_FAILED' });
      if (args[1] === 'questions') return { stdout: JSON.stringify(questions) };
      if (args[1] === 'list') return { stdout: JSON.stringify(runs.map(r => ({ runId: r.id, workflow: r.workflow, title: r.title ?? r.id, status: r.status ?? 'completed', endedAt: r.to ?? null }))) };
      if (args[1] === 'start') { started.push({ workflow: args[2], input: JSON.parse(args[4]) }); return { stdout: JSON.stringify({ run: { runId: 'new-run' } }) }; }
      if (args[2] === 'set') { live.set(args[3], JSON.parse(args[4])); return { stdout: '' }; }
      if (args[2] === 'list') return { stdout: JSON.stringify([...live].filter(([k]) => args[3] === '--json' || k.startsWith(args[3])).map(([key, value]) => ({ key, value }))) };
      return { stdout: '[]' };
    }),
    ...over,
  });
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify({ projects: [{ id: 'demo', name: 'Demo 演示', path: '/repo/demo', github: 'someone/demo' }] }));
  return { api, dir, sent, started, live };
}

test('整体状态：T3 关着也给得出历史和待处理，只是标成不在线', async t => {
  const { api } = makeApi(t, { runs: nightRuns(), online: false });
  const s = await api.getState();
  assert.equal(s.t3.online, false);
  assert.deepEqual(s.works.map(w => [w.id, w.outcome, w.at]), [['job', 'parked', null]]);
  assert.deepEqual(s.waits.map(w => [w.kind, w.q, w.act]), [['report', '甲页的标题要不要换成短的', 'change']]);
  const { work } = await api.getWork('job');
  assert.equal(work.report.pending.length, 1);
  assert.equal(work.online, false, '页面靠它分清是答复已送到，还是 T3 没开');
});

test('报告里回「改」：派一件小活，记成已回，待处理同步少一件；回「不改」只记不派；签收后不再占待处理', async t => {
  const { api, started, dir } = makeApi(t, { runs: nightRuns() });
  const [item] = (await api.getState()).waits;
  const { work } = await api.act('job', { kind: 'answer', id: item.pendId, choice: 'yes' });
  assert.equal(started.length, 1);
  assert.equal(started[0].workflow, 'paios-dev');
  assert.equal(started[0].input.project, '/repo/demo');
  assert.match(started[0].input.task, /甲页的标题要不要换成短的[\s\S]*只改这一处/);
  assert.deepEqual([work.marks.answers[item.pendId].choice, work.marks.answers[item.pendId].runId], ['yes', 'new-run']);
  assert.equal((await api.getState()).waits.length, 0);
  assert.ok(fs.existsSync(path.join(dir, 'data/workbench/marks.json')));

  const b = makeApi(t, { runs: nightRuns() });
  await b.api.act('job', { kind: 'answer', id: item.pendId, choice: 'no' });
  assert.equal(b.started.length, 0);
  const c = makeApi(t, { runs: nightRuns() });
  await c.api.act('job', { kind: 'sign', status: 'pass' });
  const s = await c.api.getState();
  assert.equal(s.waits.length, 0);
  assert.equal(s.works[0].sign, 'pass');
});

test('报告里的操作：没派成就不记已回；没有的事、没收工的工程都拒绝', async t => {
  const { api } = makeApi(t, { runs: nightRuns(), online: false });
  const id = (await api.getState()).waits[0].pendId;
  await assert.rejects(api.act('job', { kind: 'answer', id, choice: 'yes' }), /No running T3/);
  assert.equal((await api.getState()).waits.length, 1, '没派出去，还在待处理里');
  await assert.rejects(api.act('job', { kind: 'answer', id: 'nope', choice: 'no' }), { code: 'ITEM_GONE' });
  const live = makeApi(t, { runs: [devRun({ to: undefined, status: 'running', result: null })] });
  await assert.rejects(live.api.act('dev-ok', { kind: 'sign', status: 'pass' }), { code: 'NOT_FINISHED' });
  await assert.rejects(live.api.getWork('没有这件'), { code: 'INVALID_RUN_ID' });
});

// 报告和过程里凡是说「已经合并」的地方，凑成一段来查
const claims = w => [w.report.h.join(''), w.report.lead, w.report.live, ...w.report.out, ...w.report.fig.flat(), ...w.events.map(e => `${e.ti} ${e.r ?? ''}`)].join('｜');
const noMerge = steps => steps.filter(([n]) => !/^(merge|main-check)/.test(n));

test('跑完不等于合并：按要求只审不合的，写审查通过、没有合并，不写做完', t => {
  const run = devRun();
  run.input = { ...run.input, merge: false };
  run.result = { ...run.result, merged: '按要求不合并（PR 状态 OPEN，head abc）', report: { headline: ['导出的时候，', '你', '看得到进度了'], lead: '现在有进度了。', gain: [] } };
  run.steps = noMerge(run.steps);
  const tree = load(t, { runs: [run] }).work('dev-ok'), w = buildWork(tree, { prs: { [PR(7).toLowerCase()]: { state: 'OPEN', main: null } } });
  assert.equal(w.outcome, 'review');
  assert.equal(w.report.ok, false);
  assert.equal(w.report.h.join(''), '审查通过了，PR #7 按要求没有合并');
  assert.equal(w.report.live, '还没合并');
  assert.deepEqual(w.steps.map(s => s.state), ['done', 'done', 'skip', 'skip']);
  assert.deepEqual([w.report.n, w.report.miss], [2, ['合并', '主干检查']]);
  assert.doesNotMatch(claims(w), /已合并|已经合/);
  assert.ok(!w.events.some(e => e.k === 'end' || e.k === 'err'));
});

test('跑完不等于合并：结果没交回、回读不是已合并、合并命令没成功，都写没法确认，不写做完也不写合并', t => {
  const full = devRun(), set = (name, result) => full.steps.map(x => (x[0] === name ? [...x.slice(0, 4), result, x[5]] : x));
  const cases = {
    '没有结果、没有合并步骤': { result: null, steps: noMerge(full.steps) },
    '没有结果，合并命令跑过但没有回读': { result: null, steps: full.steps.filter(([n]) => !/^(merged-verify|main-check)/.test(n)) },
    '结果里没写合没合并': { result: { prUrl: PR(7), verdict: '通过' }, steps: noMerge(full.steps) },
    '结果写已合并，回读说没有': { steps: set('merged-verify-final', { ok: true, state: 'OPEN' }) },
    '回读写着 MERGED，但 PR 身份没核对上': { steps: set('merged-verify-final', { ok: false, why: '来源分支不对', state: 'MERGED' }) },
    '回读没拿到结果': { steps: set('merged-verify-final', null) },
  };
  for (const [name, over] of Object.entries(cases)) {
    const w = buildWork(load(t, { runs: [devRun(over)] }).work('dev-ok'));
    assert.equal(w.outcome, 'unknown', name);
    assert.equal(w.report.h.join(''), '跑完了，合没合并没有记录', name);
    assert.equal(w.report.live, '合没合并没有记录', name);
    assert.deepEqual(w.steps.slice(2).map(s => s.state), ['pend', 'pend'], name);
    assert.doesNotMatch(claims(w), /已合并|已经合/, name);
  }
  // GitHub 查得到就把查到的告诉他
  const found = buildWork(load(t, { runs: [devRun({ result: null, steps: noMerge(full.steps) })] }).work('dev-ok'), { prs: { [PR(7).toLowerCase()]: { state: 'MERGED', main: null } } });
  assert.match(found.report.lead, /GitHub 上 PR #7 已经合并/);
  assert.deepEqual(found.report.check[0], ['PR', '#7 没有记录', '#7 已合并']);
});

test('合进去的不是审过的版本：照实写，不当成正常合并；主干检查变红的那种是真的合并了', t => {
  const full = devRun(), steps = full.steps.filter(([n]) => !/^main-check/.test(n));
  const detail = `等常浩：${mergedCheck('aaaaaaa1', 'bbbbbbb2')}，需要人看。PR ${PR(7)}`;
  const prs = { [PR(7).toLowerCase()]: { state: 'MERGED', main: null, files: 1, additions: 2, deletions: 1 } };
  const w = buildWork(load(t, { runs: [devRun({ status: 'stopped', result: null, detail, steps })] }).work('dev-ok'), { prs });
  assert.equal(w.outcome, 'owner');
  assert.ok(!w.events.some(e => e.ti === '已合并'));
  assert.deepEqual(w.events.filter(e => e.k === 'err').map(e => e.ti), ['合进去的不是审过的版本']);
  assert.match(w.report.h.join('') + w.report.live, /不是审过的版本.*不是审过的版本/);
  assert.deepEqual([w.report.miss, w.report.check[0]], [['主干检查'], ['PR', '#7 已合并', '#7 已合并']]);
});

test('没合并就没有成果：只审不合、没交回结果的，不列执行方写的「做成了什么」，数字说明和飞书文字也不打架', t => {
  const full = devRun(), report = { headline: ['a', 'b', 'c'], lead: 'x', gain: [{ what: '导出', before: '三次', after: '一次' }], figs: [] };
  const prs = { [PR(7).toLowerCase()]: { state: 'MERGED', main: null, files: 1, additions: 2, deletions: 1 } };
  const of = merged => buildWork(load(t, { runs: [devRun({ result: { prUrl: PR(7), merged, report }, steps: noMerge(full.steps) })] }).work('dev-ok'), { prs });
  for (const w of [of('按要求不合并（审查通过）'), of('')]) assert.deepEqual(w.report.gain, [], w.outcome);
  assert.match(reportText(of('')), /GitHub 上已经合并/);
  assert.doesNotMatch(reportText(of('')), /没有合并/);
  assert.equal(buildWork(load(t, { runs: [devRun({ result: { ...full.result, report } })] }).work('dev-ok')).report.gain.length, 1);
});

test('合并的依据：旧版本没有回读，看运行交回的「已合并」；停在合并以后的看合并命令的成功；命令被拒的不算', t => {
  const full = devRun(), old = full.steps.filter(([n]) => !/^merged-verify/.test(n));
  const legacy = buildWork(load(t, { runs: [devRun({ steps: old })] }).work('dev-ok'));
  assert.equal(legacy.art.prs[0].merged, true, '旧版记录仍能证明已合并');
  assert.equal(legacy.outcome, 'unverified', '缺少合入版本回读，不能确认受审版本已交付');
  assert.match(legacy.report.lead, /版本记录不全/);
  const red = { status: 'stopped', result: null, detail: '放一边：合并后主干检查变红' };
  const after = buildWork(load(t, { runs: [devRun({ ...red, steps: old })] }).work('dev-ok'));
  assert.deepEqual([after.outcome, after.report.live], ['parked', '已合并']);
  const refused = old.map(x => (x[0] === 'merge-executor' ? [...x.slice(0, 4), { code: 3, out: '属于例外' }] : x)).filter(([n]) => !/^main/.test(n));
  assert.equal(buildWork(load(t, { runs: [devRun({ ...red, steps: refused })] }).work('dev-ok'), { prs: { [PR(7).toLowerCase()]: { state: 'OPEN', main: null } } }).report.live, '还没合并');
});

test('分步推进：子运行的记录丢了，用父运行记下的 PR 和合没合并；没做完时不拿一步的标题当整件的', t => {
  const runs = nightRuns(), kept = runs.filter(r => r.id !== 'job-1');
  const w = buildWork(load(t, { runs: kept }).work('job'), { prs: { [PR(1).toLowerCase()]: { state: 'MERGED', main: null } } });
  assert.equal(w.report.live, '已合并');
  assert.deepEqual(w.report.check, [['PR', '#1 已合并', '#1 已合并']]);
  assert.deepEqual(w.art.prs.map(p => p.num), ['1']);

  runs.find(r => r.id === 'job-1').result.report = { headline: ['甲页的', '标题', '不折行了'], lead: '以后不折行。', gain: [] };
  const one = buildWork(load(t, { runs }).work('job'));
  assert.equal(one.report.h.join(''), '三个页面都改一遍，4 步走完 2 步，其余没做成');
  assert.doesNotMatch(one.report.lead, /以后不折行/);

  const bare = runs.find(r => r.id === 'job');
  bare.result = null;
  assert.equal(buildWork(load(t, { runs }).work('job')).outcome, 'unknown', '父运行没交回结果也不算做完');
});

test('重拆的不合格：过程里写没有采用，不当成新的拆法；合格的照常写拆解完成', t => {
  const make = again => {
    const job = nightRuns().find(r => r.id === 'job');
    Object.assign(job, { version: 3, parent: null, input: { ...job.input, night: undefined, autoloop: false }, steps: [job.steps[0], ['ask-plan-ok-0', 'ask', at('0:05'), at('0:06'), { choice: '再拆一次', reason: '太粗' }], ['plan-r0', 'agent', at('0:06'), at('0:09'), again, { who: 'claude' }]] });
    return buildWork(load(t, { runs: [job] }).work('job')).events.filter(e => e.t === at('0:09')).map(e => [e.k, e.ti]);
  };
  const good = nightRuns().find(r => r.id === 'job').steps[0][4];
  assert.deepEqual(make(good), [['ms', '拆解完成']]);
  assert.deepEqual(make({ steps: [], questions: [] }), [['err', '重拆的没有采用']]);
  assert.deepEqual(make({ ...good, questions: [{ q: '先定哪个方向？', recommendation: '甲', blocksAll: true, steps: [] }] }), [['err', '重拆的没有采用']]);
});

test('PR 地址只认 GitHub 的 PR 链接：别的协议、别的网站、夹带东西的都不成链接，报告照样打得开', t => {
  const bad = ['javascript:alert(1)//github.com/a/b/pull/1', 'JavaScript:alert(1)', 'data:text/html,x', 'http://github.com/a/b/pull/1', 'https://github.com.evil.com/a/b/pull/1', 'https://evil.com/https://github.com/a/b/pull/1', 'https://github.com/a/b/issues/1', 'https://github.com/a/"onmouseover=x/pull/1'];
  for (const url of bad) {
    const run = devRun({ prs: [{ url, title: '坏的', at: at('0:10') }] });
    run.result = { ...run.result, prUrl: url };
    run.steps = run.steps.map(([n, k, a, b, r, x]) => [n, k, a, b, r?.prUrl ? { ...r, prUrl: url } : r, x]);
    const w = buildWork(load(t, { runs: [run] }).work('dev-ok'));
    assert.deepEqual([w.events.filter(e => e.url).length, w.art.prs.length, w.report.cmd], [0, 0, ''], url);
  }
  // 填坏了一处、别处还有对的：用对的；后面带的东西去掉
  const mixed = devRun();
  mixed.result = { ...mixed.result, prUrl: 'javascript:alert(1)' };
  mixed.prs = [{ url: `${PR(7)}/files?x=1#y`, title: '好的', at: at('0:10') }];
  assert.deepEqual(buildWork(load(t, { runs: [mixed] }).work('dev-ok')).art.prs.map(p => p.url), [PR(7)]);
});

const githubSaying = state => ({ prs: async urls => (state ? Object.fromEntries(urls.map(u => [u.toLowerCase(), { state, main: null, head: 'paios/20261208-a' }])) : Promise.reject(new Error('断网'))), issues: async () => [] });
test('牵着 PR 的待处理：合了的不问，关掉的报告里留着、右上角不催，重新打开又催；查不到的照样列', async t => {
  const change = devRun({ result: null, status: 'stopped', detail: '等常浩：要你定版式' });
  const kinds = { resume: [change], change: nightRuns() };
  for (const [act, runs] of Object.entries(kinds)) {
    let state = 'OPEN';
    const { api } = makeApi(t, { runs, github: { issues: async () => [], prs: async urls => Object.fromEntries(urls.map(u => [u.toLowerCase(), { state, main: null }])) } });
    const id = runs.find(r => r.id === 'job')?.id ?? 'dev-ok';
    // 后台每次刷新都会再问一遍，问回来的下一次生效
    const badge = async () => { await api.getState(); return (await api.getState()).waits.filter(w => w.act === act).length; };
    const inReport = async () => (await api.getWork(id)).work.report.pending.filter(p => p.act === act && !p.gone).length;
    assert.deepEqual([await badge(), await inReport()], [1, 1], `${act}：开着`);
    state = 'CLOSED';
    assert.deepEqual([await badge(), await inReport()], [0, 1], `${act}：关掉`);
    state = 'OPEN';
    assert.deepEqual([await badge(), await inReport()], [1, 1], `${act}：重新打开`);
    state = 'MERGED';
    assert.deepEqual([await badge(), await inReport()], act === 'resume' ? [0, 0] : [1, 1], `${act}：合了。要改的那一处合进去以后照样要改`);
    const down = makeApi(t, { runs, github: githubSaying(null) }).api;
    assert.equal((await down.getState()).waits.filter(w => w.act === act).length, 1, `${act}：查不到`);
  }
});

test('服务刚起来：第一次就等 PR 的状态问回来；等不到先不列，右上角的数字不会先多后少', async t => {
  const runs = [devRun({ status: 'stopped', result: null, detail: '等常浩：要你定版式' })];
  assert.equal((await makeApi(t, { runs, github: githubSaying('MERGED') }).api.getState()).waits.length, 0);
  assert.equal((await makeApi(t, { runs, github: githubSaying('OPEN') }).api.getState()).waits.length, 1);
  let back;
  const slow = makeApi(t, { runs, pullWaitMs: 5, github: { issues: async () => [], prs: () => new Promise(r => { back = () => r({ [PR(7).toLowerCase()]: { state: 'OPEN', main: null } }); }) } }).api;
  assert.equal((await slow.getState()).waits.length, 0, '还没问回来');
  back();
  await new Promise(r => setTimeout(r, 5));
  assert.equal((await slow.getState()).waits.length, 1);
});

test('停下等你的，接着做的新活真的派出去了，原来那一件才记成已回', async t => {
  const stopped = devRun({ status: 'stopped', result: null, detail: '等常浩：要你定版式' });
  const { api, started } = makeApi(t, { runs: [stopped], github: githubSaying('OPEN') });
  await api.getState();
  const [w] = (await api.getState()).waits;
  assert.equal(w.act, 'resume');
  await api.act('dev-ok', { kind: 'answer', id: w.pendId, choice: 'yes' });
  assert.match(started[0].input.task, /接着做[\s\S]*要你定版式[\s\S]*原来的任务/);
  assert.equal((await api.getState()).waits.length, 0);
});

test('排入今晚托管：入队，再按选的时段开；已经开着的只排队不改时段；这一班开过了就留在队列里说明原因', async t => {
  const now = '2026-12-08T13:00:00+08:00';
  const { api, live } = makeApi(t, { runs: [], now });
  const a = await api.hostTask({ task: '甲', project: '/repo/demo', from: '2026-12-08T23:00:00+08:00', until: '2026-12-09T07:00:00+08:00' });
  assert.deepEqual([a.position, a.armed], [1, true]);
  assert.deepEqual(live.get('paios/autoloop'), { on: true, until: '2026-12-09T07:00:00+08:00', by: 'workbench', mode: 'assigned', from: '2026-12-08T23:00:00+08:00' });
  const b = await api.hostTask({ task: '乙', project: '/repo/demo', workflow: 'task', from: '2026-12-08T20:00:00+08:00' });
  assert.deepEqual([b.position, b.armed], [2, true]);
  assert.equal(live.get('paios/autoloop').from, '2026-12-08T23:00:00+08:00', '第二件不改第一件定下的时段');

  const done = makeApi(t, { runs: [{ id: 'n', workflow: 'paios-night', title: '夜班 2026-12-08（到 2026-12-09 07:00）', from: at('0:00'), to: at('1:00') }], now: at('2:00') });
  const c = await done.api.hostTask({ task: '丙', project: '/repo/demo', until: '2026-12-09T07:00:00+08:00' });
  assert.equal(c.armed, false);
  assert.match(c.message, /已经开过夜班/);
  assert.equal([...done.live.keys()].filter(k => k.startsWith('paios/queue/')).length, 1);
  await assert.rejects(api.startAssigned({ from: '2026-12-09T08:00:00+08:00', until: '2026-12-09T07:00:00+08:00' }), { code: 'FROM_AFTER_UNTIL' });
});

test('关掉托管：运行列表读不到也关得掉，原来的时段和别的配置都留着', async t => {
  const { api, live } = makeApi(t, { runs: [], store: { 'paios/autoloop': { on: true, until: '2026-12-09T07:00:00+08:00', mode: 'assigned', maxItems: 3 } } });
  await api.closeHosting();
  assert.deepEqual(live.get('paios/autoloop'), { on: false, until: '2026-12-09T07:00:00+08:00', mode: 'assigned', maxItems: 3, by: 'workbench' });
});

test('任务推荐只取现成的记录：待办、CURRENT.md 的唯一下一步、报告里放一边的；要他本人做的下一步不推荐', async t => {
  const { api, dir } = makeApi(t, { runs: nightRuns() });
  const write = (id, text) => { fs.mkdirSync(path.join(dir, id), { recursive: true }); fs.writeFileSync(path.join(dir, id, 'CURRENT.md'), text); return { id, name: id, path: path.join(dir, id) }; };
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify({ projects: [{ id: 'demo', name: 'Demo', path: '/repo/demo', github: 'someone/demo' }, write('a', '**唯一下一步**：补导出的测试。然后再说'), write('b', '唯一下一步：常浩过一遍原型')] }));
  const got = await api.getIdeas();
  assert.deepEqual(got.todo.map(x => [x.t, x.ref]), [['待办三', '#3']]);
  assert.deepEqual(got.next.map(x => x.t), ['补导出的测试']);
  assert.deepEqual(got.park.map(x => x.t), ['改乙页', '改丙页']);
});

test('附件：存进本机数据目录，文件名去掉路径和怪字符，空文件不收', async t => {
  const { api, dir } = makeApi(t, { runs: [] });
  const got = await api.saveFile('../../x/截图 1?.png', Buffer.from('abc'));
  assert.ok(got.path.startsWith(path.join(dir, 'data/attachments/')));
  assert.equal(got.name, '截图 1_.png');
  assert.equal(fs.readFileSync(got.path, 'utf8'), 'abc');
  await assert.rejects(api.saveFile('a.png', Buffer.alloc(0)), { code: 'EMPTY_FILE' });
});

test('通知：T3 停了说一次、恢复前不重复；新问题和白天做完的各发一次，重启也不重发；以前的旧报告不补发', async t => {
  const file = path.join(tmp(t), 'watch.json'), sent = [];
  const world = { online: true, questions: [], finished: [] };
  const make = () => createWatch({ look: async () => world, send: async text => { sent.push(text); }, file, log: () => {} });
  let tick = make();
  await tick();
  world.online = false;
  await tick();
  assert.equal(sent.length, 0, '一次连不上不算停');
  await tick();
  await tick();
  assert.equal(sent.length, 1);
  assert.match(sent[0], /T3 Code 停了/);
  Object.assign(world, { online: true, questions: [{ runId: 'r1', wait: 'ask-0', title: '用哪个？', rec: '甲', from: '活' }], finished: [{ id: 'w1', text: '已做完｜活' }] });
  await tick();
  tick = make();
  await tick();
  assert.deepEqual(sent.slice(1), ['等你定：用哪个？\n推荐：甲\n来自「活」。到工作台右上角「待处理」里回，12 小时没回这件活就先放一边。', '已做完｜活']);
});

test('通知要看的：只算工作台派的白天的活，夜班的报告由夜班自己发', async t => {
  const { api } = makeApi(t, { runs: [devRun(), ...nightRuns()], questions: [{ runId: '别处的', name: 'go', request: { title: '无关' } }] });
  const got = await api.look(at('0:01'));
  assert.deepEqual(got.finished.map(x => x.id), ['dev-ok']);
  assert.deepEqual(got.questions, []);
  assert.deepEqual((await api.look(at('9:00'))).finished, []);
});

// 会记得自己启动过什么的 T3：新启动的进运行列表，工作台才能按编号认出来
function liveT3(runs) {
  const list = runs.map(r => ({ runId: r.id, workflow: r.workflow, title: r.id, status: 'completed', endedAt: r.to })), started = [];
  return { started, runT3: async args => {
    if (args[1] === 'list') return { stdout: JSON.stringify(list) };
    if (args[1] === 'start') { const input = JSON.parse(args[4]), run = { runId: `new-${started.length + 1}`, workflow: args[2], title: `${input.id} x`, idempotencyKey: args[args.indexOf('--key') + 1], status: 'running', endedAt: null }; started.push(input); list.push(run); return { stdout: JSON.stringify({ run }) }; }
    return { stdout: '[]' };
  } };
}

test('报告里撤回和打回：当场派一件活，派出去了才记；派出去了没记上，再点一次认得出来，不派第二件', async t => {
  const t3 = liveT3(nightRuns());
  const { api, dir } = makeApi(t, { runs: nightRuns(), runT3: t3.runT3 });
  const item = (await api.getWork('job')).work.report.handled.find(h => h.id);
  // 记录文件的位置被一个目录占着：派出去了，记不上
  const marks = path.join(dir, 'data/workbench/marks.json.tmp');
  fs.mkdirSync(marks, { recursive: true });
  await assert.rejects(api.act('job', { kind: 'undo', id: item.id }));
  fs.rmdirSync(marks);
  assert.equal((await api.getWork('job')).work.marks.undo, undefined);
  const { work } = await api.act('job', { kind: 'undo', id: item.id });
  assert.ok(work.marks.undo[item.id]);
  assert.equal(t3.started.length, 1, '只真的启动了一次');
  assert.match(t3.started[0].task, /^撤回「[\s\S]*原来的任务/);
  await assert.rejects(api.act('job', { kind: 'undo', id: '没有' }), { code: 'ITEM_GONE' });

  const back = await api.act('job', { kind: 'sign', status: 'reject' });
  assert.equal(back.work.marks.sign.status, 'reject');
  assert.match(t3.started[1].task, /^返修「[\s\S]*原来的任务/);
  const off = makeApi(t, { runs: nightRuns(), online: false });
  await assert.rejects(off.api.act('job', { kind: 'sign', status: 'reject' }));
  assert.equal((await off.api.getWork('job')).work.marks.sign, undefined, '没派出去就不记成已打回');
});

test('两件工程里写得一样的一条、同一份报告里写得一样的两条，各回各的', async t => {
  const hold = { kind: 'hold', what: '标题要不要换短', why: '太长', recommend: '换' };
  const run = id => { const r = devRun({ id }); r.result = { ...r.result, pending: [hold, hold] }; return r; };
  const t3 = liveT3([]);
  const { api } = makeApi(t, { runs: [run('one'), run('two')], runT3: t3.runT3 });
  const ids = (await api.getWork('one')).work.report.pending.map(p => p.id);
  assert.equal(new Set(ids).size, 2);
  const { work } = await api.act('one', { kind: 'answer', id: ids[0], choice: 'yes' });
  assert.deepEqual(Object.keys(work.marks.answers), [ids[0]]);
  await api.act('two', { kind: 'answer', id: ids[0], choice: 'yes' });
  assert.equal(new Set(t3.started.map(x => x.id)).size, 2, '另一件工程的也真的派了');
});

test('分步推进接着做某一步：带上这一步的目标、验收和前面做完的，写明只做这一步；原任务太长时写明没带全', async t => {
  const runs = nightRuns(), job = runs.find(r => r.id === 'job');
  job.input = { ...job.input, task: `三个页面都改一遍${'长'.repeat(16_000)}` };
  job.result = { ...job.result, steps: job.result.steps.map(s => (s.n === 2 ? { ...s, status: 'waiting', reason: '等常浩：要你定版式' } : s)) };
  // 停下等他定的那一步，实现方交回过结果：没开 PR，写明为什么停
  runs.find(r => r.id === 'job-2').steps = [['impl-0', 'agent', at('0:41'), at('2:00'), { prUrl: '', summary: '先看了版式', blocked: '要你定版式' }, { who: 'claude' }]];
  const { api, started } = makeApi(t, { runs });
  const item = (await api.getWork('job')).work.report.pending.find(p => p.act === 'resume');
  await api.act('job', { kind: 'answer', id: item.id, choice: 'yes' });
  const { task } = started[0].input;
  assert.match(task, /只做这一步：第 2 步「改乙页」/);
  assert.match(task, /这一步的验收：\S+/);
  assert.match(task, /不要重做的：\n- 「改甲页」/);
  assert.match(task, /别的步骤这次不做：\n- 「改丙页」/);
  assert.match(task, /只当背景，不要整件重做/);
  assert.match(task, /后面还有 \d+ 字没带上/);
});

test('原来的 PR 还开着就接着它做：同一个分支、不另开，动过它的不当审查方；关了、合了、查不到、正有人在改各是各的', async t => {
  const stopped = over => devRun({ status: 'stopped', result: null, detail: '等常浩：要你定版式', input: { ...devRun().input, id: 'old-1' }, ...over });
  const go = async (pr, runs = [stopped()]) => {
    const x = makeApi(t, { runs, github: { issues: async () => [], prs: async () => ({ [PR(7).toLowerCase()]: pr }) } });
    const item = (await x.api.getWork('dev-ok')).work.report.pending.find(p => p.act === 'resume');
    await x.api.act('dev-ok', { kind: 'answer', id: item.id, choice: 'yes' });
    return x.started[0].input;
  };
  const open = { state: 'OPEN', head: 'paios/old-1', main: null };
  const on = await go(open);
  assert.deepEqual(on.resume, { url: PR(7), id: 'old-1', touched: ['claude'] });
  assert.match(on.task, /接着它做，不要另开 PR/);
  assert.equal(on.merge, true);
  for (const state of ['CLOSED', 'MERGED']) assert.equal((await go({ ...open, state })).resume, undefined, state);
  await assert.rejects(go(undefined), { code: 'PR_STATE_UNKNOWN' });
  await assert.rejects(go({ ...open, head: 'someone/else' }), { code: 'PR_BRANCH_FOREIGN' });
  const busy = { id: 'busy', workflow: 'paios-dev', version: 8, status: 'running', from: at('0:50'), prs: [], steps: [], input: { project: '/repo/demo', task: '接着改', id: 'go-x', resume: { id: 'old-1', touched: [] } } };
  await assert.rejects(go(open, [stopped(), busy]), { code: 'PR_BUSY' });
  // 父运行已经被取消，它派出的那一步还在这个分支上跑，也算
  const parent = { id: 'par', workflow: 'paios-task', version: 3, status: 'cancelled', from: at('0:40'), to: at('0:51'), prs: [], steps: [], input: { project: '/repo/demo', task: '大活', id: 'old' } };
  await assert.rejects(go(open, [stopped(), parent, { ...busy, parent: 'par', input: { ...busy.input, id: 'old-1', resume: undefined } }]), { code: 'PR_BUSY' });
  // 之前动过它的是谁说不全，不当成没人动过
  const lost = stopped();
  lost.steps = lost.steps.map(x => (x[0] === 'impl-0' ? [...x.slice(0, 5), { who: 'someone' }] : x));
  await assert.rejects(go(open, [lost]), { code: 'PR_ACTORS_UNKNOWN' });
  // 原来说好只审不合的，接着做也不合
  assert.equal((await go(open, [stopped({ input: { ...devRun().input, id: 'old-1', merge: false } })])).merge, false);
});

test('分步推进里子运行的记录丢了：PR 还开着也不接，说清查不全是谁改的', async t => {
  const runs = nightRuns().filter(r => r.id !== 'job-1'), job = runs.find(r => r.id === 'job');
  job.result = { ...job.result, steps: job.result.steps.map(s => (s.n === 1 ? { ...s, status: 'waiting', merged: '', reason: '等常浩：要你定版式' } : s)) };
  const { api, started } = makeApi(t, { runs, github: { issues: async () => [], prs: async () => ({ [PR(1).toLowerCase()]: { state: 'OPEN', head: 'paios/x-s1', main: null } }) } });
  const item = (await api.getWork('job')).work.report.pending.find(p => p.act === 'resume');
  await assert.rejects(api.act('job', { kind: 'answer', id: item.id, choice: 'yes' }), { code: 'PR_ACTORS_UNKNOWN' });
  assert.equal(started.length, 0);
});

test('分步推进里回「改」：子运行的记录丢了，用父计划记下的 PR 核对；PR 地址也没有的说清查不到，不当成没开过', async t => {
  const runs = nightRuns().filter(r => r.id !== 'job-1'), job = runs.find(r => r.id === 'job');
  const go = async (state, steps = job.result.steps) => {
    const own = runs.map(r => (r.id === 'job' ? { ...r, result: { ...r.result, steps } } : r));
    const { api, started } = makeApi(t, { runs: own, github: { issues: async () => [], prs: async () => ({ [PR(1).toLowerCase()]: { state, head: 'paios/x-s1', main: null } }) } });
    const item = (await api.getWork('job')).work.report.pending.find(p => p.act === 'change');
    await api.act('job', { kind: 'answer', id: item.id, choice: 'yes' });
    return started;
  };
  await assert.rejects(go('OPEN'), { code: 'PR_ACTORS_UNKNOWN' }, '开着：照原 PR 的规矩核对，不另开');
  await assert.rejects(go(null), { code: 'PR_STATE_UNKNOWN' }, '查不到：先不派');
  assert.match((await go('MERGED'))[0].input.task, /PR #1 已经合并，在最新的 main 上接着改/);
  await assert.rejects(go('OPEN', job.result.steps.map(s => (s.n === 1 ? { ...s, prUrl: '' } : s))), { code: 'PR_LINK_LOST' });
});

test('子运行还在、但没留下 PR 地址：执行方明说没开的照常派；被打断、没交回结果的说不清，不派', async t => {
  const go = async over => {
    const runs = nightRuns(), job = runs.find(r => r.id === 'job'), sub = runs.find(r => r.id === 'job-1');
    job.result = { ...job.result, steps: job.result.steps.map(s => (s.n === 1 ? { ...s, status: 'waiting', prUrl: '', merged: '', reason: '等常浩：要你定版式' } : s)) };
    Object.assign(sub, { status: 'stopped', result: null, prs: [], detail: '等常浩：要你定版式', steps: [['impl-0', 'agent', at('0:05'), at('0:40'), ...over]] });
    const out = [];
    for (const act of ['change', 'resume']) {
      const { api, started } = makeApi(t, { runs });
      const item = (await api.getWork('job')).work.report.pending.find(p => p.act === act);
      out.push(await api.act('job', { kind: 'answer', id: item.id, choice: 'yes' }).then(() => `派了 ${started.length} 件`, err => `${err.code} ${started.length}`));
    }
    return out;
  };
  assert.deepEqual(await go([{ prUrl: '', summary: '先问清楚', blocked: '要你定版式' }, { who: 'claude' }]), ['派了 1 件', '派了 1 件']);
  assert.deepEqual(await go([null, { who: 'claude', failed: "the agent's turn was cut short: failed" }]), ['PR_LINK_LOST 0', 'PR_LINK_LOST 0']);
  assert.deepEqual(await go([{ summary: '没按约定交回 PR 地址' }, { who: 'claude' }]), ['PR_LINK_LOST 0', 'PR_LINK_LOST 0']);
});

test('子运行还在、没记到 PR 地址，父计划记着：照那个 PR 现在的样子办，绕不过核对', async t => {
  const go = async (act, state) => {
    const runs = nightRuns(), job = runs.find(r => r.id === 'job'), sub = runs.find(r => r.id === 'job-1');
    job.result = { ...job.result, steps: job.result.steps.map(s => (s.n === 1 ? { ...s, status: 'waiting', merged: '', reason: '等常浩：要你定版式' } : s)) };
    Object.assign(sub, { status: 'stopped', result: null, prs: [], detail: '等常浩：要你定版式', steps: [['impl-0', 'agent', at('0:05'), at('0:40'), { prUrl: '', summary: '先问清楚', blocked: '要你定版式' }, { who: 'claude' }]] });
    const { api, started } = makeApi(t, { runs, github: { issues: async () => [], prs: async urls => Object.fromEntries(urls.map(u => [u.toLowerCase(), { state, head: 'paios/x-s1', main: null }])) } });
    const { work } = await api.getWork('job'), item = work.report.pending.find(p => p.act === act);
    assert.deepEqual(work.art.prs.map(p => [p.url, p.state]), [[PR(1), state]], '父计划记下的 PR 要查得到');
    if (item.gone) return '不再问';
    await api.act('job', { kind: 'answer', id: item.id, choice: 'yes' }).catch(err => { throw Object.assign(err, { started: started.length }); });
    return started[0].input;
  };
  for (const act of ['change', 'resume']) {
    const open = await go(act, 'OPEN');
    assert.deepEqual([open.resume.url, open.resume.touched], [PR(1), ['claude']], `${act}：开着就接着它做，不另开`);
    await assert.rejects(go(act, null), { code: 'PR_STATE_UNKNOWN', started: 0 }, `${act}：查不到先不派`);
    assert.match((await go(act, 'CLOSED')).task, /PR #1 已经关闭、没有合并/);
  }
  assert.match((await go('change', 'MERGED')).task, /PR #1 已经合并，在最新的 main 上接着改/);
  assert.equal(await go('resume', 'MERGED'), '不再问');
});

test('父计划写明已合并、子运行没记到合并、GitHub 又查不到：照样算合并，过程和报告都不说没查到', t => {
  const runs = nightRuns(), sub = runs.find(r => r.id === 'job-1');
  Object.assign(sub, { result: null, status: 'stopped', detail: '放一边：T3 重启，记录没写完', steps: sub.steps.filter(([n]) => !/^(merge|main)/.test(n)) });
  const w = buildWork(load(t, { runs }).work('job'));
  assert.deepEqual(w.art.prs.map(p => [p.num, p.state, p.merged]), [['1', null, true]]);
  assert.equal(w.report.live, '已合并');
  assert.doesNotMatch(w.report.lead, /没查到|main 没有变/);
  assert.deepEqual(w.report.handled.filter(h => h.q.startsWith('直接改了')).map(h => h.q), ['直接改了：甲页圆角 28 改 24']);
  // 合进去的不是审过的版本，父计划写什么都不算正常合并
  Object.assign(sub, { detail: `等常浩：${mergedCheck('a'.repeat(40), 'b'.repeat(40))}，需要人看。` });
  assert.equal(buildWork(load(t, { runs }).work('job')).art.prs[0].merged, false);
});

test('反过来：子运行记着 PR 和合并、父计划空着，标题、做成了什么、搁置的链接、派活的上下文都不漏', async t => {
  const blank = over => {
    const runs = nightRuns(), job = runs.find(r => r.id === 'job');
    job.result = { ...job.result, steps: job.result.steps.map(s => ({ ...s, prUrl: '', merged: '', ...over[s.n] })) };
    return runs;
  };
  const done = blank({ 2: { status: 'done', reason: '' }, 3: { status: 'done', reason: '' } });
  Object.assign(done.find(r => r.id === 'job').result, { outcome: 'done' });
  const all = buildWork(load(t, { runs: done }).work('job')).report;
  assert.equal(all.h.join(''), '三个页面都改一遍，3 步里合并了 1 步');
  assert.deepEqual(all.out, ['改甲页，PR #1 已合并', '改乙页', '改丙页']);

  // 第 1 步没做成、PR 还留着：搁置那一行的链接、接着做第 2 步时带的上下文
  const runs = blank({ 1: { status: 'parked', reason: '放一边：等检查超时' }, 2: { status: 'waiting', reason: '等常浩：要你定版式' } }), one = runs.find(r => r.id === 'job-1');
  Object.assign(one, { status: 'stopped', result: null, detail: '放一边：等检查超时', steps: one.steps.filter(([n]) => !/^(merge|main)/.test(n)) });
  runs.find(r => r.id === 'job-2').steps = [['impl-0', 'agent', at('0:41'), at('2:00'), { prUrl: PR(2), summary: '先做了一半', blocked: '要你定版式' }, { who: 'claude' }]];
  const { report } = buildWork(load(t, { runs }).work('job'), { prs: Object.fromEntries([1, 2].map(n => [PR(n).toLowerCase(), { state: 'OPEN', main: null }])) });
  assert.equal(report.aside.find(x => x.title === '改甲页').url, PR(1));
  const { context } = report.pending.find(p => p.act === 'resume');
  assert.ok(context.includes(`这一步之前的 PR：${PR(2)}`), context);
  assert.ok(context.includes(`「改甲页」 ${PR(1)}`), context);

  const merged = buildWork(load(t, { runs: blank({ 2: { status: 'waiting', reason: '等常浩：要你定版式' } }) }).work('job')).report;
  assert.ok(merged.pending.find(p => p.act === 'resume').context.includes(`「改甲页」 ${PR(1)} 已合并`));
});

test('打回返修：还没定的事带着原文一起交过去，已经回过的不带', async t => {
  const runs = nightRuns(), job = runs.find(r => r.id === 'job');
  const long = '甲页的标题要不要换成短的（现在 24 个字，docs/a/甲页.html:31 在 1280 宽下折成两行）';
  job.result = { ...job.result, pending: [{ step: 1, what: long, why: '长标题会折行，原稿第 3 节写的是一行', recommend: '换成 8 个字以内' }, { step: 1, what: '乙处要不要留', why: '没人用', recommend: '删' }] };
  const { api, started } = makeApi(t, { runs });
  const { work } = await api.getWork('job');
  await api.act('job', { kind: 'answer', id: work.report.pending.find(p => p.raw.q === '乙处要不要留').id, choice: 'no' });
  await api.act('job', { kind: 'sign', status: 'reject' });
  const { task } = started.at(-1).input;
  for (const x of [long, '长标题会折行，原稿第 3 节写的是一行', '换成 8 个字以内', '实现失败：3 小时没做完', '原来的任务：\n三个页面都改一遍']) assert.ok(task.includes(x), x);
  assert.doesNotMatch(task, /乙处要不要留/);
});

test('首页推荐里放一边的：给人看的是短句，交给执行方的带原来的任务全文、停下的原因和那一步的目标', async t => {
  const solo = devRun({ id: 'solo', status: 'stopped', result: null, detail: '放一边：没有开出 PR（写到一半）', prs: [], input: { ...devRun().input, task: '给导出按钮加上进度条并且在失败的时候说明原因，另外把按钮挪到右边\n要求：不改接口' } });
  solo.steps = solo.steps.slice(0, 1);
  const { park } = await makeApi(t, { runs: [...nightRuns(), solo] }).api.getIdeas();
  const self = park.find(x => !/^改/.test(x.t)), step = park.find(x => x.t === '改乙页');
  assert.match(self.task, /另外把按钮挪到右边\n要求：不改接口\n上次停下的原因：没有开出 PR（写到一半）/);
  assert.match(step.task, /3 小时没做完[\s\S]*只做这一步：第 2 步「改乙页」[\s\S]*这一步的目标：乙页[\s\S]*这一步的验收：乙页改好/);
});

test('同一个 PR 上两件同时点：只派出一件；没有回音的先当正在改；派出去没记上的重点一次认得出是自己', async t => {
  const hold = what => ({ kind: 'hold', what, why: '太长', recommend: '换' });
  const run = devRun({ status: 'stopped', result: { pending: [hold('甲'), hold('乙')] }, detail: '等常浩：要你定版式', input: { ...devRun().input, id: 'old-1' } });
  const open = { issues: async () => [], prs: async () => ({ [PR(7).toLowerCase()]: { state: 'OPEN', head: 'paios/old-1', main: null } }) };
  const setup = () => { const t3 = liveT3([]); return { t3, ...makeApi(t, { runs: [run], github: open, runT3: args => t3.runT3(args) }) }; };
  const yes = (api, id) => api.act('dev-ok', { kind: 'answer', id, choice: 'yes' });

  const both = setup();
  const ids = (await both.api.getWork('dev-ok')).work.report.pending.filter(p => p.act === 'change').map(p => p.id);
  assert.equal(ids.length, 2);
  const got = await Promise.allSettled(ids.map(id => yes(both.api, id)));
  assert.deepEqual(got.map(x => x.status), ['fulfilled', 'rejected']);
  assert.equal(got[1].reason.code, 'PR_BUSY');
  assert.equal(both.t3.started.length, 1);

  // 派出去了、没记上：再点同一条不会被自己挡住，也不派第二件
  const again = setup(), tmpMarks = path.join(again.dir, 'data/workbench/marks.json.tmp'), go = again.t3.runT3;
  again.t3.runT3 = async args => { const out = await go(args); if (args[1] === 'start') fs.mkdirSync(tmpMarks, { recursive: true }); return out; };
  await assert.rejects(yes(again.api, ids[0]));
  again.t3.runT3 = go;
  fs.rmdirSync(tmpMarks);
  assert.ok((await yes(again.api, ids[0])).work.marks.answers[ids[0]]);
  assert.equal(again.t3.started.length, 1);

  // 启动没有回音：另一条先不派
  const mute = setup(), real = mute.t3.runT3;
  mute.t3.runT3 = args => { if (args[1] === 'start') throw new Error('调用 t3 超时'); return real(args); };
  await assert.rejects(yes(mute.api, ids[0]), /超时/);
  mute.t3.runT3 = real;
  await assert.rejects(yes(mute.api, ids[1]), { code: 'PR_BUSY' });
  // 过了多久、服务重启过，都不自动放开；把没回音的那一条重点一次才解开
  const later = makeApi(t, { runs: [run], github: open, dataDir: path.join(mute.dir, 'data'), now: at('9:00'), runT3: args => mute.t3.runT3(args) });
  await assert.rejects(yes(later.api, ids[1]), /先把那一条再点一次/);
  assert.equal(mute.t3.started.length, 0);
  await yes(later.api, ids[0]);
  assert.equal(mute.t3.started.length, 1);
  // 项目没登记、登记又没成（#200）：还没派出去，也不占着
  const lost = setup(), run3 = lost.t3.runT3, file = new DatabaseSync(path.join(lost.dir, 't3.sqlite'));
  file.exec('CREATE TABLE projection_projects (workspace_root TEXT, deleted_at TEXT)');
  file.close();
  lost.t3.runT3 = args => { if (args[0] === 'project') throw new Error('目录读不到'); return run3(args); };
  await assert.rejects(yes(lost.api, ids[0]), { code: 'T3_PROJECT_MISSING' });
  lost.t3.runT3 = args => (args[0] === 'project' ? { stdout: '' } : run3(args));
  await yes(lost.api, ids[1]);
  assert.equal(lost.t3.started.length, 1);
  // T3 明说没在运行：没收下，不占着
  const off = setup(), live = off.t3.runT3;
  off.t3.runT3 = args => { if (args[1] === 'start') throw new Error('No running T3 Code server uses /x'); return live(args); };
  await assert.rejects(yes(off.api, ids[0]));
  off.t3.runT3 = live;
  await yes(off.api, ids[1]);
  assert.equal(off.t3.started.length, 1);
});

test('额度余量：取最紧的窗口；过了重置时间的、超过一天没更新的不作数；不带出账号', () => {
  const now = Date.parse('2026-12-10T12:00:00Z'), w = (usedPercent, x = {}) => ({ usedPercent, windowDurationSeconds: 1, allModels: true, resetAt: '2026-12-11T00:00:00Z', ...x });
  const of = (provider, quotas, checkedAt = '2026-12-10T11:00:00Z') => quotaLeft({ providers: [{ provider, checkedAt, quotas }] }, provider, now);
  assert.equal(of('claude', [w(15), w(69), w(99, { allModels: false })]), 31);
  assert.equal(of('claude', [w(15), w(69, { resetAt: '2026-12-10T10:00:00Z' })]), 85);
  assert.equal(of('antigravity', [w(99.01, { allModels: false, modelFamilies: ['gemini'] }), w(0, { allModels: false, modelFamilies: ['claude', 'gpt'] })]), 1);
  assert.equal(of('codex', [w(10)], '2026-12-09T11:00:00Z'), null);
  assert.equal(quotaLeft(null, 'codex', now), null);
});

test('分步推进的子任务正在跑，同号或换号都不能从工作台重派或入队', async t => {
  const project = '/repo/demo';
  const input = { project, id: 'taskA-s1', task: '改第一步', implementer: 'claude', merge: true, autoloop: false };
  const { api, live, started } = makeApi(t, { runs: [
    { id: 'p', workflow: 'paios-task', version: 3, key: 'task/taskA/', input: { project, id: 'taskA', task: '改两步' }, from: at('0:00'), status: 'running' },
    { id: 'c', workflow: 'paios-dev', version: 8, key: 'dev/taskA-s1/', input, parent: 'p', wait: 'step-1', from: at('0:01'), status: 'running' },
  ] });
  for (const send of [api.enqueueTask, api.dispatchNow]) {
    await assert.rejects(send(input), { code: 'ID_CONFLICT' });
    await assert.rejects(send({ ...input, id: 'another' }), { code: 'TASK_ACTIVE' });
  }
  assert.deepEqual([live.size, started.length], [0, 0]);
});

test('进度员引用本人意见再自行决定，仍展示代定，撤回时只发目标原文', async t => {
  const runs = nightRuns();
  const job = runs.find(r => r.id === 'job');
  const quotes = ['常浩已经决定沿用旧版', '用户希望沿用旧版', '本人要求先保留旧版', '用户说“我决定先用旧版”', '用哪版？：常浩答「按推荐：旧版」', '我决定吗？：常浩答「是」'];
  const decisions = [
    '我考虑到用户希望沿用旧版，决定改用新版以兼容当前接口。',
    '用户希望沿用旧版，但我决定用新版。',
    '用户希望沿用旧版，我权衡后决定启用新版。',
    '本人要求沿用旧版，进度员决定保留两版。',
    '用户希望沿用旧版，决定改用新版。',
    '选蓝色',
  ];
  job.result.decisions = job.steps.find(([name]) => name === 'prog-0-0')[4].decisions = [...quotes, ...decisions];
  const { api, started } = makeApi(t, { runs });
  const { work } = await api.getWork('job');
  const items = work.report.handled.filter(h => h.q.startsWith('代你定了'));
  assert.deepEqual(items.map(h => h.undo), decisions);
  assert.deepEqual(work.events.filter(e => e.k === 'dg').map(e => e.full), decisions);
  assert.deepEqual(work.events.filter(e => e.ti === '进度员转述').map(e => e.full), quotes);
  assert.equal(work.report.quota.you, undefined);
  assert.ok(items.every(h => h.id));
  const reverted = await api.act('job', { kind: 'undo', id: items[0].id });
  assert.ok(reverted.work.marks.undo[items[0].id]);
  assert.equal(started.length, 1);
  assert.ok(started[0].input.task.includes(decisions[0]));
  assert.ok(!started[0].input.task.includes(decisions[1]));
});

test('一条进度记录同时含自主决定和本人答复，只撤回自主决定，不把答复带回去', async t => {
  const decision = '我考虑到用户希望沿用旧版，决定改用新版以兼容当前接口。';
  const answer = '用哪版？：常浩答「按推荐：旧版」';
  const question = '两版都试过了。我决定用哪版？';
  for (const input of [decision + answer, answer + '。' + decision, answer + decision + answer, decision + question + '：常浩答「按推荐：旧版」']) {
    const runs = nightRuns();
    const job = runs.find(r => r.id === 'job');
    const asked = input.includes(question);
    if (asked) {
      job.steps[0][4] = { ...job.steps[0][4], questions: [{ q: question, recommendation: '旧版' }] };
      job.steps.splice(1, 0, ['ask-plan-0', 'ask', at('0:05'), at('0:05'), { choice: '按推荐' }]);
    }
    job.result.decisions = job.steps.find(([name]) => name === 'prog-0-0')[4].decisions = [input];
    const { api, started } = makeApi(t, { runs });
    const { work } = await api.getWork('job');
    const items = work.report.handled.filter(h => h.q.startsWith('代你定了'));
    if (asked) assert.deepEqual(work.events.filter(e => e.k === 'cp').map(e => e.q), [question]);
    assert.deepEqual(items.map(h => h.undo), [decision], input);
    assert.ok(items[0].id);
    assert.equal(work.report.quota.you, asked ? '确认 1 次' : undefined);
    assert.ok(work.events.some(e => e.k === 'ev' && e.full === input));
    assert.deepEqual(work.events.filter(e => e.k === 'dg').map(e => e.full), [decision]);
    const result = await api.act('job', { kind: 'undo', id: items[0].id });
    assert.ok(result.work.marks.undo[items[0].id]);
    assert.equal(started.length, 1);
    assert.ok(started[0].input.task.includes(decision));
    assert.ok(!started[0].input.task.includes('常浩答'));
  }
});
