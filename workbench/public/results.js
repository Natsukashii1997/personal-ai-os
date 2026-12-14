// 结果只看记录或记下观察。打开原件才离开弹窗，不复用派发或切换模式的操作。
import { api, esc, I, ic, dur } from './ui.js';
import { formatBeijingDate, formatBeijingDateTime } from './time.js';

const modes = { on: '在场', mixed: '曾交出托管', host: '托管', night: '夜班派出', unknown: '模式未知' };
const types = { dev: '一次做完', task: '分步推进', thinking: '思维评审' };
const paths = { first: '首发', resume: '续办', trial: '试跑' };
const outcomes = { done: '已核准', unverified: '待核对', review: '只审不合', stop: '已停止',
  parked: '已搁置', owner: '等你决定', fail: '出错', time: '到点收工', unknown: '结果未知', run: '进行中' };
const tabs = { flow: '工作流', host: '托管', watch: '观察', daily: '自动复盘' };
const childLabel = c => c.kind !== 'task' ? '' : c.childEngines === 'none' ? '未派子任务'
  : c.childEngines ? '子引擎 ' + c.childEngines : '子引擎待核对';
const label = c => c.kind === 'thinking' ? types.thinking
  : [types[c.kind], '引擎 ' + c.engine, childLabel(c), c.version, modes[c.host]].filter(Boolean).map(esc).join(' · ');
const stat = (title, value, note) => `<div><small>${title}</small><strong>${value}</strong><small>${note}</small></div>`;
const timing = wait => wait === null ? '待核对' : wait ? dur(Math.round(wait / 60000)) : '0 分钟';
const tag = t => `<span class="result-tag">${esc(t)}</span>`;
const section = (heading, body) => `<h3>${heading}</h3>${body}`;

function evidence(rows, title) {
  if (!rows.length) return '';
  return `<details class="samples"><summary>${title} · ${rows.length}</summary>${rows.map(r => {
    const thought = r.kind === 'thinking';
    const status = thought && r.outcome === 'done' ? '已记取舍' : outcomes[r.outcome];
    const text = thought ? `${r.rounds ?? '—'} 轮 · ${r.points ?? '—'} 条意见` :
      `${paths[r.source]} · 审查 ${r.reviews} 次 · 返修 ${r.fixes} 次`;
    return `<div class="sample"><div><b>${label(r)}</b>　${status}
      <small>${formatBeijingDateTime(r.start)}　${text}${r.unknownChecks ? ' · 查询未知 ' + r.unknownChecks + ' 次' : ''}</small></div>
      <button data-open="${esc(r.id)}" data-kind="${r.kind}">${thought ? '查看取舍' : '打开原件'} ↗</button></div>`;
  }).join('')}</details>`;
}

function overview(r, track) {
  const a = r.totals;
  const host = track === 'host';
  const stats = host ?
    stat('曾托管的运行', a.hosted, `其中夜班派出 ${a.nightRuns} 次`) +
    stat('夜班运行', a.nights, `${a.uncertainNights} 次待核对`) +
    stat('实际交给托管', a.sent, `${a.changed} 次调整截止时间`) +
    stat('主动接回', a.back, `另有 ${a.expired} 次到期回在场`) :
    stat('工程运行', a.runs, `首发 ${a.first} · 续办 ${a.resumes} · 试跑 ${a.trials}`) +
    stat('核准完成', a.done, `${a.pending} 次进行中或待核对`) +
    stat('审查次数', a.reviews, `实际返修 ${a.fixes} 次`) +
    stat('等主干结果', timing(a.waitMs), `${a.unknownChecks} 次查询结果未知`);
  const most = r.pulls.find(p => p.ids.length > 1);
  const rows = r.rows.filter(x => host ? ['mixed', 'night', 'host'].includes(x.host) : x.kind !== 'thinking');
  const clues = host ?
    `按实际派发统计。只登记但没生效的请求不计。另有 ${a.unknownMode} 次运行的托管模式无法核实。` :
    `按开工日归入，含今天，已计入 ${a.children} 个子运行的步骤。等待查询时长不等于检查耗时。`;
  let extra = '';
  if (!host) {
    if (most?.reviews) {
      const pr = most.url.split('/').at(-1);
      extra += `<div class="result-focus"><b>PR #${esc(pr)} 跨 ${most.ids.length} 次运行，累计审查 ${most.reviews} 次、返修 ${most.fixes} 次</b>
        <small>${esc(most.url.split('/').slice(3, 5).join('/'))} · 按同一改动归集，排查是否反复遗漏同一条验收要求。</small>
        ${evidence(rows.filter(x => most.ids.includes(x.id)), '查看关联运行')}</div>`;
    }
    extra += a.thinking ? `<p>思维评审　从工作台准备 ${a.thinking.count} 次，${a.thinking.decided} 次有匹配回信的取舍。旧协同台账不混入样本。</p>
      ${evidence(r.rows.filter(x => x.kind === 'thinking'), '查看评审')}` : '<p class="warn">思维评审记录不可用，本次未计入。</p>';
  }
  return `<div class="result-stats">${stats}</div><p>${clues}</p>${extra}${evidence(rows, host ? '曾托管的原件' : '全部工程记录')}`;
}

function suggestions(r, track) {
  const cards = r.suggestions.filter(c => c.track === track);
  if (!cards.length) return '<p>本期没有可核对的触发样本。运行中、证据不足、试跑和续办均不进入建议分母。</p>';
  return `<p>只比较同类、同版本、同模式且结果可判定的首发。少于 5 次只列线索。观察只在本机记下基准，不改规则或权限。</p>
    ${cards.map(c => {
      const { n, hits } = c.baseline;
      const active = r.watches.some(w => !w.until && w.card.id === c.id && w.card.key === c.key);
      return `<article>
        <div class="spread"><b>${esc(c.title)}</b>${tag(n < 5 ? '样本较少' : '可验证')}</div>
        <small>${label(c)}　${n} 次中 ${hits} 次${esc(c.measure)}</small>
        <p>${esc(c.try)}</p>
        <div class="spread">${evidence(r.rows.filter(x => c.kind === x.kind && c.examples.includes(x.id)), '查看触发记录')}
        ${active ? '<button data-tab="watch">查看观察</button>' : `<button class="primary" data-start="${c.token}">开始观察</button>`}</div>
      </article>`;
    }).join('')}`;
}

const states = {
  few: '前后任一组不足 5 次，先看个案。', incomplete: '后续有进行中或无法核准的记录，先核对。',
  worse: '核准完成占比下降，建议暂停尝试并回到原做法。', lower: '触发占比下降，只能说明样本有变化。',
  notLower: '触发占比未下降，建议重新核对尝试。', changed: '原有样本或统计规则已变，暂停比较。',
  unavailable: '原记录无法核对，暂停比较。',
};
function observations(r) {
  return section('观察记录', `<p>跨时段保留。比较观察开始前的基准和开始后同类首发。两边各满 5 次再对照占比，不能据此认定因果。撤回只停止跟踪，已做的业务调整需另行恢复。</p>
    ${r.watches.map(w => {
      const { card: c, result: x } = w, b = c.baseline;
      return `<article><div class="spread"><b>${esc(c.title)}</b>${tag(w.until ? '已撤回' : '观察中')}</div>
        <small>${label(c)}　${formatBeijingDateTime(w.asOf ?? w.at)} 开始</small>
        <p>${esc(c.try)}</p><p>${esc(c.measure)}　开始前 ${b.hits}/${b.n} 次${x?.next ? x.next.n ? '　开始后 ' + x.next.hits + '/' + x.next.n + ' 次' : '　尚无可比的新样本' : ''}</p>
        ${x?.next?.n && c.kind !== 'thinking' ? `<p>核准完成　开始前 ${b.done}/${b.n} 次　开始后 ${x.next.done}/${x.next.n} 次</p>` : ''}
        ${w.until ? `<small>${formatBeijingDateTime(w.until)} 撤回</small>` :
          `<p>${states[x.status]}${b.n < 5 && x.status === 'few' ? ' 本次基准已固定，可等同类样本够了再撤回、重新观察。' : ''}${x.excluded ? ' 暂未计入 ' + x.excluded + ' 次。' : ''}</p>
          ${evidence(x.before ?? [], '开始前的样本')}
          <div class="spread">${evidence(x.after ?? [], '开始后的记录')}
          <button data-withdraw="${esc(w.key)}">撤回观察</button></div>`}
      </article>`;
    }).join('') || '<div class="result-empty">还没有观察。先从工作流或托管里挑一条建议。</div>'}`);
}

function history(r) {
  return section('最近 7 次自动复盘', `<p>正式工作台每天首次检查时，保存当时近 7 天的统计和建议。休眠或停用期间不补写历史。手动刷新只重读当前数据。</p>
    ${r.daily.map(s => `<article><b>${formatBeijingDateTime(s.asOf)}</b>
        <p>${s.totals.runs} 次工程运行 · ${s.totals.done} 次核准完成 · ${s.totals.hosted} 次曾托管</p>
        ${s.active.map(a => {
          const w = r.watches.find(w => w.key === a.key);
          return `<p>观察　${esc(w.card.title)} · ${label(w.card)}${a.next?.n ? '　开始后 ' + a.next.hits + '/' + a.next.n + ' 次' : ''}<small>${states[a.status]}</small></p>`;
        }).join('')}
        <details><summary>当时的建议 · ${s.suggestions.length}</summary>
        ${s.suggestions.map(x => `<p>${tabs[x.track]} · ${esc(x.title)}　${x.baseline.hits}/${x.baseline.n} 次${esc(x.measure)}
            <small>${label(x)}　${esc(x.try)}</small></p>`).join('')}</details>
      </article>`).join('') || '<div class="result-empty">还没有自动复盘记录。</div>'}`);
}

export async function openResults(show) {
  if (document.querySelector('#results')) return;
  const dialog = document.createElement('dialog');
  dialog.id = 'results';
  dialog.setAttribute('aria-label', '运行结果');
  dialog.innerHTML = '<link rel="stylesheet" href="/results.css"><div class="result-wrap"></div>';
  const css = dialog.querySelector('link');
  const ready = new Promise((resolve, reject) => {
    css.onload = resolve;
    css.onerror = () => { dialog.remove(); reject(new Error('结果样式未能加载，请重试')); };
  });
  document.body.append(dialog);
  await ready;
  const root = dialog.querySelector('.result-wrap');
  let tab = 'flow', days = 7, data, busy = false;
  function render(message = '') {
    const period = tab === 'flow' || tab === 'host';
    root.innerHTML = `<header><h2>运行结果</h2><div class="result-tabs">${Object.entries(tabs).map(([k, v]) =>
      `<button data-tab="${k}" aria-pressed="${k === tab}">${v}</button>`).join('')}</div>
      <button aria-label="关闭" data-close>${ic(I.x)}</button></header>
      <div role="status">${esc(message || data?.error)}</div>
      <div class="result-body" tabindex="0">${!data ? '' : period ?
        `<div class="spread"><b>${formatBeijingDate(data.from)} 至 ${formatBeijingDate(data.at)}　北京时间</b>
        <div>${[7, 30].map(n => `<button data-days="${n}" aria-pressed="${days === n}">近 ${n} 天</button>`).join('')}</div></div>
        ${overview(data, tab)}${section('可以试试', suggestions(data, tab))}` :
        tab === 'watch' ? observations(data) : history(data)}</div>
      <footer><small>${data ? '当前数据 ' + formatBeijingDateTime(data.at) + '　·　' : ''}${data?.daily[0] ? '上次自动复盘 ' + formatBeijingDateTime(data.daily[0].asOf) : '尚无自动复盘记录'}</small>
        <button data-refresh>刷新</button></footer>`;
  }
  async function refresh(action) {
    if (busy) return;
    busy = true;
    root.setAttribute('aria-busy', 'true');
    try {
      if (action) {
        await api('/api/results', { ...action, revision: data.revision, from: data.from, days });
        tab = 'watch';
      }
      data = await api('/api/results?days=' + days);
      render();
    } catch (e) {
      data = null;
      render(e.message + '。请刷新核对，不要重复操作。');
    } finally { busy = false; root.removeAttribute('aria-busy'); }
  }
  async function showNote(button) {
    const sample = button.closest('.sample');
    const old = sample.nextElementSibling;
    if (old?.classList.contains('result-note')) { old.remove(); button.textContent = '查看取舍'; return; }
    const note = document.createElement('div');
    note.className = 'result-note';
    button.textContent = '收起取舍';
    sample.after(note);
    note.textContent = '正在核对…';
    try {
      const { item, last } = await api('/api/thinking/inspect', { id: button.dataset.open });
      note.textContent = [item.question, last?.recommendation ?? '未找到与当前回信匹配的取舍。',
        ...(last?.decisions ?? []).map(d => d.action + ' · ' + d.argument + ' → ' + d.route)].join('\n');
    } catch (e) { note.textContent = e.message; }
  }
  dialog.addEventListener('close', () => dialog.remove());
  root.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    const x = b.dataset;
    if ('close' in x) return dialog.close();
    if (busy) return;
    if (x.open && x.kind === 'thinking') return showNote(b);
    if (x.open) { dialog.close(); return show(x.open); }
    if (x.tab && data) { tab = x.tab; render(); root.querySelector('[data-tab][aria-pressed=true]').focus(); return; }
    if (x.start) return refresh({ action: 'start', token: x.start });
    if (x.withdraw) return refresh({ action: 'withdraw', key: x.withdraw });
    if (x.days) days = Number(x.days);
    await refresh();
  });
  render('正在核对运行记录…');
  dialog.showModal();
  await refresh();
}
