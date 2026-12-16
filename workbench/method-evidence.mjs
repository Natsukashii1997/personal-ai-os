// 只消费 B2 重算的结果。保留、选用、实际执行和恢复是四件事。
import { hash } from './journal.mjs';
import { checkTiming, scopeKey, timingSource } from './comparison-facts.mjs';
import { sealsMatch } from './comparison-plan.mjs';
import { DUE, SIZE } from './comparison.mjs';
import { ENGINE, FOOTER } from './public/standard-plan.js';

const order=(a,b)=>a.start-b.start || a.id.localeCompare(b.id);
const current=(flow)=>flow.versions[flow.selected].key;
// B1 的卡片键随新证据变化。仍须找到原目标，并核实 B2 的完整范围。
function belongs(card,p,data) {
  if (card.method!==p.method || !card.cases.some(x=>x.goal===p.goal)) return false;
  const fact=data.byId.get(p.goal);
  if (!fact || fact.match!==p.match || fact.scope!==p.scope) return false;
  return card.key===p.card || card.cases.every(x=>data.byId.get(x.goal)?.scope===p.scope);
}
const cardFor=(p,data)=>data.report.cards.find(c=>belongs(c,p,data));
const signatures=rows=>rows.map(x=>[x.id,x.stamp]);
const issue=(reason,x)=>({reason,...(x && {goal:x.id,root:x.root,stamp:x.stamp})});

function compatible(p,flow,key,provider) {
  const v=flow.versions.find(x=>x.key===key);
  return !!v && v.implementer===provider && ENGINE[p.kind]===p.engine &&
    (p.kind!=='task' || String(ENGINE.dev)===p.child) &&
    (!v.number || !!v.verified && v.engine===p.engine && v.dev===ENGINE.dev);
}

// 只读预匹配现有标准入口能够重建的派出参数。预算、期限和睡前答复不能凭正文猜。
export function preview(input, items, catalog) {
  const {workflow:kind,project,task,queued=false}=input;
  if (task.includes(FOOTER)) return {recommendation:null};
  const match=hash([hash(project),kind,task]);
  const flow=catalog[kind], selected=flow.versions[flow.selected];
  if (selected.acceptance && task.length+FOOTER.length+selected.acceptance.length>20000)
    return {recommendation:null};
  const p={handoff:true,autoloop:queued,night:queued,merge:kind==='dev'?true:undefined};
  const scope=scopeKey(match,ENGINE[kind],p,queued,'',[null,null,null],
    selected.acceptance?FOOTER+selected.acceptance:'');
  const hits=items.filter(x=>x.recommend && x.match===match && x.scope===scope);
  if (hits.length!==1) return {recommendation:null};
  const {id,next,to,rule,track,mode,proof}=hits[0];
  return {recommendation:{id,next,to,rule,track,mode,proof}};
}

function basis(trial,data) {
  const {id,plan:p,result:r,activation}=trial;
  if (p.mode==='case' || !activation || r.phase!=='closed' || r.outcome!=='limited' ||
      r.before.n!==SIZE || r.after.n!==SIZE || r.executions.length!==SIZE ||
      r.members.length!==SIZE || !sealsMatch(trial,true,r.members)) return null;
  const {match,scope,base,next,from,to,card,goal,kind,engine,child,track,rule,mode,method}=p;
  const flow=data.catalog[kind];
  if (!compatible(p,flow,base,from) || !compatible(p,flow,next,to) || current(flow)!==next) return null;
  const seen=[...activation.before,...r.members].map(m=>data.byId.get(m.id));
  if (seen.some(x=>!x?.valid || x.scope!==scope || x.handoffs || x.pending)) return null;
  const proof=hash([p,activation,signatures(seen),r.setup,r.executions,r.difference]);
  const costs=r.members.map(m=>data.byId.get(m.id));
  const limits={};
  for (const key of ['answers','resume','problems','duration',...Object.keys(r.after.cost)]) {
    limits[key]=Math.max(...costs.map(x=>value(x,key)));
  }
  return {id,match,scope,base,next,from,to,card,goal,kind,engine,child,track,rule,mode,method,proof,
    baseNumber:flow.versions.find(v=>v.key===base).number,nextNumber:flow.selected,
    limits,metric:p.metric,difference:r.difference,cut:r.members.at(-1),selection:hash(flow.selections)};
}

function value(x,key) {
  if (key==='duration') return x.end-x.start;
  return x[key] ?? x.cost[key];
}

function follows(p,x,key,actor,data) {
  return x.valid && x.version===key && x.provider===actor && x.scope===p.scope &&
    x.child===p.child && !x.handoffs && x.actors.length===1 && x.actors[0]===actor &&
    Number.isFinite(x.executedAt) && x.start<=x.executedAt && x.executedAt<=x.end &&
    data.units.get(x.root)?.source==='receipt';
}
const references=x=>({goal:x.id,root:x.root,stamp:x.stamp,at:x.executedAt,actors:x.actors,
  version:x.version,start:x.start,answers:x.answers,cost:x.cost});

async function inspect(p,data) {
  // 从改后组末位起，包含封账至决定之间的目标，不得通过推迟保留跳过反例。
  const rows=data.facts.filter(x=>!x.trial && x.match===p.match && order(x,p.cut)>0).sort(order);
  const applied=[];
  let waiting=false;
  for (const x of rows) {
    if (x.critical) return {stop:issue('risk',x),applied};
    if (x.scope!==p.scope || x.handoffs) return {stop:issue('scope',x),applied};
    if (x.state==='incomplete' && !x.end && data.at<x.start+DUE) {waiting=true;continue;}
    if (x.state!=='done' || !x.end || x.end>data.at || x.end-x.start>DUE)
      return {stop:issue('delivery',x),applied};
    if (!follows(p,x,p.next,p.to,data) || x.cost.unknownTime || x.cost.attemptsUnknown)
      return {stop:issue('execution',x),applied};
    const repeated=data.report.cards.some(c=>c.rule===p.rule && c.cases.some(y=>y.goal===x.id));
    const actual=references(x);
    if (p.mode==='practice') {
      // 「读到未知」本身不是同因复发。要检查这个改法是否真的补齐了同提交的说明。
      const src=timingSource(x,data);
      const receipt=src && await data.readSource(src.sha);
      const proof=src && checkTiming(src,receipt);
      if (!proof) {waiting=true;continue;}
      if (!x.unknown) {waiting=true;continue;}
      if (proof.explained!==x.unknown) return {stop:issue('repeat',x),applied};
      actual.behavior=proof.source;
    } else if (repeated) return {stop:issue('repeat',x),applied};
    // 单件超过该批最差值先停荐复查，不据此宣称因果。
    const over=Object.keys(p.limits).find(key=>value(x,key)>p.limits[key]);
    if (over) return {stop:{...issue('cost',x),field:over,actual:value(x,over),limit:p.limits[over]},applied};
    applied.push(actual);
  }
  return {applied,waiting};
}

// 选回后排除已经在途、排队和同毫秒已存在的目标。只核对第一件，不跳过偏离者。
export function checkpoint(p,data) {
  const flow=data.catalog[p.kind];
  if (!compatible(p,flow,p.base,p.from) || current(flow)!==p.base) return null;
  return {at:data.at,selection:hash(flow.selections),
    known:[...data.facts.map(x=>x.root),...data.view.pending.map(x=>x.request)].sort()};
}
function recovery(p,c,data) {
  const flow=data.catalog[p.kind];
  if (!compatible(p,flow,p.base,p.from)) return {status:'incompatible'};
  if (current(flow)!==p.base || hash(flow.selections)!==c.selection) return {status:'changed'};
  const known=new Set(c.known);
  const rows=data.facts.filter(f=>f.match===p.match && !f.trial && f.start>=c.at &&
    !known.has(f.root) && !known.has(data.units.get(f.root)?.request)).sort((a,b)=>a.start-b.start);
  const x=rows[0];
  if (!x) return {status:'selected'};
  // 同毫秒只记并列成员，编号只用于稳定指纹，不能决定谁先派出。
  if (rows[1]?.start===x.start) {
    const roots=rows.filter(r=>r.start===x.start).map(r=>r.root).sort();
    return {status:'ambiguous',start:x.start,count:roots.length,group:hash(roots)};
  }
  const status=!x.end ? 'pending' :
    x.end<=data.at && x.state==='done' && !x.critical && follows(p,x,p.base,p.from,data)
      ? (p.mode==='practice'?'sameVersion':'verified') : 'deviated';
  return {status,...references(x)};
}

export async function methodView(c,data) {
  data.units=new Map(data.view.units.map(u=>[u.root,u]));
  const options=[],items=[];
  for (const trial of data.trials) {
    if (c.items.has(trial.id)) continue;
    const p=basis(trial,data);
    if (!p || c.discarded.has(cardFor(trial.plan,data)?.key) || c.discarded.has(p.card) || [...c.items.values()].some(i=>!i.stop && i.plan.match===p.match)) continue;
    const state=await inspect(p,data);
    if (!state.stop && !state.waiting) options.push(p);
  }
  for (const saved of c.items.values()) {
    const {plan:p}=saved, flow=data.catalog[p.kind];
    const trial=data.trials.find(t=>t.id===p.id);
    const selected=current(flow);
    const info={...p,selected,selectedNumber:flow.selected,kept:saved.at,canRestore:compatible(p,flow,p.base,p.from)};
    let stop=saved.stop, applied=saved.applied, waiting=false;
    if (!stop) {
      const now=trial && basis(trial,data);
      if (!trial || trial.withdrawn) stop=issue('withdrawn');
      else if (hash(flow.selections)!==p.selection || selected!==p.next) stop=issue('selection');
      else if (trial.result.phase==='closed' && trial.result.outcome==='insufficient' &&
          data.byId.get(trial.plan.goal)?.pending) waiting=true;
      else if (!now || now.proof!==p.proof) stop=issue('evidence');
      if (!stop) {
        const state=await inspect(p,data);
        stop=state.stop;
        waiting ||= state.waiting;
        const missing=applied.find(x=>!state.applied.some(y=>y.root===x.root && hash(x)===hash(y)));
        if (missing && !stop) stop={reason:'changed',root:missing.root,goal:missing.goal,stamp:missing.stamp};
        if (!missing) applied=state.applied;
      }
    }
    const status=stop?'stopped':waiting?'waiting':applied.some(x=>x.start>=saved.at && !saved.known.includes(x.root))?'applied':'available';
    let checked=saved.check && recovery(p,saved.check,data);
    if (saved.checked?.status==='changed') checked=saved.checked;
    if (saved.checked?.root && checked?.root!==saved.checked.root ||
        ['verified','ambiguous'].includes(saved.checked?.status) && hash(checked)!==hash(saved.checked))
      checked={status:'changed',root:saved.checked.root};
    items.push({...info,status,applied,stop,recovery:checked,recommend:!stop && !waiting,recorded:!!saved.stop});
  }
  const cards=data.report.cards.map(card=>{
    const {key,method,track,rule,scope,count,other,change,counter,restore,cases}=card;
    const fact=data.byId.get(cases[0].goal);
    const matches=p=>belongs(card,p,data);
    const related=data.trials.filter(t=>!t.withdrawn && matches(t.plan));
    const item=items.findLast(i=>!i.stop && matches(i)) ?? items.findLast(matches);
    const prs=[...new Set(cases.flatMap(c=>c.items?.map(i=>Number(i.pr)).filter(n=>Number.isSafeInteger(n) && n>0)??[]))];
    const base=fact?.version && fact.version!=='legacy'?fact.version:null;
    const actor=fact?.provider;
    const draft=track==='flow' && base && fact.valid && !fact.trial && !fact.handoffs && !fact.critical &&
      compatible(fact,data.catalog[fact.kind],base,actor) ? change : null;
    const phase=c.discarded.has(key)?'discarded':item?.status ??
      (options.some(matches)?'ready':related.some(t=>t.plan.mode==='case')?'case':'candidate');
    return {key,method,track,rule,count,active:!!item && !item.stop,other:other.length,kind:scope.kind,host:scope.host,version:scope.version,
      base,engine:scope.engine,actor,prs,draft:phase==='candidate'?draft:null,goals:cases.map(x=>x.goal),change,counter,restore,phase,
      anchor:fact?.root,project:scope.project};
  });
  const evidence=hash([data.evidence,data.revision,options,items,cards]);
  return {asOf:data.at,revision:c.revision,evidence,options,items,cards,history:c.history};
}
