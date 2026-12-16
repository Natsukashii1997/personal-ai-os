// 先冻结可比条件，再看实际改变。对照阶段只接受有核验器的单一变量。
import { hash } from './journal.mjs';
import { trialProof } from './standards.mjs';
import { compare, investment, batch, SIZE, WINDOW, DUE, FOLLOW } from './comparison.mjs';
import { timingSource, checkTiming } from './comparison-facts.mjs';

const order = (a,b) => a.start-b.start || a.id.localeCompare(b.id);
const policy = hash([4,SIZE,WINDOW,DUE,FOLLOW,'job-time-v1','implementer-v1']);
const mark = x => ({id:x.id,start:x.start,stamp:x.stamp});
const same = (x,s) => x?.start===s.start && (s.stamp===null || x.stamp===s.stamp);
const siblings = (plan,data) => data.facts.filter(x => x.match===plan.match && !x.trial).sort(order);
const option = v => ({key:v.key,provider:v.implementer,number:v.number});

export function choices(data) {
  const out=[];
  for (const card of data.report.cards) for (const {goal} of card.cases) {
    const x=data.byId.get(goal);
    if (!x?.valid || !x.version || x.trial) continue;
    const versions=data.catalog[x.kind].versions;
    const base=versions.find(v=>v.key===x.version);
    const alternatives=base && base.implementer===x.provider ? versions.filter(v=>
      v.key!==base.key && v.implementer!==x.provider && v.acceptance===base.acceptance &&
      (!v.number || v.verified && v.engine===x.engine && (x.kind!=='task' || String(v.dev)===x.child))) : [];
    const src=card.rule==='checks' && timingSource(x,data);
    if (src || alternatives.length) out.push({card:card.key,method:card.method,goal,track:card.track,rule:card.rule,
      timing:src ? src.sha : null,base:x.version,alternatives:alternatives.map(option)});
  }
  return out;
}

// 推广目标版本的前置试跑独立列账。不能按试验登记日截掉，也不能算入日常交付件数。
function preparation(p,data) {
  if (p.mode!=='versions' || p.next==='builtin') return null;
  const v=data.catalog[p.kind].versions.find(x=>x.key===p.next);
  if (!v?.verified || !v.trials.length) return {missing:1,cost:null};
  const trials=data.facts.filter(x=>x.trial && x.kind===p.kind);
  const found=[];
  for (const t of v.trials) {
    const rows=trials.filter(x=>data.nodes.get(x.root).run.input.id===t.id);
    if (rows.length!==1) continue;
    const x=rows[0], r=data.nodes.get(x.root).run;
    if (x.engine!==v.engine || x.state==='unverified' || !x.end || x.end>p.at ||
        trialProof(r.input)!==t.digest || x.cost.unknownTime || x.cost.attemptsUnknown ||
        (t.id===v.verified.id && (x.root!==v.verified.runId || x.state!=='done' ||
          !(x.end<=Date.parse(v.verified.at) && Date.parse(v.verified.at)<=p.at)))) continue;
    found.push(x);
  }
  const missing=v.trials.length-found.length;
  return {count:v.trials.length,missing,verified:hash(v.verified),members:found.map(mark),
    critical:found.some(x=>x.critical),cost:missing?null:investment(found)};
}

export function start(input,data,stale) {
  const {card,goal,mode,metric,next}=input;
  const choice=data.options.find(o=>o.card===card && o.goal===goal);
  const target=choice?.alternatives.find(v=>v.key===next);
  if (!choice || !['case','practice','versions'].includes(mode)) stale();
  if (mode==='versions' ? !target || !['fixes','answers','returned'].includes(metric)
      : !choice.timing || metric!=='unresolved' || next!==undefined) stale();
  const x=data.byId.get(goal);
  const plan={policy,mode,metric,minimum:1,card,method:choice.method,goal,track:choice.track,rule:choice.rule,
    anchor:mark(x), match:x.match, scope:x.scope, base:x.version, next:target?.key ?? x.version,
    from:x.provider,to:target?.provider ?? x.provider,kind:x.kind,engine:x.engine,child:x.child,
    at:data.at, deadline:data.at+WINDOW, due:DUE, follow:FOLLOW, size:mode==='case'?1:SIZE};
  // 首次登记前已有的连续同范围目标。未成熟与失败都占位置。
  const prior=siblings(plan,data).filter(v=>v.scope===plan.scope && v.start<=data.at);
  const base=mode==='case'?[x]:prior.slice(-SIZE);
  // 未完成目标先固定位置，不把其正常结束误当成历史篡改。激活时全部冻结。
  const initial=base.map(v=>v.end==null ? {...mark(v),stamp:null} : mark(v));
  return {...plan,initial,known:siblings(plan,data).map(v=>v.id)};
}

function oldRows(plan,data) {
  const before=plan.initial.map(s=>data.byId.get(s.id)).filter(Boolean);
  const fresh=batch(siblings(plan,data),plan.at,plan.known,plan.deadline);
  return [...before,...fresh].slice(0,SIZE);
}

// 使用刚刚核对为 ready 的同一组和同一份快照，不重选样本。
export function activate(item,data,current,stale) {
  if (current.phase!=='ready' || item.activation) stale();
  return {at:data.at, before:current.members, known:siblings(item.plan,data).map(x=>x.id), until:data.at+WINDOW};
}

export function assigned(item,data) {
  const {activation:a,plan:p}=item;
  if (p.mode==='case') return [data.byId.get(p.goal)].filter(Boolean);
  return a ? batch(siblings(p,data),a.at,a.known,a.until) : [];
}

export async function measure(item,goal,data,stale) {
  const fact=assigned(item,data).find(v=>v.id===goal);
  if (item.plan.mode==='versions' || !fact || item.measures.has(goal) ||
      data.at >= (item.activation?.until ?? item.plan.deadline) ||
      fact.scope!==item.plan.scope || fact.version!==item.plan.base) stale();
  const src=timingSource(fact,data);
  const proof=src && checkTiming(src,await data.readSource(src.sha));
  if (!proof) stale();
  return {goal,at:data.at,stamp:fact.stamp,proof};
}

function oneCase(p,x,m) {
  const proof=m?.proof;
  const before={n:1,value:x.unknown,delivered:1,cost:x.cost,answers:x.answers};
  const after=proof?{...before,value:x.unknown-proof.explained}:null;
  return {before,after,difference:proof?.explained ?? null,
    outcome:!proof?'insufficient':proof.explained>=p.minimum?'limited':'flat',
    reason:!proof?'尚未核对同一提交的检查作业':proof.explained?
      '仅此个案能核实作业已先结束。等待原因、可省时间和后续交付效果仍未知。':
      '没有新增能明确判定发生在作业完成后的查询',proof:proof ?? null};
}

// 封账后不能补位。核对每次封账，防止历史上后一次快照掩盖第一次封账的缺件。
export function sealsMatch(item,activated,members) {
  const matches=r=>r?.phase!=='closed' || (r.activated===activated &&
    r.members?.length===members.length && r.members.every((m,i)=>m.id===members[i].id &&
      m.start===members[i].start && m.stamp===members[i].stamp));
  return matches(item.last) && (item.history ?? []).every(h=>matches(h.result));
}

export async function evaluate(item,data) {
  const {plan:p,activation:a,measures,last}=item;
  const paused=reason=>({phase:'paused',outcome:'insufficient',reason});
  if (last?.phase==='paused') return last;
  const current=data.report.cards.some(c=>c.method===p.method && c.cases.some(x=>x.goal===p.goal));
  if (!current || p.policy!==policy || !same(data.byId.get(p.goal),p.anchor)) return paused('原候选依据或规则变化，保留历史，需重新登记');
  const before=a ? a.before.map(s=>data.byId.get(s.id)).filter(Boolean) : oldRows(p,data);
  const after=assigned(item,data);
  const frozen=a?.before ?? p.initial;
  if (frozen.some(s=>!same(data.byId.get(s.id),s))) return paused('原始基准已变化');
  for (const [goal,m] of measures) {
    const x=data.byId.get(goal), src=timingSource(x,data);
    if (!src || x.stamp!==m.stamp || !after.includes(x) ||
        hash(checkTiming(src,await data.readSource(src.sha)))!==hash(m.proof)) return paused('实施回执或交付原件已变化');
  }
  if (p.mode==='case') {
    const m=measures.get(p.goal);
    return {phase:m?'measured':data.at>=p.deadline?'closed':'waiting',
      ...oneCase(p,after[0],m), executedAt:m?.at ?? null};
  }

  // 首次日检锁定已经入组的编号。未成熟的进展可以继续，发布结论后出现迟到成本或新的反例需重审。
  const group=a ? after : before;
  const members=group.map(mark);
  if (!sealsMatch(item,!!a,members) || (last?.activated===!!a &&
      last.members?.some((s,i)=>s.id!==members[i]?.id || s.start!==members[i].start)))
    return paused('已有组员消失、顺序变化或封账后出现更正');
  const until=a?.until ?? p.deadline;
  const setup=preparation(p,data);
  if (last?.setup?.cost && hash(last.setup)!==hash(setup)) return paused('核准试跑原件发生变化');
  const meta={members,activated:!!a,setup,until};
  const changed=x=>({...x,valid:x.valid && x.scope===p.scope && x.child===p.child &&
    (p.mode==='versions'||x.version===p.base && x.provider===p.from &&
      x.actors.length===1 && x.actors[0]===p.from),proof:measures.get(x.id)?.proof});
  const result=compare(p,before.map(changed),after.map(changed),data.at,setup);
  if (!a) {
    const ready=before.length===SIZE && !result.before.immature && !result.before.unknown &&
      before.every(x=>changed(x).valid && x.version===p.base && x.provider===p.from &&
        x.actors.length===1 && x.actors[0]===p.from) && result.before.delivered>0;
    return {...meta,...result,phase:data.at>=until?'closed':ready?'ready':'baseline',
      reason:data.at>=until?'基准期结束，未开启改后组':ready?'已具备基准，待登记下一批':'积累同范围的成熟旧法基准'};
  }
  if (result.outcome==='limited' && data.byId.get(p.goal).pending)
    Object.assign(result,{outcome:'insufficient',reason:'同范围还有待核对的请求'});
  const sealed=after.length===SIZE || data.at>=until;
  return {...meta,...result,phase:sealed && !result.after.immature?'closed':'observing',
    executions:after.filter(x=>p.mode==='practice'?measures.has(x.id):x.version===p.next &&
      x.provider===p.to && x.actors.length===1 && x.actors[0]===p.to && Number.isFinite(x.executedAt))
      .map(x=>({id:x.id,at:measures.get(x.id)?.at ?? x.executedAt,proof:measures.get(x.id)?.proof ?? null}))};
}
