// 页面上的一句话：从几百字的原文收成定稿那样的短句，只删不编；数字下面的色条按真实条数画
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commandSay, decisionSay, didSay, issuesSay, nextSay, noParen, plain, stopSay, testsOf, titleSay } from '../workbench/say.mjs';
import { readT3 } from '../workbench/t3-db.mjs';
import { buildWork } from '../workbench/works.mjs';
import { PR, at, devRun, makeT3Db, nightRuns } from './helpers/t3-db.mjs';

const build = (t, run, opts) => buildAll(t, [run], run.id, opts);
const buildAll = (t, runs, id, opts) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paios-say-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return buildWork(readT3(makeT3Db(path.join(dir, 't3.sqlite'), { runs }), db => db.work(id)), opts);
};

test('取一句话：去掉括号、路径、行号和反引号，停在分句的边上，不留半个词', () => {
  assert.equal(plain('新建根目录 docs/a/GLOSSARY.md（含「夜班」「预检」）并在 README.md「怎么用」末尾补了链接，全量测试通过。后面还有一大段。', 60), '新建根目录 GLOSSARY.md 并在 README.md「怎么用」末尾补了链接，全量测试通过');
  assert.equal(plain('已核查 issue #221 及夜班硬清单规则：本任务仅包含用 gh issue delete 永久删除它这一件事情', 30), '已核查 issue #221 及夜班硬清单规则');
  assert.equal(plain('已统一现有业务界面的显示名、里程碑与培养节点、带教用词和 AI 设置级别这几处说法', 30), '已统一现有业务界面的显示名、里程碑与培养节点等');
  assert.equal(plain('abcdefgh ijklmnop qrstuvwxyz', 14), 'abcdefgh…', '不切断英文词');
  assert.equal(plain('按接入方轮换并发时，吊销会留下可用的新密钥', 12), '按接入方轮换并发时，吊…', '「……时」没说完，不停在这里');
  assert.equal(plain('审查第 1 条没做：版式要常浩定。'), '审查第 1 条没做：版式要你定');
  assert.equal(noParen('甲（乙（丙）丁）戊(己)'), '甲戊');
  assert.equal(noParen('甲（乙）丙）丁（戊'), '甲丙）丁（戊', '落单的括号留着');
  assert.equal(plain(''), '');
});

test('审查意见：说得成人话的留一两条，其余报条数；满是代码的只说集中在哪个文件', () => {
  assert.equal(issuesSay(['P1：docs/design/审核.md:92、151 将大输入框的已定 28px 圆角改为 24px，超出授权。', 'P1：docs/design/审核.md:26–43 也不对']), '将大输入框的已定 28px 圆角改为 24px；另有 1 条');
  assert.equal(issuesSay(['确认后会重复提交', '有一处时间没走统一函数']), '确认后会重复提交；有一处时间没走统一函数');
  assert.equal(issuesSay(['web/src/pages/Admin.tsx:1621 的签发结果会把明文密钥渲染到页面，请改。']), '签发结果会把明文密钥渲染到页面');
  assert.equal(issuesSay(['P1：docs/new/index.html:202 的 `.link{display:inline-flex}` 覆盖了 hidden']), '集中在 index.html');
});

test('停止原因：工作流写的每种句式都有一句固定的话，「第 N 步」换成页面上的编号', () => {
  const say = (x, o) => stopSay(x, o).say;
  assert.equal(say('审查方（codex）判定碰到了硬清单或要常浩定的事（PR #39 ）：P1：docs/审核.md:92 将圆角从 28px 改为 24px，超出授权。；P1：docs/审核.md:93 另一条'), '有一处该由你定：将圆角从 28px 改为 24px');
  assert.equal(stopSay('审查方（codex）判定碰到了硬清单或要常浩定的事（PR #39 ）：x').who, 'codex');
  assert.equal(say('返修 2 次仍未通过审查，PR #33 还留着。最后一轮意见：docs/a.md:14 很长'), '返修 2 次，审查还是没过');
  assert.equal(say('审查选的人都用不了，返修完也没人能审，没有再返修，PR 保留 https://github.com/o/r/pull/7。最后一轮意见：docs/a.md:14 很长'), '选来审查的都用不了，返修完没人能审');
  assert.equal(say('实现失败：3 小时没做完，停下了'), '实现 3 小时没做完，停下了');
  assert.equal(say('返修失败：做到一半中断了，PR #89 还留着'), '返修做到一半中断了');
  assert.equal(say('实现失败（已到当班截止时间（antigravity、claude、codex））'), '到了收工时间，实现还没做完');
  assert.equal(say('没有独立的审查方（审查选的是 claude claude-fable-5-2，改过这个 PR 的有 claude），PR 保留 https://github.com/o/r/pull/7'), '选来审查的都动过这个 PR，没人能独立审');
  assert.equal(say('没有独立的审查方（改过这个 PR 的有 antigravity、claude），PR #53 还留着'), '几家都改过这个 PR，没有独立的一家来审');
  assert.equal(say('实现失败（首选和备用都用不了：Claude 额度用完，2026-12-23 03:00 恢复；Codex 调用失败）'), '实现选的首选和备用都没做成');
  assert.equal(say('审查失败（首选用不了，没设备用：Codex 到时限没做完），PR #7 还留着'), '审查选的人没做成');
  assert.equal(say('合并执行器判为例外，要常浩回「合并」。PR #90。仍要常浩决定：改动定方向文档：docs/PRD.md。'), '改到了定方向的文档 PRD.md，要你点头才合并');
  assert.equal(say('命中夜班必须停下的硬清单「删数据」：任务要求永久删除'), '这件活要「删数据」，夜里按规矩不做');
  assert.equal(say('依赖的第 19 步（很长的名字（严格版））没做成', { at: n => (n === 19 ? 5 : null) }), '前面的第 5 步没做成，没轮到它');
});

test('空的、没有标点的、几万字的都不抛错，也不会卡住', () => {
  // 看这个进程自己用掉的处理器时间：机器忙、别的测试在抢时，墙上的时间会拖长，不算它慢
  const t0 = process.cpuUsage();
  for (const x of [null, undefined, '', 'abc'.repeat(20_000), 'a/'.repeat(20_000), '1'.repeat(40_000), '（'.repeat(20_000), '（'.repeat(20_000) + '）'.repeat(20_000), '文件名'.repeat(10_000)]) {
    for (const f of [plain, decisionSay, titleSay, nextSay, commandSay, testsOf, y => stopSay(y, null).say, y => didSay(y, y), y => issuesSay([y, y]), y => issuesSay(y), y => noParen(y).slice(0, 70)]) assert.ok((f(x)?.length ?? 0) <= 70);
  }
  const { user, system } = process.cpuUsage(t0), ms = Math.round((user + system) / 1000);
  assert.ok(ms < 3000, `用了 ${ms} 毫秒处理器时间`);
});

test('测试数、代定的事、标题、下一步', () => {
  assert.deepEqual(testsOf('全量测试（89 通过、0 失败、1 跳过）'), [89, 0, 1]);
  assert.deepEqual(testsOf('node --test 通过 171 / 失败 2 / 跳过 1'), [171, 2, 1]);
  assert.deepEqual(testsOf('全量测试 171 pass / 0 fail（1 skipped）'), [171, 0, 1]);
  assert.deepEqual(testsOf('全量 357 项测试通过'), [357, 0, 0]);
  assert.equal(testsOf('全量 12 项，还没跑'), null);
  assert.equal(testsOf('改了 3 个文件'), null);
  assert.equal(decisionSay('第 1 步仅因 docs/审核.md 第 92 行被拦下；为避免全部跳过，决定严格保留 28px 圆角，再推进后面。'), '严格保留 28px 圆角，再推进后面');
  assert.equal(titleSay('feat: #49 导航按第一阶段收窄（v3）'), '导航按第一阶段收窄');
  assert.equal(didSay('已将分支变基到最新 main', 'feat: 导航收窄'), '导航收窄', '说的是过程时换成 PR 标题');
  assert.equal(nextSay('接手者在允许测试 loopback / sandbox-exec 且已有匹配浏览器的本机开发环境，复跑全量与浏览器回归，再决定提交'), '复跑全量与浏览器回归');
});

test('正在跑的命令说成一件事：串了好几条的挑最要紧的，认不出的写「跑命令」', () => {
  const got = ['git status --short && git add a.md && git commit -m "返修：改掉两处错字"', 'node --test tests/*.test.mjs && git push -u origin x', 'node --test tests/a.test.mjs', "nl -ba docs/a/审核.md | sed -n '1,9p'", 'git show abc:docs/审核.md', 'git diff docs/审核.md', 'rg -n 甲 src', 'gh pr view 3', '# x\nfoo --bar'].map(commandSay);
  assert.deepEqual(got, ['提交：返修：改掉两处错字', '把改动推到分支', '跑 a 的测试', '读 审核.md', '读 审核.md', '看 审核.md 的改动', '在代码里查找', '看 PR', '跑命令']);
});

// 某一条色条：[通过, 没过, 没轮到] 各几格
const cellsOf = (w, name) => { const c = w.report.fig.find(f => f[2] === name)[4]; return ['g', 'w', 'n'].map(k => c.filter(x => x[1] === k).length); };
const issues = n => Array.from({ length: n }, (_, i) => `第 ${i + 1} 处说得不对`);
function stopped(first, last) {
  const steps = devRun().steps.filter(([n]) => /^(impl-0|review-0-0|fix-0-0)$/.test(n)).map(s => (s[0] === 'review-0-0' ? [...s.slice(0, 4), { verdict: 'fix', issues: issues(first) }, s[5]] : s));
  return devRun({ status: 'stopped', result: null, detail: '放一边：返修 1 次仍未通过审查，PR 保留 https://github.com/someone/demo/pull/7。最后一轮意见：x', steps: [...steps, ['review-1-0', 'agent', at('0:30'), at('0:35'), { verdict: 'fix', issues: issues(last) }, { who: 'codex' }]] });
}

test('色条按真实条数画：退回 25 条就是 25 格，最后一轮没修完的是琥珀；走完的步骤停在哪一格也是琥珀', t => {
  const w = build(t, stopped(18, 7));
  assert.deepEqual(cellsOf(w, '审查退回的问题'), [18, 7, 0]);
  assert.equal(w.report.fig.find(f => f[2] === '审查退回的问题')[3], '审了 2 轮，还剩 7 条');
  assert.deepEqual(cellsOf(w, '走完的步骤'), [1, 1, 2]);
  assert.deepEqual(cellsOf(build(t, stopped(90, 1)), '审查退回的问题'), [20, 1, 0], '太多就按比例缩，没过的至少留一格');
  assert.deepEqual(w.report.h, ['给导出按钮加上进度，', 'PR #7 ', '审了 2 轮没过']);
  assert.deepEqual(w.report.miss, ['审查', '合并', '主干检查'], '停在的那一步也算没走完');
});

test('收工以后别处又合了这个 PR：说清后来合并了，不报对不上；收工前就合了的照样报对不上', t => {
  const run = stopped(2, 1), end = Date.parse(run.to);
  const on = ms => build(t, run, { prs: { [PR(7).toLowerCase()]: { state: 'MERGED', mergedAt: new Date(end + ms).toISOString(), main: null } } }).report;
  assert.ok(on(3_600_000).check.every(([, a, b]) => a === b));
  assert.match(on(3_600_000).lead, /PR #7 后来合并了/);
  assert.doesNotMatch(on(3_600_000).lead, /main 没有变/);
  assert.deepEqual(on(-60_000).check[0], ['PR', '#7 没合并', '#7 已合并']);
  // 一页只有一个结论：标题、数字说明、上线情况都说后来合并了，底部不再说没做成
  const r = on(3_600_000);
  assert.deepEqual([r.st, r.h[2], r.live, r.walked, r.aside.length], ['后来合并了', '后来合并了', '后来合并了', '当时停在审查', 0]);
});

test('停下等你的：PR 后来合了就不再问「接着做」，关掉的、还开着的照样问；修完还没复审的照实说', t => {
  const run = { ...stopped(2, 1), detail: '等常浩：审查第 1 条没做：版式要常浩定。要你在两种里选一种。' };
  const on = state => build(t, run, { prs: { [PR(7).toLowerCase()]: { state, main: null } } }).report;
  assert.deepEqual(['OPEN', 'MERGED', 'CLOSED'].map(s => on(s).pending[0].gone), [false, true, false]);
  assert.equal(on('CLOSED').pending[0].cost, 'PR #7 已经关了，接着做会另开一个。');
  assert.equal(on('OPEN').pending[0].why, '审查第 1 条没做：版式要你定。要你在两种里选一种。', '要他拿主意的，一句不够就带上第二句');
  const redo = { ...run, steps: [...run.steps, ['fix-1-0', 'agent', at('0:35'), at('0:38'), { summary: '改了' }, { who: 'claude' }]] };
  assert.equal(build(t, redo).report.fig.find(f => f[2] === '审查退回的问题')[3], '改完 1 条，还没复审');
});

test('几个 PR 各是各的样子：后来合了的算进去，关掉的、开着的不算，查不到的单独说；没查到的不说成没合并', t => {
  const runs = nightRuns().filter(r => !/^job-/.test(r.id)), job = runs.find(r => r.id === 'job');
  job.result = { ...job.result, pending: [], steps: [1, 2, 3, 4].map(n => ({ n, title: `第${n}件`, status: 'parked', prUrl: PR(n), merged: '', reason: '放一边：等检查超时' })) };
  const size = { additions: 1, deletions: 0, files: 1 }, later = new Date(Date.parse(job.to) + 3_600_000).toISOString();
  const on = (...states) => buildAll(t, runs, 'job', { prs: Object.fromEntries(states.map((state, i) => [PR(i + 1).toLowerCase(), { ...size, state, mergedAt: state === 'MERGED' ? later : null, main: null }])) }).report;
  const note = r => r.fig.find(f => f[2] === '代码改动')[3].split('，').slice(1).join('，');
  const mix = on('MERGED', 'OPEN', 'CLOSED', null);
  assert.equal(note(mix), '合并 1 / 4 个 PR，1 个没查到');
  assert.equal(mix.live, '后来合并了 1 个');
  assert.doesNotMatch(mix.lead, /main 没有变/);
  const none = on('OPEN', 'OPEN', 'CLOSED', 'OPEN');
  assert.deepEqual([note(none), none.live], ['合并 0 / 4 个 PR', '还没合并']);
  assert.match(none.lead, /main 没有变/);
  const dark = on('OPEN', null, 'CLOSED', 'OPEN');
  assert.equal(dark.live, '没查到合没合并');
  assert.doesNotMatch(dark.lead, /main 没有变/);
  // 一个 PR 都没查到的单件活也一样
  const solo = build(t, stopped(2, 1)).report;
  assert.equal(solo.live, '没查到合没合并');
  assert.match(solo.lead, /没查到 PR #7 现在合没合并/);
  assert.doesNotMatch(solo.lead, /main 没有变/);
});

test('拆解没拆出步骤：报告和过程页都算拆解没做成，不说「1 步都走了」', t => {
  const runs = nightRuns().filter(r => !/^job-/.test(r.id)), job = runs.find(r => r.id === 'job');
  const go = (result, steps) => { Object.assign(job, { result, steps }); return buildAll(t, runs, 'job'); };
  const empty = { outcome: 'parked', ended: '拆解结果不合格，放一边', decisions: [], blockers: ['拆解结果不合格：步骤太多'], steps: [], pending: [] };
  for (const steps of [[['plan-0', 'agent', at('0:00'), at('0:05'), { steps: [], questions: [] }, { who: 'claude' }]], [['plan-0', 'agent', at('0:00'), at('0:05'), null, { who: 'claude', failed: 'limit' }]], []]) {
    const w = go(empty, steps);
    assert.deepEqual([w.steps[0].state, w.report.n, w.report.miss], ['stop', 0, ['拆解']]);
  }
});

test('跳过的测试不算通过：单独说出来', t => {
  const run = devRun();
  run.steps = run.steps.map(s => (s[0] === 'fix-0-0' ? [...s.slice(0, 4), { ...s[4], summary: '两处都改了。全量 89 通过、0 失败、1 跳过。' }, s[5]] : s));
  const w = build(t, run), f = w.report.fig.find(x => /^测试/.test(x[2]));
  assert.deepEqual(f.slice(0, 4), [89, '/ 90', '测试通过', '1 条跳过，没有没过的']);
  assert.equal(w.events.find(e => /条都修完/.test(e.ti)).r, '测试 89 条通过，1 条跳过');
});

test('分步推进只有一个 PR、收工以后才合：代码改动、导语、上线情况说的是同一件事', t => {
  const runs = nightRuns().filter(r => !/^job-/.test(r.id)), job = runs.find(r => r.id === 'job');
  job.result = { ...job.result, pending: [], steps: [{ n: 1, title: '改甲页', status: 'parked', prUrl: PR(1), merged: '', reason: '放一边：等检查超时' }] };
  const on = (state, hours) => buildAll(t, runs, 'job', { prs: { [PR(1).toLowerCase()]: { state, additions: 2, deletions: 1, files: 1, main: null, mergedAt: new Date(Date.parse(job.to) + hours * 3_600_000).toISOString() } } }).report;
  const note = r => r.fig.find(f => f[2] === '代码改动')[3];
  const late = on('MERGED', 1);
  assert.deepEqual([note(late), late.live, late.aside[0].r], ['1 个文件，PR #1 后来合并了', '后来合并了', '第 2 步，等检查超时，PR #1 后来合并了']);
  assert.doesNotMatch(late.lead, /main 没有变/);
  assert.deepEqual([note(on('MERGED', -1)), on('MERGED', -1).live], ['1 个文件，PR #1 已合并', '已合并']);
  assert.deepEqual([note(on('OPEN', 1)), on('OPEN', 1).live], ['1 个文件，PR #1 没有合并', '还没合并']);
});
