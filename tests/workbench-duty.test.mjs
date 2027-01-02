// 煤球怪值班：牌子、电脑、报告、额度、彩蛋各看哪份真实状态；待机的样子和定稿那只逐像素一致；点它不抢焦点、不挡按钮
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dutyLitter, dutyStatus, firstSeen, freshOf } from '../workbench/public/duty.js';
import { CHROME, openPage } from './helpers/chrome.mjs';
import { fakeWorkbench } from './helpers/fake-workbench.mjs';

const NOW = Date.parse('2026-12-11T08:00:00Z'), ago = h => new Date(NOW - h * 3_600_000).toISOString();
const state = (over = {}) => ({ works: [], waits: [], queue: [], quota: { claude: 60, codex: 60, antigravity: 60 }, hosting: { nightActive: null }, t3: { online: true }, ...over });
const work = over => ({ id: 'w', workflow: 'dev', mode: 'on', outcome: 'run', at: [1, 4], endedAt: null, sign: null, ...over });
const skip = CHROME || process.env.CI ? false : '本机没有 Chrome';

test('值班状态：在跑和等你确认的都算进行中，等你定的数和右上角同一份', () => {
  const s = dutyStatus(state({ works: [work({}), work({ id: 'b', outcome: 'wait' }), work({ id: 'c', outcome: 'done', endedAt: ago(30) })], waits: [1, 2, 3], hosting: { nightActive: { until: 'x' } } }), [], NOW);
  assert.deepEqual(s, { ready: true, run: 2, wait: 3, host: true, low: '', online: true, fresh: '' });
});

test('负责人设置读不了时按默认的 Claude 和 Codex 看额度：别家空着不让它一直瘫着；读不到不算没了', () => {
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

test('第一次读状态失败：不说成没事，也不把看过的报告定成空的；读到以后，已经收工的都当看过', () => {
  assert.equal(dutyStatus(null, []).ready, false);
  const S = state({ works: [work({ id: 'old', outcome: 'done', endedAt: ago(2) }), work({ id: 'live' })] });
  assert.equal(firstSeen(null, null), null);
  assert.deepEqual(firstSeen(null, S), ['old']);
  assert.equal(dutyStatus(S, firstSeen(null, S), NOW).fresh, '', '旧报告不当新的举起来');
  assert.deepEqual(firstSeen([], S), [], '浏览器里记过的照记的来');
  const broken = state({ errors: { t3: '记录读不出来' } });
  assert.equal(firstSeen(null, broken), null, '连上了但记录读失败，也先不定');
  assert.equal(dutyStatus(broken, []).ready, false);
});

test('彩蛋：平时一只都没有；首页上分步推进在做、夜班在跑才出来，报告页上分步推进做完了才出来，别的页没有', () => {
  const at = (page, S = state(), work = null) => dutyLitter({ page, S, work });
  assert.equal(at('home', state({ works: [work({})] })), null);
  const task = work({ id: 't', workflow: 'task', at: [2, 4] }), S = state({ works: [work({}), task] });
  assert.deepEqual(at('home', S), { n: 3, busy: true, text: '分步推进：还剩 3 步' });
  assert.equal(at('home', state({ works: [{ ...task, at: null }] })).n, 1, '还没拆完先来一只');
  assert.equal(at('home', state({ works: [{ ...task, at: [4, 4] }] })).n, 1);
  const night = state({ hosting: { nightActive: { until: 'x' } }, queue: [1, 2, 3, 4] });
  assert.equal(at('home', night).n, 3);
  assert.equal(at('report', S, { ...task, outcome: 'done' }).party, true);
  assert.equal(at('report', S, { ...task, outcome: 'parked' }), null);
  for (const page of ['settings', 'process']) for (const T of [S, night]) assert.equal(at(page, T, task), null);
  // 记录读失败：剩下的是旧的或空的，一只都不出来
  const broken = { errors: { t3: '记录读不出来' } };
  assert.deepEqual([at('home', { ...S, ...broken }), at('home', { ...night, ...broken }), at('report', { ...S, ...broken }, { ...task, outcome: 'done' })], [null, null, null]);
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

test('没事时的动作和彩蛋：怎么演，什么时候不演', { skip }, async t => {
  const w = await fakeWorkbench(t), p = await openPage(t, { motion: true });
  await p.go(w.url);
  // 每 40 毫秒画一格，量框沿以上露出来的部分：几行高、黄眼睛几行、有没有手、头往哪边偏
  const film = await p.run(`(() => {
    const { Sprite, ACTS, DAILY, RARE } = window.MeiqiuDuty, GY = 38, s = new Sprite(), out = { DAILY, RARE, acts: {} };
    for (const k of [...DAILY, ...RARE]) for (const kind of RARE.includes(k) ? [0, 1, 2, 3] : [0]) {
      const l = [];
      for (let t = 0; t < ACTS[k].ms; t += 40) {
        const pose = { sink: 8, clip: GY, pawL: {}, pawR: {}, ...ACTS[k].f(t, { kind }) }, z = (s.draw(pose), s.el.width / 56), d = s.g.getImageData(0, 0, 56 * z, GY * z).data, at = (x, y) => (y * z * 56 * z + x * z) * 4, on = (x, y) => Array.from({ length: z * z }, (_, n) => d[at(x, y) + (n % z + Math.floor(n / z) * 56 * z) * 4 + 3]).some(Boolean), rows = [], eyes = new Set();
        for (let y = 0; y < GY; y += 1) for (let x = 0; x < 56; x += 1) { if (on(x, y)) rows[y] = true; const i = at(x, y); if (d[i] === 255 && d[i + 1] === 217) eyes.add(y); }
        const top = rows.indexOf(true), xs = top < 0 ? [] : [...Array(56).keys()].filter(x => on(x, top));
        l.push({ t, tall: top < 0 ? 0 : GY - top, eyes: eyes.size, hands: !!(pose.pawL || pose.pawR), handsUp: !!(pose.pawL?.y || pose.pawR?.y), side: xs.length ? (xs[0] + xs.at(-1)) / 2 - 27.5 : 0, form: !!pose.form, talk: pose.talk?.[1] ?? '' });
      }
      out.acts[k + kind] = l;
    }
    return out;
  })()`), act = k => film.acts[`${k}0`];
  assert.deepEqual([...film.DAILY].sort(), ['bubble', 'heart', 'hello', 'hide', 'hum', 'laugh', 'love', 'stretch', 'wink'], '日常只有常浩确认留下的 9 个');
  assert.deepEqual([...film.RARE].sort(), ['eared', 'egg', 'stack', 'talk']);

  // 躲猫猫：整只不见 → 只露耳朵尖 → 露出一截眼睛停着看 → 出来
  const phase = act('hide').map(f => (f.tall === 0 ? '没影' : f.eyes === 0 ? '耳朵' : f.tall < 12 ? '偷看' : '出来')), order = phase.filter((x, i) => x !== phase[i - 1]).join('→');
  assert.match(order, /没影→耳朵→偷看→(耳朵→)?没影→.*出来$/);
  assert.ok(phase.filter(x => x === '偷看').length * 40 > 1500, '露着眼睛要停够久才看得到');
  // 笑：一只手都没有，头往两边都晃到
  assert.ok(act('laugh').every(f => !f.hands));
  assert.ok(act('laugh').some(f => f.side < 0) && act('laugh').some(f => f.side > 0));
  // 伸懒腰：手一直按在框沿上，身子先矮后高
  assert.ok(act('stretch').every(f => f.hands && !f.handsUp));
  const tall = act('stretch').map(f => f.tall);
  assert.ok(tall.indexOf(Math.min(...tall)) < tall.indexOf(Math.max(...tall)) && Math.max(...tall) - Math.min(...tall) >= 5);
  // 彩蛋：都变得回来；再高就压到首页标题了
  for (const k of film.RARE) for (const kind of [0, 1, 2, 3]) {
    const l = film.acts[k + kind];
    assert.ok(!l.at(-1).form && !l.at(-1).talk, `${k} 最后变回煤球怪`);
    assert.ok(Math.max(...l.map(f => f.tall)) <= 18, `${k} 不高过 18 格`);
    assert.equal(l.some(f => f.form), !['talk', 'stack'].includes(k));
  }

  // 自己拨钟，没事时走一个小时、其余走 20 分钟：没事时三样彩蛋和出来溜达都见得到，从不撞在一起；有活、在写字时一样都不出
  const day = (S, draft, minutes = 20) => p.run(`(() => {
    const real = [window.setTimeout, performance.now], S = ${JSON.stringify({ run: 0, wait: 0, host: false, low: '', online: true, fresh: '', ...S })}, seen = {}, starts = [];
    let T = real[1].call(performance), next = null, both = 0, was = '';
    window.setTimeout = f => { next = f; return 0; };
    performance.now = () => T;
    try {
      const duty = window.MeiqiuDuty({ page: () => 'home', status: () => S, draft: () => ${draft} });
      for (let i = 0; i < ${minutes} * 60_000 / 83; i += 1) { T += 83; next(); const { act } = duty.state, rare = window.MeiqiuDuty.RARE.includes(act); if (rare) seen[act] = true; if (duty.kids) seen.tour = true; if (rare && duty.kids) both += 1; if (act !== was && act !== 'stretch' && (rare || window.MeiqiuDuty.DAILY.includes(act))) starts.push(T); was = act; }
      duty.host.remove();
    } finally { [window.setTimeout, performance.now] = real; }
    return { seen: Object.keys(seen).sort(), both, gap: Math.min(...starts.slice(1).map((t, i) => t - starts[i])), times: starts.length };
  })()`);
  for (const low of ['', 'Codex 额度只剩 10%']) {
    const { seen, both, gap, times } = await day({ low }, false, 60);
    assert.deepEqual([seen, both], [['eared', 'egg', 'stack', 'talk', 'tour'], 0], low ? '额度快没了也照常玩' : '');
    // 克制：两个动作之间至少隔二十多秒，一小时不到一百个
    assert.ok(gap >= 20_000 && times < 100 && times > 20, `最短隔 ${gap} 毫秒，一小时 ${times} 个`);
  }
  assert.deepEqual((await day({ run: 1, low: 'Codex 额度只剩 10%' }, false)).seen.filter(k => k !== 'tour'), []);
  assert.deepEqual((await day({ run: 1 }, false)).seen.filter(k => k !== 'tour'), []);
  assert.deepEqual((await day({}, true)).seen, []);
  assert.deepEqual((await day({ ready: false }, false)).seen, [], '还没读到状态，不当没事');

  // 演到一半来活了、开始写字了，马上收场
  await p.run(`window.S2 = { run: 0, wait: 0, host: false, low: '', online: true, fresh: '' }; window.duty2 = window.MeiqiuDuty({ page: () => 'home', status: () => window.S2 }); void 0`);
  const now = () => p.run('window.duty2.state.act');
  for (const k of ['egg', 'eared']) {
    await p.run(`window.duty2.special('${k}')`);
    await p.run('window.S2 = { ...window.S2, run: 1 }; void 0');
    await p.until(`来活了就变回来：${k}`, async () => await now() !== k, 4500);
    await p.run('window.S2 = { ...window.S2, run: 0 }; void 0');
  }
  await p.run("window.duty2.special('talk')");
  await p.until('冒出气泡', () => p.has('.mq-talk'));
  await p.run("window.duty2.event('type', {})");
  await p.until('一写字气泡就收掉', async () => !await p.has('.mq-talk'), 1500);

  // 额度快没了：平时瘫着，爬起来站直了做，做完瘫回去
  await p.run(`window.tall2 = () => { const c = window.duty2.host.querySelector('canvas'), z = c.width / 56, d = c.getContext('2d').getImageData(18 * z, 0, 20 * z, 38 * z).data; for (let y = 0; y < 38 * z; y += 1) for (let x = 0; x < 20 * z; x += 1) { const i = (y * 20 * z + x) * 4; if (d[i + 3] && d[i] < 70) return 38 - y / z; } return 0; }; window.S2 = { ...window.S2, low: 'Codex 额度只剩 10%' }; void 0`);
  const quiet = () => p.run("!window.duty2.state.act || window.duty2.state.act === 'blink'");
  await p.until('先瘫着', async () => await quiet() && await p.run('window.tall2()') <= 11, 6000);
  await p.run("window.duty2.daily('laugh')");
  await p.until('站直了笑', async () => await now() === 'laugh' && await p.run('window.tall2()') >= 12, 2000);
  await p.until('做完瘫回去', async () => await quiet() && await p.run('window.tall2()') <= 11, 6000);
  assert.ok(await p.run(`(() => {
    const { rise, flop } = window.MeiqiuDuty.ACTS, a = rise.f(0), b = flop.f(flop.ms - 1);
    const puff = ['.......RRRRRRRRRR.......', '....RRRHHHHHHHHBBBRR....', '..RRHHHHHBBBBBBBBBBBRR..', '.RHHHHBBBBBBBBBBBBBBBDR.', '.RHHBBBeebBBBBBeebBBBDDR', 'RRBBBBBeebBBBBBeebBBDDDR', 'RBBBBBBBBBBBBBBBBBBDDDDR', 'RRRRRRRRRRRRRRRRRRRRRRRR'];
    const flat = ['......RRRRRRRRRRRR......', '...RRRHHHHHHHHBBBBBRR...', '..RHHHHHHBBBBBBBBBBBBR..', '.RHHHHBBeebBBBBBeebBBDR.', 'RRHBBBBBeebBBBBBeebBBDDR', 'RBBBBBBBBBBBBBBBBBBDDDDR', 'RRRRRRRRRRRRRRRRRRRRRRRR'];
    return a?.form?.drop === 0 && b?.form?.drop === 0 && JSON.stringify(a.form.map) === JSON.stringify(puff) && JSON.stringify(b.form.map) === JSON.stringify(flat);
  })()`), '爬起来的头一下是微鼓黑泥、瘫回去的最后一下是摊平黑泥，与定稿像素图逐行一致');
  // 演到一半额度变了：恢复了就不白瘫一次，变低了也有过渡
  const rest = async low => {
    await p.run(`window.seen2 = []; clearInterval(window.poll2); window.poll2 = setInterval(() => { const { act } = window.duty2.state; if (act !== window.seen2.at(-1)) window.seen2.push(act); }, 30); window.duty2.daily('laugh')`);
    await p.until('在笑', async () => await now() === 'laugh', 3000);
    await p.run(`window.S2 = { ...window.S2, low: ${JSON.stringify(low)} }; void 0`);
    await p.until('笑完', async () => await now() !== 'laugh', 12_000);
    await p.until('歇下来', quiet, 3000);
    return p.run("window.seen2.includes('flop')");
  };
  assert.equal(await rest(''), false, '额度恢复了，不再瘫');
  assert.equal(await rest('Codex 额度只剩 10%'), true, '中途变低，做完瘫下去');
  // 刚爬起来就来活：后面那段不演了，直接瘫回去
  await p.run("window.seen2 = []; window.duty2.daily('laugh'); window.S2 = { ...window.S2, run: 1 }; void 0");
  await p.until('瘫回去', async () => await p.run("window.seen2.includes('flop')") && await quiet(), 4000);
  assert.equal(await p.run("window.seen2.includes('laugh')"), false);
  await p.run('window.S2 = { ...window.S2, run: 0 }; void 0');
  // 躲到一半来活：马上出来，不用等它躲完
  await p.run("window.duty2.daily('hide')");
  await p.until('躲着', async () => await now() === 'hide', 3000);
  await p.run('window.S2 = { ...window.S2, run: 1 }; void 0');
  await p.until('来活了就出来', async () => await now() !== 'hide', 3500);
  assert.deepEqual(p.errors, []);
});

test('从别的页打开报告：做成了欢呼，没做成耳朵耷拉', { skip }, async t => {
  const w = await fakeWorkbench(t), p = await openPage(t, { motion: true });
  await p.go(`${w.url}#/dev-ok/report`);
  await p.until('报告', () => p.has('#s4.show'));
  await p.run(`window.S2 = { run: 0, wait: 0, host: false, low: '', online: true, fresh: '' }; window.page2 = 'process'; window.duty2 = window.MeiqiuDuty({ page: () => window.page2, status: () => window.S2 }); void 0`);
  for (const [event, act] of [['done', 'cheer'], ['fail', 'droop']]) {
    await p.run("window.page2 = 'process'; void 0");
    await p.until('先在别的页', () => p.run('window.duty2.state.hidden'));
    await p.run(`window.page2 = 'report'; window.duty2.event('${event}')`);
    await p.until(act, async () => await p.run('window.duty2.state.act') === act, 4000);
  }
  assert.deepEqual(p.errors, []);
});

test('空闲时段守岗（早热饮/午蓝杯无蒸汽/晚月灯）与夜班托管（睡帽+月亮）各自画出对应像素道具', { skip }, async t => {
  const w = await fakeWorkbench(t), p = await openPage(t, { motion: false });
  await p.go(w.url);
  const res = await p.run(`(async () => {
    const idle = { run: 0, wait: 0, host: false, low: '', online: true, fresh: '' };
    const snap = async (slot, st) => {
      const d = window.MeiqiuDuty({ page: () => 'home', status: () => st, ambient: true, timeSlot: () => slot });
      for (let k = 0; k < 30; k += 1) {
        await new Promise(r => setTimeout(r, 80));
        if (!d.state.act || d.state.act === 'blink') break;
      }
      const c = d.host.querySelector('canvas'), px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let orange = 0, blue = 0, steam = 0, warmLamp = 0, capSlate = 0, moonGrey = 0;
      for (let i = 0; i < px.length; i += 4) {
        if (!px[i + 3]) continue;
        const [r, g, b] = [px[i], px[i + 1], px[i + 2]];
        if (r === 217 && g === 119 && b === 87) orange += 1;
        if (r === 59 && g === 154 && b === 232) blue += 1;
        if (r === 184 && g === 184 && b === 192) steam += 1;
        if (r === 79 && g === 79 && b === 87) warmLamp += 1;
        if (r === 86 && g === 105 && b === 143) capSlate += 1;
        if (r === 133 && g === 133 && b === 142) moonGrey += 1;
      }
      d.host.remove();
      return { act: d.state.act, orange, blue, steam, warmLamp, capSlate, moonGrey };
    };
    return {
      morning: await snap('morning', idle),
      afternoon: await snap('afternoon', idle),
      night: await snap('night', idle),
      host: await snap('night', { ...idle, host: true }),
    };
  })()`);
  assert.ok(res.morning.orange > 0 && res.morning.steam > 0 && res.morning.blue === 0, `早班画热饮橙色液面与蒸汽：${JSON.stringify(res.morning)}`);
  assert.ok(res.afternoon.blue > 0 && res.afternoon.steam === 0 && res.afternoon.orange === 0, `午班画无蒸汽蓝杯：${JSON.stringify(res.afternoon)}`);
  assert.ok(res.night.warmLamp > 0 && res.night.capSlate === 0, `夜间空闲画月灯、不戴睡帽：${JSON.stringify(res.night)}`);
  assert.ok(res.host.capSlate > 0 && res.host.moonGrey > 0 && res.host.warmLamp === 0, `夜班托管画睡帽与月亮，不叠画台灯：${JSON.stringify(res.host)}`);
  assert.deepEqual(p.errors, []);
});

for (const [width, height] of [[1440, 900], [1280, 800]]) {
  test(`值班 ${width}：只在任务页和报告页；牌子、电脑点得动，戳它不抢输入框焦点`, { skip }, async t => {
    const w = await fakeWorkbench(t), p = await openPage(t, { width, height });
    const say = () => p.run("document.querySelector('.mq-host[data-say]').dataset.say"), kids = () => p.run("document.querySelectorAll('.mq-host:not([data-say])').length");
    const there = () => p.run("(() => { const h = document.querySelector('.mq-host[data-say]'); return !!h && h.isConnected && getComputedStyle(h).display !== 'none'; })()");
    // 煤球怪身体中线、框沿在屏幕上的位置；按实际渲染格宽（unit，工作台为 3px）换算可见像素坐标
    const spotCell = (cx, cy) => p.run(`(() => { const h = document.querySelector('.mq-host[data-say]'), r = h.getBoundingClientRect(), u = h.querySelector('canvas').getBoundingClientRect().width / 56; return { x: r.left + ${cx} * u, y: r.top - ${cy} * u }; })()`);
    const press = async at => { for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await p.mouse(type, at); };
    const nobody = async page => { await p.until(`${page}没有煤球怪`, async () => !await there() && await kids() === 0); await new Promise(r => setTimeout(r, 700)); assert.equal(await there() || await kids() > 0, false, `${page}过一会也不冒出来`); };
    await p.go(w.url);
    assert.equal(await p.run("[...document.querySelectorAll('#stepRail button')].map(b => b.textContent).join()"), '任务,模版,流程,报告');
    await p.until('说出真实状态', async () => /2 件等你定.*2 件进行中/.test(await say()));
    await p.until('任务页：分步推进还剩 3 步，来 3 只', async () => await kids() === 3);

    await p.click('#ta');
    await press(await spotCell(0, 8));
    assert.equal(await p.run('document.activeElement.id'), 'ta', '戳它不抢焦点');
    // 按住牌子不放、按住拖走，都不算点
    const sign = await spotCell(12.5, 16);
    await p.mouse('mouseMoved', sign);
    await p.mouse('mousePressed', sign);
    await new Promise(r => setTimeout(r, 400));
    assert.equal(await p.has('#waitPop.show'), false, '还没松手');
    await p.mouse('mouseMoved', { x: sign.x - 300, y: sign.y - 60 });
    await p.mouse('mouseReleased', { x: sign.x - 300, y: sign.y - 60 });
    await new Promise(r => setTimeout(r, 400));
    assert.equal(await p.has('#waitPop.show'), false, '拖走了再松手');
    // 按在它身上被系统打断（没有松手）以后，键盘按按钮照样管用
    const body = await spotCell(0, 8);
    await p.mouse('mouseMoved', body);
    await p.mouse('mousePressed', body);
    await p.run("dispatchEvent(new PointerEvent('pointercancel', { bubbles: true })); document.querySelector('#waitBtn').click()");
    await p.until('键盘打开待处理', () => p.has('#waitPop.show'));
    await p.mouse('mouseReleased', body);
    await p.run('document.body.click()');
    await p.until('弹层关上', async () => !await p.has('#waitPop.show'));
    await press(await spotCell(12.5, 16));
    await p.until('点可见牌子打开待处理', () => p.has('#waitPop.show'));
    // 1280 宽时弹层正好盖住它，点的是弹层自己，这一条只在 1440 看
    if (width === 1440) await press(await spotCell(0, 8)); else await p.run('document.body.click()');
    await p.until('点它身上，开着的弹层照样关掉', async () => !await p.has('#waitPop.show'));
    // 电脑左侧空白处不误触发跳转
    await press(await spotCell(-25, 3.5));
    await new Promise(r => setTimeout(r, 200));
    assert.equal(await p.has('#s1:not(.done)') && !await p.has('#s3.show'), true, '点电脑外空白处不会跳到流程页');
    await p.run("document.querySelector('#projBtn').click()");
    await p.until('项目弹层开着', () => p.has('#projPop.show'));
    await press(await spotCell(-16.5, 3.5));
    await p.until('跳走了，开着的弹层跟着关', async () => !await p.has('.pop.show'));
    await p.until('点可见电脑去看在跑的那件', async () => /#\/live$/.test(await p.run('location.hash')) && await p.has('#s3 [data-replay]'));
    assert.equal((await p.text('#s3 [data-replay]')).trim(), '重播');
    await nobody('流程页');

    await p.click('#stepRail [data-step="1"]');
    await p.until('回到任务页又出来', there);
    await p.click('#ta');
    await p.type('值班测试');
    await p.mouse('mouseMoved', await spotCell(0, 8));
    await p.until('鼠标停在它身上有提示', () => p.has('.mq-tip.show'));
    await p.run("document.querySelector('#send').click()");
    await p.until('模版页', () => p.has('#s2.show'));
    await p.until('它走了，提示和抓手光标一起收掉', async () => !await p.has('.mq-tip.show') && !await p.run("/mq-/.test(document.documentElement.className)"));
    await p.click('.wfr[data-wf="task"]');
    await nobody('模版页');

    await p.go(`${w.url}#/dev-ok/report`);
    await p.until('报告页有煤球怪', there);
    assert.ok(await p.run(`(() => { const l = document.querySelector('.mq-page'), t = document.querySelector('#toprow'); return l.parentElement === t.parentElement && +getComputedStyle(l).zIndex < +getComputedStyle(t).zIndex; })()`), '往下滚时从顶栏底下过');
    assert.deepEqual(p.errors, []);
  });
}
