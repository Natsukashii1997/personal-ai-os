// 登记表（docs/DECIDED.md）里锁定的工作台界面，拿真页面去比。基线就是定稿源码 docs/design/workbench-home-b/index.html
// （登记表 2026-12-11「真工作台四页和定稿原封不动」那行）：同一个 Chrome 里先后打开定稿和真页面（真服务、编的 T3 记录），
// 字体、渲染一样，Linux 和 macOS 上都能比，不存截图。登记表里写死的数字另外在真页面上量，防止定稿和真页面被一起改掉。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { CHROME, openPage } from './helpers/chrome.mjs';
import { fakeWorkbench } from './helpers/fake-workbench.mjs';
import { imagesReady, safeSrc } from './helpers/image-ready.mjs';
import { diffPng } from './helpers/png.mjs';

const ROOT = path.join(import.meta.dirname, '..');
const DESIGN = path.join(ROOT, 'docs/design/workbench-home-b');
const PUBLIC = path.join(ROOT, 'workbench/public');
const skip = CHROME || process.env.CI ? false : '本机没有 Chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const read = file => fs.readFileSync(file, 'utf8');

// 定稿源码的指纹，连同定稿页面加载的本地脚本：煤球怪 meiqiu.js 是定稿直接引用真页面那一份，
// 两边一起变就比不出来，所以也锁住。定稿只在常浩选定或验收后改（改了同批登记 DECIDED.md），改完把这里换成新指纹
const DESIGN_SHA = {
  'index.html': '7294fa32f37e757b410b549a0f31143b72fc509adecaba7a3509d953a50c9f75',
  'bg-field.js': '231d1095a6ede474f9e20f5c18dd6d165b56e2f23faee68c2c893ff161735fa2',
  '../../../workbench/public/meiqiu.js': 'bfa2881939ec477f6ae36d564c2204d1e829e7b81acac71c1e784cdd78e6bae2',
  'icons/antigravity.png': 'abd500eb79cd70185d526dde9482210ab9e36d17f3fbc1cc55893b0a195891b8',
  'icons/claude.svg': 'fb283bf55ef487b91acba8ed3a9764baa755018bb58427fb28e2348ef171201c',
  'icons/codex.png': '9465540ce08ea4c550e0e254bfb49ff7b582b738bdec0bc04495fdff8f5e9793',
  'icons/gpt.svg': 'a3fd6b45860ad15dab5703bfafdb95d57369569b5bb5b61f746d7aff71177e2f',
};

// 样式：定稿里的规则真页面 styles.css 要逐字都有、先后一样。下面是两边已知的、有理由的不同，按在各自文件里的先后写，
// 每条前面的数字是它前头有几条两边共有的规则（锁住它插在哪：同优先级后写的盖前写的）。多一条、少一条、挪了位置都要改这里并写明理由
const ONLY_DESIGN = [
  [241, 'html[data-v="a"] .cmp-frame{display:none}'], // 定稿同一页面带着没选的 A 版，真页面只有 B 版
  [686, '#s4 .rp-qb p{margin:8px 0 0}'], // 真页面同一处这条加了 text-wrap:pretty（见下面），真数据的长句不在行尾剩一个字
];
const ONLY_REAL = [
  // 真数据的文字比定稿的示例长：断行、截断（#72）
  [526, '#s3 .ad>span{text-wrap:pretty}'],
  [668, '#s4 .rp-h :is(h2,span){flex:none;white-space:nowrap}'],
  [686, '#s4 .rp-qb p{margin:8px 0 0;text-wrap:pretty}'],
  // 以下都追加在样式表最后：「定稿以外只有这几条：真数据里会出现、定稿示例里没有的状态」（#66）
  [795, '.nav-item[aria-disabled]{cursor:pointer}'], // 侧栏「结果」「设置」去掉了链接，手形照定稿留着（登记表 2026-12-10）
  [795, '.sys-dot.off{background:var(--stop);box-shadow:none}'], // T3 停了
  [795, '#s3 .cpa .cown{display:none;gap:8px;margin-top:12px}'], // 拆解后要写理由的答复框
  [795, '#s3 .cpa .cown.show{display:flex}'],
  [795, '#s3 .cpa .cown input{flex:1;min-width:0;height:36px;padding:0 12px;border:0;border-radius:8px;background:#f0f0f3;font:inherit;color:var(--p-ink)}'],
  [795, '#s3 .cpa .cown input:focus{outline:none;box-shadow:0 0 0 1.5px var(--p-ink)}'],
  [795, '#s3 .stl .cb{color:var(--stop)}'], // 漏了的步骤
  [795, '#s3 .ms-dot.k-stop::after{background:#e8930c}'], // 停下
  [795, '#s3 .ms-dot.k-gap{background:none;box-shadow:inset 0 0 0 2px var(--stop)}'],
  [795, '#s3 .ms-dot.k-gap::after{display:none}'],
  [795, '#s3 .ms-dot.k-skip{background:none;box-shadow:inset 0 0 0 2px #dcdce0}'], // 跳过的步骤
  [795, '#s3 .ms-dot.k-skip::after{display:none}'],
  [795, '#s3 .ms-item>span:nth-child(2){white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'],
  [795, '#s3 .ms-item-r.b{color:var(--stop)}'],
  [795, '#s3 .load{padding:120px 0;text-align:center;color:var(--ink-3)}'], // 读取中
  // 报告「怎么做完的」写型号：每个名字占一行，长名和多名用小一号的字（#169，登记表 2026-12-22）
  [795, '#s4 .rp-ln .who>span:last-child{min-width:0}'],
  [795, '#s4 .rp-ln .nm{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'],
  [795, '#s4 .rp-ln .nm.s{font-size:12px;line-height:16px}'],
  // 等你确认的卡片带上背景、依据的文件和会话、点了以后谁接着做（#184，登记表 2026-12-31）
  [795, '#s3 .cpa .cbg{margin:8px 0 0;color:var(--p-sub)}'],
  [795, '#s3 .cpa .csrc{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}'],
  [795, '#s3 .cpa .csrc>*{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 12px;border-radius:8px;background:#f0f0f3;color:var(--p-ink);font-size:13px;text-decoration:none}'],
  [795, '#s3 .cpa .csrc>:hover{background:#e6e6ea}'],
  [795, '#s3 .cpa .cthen{margin:8px 0 0;font-size:13px;color:var(--p-sub)}'],
];

// 顶层规则逐条拆开（@media 这类连同里面的规则算一条），去掉注释；只改排版不改意思的写法规整成一样：
// 空白压成一个，{ } ; , > 两边和冒号后面的空白去掉，最后一条声明后的分号去掉。选择器里起作用的空格留着；
// 引号里的内容（content、url、字体名）原样不动，注释符号、花括号出现在引号里也不算
const tidyBare = t => t.replace(/\s+/g, ' ').replace(/\s*([{};,>])\s*/g, '$1').replace(/:\s+/g, ':');
// 声明里属性名后、冒号前的空白也去掉（冒号后先碰到 ; 或 } 的是声明，先碰到 { 的是选择器，如 a :is(b)）
const tidy = rule => rule.split(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/).map((part, i) => (i % 2 ? part : tidyBare(part))).join('')
  .replace(/([{;][-\w]+) :(?=[^{};]*[;}])/g, '$1:').replace(/;}/g, '}').trim();
export function cssRules(text) {
  const out = [];
  let depth = 0, buf = '', quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (!quote && ch === '/' && text[i + 1] === '*') { i = text.indexOf('*/', i + 2); if (i < 0) break; i += 1; continue; }
    buf += ch;
    if (quote) { if (ch === '\\') buf += text[++i]; else if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '{') depth += 1;
    else if (ch === '}' && --depth === 0) { out.push(tidy(buf)); buf = ''; }
  }
  return out;
}
const designCss = () => [...read(path.join(DESIGN, 'index.html')).matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]).join('\n');

test('定稿源码没变；定稿加载的本地脚本、图标都锁了指纹；真页面的背景字符和图标和定稿是同一份', () => {
  const html = read(path.join(DESIGN, 'index.html'));
  const local = [...html.matchAll(/<script[^>]*\bsrc="([^"]+)"/g), ...html.matchAll(/\bic:'([^']+)'/g)].map(m => m[1]).filter(u => !/^(https?:|data:)/.test(u));
  assert.ok(local.filter(u => u.startsWith('icons/')).length === 4, '定稿引用的执行方图标没读到，写法变了要改这里');
  assert.deepEqual(local.filter(u => !DESIGN_SHA[u]), [], '定稿页面加载了没锁指纹的本地文件');
  for (const [name, sha] of Object.entries(DESIGN_SHA)) {
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(DESIGN, name))).digest('hex'), sha, `定稿 ${name} 改了：要常浩选定或验收，登记 DECIDED.md，再换这里的指纹`);
  }
  for (const f of ['bg-field.js', ...fs.readdirSync(path.join(DESIGN, 'icons')).map(n => `icons/${n}`)]) {
    assert.ok(fs.readFileSync(path.join(PUBLIC, f)).equals(fs.readFileSync(path.join(DESIGN, f))), `真页面的 workbench/public/${f} 要和定稿逐字节一样`);
  }
});

test('样式：定稿的每条规则真页面原样都有、先后顺序也一样，两边的不同只有登记过理由的那几条', () => {
  const design = cssRules(designCss()), real = cssRules(read(path.join(PUBLIC, 'styles.css')));
  assert.ok(design.length > 600, `定稿里只读到 ${design.length} 条规则，读法坏了`);
  // 各自独有的规则：哪几条、先后、前头有几条共有规则，都要和清单一样
  const only = (list, other) => { let n = 0; const out = []; for (const r of list) if (other.includes(r)) n += 1; else out.push([n, r]); return out; };
  assert.deepEqual(only(design, real), ONLY_DESIGN, '定稿有、真页面没有（或改了写法、挪了位置）的规则');
  assert.deepEqual(only(real, design), ONLY_REAL, '真页面多出来（或改了写法、挪了位置）的规则');
  // 同样优先级的两条规则，后写的盖住先写的：共有的规则一条一条按顺序对，重复写一遍也算不同
  const a = design.filter(r => real.includes(r)), b = real.filter(r => design.includes(r));
  const at = a.findIndex((r, i) => r !== b[i]);
  assert.ok(at < 0 && a.length === b.length, `共有的规则第 ${at < 0 ? a.length : at + 1} 条起先后顺序不一样：定稿是「${a[at]?.slice(0, 80)}」，真页面是「${b[at]?.slice(0, 80)}」`);
});

test('样式规整：只改排版的算同一条；引号里的内容、选择器里起作用的空格不动', () => {
  const one = text => { const r = cssRules(text); assert.equal(r.length, 1, text); return r[0]; };
  assert.equal(one('a > b , c { color : red ; }'), one('a>b,c{color:red}'));
  assert.equal(one('/* 注释 */ a{\n  color: red;\n}'), one('a{color:red}'));
  assert.notEqual(one('a::after{content:"A > B"}'), one('a::after{content:"A>B"}'));
  assert.notEqual(one("a{font-family:'Inter  X'}"), one("a{font-family:'Inter X'}"));
  assert.notEqual(one('a :is(b){x:1}'), one('a:is(b){x:1}'));
  assert.notEqual(one('@media x{a :is(b){x:1}}'), one('@media x{a:is(b){x:1}}'));
  assert.notEqual(one('a b{x:1}'), one('ab{x:1}'));
  assert.deepEqual(cssRules('a{content:"/* } */"} b{y:1}'), ['a{content:"/* } */"}', 'b{y:1}']);
});

test('流程页轨道颜色：主线灰、分支靛蓝和定稿一样（第三条线的石板蓝灰真页面还没做，记在 #83）', () => {
  const real = read(path.join(PUBLIC, 'process.js')).match(/const LC = \[([^\]]*)\]/)?.[1];
  const design = read(path.join(DESIGN, 'index.html')).match(/const LC=NL>2\?\[[^\]]*\]:\[([^\]]*)\]/)?.[1];
  assert.ok(real && design, '两边的轨道颜色常量没读到，写法变了要改这里');
  assert.deepEqual(real.split(',').map(x => x.trim().toLowerCase()), design.split(',').map(x => x.trim().toLowerCase()));
});

test('字体链接：真页面引用的在线字体和定稿逐字相同（真页面改成异步挂上，不挡首屏）', () => {
  const links = file => [...read(file).matchAll(/<link\b[^>]*\brel="stylesheet"[^>]*>/g)].map(m => m[0]).filter(l => /fonts\.googleapis\.com/.test(l));
  const href = l => l.match(/href="([^"]+)"/)[1];
  const design = links(path.join(DESIGN, 'index.html')), real = links(path.join(PUBLIC, 'index.html'));
  assert.equal(design.length, 2);
  assert.deepEqual(real.map(href), design.map(href));
  for (const l of real) assert.match(l, /media="print" onload="this\.media='all'"/);
});

test('「全部停止」页面和后台都不留（登记表 2026-12-11）', () => {
  const files = fs.readdirSync(path.join(ROOT, 'workbench'), { recursive: true }).map(String).filter(f => /\.(mjs|js|html|css)$/.test(f));
  assert.ok(files.length > 10);
  for (const f of files) assert.doesNotMatch(read(path.join(ROOT, 'workbench', f)), /全部停止|stop-?all/i, `workbench/${f}`);
});

/* ───── 在浏览器里比 ───── */

const FONT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];
const DIFF_DIR = path.join(os.tmpdir(), 'paios-ui-diff');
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
  const w = await fakeWorkbench(t), p = await openPage(t, { width: 1440, height: 900, offline: FONT_HOSTS });
  const design = async () => { await p.go(pathToFileURL(path.join(DESIGN, 'index.html')).href, `!!document.querySelector('#stepRail')`); await sleep(600); };
  const designStep = async n => { await p.click(`#stepRail button[data-step="${n}"]`); await sleep(900); };
  const realStep = async n => { await p.run(`location.hash = ${JSON.stringify(REAL[n])}`); await p.until(`真页面第 ${n} 步`, () => p.has(`#stepRail button[data-step="${n}"].on`)); await sleep(900); };
  const still = css => p.run(`document.head.insertAdjacentHTML('beforeend', ${JSON.stringify(`<style>${STILL}${css ?? ''}</style>`)})`);
  // 在线字体（Google Fonts）两边都拦掉（FONT_HOSTS），都用同样的替补字体画：开着时每次下载快慢不同，
  // 真页面还是异步挂上字体的，实测同一页面重开 10 次能截出 3 种画面；拦掉后两边各重开 10 次都只有一种。
  // 两边引用的是不是同一套字体，由上面「字体链接」那条逐字比。截图前连拍到前后两张一样才算画完（全局坑 G-11）
  const shot = async (take = () => p.shot()) => {
    let last = await take();
    for (let i = 0; i < 20; i += 1) {
      await sleep(150);
      const next = await take();
      if (next.equals(last)) return next;
      last = next;
    }
    assert.fail('连拍 20 次画面还在变，页面没停下来');
  };
  // 两张图不一样就把两张都存下来，报出差多少、差在哪。每个颜色通道差 8 级以内算一样：圆角边缘的抗锯齿两边会有细微不同，
  // 本机（macOS）画板底部圆角差 1 级，CI（Ubuntu）流程图胶囊圆角差 3～6 级（2026-12-12 CI 附件实测），
  // 改字、改版面差的是几十上百级；只差几级的配色改动由样式规则逐条比兜住，流程图另有逐个节点和连线的几何比对
  // 不一样的先记下、两张图存进 DIFF_DIR（CI 失败时整个目录作为附件上传），全部比完再一起报
  const diffs = [];
  const same = (name, want, got) => {
    const d = diffPng(want, got, { tolerance: 8 });
    if (!d.count) return;
    fs.mkdirSync(DIFF_DIR, { recursive: true });
    const stem = `${name}-${process.pid}-${Date.now()}`;
    fs.writeFileSync(path.join(DIFF_DIR, `${stem}-定稿.png`), want);
    fs.writeFileSync(path.join(DIFF_DIR, `${stem}-真页面.png`), got);
    diffs.push(`${name}和定稿差 ${d.count} 个像素，范围（左、上、右、下）${d.box ?? d.size}；两张图 ${stem}-*.png 在 ${DIFF_DIR}`);
  };
  const allSame = () => assert.deepEqual(diffs, []);
  const settled = async expr => {
    let last = JSON.stringify(await p.run(expr));
    for (let i = 0; i < 20; i += 1) {
      await sleep(150);
      const next = JSON.stringify(await p.run(expr));
      if (next === last) return JSON.parse(next);
      last = next;
    }
    assert.fail('连读 20 次还在变，页面没停下来');
  };
  return { w, p, design, designStep, realStep, still, shot, same, allSame, settled };
}

// 煤球怪（定稿和真页面加载同一份 meiqiu.js，已锁指纹）趴的位置：首页在输入框右上、报告页在报告框右上沿
const MQ = `(() => { const b = document.querySelector('.mq-host')?.getBoundingClientRect(); return b ? [b.left, b.top, b.width, b.height] : null; })()`;
// 示例文字逐字打出，截图时藏掉，这里单独比它从哪起笔、什么字体（宽高随打到第几个字变，不比）
const GHOST = `(() => { const e = document.querySelector('#ghost'), b = e.getBoundingClientRect(), c = getComputedStyle(e);
  return { shown: c.display !== 'none' && c.visibility === 'visible' && c.opacity !== '0', left: b.left, top: b.top, font: [c.fontFamily, c.fontSize, c.fontWeight, c.lineHeight, c.color, c.letterSpacing] }; })()`;

test('四个阶段：公共部件和定稿同一坐标，各阶段也不动（登记表 2026-12-10 共用部件、2026-12-11 原封不动）', { skip, timeout: 120_000 }, async t => {
  const { w, p, design, designStep, realStep } = await open(t);
  await design();
  const want = {};
  for (const n of [1, 2, 3, 4]) { await designStep(n); want[n] = await p.run(PARTS); }
  const wantMq = await p.run(MQ);
  await p.go(w.url);
  await p.click('#ta');
  await p.type(TASK);
  for (const n of [1, 2, 3, 4]) {
    await realStep(n);
    assert.deepEqual(await p.run(PARTS), want[n], `第 ${n} 步的公共部件和定稿不一样`);
    assert.deepEqual(want[n], want[1], `定稿第 ${n} 步的公共部件和第 1 步不在同一处`);
    assert.ok(want[n].railShown, `第 ${n} 步的四步切换要常驻显示（登记表 2026-12-10）`);
  }
  assert.ok(wantMq, '定稿报告页没有煤球怪');
  assert.deepEqual(await p.run(MQ), wantMq, '报告页煤球怪趴的位置和定稿不一样');
});

test('首页和定稿逐像素一样（藏掉会动的）；示例文字、煤球怪的位置单独比', { skip, timeout: 120_000 }, async t => {
  const { w, p, design, still, shot, same, allSame } = await open(t);
  await design();
  const ghost = await p.run(GHOST), mq = await p.run(MQ);
  await still('#bgStatusPill{visibility:hidden!important}');
  const want = await shot();
  await p.go(w.url);
  assert.deepEqual(await p.run(GHOST), ghost, '示例文字的位置、字体和定稿不一样');
  assert.ok(ghost.shown && mq, '定稿首页的示例文字或煤球怪没出来');
  assert.deepEqual(await p.run(MQ), mq, '首页煤球怪趴的位置和定稿不一样');
  // 右下角运行胶囊内容随真实任务变化，截图时藏掉，这里单独核对它落在右下 40px 留白且高度 28px
  assert.deepEqual(await p.run(`(() => { const r = document.querySelector('#bgStatusPill').getBoundingClientRect(); return [1440 - r.right, 900 - r.bottom, r.height]; })()`), [40, 40, 28]);
  await still('#bgStatusPill{visibility:hidden!important}');
  same('首页', want, await shot());
  allSame();
});

// 登记表 2026-12-10 定的：真实工作流没有「合并前」这个确认点（定稿里一次做完、分步推进还画着），
// 「一次做完」在场时那句说明改成「碰到要你选的事才停下问你」（tests/pages.test.mjs 看这句）。别的都照定稿
const MERGE_GONE = {
  dev: { after: 1, t: '合并前', ask: '看审查结果，定合不合' },
  task: { after: 3, t: '合并前', ask: '看审查结果，定合不合' },
};
// 只去掉上面这两个确认点本身：每条恰好一个，别的确认点（含紧急修 Bug 的「合并前」）原样留着
const unmerge = wf => wf.map(x => {
  const gone = MERGE_GONE[x.id];
  if (!gone) return x;
  assert.equal(x.cps.filter(c => isDeepStrictEqual(c, gone)).length, 1, `定稿 ${x.id} 里要抹掉的确认点不是恰好一个`);
  return { ...x, cps: x.cps.filter(c => !isDeepStrictEqual(c, gone)) };
});

// 定稿的脚本包在一个块里，页面外改不到它的数据：读出源码里的 WORKFLOWS，只抹掉那两处「合并前」，
// 另存一份临时副本（加 <base> 让图标、脚本照旧从定稿目录读）。定稿原文件有指纹守着，副本和它只差这一处
function designUnmerged(t) {
  const html = read(path.join(DESIGN, 'index.html')), head = 'const WORKFLOWS=';
  const from = html.indexOf(head) + head.length;
  let depth = 0, to = from;
  for (; to < html.length; to += 1) { if (html[to] === '[') depth += 1; else if (html[to] === ']' && --depth === 0) break; }
  const wf = new Function(`return ${html.slice(from, to + 1)}`)();
  assert.equal(wf.length, 6, '定稿的 WORKFLOWS 没读对');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paios-design-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const copy = path.join(dir, 'index.html');
  fs.writeFileSync(copy, (html.slice(0, from) + JSON.stringify(unmerge(wf)) + html.slice(to + 1)).replace('<head>', `<head><base href="${pathToFileURL(DESIGN).href}/">`));
  return { wf, url: pathToFileURL(copy).href };
}

const TEMPLATE_IMG = '#wfViz img';
const ICON_PATHS = Object.keys(DESIGN_SHA).filter(k => k.startsWith('icons/'));
const DESIGN_ICON_FILES = new Set(ICON_PATHS.map(rel => path.join(DESIGN, rel)));
// 模版流程图图标路径白名单：只对已锁指纹的本项目图标（定稿本地文件、真页面本地服务）写出文件名，未知地址保持默认隐去
export function templateIconPath(side, realUrl) {
  if (side === '定稿') return href => href.startsWith('file:') && (() => { try { return DESIGN_ICON_FILES.has(fileURLToPath(href)); } catch { return false; } })();
  if (side === '真页面') {
    const realIcons = new Set(ICON_PATHS.map(rel => `${new URL(realUrl).origin}/${rel}`));
    return href => realIcons.has(href);
  }
  return () => false;
}

test('模版图标路径核实：本项目四枚图标显示文件名，未知地址和查询串保留隐藏', () => {
  const realUrl = 'http://127.0.0.1:4317/';
  const showDesign = templateIconPath('定稿', realUrl), showReal = templateIconPath('真页面', realUrl);
  const designGpt = pathToFileURL(path.join(DESIGN, 'icons/gpt.svg')).href;
  assert.equal(safeSrc(`${realUrl}icons/gpt.svg`, showReal), 'http://127.0.0.1:4317/icons/gpt.svg');
  assert.equal(safeSrc(`${realUrl}icons/gpt.svg?sig=SECRET`, showReal), 'http://127.0.0.1:4317/icons/gpt.svg?…（查询串已隐去）');
  assert.equal(safeSrc(designGpt, showDesign), designGpt);
  assert.equal(safeSrc(`${realUrl}icons/other.svg`, showReal), 'http://127.0.0.1:4317/…（路径已隐去）');
  assert.equal(safeSrc('https://cdn.example/icons/gpt.svg', showReal), 'https://cdn.example/…（路径已隐去）');
  assert.equal(safeSrc(designGpt, showReal), 'file:///…（路径已隐去）');
  assert.equal(safeSrc(`${realUrl}icons/gpt.svg`, showDesign), 'http://127.0.0.1:4317/…（路径已隐去）');
  assert.equal(safeSrc(pathToFileURL(path.join(DESIGN, 'icons/other.svg')).href, showDesign), 'file:///…（路径已隐去）');
});

test('模版页：六条工作流的清单和流程图，在场、托管两种都和定稿逐像素一样；定稿只抹平登记过的「合并前」', { skip, timeout: 240_000 }, async t => {
  const { w, p, designStep, realStep, still, shot, same, allSame, settled } = await open(t);
  const { wf: designWf, url } = designUnmerged(t);
  await p.go(w.url);
  const realWf = JSON.parse(await p.run(`import('/workflows.js').then(m => JSON.stringify(m.WORKFLOWS))`));
  // 数据：定稿去掉那两处「合并前」，执行方 ag 写全名，就和真页面一字不差
  const fixed = unmerge(designWf).map(x => ({ ...x, flow: x.flow.map(col => col.map(n => ({ ...n, a: n.a === 'ag' ? 'antigravity' : n.a }))) }));
  assert.deepEqual(realWf, fixed);
  assert.equal(realWf.length, 6);

  const shots = async side => {
    const out = {}, say = {}, geo = {}, flow = {};
    const showPath = templateIconPath(side, w.url);
    // 跟着真数据变的两处藏掉（占的位置留着，四周版面照比），另比它们的位置和字体：托管时的睡前预检问题卡、
    // 底部「几点开始、最晚到几点」。这两处的真数据由 tests/pages.test.mjs 核对
    await still('#host,#footHint,#whenBtn{visibility:hidden!important}');
    for (const x of realWf) for (const m of ['on', 'host']) {
      const mode = m === 'on' ? '在场' : '托管';
      const k = `${x.name}-${mode}`;
      await p.click(`.wfr[data-wf="${x.id}"]`);
      await p.click(`.mode-opt[data-m="${m}"]`);
      // 真页面点「托管」会弹出选时间，先收起来再比；弹层由 tests/pages.test.mjs 实际点
      await p.run('document.body.click()');
      await sleep(400);
      // 流程图尺寸变了以后靠 ResizeObserver 异步重排，机器忙时 400 毫秒还没排完：连读到前后两次一样才算数
      [say[k], geo[k], flow[k]] = await settled(`[document.querySelector('#wfSay').textContent, ${HIDDEN_GEO}, ${FLOW_GEO}]`);
      // 「一次做完」在场那句是改定过的（两边原文不同），两边换成同一个占位字再截，版面照比
      if (x.id === 'dev' && m === 'on') await p.run(`document.querySelector('#wfSay').textContent = '占位'`);
      out[k] = await shot(async () => {
        try {
          return (await imagesReady(p, TEMPLATE_IMG, { showPath, capture: () => p.shot() })).frame;
        } catch (err) {
          throw new Error(`${side} 模版页 ${k}：${err.message}`, { cause: err });
        }
      });
    }
    return { out, say, geo, flow };
  };
  await p.go(url, `!!document.querySelector('#stepRail')`);
  await sleep(600);
  await designStep(2);
  const want = await shots('定稿');
  await p.go(w.url);
  await p.click('#ta');
  await p.type(TASK);
  await realStep(2);
  const got = await shots('真页面');
  assert.equal(Object.keys(got.out).length, 12);
  for (const k of Object.keys(want.out)) same(`模版页 ${k}`, want.out[k], got.out[k]);
  allSame();
  assert.deepEqual(got.say, { ...want.say, '一次做完-在场': '碰到要你选的事才停下问你' }, '说明句除了登记过的那一句都要和定稿一样');
  assert.deepEqual(got.geo, want.geo, '藏起来的两处（预检问题卡、底部提示）位置和字体要和定稿一样');
  for (const [k, f] of Object.entries(want.flow)) assert.ok(f.nodes.length >= 3 && f.lines.length >= 2, `定稿 ${k} 的流程图没读到节点或连线`);
  assert.deepEqual(got.flow, want.flow, '流程图的节点、确认点、连线要和定稿一样（位置精确到 0.01 像素）');
});

// 流程图逐个比：每颗胶囊、每个确认点的文字和位置，每条连线的路径、颜色，不受抗锯齿影响
const FLOW_GEO = `(() => { const r = v => Math.round(v * 100) / 100, box = e => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.width, b.height].map(r); };
  return { nodes: [...document.querySelectorAll('#wfViz .cap, #wfViz .cq')].map(e => [e.className, e.textContent.trim(), ...box(e)]),
    lines: [...document.querySelectorAll('#wfViz path')].map(e => { const c = getComputedStyle(e); return [e.getAttribute('class'), e.getAttribute('d') ?? e.getTotalLength().toFixed(2), c.stroke, c.strokeWidth, c.fill]; }) }; })()`;

// 模版页藏起来的两处，内容跟真数据走、不比，比摆放和字体：底部提示比左边、底边、宽度；
// 预检问题卡的上下位置随问题有几行、有没有按钮变（定稿示例两行带按钮，夹具里没有问题），只比左边和宽度
const HIDDEN_GEO = `['#host', '#footHint', '#whenBtn'].map(s => { const e = document.querySelector(s), b = e.getBoundingClientRect(), c = getComputedStyle(e);
  return [s, c.display, b.left, s === '#host' ? null : b.bottom, s === '#whenBtn' ? null : b.width, c.fontFamily, c.fontSize, c.fontWeight, c.color]; })`;

// 在页面里跑：报告页所有看得见的元素（连同 ::before、::after）用到的颜色里，有没有绿色。
// 绿色 = HSL 色相 75～165、饱和度 ≥ 0.25、明度在 0.08～0.97 之间（太黑太白看不出颜色）
function findGreen() {
  // 任何写法的颜色（rgb、oklch、lab、color() 等）画到 1×1 画布上读回实际的 RGB 再判
  const pen = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const rgb = col => { pen.clearRect(0, 0, 1, 1); pen.fillStyle = '#000'; pen.fillStyle = col; pen.fillRect(0, 0, 1, 1); return [...pen.getImageData(0, 0, 1, 1).data]; };
  const green = (col) => {
    const v = rgb(col);
    if (v[3] === 0) return false;
    const [R, G, B] = v.slice(0, 3).map(x => x / 255), mx = Math.max(R, G, B), mn = Math.min(R, G, B), d = mx - mn, l = (mx + mn) / 2;
    if (!d || l < 0.08 || l > 0.97 || d / (1 - Math.abs(2 * l - 1)) < 0.25) return false;
    const h = ((mx === G ? 60 * ((B - R) / d + 2) : mx === R ? 60 * (((G - B) / d) % 6) : 60 * ((R - G) / d + 4)) + 360) % 360;
    return h > 75 && h < 165;
  };
  const PROPS = ['color', 'backgroundColor', 'backgroundImage', 'borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor', 'outlineColor', 'boxShadow', 'textShadow', 'textDecorationColor', 'fill', 'stroke'];
  const out = [];
  for (const e of [document.querySelector('#s4'), ...document.querySelectorAll('#s4 *')]) {
    if (!e.getClientRects().length) continue;
    for (const pseudo of [null, '::before', '::after']) {
      const c = getComputedStyle(e, pseudo);
      if (pseudo && ['none', 'normal'].includes(c.content)) continue;
      for (const k of PROPS) for (const col of String(c[k]).match(/\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*(?:\([^()]*\)[^()]*)*\)/g) ?? []) if (green(col)) out.push(`${e.tagName}.${e.getAttribute('class') ?? ''}${pseudo ?? ''} ${k} ${col}`);
    }
  }
  const rp = document.querySelector('#s4 .rp');
  return { width: rp.getBoundingClientRect().width, bg: getComputedStyle(rp).backgroundColor, green: out };
}

// 在页面里跑：点之前先确认这个坐标真的落在要点的入口上（没被别的东西挡住）
// 入口上不能带链接、新窗口目标、点击处理（带了就可能开新标签，原页面的地址却不变）
const RESULTS = `[...document.querySelectorAll('button#navResults[aria-haspopup="dialog"]:enabled')].map(e => { const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; return { x, y, hit: e.contains(document.elementFromPoint(x, y)), text: e.textContent.trim(), link: [e.getAttribute('href'), e.getAttribute('target'), e.getAttribute('onclick')] }; })`;
// 点前点后：完整地址、页面是不是重新载入过（timeOrigin 会变）、打开的弹层、所在步骤
const STATE = `[location.href, performance.timeOrigin, [...document.querySelectorAll('.show, [aria-expanded="true"], [open]')].map(e => e.id || e.className).sort().join('|'), document.querySelector('#stepRail .on')?.dataset.step]`;

test('登记表写死的数字，在真页面上量（三个角留白、侧栏、顶栏、输入框、报告框、不用绿色、结果和设置入口）', { skip, timeout: 120_000 }, async t => {
  const { w, p } = await open(t);
  await p.go(w.url);
  const m = await p.run(`(() => { const b = s => { const r = document.querySelector(s).getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; }, c = s => getComputedStyle(document.querySelector(s));
    const ico = document.querySelector('.app-ico'), vb = ico.viewBox.baseVal, k = b('.app-ico').width / vb.width;
    return { wait: b('#waitBtn'), me: b('.avatar'), meBg: c('.avatar').backgroundColor, logo: b('.app-ico'), glyph: [b('.app-ico').left - vb.x * k, b('.app-ico').top - vb.y * k],
      side: [b('.side').width, c('.side').backgroundColor, c('.side').borderRightWidth], top: [b('#toprow').height, c('#toprow').position, c('#toprow').top, c('#toprow').backgroundColor, c('#toprow').backdropFilter],
      scroll: c('html').overflowY, box: b('.cmp-surface').width }; })()`);
  // 2026-12-18 四个角统一 40px 留白 + 新建筑方框字标约 52×37（外沿左 40 / 上 40）并收起常驻三枚侧栏图标；数字圆和 N 都是 28 圆、N 是煤球怪眼睛的黄
  assert.equal(1440 - m.wait.right, 40); assert.equal(m.wait.top, 40); assert.equal(m.wait.width, 28); assert.equal(m.wait.height, 28);
  assert.equal(m.me.left, 40); assert.equal(900 - m.me.bottom, 40); assert.equal(m.me.width, 28); assert.equal(m.meBg, 'rgb(255, 217, 102)');
  assert.ok(Math.abs(m.glyph[0] - 40) < 0.5 && Math.abs(m.glyph[1] - 40) < 0.5, `字标外沿 ${m.glyph}`);
  assert.ok(Math.abs(m.logo.width - 52) < 1 && Math.abs(m.logo.height - 37) < 1, `字标 ${m.logo.width}×${m.logo.height}`);
  // 2026-12-09 侧栏收起 72、透明不加分隔线；2026-12-10 顶栏高 88、透明、不加毛玻璃、吸在 16，滚动条轨道常驻
  assert.deepEqual(m.side, [72, 'rgba(0, 0, 0, 0)', '0px']);
  assert.deepEqual(m.top, [88, 'sticky', '16px', 'rgba(0, 0, 0, 0)', 'none']);
  assert.equal(m.scroll, 'scroll');
  // 2026-12-11 输入框 1240u：1440 宽时 930
  assert.ok(Math.abs(m.box - 930) < 1, `输入框宽 ${m.box}`);
  // 2026-12-18 悬停展开到 clamp(224px,16vw,256px)，才有浅灰底
  await p.mouse('mouseMoved', { x: 50, y: 450 });
  await p.until('侧栏展开', async () => (await p.run(`document.querySelector('.side').getBoundingClientRect().width`)) > 220);
  await sleep(400);
  assert.deepEqual(await p.run(`[document.querySelector('.side').getBoundingClientRect().width, getComputedStyle(document.querySelector('.side')).backgroundColor !== 'rgba(0, 0, 0, 0)']`), [230.390625, true]);
  // 2026-12-15 启用「结果」。两个入口都在原页开弹窗，关闭后地址、弹层和步骤复原。
  const spots = await p.run(RESULTS);
  assert.deepEqual(spots.map(x => [x.text, x.hit, x.link]), [['结果', true, [null, null, null]]]);
  const before = await p.run(STATE);
  for (const { x, y } of spots) { await p.mouse('mouseMoved', { x, y }); await p.mouse('mousePressed', { x, y }); await p.mouse('mouseReleased', { x, y }); }
  await p.until('真实结果已打开', () => p.has('#results[open] .result-stats'));
  await p.click('#results [data-close]');
  await p.until('关闭结果回到原页', async () => !await p.has('#results'));
  assert.deepEqual(await p.run(STATE), before);
  await p.click('#navSettings');
  await p.until('真实设置已打开', () => p.has('#standards[open] [data-kind="task"]'));
  await p.click('#standards [data-do="close"]');
  await p.until('关闭后返回原页', async () => !await p.has('#standards'));
  assert.deepEqual(await p.run(STATE), before);
  await p.mouse('mouseMoved', { x: 720, y: 600 });

  // 2026-12-10 报告页：920 宽浅灰框；整页不用绿色（文字、底色、边框、图形都算）；滚下去顶栏吸在 16、补白底
  await p.run(`location.hash = '#/dev-ok/report'`);
  await p.until('报告页', () => p.has('#s4.show .rp'));
  await sleep(600);
  const r = await p.run(`(${findGreen})()`);
  assert.equal(r.width, 920);
  assert.equal(r.bg, 'rgb(245, 245, 245)');
  assert.deepEqual(r.green, [], '报告页不用绿色');
  await p.run('scrollTo(0, 400)');
  await sleep(500);
  assert.deepEqual(await p.run(`(() => { const e = document.querySelector('#toprow'); return [e.getBoundingClientRect().top, getComputedStyle(e).backgroundColor]; })()`), [16, 'rgb(255, 255, 255)']);
});
