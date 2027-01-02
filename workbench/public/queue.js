// ③ 过程里还没开工的样子（方案 B 托管双岛）：约了几点开工、会怎么走。以前排进夜班队列、还没做的也在这里看
import { I, esc, ex, ic, when } from './ui.js';
import { byCrew, labelOf, originalTask, plan } from './standard-plan.js';
import { spaced } from './when.js';
import { PLAN_STEPS, WORKFLOW_BY_ID, etaSay } from './workflows.js';

const rowsOf = (steps, w) => steps.map((s, i) => `<div class="hq-row"><span class="hq-dot${i === 0 ? ' first' : ''}"></span><span class="hq-name">${esc(s.n)}</span><span class="hq-who">${s.who.map(a => ex(a, 18)).join('')}</span>${w.cps.filter(c => c.after === i).map(c => `<span class="hq-cp"><i></i>确认点（${esc(c.t)}）· 按推荐代定</span>`).join('') || '<span></span>'}</div>`).join('');
// 还没开工，按现在的负责人设置画
const stepsOf = (item, label, crew) => (label ? plan(item.workflow, item.implementer).map(s => ({ n: s.t, who: [s.a] })) : PLAN_STEPS[item.workflow])
  .map(s => ({ ...s, who: s.who.map(a => byCrew(s.n, a, crew)) }));

// 自己约了时间的一件（#186）
export function bookedView(item, crew, etas) {
  // 这一件换过人的照换的画
  const label = labelOf(item.id), steps = stepsOf(item, label, item.crew ?? crew), w = WORKFLOW_BY_ID[item.workflow], at = when(item.from);
  const late = !item.missed && Date.parse(item.from) <= Date.now();
  const head = item.missed ? '错过了约好的时间，没有开工' : late ? '到点了，正在开工' : `${at} 自动开工`;
  const note = item.missed ? `${item.problem}。任务还留着，可以现在开始，或取消后重新约。`
    : item.clash ? `这一件换的人和现在的「负责人」设置合不上（${item.clash}），到点开不了。取消约定，任务会放回来，重新选人再约。`
    : item.problem ? `还没开成：${item.problem}。每分钟再试一次，到${spaced(item.until)}为止。`
    : '到点自动开工，电脑睡着就等醒来再开。要选的事按推荐代定，写进报告。';
  return `<div class="exec-head"><div class="exec-hl"><div class="exec-title-row"><h2 class="exec-h">${esc(head)}</h2><span class="exec-pill hostq queue"><span class="dot"></span>${item.missed ? '没有开工' : '已约好'}</span></div><div class="exec-sub"><span><b>${esc(w.name)}</b> · 托管</span><span class="sep">·</span><span>${esc(originalTask(item).split('\n')[0].slice(0, 40))}</span></div></div></div>
    <div class="hq-grid">
      <div class="hq-plan"><div class="ph"><span>会这样走 · ${esc([w.name, label && label + ' · 分工示意'].filter(Boolean).join(' · '))} ${steps.length} 步</span><span class="num">${esc(etaSay(etas?.[item.workflow]))}</span></div><div class="hq-rows">${rowsOf(steps, w)}</div></div>
      <aside class="hq-side"><div class="hq-card queue"><b>${esc(item.missed ? '没有开工' : `${at} 开工`)}</b><p>${esc(note)}</p><div class="hq-acts"><button type="button" class="hq-go" data-bk="start">现在开始${ic(I.arrow)}</button><button type="button" class="hq-off" data-bk="cancel">取消约定</button></div></div>
      <dl class="hq-meta"><div><dt>开工</dt><dd class="num">${esc(at)}</dd></div><div><dt>托管到</dt><dd class="num">${esc(when(item.until))}</dd></div><div><dt>确认点</dt><dd>${w.cps.length ? `${w.cps.length} 处自动代定` : '全程自动'}</dd></div><div><dt>通知渠道</dt><dd>完成后发飞书</dd></div></dl></aside>
    </div>`;
}

export function queueView({ item, n, win, hosting, problem, crew, etas }) {
  const label = labelOf(item.id);
  const steps = stepsOf(item, label, crew);
  const w = WORKFLOW_BY_ID[item.workflow], at = win.from ? when(win.from) : '几分钟内';
  // 定稿画的是「已经排好、等到点」；夜班正在跑、托管没开成这两种照实写
  const head = !win.armed ? '还没开托管，不会动' : hosting.nightActive ? '托管正在跑，轮到就做' : `${at} 自动开工`;
  const line = win.armed && !hosting.nightActive ? `${at} 开工 · 托管队列第 ${n} 件` : `托管队列第 ${n} 件`;
  const note = problem ? `${problem}。任务留在队列里` : `${n > 1 ? `前面 ${n - 1} 件做完即开` : '到点即开'}；确认点按推荐代定，结果写进报告。`;
  const span = t => (t ? when(t).replace(/^\S+ /, '') : '现在');
  const winTxt = win.until ? `${win.from ? span(win.from) : '现在'}–${span(win.until)}` : '23:00–07:00';
  const cpCnt = w.cps.length;
  const rows = rowsOf(steps, w);
  return `<div class="exec-head"><div class="exec-hl"><div class="exec-title-row"><h2 class="exec-h">${esc(head)}</h2><span class="exec-pill hostq queue"><span class="dot"></span>${win.armed ? '已排队' : '没开托管'}</span></div><div class="exec-sub"><span><b>${esc(w.name)}</b> · 托管</span><span class="sep">·</span><span>托管队列第 ${n} 件 · 确认点按推荐自动代定</span></div></div></div>
    <div class="hq-grid">
      <div class="hq-plan"><div class="ph"><span>会这样走 · ${esc([w.name, label && label + ' · 分工示意'].filter(Boolean).join(' · '))} ${steps.length} 步</span><span class="num">${esc(etaSay(etas?.[item.workflow]))}</span></div><div class="hq-rows">${rows}</div></div>
      <aside class="hq-side"><div class="hq-card queue"><b>${esc(line)}</b><p>${esc(note)}</p>${hosting.nightActive ? '' : `<button type="button" class="hq-go" data-ff>快进到开工${ic(I.arrow)}</button>`}</div>
      <dl class="hq-meta"><div><dt>托管时段</dt><dd class="num">${esc(winTxt)}</dd></div><div><dt>确认点策略</dt><dd>${cpCnt ? `${cpCnt} 处自动代定` : '全程自动'}</dd></div><div><dt>通知渠道</dt><dd>完成后发飞书</dd></div></dl></aside>
    </div>`;
}
