// ③ 过程里还没开工的样子（方案 B 夜间托管双岛）：今晚几点开工、排在第几件、会怎么走
import { I, esc, ex, ic, when } from './ui.js';
import { labelOf, plan } from './standard-plan.js';
import { PLAN_STEPS, WORKFLOW_BY_ID } from './workflows.js';

export function queueView({ item, n, win, hosting, problem }) {
  const label = labelOf(item.id);
  const steps = label ? plan(item.workflow, item.implementer).map(s => ({ n: s.t, who: [s.a] })) : PLAN_STEPS[item.workflow];
  const w = WORKFLOW_BY_ID[item.workflow], at = win.from ? when(win.from) : '几分钟内';
  // 定稿画的是「已经排好、等到点」；夜班正在跑、托管没开成这两种照实写
  const head = !win.armed ? '还没开托管，今晚不会动' : hosting.nightActive ? '夜班正在跑，轮到就做' : `${at} 自动开工`;
  const line = win.armed && !hosting.nightActive ? `${at} 开工 · 托管队列第 ${n} 件` : `托管队列第 ${n} 件`;
  const note = problem ? `${problem}。任务留在队列里` : `${n > 1 ? `前面 ${n - 1} 件做完即开` : '到点即开'}；确认点按推荐代定，结果写进报告。`;
  const span = t => (t ? when(t).replace(/^\S+ /, '') : '现在');
  const winTxt = win.until ? `${win.from ? span(win.from) : '现在'}–${span(win.until)}` : '23:00–07:00';
  const cpCnt = w.cps.length;
  const rows = steps.map((s, i) => `<div class="hq-row"><span class="hq-dot${i === 0 ? ' first' : ''}"></span><span class="hq-name">${esc(s.n)}</span><span class="hq-who">${s.who.map(a => ex(a, 18)).join('')}</span>${w.cps.filter(c => c.after === i).map(c => `<span class="hq-cp"><i></i>确认点（${esc(c.t)}）· 按推荐代定</span>`).join('') || '<span></span>'}</div>`).join('');
  return `<div class="exec-head"><div class="exec-hl"><div class="exec-title-row"><h2 class="exec-h">${esc(head)}</h2><span class="exec-pill hostq queue"><span class="dot"></span>${win.armed ? '已排入今晚队列' : '没开托管'}</span></div><div class="exec-sub"><span><b>${esc(w.name)}</b> · 夜间托管</span><span class="sep">·</span><span>托管队列第 ${n} 件 · 确认点按推荐自动代定</span></div></div></div>
    <div class="hq-grid">
      <div class="hq-plan"><div class="ph"><span>今晚会这样走 · ${esc([w.name, label && label + ' · 分工示意'].filter(Boolean).join(' · '))} ${steps.length} 步</span><span class="num">${esc(w.eta)}</span></div><div class="hq-rows">${rows}</div></div>
      <aside class="hq-side"><div class="hq-card queue"><b>${esc(line)}</b><p>${esc(note)}</p>${hosting.nightActive ? '' : `<button type="button" class="hq-go" data-ff>快进到开工${ic(I.arrow)}</button>`}</div>
      <dl class="hq-meta"><div><dt>托管时段</dt><dd class="num">${esc(winTxt)}</dd></div><div><dt>确认点策略</dt><dd>${cpCnt ? `${cpCnt} 处自动代定` : '全程自动'}</dd></div><div><dt>通知渠道</dt><dd>完成后发飞书</dd></div></dl></aside>
    </div>`;
}
