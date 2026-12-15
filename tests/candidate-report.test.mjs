import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHROME, openPage } from './helpers/chrome.mjs';
import { at, devRun, makeT3Db } from './helpers/t3-db.mjs';
import { createWorkbenchServer } from '../workbench/server.mjs';
import { candidateHtml } from '../workbench/candidate-report.mjs';

const skip = CHROME || process.env.CI ? false : '本机没有 Chrome';
for (const [width, height] of [[1440,900],[1280,800]]) {
  test('候选报告 ' + width + '：只读首次、刷新、展开、重开，不执行或写入', { skip }, async t => {
    const dir = await mkdtemp(join(tmpdir(),'report-'));
    const run = devRun({ id:'blocked', key:'dev/blocked/', status:'stopped', result:{}, prs:[],
      input:{ ...devRun().input, id:'blocked' }, steps:[
        ['impl-0','agent',at('0:00'),at('0:10'),{blocked:'额度不足，私人原件'}]] });
    const file = makeT3Db(join(dir,'db'),{ runs:[run] });
    const server = createWorkbenchServer({ homeDir:dir, dataDir:dir, t3DbPath:file,
      runT3:assert.fail, sendFeishu:assert.fail, now:()=>new Date(at('8:00')) });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    t.after(async()=>{server.close();await rm(dir,{recursive:true,force:true});});
    const url='http://127.0.0.1:'+server.address().port+'/candidates';
    const p=await openPage(t,{width,height});
    const open=()=>p.go(url,"!!document.querySelector('article details')");
    await open();
    const text=await p.text('main');
    assert.match(text,/有额度提示/);
    assert.doesNotMatch(text,/私人原件/);
    assert.ok(await p.run("!document.querySelector('button,script,form,input')"));
    await p.click('article summary');
    assert.ok(await p.has('article details[open]'));
    assert.ok(await p.run("document.documentElement.scrollWidth<=innerWidth"));
    await p.run('location.reload()');
    await p.until('刷新收起',()=>p.has('article details:not([open])'));
    await open();
    assert.equal(await p.text('main'),text);
    assert.deepEqual(await readdir(dir),['db']);
    const report=await server.api.candidates.list();
    report.cards[0].change='<b>动态字段</b>';
    assert.match(candidateHtml(report),/&lt;b&gt;动态字段&lt;\/b&gt;/);
    const log = join(dir, 'workbench/candidates');
    await mkdir(log, { recursive: true });
    await writeFile(join(log, '1.json'), '缺失的头文件');
    await p.go(url, "!!document.querySelector('main[role=alert]')");
    assert.match(await p.text('main'), /无法核对/);
    assert.ok(!(await p.has('article')));
    assert.deepEqual(await readdir(log), ['1.json']);
    assert.equal((await fetch(url)).status, 500);
  });
}

test('本机报告区分工作流版本、个人版本、首选与实际执行方',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'candidate-role-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const id='std-2-'+'a'.repeat(32);
  const run=devRun({id,key:'dev/'+id+'/',input:{...devRun().input,id,implementer:'claude'},status:'stopped',result:{},prs:[],
    steps:[['impl-0','agent',at('0:00'),at('0:10'),{blocked:'额度不足'},{who:'codex'}]]});
  const file=makeT3Db(join(dir,'db'),{runs:[run]});
  const s=createWorkbenchServer({homeDir:dir,dataDir:dir,t3DbPath:file,now:()=>new Date(at('8:00'))});
  const report=await s.api.candidates.list();
  const {describeCandidates}=await import('../workbench/candidate-report.mjs');
  for(const text of [candidateHtml(report),describeCandidates(report)]) {
    assert.match(text,/个人版本第 2 版/);
    assert.match(text,/工作流版本 \d/);
    assert.doesNotMatch(text,/引擎 \d/);
    assert.match(text,/首选 Claude/);
    assert.match(text,/实际执行方 Codex/);
  }
});
