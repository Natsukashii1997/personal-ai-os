import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createWorkbenchApi, createWorkbenchServer } from '../workbench/server.mjs';
import { readT3 } from '../workbench/t3-db.mjs';
import { readCandidates } from '../verify/candidates.mjs';
import { at, devRun, nightRuns, makeT3Db } from './helpers/t3-db.mjs';
import { facts } from '../workbench/retrospect.mjs';

const run = (id = 'one') => devRun({ id, key:'dev/' + id + '/', status: 'stopped',
  input:{ ...devRun().input, id }, result:{}, prs:[],
  steps:[['impl-0', 'agent', at('0:00'), at('0:02'), { blocked:'绝不能复制的原文' }]] });
async function fixture(t, runs = [run()]) {
  const dir = await fs.mkdtemp(join(tmpdir(), 'candidate-daily-'));
  t.after(() => fs.rm(dir, { recursive:true, force:true }));
  const file = makeT3Db(join(dir,'db'), { runs });
  const base = join(dir,'workbench'), log = join(base, 'candidates');
  const clock = { time:at('7:00'), reads:0, scans:0 };
  const reject = () => assert.fail('只读复盘禁止派发、联网和通知');
  const options = { homeDir:dir, dataDir:dir, now:()=>new Date(clock.time), runT3:reject, sendFeishu:reject,
    github:{ prs:reject, issues:reject }, readDb(fn) {
      clock.reads++;
      return readT3(file, db => {
        for (const key of ['costs', 'works']) {
          const original = db[key];
          db[key] = (...args) => { clock.scans++; return original.apply(db,args); };
        }
        return fn(db);
      });
    } };
  const create = () => createWorkbenchApi(options);
  const sql = q => {
    const db = new DatabaseSync(file);
    try { db.exec(q); } finally { db.close(); }
  };
  const entry = async n => JSON.parse(await fs.readFile(join(log, n + '.json'), 'utf8')).event;
  return { clock, file, dir, base, log, create, sql, entry, options };
}

test('两账共用一次扫描和评审。同日并发、重启及跨日休眠不重记，不把原文或路径存入日志', async t => {
  const f = await fixture(t);
  const a = f.create();
  const inspect = t.mock.method(a.thinking,'results');
  await Promise.all([a.results.daily(),a.results.daily()]);
  await f.create().results.daily();
  assert.deepEqual([f.clock.reads, f.clock.scans, inspect.mock.callCount()], [1,1,1]);
  const first = await f.entry(1);
  assert.equal(first.day,'2026-12-09');
  assert.equal(first.added.length,1);
  assert.equal(first.added[0].rule,'blocked');
  assert.doesNotMatch(JSON.stringify(first),/绝不能复制|\/repo|导出按钮|impl-0|one"/);
  const report = await a.candidates.list();
  assert.equal(report.cards[0].key,first.added[0].key);
  assert.equal(report.daily[0].added.length,1);
  assert.deepEqual(await readCandidates({dir:f.base, homeDir:f.dir,file:f.file,now:f.options.now}),report);
  f.clock.time=at('74:30');
  await a.results.daily();
  assert.deepEqual(await fs.readdir(f.log).then(x=>x.sort()),['1.json','2.json']);
  const second = await f.entry(2);
  assert.equal(second.day,'2026-12-12');
  assert.deepEqual(second.added,[]);
  assert.deepEqual(second.keys,first.keys);
  assert.equal((await a.results.list()).daily.length,2);
});

test('同日手动只读重算，不沿用已失效候选。次日新增证据重评，恢复旧证据时复用旧键', async t => {
  const f=await fixture(t);
  const a=f.create();
  await a.results.daily();
  const original=await f.entry(1);
  f.sql("UPDATE workflow_steps SET result_json='{}'");
  const missing=await a.candidates.list();
  assert.equal(missing.primary.flow,null);
  assert.equal(missing.daily[0].keys.length,1);
  assert.deepEqual(await fs.readdir(f.log),['1.json']);
  f.clock.time=at('26:00');
  await a.results.daily();
  assert.deepEqual((await f.entry(2)).keys,[]);
  f.sql("UPDATE workflow_steps SET result_json=json_object('blocked','变了')");
  f.clock.time=at('50:00');
  await a.results.daily();
  assert.notDeepEqual((await f.entry(3)).keys,original.keys);
  f.sql("UPDATE workflow_steps SET result_json=json_object('blocked','绝不能复制的原文')");
  f.clock.time=at('74:00');
  await a.results.daily();
  const again=await f.entry(4);
  assert.deepEqual(again.keys,original.keys);
  assert.deepEqual(again.added,[]);
});

test('签收或目标账不可读，旧日报照常。恢复后满十五分钟再记新账，不重做旧日报', async t => {
  for (const name of ['marks.json','goals.head']) {
    const f=await fixture(t);
    const a=f.create();
    await fs.mkdir(f.base);
    await fs.writeFile(join(f.base,name),'broken');
    await a.results.daily();
    assert.equal((await a.results.list()).daily.length,1);
    await assert.rejects(fs.stat(f.log),{code:'ENOENT'});
    await fs.unlink(join(f.base,name));
    f.clock.time=at('7:14');
    await a.results.daily();
    assert.ok((await a.candidates.list()).error);
    assert.equal((await a.candidates.list()).daily.length,0);
    f.clock.time=at('7:15');
    await a.results.daily();
    assert.equal((await a.candidates.list()).error,'');
    assert.equal((await f.entry(1)).keys.length,1);
    assert.equal((await a.results.list()).daily.length,1);
  }
});

test('旧账损坏不阻断候选。候选头损坏后不重建、不覆盖，旧复盘和目标接口仍可读', async t => {
  const f=await fixture(t);
  await fs.mkdir(f.base);
  await fs.writeFile(join(f.base,'results.head'),'broken');
  await f.create().results.daily();
  const first=await f.entry(1);
  await fs.unlink(join(f.base,'results.head'));
  await fs.unlink(f.log+'.head');
  f.clock.time=at('26:30');
  const a=f.create();
  await a.results.daily();
  assert.equal((await a.results.list()).daily.length,1);
  assert.equal((await a.goals.list()).goals.length,1);
  await assert.rejects(a.candidates.list(),{code:'CANDIDATES_DAMAGED'});
  assert.deepEqual(await f.entry(1),first);
  assert.deepEqual(await fs.readdir(f.log),['1.json']);
});

test('写后回读失败先报错，退避后核对已发布记录，不重复追加或误写第二天', async t => {
  const f=await fixture(t);
  const a=f.create();
  const original=fs.readFile;
  let blocked=true;
  t.mock.method(fs,'readFile',async (file,...args)=>{
    const result=await original(file,...args);
    if(blocked && file===f.log+'.head'){blocked=false;throw Error('回读故障');}
    return result;
  });
  await a.results.daily();
  assert.equal(blocked,false);
  assert.ok((await a.candidates.list()).error);
  f.clock.time=at('7:16');
  await a.results.daily();
  assert.equal((await a.candidates.list()).error,'');
  assert.deepEqual(await fs.readdir(f.log),['1.json']);
});

test('本机报告接口仅 GET，未执行日检前多次打开无记录，不能伪造候选或派单', async t => {
  const f=await fixture(t);
  const server=createWorkbenchServer(f.options);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const url='http://127.0.0.1:'+server.address().port+'/api/candidates';
  const a=await (await fetch(url)).json();
  assert.equal(a.ok,true);
  assert.deepEqual(a.daily,[]);
  assert.equal(a.cards[0].rule,'blocked');
  assert.deepEqual(await (await fetch(url)).json(),a);
  const post=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
  assert.equal(post.status,404);
  await assert.rejects(fs.stat(f.log),{code:'ENOENT'});
});

test('旧日报维持同毫秒原顺序、子任务和夜班，旧观察令牌不随视图或重复取样漂移', async t => {
  const night=nightRuns();
  night[0].input={date:'2026-12-08'};
  const f=await fixture(t,[run('z'),run('a'),...night]);
  const cycle={};
  const shared=readT3(f.file,db=>db.results(cycle));
  assert.deepEqual(cycle.snapshot,readT3(f.file,db=>db.costs({forGoals:true})));
  const prior=readT3(f.file,db=>db.results());
  const atTime=Date.parse(f.clock.time);
  assert.deepEqual(facts(shared,atTime),facts(prior,atTime));
  const a=f.create();
  const before=await a.results.list(7);
  await a.results.daily();
  const {suggestions,totals}=(await a.results.list()).daily[0];
  assert.deepEqual(totals,before.totals);
  assert.deepEqual(suggestions,JSON.parse(JSON.stringify(before.suggestions.map(({ids,examples,...rest})=>rest))));
});

test('新增独立审查源损坏仍出原日报，当天原件恢复后只补缺的候选，不再扫描两份', async t => {
  const f=await fixture(t,[run(),{id:'review',workflow:'paios-review',input:{},from:at('1:00')}]);
  f.sql("UPDATE workflow_runs SET input_json='{' WHERE run_id='review'");
  const a=f.create();
  await a.results.daily();
  assert.equal((await a.results.list()).daily.length,1);
  await assert.rejects(fs.stat(f.log),{code:'ENOENT'});
  f.sql("UPDATE workflow_runs SET input_json='{}' WHERE run_id='review'");
  f.clock.time=at('7:16');
  const before=f.clock.scans;
  await a.results.daily();
  assert.equal(f.clock.scans-before,1);
  assert.equal((await f.entry(1)).keys.length,1);
});

test('两个实例同时日检不多记。发布候选头期间不占用目标读取，报告等待同一次发布结束', async t => {
  const f=await fixture(t);
  const a=f.create();
  const original=fs.rename;
  let during;
  t.mock.method(fs,'rename',async (src,to)=>{
    if (to===f.log+'.head') {
      during=a.candidates.list();
      assert.equal((await a.goals.list()).goals.length,1);
    }
    return original(src,to);
  });
  await a.results.daily();
  assert.equal((await during).daily.length,1);
  f.clock.time=at('26:16');
  await Promise.all([a.results.daily(),f.create().results.daily()]);
  assert.deepEqual(await fs.readdir(f.log).then(x=>x.sort()),['1.json','2.json']);
  assert.equal((await f.create().candidates.list()).daily.length,2);
});

test('只读新摘要失败时不挪日期，不在同一轮猜测修复或切换为旧数据', async t => {
  const f=await fixture(t);
  const a=f.create();
  const original=fs.link;
  let fail=true;
  t.mock.method(fs,'link',async (src,to)=>{
    if (to===join(f.log,'1.json') && fail) {fail=false;throw Error('磁盘暂时不可写');}
    return original(src,to);
  });
  await a.results.daily();
  assert.equal((await a.results.list()).daily.length,1);
  assert.deepEqual(await fs.readdir(f.log),[]);
  assert.ok((await a.candidates.list()).error);
  f.clock.time=at('7:15');
  await a.results.daily();
  assert.equal((await f.entry(1)).day,'2026-12-09');
  assert.equal((await a.candidates.list()).error,'');
});

test('跨午夜时不能把上一天的快照记作今天的日检', async t => {
  const f=await fixture(t);
  const a=f.create();
  const original=fs.rename;
  let moved=false;
  t.mock.method(fs,'rename',async (src,to)=>{
    if(!moved && to===join(f.base,'results.head')){moved=true;f.clock.time=at('26:00');}
    return original(src,to);
  });
  await a.results.daily();
  assert.ok(moved);
  await assert.rejects(fs.stat(f.log),{code:'ENOENT'});
  f.clock.time=at('26:16');
  await a.results.daily();
  assert.equal((await f.entry(1)).day,'2026-12-10');
});

test('候选首条与续写在 link 后中断，GET 不修复，日检核对同一原件后可恢复且不重复', async t => {
  const f=await fixture(t);
  const rename=fs.rename;
  let interrupt=true;
  t.mock.method(fs,'rename',async (from,to)=>{
    if (to===f.log+'.head' && interrupt) { interrupt=false;throw Error('头文件发布中断'); }
    return rename(from,to);
  });
  for(const n of [1,2]) {
    interrupt=true;
    f.clock.time=at(n===1?'7:00':'31:00');
    const a=f.create();
    await a.results.daily();
    const original=await f.entry(n);
    const prev=await fs.readFile(f.log+'.head','utf8').catch(()=>null);
    await assert.rejects(a.candidates.list(),{code:'CANDIDATES_DAMAGED'});
    assert.equal(await fs.readFile(f.log+'.head','utf8').catch(()=>null),prev);
    const reads=f.clock.reads;
    f.clock.time=at(n===1?'7:16':'31:16');
    const b=n===1?f.create():a;
    await b.results.daily();
    assert.equal(f.clock.reads,reads);
    assert.deepEqual((await b.candidates.list()).daily[0],original);
    assert.equal((await fs.readdir(f.log)).length,n);
    assert.equal((await fs.stat(f.log+'.head')).ino,(await fs.stat(join(f.log,n+'.json'))).ino);
  }
});

test('候选读取与自动日检都等目标头发布后再读取，避免误判为损坏',async t=>{
  const f=await fixture(t);
  const a=f.create(), v=await a.goals.list();
  const rename=fs.rename, readdir=fs.readdir;
  let reading,tick,during=false,overlap=false;
  t.mock.method(fs,'readdir',async (dir,...args)=>{
    if(during && dir===join(f.base,'goals'))overlap=true;
    return readdir(dir,...args);
  });
  t.mock.method(fs,'rename',async (src,to)=>{
    if(to===join(f.base,'goals.head')){
      during=true;
      reading=a.candidates.list().catch(err=>({error:err.code}));
      tick=a.results.daily();
      await new Promise(resolve=>setTimeout(resolve,30));
      await rename(src,to);
      during=false;
      return;
    }
    return rename(src,to);
  });
  await a.goals.change({action:'reopen',request:'check',id:v.units[0].id,revision:v.revision,
    evidence:v.evidence,basis:'issue-119'});
  await tick;
  assert.equal(overlap,false);
  assert.equal((await reading).error,'');
  assert.equal((await reading).cards.length,0);
  assert.deepEqual((await f.entry(1)).keys,[]);
});

test('中断写入缺同源临时名、链损坏、旧头不符或歧义硬链时，禁止凭尾号重建', async t=>{
  const rename=fs.rename;
  let interrupted;
  t.mock.method(fs,'rename',async (from,to)=>{
    if(to===interrupted)throw Error('中断');
    return rename(from,to);
  });
  for (const fault of ['copy','tamper','extra','wrong-head']) {
    const f=await fixture(t);
    const a=f.create();
    await a.results.daily();
    const head=f.log+'.head';
    interrupted=head;
    f.clock.time=at('31:00');
    await a.results.daily();
    const temp=join(f.log,(await fs.readdir(f.log)).find(x=>x.endsWith('.tmp')));
    const tail=join(f.log,'2.json');
    if(fault==='copy') { await fs.unlink(temp); await fs.copyFile(tail,temp); }
    if(fault==='tamper') {
      const r=JSON.parse(await fs.readFile(temp,'utf8'));
      r.event.agents++;
      await fs.writeFile(temp,JSON.stringify(r));
    }
    if(fault==='extra') await fs.link(tail,join(f.log,'extra.tmp'));
    if(fault==='wrong-head'){ await fs.unlink(head); await fs.writeFile(head,'{}'); }
    interrupted=null;
    const snapshot=async()=>[await fs.readFile(head,'utf8'),await fs.readFile(tail,'utf8'),(await fs.readdir(f.log)).sort()];
    const before=await snapshot();
    const next=f.create();
    await next.results.daily();
    await assert.rejects(next.candidates.list(),{code:'CANDIDATES_DAMAGED'});
    assert.deepEqual(await snapshot(),before);
    assert.equal((await next.results.list()).daily.length,2);
  }
});
