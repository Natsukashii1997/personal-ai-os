// 本机静态报告。所有决定仍由原设置或单独的明确登记完成。
import { formatBeijingDateTime as when } from './public/time.js';
const esc=x=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const short=x=>esc(x.slice(0,10));
const label={checks:'核对主干检查用时',rework:'提前核对重复漏项',blocked:'核对执行条件',stop:'托管前核对继续条件',thinking:'明确反证来源'};
const kinds={dev:'一次做完',task:'分步推进',thinking:'思维评审'};
const hosts={night:'夜班',mixed:'中途接力',host:'托管',on:'在场'};
const phase={case:'仅限个案',candidate:'待对照',discarded:'已放弃',ready:'待决定',stopped:'停止推荐',
  waiting:'待核对',applied:'已核实执行',available:'可按范围复用'};
const why={risk:'发现质量、退回或权限风险',scope:'范围或模式变化',withdrawn:'已撤回观察',
  execution:'派发或执行与依据不符',delivery:'交付异常或证据不全',repeat:'同一信号再次出现',
  selection:'选用曾变化',changed:'执行凭据已变化',cost:'投入或周期需复查',unneeded:'暂不采用',evidence:'对照依据需复核'};
const recover={verified:'已核实第一件按原版执行',selected:'已选回，等待下一件自然派发',
  ambiguous:'多件同时启动，无法确定第一件，恢复待核对',
  sameVersion:'已核对同版执行，无法据此证明已撤销实践',pending:'已派发，等待执行证据',
  deviated:'第一件与原版不符或缺证',changed:'选用或凭据已变化',incompatible:'旧版本不兼容'};
const metrics={answers:'本人答复',returned:'审查退回',fixes:'返修步骤',unresolved:'缺少依据的查询'};
const version=n=>n===0?'内置版':'个人版 '+n;
const provider=x=>({claude:'Claude',codex:'Codex',antigravity:'Antigravity'})[x]??'待核';
const origin=root=>root?'<a href="/#/'+encodeURIComponent(root)+'/report">原报告 ↗</a>':'';
const change=p=>p.mode==='practice'?'同版核对检查时间':
  version(p.baseNumber)+' · '+provider(p.from)+' → '+version(p.nextNumber)+' · '+provider(p.to);
const difference=p=>'两组各 5 件，每件按期交付的'+metrics[p.metric]+'减少 '+Number(p.difference.toFixed(3))+' 次。仅限这一批。';

function card(c) {
  const refs=(c.prs.length?c.prs.map(n=>'#'+n).join('、')+'　':'')+'记录 '+short(c.key);
  const scope=[kinds[c.kind],hosts[c.host],c.version,c.engine && '工作流版本 '+c.engine,c.count+' 件触发',c.other+' 件未触发'].filter(Boolean);
  const show=c.phase==='case'?'只核实了这一件的检查时间，不能用于下一件。':
    c.phase==='discarded'?'本条依据已放弃，有新证据才重新评估。':
    c.track==='host'?'托管策略变更须另走工程审查，不能用验收要求改变调度。':
    c.draft?'建议在原版验收要求后附加以下文字。先核对适用范围，尚未保存或试跑。':'先核对同范围目标和执行凭据。';
  return '<article><details><summary><b>'+label[c.rule]+'</b>　'+refs+'<span>'+phase[c.phase]+'</span>'+
    '<small>'+esc(scope.join('　·　'))+'</small></summary><p>'+show+'</p>'+
    (c.phase==='discarded'?'':'<p>'+esc(c.change)+'</p>')+
    '<p>复查条件　'+esc(c.counter)+'</p><p>恢复办法　'+esc(c.restore)+'</p>'+
    '<small>候选 '+short(c.key)+'　原版键 '+(c.base?short(c.base):'待核对')+'　'+origin(c.anchor)+'</small></details></article>';
}
function record(p) {
  const status=p.status??'ready';
  const warn=p.stop?'<p class="warn">'+why[p.stop.reason]+'　'+origin(p.stop.root)+'</p>':'';
  const recovery=p.recovery?'<p>恢复核对　'+recover[p.recovery.status]+'　'+origin(p.recovery.root)+'</p>':'';
  const how=p.canRestore===false?'旧版不兼容，保留现状。可核对内置版或重新试跑。':
    p.mode==='practice'?'撤销本次检查说明方式，保持原版。':'从设置选回'+version(p.baseNumber)+'，再核对第一件自然派发。';
  const rows=(p.applied??[]).map(a=>'<p>'+esc(when(a.at))+'　'+esc(a.actors.map(provider).join('、'))+
    '　'+a.cost.agents+' 个执行步骤　本人答复 '+a.answers+' 次　'+origin(a.root)+'</p>').join('');
  return '<article><h3>'+label[p.rule]+'<span>'+phase[status]+'</span></h3><p>'+kinds[p.kind]+'　'+change(p)+'</p>'+
    '<p>'+difference(p)+'</p>'+warn+(p.selected?'<p>当前选用　'+version(p.selectedNumber)+'</p>':'')+recovery+
    '<details><summary>查看依据与恢复办法</summary><p>'+how+'</p>'+
    '<p>仅匹配原项目、原任务和同一派出约束。新件超过改后组任一投入或周期最高值时停荐复查。</p>'+
    rows+'<small>对照 '+short(p.id)+'　依据 '+short(p.proof)+'　版本键 '+short(p.base)+' → '+short(p.next)+'</small></details></article>';
}

export function methodHtml(v) {
  const flow=v.cards.filter(c=>c.track==='flow'),host=v.cards.filter(c=>c.track==='host');
  const kept=v.items.filter(p=>p.recommend).length,review=v.items.length-kept;
  const focus=v.cards.filter(c=>c.phase==='case');
  const rest=xs=>xs.filter(c=>c.phase!=='case');
  const title=review?'有方法需要复查':v.options.length?'有对照可以决定是否保留':kept?'仅在已验证的范围内复用':'暂不推荐复用';
  const tip=v.cards.length && v.cards.every(c=>c.count+c.other===1)?
    '每条候选都只有 1 件同范围目标。要保留一种做法，改前和改后各需 5 件独立目标，并核对交付、风险和全部投入。':
    '保留前先核对两组交付、风险和投入。只有实际派发与执行记录能证明下一件用了哪一种方法。';
  const group=(title,rows)=>rows.length?'<h2>'+title+' <em>'+rows.length+'</em></h2>'+rows.map(card).join(''):'';
  const actions={keep:'保留',discard:'放弃候选',stop:'停止推荐',check:'恢复核对',restore:'登记恢复'};
  const trail=v.history.toReversed().map(h=>'<p>'+esc(when(h.asOf))+'　'+actions[h.action]+'　'+short(h.id)+'　'+
    (h.action==='keep'?'依据已封账对照':h.action==='restore'?'已核对选用':h.status?recover[h.status]:why[h.reason])+'</p>').join('');
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>方法复用 · Personal AI OS</title><style>
body{margin:0;background:#f7f7f9;color:#191922;font:15px/1.65 -apple-system,BlinkMacSystemFont,sans-serif;overflow-wrap:anywhere}
main{max-width:900px;margin:auto;padding:32px 5% 60px}h1{font-size:30px;margin:6px 0 14px}h2{font-size:19px;margin:26px 0 10px}
aside,article{background:white;border:1px solid #e5e5eb;border-radius:15px;padding:16px 22px;margin:10px 0}
h3{font-size:17px;margin:0}p{margin:8px 0}small,footer,em{display:block;font-size:14px;color:#626273;font-style:normal}
em{display:inline;font-weight:400;margin-left:6px}aside h3{color:#5439a5;font-size:21px}
span{float:right;background:#f2effb;color:#5338a0;border-radius:6px;padding:2px 9px;font-size:13px;font-weight:500}
nav,section{display:flex;flex-wrap:wrap;gap:6px 24px}section{border-top:1px solid #ececf1;margin-top:16px;padding-top:12px}
a{color:#5138a8;text-underline-offset:3px}summary{cursor:pointer}summary small{margin:4px 0 0 17px}
details[open] summary{padding-bottom:10px;border-bottom:1px solid #ececf1}.warn{color:#99411b}footer{margin-top:24px}
</style><main><small>Personal AI OS　/　本机只读报告　·　${esc(when(v.asOf))} 北京时间</small><h1>方法复用</h1>
<aside><h3>${title}</h3><p>${tip}</p>${v.error?'<p class="warn">'+esc(v.error)+'</p>':''}
<section><b>工作流候选 ${flow.length}</b><b>托管候选 ${host.length}</b><b>待决定 ${v.options.length}</b><b>可复用 ${kept}</b><b>停荐或待核 ${review}</b></section></aside>
<nav><a href="/candidates">候选依据</a><a href="/comparisons">改前改后</a><a href="/diagnosis">受阻诊断</a><a href="/">工作台</a></nav>
${[...v.items].sort((a,b)=>Number(a.recommend)-Number(b.recommend)).concat(v.options).map(record).join('')}
${group('个案核对',focus)}
<article><details><summary><b>怎样试用和退回</b></summary>
<p>先看候选原件和复查条件。需要改版时，在工作台设置中依次选新版、试跑、核对试跑、选用此版。试跑会真派单，选用会影响以后从该工作流发出的标准任务。</p>
<p>撤回观察只结束跟踪。放弃候选保留原因。停止推荐不更改选用。选回旧版后还要核对新任务，原队列和在途任务不变。已交付的代码按原项目流程回退。</p>
<p>可把记录编号和决定交给当前会话登记。本页只读，不会代你操作。</p></details></article>
${trail?'<article><details><summary>决定与恢复记录</summary>'+trail+'</details></article>':''}
${group('工作流',rest(flow))}${group('托管',rest(host))}
<footer>同一目标可触发多条候选，条数不能当成交付件数。只在保留或跟踪恢复后写入每日核对。最近核对日　${v.days.at(-1)??'暂无'}</footer></main></html>`;
}
