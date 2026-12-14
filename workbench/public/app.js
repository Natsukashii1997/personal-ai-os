// 工作台页面的总调度：四步切换、地址、侧栏、待处理、账户弹层、定时刷新。每一步自己怎么画在 home / setup / process / report 里
import { $, ago, all, api, byPlace, en, esc, fmt, folder, keep, mascot, motion, put, sleep, toast, when } from './ui.js';
import { PROJECT_LOST, clearDraft, draft, fill, focusDraft, initHome, loadIdeas, nudge, projectOf, run, setProjects, stopGhost, update } from './home.js';
import { originalTask } from './standard-plan.js';
import { reloadStandards, enterSetup, hostWindow, initSetup, setMode, syncSetup } from './setup.js';
import { autoTo, enterProcess, glide, initProcess, leaveProcess, showWork } from './process.js';
import { initReport, showReport } from './report.js';
import { UNSURE } from './workflows.js';
import { queueView } from './queue.js';
import { dutyLitter, dutyStatus, firstSeen, freshOf } from './duty.js';

// view：正在看哪一件。id 为空是还没发出去的新活；queue-<编号> 是排在今晚队列里的
const view = { step: 1, id: null, work: null };
let S = null, seq = 0, timer = 0, said = '';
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
  if (step === 1 || step === 4) $('#navNew').setAttribute('aria-current', 'page'); else $('#navNew').removeAttribute('aria-current');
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
  // 记录读得慢时先换到这一件的「正在读」，不让上一页停在那里像没反应
  const slow = setTimeout(() => { if (view.id === id && !view.work) show(3); }, 300);
  try {
    const { work } = await api(`/api/works/${id}`);
    if (view.id !== id) return;
    view.work = work;
    const to = step ?? (work.report ? 4 : 3);
    if (to === 4 && work.report) { $('#s4live').innerHTML = ''; if (await show(4)) { readReport(id); showReport(work, { enter: true }); } } else { $('#s3live').innerHTML = ''; showWork(work); if (await show(3)) enterProcess(); }
    remember();
    poll();
  } catch (err) {
    if (view.id !== id) return;
    if (await show(3)) $('#s3live').innerHTML = `<p class="load">${esc(err.message)}</p>`;
  } finally { clearTimeout(slow); }
}
const toReport = async () => { if (!view.work?.report) { toast('收工以后才有报告'); return; } $('#s4live').innerHTML = ''; if (await show(4)) { readReport(view.id); showReport(view.work, { enter: true }); remember(); } };
const toProcess = async () => { if (!view.id) { toast('还没开始，先在「模版」里点开始'); return; } if (queueId()) { if (await show(3)) renderQueue(); return; } showWork(view.work); if (await show(3)) { enterProcess(); remember(); } };

// 顶上四步：看着一件已有的工程点「任务」「模版」，是拿它当底稿再做一件，不会动原来那件
function pickStep(n) {
  if (n === view.step) return;
  if (n === 3) { toProcess(); return; }
  if (n === 4) { toReport(); return; }
  if (view.id) {
    const it = view.work ?? S.queue.find(q => q.id === queueId());
    if (it?.task) fill(it.originalTask ?? originalTask(it), it.project, { focus: false });
    view.id = null;
    view.work = null;
    if (n === 2) { toSetup({ wf: it?.workflow }); return; }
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

const END = { unverified: '待核对', done: '已合并', review: '已通过', unknown: '没确认', parked: '放一边', owner: '等你定', time: '到点收工', stop: '被打断', fail: '没做成' };
const openProj = new Set(keep.get('folders', []));
const steps = w => (w.at ? w.at.join('/') : '进行中');
const tipOf = w => [w.wfName, w.mode === 'host' ? '托管' : '在场', fmt(w.startedAt)].join(' · ');
const nameOf = path => en(projectOf(path)?.name);
function runRow({ id, title, st, dot, tip }) {
  const cur = view.id === id;
  return `<button class="si" data-work="${esc(id)}" ${cur ? 'aria-current="page"' : ''} title="${esc(tip)}"><span class="sd"><i class="${dot}"></i></span><span class="t">${esc(title)}</span><span class="st ${cur ? '' : 'run'}">${esc(st)}</span></button>`;
}
function renderSide() {
  if (!S) return;
  const host = hostWindow();
  // 正在写、还没发出去的这一件排在最前
  const title = draft.text.trim();
  const mine = view.step === 2 && !view.id && title ? `<button class="si" aria-current="page" title="${esc(`${nameOf(draft.project)} · — · — · ${fmt(new Date())}`)}"><span class="sd"><i class="idle"></i></span><span class="t">${esc(title.length > 16 ? `${title.slice(0, 16)}…` : title)}</span><span class="st ">选模版中</span></button>` : '';
  const live = S.works.filter(w => ['run', 'wait'].includes(w.outcome)).map(w => runRow({ id: w.id, title: w.title, st: w.outcome === 'wait' ? '等你确认' : steps(w), dot: w.outcome === 'wait' ? 'w' : '', tip: `${nameOf(w.project)} · ${tipOf(w)}` }));
  const opens = !host?.armed ? '没开托管' : host.from ? when(host.from) : S.hosting.nightActive ? '今晚' : '马上开工';
  const queued = S.queue.map(q => runRow({ id: `queue-${q.id}`, title: q.task.split('\n')[0], st: opens, dot: '', tip: `${nameOf(q.project)} · 托管 · ${opens}` }));
  put($('#runSide'), [mine, ...live, ...queued].join(''));
  put($('#projSide'), S.projects.filter(p => p.writeAllowed || S.works.some(w => w.project === p.path)).sort(byPlace).map(p => {
    const own = S.works.filter(w => w.project === p.path && END[w.outcome]), on = openProj.has(p.id);
    return `<button class="si" data-p="${esc(p.id)}" aria-expanded="${on}"><span class="sd">${folder(p.id, 17)}</span><span class="t">${esc(en(p.name))}</span><svg class="i pchev" viewBox="0 0 16 16"><path d="M6 4.5 9.5 8 6 11.5"/></svg></button>`
      + (on ? own.map(w => `<button class="si sub" data-work="${w.id}" title="${esc(tipOf(w))}"><span class="t">${esc(w.title)}</span><span class="st">${END[w.outcome]}</span></button>`).join('') || '<div class="si empty">暂无工程</div>' : '');
  }).join(''));
}

/* ───── 待处理 ───── */

const FROM = { ask: '流程确认点', precheck: '睡前预检', report: '报告' };
const canRecommend = w => Boolean(w?.workId && !w.planOnly && (w.kind === 'precheck' ? w.rec?.trim() : w.recommendedChoice));
function renderWait() {
  const L = S?.waits ?? [], c = $('#waitCount');
  $('#waitAllRec').hidden = L.length < 2 || !L.every(canRecommend);
  put($('#waitList'), L.length ? L.map((w, i) => {
    const here = w.workId && w.workId === view.id, m = (Date.now() - Date.parse(w.at)) / 60_000;
    return `<div class="wait"><p>${esc(w.q)}</p><div class="sub">${esc(here ? FROM[w.kind] : w.from)} · ${esc(w.planOnly ? '回到模版确认拆法' : !w.workId ? '请到 T3 查看' : w.rec ? '推荐：' + cutRec(w.rec) : '请查看上下文')} · ${m < 1 ? '刚刚' : `等了 ${ago(w.at)}`}</div><div class="act"><button class="b2" data-w="${i}"${canRecommend(w) ? '' : ' disabled'}>按推荐</button><button class="b2" data-wgo="${i}">${here ? '去看看' : '看上下文'}</button></div></div>`;
  }).join('') : '<div class="wait"><p>没有要你定的事</p><div class="sub">有新事项时会发飞书通知</div></div>');
  if (c.textContent !== String(L.length) && L.length) { c.classList.remove('bump'); void c.offsetWidth; c.classList.add('bump'); }
  c.textContent = L.length;
  c.style.display = L.length ? '' : 'none';
}
const cutRec = s => (s.length > 18 ? `${s.slice(0, 17)}…` : s);
// 预检的答复写进排着的那件任务，夜里照着做
const answerPre = (w, how, versions = S.versions) => { const win = hostWindow(); return api('/api/hosting/open', { from: win.from, until: win.until, answers: { [w.queueId]: [{ q: w.q, ...how }] }, precheck: { versions } }); };
async function byRec(list) {
  if (!list.length || !list.every(canRecommend)) { toast('有问题需要你查看上下文，请逐条确认'); return; }
  const versions = S.versions;
  let got = true;
  for (const w of list) {
    try {
      if (w.kind === 'ask') got = (await api('/api/questions/answer', { workId: w.workId, runId: w.runId, wait: w.wait, choice: w.recommendedChoice, recommended: w.rec })).verified && got;
      else if (w.kind === 'precheck') await answerPre(w, { choice: 'recommend' }, versions);
      else await api(`/api/works/${w.workId}`, { kind: 'answer', id: w.pendId, choice: w.recommendedChoice, recommended: w.rec });
    } catch (err) { toast(err.message, 5000); await refresh(); return; }
  }
  if (!got) toast(UNSURE, 5000); else toast(list.length > 1 ? '已全部按推荐处理' : '已按推荐回复');
  await refresh();
}

/* ───── 弹层 ───── */

const pops = [['#projPop', '#projBtn'], ['#waitPop', '#waitBtn'], ['#statusPop', '#acctBtn']];
function closeAll() {
  pops.forEach(([p, b]) => { $(p).classList.remove('show'); $(b).setAttribute('aria-expanded', 'false'); });
  $('#side').classList.remove('open');
}
function openPop(id, btn, align = 'left', dir = 'down') {
  const pop = $(id), was = pop.classList.contains('show');
  closeAll();
  if (was) return;
  if (id === '#statusPop') $('#side').classList.add('open');
  const r = btn.getBoundingClientRect(), z = parseFloat(document.documentElement.style.zoom) || 1;
  pop.classList.add('show');
  btn.setAttribute('aria-expanded', 'true');
  pop.style.left = `${Math.round(Math.max(12, align === 'right' ? r.right / z - pop.offsetWidth : r.left / z))}px`;
  pop.style.top = `${Math.round(dir === 'up' ? r.top / z - pop.offsetHeight - 8 : r.bottom / z + 8)}px`;
}

function renderStatus() {
  const h = S.hosting, on = S.t3.online;
  $('#stT3').lastChild.textContent = on ? '在线' : '没在运行';
  $('#stT3 .sys-dot').classList.toggle('off', !on);
  $('#stRunCnt').textContent = `${S.works.filter(w => ['run', 'wait'].includes(w.outcome)).length} 个`;
  const span = t => when(t).replace(/^\S+ /, '');
  $('#stHostTxt').textContent = h.nightActive ? `在跑，到${when(h.until)}` : h.willStart ? `已排入今晚（${h.from ? span(h.from) : '现在'}–${span(h.until)}）` : '未开';
  const cells = [...$('#stQuota').children];
  ['claude', 'codex', 'antigravity'].forEach((a, i) => {
    const left = S.quota[a];
    cells[i * 3 + 1].firstElementChild.style.width = `${left ?? 0}%`;
    cells[i * 3 + 2].textContent = left === null ? '—' : `${left}%`;
  });
}

/* ───── 排在今晚的一件（还没开工） ───── */

function renderQueue(extra = '') {
  if (view.step !== 3 || !queueId() || !S) return;
  const item = S.queue.find(q => q.id === queueId());
  // 开工以后它就从队列变成一件在跑的工程：自动接过去
  if (!item) {
    const w = S.works.find(x => x.queueId === queueId());
    if (w) openWork(w.id); else $('#s3live').innerHTML = '<p class="load">这一件已经不在今晚的队列里了</p>';
    return;
  }
  put($('#s3live'), queueView({ item, n: S.queue.indexOf(item) + 1, win: hostWindow(), hosting: S.hosting, problem: extra || S.hosting.problem }));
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
  // 有哪处记录读不到，说一次，不反复弹
  const bad = Object.values(S.errors).join('；');
  if (bad && bad !== said) toast(bad, 6000);
  said = bad;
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

initHome({ submitted: () => { view.id = null; view.work = null; toSetup(); } });
initSetup({
  // 设置页那张预检卡里答的
  answer: async (w, how, ok) => { try { await answerPre(w, how); toast(ok); } catch (err) { toast(err.message, 5000); } await refresh(); },
  started: async r => {
    clearDraft();
    setMode(false);
    await refresh();
    await openWork(r.runId ?? `queue-${r.queueId}`, 3);
    if (r.problem) renderQueue(r.problem);
    // 排好以后在后台看看有没有要他睡前定的事，有就进「待处理」和设置页那张卡；看不成不影响开工
    else if (r.queueId) api('/api/precheck', {}).catch(() => {});
  },
});
initProcess({ finished: toReport, answered: refresh, gotoReport: toReport });
initReport({ process: toProcess, refresh, setup: () => {
  if (!view.work || !projectOf(view.work.project)?.writeAllowed) { toast(PROJECT_LOST); return; }
  setMode(false);
  pickStep(2);
} });

$('#stepRail').addEventListener('click', e => { const b = e.target.closest('[data-step]'); if (b) pickStep(Number(b.dataset.step)); });
$('#backToStep1').addEventListener('click', () => toHome().then(focusDraft));
$('#navResults').addEventListener('click', async () => {
  try {
    const { openResults } = await import('./results.js');
    await openResults(id => openWork(id));
  } catch (err) { toast(err.message, 6000); }
});
$('#navSettings').addEventListener('click', async () => {
  try {
    const { openSettings } = await import('./standards.js');
    await openSettings({
      projects: S?.projects ?? [], project: draft.project, works: S?.works ?? [],
      changed: () => { if (view.step === 2) reloadStandards(); },
      show: async id => { await refresh(); await openWork(id); },
    });
  } catch (err) { toast(err.message, 6000); }
});
$('#navNew').addEventListener('click', () => { clearDraft(); view.id = null; view.work = null; toHome(); });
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
document.addEventListener('click', closeAll);
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeAll(); });

$('#waitAllRec').addEventListener('click', () => { closeAll(); byRec([...S.waits]); });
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
// 排着的这一件不等今晚了，现在就开
$('#s3').addEventListener('click', async e => {
  const b = e.target.closest('[data-ff]');
  if (!b) return;
  b.disabled = true;
  try { await api('/api/hosting/open', { from: null, until: hostWindow().until }); } catch (err) { toast(err.message, 5000); }
  b.disabled = false;
  await refresh();
});

const top = $('#toprow');
addEventListener('scroll', () => top.classList.toggle('scrolled', scrollY > 6), { passive: true });
// 窄于 1280 整体等比缩小，不重排
function fit() { const z = innerWidth < 1280 ? innerWidth / 1280 : 1, s = document.documentElement.style; s.zoom = z < 1 ? z.toFixed(4) : ''; s.setProperty('--vw', `${innerWidth / z / 100}px`); s.setProperty('--vh', `${innerHeight / z / 100}px`); }
addEventListener('resize', fit);
fit();

addEventListener('popstate', fromHash);
document.addEventListener('visibilitychange', () => { if (document.hidden) clearTimeout(timer); else refresh().then(poll); });
await refresh();

/* ───── 煤球怪值班 ───── */

// 看过哪些报告记在浏览器里。第一次读状态可能失败，读到了才定、才记
let seen = null;
function seenList() { if (!seen && (seen = firstSeen(keep.get('seen', null), S))) keep.set('seen', seen); return seen ?? []; }
function readReport(id) { const l = seenList(); if (!seen || l.includes(id)) return; seen = [...l, id].slice(-300); keep.set('seen', seen); }
const PAGE = { 1: 'home', 2: 'settings', 3: 'process', 4: 'report' };
Object.assign(mascot, window.MeiqiuDuty({
  page: () => PAGE[view.step],
  status: () => dutyStatus(S, seenList()),
  litter: () => dutyLitter({ page: PAGE[view.step], S, work: view.work }),
  draft: () => view.step === 1 && document.activeElement === $('#ta') && $('#ta').value.trim() !== '',
  touched: closeAll,
  open: k => {
    if (k === 'wait') { openPop('#waitPop', $('#waitBtn'), 'right'); return; }
    closeAll();
    const w = k === 'report' ? freshOf(S.works, seenList()) : S.works.find(x => x.outcome === 'run') ?? S.works.find(x => x.outcome === 'wait');
    if (w) openWork(w.id, k === 'report' ? 4 : 3);
  },
}));

fromHash();
loadIdeas();
poll();
