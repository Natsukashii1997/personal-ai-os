import test from 'node:test';
import assert from 'node:assert/strict';
import { hash } from '../workbench/journal.mjs';
import { checkpoint,methodView,preview } from '../workbench/method-evidence.mjs';
import { scopeKey } from '../workbench/comparison-facts.mjs';

function recoveryFixture() {
  const plan={id:'tracked',kind:'task',engine:3,child:'8',track:'host',from:'claude',to:'codex',
    base:'builtin',next:hash(2),mode:'versions',scope:'expected',match:'correct'};
  const flow={selected:0,versions:[{number:0,key:'builtin',implementer:'claude'}],selections:[{key:'builtin',at:99}]};
  const data={at:100,facts:[{root:'started'}],view:{units:[],pending:[{request:'before'}]},
    catalog:{task:flow},trials:[],report:{cards:[]}};
  const state={plan,at:10,applied:[],stop:{reason:'risk'},check:checkpoint(plan,data)};
  const c={items:new Map([[plan.id,state]])};
  const verify=async()=> (await methodView(c,data)).items[0].recovery;
  const task=(root,patch={})=>({root,id:root,version:plan.base,start:100,executedAt:101,end:102,state:'done',
    provider:plan.from,actors:[plan.from],scope:plan.scope,match:plan.match,child:'8',valid:true,...patch});
  data.at=120;
  data.view.units=[{root:'started',source:'receipt'},{root:'queued',request:'before',source:'receipt'},{root:'next',request:'after',source:'receipt'}];
  data.facts=[task('started'),task('queued'),task('another',{match:'other'}),task('trial',{trial:true})];
  return {verify,data,task,state,flow};
}

test('托管分步选回后排除原队列、同毫秒已存在的运行、试跑和异范围目标',async()=>{
  const {verify,data,task}=recoveryFixture();
  assert.equal((await verify()).status,'selected');
  data.facts.push(task('next'));
  assert.equal((await verify()).root,'next');
  assert.equal((await verify()).status,'verified');
  for (const patch of [{valid:false},{child:'7'},{actors:['codex']},{version:'legacy'},{scope:'other'},
    {critical:true},{handoffs:1},{provider:'codex'},{executedAt:99},{end:121},{state:'unverified'}]) {
    data.facts[data.facts.length-1]=task('next',patch);
    assert.equal((await verify()).status,'deviated',JSON.stringify(patch));
  }
  data.facts[data.facts.length-1]=task('next');
  data.view.units.at(-1).source='snapshot';
  assert.equal((await verify()).status,'deviated');
});

test('不兼容版本、核实后丢失或选择历史往返，不能宣称恢复',async()=>{
  const {verify,data,task,state,flow}=recoveryFixture();
  data.facts.push(task('next'));
  state.checked=await verify();
  data.facts.pop();
  assert.equal((await verify()).status,'changed');
  delete state.checked;
  flow.selections.push({key:hash(2),at:111},{key:'builtin',at:112});
  assert.equal((await verify()).status,'changed');
  state.plan.child='7';
  assert.equal((await verify()).status,'incompatible');
  assert.equal(checkpoint(state.plan,data),null);
});

test('匹配保留夜班与在场的区别，歧义和重复验收尾部不建议',()=>{
  const input={project:'/repo',workflow:'dev',task:'交付',queued:true};
  const match=hash([hash(input.project),'dev',input.task]);
  const catalog={dev:{selected:0,versions:[{acceptance:''}]}};
  const scope=scopeKey(match,8,{handoff:true,merge:true,autoloop:true,night:'day'},true,'',[null,null,null],'');
  const method={recommend:true,match,scope,id:'x',track:'host'};
  assert.equal(preview(input,[method],catalog).recommendation.id,'x');
  for(const other of [{...input,queued:false},{...input,task:'交付\n\n【本版验收要求】\na'}])
    assert.equal(preview(other,[method],catalog).recommendation,null);
  assert.equal(preview(input,[method,method],catalog).recommendation,null);
});
