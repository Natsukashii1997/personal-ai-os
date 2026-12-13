// ③ 过程里还没开工的样子：今晚几点开工、排在第几件、会怎么走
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
  return `<div class="exec-head"><div class="exec-hl"><div class="exec-title-row"><span class="exec-pill queue">${win.armed ? '已排入今晚队列' : '没开托管'}</span><h2 class="exec-h">${esc(head)}</h2></div><div class="exec-sub"><span>托管队列第 ${n} 件 · 确认点按推荐自动代定</span></div></div></div>
      <div class="queue"><div><b>${esc(line)}</b><p>${esc(note)}</p></div>${hosting.nightActive ? '' : `<button type="button" class="b1" data-ff>快进到开工${ic(I.arrow)}</button>`}</div><div class="plan3"><div class="ph">今晚会这样走 · ${esc([w.name, label && label + ' · 分工示意'].filter(Boolean).join(' · '))} ${steps.length} 步</div>${steps.map((s, i) => `<div class="pr3"><span class="stn">${i + 1}</span><span class="pn">${esc(s.n)}</span><span class="pw">${s.who.map(a => ex(a, 20)).join('')}</span>${w.cps.filter(c => c.after === i).map(c => `<span class="pc"><i class="dm auto"></i>确认点（${esc(c.t)}）· 按推荐代定</span>`).join('')}</div>`).join('')}</div>`;
}
