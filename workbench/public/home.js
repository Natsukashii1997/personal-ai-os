// ① 交代：输入框、任务推荐（来源是真实记录）、选项目、附件
import { $, all, api, byPlace, en, esc, folder, imeKey, keep, mascot, motion, put, sleep, toast } from './ui.js';
import { sameTask } from './standard-plan.js';
import { generateTaskId } from './time.js';

// 待办推荐的完整说明只属于推荐它的那个项目（idea.project）。改版前存下的没记来源，分不清是哪个项目的，丢掉完整说明、只留输入框里的字
const bound = x => (x && typeof x.project === 'string' && x.project && typeof x.task === 'string' ? x : null);
export const draft = { text: keep.get('draft', ''), project: keep.get('project', null), idea: bound(keep.get('idea', null)), id: null, sig: '' };
if (!draft.idea && keep.get('idea', null)) keep.set('idea', null);
let projects = [], src = [], active = -1, gen = 0, current = null, composing = false, carried = false, idx = 0, typed = 0, onSubmit = () => {}, onOpenProj = () => {}, onClosePop = () => {};
let recIdx = -1, markHoverShift = 0, atMatch = null, atKb = 0, attachments = [], dragDepth = 0;

const ta = $('#ta'), ghost = $('#ghost'), gtext = $('#gtext'), comp = $('#composer'), send = $('#send'), compBox = $('#compBox');
const markWord = $('.mark-word'), heroH1 = $('#s1 h1'), attList = $('#attList');
const usable = () => projects.filter(p => p.writeAllowed);
export const projectOf = path => projects.find(p => p.path === path);
const hasText = () => ta.value.length > 0 || composing;
export const stopGhost = () => { gen += 1; ghost.hidden = true; ghost.classList.remove('idle', 'ready'); gtext.textContent = ''; };

function updateMarkFade() {
  if (!markWord) return;
  const p = Math.min(1, ta.value.trim().length / 22);
  const stop = Math.max(0, Math.min(34, 8 - p * 8 + markHoverShift));
  const h = Math.round(62 + p * 89), t = Math.round(200 + p * 38);
  markWord.style.setProperty('--mw-head', `rgb(${h},${h},${h + 4})`);
  markWord.style.setProperty('--mw-stop', `${stop.toFixed(1)}%`);
  markWord.style.setProperty('--mw-tail', `rgb(${t},${t + 1},${Math.min(246, t + 6)})`);
}
function renderAttachments() {
  if (!attList) return;
  // 推荐来的任务改过字：看得见原来的完整说明还带着，也去得掉（#192）
  const i = ideaOn(), own = i && i.task !== i.text && i.text !== ta.value.trim();
  put(attList, (own ? `<span class="att-chip" title="${esc(i.task)}"><span>带着原来的说明</span><button type="button" data-rm-idea aria-label="不带原来的说明">×</button></span>` : '') + attachments.map((a, i) => `<span class="att-chip" title="${esc(a.name)}"><span>${esc(a.name)}</span><button type="button" data-rm-att="${i}" aria-label="移除 ${esc(a.name)}">×</button></span>`).join(''));
}
function syncRecKb() {
  all('#recs .rec').forEach((el, j) => el.classList.toggle('kb', j === recIdx));
}
export function renderProjOptions(filter = '') {
  const q = filter.trim().toLowerCase();
  const rows = usable().sort(byPlace).filter(p => !q || p.id.toLowerCase().includes(q) || p.name.toLowerCase().includes(q));
  $('#projList').innerHTML = rows.length
    ? rows.map((p, i) => `<button class="opt${q && i === 0 ? ' kb' : ''}" role="option" data-path="${esc(p.path)}" aria-selected="${p.path === draft.project}">${folder(p.id, 18)}<span>${esc(en(p.name))}</span><svg class="i ck" viewBox="0 0 16 16"><path d="M3.5 8.5 6.5 11.5 12.5 5"/></svg></button>`).join('')
    : '<div style="padding:10px 12px;font-size:12px;color:#68686d">没有匹配的项目</div>';
  atKb = 0;
}
function checkAtMention() {
  const pos = ta.selectionStart, before = ta.value.slice(0, pos);
  const m = /(^|\s)@([^\s@]*)$/.exec(before);
  if (!m) { if (atMatch) { atMatch = null; onClosePop(); renderProjOptions(''); } return; }
  atMatch = { start: pos - m[2].length - 1, end: pos, q: m[2] };
  renderProjOptions(m[2]);
  if (!$('#projPop').classList.contains('show')) onOpenProj();
}
function pickProjectOption(path) {
  if (path !== draft.project) dropIdea();
  setProject(path);
  renderAttachments();
  if (atMatch) {
    const v = ta.value;
    ta.value = v.slice(0, atMatch.start) + v.slice(atMatch.end);
    ta.setSelectionRange(atMatch.start, atMatch.start);
    atMatch = null;
    update();
  }
  if (ideas) { sortIdeas(); renderChips(); renderRecs(); }
  onClosePop();
  renderProjOptions('');
}

// 从推荐里选的，输入框里只放标题，派给推荐它的那个项目时换成执行方能照着做的完整说明；
// 改过字的，他写的放前面、以它为准，原来的说明跟在后面（#192，以前改一个字原说明就丢了）
export const taskText = () => {
  const i = ideaOn(), text = draft.text.trim();
  if (!i) return text;
  if (i.text === text) return i.task;
  return i.task === i.text ? text : `${text}\n\n这件事是从推荐里选的，上面是改过的说法，以上面为准。原来的完整说明：\n${i.task}`;
};
// 他自己写的字：附件那行的路径是页面加的，不拿来猜他要做什么
export const ownText = () => draft.text.replace(/^附件：\/.*$/gm, '').trim();
// 现在这份草稿算不算推荐来的。只看眼前的字，不把来源删掉：改回来、撤销回来，说明也跟着回来
export function ideaOn() {
  const i = draft.idea;
  return i && i.project === draft.project && sameTask(i.text, ownText()) ? i : null;
}
const carrying = () => { const i = ideaOn(); return !!i && i.task !== i.text; };
// 他手动换了项目：输入框里的字留着，原项目的完整说明（带原项目的编号）作废，切回来也不再带上
const dropIdea = () => { draft.idea = null; keep.set('idea', null); };

// 同一份任务重试用同一个编号，服务端按编号去重：超时重点一次不会派出两件
export function draftId(extra) {
  const sig = JSON.stringify([taskText(), draft.project, extra]);
  if (draft.sig !== sig) { draft.sig = sig; draft.id = generateTaskId(); }
  return draft.id;
}

// 草稿要派去的项目还在名册里、能写，才能派单；派不了时各处说同一句
export const PROJECT_LOST = '原来的项目无法派单，请先核对项目名册';
export const projectReady = () => !!projectOf(draft.project)?.writeAllowed;
const hasDraft = () => !!draft.text.trim();

// 名册刷新后原来的项目不见了或不能写：有草稿就不替他改投别的项目，按钮上照旧写原来那个，派单时拦住，等他在弹层里重选；
// 没有草稿（头一次进来、刚发完）才换成第一个能写的。
// 草稿绑的是哪个项目就存哪个：拿旧工程当底稿时它的项目已经派不了，也要存下来，不然刷新后会读回之前选的别的项目
// 任务里提到了名册里的另一个项目、又没提现在选的这个：多半是项目选错了（#194）。推荐来的任务项目是跟着来的，不查。
// 被别的项目的叫法包含的短名（「工作台」）分不清是谁，不算；路径和文件名里的也不算
const callsOf = p => [...new Set([p.name, p.id, en(p.name), p.name.replace(en(p.name), ''), ...(p.aliases ?? [])].map(x => x.trim().toLowerCase()))].filter(x => x.length >= (/[一-鿿]/.test(x) ? 2 : 4));
export function otherProject() {
  const now = projectOf(draft.project), text = ownText().toLowerCase();
  if (!now || ideaOn()) return null;
  const at = p => {
    const others = projects.filter(x => x !== p).flatMap(callsOf);
    const spots = callsOf(p).filter(n => !others.some(o => o.includes(n))).map(n => text.search(new RegExp(`(?<![a-z0-9_/.-])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9_/.-])`))).filter(i => i >= 0);
    return spots.length ? Math.min(...spots) : -1;
  };
  if (at(now) >= 0) return null;
  return usable().filter(p => p !== now).map(p => [at(p), p]).filter(([i]) => i >= 0).sort((a, b) => a[0] - b[0])[0]?.[1] ?? null;
}
export function syncS2Project() {
  const s2p = $('#s2Proj');
  if (!s2p) return;
  const own = projectOf(draft.project);
  if (!own && !draft.project) { s2p.innerHTML = ''; return; }
  const id = own?.id ?? draft.project.split('/').pop();
  const name = en(own?.name ?? draft.project.split('/').pop());
  s2p.innerHTML = `${folder(id, 14)}<span>${esc(name)}</span>`;
  const other = otherProject(), swap = $('#s2Swap');
  swap.hidden = !other;
  swap.textContent = other ? `任务里提到「${other.name}」，换过去` : '';
}
export function setProject(path) {
  const own = projectOf(path);
  if (path && !own?.writeAllowed && hasDraft()) {
    draft.project = path;
    keep.set('project', path);
    $('#projIcon').innerHTML = folder(own?.id ?? path.split('/').pop(), 16);
    $('#projName').textContent = en(own?.name ?? path.split('/').pop());
    all('#projList .opt').forEach(o => o.setAttribute('aria-selected', 'false'));
    syncS2Project();
    return;
  }
  const p = own?.writeAllowed ? own : usable()[0];
  if (!p) return;
  draft.project = p.path;
  keep.set('project', p.path);
  $('#projIcon').innerHTML = folder(p.id, 16);
  $('#projName').textContent = en(p.name);
  all('#projList .opt').forEach(o => o.setAttribute('aria-selected', o.dataset.path === p.path));
  syncS2Project();
}

export function setProjects(list) {
  const same = JSON.stringify(list) === JSON.stringify(projects);
  projects = list;
  if (same) return;
  renderProjOptions('');
  setProject(draft.project);
}

function renderRecs() {
  const r = $('#recs');
  recIdx = -1;
  if (active < 0) { r.classList.remove('show'); return; }
  const s = src[active];
  if (!s) return;
  r.innerHTML = s.items.length
    ? s.items.map((x, j) => `<button class="rec" role="listitem" data-j="${j}"><span class="t">${esc(x.t)}</span><span class="m">${folder(projectOf(x.project).id, 14)}${esc(en(projectOf(x.project).name))}${x.ref ? `<span class="muted">· ${esc(x.ref)}</span>` : ''}</span><span class="go"><svg class="i" style="width:14px;height:14px" viewBox="0 0 16 16"><path d="M3 8h10M9.5 4.5 13 8l-3.5 3.5"/></svg></span></button>`).join('')
    : `<button class="rec" role="listitem" disabled><span class="t">${esc(s.empty)}</span></button>`;
  r.classList.add('show');
}

let ideas = null;
function sortIdeas() {
  // 当前选中的项目排前面，每种只放三条；他点过「留待下次」的全放出来，说好了一直留着
  const top = xs => xs.filter(x => projectOf(x.project)).sort((a, b) => Number(b.project === draft.project) - Number(a.project === draft.project)).filter((x, i, all) => x.kept || i - all.slice(0, i).filter(y => y.kept).length < 3 - all.filter(y => y.kept).length);
  src = [
    { name: 'TODO', items: top(ideas.todo), empty: ideas.errors.todo ?? '没有标成「可以交给 AI」的待办' },
    { name: 'NEXT', items: top(ideas.next), empty: ideas.errors.next ?? '各项目没有写下一步' },
    { name: 'TRIGGER', items: top(ideas.park), empty: ideas.errors.park ?? '最近的报告里没有放一边的事' },
  ];
}
const renderChips = () => {
  $('#chips').innerHTML = ['TODO', 'NEXT', 'TRIGGER'].map((name, i) => {
    const n = src[i]?.items?.length;
    return `<button type="button" class="chip" data-k="${i}" aria-pressed="${i === active}">${name}${n !== undefined ? `<span class="cn num">${n}</span>` : ''}</button>`;
  }).join('');
};
export async function loadIdeas() {
  const failed = '没读到推荐，不影响直接写任务';
  ideas = await api('/api/ideas').catch(() => ({ todo: [], next: [], park: [], errors: { todo: failed, next: failed, park: failed } }));
  sortIdeas();
  renderChips();
  renderRecs();
  if (!hasText() && document.activeElement !== ta) run();
}

// 待办要写成执行方能照着做的说明
const taskOf = x => (x.url ? `完成待办 ${x.ref}「${x.full ?? x.t}」：先用 gh issue view 读全文和评论，按里面的范围和验收标准做。PR 正文第一行写 Closes ${x.ref}。` : x.task ?? x.full ?? x.t);

function pool() {
  if (active >= 0) return src[active]?.items ?? [];
  const out = [];
  for (let j = 0; j < 3; j += 1) for (const k of [1, 0, 2]) if (src[k]?.items[j]) out.push(src[k].items[j]);
  // 当前选中的项目排前面
  return out.sort((a, b) => Number(b.project === draft.project) - Number(a.project === draft.project));
}

// 打字建议：自己打出一条、停一会、吞回去，换下一条。页面不在首页时停下
export async function run() {
  if (hasText() || $('#s1').classList.contains('done')) { stopGhost(); return; }
  const g = ++gen, dead = () => g !== gen || hasText();
  ghost.hidden = false;
  ghost.classList.remove('idle', 'ready');
  gtext.textContent = '';
  while (!dead()) {
    const list = pool();
    if (!list.length) return;
    current = list[idx % list.length];
    idx += 1;
    const t = current.t;
    if (motion.off) { gtext.textContent = t; ghost.classList.add('ready'); await sleep(3600); continue; }
    ghost.classList.remove('ready');
    for (let i = 1; i <= t.length && !dead(); i += 1) {
      gtext.textContent = t.slice(0, i);
      if (i % 3 === 0) mascot.event('gaze', { x: -0.7 + 1.4 * i / t.length });
      await sleep(46 + Math.random() * 38);
    }
    if (!dead()) { ghost.classList.add('ready'); await sleep(2200); }
    ghost.classList.remove('ready');
    for (let i = t.length; i >= 0 && !dead(); i -= 1) { gtext.textContent = t.slice(0, i); await sleep(14); }
    if (!dead()) await sleep(active < 0 ? 550 : 220);
  }
  if (hasText()) stopGhost();
}
const showIdle = () => { if (current) { gtext.textContent = current.t; ghost.classList.add('idle'); ghost.hidden = false; } };

export function update() {
  send.classList.toggle('ready', !!ta.value.trim());
  ta.style.height = 'auto';
  ta.style.height = `${Math.max(48, ta.scrollHeight)}px`;
  draft.text = ta.value;
  keep.set('draft', ta.value);
  // 说明从带着变成不带，要说一声；输入法组字途中和清空的时候先不判，等他打完
  if (!composing && draft.text.trim()) {
    const on = carrying();
    if (carried && draft.idea && !on) toast('看着是另一件事，原来的说明不带了');
    carried = on;
    // 换的人只管那一件（#195）：整段改成另一件事就不带了
    if (draft.picks && !sameTask(draft.pickedFor, ownText())) { draft.picks = draft.crew = null; toast('看着是另一件事，换的人不带了'); }
  }
  renderAttachments();
  updateMarkFade();
}
export function fill(text, project, { focus = true, task = null, src = null, picks = null, crew = null } = {}) {
  stopGhost();
  // 换的人只管那一件：换成另一件就不带了
  Object.assign(draft, { picks, crew, pickedFor: text });
  ta.value = text;
  typed = text.length;
  draft.idea = task && project && (task !== text || src) ? { text: text.trim(), task, project, ...(src && { src }) } : null;
  keep.set('idea', draft.idea);
  carried = false;
  if (focus) { ta.focus(); ta.setSelectionRange(text.length, text.length); }
  update();
  // 草稿先落下再定项目：拿旧工程当底稿时，它的项目已经派不了，也照旧留着、开始时拦住
  if (project) setProject(project);
  carried = carrying();
}
// 草稿清掉以后原项目还是派不了的，和刷新页面一样换成第一个能写的
export const clearDraft = () => { draft.sig = ''; draft.id = null; draft.picks = draft.crew = null; ta.value = ''; typed = 0; draft.idea = null; keep.set('idea', null); attachments = []; renderAttachments(); update(); if (!projectReady()) setProject(draft.project); };
export const focusDraft = () => ta.focus();

export function nudge() {
  compBox.classList.remove('err-shake');
  void compBox.offsetWidth;
  compBox.classList.add('err-shake');
  mascot.event('empty');
  ta.focus();
}
function submit() {
  if (!ta.value.trim()) { nudge(); return; }
  stopGhost();
  comp.classList.add('think');
  mascot.event('submit');
  const sr = send.getBoundingClientRect();
  window.__bgRipple?.(sr.left + sr.width / 2, sr.top + sr.height / 2);
  setTimeout(() => { comp.classList.remove('think'); onSubmit(); }, motion.off ? 0 : 620);
}

async function attachFile(file) {
  if (!file) return;
  try {
    const saved = await api(`/api/files?name=${encodeURIComponent(file.name)}`, file, { raw: true });
    stopGhost();
    ta.value = `${ta.value.trimEnd()}${ta.value.trim() ? '\n' : ''}附件：${saved.path}`;
    typed = ta.value.length;
    ta.focus();
    ta.setSelectionRange(typed, typed);
    update();
    if (attachments.length < 3 && !attachments.some(a => a.path === saved.path)) {
      attachments.push({ name: saved.name, path: saved.path });
      renderAttachments();
    }
    toast(`已加上「${saved.name}」`);
  } catch (err) { toast(err.message, 4000); }
}

export function initHome({ submitted, openProj, closePop }) {
  onSubmit = submitted;
  if (openProj) onOpenProj = openProj;
  if (closePop) onClosePop = closePop;
  ta.value = draft.text;
  typed = ta.value.length;
  update();
  renderChips();
  heroH1?.addEventListener('pointermove', e => {
    if (motion.off) return;
    const r = heroH1.getBoundingClientRect();
    markHoverShift = ((e.clientX - r.left) / Math.max(1, r.width) - 0.5) * 28;
    updateMarkFade();
  }, { passive: true });
  heroH1?.addEventListener('pointerleave', () => { markHoverShift = 0; updateMarkFade(); });
  attList?.addEventListener('click', e => {
    if (e.target.closest('[data-rm-idea]')) { dropIdea(); renderAttachments(); ta.focus(); return; }
    const b = e.target.closest('[data-rm-att]');
    if (!b) return;
    const [removed] = attachments.splice(Number(b.dataset.rmAtt), 1);
    renderAttachments();
    if (removed?.path) {
      const line = `附件：${removed.path}`;
      const next = ta.value.split('\n').filter(l => l.trim() !== line).join('\n');
      if (next !== ta.value) { ta.value = next; update(); }
    }
  });
  const onS1Active = () => !$('#s1').classList.contains('done');
  addEventListener('dragenter', e => { if (!onS1Active() || !e.dataTransfer?.types?.includes('Files')) return; e.preventDefault(); dragDepth += 1; comp.classList.add('drag-over'); });
  addEventListener('dragover', e => { if (!onS1Active() || !e.dataTransfer?.types?.includes('Files')) return; e.preventDefault(); });
  addEventListener('dragleave', () => { if (!dragDepth) return; dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) comp.classList.remove('drag-over'); });
  addEventListener('drop', async e => {
    if (!onS1Active()) return;
    const fs = [...(e.dataTransfer?.files || [])];
    dragDepth = 0;
    comp.classList.remove('drag-over');
    if (fs.length) { e.preventDefault(); for (const f of fs.slice(0, 3)) await attachFile(f); ta.focus(); }
  });
  $('#chips').addEventListener('click', e => {
    const c = e.target.closest('.chip');
    if (!c) return;
    const k = Number(c.dataset.k);
    active = active === k ? -1 : k;
    all('.chip').forEach(x => x.setAttribute('aria-pressed', Number(x.dataset.k) === active));
    renderRecs();
    if (!hasText() && document.activeElement !== ta) run(); else if (hasText()) stopGhost();
  });
  $('#recs').addEventListener('click', e => {
    const b = e.target.closest('.rec[data-j]');
    if (!b) return;
    const x = src[active].items[Number(b.dataset.j)];
    fill(x.full ?? x.t, x.project, { task: taskOf(x), src: x.src });
    mascot.event('pick');
  });
  ta.addEventListener('compositionstart', () => { composing = true; stopGhost(); });
  ta.addEventListener('compositionend', () => { composing = false; if (hasText()) stopGhost(); update(); checkAtMention(); });
  ta.addEventListener('focus', () => { comp.classList.add('focus'); mascot.event('focus'); if (hasText()) { stopGhost(); return; } gen += 1; showIdle(); });
  ta.addEventListener('blur', () => {
    comp.classList.remove('focus');
    if (hasText()) { stopGhost(); return; }
    setTimeout(() => { if (document.activeElement !== ta && !hasText()) run(); }, 320);
  });
  ta.addEventListener('input', () => {
    if (hasText()) stopGhost(); else if (document.activeElement === ta) showIdle();
    update();
    checkAtMention();
    const n = ta.value.length, col = ta.value.slice(0, ta.selectionStart).split('\n').at(-1).length;
    if (n) mascot.event('type', { big: n - typed > 80, gx: col < 38 ? -1 : 0 }); else if (typed > 1) mascot.event('clear');
    typed = n;
  });
  ta.addEventListener('keydown', e => {
    if (imeKey(e)) return;
    if (atMatch && $('#projPop').classList.contains('show')) {
      const opts = all('#projList .opt');
      if (opts.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        atKb = (atKb + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length;
        opts.forEach((o, i) => o.classList.toggle('kb', i === atKb));
        return;
      }
      if (opts.length && (e.key === 'Enter' || e.key === 'Tab')) {
        e.preventDefault();
        pickProjectOption(opts[atKb].dataset.path);
        return;
      }
      if (e.key === 'Escape') { atMatch = null; onClosePop(); renderProjOptions(''); return; }
    }
    if (active >= 0 && $('#recs').classList.contains('show')) {
      const rows = all('#recs .rec[data-j]');
      if (rows.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && !ta.value.includes('\n')) {
        e.preventDefault();
        recIdx = recIdx < 0 ? (e.key === 'ArrowDown' ? 0 : rows.length - 1) : (recIdx + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
        syncRecKb();
        return;
      }
      if (recIdx >= 0 && rows[recIdx] && e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        rows[recIdx].click();
        return;
      }
    }
    if (e.key === 'ArrowRight' && !hasText() && current) { e.preventDefault(); fill(current.full ?? current.t, current.project, { task: taskOf(current), src: current.src }); return; }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
  });
  send.addEventListener('click', submit);
  $('#projList').addEventListener('click', e => {
    const o = e.target.closest('.opt');
    if (!o) return;
    pickProjectOption(o.dataset.path);
  });
  // 附件存到本机，路径写进任务说明
  $('#addBtn').addEventListener('click', () => $('#filePick').click());
  $('#filePick').addEventListener('change', async e => {
    const file = e.target.files[0];
    e.target.value = '';
    await attachFile(file);
  });
}
