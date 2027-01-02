// 起一份真的工作台服务，背后是编的 T3：问题答了就消失、停了就不在跑、预检会写出两条问题；所有写入记在 log 里。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createWorkbenchServer } from '../../workbench/server.mjs';
import { readT3 } from '../../workbench/t3-db.mjs';
import { devRun, makeT3Db, nightRuns, PR } from './t3-db.mjs';

const REPO = '/repo/paios';
const ago = minutes => new Date(Date.now() - minutes * 60_000).toISOString();
// 夹具里的时间是写死的，整件平移到「刚收工」，不然超过 7 天的不进待处理
function recent(runs) {
  const shift = Date.now() - 600_000 - Math.max(...runs.map(r => Date.parse(r.to)));
  const move = t => (t ? new Date(Date.parse(t) + shift).toISOString() : t);
  return runs.map(r => ({ ...r, from: move(r.from), to: move(r.to), steps: r.steps?.map(([n, k, a, b, ...rest]) => [n, k, move(a), move(b), ...rest]), prs: r.prs?.map(p => ({ ...p, at: move(p.at) })) }));
}

// issues：GitHub 上「可以交给 AI」的待办，给任务推荐用；done：另外几件做完的工程 [{ id, project }]，拿来当底稿用。默认都没有
// implAsk：另加一件做到一半停下来问的，是执行方交回的结果（summary、question 等），说明里的 <家目录> 换成临时目录
export async function fakeWorkbench(t, { task = '三个页面都改一遍', issues = [], done: others = [], liveModel, implAsk, t3Projects } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paios-pages-'));
  const inRepo = r => ({ ...r, input: { ...r.input, project: REPO } });
  const job = nightRuns().find(r => r.id === 'job');
  const asking = { ...job, version: 3, parent: null, status: 'running', from: ago(9), to: undefined, result: null, input: { project: REPO, task, id: 'x', implementer: 'antigravity', autoloop: false }, steps: [['plan-0', 'agent', ago(9), ago(4), job.steps[0][4], { who: 'antigravity' }], ['ask-plan-ok-0', 'ask', ago(4)]] };
  const live = { id: 'live', workflow: 'paios-dev', version: 8, status: 'running', from: ago(22), input: { project: REPO, task: '给导出按钮加上进度', id: 'y', implementer: 'claude', autoloop: false }, prs: [], steps: [['impl-0', 'agent', ago(22), null, null, { who: 'claude', model: liveModel }]] };
  const [done] = recent([inRepo(devRun())]);
  const parked = recent(nightRuns().filter(r => r.id !== 'night').map(r => ({ ...r, id: r.id.replace('job', 'old'), key: r.key?.replace('job', 'old'), parent: r.id === 'job' ? null : 'old' }))).map(r => (r.id === 'old' ? inRepo(r) : r));
  const skipped = recent([inRepo(devRun({ id: 'gap' }))])[0];
  skipped.steps = skipped.steps.filter(([n]) => !/^(review|fix)/.test(n));
  const implRun = implAsk && { id: 'ia', workflow: 'paios-dev', version: 8, status: 'running', from: ago(30), input: { project: REPO, task: '把分享平台的界面评审一遍', id: 'ia', implementer: 'claude', autoloop: false }, prs: [], steps: [['impl-0', 'agent', ago(30), ago(3), JSON.parse(JSON.stringify(implAsk).replaceAll('<家目录>', dir)), { who: 'claude' }], ['ask-impl-0', 'ask', ago(3)]] };
  const runs = [...(implRun ? [implRun] : []), asking, live, done, skipped, ...parked, ...others.flatMap(o => recent([{ ...devRun({ id: o.id, ...o.run }), input: { ...devRun().input, ...o.run?.input, project: o.project } }]))];
  const db = makeT3Db(path.join(dir, 't3.sqlite'), { projects: t3Projects, runs, items: [{ thread: 'th-live-impl-0', type: 'command_execution', status: 'running', payload: { input: "/bin/zsh -lc 'node --test tests/a.test.mjs'" } }] });

  const queued = (id, text, order) => [`paios/queue/${id}`, { id, project: REPO, task: text, implementer: 'claude', workflow: 'dev', order, addedAt: ago(60 - order) }];
  const store = new Map([queued('k1', '清掉旧的临时工作区', 1), queued('k2', '把核对脚本的摘要缩短', 2)]);
  const fake = { log: [], store, asked: true, receive: true, slow: 0, failList: 0, failStart: 0, stopped: new Set(), cancelLands: true, feishu: [], opened: [] };
  const out = value => ({ stdout: JSON.stringify(value) });
  const entries = prefix => [...store].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value }));
  const runT3 = async args => {
    const [, verb, sub, key, value] = args;
    // 模拟慢的时候：把「刚答完」和「页面刷新到」之间拉开
    // T3 Code 没开：什么命令都没人应答
    if (fake.offline) throw Object.assign(new Error('t3 命令执行失败：No running T3 Code server uses ~/.t3. Start T3 Code, then retry.'), { code: 'T3_ERROR' });
    if (args[0] === 'project') {
      fake.log.push(['project', ...args.slice(1)]);
      if (fake.failProject) throw Object.assign(new Error('t3 命令执行失败：目录读不到'), { code: 'T3_ERROR' });
      const d = new DatabaseSync(db);
      d.prepare('INSERT INTO projection_projects VALUES (?, NULL)').run(args[2]);
      d.close();
      return { stdout: '' };
    }
    if (verb === 'questions' && fake.slow) await new Promise(r => setTimeout(r, fake.slow));
    if (verb === 'questions') return out([...(implAsk ? [{ runId: 'ia', name: 'ask-impl-0', askedAt: ago(3), request: { title: implAsk.question, choices: ['按推荐', '换个做法'], data: { recommendation: implAsk.recommendation } } }] : []), ...(fake.asked ? [{ runId: 'job', name: 'ask-plan-ok-0', askedAt: ago(4), request: { title: '按这个拆法往下做吗？', choices: ['按这个拆', '再拆一次'], data: { recommendation: '按这个拆' } } }] : [])]);
    if (verb === 'signal') { fake.log.push(['signal', JSON.parse(args.at(-1))]); if (fake.receive) fake.asked = false; return out({}); }
    if (verb === 'list') {
      if (fake.failList > 0) { fake.failList -= 1; throw Object.assign(new Error('调用 t3 超时（15000ms）'), { code: 'T3_TIMEOUT' }); }
      return out(runs.map(r => ({ runId: r.id, workflow: r.workflow, title: r.id, status: fake.stopped.has(r.id) ? 'cancelled' : r.status ?? 'completed', endedAt: fake.stopped.has(r.id) ? ago(0) : r.to ?? null })));
    }
    // 取消：T3 把这一件和它的子任务一起记成 cancelled，正在跑的执行方停下。cancelLands 设 false 模拟 T3 收下了却没停住
    if (verb === 'cancel') {
      fake.log.push(['cancel', sub, args[args.indexOf('--reason') + 1]]);
      if (fake.cancelSlow) throw Object.assign(new Error('调用 t3 超时（15000ms）'), { code: 'T3_TIMEOUT' });
      if (!fake.cancelLands) return out({});
      const d = new DatabaseSync(db), ids = [sub, ...d.prepare('SELECT run_id FROM workflow_runs WHERE parent_run_id = ?').all(sub).map(r => r.run_id)];
      for (const id of ids) {
        fake.stopped.add(id);
        d.prepare("UPDATE workflow_runs SET status = 'cancelled', detail = ?, ended_at = ? WHERE run_id = ? AND ended_at IS NULL").run(args[args.indexOf('--reason') + 1], ago(0), id);
        d.prepare("UPDATE workflow_steps SET status = 'cancelled', ended_at = ? WHERE run_id = ? AND ended_at IS NULL").run(ago(0), id);
      }
      d.close();
      return out({});
    }
    if (verb === 'start') {
      if (fake.failStart > 0) { fake.failStart -= 1; throw Object.assign(new Error('调用 t3 超时（15000ms）'), { code: 'T3_TIMEOUT' }); }
      const input = JSON.parse(args[4]);
      fake.log.push(['start', sub, input]);
      for (const id of input.ids ?? []) store.set(`paios/precheck/${id}`, { questions: [{ q: '清掉的范围包不包括还没合并的分支？', recommendation: '不包括' }, { q: '清完要不要列一份清单？', recommendation: '要' }] });
      return out({ run: { runId: 'new-1' } });
    }
    if (verb === 'show') return out({ run: { runId: sub, status: 'completed', endedAt: ago(0) }, steps: [] });
    if (sub === 'list') return out(entries(key === '--json' ? '' : key));
    if (sub === 'set') { fake.log.push(['set', key, JSON.parse(value)]); store.set(key, JSON.parse(value)); } else if (sub === 'delete') { fake.log.push(['delete', key]); store.delete(key); }
    return out([]);
  };
  // 答复落进运行记录：工作流接着往下走以后，T3 才把提问那一步记成完成
  fake.land = () => { const d = new DatabaseSync(db); d.prepare("UPDATE workflow_steps SET status = 'completed', ended_at = ?, result_json = ? WHERE run_id = 'job' AND name = 'ask-plan-ok-0'").run(ago(0), JSON.stringify(fake.log.findLast(x => x[0] === 'signal')[1])); d.close(); };

  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify({ projects: Array.from({ length: 14 }, (_, i) => ({ id: `p${i}`, name: `Project ${i}`, path: `/repo/p${i}` })) }));
  const merged = { url: PR(7), title: '导出按钮加进度', state: 'MERGED', main: 'passing' };
  const server = createWorkbenchServer({
    homeDir: dir, dataDir: path.join(dir, 'data'), projectsPath: path.join(dir, 'projects.json'), personalAiOsPath: REPO, runT3,
    readDb: fn => readT3(db, d => fn({ ...d, store: entries })),
    github: { issues: async repos => issues.filter(x => repos.includes(x.repo)), prs: async urls => Object.fromEntries(urls.map(u => [u.toLowerCase(), u === PR(7) ? { ...merged, ...fake.github } : { state: 'MERGED', main: null }])) },
    sendFeishu: async message => { fake.feishu.push(message); },
    openFile: async file => { if (fake.openFails) throw new Error('打不开'); fake.opened.push(file); },
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });
  fake.dir = dir;
  fake.url = `http://127.0.0.1:${server.address().port}/`;
  fake.state = async () => (await fetch(`${fake.url}api/state`)).json();
  fake.sent = kind => fake.log.filter(x => x[0] === kind);
  return fake;
}
