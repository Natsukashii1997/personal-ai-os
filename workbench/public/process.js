// ③ 过程：竖向时间线、状态药丸和右栏。事件来自 T3 的真实运行记录（服务端 works.mjs 整理好），这里只管画和动。
// 在跑的工程每来一件新事就接着往下走一步；做完的可以从头重播一遍。
import { NEED_REASON, RESPLIT, UNSURE, recommendedChoice } from './workflows.js';
import { projectOf } from './home.js';
import { loadRelay, relayButton, relayLabel } from './relay.js';
import { stopButton } from './stop.js';
import { $, I, api, c01, dur, en, esc, ex, glue, hm, ic, imeKey, minsOf, motion, nameOf, put, toast } from './ui.js';

export const RUN = { w: null, on: false, n: 0, replay: false, timer: null, clockTimer: null, pulseTimer: null, pulsePhase: 0, fA: 'all', focusStage: null, laneSpot: null, spyStage: 0, cpaInView: false, paused: false, follow: true, seen: null, vis: [], speed: 1, own: false };
let onFinished = () => {}, onAnswered = async () => {};
const E = () => RUN.w.events;
const shownEv = () => E().slice(0, RUN.n);
const atEnd = () => RUN.n >= E().length;
const isEnd = e => e.k === 'end' || e.last;
// 还没收工、却看不到它在动：T3 没开，或者工作台读不到最新进度。这时不写「执行中」「实时」，也不走表（#192）
const offline = () => !!RUN.w && !RUN.replay && !RUN.w.endedAt && !RUN.w.online;
const offSay = () => (RUN.w.lost ? '读不到最新进度' : 'T3 没在运行');
// 「暂停画面」只停画面，任务照跑：停着的时候写清楚
const pausedSay = () => (RUN.w.endedAt || !RUN.w.online ? '画面已暂停' : '画面已暂停，任务还在跑');
const asks = e => e?.k === 'cp' && e.st === 'wait';

// 车道：1 是主线，其余是分支；现在两条真实工作流都是串行的，事件里没有 op / cl 就只有主线
const XL = [72, 112], PL = XL.at(-1) + 24, NL = XL.length;
const LC = ['#8c8c90', '#5856d6'];
const openOf = L => { const o = new Set(); L.forEach(e => { (e.op || []).forEach(i => o.add(i)); (e.cl || []).forEach(i => o.delete(i)); }); return o; };

// 重播到一半时「正在做什么」：看下一件事是谁做成的
function doing(nx, last) {
  if (!nx) return ['sys', '在收工'];
  if (/^开了 PR/.test(nx.ti)) return [last.a, '在开 PR', last.nm];
  const t = nx.node === '写报告' ? '在写报告' : nx.node === '核对' ? (/^第二稿/.test(nx.ti) ? '在改第二稿' : '在核对') : nx.verdict ? '在审查' : /^(实现做完|先做到)/.test(nx.ti) ? '在实现' : /条都修完/.test(nx.ti) ? '在修退回的意见' : /^拆解完成/.test(nx.ti) ? '在拆解'
    : nx.k === 'dg' || /整体进度/.test(nx.ti) ? '在看整体进度' : nx.ti === '已合并' ? '在合并' : /检查/.test(nx.ti) ? '在等检查' : nx.k === 'ho' ? '在交接' : isEnd(nx) ? '在收工' : '在做';
  return [nx.k === 'cp' ? 'sys' : nx.a, nx.k === 'cp' ? '在整理确认项' : t, nx.nm];
}
function stateOf(L) {
  const last = L.at(-1), w = RUN.w;
  if (!last) return { k: 'run', s: 0, last: null, a: 'sys', t: '在准备' };
  if (isEnd(last)) return { k: 'end', s: last.s, last };
  if (last.k === 'cp' && last.st === 'wait') return { k: 'wait', s: last.s, last };
  const s = Math.max(0, ...L.map(e => e.s ?? 0));
  if (atEnd() && w.now) return { k: 'run', s, last, a: w.now.a === 'you' ? 'sys' : w.now.a, nm: w.now.nm, t: w.now.t };
  const [a, t, nm] = doing(E()[L.length], last);
  return { k: 'run', s, last, a, nm, t };
}
const unseen = () => (RUN.w.workflow === 'dev' ? RUN.w.steps.filter(s => s.state === 'pend').map(s => s.n).join('、') : '');
const END_TITLE = { unverified: '执行记录待核对', done: '全部步骤已完成', review: '审查通过，按要求没有合并', unknown: '跑完了，合没合并没有记录', parked: '没做成，放在一边', owner: '停下来等你定', time: '到点收工', stop: '被打断了', fail: '没做成' };
const titleOf = st => (st.k === 'wait' ? (st.last.ti === '拆解后确认' ? '等你确认拆法' : '等你确认') : st.k === 'end' ? (RUN.w.mine ? '你停掉了' : RUN.w.outcome === 'done' && unseen() ? `已经合并，${unseen()}没有记录` : END_TITLE[RUN.w.outcome]) : offline() ? `停在「${RUN.w.steps[st.s]?.n ?? '准备'}」` : `${nameOf(st.a, st.nm)} ${st.t}`);

// 耗时：右缘那一列
const took = e => (e.k === 'cp' && e.st === 'done' ? `等 ${dur(minsOf(e.t, e.at))}` : e.d !== undefined ? dur(Math.round(e.d / 60_000)) : '');
const keyA = e => ['start', 'ms', 'cp', 'dg', 'ho', 'err', 'fork', 'join', 'end'].includes(e.k) || e.warn;
const errA = e => e.k === 'err' || e.warn || e.k === 'fork' || e.k === 'join';
const tokIc = t => (/PR #|分支/.test(t) ? I.git : /项|条|步骤/.test(t) ? I.list : I.doc);
// 「原会话」：带 PR 的开 GitHub，其余开 T3 里做这件事的那个会话；自己没有会话的（工作台做的、等你确认的）开它前面那一个。
// 转义挡不住 javascript: 这类地址，所以这里再认一次协议和域名
function threadUrl(e) {
  const all = E(), th = e.th ?? all.slice(0, all.indexOf(e)).findLast(x => x.th)?.th;
  return th && RUN.w.t3Url ? `${RUN.w.t3Url}/${encodeURIComponent(th)}` : '';
}
function link(e) {
  if (['fork', 'join', 'start', 'end'].includes(e.k) || e.last) return '';
  const url = /^https:\/\/github\.com\//.test(e.url ?? '') ? e.url : threadUrl(e);
  return url ? `<a href="${esc(url)}" target="_blank" rel="noopener" class="orig">原会话${ic(I.ext)}</a>` : '';
}
const mono = t => esc(t).replace(/(PR #\d+|\bmain\b)/g, '<code>$1</code>');
const stageName = i => `第 ${i + 1} 步　${RUN.w.steps[i].n}`;
function stepRange(L, i) {
  const ev = L.filter(e => e.s === i && !isEnd(e));
  if (!ev.length) return null;
  // 头一件事带着用时的（主干检查只在出结果时记一笔），从它开始的时候算
  return [ev[0].d ? new Date(Date.parse(ev[0].t) - ev[0].d).toISOString() : ev[0].t, ev.map(e => e.at ?? e.t).sort().at(-1)];
}

const pad2 = n => String(n).padStart(2, '0');
const fmtClock = sec => `${pad2(Math.floor(sec / 3600))}:${pad2(Math.floor((sec % 3600) / 60))}:${pad2(Math.floor(sec % 60))}`;
// 已用时间：在跑的按现在算，每秒走一下；重播和收工后按事件的时间算
function elapsed(L, st) {
  const from = Date.parse(RUN.w.startedAt), live = !RUN.replay && st.k !== 'end' && !RUN.w.endedAt && !offline();
  return Math.max(0, ((live ? Date.now() : Date.parse(L.at(-1)?.t ?? RUN.w.startedAt)) - from) / 1000);
}
function startFieldPulse() {
  clearInterval(RUN.pulseTimer);
  RUN.pulseTimer = null;
  if (motion.off || !RUN.on || RUN.paused || !RUN.w || offline()) return;
  const st = stateOf(shownEv());
  if (st.k !== 'run') return;
  RUN.pulseTimer = setInterval(() => {
    if (!RUN.on || RUN.paused || !$('#s3')?.classList.contains('show')) return;
    const cv = $('#s3 .hr3 canvas.h3');
    if (!cv || cv.dataset.anim === '1') return;
    RUN.pulsePhase += 0.42 * RUN.speed;
    drawField(cv, +(cv.dataset.pct || 0), RUN.pulsePhase, true);
  }, 280);
}
function startClock() {
  clearInterval(RUN.clockTimer);
  RUN.clockTimer = setInterval(() => {
    const el = $('#execClock'), L = shownEv(), st = stateOf(L);
    if (el && RUN.on && !RUN.replay && !RUN.paused && st.k !== 'end') el.textContent = fmtClock(elapsed(L, st));
  }, 1000);
  startFieldPulse();
}

// 提问只展示 T3 真实给出的选项。按推荐必须能对上推荐文字或明确的「按推荐」动作。
const answered = e => !RUN.w.online || !e.choices?.length;
function choiceButtons(e, cls) {
  const choice = recommendedChoice(e.choices, e.rec);
  return (e.choices ?? []).map(c => `<button type="button" class="${c.value === choice ? cls[0] : cls[1]}" data-cp="${esc(c.value)}"${RUN.busy || answered(e) || (c.value === '按推荐' && c.value !== choice) ? ' disabled' : ''}>${esc(c.label)}</button>`).join('');
}

const I_DOWN = '<path d="M8 3v10M4.5 9.5 8 13l3.5-3.5"/>';
function buildInspector(L, st) {
  const w = RUN.w, full = atEnd(), N = w.steps.length, ended = st.k === 'end';
  const real = x => x.filter(e => e.k !== 'fork' && e.k !== 'join').length;
  // 一共几件事：做完的和重播的才知道，正在跑的没有这个数，不写
  const did = real(L), sum = w.endedAt ? real(E()) : 0;
  const pct = ended ? 100 : full ? Math.round(((st.s + 0.5) / N) * 1000) / 10 : Math.round((L.length / E().length) * 1000) / 10;
  const tone = ended ? (w.outcome === 'done' ? '#34c759' : '#e8930c') : st.k === 'wait' ? '#e8930c' : RUN.paused || offline() ? '#b4b4b9' : '#5856d6';
  const isLive = st.k === 'run' && !RUN.paused && !offline();
  const hero = (ti, tag, act = '', tagAttr = '') => `<section class="hr3" data-p="${pct}" data-live="${isLive ? 1 : 0}" style="--g:${tone}">
      <div class="h1">${st.k === 'run' ? ex(st.a, 18) : ''}<b>${esc(ti)}</b><span${tagAttr}>${tag}</span></div>
      <div class="h2"><span class="num" id="execClock"></span><span class="num">${sum ? `${did} / ${sum}` : did} 件事</span></div>
      <canvas class="h3" data-pct="${pct}" aria-hidden="true"></canvas>${act ? `<div class="act">${act}</div>` : ''}</section>`;
  const prs = w.art.prs, pr = prs.at(-1);
  let now;
  if (st.k === 'wait') {
    const rightPrimary = !RUN.cpaInView;
    const nowTitle = st.last.ti || titleOf(st);
    const jumpBtn = `<button type="button" class="jump-link" data-jump-cpa${RUN.cpaInView ? ' style="display:none"' : ''}>看确认卡${ic(I_DOWN)}</button>`;
    now = hero(nowTitle, `${hm(st.last.t)} 起`, choiceButtons(st.last, rightPrimary ? ['pr', ''] : ['', '']) + jumpBtn, ' class="h1-jump" data-jump-cpa title="滚到时间轴确认卡"');
  } else if (ended) now = hero(w.outcome === 'done' && pr ? `PR #${pr.num} 已合并` : w.mine ? '你停掉了' : END_TITLE[w.outcome], '已收工', '<button type="button" class="pr" data-goto-report>查看报告</button>');
  else {
    const log = !RUN.replay && w.log?.length ? `<ul class="rlog">${w.log.map(x => `<li class="${x.cls}" title="${esc(x.raw ?? x.text)}"><span>${esc(x.text)}</span></li>`).join('')}</ul>` : '';
    // 这张小卡窄，写型号会把第几轮截掉；型号看左上的大标题
    now = (offline() ? hero(RUN.w.steps[st.s]?.n ?? '准备', `停在 ${hm(st.last?.t ?? w.startedAt)}`) : hero(`${nameOf(st.a)} ${st.t}`, RUN.paused ? '画面已暂停' : '实时')) + log;
  }
  // 产物四行，和定稿一样；还没有的写还没有；支持点击溯源定位
  const seen = k => L.some(k), a = w.art;
  const isIn = p => p.merged || p.state === 'MERGED', merged = prs.filter(isIn).length, dark = prs.filter(p => !isIn(p) && !p.state).length, opened = pr && seen(e => /^开了 PR/.test(e.ti));
  const rv = L.findLast(e => e.verdict);
  const over = full && w.endedAt && pr && !seen(e => e.ti === '已合并') ? { MERGED: '已经合并', CLOSED: '已经关了', OPEN: seen(e => e.verdict === 'pass') ? '审过，没合并' : '没过审' }[pr.state] ?? '没查到合没合并' : '';
  const prSt = over && !seen(e => e.ti === '合进去的不是审过的版本') ? over : seen(e => e.ti === '已合并') ? '已合并' : seen(e => e.ti === '合进去的不是审过的版本') ? '已合并，版本不对' : seen(e => e.verdict === 'pass') ? '审查通过' : '审查中';
  const check = ['num', !rv ? (seen(e => /^交给 .* (审查|核对)/.test(e.ti)) ? '第 1 轮进行中' : '还没开始') : rv.verdict === 'pass' ? `第 ${rv.round} 轮通过` : `第 ${rv.round} 轮退回 ${rv.n} 条`, rv ? 'rev' : ''];
  // 只交报告的没有 PR、改动和测试，那三行不画
  const rows = w.workflow === 'report' ? [['报告', '', seen(e => e.ti === '报告交回') ? '已交回' : seen(e => e.ti === '第二稿写完') ? '第二稿写完' : seen(e => e.ti === '报告写完') ? '第一稿写完' : '还没写完', ''], ['核对', ...check]] : [
    ['PR', '', !opened ? '还没开' : prs.length > 1 ? [`${prs.length} 个`, merged ? `合并了 ${merged} 个` : dark ? '' : '都没合并', dark ? `${dark} 个没查到` : ''].filter(Boolean).join('，') : `#${pr.num} · ${prSt}`, opened ? 'pr' : ''],
    ['改动', '', opened && a.diff ? `<span>${a.diff.files} 个文件</span><span class="dfn"><i>+${a.diff.add}</i><b>−${a.diff.del}</b></span>` : '还没有', opened && a.diff ? 'pr' : ''],
    ['测试', 'num', opened && a.tests ? `${a.tests[0]} / ${a.tests[0] + a.tests[1] + a.tests[2]} 通过` : opened && a.checks ? (a.checks.state === 'passing' ? `${a.checks.total} 项检查通过` : a.checks.state === 'pending' ? '检查在跑' : '检查没过') : '还没跑', seen(e => /条都修完/.test(e.ti)) ? 'test' : ''],
    ['审查', ...check],
  ];
  const art = `<section class="rb"><h4>产物</h4><dl class="rkv">
    ${rows.map(([k, c, v, anc]) => `<div class="kv-row${anc ? ' linkable' : ''}"${anc ? ` data-jump-anchor="${anc}"` : ''}><dt>${k}</dt><dd${c ? ` class="${c}"` : ''}>${v}</dd></div>`).join('\n    ')}</dl></section>`;

  const finished = w.steps.filter((s, i) => (full ? s.state === 'done' && !(st.k === 'wait' && i === st.s) : i < st.s)).length;
  const steps = `<section class="rb"><h4>步骤<span class="num">${finished} / ${N}</span></h4><div class="rst">${w.steps.map((x, i) => {
    const k = full ? (st.k === 'wait' && i === st.s ? 'wait' : x.state) : i < st.s ? 'done' : i === st.s ? 'run' : 'pend';
    const rg = stepRange(L, i), m = rg ? minsOf(...rg) : null, canJump = L.some(e => e.s === i);
    const right = k === 'wait' ? '等你确认' : k === 'run' ? (offline() ? '停着' : '进行中') : k === 'gap' ? '没走' : k === 'skip' ? '跳过' : k === 'stop' ? (x.status === 'waiting' || w.outcome === 'owner' && x.status === undefined ? '等你定' : '没做成') : k === 'done' && m !== null ? dur(m) : '';
    const isSpy = RUN.focusStage === null && RUN.spyStage === i, isFoc = RUN.focusStage === i;
    return `<div class="ms-wrap"><button type="button" class="ms-item k-${k}${isSpy ? ' spy' : ''}${isFoc ? ' on' : ''}" data-stage-jump="${i}"${canJump ? '' : ' disabled'}${x.full && x.full !== x.n ? ` title="${esc(x.full)}"` : ''}><span class="ms-dot k-${ended && w.outcome === 'done' && i === N - 1 ? 'last' : k}"></span><span>${esc(x.n)}</span><span class="ms-item-r num ${{ wait: 'w', stop: 'w', run: 'r', gap: 'b' }[k] ?? ''}">${right}</span></button>${canJump ? `<button type="button" class="ms-only${isFoc ? ' on' : ''}" data-stage="${i}">${isFoc ? '全部' : '只看'}</button>` : ''}</div>`;
  }).join('')}</div></section>`;
  return `<aside class="exec-rail"><div class="rb"><div class="nowc">${now}</div></div>${art}${steps}</aside>`;
}

function view(L, st) {
  const w = RUN.w, f = RUN.fA, real = L.filter(e => e.k !== 'fork' && e.k !== 'join');
  const cnt = { all: real.length, key: real.filter(keyA).length, err: real.filter(errA).length };
  const show = e => (RUN.focusStage === null || e.s === RUN.focusStage) && (f === 'all' || (f === 'key' ? keyA(e) : errA(e)));
  const factsOf = e => (e.facts?.length ? e.facts : e.rec ? [`推荐：${e.rec}`] : []);
  // 拍板要看的都在卡上：做到哪了、依据的文件和会话、点「按推荐」以后谁接着做（#184）
  const src = e => {
    const th = e.bg ? threadUrl(e) : '', pr = /^https:\/\/github\.com\/.+\/pull\/(\d+)$/.exec(e.pr ?? '');
    const s = [...(e.files ?? []).map(n => `<button type="button" data-cpfile="${esc(n)}">${ic(I.doc)}${esc(n)}</button>`),
      th && `<a href="${esc(th)}" target="_blank" rel="noopener">${ic(I.ext)}原会话</a>`,
      pr && `<a href="${esc(e.pr)}" target="_blank" rel="noopener">${ic(I.git)}PR #${pr[1]}</a>`].filter(Boolean).join('');
    return s ? `<div class="csrc">${s}</div>` : '';
  };
  const then = e => (e.bg && recommendedChoice(e.choices, e.rec) ? `<p class="cthen">点「按推荐」以后，${esc(nameOf(e.doer ?? 'sys', e.doerNm))} 在 ${esc(en(projectOf(w.project)?.name) || w.project.split('/').pop())} 里照这条接着做；别的项目要另外派</p>` : '');
  const card = e => `<div class="cpa"><p class="cq">${esc(e.q)}</p>${e.bg ? `<p class="cbg">${esc(e.bg)}</p>` : ''}${src(e)}${factsOf(e).length ? `<ul>${factsOf(e).map(x => `<li>${ic(I.check)}${esc(x)}</li>`).join('')}</ul>` : ''}${then(e)}
    <div class="cfoot">${choiceButtons(e, ['b1', 'b2'])}</div>${w.online ? '' : `<p class="cthen">${offSay()}，恢复以后才能答复</p>`}${RUN.own && !answered(e) ? `
    <div class="cown show"><input type="text" id="cpOwn" placeholder="${esc(NEED_REASON[RUN.own])}" aria-label="你的答复" maxlength="1500"><button type="button" class="b1" data-cpown>确定</button></div>` : ''}</div>`;
  const row = e => {
    const wait = e.k === 'cp' && e.st === 'wait';
    const cls = e.k === 'end' ? 'ev ms end' : ['ms', 'start'].includes(e.k) ? 'ev ms' : wait ? 'cpw' : 'ev';
    const lane = e.ln || (e.k === 'fork' || e.k === 'join' ? 0 : 1);
    const anc = /^开了 PR/.test(e.ti) ? 'pr' : /条都修完/.test(e.ti) ? 'test' : e.verdict ? 'rev' : '';
    let body = '';
    if (e.k === 'fork') body = `<div class="toks">${e.lanes.map(([a, n]) => `<span class="hoff">${ex(a, 20)}${esc(n)}</span>`).join('')}</div>`;
    else if (e.k === 'join') { const fk = L.find(z => z.op?.includes(e.cl[0])); body = fk ? `<div class="ad">并行 ${dur(minsOf(fk.t, e.t))}</div>` : ''; } else if (wait) body = card(e);
    else if (e.k === 'err') body = `${e.r ? `<div class="ad w"${e.full ? ` title="${esc(e.full)}"` : ''}>${ic(I.warn)}<span>${glue(esc(e.r))}</span></div>` : ''}${e.nx ? `<div class="ad">${ex(e.to, 20)}<span>${esc(e.nx)}</span></div>` : ''}`;
    else if (e.k === 'ho') body = `<div class="toks"><span class="hoff">${ex(e.a, 20)}${esc(nameOf(e.a, e.nm))}${ic(I.arrow)}${ex(e.to, 20)}${esc(nameOf(e.to, e.toNm))}</span>${e.gv.map(t => `<span class="tok">${ic(tokIc(t))}${esc(t)}</span>`).join('')}</div>`;
    else {
      const sb = e.k === 'cp' ? `你选了「${esc(e.ans)}」` : esc(e.r || '');
      if (sb) body = `<div class="ad${e.warn ? ' w' : ''}"${e.full ? ` title="${esc(e.full)}"` : ''}>${e.warn ? ic(I.warn) : ['sys', 'you'].includes(e.a) || e.k === 'dg' ? '' : ex(e.a, 20)}<span>${glue(sb)}</span></div>`;
    }
    const tt = e.k === 'dg' ? `<span title="${esc(e.full)}">代你定了：${esc(e.dg)}</span>` : mono(e.ti);
    return `<div class="ar ${cls}" data-ln="${e.ln || 0}" data-lane="${lane}" data-stage="${e.s ?? 0}"${anc ? ` data-anchor="${anc}"` : ''} data-k="${e.k}"${e.op ? ` data-op="${e.op}"` : ''}${e.cl ? ` data-cl="${e.cl}"` : ''}${wait ? ' data-st="wait"' : ''}><div class="tm num">${hm(e.t)}</div><div class="bd"><div class="at">${tt}</div>${body}</div><div class="oc num">${link(e)}<span class="du">${took(e)}</span></div></div>`;
  };
  const stepRow = (i, before) => {
    const r = stepRange(L, i), now = !RUN.w.endedAt || RUN.replay ? i === st.s && st.k !== 'end' : false;
    const lost = [...w.steps.slice(before + 1, i).filter(s => s.state === 'gap').map(s => s.n), ...(w.steps[i].gaps ?? [])];
    const note = now ? (st.k === 'wait' ? '<span class="cs">等你确认</span>' : `<span class="cr">${offline() ? '停着' : '进行中'}</span>`) : r ? `<span class="num">${dur(minsOf(...r))}</span>` : '';
    return `<div class="ar stp" data-ln="0" data-k="stp" data-stage="${i}"><div></div><div class="bd"><button type="button" class="stl" data-stage="${i}"><b>${esc(stageName(i))}</b>${lost.length ? `<span class="cb">没走${esc(lost.join('、'))}</span>` : ''}<i class="ru"></i>${note}</button></div></div>`;
  };
  let html = '', ls = -1;
  RUN.vis = [];
  L.forEach((e, i) => { if (!show(e)) return; RUN.vis.push(i); if (e.k !== 'start' && e.s !== ls) { html += stepRow(e.s, ls); ls = e.s; } html += row(e); });
  if (st.k === 'run' && (RUN.focusStage === null || RUN.focusStage === st.s)) {
    const nx = E()[L.length];
    const to = nx && nx.k !== 'start' ? nx.s : st.s;
    if (to !== ls && f === 'all' && RUN.focusStage === null) html += stepRow(to, ls);
    html += `<div class="ar tail" data-ln="0" data-k="tail" data-stage="${st.s}" data-nk="${nx ? nx.k : ''}"${nx?.cl ? ` data-cl="${nx.cl}"` : ''}><div></div><div class="bd"></div><div></div></div>`;
  }
  if (!html) html = '<div style="padding:28px 16px;text-align:center;font-size:13px;color:var(--ink-3)">当前筛选条件下暂无事件</div>';

  const bad = st.k === 'end' && !['done', 'review'].includes(w.outcome);
  const off = st.k === 'run' && offline(), pillCls = st.k === 'wait' || bad || off ? 'wait' : st.k === 'end' ? 'done' : 'run';
  const pillIco = st.k === 'wait' || off ? '<span class="dot"></span>' : bad ? ic(I.warn) : st.k === 'end' ? ic(I.check) : '<span class="eq"><i></i><i></i><i></i></span>';
  const pillTxt = st.k === 'wait' ? '等你确认' : bad ? ({ unverified: '待核对', unknown: '没确认', owner: '等你定', time: '到点收工', stop: w.mine ? '你停掉了' : '被打断' }[w.outcome] ?? '没做成') : st.k === 'end' ? '已完成' : off ? offSay() : RUN.paused ? pausedSay() : '执行中';
  const header = `<div class="exec-head">
    <div class="exec-hl">
      <div class="exec-title-row"><h2 class="exec-h">${esc(titleOf(st))}</h2><span class="exec-pill ${pillCls}${st.k === 'wait' ? ' clickable' : ''}"${st.k === 'wait' ? ' data-jump-cpa title="滚到时间轴确认卡"' : ''}>${pillIco}${pillTxt}</span></div>
      <div class="exec-sub">
        <span><b>${esc(w.wfName)}</b> · ${esc(relayLabel(w) || w.modeLabel || (w.mode === 'host' ? '托管' : '在场'))}</span>
        <span class="sep">·</span>
        <span class="num">第 <b>${st.s + 1}</b> / ${w.steps.length} 步 · ${esc(w.steps[st.s]?.n)}</span>
      </div>
    </div>
    <div class="exec-ctrl">
      ${RUN.replay ? '' : relayButton(w) + stopButton(w)}
      ${st.k === 'run' && !off ? `<button type="button" class="ctrl-btn" data-toggle-play title="只停画面，不影响任务">${ic(RUN.paused ? I.play : I.pause)}${RUN.paused ? '继续画面' : '暂停画面'}</button>` : ''}
      <button type="button" class="ctrl-btn" data-replay>${ic(I.replay)}重播</button>
      <div class="spd-seg" role="group" aria-label="回放速度">${[1, 3].map(n => `<button type="button" data-spd="${n}" aria-pressed="${RUN.speed === n}">${n}×</button>`).join('')}</div>
    </div>
  </div>`;
  const focusPill = RUN.focusStage !== null ? `<button type="button" class="stage-chip" data-clear-stage>只看第 ${RUN.focusStage + 1} 步 ${esc(w.steps[RUN.focusStage].n)}${ic(I.x)}</button>` : '';
  const hasFork = L.some(e => e.k === 'fork');
  const laneLegend = hasFork && f === 'all' ? `<div class="lane-leg" role="group" aria-label="按并行线聚光">${[{ id: 1, n: '主线', c: LC[0] }, { id: 2, n: '分支', c: LC[1] }].map(d => `<button type="button" class="lane-btn${RUN.laneSpot === d.id ? ' on' : ''}" data-lane-spot="${d.id}" style="--lc:${d.c}"><i></i>${d.n}</button>`).join('')}</div>` : '';
  const top = `<div class="track-top-l"><div class="fseg" role="group" aria-label="事件筛选">${[['all', '全部'], ['key', '要点'], ['err', '异常']].map(([k, n]) => `<button type="button" data-fa="${k}" aria-pressed="${f === k}">${n}<span class="n num">${cnt[k]}</span></button>`).join('')}</div>${focusPill}</div>${laneLegend}`;
  return { header, top, rows: html, rail: buildInspector(L, st) };
}

/* 进度字符：三行；100% 时密实收口；实时运行且未暂停时前沿 3–4 列低频纹理微移 */
function drawField(cv, pct, phase = 0, live = false) {
  const w = cv.clientWidth, h = cv.clientHeight, d = Math.min(3, devicePixelRatio || 1); if (!w) return;
  if (cv.width !== Math.round(w * d) || cv.height !== Math.round(h * d)) { cv.width = Math.round(w * d); cv.height = Math.round(h * d); }
  const x = cv.getContext('2d'), R = 3, N = Math.max(18, Math.round(w / 9.2)), cw = w / N, at = pct >= 100 ? N + 3 : pct / 100 * N;
  x.setTransform(d, 0, 0, d, 0, 0); x.clearRect(0, 0, w, h); x.font = '500 11.5px "SF Mono",ui-monospace,Menlo,monospace'; x.textAlign = 'center'; x.textBaseline = 'middle';
  for (let j = 0; j < R; j += 1) for (let i = 0; i < N; i += 1) {
    const dist = Math.abs(i - at), shift = (live && !motion.off && dist < 3.6) ? Math.sin(phase + j * 1.4 + i * 0.7) * 0.16 : 0;
    const n = (Math.sin(i * 0.55 + j * 1.3) + Math.sin(i * 0.21 - j * 0.9 + 2)) / 4 + 0.5, k = c01((at - i) / 4.5 + 0.5), v = c01(k * (0.66 + n * 0.34) + (1 - k) * (n * 0.32) + shift);
    x.fillStyle = mixC('#d2d2d7', '#55555c', k); x.fillText('-~=+*%'[Math.min(5, Math.floor(v * 6))], (i + 0.5) * cw, (j + 0.5) * h / R);
  }
}
/* 页面骨架只搭一次，之后每来一件事只换里面的内容：轨道和药丸要一直在场，动画才接得上 */
function paint(box, L, st, animate = false) {
  const v = view(L, st); box.style.setProperty('--pl', `${PL}px`);
  $('#s3')?.classList.toggle('is-paused', !!RUN.paused);
  if (!box.querySelector('.alist')) box.innerHTML = `<div data-sl="head"></div>
    <div class="exec-body">
      <div class="exec-main"><div class="track-card"><div class="track-top"></div><div class="track-shell"><div class="alist"><svg class="alanes" aria-hidden="true"></svg><div class="rows"></div>
        <div class="pill" aria-hidden="true"><svg class="pn" viewBox="-9 -12 18 24"><path class="f" d="M3.9 -11.5C1.7 -8.6 -.5 -6.5 -2.7 -4.7L-6.5 -1.6C-7.6 -.7 -7.6 .7 -6.5 1.6L-2.7 4.7C-.5 6.5 1.7 8.6 3.9 11.5L8 11.5V-11.5Z"/><path class="l" d="M3.9 -11.5C1.7 -8.6 -.5 -6.5 -2.7 -4.7L-6.5 -1.6C-7.6 -.7 -7.6 .7 -6.5 1.6L-2.7 4.7C-.5 6.5 1.7 8.6 3.9 11.5"/></svg><div class="pc"><i class="pd"></i><span class="pt pa"></span><span class="pt pb"></span><span class="pt mz" style="visibility:hidden"></span><span class="df dfn"></span></div></div></div></div></div></div>
      <div data-sl="rail" style="display:contents"></div>
    </div>`;
  const df = box.querySelector('.pill .df'), d = RUN.w.art.diff; put(df, d ? `<i>+${d.add}</i><b>−${d.del}</b>` : '');
  put(box.querySelector('[data-sl=head]'), v.header); put(box.querySelector('.track-top'), v.top); put(box.querySelector('[data-sl=rail]'), v.rail);
  box.querySelector('#execClock').textContent = fmtClock(elapsed(L, st));
  const hr = box.querySelector('.hr3'), cv = hr.querySelector('canvas'), to = +hr.dataset.p, from = RUN.pct ?? to, isLive = hr.dataset.live === '1'; RUN.pct = to;
  if (!animate || motion.off || from >= to) { cv.dataset.anim = '0'; drawField(cv, to, RUN.pulsePhase, isLive); }
  else { cv.dataset.anim = '1'; const t0 = performance.now(), ms = 900 / RUN.speed, f = t => { if (!cv.isConnected) return; const p = c01((t - t0) / ms); drawField(cv, from + (to - from) * eTrip(p), RUN.pulsePhase, isLive); if (p < 1) requestAnimationFrame(f); else cv.dataset.anim = '0'; }; drawField(cv, from, RUN.pulsePhase, isLive); requestAnimationFrame(f); }
  return v.rows;
}

/* ================= 过程页时间线引擎（照参考视频转置复刻） =================
   时间单位 = 视频帧（1/60 秒），1× 就是视频原速；长度 = 视频 1080 帧像素 × K。下面的表和曲线都是从视频逐帧量出来的。
   线程模型：灰色主线、靛蓝分支各画一条独立的线，永远不换色；同一时刻所有线头走到同一高度，线用一个裁切框跟着线头露出来；
   节点四周用遮罩挖出一圈缝（半径随节点缩放），线和线头都从缝外冒出来。 */
const K=.34,XM=72,GR='#aeaeb2',IN='#5856d6',GN='#34c759',DOTG='#8c8c90';
const ND={g:{r:41*K,m:55.5*K},b:{r:21*K,m:37.5*K},e:{r:43*K,m:57.5*K}};
/* 节点弹出：每帧的缩放。灰、紫冲到 1.14 回落；绿环冲到 1.24 回落 */
const POP=[0,.22,.43,.59,.71,.82,.93,1,1.05,1.09,1.12,1.14,1.14,1.14,1.12,1.11,1.1,1.08,1.06,1.045,1.03,1.02,1.01,1];
const POPE=[0,.1,.22,.35,.49,.63,.75,.87,.96,1.03,1.1,1.15,1.19,1.22,1.24,1.24,1.24,1.22,1.2,1.18,1.145,1.12,1.1,1.07,1.05,1.03,1.02,1.01,1];
const bz=(p1,p2,t)=>3*(1-t)*(1-t)*t*p1+3*(1-t)*t*t*p2+t*t*t;
const inv=(p1,p2,x)=>{let a=0,b=1,m=.5;for(let i=0;i<22;i++){m=(a+b)/2;bz(p1,p2,m)<x?a=m:b=m;}return m;};
const eTrip=x=>x<=0?0:x>=1?1:bz(0,1,inv(.65,.35,x));   /* 线头行走：cubic-bezier(.65,0,.35,1) */
const eWid=x=>x<=0?0:x>=1?1:bz(0,1,inv(.55,.4,x));     /* 药丸宽度：cubic-bezier(.55,0,.4,1) */
const eCam=x=>x<=0?0:x>=1?1:bz(0,1,inv(.4,.6,x));      /* 镜头平移：cubic-bezier(.4,0,.6,1)，26 帧 */
const lut=(T,f)=>{if(f<=0)return 0;if(f>=T.length-1)return 1;const i=Math.floor(f);return T[i]+(T[i+1]-T[i])*(f-i);};
const mixC=(a,b,p)=>{const h=c=>[1,3,5].map(i=>parseInt(c.slice(i,i+2),16)),x=h(a),y=h(b);return `rgb(${x.map((v,i)=>Math.round(v+(y[i]-v)*p)).join(',')})`;};

const TL={clk:0,due:0,raf:0,last:0,box:null,g:null,trs:[],fade:null,pop:null,row:null,title:null,txt:[],cam:[],settled:true,endAt:0};

/* 药丸内容：e 是刚落地的事件；没有 e 就是「正在做」 */
const diffOn=n=>{const i=E().findIndex(e=>/^开了 PR/.test(e.ti));return !!RUN.w.art.diff&&i>=0&&i<n;};
function pillOf(L,st,landed){
  const e=st.last,n=L.length,nx=E()[n],open=openOf(L).size>0,df=n>0&&diffOn(n);
  if(st.k==='wait')return {h:esc(titleOf(st)),c:'#e8930c',df};
  if(landed||st.k==='end')return {h:e.k==='dg'?`代你定了：${esc(e.dg)}`:mono(e.ti),c:e.k==='end'?GN:e.last?'#e8930c':e.ln>1?LC[e.ln-1]:DOTG,df,fin:e.k==='end'};
  return {h:offline()?'停在这里':`${esc(nameOf(st.a,st.nm))} ${mono(st.t)}…`,c:nx&&nx.k==='end'?GN:open&&nx&&nx.k!=='join'?(NL>2?LC[(nx.ln||1)-1]:IN):DOTG,df};
}

/* 读一遍行高，得到每个节点的中心高度；行高变了再读 */
function tlMeasure(){
  const list=TL.box&&TL.box.querySelector('.alist');if(!list||!list.offsetHeight)return null;
  const R=[...list.querySelectorAll('.ar:not(.stp)')].map(el=>({el,k:el.dataset.k,ln:+el.dataset.ln,op:(el.dataset.op||'').split(',').map(Number),cl:(el.dataset.cl||'').split(',').map(Number),fin:el.dataset.fin==='1',wait:el.dataset.st==='wait',y:el.offsetTop+29}));
  const tail=R.find(r=>r.k==='tail')||null,ev=R.filter(r=>r!==tail),last=ev[ev.length-1]||null;
  const nodes=ev.filter(r=>!r.wait).map(r=>({y:r.y,t:r.k==='end'?'e':r.ln>1?'b':'g',x:r.ln>1?XL[r.ln-1]:XM,c:LC[r.ln>1?r.ln-1:0],row:r}));
  return TL.g={list,svg:list.querySelector('.alanes'),pill:list.querySelector('.pill'),ev,tail,last,nodes,
    stp:tail&&tail.el.previousElementSibling&&tail.el.previousElementSibling.classList.contains('stp')?tail.el.previousElementSibling:null,
    br:XL.slice(1).map((x,i)=>{const n=i+2,fk=ev.find(r=>r.op.includes(n))||null,jn=ev.find(r=>r.cl.includes(n))||null;return {x,fk,jn,open:!!fk&&!jn,back:!!tail&&tail.cl.includes(n),rows:ev.filter(r=>r.ln===n)};}),H:list.offsetHeight,nk:tail?tail.el.dataset.nk:''};
}
/* 搭轨道骨架：三条线、三个线头、每个节点一组圆和一块遮罩 */
function tlBuild(){
  const g=TL.g;if(!g)return;
  const glow=(id,c)=>`<radialGradient id="${id}">${[[0,.3],[.26,.26],[.3,.235],[.4,.18],[.5,.13],[.6,.085],[.7,.05],[.8,.025],[.9,.007],[1,0]].map(([o,a])=>`<stop offset="${o}" stop-color="${c}" stop-opacity="${a}"/>`).join('')}</radialGradient>`;
  const head=(c,gl,col)=>`<g class="${c}" opacity="0"><circle r="${50*K}" fill="url(#${gl})"/><circle r="${12.2*K}" fill="${col}"/></g>`;
  g.svg.setAttribute('height',g.H);g.svg.setAttribute('viewBox',`0 0 ${PL} ${g.H}`);
  g.svg.innerHTML=`<defs>${glow('gwG','#8e8e96')}${glow('gwN',GN)}
    <linearGradient id="lgB" gradientUnits="userSpaceOnUse" x1="0" x2="0"><stop offset="0" stop-color="${GR}" stop-opacity="0"/><stop offset="1" stop-color="${GR}"/></linearGradient>
    <linearGradient id="lgN" gradientUnits="userSpaceOnUse" x1="0" x2="0"><stop offset=".1" stop-color="${GR}"/><stop offset=".86" stop-color="${GN}"/></linearGradient>
    <clipPath id="tlc"><rect x="-20" y="-200" width="200" height="0"/></clipPath>${XL.slice(1).map((_,i)=>`<clipPath id="tlc${i+1}"><rect x="-20" y="-200" width="200" height="0"/></clipPath><linearGradient id="lgP${i+1}" gradientUnits="userSpaceOnUse" x1="0" x2="0"><stop offset="0" stop-color="${LC[i+1]}" stop-opacity="0"/><stop offset="1" stop-color="${LC[i+1]}"/></linearGradient>${glow('gwI'+(i+1),LC[i+1])}`).join('')}
    ${XL.length>2?`<mask id="tlx" maskUnits="userSpaceOnUse" x="-20" y="-200" width="200" height="${g.H+400}"><rect x="-20" y="-200" width="200" height="${g.H+400}" fill="#fff"/><line id="tlxl" x1="${XL[1]}" x2="${XL[1]}" y1="0" y2="0" stroke="#000" stroke-width="13"/></mask>`:''}<mask id="tlm" maskUnits="userSpaceOnUse" x="-20" y="-200" width="200" height="${g.H+400}"><rect x="-20" y="-200" width="200" height="${g.H+400}" fill="#fff"/>${g.nodes.map(n=>`<circle cx="${n.x}" cy="${n.y}" r="${ND[n.t].m}" fill="#000"/>`).join('')}</mask></defs>
    <g mask="url(#tlm)"><g data-svg-lane="1" clip-path="url(#tlc)"><path class="ln lb" stroke="url(#lgB)"/><path class="ln lm" stroke="${GR}"/><path class="ln lg" stroke="url(#lgN)"/></g>${XL.slice(1).map((_,i)=>`<g data-svg-lane="${i+2}" clip-path="url(#tlc${i+1})"${i?' mask="url(#tlx)"':''}><path class="ln lp0" stroke="url(#lgP${i+1})"/><path class="ln lp" stroke="${LC[i+1]}"/></g>`).join('')}
    ${head('hm','gwG',GR)}${XL.slice(1).map((_,i)=>head('hp','gwI'+(i+1),LC[i+1])).join('')}${head('hg','gwN',GN)}</g>
    <g class="ns">${g.nodes.map(n=>{const l=n.row?n.row.ln:1;return n.t==='b'?`<g class="n" data-svg-lane="${l}"><circle cx="${n.x}" cy="${n.y}" fill="${n.c}"/></g>`:n.t==='e'?`<g class="n" data-svg-lane="${l}"><circle cx="${XM}" cy="${n.y}" fill="${GN}"/><circle cx="${XM}" cy="${n.y}" fill="#fff"/></g>`:`<g class="n" data-svg-lane="${l}"><circle cx="${XM}" cy="${n.y}" fill="#dcdce0"/><circle cx="${XM}" cy="${n.y}" fill="${DOTG}"/></g>`;}).join('')}</g>`;
  const q=c=>g.svg.querySelector(c);
  g.q={clip:q('#tlc rect'),lb:q('.lb'),lm:q('.lm'),gap:q('#tlxl'),br:[...g.svg.querySelectorAll('.hp')].map((h,i)=>({h,clip:q(`#tlc${i+1} rect`),grad:q(`#lgP${i+1}`),lp0:g.svg.querySelectorAll('.lp0')[i],lp:g.svg.querySelectorAll('.lp')[i]})),lg:q('.lg'),hm:q('.hm'),hg:q('.hg'),b:q('#lgB'),n:q('#lgN'),mk:[...g.svg.querySelectorAll('mask circle')],ns:[...g.svg.querySelectorAll('.n')]};
  g.nodes.forEach((n,i)=>tlNode(i,1,1));
  applyLaneSpot(RUN.laneSpot);
}
function tlNode(i,s,o){
  const g=TL.g,n=g.nodes[i],c=g.q.ns[i].children,r=ND[n.t].r*s;
  g.q.mk[i].setAttribute('r',ND[n.t].m*s);c[0].setAttribute('r',r);
  if(c[1])c[1].setAttribute('r',r*(n.t==='e'?.6:.44));
  g.q.ns[i].setAttribute('opacity',o);
}
/* S 形：离主线节点中心 50 处离开（或落回），142 处到分支车道，两端切线都沿车道方向 */
const SA=50*K,SB=142*K,SK=(SB-SA)*.57;
const sOut=(y,X)=>`M${XM} ${y+SA}C${XM} ${y+SA+SK} ${X} ${y+SB-SK} ${X} ${y+SB}`;
const sIn=(y,X)=>`V${y-SB}C${X} ${y-SB+SK} ${XM} ${y-SA-SK} ${XM} ${y-SA}`;
const sMix=p=>bz(0,1,inv(.57,.43,c01(p)));
/* 分支线头在高度 y 处的横坐标 */
function brX(y,fy,jy,X){
  if(fy!=null&&y<fy+SB)return XM+(X-XM)*sMix((y-fy-SA)/(SB-SA));
  if(jy!=null&&y>jy-SB)return X+(XM-X)*sMix((y-jy+SB)/(SB-SA));
  return X;
}
const setD=(el,d)=>{if(el._d!==d){el._d=d;el.setAttribute('d',d);}};
function tlWidth(p){
  const b=TL.g.pill,m=b.querySelector('.mz');m.className='pt mz'+(p.fin?' fin':'');m.innerHTML=p.h;p.w=m.offsetWidth;m.innerHTML='';
  p.dw=b.querySelector('.df').offsetWidth;p.W=32+p.w+(p.df?10+p.dw:0)+17;return p;
}

/* 画一帧：只由 TL.clk 和各条轨的起点决定，任意时刻都能直接算出来 */
function tlDraw(){
  const g=TL.g;if(!g||!g.q)return;const f=TL.clk,q=g.q;
  /* 1 线头走到哪 */
  const yOf=k=>k==='tail'?(g.tail?g.tail.y:g.last?g.last.y:0):k==='birth'?yOf('tail')-184*K:k==='prev'?(g.ev.length>1?g.ev[g.ev.length-2].y:yOf('last')-184*K):g.last?g.last.y:yOf('tail');
  let tr=null;for(const t of TL.trs)if(t.t0<=f)tr=t;
  const go=tr?tr.to==='tail':TL.settled&&!!g.tail;
  const goal=tr?yOf(tr.to):yOf(go?'tail':'last'),p=tr?eTrip((f-tr.t0)/tr.D):1,from=tr?yOf(tr.from):goal,y=from+(goal-from)*p;
  /* 2 三条线的完整走向 */
  const first=g.ev[0]?g.ev[0].y:goal,lastN=g.nodes[g.nodes.length-1],nk=go?g.nk:g.last?g.last.k:'',toEnd=nk==='end';
  const prevN=toEnd?(go?lastN:g.nodes[g.nodes.length-2]):null,y0=first-160*K,mEnd=toEnd?(prevN?prevN.y:y0):goal;
  if(q._y0!==y0){q._y0=y0;q.b.setAttribute('y1',y0);q.b.setAttribute('y2',y0+53*K);}
  setD(q.lb,`M${XM} ${y0}V${Math.min(mEnd,y0+53*K)}`);setD(q.lm,mEnd>y0+53*K?`M${XM} ${y0+53*K-.5}V${mEnd}`:'');
  /* 每条分支各画各的，起点是放出它的那个主线节点，终点是收它的那个。先做完还没收的停在自己最后一个点上，要收的时候从那里接着走 */
  const brs=g.br.map((b,n)=>{
    const u=q.br[n],X=b.x,lr=b.rows[b.rows.length-1]||null,fin=!!lr&&lr.fin,o={...b,u,on:false,y:0,end:0},fy=b.fk?b.fk.y:null,jy=b.jn?b.jn.y:go&&b.back?goal:null;
    const joining=(go&&b.back)||(!go&&!!tr&&!!b.jn&&g.last===b.jn);
    if(!(b.fk?b.fk!==g.last||go:b.rows.length)){setD(u.lp0,'');setD(u.lp,'');return o;}
    const end=jy!=null?jy-SA:fin?lr.y:(go&&b.open)||(g.last&&fy!=null&&!g.filtered)?goal:lr?lr.y:goal;
    if(fy==null){const a=b.rows[0].y-SB,ya=a+53*K;u.grad.setAttribute('y1',a);u.grad.setAttribute('y2',ya);setD(u.lp0,`M${X} ${a}V${Math.min(ya,end)}`);setD(u.lp,`M${X} ${ya-.5}`+(jy!=null?sIn(jy,X):`V${Math.max(ya,end)}`));}
    else{setD(u.lp0,'');setD(u.lp,sOut(fy,X)+(jy!=null?sIn(jy,X):end>fy+SB?`V${end}`:''));}
    const fr=joining&&fin?lr.y+(goal-lr.y)*p:y;
    u.clip.setAttribute('height',Math.max(0,200+fr+(p>=1||fr>=goal-.3?20:0)));
    o.y=Math.min(fr,end);o.X=brX(o.y,fy,jy,X);
    /* 这条线竖着走的那一段，给外道的线让缝用 */
    o.v0=fy!=null?fy+SB:b.rows[0].y-SB;o.v1=Math.min(fr,jy!=null?jy-SB:end);
    o.on=joining||(fin?!go&&g.last===lr:(go&&b.open)||(!go&&!!g.last&&!b.jn&&end>=goal-SA-1));
    o.k=jy!=null?c01((jy-SA*.55-fr)/4):1;return o;
  });
  /* 外道的线横穿内道时从底下过：交叉处留一道和节点四周一样的缝 */
  if(q.gap&&brs[0]){const i=brs[0];q.gap.setAttribute('y1',i.v0||0);q.gap.setAttribute('y2',Math.max(i.v0||0,i.v1||0));}
  const gEnd=goal-SA;
  if(toEnd&&prevN){q.n.setAttribute('y1',prevN.y+SA);q.n.setAttribute('y2',gEnd);setD(q.lg,`M${XM} ${prevN.y}V${gEnd}`);}else setD(q.lg,'');
  q.clip.setAttribute('height',Math.max(0,200+y+(p>=1||y>=goal-.3?20:0)));
  /* 3 线头：走的时候带恒定光晕，8 帧浮现；到站后 10 帧淡出；分支和绿线的头到了线端就收掉 */
  let op=g.tail||(g.last&&g.last.wait)?1:0;
  if(tr)op=c01((f-tr.t0)/8);else if(TL.trs.length)op=0;
  if(TL.fade&&f>=TL.fade.t0&&(!tr||tr.t0<=TL.fade.t0))op=1-c01((f-TL.fade.t0)/10);
  const hd=(el,x,yy,o)=>{el.setAttribute('transform',`translate(${x} ${yy})`);el.setAttribute('opacity',o);};
  hd(q.hm,XM,y,toEnd?0:op);
  brs.forEach(o=>o.on?hd(o.u.h,o.X,o.y,op*o.k):o.u.h.setAttribute('opacity',0));
  hd(q.hg,XM,Math.min(y,gEnd),toEnd&&go?op*c01((gEnd+5-y)/4):0);
  /* 4 节点弹出 */
  if(TL.pop){const i=g.nodes.length-1,n=g.nodes[i],d=f-TL.pop.t0;if(n){tlNode(i,lut(n.t==='e'?POPE:POP,d),d<=0?0:n.t==='e'?c01(d/5):1);if(d>30)TL.pop=null;}}
  /* 5 时间和正文：和节点同时从模糊淡入；标题等药丸走开再露出来 */
  const blurIn=(el,d,n,dx)=>{if(!el)return;if(d>=n){el.style.opacity=el.style.filter=el.style.transform='';return;}const v=Math.pow(1-c01(d/n),2);el.style.opacity=d<=0?0:1-Math.pow(1-d/n,2.2);el.style.filter=`blur(${(3.2*v).toFixed(2)}px)`;el.style.transform=dx?`translateX(${(dx*3.7*v).toFixed(2)}px)`:`translateY(${(3.7*v).toFixed(2)}px)`;};
  const le=g.last&&g.last.el;
  if(le&&TL.row){const d=f-TL.row.t0;blurIn(le.querySelector('.tm'),d,12,-1);le.querySelectorAll('.bd>:not(.at)').forEach(x=>blurIn(x,d-2,12));if(d>16)TL.row=null;}
  /* 药丸往下走会经过说明文字：碰到之前先淡掉，走过去再露出来，不让两层字叠在一起 */
  if(le&&tr&&go&&!TL.row)le.querySelectorAll('.bd>:not(.at)').forEach(x=>{const t=le.offsetTop+x.offsetTop,gap=Math.max(t-(y+19),y-19-t-x.offsetHeight);x.style.opacity=p>=1||gap>=3?'':c01((gap+9)/12);});
  const at=le&&le.querySelector('.at');if(le)le.classList.toggle('is-now',TL.txt.length>0&&!go);
  if(at&&!TL.txt.length)at.style.opacity='';else if(at){const away=go&&y-(g.last?g.last.y:0)>19;if(!away&&!(TL.settled&&go)){at.style.opacity=0;TL.title=null;}else if(TL.settled&&!TL.title)at.style.opacity='';else{if(!TL.title)TL.title={t0:f};blurIn(at,f-TL.title.t0,12);}}
  /* 下一阶段的小标题：线头走到它跟前才露出来 */
  if(g.stp){const sy=g.stp.offsetTop+20;if(TL.settled)blurIn(g.stp,99,12);else if(!go||y<sy+26){TL.stp=null;g.stp.style.opacity=0;}else{if(!TL.stp)TL.stp={t0:f};blurIn(g.stp,f-TL.stp.t0,12);}}
  /* 6 药丸 */
  const b=g.pill;if(!TL.txt.length){b.style.display='none';}else{
    b.style.display='';b.style.transform=`translate3d(0,${(y-19).toFixed(2)}px,0)`;
    let i=0;while(i<TL.txt.length-1&&TL.txt[i+1].t0<=f)i++;
    const cur=TL.txt[i],prev=TL.txt[i-1]||null,d=f-cur.t0,A=b.querySelector('.pa'),B=b.querySelector('.pb'),D=b.querySelector('.df');
    const put=(el,c)=>{const k=c?c.h:'';if(el._h!==k){el._h=k;el.innerHTML=k;}el.className='pt '+(el===A?'pa':'pb')+(c&&c.fin?' fin':'');};
    put(A,prev&&d<6?prev:null);put(B,cur);
    const inAt=cur.prog?11:4,inN=cur.prog?8:12,u=c01((d-inAt)/inN),v=Math.pow(1-u,2);
    A.style.opacity=1-c01(d/6);
    if(!prev||u>=1){B.style.opacity=1;B.style.filter=B.style.transform='';}
    else{B.style.opacity=u<=0?0:1-Math.pow(1-u,2.2);B.style.transform=`translateY(${(3.7*v).toFixed(2)}px)`;B.style.filter=cur.prog?'':`blur(${(3.2*v).toFixed(2)}px)`;}
    const wp=prev?eWid((d-(cur.prog?4:2))/(cur.prog?22:20)):1,W=prev?prev.W+(cur.W-prev.W)*wp:cur.W;
    b.style.width=W.toFixed(2)+'px';
    b.querySelector('.pd').style.background=prev?mixC(prev.c,cur.c,u):cur.c;
    const was=prev?prev.df:cur.df;
    if(!cur.df&&!was)D.style.visibility='hidden';
    else{D.style.visibility='';const right=W-17-cur.dw;D.style.opacity=was?1:c01((d-5)/6);D.style.transform=`translateX(${(was?right:Math.max(right,32+cur.w*c01(wp*1.6)+10*wp)).toFixed(2)}px)`;}
  }
}
/* 谁在滚：程序每次滚动都记下滚到哪（AUTO），实际位置对不上就是使用者在动，滚轮、触摸、翻页键、拖滚动条都一样。
   使用者一动，正在跑的自动滚动让位（GL 换号作废），要不要继续跟随看他停在哪。
   手势信号比页面真正动起来早一点，这时新开一段自动滚动会把手势冲掉，所以动手后 0.25 秒内（HOLD）不开新的 */
let AUTO=0,GL=0,HOLD=0,GLA=0,holdT=0,ACK=0;
const gesture=()=>{GL++;ACK=scrollY;HOLD=performance.now()+250;clearTimeout(holdT);holdT=setTimeout(syncFollow,270);};
export const autoTo=y=>{scrollTo(0,y);AUTO=scrollY;},moved=()=>Math.abs(scrollY-AUTO)>2;
/* 镜头：线头走的时候页面平滑跟下去，整层叠一个只沿运动方向的模糊，强度跟速度走（视频里平移时就是这样糊的） */
const mbEl=()=>$('#tlmb feGaussianBlur');
function camGoal(){
  const g=TL.g;if(!g)return scrollY;const z=parseFloat(document.documentElement.style.zoom)||1,top=g.list.getBoundingClientRect().top+scrollY;
  const t=g.tail?g.tail:g.last;if(!t)return scrollY;
  let y=top+t.y*z-innerHeight*.6;if(t.wait)y=Math.max(y,top+(t.el.offsetTop+t.el.offsetHeight)*z-innerHeight+40);
  return Math.max(0,Math.min(y,document.documentElement.scrollHeight-innerHeight));
}
function tlCam(dt){
  const c=TL.cam[0],g=TL.g;if(!c||TL.clk<c.t0)return;
  const stop=()=>{g.list.style.filter='';TL.cam.shift();syncFollow();};
  if(c.from==null){if(performance.now()<HOLD){c.t0=TL.clk;return;}AUTO=c.from=c.y=scrollY;c.k=GL;c.to=camGoal();if(c.to-c.from<6)return stop();}
  if(moved())gesture();
  if(!RUN.follow||c.k!==GL)return stop();
  const p=(TL.clk-c.t0)/26,ny=c.from+(c.to-c.from)*eCam(p),v=Math.abs(ny-c.y)/Math.max(dt,.5);c.y=ny;
  autoTo(ny);if(p>=1)return stop();
  const s=Math.min(2.6,v*.24);mbEl().setAttribute('stdDeviation',`0 ${s.toFixed(2)}`);g.list.style.filter=s>.25?'url(#tlmb)':'';
}
const tlBusy=()=>!TL.settled&&(TL.clk<TL.endAt||TL.cam.length>0);
function tlTick(now){
  TL.raf=0;const dt=Math.min(6,Math.max(0,(now-TL.last)*.06))*RUN.speed;TL.last=now;
  if(!RUN.on||RUN.paused||!TL.g||!TL.g.list.isConnected)return;
  TL.clk+=dt;tlDraw();tlCam(dt);
  if(tlBusy())TL.raf=requestAnimationFrame(tlTick);else tlSettle();
}
/* 暂停就停住这一帧，继续时从这一帧接着走 */
function tlRun(){if(!TL.raf&&!TL.settled){TL.last=performance.now();TL.raf=requestAnimationFrame(tlTick);}}
/* 收尾：所有轨归位到静止画面 */
function tlSettle(){
  if(TL.settled)return;const camWas=TL.cam.length;TL.settled=true;TL.trs=[];TL.fade=TL.pop=TL.row=TL.title=null;TL.cam=[];if(camWas)syncFollow();TL.txt=TL.txt.slice(-1);TL.txt.forEach(t=>t.t0=-99);
  if(TL.g){TL.g.list.style.filter='';TL.g.nodes.forEach((n,i)=>tlNode(i,1,1));tlDraw();}
}
/* 静态画面：筛选、聚焦、减少动效、初次打开都走这里 */
function tlStill(box,L,st){
  cancelAnimationFrame(TL.raf);TL.raf=0;TL.box=box;TL.cam=[];TL.settled=false;TL.trs=[];TL.txt=[];TL.due=TL.endAt=TL.clk;
  const g=tlMeasure();if(!g){TL.settled=true;return;}
  g.filtered=RUN.fA!=='all'||RUN.focusStage!==null;tlBuild();
  if(g.tail||(g.last&&(g.last.wait||g.last.k==='end')))TL.txt=[tlWidth({...pillOf(L,st,false),t0:-99})];
  tlSettle();tlDraw();tlWatch(g.list);
}
/* 新事件：线头淡出 → 旧字淡出 → 节点弹出，同时时间、正文、药丸新字从模糊淡入 → 停一会 → 药丸换成「正在做」→ 线头出发 */
const tripLen=d=>Math.max(30,Math.min(58,32+(d/K-184)*.163));
function tlPlay(box,L,st,how){
  const prevTr=TL.trs[TL.trs.length-1],prevTx=TL.txt[TL.txt.length-1],fresh=TL.settled;
  cancelAnimationFrame(TL.raf);TL.raf=0;TL.box=box;const f=TL.clk=Math.max(TL.clk,TL.due);
  const g=tlMeasure();if(!g)return;
  tlWatch(g.list);g.filtered=false;tlBuild();TL.settled=false;TL.title=TL.stp=null;TL.cam=TL.cam.filter(c=>c.from!=null);TL.row=null;TL.pop=null;TL.fade=null;TL.last=0;
  if(how==='birth'){
    TL.txt=[tlWidth({...pillOf(L,st,false),t0:-99})];const D=32;
    TL.trs=[{t0:f+6,D,from:'birth',to:'tail'}];TL.due=f+6+D*.86;TL.endAt=f+44;tlRun();return;
  }
  const old=prevTx?tlWidth({...prevTx,t0:-99}):tlWidth({...pillOf(L,st,true),t0:-99}),tail=g.tail,last=g.last;
  /* 上一段还差最后几帧：接着走完，不跳 */
  TL.trs=prevTr&&!fresh&&f<prevTr.t0+prevTr.D?[{...prevTr,from:'prev',to:'last'}]:[];
  if(st.k==='wait'){
    /* 等你确认：节点不落地，线头带光晕停着，药丸换字，卡片淡入 */
    TL.txt=[old,tlWidth({...pillOf(L,st,false),t0:f+4,prog:1})];TL.row={t0:f+15};TL.cam.push({t0:f+15});TL.due=TL.endAt=f+46;tlRun();return;
  }
  const end=last.k==='end',tx=f+(end?2:g.ev.length===1?7:12),pop=tx+(end?1:2.5);
  TL.fade={t0:f};TL.pop={t0:pop};TL.row={t0:pop};tlNode(g.nodes.length-1,0,0);
  TL.txt=[old,tlWidth({...pillOf(L,st,true),t0:tx})];
  if(!tail){TL.due=TL.endAt=pop+40;tlRun();return;}
  const pr=pop+55,dep=pr+21,D=tripLen(tail.y-last.y);
  TL.txt.push(tlWidth({...pillOf(L,st,false),t0:pr,prog:1}));
  TL.trs.push({t0:dep,D,from:'last',to:'tail'});TL.cam.push({t0:dep+12});
  TL.due=dep+D*.86;TL.endAt=dep+Math.max(D,40)+2;tlRun();
}
/* 字体晚到、窗口缩放会让行高变：重新量一遍，正在播的接着播 */
function tlWatch(list){
  list._h=list.offsetHeight;if(list._ro||!window.ResizeObserver)return;
  list._ro=new ResizeObserver(()=>{if(list.offsetHeight===list._h||!list.offsetHeight||!list.isConnected)return;list._h=list.offsetHeight;tlRefit();});list._ro.observe(list);
}
function tlRefit(){const was=TL.g;if(!RUN.on||!was)return;const g=tlMeasure();if(!g)return;g.filtered=was.filtered;tlBuild();TL.txt.forEach(tlWidth);if(TL.pop)tlNode(g.nodes.length-1,0,0);tlDraw();}

/* keep：跟随用，等的时候或半路上不再跟随就停 */
export function glide(target,ms=750,keep=()=>true){
  const k=++GL;
  const goal=()=>{const t=typeof target==='function'?target():target;return Math.max(0,Math.min(t,document.documentElement.scrollHeight-innerHeight));};
  let from=AUTO=scrollY,t0=performance.now();GLA=k;
  return new Promise(res=>{
    const done=()=>{if(GLA===k)GLA=0;syncFollow();res();};
    const f=now=>{
      if(k!==GL||!keep())return done();
      if(performance.now()<HOLD){from=AUTO=scrollY;t0=now;requestAnimationFrame(f);return;}
      if(moved()){gesture();return done();}
      if(motion.off){autoTo(goal());return done();}
      const p=Math.max(0,Math.min(1,(now-t0)/ms)),e=p<.5?4*p*p*p:1-Math.pow(-2*p+2,3)/2;autoTo(from+(goal()-from)*e);
      p<1?requestAnimationFrame(f):done();
    };
    if(motion.off&&performance.now()>=HOLD)f(t0);else requestAnimationFrame(f);
  });
}

function applyLaneSpot(spotId) {
  const list = $('#s3 .alist'); if (!list) return;
  list.classList.toggle('lane-spot', !!spotId);
  list.querySelectorAll('.ar.ev').forEach(r => {
    const ln = +r.dataset.lane || 1, k = r.dataset.k;
    r.classList.toggle('lane-hl', !spotId || ln === spotId || k === 'fork' || k === 'join');
  });
  const svg = list.querySelector('.alanes');
  if (svg) svg.querySelectorAll('[data-svg-lane]').forEach(el => { const ln = +el.dataset.svgLane; el.style.opacity = !spotId ? '' : (ln === spotId ? '1' : '0.22'); });
}

function syncProcScroll() {
  if (!RUN.on || !RUN.w || !$('#s3')?.classList.contains('show')) return;
  const st = stateOf(shownEv());
  const cpa = $('#s3 .cpa');
  if (cpa && st.k === 'wait') {
    const r = cpa.getBoundingClientRect(), inView = r.top < innerHeight - 56 && r.bottom > 104;
    if (inView !== RUN.cpaInView) {
      RUN.cpaInView = inView;
      const choice = recommendedChoice(st.last.choices, st.last.rec);
      const okBtn = choice ? $(`#s3 .nowc [data-cp="${CSS.escape(choice)}"]`) : $('#s3 .nowc [data-cp]');
      const jumpBtn = $('#s3 .nowc .jump-link');
      if (okBtn) okBtn.classList.toggle('pr', !inView);
      if (jumpBtn) jumpBtn.style.display = inView ? 'none' : '';
    }
  } else if (RUN.cpaInView) RUN.cpaInView = false;
  if (RUN.focusStage === null) {
    const stps = [...document.querySelectorAll('#s3 .ar[data-stage]')];
    if (!stps.length) return;
    const atBottom = scrollY + innerHeight >= document.documentElement.scrollHeight - 24;
    let cur = 0;
    if (atBottom) cur = +stps.at(-1).dataset.stage;
    else for (const el of stps) if (el.getBoundingClientRect().top <= 176) cur = +el.dataset.stage;
    if (cur !== RUN.spyStage) {
      RUN.spyStage = cur;
      document.querySelectorAll('#s3 .ms-item').forEach((btn, idx) => btn.classList.toggle('spy', idx === cur));
    }
  }
}

function flashProcRow(el, isCard = false) {
  if (!el) return;
  const cls = isCard ? 'flash-card' : 'flash';
  el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls);
  setTimeout(() => el.classList.remove(cls), 1100);
}

function renderRun(isNew) {
  const L = shownEv(), st = stateOf(L), box = $('#s3live'), typed = $('#cpOwn')?.value ?? '';
  const rows = paint(box, L, st, isNew === 'new');
  box.querySelector('.rows').innerHTML = rows;
  if (typed && $('#cpOwn')) $('#cpOwn').value = typed;
  // 有筛选、聚焦，或系统要求减少动效：直接给最终画面
  const plain = motion.off || !isNew || RUN.fA !== 'all' || RUN.focusStage !== null;
  if (plain) tlStill(box, L, st); else tlPlay(box, L, st, isNew);
  // 静态画面没有镜头跟随，这里直接把最新一件带进视野
  if (plain && isNew && RUN.follow) glide(camGoal, 400, () => RUN.follow);
  startClock();
  applyLaneSpot(RUN.laneSpot);
  syncFollow();
  requestAnimationFrame(syncProcScroll);
}
// 只换顶部和右栏，不动时间线：暂停、倍速、日志和产物更新用
function renderChrome() { const L = shownEv(); paint($('#s3live'), L, stateOf(L), false); startClock(); requestAnimationFrame(syncProcScroll); }

const nearBottom = () => scrollY >= camGoal() - 160;
// 「几条新事件」不单独记账：只记看到第几件（RUN.seen），每次滚动、来新事件、自动滚动停下、手势结束都重新算一遍。
// 停在最新处、手也停了才算看到，而且只算当前筛选下真的显示出来的（RUN.vis）；没在最新处又没有自动滚动在路上，就亮提示
function syncFollow() {
  if (!RUN.on || !RUN.w) return;
  if (RUN.seen == null) RUN.seen = RUN.n;
  // 拖滚动条没有自己的信号，从位置对不上认出来，和滚轮一样算手势；同一个位置只算一次，停住就不再续
  if (moved() && scrollY !== ACK) gesture();
  const vis = RUN.vis, near = vis.length > 0 && nearBottom();
  if (vis.length && moved()) RUN.follow = near;
  if (near) RUN.follow = true;
  const going = RUN.follow && (GLA > 0 || TL.cam.length > 0);
  if (near && !going && performance.now() >= HOLD) RUN.seen = Math.max(RUN.seen, vis.at(-1) + 1);
  const n = vis.filter(i => i >= RUN.seen).length, p = $('#newpill'), on = n > 0 && !near && !going;
  if (on) p.querySelector('span').textContent = `${n} 条新事件`;
  p.classList.toggle('show', on);
}

function step() {
  if (RUN.paused || atEnd()) return false;
  RUN.n += 1;
  renderRun('new');
  if (!atEnd()) return true;
  if (isEnd(E().at(-1))) {
    const live = !RUN.replay, id = RUN.w.id;
    RUN.replay = false;
    // 在眼前做完的：看一眼收工，再去报告；重播完的停在这里
    if (live) RUN.timer = setTimeout(() => { if (RUN.on && RUN.w.id === id) onFinished(); }, 2400);
    else renderChrome();
  } else if (RUN.replay) { RUN.replay = false; renderChrome(); }
  return false;
}
// 下一件事什么时候到：线头快走到站的时候
function loop() {
  clearTimeout(RUN.timer);
  if (RUN.paused) return;
  const f = TL.settled ? 55 : Math.max(0, TL.due - TL.clk);
  RUN.timer = setTimeout(() => { if (RUN.on && step()) loop(); }, motion.off ? Math.round(2000 / RUN.speed) : f / 0.06 / RUN.speed);
}
// 从头播：先只有药丸，灰点浮出来往下走，身后拖出第一段线
function replay() {
  clearTimeout(RUN.timer);
  Object.assign(RUN, { replay: true, n: 0, seen: 0, paused: false, follow: true, focusStage: null, laneSpot: null, cpaInView: false, fA: 'all', pct: undefined });
  GL += 1;
  autoTo(0);
  TL.trs = [];
  TL.txt = [];
  TL.settled = true;
  renderRun('birth');
  loop();
}

const mark = e => `${e.t}|${e.ti}|${e.st ?? ''}`;
// 拿到一件工程的数据就调它：换了一件从头画；同一件接着往下走；只有日志、产物变了就只换右栏
export function showWork(work) {
  const old = RUN.w, same = old?.id === work.id;
  RUN.w = work;
  if (!same || old.events.length !== work.events.length || old.endedAt !== work.endedAt) loadRelay(work);
  if (!same) {
    clearTimeout(RUN.timer);
    Object.assign(RUN, { n: work.events.length, replay: false, paused: false, fA: 'all', focusStage: null, laneSpot: null, spyStage: 0, cpaInView: false, follow: true, seen: null, pct: undefined, own: false, busy: false });
    if (RUN.on) renderRun(false);
    return;
  }
  // 画面停着、或正在重播时来了要他定的事，或者停着时任务收工了：不等他点继续，直接跳到最新处，
  // 不然提问被盖住、或者任务早停了页面还写在跑。只换画面，不替他跳去报告
  const ask = work.events.at(-1), before = old.events.at(-1);
  const asked = asks(ask) && !(asks(before) && before.run === ask.run && before.wait === ask.wait);
  if (RUN.on && ((RUN.paused || RUN.replay) && asked || RUN.paused && !old.endedAt && work.endedAt)) {
    clearTimeout(RUN.timer);
    Object.assign(RUN, { replay: false, paused: false, n: work.events.length, follow: true, fA: 'all', focusStage: null });
    renderRun(false);
    requestAnimationFrame(() => autoTo(camGoal()));
    return;
  }
  // 停着时也要把顶上和右栏换成最新的：T3 关没关、读不读得到，不等他点继续
  if (RUN.on && RUN.replay && RUN.paused) renderChrome();
  if (!RUN.on || RUN.replay) return;
  if (old.online !== work.online && RUN.n === old.events.length && RUN.n === work.events.length) { renderRun(false); return; }
  const was = old.events.slice(0, RUN.n), i = was.findIndex((e, k) => mark(e) !== mark(work.events[k] ?? {}));
  if (i === RUN.n - 1 && was[i].k === 'cp') { RUN.own = false; renderRun('ans'); } else if (i >= 0) { RUN.n = work.events.length; renderRun(false); return; }
  const last = old.events.at(-1), next = work.events.at(-1);
  if (RUN.n < work.events.length) { if (RUN.paused) renderChrome(); else loop(); } else if (last?.k === 'cp' && (last.rec !== next.rec || last.q !== next.q || JSON.stringify(last.choices) !== JSON.stringify(next.choices) || old.online !== work.online)) renderRun(false); else if (i < 0) renderChrome();
}
// 进到这一页：在跑的停在最新处，收工的从头看
export function enterProcess() {
  RUN.on = true;
  if (!RUN.w) return;
  renderRun(false);
  requestAnimationFrame(() => autoTo(RUN.w.endedAt ? 0 : camGoal()));
}
export function leaveProcess() {
  RUN.on = false;
  clearTimeout(RUN.timer);
  clearInterval(RUN.clockTimer);
  clearInterval(RUN.pulseTimer);
  RUN.pulseTimer = null;
  $('#newpill').classList.remove('show');
  if (RUN.replay || RUN.paused) { RUN.replay = false; RUN.paused = false; RUN.n = E().length; }
}

async function answer(choice, reason = '', done = '') {
  const e = E().findLast(x => x.k === 'cp' && x.st === 'wait');
  if (!e || RUN.busy || answered(e)) return;
  RUN.busy = true;
  renderRun(false);
  try { const { verified } = await api('/api/questions/answer', { workId: RUN.w.id, runId: e.run, wait: e.wait, choice, ...(choice === recommendedChoice(e.choices, e.rec) ? { recommended: e.rec } : {}), ...(reason ? { reason } : {}) }); if (!verified) toast(UNSURE, 5000); else if (done) toast(done); } catch (err) { toast(err.message, 4000); }
  // 等页面刷新到再放开按钮：答复送到了、T3 已经不再等这一条，这中间不能让他再点一次
  await onAnswered();
  RUN.busy = false;
  if (RUN.on) renderRun(false);
}

// 托管状态变了只换顶上那一条
export const refreshHead = () => { if (RUN.on && RUN.w) renderChrome(); };

export function initProcess({ finished, answered, gotoReport }) {
  onFinished = finished;
  onAnswered = answered;
  $('#s3').addEventListener('click', e => {
    const hit = s => e.target.closest(s);
    let x;
    if ((x = hit('[data-cp]'))) {
      const v = x.dataset.cp;
      if (v === '再拆一次') { answer(v, RESPLIT, '已通知重新拆解'); return; }
      if (!NEED_REASON[v]) { answer(v); return; }
      RUN.own = v;
      renderRun(false);
      $('#cpOwn').focus();
    } else if ((x = hit('[data-cpfile]'))) {
      const e = stateOf(shownEv()).last, name = x.dataset.cpfile;
      api(`/api/works/${RUN.w.id}/open`, { run: e.run, wait: e.wait, name }).then(() => toast(`已打开「${name}」`), err => toast(err.message, 4000));
    } else if (hit('[data-cpown]')) {
      const v = $('#cpOwn').value.trim();
      if (v) answer(RUN.own, v); else $('#cpOwn').focus();
    } else if ((x = hit('[data-fa]'))) { RUN.fA = x.dataset.fa; if (RUN.fA !== 'all') RUN.laneSpot = null; renderRun(false); } else if ((x = hit('button[data-stage]'))) {
      const s = Number(x.dataset.stage);
      RUN.focusStage = RUN.focusStage === s ? null : s;
      if (RUN.focusStage !== null) RUN.laneSpot = null;
      renderRun(false);
    } else if ((x = hit('[data-stage-jump]'))) {
      const s = Number(x.dataset.stageJump);
      if (RUN.focusStage !== null || RUN.fA !== 'all') { RUN.focusStage = null; RUN.fA = 'all'; renderRun(false); }
      requestAnimationFrame(() => {
        const target = $(`#s3 .ar.stp[data-stage="${s}"]`) || $(`#s3 .ar[data-stage="${s}"]`);
        if (target) { glide(Math.max(0, target.getBoundingClientRect().top + scrollY - 124), 480); setTimeout(() => flashProcRow(target.nextElementSibling || target), 180); }
      });
    } else if (hit('[data-jump-cpa]')) {
      if (RUN.focusStage !== null || RUN.fA !== 'all') { RUN.focusStage = null; RUN.fA = 'all'; renderRun(false); }
      requestAnimationFrame(() => {
        const cpa = $('#s3 .cpa');
        if (cpa) { glide(Math.max(0, cpa.getBoundingClientRect().top + scrollY - Math.max(160, innerHeight * 0.42)), 520); setTimeout(() => flashProcRow(cpa, true), 240); }
      });
    } else if ((x = hit('[data-jump-anchor]'))) {
      const anc = x.dataset.jumpAnchor;
      if (RUN.focusStage !== null || RUN.fA !== 'all') { RUN.focusStage = null; RUN.fA = 'all'; renderRun(false); }
      requestAnimationFrame(() => {
        const hits = document.querySelectorAll(`#s3 [data-anchor="${anc}"]`);
        const row = hits[hits.length - 1];
        if (row) { glide(Math.max(0, row.getBoundingClientRect().top + scrollY - 160), 480); setTimeout(() => flashProcRow(row), 200); }
      });
    } else if ((x = hit('[data-lane-spot]'))) {
      const id = Number(x.dataset.laneSpot);
      RUN.laneSpot = RUN.laneSpot === id ? null : id;
      document.querySelectorAll('#s3 [data-lane-spot]').forEach(el => el.classList.toggle('on', Number(el.dataset.laneSpot) === RUN.laneSpot));
      applyLaneSpot(RUN.laneSpot);
    } else if (hit('[data-clear-stage]')) { RUN.focusStage = null; renderRun(false); } else if (hit('[data-replay]')) { replay(); toast('从头重播'); } else if ((x = hit('.orig')) && !x.href.startsWith('https://github.com/') && !RUN.w.online) { e.preventDefault(); toast('T3 Code 没在运行，打开以后再看'); }
    else if (hit('[data-toggle-play]')) {
      RUN.paused = !RUN.paused;
      renderChrome();
      $('#s3 [data-toggle-play]')?.focus({ preventScroll: true });
      clearTimeout(RUN.timer);
      if (!RUN.paused) { tlRun(); loop(); }
    } else if ((x = hit('[data-spd]'))) {
      RUN.speed = Number(x.dataset.spd);
      renderChrome();
      $(`#s3 [data-spd="${RUN.speed}"]`)?.focus({ preventScroll: true });
      if (!RUN.paused && !atEnd()) loop();
    } else if (hit('[data-goto-report]')) gotoReport();
  });
  $('#s3').addEventListener('keydown', e => { if (e.key === 'Enter' && !imeKey(e) && e.target.id === 'cpOwn') { e.preventDefault(); $('#s3 [data-cpown]').click(); } });
  $('#newpill').addEventListener('click', () => { RUN.follow = true; glide(camGoal, 550); syncFollow(); });
  const SCROLL_KEYS = ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '];
  ['wheel', 'touchstart', 'touchmove'].forEach(ty => addEventListener(ty, gesture, { passive: true }));
  addEventListener('keydown', e => { const t = e.target.tagName; if (SCROLL_KEYS.includes(e.key) && t !== 'INPUT' && t !== 'TEXTAREA' && !(t === 'BUTTON' && e.key === ' ')) gesture(); });
  $('#s3').addEventListener('mouseover', e => { const lb = e.target.closest?.('.lane-btn'); if (lb && !RUN.laneSpot) applyLaneSpot(Number(lb.dataset.laneSpot)); });
  $('#s3').addEventListener('mouseout', e => { const lb = e.target.closest?.('.lane-btn'); if (lb && !RUN.laneSpot && !lb.contains(e.relatedTarget)) applyLaneSpot(null); });
  addEventListener('scroll', () => { syncFollow(); syncProcScroll(); }, { passive: true });
  addEventListener('resize', () => { tlRefit(); syncProcScroll(); });
}
