// 侧栏设置。工作流版本与首页草稿彼此独立，试跑要单独选项目、核对内容和确认。
import { AG, api, esc, ex, fmt, I, ic } from './ui.js';
import { WORKFLOW_BY_ID } from './workflows.js';
import { ENGINE, byCrew, plan } from './standard-plan.js';
import { handoffPanel } from './handoff.js';
import { rolesPanel } from './roles.js';
import { thinkingPanel } from './thinking.js';
import { generateTaskId } from './time.js';

const number = v => v.number ? `第 ${v.number} 版` : '内置版';
const title = v => v.number ? `${number(v)} · ${v.name}` : number(v);
const ready = v => !v.number || Boolean(v.verified);
const badge = (v, current) => v.number === current ? '正在用' : ready(v) ? '可选用' : v.trials.length ? '待核对' : '待试跑';
const button = (action, label, primary = false) => `<button type="button" data-do="${action}" class="${primary ? 'primary' : ''}">${label}</button>`;
const section = (label, text) => `<div class="std-block"><h4>${label}</h4><p>${esc(text)}</p></div>`;
const back = button('back', '返回');

const stepList = (kind, agent, crew) => `<ol>${plan(kind, agent).map(s => ({ ...s, a: byCrew(s.t, s.a, crew) })).map((s, i) => `<li><span>${i + 1}</span><b>${s.t}</b>${ex(s.a, 18)}<span>${AG[s.a].n}</span><span>${s.output}</span></li>`).join('')}</ol>`;
const steps = (...args) => `<p class="std-small">分工示意 · 实际执行和独立审查人选以过程页为准</p>${stepList(...args)}`;

function details(kind, v, current, runId, crew) {
  const chosen = v.key === current.key;
  const changes = [v.implementer !== current.implementer && `首选由 ${AG[current.implementer].n} 换成 ${AG[v.implementer].n}`,
    v.acceptance !== current.acceptance && (v.acceptance ? '验收要求有变化' : '取消附加验收要求')].filter(Boolean);
  const trial = v.trials.at(-1);
  const info = v.verified ? `试跑已核准 · ${fmt(v.verified.at)}` : trial ? `最近一次试跑 · ${fmt(trial.at)}` : '';
  const action = chosen ? '' : ready(v) ? button('select', current.number > v.number ? `回退到${number(v)}` : '选用此版', true)
    : trial ? button('test', '重新试跑') + button('verify', '核对试跑', true) : button('test', '试跑', true);
  const engine = v.engine ?? ENGINE[kind];
  return `<div class="std-main">
    <div class="std-caption">${WORKFLOW_BY_ID[kind].slug} v${engine}${kind === 'task' ? ` · 每步调用 paios-dev v${v.dev ?? ENGINE.dev}` : ''}${v.at ? ` · ${fmt(v.at)} 保存` : ''}</div>
    <h3>${esc(title(v))}</h3><p>${esc(v.note)}</p>
    ${chosen ? '' : section(`与当前${number(current)}相比`, changes.join('，') || '执行方和验收要求相同')}
    ${v.acceptance ? section('每次派单附加的验收要求', v.acceptance) : ''}
    <h4>${kind === 'dev' ? '依次执行 · 碰到要你选的事才停下问你' : '拆解后，每步重复实现、审查、合并和主干检查'}</h4>
    ${steps(kind, v.implementer, crew)}
    <p class="std-small">通过本机 T3 执行。首选做不了时换一次备用，备用也不行就放下并通知你。托管时不等你，超出授权的事项留给你。</p>
    ${info ? `<div class="std-record">${info}${runId ? button('report', v.verified ? '看试跑报告' : '查看试跑') : ''}</div>` : ''}
    </div><footer><span>只影响之后的新任务，已排队和已开工的不变</span>${action}</footer>`;
}

function edit(v) {
  return `<div class="std-main"><div class="std-caption">从${number(v)}复制 · 保留原版本</div><h3>保存新版本</h3>
    <label>版本名称<input name="name" maxlength="32" placeholder="例如，接口兼容性复核"></label>
    <label>验收要求 · 每件任务都会附上，可留空<textarea name="acceptance" maxlength="1500" rows="3" placeholder="只写通用要求，具体项目和任务在开工时填">${esc(v.acceptance)}</textarea></label>
    <label>改动说明<input name="note" maxlength="200" placeholder="这版调整了什么，为什么"></label>
    </div><footer><span>保存不会派单。先试跑，核对通过后再选用。</span>${back}${button('save', '保存新版', true)}</footer>`;
}

function test(v, projects, project, draft) {
  const options = projects.filter(p => p.writeAllowed).map(p => `<option value="${esc(p.path)}" ${p.path === (draft?.project ?? project) ? 'selected' : ''}>${esc(p.name)}</option>`);
  return `<div class="std-main"><div class="std-caption">${esc(title(v))} · 在场</div><h3>选一件小活试跑</h3>
    <p>用一个可验证、允许合并的小改动。先检查，确认后才交给 T3。</p>
    <label>项目<select name="project"><option value="">请选择允许写入的项目</option>${options.join('')}</select></label>
    <label>试跑任务<textarea name="task" rows="4" maxlength="20000" placeholder="填写这一次要做的事">${esc(draft?.task)}</textarea></label>
    ${section('本版验收要求', v.acceptance || '无附加要求')}</div>
    <footer><span>检查不会启动任务或写入队列</span>${back}${button('preview', '检查试跑', true)}</footer>`;
}

function preview(kind, v, checked, crew) {
  return `<div class="std-main"><div class="std-caption">${esc(title(v))} · 在场</div><h3>确认试跑内容</h3>
    <p class="std-warn">确认后会实际修改项目、开 PR，审查和检查通过后按原授权合并。</p>
    ${section('项目', checked.project)}${section('交给执行方的完整任务', checked.task)}
    ${steps(kind, checked.implementer, crew)}</div>
    <footer><span>试跑结束后，回到这里核对报告</span>${button('test', '修改任务')}${button('confirm', '确认试跑', true)}</footer>`;
}

export async function openSettings({ projects, project, works, quota, crew, staffed, changed, show }) {
  if (document.querySelector('#standards')) return;
  const dlg = document.createElement('dialog');
  dlg.id = 'standards';
  dlg.setAttribute('aria-label', '标准工作流');
  dlg.innerHTML = '<link rel="stylesheet" href="/standards.css"><div class="std-wrap"></div>';
  document.body.append(dlg);
  const root = dlg.querySelector('.std-wrap');
  let c, kind = 'dev', index, screen = 'details', busy = false, draft, checked;
  const thinking = thinkingPanel(root);
  const panels = { thinking, handoff: handoffPanel(root, id => { dlg.close(); return show(id); }), roles: rolesPanel(root, quota, staffed) };
  let saved, review, panel;
  const current = () => c[kind].versions[c[kind].selected];
  const version = () => c[kind].versions[index];
  const trialRun = v => v.verified?.runId ?? (v.trials.length && works.find(w => w.standardId === v.trials.at(-1).id)?.id);
  function render(next = 'details', message = '') {
    screen = next;
    const v = version();
    const detail = screen === 'edit' ? edit(v) : screen === 'test' ? test(v, projects, project, draft)
      : screen === 'preview' ? preview(kind, v, checked, crew()) : details(kind, v, current(), trialRun(v), crew());
    root.innerHTML = `<header><h2>标准工作流</h2><div class="std-tabs">${['dev', 'task'].map(k => `<button data-kind="${k}" aria-pressed="${kind === k}">${WORKFLOW_BY_ID[k].name}</button>`).join('')}<button data-do="roles" aria-pressed="false">负责人</button><button data-do="thinking" aria-pressed="false">思维评审</button><button data-do="handoff" aria-pressed="false">日夜接力</button></div><button data-do="close" aria-label="关闭">${ic(I.x)}</button></header>
      <div class="std-body"><aside><div class="std-history"><h4>版本记录</h4>${button('new', '＋ 新版')}</div>
      <div class="std-list">${c[kind].versions.slice().reverse().map(x => `<button data-ver="${x.number}" aria-pressed="${x.number === index}"><span>${number(x)}<small>${badge(x, c[kind].selected)}</small></span><b>${esc(x.number ? x.name : '默认工作流')}</b></button>`).join('')}</div></aside>
      <section>${detail}<div class="std-message" role="status">${esc(message)}</div></section></div>`;
    root.querySelector(`[data-ver="${index}"]`).scrollIntoView({ block: 'nearest' });
    (root.querySelector('input, select') ?? root.querySelector(`[data-ver="${index}"]`)).focus({ preventScroll: true });
  }
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  const value = name => root.querySelector(`[name="${name}"]`).value;
  const post = (action, body) => api(`/api/standards/${action}`, body);
  const navigate = target => { draft = checked = null; index = target; render(); };
  async function act(b) {
    const { kind: tab, ver, do: action } = b.dataset;
    if (action === 'close') { dlg.close(); return; }
    if (Object.hasOwn(panels, action)) {
      if (panel === action) return;
      const rows = action === 'thinking' && review ? null : await api('/api/' + action);
      const body = root.querySelector('.std-body');
      if (!saved) saved = body;
      if (panel === 'thinking') review = body;
      root.querySelectorAll('.std-tabs button').forEach(el => el.setAttribute('aria-pressed', el === b));
      panel = action;
      if (panel === 'thinking' && review) body.replaceWith(review);
      else panels[panel].open(rows);
      return;
    }
    if (saved) {
      if (!tab) return panels[panel].act(b);
      const body = root.querySelector('.std-body');
      if (panel === 'thinking') review = body;
      // 可能刚在「负责人」里换过人，分工重画，别的原样还回去
      const list = saved.querySelector('.std-main ol');
      if (list) list.outerHTML = stepList(kind, (checked ?? version()).implementer, crew());
      body.replaceWith(saved);
      saved = panel = null;
      root.querySelectorAll('.std-tabs button').forEach(el => el.setAttribute('aria-pressed', el === b));
      if (tab === kind) return;
    }
    if (tab) { kind = tab; navigate(c[kind].selected); return; }
    if (ver !== undefined) { navigate(Number(ver)); return; }
    const v = version(), data = { workflow: kind, standard: v.key, revision: c.revision };
    switch (action) {
      case 'back': navigate(index); break;
      case 'new': render('edit'); break;
      case 'test': render('test'); break;
      case 'save':
        c = await post('save', { ...data, name: value('name'), note: value('note'), acceptance: value('acceptance') });
        navigate(c[kind].versions.length - 1);
        break;
      case 'preview':
        draft = { ...data, project: value('project'), task: value('task'), id: generateTaskId() };
        checked = await post('preview', draft);
        render('preview');
        break;
      case 'confirm': {
        const result = await post('trial', { ...draft, confirm: checked.preview });
        dlg.close();
        await show(result.run.runId);
        break;
      }
      case 'verify':
        c = await post('verify', { ...data, id: v.trials.at(-1).id });
        render('details', '试跑核对通过，可以选用此版。');
        break;
      case 'report': dlg.close(); await show(trialRun(v)); break;
      case 'select':
        c = await post('select', data);
        changed();
        render('details', `新任务已切换到${number(v)}。`);
        break;
    }
  }
  root.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b || busy) return;
    busy = true;
    root.setAttribute('aria-busy', 'true');
    try { await act(b); }
    catch (err) {
      const msg = root.querySelector('.std-message');
      msg.classList.add('error');
      msg.textContent = err.message;
    } finally { busy = false; root.removeAttribute('aria-busy'); }
  });
  root.addEventListener('change', e => { if (panel === 'roles') panels.roles.change(e.target); });
  try {
    c = await api('/api/standards');
    index = c[kind].selected;
    dlg.showModal();
    render();
  } catch (err) { dlg.remove(); throw err; }
}
