// 流程页的「停掉这一件」（#194）：只停眼前这一件，用 T3 自带的取消；停没停住以回读为准
import { $, api, esc, toast } from './ui.js';

const stop = { work: null, busy: false };
let go = { open() {}, close() {}, done: async () => {}, refresh: async () => {} };

// 收工的不用停；T3 没开时停不了，不给点
export const stopButton = w => (w.endedAt || !w.online ? '' : '<button type="button" class="ctrl-btn" id="stopBtn" data-stop aria-haspopup="dialog" aria-expanded="false"><svg class="i" viewBox="0 0 16 16"><rect x="4" y="4" width="8" height="8" rx="1.5"/></svg>停掉这一件</button>');

function render(w) {
  const merged = w.art.prs.filter(p => p.merged), open = w.art.prs.filter(p => !p.merged);
  // 只交报告的没有 PR 和合并，写到一半的也交不回来
  const says = w.workflow === 'report' ? ['正在做的马上停', '写到一半的不会留下，以后接着做要从头写'] : [
    w.workflow === 'task' ? '正在做的马上停，后面的步骤也不做了' : '正在做的马上停',
    ...(merged.length ? [`已经合并的 ${merged.length} 个 PR 不撤回；主干检查没跑完的不再盯，变红不会自动退回`] : []),
    open.length ? `${open.map(p => `PR #${p.num}`).join('、')} 留着，不合并也不关` : '没进 PR 的改动，以后接着做时不会带上',
    '合并要是已经发出去，就拦不住了；停完在报告里写明合没合上',
  ];
  $('#stopPop').innerHTML = `<div class="tp-or">停掉「${esc(w.title)}」</div><ul class="rl-what">${says.map(x => `<li>${esc(x)}</li>`).join('')}</ul>
    <input type="text" id="stopWhy" class="rl-why" maxlength="200" placeholder="为什么停，可以不写" aria-label="为什么停"><button type="button" class="rl-go" data-stop-go>停掉</button>`;
}

async function send() {
  const { work } = stop, reason = $('#stopWhy').value.trim();
  stop.busy = true;
  $('#stopPop [data-stop-go]').disabled = true;
  $('#stopPop [data-stop-go]').textContent = '正在停';
  try {
    const got = await api(`/api/works/${work.id}/stop`, { reason });
    go.close();
    if (got.verified) { if (!got.work.mine) toast('它刚好先收工了，没有停到', 5000); await go.done(got.work.id); } else { toast('T3 收下了，但还没停下来。过一会儿还在跑就再点一次', 6000); await go.refresh(); }
  } catch (err) { go.close(); toast(err.message, 6000); await go.refresh(); }
  stop.busy = false;
}

export function initStop(nav) {
  go = { ...go, ...nav };
  $('#s3').addEventListener('click', e => {
    const b = e.target.closest('[data-stop]');
    if (!b || stop.busy) return;
    e.stopPropagation();
    stop.work = go.work();
    if (!stop.work) return;
    render(stop.work);
    go.open('#stopPop', b, 'right');
  });
  $('#stopPop').addEventListener('click', e => {
    e.stopPropagation();
    if (e.target.closest('[data-stop-go]') && !stop.busy) send();
  });
}
