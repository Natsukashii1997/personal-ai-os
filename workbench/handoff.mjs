// 只读 T3 的原任务和接力凭据。工作台不写模式，命令和下一次派发在 T3 内按同一事务键排序。
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { handoffEvidence, isHandoffRoot } from './handoff-evidence.mjs';
import { normalizeBeijingUntil, defaultAutoloopUntil } from './public/time.js';
import { ENGINE } from './public/standard-plan.js';
import { titleSay } from './say.mjs';

export const digest = (root, turn, revision, target, until) =>
  createHash('sha256').update(JSON.stringify([root, turn, revision, target, until])).digest('hex');
const live = r => r && !r.endedAt && ['running', 'waiting'].includes(r.status);
export const commandKey = p => `handoff/${p.root}/${p.request}/${p.expires}`;
function authorized(db, s, project) {
  if (!s.revision) return !s.approval;
  const cmd = s.approval && db.handoffApproval(s.approval);
  const p = cmd?.input;
  if (!p || p.root !== s.root || p.taskId !== s.taskId || p.revision + 1 !== s.revision || p.request !== s.request ||
      cmd.key !== commandKey(p) || p.request !== digest(p.root, p.turn, p.revision, p.target, p.until)) return false;
  const approved = cmd.steps.find(a => a.name === 'owner' && a.kind === 'step' && a.status === 'completed');
  const recorded = cmd.steps.find(a => a.name === 'change-mode' && a.kind === 'step');
  return approved?.result === project && Date.parse(approved.endedAt) < p.expires &&
    (recorded?.status === 'completed' && recorded.result === true || live(cmd) && recorded?.status === 'running');
}
function item(tree, s, clock, db) {
  const { run, steps, children, night } = tree;
  const root = run.runId, p = run.input, kind = run.workflow.slice(6), a = s?.selection;
  if (!live(run) || (night && !live(night)) || !a || run.version !== ENGINE[kind] || !isHandoffRoot(tree) ||
      s.root !== root || s.taskId !== p.id || s.turn !== a.turn || typeof s.target !== 'boolean' ||
      !Number.isSafeInteger(s.revision) || s.revision < a.revision) return;
  if (s.revision === a.revision) {
    if (s.target !== a.host || s.until !== a.until || s.request !== a.request) return;
  } else {
    const expected = (s.revision - a.revision) % 2 ? !a.host : a.host;
    if (s.target !== expected || s.request !== digest(root, s.turn, s.revision - 1, s.target, s.until)) return;
    if (s.target ? !Number.isFinite(Date.parse(s.until)) || (a.limit && Date.parse(s.until) > Date.parse(a.limit)) : s.until !== '') return;
  }
  // 审查开始后，一次做完已没有下一次实现派发。分步任务仍可能进入下一步。
  if (kind === 'dev' && steps.some(x => /^review-|^merge-|^main-/.test(x.name))) return;
  const all = steps.concat(...children.map(c => c.steps));
  const evidence = handoffEvidence(tree);
  if (evidence?.issue || !isDeepStrictEqual(evidence?.last, a) || !authorized(db, s, p.project)) return;
  const verifying = db.handoffRequests(root).some(cmd => {
    const q = cmd.input;
    return q?.root === root && q.taskId === p.id && q.turn === s.turn && q.revision === s.revision &&
      q.expires > clock.getTime() && cmd.key === commandKey(q);
  });
  return {
    root, kind, verifying, observed: clock.getTime(), id: p.id, title: titleSay(p.task), project: p.project, turn: s.turn, revision: s.revision,
    pending: s.revision !== a.revision, host: a.host, target: s.target, until: s.until, limit: a.limit,
    expired: s.target && Date.parse(s.until) <= clock.getTime(), suggested: a.limit || defaultAutoloopUntil(clock),
    asking: all.some(x => x.kind === 'ask' && !x.endedAt), request: s.request,
  };
}

export function createHandoff({ readDb, now, HttpError, startRun, loadProjects, withControlLock }) {
  const stale = () => { throw new HttpError(409, 'HANDOFF_STALE', '任务进度或接力要求已变，请刷新后核对'); };
  function list() {
    return readDb(db => {
      const clock = now();
      return db.activeWorks().map(t => item(t, db.handoffState(t.run.runId), clock, db)).filter(Boolean);
    });
  }
  const lookup = root => list().find(r => r.root === root);
  async function change(body) {
    const { root, turn, revision, host, until: end, observed } = body ?? {};
    const row = lookup(root);
    if (!row || typeof host !== 'boolean') stale();
    const until = host ? normalizeBeijingUntil(end) : '';
    const request = digest(root, turn, revision, host, until);
    if (row.request === request || row.verifying) return row;
    // 进度未变的长等待也要重新看一眼。命令在 T3 内沿用同一截止，排队不能续期。
    if (!Number.isSafeInteger(observed) || observed > row.observed || row.observed - observed >= 300_000) stale();
    if (row.turn !== turn || row.revision !== revision || row.target === host) stale();
    if (host) {
      const { projects } = await loadProjects();
      if (!projects.some(p => p.path === row.project && p.writeAllowed))
        throw new HttpError(403, 'HANDOFF_PROJECT', '原项目已不可写，不能交给托管');
      const ms = Date.parse(until), at = now().getTime();
      if (!(ms > at && ms <= at + 86_400_000 && (!row.limit || ms <= Date.parse(row.limit))))
        throw new HttpError(400, 'HANDOFF_UNTIL', '请选择未来 24 小时内的时间，不能超过原班次结束时间');
    }
    const payload = { root, taskId: row.id, turn, revision, target: host, until, request, expires: observed + 300_000 };
    const key = commandKey(payload);
    let receipt;
    try {
      receipt = await startRun('paios-handoff', payload, key);
    } catch { /* 命令可能已送达，以原运行的回读为准。 */ }
    // 启动回执先于写事务。只在本次点击后给事务一次落盘机会，不定时重查。
    await new Promise(resolve => setTimeout(resolve, 80));
    const updated = lookup(root);
    if (updated?.request === request || updated?.verifying) return updated;
    if (!updated || updated.turn !== turn || updated.revision !== revision) stale();
    const cmd = readDb(db => db.handoffCommand(key));
    if (cmd?.endedAt) throw new HttpError(409, 'HANDOFF_OWNER', '未核实本人批准或任务已变，这次未交接。请刷新后再试');
    if (cmd || receipt) throw new HttpError(409, 'HANDOFF_VERIFY', '请在系统窗口核对并验证本人，再点「刷新」确认结果。未通过不会交接');
    throw new HttpError(409, 'HANDOFF_UNKNOWN', '没拿到接力回执，请刷新核对后再试');
  }
  return { list, change: body => withControlLock(() => change(body)) };
}
