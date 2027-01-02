// 页面上的一句话怎么写。执行方交回的总结、审查意见、停止原因动辄几百字，带路径、行号和提交号；
// 定稿里每处只有一句短话。这里只做两件事：能从记录里认出是哪种情况的，用固定的一句话说；认不出的，从原文里取第一个完整的分句。
// 只删不编：不加原文没有的意思。原文一个字不丢，跟着放在 full 里，页面上悬停看得到，派活时也用原文。

const EXT = '(?:md|mjs|jsx|json|js|tsx|ts|css|html|sh|py|ya?ml|sql|plist|txt)(?![\\w])';
const NAME = '[\\w.\\u4e00-\\u9fff-]+';
const LINES = '(?:`?[、,]?\\s*`?:\\d+(?:[–~-]\\d+)?(?:[、,]\\s*\\d+(?:[–~-]\\d+)?)*)';
const PATH = new RegExp(`(?:[\\w.@~-]*/)+(${NAME}\\.${EXT})(?!/)`, 'g');
const AT = new RegExp(`(${NAME}?\\.${EXT})${LINES}+`, 'g');
// 意见开头的「哪个文件第几行」和它自己的编号
const LEAD = new RegExp(`^(?:(?:重要|阻断|建议)\\s*[｜|]\\s*)?(?:(?:${NAME}\\.${EXT})[\\s、和]*)*(?:第\\s*[\\d、\\s]+行)?\\s*(?:(?:与|和)\\s*PR 正文)?\\s*(?:的\\s*)?(?:[A-Z]+\\d*-\\d+\\s*)?`);

// 去掉成对的括号和里面的字，一遍扫完；落单的括号留着
export const noParen = text => {
  const t = String(text ?? ''), open = { '（': [], '(': [] }, pair = { '）': '（', ')': '(' }, end = new Map();
  for (let i = 0; i < t.length; i += 1) { if (open[t[i]]) open[t[i]].push(i); else if (pair[t[i]] && open[pair[t[i]]].length) end.set(open[pair[t[i]]].pop(), i); }
  let s = '';
  for (let i = 0; i < t.length; i += 1) {
    if (!end.has(i)) { s += t[i]; continue; }
    i = end.get(i);
    s = s.trimEnd();
    if (/[\w.]$/.test(s) && /[一-鿿\w]/.test(t[i + 1] ?? '')) s += ' ';
  }
  return s.trim();
};
// 执行方引用本机文件写成 [文件名](/本机绝对路径:行号)，路径又多半在临时工作区里，清掉就打不开（#203）。
// 页面上只留文件名和行号；派活时带项目里的相对路径（inRepo），同名文件分得清，也不占说明的字数。网页链接、站内地址、代码不动。
// 标签和地址都限了长度：不限的话，一长串没合上的括号会让正则跑上几十秒
const HOME = '(?:\\/(?:Users|home|root|private|tmp|var|opt|Volumes)\\/|~\\/|file:\\/\\/)';
const LOCAL = new RegExp(`\`[^\`\\n]*\`|\\[([^\\]\\n]{1,200})\\]\\((?:<(${HOME}[^>\\n]{0,600})>|(${HOME}(?:[^()\\n]|\\([^()\\n]{0,100}\\)){0,600}))\\)`, 'g');
const decoded = x => { try { return decodeURIComponent(x); } catch { return x; } };
const shortLink = inRepo => (all, label, a, b) => {
  if (!label) return all; // 行内代码
  const full = (a ?? b).replace(/#L(\d+)(?:-L?(\d+))?$/, (_, x, y) => `:${x}${y ? `-${y}` : ''}`), at = full.match(/:(\d+(?:[-–:]\d+)*)$/)?.[1];
  const file = decoded(at ? full.slice(0, -at.length - 1) : full).replace(/\/$/, ''), name = file.split('/').pop();
  if (inRepo) { const to = `${inRepo(file)}${at ? `:${at}` : ''}`; return !name || label.includes(name) || label === at ? to : `${label}（${to}）`; }
  if (!name || label.includes(name)) return at && !/:\d/.test(label) ? `${label}:${at}` : label;
  return at && (label === at || label.endsWith(`:${at}`)) ? label : `${label}（${name}${at ? `:${at}` : ''}）`;
};
// 代码块怎么算开头，和 public/md.js 一样：一行写完的三个反引号不算
export const fileLinks = (text, inRepo) => { let code = false; return String(text).split('\n').map(x => { if (code ? /^\s*```/.test(x) : /^\s*```[^`]*$/.test(x)) { code = !code; return x; } return code ? x : x.replace(LOCAL, shortLink(inRepo)); }).join('\n'); };
// T3 的工作区和项目目录去掉，只留项目里的相对路径；不在项目里的照原样
export const repoPath = project => file => file.replace(/^.*\/\.t3\/worktrees\/[^/]+\/[^/]+\//, '').replace(project ? `${project.replace(/\/$/, '')}/` : '\n', '');

// 一句话只用得着开头这一段；不设上限的话，一条几万字没有标点的记录会让正则跑上好几秒
const head = (text, max = 3000) => String(text ?? '').slice(0, max);
const tidy = text => noParen(head(text).replace(/https?:\/\/[^\s，。；）]+/g, '').replace(/\*\*/g, '').replace(PATH, '$1').replace(AT, '$1').replace(/`/g, '').replace(/在分支 [\w./-]+ ?/g, '').replace(/常浩(?:本人)?/g, '你'))
  .replace(/^P\d\s*[：:]\s*/, '').replace(/\s+/g, ' ').replace(/([一-鿿]) (?=[一-鿿])/g, '$1').trim();

// 按句读切开，「」里面的不切
function clauses(text) {
  const out = [];
  let cur = '', deep = 0;
  for (const c of text) {
    if ('「“《'.includes(c)) deep += 1; else if ('」”》'.includes(c)) deep = Math.max(0, deep - 1);
    if (!deep && '，；。！？→\n'.includes(c)) { if (cur.trim()) out.push([cur.trim(), c]); cur = ''; } else cur += c;
  }
  if (cur.trim()) out.push([cur.trim(), '']);
  return out;
}
// 只说了「什么时候、在哪里」，还没说完
const HALF = /(?:时|后|里|下|中)$/;
// 第一句话：放得下就多带几个分句，放不下就停在分句的边上；连第一个分句都放不下才截断
export function plain(text, max = 40) {
  const parts = clauses(tidy(text));
  if (!parts.length) return '';
  let [s, end] = parts[0];
  for (const [c, e] of parts.slice(1)) {
    if (end !== '，' || (s.length + c.length + 1 > max && !HALF.test(s))) break;
    s += `，${c}`;
    end = e;
  }
  s = s.replace(/[：:、]$/, '');
  if (s.length <= max) return s;
  // 一个分句就放不下：先看冒号前面够不够一句，再看能不能停在顿号上，都不行才截断
  const colon = s.search(/[：:]/), pause = s.lastIndexOf('、', max - 1);
  return colon >= 8 && colon <= max ? s.slice(0, colon) : pause >= 12 && !/\d/.test(s[pause - 1]) ? `${s.slice(0, pause)}${/\w$/.test(s.slice(0, pause)) ? ' ' : ''}等` : cut(s, max);
}
// 截断：不留半个英文词、半个符号
const cut = (s, max) => { const t = s.slice(0, max - 1); return `${(/[\w.]$/.test(t) && /[\w.]/.test(s[max - 1]) ? t.replace(/[\w./-]+$/, '') : t).replace(/[\s+·、，-]+$/, '').replace(/(?:及|和|与|并|的)(?:全部|所有)?$/, '')}…`; };
// 下一步要做的事：开头一句常常是前提，太长放不下时取后面第一句放得下的
export const nextSay = (text, max = 34) => clauses(tidy(text)).map(([c]) => c.replace(/^[A-Z]\d+ /, '')).find(c => c.length >= 6 && c.length <= max) ?? plain(text, max);
// 认不出的原因要他拿主意：一句不够就带上第二句
const two = (text, max = 100) => { const s = tidy(text).split(/(?<=[。！？])/).map(x => x.trim()).filter(Boolean), one = plain(s[0] ?? '', 60); return s[1] && !one.endsWith('…') && one.length + s[1].length <= max ? `${dot(one)}${plain(s[1], 60)}` : one; };
// 补上句号；截断的不补
export const dot = s => (!s || /[。…！？]$/.test(s) ? s : `${s}。`);

// 一条审查意见说的是什么：去掉开头的位置，取第一个分句。满是代码的、太长的说不成一句人话，给空
const CODE = /[{}<>=|\\[\]#]|--\w|\w\(|\w_\w|(?:^|[^\w])\.[a-z]|::|[\w-]+\/[\w-]/;
function issueSay(text, max = 42) {
  const [a, b] = clauses(tidy(text).replace(LEAD, '')), s = !a ? '' : HALF.test(a[0]) ? (b ? `${a[0]}，${b[0]}` : '') : a[0];
  return s.length < 6 || s.length > max || CODE.test(s) ? '' : s;
}
export function issuesSay(issues, max = 42) {
  const list = Array.isArray(issues) ? issues : [];
  if (!list.length) return '';
  const said = list.map(x => issueSay(x, max)).filter(Boolean), first = said[0];
  const two = said.length > 1 && first.length + said[1].length <= max ? said[1] : '';
  const left = list.length - (two ? 2 : 1);
  if (first) return `${first}${two ? `；${two}` : ''}${left ? `；另有 ${left} 条` : ''}`;
  const files = [...new Set(list.map(x => tidy(x).match(new RegExp(`${NAME}\\.${EXT}`))?.[0]).filter(Boolean))];
  return files.length ? `集中在 ${files.slice(0, 2).join('、')}${files.length > 2 ? ` 等 ${files.length} 个文件` : ''}` : '';
}

// 执行方在总结里报的测试结果：[通过, 没过, 跳过]。没写、写得认不出就是 null
export function testsOf(text) {
  const t = head(text, 8000);
  const m = t.match(/(\d+)\s*(?:项|条|个)?\s*(?:通过|pass(?:ed)?)[\s、，,/]*(\d+)\s*(?:项|条|个)?\s*(?:失败|fail)/) ?? t.match(/通过\s*(\d+)[\s、，,/]*失败\s*(\d+)/)
    ?? t.match(/全量\s*(\d+)\s*(?:项|条|个)[^。；没未]*?通过/) ?? t.match(/(\d+)\s*(?:项|条|个)测试(?:全部|都)?通过/);
  if (!m || Number(m[1]) + Number(m[2] ?? 0) === 0) return null;
  const s = t.slice(m.index + m[0].length).match(/^[^。；]{0,12}?(?:(\d+)\s*(?:项|条|个)?\s*(?:跳过|skipped)|跳过\s*(\d+))/);
  return [Number(m[1]), Number(m[2] ?? 0), Number(s?.[1] ?? s?.[2] ?? 0)];
}

// 停在哪、为什么：kind 给标题用，say 是一句话（不带句号），who 是判定的那一家。认得出的句式是 workflows/paios.ts 写的
export function stopSay(text, opts) {
  const at = opts?.at ?? (() => null);
  const t = head(text, 8000).trim();
  let m = t.match(/^常浩在工作台停掉(?:：([\s\S]+))?$/);
  if (m) return { kind: 'mine', say: m[1] ? `你停掉的，原因：${m[1]}` : '你停掉的' };
  m = t.match(/^审查方（(\w+)）判定碰到了硬清单或要常浩定的事（[^）]*）：([\s\S]*)$/);
  if (m) return { kind: 'hard', who: m[1], say: (x => (x ? `有一处该由你定：${x}` : '碰到了该由你定的内容'))(issueSay(m[2].split(/；(?=P\d[：:])/)[0])) };
  m = t.match(/^返修 (\d+) 次仍未通过审查/);
  if (m) return { kind: 'review', say: `返修 ${m[1]} 次，审查还是没过` };
  if (/^审查选的人都用不了/.test(t)) return { kind: 'review', say: '选来审查的都用不了，返修完没人能审' };
  m = t.match(/^(实现|返修|审查|拆解)失败（首选(和备用都)?用不了/);
  if (m) return { kind: 'cut', stage: m[1], say: `${m[1]}选的${m[2] ? '首选和备用都' : '人'}没做成` };
  m = t.match(/^(实现|返修|审查|拆解)失败[：（]\s*([\s\S]*)$/);
  if (m) {
    const x = plain(m[2].replace(/，PR #\d+ 还留着$/, '').replace(/）$/, ''), 30);
    const late = /截止时间/.test(x);
    return { kind: late ? 'late' : 'cut', stage: m[1], say: late ? `到了收工时间，${m[1]}还没做完` : `${m[1]}${/^[\dA-Za-z]/.test(x) ? ' ' : ''}${x}` };
  }
  if (/^没有独立的审查方（审查选的是/.test(t)) return { kind: 'review', say: '选来审查的都动过这个 PR，没人能独立审' };
  if (/^没有独立的审查方/.test(t)) return { kind: 'review', say: '几家都改过这个 PR，没有独立的一家来审' };
  if (/^合并执行器(判为例外|没按策略合)/.test(t)) {
    const f = t.match(/定方向文档：([^，。；\s]+)/)?.[1].split('/').pop();
    return { kind: 'merge', say: f ? `改到了定方向的文档 ${f}，要你点头才合并` : '这个 PR 要你点头才合并' };
  }
  if (/^合并执行器返回/.test(t)) return { kind: 'merge', say: '审查通过了，合并没有成功' };
  m = t.match(/^命中夜班必须停下的硬清单「(.+?)」/);
  if (m) return { kind: 'rule', say: `这件活要「${m[1]}」，夜里按规矩不做` };
  m = t.match(/^依赖的第 (\d+) 步/);
  if (m) return { kind: 'skip', say: at(Number(m[1])) ? `前面的第 ${at(Number(m[1]))} 步没做成，没轮到它` : '前面的步骤没做成，没轮到它' };
  return { kind: '', say: two(t) };
}

// 代常浩定的事：原文常常先讲来龙去脉，真正定下的在「决定」后面
export function decisionSay(text, max = 34) {
  const t = tidy(text).replace(/[为成]?\s*(?:<[^<>]*>[-.\w]*)+/g, ''), m = t.match(/[，；。、](?:所以|因此|故)?决定(?:先)?\s*([\s\S]{4,})$/);
  return plain(m ? m[1] : t, max);
}
// 提交式的 PR 标题去掉前缀：「feat: #49 导航收窄」写成「导航收窄」
// 做成了什么：执行方的总结；说的是返修、变基这些过程，或者满是代码的，换成 PR 的标题
export function didSay(summary, title, max = 70) {
  const s = plain(head(summary).replace(/^(?:已)?完成(?:了)?(?:[^：，。]{0,60})?第 \d+ 步[^：，。]*[：，]?/, ''), max), t = titleSay(title, max);
  return t && (s.length < 12 || s.endsWith('…') || /返修|意见|变基|[a-z][A-Z]\w/.test(s)) ? t : s;
}
export const titleSay = (text, max = 40) => plain(head(text).replace(/^(?:feat|fix|docs|chore|refactor|test|perf|style|ci|build|新增|优化|修复|调整|审核)(?:\([^)]*\))?!?\s*[：:]\s*/i, '').replace(/^#\d+\s*/, ''), max);

// 正在跑的命令说成一件事。一行里串了好几条的，挑最要紧的那条说；认不出的写「跑命令」，原文悬停看得到
const DOES = [
  [/\bgh pr create\b/, () => '开 PR'], [/\bgh pr (?:edit|comment)\b/, () => '更新 PR 说明'], [/\bgit push\b/, () => '把改动推到分支'],
  [/\bgit commit\b/, c => { const m = c.match(/commit[^\n]*?-m\s*["'“]([^"'”\n$]{4,})/)?.[1]; return m ? `提交：${plain(m, 24)}` : '提交改动'; }],
  [/\bgit (?:rebase|merge|pull)\b/, () => '跟上最新的 main'], [/\bgit (?:checkout|switch) -(?:b|c)\b|\bgit worktree add\b/, () => '开一个新分支'],
  [/\bnode --test\b|\bn?px? (?:run )?(?:test|vitest|playwright)\b|\bpytest\b/, c => { const f = [...c.matchAll(/([\w.-]+)\.test\.\w+/g)].map(x => x[1]); return f.length === 1 ? `跑 ${f[0]} 的测试` : '跑全部测试'; }],
  [/check-rules/, () => '查通用规则'], [/\b(?:tsc|eslint|npm run (?:build|lint))\b|node --check/, () => '查语法和构建'],
  [/playwright|puppeteer|chromium|Google Chrome/, () => '开浏览器验页面'],
  [/\bgh pr (?:diff|view|checks|list)\b/, () => '看 PR'], [/\bgh issue\b/, c => `看待办${c.match(/issue view (\d+)/) ? ` #${c.match(/issue view (\d+)/)[1]}` : ''}`],
  [/\bt3 workflow\b|statev2\.sqlite/, () => '查 T3 的运行记录'],
  [/\b(?:rg|grep|find)\b/, c => { const f = fileIn(c); return f ? `在 ${f} 里查找` : '在代码里查找'; }],
  [/\bgit (?:show|diff|log|status|branch|rev-parse|ls-tree|diff-tree|grep)\b/, c => { const f = fileIn(c); return !f ? '看改了什么' : /git show [^\s:]+:/.test(c) ? `读 ${f}` : `看 ${f} 的改动`; }],
  [/\b(?:nl|cat|sed|head|tail|wc|ls|less)\b/, c => { const f = fileIn(c); return f ? `读 ${f}` : '看目录'; }],
  [/^(?:python3?|node)\b/, () => '跑脚本核对'],
];
const fileIn = c => { const f = c.match(new RegExp(`(?:^|[\\s/"':])(${NAME}\\.${EXT})`))?.[1] ?? ''; return f.length > 28 ? '' : f; };
export const commandSay = cmd => { const c = head(cmd); return DOES.find(([re]) => re.test(c))?.[1](c) ?? '跑命令'; };
