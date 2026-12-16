// 只记本机明确选择和复核差异。没有写版本、派单或更改托管的依赖。
import { hash, journal } from './journal.mjs';
import { formatBeijingDate as dayOf } from './public/time.js';
import { methodView, checkpoint, preview } from './method-evidence.mjs';

const digest=x=>typeof x==='string' && /^[a-f0-9]{64}$/.test(x);
const reasons={keep:['evidence'],discard:['cost','risk','scope','unneeded'],stop:['cost','risk','scope','unneeded'],restore:['revert']};
const fields=(x,names)=>Object.keys(x).sort().join(' ')===names;
const ref=x=>typeof x==='string' && /^[a-zA-Z0-9_-]{1,80}$/.test(x);
const valid=x=>x && fields(x,'action evidence id reason request revision') && ref(x.request) &&
  digest(x.id) && digest(x.evidence) && (x.revision==='initial' || digest(x.revision)) &&
  typeof x.action==='string' && Object.hasOwn(reasons,x.action) && reasons[x.action].includes(x.reason);

export function createMethods({dir,now,HttpError,comparisons}) {
  const fail=(code,status,msg)=>{throw new HttpError(status,code,msg);};
  const invalid=()=>fail('METHODS_DAMAGED',500,'方法记录不完整，请保留原件并核对');
  const stale=()=>fail('METHODS_CHANGED',409,'方法、依据或选用已经变化，请重新核对');
  const bad=()=>fail('METHODS_INPUT',400,'请核对方法、操作和依据');
  const log=journal({dir,now,invalid,stale,recoverable:true,
    writeError:()=>fail('METHODS_WRITE',500,'方法记录未能确认保存'),
    initial:()=>({items:new Map(),discarded:new Set(),requests:new Map(),days:new Set(),history:[]}),
    apply(c,{event:e,checksum}) {
      if (e.v!==1 || hash([c.revision,e])!==checksum || !Number.isSafeInteger(e.asOf) ||
          !(e.asOf<=Date.parse(e.at)) || e.asOf<(c.latest??0)) invalid();
      c.latest=e.asOf;
      const {id,action,reason,asOf}=e;
      const saved=c.items.get(id);
      if (action==='daily') {
        if (dayOf(e.at)!==e.day || dayOf(asOf)!==e.day || c.days.has(e.day)) invalid();
        c.days.add(e.day);
      } else {
        if (!digest(id) || !ref(e.request) || !Object.hasOwn(reasons,action) || !reasons[action].includes(reason) ||
            !digest(e.fingerprint) || c.requests.has(e.request)) invalid();
        c.requests.set(e.request,e.fingerprint);
        if (action==='keep') {
          if (saved || e.plan.id!==id || !digest(e.plan.proof) || c.discarded.has(e.plan.card)) invalid();
          c.items.set(id,{plan:e.plan,at:asOf,known:e.known,applied:[]});
        } else if (action==='discard') {
          if (c.discarded.has(id)) invalid();
          c.discarded.add(id);
        } else if (action==='stop') {
          if (!saved || saved.stop) invalid();
          saved.stop={...(e.counter ?? {reason}),at:asOf};
        } else {
          if (!saved?.stop || e.check.at!==asOf || !digest(e.check.selection)) invalid();
          saved.check=e.check;
          saved.checked=undefined;
        }
        c.history.push({id,action,reason,asOf,source:'local',request:e.request});
      }
      for (const update of e.updates) {
        const item=c.items.get(update.id);
        if (!item) invalid();
        if (update.applied) item.applied=update.applied;
        if (update.stop) {
          if (item.stop) invalid();
          item.stop={...update.stop,at:asOf};
          c.history.push({id:update.id,action:'stop',...item.stop,asOf,source:'check'});
        }
        if (update.recovery) {
          if (!item.check) invalid();
          item.checked=update.recovery;
          c.history.push({id:update.id,action:'check',asOf,source:'check',...item.checked});
        }
      }
      c.revision=checksum;
      c.count++;
    }});
  let error='',retry=0,done;
  async function publish(c,e) {
    await log.append(c,e);
    const saved=await log.read();
    if (saved.revision!==c.revision) stale();
    return saved;
  }
  const render=async(c,data)=>{
    if (data.at<c.latest) stale();
    const v=await methodView(c,data);
    return {...v,days:[...c.days].slice(-7),error};
  };
  function updates(c,v) {
    const changes=[];
    for (const row of v.items) {
      const i=c.items.get(row.id), patch={id:row.id};
      if (!i.stop && row.stop) patch.stop=row.stop;
      if (hash(row.applied)!==hash(i.applied)) patch.applied=row.applied;
      if (row.recovery && hash(row.recovery)!==hash(i.checked??null)) patch.recovery=row.recovery;
      if (Object.keys(patch).length>1) changes.push(patch);
    }
    return changes;
  }
  async function change(input,data) {
    if (!valid(input)) bad();
    const c=await log.read(), {action,id,reason,request}=input;
    const fingerprint=hash([action,id,reason,request,input.revision,input.evidence]);
    const prior=c.requests.get(request);
    if (prior) {
      if (prior!==fingerprint) stale();
      return render(c,data);
    }
    if (input.revision!==c.revision || data.at<c.latest) stale();
    const view=await render(c,data);
    if (view.evidence!==input.evidence) stale();
    const row=view.items.find(x=>x.id===id);
    const e={v:1,asOf:data.at,action,id,reason,request,fingerprint,updates:updates(c,view)};
    if (action==='keep') {
      const p=view.options.find(x=>x.id===id);
      if (!p) stale();
      e.plan=p;
      e.known=data.facts.map(x=>x.root);
    } else if (action==='discard') {
      const card=view.cards.find(x=>x.key===id);
      if (!card || c.discarded.has(id) || view.items.some(x=>x.method===card.method && !x.stop)) stale();
      e.method=card.method;
    } else if (action==='stop') {
      if (!row || row.recorded) stale();
      // 同次发现的反证优先归档，保留主动停止的理由。
      const patch=e.updates.find(x=>x.id===id);
      if (patch?.stop) {
        e.counter=patch.stop;
        delete patch.stop;
      }
    } else {
      if (!row?.recorded || row.recovery && !['changed','deviated'].includes(row.recovery.status)) stale();
      e.check=checkpoint(row,data);
      const old=c.items.get(id).check;
      if (!e.check || old && old.selection===e.check.selection) stale();
      e.updates=e.updates.filter(x=>x.id!==id);
    }
    const saved=await publish(c,e);
    done=undefined;
    return render(saved,data);
  }

  async function daily(cycle) {
    const time=now().getTime(),day=dayOf(time);
    if (done===day || time<retry) return;
    try {
      await comparisons.forMethods(cycle,async (data,c)=>{
        const view=await render(c,data);
        await cycle.published;
        if (dayOf(data.at)!==day || dayOf(now())!==day || data.at<c.latest) stale();
        await publish(c,{v:1,action:'daily',asOf:data.at,day,updates:updates(c,view)});
      },async()=>{
        const c=await log.read({finishPending:true});
        return !c.days.has(day) && [...c.items.values()].some(i=>!i.stop || i.check) && c;
      });
      error='';done=day;
    } catch {
      error='方法复查未能确认完成，稍后重试';
      retry=now().getTime()+900_000;
    }
  }
  return {
    list:()=>comparisons.forMethods({},async data=>render(await log.read(),data)),
    change:x=>comparisons.forMethods({},data=>change(x,data)),
    match:x=>comparisons.forMethods({},async data=>{
      if (!x || !['project task workflow','project queued task workflow'].some(ns=>fields(x,ns)) ||
          !['dev','task'].includes(x.workflow) || ('queued' in x && typeof x.queued!=='boolean') ||
          ![x.task,x.project].every(s=>typeof s==='string' && s.trim() && s.trim()===s && s.length<=20000)) bad();
      const v=await render(await log.read(),data);
      return preview(x,v.items,data.catalog);
    }),daily};
}
