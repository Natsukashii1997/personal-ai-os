// ③ 过程里还没开工的样子：排在今晚第几件、几点开工、会怎么走；预检的问题也在这里答
import { I, esc, ex, ic, when } from './ui.js';
import { WORKFLOW_BY_ID, whoDoes } from './workflows.js';

export function queueView({ item, n, win, hosting, precheck, pre, problem, online, given }) {
  const w = WORKFLOW_BY_ID[item.workflow], at = win.from ? when(win.from) : '几分钟内';
  const armed = win.armed;
  const head = hosting.nightActive ? '夜班正在跑，轮到就做' : armed ? `${at} 自动开工` : '还没开托管，今晚不会动';
  const before = n > 1 ? `前面 ${n - 1} 件做完就轮到它` : '排在第一件';
  const asks = precheck && !precheck.answeredAt ? precheck.questions : [];
  // 答了还没记下的也画出来，页面重画时不丢
  const own = i => given(i)?.choice === 'custom', on = yes => ` aria-pressed="${Boolean(yes)}"`;
  const card = asks.length ? asks.map((q, i) => `<div class="qcard"><p class="q-title">${esc(q.q)}</p>
      <div class="q-act"><p class="q-sub">推荐：${esc(q.recommendation || '没写')}。不答也行，早上再问你</p>
        <div class="custom-ans${own(i) ? ' show' : ''}"><input type="text" data-i="${i}" value="${esc(own(i) ? given(i).text : '')}" placeholder="写下你的决定" aria-label="你的决定" maxlength="1500"></div>
        <button type="button" data-qa="rec" data-i="${i}"${on(given(i)?.choice === 'recommend')}>按推荐</button><button type="button" data-qa="own" data-i="${i}"${on(own(i))}>自己写</button></div></div>`).join('')
      + '<div class="qcard" style="display:flex;align-items:center;justify-content:space-between;gap:16px"><span class="q-sub">答了的会写进任务说明，夜里照着做</span><button type="button" class="b1" data-qa="save">记下答复</button></div>'
    : `<div class="qcard"><p class="q-title">${precheck?.answeredAt ? '睡前要你定的都定好了' : precheck ? '预检看过了，没有要你睡前定的事' : '睡前要不要先看看，有没有事得你来定？'}</p>
      <div class="q-act"><p class="q-sub">${esc(pre.message || '不看也行：夜里碰到了先放下那一处，早上再问你')}</p><button type="button" data-qa="pre"${pre.runId || !online ? ' disabled' : ''}>${precheck ? '重新预检' : '预检'}</button></div></div>`;
  return `<div class="exec-head"><div class="exec-hl"><div class="exec-title-row"><span class="exec-pill ${armed ? 'queued' : 'wait'}">${armed ? '已排入今晚队列' : '没开托管'}</span><h2 class="exec-h">${esc(head)}</h2></div>
      <div class="exec-sub"><span title="${esc(item.task)}"><b>${esc(item.task.split('\n')[0].slice(0, 60))}</b></span><span class="sep">·</span><span>${esc(w.name)} · 夜间托管</span></div></div></div>
    <div class="queue"><div><b>托管队列第 ${n} 件</b><p>${esc(problem ? `${problem}。任务留在队列里` : `${before}；到${when(win.until)} 收工。碰到能替你定的照推荐定，写进报告。`)}</p></div><button type="button" class="b1" data-qa="host">${armed ? '改时段和顺序' : '去开托管'}${ic(I.arrow)}</button></div>
    ${card}
    <div class="plan3"><div class="ph">会这样走 · ${esc(w.name)} ${w.flow.length} 步</div>${w.flow.map((f, i) => `<div class="pr3"><span class="stn">${i + 1}</span><span class="pn">${esc(f.map(x => x.t).join('、'))}</span><span class="pw">${f.map(x => ex(whoDoes(x.a, item.implementer), 20)).join('')}</span>${w.cps.filter(c => c.after === i).map(c => `<span class="pc"><i class="dm auto"></i>${esc(c.t)}确认 · 按推荐代定</span>`).join('')}</div>`).join('')}</div>`;
}
