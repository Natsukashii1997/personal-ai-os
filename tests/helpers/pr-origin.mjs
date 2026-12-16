import { DatabaseSync } from 'node:sqlite';

const repo = 'Natsukashii1997/demo';
const from = '2026-12-08T14:00:00.000Z';
const to = '2026-12-08T14:05:00.000Z';
const origin = {
  id: 'dev-run', workflow: 'paios-dev', version: 8, key: 'dev/t1/', status: 'stopped', from, to,
  input: { project: '/home/test/Documents/ChatGPT/个人/work/demo', id: 't1', task: '原任务', merge: true },
  steps: [
    { name: 'repo-full', kind: 'step', from, to: from, result: repo },
    { name: 'head-0', kind: 'step', from, to, result: { ok: true, state: 'OPEN', sha: 'a'.repeat(40) } },
  ],
  prs: [{ title: '原任务', url: `https://github.com/${repo}/pull/42`, at: to }],
};
const json = value => value == null ? null : JSON.stringify(value);

// 每次 modeDb 打开连接，都按 fake-t3 当时的运行和步骤重建快照。忽略传入的正式库路径。
export function originDB(wfGetter, mutate = () => {}) {
  return class {
    constructor() {
      const db = new DatabaseSync(':memory:');
      try {
        db.exec(`
          CREATE TABLE workflow_runs (run_id TEXT PRIMARY KEY, workflow TEXT, version INTEGER, idempotency_key TEXT,
            title TEXT, status TEXT, detail TEXT, result_json TEXT, input_json TEXT, started_at TEXT, updated_at TEXT,
            ended_at TEXT, parent_run_id TEXT, parent_wait TEXT);
          CREATE TABLE workflow_steps (run_id TEXT, name TEXT, kind TEXT, status TEXT, detail TEXT,
            thread_id TEXT, started_at TEXT, ended_at TEXT, result_json TEXT);
          CREATE TABLE workflow_run_references (run_id TEXT, kind TEXT, title TEXT, url TEXT, state TEXT, noted_at TEXT);
        `);
        const run = db.prepare('INSERT INTO workflow_runs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
        const step = db.prepare('INSERT INTO workflow_steps VALUES (?,?,?,?,?,?,?,?,?)');
        const ref = db.prepare('INSERT INTO workflow_run_references VALUES (?,?,?,?,?,?)');
        for (const r of [origin, ...wfGetter().records]) {
          run.run(r.id, r.workflow, r.version, r.key ?? null, r.title ?? r.id, r.status, r.detail ?? null,
            json(r.result), json(r.input), r.from, r.to ?? r.from, r.to ?? null, r.parent ?? null, r.wait ?? null);
          for (const s of r.steps) {
            const status = s.failed != null ? 'failed' : s.to ? 'completed' : 'running';
            const thread = s.kind === 'agent' ? `th-${r.id}-${s.name}` : null;
            step.run(r.id, s.name, s.kind, status, s.failed ?? null, thread, s.from, s.to ?? null, json(s.result));
          }
          for (const p of r.prs) ref.run(r.id, 'pullRequest', p.title, p.url, 'open', p.at);
        }
        mutate(db);
        return db;
      } catch (error) {
        db.close();
        throw error;
      }
    }
  };
}
