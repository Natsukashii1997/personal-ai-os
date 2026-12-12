// 在真实 T3 上跑 issue #86 的三项实测，能重跑：node verify/t3-probe/run.mjs [abort|claim|counter|crash ...]（不写就全跑）
// 前提：T3 Code 已打开、工作流功能开着。脚本把 paios-probe.ts 临时软链进 ~/.t3/workflows/，跑完删掉链接和 probe/ 下这次写的键；
// 运行记录留在 T3 里（工作台只认 paios-* 正式工作流，不显示它们）。crash 会强杀 T3 Code 再重新打开：只杀这个应用路径下的进程，
// 杀之前确认 T3 里没有测试以外还在跑的运行，有就不杀、直接退出。结果写进证据目录 t3-probe-<时间>/result.json。
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const APP = '/Applications/T3 Code (Beta).app/';
const LINK = path.join(os.homedir(), '.t3/workflows/paios-probe.ts');
const SRC = path.join(import.meta.dirname, 'paios-probe.ts');
const STAMP = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
const EVIDENCE = path.join(os.homedir(), 'Library/Application Support/personal-ai-os/evidence', `t3-probe-${STAMP}`);
const ENDED = new Set(['completed', 'failed', 'cancelled', 'stopped', 'skipped']);
const results = [];
const labels = [];
const started = [];

async function t3(...args) {
  const { stdout } = await run('t3', ['workflow', ...args, '--json'], { maxBuffer: 64 << 20 });
  return JSON.parse(stdout);
}
async function ready(ms = 90_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(2000)) {
    try { await t3('list'); return; } catch { /* 还没起来 */ }
  }
  throw new Error('T3 一直没就绪');
}
async function start(label, mode, extra = {}) {
  const input = { label, mode, n: 0, max: 0, nap: 0, slow: 0, gap: 0, party: 0, ...extra };
  const r = await t3('start', 'paios-probe', '--input', JSON.stringify(input), '--key', `probe-${label}-${mode}-${Math.random().toString(36).slice(2, 8)}`);
  started.push(r.run.runId);
  return r.run.runId;
}
async function done(ids, ms = 300_000) {
  const out = {};
  for (const end = Date.now() + ms; Date.now() < end; await sleep(1500)) {
    for (const id of ids) if (!out[id]) {
      const s = await t3('show', id).catch(() => null);
      if (s && ENDED.has(s.run.status)) out[id] = s;
    }
    if (ids.every(id => out[id])) return ids.map(id => out[id]);
  }
  throw new Error(`运行没在 ${ms / 1000} 秒内结束：${ids.filter(id => !out[id]).join(' ')}`);
}
// 两个运行的步骤是否真的穿插着执行：数 b 有几步开始于 a 的第一步和最后一步之间（反过来也数），两边都大于 0 才算交错
function interleaved(x, y) {
  const span = r => { const t = r.steps.filter(s => s.kind === 'step' && !['arrive', 'gather'].includes(s.name)).map(s => [Date.parse(s.startedAt), Date.parse(s.endedAt)]); return [Math.min(...t.map(v => v[0])), Math.max(...t.map(v => v[1])), t.map(v => v[0])]; };
  const [a0, a1, as] = span(x), [b0, b1, bs] = span(y);
  return { aInB: as.filter(t => t > b0 && t < b1).length, bInA: bs.filter(t => t > a0 && t < a1).length };
}
const store = async label => Object.fromEntries((await t3('store', 'list', `probe/${label}/`)).map(e => [e.key.slice(`probe/${label}/`.length), e.value]));
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? '通过' : '不通过'}  ${name}  ${JSON.stringify(detail)}`);
}

async function abort() {
  const a = `ab${STAMP.slice(-6)}`, b = `bb${STAMP.slice(-6)}`;
  labels.push(a, b);
  const [x] = await done([await start(a, 'abort')]);
  const [y] = await done([await start(b, 'abort-bare')]);
  const stepOf = r => r.steps.find(s => s.name === 'abort')?.result;
  check('事务里写了两样再失败：一条都不留', x.run.status === 'completed' && stepOf(x)?.outcome === 'failed' && Object.keys(await store(a)).length === 0, { step: stepOf(x), store: await store(a) });
  check('对照：不包事务就留下半截', stepOf(y)?.outcome === 'failed' && Object.keys(await store(b)).length === 2, { step: stepOf(y), store: await store(b) });
}

async function claim(rounds = 3) {
  for (let k = 0; k < rounds; k += 1) {
    const label = `cl${STAMP.slice(-6)}${k}`;
    labels.push(label);
    const ids = await Promise.all([start(label, 'claim', { n: 20, max: 12, gap: 150 , party: 2 }), start(label, 'claim', { n: 20, max: 12, gap: 150 , party: 2 })]);
    const runs = await done(ids);
    const mix = interleaved(runs[0], runs[1]);
    const st = await store(label);
    const claimed = Object.entries(st).filter(([k2]) => k2.startsWith('claimed/'));
    const got = runs.map(r => r.run.result.got);
    const union = new Set(got.flat());
    const ok = runs.every(r => r.run.status === 'completed') && claimed.length === 12 && st.count === 12 && union.size === 12 && got[0].length + got[1].length === 12
      && claimed.every(([, v]) => ids.includes(v)) && mix.aInB > 0 && mix.bInA > 0;
    check(`两个运行交错着认领 20 件、上限 12（第 ${k + 1} 轮，事务里读写之间停 150 毫秒）：每件只认领一次、计数对得上、不超上限`, ok, { count: st.count, claimed: claimed.length, perRun: got.map(g => g.length), interleaved: mix });
  }
}

async function claimBare() {
  const label = `cb${STAMP.slice(-6)}`;
  labels.push(label);
  const ids = await Promise.all([start(label, 'claim-bare', { n: 20, max: 12, gap: 150 , party: 2 }), start(label, 'claim-bare', { n: 20, max: 12, gap: 150 , party: 2 })]);
  const runs = await done(ids);
  const st = await store(label), got = runs.map(r => r.run.result.got), mix = interleaved(runs[0], runs[1]);
  const both = got[0].filter(x => got[1].includes(x));
  check('对照：同样的认领不包事务，两个运行抢到同一件（这套测试抓得到撞车）', both.length > 0 && mix.aInB > 0, { bothClaimed: both.length, perRun: got.map(g => g.length), count: st.count, interleaved: mix });
}

async function counter() {
  const label = `ct${STAMP.slice(-6)}`;
  labels.push(label);
  const runs = await done(await Promise.all([start(label, 'counter', { n: 40, gap: 50 , party: 2 }), start(label, 'counter', { n: 40, gap: 50 , party: 2 })]));
  const st = await store(label), mix = interleaved(runs[0], runs[1]);
  check('两个运行交错着各加 40 次（读写之间停 50 毫秒）：计数正好 80（读改写不丢）', runs.every(r => r.run.status === 'completed') && st.count === 80 && mix.aInB > 0 && mix.bInA > 0, { count: st.count, interleaved: mix });
}

async function crash() {
  const others = (await t3('list')).filter(r => !ENDED.has(r.status) && r.workflow !== 'paios-probe');
  if (others.length) throw new Error(`T3 里还有别的运行没结束，不杀：${others.map(r => `${r.workflow}:${r.status}`).join(' ')}`);
  const a = `cra${STAMP.slice(-6)}`, b = `crb${STAMP.slice(-6)}`;
  labels.push(a, b);
  // a：等 15 秒后进慢步骤（干等 60 秒），在慢步骤里杀；b：长等待 120 秒，杀的时候还在等
  const t0 = Date.now();
  const [ra, rb] = await Promise.all([start(a, 'crash', { nap: 15, slow: 60 }), start(b, 'crash', { nap: 120, slow: 1 })]);
  for (let i = 0; i < 60; i += 1) { if ((await store(a)).log?.some(l => l.startsWith('slow-start'))) break; await sleep(1000); }
  const before = { a: (await store(a)).log, b: (await store(b)).log };
  const { stdout } = await run('ps', ['-axo', 'pid=,command='], { maxBuffer: 64 << 20 }); // 进程多时默认 1MB 不够（实测超过）
  const pids = stdout.split('\n').map(l => l.trim()).filter(l => l.slice(l.indexOf(' ') + 1).startsWith(APP)).map(l => Number(l.split(' ')[0]));
  const killedAt = Date.now();
  for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); } catch { /* 已退出 */ } }
  await sleep(3000);
  await run('open', ['-a', 'T3 Code (Beta)']);
  await ready();
  const restartedAt = Date.now();
  const [xa, xb] = await done([ra, rb], 400_000);
  const la = (await store(a)).log ?? [], lb = (await store(b)).log ?? [];
  const times = (log, p) => log.filter(l => l.startsWith(`${p} `)).length;
  const napEnd = xb.steps.find(s => s.name === 'nap');
  check('杀掉前已做完的步骤，重启后不再做（side-1 各一次）', times(la, 'side-1') === 1 && times(lb, 'side-1') === 1, { a: la, b: lb });
  check('执行到一半被杀的步骤，重启后从头再做一遍（slow-start 两次、slow-end 一次）', times(la, 'slow-start') === 2 && times(la, 'slow-end') === 1, { before: before.a, after: la });
  check('长等待跨过重启照样等完，之后的步骤各做一次', xb.run.status === 'completed' && times(lb, 'slow-start') === 1 && times(lb, 'side-2') === 1, { before: before.b, after: lb, nap: napEnd });
  check('两个运行重启后都走完', xa.run.status === 'completed' && xb.run.status === 'completed', { a: xa.run.status, b: xb.run.status, killed: pids.length, killedAfterSec: Math.round((killedAt - t0) / 1000), downSec: Math.round((restartedAt - killedAt) / 1000) });
}

const ALL = { abort, claim, claimBare, counter, crash };
const want = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(ALL);
fs.mkdirSync(EVIDENCE, { recursive: true });
let failed = null;
try {
  await ready(10_000);
  try { fs.unlinkSync(LINK); } catch { /* 没有 */ }
  fs.symlinkSync(SRC, LINK);
  await sleep(6000);
  for (const name of want) await ALL[name]();
} catch (err) {
  failed = String(err.stack ?? err);
  console.error(failed);
} finally {
  // 中途出错时已启动的运行还会接着跑、接着写键：先取消没结束的，再清理
  for (const id of started) {
    const s = await t3('show', id).catch(() => null);
    if (s && !ENDED.has(s.run.status)) await run('t3', ['workflow', 'cancel', id, '--reason', 'paios-probe 脚本中途出错，收尾取消']).catch(err => console.error(`取消 ${id} 失败：${err.message}`));
  }
  const keep = {};
  for (const label of labels) {
    try {
      const st = await store(label);
      keep[label] = st;
      // store delete 不认 --json，直接调；删不掉要报出来，不能悄悄留在用户的 T3 里
      for (const key of Object.keys(st)) await run('t3', ['workflow', 'store', 'delete', `probe/${label}/${key}`]);
      const left = Object.keys(await store(label));
      if (left.length) throw new Error(`probe/${label}/ 下还剩 ${left.length} 个键没删掉`);
    } catch (err) { console.error(`清理 probe/${label}/ 失败：${err.message}`); process.exitCode = 1; }
  }
  try { fs.unlinkSync(LINK); } catch { /* 已删 */ }
  fs.writeFileSync(path.join(EVIDENCE, 'result.json'), JSON.stringify({ at: new Date().toISOString(), want, results, failed, store: keep }, null, 2));
  console.log(`结果：${results.filter(r => r.ok).length}/${results.length} 通过${failed ? '，中途出错' : ''}；证据 ${EVIDENCE}/result.json`);
  process.exitCode = failed || results.some(r => !r.ok) ? 1 : 0;
}
