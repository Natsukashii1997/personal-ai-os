// 页面上说的和后台做的要一致（#192）：留下的事真的留着，没接上的不画，画面停着不等于任务停了，T3 没开就写没开。
// 服务是真的，T3 是假的，只能算「替身通过」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { dutyStatus } from '../workbench/public/duty.js';
import { WORKFLOW_BY_KIND } from '../workbench/server.mjs';
import { ENGINE, plan, sameTask } from '../workbench/public/standard-plan.js';
import { WORKFLOWS } from '../workbench/public/workflows.js';
import { staffOf } from '../workbench/roles.mjs';
import { CHROME, openPage } from './helpers/chrome.mjs';
import { fakeWorkbench } from './helpers/fake-workbench.mjs';
import { PR, devRun } from './helpers/t3-db.mjs';

const skip = CHROME || process.env.CI ? false : '本机没有 Chrome';
const SIZES = [[1440, 900], [1280, 800]];
const post = async (w, url, body, method = 'POST') => {
  const r = await fetch(`${w.url}${url}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) }), got = await r.json();
  assert.ok(r.ok, `${url}：${got.error?.message ?? r.status}`);
  return got;
};
const get = async (w, url) => (await fetch(`${w.url}${url}`)).json();
const act = (w, id, body) => post(w, `api/works/${id}`, body);
const reportWaits = async (w, id) => (await w.state()).waits.filter(x => x.kind === 'report' && x.workId === id);
// 把一件工程整件挪到几天前收工
const age = (w, id, days) => {
  const d = new DatabaseSync(path.join(w.dir, 't3.sqlite')), back = t => new Date(Date.parse(t) - days * 86_400_000).toISOString();
  for (const [table, key] of [['workflow_runs', 'run_id'], ['workflow_steps', 'run_id']]) {
    for (const r of d.prepare(`SELECT rowid, started_at, ended_at FROM ${table} WHERE ${key} = ?`).all(id)) d.prepare(`UPDATE ${table} SET started_at = ?, ended_at = ? WHERE rowid = ?`).run(r.started_at && back(r.started_at), r.ended_at && back(r.ended_at), r.rowid);
  }
  d.close();
};

test('有条件接收：没回的事留在待处理，过了七天也在；回一件少一件；确认签收才清空', async t => {
  const w = await fakeWorkbench(t), before = await reportWaits(w, 'old');
  assert.ok(before.length >= 1, '夹具里要有没回的事');
  await act(w, 'old', { kind: 'sign', status: 'cond' });
  assert.deepEqual((await reportWaits(w, 'old')).map(x => x.pendId), before.map(x => x.pendId));
  age(w, 'old', 20);
  assert.equal((await reportWaits(w, 'old')).length, before.length, '他说了留着，就不按七天清掉');
  await act(w, 'old', { kind: 'answer', id: before[0].pendId, choice: 'no' });
  assert.equal((await reportWaits(w, 'old')).length, before.length - 1);
  await act(w, 'old', { kind: 'sign', status: null });
  await act(w, 'old', { kind: 'sign', status: 'pass' });
  assert.equal((await reportWaits(w, 'old')).length, 0);
});

test('留待下次：签收以后、过了十四天仍在首页推荐里；没点过的照旧随签收消失；取消就不留', async t => {
  const w = await fakeWorkbench(t), park = async () => (await get(w, 'api/ideas')).park.filter(x => x.src?.work === 'old');
  const { work } = await get(w, 'api/works/old'), [keep, drop] = work.report.aside;
  assert.ok(keep && drop, '夹具里要有两件放一边的事');
  assert.equal((await park()).length, work.report.aside.length);
  await act(w, 'old', { kind: 'aside', id: keep.id });
  await act(w, 'old', { kind: 'sign', status: 'pass' });
  assert.deepEqual((await park()).map(x => [x.src.aside, x.kept]), [[keep.id, true]], '不用等缓存过期，马上就对');
  age(w, 'old', 30);
  assert.equal((await park()).length, 1);
  await act(w, 'old', { kind: 'aside', id: keep.id, keep: false });
  assert.equal((await park()).length, 0);
});

test('留待下次的事派出去就不再推荐；约了又取消的会回来', async t => {
  const w = await fakeWorkbench(t), park = async () => (await get(w, 'api/ideas')).park.filter(x => x.src?.work === 'old');
  const { work } = await get(w, 'api/works/old'), [keep] = work.report.aside;
  await act(w, 'old', { kind: 'aside', id: keep.id });
  await act(w, 'old', { kind: 'sign', status: 'pass' });
  const [idea] = await park(), body = { task: '接着做这一步', project: idea.project, workflow: 'dev', standard: 'builtin', idea: idea.src };
  const { item } = await post(w, 'api/booked', { ...body, id: 'idea-book-1', from: new Date(Date.now() + 3_600_000).toISOString() });
  assert.equal((await park()).length, 0, '约好了就不再推荐');
  await post(w, `api/booked/${item.id}`, null, 'DELETE');
  assert.equal((await park()).length, 1, '取消以后回到推荐里');
  await post(w, 'api/dispatch', { ...body, id: 'idea-run-1' });
  const d = new DatabaseSync(path.join(w.dir, 't3.sqlite')), cols = d.prepare("SELECT * FROM workflow_runs WHERE run_id = 'live'").get();
  const row = { ...cols, run_id: 'idea-run', input_json: JSON.stringify({ ...JSON.parse(cols.input_json), id: 'idea-run-1' }) };
  if ('run_key' in row) row.run_key = 'idea-run';
  d.prepare(`INSERT INTO workflow_runs (${Object.keys(row).join(',')}) VALUES (${Object.keys(row).map(() => '?').join(',')})`).run(...Object.values(row));
  d.close();
  assert.equal((await park()).length, 0, '开工了就不再推荐');
  // 来源写错不影响派单
  await post(w, 'api/dispatch', { ...body, task: '另一件', id: 'idea-run-2', idea: { work: '没有这件', aside: 'x' } });
});

test('留待下次的事 PR 后来在别处合并了：首页和报告一样不再提，手上那一页也取消得掉', async t => {
  const steps = devRun().steps.filter(([n]) => !/^(pre-merge|merge|main)/.test(n));
  const w = await fakeWorkbench(t, { done: [{ id: 'solo', project: '/repo/paios', run: { status: 'stopped', result: null, detail: '放一边：等检查超时', steps, input: { id: 'solo-1' } } }] });
  const park = async () => (await get(w, 'api/ideas')).park.filter(x => x.src?.work === 'solo');
  w.github = { state: 'OPEN', main: null };
  await get(w, 'api/works/solo');
  await act(w, 'solo', { kind: 'aside', id: 'self' });
  assert.deepEqual((await park()).map(x => x.kept), [true]);
  w.github = { state: 'MERGED', main: 'passing', mergedAt: new Date().toISOString() };
  const { work } = await get(w, 'api/works/solo');
  assert.equal(work.report.aside.length, 0, '报告里已经没有这一件');
  for (let i = 0; i < 20 && (await park()).length; i += 1) await new Promise(r => setTimeout(r, 50));
  assert.equal((await park()).length, 0, '已经合并的不再推荐');
  await act(w, 'solo', { kind: 'aside', id: 'self', keep: false });
  assert.equal((await get(w, 'api/works/solo')).work.marks.aside?.self, undefined, '报告刷新前的按钮也取消得掉');
});

test('分步任务里等他定的一步 PR 已经合并：报告里能留的，首页就有', async t => {
  const w = await fakeWorkbench(t), d = new DatabaseSync(path.join(w.dir, 't3.sqlite'));
  const result = JSON.parse(d.prepare("SELECT result_json r FROM workflow_runs WHERE run_id = 'old'").get().r);
  result.steps[1] = { ...result.steps[1], status: 'waiting', reason: '等常浩：要你定版式', prUrl: PR(2) };
  d.prepare("UPDATE workflow_runs SET result_json = ? WHERE run_id = 'old'").run(JSON.stringify(result));
  d.close();
  const { aside } = (await get(w, 'api/works/old')).work.report;
  assert.ok(aside.length >= 2, '夹具里要有等他定、又已经合并的一步');
  for (const a of aside) await act(w, 'old', { kind: 'aside', id: a.id });
  assert.deepEqual((await get(w, 'api/ideas')).park.filter(x => x.src?.work === 'old' && x.kept).map(x => x.src.aside).sort(), aside.map(a => a.id).sort());
});

// 近 200 字、和推荐来的那件不相干，里面碰巧有它的大半的字
const OTHER = '首页改版前先做一轮检查：把给客户看的几个页面都打开，按住导航来回点一遍，看有没有按不动的按钮；图片加载慢的先记下来，不要马上改。检查完把结果写成一条一条的，每条说明在哪一页、怎么出现的、要不要紧。失败的请求要附上时间，方便后面查原因。进出页面的动画和加载的进度条先不动，等定稿以后再说。最后把要改的排个先后，标出哪些当天能做完，哪些要等别人给材料，写进项目的说明里，别的地方不用改，也不要上线。';

test('改过的字还算不算推荐来的那件事：短标题改中间、长标题删成一句都算；换成不相干的长说明不算；长原话不逐字比', () => {
  const title = '给导出按钮加上进度条，失败的时候说明原因';
  for (const [was, now] of [
    ['改乙页', '改一下乙页'], ['改乙页', '乙页的标题改短'], ['改乙页', `改乙页。${OTHER}`], ['修登录', '登录报错修一下'],
    [title, '给导出加进度条'], [title, `${title}，顺便改文案`], [title, `先别动别的。给导出按钮加上进度条就行。${OTHER}`],
  ]) assert.ok(sameTask(was, now), `${was} → ${now.slice(0, 20)}`);
  for (const [was, now] of [[title, OTHER], ['改乙页', OTHER], ['改乙页', '完全是另一件事'], [title, '修复登录页报错'], [title, '']]) assert.ok(!sameTask(was, now), `${was} → ${now.slice(0, 20)}`);
  // 每打一个字都要算一遍，长原话不逐字比对：每隔三个字插一个字，逐字比会说一样，只看连着的 6 个字就不一样
  const long = '一二三四五六七八九十'.repeat(7);
  assert.ok(!sameTask(long, long.replace(/.../g, '$&插')));
  assert.ok(sameTask(long.slice(0, 20), long.slice(0, 20).replace(/.../g, '$&插')), '短标题照旧逐字比');
});

test('模版清单只有真能开工的，步骤和版本说明里的真实步骤一样，没有编的每步用时', () => {
  assert.deepEqual(WORKFLOWS.map(w => w.id), Object.keys(WORKFLOW_BY_KIND));
  assert.deepEqual(Object.keys(ENGINE), ['dev', 'task'], '只交报告没有版本，不进标准工作流');
  for (const w of WORKFLOWS) {
    assert.deepEqual(w.flow.map(c => c.map(n => n.t)), plan(w.id, 'claude').map(s => [s.t]), `${w.name}画的步骤要和真实执行一样`);
    assert.ok(w.flow.flat().every(n => n.d && !n.e), '每步用时没有记录，不写');
  }
  assert.doesNotMatch(JSON.stringify(WORKFLOWS), /并行|几条线|方案评审/);
});

test('额度提醒看负责人设置：首选快没了就说；备用也快没了一并说；没人用的那家不提', () => {
  const pick = who => ({ who, model: 'm' });
  assert.deepEqual(staffOf({ plan: { first: pick('codex'), backup: null }, impl: { first: pick('claude'), backup: pick('codex') }, review: { first: pick('codex'), backup: pick('antigravity') } }),
    { plan: ['codex'], impl: ['claude', 'codex'], review: ['codex', 'antigravity'] });
  const low = (staff, quota) => dutyStatus({ works: [], waits: [], queue: [], errors: {}, hosting: {}, t3: { online: true }, quota, staff }, []).low;
  const staff = { plan: ['antigravity'], impl: ['antigravity', 'claude'], review: ['codex', 'claude'] };
  assert.equal(low(staff, { claude: 60, codex: 60, antigravity: 4 }), 'Antigravity 额度只剩 4%');
  assert.equal(low(staff, { claude: 3, codex: 60, antigravity: 60 }), '', '只当备用的那家没了，首选还在，活不会停');
  assert.equal(low(staff, { claude: 3, codex: 60, antigravity: 4 }), 'Antigravity 额度只剩 4%，备用 Claude 额度只剩 3%');
  assert.equal(low({ plan: ['claude'], impl: ['claude'], review: ['claude'] }, { claude: 60, codex: 1, antigravity: 1 }), '');
});

test('页面：排队页的用时和模版页同一个来源，有真实中位数就写它，没有就写还没有记录', { skip }, async t => {
  const w = await fakeWorkbench(t), p = await openPage(t);
  await p.go(w.url);
  const say = etas => p.run(`import('/queue.js').then(m => m.bookedView({ id: 'b1', workflow: 'dev', implementer: 'claude', task: '改一处', from: new Date(Date.now() + 36e5).toISOString(), until: new Date(Date.now() + 72e5).toISOString() }, null, ${JSON.stringify(etas)}))`);
  assert.match(await say({ dev: 42 }), /约 42 分钟/);
  const none = await say({ dev: null });
  assert.match(none, /还没有用时记录/);
  assert.doesNotMatch(none, /约 \d+ 分钟/);
  assert.match(none, /<dt>托管到<\/dt>/);
});

for (const [width, height] of SIZES) {
  test(`页面 ${width}：推荐来的任务改了字、加了附件，派出去仍带原说明；看得见、去得掉；清空重写就不带`, { skip }, async t => {
    const w = await fakeWorkbench(t), p = await openPage(t, { width, height });
    const pickOne = async () => {
      await p.go(w.url);
      await p.until('推荐读到', () => p.run(`!!document.querySelector('#chips [data-k="2"] .cn')`));
      await p.click('#chips [data-k="2"]');
      await p.until('推荐列表', () => p.has('#recs .rec[data-j]'));
      await p.click('#recs .rec[data-j="0"]');
    };
    const idea = (await get(w, 'api/ideas')).park[0];
    await pickOne();
    assert.ok(!await p.has('#attList [data-rm-idea]'), '没改过的不多占一行');
    await p.type('，只改标题');
    await p.until('看得见原说明还带着', () => p.has('#attList [data-rm-idea]'));
    await p.click('#send');
    await p.until('设置页', () => p.has('#s2.show'));
    await p.click('#start');
    await p.until('派出', () => w.sent('start').length === 1);
    const { task } = w.sent('start')[0][2];
    assert.match(task.split('\n')[0], /，只改标题$/, '第一行是他改过的话');
    assert.ok(task.includes(idea.task), '原来的完整说明还在');

    await pickOne();
    await p.type('，加一句');
    await p.click('#attList [data-rm-idea]');
    assert.ok(!await p.has('#attList [data-rm-idea]'));
    await p.click('#send');
    await p.until('设置页', () => p.has('#s2.show'));
    await p.click('#start');
    await p.until('又派出一件', () => w.sent('start').length === 2);
    assert.ok(!w.sent('start')[1][2].task.includes('原来的完整说明'), '点了去掉就不带');

    await pickOne();
    await p.run(`(() => { const e = document.querySelector('#ta'); e.value = '完全是另一件事'; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    assert.ok(!await p.has('#attList [data-rm-idea]'), '整段换掉就是另一件事');
    await p.click('#send');
    await p.until('设置页', () => p.has('#s2.show'));
    await p.click('#start');
    await p.until('第三件', () => w.sent('start').length === 3);
    assert.equal(w.sent('start')[2][2].task, '完全是另一件事');
    assert.deepEqual(p.errors, []);
  });

  test(`页面 ${width}：短标题改到正中间、再加附件也还是这件事；整段换掉会说一声，改回来说明也回来`, { skip }, async t => {
    const w = await fakeWorkbench(t), p = await openPage(t, { width, height });
    const set = (text, at) => p.run(`(() => { const e = document.querySelector('#ta'); e.focus(); ${text === null ? '' : `e.value = ${JSON.stringify(text)}; e.dispatchEvent(new Event('input', { bubbles: true }));`} e.setSelectionRange(${at}, ${at}); })()`);
    const idea = (await get(w, 'api/ideas')).park.find(x => x.t.length < 6);
    assert.ok(idea, '夹具里要有一件短标题的');
    await p.go(w.url);
    await p.until('推荐读到', () => p.run(`!!document.querySelector('#chips [data-k="2"] .cn')`));
    await p.click('#chips [data-k="2"]');
    await p.until('推荐列表', () => p.has('#recs .rec[data-j]'));
    await p.run(`[...document.querySelectorAll('#recs .rec[data-j]')].find(e => e.textContent.includes(${JSON.stringify(idea.t)})).click()`);
    await p.until('填进输入框', async () => await p.run(`document.querySelector('#ta').value`) === idea.t);
    await set(null, 1);
    await p.type('一下');
    assert.ok(await p.has('#attList [data-rm-idea]'), '改了中间，说明还带着，也看得见');
    await set('完全是另一件事', 7);
    assert.ok(!await p.has('#attList [data-rm-idea]'));
    await p.until('不带了要说一声', async () => /原来的说明不带了/.test(await p.text('#toast')));
    const edited = `${idea.t[0]}一下${idea.t.slice(1)}`;
    await set(edited, 0);
    assert.ok(await p.has('#attList [data-rm-idea]'), '改回来，说明也回来');
    // 全选后用中文输入法重打：组字途中不吭声，打完照样说一声
    await p.run(`(() => { const e = document.querySelector('#ta'), to = v => { e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); };
      document.querySelector('#toast').textContent = ''; e.dispatchEvent(new CompositionEvent('compositionstart')); to('w'); to('完全是另一件事'); window.__mid = document.querySelector('#toast').textContent; e.dispatchEvent(new CompositionEvent('compositionend')); })()`);
    assert.equal(await p.run('window.__mid'), '');
    assert.match(await p.text('#toast'), /原来的说明不带了/);
    await set(edited, 0);
    // 再加一个附件：那行路径比标题长得多，不能算成他换了一段话
    const shot = path.join(w.dir, '截图.png');
    fs.writeFileSync(shot, 'x');
    await p.file('#filePick', shot);
    await p.until('附件写进任务', async () => (await p.value('#ta')).includes('附件：/'));
    assert.ok(await p.has('#attList [data-rm-idea]'), '加了附件，说明还带着');
    await p.click('#send');
    await p.until('设置页', () => p.has('#s2.show'));
    await p.click('#start');
    await p.until('派出', () => w.sent('start').length === 1);
    const { task } = w.sent('start')[0][2];
    assert.equal(task.split('\n')[0], `${idea.t[0]}一下${idea.t.slice(1)}`);
    assert.match(task, /附件：\/.*截图\.png/);
    assert.ok(task.includes(idea.task), '原来的完整说明还在');
    assert.deepEqual(p.errors, []);
  });

  test(`页面 ${width}：选了推荐又整段换成不相干的长说明：旧说明不带，那件留下的事也不算派过；换选别的项目的推荐不误报`, { skip }, async t => {
    const w = await fakeWorkbench(t, { done: [{ id: 'far', project: '/repo/p1', run: { status: 'stopped', result: null, detail: '放一边：实现失败', prs: [], steps: [['impl-0', 'agent', '2026-12-08T14:00:00.000Z', '2026-12-08T14:10:00.000Z', null, { who: 'claude' }]], input: { id: 'far-1', task: '给导出按钮加上进度条，失败的时候说明原因' } } }] });
    const p = await openPage(t, { width, height });
    await p.go(w.url);
    await p.until('推荐读到', () => p.run(`!!document.querySelector('#chips [data-k="2"] .cn')`));
    await p.click('#chips [data-k="2"]');
    await p.until('推荐列表', () => p.has('#recs .rec[data-j]'));
    await p.click('#recs .rec[data-j="0"]');
    await p.until('先选中一件', async () => (await p.run(`document.querySelector('#ta').value`)) !== '');
    await p.run(`[...document.querySelectorAll('#recs .rec[data-j]')].find(e => e.textContent.includes('给导出按钮')).click()`);
    await p.until('换成别的项目的那件', async () => /^给导出按钮/.test(await p.run(`document.querySelector('#ta').value`)));
    assert.doesNotMatch(await p.text('#toast'), /不带了/, '说明其实带着，不能说不带了');
    await p.run(`(() => { const e = document.querySelector('#ta'); e.value = ''; e.dispatchEvent(new Event('input', { bubbles: true })); e.value = ${JSON.stringify(OTHER)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    assert.ok(!await p.has('#attList [data-rm-idea]'));
    assert.match(await p.text('#toast'), /原来的说明不带了/);
    await p.click('#send');
    await p.until('设置页', () => p.has('#s2.show'));
    await p.click('#start');
    await p.until('派出', () => w.sent('start').length === 1);
    assert.equal(w.sent('start')[0][2].task, OTHER);
    assert.equal((await get(w, 'api/works/far')).work.marks.used, undefined, '留下的那件没人做，不能记成派过');
    assert.deepEqual(p.errors, []);
  });

  test(`页面 ${width}：模版页三条都是真能开工的；「修复报错」也落在真能开工的那条上；托管写的是托管到几点`, { skip }, async t => {
    const w = await fakeWorkbench(t), p = await openPage(t, { width, height });
    await p.go(w.url);
    await p.click('#ta');
    await p.type('修复线上报错');
    await p.click('#send');
    await p.until('设置页', () => p.has('#s2.show'));
    assert.deepEqual(await p.run(`[...document.querySelectorAll('.wfr')].map(e => [e.dataset.wf, !!e.querySelector('.wfr-match')])`), [['dev', true], ['task', false], ['report', false]]);
    await p.click('.wfr[data-wf="task"]');
    await p.until('真实步骤', async () => (await p.run(`[...document.querySelectorAll('#wfViz .cap')].map(e => e.textContent.trim()).join(' ')`)) === '拆解 实现 审查 合并 主干检查 进度核对');
    await p.click('.mode-opt[data-m="host"]');
    await p.until('选时间', () => p.has('#whenPop.show'));
    assert.match(await p.text('#whenBtn'), /^现在开始\s*托管到/);
    await p.click('#whenPop [data-now]');
    await p.click('[data-when="end"]');
    await p.until('选结束', () => p.has('#whenPop.end.show'));
    const pop = await p.text('#whenPop');
    assert.match(pop, /托管到几点/);
    assert.match(pop, /到点后任务接着做，要你选的再停下来问你/);
    assert.doesNotMatch(pop, /最晚|做到/);
    assert.ok(await p.run('document.documentElement.scrollWidth <= innerWidth'));
    assert.deepEqual(p.errors, []);
  });

  test(`页面 ${width}：暂停只停画面，写明任务还在跑，不碰后台；停着时来了提问照样显示出来`, { skip }, async t => {
    const w = await fakeWorkbench(t), p = await openPage(t, { width, height });
    await p.go(`${w.url}#/live`);
    await p.until('在跑的那件', () => p.has('[data-toggle-play]'));
    assert.match(await p.text('[data-toggle-play]'), /^暂停画面$/);
    const sent = w.log.length;
    await p.click('[data-toggle-play]');
    await p.until('写明任务还在跑', async () => /画面已暂停，任务还在跑/.test(await p.text('.exec-pill')));
    assert.match(await p.text('[data-toggle-play]'), /^继续画面$/);
    assert.equal(w.log.length, sent, '没有给后台发任何东西');
    // 停着的时候工作流问了一件事
    await p.run(`(async () => {
      const { showWork } = await import('/process.js'), { work } = await (await fetch('/api/works/live')).json();
      const ask = { k: 'cp', st: 'wait', s: work.events.at(-1).s, a: 'sys', t: new Date().toISOString(), ti: '等你确认', q: '用哪一种写法？', run: 'live', wait: 'ask-x', choices: [{ label: '甲', value: '甲' }, { label: '乙', value: '乙' }] };
      showWork({ ...work, events: [...work.events, ask] });
    })()`);
    await p.until('提问照样出来', async () => /用哪一种写法/.test(await p.text('#s3live')));
    assert.match(await p.text('.exec-pill'), /等你确认/);
    assert.deepEqual(p.errors, []);
  });

  for (const detail of ['等常浩：要你定用哪个库', '放一边：实现失败']) {
    test(`页面 ${width}：画面停着时任务停下了（${detail.slice(0, 3)}）：页面直接写停下了，不再说还在跑，也不自己跳走`, { skip }, async t => {
      const w = await fakeWorkbench(t), p = await openPage(t, { width, height });
      await p.go(`${w.url}#/live`);
      await p.until('在跑的那件', () => p.has('[data-toggle-play]'));
      await p.click('[data-toggle-play]');
      await p.until('停着', async () => /画面已暂停，任务还在跑/.test(await p.text('.exec-pill')));
      const d = new DatabaseSync(path.join(w.dir, 't3.sqlite')), at = new Date().toISOString();
      d.prepare("UPDATE workflow_runs SET status = 'stopped', ended_at = ?, detail = ? WHERE run_id = 'live'").run(at, detail);
      d.prepare("UPDATE workflow_steps SET status = 'failed', ended_at = ? WHERE run_id = 'live' AND ended_at IS NULL").run(at);
      d.close();
      await p.refresh();
      const { work } = await get(w, 'api/works/live');
      assert.ok(work.endedAt);
      await p.until('写停下了', async () => !/还在跑|已暂停/.test(await p.text('.exec-pill')));
      assert.match(await p.text('.exec-pill'), work.outcome === 'owner' ? /等你定/ : /没做成/);
      assert.doesNotMatch(await p.text('.exec-h'), /在实现/);
      assert.match(await p.text('#s3live'), /收工/);
      assert.ok(await p.has('#s3.show'), '还停在流程页');
      assert.deepEqual(p.errors, []);
    });
  }

  test(`页面 ${width}：画面停着、又攒了新事件时 T3 关掉：写没在运行，不写还在跑`, { skip }, async t => {
    const w = await fakeWorkbench(t), p = await openPage(t, { width, height });
    await p.go(`${w.url}#/live`);
    await p.until('在跑的那件', () => p.has('[data-toggle-play]'));
    await p.click('[data-toggle-play]');
    await p.run(`(async () => {
      const { showWork } = await import('/process.js'), { work } = await (await fetch('/api/works/live')).json();
      const more = { ...work, events: [...work.events, { k: 'ms', s: 0, a: 'claude', t: new Date().toISOString(), ti: '实现做完了', r: '' }] };
      showWork(more);
      showWork({ ...more, online: false });
    })()`);
    assert.match(await p.text('.exec-pill'), /T3 没在运行/);
    assert.doesNotMatch(await p.text('.exec-pill'), /还在跑/);
    assert.deepEqual(p.errors, []);
  });

  test(`页面 ${width}：T3 没开，首页、模版页、流程页、状态弹层都写没在运行；开回来就恢复`, { skip }, async t => {
    const w = await fakeWorkbench(t), p = await openPage(t, { width, height });
    const pattern = () => p.run(`window.__bgTelemetry().join(' ')`);
    await p.go(`${w.url}#/live`);
    await p.until('在跑', async () => /执行中/.test(await p.text('.exec-pill')));
    assert.match(await pattern(), /T3:ONLINE.*SYNC:OK/);
    w.offline = true;
    await p.refresh();
    await p.until('流程页写没在运行', async () => /T3 没在运行/.test(await p.text('.exec-pill')));
    assert.doesNotMatch(await p.text('#s3live'), /实时|执行中|进行中/);
    assert.match(await pattern(), /T3:OFFLINE/);
    assert.doesNotMatch(await pattern(), /SYNC:OK/);
    const clock = await p.text('#execClock');
    await new Promise(r => setTimeout(r, 2200));
    assert.equal(await p.text('#execClock'), clock, '没在跑就不走表');

    await p.go(w.url);
    await p.click('#ta');
    await p.type('改一处');
    await p.click('#send');
    await p.until('设置页', () => p.has('#s2.show'));
    await p.until('底栏写明', async () => /T3 Code 没在运行，先打开它再开始/.test(await p.text('#footHint')));
    await p.click('#acctBtn');
    assert.match(await p.text('#statusPop'), /没在运行/);
    await p.run('document.body.click()');
    w.offline = false;
    await p.refresh();
    await p.until('恢复', async () => (await p.text('#footHint')).trim() === '');
    assert.deepEqual(p.errors, []);
  });
}

test('页面：头一次就没读到状态，状态弹层不写在线', { skip }, async t => {
  const w = await fakeWorkbench(t), p = await openPage(t);
  await p.go(w.url);
  const html = await (await fetch(w.url)).text(), pop = html.slice(html.indexOf('id="statusPop"'), html.indexOf('id="stQuota"'));
  assert.doesNotMatch(pop, /在线|\d+ 个|未开/, '读到以前不写结论');
  assert.deepEqual(p.errors, []);
});
