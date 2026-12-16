// 试验不改变任务。日检与显式登记串行，手动查看只重算。每次写入只取一份 T3 快照。
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { hash, journal } from './journal.mjs';
import { formatBeijingDate } from './public/time.js';
import { attributes } from './comparison-facts.mjs';
import { start, activate, assigned, measure, evaluate, choices } from './comparison-plan.mjs';

const digest = s => typeof s==='string' && /^[a-f0-9]{64}$/.test(s);
const reference = s => typeof s==='string' && /^[a-zA-Z0-9_-]{1,80}$/.test(s);
const keys = (input,want) => Object.keys(input).sort().join(',')===want.slice().sort().join(',');
const nowDay = t => formatBeijingDate(t);
function inputShape(x) {
  if (!x || !reference(x.request) || !digest(x.evidence) || !(x.revision==='initial'||digest(x.revision))) return false;
  const common=['request','revision','evidence','action'];
  if (x.action==='start') return digest(x.card) && digest(x.goal) &&
    keys(x,common.concat('card','goal','mode','metric',...(x.mode==='versions'?['next']:[])));
  return ['activate','measure','withdraw'].includes(x.action) && digest(x.id) &&
    keys(x,common.concat('id',...(x.action==='measure'?['goal']:[])));
}

export function createComparisons({dir,receipts,now,HttpError,candidates,catalog}) {
  const fail=(status,code,msg)=>{throw new HttpError(status,code,msg);};
  const invalid=()=>fail(500,'COMPARISONS_DAMAGED','对照记录不完整，请保留原件并核对');
  const stale=()=>fail(409,'COMPARISONS_CHANGED','依据、实施凭据或阶段不匹配，请重新核对');
  const log=journal({dir,now,stale,invalid,recoverable:true,
    writeError:()=>fail(500,'COMPARISONS_WRITE','未能确认对照记录已保存'),
    initial:()=>({items:new Map(),requests:new Map(),days:new Set()}),
    apply(c,{event:e,checksum}){
      if (e.v!==1 || checksum!==hash([c.revision,e]) || !Number.isSafeInteger(e.asOf) ||
          !(e.asOf<=Date.parse(e.at))) invalid();
      if (e.action==='daily') {
        if (e.day!==nowDay(e.asOf) || e.day!==nowDay(e.at) || c.days.has(e.day)) invalid();
        c.days.add(e.day);
      } else {
        if (!reference(e.request) || !digest(e.fingerprint) || c.requests.has(e.request)) invalid();
        c.requests.set(e.request,e.fingerprint);
        if (e.action==='start') {
          if (c.items.has(e.id) || !digest(e.plan.card) || e.id!==hash([e.request,e.plan]) ||
            e.asOf!==e.plan.at) invalid();
          c.items.set(e.id,{id:e.id,plan:e.plan,measures:new Map(),history:[]});
        } else {
          const item=c.items.get(e.id);
          if (!item || item.withdrawn || e.asOf<item.plan.at) invalid();
          if (e.action==='withdraw') item.withdrawn=e.asOf;
          else if (e.action==='activate' && !item.activation && e.activation.at===e.asOf) item.activation=e.activation;
          else if (e.action==='measure' && !item.measures.has(e.measurement.goal) &&
              e.measurement.at===e.asOf && digest(e.measurement.proof.source))
            item.measures.set(e.measurement.goal,e.measurement);
          else invalid();
        }
      }
      for (const {id,result} of e.updates) {
        const item=c.items.get(id);
        if (!item || item.withdrawn || !['limited','insufficient','flat','worse'].includes(result.outcome)) invalid();
        item.last=result;
        item.history.push({asOf:e.asOf,result});
      }
      c.count++;
      c.revision=checksum;
    }});

  let error='',retry=0,dayDone;
  async function readSource(sha, strict) {
    if (!/^[a-f0-9]{40}$/.test(sha)) return null;
    try { return JSON.parse(await readFile(join(receipts,sha+'.json'),'utf8')); }
    catch (error) { if (strict) throw error; return null; }
  }
  async function load(cycle,active) {
    const [{view,snapshot,report,asOf:at},versions]=await Promise.all([candidates.forComparisons(cycle),catalog()]);
    // 个案只重验其原始目标，同版和异版对照才遍历完整批次。
    const only=active?.every(i=>i.plan.mode==='case') ? new Set(active.map(i=>i.plan.goal)) : null;
    const data={...attributes(view,snapshot,report,versions,only),at,report,catalog:versions,
      readSource:sha=>readSource(sha,!!active)};
    data.byId=new Map(data.facts.map(f=>[f.id,f]));
    if (active) return data;
    data.options=choices(data);
    data.evidence=hash([view.evidence,view.revision,versions.revision,report.cards.map(x=>x.key),data.facts]);
    return data;
  }
  async function render(c,data) {
    const trials=[];
    for (const item of c.items.values()) {
      const {id,plan,activation,history,withdrawn}=item;
      const result=withdrawn?{phase:'withdrawn',reason:'仅停止跟踪，原工作方法和历史保留'}:await evaluate(item,data);
      trials.push({id,plan,activation,history,withdrawn,result,
        assigned:withdrawn?[]:assigned(item,data).map(x=>x.id)});
    }
    return {revision:c.revision,asOf:data.at,evidence:data.evidence,options:data.options,
      trials,days:[...c.days].slice(-7),error};
  }
  const read=async()=>render(await log.read(),await load({}));
  async function publish(c,event) {
    await log.append(c,event);
    const saved=await log.read();
    if (saved.revision!==c.revision) stale();
    return saved;
  }
  async function change(x) {
    if (!inputShape(x)) fail(400,'COMPARISONS_INPUT','请核对操作、请求号和当前依据');
    const c=await log.read();
    const fingerprint=hash(Object.entries(x).sort(([a],[b])=>a.localeCompare(b)));
    const prior=c.requests.get(x.request);
    if (prior ? prior!==fingerprint : x.revision!==c.revision) stale();
    const data=await load({});
    if (prior) return render(c,data);
    if (data.evidence!==x.evidence) stale();
    const event={v:1,request:x.request,fingerprint,action:x.action,asOf:data.at,updates:[]};
    let item;
    if (x.action==='start') {
      event.plan=start(x,data,stale);
      if ([...c.items.values()].some(i=>!i.withdrawn && i.plan.match===event.plan.match)) stale();
      event.id=hash([x.request,event.plan]);
      item={plan:event.plan,measures:new Map()};
    } else {
      event.id=x.id;
      const saved=c.items.get(x.id);
      if (!saved || saved.withdrawn || saved.plan.at>data.at) stale();
      item={...saved,measures:new Map(saved.measures)};
      if (x.action!=='withdraw') {
        const current=await evaluate(item,data);
        if (['paused','closed','measured'].includes(current.phase)) stale();
        if (x.action==='activate') event.activation=item.activation=activate(item,data,current,stale);
        else {
          event.measurement=await measure(item,x.goal,data,stale);
          item.measures.set(x.goal,event.measurement);
        }
      }
    }
    if (x.action!=='withdraw') event.updates.push({id:event.id,result:await evaluate(item,data)});
    const saved=await publish(c,event);
    dayDone=undefined;
    return render(saved,data);
  }

  async function daily(cycle) {
    const t=now().getTime(),day=nowDay(t);
    if (dayDone===day || t<retry) return;
    try {
      const c=await log.read({finishPending:true});
      const active=[...c.items.values()].filter(x=>!x.withdrawn);
      if (active.length && !c.days.has(day)) {
        const data=await load(cycle,active);
        const updates=[];
        for (const item of active) {
          const result=await evaluate(item,data);
          if (hash(item.last)!==hash(result)) updates.push({id:item.id,result});
        }
        await cycle.published;
        if (nowDay(data.at)!==day || nowDay(now())!==day) stale();
        await publish(c,{v:1,action:'daily',day,asOf:data.at,updates});
      }
      error='';dayDone=day;
    } catch {
      error='对照日检未能确认完成，保留原记录，稍后重试';
      retry=now().getTime()+900_000;
    }
  }
  let queue=Promise.resolve();
  function serial(fn) {
    const job=queue.then(fn);
    queue=job.catch(()=>{});
    return job;
  }
  // 与登记、撤回和日检串行。原始快照只在本机计算中使用，不并入对照接口。
  function forMethods(cycle, use, needed) {
    return serial(async()=>{
      const state=needed && await needed();
      if (needed && !state) return;
      const c=await log.read(), data=await load(cycle);
      const {trials}=await render(c,data);
      return use({...data, trials, view:cycle.view, revision:c.revision},state);
    });
  }
  return {forMethods,list:()=>serial(read),change:x=>serial(()=>change(x)),daily:cycle=>serial(()=>daily(cycle))};
}
