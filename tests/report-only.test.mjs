// 「只交报告」（#196）：真能开工，一方写、另一方核对，不开 PR 也不合并，报告页看得到全文。
// 工作流跑在假 T3 上、服务是真的、运行记录是编的，只能算「替身通过」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHROME, openPage } from './helpers/chrome.mjs';
import { loadWorkflows } from './helpers/fake-t3.mjs';
import { fakeWorkbench } from './helpers/fake-workbench.mjs';
import { at, devRun, makeT3Db } from './helpers/t3-db.mjs';
import { readT3 } from '../workbench/t3-db.mjs';
import { scoresOf } from '../workbench/scores.mjs';
import { fileLinks, repoPath } from '../workbench/say.mjs';
import { buildWork, reportText } from '../workbench/works.mjs';

const FILE = fileURLToPath(new URL('../workflows/paios.ts', import.meta.url));
const skip = CHROME || process.env.CI ? false : '本机没有 Chrome';
const call = async (w, url, body) => { const r = await fetch(`${w.url}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, ...await r.json() }; };

const CARD = { headline: ['登录页', '', '有三处要改'], lead: '两处会让人点错，一处只是难看。', gain: [], figs: [{ value: 3, unit: '处', label: '要改的地方', note: '都附了位置' }] };
const DRAFT = { text: '## 结论\n登录页有 **三处**要改。\n\n- 按钮太小，见 `login.html:12`\n- 提示看不懂\n\n## 还不知道的\n<b>手机上</b>没看。', summary: '登录页有三处要改', blocked: '', report: CARD };
const SECOND = { ...DRAFT, text: '第二稿全文', summary: '登录页有两处要改' };
const PASS = { verdict: 'pass', issues: [], summary: '都对得上' };
const FIX = { verdict: 'fix', issues: ['第二条的行号对不上'], summary: '有一处不对' };

// ───── 工作流 ─────

function world(out = {}, { roles = null, git = {} } = {}) {
  const w = { agents: [], sh: [] };
  w.wf = loadWorkflows(FILE, {
    ...(git.remote === false && { baseRef: 'trunk' }),
    exists: p => p.endsWith('/workbench/roles.json') && roles !== null,
    readFile: () => JSON.stringify({ version: 1, roles }),
    DatabaseSync: class { prepare() { return { get: () => undefined }; } close() {} },
    sh: (cmd, args) => {
      const a = args.join(' ');
      w.sh.push(`${cmd} ${a}`);
      if (a.endsWith('origin/main')) return git.remote === false ? { code: 1, out: '' } : { code: 0, out: 'abc\n' };
      if (a.endsWith('--abbrev-ref HEAD')) return git.none ? { code: 128, out: 'not a git repository' } : { code: 0, out: 'trunk\n' };
      return { code: 1, out: a };
    },
    agent: async (name, cfg) => {
      w.agents.push({ name, who: cfg.model.instanceId === 'claudeAgent' ? 'claude' : cfg.model.instanceId, ...cfg });
      const v = out[name] ?? (name.startsWith('impl') ? DRAFT : name.startsWith('review') ? PASS : SECOND);
      return typeof v === 'string' ? { outcome: 'failed', reason: v } : { outcome: 'done', value: v };
    },
  });
  w.run = (over = {}) => w.wf.run('paios-report', { project: '/p', task: '评审登录页', id: 'r1', implementer: 'claude', autoloop: false, ...over });
  w.who = () => w.agents.map(x => `${x.name}:${x.who}`);
  return w;
}

test('一次通过：一家写、另一家核对，交回全文；两家都被告知只读，全程没碰 GitHub', async () => {
  const w = world(), r = await w.run();
  assert.equal(r.outcome, 'completed', JSON.stringify(r));
  assert.deepEqual(w.who(), ['impl-0:claude', 'review-0-0:codex']);
  assert.deepEqual(r.value, { text: DRAFT.text, summary: DRAFT.summary, verdict: 'pass', issues: [], why: '', implementer: 'claude', reviewer: 'codex', report: CARD });
  for (const x of w.agents) {
    assert.match(x.brief, /只读：不要改文件、不要提交、不要推送、不要开或评论 PR/);
    assert.match(x.brief, /评审登录页/);
    assert.deepEqual(x.workspace, { type: 'worktree', baseRef: 'origin/main' });
  }
  assert.match(w.agents[1].brief, /登录页有 \*\*三处\*\*要改/, '核对的一方拿到的是全文');
  assert.deepEqual(w.sh.filter(x => /^gh|push|merge/.test(x)), []);
});

test('核对没过：写的那一方改一稿再核对；第二稿还不过也交回，写明剩哪几条，不会没完没了', async () => {
  const good = world({ 'review-0-0': FIX });
  const r = await good.run();
  assert.deepEqual(good.who(), ['impl-0:claude', 'review-0-0:codex', 'fix-0-0:claude', 'review-1-0:codex']);
  assert.match(good.agents[2].brief, /第二条的行号对不上[\s\S]*第一稿/);
  assert.match(good.agents[3].brief, /上一轮指出的问题[\s\S]*第二条的行号对不上/);
  assert.deepEqual([r.value.verdict, r.value.text, r.value.issues], ['pass', '第二稿全文', []]);
  const bad = world({ 'review-0-0': FIX, 'review-1-0': FIX }), s = await bad.run();
  assert.deepEqual([s.outcome, s.value.verdict, s.value.text, s.value.issues], ['completed', 'fix', '第二稿全文', FIX.issues]);
  assert.equal(bad.agents.length, 4);
});

test('没核对成、没人能核对、第二稿没写成：报告照样交回，不说成通过', async () => {
  const boom = 'cut short: failed', w = world({ 'review-0-0': boom, 'review-0-1': boom, 'review-0-2': boom }), r = await w.run();
  assert.equal(r.value.verdict, 'none');
  assert.match(r.value.why, /没核对成/);
  assert.equal(r.value.text, DRAFT.text);
  // 判了不过却没写哪条不对：拿它的结论当那一条，不当成没问题
  const mute = world({ 'review-0-0': { ...FIX, issues: [] }, 'fix-0-0': boom }), m = await mute.run();
  assert.deepEqual([m.value.verdict, m.value.issues], ['fix', ['有一处不对']]);
  const C = { who: 'claude', model: 'claude-opus-5-6' }, X = { who: 'codex', model: 'gpt-6.2-sol' }, pair = (first, backup = null) => ({ first, backup });
  // 首选没写成、换备用写了：备用正好也是审查选的那个，就没有独立的核对方
  const solo = world({ 'impl-0': boom }, { roles: { plan: pair(C), impl: pair(C, X), review: pair(X) } }), s = await solo.run({ implementer: undefined });
  assert.deepEqual(solo.who(), ['impl-0:claude', 'impl-1:codex']);
  assert.equal(s.value.verdict, 'none');
  assert.match(s.value.why, /没有独立的核对方/);
});

test('写不成就停下说原因；没接 GitHub 的从现在的分支开工作区；不是 git 仓库的停下，不派', async () => {
  const no = world({ 'impl-0': { ...DRAFT, text: ' ', blocked: '要看的文件不在项目里' } }), r = await no.run();
  assert.equal(r.outcome, 'stopped');
  assert.match(r.reason, /放一边：要看的文件不在项目里/);
  const local = world({}, { git: { remote: false } });
  assert.equal((await local.run()).outcome, 'completed');
  assert.equal(local.agents[0].workspace.baseRef, 'trunk');
  const none = world({}, { git: { remote: false, none: true } }), s = await none.run();
  assert.equal(s.outcome, 'stopped');
  assert.match(s.reason, /不是 git 仓库/);
  assert.equal(none.agents.length, 0);
});

test('这一件换过人就按换的派；负责人设置坏了不派', async () => {
  const A = { who: 'antigravity', model: 'gemini-4-neon' }, C = { who: 'claude', model: 'claude-opus-5-6' }, pair = first => ({ first, backup: null });
  const w = world({}, { roles: { plan: pair(C), impl: pair(C), review: pair(A) } });
  await w.run({ rolesLocked: true, roles: { plan: pair(C), impl: pair(A), review: pair(C) } });
  assert.deepEqual(w.who(), ['impl-0:antigravity', 'review-0-0:claude']);
  const bad = world({}, { roles: { impl: pair(C) } }), r = await bad.run();
  assert.equal(r.outcome, 'stopped');
  assert.match(r.reason, /负责人设置用不了/);
  assert.equal(bad.agents.length, 0);
});

// ───── 运行记录和报告 ─────

const reportRun = (over = {}) => ({
  id: 'rep', workflow: 'paios-report', version: 1, from: at('0:00'), to: at('0:30'),
  input: { project: '/repo/p1', task: '评审登录页', id: 'rep-1', implementer: 'claude', autoloop: false },
  result: { text: DRAFT.text, summary: DRAFT.summary, verdict: 'pass', issues: [], why: '', implementer: 'claude', reviewer: 'codex', report: CARD },
  steps: [
    ['impl-0', 'agent', at('0:00'), at('0:10'), DRAFT, { who: 'claude' }],
    ['review-0-0', 'agent', at('0:10'), at('0:15'), FIX, { who: 'codex' }],
    ['fix-0-0', 'agent', at('0:15'), at('0:20'), DRAFT, { who: 'claude' }],
    ['review-1-0', 'agent', at('0:20'), at('0:30'), PASS, { who: 'codex' }],
  ],
  ...over,
});
const treeOf = (t, runs) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paios-rep-')), db = makeT3Db(path.join(dir, 't3.sqlite'), { runs }); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return fn => readT3(db, fn); };

test('报告：做成只看交没交回全文；核对没过、没核对成都写出来；飞书文字里说得清', t => {
  const r = reportRun(), read = treeOf(t, [
    r, reportRun({ id: 'left', result: { ...r.result, verdict: 'fix', issues: FIX.issues } }), reportRun({ id: 'none', result: { ...r.result, verdict: 'none', why: '没核对成（额度用完）' } }),
    reportRun({ id: 'half', result: { ...r.result, verdict: 'none', issues: FIX.issues, why: '改完以后没核对成（额度用完）' }, steps: r.steps.slice(0, 3) }),
    reportRun({ id: 'broken', status: 'stopped', detail: '等常浩：负责人设置用不了（读不出来）', result: null, steps: [] }),
    reportRun({ id: 'dead', status: 'stopped', detail: '放一边：要看的文件不在项目里', result: null, steps: r.steps.slice(0, 1) }),
    reportRun({ id: 'live', status: 'running', to: undefined, result: null, steps: [r.steps[0], ['review-0-0', 'agent', at('0:10'), undefined, null, { who: 'codex' }]] }),
  ]);
  const of = id => buildWork(read(db => db.work(id)));
  const ok = of('rep');
  assert.equal(ok.outcome, 'done');
  assert.deepEqual(ok.steps.map(s => [s.n, s.state]), [['写报告', 'done'], ['核对', 'done'], ['交回', 'done']]);
  assert.deepEqual(ok.events.map(e => e.ti), ['工程开始', '开始写报告', '报告写完', '交给 Codex 核对', '核对出 1 条问题', '退回给 Claude 改', '第二稿写完', '交给 Codex 核对', '核对通过', '报告交回', '收工']);
  assert.deepEqual([ok.report.st, ok.report.h.join(''), ok.report.doc.text], ['报告交回，核对通过', '登录页有三处要改', DRAFT.text]);
  assert.ok(ok.report.fig.some(f => f[0] === 1 && f[2] === '核对出来的问题' && f[3] === '都改好了'));
  const left = of('left');
  assert.deepEqual([left.report.st, left.report.c, left.report.doc.open], ['报告交回，核对没过', 'warn', FIX.issues]);
  assert.match(reportText(left), /核对没过，还有 1 条没改好。/);
  // 同一条两轮都没过，只算 1 条；没核对成的不说成没改好
  assert.ok(left.report.fig.some(f => f[0] === 1 && f[2] === '还没改好的问题' && f[3] === '第 1 轮指出 1 条'));
  const half = of('half');
  assert.match(reportText(half), /改完以后没核对成（额度用完），上一轮指出 1 条，改没改好没核对。/);
  assert.doesNotMatch(reportText(half) + JSON.stringify(half.report.doc), /没改好。|还没改好/);
  // 设置坏了停下的：没有要他定的事，写没写成，不写等你定
  const broken = of('broken');
  assert.deepEqual([broken.outcome, broken.report.st, broken.report.aside.length], ['parked', '没写成', 1]);
  assert.match(of('none').report.st, /没核对成/);
  assert.match(reportText(of('none')), /没核对成：没核对成（额度用完）|额度用完/);
  const dead = of('dead');
  assert.deepEqual([dead.outcome, dead.report.ok, dead.report.doc], ['parked', false, null]);
  assert.match(dead.report.lead, /要看的文件不在项目里/);
  const live = of('live');
  assert.deepEqual([live.outcome, live.at, live.now.t, live.report], ['run', [2, 3], '在核对，第 1 轮', null]);
});

test('本机文件的链接只留文件名和行号，网页链接和代码块不动；全文、没改好的问题、结论都一样', t => {
  const at1 = '/Users/x/.t3/worktrees/demo/t3-1/docs';
  for (const [from, to] of [
    [`[清单.md](${at1}/清单.md)`, '清单.md'], [`[清单.md](<${at1}/有 空格/清单.md:9>)`, '清单.md:9'], [`[清单.md:5-14](${at1}/清单.md:5-14)`, '清单.md:5-14'],
    [`[343-345](${at1}/地图.md:343-345)`, '343-345'], [`[历史快照](${at1}/a(1)/决策.md#L7)`, '历史快照（决策.md:7）'], [`[资料](${at1}/)`, '资料（docs）'],
    [`见 [甲.md](${at1}/甲.md:1)、[乙.md](~/乙.md)。`, '见 甲.md:1、乙.md。'],
    ['[官网](https://a.b/c)', '[官网](https://a.b/c)'], ['[同源](//a.b/c)', '[同源](//a.b/c)'], ['[相对](docs/a.md)', '[相对](docs/a.md)'],
    ['[设置页](/settings)', '[设置页](/settings)'], [`[\`a.md\`](${at1}/a.md:3)`, '`a.md`:3'], [`\`h[i](${at1}/g)\``, `\`h[i](${at1}/g)\``],
    [`[第19](${at1}/a.md:9)`, '第19（a.md:9）'], [`[清单.md](${at1}/%E6%B8%85%E5%8D%95.md:3)`, '清单.md:3'],
    [`\`\`\`\n[a](${at1}/a.md)\n\`\`\`\n[a.md](${at1}/a.md)`, `\`\`\`\n[a](${at1}/a.md)\n\`\`\`\na.md`],
    [`\`\`\`js x\`\`\`\n[a.md](${at1}/a.md)`, '```js x```\na.md'],
  ]) assert.equal(fileLinks(from), to);
  // 派活用的：项目里的相对路径，同名文件分得清；项目外的照原样
  const rel = x => fileLinks(x, repoPath('/Users/x/demo'));
  assert.equal(rel(`[a.md:3](${at1}/a.md:3) 和 [a.md](/Users/x/demo/web/a.md)、[7](${at1}/b.md:7)、[旧稿](/Users/x/other/c.md)`), 'docs/a.md:3 和 web/a.md、docs/b.md:7、旧稿（/Users/x/other/c.md）');
  for (const odd of ['\u2028', '\r', '%']) assert.doesNotThrow(() => fileLinks(`[a.md](${at1}/a${odd}.md:3)`));
  // 没合上的括号、一长串冒号：不会卡。另起进程跑一百万字，写成平方级的两分钟也跑不完
  const code = `const { fileLinks } = await import(${JSON.stringify(new URL('../workbench/say.mjs', import.meta.url).href)}); fileLinks('['.repeat(1e6)); fileLinks('[a](/Users/x/' + ':1'.repeat(5e5) + ')');`;
  execFileSync(process.execPath, ['--input-type=module', '-e', code], { timeout: 120_000 });
  const link = `[清单.md:9](${at1}/清单.md:9)`, r = reportRun();
  const work = buildWork(treeOf(t, [reportRun({ result: { ...r.result, text: `## 结论\n对不上，见 ${link}`, verdict: 'fix', issues: [`行号错了 ${link}`], report: { ...CARD, lead: `见 ${link}` } } })])(db => db.work('rep')));
  assert.equal(work.report.doc.text, '## 结论\n对不上，见 清单.md:9');
  assert.deepEqual(work.report.doc.open, ['行号错了 清单.md:9']);
  assert.doesNotMatch(JSON.stringify(work.report) + JSON.stringify(work.events), /worktrees/);
});

test('不算进写代码的成绩，也不进每天的结果汇总；侧栏和防重复派单认得它', t => {
  const read = treeOf(t, [reportRun(), devRun({ id: 'dev-1' })]);
  const { works, results, runs } = read(db => ({ works: db.works(), results: db.results().trees, runs: db.dispatchRuns() }));
  assert.deepEqual(works.map(x => x.run.runId).sort(), ['dev-1', 'rep']);
  assert.deepEqual(runs.map(x => x.runId).sort(), ['dev-1', 'rep']);
  assert.deepEqual(results.map(x => x.run.runId), ['dev-1']);
  const { models, unknown } = scoresOf(works, () => ({}));
  assert.deepEqual([models, unknown], [{}, 1]);
});

// ───── 服务 ─────

const sent = w => w.sent('start').map(x => [x[1], x[2]]);
test('派单真的开 paios-report，没接 GitHub 的项目也能派；另外两条照旧拦；夜班队列不收', async t => {
  const w = await fakeWorkbench(t), file = path.join(w.dir, 'projects.json'), { projects } = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ projects: [...projects, { id: 'car', name: '本地项目', path: '/repo/car', github: null }] }));
  const job = (id, over) => ({ id, task: `评审 ${id}`, project: '/repo/car', workflow: 'report', ...over });
  assert.equal((await call(w, 'api/dispatch', job('rep-1'))).status, 201);
  assert.deepEqual(sent(w), [['paios-report', { project: '/repo/car', task: '评审 rep-1', id: 'rep-1', implementer: 'claude', autoloop: false }]]);
  for (const workflow of ['dev', 'task']) assert.equal((await call(w, 'api/dispatch', job(`no-${workflow}`, { workflow }))).error.code, 'NO_GITHUB');
  assert.equal((await call(w, 'api/host', job('rep-q'))).error.code, 'REPORT_NOT_QUEUED');
  assert.equal(sent(w).length, 1);
  // 现在就托管、约好时间：约的到点才派，都带着这条流程
  const host = await call(w, 'api/booked', job('rep-2'));
  assert.ok(host.status < 300, JSON.stringify(host));
  assert.deepEqual(sent(w)[1], ['paios-report', { project: '/repo/car', task: '评审 rep-2', id: 'rep-2', implementer: 'claude', autoloop: true }]);
  const later = await call(w, 'api/booked', job('rep-3', { from: new Date(Date.now() + 3_600_000).toISOString() }));
  assert.equal(later.item.workflow, 'report');
  assert.equal(sent(w).length, 2);
});

const bench = async t => fakeWorkbench(t, { done: [{ id: 'rep', project: '/repo/p1', run: { ...reportRun(), id: 'rep' } }] });
test('同一个编号：原样重试认得出是同一件，换了说明的报冲突，都不多派一次', async t => {
  const w = await bench(t), job = { id: 'rep-1', task: '评审登录页', project: '/repo/p1', workflow: 'report' };
  const same = await call(w, 'api/dispatch', job);
  assert.deepEqual([same.status < 300, same.run?.runId], [true, 'rep'], JSON.stringify(same.error));
  assert.equal((await call(w, 'api/dispatch', { ...job, task: '换了说明' })).error.code, 'ID_CONFLICT');
  assert.equal(sent(w).length, 0);
});
test('打回：带着他写的原因、原来的任务和上一份全文重写一份，不派开发活', async t => {
  const w = await bench(t);
  const got = await call(w, 'api/works/rep', { kind: 'sign', status: 'reject', note: '没说先改哪一处' });
  assert.equal(got.status, 200, JSON.stringify(got.error));
  const [[name, input]] = sent(w);
  assert.equal(name, 'paios-report');
  assert.match(input.task, /^重写「评审登录页」[\s\S]*没说先改哪一处[\s\S]*原来的任务：\n评审登录页[\s\S]*上一份报告：\n## 结论/);
  assert.equal(got.work.marks.sign.status, 'reject');
});

test('打回时上一份全文和没改好的问题里的文件，带的是项目里的相对路径', async t => {
  const r = reportRun(), link = f => `[a.md:3](/Users/x/.t3/worktrees/p1/t3-1/${f}:3)`;
  const w = await fakeWorkbench(t, { done: [{ id: 'rep', project: '/repo/p1', run: { ...r, id: 'rep', result: { ...r.result, verdict: 'fix', text: `${link('docs/a.md')} 与 ${link('web/a.md')}`, issues: [`行号错了 ${link('web/a.md')}`] } } }] });
  const got = await call(w, 'api/works/rep', { kind: 'sign', status: 'reject', note: '改好' });
  assert.equal(got.status, 200, JSON.stringify(got.error));
  const [[, input]] = sent(w);
  assert.match(input.task, /- 行号错了 web\/a\.md:3\n[\s\S]*上一份报告：\ndocs\/a\.md:3 与 web\/a\.md:3$/);
  assert.equal(got.work.report.doc.text, 'a.md:3 与 a.md:3');
});

test('换过人的报告：打回和停掉后接着写，都还用那几个人；不带接 PR、合并这些', async t => {
  const pair = (who, model) => ({ first: { who, model }, backup: null }), roles = { plan: pair('claude', 'claude-opus-5-6'), impl: pair('antigravity', 'gemini-4-neon'), review: pair('claude', 'claude-opus-5-6') };
  const own = { ...reportRun().input, rolesLocked: true, roles };
  const w = await fakeWorkbench(t, { done: [{ id: 'rep', project: '/repo/p1', run: { ...reportRun(), id: 'rep', input: own } }, { id: 'cut', project: '/repo/p1', run: { ...reportRun(), id: 'cut', input: { ...own, id: 'rep-9' }, status: 'cancelled', detail: '常浩在工作台停掉', result: null } }] });
  for (const id of ['rep', 'cut']) assert.equal((await call(w, `api/works/${id}`, { kind: 'sign', status: 'reject' })).status, 200);
  for (const [name, input] of sent(w)) {
    assert.equal(name, 'paios-report');
    assert.deepEqual([input.rolesLocked, input.roles], [true, roles]);
    assert.deepEqual(Object.keys(input).sort(), ['autoloop', 'id', 'implementer', 'project', 'roles', 'rolesLocked', 'task']);
  }
  assert.equal(sent(w).length, 2);
});

test('打回时说明放不下：截上一份报告，写明截掉了、去哪看全文', async t => {
  const r = reportRun(), w = await fakeWorkbench(t, { done: [{ id: 'rep', project: '/repo/p1', run: { ...r, id: 'rep', input: { ...r.input, task: '任'.repeat(14_000) }, result: { ...r.result, text: '文'.repeat(6000) } } }] });
  assert.equal((await call(w, 'api/works/rep', { kind: 'sign', status: 'reject', note: '因'.repeat(1900) })).status, 200);
  const { task } = sent(w)[0][1];
  assert.ok(task.length <= 20_000, String(task.length));
  assert.match(task, /后面截掉了；全文运行 t3 workflow show rep --json 看 text/);
});

test('打回时原因、问题清单、任务全都很长：照样派得出去，截了哪样都写明', async t => {
  const r = reportRun(), issues = Array.from({ length: 12 }, () => '问'.repeat(250));
  const w = await fakeWorkbench(t, { done: [{ id: 'rep', project: '/repo/p1', run: { ...r, id: 'rep', input: { ...r.input, task: '任'.repeat(16_000) }, result: { ...r.result, verdict: 'none', issues, why: '额度用完', text: '文'.repeat(6000) } } }] });
  assert.equal((await call(w, 'api/works/rep', { kind: 'sign', status: 'reject', note: '因'.repeat(2000) })).status, 200);
  const { task } = sent(w)[0][1];
  assert.ok(task.length <= 20_000, String(task.length));
  assert.match(task, /上一轮指出的，改没改好没核对：\n- 问/);
  assert.match(task, /后面截掉了；全部运行 t3 workflow show rep --json 看 issues/);
  assert.match(task, /太长，后面还有 1000 字没带上/);
});

test('报告全文的 Markdown：原文标签只当字；一行写完的三个反引号不吞后文；十万行也快', async () => {
  // ui.js 一加载就查动效偏好，Node 里没有这个浏览器接口
  globalThis.matchMedia ??= () => ({ matches: false, addEventListener() {} });
  const { md } = await import('../workbench/public/md.js');
  assert.equal(md('<img src=x onerror=1>'), '<p>&lt;img src=x onerror=1&gt;</p>');
  assert.match(md('```js x```\n\n## 后面'), /<h3>后面<\/h3>/);
  assert.equal(md('```\n<b>\n```\n后'), '<pre>&lt;b&gt;</pre><p>后</p>');
  assert.equal(md('a\n'.repeat(100_000)).match(/<br>/g).length, 99_999);
});

// ───── 页面 ─────

for (const [width, height] of [[1440, 900], [1280, 800]]) {
  test(`页面 ${width}：选「只交报告」真的派出去；没接 GitHub 的项目只有这一条点得动`, { skip }, async t => {
    const w = await fakeWorkbench(t), p = await openPage(t, { width, height });
    fs.writeFileSync(path.join(w.dir, 'projects.json'), JSON.stringify({ projects: [{ id: 'personal-ai-os', name: 'Personal AI OS', path: '/repo/paios', github: 'a/b' }, { id: 'car', name: '汽配', path: '/repo/car', github: null, aliases: ['汽配'] }] }));
    await p.go(w.url);
    await p.click('#ta');
    await p.type('把汽配的首页评审一遍');
    await p.click('#send');
    await p.until('提示换项目', () => p.has('#s2Swap:not([hidden])'));
    await p.click('#s2Swap');
    await p.until('一次做完派不了', async () => /没接 GitHub/.test(await p.text('#footHint')) && await p.run(`document.querySelector('#start').disabled`));
    await p.click('.wfr[data-wf="report"]');
    await p.until('这一条能派', () => p.run(`!document.querySelector('#start').disabled`));
    assert.doesNotMatch(await p.text('#footHint'), /没接 GitHub/);
    assert.match(await p.text('#wfViz'), /写报告[\s\S]*核对[\s\S]*交回/);
    await p.click('#start');
    await p.until('真的派了', () => w.sent('start').length === 1);
    const [[name, input]] = sent(w);
    assert.deepEqual([name, input.project, input.task], ['paios-report', '/repo/car', '把汽配的首页评审一遍']);
    assert.deepEqual(p.errors, []);
  });

  test(`页面 ${width}：没写成的报告从推荐里再派，默认还是「只交报告」；换成别的任务就还原`, { skip }, async t => {
    const r = reportRun(), w = await fakeWorkbench(t, { done: [{ id: 'rep', project: '/repo/p1', run: { ...r, id: 'rep', status: 'stopped', detail: '放一边：要看的文件不在项目里', result: null, steps: r.steps.slice(0, 1) } }] }), p = await openPage(t, { width, height });
    const on = () => p.run(`document.querySelector('.wfr[aria-checked="true"]')?.dataset.wf`);
    await p.go(w.url);
    await p.until('推荐读到', () => p.run(`!!document.querySelector('#chips [data-k="2"] .cn')`));
    await p.click('#chips [data-k="2"]');
    await p.until('推荐', () => p.run(`[...document.querySelectorAll('#recs .rec')].some(x => /评审登录页/.test(x.textContent))`));
    await p.run(`[...document.querySelectorAll('#recs .rec')].find(x => /评审登录页/.test(x.textContent)).click()`);
    await p.click('#send');
    await p.until('模版页', () => p.has('#s2.show'));
    assert.equal(await on(), 'report');
    await p.click('#navNew');
    await p.until('回首页', () => p.has('#s1:not(.done)'));
    await p.click('#ta');
    await p.type('给导出按钮加进度条');
    await p.click('#send');
    await p.until('模版页', () => p.has('#s2.show'));
    assert.equal(await on(), 'dev');
    assert.deepEqual(p.errors, []);
  });

  test(`页面 ${width}：报告页看得到全文，原文里的标签只当字显示；复制得出来；过程页画的是三步`, { skip }, async t => {
    const w = await bench(t), p = await openPage(t, { width, height });
    await p.go(`${w.url}#/rep/report`);
    await p.until('报告', () => p.has('#s4.show .rp-doc'));
    assert.match(await p.text('#s4live'), /登录页有三处要改/);
    assert.equal(await p.run(`document.querySelectorAll('.rp-doc h3').length`), 2);
    assert.equal(await p.run(`document.querySelectorAll('.rp-doc li').length`), 2);
    assert.match(await p.text('.rp-doc'), /<b>手机上<\/b>没看/);
    assert.doesNotMatch(await p.text('#s4live'), /没有开 PR，没有可以单独核对的数|undefined/);
    await p.run(`navigator.clipboard.writeText = async x => { window.copied = x; }`);
    await p.click('[data-copy-doc]');
    await p.until('复制了', async () => await p.run('window.copied') === DRAFT.text);
    assert.ok(await p.run('document.documentElement.scrollWidth <= innerWidth'));
    await p.click('[data-back]');
    await p.until('过程页', async () => /报告交回/.test(await p.text('#s3')));
    assert.match(await p.text('#s3'), /核对出 1 条问题/);
    assert.match(await p.text('#s3 .rkv'), /报告已交回[\s\S]*核对第 2 轮通过/);
    assert.doesNotMatch(await p.text('#s3 .rkv'), /PR|改动|测试/);
    assert.deepEqual(p.errors, []);
  });
}
