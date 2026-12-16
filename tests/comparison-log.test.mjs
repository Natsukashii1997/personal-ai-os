import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createWorkbenchApi } from '../workbench/server.mjs';
import { hash } from '../workbench/journal.mjs';
import { methodHtml } from '../workbench/method-report.mjs';
import { readT3 } from '../workbench/t3-db.mjs';
import { at, devRun, makeT3Db, PR } from './helpers/t3-db.mjs';
import { compare, DAY } from '../workbench/comparison.mjs';
const t0=Date.parse(at('0:00'));
const str=n=>new Date(n).toISOString();
const sha=n=>n.toString(16).padStart(40,'0');

function source(n,from) {
  const url='https://github.com/someone/demo/actions/runs/'+n;
  const run={repo:'someone/demo',id:n,head_sha:sha(n),event:'push',head_branch:'main',name:'ci',status:'completed',
    conclusion:'success',run_attempt:1,html_url:url,run_started_at:str(from+33*60000),updated_at:str(from+34*60000)};
  return {run,job:{...run,id:n+100,workflow_name:'ci',name:'check',run_id:n,html_url:url+'/job/'+(n+100),
    started_at:run.run_started_at,completed_at:run.updated_at}};
}
function run(n,from,version=false) {
  const d=JSON.parse(JSON.stringify(devRun()).replaceAll(PR(7),PR(n)).replaceAll('b'.repeat(40),sha(n)));
  const id=version?'std-1-'+sha(n).slice(-32):'dev-'+n;
  d.id=id;
  d.input={...d.input,id,merge:true,handoff:true,task:'私人目标',implementer:version?'codex':'claude'};
  d.key='dev/'+id+'/';
  d.version=8;
  const stamp=(point,turn)=>['relay-'+point,'step',at('0:00'),at('0:00'),{
    root:id,taskId:id,turn,point,at:at('0:00'),host:false,target:false,revision:0,request:'',until:'',limit:''}];
  d.steps.unshift(['repo-full','step',at('0:00'),at('0:00'),'someone/demo'],stamp('open',1),stamp('impl-0',2));
  d.steps.splice(d.steps.findIndex(s=>s[0]==='review-0-0'),0,['head-0','step',at('0:10'),at('0:10'),
    {ok:true,state:'OPEN',sha:'a'.repeat(40)}]);
  d.steps.at(-1)[0]='main-check-1';
  d.steps.splice(-1,0,['main-wait-0','sleep',at('0:33'),at('0:35')],
    ['main-check-0','step',at('0:35'),at('0:36'),{state:'unknown'}],
    ['main-wait-1','sleep',at('0:36'),at('0:38')]);
  return JSON.parse(JSON.stringify(d,(k,v)=>{
    if(version && k==='who') return v==='claude'?'codex':'claude';
    if (typeof v==='string' && v.startsWith('2026-12-')) return str(Date.parse(v)-t0+from);
    return v;
  }));
}
// 首轮直接通过的对照，不带默认样例的两条 P1 和返修投入。
function firstPass(d) {
  d.steps=d.steps.filter(([name])=>!['review-0-0','fix-0-0','head-1'].includes(name));
  for (const s of d.steps) s[0]=s[0].replace(/^(review|checks|pre-merge)-1/, '$1-0');
  return d;
}
async function fixture(t,amount=1,makeRun=run) {
  const dir=await fs.mkdtemp(join(tmpdir(),'compare-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const base=join(dir,'workbench'), log=join(base,'comparisons'), file=join(dir,'db');
  const checks=join(dir,'evidence/comparison-checks');
  await fs.mkdir(checks,{recursive:true});
  const clock={at:t0+16*DAY,reads:0};
  const runs=Array.from({length:amount},(_,i)=>makeRun(i+1,t0+i*3600000));
  function rebuild() {
    makeT3Db(file,{runs});
    const db=new DatabaseSync(file);
    db.exec('ALTER TABLE workflow_steps ADD COLUMN attempts INTEGER DEFAULT 1');
    db.close();
  }
  rebuild();
  const options={dataDir:dir,homeDir:dir,now:()=>new Date(clock.at),readDb:f=>{
    clock.reads++;return readT3(file,f);
  },runT3:assert.fail,sendFeishu:assert.fail,github:{prs:assert.fail}};
  const open=()=>createWorkbenchApi(options);
  const add=async(...more)=>{
    runs.push(...more);
    await fs.unlink(file); rebuild();
  };
  const put=(n=1,obj=source(n,Date.parse(runs[n-1].from)))=>fs.writeFile(join(checks,sha(n)+'.json'),JSON.stringify(obj));
  return {open,dir,log,base,runs,options,put,add,clock};
}
function request(view,action,fields={},request='op-'+action) {
  return {revision:view.revision,evidence:view.evidence,request,action,...fields};
}
function begin(view,mode='case',index=0) {
  const opt=view.options.find(o=>o.timing===sha(index+1));
  assert.ok(opt);
  return request(view,'start',{mode,goal:opt.goal,card:opt.card,metric:'unresolved'});
}

test('登记、实施和证据重读分开，单次读取，重复、陈旧和撤回均不改原件',async t=>{
  const {open,put,log,clock}=await fixture(t);
  const api=open().comparisons;
  const initial=await api.list();
  const start=begin(initial);
  await assert.rejects(api.change({...start,score:9}),{status:400});
  const before=clock.reads;
  let v=await api.change(start);
  assert.equal(clock.reads,before+1);
  assert.equal(v.trials[0].result.phase,'waiting');
  const id=v.trials[0].id,goal=start.goal;
  const op=request(v,'measure',{id,goal});
  await assert.rejects(api.change(op),{status:409});
  await put();
  v=await api.change(op);
  const r=v.trials[0].result;
  assert.equal(r.outcome,'limited');
  assert.equal(r.proof.jobMs,60000);
  assert.equal(r.proof.explained,1);
  assert.equal((await open().comparisons.change(op)).revision,v.revision);
  assert.deepEqual((await open().comparisons.list()).trials,v.trials);
  await assert.rejects(api.change({...op,request:'duplicate'}),{status:409});
  await assert.rejects(api.change({...op,goal:'0'.repeat(64)}),{status:409});
  await put(1,{});
  v=await api.list();
  assert.equal(v.trials[0].result.phase,'paused');
  assert.equal(v.trials[0].history.at(-1).result.outcome,'limited');
  v=await api.change(request(v,'withdraw',{id}));
  assert.equal(v.trials[0].result.phase,'withdrawn');
  assert.equal((await api.change(start)).trials[0].result.phase,'withdrawn');
  assert.equal((await fs.readdir(log)).length,3);
  for(const f of await fs.readdir(log)) assert.doesNotMatch(await fs.readFile(join(log,f),'utf8'),/私人目标|someone|\/repo\//);
});

test('并发登记最多一笔，日检共享一次快照，重启与同日不重复，读失败不推日界', async t=>{
  const {open,log,clock,base}=await fixture(t);
  const api=open(), x=begin(await api.comparisons.list());
  const results=await Promise.allSettled([api.comparisons.change(x),open().comparisons.change({...x,request:'other'})]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  clock.reads=0;
  await api.results.daily();
  assert.equal(clock.reads,1);
  await open().results.daily();
  assert.equal(clock.reads,1);
  const head=join(base,'comparisons.head');
  const copy=head+'-save';
  clock.at+=DAY;
  await fs.rename(head,copy);
  await api.results.daily();
  await assert.rejects(api.comparisons.list(),{code:'COMPARISONS_DAMAGED'});
  await fs.rename(copy,head);
  assert.equal((await api.comparisons.list()).days.length,1);
  assert.equal((await api.candidates.list()).daily.length,2);
  await api.results.daily();
  assert.equal((await fs.readdir(log)).length,2);
  clock.at+=900001;
  await api.results.daily();
  assert.equal((await fs.readdir(log)).length,3);
});

test('同版调整先积累旧法，再登记改后组。偏离、缺证和未达复查期不能认改善',async t=>{
  const {open,add,clock,put,base,runs}=await fixture(t,1);
  const api=open().comparisons;
  let v=await api.change(begin(await api.list(),'practice'));
  const id=v.trials[0].id;
  assert.equal(v.trials[0].result.phase,'baseline');
  await assert.rejects(api.change(request(v,'activate',{id})),{status:409});
  await add(...Array.from({length:4},(_,i)=>run(2+i,clock.at+i*3600000)));
  clock.at+=15*DAY;
  v=await api.list();
  assert.equal(v.trials[0].result.phase,'ready');
  v=await api.change(request(v,'activate',{id}));
  await add(...Array.from({length:6},(_,i)=>firstPass(run(6+i,clock.at+i*3600000))));
  clock.at+=DAY;
  v=await api.list();
  assert.equal(v.trials[0].assigned.length,5);
  assert.equal(v.trials[0].result.after.executed,0);
  for(const [i,goal] of v.trials[0].assigned.entries()) {
    await put(i+6);
    v=await api.change(request(v,'measure',{id,goal},'bind-'+i));
  }
  assert.equal(v.trials[0].result.outcome,'insufficient');
  clock.at+=15*DAY;
  v=await open().comparisons.list();
  assert.equal(v.trials[0].result.outcome,'limited');
  assert.equal(v.trials[0].result.difference,1);
  const send=await series(join(base,'goals'));
  const pending=async (n,patch)=>{
    const data=receipt({...runs[0].input,id:'queued-'+n,...patch},'dev',null);
    await send({v:1,at:str(clock.at),type:'receipt',data,id:goalId(data)});
    return (await api.list()).trials[0].result.outcome;
  };
  assert.equal(await pending(1,{project:'another'}),'limited');
  assert.equal(await pending(2,{task:'不同目标'}),'limited');
  assert.equal(await pending(3,{}),'insufficient');
});

test('基准不足到点退出，晚到的新目标不会回填',async t=>{
  const {open,clock,add}=await fixture(t);
  const api=open().comparisons;
  const v=await api.change(begin(await api.list(),'practice'));
  clock.at+=31*DAY;
  await add(run(2,clock.at));
  const r=(await api.list()).trials[0].result;
  assert.equal(r.phase,'closed');
  assert.equal(r.before.n,1);
  await assert.rejects(api.change(request(await api.list(),'activate',{id:v.trials[0].id})),{status:409});
});

import { receipt, goalId } from '../workbench/goal-evidence.mjs';
async function series(dir) {
  const events=[];
  await fs.mkdir(dir,{recursive:true});
  return async data=>{
    const checksum=hash([events.at(-1)??'initial',data]);
    const file=join(dir,(events.length+1)+'.json');
    await fs.writeFile(file,JSON.stringify({event:data,checksum}));
    await fs.link(file,dir+'.next');
    await fs.rename(dir+'.next',dir+'.head');
    events.push(checksum);
    return checksum;
  };
}
test('实际指定版本对照必须有版本键、选用、回执和真实执行方，证据变化保留旧结论',async t=>{
  const {open,clock,add,base}=await fixture(t,5,(n,at)=>firstPass(run(n,at)));
  const version=await series(join(base,'standards')), send=await series(join(base,'goals'));
  const write=data=>version({workflow:'dev',at:str(clock.at-100),...data});
  const key=await write({type:'save',engine:8,dev:8,name:'新方案',note:'只换执行方',acceptance:'',implementer:'codex'});
  const trial='try-1-'+'b'.repeat(32);
  await write({type:'trial',key,id:trial,digest:hash(1)});
  await write({type:'verify',id:trial,runId:'trial',key});
  const api=open().comparisons;
  let v=await api.list();
  const opt=v.options[0];
  assert.deepEqual(opt.alternatives.map(o=>o.key),[key]);
  const fields={mode:'versions',metric:'fixes',card:opt.card,goal:opt.goal,next:key};
  await assert.rejects(api.change(request(v,'start',{...fields,next:'builtin'})),{status:409});
  v=await api.change(request(v,'start',fields));
  const id=v.trials[0].id;
  v=await api.change(request(v,'activate',{id}));
  clock.at+=1000;
  await write({type:'select',key});
  v=await api.list();
  assert.equal(v.trials[0].result.after.executed,0);
  const more=Array.from({length:5},(_,i)=>firstPass(run(6+i,clock.at+i*3600000,true)));
  await add(...more);
  clock.at+=15*DAY;
  v=await api.list();
  assert.equal(v.trials[0].result.after.n,5);
  assert.equal(v.trials[0].result.after.executed,0);
  assert.equal(v.trials[0].result.outcome,'insufficient');
  for(const r of more) {
    const data=receipt(r.input,'dev',r.id);
    await send({v:1,at:r.from,type:'receipt',data,id:goalId(data)});
  }
  v=await api.list();
  assert.equal(v.trials[0].result.after.executed,5);
  assert.equal(v.trials[0].result.outcome,'flat');
  assert.equal(v.trials[0].result.executions[0].at,Date.parse(more[0].from));
  await open().results.daily();
  await fs.writeFile(join(base,'marks.json'),JSON.stringify({works:{[more[0].id]:{sign:{status:'reject',at:str(clock.at)}}}}));
  const changed=(await api.list()).trials[0];
  assert.equal(changed.result.phase,'paused');
  assert.equal(changed.history.at(-1).result.outcome,'flat');
});

test('编号发布后中断，只能由日检按同源临时名补完，GET 不自动修复',async t=>{
  const {open,log}=await fixture(t);
  const api=open();
  const original=fs.rename;
  t.mock.method(fs,'rename',async (a,b)=>{
    if (b===log+'.head') throw Error('断写');
    return original(a,b);
  });
  await assert.rejects(api.comparisons.change(begin(await api.comparisons.list())),{code:'COMPARISONS_WRITE'});
  await assert.rejects(api.comparisons.list(),{code:'COMPARISONS_DAMAGED'});
  t.mock.restoreAll();
  await open().results.daily();
  const v=await api.comparisons.list();
  assert.equal(v.trials.length,1);
  assert.equal(v.days.length,1);
});

import { CHROME,openPage } from './helpers/chrome.mjs';
import { createWorkbenchServer } from '../workbench/server.mjs';
for(const [width,height] of [[1440,900],[1280,800]]) {
  test('对照报告 '+width+' 首次、展开、刷新、重开和缺证不发布',
    {skip:CHROME || process.env.CI ? false : '本机没有 Chrome'},async t=>{
    const {options,put,log}=await fixture(t);
    const server=createWorkbenchServer(options);
    await new Promise(r=>server.listen(0,'127.0.0.1',r));
    t.after(()=>server.close());
    const base='http://127.0.0.1:'+server.address().port;
    const url=base+'/api/comparisons';
    const post=async payload=>{
      const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
      assert.equal(r.status,200);
      return r.json();
    };
    const x=begin(await (await fetch(url)).json());
    const v=await post(x);
    await put();
    await post(request(v,'measure',{id:v.trials[0].id,goal:x.goal}));
    const p=await openPage(t,{width,height});
    const show=()=>p.go(base+'/comparisons',"!!document.querySelector('article details')");
    await show();
    const text=await p.text('main');
    assert.match(text,/1 次发生在该作业成功结束之后/);
    assert.doesNotMatch(text,/私人目标/);
    assert.ok(await p.run("!document.querySelector('form,script,input,button')"));
    await p.click('article summary');
    assert.ok(await p.has('article details[open]'));
    assert.ok(await p.run('document.documentElement.scrollWidth<=innerWidth'));
    await p.run('location.reload()');
    await p.until('刷新收起',()=>p.has('article details:not([open])'));
    await p.go('about:blank','true');
    await show();
    assert.equal(await p.text('main'),text);
    assert.deepEqual((await fs.readdir(log)).sort(),['1.json','2.json']);
    await fs.rename(log+'.head',log+'.backup');
    await p.go(base+'/comparisons',"!!document.querySelector('main[role=alert]')");
    assert.equal((await fetch(url)).status,500);
    assert.ok(!(await p.has('article')));
  });
}

test('实施回执暂时读不到时日检保留日期，恢复后只重核本账并能找回原结论', async t=>{
  const {open,put,clock,dir}=await fixture(t);
  const api=open(), x=begin(await api.comparisons.list());
  const v=await api.comparisons.change(x);
  await put();
  await api.comparisons.change(request(v,'measure',{id:v.trials[0].id,goal:x.goal}));
  const file=join(dir,'evidence/comparison-checks',sha(1)+'.json');
  await fs.rename(file,file+'.copy');
  await api.results.daily();
  const paused=await api.comparisons.list();
  assert.equal(paused.trials[0].result.phase,'paused');
  assert.deepEqual(paused.days,[]);
  assert.ok(paused.error);
  assert.equal((await api.candidates.list()).daily.length,1);
  await fs.rename(file+'.copy',file);
  clock.at+=900001;
  await api.results.daily();
  const restored=await api.comparisons.list();
  assert.equal(restored.days.length,1);
  assert.equal(restored.trials[0].result.phase,'measured');
  assert.equal(restored.trials[0].result.proof.pr,1);
});

test('跨午夜时同轮旧日报发布后不再用昨日的快照追加今天的候选或验证',async t=>{
  const {open,clock,base}=await fixture(t);
  const api=open();
  await api.comparisons.change(begin(await api.comparisons.list()));
  const rename=fs.rename;
  t.mock.method(fs,'rename',async (from,to)=>{
    if (to===join(base,'results.head')) clock.at+=DAY;
    return rename(from,to);
  });
  await api.results.daily();
  assert.deepEqual((await api.comparisons.list()).days,[]);
  assert.equal((await api.candidates.list()).daily.length,0);
  t.mock.restoreAll();
  clock.at+=900001;
  await api.results.daily();
  assert.equal((await api.comparisons.list()).days.length,1);
});

test('同一项目和原文不同预算仍共享入组队列，撤回后才可换一项',async t=>{
  const {open,clock,add}=await fixture(t);
  const second=run(2,clock.at-DAY);
  second.input.fixes=2;
  await add(second);
  const api=open().comparisons;
  let v=await api.change(begin(await api.list()));
  const other=()=>({...begin(v,'case',1),request:'different-budget'});
  await assert.rejects(api.change(other()),{status:409});
  v=await api.change(request(v,'withdraw',{id:v.trials[0].id}));
  assert.equal((await api.change(other())).trials.length,2);
});

test('版本核准试跑虽早于登记也单列实际投入，缺原件不能按零成本',async t=>{
  const {open,base,add,clock}=await fixture(t,1);
  const save=await series(join(base,'standards'));
  const write=data=>save({workflow:'dev',at:str(clock.at-100),...data});
  const trial=run(2,clock.at-DAY,true);
  trial.input.id='try-1-'+'b'.repeat(32);
  trial.key='dev/'+trial.input.id+'/';
  trial.id='verified-root';
  delete trial.input.handoff;
  trial.steps=trial.steps.filter(s=>!s[0].startsWith('relay-'));
  trial.steps.find(s=>s[0]==='review-0-0')[4].issues=['P1：交付数据不全'];
  trial.steps.push(['ask-impl-0','ask',trial.from,trial.from,{choice:'按推荐'}]);
  const p=trial.input;
  const key=await write({type:'save',engine:8,dev:8,name:'新方案',note:'只换执行方',acceptance:'',implementer:'codex'});
  await write({type:'trial',key,id:p.id,digest:hash([p.id,p.project,p.task,p.implementer,p.merge,p.autoloop])});
  await write({type:'verify',id:p.id,runId:trial.id,key});
  const api=open().comparisons;
  const view=await api.list(),opt=view.options[0];
  const op=request(view,'start',{mode:'versions',metric:'fixes',card:opt.card,goal:opt.goal,next:key});
  const current=x=>x.trials[0].result;
  const unknown=current(await api.change(op));
  assert.equal(unknown.setup.missing,1);
  assert.equal(unknown.setup.cost,null);
  const wrong=structuredClone(trial);
  wrong.id='another-root';
  await add(wrong);
  assert.equal(current(await api.list()).setup.missing,1);
  Object.assign(wrong,trial);
  await add();
  const valid=current(await api.list());
  assert.equal(valid.setup.missing,0);
  assert.equal(valid.setup.cost.agents,trial.steps.filter(([,kind])=>kind==='agent').length);
  assert.equal(valid.setup.cost.reviews,2);
  assert.equal(valid.setup.cost.fixes,1);
  assert.equal(valid.setup.cost.answers,1);
  assert.ok(valid.setup.cost.problems>0);
  assert.equal(valid.setup.cost.resume,0);
  // 改前一条 P1，改后为零，前置试跑一条。其余投入全部抵平且净收益达标。
  const row={start:0,end:1,valid:true,state:'done',child:'none',handoffs:0,resume:0,
    cost:valid.setup.cost,answers:1,problems:0,version:'new',provider:'codex',actors:['codex']};
  const b=Array.from({length:5},(_,id)=>({...row,id}));
  const a=b.map((x,i)=>({...x,id:i+5,version:'old',provider:'claude',actors:['claude'],
    answers:3,problems:i===0?1:0,critical:i===0,
    cost:i?x.cost:Object.fromEntries(Object.entries(x.cost).map(([k,v])=>[k,2*v]))}));
  const plan={mode:'versions',metric:'answers',base:'old',next:'new',from:'claude',to:'codex',minimum:1};
  const check=setup=>compare(plan,a,b,16*DAY,setup);
  assert.equal(check(null).outcome,'limited');
  assert.equal(valid.setup.cost.problems,1);
  assert.equal(check({...valid.setup,critical:false}).outcome,'limited');
  assert.equal(check(valid.setup).outcome,'insufficient');
  assert.match(check(valid.setup).reason,/前置试跑.*质量/);
  assert.equal(valid.setup.critical,true);
  const {comparisonHtml}=await import('../workbench/comparison-report.mjs');
  const html=comparisonHtml(await api.list());
  assert.match(html,/候选版本前置试跑 1 次[^<]*续办 0[^<]*本人答复 1[^<]*风险线索 [1-9]/);
  assert.equal(valid.before.n,1);
});

for (const [width,height] of [[1440,900],[1280,800]]) {
  test('对照报告 '+width+' 展开批次核算，逐项展示失败、重试和超期情况',
    {skip:CHROME || process.env.CI ? false : '本机没有 Chrome'},async t=>{
    const {options}=await fixture(t,5);
    const server=createWorkbenchServer(options);
    const api=server.api.comparisons;
    await api.change(begin(await api.list(),'practice'));
    await new Promise(r=>server.listen(0,'127.0.0.1',r));
    t.after(()=>server.close());
    const page=await openPage(t,{width,height});
    await page.go('http://127.0.0.1:'+server.address().port+'/comparisons',"!!document.querySelector('article summary')");
    await page.run('document.fonts.ready.then(()=>true)');
    await page.click('article summary');
    const body=await page.text('main');
    for (const label of ['超期完成','未交齐','总步骤','审查退回','重试未知','耗时未知','已知耗时','本人答复'])
      assert.ok(body.includes(label),label);
    assert.ok(await page.run('document.documentElement.scrollWidth<=innerWidth'));
  });
}

test('正式改后批次的一条 P1 不能被旧批次的一条 P1 抵消',async t=>{
  const {open,add,clock,put}=await fixture(t);
  const clean=(n,at)=>firstPass(run(n,at));
  await add(...Array.from({length:4},(_,i)=>clean(2+i,t0+(i+1)*3600000)));
  const api=open().comparisons;
  let v=await api.change(begin(await api.list(),'practice'));
  const id=v.trials[0].id;
  await api.change(request(v,'activate',{id}));
  const flagged=run(6,clock.at);
  flagged.steps.find(s=>s[0]==='review-0-0')[4].issues=['[P1] 缺少验收项'];
  await add(flagged,...Array.from({length:4},(_,i)=>clean(7+i,clock.at+(i+1)*3600000)));
  clock.at+=DAY;
  v=await api.list();
  for (const [i,goal] of v.trials[0].assigned.entries()) {
    await put(i+6);
    v=await api.change(request(v,'measure',{id,goal},'risk-'+i));
  }
  clock.at+=15*DAY;
  const r=(await open().comparisons.list()).trials[0].result;
  assert.deepEqual([r.before.problems,r.after.problems,r.difference],[1,1,1]);
  assert.equal(r.outcome,'worse');
  assert.match(r.reason,/质量/);
});

// D1 用上面的真实 B2 登记、冻结和日检，不向方法接口传入任何分数或版本结论。
test('只有一件的有限支持不能复用。放弃只针对本条依据，重开不重推，原对照不撤回',async t=>{
  const {open,put,add,clock,base}=await fixture(t);
  const api=open(), b=api.comparisons;
  const start=begin(await b.list());
  let v=await b.change(start);
  const id=v.trials[0].id;
  await put();
  v=await b.change(request(v,'measure',{id,goal:start.goal}));
  assert.equal(v.trials[0].result.outcome,'limited');
  const view=await api.methods.list();
  assert.equal(view.options.length,0);
  assert.equal(view.cards.find(x=>x.key===start.card).phase,'case');
  await assert.rejects(api.methods.change(request(view,'keep',{id,reason:'evidence'})),{status:409});
  const drop=request(view,'discard',{id:start.card,reason:'cost'});
  const saved=await api.methods.change(drop);
  assert.equal(saved.cards.find(x=>x.key===start.card).phase,'discarded');
  assert.equal((await open().methods.change(drop)).revision,saved.revision);
  await assert.rejects(api.methods.change({...drop,reason:'risk'}),{status:409});
  assert.deepEqual((await b.list()).trials,v.trials);
  await add(run(2,clock.at-DAY));
  const newer=await open().methods.list();
  assert.ok(newer.cards.some(x=>x.rule==='checks' && x.key!==start.card && x.phase!=='discarded'));
  assert.equal(newer.history[0].reason,'cost');
  assert.doesNotMatch(await fs.readFile(join(base,'methods.head'),'utf8'),/私人目标|someone|\/repo\//);
});

function noUnknown(n,at,changed=false){
  const d=firstPass(run(n,at,changed));
  d.steps.find(s=>s[0]==='main-check-0')[4].state='pending';
  return d;
}
async function methodsFixture(t,count=5) {
  // 原版多一次调用失败，抵平新版试跑的实现步骤。正常批次仍须逐项通过 B2。
  const f=await fixture(t,5,(n,at)=>{
    const d=run(n,at), i=d.steps.findIndex(s=>s[0]==='impl-0');
    const retry=structuredClone(d.steps.find(s=>s[0]==='relay-impl-0'));
    retry[0]='relay-impl-1';
    Object.assign(retry[4],{point:'impl-1',turn:3});
    d.steps[i][0]='impl-1';
    d.steps.splice(i,0,['impl-0','agent',d.from,d.from,null,{who:'claude',failed:'interrupted'}],retry);
    return d;
  });
  const {open,clock,base,add}=f;
  const trial=noUnknown(99,clock.at-DAY,true);
  trial.input.id='try-1-'+'d'.repeat(32);
  trial.key='dev/'+trial.input.id+'/';
  trial.id='trial-99';
  delete trial.input.handoff;
  trial.steps=trial.steps.filter(s=>!s[0].startsWith('relay-'));
  await add(trial);
  const version=await series(join(base,'standards')),send=await series(join(base,'goals'));
  const write=data=>version({workflow:'dev',at:str(clock.at-100),...data});
  const key=await write({type:'save',engine:8,dev:8,name:'候选',note:'只换首选',acceptance:'',implementer:'codex'});
  const p=trial.input;
  await write({type:'trial',key,id:p.id,digest:hash([p.id,p.project,p.task,p.implementer,p.merge,p.autoloop])});
  await write({type:'verify',id:p.id,runId:trial.id,key});
  const append=async(...runs)=>{
    await add(...runs);
    for(const r of runs){
      const data=receipt(r.input,'dev',r.id);
      await send({v:1,at:r.from,type:'receipt',data,id:goalId(data)});
    }
  };
  const api=open(),b=api.comparisons;
  let v=await b.list();
  const o=v.options.find(x=>x.rule==='checks');
  v=await b.change(request(v,'start',{mode:'versions',metric:'fixes',card:o.card,goal:o.goal,next:key}));
  const id=v.trials[0].id;
  await b.change(request(v,'activate',{id}));
  clock.at+=1000;
  await write({type:'select',key});
  await append(...Array.from({length:count},(_,i)=>noUnknown(6+i,clock.at+i*3600000,true)));
  clock.at+=(count===5?15:31)*DAY;
  await api.results.daily();
  const r=(await b.list()).trials[0].result;
  assert.equal(r.outcome,count===5?'limited':'insufficient',r.reason);
  const input=request(await api.methods.list(),'keep',{id,reason:'evidence'});
  const keep=()=>api.methods.change(input);
  return {...f,append,api,id,input,keep,key};
}
test('保留不改选用。只匹配同项目完整正文，真实交回后才能报告实施，同因复发停止，复原分两步',async t=>{
  const {open,clock,api,append,key,keep,input,id,runs,base}=await methodsFixture(t);
  const original=await api.standards.read();
  await assert.rejects(api.methods.change({...input,score:5}),{status:400});
  const v=await keep();
  assert.equal(v.items[0].status,'available');
  assert.equal((await open().methods.change(input)).revision,v.revision);
  const q={workflow:'dev',project:runs[0].input.project,task:'私人目标'};
  for(const diff of [{project:'unrelated'},{workflow:'task'},{task:'私人目标！'}])
    assert.equal((await api.methods.match({...q,...diff})).recommendation,null);
  const hit=await api.methods.match(q);
  assert.equal(hit.recommendation.next,key);
  assert.doesNotMatch(JSON.stringify(hit),/私人目标/);
  assert.deepEqual(await api.standards.read(),original);
  await append(noUnknown(11,clock.at,true));
  clock.at+=DAY;
  clock.reads=0;
  await api.results.daily();
  assert.equal(clock.reads,1);
  assert.equal((await open().methods.list()).items[0].status,'applied');
  const bad=firstPass(run(12,clock.at,true));
  await append(bad);
  clock.at+=DAY;
  assert.equal((await api.methods.match(q)).recommendation,null);
  await api.results.daily();
  const paused=await api.methods.list();
  assert.equal(paused.items[0].status,'stopped');
  assert.equal(paused.items[0].stop.reason,'repeat');
  assert.equal(paused.items[0].stop.root,bad.id);
  assert.equal(paused.items[0].selected,key);
  await assert.rejects(api.methods.change(request(paused,'restore',{id,reason:'revert'})),{status:409});
  const selected=await api.standards.select({revision:original.revision,standard:'builtin',workflow:'dev'});
  const confirm=request(await api.methods.list(),'restore',{id,reason:'revert'});
  assert.equal((await api.methods.change(confirm)).items[0].recovery.status,'selected');
  clock.at+=1000;
  await append(noUnknown(13,clock.at));
  clock.at+=DAY;
  await api.results.daily();
  const checked=await open().methods.list();
  assert.equal(checked.items[0].recovery.status,'verified');
  assert.equal(checked.items[0].recovery.root,'dev-13');
  assert.equal(checked.items[0].status,'stopped');
  assert.deepEqual(await api.standards.read(),selected);
  assert.deepEqual((await api.methods.change(input)).items,checked.items);
  assert.ok(checked.history.some(e=>e.action==='stop' && e.reason==='repeat'));
  const dir=join(base,'methods');
  for(const file of await fs.readdir(dir)) assert.doesNotMatch(await fs.readFile(join(dir,file),'utf8'),/私人目标|someone|\/repo\//);
  clock.reads=0;
  await open().results.daily();
  assert.equal(clock.reads,0);
});

test('撤回观察、停止推荐和选回分开。原选用不动，第一件偏离后不能跳到成功件',async t=>{
  const {api,keep,id,key,clock,append,open}=await methodsFixture(t);
  await keep();
  await api.comparisons.change(request(await api.comparisons.list(),'withdraw',{id}));
  const v=await api.methods.list();
  assert.equal(v.items[0].stop.reason,'withdrawn');
  assert.equal(v.items[0].selected,key);
  assert.equal(v.items[0].recorded,false);
  await api.results.daily();
  const saved=await open().methods.list();
  assert.equal(saved.items[0].recorded,true);
  assert.equal(saved.items[0].recovery,undefined);
  const s=await api.standards.read();
  await api.standards.select({workflow:'dev',standard:'builtin',revision:s.revision});
  const select=request(await api.methods.list(),'restore',{id,reason:'revert'});
  await api.methods.change(select);
  await append(noUnknown(11,clock.at,true),noUnknown(12,clock.at+3600000));
  clock.at+=DAY;
  await api.results.daily();
  const result=(await open().methods.list()).items[0];
  assert.equal(result.recovery.status,'deviated');
  assert.equal(result.recovery.root.startsWith('std-1-'),true);
  await assert.rejects(api.methods.change(request(await api.methods.list(),'restore',{id,reason:'revert'},'again')),{status:409});
});

test('同版实践必须逐件回读同提交作业；没有回执不推断实施，丢失已核实的行为则停止',async t=>{
  const {open,put,add,clock,base}=await fixture(t,5);
  const api=open(), b=api.comparisons;
  const v=await b.change(begin(await b.list(),'practice'));
  const id=v.trials[0].id;
  await b.change(request(v,'activate',{id}));
  const appendReceipt=await series(join(base,'goals'));
  async function next(n,at) {
    const d=firstPass(run(n,at));
    await add(d);
    const data=receipt(d.input,'dev',d.id);
    await appendReceipt({v:1,at:d.from,type:'receipt',data,id:goalId(data)});
  }
  for(let n=6;n<=10;n++) await next(n,clock.at+n*3600000);
  clock.at+=DAY;
  for(const [i,goal] of (await b.list()).trials[0].assigned.entries()) {
    await put(i+6);
    await b.change(request(await b.list(),'measure',{id,goal},'proof-'+i));
  }
  clock.at+=15*DAY;
  await api.results.daily();
  const pending=await api.methods.list();
  assert.equal(pending.options.length,1);
  await api.methods.change(request(pending,'keep',{id,reason:'evidence'}));
  await next(11,clock.at);
  clock.at+=DAY;
  assert.equal((await api.methods.list()).items[0].status,'waiting');
  await put(11);
  await api.results.daily();
  const stored=await open().methods.list();
  assert.equal(stored.items[0].status,'applied');
  assert.match(stored.items[0].applied[0].behavior,/^[a-f0-9]{64}$/);
  await put(11,{});
  clock.at+=DAY;
  await api.results.daily();
  await put(11);
  const checked=await api.methods.list();
  assert.equal(checked.items[0].status,'stopped');
  assert.equal(checked.items[0].stop.reason,'changed');
  assert.equal(checked.items[0].applied.length,1);
});

test('保留前的新反例、提交中的旧依据及并发决定都要拦住。重新选中同版不能自动续荐',async t=>{
  const {api,open,input,keep,id,append,key,clock}=await methodsFixture(t);
  const result=await Promise.allSettled([keep(),open().methods.change({...input,request:'duplicate'})]);
  assert.equal(result.filter(x=>x.status==='fulfilled').length,1);
  const view=await api.methods.list();
  assert.equal(view.history.length,1);
  const stop=request(view,'stop',{id,reason:'cost'});
  const original=await api.standards.read();
  const previous=await api.standards.select({workflow:'dev',standard:'builtin',revision:original.revision});
  await api.standards.select({workflow:'dev',standard:key,revision:previous.revision});
  await assert.rejects(api.methods.change(stop),{status:409});
  assert.equal((await api.methods.list()).items[0].stop.reason,'selection');
  await append(noUnknown(11,clock.at,true));
  clock.at+=DAY;
  await api.results.daily();
  assert.equal((await open().methods.list()).items[0].status,'stopped');
  const other=await methodsFixture(t);
  await other.append(run(11,other.clock.at,true));
  other.clock.at+=DAY;
  await assert.rejects(other.keep(),{status:409});
  assert.equal((await other.api.methods.list()).options.length,0);
});

test('日检中断保留上一日，GET 不补写，退避后只恢复方法账，旧报告不受影响', async t=>{
  const {open,clock,base,api,keep,append}=await methodsFixture(t);
  await keep();
  const bad=run(11,clock.at,true);
  await append(bad);
  clock.at+=DAY;
  const head=join(base,'methods.head');
  const rename=fs.rename;
  let interrupted=0;
  fs.rename=async (a,b)=>{
    if(b===head){interrupted++;throw Error('断写');}
    return rename(a,b);
  };
  try{await api.results.daily();}finally{fs.rename=rename;}
  assert.equal(interrupted,1);
  await assert.rejects(open().methods.list(),{code:'METHODS_DAMAGED'});
  const original=(await api.comparisons.list()).days;
  assert.equal(original.length,2);
  clock.reads=0;
  await api.results.daily();
  assert.equal(clock.reads,0);
  clock.at+=901000;
  await api.results.daily();
  assert.equal(clock.reads,0);
  const view=await open().methods.list();
  assert.equal(view.days.length,1);
  assert.equal(view.items[0].stop.reason,'risk');
  assert.equal(view.items[0].stop.root,bad.id);
  assert.deepEqual((await api.comparisons.list()).days,original);
  clock.at+=3*DAY;
  await open().results.daily();
  assert.equal((await open().methods.list()).days.length,1);
});

for(const [width,height] of [[1440,900],[1280,800]]) {
  test('方法复用 '+width+' 只读报告、原件、预匹配和登记回读', async t=>{
    const {options,clock,base,put,runs}=await fixture(t);
    const server=createWorkbenchServer(options);
    await new Promise(r=>server.listen(0,'127.0.0.1',r));
    t.after(()=>server.close());
    const host='http://127.0.0.1:'+server.address().port;
    const post=(url,body)=>fetch(host+url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    const b=server.api.comparisons, start=begin(await b.list());
    const {trials:[{id}]}=await b.change(start);
    await put();
    await b.change(request(await b.list(),'measure',{id,goal:start.goal}));
    clock.reads=0;
    const page=await openPage(t,{width,height});
    const open=async()=>page.go(host+'/methods',"!!document.querySelector('article summary')");
    await open();
    await page.run('document.fonts.ready.then(()=>true)');
    assert.equal(clock.reads,1);
    assert.match(await page.text('main'),/仅限个案/);
    assert.match(await page.text('main'),/#1\b/);
    await page.click('article summary');
    assert.ok(await page.has('article details[open]'));
    assert.equal(await page.run("document.querySelector('article a').getAttribute('href')"),'/#/dev-1/report');
    assert.ok(await page.run("!document.querySelector('script,button,input,form') && document.documentElement.scrollWidth<=innerWidth"));
    assert.doesNotMatch(await page.text('main'),/私人目标|someone|\/repo\//);
    await page.run('location.reload()');
    await page.until('reload',()=>page.has('article details:not([open])'));
    await page.go('about:blank','true');
    await open();
    const item=await (await fetch(host+'/api/methods')).json();
    const body={project:runs[0].input.project,task:runs[0].input.task,workflow:'dev'};
    assert.equal((await (await post('/api/methods/match',body)).json()).recommendation,null);
    assert.equal((await post('/api/methods/match',{...body,record:true})).status,400);
    assert.equal((await post('/api/methods',request(item,'keep',{id,reason:'evidence'}))).status,409);
    await assert.rejects(fs.stat(join(base,'methods')),{code:'ENOENT'});
    assert.equal((await post('/api/methods',request(item,'discard',{id:start.card,reason:'cost'}))).status,200);
    await open();
    assert.match(await page.text('main'),/已放弃/);
  });
}

test('改后四件封账，窗口内启动的第五件迟到只暂停，原封账与方法准入均不被改写',async t=>{
  const {open,clock,append,id}=await methodsFixture(t,4);
  const {result,history,activation}= (await open().comparisons.list()).trials[0];
  assert.deepEqual([result.phase,result.members.length,result.outcome],['closed',4,'insufficient']);
  assert.deepEqual(history.at(-1).result.members,result.members);
  const start=activation.at+DAY;
  assert.ok(start>result.members.at(-1).start && start<activation.until);
  await append(noUnknown(10,start,true));
  const api=open(), trial=(await api.comparisons.list()).trials[0], view=await api.methods.list();
  assert.deepEqual([trial.result.phase,trial.result.outcome,view.options.length],['paused','insufficient',0]);
  await assert.rejects(api.methods.change(request(view,'keep',{id,reason:'evidence'})),{status:409});
  clock.at+=DAY;
  await api.results.daily();
  const reopened=(await open().comparisons.list()).trials[0];
  assert.equal(reopened.result.phase,'paused');
  assert.deepEqual(reopened.history.find(h=>h.result.phase==='closed').result.members,result.members);
  assert.equal((await open().methods.list()).options.length,0);
});

test('同毫秒两件都不能选作恢复凭据，日检与重开后仍提示待核对',async t=>{
  const {api,keep,id,clock,append,open}=await methodsFixture(t);
  const kept=await keep();
  await api.methods.change(request(kept,'stop',{id,reason:'scope'}));
  const s=await api.standards.read();
  await api.standards.select({workflow:'dev',standard:'builtin',revision:s.revision});
  await api.methods.change(request(await api.methods.list(),'restore',{id,reason:'revert'}));
  await append(noUnknown(11,clock.at,true),noUnknown(12,clock.at));
  clock.at+=DAY;
  await api.results.daily();
  const v=await open().methods.list();
  assert.equal(v.items[0].recovery.status,'ambiguous');
  assert.equal(v.items[0].recovery.count,2);
  assert.equal(v.history.at(-1).status,'ambiguous');
  assert.match(methodHtml(v),/无法确定第一件/);
  assert.doesNotMatch(methodHtml(v),/已核实第一件按原版执行/);
  await assert.rejects(api.methods.change(request(v,'restore',{id,reason:'revert'},'again')),{status:409});
});
