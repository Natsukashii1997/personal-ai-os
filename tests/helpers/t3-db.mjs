// 造一个和 T3 数据库同样表结构的小库：步骤名、结果字段照真实运行（paios-dev 7、paios-task 2、paios-night 5）的样子写，内容是编的，没有私人数据。
import { DatabaseSync } from 'node:sqlite';

const PROVIDER = { claude: 'claudeAgent', codex: 'codex', antigravity: 'antigravity' };
export const at = hhmm => new Date(Date.parse('2026-12-08T22:00:00+08:00') + (Number(hhmm.split(':')[0]) * 60 + Number(hhmm.split(':')[1])) * 60_000).toISOString(); // 从 22:00 起过了几小时几分

// projects 是 T3 里登记过的项目目录；不给就没有这张表，和读不到登记表一样
export function makeT3Db(file, { runs = [], store = {}, items = [], projects }) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE workflow_runs (run_id TEXT PRIMARY KEY, workflow TEXT, version INTEGER, idempotency_key TEXT, title TEXT, status TEXT, detail TEXT, result_json TEXT, input_json TEXT, started_at TEXT, updated_at TEXT, ended_at TEXT, parent_run_id TEXT, parent_wait TEXT);
    CREATE TABLE workflow_steps (run_id TEXT, name TEXT, kind TEXT, status TEXT, detail TEXT, thread_id TEXT, started_at TEXT, ended_at TEXT, result_json TEXT);
    CREATE TABLE workflow_run_references (run_id TEXT, kind TEXT, title TEXT, url TEXT, state TEXT, noted_at TEXT);
    CREATE TABLE workflow_store (key TEXT PRIMARY KEY, value_json TEXT);
    CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, default_provider TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_turn_items (thread_id TEXT, type TEXT, status TEXT, ordinal INTEGER, payload_json TEXT);
  `);
  if (projects) {
    db.exec('CREATE TABLE projection_projects (workspace_root TEXT, deleted_at TEXT)');
    for (const [dir, gone = null] of projects.map(p => [].concat(p))) db.prepare('INSERT INTO projection_projects VALUES (?, ?)').run(dir, gone);
  }
  const json = v => (v === undefined || v === null ? null : JSON.stringify(v));
  for (const r of runs) {
    db.prepare('INSERT INTO workflow_runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(r.id, r.workflow, r.version ?? 7, r.key ?? `${r.workflow}/${r.id}/`, r.title ?? r.id, r.status ?? 'completed', r.detail ?? null, json(r.result), json(r.input), r.from, r.to ?? r.from, r.to ?? null, r.parent ?? null, r.wait ?? null);
    for (const [name, kind, from, to, result, extra = {}] of r.steps ?? []) {
      const thread = kind === 'agent' && !extra.noThread ? `th-${r.id}-${name}` : null;
      if (thread) db.prepare('INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?)').run(thread, PROVIDER[extra.who] ?? "unknown", json(extra.model && { modelSelection: { model: extra.model } }));
      db.prepare('INSERT INTO workflow_steps VALUES (?,?,?,?,?,?,?,?,?)').run(r.id, name, kind, extra.failed ? 'failed' : to ? 'completed' : 'running', extra.failed ?? null, thread, from, to ?? null, json(result));
    }
    for (const p of r.prs ?? []) db.prepare('INSERT INTO workflow_run_references VALUES (?,?,?,?,?,?)').run(r.id, 'pullRequest', p.title, p.url, 'open', p.at);
  }
  for (const [k, v] of Object.entries(store)) db.prepare('INSERT INTO workflow_store VALUES (?,?)').run(k, JSON.stringify(v));
  items.forEach((x, i) => db.prepare('INSERT INTO orchestration_v2_projection_turn_items VALUES (?,?,?,?,?)').run(x.thread, x.type, x.status ?? 'completed', i, JSON.stringify(x.payload)));
  db.close();
  return file;
}

export const PR = n => `https://github.com/someone/demo/pull/${n}`;

// 一次做完、审查退回一次、修完合并：22:00 起 40 分钟
export const devRun = (over = {}) => ({
  id: 'dev-ok', workflow: 'paios-dev', from: at('0:00'), to: at('0:40'),
  input: { project: '/repo/demo', task: '给导出按钮加上进度\n要求：…', id: '20261208-a', implementer: 'claude', autoloop: false },
  result: { prUrl: PR(7), verdict: '通过', merged: '已合并', implementer: 'claude', reviewer: 'codex' },
  prs: [{ url: PR(7), title: '导出按钮加进度', at: at('0:10') }],
  steps: [
    ['@pool:paios-dev', 'queue', at('0:00'), at('0:00')],
    ['impl-0', 'agent', at('0:00'), at('0:10'), { prUrl: PR(7), summary: '导出时按钮上显示进度。补了两条测试。', blocked: '' }, { who: 'claude' }],
    ['review-0-0', 'agent', at('0:10'), at('0:18'), { verdict: 'fix', issues: ['P1：失败时进度条停在半路', 'P1：连点会导出两份'], summary: '两处要改' }, { who: 'codex' }],
    ['fix-0-0', 'agent', at('0:18'), at('0:25'), { prUrl: PR(7), summary: '两处都改了。', blocked: '' }, { who: 'claude' }],
    ['head-1', 'step', at('0:25'), at('0:25'), { ok: true, state: 'OPEN', sha: 'a'.repeat(40) }],
    ['review-1-0', 'agent', at('0:25'), at('0:30'), { verdict: 'pass', issues: [], summary: '没有新问题' }, { who: 'codex' }],
    ['checks-1-0', 'wait', at('0:30'), at('0:32'), { state: 'open', checks: 'passing' }],
    ['pre-merge-1', 'step', at('0:32'), at('0:32'), { info: { ok: true, state: 'OPEN', sha: 'a'.repeat(40) } }],
    ['merge-executor', 'step', at('0:32'), at('0:33'), { code: 0, out: '已按策略合并', merged: true }],
    ['merged-verify-final', 'step', at('0:33'), at('0:33'), { ok: true, state: 'MERGED', sha: 'a'.repeat(40), mergeSha: 'b'.repeat(40) }],
    ['main-sha-0', 'step', at('0:33'), at('0:33'), 'b'.repeat(40)],
    ['main-check-0', 'step', at('0:38'), at('0:38'), { state: 'passing' }],
  ],
  ...over,
});

const plan = { steps: ['甲页', '乙页', '丙页'].map((t, i) => ({ title: `改${t}`, goal: t, acceptance: `${t}改好`, dependsOn: i === 2 ? [2] : [], refs: [], needs: i === 2 ? '乙页的样式' : '' })), questions: [] };
const sub = (n, over) => ({ workflow: 'paios-dev', key: `dev/job-s${n}/`, input: { project: '/repo/demo', task: '…', id: `job-s${n}`, night: '2026-12-08' }, parent: 'job', ...over });

// 夜班派的分步推进：第 1 步做完，第 2 步换家以后还是没做成，第 3 步依赖第 2 步、跳过
export const nightRuns = () => [
  { id: 'night', workflow: 'paios-night', version: 5, key: 'night/2026-12-08/', title: '夜班 2026-12-08（到 2026-12-09 07:00）', from: at('0:00'), to: at('5:01') },
  {
    id: 'job', workflow: 'paios-task', version: 2, parent: 'night', from: at('0:00'), to: at('5:00'),
    input: { project: '/repo/demo', task: '三个页面都改一遍', id: 'night-2026-12-08-q-item1', implementer: 'antigravity', night: '2026-12-08', autoloop: true },
    result: {
      outcome: 'parked', ended: '', decisions: ['图标沿用现有的'], blockers: [],
      steps: [{ n: 1, title: '改甲页', status: 'done', prUrl: PR(1), merged: '已合并', reason: '' }, { n: 2, title: '改乙页', status: 'parked', prUrl: '', merged: '', reason: "放一边：实现失败（the agent's turn was stopped: it was not done after 3h）" }, { n: 3, title: '改丙页', status: 'skipped', prUrl: '', merged: '', reason: '依赖的第 2 步（改乙页）没做成' }],
      pending: [{ step: 1, what: '甲页的标题要不要换成短的', why: '长标题会折行', recommend: '换' }, { step: 1, kind: 'tuned', what: '甲页圆角 28 改 24', before: 'a.png', after: 'b.png', undo: '改回 28' }, { step: 2, kind: 'tuned', what: '乙页字号 15 改 14', before: '', after: '', undo: '' }],
    },
    steps: [
      ['plan-0', 'agent', at('0:00'), at('0:05'), plan, { who: 'antigravity' }],
      ['step-1', 'wait', at('0:05'), at('0:40'), { outcome: 'completed', value: { prUrl: PR(1), merged: '已合并' } }],
      ['prog-0-0', 'agent', at('0:40'), at('0:41'), { finished: false, summary: '第 1 步做完，接着第 2 步。', decisions: ['图标沿用现有的'], adjust: false, steps: [] }, { who: 'antigravity' }],
      ['step-2', 'wait', at('0:41'), at('5:00'), { outcome: 'stopped', value: null, reason: "放一边：实现失败（the agent's turn was stopped: it was not done after 3h）" }],
    ],
  },
  sub(1, { ...devRun(), id: 'job-1', parent: 'job', key: 'dev/job-s1/', input: { id: 'job-s1', night: '2026-12-08' }, from: at('0:05'), to: at('0:40'), result: { ...devRun().result, prUrl: PR(1) }, prs: [{ url: PR(1), title: '甲页', at: at('0:10') }] }),
  sub(2, {
    id: 'job-2', status: 'stopped', from: at('0:41'), to: at('5:00'), detail: "放一边：实现失败（the agent's turn was stopped: it was not done after 3h）",
    steps: [
      ['impl-0', 'agent', at('0:41'), at('2:00'), null, { who: 'antigravity', failed: "the agent's turn was cut short: failed" }],
      ['impl-1', 'agent', at('2:00'), at('5:00'), null, { who: 'claude', failed: "the agent's turn was stopped: it was not done after 3h" }],
    ],
  }),
];
