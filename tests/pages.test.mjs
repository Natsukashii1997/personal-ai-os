// 四页的真实点击：真的 Chrome、真的工作台服务、编的 T3 记录。每一步既看页面上写了什么，也看后台真的收到了什么。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CHROME, openPage } from './helpers/chrome.mjs';
import { fakeWorkbench } from './helpers/fake-workbench.mjs';

// 本机没装 Chrome 可以跳过；CI 上没有就是失败，不能悄悄不跑
const skip = CHROME || process.env.CI ? false : '本机没有 Chrome';
const SIZES = [[1440, 900], [1280, 800]];
const noSideScroll = async (p, where) => assert.ok(await p.run('document.documentElement.scrollWidth <= innerWidth'), `${where}不能横向滚动`);

for (const [width, height] of SIZES) {
  test(`页面 ${width}：交代 → 设置 → 约时间托管，取消能放回来，现在开始只派一件，预检的问题在设置页答`, { skip }, async t => {
    const w = await fakeWorkbench(t), p = await openPage(t, { width, height });
    await p.go(w.url);
    await noSideScroll(p, '交代');
    await p.click('.steps [data-step="2"]');
    assert.ok(!await p.has('#s2.show'), '没写任务不往下走');

    await p.click('#projBtn');
    await p.until('项目弹层', () => p.has('#projPop.show'));
    await p.click('#projList [data-path="/repo/paios"]');

    const note = path.join(w.dir, '说明 a.txt');
    fs.writeFileSync(note, 'x');
    await p.click('#ta');
    await p.type('给队列加一个「全部清空」按钮');
    await p.file('#filePick', note);
    await p.until('附件路径写进任务', async () => (await p.value('#ta')).includes('附件：'));
    const typed = await p.value('#ta');
    assert.equal(fs.readFileSync(typed.split('附件：')[1], 'utf8'), 'x');
    await p.go(w.url);
    assert.equal(await p.value('#ta'), typed, '刷新以后草稿还在');

    await p.click('#send');
    await p.until('设置页', () => p.has('#s2.show'));
    await p.click('.wfr[data-wf="dev"]');
    assert.equal(await p.text('#wfSay'), '碰到要你选的事才停下问你');
    await p.click('.wfr[data-wf="task"]');
    assert.equal(await p.text('#wfSay'), '中途等你确认 1 次');
    // 在场模式点确认点不造假切换成「代定」，说明句与无障碍标签都如实表达固定确认点
    const cqLabel = await p.run(`document.querySelector('#wfViz .cq').getAttribute('aria-label')`);
    assert.match(cqLabel, /在场固定等你确认/);
    assert.doesNotMatch(cqLabel, /点击可改为/);
    await p.click('#wfViz .cq');
    assert.equal(await p.text('#wfSay'), '中途等你确认 1 次');
    // 定稿画了六条，T3 里真有的只有两条：别的点了开始如实说，什么都不派
    await p.click('.wfr[data-wf="ui"]');
    await p.click('#start');
    await p.until('如实说没建好', async () => /这条工作流还没建好/.test(await p.text('#toast')));
    assert.equal(w.sent('start').length, 0);
    await p.click('.wfr[data-wf="task"]');
    await p.click('.mode-opt[data-m="host"]');
    assert.equal(await p.text('#wfSay'), '不停下等你，代你定的写进报告');
    await noSideScroll(p, '设置');

    // 点「托管」直接弹出选时间；默认现在开始，选了日期时间才是约
    await p.until('选时间', () => p.has('#whenPop.show'));
    assert.match(await p.text('#whenBtn'), /^现在开始\s*最晚到/);
    const days = await p.run(`[...document.querySelectorAll('#whenPop [data-day]:enabled')].map(b => b.dataset.day)`);
    assert.ok(days.length >= 28, '今天起四周都能选');
    await p.click(`#whenPop [data-day="${days[2]}"]`);
    await p.run(`document.querySelector('#whenPop [data-h="14"]').click(); document.querySelector('#whenPop [data-m="30"]').click()`);
    await p.click('#whenPop [data-ok]');
    assert.ok(!await p.has('#whenPop.show'), '选好就收起');
    assert.match(await p.text('#whenBtn'), /14:30 开始\s*最晚到.* 07:00/);
    // 最晚到几点单独能改
    await p.click('[data-when="end"]');
    await p.until('选结束', () => p.has('#whenPop.end.show'));
    await p.run(`document.querySelector('#whenPop [data-h="09"]')?.click() ?? document.querySelector('#whenPop [data-h="9"]').click()`);
    await p.click('#whenPop [data-ok]');
    assert.match(await p.text('#whenBtn'), /14:30 开始\s*最晚到.* 09:00/);
    await noSideScroll(p, '约时间');
    await p.click('#start');
    await p.until('约好的页面', () => p.has('.exec-pill.queue'));
    assert.match(await p.text('.exec-h'), /14:30 自动开工/);
    const state = async () => (await fetch(`${w.url}api/state`)).json();
    const [item] = (await state()).booked;
    assert.deepEqual([item.task, item.workflow, item.project, item.from, item.until.slice(10)], [typed, 'task', '/repo/paios', `${days[2]}T14:30:00+08:00`, 'T09:00:00+08:00']);
    assert.equal(w.sent('start').length, 0, '没到点不开工');
    assert.equal(w.sent('set').length, 0, '不进夜班队列，也不动夜班开关');
    await p.go(`${w.url}#/queue-${item.id}`);
    await p.until('刷新以后停在原处', () => p.has('.exec-pill.queue'));
    await noSideScroll(p, '约好的一件');

    // 取消：任务文字放回输入框，回到模版重新约
    await p.click('[data-bk="cancel"]');
    await p.until('回到模版', () => p.has('#s2.show'));
    assert.equal(await p.value('#ta'), typed);
    assert.deepEqual((await state()).booked, []);
    // 再约一次，这回不等了：现在开始，只派一件，期限在 24 小时内
    await p.click('[data-when="at"]');
    await p.click('#whenPop [data-ok]');
    await p.click('#start');
    await p.until('又约好', () => p.has('[data-bk="start"]'));
    // 头一次点没成：写明原因，约定还在，能接着点
    w.failStart = 1;
    await p.click('[data-bk="start"]');
    await p.until('写明超时', async () => /超时/.test(await p.text('#toast')));
    await p.until('按钮能再点', () => p.has('[data-bk="start"]:not([disabled])'));
    assert.equal((await state()).booked.length, 1);
    await p.click('[data-bk="start"]');
    await p.until('派出', () => w.sent('start').some(([, wf]) => wf === 'paios-task'));
    await p.until('约定清掉', async () => !(await state()).booked.length);
    const runs = w.sent('start').filter(([, wf]) => wf === 'paios-task').map(x => x[2]);
    assert.equal(runs.length, 1);
    assert.deepEqual([runs[0].task, runs[0].autoloop, runs[0].handoff, runs[0].until, runs[0].night], [typed, true, true, undefined, undefined]);
    const left = Date.parse(runs[0].handoffUntil) - Date.now();
    assert.ok(left > 0 && left <= 86_400_000);

    // 以前排进夜班队列的，预检问出来的仍在设置页那张卡上答，答完写进排着的那件
    await p.run(`fetch('/api/precheck', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })`);
    await p.until('后台跑了预检', () => w.sent('start').some(([, wf]) => wf === 'paios-precheck-assigned'));
    await p.go(w.url);
    await p.click('#ta');
    await p.type('再来一件');
    await p.click('#send');
    await p.until('设置页', () => p.has('#s2.show'));
    await p.click('.mode-opt[data-m="host"]');
    await p.until('预检卡', () => p.has('#host.show'));
    assert.match(await p.text('#hostSub'), /^推荐不包括。可以不答，到时再问你$/);
    await p.click('#ansRec');
    await p.until('换成下一条', async () => /要不要列一份清单/.test(await p.text('#hostQ')));
    await p.click('#ansCustomBtn');
    await p.type('不用列');
    await p.refresh();
    assert.equal(await p.value('#customAnsInput'), '不用列', '自动刷新不冲掉正在写的');
    await p.click('#customAnsSave');
    await p.until('写进任务', () => /不用列/.test(w.store.get('paios/queue/k1').answers));
    assert.equal(w.store.get('paios/queue/k1').answers, '问：清掉的范围包不包括还没合并的分支？\n答：按推荐：不包括\n\n问：清完要不要列一份清单？\n答：不用列');
    assert.deepEqual(p.errors, []);
  });

  test(`页面 ${width}：等你确认的停在时间线上，点了就发；没确认送到如实说，落下来以后写你选了什么`, { skip }, async t => {
    const w = await fakeWorkbench(t), p = await openPage(t, { width, height });
    await p.go(w.url);
    await p.click('#waitBtn');
    const row = await p.run(`[...document.querySelectorAll('#waitList .wait')].findIndex(e => e.textContent.includes('按这个拆法'))`);
    await p.click(`#waitList .wait:nth-child(${row + 1}) [data-wgo]`);
    await p.until('过程页的确认卡', () => p.has('.cpa'));
    await noSideScroll(p, '过程');
    assert.match(await p.text('.cpa'), /改甲页.*改丙页/s);
    assert.match(await p.text('.exec-rail'), /步骤\s*0 \/ 4/, '等你确认的这一步还没走完，不算进去');
    // 点击确认卡正文或时间线事件行不误触发步骤筛选
    await p.click('.cpa .cq');
    assert.equal(await p.has('#s3 .stage-chip'), false, '点确认卡正文不触发步骤筛选');

    // 发出去了但 T3 那边问题还在：不说已经送到，按钮还能再点
    w.receive = false;
    await p.click('.cpa [data-cp="再拆一次"]');
    await p.until('如实说没确认', async () => /还没确认收到/.test(await p.text('#toast')));
    w.receive = true;
    w.slow = 600;
    await p.click('.cpa [data-cp="再拆一次"]');
    await p.until('说已经通知', async () => /已通知 Claude 重新拆解/.test(await p.text('#toast')));
    const said = w.sent('signal').at(-1)[1];
    assert.equal(said.choice, '再拆一次');
    assert.ok(said.reason.length > 5, '工作流没有理由会停下，替他带上一句');
    const off = () => p.run(`[...document.querySelectorAll('[data-cp]')].every(b => b.disabled)`);
    assert.ok(await off(), '送到了、页面还没刷新到的这一会儿也不能再点');
    await p.until('刷新到了', () => p.run(`document.querySelectorAll('.cpa [data-cp]').length === 2`));
    await new Promise(r => setTimeout(r, 1500));
    assert.ok(await off(), '已经答过，不能再点');
    assert.equal(w.sent('signal').length, 2, '没有多发');
    w.slow = 0;
    w.land();
    await p.refresh();
    await p.until('落到时间线上', async () => /你选了「再拆一次：/.test(await p.text('.rows')));

    await p.click('[data-work="live"]');
    await p.until('在跑的那件', async () => /跑 a 的测试/.test(await p.text('.rlog')));
    assert.deepEqual(p.errors, []);
  });

  test(`页面 ${width}：做完的能筛选、重播、看报告、签收、打回；放一边的能回「改」和留到下次`, { skip }, async t => {
    const w = await fakeWorkbench(t), p = await openPage(t, { width, height });
    await p.go(`${w.url}#/dev-ok/report`);
    await p.until('报告', () => p.has('.rp'));
    await noSideScroll(p, '报告');
    assert.match(await p.text('.rp'), /2 项全部一致/);
    await p.click('[data-feishu]');
    await p.until('发到飞书', () => w.feishu.length === 1);
    await p.click('[data-sign="pass"]');
    await p.until('签收', async () => /已签收/.test(await p.text('.rp-sign')));
    assert.equal((await w.state()).works.find(x => x.id === 'dev-ok').sign, 'pass');
    await p.click('[data-sign=""]');
    await p.until('重新选', () => p.has('[data-sign="pass"]'));

    await p.click('[data-back]');
    await p.until('过程', () => p.has('.exec-pill.done'));
    // 自动刷新时内容没变就不重画：重画会换掉正按着的按钮，那一下就点空了
    await p.run(`['[data-fa="key"]', '[data-replay]', '[data-goto-report]'].forEach(s => { document.querySelector(s).dataset.same = '1'; })`);
    await p.refresh();
    assert.equal(await p.run(`document.querySelectorAll('#s3 [data-same]').length`), 3, '刷新以后还是原来那几颗按钮');
    for (const kind of ['key', 'err', 'all']) {
      await p.click(`[data-fa="${kind}"]`);
      const [says, shows] = await p.run(`[Number(document.querySelector('[data-fa="${kind}"] .n').textContent), document.querySelectorAll('.rows .ar:not(.stp):not(.tail)').length]`);
      assert.equal(shows, says, `筛选 ${kind} 的条数和写的一致`);
    }
    // 多轮审查时，点右栏「审查」产物定位到最后一轮审查事件而非第一轮；点时间线步骤标题按钮可按步骤筛选
    await p.click('#s3 button.stl[data-stage]');
    await p.until('点步骤标题筛选出步骤标签', () => p.has('#s3 .stage-chip'));
    await p.click('#s3 [data-clear-stage]');
    await p.until('清掉步骤筛选', async () => !await p.has('#s3 .stage-chip'));
    assert.ok(await p.run(`document.querySelectorAll('#s3 [data-anchor="rev"]').length >= 2`), '示例有多轮审查事件');
    await p.click('#s3 [data-jump-anchor="rev"]');
    await p.until('定位高亮落到最后一轮审查', () => p.run(`(() => { const all = [...document.querySelectorAll('#s3 [data-anchor="rev"]')]; return all.length >= 2 && all.at(-1).classList.contains('flash') && !all[0].classList.contains('flash'); })()`));
    await p.click('[data-replay]');
    await p.click('[data-toggle-play]');
    await p.until('暂停', async () => /已暂停/.test(await p.text('.exec-pill')));
    await p.click('[data-toggle-play]');
    await p.click('[data-spd="3"]');
    await p.until('重播到收工', () => p.has('.exec-pill.done'), 30_000);

    await p.go(`${w.url}#/old/report`);
    await p.until('放一边的报告', () => p.has('#rpPend'));
    const before = (await w.state()).waits.length;
    await p.click('[data-choice="yes"]');
    await p.until('记成已回', async () => /派了一件小活去改.*刚刚/.test(await p.text('#rpPend')));
    const [[, workflow, input]] = w.sent('start');
    assert.equal(workflow, 'paios-dev');
    assert.match(input.task, /甲页的标题要不要换成短的[\s\S]*只改这一处/);
    assert.equal((await w.state()).waits.length, before - 1);
    await p.click('[data-aside]');
    await p.until('留到下次', async () => /已进待办/.test(await p.text('#s4live')));
    await p.click('[data-sign="reject"]');
    await p.until('当场派一件返修', async () => /开了返修线程/.test(await p.text('.rp-sign')));
    assert.match(w.sent('start').at(-1)[2].task, /^返修「[\s\S]*原来的任务/);
    const undo = w.sent('start').length;
    await p.click('[data-undo]');
    await p.until('撤回', async () => /已撤回/.test(await p.text('#s4live')));
    assert.equal(w.sent('start').length, undo + 1);
    assert.deepEqual(p.errors, []);
  });
}

test('页面：待处理里一键全部按推荐，提问、预检、报告各自落到后台；快进到开工就是现在开班', { skip }, async t => {
  const w = await fakeWorkbench(t), p = await openPage(t);
  w.store.set('paios/precheck/k1', { questions: [{ q: '清掉的范围包不包括还没合并的分支？', recommendation: '不包括' }] });
  await p.go(w.url);
  await p.click('#waitBtn');
  await p.click('#waitAllRec');
  await p.until('都处理完', async () => (await w.state()).waits.length === 0);
  assert.equal(w.sent('signal').at(-1)[1].choice, '按这个拆');
  assert.match(w.store.get('paios/queue/k1').answers, /按推荐：不包括/);
  assert.ok(w.sent('start').some(([, wf, input]) => wf === 'paios-dev' && /甲页的标题/.test(input.task)));
  await p.go(`${w.url}#/queue-k1`);
  await p.click('[data-ff]');
  await p.until('现在就开', () => w.store.get('paios/autoloop').from === undefined);
  assert.deepEqual(p.errors, []);
});

test('页面：少走一步、和 GitHub 对不上都标红；任务说明里的网页代码只当文字', { skip }, async t => {
  const w = await fakeWorkbench(t, { task: '<img src=x onerror="window.hacked=1"><b id="inj">改标题</b>' }), p = await openPage(t);
  w.github = { state: 'OPEN', main: null };
  const red = s => p.run(`[...document.querySelectorAll(${JSON.stringify(s)})].filter(e => { const [r, g, b] = getComputedStyle(e).color.match(/\\d+/g).map(Number); return r > 150 && g < 80 && b < 80; }).map(e => e.textContent).join('｜')`);
  await p.go(`${w.url}#/gap/report`);
  await p.until('报告', () => p.has('.rp'));
  assert.match(await p.text('.rp'), /少走了审查/);
  assert.match(await red('.rp .b'), /独立核对有 1 项对不上/);
  await p.click('[data-back]');
  await p.until('过程待核对', async () => (await p.text('.exec-pill.wait')).includes('待核对'));
  assert.match(await red('#s3 .cb'), /没走审查/);

  await p.click('#waitBtn');
  await p.until('待处理里有它', async () => (await p.text('#waitList')).includes('<img src=x'));
  await p.run('document.body.click()');
  await p.click('[data-work="job"]');
  await p.until('侧栏标题照原样显示', async () => (await p.text('#runSide')).includes('<img src=x'));
  assert.equal(await p.run('window.hacked ?? null'), null);
  assert.ok(!await p.has('#inj'));
  assert.deepEqual(p.errors, []);
});

test('页面：步骤名再长、再多，「走到了哪一步」也横着一行；25 条问题就是 25 格，一排放得下', { skip }, async t => {
  const w = await fakeWorkbench(t), p = await openPage(t);
  await p.go(`${w.url}#/gap/report`);
  await p.until('报告', () => p.has('.rp'));
  const got = JSON.parse(await p.run(`(async () => {
    const { report } = await import('/report.js'), { work } = await (await fetch('/api/works/gap')).json();
    const long = '三页改前整页截图与深度视觉审核严守已定规格版', D = { ...work.report, ok: false, gaps: [], walked: '', n: 0, miss: Array(8).fill(long) };
    D.fig = [[25, '条', '审查退回的问题', '', Array(25).fill([1, 'w'])]];
    const box = document.querySelector('#s4live');
    box.innerHTML = report(D);
    const h = [...box.querySelectorAll('.rp-h')].find(x => x.textContent.startsWith('走到了哪一步')), cells = [...box.querySelectorAll('.rp-cells')].at(-1).children;
    const tall = e => e.getBoundingClientRect().height;
    const one = { h2: tall(h.querySelector('h2')), say: h.querySelector('span').textContent, cells: cells.length, thin: Math.min(...[...cells].map(c => c.getBoundingClientRect().width)) };
    box.innerHTML = report({ ...D, n: 3, miss: ['审查', '合并', '主干检查'] });
    return JSON.stringify({ ...one, short: [...box.querySelectorAll('.rp-h span')].map(x => x.textContent).find(x => x.startsWith('走完')) });
  })()`).then(x => x.replaceAll('\u00a0', ' ')));
  assert.equal(got.h2, 24);
  assert.equal(got.say, '走完 0 步，还差 8 步');
  assert.equal(got.short, '走完 3 步，还差审查、合并、主干检查', '放得下就照定稿点名');
  assert.equal(got.cells, 25);
  assert.ok(got.thin >= 3, `每格至少 3 像素宽，现在 ${got.thin}`);
  assert.deepEqual(p.errors, []);
});

test('页面：过程页右栏的 PR 一行，合了几个、几个没查到都写出来；工作流记到合并的，GitHub 查不到也算', { skip }, async t => {
  const w = await fakeWorkbench(t), p = await openPage(t);
  await p.go(w.url);
  const say = prs => p.run(`(async () => {
    const { showWork, enterProcess, leaveProcess } = await import('/process.js'), { work } = await (await fetch('/api/works/dev-ok')).json();
    const pr = (x, i) => ({ num: String(i + 1), url: '', by: null, head: null, merged: false, ...x });
    document.querySelector('#s3').classList.add('show');
    showWork({ ...work, id: String(Math.random()), art: { ...work.art, prs: ${JSON.stringify(prs)}.map(pr) } });
    enterProcess();
    const text = [...document.querySelectorAll('.rkv div')].find(d => d.textContent.startsWith('PR')).querySelector('dd').textContent;
    leaveProcess();
    return text;
  })()`);
  const of = (...states) => states.map(state => ({ state }));
  assert.equal(await say(of('MERGED', 'OPEN', 'CLOSED', null)), '4 个，合并了 1 个，1 个没查到');
  assert.equal(await say([{ state: null, merged: true }, { state: 'OPEN' }]), '2 个，合并了 1 个');
  assert.equal(await say(of('OPEN', null)), '2 个，1 个没查到');
  assert.equal(await say(of('OPEN', 'CLOSED')), '2 个，都没合并');
});

test('页面：开启动效时从托管切回在场并立即切到分步推进，确认点不被旧动画清空成代定', { skip }, async t => {
  const w = await fakeWorkbench(t), p = await openPage(t, { motion: true });
  await p.go(w.url);
  await p.click('#ta');
  await p.type('切模版动画防串台测试');
  await p.click('#send');
  await p.until('设置页', () => p.has('#s2.show'));
  await p.click('.wfr[data-wf="dev"]');
  await p.click('.mode-opt[data-m="host"]');
  await new Promise(r => setTimeout(r, 120));
  // 切回在场的同时立刻切到分步推进，旧动画帧必须被取消而不能覆盖新模版的 FLOW.cm
  await p.run(`document.querySelector('.mode-opt[data-m="on"]').click(); document.querySelector('.wfr[data-wf="task"]').click();`);
  await new Promise(r => setTimeout(r, 500));
  const cq = await p.run(`(() => { const el = document.querySelector('#wfViz .cq'); return { label: el.getAttribute('aria-label'), on: getComputedStyle(el.children[0]).opacity, off: getComputedStyle(el.children[1]).opacity }; })()`);
  assert.match(cq.label, /在场固定等你确认/);
  assert.equal(cq.on, '1');
  assert.equal(cq.off, '0');
  assert.deepEqual(p.errors, []);
});
