// ② 设置：左边选工作流，右边画它怎么走、什么时候等你；底栏选在场还是托管，然后开始
import { $, AG, I, all, api, c01, esc, ex, ic, keep, motion, put, toast, when } from './ui.js';
import { WORKFLOWS, WORKFLOW_BY_ID } from './workflows.js';
import { plan } from './standard-plan.js';
import { PROJECT_LOST, draft, draftId, projectReady, taskText } from './home.js';

export const setup = { wf: 'dev', mode: 'on' };
let state = null, busy = false, q = '', onStarted = () => {}, onAnswer = async () => {};
const pinned = new Set(keep.get('pinned', WORKFLOWS.filter(w => w.pinned).map(w => w.id)));

let versions = null, loadId = 0;
const configured = w => {
  const v = versions?.[w.id];
  if (!v?.number) return w;
  return { ...w, use: `第 ${v.number} 版 · ${v.name}`, flow: plan(w.id, v.implementer).map(n => [n]) };
};
const cur = () => configured(WORKFLOW_BY_ID[setup.wf] ?? WORKFLOWS[0]);

// 打开模版或用户切换版本才读。未拿到当前版之前不能按旧设置派单。
export async function reloadStandards() {
  const ticket = ++loadId;
  versions = null;
  renderFoot();
  try {
    const c = await api('/api/standards');
    if (ticket !== loadId) return;
    versions = { dev: c.dev.versions[c.dev.selected], task: c.task.versions[c.task.selected] };
    FLOW.id = '';
    renderGallery();
    renderFoot();
  } catch (err) { if (ticket === loadId) toast(err.message, 6000); }
}
const PIN_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.2l1.8 3.6 4 .6-2.9 2.8.7 4-3.6-1.9-3.6 1.9.7-4L2.2 6.4l4-.6z"/></svg>';
// 搜索范围和输入框里写的一致：名称、步骤、执行方，另加编号和用途
const wfText = w => [w.name, w.slug, w.use, w.tag, ...w.flow.flat().flatMap(n => [n.t, AG[n.a].n])].join(' ').toLowerCase();

function renderWfRow(w) {
  const sel = cur().id === w.id, pin = pinned.has(w.id) ? '取消常用' : '设为常用';
  return `<div class="wfr" role="radio" tabindex="${sel ? 0 : -1}" aria-checked="${sel}" data-wf="${w.id}">
    <span class="wfr-txt"><span class="wfr-name">${esc(w.name)}</span><span class="wfr-use">${esc(w.use)}</span></span>
    <button type="button" class="wfl-pin" data-pin="${w.id}" aria-pressed="${pinned.has(w.id)}" aria-label="${pin}" title="${pin}">${PIN_SVG}</button>
  </div>`;
}

/* 流程图：一条主线一步连一步，并行时往下分线，等你确认时拐上去停在「你」那颗胶囊。超过 4 步折成两行，第二行接着往回走。
   m：1 在场（拐上去停），0 托管（落回线上、不停）；切换时从一头走到另一头，所有位置由它插值 */
const FLOW={id:'',m:1,w:0,h:0,raf:0};
/* h 胶囊高，turn 留给折返弯的宽度，r 弯的圆角；P 并行间距、R 升起高度都是 [最紧, 最松]，HOST_H 预检卡占的高度 */
const CAP={h:44,turn:28,r:16,P:[54,64],R:[54,76]};
const HOST_H=112;
function flowBuild(w,play){
  const box=$('#wfViz'),c=i=>`--c:${i}`;
  box.innerHTML=`<svg class="fls" aria-hidden="true"><g class="lns"></g><g class="top"></g></svg>`
    +w.flow.map((f,i)=>f.map(n=>`<div class="cap" data-i="${i}" style="${c(i*2)}">${ex(n.a,20)}<span>${esc(n.t)}</span></div>`).join('')).join('')
    +w.cps.map(k=>`<div class="cq" style="${c(k.after*2+1)}"><span class="on"><i>N</i>${esc(k.t)}</span><span class="off">代你定</span></div><span class="cqa" style="${c(k.after*2+1)}">${esc(k.ask)}</span>`).join('')
    +(w.loop?`<span class="lpl" style="${c(w.flow.length*2)}">${esc(w.loop.label)}</span>`:'');
  FLOW.id=w.id;FLOW.cw=null;box.classList.remove('play');
  if(play){void box.offsetWidth;box.classList.add('play');clearTimeout(FLOW.t);FLOW.t=setTimeout(()=>box.classList.remove('play'),w.flow.length*120+400);}
}
/* 超过 4 步折成两行，返回第一行放几步；折弯处不能正好是确认点，第二行也不能从并行开始，从中间往两边找第一个合适的 */
function flowFold(w){
  const n=w.flow.length;if(n<5)return 0;
  return w.flow.map((_,i)=>i).filter(i=>i>1&&i<n-1&&w.flow[i].length===1&&!w.cps.some(c=>c.after===i-1)).sort((a,b)=>Math.abs(a-n/2)-Math.abs(b-n/2))[0]||Math.ceil(n/2);
}
/* 竖向：每一行占「确认说明 + 升起 + 并行」这么高；放得下就舒展，放不下按比例收 */
function flowRows(w,rows,on,H){
  const h=CAP.h,up=r=>on&&r.some(i=>w.cps.some(c=>c.after===i)),lanes=r=>Math.max(...r.map(i=>w.flow[i].length))-1,lerp=(a,k)=>a[0]+(a[1]-a[0])*k;
  const need=k=>rows.reduce((s,r)=>s+(up(r)?28+h/2+lerp(CAP.R,k):h/2)+lanes(r)*lerp(CAP.P,k)+h/2,0)+(rows.length-1)*lerp([on?0:18,36],k)+(w.loop?46:0);
  const k=Math.max(0,Math.min(1,(H-need(0))/(need(1)-need(0)||1))),R=lerp(CAP.R,k),P=lerp(CAP.P,k);
  let y=10+Math.max(0,(H-need(k))*.46);
  const ys=rows.map(r=>{y+=up(r)?28+h/2+R:h/2;const at=y;y+=lanes(r)*P+h/2+lerp([on?0:18,36],k);return at;});
  return {R,P,ys};
}
function flowPlace(){
  const box=$('#wfViz'),w=cur(),W=box.clientWidth,H=box.clientHeight;if(!W||!H)return;
  FLOW.w=W;FLOW.h=H;
  const caps=[...box.querySelectorAll('.cap')],cqs=[...box.querySelectorAll('.cq')],n=w.flow.length,h=CAP.h,m=FLOW.m,mix=(a,b)=>b+(a-b)*m;
  if(!FLOW.cw){caps.forEach(e=>e.style.width='');
    FLOW.cw=w.flow.map((_,i)=>Math.ceil(Math.max(...caps.filter(e=>+e.dataset.i===i).map(e=>e.getBoundingClientRect().width))));
    FLOW.qw=cqs.map(e=>Math.ceil(e.firstElementChild.offsetWidth));}
  const all=w.flow.map((_,i)=>i),half=flowFold(w),rows=half?[all.slice(0,half),all.slice(half)]:[all],two=rows.length>1,Wi=W-(two?CAP.turn:0);
  const A=flowRows(w,rows,true,H-24),B=flowRows(w,rows,false,H-16-HOST_H-16),R=A.R*m,P=mix(A.P,B.P),ys=rows.map((_,r)=>mix(A.ys[r],B.ys[r]));
  const cp=i=>w.cps.findIndex(c=>c.after===i),qw=FLOW.qw.map(v=>mix(v,66)),qh=mix(h,28),X=[],Q=[];
  /* 横向：胶囊按文字宽度，剩下的宽度平均分给线；第二行镜像，从右往左 */
  rows.forEach((r,ri)=>{
    let fix=0,wt=0;
    r.forEach((i,j)=>{fix+=FLOW.cw[i];const q=cp(i),tail=j===r.length-1;if(q>=0){fix+=qw[q];wt+=tail?1:2;}else if(!tail)wt+=1.4;});
    const u=wt?(Wi-fix)/wt:0;let x=0;
    const put=(v,wd)=>ri?Wi-v-wd:v;
    r.forEach((i,j)=>{X[i]={x:put(x,FLOW.cw[i]),w:FLOW.cw[i],y:ys[ri],d:ri?-1:1,r:ri};x+=FLOW.cw[i];const q=cp(i),tail=j===r.length-1;
      if(q>=0){x+=u;Q[q]={x:put(x,qw[q]),w:qw[q],y:ys[ri]-R};x+=qw[q]+(tail?0:u);}else if(!tail)x+=1.4*u;});
  });
  const S=[],line=(d,cls,c)=>S.push([d,cls,c]);
  const out=b=>b.d>0?b.x+b.w:b.x,inn=b=>b.d>0?b.x:b.x+b.w;
  const bend=(xa,ya,xb,yb)=>{const dy=yb-ya,s=Math.sign(dy),t=Math.sign(xb-xa),mx=(xa+xb)/2,r=Math.min(Math.abs(dy)/2,Math.abs(xb-xa)/2,CAP.r);
    return Math.abs(dy)<.5?`M${xa} ${ya}H${xb}`:`M${xa} ${ya}H${mx-t*r}Q${mx} ${ya} ${mx} ${ya+s*r}V${yb-s*r}Q${mx} ${yb} ${mx+t*r} ${yb}H${xb}`;};
  /* 并行的线：从自己那一行拐上来，碰到主线为止 */
  const side=(x,yj,at,y0,t)=>{const r=Math.min((yj-y0)/2,Math.abs(at-x),CAP.r);return `M${x} ${yj}H${at-t*r}Q${at} ${yj} ${at} ${yj-r}V${y0+r}Q${at} ${y0} ${at+t*r} ${y0}`;};
  /* 并行紧挨着确认点：支线接到主线拐上去（或拐下来）的那段竖线上，一起走 */
  const join=(x,yj,at,y0,t)=>{const r=Math.min((yj-y0)/2,Math.abs(at-x),CAP.r);return `M${x} ${yj}H${at-t*r}Q${at} ${yj} ${at} ${yj-r}V${y0-Math.min(R/2,r)}`;};
  for(let i=0;i<n-1;i++){
    const a=X[i],b=X[i+1],la=w.flow[i].length,lb=w.flow[i+1].length,q=cp(i),c=i*2+1,xa=out(a),xb=inn(b),t=a.d;
    if(a.r!==b.r){const x=W-1,r=CAP.r;
      for(let j=la-1;j>0;j--)line(`M${xa} ${a.y+j*P}H${x-r}Q${x} ${a.y+j*P} ${x} ${a.y+j*P+r}`,`ln l${j}`,c);
      line(`M${xa} ${a.y}H${x-r}Q${x} ${a.y} ${x} ${a.y+r}V${b.y-r}Q${x} ${b.y} ${x-r} ${b.y}H${xb}`,'ln',c);continue;}
    const mid=(xa+xb)/2,gap=t*12;
    if(q<0)for(let j=Math.max(la,lb)-1;j>0;j--)line(la>1?side(xa,a.y+j*P,mid+(j-1)*gap,a.y,t):side(xb,a.y+j*P,mid-(j-1)*gap,a.y,-t),`ln l${j}`,c);
    if(q<0)line(`M${xa} ${a.y}H${xb}`,'ln',c);
    else{const k={...Q[q],d:t};
      for(let j=la-1;j>0;j--)line(join(xa,a.y+j*P,(xa+inn(k))/2,a.y,t),`ln l${j}`,c);
      for(let j=lb-1;j>0;j--)line(join(xb,a.y+j*P,(out(k)+xb)/2,a.y,-t),`ln l${j}`,c);
      line(bend(xa,a.y,inn(k),k.y),'ln',c);line(bend(out(k),k.y,xb,a.y),'ln',c+.6);}
  }
  const e=cp(n-1);if(e>=0){const a=X[n-1],k={...Q[e],d:a.d};
    for(let j=w.flow[n-1].length-1;j>0;j--)line(join(out(a),a.y+j*P,(out(a)+inn(k))/2,a.y,a.d),`ln l${j}`,n*2-1);
    line(bend(out(a),a.y,inn(k),k.y),'ln',n*2-1);}
  const T=[];
  /* 折回的第二行从右往左：在折弯和最后一段线上各放一个小箭头指方向 */
  if(two){const b=X[half],a=X[half-1],x=W-1,lo=a.y+(w.flow[half-1].length-1)*P,y=(lo+b.y)/2+4,z=4,c=`style="--c:${n*2}"`;
    T.push(`<path class="dir" ${c} d="M${x-z} ${y-z/2}L${x} ${y+z/2}L${x+z} ${y-z/2}"/>`);
    const p=X[n-2],e2=X[n-1],v=(p.x+e2.x+e2.w)/2;if(cp(n-2)<0)T.push(`<path class="dir" ${c} d="M${v+z/2} ${e2.y-z}L${v-z/2} ${e2.y}L${v+z/2} ${e2.y+z}"/>`);}
  if(w.loop){const a=X[w.loop.from],b=X[w.loop.to],xa=a.x+a.w/2,xb=b.x+b.w/2,y=a.y+h/2+6,z=y+16;
    T.push(`<path class="lp" style="--c:${n*2}" d="M${xa} ${y}V${z-10}Q${xa} ${z} ${xa-10} ${z}H${xb+10}Q${xb} ${z} ${xb} ${z-10}V${y+4}"/><path class="lpt" style="--c:${n*2}" d="M${xb-5} ${y+6}L${xb} ${y}L${xb+5} ${y+6}"/>`);
    const l=box.querySelector('.lpl');l.style.translate=`${(xa+xb)/2-l.offsetWidth/2}px ${z+4}px`;}
  const g=box.querySelector('.lns');
  if(g.childElementCount!==S.length)g.innerHTML=S.map(([,cls,c])=>`<path class="${cls}" style="--c:${c}" pathLength="1"/>`).join('');
  S.forEach(([d],i)=>g.children[i].setAttribute('d',d));
  box.querySelector('.top').innerHTML=T.join('');
  let z=0;w.flow.forEach((f,i)=>f.forEach((_,j)=>{const s=caps[z++].style;s.width=X[i].w+'px';s.translate=`${X[i].x}px ${X[i].y+j*P-h/2}px`;}));
  const on=Math.max(0,m*2-1),off=Math.max(0,1-m*2);
  cqs.forEach((el,i)=>{const k=Q[i],a=el.nextElementSibling;
    el.style.cssText=`--c:${w.cps[i].after*2+1};--o:${(1-m).toFixed(3)};width:${k.w}px;height:${qh}px;translate:${k.x}px ${k.y-qh/2}px`;
    el.children[0].style.opacity=on;el.children[1].style.opacity=off;
    a.style.translate=`${Math.max(0,Math.min(W-a.offsetWidth,k.x+k.w/2-a.offsetWidth/2))}px ${k.y-h/2-28}px`;a.style.opacity=on;});
}
/* 切换在场 / 托管：位置从一头插值到另一头 */
function flowMode(on){
  cancelAnimationFrame(FLOW.raf);const from=FLOW.m,to=on?1:0;
  if(motion.off||!$('#wfViz').clientWidth||from===to){FLOW.m=to;flowPlace();return;}
  const t0=performance.now();
  const f=t=>{const p=c01((t-t0)/380),e=p<.5?4*p*p*p:1-Math.pow(-2*p+2,3)/2;FLOW.m=from+(to-from)*e;flowPlace();if(p<1)FLOW.raf=requestAnimationFrame(f);};
  FLOW.raf=requestAnimationFrame(f);
}

function renderDetail() {
  const w = cur(), h = setup.mode === 'host', n = w.cps.length, end = n && w.cps.every(c => c.after === w.flow.length - 1);
  // 「一次做完」在场时这一句是常浩 2026-12-10 定的：工作流自己碰到要他选的事会停
  $('#wfSay').textContent = w.id === 'dev' && !h ? '碰到要你选的事才停下问你' : !n ? '全程自动，不用等你' : h ? '夜里不等你，代你定的写进早报' : `${end ? '最后' : '中途'}等你确认 ${n} 次`;
  // 选中的那条被搜索筛掉时，左边看不到名字，在这里补上
  const eta = state?.etas[w.id];
  $('#wfMeta').textContent = `${$('#wfGallery').classList.contains('none') ? `${w.name} · ` : ''}${w.flow.length} 步 · ${eta ? `约 ${eta} 分钟` : w.eta} · ${versions?.[w.id]?.number ? `示意 · 第 ${versions[w.id].number} 版 · 首选 ${AG[versions[w.id].implementer].n}` : w.slug}`;
  $('#wfViz').setAttribute('aria-label', `${w.name}的流程：${w.flow.map((f, i) => f.map(x => x.t).join('与') + w.cps.filter(k => k.after === i).map(k => `，${k.t}${h ? '代你定' : '等你确认'}`).join('')).join('，然后')}`);
  if (FLOW.id !== w.id) { flowBuild(w, !motion.off && !!$('#wfViz').clientWidth); flowPlace(); }
}

function renderGallery() {
  const k = q.trim().toLowerCase(), box = $('#wfGallery');
  const list = [...WORKFLOWS.filter(w => pinned.has(w.id)), ...WORKFLOWS.filter(w => !pinned.has(w.id))].map(configured).filter(w => !k || wfText(w).includes(k));
  $('#wfCountMeta').textContent = k ? `${list.length} / ${WORKFLOWS.length}` : '';
  box.innerHTML = list.length ? list.map(renderWfRow).join('') : `<p class="wfl-empty">没有匹配「${esc(q)}」的工作流<button type="button" id="wfReset">清空搜索</button></p>`;
  const i = list.findIndex(w => w.id === cur().id);
  box.classList.toggle('none', i < 0);
  if (i >= 0) box.style.setProperty('--i', i);
  // 选中的那条被筛掉时，键盘从第一条结果进列表
  else box.querySelector('.wfr')?.setAttribute('tabindex', '0');
  renderDetail();
}

// 托管的时段：已经开着的照开着的，没开就用默认（今晚 23:00 到明早 07:00）
export function hostWindow() {
  const h = state?.hosting;
  if (!h) return null;
  if (h.willStart) return { from: h.nightActive ? null : h.from, until: h.until, armed: true };
  return { from: Date.parse(h.defaults.from) > Date.now() ? h.defaults.from : null, until: h.defaults.until, armed: false };
}

function renderFoot() {
  const h = setup.mode === 'host', win = h ? hostWindow() : null;
  $('#footHint').textContent = win ? `${win.from ? when(win.from) : '现在'} 到${when(win.until)}，排在第 ${state.queue.length + 1} 件` : '';
  put($('#start'), (h ? '排入今晚托管' : '开始推进') + ic(I.next));
  $('#start').disabled = busy || !versions;
}

// 预检问出来、还没答的第一条；没有就不显示这张卡
const asked = () => state?.waits.find(w => w.kind === 'precheck') ?? null;
let showing = '';
function renderAsk() {
  const a = asked(), box = $('#host');
  box.classList.toggle('show', setup.mode === 'host' && !!a);
  const key = a && JSON.stringify([a.queueId, a.q, a.rec]);
  if (!a || showing === key) return;
  showing = key;
  $('#hostQ').textContent = a.q;
  $('#ansRec').disabled = !a.rec?.trim();
  $('#hostSub').textContent = (a.rec?.trim() ? '推荐' + a.rec : '没有推荐') + '。可以不答，早上再问你';
  $('#customAnsInput').value = '';
  $('#customAnsBox').classList.remove('show');
  ['#ansRec', '#ansCustomBtn'].forEach(x => $(x).setAttribute('aria-pressed', 'false'));
}

export function setMode(h) {
  setup.mode = h ? 'host' : 'on';
  all('.mode-opt').forEach(x => { const on = (x.dataset.m === 'host') === h; x.setAttribute('aria-checked', String(on)); x.tabIndex = on ? 0 : -1; });
  renderAsk();
  renderDetail();
  flowMode(!h);
  renderFoot();
}
function selectWorkflow(id, focus) {
  setup.wf = id;
  renderGallery();
  if (focus) $(`.wfr[data-wf="${id}"]`)?.focus();
}

// 进这一页；wf 是从一件已有的工程回来时它用的那条
export function enterSetup({ wf } = {}) {
  if (WORKFLOW_BY_ID[wf]) setup.wf = wf;
  reloadStandards();
  $('#s2Task').textContent = draft.text.trim();
  $('#s2Task').title = draft.text.trim();
  renderGallery();
  renderFoot();
}
export function syncSetup(next) { state = next; renderAsk(); renderDetail(); renderFoot(); }

async function start() {
  if (busy || !versions) return;
  // 原来的项目被移出名册或改成禁写：一个请求都不发（派单、排队、预检、托管开关），等他重选项目
  if (!projectReady()) { toast(PROJECT_LOST, 6000); return; }
  busy = true;
  renderFoot();
  const host = setup.mode === 'host', win = host ? hostWindow() : null;
  try {
    const workflow = cur().id, standard = versions[workflow]?.key;
    const body = { task: taskText(), project: draft.project, workflow, standard, id: draftId([workflow, standard]) };
    if (host) {
      const r = await api('/api/host', { ...body, from: win?.from ?? null, until: win?.until ?? null });
      await onStarted({ queueId: r.id, problem: r.armed ? '' : r.message });
    } else await onStarted({ runId: (await api('/api/dispatch', body)).run.runId });
  } catch (err) {
    if (err.code === 'STANDARD_CHANGED') reloadStandards();
    toast(err.message, 6000);
  }
  busy = false;
  renderFoot();
}

export function initSetup({ started, answer }) {
  onStarted = started;
  onAnswer = answer;
  $('#wfSearch').addEventListener('input', e => { q = e.target.value; renderGallery(); });
  $('#wfGallery').addEventListener('click', e => {
    if (e.target.closest('#wfReset')) { q = ''; $('#wfSearch').value = ''; renderGallery(); $('#wfSearch').focus(); return; }
    const pin = e.target.closest('[data-pin]');
    if (pin) {
      const id = pin.dataset.pin;
      if (!pinned.delete(id)) pinned.add(id);
      keep.set('pinned', [...pinned]);
      renderGallery();
      toast(pinned.has(id) ? `已把「${WORKFLOW_BY_ID[id].name}」设为常用` : `已取消「${WORKFLOW_BY_ID[id].name}」常用`);
      return;
    }
    const row = e.target.closest('.wfr');
    if (row) selectWorkflow(row.dataset.wf);
  });
  $('#wfGallery').addEventListener('keydown', e => {
    const row = e.target.closest('.wfr');
    if (!row || e.target.closest('.wfl-pin')) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectWorkflow(row.dataset.wf, true); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const rows = all('.wfr'), n = rows[(rows.indexOf(row) + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length];
      selectWorkflow(n.dataset.wf, true);
    }
  });
  all('.mode-opt').forEach(b => b.addEventListener('click', () => setMode(b.dataset.m === 'host')));
  $('.mode-seg').addEventListener('keydown', e => { if (!/^Arrow/.test(e.key)) return; e.preventDefault(); setMode(setup.mode !== 'host'); $('.mode-opt[aria-checked=true]').focus(); });
  $('#ansRec').addEventListener('click', () => {
    const a = asked();
    if (!a?.rec?.trim()) return;
    $('#ansRec').setAttribute('aria-pressed', 'true');
    $('#ansCustomBtn').setAttribute('aria-pressed', 'false');
    $('#customAnsBox').classList.remove('show');
    onAnswer(a, { choice: 'recommend' }, `已按推荐：${a.rec}`);
  });
  $('#ansCustomBtn').addEventListener('click', () => { $('#ansCustomBtn').setAttribute('aria-pressed', 'true'); $('#ansRec').setAttribute('aria-pressed', 'false'); $('#customAnsBox').classList.add('show'); $('#customAnsInput').focus(); });
  $('#customAnsSave').addEventListener('click', () => { const text = $('#customAnsInput').value.trim(); if (!text) { $('#customAnsInput').focus(); return; } onAnswer(asked(), { choice: 'custom', text }, '预检决定已保存'); });
  $('#customAnsInput').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); $('#customAnsSave').click(); } });
  $('#start').addEventListener('click', start);
  // 尺寸变了重排；从别的阶段切过来（原来宽度是 0）时从头画一遍。字体晚到时按新的文字宽度重排
  new ResizeObserver(() => {
    const b = $('#wfViz');
    if (!b.clientWidth) { FLOW.w = 0; return; }
    if (b.clientWidth === FLOW.w && b.clientHeight === FLOW.h) return;
    if (!FLOW.w && !motion.off) flowBuild(cur(), true);
    flowPlace();
  }).observe($('#wfViz'));
  document.fonts?.addEventListener('loadingdone', () => { FLOW.cw = null; flowPlace(); });
  renderGallery();
}
