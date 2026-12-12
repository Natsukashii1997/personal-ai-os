// 登记表（docs/DECIDED.md）里锁定的工作台界面，拿真页面去比。基线就是定稿源码 docs/design/workbench-home-b/index.html
// （登记表 2026-12-11「真工作台四页和定稿原封不动」那行）：同一个 Chrome 里先后打开定稿和真页面（真服务、编的 T3 记录），
// 字体、渲染一样，Linux 和 macOS 上都能比，不存截图。登记表里写死的数字另外在真页面上量，防止定稿和真页面被一起改掉。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CHROME, openPage } from './helpers/chrome.mjs';
import { fakeWorkbench } from './helpers/fake-workbench.mjs';
import { diffPng } from './helpers/png.mjs';

const ROOT = path.join(import.meta.dirname, '..');
const DESIGN = path.join(ROOT, 'docs/design/workbench-home-b');
const PUBLIC = path.join(ROOT, 'workbench/public');
const skip = CHROME || process.env.CI ? false : '本机没有 Chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const read = file => fs.readFileSync(file, 'utf8');

// 定稿源码的指纹。定稿只在常浩选定或验收后改（改了同批登记 DECIDED.md），改完把这里换成新指纹
const DESIGN_SHA = {
  'index.html': '2e97cbb6c163eb1317deea063d179485742d82460e8fd830598ee29fdbeeb85f',
  'bg-field.js': '7c3a5987482c3b813bf53601cae016c1a00e88435dc658970b4ae7e970a67a0a',
};

// 样式：定稿里的规则真页面 styles.css 要逐字都有。下面是两边已知的、有理由的不同，多一条少一条都要改这里并写明理由
const ONLY_DESIGN = [
  'html[data-v="a"] .cmp-frame{display:none}', // 定稿同一页面带着没选的 A 版，真页面只有 B 版
  '#s4 .rp-qb p{margin:8px 0 0}', // 真页面同一条加了 text-wrap:pretty（见下面），真数据的长句不在行尾剩一个字
];
const ONLY_REAL = [
  // 真数据的文字比定稿的示例长：断行、截断（#72）
  '#s3 .ad>span{text-wrap:pretty}',
  '#s4 .rp-h :is(h2,span){flex:none;white-space:nowrap}',
  '#s4 .rp-qb p{margin:8px 0 0;text-wrap:pretty}',
  '#s3 .ms-item>span:nth-child(2){white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
  // 左侧栏「结果」「设置」灰着点不了（登记表 2026-12-10 那行）
  '.nav-item[aria-disabled]{cursor:pointer}',
  // 定稿没画的状态：T3 停了、读取中、停下、漏了的步骤、跳过的步骤、拆解后要写理由的答复框（#66）
  '.sys-dot.off{background:var(--stop);box-shadow:none}',
  '#s3 .load{padding:120px 0;text-align:center;color:var(--ink-3)}',
  '#s3 .ms-dot.k-stop::after{background:#e8930c}',
  '#s3 .ms-dot.k-gap{background:none;box-shadow:inset 0 0 0 2px var(--stop)}',
  '#s3 .ms-dot.k-gap::after{display:none}',
  '#s3 .ms-dot.k-skip{background:none;box-shadow:inset 0 0 0 2px #dcdce0}',
  '#s3 .ms-dot.k-skip::after{display:none}',
  '#s3 .ms-item-r.b{color:var(--stop)}',
  '#s3 .stl .cb{color:var(--stop)}',
  '#s3 .cpa .cown{display:none;gap:8px;margin-top:12px}',
  '#s3 .cpa .cown.show{display:flex}',
  '#s3 .cpa .cown input{flex:1;min-width:0;height:36px;padding:0 12px;border:0;border-radius:8px;background:#f0f0f3;font:inherit;color:var(--p-ink)}',
  '#s3 .cpa .cown input:focus{outline:none;box-shadow:0 0 0 1.5px var(--p-ink)}',
];

// 顶层规则逐条拆开（@media 这类连同里面的规则算一条），去掉注释；只改排版不改意思的写法规整成一样：
// 空白压成一个，{ } ; , > 两边和冒号后面的空白去掉，最后一条声明后的分号去掉（选择器里起作用的空格留着）
const tidy = rule => rule.replace(/\s+/g, ' ').replace(/\s*([{};,>])\s*/g, '$1').replace(/:\s+/g, ':').replace(/;}/g, '}').trim();
export function cssRules(text) {
  const out = [];
  let depth = 0, buf = '';
  for (const ch of text.replace(/\/\*[\s\S]*?\*\//g, '')) {
    buf += ch;
    if (ch === '{') depth += 1;
    else if (ch === '}' && --depth === 0) { out.push(tidy(buf)); buf = ''; }
  }
  return out;
}
const designCss = () => [...read(path.join(DESIGN, 'index.html')).matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]).join('\n');

test('定稿源码没变；背景字符和定稿是同一份脚本', () => {
  for (const [name, sha] of Object.entries(DESIGN_SHA)) {
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(DESIGN, name))).digest('hex'), sha, `定稿 ${name} 改了：要常浩选定或验收，登记 DECIDED.md，再换这里的指纹`);
  }
  assert.ok(read(path.join(PUBLIC, 'bg-field.js')) === read(path.join(DESIGN, 'bg-field.js')), '真页面的背景字符 workbench/public/bg-field.js 要和定稿逐字一样');
});

test('样式：定稿的每条规则真页面原样都有，两边的不同只有登记过理由的那几条', () => {
  const design = new Set(cssRules(designCss())), real = new Set(cssRules(read(path.join(PUBLIC, 'styles.css'))));
  assert.ok(design.size > 600, `定稿里只读到 ${design.size} 条规则，读法坏了`);
  assert.deepEqual([...design].filter(r => !real.has(r)).sort(), [...ONLY_DESIGN].sort(), '定稿有、真页面没有（或改了写法）的规则');
  assert.deepEqual([...real].filter(r => !design.has(r)).sort(), [...ONLY_REAL].sort(), '真页面多出来（或改了写法）的规则');
});

test('「全部停止」页面和后台都不留（登记表 2026-12-11）', () => {
  const files = fs.readdirSync(path.join(ROOT, 'workbench'), { recursive: true }).map(String).filter(f => /\.(mjs|js|html|css)$/.test(f));
  assert.ok(files.length > 10);
  for (const f of files) assert.doesNotMatch(read(path.join(ROOT, 'workbench', f)), /全部停止|stop-?all/i, `workbench/${f}`);
});

/* ───── 在浏览器里比 ───── */

const TASK = '工作台按新 PRD 改版：先把工程页四段和顶栏搭起来'; // 定稿模版页引的那句任务，真页面打同一句，引文就一样
const REAL = { 1: '#/', 2: '#/setup', 3: '#/live', 4: '#/dev-ok/report' };
// 截图前两边都藏掉：会动的（背景字符、煤球怪和牌子都是画布，示例文字逐字打出，光标闪）；
// 左上字标落在小数坐标上，圆点边缘的抗锯齿每次加载会差一两个像素（12 次里 2 次），改成比它的源码和坐标
const STILL = 'canvas,#ghost,.caret,.app-ico{visibility:hidden!important}';
// 每个阶段的公共部件：四步切换、右上「待处理」数字圆、左上字标、左下头像 N、顶栏
const PARTS = `(() => { const r = s => { const b = document.querySelector(s).getBoundingClientRect(); return [b.left, b.top, b.width, b.height].map(v => Math.round(v * 10) / 10); };
  return { rail: r('#stepRail'), wait: r('#waitBtn'), logo: r('.app-ico'), me: r('.avatar'), top: r('#toprow'), logoSvg: document.querySelector('.brand-mini').outerHTML,
    railShown: (c => c.visibility === 'visible' && c.opacity === '1' && c.display !== 'none')(getComputedStyle(document.querySelector('#stepRail'))) }; })()`;

async function open(t) {
  const w = await fakeWorkbench(t), p = await openPage(t, { width: 1440, height: 900 });
  const design = async () => { await p.go(pathToFileURL(path.join(DESIGN, 'index.html')).href, `!!document.querySelector('#stepRail')`); await sleep(600); };
  const designStep = async n => { await p.click(`#stepRail button[data-step="${n}"]`); await sleep(900); };
  const realStep = async n => { await p.run(`location.hash = ${JSON.stringify(REAL[n])}`); await p.until(`真页面第 ${n} 步`, () => p.has(`#stepRail button[data-step="${n}"].on`)); await sleep(900); };
  const still = css => p.run(`document.head.insertAdjacentHTML('beforeend', ${JSON.stringify(`<style>${STILL}${css ?? ''}</style>`)})`);
  // 截图前等页面声明的字体逐个加载完（或确认加载失败），再等两帧画完：字体是在线加载的，
  // 只等 document.fonts.ready 不够，晚用到的字重这时才去下载，两边截到的会一边是新字体一边是替补（实测 8 次红 2 次，全局坑 G-11）
  const shot = async () => {
    await p.run(`Promise.all([...document.fonts].map(f => f.load().catch(() => {}))).then(() => document.fonts.ready).then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))`);
    return p.shot();
  };
  return { w, p, design, designStep, realStep, still, shot };
}

test('四个阶段：公共部件和定稿同一坐标，各阶段也不动（登记表 2026-12-10 共用部件、2026-12-11 原封不动）', { skip, timeout: 120_000 }, async t => {
  const { w, p, design, designStep, realStep } = await open(t);
  await design();
  const want = {};
  for (const n of [1, 2, 3, 4]) { await designStep(n); want[n] = await p.run(PARTS); }
  await p.go(w.url);
  await p.click('#ta');
  await p.type(TASK);
  for (const n of [1, 2, 3, 4]) {
    await realStep(n);
    assert.deepEqual(await p.run(PARTS), want[n], `第 ${n} 步的公共部件和定稿不一样`);
    assert.deepEqual(want[n], want[1], `定稿第 ${n} 步的公共部件和第 1 步不在同一处`);
    assert.ok(want[n].railShown, `第 ${n} 步的四步切换要常驻显示（登记表 2026-12-10）`);
  }
});

test('首页、模版页和定稿逐像素一样（藏掉会动的；模版页另藏两处改定过的：在场说明那句、流程图去掉「合并前」）', { skip, timeout: 120_000 }, async t => {
  const { w, p, design, designStep, realStep, still, shot } = await open(t);
  const MODE = '#wfSay,#wfViz{visibility:hidden!important}';
  await design();
  await still(MODE);
  await sleep(300);
  const want1 = await shot();
  await designStep(2);
  const want2 = await shot();
  await p.go(w.url);
  await still(MODE);
  await sleep(300);
  const got1 = await shot();
  await p.click('#ta');
  await p.type(TASK);
  await realStep(2);
  await still(MODE);
  await p.mouse('mouseMoved', { x: 720, y: 880 }); // 定稿那边鼠标最后停在四步上方；挪开，免得悬停样式不同
  await sleep(300);
  const got2 = await shot();
  for (const [name, want, got] of [['首页', want1, got1], ['模版页', want2, got2]]) {
    const d = diffPng(want, got);
    if (d.count) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paios-ui-diff-'));
      fs.writeFileSync(path.join(dir, `${name}-定稿.png`), want);
      fs.writeFileSync(path.join(dir, `${name}-真页面.png`), got);
      assert.fail(`${name}和定稿差 ${d.count} 个像素，范围（左、上、右、下）${d.box ?? d.size}；两张图在 ${dir}`);
    }
  }
});

test('登记表写死的数字，在真页面上量（三个角留白、侧栏、顶栏、输入框、报告框、不用绿色、灰着的入口）', { skip, timeout: 120_000 }, async t => {
  const { w, p } = await open(t);
  await p.go(w.url);
  const m = await p.run(`(() => { const b = s => { const r = document.querySelector(s).getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; }, c = s => getComputedStyle(document.querySelector(s));
    const ico = document.querySelector('.app-ico'), vb = ico.viewBox.baseVal, k = b('.app-ico').width / vb.width;
    return { wait: b('#waitBtn'), me: b('.avatar'), meBg: c('.avatar').backgroundColor, logo: b('.app-ico'), glyph: [b('.app-ico').left - vb.x * k, b('.app-ico').top - vb.y * k],
      side: [b('.side').width, c('.side').backgroundColor, c('.side').borderRightWidth], top: [b('#toprow').height, c('#toprow').position, c('#toprow').top, c('#toprow').backgroundColor, c('#toprow').backdropFilter],
      scroll: c('html').overflowY, box: b('.cmp-surface').width }; })()`);
  // 2026-12-10 三个角：右上数字圆、左下头像 N、左上字标的外沿离窗口边左右 42、上下 40；字标约 49×41；数字圆和 N 都是 28 圆、N 是煤球怪眼睛的黄
  assert.equal(1440 - m.wait.right, 42); assert.equal(m.wait.top, 40); assert.equal(m.wait.width, 28); assert.equal(m.wait.height, 28);
  assert.equal(m.me.left, 42); assert.equal(900 - m.me.bottom, 40); assert.equal(m.me.width, 28); assert.equal(m.meBg, 'rgb(255, 217, 102)');
  assert.ok(Math.abs(m.glyph[0] - 42) < 0.5 && Math.abs(m.glyph[1] - 40) < 0.5, `字标外沿 ${m.glyph}`);
  assert.ok(Math.abs(m.logo.width - 49) < 1 && Math.abs(m.logo.height - 41) < 1, `字标 ${m.logo.width}×${m.logo.height}`);
  // 2026-12-09 侧栏收起 72、透明不加分隔线；2026-12-10 顶栏高 88、透明、不加毛玻璃、吸在 16，滚动条轨道常驻
  assert.deepEqual(m.side, [72, 'rgba(0, 0, 0, 0)', '0px']);
  assert.deepEqual(m.top, [88, 'sticky', '16px', 'rgba(0, 0, 0, 0)', 'none']);
  assert.equal(m.scroll, 'scroll');
  // 2026-12-11 输入框 1240u：1440 宽时 930
  assert.ok(Math.abs(m.box - 930) < 1, `输入框宽 ${m.box}`);
  // 悬停展开到 clamp(190px,14vw,252px)，才有浅灰底
  await p.mouse('mouseMoved', { x: 50, y: 450 });
  await p.until('侧栏展开', async () => (await p.run(`document.querySelector('.side').getBoundingClientRect().width`)) > 200);
  await sleep(400);
  assert.deepEqual(await p.run(`[document.querySelector('.side').getBoundingClientRect().width, getComputedStyle(document.querySelector('.side')).backgroundColor !== 'rgba(0, 0, 0, 0)']`), [201.59375, true]);
  // 2026-12-10「结果」「设置」灰着点不了：点了地址和页面都不变
  const before = await p.run('location.hash');
  for (const i of [0, 1]) {
    await p.run(`(() => { const e = document.querySelectorAll('.nav-item[aria-disabled]')[${i}]; const r = e.getBoundingClientRect(); window.__hit = [r.left + r.width / 2, r.top + r.height / 2]; })()`);
    const [x, y] = await p.run('window.__hit');
    await p.mouse('mouseMoved', { x, y }); await p.mouse('mousePressed', { x, y }); await p.mouse('mouseReleased', { x, y });
  }
  await sleep(300);
  assert.deepEqual(await p.run(`[location.hash, !!document.querySelector('#stepRail button[data-step="1"].on')]`), [before, true]);
  await p.mouse('mouseMoved', { x: 720, y: 600 });

  // 2026-12-10 报告页：920 宽浅灰框；整页不用绿色（文字、底色、边框、图形都算）；滚下去顶栏吸在 16、补白底
  await p.run(`location.hash = '#/dev-ok/report'`);
  await p.until('报告页', () => p.has('#s4.show .rp'));
  await sleep(600);
  const r = await p.run(`(() => { const rp = document.querySelector('#s4 .rp'), green = [];
    const hue = s => { const v = (s.match(/[\\d.]+/g) ?? []).map(Number); if (v.length < 3 || v[3] === 0) return null; const [R, G, B] = v.map(x => x / 255), mx = Math.max(R, G, B), mn = Math.min(R, G, B); if (mx - mn < 0.2) return null; const h = mx === G ? 60 * ((B - R) / (mx - mn) + 2) : mx === R ? 60 * (((G - B) / (mx - mn)) % 6) : 60 * ((R - G) / (mx - mn) + 4); return (h + 360) % 360; };
    for (const e of document.querySelectorAll('#s4 *')) { if (!e.getClientRects().length) continue; const c = getComputedStyle(e);
      for (const k of ['color', 'backgroundColor', 'borderTopColor', 'fill', 'stroke']) { const h = hue(c[k]); if (h !== null && h > 75 && h < 165) green.push(e.tagName + '.' + (e.getAttribute('class') ?? '') + ' ' + k + ' ' + c[k]); } }
    return { width: rp.getBoundingClientRect().width, bg: getComputedStyle(rp).backgroundColor, green }; })()`);
  assert.equal(r.width, 920);
  assert.equal(r.bg, 'rgb(245, 245, 245)');
  assert.deepEqual(r.green, [], '报告页不用绿色');
  await p.run('scrollTo(0, 400)');
  await sleep(500);
  assert.deepEqual(await p.run(`(() => { const e = document.querySelector('#toprow'); return [e.getBoundingClientRect().top, getComputedStyle(e).backgroundColor]; })()`), [16, 'rgb(255, 255, 255)']);
});
