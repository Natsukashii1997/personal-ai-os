// 设置弹窗的「负责人」页签（#161，定稿 docs/design/workbench-roles/index.html）。流程固定，只选每个环节交给谁。
import { AG, api, esc, ex } from './ui.js';
import { IMPLEMENTERS } from './workflows.js';

const ROWS = [['plan', '拆解', '拆步骤、核对进度'], ['impl', '写代码', '实现和返修'], ['review', '审查', '不审自己写的']];
const LEVEL = { low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高' };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const copy = x => JSON.parse(JSON.stringify(x));

// 换人时先给清单里的第一个模型；档位先给高，这个模型没有高就给它最高的一档
const levelFor = (model, level) => (model.levels.includes(level) ? level : model.levels.includes('high') ? 'high' : model.levels.at(-1));
export const pickOf = (who, model, level) => { const x = levelFor(model, level); return { who, model: model.id, ...(x ? { level: x } : {}) }; };
// 存着的型号不在清单里：照原样认，档位只留它自己那一档
export const offList = (id, v) => ({ id, levels: v.level ? [v.level] : [] });
// 型号和档位两个下拉框，模版页的「换人」也用（#195）
export function chooser(people, id, v) {
  const list = people[v.who].models, model = list.find(m => m.id === v.model);
  // 存着的模型不在清单里也照实显示，不悄悄换成别的
  const models = model ? list : [{ id: v.model, name: v.model }, ...list];
  const levels = [...(v.level ? [] : [['', '默认']]), ...[...new Set([...(model?.levels ?? []), ...(v.level ? [v.level] : [])])].map(x => [x, LEVEL[x] ?? x])];
  const options = (rows, chosen) => rows.map(([value, label]) => `<option value="${esc(value)}"${value === chosen ? ' selected' : ''}>${esc(label)}</option>`).join('');
  return `<div class="role-set"><select data-pick="${id}-model" aria-label="模型">${options(models.map(m => [m.id, m.name]), v.model)}</select>
      ${levels.length > 1 || v.level ? `<select data-pick="${id}-level" aria-label="档位">${options(levels, v.level ?? '')}</select>` : ''}</div>`;
}

export function rolesPanel(root, quota, saved) {
  let data, now;
  const modelsOf = who => data.people[who].models;
  // 首选写代码的不能审自己。solo 是保存了也没法开工，页面不让存
  function hint() {
    // 按型号算：同一家的不同型号可以一个写一个审
    const list = k => [now[k].first, now[k].backup].filter(Boolean), key = x => `${x.who} ${x.model}`;
    const w = list('impl').map(key), r = list('review').map(key);
    const v = now.impl.first, name = `${AG[v.who].n} ${esc(modelsOf(v.who).find(m => m.id === v.model)?.name ?? v.model)}`;
    if (r.every(x => x === w[0])) return { solo: true, text: `${name} 写的代码不能自己审。请给审查换个型号或换一家，或加一个备用。` };
    if (r[0] === w[0]) return { text: `${name} 写的代码不能自己审，平时会直接由备用 ${AG[now.review.backup.who].n} 来审。` };
    if (w.length > 1 && r.every(x => w.includes(x))) return { text: '写代码一旦换了备用，审查选的就都改过代码，没人能审，会停下等你。' };
    return { text: '' };
  }

  function slot(k, s) {
    const v = now[k][s], backup = s === 'backup';
    const who = IMPLEMENTERS.map(w => {
      const why = backup && now[k].first.who === w ? '已经是首选' : v?.who !== w && !modelsOf(w).length ? '读不到它的模型清单' : '';
      return `<button data-role="${k}-${s}-${w}" aria-pressed="${v?.who === w}"${why ? ` disabled title="${why}"` : ''}>${ex(w, 18)}${AG[w].n}</button>`;
    }).join('');
    return `<div><div class="role-tag">${backup ? '备用' : '首选'}</div>
      <div class="role-who">${who}${backup ? `<button data-role="${k}-${s}-" aria-pressed="${!v}">不设</button>` : ''}</div>
      ${v ? chooser(data.people, `${k}-${s}`, v) : '<div class="role-none">首选不行就放下这件，通知你</div>'}</div>`;
  }
  function left(w) {
    const n = quota()?.[w];
    return data.people[w].ready ? `<span>${ex(w, 18)}${typeof n === 'number' ? `剩 ${n}%` : '余量未知'}</span>` : `<span class="off">${ex(w, 18)}连不上</span>`;
  }

  function render(message = '', error = false) {
    const h = hint(), changed = !same(now, data.roles), problem = data.problem && `负责人设置用不了（${data.problem}），派活会停下。`;
    // 设置坏了就一定写原因，不让别的提示盖住（#166）；这时没有「那一份」可用，撤销回到的是默认分工
    const notice = !problem ? message : problem + (message && changed ? '这里没保存的还在，点「保存」用这里选的，点「撤销改动」回到默认分工。' : '下面是默认分工，选好后重新保存。');
    const el = document.createElement('div');
    el.className = 'std-body role-body';
    el.innerHTML = `<section><div class="std-main"><div class="role-head"><div><h3>每个环节交给谁</h3>
      <p>${data.saved || problem ? '两条工作流共用。首选不行就换备用，只换一次。' : '还没设置过，下面是现在的默认分工。保存后按这里选的走。'}</p></div>
      <div class="role-left">${IMPLEMENTERS.map(left).join('')}</div></div>
      ${ROWS.map(([k, name, does]) => `<div class="role-row"><div><h4>${name}</h4><p>${does}</p></div>${slot(k, 'first')}${slot(k, 'backup')}${k === 'review' && h.text ? `<div class="role-hint">${h.text}</div>` : ''}</div>`).join('')}</div>
      <footer><span>下一次派活生效，在跑的任务不变</span>${changed ? '<button data-do="undo">撤销改动</button>' : ''}<button class="primary" data-do="save-roles"${(changed || !data.saved) && !h.solo ? '' : ' disabled'}>保存</button></footer>
      <div class="std-message${error || problem ? ' error' : ''}" role="status">${esc(notice)}</div></section>`;
    const old = root.querySelector('.std-body'), at = document.activeElement?.dataset;
    const focus = old.contains(document.activeElement) && (at.role ? `[data-role="${at.role}"]` : at.pick ? `[data-pick="${at.pick}"]` : '');
    const top = old.querySelector('.std-main')?.scrollTop ?? 0;
    old.replaceWith(el);
    el.querySelector('.std-main').scrollTop = top;
    if (focus) el.querySelector(focus)?.focus({ preventScroll: true });
  }

  // 没保存的改动切走再回来还在，这期间别处存过也要说一声；没有改动就用刚读到的
  function open(next) {
    const draft = data && !same(now, data.roles) && !same(now, next.roles) ? now : null, moved = draft && next.revision !== data.revision;
    data = next;
    now = draft ?? copy(next.roles);
    render(moved ? '别的窗口刚改过，这里没保存的还在。点「保存」用这里选的，点「撤销改动」用那一份。' : '', Boolean(moved));
  }
  async function save() {
    const sent = copy(now);
    try {
      data = await api('/api/roles', { revision: data.revision, roles: sent });
    } catch (err) {
      if (err.code !== 'ROLES_CHANGED') throw err;
      // 别处先存了一份：换成最新的版本号，保留这里的选法，由他决定盖掉还是用那一份
      data = await api('/api/roles');
      return render('别的窗口刚改过，这次没有保存。再点「保存」用这里选的，点「撤销改动」用那一份。', true);
    }
    saved(data.crew);
    // 保存途中又改了的留着，还没存进去
    if (same(now, sent)) now = copy(data.roles);
    render('已保存，下一次派活按这个来。');
  }
  async function act(b) {
    if (b.dataset.do === 'save-roles') return save();
    if (b.dataset.do === 'undo') { now = copy(data.roles); return render(); }
    if (!b.dataset.role) return;
    const [k, s, who] = b.dataset.role.split('-');
    if ((now[k][s]?.who ?? '') === who) return;
    now[k][s] = who ? pickOf(who, modelsOf(who)[0], 'high') : null;
    if (s === 'first' && now[k].backup?.who === who) now[k].backup = null;
    render();
  }
  function change(el) {
    const [k, s, field] = el.dataset.pick.split('-'), v = now[k][s];
    if (field === 'model') now[k][s] = pickOf(v.who, modelsOf(v.who).find(m => m.id === el.value) ?? offList(el.value, v), v.level);
    else if (el.value) v.level = el.value;
    render();
  }
  return { open, act, change };
}
