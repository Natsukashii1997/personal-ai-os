// 浏览器只显示本机服务重算的证据，不加载脚本、字体或远端资源。
import { formatBeijingDateTime } from './public/time.js';
const esc = v => String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const phase = {baseline:'积累旧法基准',ready:'基准就绪',waiting:'等待实际核对',measured:'已核对个案',
  observing:'观察中',closed:'本批已截止',paused:'已暂停',withdrawn:'已撤回'};
const conclusion = {limited:'有限支持',insufficient:'证据不足',flat:'无改善',worse:'恶化'};
const metric = {unresolved:'缺少作业结束依据的未知查询',answers:'有回执的本人答复',fixes:'全程返修步骤',returned:'审查退回次数'};
const method = {case:'个案核对',practice:'同版调整',versions:'指定版本对照'};
const num = x => x == null ? '未知' : +x.toFixed(3);
const duration = t => {
  if (t == null) return '未知';
  const s=Math.floor(t/1000);
  return (s>=60?Math.floor(s/60)+' 分 ':'')+num((t%60000)/1000)+' 秒';
};
const at = t => t==null?'待核对':formatBeijingDateTime(new Date(t));
const row = (name,value,note) => '<div class="row"><div>'+esc(name)+'</div><b>'+esc(value)+'</b><div>'+esc(note)+'</div></div>';

function timing(proof) {
  return '<section>'+row('分别核对','时间','如何解读')+
    row('查询耗时',duration(proof.queryMs),'工作流发起查询的累计时间')+
    row('等待跨度',duration(proof.waitMs),'包含等待期间经过的墙钟时间')+
    row('检查执行',duration(proof.jobMs),'同一合并提交的 GitHub check 作业')+
    row('确认间隔',duration(proof.lagMs),'作业结束至工作流读到通过，可能与等待重叠')+
    row('设备休眠',duration(proof.sleepMs),'没有可核对的设备记录')+
    '</section><p>这些时间有重叠，不能相加或折算为节省。保留全部查询和主干检查。</p>';
}

function group(x) {
  if (!x) return '尚未开始';
  const delayed=x.late.length?'，分别用时 '+x.late.map(duration).join('、'):'';
  const open=x.incomplete?'，最久已等 '+duration(x.oldestOpenMs):'';
  return x.delivered+'/'+x.n+' 件按期交齐，超期完成 '+x.late.length+' 件'+delayed+'。未交齐 '+
    x.incomplete+' 件'+open+'。'+x.executed+' 件按原定方法执行，'+x.unknown+' 件待核，'+
    x.immature+' 件未到复查日。交齐件周期中位 '+duration(x.medianMs)+'，最慢 '+duration(x.slowestMs)+'。'+
    (x.onTimeMs.length?'按期组由慢到快 '+x.onTimeMs.map(duration).join('、')+'。':'');
}

const costFields = {agents:'总步骤',impl:'实现',reviews:'审查',fixes:'返修',returned:'审查退回',
  other:'其他',failed:'失败',retried:'重试',attemptsUnknown:'重试未知',unknownTime:'耗时未知',knownMs:'已知耗时',
  resume:'续办',answers:'本人答复',problems:'风险线索'};
function costs(before,after,setup) {
  let html='<h3>全程投入</h3>'+row('分项','总量（改前 → 改后）','按期交齐的每件平均变化');
  for (const [key,label] of Object.entries(costFields)) {
    const a=before.cost[key], b=after.cost[key];
    const fmt=key==='knownMs'?duration:num;
    let change='无按期分母';
    if (before.delivered && after.delivered) {
      const diff=b/after.delivered-a/before.delivered;
      change=diff===0?'持平':(diff>0?'↑ 每件增加 ':'↓ 每件减少 ')+fmt(Math.abs(diff));
    }
    html+=row(label,fmt(a)+' → '+fmt(b),change);
  }
  html+='<p>失败、重试、退回和续办可能与其他分项重叠，不重复相加。</p>';
  if (!setup) return html+'<p>本次无需新增版本核准试跑。</p>';
  if (setup.missing) return html+'<p>前置试跑有 '+setup.missing+' 份原件未能核对，推广成本未知。</p>';
  return html+'<p>候选版本前置试跑 '+setup.count+' 次，单独计入推广投入。'+
    Object.entries(costFields).map(([key,label])=>label+' '+(key==='knownMs'?duration(setup.cost[key]):num(setup.cost[key]))).join('、')+'。</p>';
}

function trial({id,plan:p,result:r,history,activation}) {
  const state=phase[r.phase], proof=r.proof;
  const label=r.outcome?' · '+conclusion[r.outcome]:'';
  const before=r.before, after=r.after;
  const title=p.mode==='versions'?'只更换首选执行方，核对实际分工':'补查同一合并提交的检查时间';
  const change=p.mode==='versions'?p.from+' → '+p.to:'工作流查询记录 → 同时核对 GitHub 检查作业';
  const receipt=proof?'作业 '+proof.job+' · 运行 '+proof.run+' · 合并提交 '+proof.sha+' · 凭据 '+proof.source:'';
  let html='<article><div class="kicker">'+esc((p.track==='flow'?'工作流':'托管')+'　/　'+method[p.mode])+
    '</div><h2>'+title+(proof?.pr?' · PR #'+esc(proof.pr):'')+'</h2><strong>'+esc(state+label)+'</strong><p>'+esc(r.reason)+'</p>';
  if (proof) html+='<p class="finding">'+proof.unknown+' 次查询返回未知，其中 '+proof.explained+
    ' 次发生在该作业成功结束之后。</p>'+timing(proof);
  if (before) {
    html+='<h3>'+metric[p.metric]+(p.mode==='case'?'':' / 每件合格交付')+'</h3>'+
      row('改前',num(before.value),p.mode==='case'?'单靠工作流记录，无法还原作业结束时间':group(before))+
      row('改后',after?num(after.value):'未实施',p.mode==='case'?'保留原查询结论，只补时间依据':group(after))+
      row('减少量',num(r.difference),'事先约定至少减少 '+p.minimum+' 次');
    if (p.mode!=='case') html+='<p>连续各 5 件或 30 天截止。每件留 7 天交付和 7 天复查，失败和执行偏离保留在原组。</p>'+
      costs(before,after,r.setup);
  }
  html+='<details><summary>范围、依据与历史</summary><p>'+esc(change)+'</p><p>登记 '+at(p.at)+
    '　截止 '+at(activation?.until??p.deadline)+'　实际核对 '+at(r.executedAt??r.executions?.[0]?.at)+'</p>'+
    '<p>工作台按登记条件计算，是否采用由常浩决定。'+
    (p.mode==='case'?'下一件同范围任务须重新核对。':'需独立批次复现，并核对交付、质量和投入。')+
    '</p><code>'+esc(['对照 '+id,'候选 '+p.card,'原目标 '+p.goal,'适用范围 '+p.scope,'版本 '+p.base+' → '+p.next,receipt]
      .filter(Boolean).join('\n'))+'</code><ul>'+history.map(x=>'<li>'+at(x.asOf)+' · '+
      esc(phase[x.result.phase]+' · '+conclusion[x.result.outcome]+'　'+x.result.reason)+'</li>').join('')+
    '</ul></details></article>';
  return html;
}

export function comparisonHtml({trials,options,days,error}) {
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'+
    '<title>改法验证 · Personal AI OS</title><style>body{background:#f7f7f9;color:#141418;margin:0;font:15px/1.65 -apple-system,BlinkMacSystemFont,sans-serif;overflow-wrap:anywhere}'+
    'main{max-width:860px;margin:auto;padding:36px 5% 60px}h1{font-size:30px;line-height:1.3;margin:10px 0}h2{font-size:21px;margin:6px 0 12px}h3{font-size:16px;margin-bottom:6px}'+
    'article,aside{background:white;border:1px solid #e7e7eb;border-radius:18px;padding:24px;margin:18px 0}aside{padding:16px 24px}'+
    'strong{background:#f1eefe;color:#5838d6;border-radius:6px;padding:5px 9px}.kicker,code,footer{color:#5b5b65;font-size:14px}'+
    '.finding{font-size:17px;font-weight:600}.row{display:grid;grid-template-columns:19% 26% 1fr;gap:8px;padding:10px 0;border-top:1px solid #eee}'+
    'details{margin-top:20px}summary{cursor:pointer;color:#5838d6}code{display:block;white-space:pre-wrap}a{color:#5838d6}p{margin:12px 0}</style>'+
    '<main><div class="kicker">Personal AI OS　/　本机只读报告</div><h1>改法验证</h1>'+
    '<p>已登记 '+trials.length+' 项 · '+(days.length?'最近日检 '+esc(days.at(-1)):'尚无成功日检')+
    '　<a href="/candidates">查看原候选</a></p>'+(error?'<aside role="alert">'+esc(error)+'</aside>':'')+
    (trials.length?trials.map(trial).join(''):'<article>尚未登记对照。当前有 '+options.length+' 项具备登记条件。打开报告不会启动试验。</article>')+
    '<footer>仅核对有依据的变化。实际费用、本人投入分钟和长期效果未知。撤回只停止跟踪，不改变派单、版本或托管。</footer></main></html>';
}
