// 只渲染固定判断、编号和统计，不引用原任务、回答、分支、路径或停止原话。
import { formatBeijingDateTime } from './public/time.js';
import { OUTCOME_TEXT, WHO_NAME } from './works.mjs';

const esc = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const when = n => Number.isFinite(n) ? formatBeijingDateTime(new Date(n)) : '时间待核对';
const person = who => WHO_NAME[who] ?? '身份待核对';
const action = {continue:'继续',stop:'停止',wait:'等待',unknown:'待核对'};
const cause = {failed:'调用失败',blocked:'交回受阻',missing:'记录缺失或不符',legacy:'旧版依据不足',
  spent:'候补已用完',deadline:'到达截止时间',limit:'达到原上限',quotaStop:'额度等待到限',
  halt:'停班或关闭托管',cooldown:'额度冷却',owner:'等本人答复',awaken:'等待后重选'};
const shifts = {empty:'队列取空',halt:'整班停止',deadline:'到点收工',cooldown:'在等额度恢复',badRoles:'负责人设置用不了',other:'旧版或非指派班次，单独保留',
  active:'正在执行',owner:'等本人答复，后件也等',limit:'取活到限',unknown:'班次证据待核对'};
const workflow = task => task?'分步推进':'一次做完';
const cost = c => c.agents+' 步，已知 '+c.knownMs/1000+' 秒'+(c.unknownTime?'，另有 '+c.unknownTime+' 步时长未知':'');
const link = r => '<a href="/#/'+encodeURIComponent(r.origin)+(r.inProgress?'':'/report')+'">'+
  (r.inProgress?'原过程':'原报告')+' ↗</a>';
const tag = (text,ok) => '<span class="'+(ok?'ok':'check')+'">'+esc(text)+'</span>';

function eventLine(e) {
  const i = e.incident;
  const info = [e.step,i && person(i.who),i && (i.ms==null?'时长未知':i.ms/1000+' 秒'),
    i?.quota===true?'确认额度或限流':i?.quota===false?'未判额度':i?.hint?'仅有额度文字线索':'',
    e.used!=null && '本阶段已调用 '+e.used+' 次',
    e.available?.length && '当时可用 '+e.available.map(person).join(' → ')].filter(Boolean);
  const want = action[e.expected]+(e.who?' · '+person(e.who):e.waitMs?' '+e.waitMs/1000+' 秒':'');
  const observed = e.actual==='continue' ? (e.agree?person(e.who)+' 已接手':'另有调用') :
    e.actual==='stop'?'阶段已停':e.actual==='wait'?'已进入等待':e.observed?person(e.observed)+' · 待核对':'待核对';
  return '<tr><td>'+cause[e.cause]+'<small>'+esc(info.join(' · '))+'</small></td><td>'+esc(want)+
    '</td><td>'+esc(observed)+'</td><td>'+tag(e.agree?'吻合':'待核对',e.agree)+'</td></tr>';
}

function card(r, events, g) {
  const name = workflow(r.kind==='task')+' · '+(r.source==='resume'?'续办':r.night?'夜班':r.initialHost?'托管':r.initialHost===false?'在场':'初始模式待核对');
  const result = OUTCOME_TEXT[r.outcome] ?? '结局待核对';
  const last = events.at(-1);
  const hint = events.some(e=>!e.agree)?'有记录待核对':last?cause[last.cause]+' · '+action[last.expected]:'有续办记录';
  const progress = r.progress.kind==='plan'?'计划完成 '+r.progress.done+' / '+r.progress.total+' 项':
    r.progress.number?'PR #'+r.progress.number+(r.progress.kind==='branch'?' · 有分支回读':' · 仅有线索'):'缺少可核对的 PR，不能推断没有动过代码';
  const lines = [
    '运行 '+r.id+' · 工作流版本 '+(r.version??'未知')+' · '+progress,
    '本次 '+cost(r.cost)+' · 返修 '+r.cost.fixes+' 步'+(r.fixes!=null?' · 原输入返修上限 '+r.fixes+' 次':''),
    r.deadline && '原截止 '+when(r.deadline),
    r.editors.length && '派过实现或返修的执行方（含已知前序） '+r.editors.map(person).join('、'),
    r.from && '续自 '+r.from, r.later.length && '后续运行 '+r.later.join('、'),
    g?'目标 '+g.id.slice(0,12)+' · 归属投入 '+cost(g.cost)+'（其中续办 '+cost(g.resumed)+'）'+
      (r.doubtful || g.paused?' · 核准待核对':g.engineering==='done'?' · 目标已交齐':' · 目标尚未交齐'):'目标归属待核对',
  ];
  return `<article><details><summary><b>${esc(hint)}</b><span>${esc(name)}</span><time>${when(r.started)}</time><strong>${esc(result)}</strong></summary>
  ${events.length?`<table><thead><tr><th>当时依据</th><th>原流程应做</th><th>实际记录</th><th>核对</th></tr></thead>
  <tbody>${events.map(eventLine).join('')}</tbody></table>`:'<p>续办另起运行，不改写上次结局。</p>'}
  <aside>${lines.filter(Boolean).map(x=>'<div>'+esc(x)+'</div>').join('')}${link(r)}</aside></details></article>`;
}

export function recoveryHtml(d) {
  const events = Map.groupBy(d.events,e=>e.id);
  const goals = new Map(d.goals.map(g=>[g.id,g]));
  const runs = new Map(d.runs.map(r=>[r.id,r]));
  const rows = d.runs.filter(r=>events.has(r.id)||r.from||r.later.length).reverse();
  const count = k => d.events.filter(e=>e.agree && e.expected===k).length;
  const pending = d.events.filter(e=>!e.agree).length;
  const pairs = d.relays.filter(q=>q.task && q.paired).length;
  const serial = d.nights.filter(n=>n.items.some((x,i)=>x.parked && n.items[i+1])).length;
  const metrics = [['实际继续',count('continue')],['进入等待',count('wait')],['按原流程停止',count('stop')],['待核对',pending]];
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>恢复核对 · NXT AIOS</title>
  <style>
  *{box-sizing:border-box}body{margin:0;background:#f6f7f5;color:#20322f;font:15px/1.65 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}
  main{width:1024px;margin:38px auto 80px;font-variant-numeric:tabular-nums}nav{display:flex;gap:24px;align-items:center}
  a{color:#116457;text-underline-offset:4px}nav span{margin-right:auto}h1{font-size:34px;margin:24px 0 2px}h2{font-size:21px;margin:30px 0 6px}
  p{margin:4px 0 12px}nav,time,p,small,aside{color:#526560}nav,small,aside{font-size:14px}small{display:block}
  header{display:grid;grid-template-columns:repeat(4,1fr);background:#173e37;color:white;padding:20px 8px;border-radius:14px;margin:20px 0}
  header div{padding:0 24px;border-left:1px solid #ffffff3b;color:#d6eae3}header div:first-child{border:none}header b{display:block;color:white;font-size:28px}
  article,section{background:white;border:1px solid #dbe3de;border-radius:10px;margin:7px 0;overflow:hidden}
  summary{cursor:pointer;display:grid;grid-template-columns:18px 1.25fr 1fr 1fr .7fr;align-items:center;padding:15px 18px;gap:10px;list-style:none}
  summary:before{content:'＋';color:#116457}details[open] summary:before{content:'−'}summary:hover,details[open] summary{background:#edf4f1}
  summary strong{text-align:right;font-weight:500}table{width:100%;border-collapse:collapse;text-align:left}
  th,td{border-top:1px solid #e4e9e6;padding:10px 18px}th{color:#526560;font-weight:500;font-size:14px}td:first-child{width:41%}
  .ok,.check{padding:4px 10px;border-radius:6px;white-space:nowrap;font-size:14px}.ok{background:#e3f3ea;color:#17614c}.check{background:#fff0d3;color:#834910}
  aside{position:relative;padding:14px 135px 14px 18px;border-top:1px solid #e4e9e6;overflow-wrap:anywhere}aside a{position:absolute;top:14px;right:18px}
  section{padding:14px 18px}section div{padding:6px 0}section div+div{border-top:1px solid #edf0ee}
  </style><main><nav><span>NXT AIOS　/　本机只读报告　·　${when(d.at)} 北京时间</span><a href="/diagnosis">托管诊断</a><a href="/methods">方法复用</a></nav>
  <h1>恢复核对</h1><p>核对原流程在受阻后做了什么。继续调用只说明有人接手，交付结果请看原报告。打开这里不会重派。</p>
  <header>${metrics.map(([k,v])=>'<div>'+k+'<b>'+v+' 次</b></div>').join('')}</header>
  <p>共 ${runs.size} 次工程运行，调用失败 ${d.failed} 次，正常交回受阻 ${d.blocked} 次。上方按核对点计数，等待后再派出分两次记。</p>
  <h2>逐次核对</h2><p>按运行时间从近到远。展开可查候补顺序、已用次数和原报告。候补名单只反映当次记录的可用人选和顺序，无法据此还原历史额度或推算剩余额度。旧版缺少依据时保留待核对。</p>
  ${rows.map(r=>card(r,events.get(r.id)??[],goals.get(r.goal))).join('')||'<section>未见可列出的核对点或续办记录。</section>'}
  <h2>日夜接力</h2><p>同一分步任务交出、接回，且两次都有后续实际派发　${pairs?pairs+' 对':'待自然样本验证'}。登记后没有派发，保留原状态。</p>
  <section>${d.relays.map(q=>'<div>'+(q.root?workflow(q.task):'原工作流待核对')+' · '+(q.action??'交接')+'　'+esc(q.state)+'　'+
    (q.point?(q.child?'子任务 ':'')+esc(q.point):'未核实派发点')+'　'+(runs.has(q.root)?link(runs.get(q.root)):'原运行待核对')+'</div>').join('')||'暂无交接命令'}</section>
  <h2>夜班队列</h2><p>单件挂起后有另一件实际派出　${serial?serial+' 班':'待自然样本验证'}。在途提问需要等本人，不能绕过。队列取空也可能有未交付的工程。</p>
  <section>${d.nights.map(n=>'<div>'+when(n.start)+'　'+shifts[n.state]+'　'+n.items.map(x=>(x.parked?'挂起 ':'')+link(runs.get(x.id))).join(' → ')+'</div>').join('')||'暂无班次'}</section>
  <h2>投入对账</h2><section>全部运行共 ${cost(d.total)}，含返修 ${d.total.fixes} 步、失败 ${d.total.failed} 步。发生重试 ${d.total.retried} 步，另有 ${d.total.attemptsUnknown} 步重试次数未知。
  <p>共 ${goals.size} 个目标，${d.runs.filter(r=>r.from).length} 次续办已核实来源。目标内续办共 ${cost(d.resumed)}。共享 ${cost(d.shared)}，未归属 ${cost(d.unlinked)}。同一目标下各次运行展示同一份累计投入，不能重复相加。</p>
  步骤耗时按执行记录累计，含并行重叠。无法据此推算模型用量、节省金额或剩余可派次数。</section></main></html>`;
}
