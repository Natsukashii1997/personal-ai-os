import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkbenchServer } from '../workbench/server.mjs';
import { readT3 } from '../workbench/t3-db.mjs';
import { at, devRun, makeT3Db } from './helpers/t3-db.mjs';
import { CHROME, openPage } from './helpers/chrome.mjs';

const skip = CHROME || process.env.CI ? false : '本机没有 Chrome';

const stopped = (over = {}) => devRun({
  id: 'root', key: 'dev/job/', version: 8, status: 'stopped',
  input: { ...devRun().input, id: 'job', task: '私人任务', merge: true, fixes: 2 },
  result: null, prs: [], steps: [['impl-0', 'agent', at('0:01'), at('0:02'),
    { summary: '私人概要', blocked: '额度不足，私人回信', prUrl: '' }, { who: 'claude' }]], ...over,
});
async function fixture(t, runs) {
  const dir = await mkdtemp(join(tmpdir(), 'recovery-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = makeT3Db(join(dir, 'db'), { runs });
  const reads = { count: 0, external: 0 };
  const reject = () => { reads.external++; assert.fail('不得派出、访问远端或通知'); };
  const s = createWorkbenchServer({ homeDir: dir, dataDir: dir, now: () => new Date(at('7:00')),
    readDb(fn) { reads.count++; return readT3(file, fn); },
    runT3: reject, sendFeishu: reject, github: { prs: reject, issues: reject } });
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  t.after(() => { s.close(); assert.equal(reads.external, 0); });
  return { api: s.api, url: 'http://127.0.0.1:' + s.address().port + '/recovery', file, dir, reads };
}

const tick = i => at('0:'+i);
const step = (name,i,value,kind='step',extra={}) => [name,kind,tick(i),tick(i+1),value,extra];
const choose = (n,i,avail,waitMs=0,stop='') =>
  step('impl-avail-'+n,i,{avail,who:avail[0]??'',waitMs,stop});
const call = (n,i,who,failed=false) => step('impl-'+n,i,failed?null:{blocked:'私人回信，额度不足'},'agent',
  {who,failed:failed?'私人错误':null});
const first = () => [choose(0,0,['claude','antigravity','codex']),call(0,1,'claude',true),step('impl-0-quota',2,false)];
const second = () => [choose(1,3,['antigravity','codex']),call(1,4,'antigravity')];

test('失败后按顺序换家，第二家正常交回受阻就停。两次调用不能算恢复交付',async t=>{
  const {api,reads}=await fixture(t,[stopped({steps:[...first(),...second()]})]);
  const d=await api.recovery();
  assert.equal(reads.count,1);
  assert.deepEqual(d.events.map(e=>[e.expected,e.actual,e.agree]),[['continue','continue',true],['stop','stop',true]]);
  assert.equal(d.events[0].who,'antigravity');
  assert.equal(d.events[0].used,1);
  assert.equal(d.events[1].cause,'blocked');
  assert.equal(d.total.agents,2);
});
test('取值只预测下一步，派出缺失、错家、错时或有额外调用都不报吻合',async t=>{
  for(const tail of [[second()[0]], [second()[0],call(1,4,'codex')],[second()[0],call(1,3,'antigravity')],
    [second()[0],call(2,4,'antigravity')],[call(1,4,'antigravity')],[choose(1,3,['claude']),call(1,4,'claude')]]){
    const {api}=await fixture(t,[stopped({steps:[...first(),...tail]})]);
    const e=(await api.recovery()).events[0];
    assert.equal(e.agree,false);
    if(tail[0][0]==='impl-avail-1' && tail[0][4].who==='antigravity') assert.equal(e.expected,'continue');
  }
  const {api}=await fixture(t,[stopped({steps:[choose(0,0,['claude']),call(0,1,'claude'),...second()]})]);
  assert.equal((await api.recovery()).events[0].agree,false);
});
test('只读 GET 并发、重复回读和缺库，绝不重派或补写', async t=>{
  const {dir,file,url,reads}=await fixture(t,[stopped({steps:[...first(),...second()]})]);
  const before=await readFile(file), names=await readdir(dir);
  const requests=await Promise.all([fetch(url),fetch(url)]);
  assert.equal(requests[0].status,200);
  assert.equal(requests[0].headers.get('cache-control'),'no-store');
  const text=await requests[0].text();
  assert.equal(text,await requests[1].text());
  assert.match(text,/恢复核对/);
  assert.doesNotMatch(text,/私人|<script|<form|https?:/);
  assert.equal(reads.count,2);
  assert.ok((await fetch(url,{method:'POST'})).status>=400);
  assert.deepEqual(await readFile(file),before);
  assert.deepEqual(await readdir(dir),names);
  await writeFile(file,'私人内容');
  assert.equal((await fetch(url)).status,503);
});

test('额度命中可重新选择同一家，需有界睡眠和醒后新取值',async t=>{
  const steps=first();
  steps[2][4]=true;
  steps.push(choose(1,3,[],60000),step('impl-quota-wait-1',4,null,'sleep'),choose(2,5,['claude']),call(2,6,'claude'));
  const {api}=await fixture(t,[stopped({steps})]);
  const d=await api.recovery();
  assert.deepEqual(d.events.map(e=>e.actual),['wait','continue','stop']);
  assert.deepEqual(d.events.map(e=>e.used),[1,1,2]);
  assert.equal(d.events[1].who,'claude');
  for(const mutate of [x=>x.splice(4,1),x=>x[4][3]=tick(4),x=>x[3][4].waitMs=1800001,x=>x[5][4].avail=[],
    x=>x[5][4].who='codex',x=>x[2][4]=null]){
    const copy=structuredClone(steps);mutate(copy);
    const bad=await fixture(t,[stopped({steps:copy})]);
    assert.ok(!(await bad.api.recovery()).events.some(e=>e.agree&&e.actual==='continue'));
  }
});

test('三次同阶段调用后停止，额度命中也不能换到第四次；截止与停班只认对应取值',async t=>{
  const steps=[];
  for(let i=0;i<3;i++) steps.push(choose(i,i*3,['claude']),call(i,i*3+1,'claude',true),step('impl-'+i+'-quota',i*3+2,true));
  steps.push(choose(3,9,['claude']));
  const {api}=await fixture(t,[stopped({steps})]);
  const d=await api.recovery();
  assert.deepEqual(d.events.map(x=>x.actual),['continue','continue','stop']);
  assert.equal(d.events.at(-1).used,3);
  const more=await fixture(t,[stopped({steps:[...steps,call(3,10,'claude')]})]);
  assert.equal((await more.api.recovery()).events[2].agree,false);
  for(const [until,want] of [[tick(3),true],[tick(4),true],[tick(10),false],[null,false]]){
    const run=stopped({steps:[...first(),choose(1,3,[],0,'已到当班截止时间')]});
    run.input.until=until;
    const stop=await fixture(t,[run]);
    assert.equal((await stop.api.recovery()).events[0].agree,want);
  }
});

test('无候补时跨越截止或等待超过六小时不能确认，原流程停班不能靠原话推断',async t=>{
  const run=stopped({steps:[choose(0,0,[],60000),step('impl-quota-wait-0',1,null,'sleep')]});
  run.input.until=at('0:0.5');
  const {api}=await fixture(t,[run]);
  assert.ok(!(await api.recovery()).events[0].agree);
  const waits=[];
  for(let n=0;n<13;n++) waits.push(choose(n,n*31,[],1800000),['impl-quota-wait-'+n,'sleep',tick(n*31+1),tick(n*31+31),null]);
  const other=await fixture(t,[stopped({steps:waits,to:tick(410)})]);
  const v=await other.api.recovery();
  assert.equal(v.events.filter(e=>e.agree).length,12);
  assert.equal(v.events[12].agree,false);
  const only=await fixture(t,[stopped({steps:[choose(0,0,[],0,'夜班已停班')]})]);
  assert.ok(!(await only.api.recovery()).events[0].agree);
});

test('审查候补仍排除参与过实现的人，包括历史续办人员',async t=>{
  for (const [who,want] of [['claude',false],['codex',false],['antigravity',true]]) {
    const steps=[step('impl-0',0,{},'agent',{who:'claude'}),
      step('review-0-avail-0',1,{who,avail:[who],waitMs:0,stop:''}),
      step('review-0-0',2,null,'agent',{who,failed:'失败'}),step('review-0-0-quota',3,false),
      step('review-0-avail-1',4,{who:'',avail:[],waitMs:0,stop:''})];
    const r=stopped({steps});r.input.resume={touched:['codex']};
    const {api}=await fixture(t,[r]);
    assert.equal((await api.recovery()).events[0].agree,want);
  }
});

test('旧版固定实现候补和不认识的版本分开，旧版不套用新版预算',async t=>{
  for (const [version,who,agree] of [[2,'antigravity',true],[2,'codex',false],[9,'antigravity',false]]) {
    const r=stopped({version,steps:[step('impl',0,null,'agent',{who:'claude',failed:'失败'}),
      step('impl-fallback',1,{},'agent',{who})]});
    const {api}=await fixture(t,[r]);
    assert.equal((await api.recovery()).events[0].agree,agree);
  }
});

for (const [width,height] of [[1440,900],[1280,800]]) test('恢复核对展开、刷新、重开与错态 · '+width,{ skip },async t=>{
  const {url,file,reads}=await fixture(t,[stopped({steps:[...first(),...second()]})]);
  const p=await openPage(t,{width,height});
  const open=async()=>{
    await p.go(url,"!!document.querySelector('article summary')");
    await p.run('document.fonts.ready.then(()=>true)');
    assert.ok(await p.run('document.documentElement.scrollWidth<=innerWidth'));
    assert.ok(!await p.has('script,button,input,form'));
  };
  await open();await p.click('article summary');
  assert.ok(await p.has('article details[open]'));
  assert.match(await p.text('article'),/Antigravity 已接手/);
  assert.equal(await p.run("document.querySelector('article a').getAttribute('href')"),'/#/root/report');
  await p.run('location.reload()');
  await p.until('重读后折叠',()=>p.has('article details:not([open])'));
  await p.go('about:blank','true');await open();
  assert.equal(reads.count,3);
  await writeFile(file,'断线');
  await p.go(url,"!!document.querySelector('[role=alert]')");
  assert.match(await p.text('main'),/暂时无法核对/);
});

// 独立的临时 SQLite。父子关系、取活、门、真实派出、等待和收尾缺一不可。
function shift(end='队列做完了') {
  const date='2026-12-08';
  const night={id:'shift',workflow:'paios-night',version:5,from:tick(0),to:tick(35),input:{date,until:tick(36)},
    steps:[step('mode',0,'assigned')],result:{date,items:2}};
  const children=[];
  for (const [i,n] of [1,13].entries()) {
    const q='q-job'+i, id='night-'+date+'-'+q;
    const it={id:q,project:'/repo/demo',task:'私人原文',wf:'dev',source:'queue',implementer:'claude',answers:''};
    const child=stopped({id:'child'+i,key:'dev/'+id+'/',parent:night.id,wait:'item-'+q,
      input:{id,night:date,project:it.project,task:it.task,implementer:it.implementer,autoloop:true,merge:true},
      from:tick(n+3),to:tick(n+8),steps:[choose(0,n+4,['claude']),call(0,n+5,'claude')]});
    children.push(child);
    night.steps.push(step('apick-'+i,n,{item:it,why:''}),step('gate-'+q,n+1,{go:true,why:'',at:tick(n+1)}),
      step(child.wait+'/start',n+2,child.id),[child.wait,'wait',tick(n+3),tick(n+8),{outcome:'stopped',reason:'放一边'}],
      step('after-'+q,n+8,tick(n+8)));
  }
  night.steps.push(step('apick-2',25,{item:null,why:end}));
  return [night,...children];
}

test('单件挂起后才能继续下一件，最后取空、停班和截止分开核对',async t=>{
  for (const [why,state] of [['队列做完了','empty'],['已停班：私人内容','halt'],['到点了','deadline']]) {
    const list=shift(why);
    if (state==='deadline') list[0].input.until=tick(24);
    const {api,url}=await fixture(t,list);
    const [night]=(await api.recovery()).nights;
    assert.equal(night.state,state);
    assert.deepEqual(night.items.map(x=>[x.id,x.parked]),[['child0',true],['child1',true]]);
    const body=await (await fetch(url)).text();
    assert.match(body,/单件挂起后有另一件实际派出　1 班/);
    assert.doesNotMatch(body,/私人/);
  }
});

test('夜班等过额度再接着做也核得出；还在等、设置坏了各有说法（#160）',async t=>{
  const wait=(n,i,to)=>[['apick-'+i,'step',tick(n),tick(n),{item:null,why:'等额度恢复：Codex 03:00 恢复',waitMs:60000}],['wait-a-'+i,'sleep',tick(n),to,null]];
  const list=shift();
  const last=list[0].steps.pop();
  list[0].steps.push(...wait(24,2,tick(25)),['apick-3',...last.slice(1)]);
  const a=await fixture(t,list);
  assert.deepEqual((({state,items})=>[state,items.length])((await a.api.recovery()).nights[0]),['empty',2]);
  const bad=shift('负责人设置用不了（内容不完整），没有取活');
  const b=await fixture(t,bad);
  assert.equal((await b.api.recovery()).nights[0].state,'badRoles');
  const lost=shift(); const end=lost[0].steps.pop();
  lost[0].steps.push(wait(24,2,tick(25))[0],['apick-3',...end.slice(1)]);
  const c=await fixture(t,lost);
  assert.equal((await c.api.recovery()).nights[0].state,'unknown','没有睡眠记录就不认');
});

test('错班、错原件、并行偷跑、缺收尾、错门和重复取活无法证明挂起后继续',async t=>{
  for (const change of [
    (n,a)=>a.parent='other',(n,a)=>a.input.task+='改动',(n,a,b)=>b.from=tick(4),
    n=>n.steps.splice(5,1),n=>n.steps[2][4].go=false,n=>n.steps[6][4].item.id='q-job0',
    n=>n.steps[6][2]=tick(9),n=>n.steps[3][4]='child1',n=>n.result.items=1,
    n=>n.input.until=tick(14),n=>n.steps.at(-1)[4].why='到点了',
  ]){
    const list=shift();change(...list);
    const {api}=await fixture(t,list);
    assert.deepEqual((await api.recovery()).nights[0],{start:Date.parse(tick(0)),state:'unknown',items:[]});
  }
});

test('班内仅本人提问在途时等待，不虚报挂起或后件推进',async t=>{
  const [night,a]=shift();
  night.steps.length=5;
  night.steps[4].splice(3,2,null,null);
  night.status='waiting';night.to=night.result=null;
  a.status='waiting';a.to=null;
  a.steps[1][4]={question:'本人决定'};
  a.steps.push(['ask-impl-0','ask',tick(9),null,null]);
  const {api}=await fixture(t,[night,a]);
  const d=await api.recovery();
  assert.equal(d.nights[0].state,'owner');
  assert.equal(d.events.at(-1).cause,'owner');
  assert.equal(d.nights[0].items[0].parked,false);
  night.steps.push(step('apick-1',11,{item:null,why:'队列做完了'}));
  const broken=await fixture(t,[night,a]);
  assert.equal((await broken.api.recovery()).nights[0].state,'unknown');
});

test('分步交出和接回须落在两次真实派出。错子任务、缺第二次派出、授权缺失或到期不能成对',async t=>{
  const {digest,commandKey}=await import('../workbench/handoff.mjs');
  const parent={id:'parent',key:'task/job/',workflow:'paios-task',version:3,from:tick(0),to:tick(37),
    input:{id:'job',project:'/repo/demo',task:'拆两步',autoloop:false,handoff:true},status:'completed',
    result:{outcome:'parked',steps:[1,2].map(n=>({n,title:'改'+n,status:'parked'}))},steps:[]};
  const list=[parent];
  const stamp=(point,i,turn,revision=0,host=false,request='')=>step('relay-'+point,i,{
    root:'parent',taskId:'job',turn,revision,point,at:tick(i),host,target:host,request,until:host?tick(40):'',limit:''});
  parent.steps.push(stamp('open',0,1),step('plan-0',1,{steps:[1,2].map(n=>({title:'改'+n,goal:'改'+n,acceptance:'通过',dependsOn:[]})),questions:[]},'agent',{who:'claude'}),
    stamp('questions',2,2),stamp('confirm',3,3),step('ask-plan-ok-0',4,{choice:'按这个拆'},'ask'));
  for(const n of [1,2]){
    const i=n===1?8:22, target=n===1, turn=target?3:5, until=target?tick(40):'', revision=n-1;
    const request=digest('parent',turn,revision,target,until);
    const input={root:'parent',taskId:'job',turn,revision,request,target,until,expires:Date.parse(tick(i+1))};
    list.push({id:'cmd'+n,workflow:'paios-handoff',version:1,input,key:commandKey(input),from:tick(i-3),to:tick(i-1),
      steps:[step('owner',i-3,parent.input.project),step('change-mode',i-2,true)]});
    const id='job-s'+n, wait='step-'+n;
    const kid=stopped({id:'kid'+n,parent:'parent',key:'dev/'+id+'/',wait,from:tick(i+3),to:tick(i+10),
      input:{id,project:parent.input.project,task:'做一步',autoloop:target,handoffRoot:'parent',merge:true},
      steps:[choose(0,i+4,['claude']),stamp(id+'-impl-0',i+5,turn+2,n,target,request),call(0,i+6,'claude')]});
    list.push(kid);
    parent.steps.push(step('tgate-'+(n-1),i,{go:true,why:''}),stamp(wait,i+1,turn+1,n,target,request),
      step(wait+'/start',i+2,kid.id),[wait,'wait',tick(i+3),tick(i+10),{outcome:'stopped'}]);
  }
  const {api}=await fixture(t,list);
  const d=await api.recovery();
  assert.deepEqual(d.relays.map(q=>[q.point,!!q.paired]),[['step-1',false],['step-2',true]]);
  for(const change of [x=>x[4].input.autoloop=true,x=>x[0].steps.splice(-2,1),x=>x[3].steps[0][4]='别处',
    x=>x[3].input.expires=Date.parse(tick(19)),x=>x[4].input.handoffRoot='old',x=>x[1].input.root='other']){
    const c=structuredClone(list);change(c);
    const other=await fixture(t,c);
    assert.ok(!(await other.api.recovery()).relays.some(q=>q.paired));
  }
});

test('候补核对不能跳过本人提问或另一个阶段，重开后重复读取仍保留冲突',async t=>{
  const runs=[stopped({steps:[...first(),step('ask-impl-0',3,{choice:'按推荐'},'ask'),
    choose(1,4,['antigravity']),call(1,5,'antigravity')]})];
  for(let i=0;i<2;i++){
    const {api}=await fixture(t,runs);
    const d=await api.recovery();
    assert.equal(d.failed,1);assert.equal(d.blocked,1);
    assert.ok(d.events.every(e=>!e.agree));
  }
});

test('重试计数只影响原步骤，不多算一次恢复，空库和旧库的未知各自保留',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {api,file}=await fixture(t,[stopped({steps:[...first(),...second()]})]);
  const old=await api.recovery();
  assert.equal(old.total.attemptsUnknown,2);
  const db=new DatabaseSync(file);
  db.exec("ALTER TABLE workflow_steps ADD COLUMN attempts INTEGER DEFAULT 1; UPDATE workflow_steps SET attempts=3 WHERE name='impl-0'");
  db.close();
  const latest=await api.recovery();
  assert.equal(latest.total.retried,1);
  assert.equal(latest.total.attemptsUnknown,0);
  assert.deepEqual(latest.events,old.events);
  assert.equal(latest.total.agents,old.total.agents);
  const other=await fixture(t,[]);
  assert.deepEqual((await other.api.recovery()).events,[]);
  assert.match(await (await fetch(other.url)).text(),/未见可列出/);
});

test('同毫秒的夜班收尾与下一次取活按原件顺序核对，逆序不能认领后件',async t=>{
  for (const reversed of [false,true]) {
    const runs=shift(), {steps}=runs[0];
    steps[5].splice(2,3,tick(13),tick(13),tick(13));
    steps[6][3]=tick(13);
    if(reversed) [steps[5],steps[6]]=[steps[6],steps[5]];
    const {api,url}=await fixture(t,runs);
    const [night]=(await api.recovery()).nights;
    assert.equal(night.state,reversed?'unknown':'empty');
    assert.equal(night.items.length,reversed?0:2);
    assert.equal((await (await fetch(url)).text()).includes('单件挂起后有另一件实际派出　1 班'),!reversed);
  }
});

const splitPlan = {steps:[{title:'小改动',acceptance:'对照通过',dependsOn:[]}],questions:[]};
function answeredStage(phase) {
  const dev=phase==='impl-q1', retry=phase==='plan-r0';
  const run=stopped(dev?{}:{workflow:'paios-task',key:'task/job/',version:3});
  const result=dev?{question:'选哪个？',blocked:''}:retry?splitPlan:{...splitPlan,questions:[{q:'选哪个？'}]};
  const base=dev?'impl':'plan';
  const pick=(p,i,n,who)=>step(p+'-avail-'+n,i,{avail:[who],who,waitMs:0,stop:''});
  run.steps=[pick(base,0,0,'claude'),step(base+'-0',1,result,'agent',{who:'claude'}),
    step(retry?'ask-plan-ok-0':'ask-'+base+'-0',2,retry?{choice:'再拆一次',reason:'补充对照'}:{choice:'按推荐'},'ask'),
    pick(phase,3,0,'claude'),step(phase+'-0',4,null,'agent',{who:'claude',failed:'失败'}),
    step(phase+'-0-quota',5,false),pick(phase,6,1,'codex'),
    step(phase+'-1',7,dev?{blocked:'到此为止'}:splitPlan,'agent',{who:'codex'})];
  return run;
}

for(const phase of ['impl-q1','plan-2','plan-r0']){
  test('跨阶段 '+phase+' 必须在答复有效后才允许候补，缺答、错选、未答、晚答和倒序均不采信',async t=>{
    const result=async change=>{
      const run=answeredStage(phase);
      change?.(run.steps,run.steps[2]);
      const {api}=await fixture(t,[run]);
      const e=(await api.recovery()).events.find(e=>e.step===phase+'-0');
      return [e.expected,e.agree];
    };
    assert.deepEqual(await result(),['continue',true]);
    const reasons=phase==='plan-r0'?'再拆一次':'换个做法';
    for(const change of [
      s=>s.splice(2,1),(_,a)=>a[4]=null,(_,a)=>a[4]={choice:'其他',reason:'理由'},
      (_,a)=>a[4]={choice:reasons,reason:'  '},(_,a)=>a[3]=null,(_,a)=>a[3]=tick(4),
      (_,a)=>a[5].failed='中断',(_,a)=>a[0]+='1',(_,a)=>a[2]=tick(1),
      (s,a)=>{a[2]=tick(3);[s[2],s[3]]=[s[3],a];},
    ])assert.deepEqual(await result(change),['unknown',false],String(change));
  });
}

test('答复按原问题逐个核对，保留无问题但计划不合格时的自动重拆',async t=>{
  const inspect=async (run,ok)=>{
    const {api}=await fixture(t,[run]);
    assert.equal((await api.recovery()).events.find(e=>e.step==='plan-2-0').agree,ok);
  };
  const a=answeredStage('plan-2');
  a.steps[1][4].questions.push({q:'第二项'});
  await inspect(a,false);
  a.steps.splice(3,0,['ask-plan-1','ask',tick(3),tick(3),{choice:'换个做法',reason:'换顺序'}]);
  await inspect(a,true);
  const b=answeredStage('plan-2');
  b.steps.splice(2,1);
  b.steps[1][4]={steps:[],questions:[]};
  await inspect(b,true);
  b.steps[1][4]=splitPlan;
  await inspect(b,false);
});

test('报告说明当次候补名单的范围，不能推算剩余额度',async t=>{
  const {url}=await fixture(t,[stopped({steps:[...first(),...second()]})]);
  assert.match(await (await fetch(url)).text(),/候补名单只反映当次记录的可用人选和顺序，无法据此还原历史额度或推算剩余额度/);
});

test('本人要求重拆不能替代尚未回答的拆解问题，确认采用也不允许重拆',async t=>{
  for(const change of [
    s=>s[1][4]={...splitPlan,questions:[{q:'仍须答复'}]},
    s=>s[2][4]={choice:'按这个拆',reason:'照做'},
    s=>s[1][4]={steps:[],questions:[]},
  ]){
    const run=answeredStage('plan-r0');
    change(run.steps);
    const {api}=await fixture(t,[run]);
    assert.equal((await api.recovery()).events.find(e=>e.step==='plan-r0-0').expected,'unknown');
  }
});

test('后续再答复不能替代前一次，第二次要求重拆与实现方第二次提问均独立核对',async t=>{
  for (const dev of [false,true]) for(const missing of [false,true]){
    const phase=dev?'impl-q1':'plan-r0', next=dev?'impl-q2':'plan-r1';
    const run=answeredStage(phase),s=run.steps;
    for(const x of s.slice(3))x[0]=x[0].replace(phase,next);
    const extra=structuredClone(s.slice(0,3));
    for(const x of extra)x[2]=x[3]=tick(3);
    for(const x of extra.slice(0,2))x[0]=phase+x[0].slice(4);
    extra[2][0]=dev?'ask-impl-1':'ask-plan-ok-1';
    s.splice(3,0,...extra);
    if(missing)s.splice(2,1);
    const {api}=await fixture(t,[run]);
    assert.equal((await api.recovery()).events.find(e=>e.step===next+'-0').expected,missing?'unknown':'continue');
  }
});

const swapRows=(s,i,j)=>{[s[i],s[j]]=[s[j],s[i]];};
test('候补、额度写入和调用即使时间递增，落盘逆序也不能算已继续，含仍在途的调用',async t=>{
  for(const [i,j,open] of [[0,1],[1,2],[2,3],[3,4],[3,4,true]]){
    const run=stopped({steps:[...first(),...second()]});
    if(open){run.to=null;run.status='running';run.steps[4].splice(3,2,null,null);}
    for(const s of run.steps)if(s[3])s[3]=new Date(Date.parse(s[3])-1).toISOString();
    swapRows(run.steps,i,j);
    const {api}=await fixture(t,[run]);
    const events=(await api.recovery()).events;
    assert.ok(events.length && !events.some(e=>e.agree && e.actual==='continue'),i+'→'+j);
  }
});

test('已进入等待也要先选择再睡眠，不能用时间递增覆盖落盘逆序',async t=>{
  for(const open of [false,true]){
    const run=stopped({steps:[step('impl-quota-wait-0',1,null,'sleep'),choose(0,0,[],60000)]});
    run.steps[1][3]=tick(0);
    if(open){run.to=null;run.status='waiting';run.steps[0][3]=null;}
    const {api}=await fixture(t,[run]);
    assert.ok(!(await api.recovery()).events.some(e=>e.agree && e.actual==='wait'));
  }
});

function progressChild(parent) {
  return stopped({id:'kid',key:'dev/job-s1/',parent:parent.id,wait:'step-1',from:tick(7),to:tick(8),steps:[],
    input:{...parent.input,id:'job-s1',handoff:false,...(parent.input.handoff?{handoffRoot:parent.id}:{})}});
}
function progressCase(){
  const run=answeredStage('plan-r0');
  run.input.handoff=true;
  run.steps[1][4]={steps:[...splitPlan.steps,{title:'第二步',acceptance:'通过',dependsOn:[]}],questions:[]};
  const mode=(point,i)=>step('relay-'+point,i,{root:run.id,taskId:'job',point,at:tick(i),host:false});
  const tail=run.steps.slice(3);
  for(const [j,s] of tail.entries()){
    s[0]=s[0].replace('plan-r0','prog-0');
    s[2]=tick(10+j);s[3]=tick(11+j);
  }
  run.steps=[...run.steps.slice(0,2),mode('questions',2),mode('confirm',3),
    step('ask-plan-ok-0',4,{choice:'按这个拆'},'ask'),step('tgate-0',5,{go:true,why:''}),mode('step-1',6),
    step('step-1/start',7,'kid'),step('step-1',8,{outcome:'stopped'},'wait'),step('pr-1',9,{pr:'',pending:[]}),...tail];
  // 刻意留出时间差，避免只在时间相等时检查原件顺序也能通过。
  for(const s of run.steps)s[3]=new Date(Date.parse(s[3])-1).toISOString();
  return run;
}

for(const [label,change] of [
  ['先落盘派发再记录本人答复',s=>swapRows(s,4,7)],
  ['先落盘答复再登记确认模式',s=>swapRows(s,3,4)],
  ['拆解提问模式晚于确认模式',s=>swapRows(s,2,3)],
  ['实施模式与派发记录逆序',s=>swapRows(s,6,7)],
  ['派发类型错误',s=>s[7][1]='wait'],
  ['派发未成功',s=>s[7][5].failed='失败'],
  ['派发无子运行编号',s=>s[7][4]=null],
  ['派发与候补重叠',s=>s[7][3]=tick(11)],
  ['等待与派发逆序',s=>swapRows(s,7,8)],
]){
  test('分步本人确认到进度员取值全程核对实际顺序 · '+label,async t=>{
    for(const altered of [false,true]){
      const r=progressCase();
      if(altered) change(r.steps);
      const {api}=await fixture(t,[r,progressChild(r)]);
      const e=(await api.recovery()).events.find(e=>e.step==='prog-0-0');
      assert.deepEqual([e.expected,e.agree],altered?['unknown',false]:['continue',true]);
    }
  });
}

function autoProgress(){
  const r=progressCase();
  r.input.autoloop=true;
  r.input.handoff=false;
  r.steps=r.steps.filter(([name])=>!/^(relay-|ask-)/.test(name));
  return [r,progressChild(r)];
}
async function progressEvent(t,runs) {
  const {api}=await fixture(t,runs);
  const e=(await api.recovery()).events.find(e=>e.step==='prog-0-0');
  return [e.expected,e.agree];
}
// 交换原件的语义角色，同时保持时间和 rowid 皆为递增。
function swapContent(s,i,j) {
  for(const k of [0,1,4,5])[s[i][k],s[j][k]]=[s[j][k],s[i][k]];
}
for(const [label,change] of [
  ['等待缺启动',s=>s.splice(3,1)],
  ['启动缺等待',s=>s.splice(4,1)],
  ['等待先于启动',s=>swapContent(s,3,4)],
  ['门晚于派发',s=>swapContent(s,2,3)],
  ['开工门拒绝',s=>s[2][4].go=false],
  ['启动编号空白',s=>s[3][4]=' '],
  ['启动未完成',s=>s[3][5].failed='中断'],
  ['等待编号错位',s=>s[4][0]='step-2'],
  ['等待类型不符',s=>s[4][1]='step'],
  ['等待尚未结束',s=>s[4][3]=null],
  ['等待失败',s=>s[4][5].failed='失败'],
  ['交回结果冲突',s=>s[4][4].outcome='completed'],
  ['启动指向其他子运行',s=>s[3][4]='other'],
  ['缺少子运行',(_,runs)=>runs.pop()],
  ['子运行尚未结束',(_,runs)=>runs[1].to=tick(12)],
  ['整段缺失但原计划可以执行',(s,runs)=>{s.splice(2,4);runs.pop();}],
]){
  test('托管进度复核不能越过不完整派发 · '+label,async t=>{
    const runs=autoProgress();
    change(runs[0].steps,runs);
    assert.deepEqual(await progressEvent(t,runs),['unknown',false]);
  });
}
test('完整托管派发核对后允许候补，启用接力时开工门先于模式再派发',async t=>{
  assert.deepEqual(await progressEvent(t,autoProgress()),['continue',true]);
  for(const [i,j] of [[4,5],[5,6],[6,7]]){
    const r=progressCase();
    swapContent(r.steps,i,j);
    assert.deepEqual(await progressEvent(t,[r,progressChild(r)]),['unknown',false]);
  }
});
test('首步等本人且余步因依赖跳过，原流程可在零派发时请进度员调整',async t=>{
  const [r]=autoProgress();
  r.steps.splice(2,4);
  const plan=r.steps[1][4];
  Object.assign(plan.steps[1],{dependsOn:[1],needs:'第一步的结果'});
  plan.questions=[{q:'待答复',recommendation:'按计划',steps:[1]}];
  assert.deepEqual(await progressEvent(t,[r]),['continue',true]);
  plan.questions[0].blocksAll=true;
  assert.deepEqual(await progressEvent(t,[r]),['unknown',false]);
});

test('原分步工作流重放，托管实际调用子任务和零派发救援都能核对进度员换家',async t=>{
  const {loadWorkflows}=await import('./helpers/fake-t3.mjs');
  for(const rescue of [false,true]){
    let clock=Date.parse(tick(0));
    const machine=loadWorkflows('workflows/paios.ts',{
      now:()=>++clock,
      sh(cmd){
        if(cmd==='git')return {code:0,out:'https://github.com/someone/demo.git'};
        assert.equal(cmd,'gh');
        return {code:0,out:'[]'};
      },
      agent(name){
        if(name==='plan-0')return {outcome:'done',value:{
          steps:[{title:'先做',goal:'甲',acceptance:'验甲',dependsOn:[]},
            {title:'再做',goal:'乙',acceptance:'验乙',needs:'甲的产物',dependsOn:[1]}],
          questions:rescue?[{q:'选哪项',recommendation:'甲',blocksAll:false,steps:[1]}]:[]}};
        if(name==='impl-0')return {outcome:'done',value:{summary:'卡住',blocked:'受阻',prUrl:''}};
        if(name==='prog-0-0')return {outcome:'failed',reason:'中断'};
        assert.equal(name,'prog-0-1');
        return {outcome:'done',value:{summary:'暂停',finished:false,adjust:false,steps:[],decisions:[]}};
      }
    });
    const {outcome}=await machine.run('paios-task',{id:'job',project:'/repo/demo',task:'两步',implementer:'claude',
      autoloop:true},3,'task/job/');
    assert.equal(outcome,'completed');
    assert.equal(machine.records.length,rescue?1:2);
    const runs=machine.records.map(r=>({...r,steps:r.steps.map(s=>
      [s.name,s.kind,s.from,s.to,s.result,{who:s.who,failed:s.failed}])}));
    assert.deepEqual(await progressEvent(t,runs),['continue',true]);
  }
});

// 同一快照既有已经交回的子运行，也可能有进度员换做法后才派出的子运行。
function rescueRuns(history=false) {
  const [r,kid]=autoProgress();
  const plan=r.steps[1][4];
  plan.questions=[{q:'待答复',recommendation:'先等',blocksAll:false,steps:[history?2:1]}];
  if (!history) {
    r.steps.splice(2,4);
    Object.assign(plan.steps[1],{dependsOn:[1],needs:'第一步产物'});
    return [r];
  }
  // 1 已交付，2 等本人，3 因依赖 2 跳过，4 原本可做。进度员认为已做完，
  // 4 变成不需要，局面改变且 3 尚可调整，下一轮 needRescue 成立。
  plan.steps.push({title:'第三步',acceptance:'核三',dependsOn:[2],needs:'第二步产物'},
    {title:'第四步',acceptance:'核四',dependsOn:[]});
  kid.status='completed';
  kid.result={prUrl:'https://github.com/someone/demo/pull/1',merged:'已合并',pending:[]};
  r.steps[4][4]={outcome:'completed',value:kid.result};
  r.steps.splice(5,1);
  const again=r.steps.slice(5).map(([name,kind,,,v,o],j)=>step(name.replace('prog-0','prog-1'),15+j,v,kind,o));
  r.steps.at(-1)[4]={summary:'余下不做',finished:true,adjust:false,steps:[],decisions:[]};
  r.steps.push(...again);
  return [r,kid];
}
async function rescueEvent(t,runs,history) {
  const {api}=await fixture(t,runs);
  const e=(await api.recovery()).events.find(e=>e.step===(history?'prog-1-0':'prog-0-0'));
  assert.ok(e);
  return [e.expected,e.agree];
}
for(const history of [false,true]){
  const phase=history?'已有一件完整交付':'拆解后尚未开工';
  test('零派发救援保留合法路径 · '+phase,async t=>{
    assert.deepEqual(await rescueEvent(t,rescueRuns(history),history),['continue',true]);
  });
  for(const [label,wait,when] of [
    ['只有子运行','step-2',8],['缺等待编号',null,9],['无启动却晚于救援','step-2',22],
  ]){
    test('零派发救援遇到无法解释的子运行 · '+phase+' · '+label,async t=>{
      const runs=rescueRuns(history), extra=progressChild(runs[0]);
      Object.assign(extra,{id:'extra',wait,from:tick(when),to:tick(when+1),key:'dev/job-s2/'});
      extra.input.id='job-s2';
      assert.deepEqual(await rescueEvent(t,[...runs,extra],history),['unknown',false]);
    });
  }
}
test('零派发救援不认重复、错号或顺序不对的历史交付',async t=>{
  for(const mutate of [a=>a.push({...a[1],id:'dup'}),a=>a[1].input.id='other-s1',a=>a[1].from=tick(6)]){
    const runs=rescueRuns(true);
    mutate(runs);
    assert.deepEqual(await rescueEvent(t,runs,true),['unknown',false]);
  }
});
function afterRescue(){
  const [r]=rescueRuns();
  r.steps.at(-1)[4]={summary:'换做法',finished:false,adjust:true,decisions:[],
    steps:[{deliverable:2,approach:'先独立核对',dependsOn:[]}]};
  r.steps.push(step('tgate-1',15,{go:true,why:''}),step('step-3/start',16,'next'),
    step('step-3',17,{outcome:'stopped'},'wait'),step('pr-3',18,{pr:'',pending:[]}));
  const kid=progressChild(r);
  Object.assign(kid,{id:'next',wait:'step-3',key:'dev/job-s3/',from:tick(16),to:tick(17)});
  kid.input.id='job-s3';
  return [r,kid];
}
test('零派发救援之后换做法才真正派发，不能反过来否认先前的救援',async t=>{
  assert.deepEqual(await progressEvent(t,afterRescue()),['continue',true]);
});
for(const [label,change] of [
  ['开始过早',a=>a[1].from=tick(14)],
  ['启动编号错配',a=>a[0].steps.at(-3)[4]='other'],
  ['重复子运行',a=>a.push({...a[1],id:'duplicate'})],
  ['错位等待',a=>a[1].wait='step-2'],
  ['时间对但登记逆序',a=>swapRows(a[0].steps,6,8)],
]){
  test('不能用不匹配的后续启动解释救援中的孤立子运行 · '+label,async t=>{
    const runs=afterRescue();
    change(runs);
    assert.deepEqual(await progressEvent(t,runs),['unknown',false]);
  });
}
for (const [label,change] of [
  ['救援后未换做法',a=>a[0].steps.at(-5)[4].adjust=false],
  ['后续门拒绝',a=>a[0].steps.at(-4)[4].go=false],
  ['子运行版本错位',a=>a[1].version=7],
  ['后续任务投错项目',a=>a[1].input.project='/repo/other'],
]) {
  test('零派发救援不得借无依据的后续启动排除子运行 · '+label,async t=>{
    const runs=afterRescue();
    change(runs);
    assert.deepEqual(await progressEvent(t,runs),['unknown',false]);
  });
}
test('救援后的首个派发必须是紧接的开工轮次，执行模式也要相符',async t=>{
  for(const change of [a=>a[0].steps.at(-4)[0]='tgate-2',a=>a[1].input.autoloop=false]){
    const runs=afterRescue();
    change(runs);
    assert.deepEqual(await progressEvent(t,runs),['unknown',false]);
  }
});

// 救援后改做两项独立交付，
// 原计划第 1 步等本人，其余两项依赖它。调整从原计划之后的编号 4、5 开始。
function rescueSequence(){
  const [r,kid]=afterRescue();
  r.steps[1][4].steps.push({title:'另一个交付',acceptance:'验乙',dependsOn:[1],needs:'原步骤结果'});
  r.steps[6][4].steps.push({deliverable:3,approach:'分开核对',dependsOn:[]});
  kid.id='kid4'; kid.key='dev/job-s4/'; kid.wait='step-4'; kid.input.id='job-s4';
  const next={...kid,id:'kid5',key:'dev/job-s5/',wait:'step-5',input:{...kid.input,id:'job-s5'},from:tick(22),to:tick(23)};
  r.steps.splice(8,3,step('step-4/start',16,kid.id),step('step-4',17,{outcome:'stopped'},'wait'),
    step('pr-4',18,{pr:'',pending:[]}),
    step('prog-1-avail-0',19,{avail:['claude'],who:'claude',waitMs:0,stop:''}),
    step('prog-1-0',20,{summary:'接着做',finished:false,adjust:false,steps:[],decisions:[]},'agent',{who:'claude'}),
    step('tgate-2',21,{go:true,why:''}),step('step-5/start',22,next.id),
    step('step-5',23,{outcome:'stopped'},'wait'),step('pr-5',24,{pr:'',pending:[]}));
  return [r,kid,next];
}
function inFlight(r,kid,wait){
  Object.assign(r,{status:'waiting',to:null});
  Object.assign(kid,{status:'running',to:null});
  const i=r.steps.findIndex(([name])=>name===kid.wait);
  r.steps.splice(i);
  if(wait)r.steps.push([kid.wait,'wait',r.steps.at(-1)[3],null,null,{}]);
}
test('救援后可以串行派两件，不按子运行数组顺序猜测',async t=>{
  const [r,a,b]=rescueSequence();
  assert.deepEqual(await progressEvent(t,[r,b,a]),['continue',true]);
});
test('救援后末件确实在途，只有启动或已经开始等都可核对',async t=>{
  for(const runs of [afterRescue(),rescueSequence()]){
    for(const wait of [false,true]){
      const copy=structuredClone(runs);
      inFlight(copy[0],copy.at(-1),wait);
      assert.deepEqual(await progressEvent(t,copy),['continue',true]);
    }
  }
});
for(const [label,change] of [
  ['前件未结束且无等待',(s,a)=>{s.splice(9,4);a[1].to=null;a[1].status='running';}],
  ['前件缺等待',s=>s.splice(9,1)],
  ['前件等待失败',s=>s[9][5].failed='失败'],
  ['前件等待状态冲突',s=>s[9][4].outcome='completed'],
  ['前件仍在执行',(_,a)=>{a[1].status='running';a[1].to=null;}],
  ['前件交回晚于后件启动',(_,a)=>a[1].to=tick(23)],
  ['缺分支回读',s=>s.splice(10,1)],
  ['缺中间进度',s=>s.splice(11,2)],
  ['进度有取值无实际交回',s=>s.splice(12,1)],
  ['进度只有交回没有取值',s=>s.splice(11,1)],
  ['跳过开工轮次',s=>s[13][0]='tgate-3'],
  ['跳过进度轮次',s=>{s[11][0]='prog-2-avail-0';s[12][0]='prog-2-0';}],
  ['后件未按原计划派出',(s,a)=>{
    s[14][0]='step-6/start';s[15][0]='step-6';s[16][0]='pr-6';
    a[2].wait='step-6';a[2].key='dev/job-s6/';a[2].input.id='job-s6';
  }],
  ['后件已调整改号仍派出旧号',s=>{Object.assign(s[12][4],{adjust:true,steps:[{deliverable:5,dependsOn:[]}]});}],
  ['后件子运行错家',(_,a)=>a[2].input.autoloop=false],
]){
  test('救援后多次派发不跨过断点 · '+label,async t=>{
    const runs=rescueSequence();
    change(runs[0].steps,runs);
    assert.deepEqual(await progressEvent(t,runs),['unknown',false]);
  });
}
test('原工作流从无可派步骤救援，改计划后确实串行派出两件',async t=>{
  const {loadWorkflows}=await import('./helpers/fake-t3.mjs');
  let clock=Date.parse(tick(0));
  const deliverable=n=>({title:'步骤'+n,goal:'交付'+n,acceptance:'验证'+n,dependsOn:[]});
  const machine=loadWorkflows('workflows/paios.ts',{
    now:()=>++clock,
    sh(cmd){
      if(cmd==='git')return {code:0,out:'https://github.com/someone/demo.git'};
      assert.equal(cmd,'gh');
      return {code:0,out:'[]'};
    },
    agent(name){
      if(name==='plan-0')return {outcome:'done',value:{
        steps:[deliverable(1),...[2,3].map(n=>({...deliverable(n),dependsOn:[1],needs:'步骤一的产物'}))],
        questions:[{q:'等本人选',recommendation:'先等',blocksAll:false,steps:[1]}]}};
      if(name==='impl-0')return {outcome:'done',value:{summary:'卡住',blocked:'受阻',prUrl:''}};
      if(name==='prog-0-0')return {outcome:'failed',reason:'中断'};
      assert.ok(['prog-0-1','prog-1-0'].includes(name),name);
      const adjust=name==='prog-0-1';
      return {outcome:'done',value:{summary:'核对',finished:false,decisions:[],adjust,
        steps:adjust?[2,3].map(n=>({...deliverable(n),deliverable:n,approach:'独立做'})):[]}};
    }
  });
  const {outcome}=await machine.run('paios-task',{id:'job',project:'/repo/demo',task:'三步',
    implementer:'claude',autoloop:true},3,'task/job/');
  assert.equal(outcome,'completed');
  const runs=machine.records.map(r=>({...r,steps:r.steps.map(s=>
    [s.name,s.kind,s.from,s.to,s.result,{who:s.who,failed:s.failed}])}));
  assert.deepEqual(runs.slice(1).map(r=>r.wait),['step-4','step-5']);
  assert.deepEqual(await progressEvent(t,runs),['continue',true]);
  runs[0].steps=runs[0].steps.filter(([name])=>name!=='step-4');
  assert.deepEqual(await progressEvent(t,runs),['unknown',false]);
});
test('后件不能靠缺失、残缺或与取值冲突的中间进度证明合法',async t=>{
  for(const change of [
    s=>s[12][4]=null,
    s=>delete s[12][4].adjust,
    s=>s[12][5].who='codex',
    s=>s[12][4].adjust='false',
  ]){
    const runs=rescueSequence();
    change(runs[0].steps);
    assert.deepEqual(await progressEvent(t,runs),['unknown',false]);
  }
});
