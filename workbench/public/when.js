// 选时间：日历（或今天、明天）加时、分两列，一律北京时间。模版页用它约什么时候开始，流程页用它定托管到几点（#186）
import { $, ic, when } from './ui.js';
import { defaultHostUntil, formatBeijingIso, getBeijingParts } from './time.js';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, STEP = 5 * MIN;
const two = n => String(n).padStart(2, '0');
const dayKey = t => { const p = getBeijingParts(new Date(t)); return `${p.year}-${p.month}-${p.day}`; };
const at = (day, h, m) => Date.parse(`${day}T${two(h)}:${two(m)}:00+08:00`);
// 「约明早 07:00」不空，「约 1/2 14:30」空一格
export const spaced = t => when(t).replace(/^(?=\d)/, ' ');
const iso = t => formatBeijingIso(new Date(t));

export const defaultEnd = from => defaultHostUntil(from ? new Date(from) : new Date());

// 在 root 里画出来，选一下就回报一次；返回现在选中的
export function timePick(root, { days, value, min, max, onPick }) {
  min = Math.ceil(min / STEP) * STEP; max = Math.floor(max / STEP) * STEP;
  const clamp = t => Math.min(max, Math.max(min, t));
  let sel = clamp(Math.round(value / STEP) * STEP);
  const btn = (kind, v, text, on, ok) => `<button type="button" data-${kind}="${v}" aria-pressed="${on}"${ok ? '' : ' disabled'}>${text}</button>`;
  const dayOk = d => at(d, 23, 55) >= min && at(d, 0, 0) <= max;
  // 从本周起连着排五周：不按月翻页，月底也不会只剩一两天能选
  function calendar() {
    const p = getBeijingParts(new Date(min)), monday = at(dayKey(min), 0, 0) - ((new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay() + 6) % 7) * DAY;
    const cells = Array.from({ length: 35 }, (_, i) => { const d = dayKey(monday + i * DAY), [, m, n] = d.split('-').map(Number); return btn('day', d, n === 1 ? `${m} 月` : n, d === dayKey(sel), dayOk(d)); }).join('');
    return `<div class="tp-cal"><div class="tp-grid">${[...'一二三四五六日'].map(x => `<i>${x}</i>`).join('')}${cells}</div></div>`;
  }
  function near() {
    const list = [];
    for (let t = at(dayKey(min), 0, 0); t <= max; t += DAY) list.push(dayKey(t));
    return `<div class="tp-days">${list.map(d => btn('day', d, when(iso(at(d, 12, 0))).replace(/ .*/, ''), d === dayKey(sel), true)).join('')}</div>`;
  }
  function draw() {
    const d = dayKey(sel), p = getBeijingParts(new Date(sel)), h = Number(p.hour), m = Number(p.minute), keep = [...root.querySelectorAll('.tp-col')].map(x => x.scrollTop);
    root.innerHTML = `${days === 'weeks' ? calendar() : near()}<div class="tp-hm">
      <div class="tp-col" aria-label="时">${Array.from({ length: 24 }, (_, i) => btn('h', i, two(i), i === h, at(d, i, 55) >= min && at(d, i, 0) <= max)).join('')}</div>
      <div class="tp-col" aria-label="分">${Array.from({ length: 12 }, (_, i) => i * 5).map(i => btn('m', i, two(i), i === m, at(d, h, i) >= min && at(d, h, i) <= max)).join('')}</div></div>`;
    root.querySelectorAll('.tp-col').forEach((x, i) => { x.scrollTop = keep[i] ?? 0; });
  }
  root.onclick = e => {
    const b = e.target.closest('button'), p = getBeijingParts(new Date(sel));
    if (!b) return;
    const { day, h, m } = b.dataset;
    sel = clamp(at(day ?? dayKey(sel), h ?? p.hour, m ?? p.minute));
    draw();
    if (day) showPicked(root);
    onPick(iso(sel));
  };
  draw();
  return iso(sel);
}
// 弹层显示出来以后，把选中的时、分滚到中间
export const showPicked = root => root.querySelectorAll('.tp-col').forEach(c => { const b = c.querySelector('[aria-pressed=true]'); if (b) c.scrollTop = b.offsetTop - c.offsetTop - (c.clientHeight - b.offsetHeight) / 2; });

// 模版页的弹层：点「托管」或开始时间，选现在还是约个时间；点「托管到」，选托管到几点
let host, draft;
function render() {
  const box = $('#whenPop'), now = Date.now(), { at: from, until } = host.get(), start = Date.parse(from) || now;
  box.classList.toggle('end', draft.end);
  box.innerHTML = `<div class="tp-or">${draft.end ? '托管到几点' : '什么时候开始'}</div><div class="tp"></div>${draft.end ? '<p class="tp-say">到点后任务接着做，要你选的再停下来问你</p>' : ''}<div class="tp-act">${draft.end ? '' : '<button type="button" class="tp-now" data-now>现在</button>'}<button type="button" class="tp-ok" data-ok></button></div>`;
  const say = v => { draft.pick = v; box.querySelector('[data-ok]').textContent = draft.end ? `托管到${spaced(v)}` : `约${spaced(v)}`; };
  say(timePick(box.querySelector('.tp'), draft.end
    ? { days: 'near', value: Date.parse(until ?? defaultEnd(from)), min: start + 30 * MIN, max: start + DAY, onPick: say }
    : { days: 'weeks', value: Date.parse(from) || now + HOUR, min: now + 5 * MIN, max: now + 28 * DAY, onPick: say }));
}
export function openWhen(btn, end = false) {
  draft = { end };
  render();
  host.open('#whenPop', btn, 'left', 'up');
  showPicked($('#whenPop'));
}
export function initWhen(h) {
  host = h;
  $('#whenPop').addEventListener('click', e => {
    e.stopPropagation();
    const now = e.target.closest('[data-now]');
    if (!now && !e.target.closest('[data-ok]')) return;
    // 开始时间改了，原来定的结束时间可能已经不成立，回到默认
    host.set(now ? { at: null, until: null } : draft.end ? { until: draft.pick } : { at: draft.pick, until: null });
    host.close();
  });
}
