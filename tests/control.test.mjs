// 管得住（#194）：停掉单件、打回写原因、停班看得到解得开、派之前发现项目不对。每个按钮都查后台真的变了。
// 服务是真的，T3 是假的，只能算「替身通过」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CHROME, openPage } from './helpers/chrome.mjs';
import { fakeWorkbench } from './helpers/fake-workbench.mjs';
import { shortId } from '../workbench/works.mjs';
import { staffOf } from '../workbench/roles.mjs';

const skip = CHROME || process.env.CI ? false : '本机没有 Chrome';
const SIZES = [[1440, 900], [1280, 800]];
const call = async (w, url, body, method = 'POST') => { const r = await fetch(`${w.url}${url}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) }); return { status: r.status, ...await r.json() }; };
const get = async (w, url) => (await fetch(`${w.url}${url}`)).json();
const nightDate = () => new Date(Date.now() - 4 * 3_600_000).toISOString().slice(0, 10);
const roster = (w, rows) => fs.writeFileSync(path.join(w.dir, 'projects.json'), JSON.stringify({ projects: rows }));

test('停掉这一件：用 T3 的取消命令，带上原因；停完回读，报告写明是他停的，不进待处理，也不自动推荐', async t => {
  const w = await fakeWorkbench(t);
  const got = await call(w, 'api/works/live/stop', { reason: '方向变了\n先不做' });
  assert.equal(got.status, 200);
  assert.equal(got.verified, true);
  assert.deepEqual(w.sent('cancel'), [['cancel', 'live', '常浩在工作台停掉：方向变了 先不做']]);
  const { work } = await get(w, 'api/works/live');
  assert.equal(work.outcome, 'stop');
  assert.equal(work.mine, true);
  assert.match(work.report.h.join(''), /你停掉了/);
  assert.match(work.report.lead, /你停掉的，原因：方向变了 先不做/);
  const s = await w.state();
  assert.equal(s.waits.filter(x => x.workId === 'live').length, 0);
  assert.equal(s.works.find(x => x.id === 'live').outcome, 'stop');
  const park = async () => (await get(w, 'api/ideas')).park.filter(x => x.src.work === 'live');
  assert.equal((await park()).length, 0, '他刚停掉的不主动推荐回来');
  await call(w, 'api/works/live', { kind: 'aside', id: 'self' });
  assert.equal((await park()).length, 1, '点了留待下次才进推荐');
  // 已经停了的再点：不再发命令
  const again = await call(w, 'api/works/live/stop', {});
  assert.equal(again.status, 409);
  assert.equal(w.sent('cancel').length, 1);
});

test('停掉分步推进的一件：子任务一起停，还没做的步骤不算做成', async t => {
  const w = await fakeWorkbench(t);
  assert.equal((await call(w, 'api/works/job/stop', {})).verified, true);
  assert.deepEqual(w.sent('cancel'), [['cancel', 'job', '常浩在工作台停掉']]);
  const { work } = await get(w, 'api/works/job');
  assert.match(work.report.h.join(''), /你停掉了/);
  assert.ok(work.endedAt);
  w.asked = false;
  assert.equal((await w.state()).waits.filter(x => x.workId === 'job').length, 0);
});

test('停掉的那件手上有挂起项：不拿来催他，报告里照样看得到', async t => {
  const w = await fakeWorkbench(t);
  w.store.set('paios/pending/y', [{ what: '顺手把导出格式从 CSV 换成 Excel', why: '更好打开', recommend: '改' }]);
  assert.equal((await call(w, 'api/works/live/stop', {})).verified, true);
  assert.deepEqual((await w.state()).waits.filter(x => x.workId === 'live'), []);
  assert.ok((await get(w, 'api/works/live')).work.report.pending.some(p => /Excel/.test(p.raw.q)), '报告里照样列');
  // 点了「有条件接收」就是他要留着，页面也说留在待处理里等他定
  assert.equal((await call(w, 'api/works/live', { kind: 'sign', status: 'cond' })).status, 200);
  assert.equal((await w.state()).waits.filter(x => x.workId === 'live').length, 1);
});

test('等确认拆法时停掉的：接着做不能跳过拆法变成一次做完，要回模版重新发起', async t => {
  const w = await fakeWorkbench(t);
  await call(w, 'api/works/job/stop', {});
  const got = await call(w, 'api/works/job', { kind: 'sign', status: 'reject', note: '接着来' });
  assert.deepEqual([got.status, got.error?.code], [409, 'PLAN_ONLY']);
  assert.equal(w.sent('start').length, 0);
  assert.equal((await get(w, 'api/works/job')).work.report.unsplit, true);
  // 一次做完的没有拆法这一说，照旧接着做
  await call(w, 'api/works/live/stop', {});
  assert.equal((await call(w, 'api/works/live', { kind: 'sign', status: 'reject' })).status, 200);
  assert.equal(w.sent('start').length, 1);
});

test('没停住照实说：T3 收下了却还在跑，verified 是 false；命令超时先回读，不当成失败；T3 没开说没开', async t => {
  const w = await fakeWorkbench(t);
  w.cancelLands = false;
  const got = await call(w, 'api/works/live/stop', {});
  assert.equal(got.status, 200);
  assert.equal(got.verified, false);
  assert.ok(!got.work.endedAt);
  w.cancelSlow = true;
  assert.equal((await call(w, 'api/works/live/stop', {})).verified, false);
  w.offline = true;
  const off = await call(w, 'api/works/live/stop', {});
  assert.notEqual(off.status, 200);
  assert.match(off.error.message, /T3/);
  assert.equal((await call(w, 'api/works/nothing/stop', {})).status, 404);
});

test('停掉的同时合并已经发出去：照 GitHub 现在的样子写已经合并，不写没合并', async t => {
  const w = await fakeWorkbench(t, { done: [{ id: 'race', project: '/repo/p1', run: { status: 'cancelled', detail: '常浩在工作台停掉', result: null, steps: [['impl-0', 'agent', '2026-12-08T14:00:00.000Z', '2026-12-08T14:10:00.000Z', { prUrl: 'https://github.com/someone/demo/pull/7', summary: '改好了', blocked: '' }, { who: 'claude' }]] } }] });
  const { work } = await get(w, 'api/works/race');
  assert.match(work.report.h.join(''), /合并/);
  assert.doesNotMatch(work.report.h.join(''), /没有合并/);
});

test('打回返修：写了的原话进返修任务，报告里也留着；没写照旧', async t => {
  const w = await fakeWorkbench(t);
  const got = await call(w, 'api/works/old', { kind: 'sign', status: 'reject', note: '  表头还是歪的\n导出也没加进度  ' });
  assert.equal(got.status, 200);
  const { task } = w.sent('start')[0][2];
  assert.match(task, /常浩写的哪里不对：\n表头还是歪的\n导出也没加进度/);
  assert.doesNotMatch(task, /没有另外写哪里不对/);
  assert.equal(got.work.marks.sign.note, '表头还是歪的\n导出也没加进度');
  const w2 = await fakeWorkbench(t);
  await call(w2, 'api/works/old', { kind: 'sign', status: 'reject' });
  assert.match(w2.sent('start')[0][2].task, /没有另外写哪里不对/);
  assert.equal((await call(w2, 'api/works/old', { kind: 'sign', status: 'reject', note: 'x'.repeat(5000) })).status, 400);
});

test('打回过的那件又改了原因再打回：说清楚已经派过了，去哪看，不多派', async t => {
  const id = `redo-${shortId('old|')}`, w = await fakeWorkbench(t, { done: [{ id: 'again', project: '/repo/paios', run: { input: { id, task: '第一次打回时的要求' } } }] });
  const got = await call(w, 'api/works/old', { kind: 'sign', status: 'reject', note: '表头还是歪的' });
  assert.deepEqual([got.status, got.error?.code], [409, 'REDO_SENT']);
  assert.match(got.error.message, /侧栏/);
  assert.equal(w.sent('start').length, 0);
});

test('停班：待处理里写明原因；只能解开他看到的那一条；解开后消失。昨天的停班不显示', async t => {
  const w = await fakeWorkbench(t), key = `paios/night/${nightDate()}/halt`, why = 'demo#12 合并后主干检查结果不明（最后读到：pending）';
  const halts = async () => (await w.state()).waits.filter(x => x.kind === 'halt');
  w.store.set('paios/night/2020-01-01/halt', '很久以前的');
  assert.equal((await halts()).length, 0);
  w.store.set(key, why);
  const [h] = await halts();
  assert.equal(h.raw, why);
  assert.match(h.q, /停班/);
  assert.equal(h.recommendedChoice, null);
  assert.equal((await call(w, 'api/halt/clear', { raw: '别的原因' })).status, 409);
  assert.ok(w.store.has(key), '没看到最新原因的不能解');
  const got = await call(w, 'api/halt/clear', { raw: why });
  assert.equal(got.verified, true);
  assert.deepEqual(w.sent('delete'), [['delete', key]]);
  assert.equal((await halts()).length, 0);
  assert.ok(w.store.has('paios/night/2020-01-01/halt'), '别的班次不动');
  // 不牵着 PR 的停班：不叫他去看主干
  w.store.set(key, '连续 3 件失败，整晚停下');
  const [h2] = await halts();
  assert.equal(h2.url, null);
  assert.match(h2.hint, /没做成/);
  // 退回失败的停班：主干多半还红着，叫他看主干；写了完整链接的给链接，没写的不编
  for (const [raw, url] of [
    ['自动退回失败（退回 PR https://github.com/a/demo/pull/13 没有合入），需要人看', 'https://github.com/a/demo/pull/13'],
    ['已退回（https://github.com/a/demo/pull/13），但退回后主干检查仍然是红的，需要人看', 'https://github.com/a/demo/pull/13'],
    ['自动退回失败（合并执行器返回 1：timeout），需要人看', null],
  ]) {
    w.store.set(key, raw);
    const [h3] = await halts();
    assert.deepEqual([h3.url, h3.hint], [url, '先看主干是不是好的'], raw);
  }
  w.store.delete(key);
  assert.equal((await call(w, 'api/halt/clear', { raw: why })).status, 409);
});

test('没接 GitHub 的项目：派单、约时间都拦下来，什么都不派；名册没写这一项的不拦', async t => {
  const w = await fakeWorkbench(t);
  roster(w, [{ id: 'car', name: 'Car 汽配', path: '/repo/car', github: null }, { id: 'p1', name: 'P1', path: '/repo/p1' }]);
  const body = { task: '改一处', project: '/repo/car', workflow: 'dev', standard: 'builtin' };
  const no = await call(w, 'api/dispatch', { ...body, id: 'car-1' });
  assert.equal(no.status, 409);
  assert.equal(no.error.code, 'NO_GITHUB');
  assert.equal((await call(w, 'api/booked', { ...body, id: 'car-2', from: new Date(Date.now() + 3_600_000).toISOString() })).error.code, 'NO_GITHUB');
  assert.equal(w.sent('start').length, 0);
  assert.equal((await call(w, 'api/dispatch', { ...body, project: '/repo/p1', id: 'p1-1' })).status, 201);
});

for (const [width, height] of SIZES) {
  test(`页面 ${width}：点「停掉这一件」，写原因，确认以后后台真的停了，直接看到报告`, { skip }, async t => {
    const w = await fakeWorkbench(t), p = await openPage(t, { width, height });
    await p.go(`${w.url}#/live`);
    await p.until('有停掉按钮', () => p.has('#stopBtn'));
    await p.click('#stopBtn');
    await p.until('说清后果', () => p.has('#stopPop.show'));
    const say = await p.text('#stopPop');
    assert.match(say, /PR/);
    assert.match(say, /合并/);
    assert.equal(w.sent('cancel').length, 0, '还没确认，什么都不停');
    await p.click('#stopWhy');
    await p.type('先不做了');
    await p.click('#stopPop [data-stop-go]');
    await p.until('真的停了', () => w.sent('cancel').length === 1);
    assert.equal(w.sent('cancel')[0][2], '常浩在工作台停掉：先不做了');
    await p.until('报告', async () => /你停掉了/.test(await p.text('#s4live')));
    assert.match(await p.text('#rAccept'), /接着做/);
    assert.ok(await p.run('document.documentElement.scrollWidth <= innerWidth'));
    assert.deepEqual(p.errors, []);
  });

  test(`页面 ${width}：等确认拆法时停掉的，报告里给的是「回到模版」，点了不派活`, { skip }, async t => {
    const w = await fakeWorkbench(t), p = await openPage(t, { width, height });
    await call(w, 'api/works/job/stop', {});
    await p.go(`${w.url}#/job/report`);
    await p.until('报告', () => p.has('#rAccept [data-plan-setup]'));
    assert.ok(!await p.has('#rAccept [data-sign="reject"]'));
    await p.click('#rAccept [data-plan-setup]');
    await p.until('回到模版', () => p.has('#s2.show'));
    assert.equal(w.sent('start').length, 0);
    assert.deepEqual(p.errors, []);
  });

  test(`页面 ${width}：没停住时不假装停了；收工的、T3 没开的没有停掉按钮`, { skip }, async t => {
    const w = await fakeWorkbench(t), p = await openPage(t, { width, height });
    w.cancelLands = false;
    await p.go(`${w.url}#/live`);
    await p.until('有停掉按钮', () => p.has('#stopBtn'));
    await p.click('#stopBtn');
    await p.click('#stopPop [data-stop-go]');
    await p.until('如实说', async () => /还没停下来/.test(await p.text('#toast')));
    assert.ok(await p.has('#stopBtn'), '还能再点');
    w.offline = true;
    await p.refresh();
    await p.until('没开就不给点', async () => !await p.has('#stopBtn'));
    await p.go(`${w.url}#/dev-ok`);
    await p.until('报告或流程', () => p.has('#s4.show, #s3.show'));
    assert.ok(!await p.has('#stopBtn'));
    assert.deepEqual(p.errors, []);
  });

  test(`页面 ${width}：打回先写哪里不对再派返修；空着也能派`, { skip }, async t => {
    const w = await fakeWorkbench(t), p = await openPage(t, { width, height });
    await p.go(`${w.url}#/old`);
    await p.until('报告', () => p.has('#rAccept [data-sign="reject"]'));
    await p.click('#rAccept [data-sign="reject"]');
    await p.until('先问哪里不对', () => p.has('#rNote'));
    assert.equal(w.sent('start').length, 0, '还没确认，不派');
    await p.click('#rNote');
    await p.type('标题没改对');
    await p.click('#rAccept [data-reject-go]');
    await p.until('派出返修', () => w.sent('start').length === 1);
    assert.match(w.sent('start')[0][2].task, /标题没改对/);
    await p.until('留着他写的', async () => /标题没改对/.test(await p.text('#rAccept')));
    assert.ok(await p.run('document.documentElement.scrollWidth <= innerWidth'));
    assert.deepEqual(p.errors, []);
  });

  test(`页面 ${width}：停班在待处理里看得到，要点两次才解开，解开后后台的停班真的没了`, { skip }, async t => {
    const w = await fakeWorkbench(t), p = await openPage(t, { width, height }), key = `paios/night/${nightDate()}/halt`;
    w.store.set(key, 'demo#12 合并后主干检查结果不明');
    await p.go(w.url);
    await p.click('#waitBtn');
    await p.until('看得到停班', async () => /停班/.test(await p.text('#waitList')));
    assert.match(await p.text('#waitList'), /demo#12 合并后主干检查结果不明/);
    assert.match(await p.text('#waitList'), /中午 12:00 自动解开/);
    await p.click('#waitList [data-halt]');
    await p.until('再确认一次', async () => /确定解开/.test(await p.text('#waitList [data-halt]')));
    assert.ok(w.store.has(key));
    // 点过一次就关掉：再打开要重新点两次
    await p.click('#waitBtn');
    await p.click('#waitBtn');
    assert.match(await p.text('#waitList [data-halt]'), /解开停班/);
    // 没解成（原因刚好变了）：说清楚，按钮不卡在灰色
    await p.click('#waitList [data-halt]');
    w.store.set(key, 'demo#13 合并后主干检查结果不明');
    await p.click('#waitList [data-halt]');
    await p.until('没解成', async () => /停班的原因变了/.test(await p.text('#toast')));
    assert.ok(w.store.has(key));
    await p.click('#waitBtn');
    await p.until('换成新的原因', async () => /demo#13/.test(await p.text('#waitList')));
    assert.equal(await p.run(`document.querySelector('#waitList [data-halt]').disabled`), false);
    await p.click('#waitList [data-halt]');
    await p.click('#waitList [data-halt]');
    await p.until('真的解开', () => !w.store.has(key));
    await p.until('提示', async () => /解开了/.test(await p.text('#toast')));
    assert.match(await p.text('#toast'), /已经停下的.*报告/, '停班时放一边的不会自己接着合');
    await p.click('#waitBtn');
    assert.doesNotMatch(await p.text('#waitList'), /停班/);
    assert.deepEqual(p.errors, []);
  });

  test(`页面 ${width}：任务里提到另一个项目就提示，点一下换过去；没接 GitHub 的写明派不了`, { skip }, async t => {
    const w = await fakeWorkbench(t), p = await openPage(t, { width, height });
    roster(w, [{ id: 'personal-ai-os', name: 'Personal AI OS 个人 AI 底座', path: '/repo/paios', github: 'a/b' }, { id: 'trainee-hub', name: 'TraineeHub 管培生工作台', path: '/repo/hub', github: 'a/hub', aliases: ['管培生工作台', '团队工作台'] }, { id: 'desk', name: 'NiumaHome 牛马之家', path: '/repo/desk', github: 'a/desk', aliases: ['工作台'] }, { id: 'car', name: 'Car 汽配', path: '/repo/car', github: null }]);
    await p.go(w.url);
    await p.click('#ta');
    await p.type('把管培生工作台的首页评审一遍');
    await p.click('#send');
    await p.until('提示', () => p.has('#s2Swap:not([hidden])'));
    assert.match(await p.text('#s2Swap'), /管培生工作台/);
    assert.doesNotMatch(await p.text('#s2Swap'), /牛马之家/);
    await p.click('#s2Swap');
    await p.until('换过去', async () => /TraineeHub/.test(await p.text('#s2Proj')));
    assert.ok(!await p.has('#s2Swap:not([hidden])'), '换好了就不提示');
    await p.click('#start');
    await p.until('派到换过去的项目', () => w.sent('start').length === 1);
    assert.equal(w.sent('start')[0][2].project, '/repo/hub');
    await p.until('草稿清掉、离开设置页', async () => !await p.has('#s2.show'));

    await p.go(w.url);
    await p.click('#ta');
    await p.type('汽配首页换个标题');
    await p.click('#send');
    await p.until('提示', () => p.has('#s2Swap:not([hidden])'));
    await p.click('#s2Swap');
    await p.until('写明派不了', async () => /没接 GitHub/.test(await p.text('#footHint')));
    assert.ok(await p.run(`document.querySelector('#start').disabled`), '派不了就点不动');
    assert.ok(await p.run('document.documentElement.scrollWidth <= innerWidth'));
    // 附件的文件名里有别的项目、有「改版」，不是他写的字，不拿来猜
    await p.click('#backToStep1');
    await p.until('回首页', () => p.has('#s1:not(.done)'));
    await p.run(`(() => { const e = document.querySelector('#ta'); e.value = '改一处文案'; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    const shot = path.join(w.dir, '管培生工作台 改版.png');
    fs.writeFileSync(shot, 'x');
    await p.file('#filePick', shot);
    await p.until('附件写进任务', async () => (await p.value('#ta')).includes('附件：/'));
    await p.click('#send');
    await p.until('设置页', () => p.has('#s2.show'));
    assert.ok(!await p.has('#s2Swap:not([hidden])'), '附件文件名不算提到别的项目');
    assert.ok(await p.has('.wfr[data-wf="dev"] .wfr-match'), '附件文件名不影响推荐哪条工作流');
    assert.deepEqual(p.errors, []);
  });
}

test('约好的一件取消再约：来源跟着走，不会又推荐一遍；派过的事重新点「留待下次」就回到推荐里', async t => {
  const w = await fakeWorkbench(t), park = async () => (await get(w, 'api/ideas')).park.filter(x => x.src?.work === 'old');
  const [x] = await park(), before = (await park()).length, from = new Date(Date.now() + 3_600_000).toISOString();
  const body = { task: '接着做这一步', project: x.project, workflow: 'dev', standard: 'builtin', from, idea: x.src };
  const { item } = await call(w, 'api/booked', { ...body, id: 'again-1' });
  assert.equal((await park()).length, before - 1);
  const back = await call(w, `api/booked/${item.id}`, undefined, 'DELETE');
  assert.deepEqual(back.idea, x.src, '取消时把来源还回来');
  assert.equal((await park()).length, before);
  await call(w, 'api/booked', { ...body, id: 'again-2', idea: back.idea });
  assert.equal((await park()).length, before - 1, '再约好，还是不推荐');
  await call(w, 'api/works/old', { kind: 'aside', id: x.src.aside });
  assert.equal((await park()).length, before, '他又点了留待下次，就是还要留');
});

test('额度提醒：审查首选和写代码的是同一个型号时，实际审的是备用，提醒也看备用', () => {
  const pick = (who, model) => ({ who, model, level: 'high' });
  const roles = { plan: { first: pick('claude', 'a'), backup: pick('codex', 'b') }, impl: { first: pick('claude', 'a'), backup: pick('codex', 'b') }, review: { first: pick('claude', 'a'), backup: pick('codex', 'b') } };
  assert.deepEqual(staffOf(roles).review, ['codex']);
  assert.deepEqual(staffOf({ ...roles, review: { first: pick('claude', 'c'), backup: pick('codex', 'b') } }).review, ['claude', 'codex']);
});

for (const [width, height] of SIZES) {
  test(`页面 ${width}：T3 没开又约了时间，底栏那句看得全；留了五件，首页五件都列出来`, { skip }, async t => {
    const w = await fakeWorkbench(t, { done: Array.from({ length: 5 }, (_, i) => ({ id: `keep${i}`, project: '/repo/paios', run: { status: 'stopped', result: null, detail: '放一边：实现失败', prs: [], steps: [['impl-0', 'agent', '2026-12-08T14:00:00.000Z', '2026-12-08T14:10:00.000Z', null, { who: 'claude' }]], input: { id: `keep-${i}`, task: `第 ${i} 件` } } })) });
    const p = await openPage(t, { width, height });
    for (let i = 0; i < 5; i += 1) await call(w, `api/works/keep${i}`, { kind: 'aside', id: 'self' });
    await p.go(w.url);
    await p.until('推荐读到', () => p.run(`!!document.querySelector('#chips [data-k="2"] .cn')`));
    await p.click('#chips [data-k="2"]');
    await p.until('推荐列表', () => p.has('#recs .rec[data-j]'));
    assert.equal(await p.run(`document.querySelectorAll('#recs .rec[data-j]').length`), 5);
    w.offline = true;
    await p.click('#ta');
    await p.type('改一处');
    await p.click('#send');
    await p.until('设置页', () => p.has('#s2.show'));
    await p.click('.mode-opt[data-m="host"]');
    await p.until('选时间', () => p.has('#whenPop.show'));
    await p.click('#whenPop [data-ok]');
    await p.refresh();
    await p.until('提示', async () => /没在运行/.test(await p.text('#footHint')));
    assert.ok(await p.run(`(() => { const e = document.querySelector('#footHint'); return e.scrollWidth <= e.clientWidth; })()`), '没有被截断');
    assert.match(await p.run(`document.querySelector('#footHint').title`), /到点前要打开/);
    assert.deepEqual(p.errors, []);
  });
}
