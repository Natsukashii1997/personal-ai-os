// 模版页的「换人」（#195）：只管眼前这一件，不动「负责人」设置。选完由服务端合上设置核对一遍，不行当场说
import { $, AG, api, esc, ex, toast } from './ui.js';
import { IMPLEMENTERS } from './workflows.js';
import { chooser, offList, pickOf } from './roles.js';
import { draft, ownText } from './home.js';

const ROWS = [['plan', '拆解'], ['impl', '写代码'], ['review', '审查']];
const NAMES = { impl: '写报告', review: '核对' }; // 「只交报告」里这两个环节的叫法
// 「一次做完」没有拆解，换了也用不上
const rowsOf = wf => ROWS.filter(([k]) => wf === 'task' || k !== 'plan');
// 这条工作流用得上的那几个；没换就是 null
export const picksFor = wf => {
  const mine = rowsOf(wf).map(([k]) => [k, draft.picks?.[k]]).filter(([, x]) => x);
  return mine.length ? Object.fromEntries(mine) : null;
};

let data = null, now = null, wf = 'dev', busy = false;
let go = { open() {}, close() {}, changed() {}, workflow: () => 'dev' };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function scoreRows() {
  if (!data.scores) return '<p>读不到 T3 的记录，成绩看不了</p>';
  const { models, unknown } = data.scores, name = (who, id) => data.people[who]?.models.find(m => m.id === id)?.name ?? id;
  const rows = Object.entries(models).sort((a, b) => b[1].n - a[1].n)
    .map(([id, m]) => `<li>${ex(m.who, 15)}<b>${esc(name(m.who, id))}</b><span class="num">${m.n} 件 · ${m.first} 件一次通过 · 退回 ${m.back} 次</span></li>`);
  if (!rows.length) return '<p>还没有送审过的任务</p>';
  return `<ul>${rows.join('')}</ul>${unknown ? `<p>另有 ${unknown} 件查不到型号，没算进去</p>` : ''}`;
}

function render(problem = '') {
  const pop = $('#crewPop'), at = document.activeElement?.dataset;
  const focus = !pop.contains(document.activeElement) ? '' : at.cw ? `[data-cw="${at.cw}"]` : at.pick ? `[data-pick="${at.pick}"]` : '';
  pop.innerHTML = `<div class="tp-or">只管这一件，「负责人」设置不变</div>
    ${rowsOf(wf).map(([k, name]) => `<div class="cw-row"><b>${wf === 'report' ? NAMES[k] : name}</b><div><div class="cw-who">${IMPLEMENTERS.map(w => {
      const off = now[k].who !== w && !data.people[w].models.length;
      return `<button type="button" data-cw="${k}-${w}" aria-pressed="${now[k].who === w}"${off ? ' disabled title="读不到它的型号清单"' : ''}>${ex(w, 16)}${AG[w].n}</button>`;
    }).join('')}</div>${chooser(data.people, `${k}-first`, now[k])}</div></div>`).join('')}
    ${wf === 'report' ? '' : `<div class="cw-score"><b>写代码的成绩</b>${scoreRows()}</div>`}
    <div class="cw-acts"><p class="cw-no" role="alert"${problem ? '' : ' hidden'}>${esc(problem)}</p>${picksFor(wf) ? '<button type="button" class="tp-now" data-cw-reset>照设置</button>' : ''}<button type="button" class="rl-go" data-cw-go${busy ? ' disabled' : ''}>就这么定</button></div>`;
  if (focus) pop.querySelector(focus)?.focus({ preventScroll: true });
}

async function keepIt(picks) {
  busy = true;
  render();
  try {
    const { one } = await api('/api/roles/one', { picks });
    draft.picks = one?.picks ?? null;
    draft.crew = one?.crew ?? null;
    draft.pickedFor = ownText();
    busy = false;
    go.close();
    go.changed();
  } catch (err) { busy = false; render(err.message); }
}
// 和设置一样的不算换；换别的工作流时才用得上的那一项照留
function picked() {
  const mine = Object.fromEntries(rowsOf(wf).filter(([k]) => !same(now[k], data.roles[k].first)).map(([k]) => [k, now[k]]));
  const rest = Object.fromEntries(ROWS.filter(([k]) => !rowsOf(wf).some(r => r[0] === k) && draft.picks?.[k]).map(([k]) => [k, draft.picks[k]]));
  return { ...rest, ...mine };
}

export function initPick(nav) {
  go = { ...go, ...nav };
  $('#wfViz').addEventListener('click', async e => {
    const b = e.target.closest('#crewBtn');
    if (!b || busy) return;
    e.stopPropagation();
    if ($('#crewPop').classList.contains('show')) { go.close(); return; }
    try { data = await api('/api/roles'); } catch (err) { toast(err.message, 6000); return; }
    wf = go.workflow();
    now = Object.fromEntries(ROWS.map(([k]) => [k, { ...(draft.picks?.[k] ?? data.roles[k].first) }]));
    render(data.problem ? `负责人设置用不了（${data.problem}），先到设置里重新保存` : '');
    go.open('#crewPop', $('#crewBtn'), 'right');
  });
  $('#crewPop').addEventListener('click', e => {
    e.stopPropagation();
    if (busy) return;
    const who = e.target.closest('[data-cw]');
    if (who) {
      const [k, w] = who.dataset.cw.split('-');
      if (now[k].who !== w) { now[k] = data.roles[k].first.who === w ? { ...data.roles[k].first } : pickOf(w, data.people[w].models[0], 'high'); render(); }
    } else if (e.target.closest('[data-cw-reset]')) keepIt({});
    else if (e.target.closest('[data-cw-go]')) keepIt(picked());
  });
  $('#crewPop').addEventListener('change', e => {
    const at = e.target.dataset.pick;
    if (!at) return;
    const [k, , field] = at.split('-'), v = now[k];
    if (field === 'model') now[k] = pickOf(v.who, data.people[v.who].models.find(m => m.id === e.target.value) ?? offList(e.target.value, v), v.level);
    else if (e.target.value) v.level = e.target.value;
    render();
  });
}
