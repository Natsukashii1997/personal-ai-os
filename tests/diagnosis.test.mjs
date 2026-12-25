import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkbenchServer } from '../workbench/server.mjs';
import { readT3 } from '../workbench/t3-db.mjs';
import { at, devRun, makeT3Db, PR } from './helpers/t3-db.mjs';
import { CHROME, openPage } from './helpers/chrome.mjs';

const skip = CHROME || process.env.CI ? false : '本机没有 Chrome';

const stopped = (over = {}) => devRun({
  id: 'root', key: 'dev/job/', version: 8, status: 'stopped',
  input: { ...devRun().input, id: 'job', task: '私人任务', merge: true, fixes: 2 },
  result: null, prs: [], steps: [['impl-0', 'agent', at('0:01'), at('0:02'),
    { summary: '私人概要', blocked: '额度不足，私人回信', prUrl: '' }, { who: 'claude' }]], ...over,
});
const repo = ['repo-full', 'step', at('0:00'), at('0:01'), 'someone/demo'];
const proof = { ok: true, sha: 'd'.repeat(40), state: 'OPEN' };
function partial(over = {}) {
  const steps = [repo, ...devRun().steps.slice(1, 4)];
  steps[1][2] = at('0:01');
  steps.splice(2, 0, ['head-0', 'step', at('0:10'), at('0:10'), proof]);
  steps.at(-1)[4].blocked = '交付受阻';
  return stopped({ steps, ...over });
}
async function fixture(t, runs) {
  const dir = await mkdtemp(join(tmpdir(), 'diagnosis-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = makeT3Db(join(dir, 'db'), { runs });
  const reads = { count: 0, external: 0 };
  const reject = () => { reads.external++; assert.fail('不得派出、访问远端或通知'); };
  const s = createWorkbenchServer({ homeDir: dir, dataDir: dir, now: () => new Date(at('7:00')),
    readDb(fn) { reads.count++; return readT3(file, fn); },
    runT3: reject, sendFeishu: reject, github: { prs: reject, issues: reject } });
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  t.after(() => { s.close(); assert.equal(reads.external, 0); });
  return { api: s.api, url: 'http://127.0.0.1:' + s.address().port + '/diagnosis', file, dir, reads };
}

test('同一报告只读一次快照，不持久化、不派单、没有写入口，脱敏后仍能找到原件', async t => {
  const { dir, file, url, reads } = await fixture(t, [stopped()]);
  const before = await readFile(file);
  assert.equal(reads.count, 0);
  const resp = await fetch(url), html = await resp.text();
  assert.equal(resp.status, 200);
  assert.equal(resp.headers.get('cache-control'), 'no-store');
  assert.match(resp.headers.get('content-security-policy'), /default-src 'none'/);
  assert.match(html, /执行方交回受阻/);
  assert.match(html, /额度仅是文字线索/);
  assert.match(html, /没有 PR 也可能已经做过工作/);
  assert.match(html, /href="\/#\/root\/report"/);
  assert.doesNotMatch(html, /私人|\/repo\/|<script|<button|<input|<form|href="https?:/);
  assert.equal(reads.count, 1);
  assert.equal((await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body:'{}' })).status, 405);
  assert.equal(reads.count, 1);
  assert.deepEqual(await readdir(dir), ['db']);
  assert.deepEqual(await readFile(file), before);
});

test('分支按当时的仓库、提交和原尝试核对，续办成功不抹掉先前受阻', async t => {
  const follow = devRun({ id: 'next', key: 'dev/next/', version: 8,
    input: { ...devRun().input, id: 'next', resume: { url: PR(7), id: 'job', touched: ['claude'] } } });
  follow.steps.unshift(repo, ['resume-pr','step',at('0:01'),at('0:01'), proof]);
  follow.steps[3][2] = at('0:01');
  const later = s => typeof s === 'string' && s.startsWith('2026-') ? new Date(Date.parse(s)+3600000).toISOString() : s;
  const {api} = await fixture(t, [partial(), JSON.parse(JSON.stringify(follow, (_,x) => later(x)))]);
  const d = await api.diagnosis(), [first, last] = d.runs;
  assert.equal(first.state,'blocked');
  assert.deepEqual(first.progress, {kind:'branch',number:'7',sha:proof.sha});
  assert.deepEqual(first.later,['next']);
  assert.equal(last.from,first.id);
  assert.equal(last.state,'finished');
  assert.equal(d.total.agents, first.cost.agents + last.cost.agents);
});

test('地址冲突、分支缺证和调用失败后可能做过改动，均不可声称未开工', async t => {
  const conflict = partial({prs:[{title:'私人标题',url:PR(9),at:at('0:10')}]});
  const lost = partial(); lost.steps.splice(2,1);
  for (const [input, want] of [[conflict,'conflict'],[lost,'clue'],[stopped(),'unknown']]) {
    const {api} = await fixture(t,[input]);
    const [r] = (await api.diagnosis()).runs;
    assert.equal(r.progress.kind,want);
    assert.equal(r.progress.sha,undefined);
    assert.equal(r.fixes,2);
    assert.equal(r.state,'blocked');
  }
});

test('超时断线、执行方自述与额度步骤冲突、归属不全均保留缺口', async t => {
  const timeout = stopped({ steps: [['impl-0','agent',at('0:01'),at('0:02'),null,{ failed: 'not done after 3h', who:'claude' }]] });
  const wrong = stopped(); wrong.steps.push(['impl-0-quota','step',at('0:03'),at('0:04'),true]);
  const broken = stopped(); broken.steps[0][3] = null;
  const incomplete = stopped({steps:[],detail:'额度用完，夜班已停班，没改东西'});
  for (const [node,want] of [[timeout,'failed'],[wrong,'unknown'],[broken,'unknown'],[incomplete,'unknown']]) {
    const {api} = await fixture(t,[node]);
    const d = await api.diagnosis();
    assert.equal(d.runs[0].state,want);
    assert.equal(d.quota,0);
    assert.equal(d.runs[0].progress.kind,'unknown');
  }
});

test('未完的本人提问、额度等待、在途动作和过去已结束的本人事项分开', async t => {
  for (const [name,kind,want] of [['ask-impl-0','ask','waiting'],['impl-quota-wait-1','sleep','cooldown'],
    ['impl-0','agent','active'],['ask-impl-0','agent','active'],['ask-plan-ok-0','ask','active']]) {
    const input = stopped({ status:'waiting', to:null, steps:[[name,kind,at('0:05')]] });
    const {api,url} = await fixture(t,[input]);
    const [r] = (await api.diagnosis()).runs;
    assert.equal(r.state,want);
    const html = await (await fetch(url)).text();
    assert.match(html,/href="\/#\/root"/);
    assert.doesNotMatch(html,/查看原报告/);
  }
  const {api} = await fixture(t,[stopped({ steps:[['merge-executor','step',at('0:20'),at('0:21'),{ merged:false, code:3 }]] })]);
  assert.equal((await api.diagnosis()).runs[0].state,'owner');
});

test('对外调用中止后有不可自审的改动方，过时状态和预算不能当作续办许可', async t => {
  const p = partial();
  p.steps.splice(1, 0, ...['antigravity','codex'].map((who,i) =>
    ['impl-q1-'+i,'agent',at('0:01'),at('0:01'),null,{who,failed:'连接中断'}]));
  p.steps[3][2] = at('0:01');
  const {api,url} = await fixture(t,[p]);
  assert.equal((await api.diagnosis()).runs[0].reviewer,'none');
  assert.match(await (await fetch(url)).text(),/缺少独立审查方/);
});

test('读取失败不报告零受阻，不泄露路径，保留原记录', async t => {
  const {file,url} = await fixture(t,[]);
  assert.match(await (await fetch(url)).text(), /未找到工程运行/);
  await writeFile(file,'私人内容');
  const resp = await fetch(url), body = await resp.text();
  assert.equal(resp.status,503);
  assert.match(body,/暂时无法核对/);
  assert.doesNotMatch(body,/私人内容|diagnosis-|未找到工程运行/);
  assert.equal(await readFile(file,'utf8'),'私人内容');
});

for (const [width,height] of [[1440,900],[1280,800]]) test('诊断报告真实点击、刷新、重开和错态 · '+width, { skip }, async t=>{
  const {url,file} = await fixture(t,[stopped()]);
  const p = await openPage(t,{width,height});
  const open = async () => {
    await p.go(url,"!!document.querySelector('article summary')");
    await p.run('document.fonts.ready.then(()=>true)');
    assert.ok(await p.run('document.documentElement.scrollWidth <= innerWidth'));
  };
  await open();
  await p.click('article summary');
  assert.ok(await p.has('article details[open]'));
  assert.match(await p.text('main'),/impl-0 · Claude/);
  await p.run('location.reload()');
  await p.until('折叠后重新展开',()=>p.has('article details:not([open])'));
  await p.go('about:blank','true'); await open();
  await writeFile(file,'断档');
  await p.go(url,"!!document.querySelector('[role=alert]')");
  assert.match(await p.text('main'),/暂时无法核对/);
});

test('日夜接力命令已登记和已实际生效分列，原运行结束不得移用', async t => {
  const { digest, commandKey } = await import('../workbench/handoff.mjs');
  const d = stopped();
  d.input.handoff = true;
  const open = { root:d.id, taskId:d.input.id, point:'open', at:at('0:00'), turn:1, revision:0,
    request:'', host:false, target:false, until:'', limit:'' };
  const until = at('0:55'), request = digest(d.id,1,0,true,until);
  const input = { root:d.id, taskId:d.input.id, turn:1, revision:0, request, target:true, until, expires:Date.parse(at('0:04')) };
  const command = { id:'cmd', workflow:'paios-handoff', version:1, input, key:commandKey(input),
    from:at('0:00'), to:at('0:01'), steps:[['owner','step',at('0:00'),at('0:00'),d.input.project],
      ['change-mode','step',at('0:00'),at('0:01'),true]] };
  const next = { ...open, point:'impl-0', at:at('0:01'), turn:2, revision:1, host:true, target:true, request, until };
  d.steps.unshift(['relay-open','step',open.at,open.at,open], ['relay-impl-0','step',next.at,next.at,next]);
  for (const dispatched of [true,false]) {
    if (!dispatched) d.steps.pop();
    const {api,url} = await fixture(t,[d,command]);
    const r = await api.diagnosis();
    const label = dispatched ? '已生效' : '已登记，未见生效';
    assert.deepEqual(r.runs[0].changes,dispatched ? ['交出'] : []);
    assert.equal(r.requests[0].state,label);
    assert.ok((await (await fetch(url)).text()).includes('交出 · '+label));
  }
});

test('审查要求返修只说明当时结果，不推测返修上限，后续动作不沿用过期停因', async t => {
  const p = partial();
  p.steps.pop();
  const {api} = await fixture(t,[p]);
  assert.equal((await api.diagnosis()).runs[0].state,'reviewFix');
  p.steps.push(['merge-executor','step',at('0:20'),at('0:21'), {code:1,merged:false,out:'夜班已停班'}]);
  const other = await fixture(t,[p]);
  assert.equal((await other.api.diagnosis()).runs[0].state,'unknown');
});

test('在途动作与提问冲突、超时和已结束的问题不能当作当前等待', async t => {
  const question = ['ask-impl-0','ask',at('0:02')];
  for (const [status,to,steps,want] of [
    ['running',null,[['impl-0','agent',at('0:01')],question],'active'],
    ['stopped',at('0:20'),[question],'unknown'],
    ['stopped',at('0:20'),[[...question,at('0:19'),null]],'unknown'],
    ['stopped',at('0:20'),[['impl-avail-0','step',at('0:01'),at('0:01'),
      {who:'',avail:[],waitMs:0,stop:'等额度恢复已超过上限（6 小时或当班截止时间）'}]],'quotaStop'],
    ['stopped',at('0:20'),[['impl-avail-0','step',at('0:01'),at('0:01'),
      {who:'',avail:[],waitMs:0,stop:'首选和备用都用不了：Claude 额度用完；Codex 调用失败'}]],'noPick'],
  ]) {
    const {api} = await fixture(t,[stopped({status,to,steps})]);
    assert.equal((await api.diagnosis()).runs[0].state,want);
  }
});

test('第 4 版候补全在等额度，必须有连续四次取值和三次等待才认定等到上限', async t => {
  const steps = [];
  for (let n=0; n<4; n++) {
    const stamp = at('0:' + n);
    steps.push(['impl-avail-'+n,'step',stamp,stamp,{avail:[],waitMs:60000}]);
    if (n<3) steps.push(['impl-quota-wait-'+n,'sleep',stamp,at('0:'+(n+1)),null]);
  }
  const run = stopped({version:4,steps,detail:'放一边：实现失败（三家额度都没恢复）'});
  const checks = [null, r=>r.version=8, r=>r.steps.splice(1,1), r=>r.steps[2][4].avail=['claude'],
    r=>r.steps[3][0]='fix-1-quota-wait-1', r=>r.steps[4][4].waitMs=0,
    r=>r.steps[6][4].stop='已到当班截止时间', r=>r.steps[5][3]=at('0:05')];
  for (const change of checks) {
    const copy=structuredClone(run);
    change?.(copy);
    const {api}=await fixture(t,[copy]);
    const d=await api.diagnosis();
    assert.equal(d.runs[0].state,change?'unknown':'quotaStop');
    assert.equal(d.total.agents,0);
  }
});

test('孤立子运行仍能核对自身原报告，不能因此补认父级目标', async t => {
  const {api,url,file}=await fixture(t,[stopped({id:'child',parent:'lost',wait:'step-1'})]);
  const [child]=(await api.diagnosis()).runs;
  assert.equal(child.doubtful,true);
  assert.equal(child.origin,'child');
  assert.equal(readT3(file,db=>db.work(child.origin)).run.runId,'child');
  const html=await (await fetch(url)).text();
  assert.match(html,/href="\/#\/child\/report"/);
  assert.doesNotMatch(html,/href="\/#\/lost/);
});

test('不完整的调用记录显示待核对，不推断凭据冲突', async t => {
  const run=stopped();
  run.steps[0][3]=null;
  const {url}=await fixture(t,[run]);
  const html=await (await fetch(url)).text();
  assert.match(html,/1 步调用证据待核对/);
  assert.doesNotMatch(html,/调用凭据冲突/);
});
