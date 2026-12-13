// 手动打开、刷新时才读。列表只选原运行，最新请求与已生效的模式分开说。
import { api, esc } from './ui.js';
import { isoToBeijingDatetimeLocal, formatBeijingMonthDayTime } from './time.js';
import { WORKFLOW_BY_ID } from './workflows.js';

const label = host => host ? '托管' : '在场协作';
const mode = r => r.verifying ? '等待本人验证' : r.expired ? '托管到期' : r.pending ? '待交接' : label(r.host);
const button = (action, text, primary = false) => `<button data-do="${action}" class="${primary ? 'primary' : ''}">${text}</button>`;
function details(r) {
  if (!r) return '<h3>暂无可接力的任务</h3><p>用「一次做完」或「分步推进」开工后，在这里交给托管或接回。试跑和旧版任务保持原方式。</p>';
  const clock = formatBeijingMonthDayTime(r.until);
  const next = r.expired ? '已到截止时间，下次派发回到在场协作。'
    : r.pending ? `已记录，等下次交接时转为${label(r.target)}${r.target ? '，托管至 ' + clock : ''}。`
    : r.host ? `托管至 ${clock}（北京时间），到点后不再代你决定。` : '需要选择时会停下来问你。';
  return `<div class="std-caption">${WORKFLOW_BY_ID[r.kind].name} · ${esc(r.project.split('/').at(-1))} · ${esc(r.id)}</div>
    <h3>${esc(r.title)}</h3>
    <div class="std-record"><small>上次生效 · ${label(r.host)}</small>${next}</div>
    ${r.verifying ? '<p class="std-block">请在系统窗口核对任务和交接要求，完成后点「刷新」。取消或超时会保留原方式。</p>' : ''}
    ${r.asking ? '<p class="std-block std-warn">有问题在等你。交接后仍需到过程页答复。</p>' : ''}
    <h4>从哪里接着做</h4>
    <p>${r.kind === 'task' ? '下次处理拆解、确认拆法或派发时切换。托管时，新拆法不再等你确认。' : '下一次派出实现任务时切换，例如你答复之后。'}当前步骤按原方式做完。若任务先结束，这次交接不会生效。</p>
    <h4>哪些事仍由你定</h4>
    <p>超出授权的事继续留给你。审查和合并条件不变。${r.limit ? '接回后若等你答复，队列里后面的任务也会等。' : '只影响这一件，不会开启整晚托管。'}</p>
    ${r.verifying || r.target ? '' : `<label>托管到（北京时间）<input type="datetime-local" name="until" required value="${isoToBeijingDatetimeLocal(r.suggested)}"></label>`}`;
}

export function handoffPanel(root, show) {
  let rows, selected;
  function render(row) {
    selected = row;
    const el = document.createElement('div');
    el.className = 'std-body';
    const list = rows.map((r, i) => `<button data-row="${i}" aria-pressed="${r === row}"><span>${WORKFLOW_BY_ID[r.kind].name}<small>${mode(r)}</small></span><b>${esc(r.title)}</b></button>`).join('');
    const action = row && !row.verifying && !row.expired ? button('switch', row.target ? '接回在场' : '交给托管', true) : '';
    el.innerHTML = `<aside><div class="std-history"><h4>可接力 · ${rows.length} 件</h4>${button('refresh', '刷新')}</div>
      <div class="std-list">${list}</div></aside>
      <section><div class="std-main">${details(row)}</div>
      <footer><span>切换需在系统窗口验证本人，验证后请刷新</span>${row ? button('process', '看过程') : ''}${action}</footer>
      <div class="std-message" role="status"></div></section>`;
    root.querySelector('.std-body').replaceWith(el);
    el.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' });
  }
  function open(list) {
    rows = list.rows;
    render(rows.find(r => r.root === selected?.root) ?? rows[0]);
  }
  async function act(b) {
    if (b.dataset.row !== undefined) return render(rows[b.dataset.row]);
    if (b.dataset.do === 'refresh') return open(await api('/api/handoff'));
    if (b.dataset.do === 'process') return show(selected.root);
    if (b.dataset.do !== 'switch') return;
    const { root: id, observed, turn, revision, target } = selected;
    const until = target ? '' : root.querySelector('[name=until]').value;
    const row = await api('/api/handoff', { root: id, observed, turn, revision, host: !target, until });
    rows[rows.indexOf(selected)] = row;
    render(row);
  }
  return { open, act };
}
