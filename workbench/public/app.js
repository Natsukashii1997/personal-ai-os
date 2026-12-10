// 工作台页面的总调度：四步切换、地址、侧栏、待处理、账户和托管弹层、定时刷新。每一步自己怎么画在 home / setup / process / report 里
import { $, AG, I, ago, all, api, dateTag, en, esc, ex, folder, ic, keep, motion, put, seatBot, sleep, toast, when } from './ui.js';
import { clearDraft, draft, fill, focusDraft, initHome, loadIdeas, nudge, projectOf, run, setProjects, stopGhost, update } from './home.js';
import { enterSetup, hostWindow, initSetup, setImplementer, setMode, setup, syncSetup } from './setup.js';
import { autoTo, enterProcess, glide, initProcess, leaveProcess, showWork } from './process.js';
import { initReport, showReport } from './report.js';
import { IMPLEMENTERS, UNSURE } from './workflows.js';
import { isoToBeijingDatetimeLocal } from './time.js';
import { queueView } from './queue.js';

// view：正在看哪一件。id 为空是还没发出去的新活；queue-<编号> 是排在今晚队列里的
const view = { step: 1, id: null, work: null };
let S = null, pre = { runId: null, message: '' }, seq = 0, timer = 0;
const queueId = () => (view.id?.startsWith('queue-') ? view.id.slice(6) : null);

/* ───── 换页 ───── */

const SECTIONS = { 1: '#s1', 2: '#s2', 3: '#s3', 4: '#s4' };
// 干净的单阶段切换：上一步淡出再展开新的，不保留折叠摘要
async function show(step) {
  const from = $(SECTIONS[view.step]), to = $(SECTIONS[step]), k = ++seq;
  if (from !== to && !motion.off) {
    const live = from.querySelector('.live3, #s4live, .s2b, .col');
    if (live) {
      live.style.transition = 'opacity .18s ease,transform .18s ease';
      live.style.opacity = '0';
      live.style.transform = 'translateY(-8px)';
      await sleep(180);
      live.style.transition = live.style.opacity = live.style.transform = '';
      if (k !== seq) return false;
    }
  }
  if (view.step === 3 && step !== 3) leaveProcess();
  if (step !== 1) stopGhost();
  view.step = step;
  for (const [n, s] of Object.entries(SECTIONS)) {
    $(s).classList.toggle('done', Number(n) < step);
    if (n !== '1') $(s).classList.toggle('show', Number(n) === step);
  }
  $('#stepRail').style.setProperty('--i', step - 1);
  all('#stepRail button').forEach((b, i) => { b.className = i < step - 1 ? 'done' : i === step - 1 ? 'on' : ''; });
  $('#navNew').toggleAttribute('aria-current', !view.id);
  if (!view.id) $('#navNew').setAttribute('aria-current', 'page');
  seatBot(step);
  autoTo(0);
  renderSide();
  return true;
}

const hash = () => (view.id ? `#/${view.id}${view.step === 4 ? '/report' : ''}` : view.step === 2 ? '#/setup' : '#/');
const remember = () => { if (location.hash !== hash()) history.pushState(null, '', hash()); };

async function toHome() { if (await show(1)) { remember(); update(); run(); } }
async function toSetup(opts) { enterSetup(opts); if (await show(2)) remember(); }
async function openWork(id, step) {
  view.id = id;
  view.work = null;
  $('#s3live').innerHTML = '<p class="load">正在读这件工程的记录…</p>';
  if (queueId()) { if (await show(3)) { remember(); renderQueue(); } return; }
  try {
    const { work } = await api(`/api/works/${id}`);
    if (view.id !== id) return;
    view.work = work;
    const to = step ?? (work.report ? 4 : 3);
    if (to === 4 && work.report) { $('#s4live').innerHTML = ''; if (await show(4)) showReport(work, { enter: true }); } else { $('#s3live').innerHTML = ''; showWork(work); if (await show(3)) enterProcess(); }
    remember();
    poll();
  } catch (err) {
    if (view.id !== id) return;
    if (await show(3)) $('#s3live').innerHTML = `<p class="load">${esc(err.message)}</p>`;
  }
}
const toReport = async () => { if (!view.work?.report) { toast('收工以后才有报告'); return; } $('#s4live').innerHTML = ''; if (await show(4)) { showReport(view.work, { enter: true }); remember(); } };
const toProcess = async () => { if (!view.id) { toast('还没开始，先在「设置」里点开始'); return; } if (queueId()) { if (await show(3)) renderQueue(); return; } showWork(view.work); if (await show(3)) { enterProcess(); remember(); } };

// 顶上四步：看着一件已有的工程点「交代」「设置」，是拿它当底稿再做一件，不会动原来那件
function pickStep(n) {
  if (n === view.step) return;
  if (n === 3) { toProcess(); return; }
  if (n === 4) { toReport(); return; }
  if (view.id) {
    const it = view.work ?? S.queue.find(q => q.id === queueId());
    if (it?.task) fill(it.task, it.project, { focus: false });
    view.id = null;
    view.work = null;
    if (n === 2) { toSetup({ wf: it?.workflow, who: it?.implementer, again: true }); return; }
  } else if (n === 2) {
    if (!draft.text.trim()) { nudge(); return; }
    toSetup();
    return;
  }
  toHome();
}

function fromHash() {
  const [, id, sub] = location.hash.split('/');
  if (id === 'setup' && draft.text.trim()) { view.id = null; toSetup(); } else if (id && id !== 'setup') openWork(id, sub === 'report' ? 4 : undefined); else { view.id = null; view.work = null; toHome(); }
}

/* ───── 侧栏 ───── */

const END = { done: '做完', review: '审完没合', unknown: '没确认', parked: '放一边', owner: '等你定', time: '到点收工', stop: '被停下', fail: '出错' };
const openProj = new Set(keep.get('folders', []));
const steps = w => (w.totalSteps ? `${Math.min(w.doneSteps + 1, w.totalSteps)}/${w.totalSteps}` : '进行中');
const tipOf = w => [en(projectOf(w.project)?.name), w.wfName, w.mode === 'host' ? '托管' : '在场', when(w.startedAt)].filter(Boolean).join(' · ');
function runRow({ id, title, st, dot, tip }) {
  const cur = view.id === id;
  return `<button class="si" data-work="${esc(id)}" ${cur ? 'aria-current="page"' : ''} title="${esc(tip)}"><span class="sd"><i class="${dot}"></i></span><span class="t">${esc(title)}</span><span class="st ${dot ? '' : 'run'}">${esc(st)}</span></button>`;
}
function renderSide() {
  if (!S) return;
  const host = hostWindow();
  const live = S.works.filter(w => ['run', 'wait'].includes(w.outcome)).map(w => runRow({ id: w.id, title: w.title, st: w.outcome === 'wait' ? '等你定' : steps(w), dot: w.outcome === 'wait' ? 'w' : '', tip: tipOf(w) }));
  const queued = S.queue.map((q, i) => runRow({ id: `queue-${q.id}`, title: q.task.split('\n')[0], st: host.armed ? `第 ${i + 1} 件` : '没开托管', dot: 'idle', tip: `${en(projectOf(q.project)?.name)} · 排在今晚` }));
  put($('#runSide'), [...live, ...queued].join('') || '<div class="si empty">没有在跑的</div>');
  put($('#projSide'), S.projects.filter(p => p.writeAllowed || S.works.some(w => w.project === p.path)).map(p => {
    const own = S.works.filter(w => w.project === p.path && END[w.outcome]), on = openProj.has(p.id);
    return `<button class="si" data-p="${esc(p.id)}" aria-expanded="${on}"><span class="sd">${folder(p.id, 17)}</span><span class="t">${esc(en(p.name))}</span><svg class="i pchev" viewBox="0 0 16 16"><path d="M6 4.5 9.5 8 6 11.5"/></svg></button>`
      + (on ? own.map(w => `<button class="si sub" data-work="${w.id}" ${view.id === w.id ? 'aria-current="page"' : ''} title="${esc(`${w.title}\n${tipOf(w)}`)}"><span class="t">${dateTag(w.startedAt)} ${esc(w.title)}</span><span class="st">${w.sign === 'pass' ? '已签收' : END[w.outcome]}</span></button>`).join('') || '<div class="si empty">暂无工程</div>' : '');
  }).join(''));
}

/* ───── 待处理 ───── */

function renderWait() {
  const L = S?.waits ?? [], c = $('#waitCount');
  $('#waitAllRec').hidden = L.filter(quick).length < 2;
  put($('#waitList'), L.length ? L.map((w, i) => `<div class="wait"><p>${esc(w.q)}</p><div class="sub">${esc(w.from)}${w.rec ? ` · 推荐：${esc(w.rec)}` : ''} · 等了 ${ago(w.at)}</div><div class="act">${quick(w) ? `<button class="b2" data-w="${i}">按推荐</button>` : ''}<button class="b2" data-wgo="${i}">去看看</button></div></div>`).join('')
    : `<div class="wait"><p>没有要你定的事</p><div class="sub">有新事项时会发飞书通知</div></div>`);
  if (c.textContent !== String(L.length) && L.length) { c.classList.remove('bump'); void c.offsetWidth; c.classList.add('bump'); }
  c.textContent = L.length;
  c.style.display = L.length ? '' : 'none';
}
// 能一键按推荐回的：工作流的提问，第一个选项就是推荐
const quick = w => w.kind === 'ask' && w.choices.length > 0;
async function byRec(list) {
  let got = true;
  for (const w of list) {
    try { got = (await api('/api/questions/answer', { runId: w.runId, wait: w.wait, choice: w.choices[0].value })).verified && got; } catch (err) { toast(err.message, 4000); await refresh(); return; }
  }
  if (!got) toast(UNSURE, 5000); else toast(list.length > 1 ? `${list.length} 件都按推荐回了` : '已按推荐回复');
  await refresh();
}

/* ───── 弹层 ───── */

const pops = [['#projPop', '#projBtn'], ['#waitPop', '#waitBtn'], ['#statusPop', '#acctBtn'], ['#hostPop', '#footHint'], ['#whoPop', null]];
function closeAll() {
  pops.forEach(([p, b]) => { $(p).classList.remove('show'); if (b) $(b).setAttribute('aria-expanded', 'false'); });
  $('#side').classList.remove('open');
  sure = false;
}
function openPop(id, btn, align = 'left', dir = 'down') {
  const pop = $(id), was = pop.classList.contains('show');
  closeAll();
  if (was) return;
  if (id === '#statusPop') $('#side').classList.add('open');
  const r = btn.getBoundingClientRect(), z = parseFloat(document.documentElement.style.zoom) || 1;
  pop.classList.add('show');
  btn.setAttribute('aria-expanded', 'true');
  pop.dataset.up = dir === 'up' ? Math.round(innerHeight / z - r.top / z + 8) : '';
  pop.style.left = `${Math.round(Math.max(12, align === 'right' ? r.right / z - pop.offsetWidth : r.left / z))}px`;
  pop.style.top = dir === 'up' ? 'auto' : `${Math.round(r.bottom / z + 8)}px`;
  pop.style.bottom = dir === 'up' ? `${pop.dataset.up}px` : 'auto';
  // 放不下就在弹层里滚，不伸出屏幕
  pop.style.maxHeight = `${Math.round((dir === 'up' ? r.top : innerHeight - r.bottom) / z - 28)}px`;
}

let sure = false, hostMsg = '';
function renderStatus() {
  if (!S) return;
  const h = S.hosting, n = S.works.filter(w => ['run', 'wait'].includes(w.outcome)).length;
  const hostText = h.nightActive ? `在跑，到${when(h.until)}` : h.willStart ? (h.from ? `${when(h.from)} 开工` : '马上开工') : h.on ? '开着，但这一班不会再开' : '未开';
  const quota = a => (S.quota[a] ? `额度用完，${when(S.quota[a])} 恢复` : '可用');
  put($('#statusPop'), `
  <div class="pop-head"><h3 class="pop-h">当前登录</h3><span style="font-size:12px;color:var(--ink-2);font-weight:500">常浩 · 本机 CLI 订阅</span></div>
  <div class="hr"></div>
  <div class="pop-head"><h3 class="pop-h">运行状态</h3></div>
  <div class="stat"><span class="k">T3 Code</span><span style="display:inline-flex;align-items:center;gap:7px"><span class="sys-dot${S.t3.online ? '' : ' off'}" style="width:6px;height:6px;box-shadow:none"></span>${S.t3.online ? '在线' : '没在运行'}</span><span class="k">进行中</span><span class="num">${n} 个</span><span class="k">托管</span><button type="button" data-host>${esc(hostText)}</button></div>
  ${S.t3.online ? '' : '<p class="pop-note err">打开 T3 Code 才能派活和开托管；以往的过程和报告照样能看。</p>'}
  ${Object.values(S.errors).map(m => `<p class="pop-note err">${esc(m)}</p>`).join('')}
  <div class="hr"></div>
  <div class="pop-head"><h3 class="pop-h">执行方</h3></div>
  <div class="stat">${IMPLEMENTERS.map(a => `<span class="k" style="display:inline-flex;align-items:center;gap:8px">${ex(a, 16)}${AG[a].n}</span><span class="num">${quota(a)}</span>`).join('')}</div>
  <div class="hr"></div>
  ${sure ? `<p class="pop-note">会关掉托管，停下正在跑的 ${n} 件。已经提交的分支和 PR 都留着。</p>` : ''}
  <div class="pop-act"><button type="button" class="b2 stop${sure ? ' sure' : ''}" data-stop>${sure ? '确定全部停止' : '全部停止'}</button>${sure ? '<button type="button" class="b2" data-nostop>先不停</button>' : ''}</div>`);
  $('#acctBtn .avatar').classList.toggle('off', !S.t3.online);
  $('#acctBtn .avatar').title = S.t3.online ? '' : 'T3 Code 没在运行';
}

// 今晚托管：时段、排队的顺序、关掉。夜班跑起来以后时段和顺序都改不了，只能关
function renderHost() {
  if (!S || $('#hostPop').contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
  const w = hostWindow(), act = S.hosting.nightActive, q = S.queue;
  const note = hostMsg || (act ? `正在跑，到${when(w.until)} 收工。这一班的时间和顺序改不了，还能接着往后排。` : S.hosting.problem);
  put($('#hostPop'), `<div class="pop-head"><h3 class="pop-h">今晚托管</h3><span style="font-size:12px;color:var(--ink-3)">${act ? '在跑' : w.armed ? '已开' : '没开'}</span></div>
  ${act ? '' : `<label class="fld">从<input type="datetime-local" id="hostFrom" value="${w.from ? isoToBeijingDatetimeLocal(w.from) : ''}" aria-label="几点开始，空着就是现在"></label><label class="fld">到<input type="datetime-local" id="hostUntil" value="${isoToBeijingDatetimeLocal(w.until)}" aria-label="几点收工"></label>`}
  <div class="hr"></div>
  <div class="pop-head"><h3 class="pop-h">按这个顺序做</h3><span class="num" style="font-size:12px;color:var(--ink-3)">${q.length} 件</span></div>
  ${q.length ? `<ol class="ql">${q.map((it, i) => `<li><span class="num">${i + 1}</span><span class="t" title="${esc(it.task)}">${esc(it.task.split('\n')[0])}</span><button type="button" data-mv="up" data-id="${esc(it.id)}" aria-label="往前排"${i && !act ? '' : ' disabled'}>${ic(I.up)}</button><button type="button" data-mv="down" data-id="${esc(it.id)}" aria-label="往后排"${i < q.length - 1 && !act ? '' : ' disabled'}>${ic(I.down)}</button><button type="button" data-rm="${esc(it.id)}" aria-label="移出今晚">${ic(I.x)}</button></li>`).join('')}</ol>` : '<p class="pop-note">还没有排活。排进来的会按顺序一件一件做，做完就收工。</p>'}
  ${note ? `<p class="pop-note${hostMsg || S.hosting.problem ? ' err' : ''}">${esc(note)}</p>` : ''}
  <div class="pop-act">${act ? '' : `<button type="button" class="b2" data-open-host${q.length ? '' : ' disabled'}>${w.armed ? '按新时段开' : '开托管'}</button>`}${S.hosting.on ? '<button type="button" class="b2" data-close-host>关掉托管</button>' : ''}</div>`);
}
async function hostDo(fn, ok) {
  hostMsg = '';
  try { await fn(); if (ok) toast(ok); } catch (err) { hostMsg = err.message; }
  await refresh();
}

/* ───── 排在今晚的一件（还没开工） ───── */

function renderQueue(extra = '') {
  if (view.step !== 3 || !queueId() || !S) return;
  const item = S.queue.find(q => q.id === queueId()), own = document.activeElement?.closest?.('#s3 .qcard input');
  if (own) return;
  // 开工以后它就从队列变成一件在跑的工程：自动接过去
  if (!item) {
    const w = S.works.find(x => x.queueId === queueId());
    if (w) openWork(w.id); else $('#s3live').innerHTML = '<p class="load">这一件已经不在今晚的队列里了</p>';
    return;
  }
  put($('#s3live'), queueView({ item, n: S.queue.indexOf(item) + 1, win: hostWindow(), hosting: S.hosting, precheck: S.precheck[item.id], pre, problem: extra, online: S.t3.online, given: i => answers[`${item.id}/${i}`] }));
}
const answers = {};
async function saveAnswers() {
  const id = queueId(), pc = S.precheck[id], win = hostWindow();
  const given = pc.questions.map((q, i) => { const a = answers[`${id}/${i}`]; return a && { q: q.q, ...a }; }).filter(Boolean);
  await hostDo(() => api('/api/hosting/open', { from: win.from, until: win.until, answers: { [id]: given }, precheck: { versions: S.versions } }), '记下了，夜里照这个做');
  if (hostMsg) toast(hostMsg, 5000);
}
async function runPrecheck() {
  pre = { runId: null, message: '正在看有没有要你定的事，大约几分钟' };
  renderQueue();
  try {
    const r = await api('/api/precheck', {});
    if (!r.available) { pre.message = '预检还没装上，不影响开工'; renderQueue(); return; }
    pre.runId = r.runId;
    while (pre.runId) {
      await sleep(5000);
      const got = await api(`/api/precheck?runId=${encodeURIComponent(r.runId)}`);
      if (!got.run.isActive) { pre = { runId: null, message: got.run.status === 'completed' ? '' : '预检没跑完，不影响开工' }; }
    }
  } catch (err) { pre = { runId: null, message: `${err.message}。不影响开工` }; }
  await refresh();
}

/* ───── 刷新 ───── */

async function refresh() {
  try {
    S = await api('/api/state');
    setProjects(S.projects);
    syncSetup(S);
  } catch (err) {
    if (S) S = { ...S, t3: { online: false }, errors: { ...S.errors, page: err.message } };
    else { toast(err.message, 5000); return; }
  }
  renderSide();
  renderWait();
  renderStatus();
  renderHost();
  renderQueue();
  if (view.work && !queueId()) {
    const id = view.id;
    const got = await api(`/api/works/${id}`).catch(() => null);
    if (!got || view.id !== id) return;
    view.work = got.work;
    if (view.step === 3) showWork(got.work);
    if (view.step === 4 && got.work.report) showReport(got.work);
  }
}
// 看着一件在跑的 5 秒一次，其余 15 秒一次；切到别的标签页就停，回来马上刷
function poll() {
  clearTimeout(timer);
  if (document.hidden) return;
  timer = setTimeout(async () => { await refresh(); poll(); }, view.step === 3 && view.id && !view.work?.endedAt ? 5000 : 15_000);
}

/* ───── 接线 ───── */

// 从报告里接着做：带着原任务回到「交代」，光标停在要写的地方
function resume(work, item) {
  const prs = work.art.prs.map(p => `PR #${p.num}`).join('、');
  fill(`${item ? `接着做「${work.title}」里停下的地方。\n停下的原因：${item.why}` : `返修「${work.title}」。`}${prs ? `\n之前的改动在 ${prs} 上。` : ''}\n\n原来的任务：\n${work.task}\n\n常浩说：`, work.project, { resolves: item ? { workId: work.id, pendId: item.id } : null });
  view.id = null;
  view.work = null;
  toHome().then(focusDraft);
}

initHome({ submitted: () => { view.id = null; view.work = null; toSetup(); } });
initSetup({
  openWho: (btn, e) => { e.stopPropagation(); $('#whoList').innerHTML = IMPLEMENTERS.map(a => `<button class="opt" role="option" data-who="${a}" aria-selected="${a === setup.who}">${ex(a, 18)}<span>${AG[a].n}</span><svg class="i ck" viewBox="0 0 16 16"><path d="M3.5 8.5 6.5 11.5 12.5 5"/></svg></button>`).join(''); openPop('#whoPop', btn); },
  openHost: (btn, e) => { e.stopPropagation(); hostMsg = ''; renderHost(); openPop('#hostPop', btn, 'left', 'up'); },
  started: async r => {
    clearDraft();
    setMode(false);
    await refresh();
    await openWork(r.runId ?? `queue-${r.queueId}`, 3);
    if (r.problem) renderQueue(r.problem);
    if (r.queueId && setup.precheck && !r.problem) runPrecheck();
  },
});
initProcess({ finished: toReport, answered: refresh, gotoReport: toReport });
initReport({ process: toProcess, resume, refresh });

$('#stepRail').addEventListener('click', e => { const b = e.target.closest('[data-step]'); if (b) pickStep(Number(b.dataset.step)); });
$('#backToStep1').addEventListener('click', () => toHome().then(focusDraft));
$('#navNew').addEventListener('click', () => { if (view.id) clearDraft(); view.id = null; view.work = null; toHome(); });
$('#sideScroll').addEventListener('click', e => {
  const fold = e.target.closest('[data-fold]'), p = e.target.closest('[data-p]'), w = e.target.closest('[data-work]');
  if (fold) { const sec = $(`#${fold.dataset.fold}`); sec.classList.toggle('folded'); fold.setAttribute('aria-expanded', String(!sec.classList.contains('folded'))); } else if (p) {
    if (!openProj.delete(p.dataset.p)) openProj.add(p.dataset.p);
    keep.set('folders', [...openProj]);
    renderSide();
  } else if (w) openWork(w.dataset.work);
});

$('#projBtn').addEventListener('click', e => { e.stopPropagation(); openPop('#projPop', e.currentTarget); });
$('#waitBtn').addEventListener('click', e => { e.stopPropagation(); openPop('#waitPop', e.currentTarget, 'right'); });
$('#acctBtn').addEventListener('click', e => { e.stopPropagation(); openPop('#statusPop', e.currentTarget, 'left', 'up'); renderStatus(); });
pops.forEach(([p]) => $(p).addEventListener('click', e => e.stopPropagation()));
$('#projList').addEventListener('click', closeAll);
$('#whoList').addEventListener('click', e => { const o = e.target.closest('[data-who]'); if (o) { setImplementer(o.dataset.who); closeAll(); } });
document.addEventListener('click', closeAll);
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeAll(); });

$('#waitAllRec').addEventListener('click', () => { closeAll(); byRec(S.waits.filter(quick)); });
$('#waitList').addEventListener('click', async e => {
  const b = e.target.closest('[data-w]'), g = e.target.closest('[data-wgo]');
  if (!b && !g) return;
  const w = S.waits[Number((b ?? g).dataset[b ? 'w' : 'wgo'])];
  closeAll();
  if (b) { byRec([w]); return; }
  if (!w.workId) { toast('这件不是工作台派的，到 T3 里回'); return; }
  await openWork(w.workId, w.kind === 'report' ? 4 : 3);
  const el = $(w.kind === 'report' ? '#rpPend' : '#s3 .cpa');
  if (el) glide(el.getBoundingClientRect().top + scrollY - 110, 650);
});
$('#statusPop').addEventListener('click', async e => {
  if (e.target.closest('[data-host]')) { hostMsg = ''; renderHost(); openPop('#hostPop', $('#acctBtn'), 'left', 'up'); return; }
  if (e.target.closest('[data-nostop]')) { sure = false; renderStatus(); return; }
  const b = e.target.closest('[data-stop]');
  if (!b) return;
  if (!sure) { sure = true; renderStatus(); return; }
  b.disabled = true;
  try { const r = await api('/api/stop-all', { confirm: true }); toast(`都停了：托管已关，停下 ${r.cancelled.length} 件`); } catch (err) { toast(err.message, 6000); }
  closeAll();
  await refresh();
});
$('#hostPop').addEventListener('change', e => {
  if (e.target.id === 'hostFrom') setup.from = e.target.value ? `${e.target.value}:00+08:00` : null;
  if (e.target.id === 'hostUntil') setup.until = e.target.value ? `${e.target.value}:00+08:00` : null;
  syncSetup(S);
});
$('#hostPop').addEventListener('click', e => {
  const mv = e.target.closest('[data-mv]'), rm = e.target.closest('[data-rm]');
  if (mv) hostDo(() => api(`/api/queue/${mv.dataset.id}/move`, { direction: mv.dataset.mv }));
  else if (rm) hostDo(() => api(`/api/queue/${rm.dataset.rm}`, undefined, { method: 'DELETE' }), '移出今晚了');
  else if (e.target.closest('[data-open-host]')) { const w = hostWindow(), f = $('#hostFrom').value, u = $('#hostUntil').value; hostDo(() => api('/api/hosting/open', { from: f ? `${f}:00+08:00` : null, until: u ? `${u}:00+08:00` : w.until }), '托管开好了'); } else if (e.target.closest('[data-close-host]')) hostDo(() => api('/api/hosting/close', {}), '托管关了');
});

$('#s3').addEventListener('click', e => {
  const b = e.target.closest('[data-qa]');
  if (!b) return;
  const key = `${queueId()}/${b.dataset.i}`;
  if (b.dataset.qa === 'pre') runPrecheck();
  else if (b.dataset.qa === 'host') { e.stopPropagation(); hostMsg = ''; renderHost(); openPop('#hostPop', b, 'right'); } else if (b.dataset.qa === 'save') saveAnswers();
  else {
    const input = b.closest('.q-act').querySelector('input'), own = b.dataset.qa === 'own';
    if (own) { b.closest('.q-act').querySelector('.custom-ans').classList.add('show'); input.focus(); } else b.closest('.q-act').querySelector('.custom-ans').classList.remove('show');
    answers[key] = own ? { choice: 'custom', text: input.value } : { choice: 'recommend' };
    b.closest('.q-act').querySelectorAll('[data-qa]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
  }
});
$('#s3').addEventListener('input', e => { if (e.target.dataset.i !== undefined) answers[`${queueId()}/${e.target.dataset.i}`] = { choice: 'custom', text: e.target.value }; });

const top = $('#toprow');
addEventListener('scroll', () => top.classList.toggle('scrolled', scrollY > 6), { passive: true });
// 窄于 1280 整体等比缩小，不重排
function fit() { const z = innerWidth < 1280 ? innerWidth / 1280 : 1, s = document.documentElement.style; s.zoom = z < 1 ? z.toFixed(4) : ''; s.setProperty('--vw', `${innerWidth / z / 100}px`); s.setProperty('--vh', `${innerHeight / z / 100}px`); }
addEventListener('resize', fit);
fit();

addEventListener('popstate', fromHash);
document.addEventListener('visibilitychange', () => { if (document.hidden) clearTimeout(timer); else refresh().then(poll); });
seatBot(1);
await refresh();
fromHash();
loadIdeas();
poll();
