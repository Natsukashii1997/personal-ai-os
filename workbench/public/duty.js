// 煤球怪值班要看的几样真实状态，从 /api/state 和正在看的这一页算出来。只算数、不碰页面，测试直接调
const LOW = 10, FRESH_HOURS = 24;
// 工作流一律 Claude 实现、Codex 审查：这两家快没了活才会停；别家空着不算
const NEEDED = [['claude', 'Claude'], ['codex', 'Codex']];
const doing = w => ['run', 'wait'].includes(w.outcome);

// 收工一天以内、没签收、没打开看过的最新一份报告。自己停掉的不提
export const freshOf = (works, seen, now = Date.now()) => works
  .filter(w => w.endedAt && !w.sign && w.outcome !== 'stop' && !seen.includes(w.id) && now - Date.parse(w.endedAt) < FRESH_HOURS * 3_600_000)
  .sort((a, b) => Date.parse(b.endedAt) - Date.parse(a.endedAt))[0] ?? null;

// 看过的报告：浏览器里记过就用记的；头一次用，已经收工的都当看过，不翻旧账。真实状态还没读到、或者 T3 的记录读失败时不定，给 null
const known = S => !!S && !S.errors?.t3;
export const firstSeen = (saved, S) => saved ?? (known(S) ? S.works.filter(w => w.endedAt).map(w => w.id) : null);

// ready 为 false：没读到真实状态，别说成「没事」
export function dutyStatus(S, seen, now) {
  if (!S) return { ready: false, run: 0, wait: 0, host: false, low: '', online: true, fresh: '' };
  const fresh = freshOf(S.works, seen, now), low = NEEDED.filter(([a]) => S.quota[a] !== null && S.quota[a] <= LOW).map(([a, n]) => `${n} 额度只剩 ${S.quota[a]}%`);
  return { ready: known(S), run: S.works.filter(doing).length, wait: S.waits.length, host: !!S.hosting.nightActive, low: low.join('，'), online: S.t3.online, fresh: fresh ? (['done', 'review'].includes(fresh.outcome) ? 'ok' : 'fail') : '' };
}

// 有活时的彩蛋：几只小的。首页上，分步推进还剩几步就有几只在搬，夜班在跑时替它搬队列里的活；报告页上，分步推进做完了来三只。别的页没有
export function dutyLitter({ page, S, work }) {
  if (!known(S)) return null;
  if (page === 'report') return work?.workflow === 'task' && work.outcome === 'done' ? { n: 3, busy: false, party: true, text: '分步推进做完了' } : null;
  if (page !== 'home') return null;
  const own = S.works.find(w => doing(w) && w.workflow === 'task');
  if (own) {
    const left = own.at ? own.at[1] - own.at[0] + 1 : 0;
    return { n: left ? Math.min(3, left) : 1, busy: own.outcome === 'run', text: left ? `分步推进：还剩 ${left} 步` : '分步推进：正在拆步骤' };
  }
  if (S.hosting.nightActive) return { n: Math.min(3, 1 + S.queue.length), busy: true, text: S.queue.length ? `夜班在跑，后面还排着 ${S.queue.length} 件` : '夜班在跑' };
  return null;
}
