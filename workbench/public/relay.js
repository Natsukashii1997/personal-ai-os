// 流程页的「交给托管 / 接回在场」：和设置里「日夜接力」用同一份状态和同一个接口，只管眼前这一件（#186）
import { $, api, toast } from './ui.js';
import { defaultEnd, showPicked, spaced, timePick } from './when.js';

const relay = { root: null, row: null, loaded: false, pick: '', busy: false };
let changed = () => {}, openPop = () => {}, closePop = () => {}, tick = null;

// 打开这件任务、它往前走了一步时重新读一次
export async function loadRelay(w) {
  if (relay.root !== w.id) Object.assign(relay, { root: w.id, row: null, loaded: false, busy: false });
  if (w.endedAt) { relay.loaded = true; return; }
  try {
    const { rows } = await api('/api/handoff');
    if (relay.root !== w.id) return;
    const row = rows.find(r => r.root === w.id) ?? null, same = JSON.stringify([row, true]) === JSON.stringify([relay.row, relay.loaded]);
    Object.assign(relay, { row, loaded: true });
    if (!same) changed();
    // 系统窗口里验证完不用他再点刷新
    clearTimeout(tick);
    if (row?.verifying) tick = setTimeout(() => loadRelay(w), 2000);
  } catch { /* 读不到就先不显示，下一次刷新再读 */ }
}

export function relayButton(w) {
  // 只交报告的不提问，在场和托管走法一样，没什么可交的
  if (w.workflow === 'report' || w.endedAt || !relay.loaded || relay.root !== w.id) return '';
  const r = relay.row, icon = '<svg class="i" viewBox="0 0 16 16"><path d="M13 9.6A5.4 5.4 0 0 1 6.4 3a5.4 5.4 0 1 0 6.6 6.6z"/></svg>';
  if (!r) return `<button type="button" class="ctrl-btn off" data-relay="none" aria-disabled="true">${icon}交给托管</button>`;
  if (r.verifying) return `<button type="button" class="ctrl-btn" data-relay="wait">${icon}等你验证</button>`;
  return r.target && !r.expired ? `<button type="button" class="ctrl-btn" data-relay="back">${icon}接回在场</button>`
    : `<button type="button" class="ctrl-btn" id="relayBtn" data-relay="out" aria-haspopup="dialog" aria-expanded="false">${icon}交给托管</button>`;
}
// 标题下面那一句：现在是哪种、改了还没生效的也写明
export function relayLabel(w) {
  const r = relay.root === w.id && !w.endedAt ? relay.row : null;
  if (!r) return '';
  if (r.expired) return '托管到点了，下一步起回到在场';
  if (r.pending) return r.target ? `在场 · 下一步起托管到${spaced(r.until)}` : '托管中 · 下一步起回到在场';
  return r.host ? `托管到${spaced(r.until)}` : '';
}

const DAY = 86_400_000;
function render() {
  $('#relayPop').innerHTML = `<div class="tp-or">托管到几点</div><div class="tp"></div>
    <ul class="rl-what">${relay.row.kind === 'task' ? `<li>正在做的这一步照原方式做完，从下一步起不再停下问你</li>${relay.row.asking ? '<li>现在等你答复的那个问题，还是要你来答</li>' : ''}` : '<li>正在做的这一轮照原方式做完；它要是停下问你，还得你答，答完再做才按托管</li>'}<li>代你定的写进报告；超出授权的事仍然留给你</li></ul>
    <button type="button" class="rl-go" data-relay-go>验证本人并交出</button>`;
  const now = Date.now(), max = Math.min(Date.parse(relay.row.limit || '') || Infinity, now + DAY);
  relay.pick = timePick($('#relayPop .tp'), { days: 'near', value: Math.min(Date.parse(defaultEnd(null)), max), min: now + 10 * 60_000, max, onPick: v => { relay.pick = v; } });
}
async function send(host) {
  const { root, observed, turn, revision } = relay.row;
  relay.busy = true;
  try {
    const row = await api('/api/handoff', { root, observed, turn, revision, host, until: host ? relay.pick : '' });
    // 等回音的工夫已经切到别的任务，就不动眼前这一件
    if (relay.root === root) { relay.row = row; closePop(); }
    toast('请在系统窗口验证本人', 5000);
  } catch (err) { toast(err.message, 6000); }
  if (relay.root !== root) return;
  relay.busy = false;
  changed();
  loadRelay({ id: root });
}

export function initRelay({ onChange, open, close }) {
  changed = onChange; openPop = open; closePop = close;
  $('#s3').addEventListener('click', e => {
    const b = e.target.closest('[data-relay]');
    if (!b || relay.busy) return;
    e.stopPropagation();
    if (b.dataset.relay === 'none') toast('现在交不了：刚开工的稍等几秒；进了审查的后面不会再问你，不用交');
    else if (b.dataset.relay === 'wait') toast('请在系统窗口验证本人');
    else if (b.dataset.relay === 'back') send(false);
    else { render(); openPop('#relayPop', b, 'right'); showPicked($('#relayPop')); }
  });
  $('#relayPop').addEventListener('click', e => {
    e.stopPropagation();
    if (e.target.closest('[data-relay-go]') && !relay.busy) send(true);
  });
}
