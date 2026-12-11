// 煤球怪值班：牌子、电脑、报告、额度、彩蛋各看哪份真实状态；待机的样子和定稿那只逐像素一致；点它不抢焦点、不挡按钮
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dutyLitter, dutyStatus, freshOf } from '../workbench/public/duty.js';
import { CHROME, openPage } from './helpers/chrome.mjs';
import { fakeWorkbench } from './helpers/fake-workbench.mjs';

const NOW = Date.parse('2026-12-11T08:00:00Z'), ago = h => new Date(NOW - h * 3_600_000).toISOString();
const state = (over = {}) => ({ works: [], waits: [], queue: [], quota: { claude: 60, codex: 60, antigravity: 60 }, hosting: { nightActive: null }, t3: { online: true }, ...over });
const work = over => ({ id: 'w', workflow: 'dev', mode: 'on', outcome: 'run', at: [1, 4], endedAt: null, sign: null, ...over });
const skip = CHROME || process.env.CI ? false : '本机没有 Chrome';

test('值班状态：在跑和等你确认的都算进行中，等你定的数和右上角同一份', () => {
  const s = dutyStatus(state({ works: [work({}), work({ id: 'b', outcome: 'wait' }), work({ id: 'c', outcome: 'done', endedAt: ago(30) })], waits: [1, 2, 3], hosting: { nightActive: { until: 'x' } } }), [], NOW);
  assert.deepEqual(s, { run: 2, wait: 3, host: true, low: '', online: true, fresh: '' });
});

test('额度快没了只看 Claude 和 Codex：别家空着不让它一直瘫着；读不到不算没了', () => {
  const low = quota => dutyStatus(state({ quota }), [], NOW).low;
  assert.equal(low({ claude: 24, codex: 18, antigravity: 1 }), '');
  assert.equal(low({ claude: 8, codex: 60, antigravity: 90 }), 'Claude 额度只剩 8%');
  assert.equal(low({ claude: null, codex: 0, antigravity: null }), 'Codex 额度只剩 0%');
});

test('没看过的报告：一天以内、没签收、没打开过、不是自己停掉的，取最新一份', () => {
  const works = [work({ id: 'old', outcome: 'done', endedAt: ago(25) }), work({ id: 'stop', outcome: 'stop', endedAt: ago(1) }), work({ id: 'signed', outcome: 'done', endedAt: ago(1), sign: 'pass' }), work({ id: 'bad', outcome: 'parked', endedAt: ago(3) }), work({ id: 'good', outcome: 'done', endedAt: ago(2) })];
  assert.equal(freshOf(works, [], NOW).id, 'good');
  assert.equal(dutyStatus(state({ works }), [], NOW).fresh, 'ok');
  assert.equal(dutyStatus(state({ works }), ['good'], NOW).fresh, 'fail');
  assert.equal(freshOf(works, ['good', 'bad'], NOW), null);
});

test('彩蛋：平时一只都没有；几条线同时做的工作流、分步推进在做、夜班在跑才出来', () => {
  const at = (page, over = {}, S = state()) => dutyLitter({ page, S, wf: 'dev', work: null, ...over });
  assert.equal(at('home', {}, state({ works: [work({})] })), null);
  assert.equal(at('settings'), null);
  assert.deepEqual([at('settings', { wf: 'task' }).n, at('settings', { wf: 'research' }).n], [2, 3]);
  const task = work({ id: 't', workflow: 'task', at: [2, 4] }), S = state({ works: [work({}), task] });
  assert.deepEqual(at('home', {}, S), { n: 3, busy: true, text: '分步推进：还剩 3 步' });
  assert.equal(at('process', { work: task }, S).n, 3);
  assert.equal(at('process', { work: work({}) }, S), null, '看的是一次做完的那件就不出来');
  assert.equal(at('home', {}, state({ works: [{ ...task, at: null }] })).n, 1, '还没拆完先来一只');
  assert.equal(at('home', {}, state({ works: [{ ...task, at: [4, 4] }] })).n, 1);
  const night = state({ hosting: { nightActive: { until: 'x' } }, queue: [1, 2, 3, 4] });
  assert.deepEqual([at('home', {}, night).n, at('settings', {}, night)], [3, null]);
  assert.equal(at('report', { work: { ...task, outcome: 'done' } }).party, true);
  assert.equal(at('report', { work: { ...task, outcome: 'parked' } }), null);
});

// 定稿那只（2026-12-09 选 B）待机时的 26×26 格：. 空 R 最外圈 H 亮面 B 身子 D 下沿 Y 眼睛 W 眼睛高光。改形象要常浩点头，这里先红
const LOOK = `
..........................
..........................
..........................
..........................
......RR..........RR......
.....RHHR........RBBR.....
.....RHHHRRRRRRRRBBBR.....
.....RHHHHHHHHHBBBBBR.....
.....RHHHHHHHHBBBBBBR.....
.....RHHHHHHHBBBBBBBR.....
....RHHHHHHHBBBBBBBBBR....
....RHHHWYHBBBBWYBBBBR....
...RHHHHYYBBBBBYYBBBBBR...
...RHHHHYYBBBBBYYBBBBBR...
...RHHHHYYBBBBBYYBBBBBR...
...RHHHBBBBBBBBBBBBBBBR...
...RHHBBBBBBBBBBBBBBBBR...
...RHBBBBBBBBBBBBBBBBBR...
....RBBBBBBBBBBBBBBBBR....
....RRDDDDDDDDDDDDDDRR....
......RRRRDDDDDDRRRR......
..........RRRRRR..........
..........................
..........................
..........................
..........................`.trim();

test('待机的长相：轮廓、明暗、眼睛和定稿那只逐格一致', { skip }, async t => {
  const w = await fakeWorkbench(t), p = await openPage(t);
  await p.go(w.url);
  const now = await p.run(`(() => {
    const s = new window.MeiqiuDuty.Sprite(), name = { '10,11,14': 'R', '58,64,75': 'H', '31,35,43': 'B', '18,20,25': 'D', '255,217,102': 'Y', '255,244,200': 'W' };
    s.draw({});
    const d = s.g.getImageData(15, 16, 26, 26).data;
    return Array.from({ length: 26 }, (_, y) => Array.from({ length: 26 }, (_, x) => { const i = (y * 26 + x) * 4; return d[i + 3] ? name[[d[i], d[i + 1], d[i + 2]].join()] ?? '?' : '.'; }).join('')).join('\\n');
  })()`);
  assert.equal(now, LOOK);
});

for (const [width, height] of [[1440, 900], [1280, 800]]) {
  test(`值班 ${width}：牌子、电脑点得动，戳它不抢输入框焦点，四页都不挡按钮，彩蛋跟着工作流来去`, { skip }, async t => {
    const w = await fakeWorkbench(t), p = await openPage(t, { width, height });
    const say = () => p.run("document.querySelector('.mq-host[data-say]').dataset.say"), kids = () => p.run("document.querySelectorAll('.mq-host:not([data-say])').length");
    // 煤球怪身体中线、框沿在屏幕上的位置；点的位置按它量
    const spot = (dx, dy) => p.run(`(() => { const r = document.querySelector('.mq-host[data-say]').getBoundingClientRect(); return { x: r.left + ${dx}, y: r.top - ${dy} }; })()`);
    const press = async at => { for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await p.mouse(type, at); };
    await p.go(w.url);
    await p.until('说出真实状态', async () => /2 件等你定.*2 件进行中/.test(await say()));
    await p.until('首页：分步推进还剩 3 步，来 3 只', async () => await kids() === 3);

    await p.click('#ta');
    await press(await spot(0, 30));
    assert.equal(await p.run('document.activeElement.id'), 'ta', '戳它不抢焦点');
    await press(await spot(54, 70));
    await p.until('点牌子打开待处理', () => p.has('#waitPop.show'));
    await p.run('document.body.click()');

    await p.click('#ta');
    await p.type('值班测试');
    await p.click('#send');
    await p.until('设置页', () => p.has('#s2.show'));
    await p.click('.wfr[data-wf="dev"]');
    await p.until('一次做完：小的都回去', async () => await kids() === 0);
    await p.click('.wfr[data-wf="task"]');
    await p.until('分步推进：两条线来 2 只', async () => await kids() === 2);

    await press(await spot(-68, 12));
    await p.until('点电脑去看在跑的那件', async () => /#\/live$/.test(await p.run('location.hash')) && await p.has('#s3 [data-replay]'));
    await p.until('过程页：一次做完没有小的', async () => await kids() === 0);
    // 它的身子、牌子、电脑都不压在按钮上
    assert.equal(await p.run(`(() => {
      const at = document.querySelector('.mq-host[data-say]').getBoundingClientRect(), hit = new Set();
      // 电脑、身子、牌子三块，隔几个像素看一眼底下露着的是不是按钮（滚到顶栏底下的不算）
      for (const [l, r, h] of [[-92, -44, 28], [-42, 42, 56], [34, 74, 82]]) for (let x = l; x <= r; x += 4) for (let y = 2; y <= h; y += 4) { const b = document.elementFromPoint(at.left + x, at.top - y)?.closest('button,a'); if (b) hit.add(b.textContent); }
      return [...hit].join();
    })()`), '', '过程页不压按钮');
    assert.deepEqual(p.errors, []);
  });
}
