// 通用规则检查：只查机器能判定的几条（AGENTS.md「规则」；全局坑 G-02、G-07、G-08；LESSONS「升级」行；大改动的改前改后对照；新加的窄屏写法）。项目长出自己的硬规矩、且能机检的，照 RULES 的样子往下加。
// 只认 Node / 前端项目的写法，别的技术栈按需改。用法：node scripts/check-rules.mjs；tests/check-rules.test.mjs 也会跑。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RULES = {
  listen: '本机服务只监听 127.0.0.1（AGENTS.md 规则）',
  deps: '依赖只许 ALLOWED_DEPS 里的；要加依赖，先改 scripts/check-rules.mjs 的 ALLOWED_DEPS，并在交接里说明理由（AGENTS.md 规则）',
  time: '页面上的时间经统一的格式化函数按北京时间显示，不直接截取 ISO 字符串（全局坑 G-02）；截取的确实是北京时间字符串时，在行内注释写「北京时间」',
  origin: '开了本机服务的入口要校验来源（Host 是本机、Origin 同源）再处理写请求，只监听 127.0.0.1 挡不住浏览器里的任意网页（全局坑 G-07）；校验放在别的文件时，在 listen 那一行注释写「来源校验见 xxx」',
  optvar: '带 set -u 的脚本里，可选开关要写成 ${X:-}，裸引用在变量没设时会让整段退出（全局坑 G-08）',
  lessons: 'docs/LESSONS.md 每条坑都要有「- 升级：」一行，开头是〔结构〕〔机检〕〔体检〕〔文字〕〔提醒〕之一，后面写状态和去处，如「- 升级：〔提醒〕未升级。」「- 升级：〔机检〕已升级（2026-11-18，#12）：scripts/check-rules.mjs 的 xx 规则」；层级怎么选见全局 LESSONS「怎么升级」',
  desktop: '产品界面只做电脑版（全局规则「产品界面只做电脑版」）：不新加窄屏断点、先手机后电脑的类、汉堡菜单和底部标签栏。常浩点名要手机版的页面，在那一行注释写「手机版已点名」；已有的响应式代码不动，这条只查本分支新加的行',
  nobase: '找不到本分支的起点：origin/main 存在，但和 HEAD 没有共同提交（常见于浅克隆，或远端历史被改写）。只看本分支改动的两项检查（只做电脑版、改前改后对照）没法执行，不能当成通过；浅克隆的先 git fetch --unshallow 再重跑',
  bigchange: '一次改动 100 个文件及以上（当前分支相对 origin/main，含未提交和未跟踪的），CURRENT.md 的交接里要新增一节「### 改前改后功能对照」：逐项写原有功能、改后还在不在、怎么核对的（docs/templates/handoff.md）',
};
// 要扫的源码目录，按项目结构改；不存在的目录跳过
const SCAN = ['src', 'server', 'workbench'];
// 要扫的 shell 脚本目录（G-08）
const SCAN_SH = ['scripts', 'bin'];
const EXTS = ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx'];
// 截取 *At 字段当日期时间显示，或把 ISO 的 T 换成空格：多半把 UTC 当成了北京时间
const TIME = [/\b\w*(?:At|_at)\.slice\(\s*(?:0\s*,\s*1[06]|5\s*,\s*16|11\s*,\s*16)\s*\)/, /\.replace\(\s*["']T["']\s*,\s*["'] ["']\s*\)/];
const TIME_OK = /\/[/*]\s*北京时间/;
const LISTEN_OK = /\.listen\(\s*[\w.]+\s*,\s*['"]127\.0\.0\.1['"]/;
// 同一文件里有这些写法之一，就当做了来源校验（G-07）
const ORIGIN_OK = /headers\s*(?:\.\s*(?:origin|host)\b|\[\s*['"](?:origin|host)['"]\s*\])|getHeader\(\s*['"](?:origin|host)['"]|来源校验见/i;
// set -u / set -eu / set -euo pipefail 之类（G-08）
const SET_U = /^\s*set\s+-[a-z]*u[a-z]*\b/m;
// [ -n "$X" ]、[[ -z $X ]]：判断可选开关是否设置，却没写 ${X:-}
const OPTVAR = /\[\[?\s+-[nz]\s+"?\$(?:\{[A-Za-z_]\w*\}|[A-Za-z_]\w*)"?/;
// package.json 用白名单：黑名单认不出新出的库，白名单逼着每个新依赖都过一遍交接
// @playwright/test 只给 scripts/ui-baseline.mjs 用；不是网页项目、删了那个脚本的，这一项也删掉
const ALLOWED_DEPS = ['@playwright/test'];
// LESSONS「升级」行开头的层级词，口径同全局 LESSONS「怎么升级」（agent-kit hooks/lessons-remind.mjs 的 LEVELS）
const LEVELS = ['结构', '机检', '体检', '文字', '提醒'];
// 改动文件数到这个数就要写改前改后对照
const BIG_CHANGE = 100;
// 新加的窄屏写法（只查 SCAN 目录里、本分支相对 origin/main 新加的行）：max-width 断点、grid-cols-1 后接 sm/md/lg 前缀、汉堡菜单和底部标签栏组件名
const MOBILE = [/@media[^{]*\(\s*max-width/i, /\bgrid-cols-1\s+(?:sm|md|lg):/, /\b(?:Hamburger|BottomTab|BottomNav)\w*/];
// 放行标记要写在这一行的注释里（//、/* */、JSX 的 {/* */}、<!-- -->），写在字符串、变量里不算
const MOBILE_OK = /(?:\/\/|\/\*|<!--).*手机版已点名/;
const UI_EXTS = [...EXTS, '.css', '.scss', '.less', '.vue', '.svelte', '.html'];
// 「### 改前改后功能对照」小节，或交接里的「- 改前改后功能对照：」一行
const COMPARE = /^(?:#{2,4} |- )改前改后功能对照/gm;

function files(dir, exts = EXTS) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : files(file, exts);
    return exts.includes(path.extname(entry.name)) ? [file] : [];
  });
}

// scan 默认用上面的 SCAN；测试或子项目可以传自己的目录（可以是 apps/web/src 这种多层路径）
export function checkRules(root, { scan = SCAN } = {}) {
  const found = [];
  const hit = (file, line, kind, text) => found.push({ file: path.relative(root, file), line, kind, rule: RULES[kind], text: text.trim() });
  for (const file of scan.flatMap(dir => files(path.join(root, dir)))) {
    const src = fs.readFileSync(file, 'utf8');
    const lines = src.split('\n');
    lines.forEach((text, i) => {
      if (TIME.some(r => r.test(text)) && !TIME_OK.test(text)) hit(file, i + 1, 'time', text);
      if (text.includes('.listen(') && !LISTEN_OK.test(text)) hit(file, i + 1, 'listen', text);
    });
    const at = lines.findIndex(text => text.includes('.listen('));
    if (at >= 0 && !ORIGIN_OK.test(src)) hit(file, at + 1, 'origin', lines[at]);
  }
  for (const file of SCAN_SH.flatMap(dir => files(path.join(root, dir), ['.sh']))) {
    const src = fs.readFileSync(file, 'utf8');
    if (!SET_U.test(src)) continue;
    src.split('\n').forEach((text, i) => {
      if (OPTVAR.test(text) && !text.trimStart().startsWith('#')) hit(file, i + 1, 'optvar', text);
    });
  }
  const pkgFile = path.join(root, 'package.json');
  if (fs.existsSync(pkgFile)) {
    const text = fs.readFileSync(pkgFile, 'utf8'), pkg = JSON.parse(text), lines = text.split('\n');
    const at = key => lines.findIndex(line => line.includes(`"${key}":`)) + 1;
    for (const name of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter(n => !ALLOWED_DEPS.includes(n))) hit(pkgFile, at(name), 'deps', name);
  }
  checkLessons(root, hit);
  // 只看本分支改动的检查共用一个起点；没有 origin/main 跳过，有 origin/main 却找不到起点要报，不能静默当成通过
  const git = gitIn(root);
  const base = branchBase(git);
  if (base === undefined) hit(path.join(root, '.git'), 1, 'nobase', 'git merge-base origin/main HEAD 失败');
  else if (base) {
    checkBigChange(root, hit, git, base);
    checkDesktopOnly(root, hit, git, base, scan);
  }
  return found;
}

// core.quotePath=false：中文文件名照原样输出，不转成八进制转义（否则认不出扩展名，整个文件被跳过）
const gitIn = root => (...args) => execFileSync('git', ['-c', 'core.quotePath=false', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });

// 本分支相对 origin/main 的起点。不在 git 仓库、没有 origin/main、还没有提交：返回 null（新项目还没有远端，跳过）；
// 有 origin/main 却找不到共同提交（浅克隆、历史不相连）：返回 undefined，由调用方报出来
function branchBase(git) {
  for (const ref of ['origin/main^{commit}', 'HEAD^{commit}']) {
    try { git('rev-parse', '--verify', '--quiet', ref); } catch { return null; }
  }
  try { return git('merge-base', 'origin/main', 'HEAD').trim(); } catch { return undefined; }
}

// LESSONS 每条 L-xx 都要有以层级词开头的「升级」行；代码块里的格式样例和标题带 <占位> 的不算条目。
// 反引号里的尖括号是真实内容不是占位（如剪藏插件 L-02 标题里的 `<all_urls>`），先去掉再判断
function checkLessons(root, hit) {
  const file = path.join(root, 'docs', 'LESSONS.md');
  if (!fs.existsSync(file)) return;
  let fence = false, cur = null;
  const close = () => { if (cur && !cur.up) hit(file, cur.line, 'lessons', `${cur.id} 缺「- 升级：」一行`); cur = null; };
  fs.readFileSync(file, 'utf8').split('\n').forEach((text, i) => {
    if (/^\s*```/.test(text)) { fence = !fence; return; }
    if (fence) return;
    const head = text.match(/^## (L-\d+) (.*)$/);
    if (head || text.startsWith('## ')) {
      close();
      if (head && !/<[^>]+>/.test(head[2].replace(/`[^`]*`/g, ''))) cur = { id: head[1], line: i + 1, up: false };
      return;
    }
    const up = cur && text.match(/^- 升级：(.*)$/);
    if (!up) return;
    cur.up = true;
    if (!LEVELS.some(level => up[1].startsWith(`〔${level}〕`))) hit(file, i + 1, 'lessons', `${cur.id} 的「升级」没以层级词开头：${text}`);
  });
  close();
}

// 当前分支相对 origin/main 改了很多文件时，CURRENT.md 要比 origin/main 上多一节改前改后对照。
// 只看项目目录（项目在仓库子目录里时只数子目录）；起点怎么取见 branchBase
function checkBigChange(root, hit, git, base) {
  const changed = new Set([...git('diff', '--name-only', '--relative', base).split('\n'), ...git('ls-files', '--others', '--exclude-standard').split('\n')].filter(Boolean));
  if (changed.size < BIG_CHANGE) return;
  const count = text => (text.match(COMPARE) ?? []).length;
  let before = '';
  try { before = git('show', `${base}:./CURRENT.md`); } catch { /* origin/main 上还没有 CURRENT.md */ }
  const file = path.join(root, 'CURRENT.md');
  if (count(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '') > count(before)) return;
  hit(file, 1, 'bigchange', `本分支相对 origin/main 改了 ${changed.size} 个文件（阈值 ${BIG_CHANGE}），CURRENT.md 没有新增「改前改后功能对照」一节`);
}

// 本分支新加的行里有窄屏写法就报（全局规则「产品界面只做电脑版」）。只查 scan 目录；已有的响应式代码不报
function checkDesktopOnly(root, hit, git, base, scan) {
  const dirs = scan.map(d => d.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, ''));
  // 只查 scan 里的源码目录（按路径前缀，多层目录也认），跟别的检查同一个范围；检查脚本和测试里写的样例不算
  const isUi = file => UI_EXTS.includes(path.extname(file)) && dirs.some(d => file.startsWith(`${d}/`)) && !file.split('/').includes('node_modules');
  const check = (file, line, text) => {
    if (MOBILE.some(r => r.test(text)) && !MOBILE_OK.test(text)) hit(path.join(root, file), line, 'desktop', text);
  };
  // 文件头（diff --git / --- / +++）只在 hunk 外认；进了 @@ 以后，+ 开头的都是新加的源码行，哪怕源码本身以「++ 」开头
  let file = null, line = 0, inHunk = false;
  for (const text of git('diff', '-U0', '--relative', '--no-color', base).split('\n')) {
    if (text.startsWith('diff --git ')) { file = null; inHunk = false; continue; }
    if (!inHunk) {
      // 文件名带空格时 git 在行尾补一个制表符
      if (text.startsWith('+++ ')) file = text === '+++ /dev/null' ? null : text.slice(6).replace(/\t$/, '');
      const hunk = text.match(/^@@ -\S+ \+(\d+)/);
      if (hunk) [line, inHunk] = [Number(hunk[1]), true];
      continue;
    }
    const hunk = text.match(/^@@ -\S+ \+(\d+)/);
    if (hunk) { line = Number(hunk[1]); continue; }
    if (!file || !isUi(file)) continue;
    if (text.startsWith('+')) check(file, line++, text.slice(1));
    else if (!text.startsWith('-') && !text.startsWith('\\')) line++;
  }
  for (const untracked of git('ls-files', '--others', '--exclude-standard').split('\n').filter(f => f && isUi(f))) {
    fs.readFileSync(path.join(root, untracked), 'utf8').split('\n').forEach((text, i) => check(untracked, i + 1, text));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const found = checkRules(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
  for (const v of found) console.error(`${v.file}:${v.line}  ${v.text}\n  ↳ ${v.rule}`);
  if (found.length) { console.error(`通用规则检查未通过：${found.length} 处`); process.exitCode = 1; }
  else console.log('通用规则检查通过');
}
