// 煤球怪值班要看的几样真实状态，从 /api/state 和正在看的这一页算出来。只算数、不碰页面，测试直接调
import { WORKFLOW_BY_ID } from './workflows.js';

const LOW = 10, FRESH_HOURS = 24;
// 工作流一律 Claude 实现、Codex 审查：这两家快没了活才会停；别家空着不算
const NEEDED = [['claude', 'Claude'], ['codex', 'Codex']];
const doing = w => ['run', 'wait'].includes(w.outcome);

// 收工一天以内、没签收、没打开看过的最新一份报告。自己停掉的不提
export const freshOf = (works, seen, now = Date.now()) => works
  .filter(w => w.endedAt && !w.sign && w.outcome !== 'stop' && !seen.includes(w.id) && now - Date.parse(w.endedAt) < FRESH_HOURS * 3_600_000)
  .sort((a, b) => Date.parse(b.endedAt) - Date.parse(a.endedAt))[0] ?? null;

export function dutyStatus(S, seen, now) {
  if (!S) return { run: 0, wait: 0, host: false, low: '', online: true, fresh: '' };
  const fresh = freshOf(S.works, seen, now), low = NEEDED.filter(([a]) => S.quota[a] !== null && S.quota[a] <= LOW).map(([a, n]) => `${n} 额度只剩 ${S.quota[a]}%`);
  return { run: S.works.filter(doing).length, wait: S.waits.length, host: !!S.hosting.nightActive, low: low.join('，'), online: S.t3.online, fresh: fresh ? (['done', 'review'].includes(fresh.outcome) ? 'ok' : 'fail') : '' };
}

// 彩蛋：几只小的。设置页选中几条线同时做的，就来几只排着；分步推进在做时，还剩几步就有几只在搬；夜班在跑时替它搬队列里的活
export function dutyLitter({ page, S, wf, work }) {
  if (!S) return null;
  if (page === 'settings') {
    const w = WORKFLOW_BY_ID[wf], n = Math.max(...w.flow.map(c => c.length));
    return n > 1 ? { n, busy: false, text: `${w.name}：${n} 条线同时做` } : null;
  }
  if (page === 'report') return work?.workflow === 'task' && work.outcome === 'done' ? { n: 3, busy: false, party: true, text: '分步推进做完了' } : null;
  // 过程页看的是哪件就认哪件，收了工的不演
  const own = page === 'process' ? S.works.find(w => w.id === work?.id && doing(w)) : S.works.find(w => doing(w) && w.workflow === 'task');
  if (page === 'process' && !own) return null;
  if (own?.workflow === 'task') {
    const left = own.at ? own.at[1] - own.at[0] + 1 : 0;
    return { n: left ? Math.min(3, left) : 1, busy: own.outcome === 'run', text: left ? `分步推进：还剩 ${left} 步` : '分步推进：正在拆步骤' };
  }
  if (S.hosting.nightActive && (page === 'home' || own?.mode === 'host')) return { n: Math.min(3, 1 + S.queue.length), busy: true, text: S.queue.length ? `夜班在跑，后面还排着 ${S.queue.length} 件` : '夜班在跑' };
  return null;
}
