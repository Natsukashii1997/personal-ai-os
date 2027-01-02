// 只读 T3 Code 的运行记录（~/.t3/userdata/statev2.sqlite）。
// 为什么不走 t3 命令行：命令行要 T3 Code 开着才能用，早上收报告、翻历史时它常常关着；父子运行、线程的执行方、
// PR 归属也只有库里有。写入（启动、答复、队列、开关）一律仍走 t3 命令行。表结构是 T3 内部的，缺表缺列时报清楚，不猜。
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';

export class T3DbError extends Error {
  constructor(message) {
    super(message);
    this.code = 'T3_DB_UNREADABLE';
  }
}

const WORK_WORKFLOWS = ['paios-dev', 'paios-task'];
// 「只交报告」（#196）在工程列表、详情和防重复派单里都算一件；成绩、日检、成本和目标账只认上面两条
const SHOWN = [...WORK_WORKFLOWS, 'paios-report'];
const PROVIDER = { claudeAgent: 'claude', codex: 'codex', antigravity: 'antigravity' };

function parse(text) {
  if (typeof text !== 'string' || !text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

const toRun = r => ({
  runId: r.run_id, workflow: r.workflow, version: r.version, key: r.idempotency_key, title: r.title, status: r.status,
  detail: r.detail, result: parse(r.result_json), input: parse(r.input_json),
  startedAt: r.started_at, updatedAt: r.updated_at, endedAt: r.ended_at, parentRunId: r.parent_run_id, parentWait: r.parent_wait,
});
// 没能启动的那一步没有会话，查不到是哪家；派之前的那一步（<名字>-avail-<第几次>）记着选了谁（#200）
const withPicked = steps => {
  const picked = new Map(steps.filter(s => s.kind === 'step' && /-avail-\d+$/.test(s.name)).map(s => [`${s.runId}/${s.name.replace(/-avail-(\d+)$/, '-$1')}`, s.result?.who]));
  return steps.map(s => (s.kind === 'agent' && !s.threadId && !s.who && Object.values(PROVIDER).includes(picked.get(`${s.runId}/${s.name}`)) ? { ...s, who: picked.get(`${s.runId}/${s.name}`) } : s));
};
const toStep = s => ({
  runId: s.run_id, name: s.name, kind: s.kind, status: s.status, detail: s.detail, threadId: s.thread_id,
  startedAt: s.started_at, endedAt: s.ended_at, result: parse(s.result_json), who: PROVIDER[s.provider] ?? null,
});

function costRun(row) {
  const run = toRun(row);
  if (!run.input || (row.result_json != null && run.result == null && row.result_json.trim() !== 'null'))
    throw Error('运行输入或结果无法解析');
  return run;
}

const costStep = s => {
  const step = toStep(s);
  if (s.result_json != null && step.result == null && s.result_json.trim() !== 'null') throw Error('步骤结果无法解析');
  return { ...step, ordinal: s.ordinal, attempts: s.attempts };
};

const RUN_COLS = 'run_id, workflow, version, idempotency_key, title, status, detail, result_json, input_json, started_at, updated_at, ended_at, parent_run_id, parent_wait';

// 同一批原件还原日报视图。顶层和夜班按开工时间倒序，子运行正序，同毫秒按原落盘顺序。
function dailyTrees({ nodes, nights }, order) {
  const compare = (a, b) => a.startedAt === b.startedAt ? order.get(a.runId) - order.get(b.runId)
    : a.startedAt > b.startedAt ? -1 : 1;
  const shifts = nights.map(({ steps, ...n }) => n).sort(compare);
  const byId = new Map(shifts.map(n => [n.runId, n]));
  const children = Map.groupBy(nodes, n => n.run.parentRunId);
  const trees = nodes.filter(n => n.run.parentRunId == null || byId.has(n.run.parentRunId))
    .sort((a, b) => compare(a.run, b.run))
    .map(n => ({ ...n, night: byId.get(n.run.parentRunId) ?? null,
      children: (children.get(n.run.runId) ?? []).sort((a, b) => a.run.startedAt === b.run.startedAt
        ? compare(a.run, b.run) : -compare(a.run, b.run)) }));
  return { trees, nights: shifts };
}

// 打开一次、读一批、关掉：fn 拿到读接口，返回值原样带回
export function readT3(dbPath, fn) {
  if (!fs.existsSync(dbPath)) throw new T3DbError(`没找到 T3 的运行记录：${dbPath}`);
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    return fn(reader(db));
  } catch (err) {
    if (err instanceof T3DbError) throw err;
    throw new T3DbError(`读不了 T3 的运行记录：${err.message}`);
  } finally {
    db?.close();
  }
}

function reader(db) {
  const marks = list => list.map(() => '?').join(',');
  const stepsOf = (ids, extra = '') => (extra ? x => x : withPicked)(ids.length ? db.prepare(
    `SELECT s.run_id, s.name, s.kind, s.status, s.detail, s.thread_id, s.started_at, s.ended_at, s.result_json, t.default_provider AS provider${extra}
       FROM workflow_steps s LEFT JOIN orchestration_v2_projection_threads t ON t.thread_id = s.thread_id
      WHERE s.run_id IN (${marks(ids)}) ORDER BY s.started_at, s.rowid`).all(...ids).map(extra ? costStep : toStep) : []);
  const refsOf = ids => (ids.length ? db.prepare(
    `SELECT run_id, title, url, state, noted_at FROM workflow_run_references WHERE kind = 'pullRequest' AND run_id IN (${marks(ids)}) ORDER BY noted_at`)
    .all(...ids).map(r => ({ runId: r.run_id, title: r.title, url: r.url, at: r.noted_at })) : []);
  // 侧栏一次拿全部运行，逐条分组，避免每个任务再从头扫一遍所有步骤。
  const group = (rows, key) => {
    const groups = new Map();
    for (const row of rows) {
      const id = row[key];
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(row);
    }
    return groups;
  };

  // 一次运行连同它派出的子运行、派出它的夜班；steps、refs 按运行编号分好
  const trees = tops => {
    const ids = tops.map(r => r.runId);
    const children = ids.length ? db.prepare(`SELECT ${RUN_COLS} FROM workflow_runs WHERE parent_run_id IN (${marks(ids)}) ORDER BY started_at`).all(...ids).map(toRun) : [];
    const parents = [...new Set(tops.map(r => r.parentRunId).filter(Boolean))];
    const nights = parents.length ? db.prepare(`SELECT ${RUN_COLS} FROM workflow_runs WHERE run_id IN (${marks(parents)})`).all(...parents).map(toRun) : [];
    const all = [...ids, ...children.map(c => c.runId)];
    const steps = group(stepsOf(all), 'runId');
    const refs = group(refsOf(all), 'runId');
    const kids = group(children, 'parentRunId');
    const byNight = new Map(nights.map(n => [n.runId, n]));
    const node = run => ({ run, steps: steps.get(run.runId) ?? [], refs: refs.get(run.runId) ?? [] });
    return tops.map(run => ({
      ...node(run),
      children: (kids.get(run.runId) ?? []).map(node),
      night: byNight.get(run.parentRunId) ?? null,
    }));
  };

  // 侧栏只列顶层工程，子任务留在工程内。
  const topRuns = (active = false) => db.prepare(
      `SELECT ${RUN_COLS.split(', ').map(c => `r.${c}`).join(', ')} FROM workflow_runs r LEFT JOIN workflow_runs p ON p.run_id = r.parent_run_id
        WHERE r.workflow IN (${marks(SHOWN)}) AND (r.parent_run_id IS NULL OR p.workflow = 'paios-night') ${active ? 'AND r.ended_at IS NULL' : ''} ORDER BY r.started_at DESC`)
      .all(...SHOWN).map(toRun);
  return {
    // T3 里登记过的项目目录；没登记的派了必停
    projects: () => db.prepare('SELECT workspace_root FROM projection_projects WHERE deleted_at IS NULL').all().map(r => r.workspace_root),
    // 派单时连分步子任务一起查，仍然只取运行，不载入步骤、线程或改动详情。
    dispatchRuns: () => db.prepare(`SELECT ${RUN_COLS} FROM workflow_runs WHERE workflow IN (${marks(SHOWN)})`).all(...SHOWN).map(toRun),
    works: () => trees(topRuns()),
    // 复盘的班次、父子运行、步骤和引用须属于同一个只读快照。
    results(cycle) {
      if (cycle) {
        try {
          const order = new Map();
          const snapshot = this.costs({ forGoals: true, order });
          const report = dailyTrees(snapshot, order);
          cycle.snapshot = snapshot;
          return report;
        } catch {
          // 新增来源异常时，仅救回原日报。本轮候选不能把旧视图当作完整原件。
          cycle.failed = true;
        }
      }
      db.exec('BEGIN');
      try { return { trees: this.works().filter(t => WORK_WORKFLOWS.includes(t.run.workflow)), nights: this.nights() }; }
      finally { db.exec('ROLLBACK'); }
    },
    // A1 仅按需读取。按工程全表取步骤，缺失父运行的孤儿仍进对账。保留同毫秒落盘顺序。
    costs({ forGoals = false, order, recovery = false } = {}) {
      db.exec('BEGIN');
      try {
        const rows = db.prepare(`SELECT ${RUN_COLS}${order ? ', rowid AS position' : ''} FROM workflow_runs
          WHERE workflow IN ('paios-dev','paios-task','paios-night','paios-handoff')
          ${order ? `OR (parent_run_id IS NOT NULL AND EXISTS (SELECT 1 FROM workflow_runs p
            WHERE p.run_id = workflow_runs.parent_run_id AND p.workflow IN ('paios-dev','paios-task')))` : ''} ORDER BY started_at, run_id`).all();
        if (order) {
          const work = new Set(rows.filter(r => WORK_WORKFLOWS.includes(r.workflow)).map(r => r.run_id));
          for (const r of rows) {
            if (!WORK_WORKFLOWS.includes(r.workflow) && work.has(r.parent_run_id)) throw Error('需按原日报核对子运行');
            order.set(r.run_id, r.position);
          }
        }
        const all = rows.map(costRun);
        const runs = all.filter(r => WORK_WORKFLOWS.includes(r.workflow));
        const nights = all.filter(r => r.workflow === 'paios-night');
        const reviews = forGoals ? db.prepare(`SELECT ${RUN_COLS} FROM workflow_runs
          WHERE workflow='paios-review' ORDER BY started_at, run_id`).all().map(costRun) : [];
        const commands = all.filter(r => r.workflow === 'paios-handoff');
        const ids = runs.map(r => r.runId);
        const attempts = db.prepare('PRAGMA table_info(workflow_steps)').all().some(c => c.name === 'attempts');
        const extra = ', s.rowid AS ordinal, ' + (attempts ? 's.attempts' : 'NULL') + ' AS attempts';
        const steps = group(stepsOf(ids.concat([...commands, ...reviews].map(c => c.runId)), extra), 'runId');
        const refs = group(refsOf(ids), 'runId');
        const nodes = runs.map(run => ({ run, steps: steps.get(run.runId) ?? [], refs: refs.get(run.runId) ?? [] }));
        const items = group(db.prepare(`SELECT run_id, name, kind, status, started_at, ended_at, result_json${recovery ? ', rowid AS ordinal' : ''}
          FROM workflow_steps WHERE (name GLOB 'item-*' ${forGoals ? "OR name GLOB 'apick-*' OR name = 'mode'" : ''}
            ${recovery ? "OR name GLOB 'gate-*' OR name GLOB 'after-*' OR name GLOB 'wait-a-*'" : ''}) AND run_id IN
          (SELECT run_id FROM workflow_runs WHERE workflow='paios-night')`).all().map(costStep), 'runId');
        return { nodes, ...(forGoals && { queue: this.store('paios/queue/'),
          reviews: reviews.map(run => ({ run, steps: steps.get(run.runId) ?? [] })) }),
          nights: nights.map(n => ({ ...n, steps: items.get(n.runId) ?? [] })),
          commands: commands.map(c => ({ ...c, steps: steps.get(c.runId) ?? [] })) };
      } finally { db.exec('ROLLBACK'); }
    },
    // 手动打开日夜接力时只取尚未结束的工程，按键读本件的最新交接。
    activeWorks: () => trees(topRuns(true)),
    handoffRequests: id => db.prepare(`SELECT ${RUN_COLS} FROM workflow_runs
      WHERE workflow='paios-handoff' AND version=1 AND idempotency_key GLOB ?
      AND ended_at IS NULL`).all(`handoff/${id}/*`).map(toRun),
    handoffApproval: id => {
      const row = db.prepare(`SELECT ${RUN_COLS} FROM workflow_runs WHERE workflow='paios-handoff' AND version=1 AND run_id=?`).get(id);
      return row && { ...toRun(row), steps: stepsOf([id]) };
    },
    handoffCommand: key => db.prepare("SELECT ended_at AS endedAt FROM workflow_runs WHERE workflow='paios-handoff' AND idempotency_key=?").get(key),
    handoffState: id => parse(db.prepare('SELECT value_json FROM workflow_store WHERE key = ?').get('paios/handoff/' + id)?.value_json),
    work: runId => {
      const row = db.prepare(`SELECT ${RUN_COLS} FROM workflow_runs WHERE run_id = ?`).get(runId);
      return row && SHOWN.includes(row.workflow) ? trees([toRun(row)])[0] : null;
    },
    // 线程编号 → 实际用的型号编号。只给流程页和报告写名字用，另外查、不并进步骤记录：步骤记录要算证据指纹。查不到就空着，页面照旧写哪一家
    models: ids => {
      const threads = [...new Set(ids.filter(Boolean))];
      if (!threads.length) return {};
      try {
        return Object.fromEntries(db.prepare(`SELECT thread_id, payload_json FROM orchestration_v2_projection_threads WHERE thread_id IN (${marks(threads)})`).all(...threads)
          .map(r => [r.thread_id, parse(r.payload_json)?.modelSelection?.model]).filter(([, m]) => typeof m === 'string' && m));
      } catch { return {}; }
    },
    // 所有「一次做完」的运行，连同分步推进派出的每一步：看哪个 PR 分支上有人在改
    devRuns: () => db.prepare(`SELECT ${RUN_COLS} FROM workflow_runs WHERE workflow = 'paios-dev'`).all().map(toRun),
    nights: () => db.prepare(`SELECT ${RUN_COLS} FROM workflow_runs WHERE workflow = 'paios-night' ORDER BY started_at DESC`).all().map(toRun),
    store: prefix => db.prepare('SELECT key, value_json FROM workflow_store WHERE substr(key, 1, ?) = ? ORDER BY key').all(prefix.length, prefix)
      .map(r => ({ key: r.key, value: parse(r.value_json) })),
    // 线程里最近几条动手的记录（命令、改文件、查网页），不取对话内容
    activity: (threadId, limit = 4) => db.prepare(
      `SELECT type, status, payload_json FROM orchestration_v2_projection_turn_items
        WHERE thread_id = ? AND type IN ('command_execution', 'file_change', 'web_search') ORDER BY ordinal DESC LIMIT ?`)
      .all(threadId, limit).reverse().map(r => ({ type: r.type, status: r.status, ...parse(r.payload_json) })),
  };
}
