// ② 设置（方案 B · 双岛分体）：左冷灰模版库岛，右净白/夜雾方案舞台岛；底栏与预检卡收归右岛
import { defaultEnd, initWhen, openWhen, spaced } from './when.js';
import { $, AG, I, all, api, c01, esc, ex, ic, imeKey, keep, motion, put, toast, when } from './ui.js';
import { WORKFLOWS, WORKFLOW_BY_ID, etaSay } from './workflows.js';
import { byCrew, plan, sameTask } from './standard-plan.js';
import { initPick, picksFor } from './pick.js';
import { PROJECT_LOST, draft, draftId, ideaOn, otherProject, ownText, projectOf, projectReady, setProject, syncS2Project, taskText } from './home.js';

export const setup = { wf: 'dev', mode: 'on', at: null, until: null };
let state = null, busy = false, q = '', onStarted = () => {}, onAnswer = async () => {};
const pinned = new Set(keep.get('pinned', WORKFLOWS.filter(w => w.pinned).map(w => w.id)));
const UI = { bypass: {}, pinAgent: '', hoverAgent: '', hoverNode: null };

let versions = null, loadId = 0;
// 跟着负责人设置画；这一件临时换了人的照换的画（#195）
const crewNow = () => draft.crew ?? state?.roles;
const configured = w => {
  const v = versions?.[w.id], own = v?.number ? { use: `第 ${v.number} 版 · ${v.name}`, flow: plan(w.id, v.implementer).map(n => [n]) } : {};
  const { flow } = { ...w, ...own };
  return { ...w, ...own, flow: flow.map(col => col.map(n => ({ ...n, a: byCrew(n.t, n.a, crewNow()) }))) };
};
// 换了工作流或换了负责人，流程图才重画
const flowKey = w => [w.id, ...w.flow.flat().map(n => n.a), !!picksFor(w.id)].join();
const cur = () => configured(WORKFLOW_BY_ID[setup.wf] ?? WORKFLOWS[0]);
const isCpOn = (w, qi) => setup.mode !== 'host' && !(UI.bypass[w.id]?.[w.cps[qi]?.after]);

const matchWorkflowForTask = txt => {
  // 说明里写明只要报告、调研、不改代码的荐「只交报告」；提到要分几步、整体改版的荐「分步推进」，别的一律「一次做完」
  if (/只(要|交|出|写)一?份?报告|调研|不改代码/.test(txt || '')) return 'report';
  return /改版|重构|拆解|拆成|分步|分阶段|prd/i.test(txt || '') ? 'task' : 'dev';
};

// 打开模版或用户切换版本才读。未拿到当前版之前不能按旧设置派单。
export async function reloadStandards() {
  const ticket = ++loadId;
  versions = null;
  renderFoot();
  try {
    const c = await api('/api/standards');
    if (ticket !== loadId) return;
    versions = { dev: c.dev.versions[c.dev.selected], task: c.task.versions[c.task.selected] };
    FLOW.id = '';
    renderGallery();
    renderFoot();
  } catch (err) { if (ticket === loadId) toast(err.message, 6000); }
}

const PIN_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.2l1.8 3.6 4 .6-2.9 2.8.7 4-3.6-1.9-3.6 1.9.7-4L2.2 6.4l4-.6z"/></svg>';
// 搜索范围和输入框里写的一致：名称、步骤、执行方，另加编号和用途
const wfText = w => [w.name, w.slug, w.use, w.tag, ...w.flow.flat().flatMap(n => [n.t, n.d || '', AG[n.a].n])].join(' ').toLowerCase();

function renderWfRow(w, matchId) {
  const sel = cur().id === w.id, pin = pinned.has(w.id) ? '取消常用' : '设为常用';
  return `<div class="wfr" role="radio" tabindex="${sel ? 0 : -1}" aria-checked="${sel}" data-wf="${w.id}">
    <span class="wfr-txt"><span class="wfr-top"><span class="wfr-name">${esc(w.name)}</span>${w.id === matchId ? '<span class="wfr-match">契合</span>' : ''}</span><span class="wfr-use">${esc(w.use)}</span></span>
    <button type="button" class="wfl-pin" data-pin="${w.id}" aria-pressed="${pinned.has(w.id)}" aria-label="${pin}" title="${pin}">${PIN_SVG}</button>
  </div>`;
}

/* 流程图：一条主线一步连一步，并行时往下分线，等你确认时拐上去停在「你」那颗胶囊。超过 4 步折成两行，第二行接着往回走。
   cm[]：每个确认点独立 0..1（1 拐上去停，0 落回线上「代你定」）；hm：0 在场，1 托管（留出预检卡高度） */
const FLOW = { id: '', cm: [], hm: 0, w: 0, h: 0, raf: 0 };
const CAP = { h: 44, turn: 28, r: 16, P: [54, 64], R: [52, 74] };
const HOST_RESERVE = 108;

function wfAgentsHtml(w) {
  const seen = [], counts = {};
  w.flow.flat().forEach(n => { counts[n.a] = (counts[n.a] || 0) + 1; if (!seen.includes(n.a)) seen.push(n.a); });
  return `<div class="wfd-agents" id="wfAgents" role="group" aria-label="参与执行方"><span class="wfd-ag-lbl">参与</span>`
    + seen.map(a => `<button type="button" class="wfd-ag${UI.pinAgent === a ? ' on' : ''}" data-ag="${a}" title="${esc(AG[a].n)} · 负责 ${counts[a]} 步" aria-pressed="${UI.pinAgent === a}">${ex(a, 15)}</button>`).join('')
    + `<button type="button" class="wfd-swap${picksFor(w.id) ? ' on' : ''}" id="crewBtn" aria-haspopup="dialog" aria-expanded="false">${picksFor(w.id) ? '已换人' : '换人'}</button></div>`;
}

function flowBuild(w, play) {
  cancelAnimationFrame(FLOW.raf); FLOW.raf = 0;
  const box = $('#wfViz'), c = i => `--c:${i}`;
  UI.pinAgent = ''; UI.hoverAgent = ''; UI.hoverNode = null;
  FLOW.cm = w.cps.map((_, qi) => (isCpOn(w, qi) ? 1 : 0));
  FLOW.hm = setup.mode === 'host' ? 1 : 0;
  box.innerHTML = `<svg class="fls" aria-hidden="true"><g class="lns"></g><g class="pulses"></g><g class="top"></g></svg>`
    + wfAgentsHtml(w)
    + w.flow.map((f, i) => f.map((n, j) => `<div class="cap" data-i="${i}" data-j="${j}" data-a="${n.a}" style="${c(i * 2)}">${ex(n.a, 20)}<span>${esc(n.t)}</span></div>`).join('')).join('')
    + w.cps.map((k, qi) => `<div class="cq" role="button" tabindex="0" data-qi="${qi}" data-after="${k.after}" style="${c(k.after * 2 + 1)}"><span class="on"><i>N</i>${esc(k.t)}</span><span class="off">代你定</span></div><span class="cqa" data-qi="${qi}" style="${c(k.after * 2 + 1)}">${esc(k.ask)}</span>`).join('')
    + (w.loop ? `<span class="lpl" style="${c(w.flow.length * 2)}">${esc(w.loop.label)}</span>` : '')
    + '<div class="wfv-tip" id="wfvTip" aria-hidden="true"></div>';
  FLOW.id = flowKey(w); FLOW.cw = null; box.classList.remove('play', 'inspecting', 'pulse-mode', 'to-host', 'to-on', 'launching');
  if (play) { void box.offsetWidth; box.classList.add('play'); clearTimeout(FLOW.t); FLOW.t = setTimeout(() => box.classList.remove('play'), w.flow.length * 72 + 320); }
}

/* 超过 4 步折成两行，返回第一行放几步；折弯处不能正好是确认点，第二行也不能从并行开始，从中间往两边找第一个合适的 */
function flowFold(w) {
  const n = w.flow.length; if (n < 5) return 0;
  return w.flow.map((_, i) => i).filter(i => i > 1 && i < n - 1 && w.flow[i].length === 1 && !w.cps.some(c => c.after === i - 1)).sort((a, b) => Math.abs(a - n / 2) - Math.abs(b - n / 2))[0] || Math.ceil(n / 2);
}

/* 竖向：按真实视觉包围盒（含向上凸出的确认文案与底部回路）上下均分剩余留白，消除偏上漂浮 */
function flowRows(w, rows, cm, hm, H) {
  const h = CAP.h, cpAt = i => w.cps.findIndex(c => c.after === i);
  const upAmt = r => Math.max(0, ...r.map(i => { const qi = cpAt(i); return qi >= 0 ? (cm[qi] ?? 0) : 0; }));
  const lanes = r => Math.max(...r.map(i => w.flow[i].length)) - 1, lerp = (a, k) => a[0] + (a[1] - a[0]) * k;
  const topPad = 12, botPad = 16 + hm * HOST_RESERVE, avail = Math.max(120, H - topPad - botPad);
  const need = k => rows.reduce((s, r) => s + (h / 2 + upAmt(r) * (28 + lerp(CAP.R, k))) + lanes(r) * lerp(CAP.P, k) + h / 2, 0) + (rows.length - 1) * lerp([14, 34], k) + (w.loop ? 48 : 0);
  const k = Math.max(0, Math.min(1, (avail - need(0)) / (need(1) - need(0) || 1))), R = lerp(CAP.R, k), P = lerp(CAP.P, k), rg = lerp([14, 34], k);
  let y = topPad + Math.max(0, (avail - need(k)) * 0.5);
  const ys = rows.map(r => { y += h / 2 + upAmt(r) * (28 + R); const at = y; y += lanes(r) * P + h / 2 + rg; return at; });
  return { R, P, ys };
}

function flowPlace() {
  const box = $('#wfViz'), w = cur(), W = box.clientWidth, H = box.clientHeight; if (!W || !H) return;
  FLOW.w = W; FLOW.h = H;
  const caps = [...box.querySelectorAll('.cap')], cqs = [...box.querySelectorAll('.cq')], n = w.flow.length, h = CAP.h, cm = FLOW.cm, hm = FLOW.hm;
  const mix = (a, b, t) => b + (a - b) * t;
  if (!FLOW.cw) {
    caps.forEach(e => { e.style.width = ''; });
    FLOW.cw = w.flow.map((_, i) => Math.ceil(Math.max(...caps.filter(e => +e.dataset.i === i).map(e => e.getBoundingClientRect().width))));
    FLOW.qw = cqs.map(e => Math.ceil(e.firstElementChild.offsetWidth));
  }
  const allIdx = w.flow.map((_, i) => i), half = flowFold(w), rows = half ? [allIdx.slice(0, half), allIdx.slice(half)] : [allIdx], two = rows.length > 1, Wi = W - (two ? CAP.turn : 0);
  const { R, P, ys } = flowRows(w, rows, cm, hm, H);
  const cp = i => w.cps.findIndex(c => c.after === i);
  const qw = FLOW.qw.map((v, qi) => mix(v, 66, cm[qi] ?? 0)), qh = FLOW.qw.map((_, qi) => mix(h, 28, cm[qi] ?? 0));
  const X = [], Q = [];
  rows.forEach((r, ri) => {
    let fix = 0, wt = 0;
    r.forEach((i, j) => { fix += FLOW.cw[i]; const qi = cp(i), tail = j === r.length - 1; if (qi >= 0) { fix += qw[qi]; wt += tail ? 1 : 2; } else if (!tail) wt += 1.4; });
    const u = wt ? (Wi - fix) / wt : 0; let x = 0;
    const put = (v, wd) => (ri ? Wi - v - wd : v);
    r.forEach((i, j) => {
      X[i] = { x: put(x, FLOW.cw[i]), w: FLOW.cw[i], y: ys[ri], d: ri ? -1 : 1, r: ri }; x += FLOW.cw[i];
      const qi = cp(i), tail = j === r.length - 1;
      if (qi >= 0) { x += u; const m = cm[qi] ?? 0; Q[qi] = { x: put(x, qw[qi]), w: qw[qi], h: qh[qi], y: ys[ri] - R * m, m }; x += qw[qi] + (tail ? 0 : u); } else if (!tail) x += 1.4 * u;
    });
  });
  const S = [], line = (d, cls, c, meta = {}) => S.push([d, cls, c, meta]);
  const out = b => (b.d > 0 ? b.x + b.w : b.x), inn = b => (b.d > 0 ? b.x : b.x + b.w);
  const bend = (xa, ya, xb, yb) => {
    const dy = yb - ya, s = Math.sign(dy), t = Math.sign(xb - xa), mx = (xa + xb) / 2, r = Math.min(Math.abs(dy) / 2, Math.abs(xb - xa) / 2, CAP.r);
    return Math.abs(dy) < 0.5 ? `M${xa} ${ya}H${xb}` : `M${xa} ${ya}H${mx - t * r}Q${mx} ${ya} ${mx} ${ya + s * r}V${yb - s * r}Q${mx} ${yb} ${mx + t * r} ${yb}H${xb}`;
  };
  const side = (x, yj, at, y0, t) => { const r = Math.min((yj - y0) / 2, Math.abs(at - x), CAP.r); return `M${x} ${yj}H${at - t * r}Q${at} ${yj} ${at} ${yj - r}V${y0 + r}Q${at} ${y0} ${at + t * r} ${y0}`; };
  const join = (x, yj, at, y0, t, rUp) => { const r = Math.min((yj - y0) / 2, Math.abs(at - x), CAP.r); return rUp < 1 ? side(x, yj, at, y0, t) : `M${x} ${yj}H${at - t * r}Q${at} ${yj} ${at} ${yj - r}V${y0 - Math.min(rUp / 2, r)}`; };
  for (let i = 0; i < n - 1; i += 1) {
    const a = X[i], b = X[i + 1], la = w.flow[i].length, lb = w.flow[i + 1].length, qi = cp(i), c = i * 2 + 1, xa = out(a), xb = inn(b), t = a.d;
    if (a.r !== b.r) {
      const x = W - 1, r = CAP.r;
      for (let j = la - 1; j > 0; j -= 1) line(`M${xa} ${a.y + j * P}H${x - r}Q${x} ${a.y + j * P} ${x} ${a.y + j * P + r}`, `ln l${j}`, c, { from: i, to: i + 1, fj: j, tj: 0 });
      line(`M${xa} ${a.y}H${x - r}Q${x} ${a.y} ${x} ${a.y + r}V${b.y - r}Q${x} ${b.y} ${x - r} ${b.y}H${xb}`, 'ln', c, { from: i, to: i + 1, fj: 0, tj: 0, main: 1 });
      continue;
    }
    const mid = (xa + xb) / 2, gap = t * 12;
    if (qi < 0) {
      for (let j = Math.max(la, lb) - 1; j > 0; j -= 1) line(la > 1 ? side(xa, a.y + j * P, mid + (j - 1) * gap, a.y, t) : side(xb, a.y + j * P, mid - (j - 1) * gap, a.y, -t), `ln l${j}`, c, { from: i, to: i + 1, fj: la > 1 ? j : 0, tj: lb > 1 ? j : 0 });
      line(`M${xa} ${a.y}H${xb}`, 'ln', c, { from: i, to: i + 1, fj: 0, tj: 0, main: 1 });
    } else {
      const k = { ...Q[qi], d: t }, rUp = R * k.m;
      for (let j = la - 1; j > 0; j -= 1) line(join(xa, a.y + j * P, (xa + inn(k)) / 2, a.y, t, rUp), `ln l${j}`, c, { from: i, to: i + 1, fj: j, cp: qi });
      for (let j = lb - 1; j > 0; j -= 1) line(join(xb, a.y + j * P, (out(k) + xb) / 2, a.y, -t, rUp), `ln l${j}`, c, { from: i, to: i + 1, tj: j, cp: qi });
      line(bend(xa, a.y, inn(k), k.y), 'ln', c, { from: i, fj: 0, cp: qi, main: 1 });
      line(bend(out(k), k.y, xb, a.y), 'ln', c + 0.6, { to: i + 1, tj: 0, cp: qi, main: 1 });
    }
  }
  const e = cp(n - 1);
  if (e >= 0) {
    const a = X[n - 1], k = { ...Q[e], d: a.d }, rUp = R * k.m;
    for (let j = w.flow[n - 1].length - 1; j > 0; j -= 1) line(join(out(a), a.y + j * P, (out(a) + inn(k)) / 2, a.y, a.d, rUp), `ln l${j}`, n * 2 - 1, { from: n - 1, fj: j, cp: e });
    line(bend(out(a), a.y, inn(k), k.y), 'ln', n * 2 - 1, { from: n - 1, fj: 0, cp: e, main: 1 });
  }
  const T = [];
  if (two) {
    const b = X[half], a = X[half - 1], x = W - 1, la = w.flow[half - 1].length, lo = a.y + (la - 1) * P, y = ((lo + CAP.r) + (b.y - CAP.r)) / 2, z = 4, c = `style="--c:${n * 2}"`;
    T.push(`<path class="dir" ${c} d="M${x - z} ${y - z / 2}L${x} ${y + z / 2}L${x + z} ${y - z / 2}"/>`);
    const p = X[n - 2], e2 = X[n - 1], v = (p.x + e2.x + e2.w) / 2;
    if (cp(n - 2) < 0) T.push(`<path class="dir" ${c} d="M${v + z / 2} ${e2.y - z}L${v - z / 2} ${e2.y}L${v + z / 2} ${e2.y + z}"/>`);
  }
  if (w.loop) {
    const a = X[w.loop.from], b = X[w.loop.to], xa = a.x + a.w / 2, xb = b.x + b.w / 2, y = a.y + h / 2 + 9, z = y + 17;
    T.push(`<path class="lp" data-loop="1" style="--c:${n * 2}" d="M${xa} ${y}V${z - 10}Q${xa} ${z} ${xa - 10} ${z}H${xb + 10}Q${xb} ${z} ${xb} ${z - 10}V${y + 4}"/><path class="lpt" data-loop="1" style="--c:${n * 2}" d="M${xb - 4} ${y + 5}L${xb} ${y + 1}L${xb + 4} ${y + 5}"/>`);
    const l = box.querySelector('.lpl'); l.style.translate = `${(xa + xb) / 2 - l.offsetWidth / 2}px ${z + 5}px`;
  }
  const g = box.querySelector('.lns'), pg = box.querySelector('.pulses');
  if (g.childElementCount !== S.length) {
    g.innerHTML = S.map(([, cls, c, mt]) => `<path class="${cls}" style="--c:${c}" pathLength="1"${mt.from != null ? ` data-from="${mt.from}"` : ''}${mt.to != null ? ` data-to="${mt.to}"` : ''}${mt.fj != null ? ` data-fj="${mt.fj}"` : ''}${mt.tj != null ? ` data-tj="${mt.tj}"` : ''}${mt.cp != null ? ` data-cp="${mt.cp}"` : ''}${mt.main ? ' data-main="1"' : ''}/>`).join('');
    pg.innerHTML = S.filter(([, , , mt]) => mt.main).map(() => '<path pathLength="1"/>').join('');
  }
  let pi = 0;
  S.forEach(([d, , , mt], i) => { g.children[i].setAttribute('d', d); if (mt.main && pg.children[pi]) pg.children[pi++].setAttribute('d', d); });
  box.querySelector('.top').innerHTML = T.join('');
  let z = 0;
  w.flow.forEach((f, i) => f.forEach((_, j) => { const s = caps[z++].style; s.width = `${X[i].w}px`; s.translate = `${X[i].x}px ${X[i].y + j * P - h / 2}px`; }));
  cqs.forEach((el, i) => {
    const k = Q[i], a = el.nextElementSibling, m = k.m, on = Math.max(0, m * 2 - 1), off = Math.max(0, 1 - m * 2);
    el.style.cssText = `--c:${w.cps[i].after * 2 + 1};--o:${(1 - m).toFixed(3)};width:${k.w}px;height:${k.h}px;translate:${k.x}px ${k.y - k.h / 2}px`;
    el.setAttribute('aria-label', `${w.cps[i].t}：${m > 0.5 ? '在场固定等你确认（要全程代定请切到托管）' : '托管时自动代你定'}`);
    el.children[0].style.opacity = on; el.children[1].style.opacity = off;
    a.style.translate = `${Math.max(0, Math.min(W - a.offsetWidth, k.x + k.w / 2 - a.offsetWidth / 2))}px ${k.y - h / 2 - 28}px`; a.style.opacity = on;
  });
  applyWfInspect();
}

function flowAnimateTo(targetCm, targetHm) {
  cancelAnimationFrame(FLOW.raf); FLOW.raf = 0;
  const targetId = FLOW.id;
  const fromCm = [...FLOW.cm], fromHm = FLOW.hm;
  const same = fromHm === targetHm && fromCm.length === targetCm.length && fromCm.every((v, i) => Math.abs(v - targetCm[i]) < 0.001);
  if (motion.off || !$('#wfViz').clientWidth || same) { FLOW.cm = [...targetCm]; FLOW.hm = targetHm; flowPlace(); return; }
  const t0 = performance.now();
  const f = t => {
    if (FLOW.id !== targetId) { FLOW.raf = 0; return; }
    const p = c01((t - t0) / 360), e = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
    FLOW.cm = targetCm.map((to, i) => (fromCm[i] ?? to) + (to - (fromCm[i] ?? to)) * e);
    FLOW.hm = fromHm + (targetHm - fromHm) * e;
    flowPlace();
    if (p < 1) FLOW.raf = requestAnimationFrame(f);
    else FLOW.raf = 0;
  };
  FLOW.raf = requestAnimationFrame(f);
}

function triggerModePulse(toHost) {
  if (motion.off) return;
  const box = $('#wfViz');
  box.classList.remove('pulse-mode', 'to-host', 'to-on');
  void box.offsetWidth;
  box.classList.add('pulse-mode', toHost ? 'to-host' : 'to-on');
  clearTimeout(FLOW.pt);
  FLOW.pt = setTimeout(() => box.classList.remove('pulse-mode', 'to-host', 'to-on'), 560);
}

function placeWfTip(anchor, tip) {
  const box = $('#wfViz'), br = box.getBoundingClientRect(), ar = anchor.getBoundingClientRect();
  const hostEl = $('#host'), hb = hostEl.classList.contains('show') ? hostEl.getBoundingClientRect() : null;
  const maxY = hb ? (hb.top - br.top - 8) : (br.height - 8);
  tip.classList.add('show');
  const tw = tip.offsetWidth, th = tip.offsetHeight || 28;
  const ax = ar.left - br.left, ay = ar.top - br.top, ab = ar.bottom - br.top, cx = ax + ar.width / 2;
  const obs = [...box.querySelectorAll('.cap,.cq,.cqa,.lpl,.wfd-agents')].filter(el => el !== anchor && parseFloat(getComputedStyle(el).opacity) > 0.08).map(el => {
    const r = el.getBoundingClientRect(); return { l: r.left - br.left - 4, t: r.top - br.top - 4, r: r.right - br.left + 4, b: r.bottom - br.top + 4 };
  });
  const clampX = x => Math.max(0, Math.min(br.width - tw, x));
  const cands = [
    { x: clampX(cx - tw / 2), y: ab + 8, p: 0 },
    { x: clampX(ax + ar.width - tw), y: ab + 8, p: 1 },
    { x: clampX(ax), y: ab + 8, p: 1 },
    { x: clampX(cx - tw / 2), y: ay - th - 8, p: 2 },
    { x: clampX(ax + ar.width - tw), y: ay - th - 8, p: 3 },
    { x: clampX(ax), y: ay - th - 8, p: 3 },
  ].filter(c => c.y >= 4 && c.y + th <= maxY);
  const score = c => obs.reduce((s, o) => { const ox = Math.max(0, Math.min(c.x + tw, o.r) - Math.max(c.x, o.l)), oy = Math.max(0, Math.min(c.y + th, o.b) - Math.max(c.y, o.t)); return s + ox * oy; }, 0) * 100 + c.p;
  const best = cands.sort((a, b) => score(a) - score(b))[0] || { x: clampX(cx - tw / 2), y: Math.max(4, Math.min(maxY - th, ab + 8)) };
  tip.style.left = `${Math.round(best.x)}px`;
  tip.style.top = `${Math.round(best.y)}px`;
}

function applyWfInspect() {
  const box = $('#wfViz'); if (!box) return;
  const tip = $('#wfvTip'), w = cur();
  const ag = UI.hoverAgent || UI.pinAgent, hv = UI.hoverNode;
  box.querySelectorAll('.hl').forEach(el => el.classList.remove('hl'));
  if (!ag && !hv) { box.classList.remove('inspecting', 'node-mode', 'agent-mode'); if (tip) tip.classList.remove('show'); return; }
  box.classList.add('inspecting');
  box.classList.toggle('node-mode', !!hv);
  box.classList.toggle('agent-mode', !hv && !!ag);
  if (hv) {
    if (hv.type === 'step') {
      const el = box.querySelector(`.cap[data-i="${hv.i}"][data-j="${hv.j}"]`);
      if (el) el.classList.add('hl');
      box.querySelectorAll('.fls .lns path').forEach(p => {
        const pf = p.dataset.from != null ? +p.dataset.from : -1, pt = p.dataset.to != null ? +p.dataset.to : -1;
        const fj = p.dataset.fj != null ? +p.dataset.fj : -1, tj = p.dataset.tj != null ? +p.dataset.tj : -1;
        const matchOut = pf === hv.i && (fj === hv.j || (hv.j === 0 && fj < 0));
        const matchIn = pt === hv.i && (tj === hv.j || (hv.j === 0 && tj < 0));
        if (matchOut || matchIn) {
          p.classList.add('hl');
          if (p.dataset.cp != null) {
            const qi = +p.dataset.cp;
            box.querySelector(`.cq[data-qi="${qi}"]`)?.classList.add('hl');
            box.querySelector(`.cqa[data-qi="${qi}"]`)?.classList.add('hl');
          }
          if (matchOut && pt >= 0) box.querySelector(`.cap[data-i="${pt}"][data-j="${tj >= 0 ? tj : 0}"]`)?.classList.add('hl');
          if (matchIn && pf >= 0) box.querySelector(`.cap[data-i="${pf}"][data-j="${fj >= 0 ? fj : 0}"]`)?.classList.add('hl');
        }
      });
      if (w.loop && (hv.i === w.loop.from || hv.i === w.loop.to)) box.querySelectorAll('[data-loop],.lpl').forEach(x => x.classList.add('hl'));
      if (tip && el) {
        const node = w.flow[hv.i]?.[hv.j];
        if (node) {
          tip.innerHTML = `<b>${esc(AG[node.a].n)}</b><span class="ts">·</span><span>${esc(node.d || node.t)}</span>${node.e ? `<span class="ts">·</span><span class="te num">${esc(node.e)}</span>` : ''}`;
          placeWfTip(el, tip);
        }
      }
    } else if (hv.type === 'cp') {
      const el = box.querySelector(`.cq[data-qi="${hv.qi}"]`);
      if (el) el.classList.add('hl');
      box.querySelector(`.cqa[data-qi="${hv.qi}"]`)?.classList.add('hl');
      box.querySelectorAll(`.fls .lns path[data-cp="${hv.qi}"]`).forEach(p => {
        p.classList.add('hl');
        if (p.dataset.from != null) box.querySelector(`.cap[data-i="${p.dataset.from}"][data-j="${p.dataset.fj || 0}"]`)?.classList.add('hl');
        if (p.dataset.to != null) box.querySelector(`.cap[data-i="${p.dataset.to}"][data-j="${p.dataset.tj || 0}"]`)?.classList.add('hl');
      });
      if (tip && el) {
        tip.innerHTML = setup.mode === 'host'
          ? '<b>托管代定</b><span class="ts">·</span><span>按推荐往下做，写进报告</span>'
          : '<b>停下等你</b><span class="ts">·</span><span>发待处理等你点头</span><span class="ts">·</span><span class="te">要代定请切到托管</span>';
        placeWfTip(el, tip);
      }
    }
  } else if (ag) {
    if (tip) tip.classList.remove('show');
    const stepSet = new Set();
    box.querySelectorAll(`.cap[data-a="${ag}"]`).forEach(el => { el.classList.add('hl'); stepSet.add(`${el.dataset.i}:${el.dataset.j}`); });
    box.querySelectorAll('.fls .lns path').forEach(p => {
      const k1 = `${p.dataset.from}:${p.dataset.fj || 0}`, k2 = `${p.dataset.to}:${p.dataset.tj || 0}`;
      if (stepSet.has(k1) || stepSet.has(k2)) p.classList.add('hl');
    });
  }
}

function toggleCheckpoint(qi) {
  const w = cur();
  if (!w.cps[qi]) return;
  if (setup.mode === 'host') { toast('托管下所有确认点均自动代定'); return; }
  // 真实工作流在场模式固定确认点由 2026-12-10 登记规则与后台工作流定义控制，/api/dispatch 不接受单点绕过；不造假开关
  toast(`在场模式下「${w.cps[qi].t}」固定等你确认；要全程代定请切到「托管」`);
}

function renderDetail() {
  const w = cur(), h = setup.mode === 'host', totalCps = w.cps.length;
  const activeList = h ? [] : w.cps.filter((_, qi) => isCpOn(w, qi));
  const activeCps = activeList.length, end = activeCps && activeList.every(c => c.after === w.flow.length - 1);
  // 「一次做完」在场时这一句是常浩 2026-12-10 定的：工作流自己碰到要他选的事会停
  if (w.id === 'dev' && !h) $('#wfSay').textContent = '碰到要你选的事才停下问你';
  else if (!totalCps) $('#wfSay').textContent = '全程自动，不用等你';
  else if (h) $('#wfSay').textContent = '不停下等你，代你定的写进报告';
  else if (!activeCps) $('#wfSay').textContent = '全程自动，已全部设为代你定';
  else $('#wfSay').textContent = `${end ? '最后' : '中途'}等你确认 ${activeCps} 次`;

  const parts = [];
  if ($('#wfGallery').classList.contains('none')) parts.push(esc(w.name));
  parts.push(`${w.flow.length} 步`, esc(etaSay(state?.etas[w.id])), esc(versions?.[w.id]?.number ? `示意 · 第 ${versions[w.id].number} 版 · 首选 ${AG[byCrew('实现', versions[w.id].implementer, crewNow())].n}` : w.slug));
  $('#wfMeta').innerHTML = parts.join('<span class="sep">·</span>');
  $('#wfViz').setAttribute('aria-label', `${w.name}的流程：${w.flow.map((f, i) => f.map(x => x.t).join('与') + w.cps.filter(k => k.after === i).map(k => `，${k.t}${isCpOn(w, w.cps.indexOf(k)) ? '等你确认' : '代你定'}`).join('')).join('，然后')}`);
  if (FLOW.id !== flowKey(w)) { flowBuild(w, !motion.off && !!$('#wfViz').clientWidth); flowPlace(); }
}

let galleryHtml = '';
function renderGallery() {
  const k = q.trim().toLowerCase(), box = $('#wfGallery');
  const matchId = matchWorkflowForTask(ownText());
  const list = [...WORKFLOWS.filter(w => pinned.has(w.id)), ...WORKFLOWS.filter(w => !pinned.has(w.id))].map(configured).filter(w => !k || wfText(w).includes(k));
  $('#wfSearchWrap')?.classList.toggle('has-q', !!k);
  $('#wfCountMeta').textContent = k ? `${list.length} / ${WORKFLOWS.length}` : '';
  const clr = $('#wfClear'); if (clr) clr.hidden = !k;
  const html = list.length ? list.map(w => renderWfRow(w, matchId)).join('') : `<p class="wfl-empty">没有匹配「${esc(q)}」的工作流<button type="button" id="wfReset">清空搜索</button></p>`;
  // 内容没变就不重画：按下和松开之间赶上读完版本重画，那一下会点空（#200）
  if (html !== galleryHtml) box.innerHTML = galleryHtml = html;
  const i = list.findIndex(w => w.id === cur().id);
  box.classList.toggle('none', i < 0);
  if (i >= 0) box.style.setProperty('--i', i);
  else box.querySelector('.wfr')?.setAttribute('tabindex', '0');
  renderDetail();
}

// 托管的时段：已经开着的照开着的，没开就用默认（今晚 23:00 到明早 07:00）
export function hostWindow() {
  const h = state?.hosting;
  if (!h) return null;
  if (h.willStart) return { from: h.nightActive ? null : h.from, until: h.until, armed: true };
  return { from: Date.parse(h.defaults.from) > Date.now() ? h.defaults.from : null, until: h.defaults.until, armed: false };
}

function renderFoot() {
  const h = setup.mode === 'host';
  // T3 没开时现在开不了工；约了时间的到点才派，先打开就行
  const off = noPr() ? ['没接 GitHub', '这个项目没接 GitHub，只能派「只交报告」'] : state && !state.t3.online ? ['T3 没在运行', h && setup.at ? 'T3 Code 没在运行，到点前要打开' : 'T3 Code 没在运行，先打开它再开始'] : null;
  // 托管时底栏还有两个时间，1280 宽放不下整句：只写短的，整句放在悬停里
  $('#footHint').textContent = off?.[h ? 0 : 1] ?? '';
  $('#footHint').title = off?.[1] ?? '';
  $('#footHint').hidden = h && !off;
  $('#whenBtn').hidden = !h;
  if (h) put($('#whenBtn'), [['at', setup.at ? `${when(setup.at)} 开始` : '现在开始'], ['end', `托管到${spaced(setup.until ?? defaultEnd(setup.at))}`]].map(([k, t]) => `<button type="button" data-when="${k}">${esc(t)}${ic('<path d="M4.5 6.5 8 10l3.5-3.5"/>')}</button>`).join(''));
  put($('#start'), (h && setup.at ? '约好托管' : h ? '开始托管' : '开始推进') + ic(I.next));
  $('#start').disabled = busy || !versions || noPr();
}

// 没接 GitHub 的项目只派得了「只交报告」（#196）
function noPr() { return !!projectOf(draft.project)?.noGithub && setup.wf !== 'report'; }
// 预检问出来、还没答的第一条；没有就不显示这张卡
const asked = () => state?.waits.find(w => w.kind === 'precheck') ?? null;
let showing = '';
function renderAsk() {
  const a = asked(), box = $('#host');
  box.classList.toggle('show', setup.mode === 'host' && !!a);
  const key = a && JSON.stringify([a.queueId, a.q, a.rec]);
  if (!a || showing === key) return;
  showing = key;
  $('#hostQ').textContent = a.q;
  $('#ansRec').disabled = !a.rec?.trim();
  $('#hostSub').textContent = `${a.rec?.trim() ? '推荐' + a.rec : '没有推荐'}。可以不答，到时再问你`;
  $('#customAnsInput').value = '';
  $('#customAnsBox').classList.remove('show');
  ['#ansRec', '#ansCustomBtn'].forEach(x => $(x).setAttribute('aria-pressed', 'false'));
}

export function setMode(h, instant = false) {
  const changed = (setup.mode === 'host') !== !!h;
  setup.mode = h ? 'host' : 'on';
  $('.mode-seg')?.setAttribute('data-mode', h ? 'host' : 'on');
  $('#wfdIsland')?.classList.toggle('is-host', !!h);
  all('.mode-opt').forEach(x => { const on = (x.dataset.m === 'host') === !!h; x.setAttribute('aria-checked', String(on)); x.tabIndex = on ? 0 : -1; });
  renderAsk();
  renderDetail();
  const w = cur(), targetCm = w.cps.map((_, qi) => (isCpOn(w, qi) ? 1 : 0)), targetHm = h ? 1 : 0;
  if (instant) { FLOW.cm = [...targetCm]; FLOW.hm = targetHm; flowPlace(); }
  else { flowAnimateTo(targetCm, targetHm); if (changed) triggerModePulse(!!h); }
  renderFoot();
}

function selectWorkflow(id, focus) {
  setup.wf = id;
  renderGallery();
  renderFoot();
  if (focus) $(`.wfr[data-wf="${id}"]`)?.focus();
}

// 进这一页；wf 是从一件已有的工程回来时它用的那条
// 默认选中比「契合」严：整句就是这个意思才算，「不改代码风格」「只写报告页」「别只出一份报告」都不算
const END = '(?=$|[\\s，。；：、！？,.;:!?）)]|就行|就好|即可)';
const ONLY_REPORT = new RegExp(`(?<![别不是能要])只(?:要|交|出|写)一?份?报告${END}|(?:不|不要|不用|别)(?:改|动)代码${END}`);
// 说明里写明只要报告、不改代码，或者从推荐里选的是没写成的报告：默认选「只交报告」，不停在会改代码、会合并的那条。
// 还是同一件（只改了几个字）就不再动，他自己改选过的留着；换成别的任务、或者上一件已经派出去了，才重新判断，不合的还原。
// 比是不是同一件之前先去掉「不改代码」这类话：两件不相干的事都会这么写，光凭它会认成同一件
const bare = text => text.replace(new RegExp(ONLY_REPORT, 'g'), '').trim();
const sameWords = (was, now) => was === now || Boolean(bare(was)) && sameTask(bare(was), bare(now));
let forced = null;
function followIdea() {
  const own = ownText(), src = ideaOn()?.src, key = src?.workflow === 'report' ? `${src.work}/${src.aside}` : ONLY_REPORT.test(own) ? 'text' : null;
  if (!key) { if (forced && setup.wf === 'report') setup.wf = forced.was; forced = null; return; }
  const same = forced?.key === key && !forced.used && (key !== 'text' || sameWords(forced.text, own));
  forced = { key, text: own, was: forced?.was ?? setup.wf };
  if (!same) setup.wf = 'report';
}
export function enterSetup({ wf } = {}) {
  followIdea();
  if (WORKFLOW_BY_ID[wf]) setup.wf = wf;
  reloadStandards();
  syncS2Project();
  $('#s2Task').textContent = draft.text.trim();
  $('#s2Task').title = draft.text.trim();
  renderGallery();
  renderFoot();
}
export function syncSetup(next) { state = next; renderAsk(); renderDetail(); renderFoot(); }

async function start() {
  if (busy || !versions) return;
  if (!projectReady()) { toast(PROJECT_LOST, 6000); return; }
  busy = true;
  renderFoot();
  const host = setup.mode === 'host';
  try {
    const workflow = cur().id, standard = versions[workflow]?.key, picks = picksFor(workflow);
    const body = { task: taskText(), project: draft.project, workflow, standard, id: draftId([workflow, standard, picks]), ...(picks && { picks }), ...(ideaOn()?.src && { idea: ideaOn().src }) };
    if (!motion.off) { $('#s2Panel')?.classList.add('launching'); $('#wfViz')?.classList.add('launching'); }
    if (host) {
      const r = await api('/api/booked', { ...body, from: setup.at, until: setup.until });
      Object.assign(setup, { at: null, until: null });
      await onStarted(r.run ? { runId: r.run.runId } : { queueId: r.item.id });
    } else await onStarted({ runId: (await api('/api/dispatch', body)).run.runId });
    if (forced) forced.used = true;
  } catch (err) {
    if (err.code === 'STANDARD_CHANGED') reloadStandards();
    toast(err.message, 6000);
  }
  $('#s2Panel')?.classList.remove('launching');
  $('#wfViz')?.classList.remove('launching');
  busy = false;
  renderFoot();
}

let openPop = () => {}, closePop = () => {};
export function initSetup({ started, answer, open, close }) {
  openPop = open; closePop = close;
  initPick({ open, close, workflow: () => cur().id, changed: () => { renderGallery(); renderFoot(); } });
  onStarted = started;
  onAnswer = answer;
  $('#wfSearch').addEventListener('input', e => { q = e.target.value; renderGallery(); });
  $('#wfClear')?.addEventListener('click', () => { q = ''; $('#wfSearch').value = ''; renderGallery(); $('#wfSearch').focus(); });
  $('#wfGallery').addEventListener('click', e => {
    if (e.target.closest('#wfReset')) { q = ''; $('#wfSearch').value = ''; renderGallery(); $('#wfSearch').focus(); return; }
    const pin = e.target.closest('[data-pin]');
    if (pin) {
      const id = pin.dataset.pin;
      if (!pinned.delete(id)) pinned.add(id);
      keep.set('pinned', [...pinned]);
      renderGallery();
      toast(pinned.has(id) ? `已把「${WORKFLOW_BY_ID[id].name}」设为常用` : `已取消「${WORKFLOW_BY_ID[id].name}」常用`);
      return;
    }
    const row = e.target.closest('.wfr');
    if (row) selectWorkflow(row.dataset.wf);
  });
  $('#wfGallery').addEventListener('keydown', e => {
    const row = e.target.closest('.wfr');
    if (!row || e.target.closest('.wfl-pin')) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectWorkflow(row.dataset.wf, true); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const rows = all('.wfr'), n = rows[(rows.indexOf(row) + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length];
      selectWorkflow(n.dataset.wf, true);
    }
  });
  // C1/C2/C3 流程图交互
  const viz = $('#wfViz');
  viz.addEventListener('mouseover', e => {
    const ag = e.target.closest('.wfd-ag');
    if (ag) { UI.hoverAgent = ag.dataset.ag; UI.hoverNode = null; applyWfInspect(); return; }
    const cap = e.target.closest('.cap');
    if (cap) { UI.hoverAgent = ''; UI.hoverNode = { type: 'step', i: +cap.dataset.i, j: +cap.dataset.j }; applyWfInspect(); return; }
    const cq = e.target.closest('.cq');
    if (cq) { UI.hoverAgent = ''; UI.hoverNode = { type: 'cp', qi: +cq.dataset.qi }; applyWfInspect(); }
  });
  viz.addEventListener('mouseout', e => {
    const to = e.relatedTarget;
    if (to && viz.contains(to) && to.closest('.cap,.cq,.wfd-ag')) return;
    UI.hoverAgent = ''; UI.hoverNode = null; applyWfInspect();
  });
  viz.addEventListener('click', e => {
    const ag = e.target.closest('.wfd-ag');
    if (ag) {
      const a = ag.dataset.ag;
      UI.pinAgent = UI.pinAgent === a ? '' : a;
      viz.querySelectorAll('.wfd-ag').forEach(b => { const on = b.dataset.ag === UI.pinAgent; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
      applyWfInspect();
      return;
    }
    const cq = e.target.closest('.cq');
    if (cq) toggleCheckpoint(+cq.dataset.qi);
  });
  viz.addEventListener('keydown', e => {
    const cq = e.target.closest('.cq');
    if (cq && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggleCheckpoint(+cq.dataset.qi); }
  });

  all('.mode-opt').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); setMode(b.dataset.m === 'host'); if (b.dataset.m === 'host') openWhen(b); else closePop(); }));
  $('#whenBtn').addEventListener('click', e => { const b = e.target.closest('[data-when]'); if (b) { e.stopPropagation(); openWhen(b, b.dataset.when === 'end'); } });
  initWhen({ get: () => setup, set: v => { Object.assign(setup, v); renderFoot(); }, open: openPop, close: closePop });
  $('.mode-seg').addEventListener('keydown', e => { if (!/^Arrow/.test(e.key)) return; e.preventDefault(); setMode(setup.mode !== 'host'); $('.mode-opt[aria-checked=true]').focus(); });
  $('#ansRec').addEventListener('click', () => {
    const a = asked();
    if (!a?.rec?.trim()) return;
    $('#ansRec').setAttribute('aria-pressed', 'true');
    $('#ansCustomBtn').setAttribute('aria-pressed', 'false');
    $('#customAnsBox').classList.remove('show');
    onAnswer(a, { choice: 'recommend' }, `已按推荐：${a.rec}`);
  });
  $('#ansCustomBtn').addEventListener('click', () => { $('#ansCustomBtn').setAttribute('aria-pressed', 'true'); $('#ansRec').setAttribute('aria-pressed', 'false'); $('#customAnsBox').classList.add('show'); $('#customAnsInput').focus(); });
  $('#customAnsCancel')?.addEventListener('click', () => { $('#customAnsBox').classList.remove('show'); $('#ansCustomBtn').setAttribute('aria-pressed', 'false'); });
  $('#customAnsSave').addEventListener('click', () => { const text = $('#customAnsInput').value.trim(); if (!text) { $('#customAnsInput').focus(); return; } onAnswer(asked(), { choice: 'custom', text }, '预检决定已保存'); });
  $('#customAnsInput').addEventListener('keydown', e => { if (imeKey(e)) return; if (e.key === 'Enter') { e.preventDefault(); $('#customAnsSave').click(); } else if (e.key === 'Escape') $('#customAnsCancel')?.click(); });
  $('#start').addEventListener('click', start);
  $('#s2Swap').addEventListener('click', () => { const p = otherProject(); if (!p) return; setProject(p.path); renderFoot(); $('#start').focus({ preventScroll: true }); });
  new ResizeObserver(() => {
    const b = $('#wfViz');
    if (!b.clientWidth) { FLOW.w = 0; return; }
    if (b.clientWidth === FLOW.w && b.clientHeight === FLOW.h) return;
    if (!FLOW.w && !motion.off) flowBuild(cur(), true);
    flowPlace();
  }).observe($('#wfViz'));
  document.fonts?.addEventListener('loadingdone', () => { FLOW.cw = null; flowPlace(); });
  renderGallery();
}
