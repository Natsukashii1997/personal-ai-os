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
  test(`页面 ${width}：交代 → 设置 → 排入今晚，时段、顺序、移除、开关都落到后台`, { skip }, async t => {
    const w = await fakeWorkbench(t), p = await openPage(t, { width, height });
    await p.go(w.url);
    await noSideScroll(p, '交代');
    await p.click('.steps [data-step="2"]');
    assert.ok(!await p.has('#s2.show'), '没写任务不往下走');

    await p.click('#projBtn');
    await p.until('项目弹层', () => p.has('#projPop.show'));
    assert.ok(await p.run(`document.querySelector('#projPop').getBoundingClientRect().bottom <= innerHeight`), '项目多了在弹层里滚，不伸出屏幕');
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
    await p.click('button.cap');
    await p.click('#whoList [data-who="codex"]');
    await p.click('.mode-opt[data-m="host"]');
    assert.equal(await p.text('#wfSay'), '夜里不等你，代你定的写进早报');
    await noSideScroll(p, '设置');

    await p.click('#footHint');
    const until = new Date(Date.now() + 20 * 3600_000 + 8 * 3600_000).toISOString().slice(0, 16);
    await p.run(`(() => { const e = document.querySelector('#hostUntil'); e.value = ${JSON.stringify(until)}; e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await p.refresh();
    assert.equal(await p.value('#hostUntil'), until, '自动刷新不冲掉刚改的收工时间');
    await p.run('document.body.click()');

    // 头一次点超时：任务其实已经放进去了。再点一次用的是同一个编号，不会排成两件
    w.failList = 1;
    await p.click('#start');
    await p.until('写明超时', async () => /超时/.test(await p.text('#footHint')));
    await p.click('#start');
    await p.until('排队页', () => p.has('.exec-pill.queued'));
    const added = w.sent('set').filter(([, k, v]) => k.startsWith('paios/queue/') && v.task === typed);
    assert.equal(added.length, 1);
    assert.deepEqual([added[0][2].workflow, added[0][2].implementer, added[0][2].project], ['task', 'codex', '/repo/paios']);
    const sw = w.store.get('paios/autoloop');
    assert.deepEqual([sw.on, sw.mode, sw.until], [true, 'assigned', `${until}:00+08:00`]);
    assert.equal(await p.run(`document.querySelector('.exec-pill.queued').offsetHeight`), 26, '标签是一颗胶囊，不是卡片');
    assert.match(await p.text('.queue'), /托管队列第 3 件/);

    const id = added[0][2].id;
    // 看页面上的顺序：后台改完、页面还没重画时就点下一个，会点在马上要换掉的按钮上
    const order = () => p.run(`[...document.querySelectorAll('#hostPop [data-rm]')].map(b => b.dataset.rm).join()`);
    await p.go(`${w.url}#/queue-${id}`);
    await p.until('刷新以后停在原处', () => p.has('.exec-pill.queued'));
    await p.click('[data-qa="host"]');
    await p.click(`#hostPop [data-mv="up"][data-id="${id}"]`);
    await p.until('往前排', async () => await order() === `k1,${id},k2`);
    await p.click('#hostPop [data-rm="k2"]');
    await p.until('移出今晚', async () => await order() === `k1,${id}`);
    assert.deepEqual((await w.state()).queue.map(x => x.id), ['k1', id]);
    await p.run(`document.querySelector('#hostPop [data-close-host]').dataset.same = '1'`);
    await p.refresh();
    assert.ok(await p.has('#hostPop [data-same]'), '内容没变不重画，按到一半的按钮不会被换掉');
    await p.click('#hostPop [data-close-host]');
    await p.until('关掉托管', async () => (await p.text('.exec-pill')) === '没开托管');
    assert.equal(w.store.get('paios/autoloop').on, false);
    await p.click('#hostPop [data-open-host]');
    await p.until('再开托管', async () => (await p.text('.exec-pill')) === '已排入今晚队列');
    assert.equal(w.store.get('paios/autoloop').on, true);
    assert.deepEqual(p.errors, []);
  });

  test(`页面 ${width}：等你定的停在时间线上，要写理由的没写不发；答完如实写状态，落下来以后写你选了什么`, { skip }, async t => {
    const w = await fakeWorkbench(t), p = await openPage(t, { width, height });
    await p.go(w.url);
    await p.click('#waitBtn');
    const row = await p.run(`[...document.querySelectorAll('#waitList .wait')].findIndex(e => e.textContent.includes('按这个拆法'))`);
    await p.click(`#waitList .wait:nth-child(${row + 1}) [data-wgo]`);
    await p.until('过程页的确认卡', () => p.has('.cpa'));
    await noSideScroll(p, '过程');
    assert.match(await p.text('.cpa'), /第 1 步　改甲页.*第 3 步　改丙页/s);

    await p.click('.cpa [data-cp="再拆一次"]');
    await p.click('.cpa [data-cpown]');
    assert.equal(w.sent('signal').length, 0, '没写哪里不对，不发');
    await p.type('第 2 步太大，拆开');
    await p.refresh();
    assert.equal(await p.value('#cpOwn'), '第 2 步太大，拆开', '自动刷新不冲掉正在写的');

    // 发出去了但 T3 那边问题还在：不说已经送到，按钮还能再点
    w.receive = false;
    await p.click('.cpa [data-cpown]');
    await p.until('如实说没确认', async () => /还没确认收到/.test(await p.text('#toast')));
    w.receive = true;
    await p.click('.cpa [data-cpown]');
    await p.until('写明已送到', async () => /答复已送到/.test(await p.text('.cpa')));
    assert.deepEqual(w.sent('signal').at(-1)[1], { choice: '再拆一次', reason: '第 2 步太大，拆开' });
    assert.ok(!await p.has('.cpa [data-cp]') && !await p.has('.hr3 [data-cp]'), '已经答过，不再摆按钮');
    w.land();
    await p.refresh();
    await p.until('落到时间线上', async () => /你选了「再拆一次：第 2 步太大，拆开」/.test(await p.text('.rows')));

    await p.click('[data-work="live"]');
    await p.until('在跑的那件', async () => /node --test tests\/a\.test\.mjs/.test(await p.text('.rlog')));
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
    for (const kind of ['key', 'err', 'all']) {
      await p.click(`[data-fa="${kind}"]`);
      const [says, shows] = await p.run(`[Number(document.querySelector('[data-fa="${kind}"] .n').textContent), document.querySelectorAll('.rows .ar:not(.stp):not(.tail)').length]`);
      assert.equal(shows, says, `筛选 ${kind} 的条数和写的一致`);
    }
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
    await p.until('记成已回', async () => /派了一件小活去改/.test(await p.text('#rpPend')));
    const [[, workflow, input]] = w.sent('start');
    assert.equal(workflow, 'paios-dev');
    assert.match(input.task, /甲页的标题要不要换成短的[\s\S]*只改这一处/);
    assert.equal((await w.state()).waits.length, before - 1);
    await p.click('[data-aside]');
    await p.until('留到下次', async () => /已留到推荐里/.test(await p.text('#s4live')));
    await p.click('[data-sign="reject"]');
    await p.until('带着原任务回到交代', async () => /^返修「[\s\S]*原来的任务[\s\S]*常浩说：$/.test(await p.value('#ta')) && await p.has('#s1:not(.done)'));
    await p.until('看得到带回来的几行', () => p.run(`document.querySelector('#ta').offsetHeight > 120`));
    assert.deepEqual(p.errors, []);
  });
}

test('页面：预检的问题在排队页答，没答完不丢；全部停止点两下才停', { skip }, async t => {
  const w = await fakeWorkbench(t), p = await openPage(t);
  await p.go(`${w.url}#/queue-k1`);
  await p.click('[data-qa="pre"]');
  await p.until('预检的问题', () => p.has('[data-qa="save"]'), 15_000);
  await p.click('[data-qa="rec"][data-i="0"]');
  await p.click('[data-qa="own"][data-i="1"]');
  await p.type('不用列');
  await p.refresh();
  assert.equal(await p.value('.qcard input[data-i="1"]'), '不用列', '自动刷新不冲掉正在写的');
  // 光标离开以后、排队的顺序变了整块重画，答过的也都还在
  await p.run('document.activeElement.blur()');
  w.store.set('paios/queue/k0', { ...w.store.get('paios/queue/k2'), id: 'k0', order: 0 });
  await p.refresh();
  await p.until('重画过了', async () => /托管队列第 2 件/.test(await p.text('.queue')));
  assert.equal(await p.value('.qcard input[data-i="1"]'), '不用列');
  assert.equal(await p.run(`document.querySelector('[data-qa="rec"][data-i="0"]').getAttribute('aria-pressed')`), 'true');
  await p.click('[data-qa="save"]');
  await p.until('都定好了', async () => /都定好了/.test(await p.text('#s3live')));
  assert.equal(w.store.get('paios/queue/k1').answers, '问：清掉的范围包不包括还没合并的分支？\n答：按推荐：不包括\n\n问：清完要不要列一份清单？\n答：不用列');

  await p.click('#acctBtn');
  await p.click('[data-stop]');
  await p.until('先问一句', async () => /确定全部停止/.test(await p.text('#statusPop')));
  assert.equal(w.sent('cancel').length, 0);
  await p.click('[data-stop]');
  await p.until('都停了', async () => /都停了/.test(await p.text('#toast')));
  assert.deepEqual(w.sent('cancel').map(x => x[1]), ['job', 'live']);
  assert.equal(w.store.get('paios/autoloop').on, false);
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
  await p.until('过程', () => p.has('.exec-pill.done'));
  assert.match(await red('#s3 .cb'), /没走审查/);

  await p.click('#waitBtn');
  await p.until('待处理里有它', async () => (await p.text('#waitList')).includes('<img src=x'));
  await p.run('document.body.click()');
  await p.click('[data-work="job"]');
  await p.until('过程页标题照原样显示', async () => (await p.text('.exec-sub')).includes('<img src=x'));
  assert.equal(await p.run('window.hacked ?? null'), null);
  assert.ok(!await p.has('#inj'));
  assert.deepEqual(p.errors, []);
});
