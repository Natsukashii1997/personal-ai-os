// ④ 报告：居中一张报告框，从上到下一条轴。一套模板，换任务只换数据：report(D) 只认服务端 works.mjs 的 buildReport 给的字段，不认具体是哪种任务
//   wf 工作流名 · host 是否托管 · t0 t1 起止 · st c 状态和语气（ok / warn / neu）· ok 是否做成
//   h 标题三段，最后一段用重点色 · lead 一句话说清 · fig 三个数字（第一个数固定是 AI 用时，自动算）
//   gain 做成了什么：[什么事, 原来, 现在]，没有就用 out 列做好的部分 · live 合并情况
//   spans 谁从几点做到几点 · steps 步骤和开始时间 · miss 没走到的步骤 · gaps 跳过的步骤 · note 某一家的异常
//   每条文字都是一句话，原文在 full / raw 里
//   doc 只交报告的那种才有：text 全文 · checked 核对结果 · open 没改好的问题 · why 没核对成的原因
//   pending 等你定 · handled 已替你处理 · aside 放一边 · check 独立核对（右边是 null 表示没查到）· src 核对依据 · cmd 复核命令
import { $, AG, I, ago, api, dur, en, esc, ex, glue, hm, ic, mascot, minsOf, motion, nameOf, toast } from './ui.js';
import { autoTo, glide } from './process.js';
import { projectOf } from './home.js';
import { md } from './md.js';

const RS = { work: null, open: null, evOpen: false, played: false, seen: false, busy: null };
let go = { process() {}, ideas() {}, refresh: async () => {} };

const YOU = '<i class="you">N</i>', WHO = ['claude', 'gpt', 'antigravity', 'codex', 'you'];
const sumBy = D => D.spans.reduce((o, s) => { o[s.a] = (o[s.a] || 0) + (Date.parse(s.to) - Date.parse(s.from)) / 60_000; return o; }, {});
const dotted = t => (/[。！？]$/.test(t) ? t : `${t}。`);
// 页面上只放一句话，原文悬停看得到
const more = text => (text ? ` title="${esc(text)}"` : '');
// 起止只显示到分，用时也按显示的时分相减，免得差 1 分钟
const whole = t => new Date(Math.floor(Date.parse(t) / 60_000) * 60_000).toISOString();
const justNow = t => (Date.now() - Date.parse(t) < 60_000 ? '刚刚' : `${ago(t)}前`);

// 怎么做完的：一张图说完。一行一家，横向是真实时间；同一家同时做两件事时上下分成两条
function chart(D, sum) {
  const W = 608, t0 = Date.parse(D.t0), tot = Math.max(1, Date.parse(D.t1) - t0), x = t => W * Math.max(0, Math.min(1, (Date.parse(t) - t0) / tot));
  const at = px => `--at:${Math.round((px / W) * 700)}ms`, hit = (a, b) => a !== b && a.a === b.a && x(a.from) < x(b.to) && x(b.from) < x(a.to);
  // 步骤名挨得太近就并成一个，靠右放不下就贴右缘；并起来比整张图还长的截断
  const st = [];
  D.steps.forEach(([n, t]) => { const p = st.at(-1); if (p && x(t) < p.x + p.n.length * 12 + 4) p.n += `、${n}`; else st.push({ n, x: x(t) }); });
  st.forEach(s => { if (s.n.length * 12 > W) s.n = `${s.n.slice(0, Math.floor(W / 12) - 1)}…`; });
  const head = st.map(s => `<span style="${s.x + s.n.length * 12 > W ? 'right:0' : `left:${s.x.toFixed(1)}px`}">${esc(s.n)}</span>`).join('');
  const grid = st.slice(1).map(s => `<i style="left:${(s.x - 5).toFixed(1)}px"></i>`).join('');
  // 每个名字只占一行。名字长、或者连小字超过两行时用小一号的字，一格最多三行；再多就写头一个和一共几个
  const label = (a, L) => {
    const n = [...new Set(L.map(s => nameOf(a, s.nm)))];
    const room = D.quota[a] ? 2 : 3, show = n.length > room ? [...n.slice(0, room - 1), `等 ${n.length} 个型号`] : n;
    const tight = n.length + (D.quota[a] ? 1 : 0) > 2 || n.some(x => x.length > 11);
    return show.map(x => `<span class="nm${tight ? ' s' : ''}" title="${esc(n.length > room ? n.join('、') : x)}">${esc(x)}</span>`).join('');
  };
  const rows = WHO.filter(a => sum[a] !== undefined).map(a => {
    const L = D.spans.filter(s => s.a === a), lo = Math.min(...L.map(s => x(s.from))), hi = Math.max(...L.map(s => x(s.to))), note = D.note[a];
    const bars = L.map(s => {
      const o = L.filter(b => hit(s, b)), k = o.length ? (o.some(b => L.indexOf(b) < L.indexOf(s)) ? ' lo' : ' hi') : '';
      return `<i class="${k}" style="left:${x(s.from).toFixed(1)}px;width:${Math.max(4, x(s.to) - x(s.from) - 2).toFixed(1)}px;${at(x(s.from))}" title="${s.nm ? `${esc(s.nm)} ` : ''}${hm(s.from)}–${hm(s.to)}"></i>`;
    }).join('');
    // 说明放在条外面空的那一侧，两侧都放不下就不写（悬停在条上照样看得到时间）
    const room = Math.max(W - hi, lo), fits = note && room > note.length * 13 + 12;
    return `<div class="rp-ln" style="--c:${a === 'you' ? '#ffd966' : AG[a].c}"><span class="who">${a === 'you' ? YOU : ex(a, 20)}<span>${a === 'you' ? '等你答复' : label(a, L)}${D.quota[a] ? `<small${/用完/.test(D.quota[a]) ? ' class="w"' : ''}>${esc(D.quota[a])}</small>` : ''}</span></span>
      <span class="trk">${bars}${fits ? `<em style="${W - hi > lo ? `left:${(hi + 8).toFixed(1)}px` : `right:${(W - lo + 8).toFixed(1)}px`}">${esc(note)}</em>` : ''}</span><b>${sum[a] < 0.5 ? '<1' : Math.round(sum[a])} 分钟</b></div>`;
  }).join('');
  return `<div class="rp-chart num${RS.played || motion.off ? '' : ' wait'}"><div class="rp-steps">${head}</div><div class="rp-grid" aria-hidden="true">${grid}</div>${rows}<div class="rp-steps ft"><span style="left:0">${hm(D.t0)}</span><span style="right:0">${hm(D.t1)}</span></div></div>`;
}

const BTN = { change: ['改', '不改'], resume: ['接着做', '先放着'] };
const RECEIPT = { change: { yes: '派了一件小活去改', no: '不改，维持现在这样' }, resume: { yes: '已经接着做了', no: '先放着，分支都留着' } };
const SIGNED = { pass: ['已签收', '没回的事不再提醒'], cond: ['有条件接收', ''], reject: ['已打回返修', '开了返修线程，修完会再出一份报告'] };
const NOTE_HINT = { redo: '哪里不对？写了会原样交给返修，可以不写', mine: '有要求就写一句，会原样带过去，可以不写' };

export function report(D, M = {}) {
  const ans = M.answers ?? {}, asks0 = D.pending.filter(p => !p.gone || ans[p.id]), left = asks0.filter(p => !ans[p.id]), cur = left.find(p => p.id === RS.open) || left[0];
  const diff = D.check.filter(([, a, b]) => b !== null && b !== a), blank = D.check.filter(([, , b]) => b === null), bad = diff.length;
  const tone = { ok: ['var(--p-ind)', 'var(--p-ind)'], warn: ['var(--p-warn)', '#e8930c'], neu: ['var(--p-ink)', '#8c8c90'] }[D.c];
  const sum = sumBy(D), ai = WHO.reduce((n, a) => n + (a === 'you' ? 0 : sum[a] || 0), 0);

  const ask = asks0.map(p => {
    const a = ans[p.id], busy = RS.busy === p.id;
    if (a) return `<div class="rp-q ok"><div class="rp-qh">${ic('<path d="m3.5 8.5 3 3 6-7"/>')}<b>${p.planOnly && a.choice === 'no' ? '先放着，还没有开工' : esc(RECEIPT[p.act][a.choice])}</b><span>${justNow(a.at)}</span></div></div>`;
    if (p !== cur) return `<div class="rp-q"><button type="button" class="rp-qh" data-pend-open="${p.id}" data-k="q-${p.id}" aria-expanded="false"><i></i><b${more(p.raw.q)}>${esc(p.q)}</b><span>${esc(p.from)}</span></button></div>`;
    return `<div class="rp-q on"><div class="rp-qh"><i></i><b${more(p.raw.q)}>${esc(p.q)}</b><span>${esc(p.from)}</span></div><div class="rp-qb"><p${more([p.raw.why, p.raw.cost].filter(Boolean).join('\n'))}>${esc(p.why)}${esc(p.cost)}</p><div class="rp-act">
      <button type="button" class="bt pr" ${p.planOnly ? 'data-plan-setup' : `data-pend="${p.id}" data-choice="yes"`} data-k="yes"${busy ? ' disabled' : ''}>${p.planOnly ? '回到模版' : BTN[p.act][0]}</button><button type="button" class="bt" data-pend="${p.id}" data-choice="no" data-k="no"${busy ? ' disabled' : ''}>${BTN[p.act][1]}</button></div></div></div>`;
  }).join('');

  const signed = M.sign?.status === 'cond' ? [SIGNED.cond[0], left.length ? `还有 ${left.length} 件没回，留在待处理里等你定` : '要你定的都回过了'] : M.sign?.status === 'reject' ? [RS.work.mine ? '接着做了' : SIGNED.reject[0], M.sign.note ? `你写的：${M.sign.note}` : SIGNED.reject[1]] : SIGNED[M.sign?.status];
  const gain = D.gain.length ? `<div class="rp-gain"><div class="hd"><span></span><span>原来</span><span>现在</span></div>${D.gain.map(([k, a, b]) => `<div><span>${esc(k)}</span><span>${esc(a)}</span><b>${esc(b)}</b></div>`).join('')}</div>`
    : D.out.length ? `<ul class="rp-out">${D.out.map(c => `<li>${esc(c)}</li>`).join('')}</ul>` : '';
  const made = gain ? `    <section class="rp-sec"><div class="rp-h"><h2>做成了什么</h2><span>${D.liveAt ? `${hm(D.liveAt)} ` : ''}${D.live}</span></div>
      ${gain}</section>
` : '';
  const doc = D.doc ? `    <section class="rp-sec"><div class="rp-h"><h2>报告全文</h2><span${D.doc.checked === '核对通过' ? '' : ' class="w"'}>${esc(D.doc.checked)}</span></div>
      ${D.doc.why ? `<p class="rp-lead">${esc(dotted(D.doc.why))}</p>` : ''}${D.doc.open.length ? `<p class="rp-lb">${esc(D.doc.label)}</p><ul class="rp-out">${D.doc.open.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
      <div class="rp-doc">${md(D.doc.text)}</div><button type="button" class="bt" data-copy-doc data-k="cd">复制全文</button></section>
` : '';
  const asks = !asks0.length ? '' : `    <section class="rp-sec" id="rpPend"><div class="rp-h"><h2>${left.length ? '等你定' : '都定好了'}</h2><span class="num">${left.length || asks0.length} 件</span></div>
      <div class="rp-ask">${cur ? '<div class="rp-sel"></div>' : ''}${ask}</div></section>
`;
  // 这一行和标题同一排：名字放得下就点名，放不下只说几步
  const names = (xs, n) => (xs.join('、').length <= 24 ? xs.join('、') : ` ${xs.length} ${n}`);
  const walked = D.gaps.length || !D.walked ? D.gaps.length ? `少走了${names(D.gaps, '处')}` : D.miss.length ? `走完 ${D.n} 步，还差${names(D.miss, '步')}` : `${D.steps.length} 步都走了，顺序没错` : D.walked;
  const fig = [[Math.round(ai), '分钟', 'AI 替你干的活', D.quota.you ? `${D.quota.you}，用时未知` : '确认 0 次，用时未知', [[Math.max(1, ai), 'g']]], ...D.fig];
  const matched = D.check.length - bad - blank.length;
  return glue(`<article class="rp" style="--c:${tone[0]};--d:${tone[1]}">
    <header class="rp-top"><span>工程报告 · ${esc(D.wf)} · ${esc(D.modeLabel ?? (D.host ? '托管' : '在场'))}</span>
      <button type="button" data-feishu data-k="fs">飞书同步${ic(I.ext)}</button><button type="button" data-back data-k="bp">回看流程${ic('<path d="M3 8h10M9 4l4 4-4 4"/>')}</button></header>
    <div class="rp-st"><i></i><b>${D.st}</b><span class="num">${hm(D.t0)}–${hm(D.t1)}，用了 ${dur(minsOf(whole(D.t0), whole(D.t1)))}</span>${left.length && D.ok ? `<button type="button" class="rp-jump num" data-jump data-k="jp"><i></i>${left.length} 件等你定${ic('<path d="M8 3v10M4 9l4 4 4-4"/>')}</button>` : ''}</div>
    <h1>${esc(D.h[0])}<br>${esc(D.h[1])}<em>${esc(D.h[2])}</em></h1>
    <p class="rp-lead"${D.full === D.lead ? '' : more(D.full)}>${esc(D.lead)}${bad ? `<span class="b">独立核对有 ${bad} 项对不上。</span>` : ''}</p>
    <div class="rp-fig num${RS.seen ? '' : ' play'}">${fig.map(([v, u, k, d, c]) => `<div><b><span data-n="${v}">${v}</span><small>${esc(u)}</small></b><div class="rp-cells" aria-hidden="true">${c.map(([w, x], i) => `<i class="${x}" style="flex:${w};--n:${i}"></i>`).join('')}</div><p>${esc(k)}</p><span>${esc(d)}</span></div>`).join('')}</div>

${D.doc ? doc : D.ok ? made + asks : asks + made}
    <section class="rp-sec"><div class="rp-h"><h2>${D.ok ? '怎么做完的' : '走到了哪一步'}</h2><span class="num${D.miss.length || D.gaps.length ? ' w' : ''}">${esc(walked)}</span></div>
      ${chart(D, sum)}
      ${D.adjustments?.length ? '<p class="rp-lb">流程调整</p>' : ''}
      ${(D.adjustments ?? []).map(x => `<div class="rp-row" data-adjustment><div${more(x.full)}>${esc(x.q)}</div></div>`).join('')}
      ${D.handled.length ? '<p class="rp-lb">已替你处理，不用再看</p>' : ''}
      ${D.handled.map(h => { const u = h.id && M.undo?.[h.id], sub = u ? '已撤回，开了一件小活去改回来' : h.r; return `<div class="rp-row"><time class="num">${hm(h.t)}</time><div${more(h.full)}>${esc(h.q)}${sub ? `<p>${esc(sub)}</p>` : ''}</div>${h.id ? `<button type="button" class="bt" data-undo="${h.id}" data-k="rb-${h.id}"${u || RS.busy === h.id ? ' disabled' : ''}>${u ? '已撤回' : '撤回'}</button>` : ''}</div>`; }).join('')}</section>

    ${D.doc ? '' : `<section class="rp-sec"><div class="rp-h"><h2>核对与搁置</h2><span class="num${bad ? ' b' : ''}">${bad ? `${bad} 项对不上` : blank.length ? `${matched} 项一致，${blank.length} 项没查到` : D.st === '待核对' ? '执行记录待核对' : D.check.length > 1 ? `${D.check.length} 项全部一致` : D.check.length ? '对得上' : ''}</span></div>
      <div class="rp-row"><div>${D.check.length ? `报告里的数，又从${/^[A-Z]/.test(D.src) ? ' ' : ''}${esc(D.src)}单独算了一遍` : '没有开 PR，没有可以单独核对的数'}<p>${bad ? esc(diff.map(([n, a, b]) => `${n}${/\w$/.test(n) ? ' ' : ''}对不上：报告写 ${a}，单独查到 ${b}`).join('；')) : D.check.length ? `比了${/^[A-Z]/.test(D.check[0][0]) ? ' ' : ''}${esc(D.check.map(c => c[0]).slice(0, 8).join('、'))}${D.check.length > 8 ? `等 ${D.check.length} 项` : ''}` : ''}</p></div>${D.cmd ? `<button type="button" class="rp-copy" data-copy="${esc(D.cmd)}" data-k="cp" aria-label="复制命令 ${esc(D.cmd)}"><code>${esc(D.cmd.replace(/ -R .*/, ''))}</code>${ic('<rect x="5.5" y="5.5" width="8" height="8" rx="1.8"/><path d="M10.5 5.5v-1a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2h1"/>')}</button>` : ''}${D.check.length ? `<button type="button" class="bt" data-ev data-k="ev" aria-expanded="${RS.evOpen}">${RS.evOpen ? '收起' : '展开'}</button>` : ''}</div>
      ${RS.evOpen ? `<table class="rp-tb num"><thead><tr><th>项目</th><th>报告里写的</th><th>单独查到的</th><th></th></tr></thead><tbody>${D.check.map(([n, a, b]) => { const no = b !== null && b !== a; return `<tr><th scope="row">${esc(n)}</th><td>${esc(a)}</td><td${no ? ' class="b"' : ''}>${esc(b ?? '没查到')}</td><td${no ? ' class="b"' : ''}>${b === null ? '' : no ? '对不上' : '一致'}</td></tr>`; }).join('')}</tbody></table>` : ''}
      ${D.aside.map(o => { const d = M.aside?.[o.id]; return `<div class="rp-row"><div${more(o.full)}>${esc(o.q)}${o.r ? `<p>${esc(o.r)}</p>` : ''}</div><button type="button" class="bt" data-aside="${o.id}" data-k="as-${o.id}" aria-pressed="${!!d}"${d ? ' title="再点一下就不留了"' : ''}>${d ? '已留着' : '留待下次'}</button></div>`; }).join('')}</section>`}

    <footer class="rp-sign" id="rAccept">${signed
    ? `<div><b>${signed[0]}</b><span>${esc(signed[1])}</span></div><button type="button" class="bt" data-sign="" data-k="re">重新选</button>`
    : RS.reject ? `<textarea id="rNote" rows="2" maxlength="2000" placeholder="${RS.work.mine ? NOTE_HINT.mine : NOTE_HINT.redo}" aria-label="哪里不对">${esc(RS.note)}</textarea><button type="button" class="bt" data-reject-off data-k="ro">先不${RS.work.mine ? '做' : '打回'}</button><button type="button" class="bt pr" data-reject-go data-k="rg"${RS.busy === 'sign' ? ' disabled' : ''}>${RS.work.mine ? '接着做' : '打回返修'}</button>`
    : `<div><b>签收这份报告</b><span>确认签收后，没回的事不再提醒</span></div>${D.unsplit ? '<button type="button" class="bt" data-plan-setup data-k="rj" title="拆法还没确认过，回模版重新发起">回到模版</button>' : `<button type="button" class="bt" data-sign="reject" data-k="rj"${RS.busy === 'sign' || asks0.some(p => p.planOnly) ? ' disabled' : ''}>${RS.work.mine ? '接着做' : '打回返修'}</button>`}<button type="button" class="bt sec" data-sign="cond" data-k="cd">有条件接收</button><button type="button" class="bt${left.length ? ' sec' : ' pr'}" data-sign="pass" data-k="ps">确认签收</button>`}</footer>
  </article>`);
}

let io = null;
function render() {
  const live = $('#s4live'), keepY = scrollY, old = live.querySelector('.rp-sel'), was = old && `${old.style.transform}|${old.style.height}`;
  const f = live.contains(document.activeElement) ? document.activeElement.dataset.k : null;
  live.innerHTML = report(RS.work.report, RS.work.marks);
  if (f) live.querySelector(`[data-k="${f}"]:not(:disabled)`)?.focus({ preventScroll: true });
  place(was);
  // 图滚到眼前才播一次
  const ax = live.querySelector('.rp-chart.wait');
  io?.disconnect();
  io = null;
  if (ax) { io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { io.disconnect(); RS.played = true; ax.classList.replace('wait', 'play'); } }, { threshold: 0.5 }); io.observe(ax); }
  autoTo(keepY);
}
// 白卡垫在当前这一件下面；was 是上一件的位置，有就滑过去
function place(was) {
  const sel = $('#s4 .rp-sel'), on = $('#s4 .rp-q.on');
  if (!sel || !on || !on.offsetHeight) return;
  const y = `translateY(${on.offsetTop}px)`, h = `${on.offsetHeight}px`, o = was?.split('|');
  sel.style.transform = y;
  sel.style.height = h;
  if (o?.[1] && (o[0] !== y || o[1] !== h) && !motion.off) { sel.animate([{ transform: o[0], height: o[1] }, { transform: y, height: h }], { duration: 260, easing: 'cubic-bezier(.22,1,.36,1)' }); on.classList.add('fade'); }
}
// 第一次打开：数字从 0 数上来，煤球怪高兴一下
function greet() {
  RS.seen = true;
  mascot.event(RS.work.report.ok || RS.work.outcome === 'review' ? 'done' : 'fail');
  if (motion.off) return;
  const t0 = performance.now(), n = [...document.querySelectorAll('#s4 [data-n]')].map(e => [e, Number(e.dataset.n.replace('+', '')), (e.dataset.n.split('.')[1] ?? '').length]);
  const f = t => {
    const p = Math.max(0, Math.min(1, (t - t0) / 800)), q = 1 - (1 - p) ** 3;
    n.forEach(([e, v, dp]) => { if (e.isConnected) e.textContent = (e.dataset.n.startsWith('+') ? '+' : '') + (v * q).toFixed(dp); });
    if (p < 1) requestAnimationFrame(f);
  };
  f(t0);
}

export function showReport(work, { enter = false } = {}) {
  const same = RS.work?.id === work.id && JSON.stringify([RS.work.report, RS.work.marks]) === JSON.stringify([work.report, work.marks]);
  if (RS.work?.id !== work.id) Object.assign(RS, { open: null, evOpen: work.report.check.some(([, a, b]) => b !== null && a !== b), played: false, seen: false, busy: null, reject: false, note: '' });
  RS.work = work;
  if (same && !enter) return;
  render();
  if (enter) { place(); if (!RS.seen) greet(); }
}

async function act(body, done) {
  try { const { work } = await api(`/api/works/${RS.work.id}`, body); RS.busy = null; showReport(work); done?.(); if (['aside', 'sign'].includes(body.kind)) go.ideas(); await go.refresh(); } catch (err) { RS.busy = null; render(); toast(err.message, 4000); }
}
function answerPending(id, choice) {
  if (RS.busy) return;
  RS.busy = id;
  render();
  act({ kind: 'answer', id, choice }, () => { mascot.event('decided'); ($('#s4 [data-k="yes"]') || $('#s4 [data-k="ps"]'))?.focus({ preventScroll: true }); });
}

export function initReport(nav) {
  go = nav;
  $('#s4').addEventListener('input', e => { if (e.target.id === 'rNote') RS.note = e.target.value; });
  $('#s4').addEventListener('click', e => {
    const hit = s => e.target.closest(s);
    let x;
    if (hit('[data-jump]')) glide($('#rpPend').getBoundingClientRect().top + scrollY - 110, 650);
    else if ((x = hit('[data-pend-open]'))) { RS.open = x.dataset.pendOpen; render(); $('#s4 [data-k="yes"]')?.focus({ preventScroll: true }); } else if ((x = hit('[data-pend]'))) answerPending(x.dataset.pend, x.dataset.choice);
    else if (hit('[data-ev]')) { RS.evOpen = !RS.evOpen; render(); } else if ((x = hit('[data-aside]'))) { const on = x.getAttribute('aria-pressed') === 'true'; act({ kind: 'aside', id: x.dataset.aside, keep: !on }, () => toast(on ? '不留了' : '留下了，在首页 TRIGGER 里，签收后也在')); }
    else if ((x = hit('[data-undo]'))) { if (!RS.busy) { RS.busy = x.dataset.undo; render(); act({ kind: 'undo', id: x.dataset.undo }); } } else if ((x = hit('[data-sign]'))) {
      if (RS.busy) return;
      // 打回先让他写一句哪里不对，点了确定才派（#194）
      if (x.dataset.sign === 'reject') { RS.reject = true; render(); $('#rNote').focus({ preventScroll: true }); return; }
      RS.busy = 'sign';
      render();
      act({ kind: 'sign', status: x.dataset.sign || null });
    } else if (hit('[data-reject-off]')) { RS.reject = false; render(); } else if (hit('[data-reject-go]')) {
      if (RS.busy) return;
      RS.busy = 'sign';
      const note = RS.note.trim();
      render();
      act({ kind: 'sign', status: 'reject', note }, () => { Object.assign(RS, { reject: false, note: '' }); render(); });
    } else if (hit('[data-plan-setup]')) go.setup();
    else if (hit('[data-back]')) go.process();
    else if (hit('[data-feishu]')) act({ kind: 'feishu' }, () => toast('已发到你的飞书私聊'));
    else if (hit('[data-copy-doc]')) navigator.clipboard?.writeText(RS.work.report.doc.text).then(() => toast('已复制全文'), () => toast('浏览器不让复制，手动选一下'));
    else if ((x = hit('[data-copy]'))) { navigator.clipboard?.writeText(x.dataset.copy).then(() => toast(`已复制 ${x.dataset.copy}`), () => toast('浏览器不让复制，手动选一下')); }
  });
}
