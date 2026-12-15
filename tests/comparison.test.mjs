import test from 'node:test';
import assert from 'node:assert/strict';
import { compare, batch, DAY } from '../workbench/comparison.mjs';

const make = (id, edits={}) => ({
  id, start:0, end:200, state:'done', stamp:'original', provider:'claude', actors:['claude'],
  version:'A', handoffs:0, answers:2, problems:0, critical:false, child:'8', valid:true,
  cost:{agents:5, fixes:2, impl:1, reviews:2, returned:2, other:0, failed:0, retried:0,
    attemptsUnknown:0, knownMs:400, unknownTime:0}, resume:0, ...edits,
});
const plan={mode:'versions', metric:'answers',minimum:1,base:'A',next:'B',from:'claude',to:'codex'};
const old=Array.from({length:5},(_,i)=>make('a'+i));
const fresh=(n=5)=>Array.from({length:n},(_,i)=>make('b'+i,{provider:'codex',version:'B',actors:['codex'],answers:1}));
const result=(b,a=old,at=16*DAY)=>compare(plan,a,b,at);

test('小基准不能靠百次后续成功补足，同人执行、改名和未实施都不能给支持',()=>{
  assert.equal(result(fresh(100),old.slice(0,1)).outcome,'insufficient');
  const b=fresh();
  assert.equal(result(b).outcome,'limited');
  b[0].actors=['claude'];
  assert.equal(result(b).outcome,'insufficient');
  assert.equal(result(b).after.n,5);
  assert.equal(result(b).after.executed,4);
  b[0].actors=[];
  assert.equal(result(b).outcome,'insufficient');
  assert.equal(compare({...plan,to:'claude'},old,fresh(),16*DAY).outcome,'insufficient');
  assert.equal(result(fresh().map(x=>({...x,answers:2}))).outcome,'flat');
});
test('首发每件少一次，续办每件多两次，全程 10 到 15，阻止推荐',()=>{
  const b=fresh().map(x=>({...x,resume:2,cost:{...x.cost,fixes:3}}));
  const r=result(b);
  assert.equal(r.before.cost.fixes,10);
  assert.equal(r.after.cost.fixes,15);
  assert.equal(r.after.resume,10);
  assert.equal(r.outcome,'worse');
});
test('未到期、超期、未交齐、零分母、证据缺失、权限和交接不能静默剔除',()=>{
  assert.equal(result(fresh(),old,3*DAY).outcome,'insufficient');
  const b=fresh();
  b[0].end=8*DAY;
  assert.equal(result(b).after.delivered,4);
  assert.equal(result(b).outcome,'worse');
  for (const patch of [{valid:false},{child:'7'},{handoffs:1},{version:'A'},{state:'unverified'}]) {
    const r=result(fresh().map(x=>({...x,...patch})));
    assert.equal(r.outcome,'insufficient');
    assert.equal(r.after.n,5);
  }
  assert.equal(result(fresh().map(x=>({...x,critical:true}))).outcome,'worse');
  const none=result(fresh().map(x=>({...x,state:'incomplete'})));
  assert.equal(none.after.value,null);
  assert.equal(none.outcome,'worse');
});
test('连续批次冻结同毫秒已有编号，未交齐和换家留在首五，跨截止不补样本',()=>{
  const data=fresh(8).map((x,i)=>({...x,start:i<3?10:i+10}));
  data[2].state='incomplete';
  const b=batch(data,10,['b0'],30*DAY);
  assert.deepEqual(b.map(x=>x.id),['b1','b2','b3','b4','b5']);
  assert.equal(b[1].state,'incomplete');
  assert.deepEqual(batch(data,10,['b0'],11).map(x=>x.id),['b1','b2']);
});

import { checkTiming } from '../workbench/comparison-facts.mjs';
test('主干执行只认同仓同提交的正式检查，不把等待、查询、休眠相加',()=>{
  const src={repo:'me/test',sha:'1'.repeat(40),queries:[
    {start:6000,end:6050,state:'unknown'},{start:9000,end:9010,state:'passing'}],waits:[100,200]};
  const run={id:15,name:'ci',repo:'Me/test',html_url:'https://github.com/Me/test/actions/runs/15',run_attempt:1,
    head_sha:src.sha,status:'completed',conclusion:'success',event:'push',head_branch:'main',
    run_started_at:new Date(0).toISOString(),updated_at:new Date(5000).toISOString()};
  const job={...run,run_id:run.id,workflow_name:'ci',id:6,html_url:run.html_url+'/job/6',name:'check',
    started_at:new Date(1000).toISOString(),completed_at:new Date(5000).toISOString()};
  const result=checkTiming(src,{run,job});
  assert.deepEqual([result.queryMs,result.waitMs,result.sleepMs,result.jobMs,result.lagMs,result.explained],
    [60,300,null,4000,4010,1]);
  for(const patch of [{run_id:8},{name:'lint'},{head_sha:'2'.repeat(40)},{head_branch:'topic'},
    {run_attempt:2},{status:'pending'},{conclusion:'failure'},{completed_at:'broken'},{html_url:'https://other'}])
    assert.equal(checkTiming(src,{run,job:{...job,...patch}}),null);
  for(const patch of [{event:'pull_request'},{repo:'other/test'},{head_sha:'0'.repeat(40)}])
    assert.equal(checkTiming(src,{job,run:{...run,...patch}}),null);
});

test('按期都交齐四件，超期从八天拖到二十天，不能给有限支持',()=>{
  const a=old.map((x,i)=>({...x,end:(i===4?8:2)*DAY}));
  const b=fresh().map((x,i)=>({...x,end:(i===4?20:2)*DAY}));
  const r=result(b,a,35*DAY);
  assert.deepEqual([r.before.delivered,r.after.delivered],[4,4]);
  assert.equal(r.outcome,'worse');
  assert.equal(r.after.slowestMs,20*DAY);
  assert.equal(r.after.value,5/4);
  b[4].state='incomplete';
  const stopped=result(b,a,35*DAY);
  assert.equal(stopped.outcome,'worse');
  assert.equal(stopped.after.incomplete,1);
  assert.equal(stopped.after.oldestOpenMs,35*DAY);
});

test('超期最长都为二十天，其余超期变慢也要发现，保持按期组原来的时长约束',()=>{
  const set=(rows,days)=>rows.map((x,i)=>({...x,end:days[i]*DAY}));
  const a=set(old,[1,1,2,8,20]);
  for(const days of [[1,1,2,10,20],[1,1,3,8,20]]) {
    assert.equal(result(set(fresh(),days),a,35*DAY).outcome,'worse');
  }
  assert.equal(result(set(fresh(),[1,1,2,8,20]),a,35*DAY).outcome,'limited');
});

test('同版补核后仍缺依据的查询增加算恶化，未变和微降才算无改善',()=>{
  const p={mode:'practice',metric:'unresolved',minimum:1};
  const a=old.map(x=>({...x,unknown:2}));
  const b=a.map(x=>({...x,id:'new-'+x.id,unknown:3,proof:{explained:1}}));
  const run=()=>compare(p,a,b,18*DAY).outcome;
  assert.equal(run(),'flat');
  b[2].unknown++;
  assert.equal(run(),'worse');
  b[2].unknown-=2;
  assert.equal(run(),'flat');
});

import { comparisonHtml } from '../workbench/comparison-report.mjs';
test('报告展示全程步骤拆解和单件增幅，含总步数未变时的审查转移',()=>{
  const b=fresh().map(x=>({...x,cost:{...x.cost,fixes:1,reviews:3}}));
  const r=result(b);
  const html=comparisonHtml({trials:[{id:'case',plan:{...plan,at:0,deadline:DAY},history:[],
    result:{...r,phase:'closed'}}],options:[],days:[]});
  for(const word of ['实现','审查','返修','审查退回','其他','失败','重试','已知耗时','续办','未交齐','超期完成'])
    assert.ok(html.includes(word),word);
  assert.match(html,/审查[^<]*<.{0,100}10.{0,90}15.{0,120}每件增加/);
});

test('五件按期时任一顺位变慢都不能支持，原始顺序不同不影响分布',()=>{
  const a=old.map((x,i)=>({...x,end:(i+1)*DAY}));
  const b=fresh().map((x,i)=>({...x,end:(i+1)*DAY}));
  assert.equal(result(b.toReversed(),a).outcome,'limited');
  for(let k=0;k<5;k++){
    const r=result(b.map((x,i)=>i===k?{...x,end:x.end+DAY}:x),a);
    assert.equal(r.outcome,'worse','慢在第 '+(k+1)+' 个顺位');
    if (k===1) assert.deepEqual([r.after.medianMs,r.after.slowestMs],[3*DAY,5*DAY]);
  }
});

test('真实未完件无结束时间，已证实未交齐和来源未知必须分开处理',()=>{
  const b=fresh();
  b[0].end=null;
  b[0].state='incomplete';
  assert.equal(result(b).outcome,'worse');
  assert.equal(result(b).after.incomplete,1);
  assert.equal(result(b,old,5*DAY).outcome,'insufficient');
  for(const state of ['unverified','done']) {
    b[0].state=state;
    assert.equal(result(b).outcome,'insufficient');
    assert.equal(result(b).after.incomplete,0);
  }
});

test('试跑的人力、风险与续办全部计入推广，不能由其他步骤的节省抵消',()=>{
  const a=old.map(x=>({...x,answers:1,problems:0,cost:{...x.cost,fixes:3,agents:9}}));
  const b=fresh();
  const p={...plan,metric:'fixes'};
  const cost=Object.fromEntries(Object.keys(a[0].cost).map(k=>[k,0]));
  Object.assign(cost,{answers:0,resume:0,problems:0,agents:1});
  const check=extra=>compare(p,a,b,16*DAY,{cost:{...cost,...extra},missing:0});
  assert.equal(check({}).outcome,'limited');
  for(const key of ['answers','problems','resume','fixes']) {
    const r=check({[key]:1});
    assert.equal(r.outcome,'insufficient',key);
    assert.equal(r.after.n,5);
    assert.equal(r.after.cost.agents,25);
  }
});
