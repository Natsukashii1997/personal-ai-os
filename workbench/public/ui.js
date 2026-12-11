// 四页共用的小件：取元素、转义、请求、图标、执行方、时长、煤球怪、提示条
import { formatBeijingTime, getBeijingParts } from './time.js';

export const $ = s => document.querySelector(s);
export const all = s => [...document.querySelectorAll(s)];
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// 数字和量词、PR 和编号不分在两行；只动看得见的字，title 里的原文一个字符不变
export const glue = html => html.replace(/(^|>)([^<>]+)/g, (_, a, t) => a + t.replace(/PR #(?=\d)/g, 'PR\u00a0#').replace(/(\d) (?=[条步轮次件](?:$|[^一-鿿]))/g, '$1\u00a0').replace(/(第|另有|还剩) (?=\d)/g, '$1\u00a0'));
export const sleep = ms => new Promise(r => setTimeout(r, ms));
// 定时刷新时内容没变就不重画：重画会换掉正按着的按钮，那一下就点空了
export function put(el, html) {
  if (el.putHtml === html && el.putKid === el.firstElementChild) return;
  el.innerHTML = html;
  el.putHtml = html;
  el.putKid = el.firstElementChild;
}
export const c01 = x => (x < 0 ? 0 : x > 1 ? 1 : x);

// 每个人自己的小偏好（草稿、常用工作流）存在浏览器里，读不到就当没有
export const keep = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(`paios.${k}`)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(`paios.${k}`, JSON.stringify(v)); } catch { /* 存不了就不记 */ } },
};

// T3 没开时命令行报的是英文，换成要他做什么
const plain = m => (/No running T3 Code server/.test(m ?? '') ? 'T3 Code 没在运行，打开以后再试' : m);
export async function api(path, body, { method = body === undefined ? 'GET' : 'POST', raw = false } = {}) {
  let res;
  try {
    res = await fetch(path, { method, ...(body === undefined ? {} : { headers: { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' }, body: raw ? body : JSON.stringify(body) }) });
  } catch { throw new Error('工作台服务没有应答，稍等再试'); }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) throw Object.assign(new Error(plain(data?.error?.message) || `请求失败（${res.status}）`), { code: data?.error?.code });
  return data;
}

const RM = matchMedia('(prefers-reduced-motion: reduce)');
export const motion = { off: RM.matches };
RM.addEventListener('change', e => { motion.off = e.matches; });

export const ic = p => `<svg class="i" viewBox="0 0 16 16">${p}</svg>`;
export const I = {
  check: '<path d="M3.5 8.5 6.5 11.5 12.5 5"/>', arrow: '<path d="M3 8h10M9.5 4.5 13 8l-3.5 3.5"/>',
  warn: '<path d="M8 2.8 14 13H2z"/><path d="M8 6.8v2.6M8 11.2v.01"/>', ext: '<path d="M6.5 3.5H3.5v9h9v-3M9 3h4v4M13 3 7.5 8.5"/>',
  x: '<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>',
  git: '<circle cx="5" cy="3.6" r="1.6"/><circle cx="5" cy="12.4" r="1.6"/><circle cx="11.2" cy="5.6" r="1.6"/><path d="M5 5.2v5.6M11.2 7.2c0 2.6-2.4 3.2-5.4 3.9"/>',
  list: '<path d="M6.5 4.5H13M6.5 8H13M6.5 11.5H13M3.2 4.5h.01M3.2 8h.01M3.2 11.5h.01"/>', doc: '<path d="M4 2.5h5l3 3v8H4z"/><path d="M9 2.5v3h3"/>',
  play: '<path d="M5 3.5 12.5 8 5 12.5z" fill="currentColor" stroke="none"/>',
  pause: '<rect x="4.5" y="3.5" width="2.4" height="9" rx=".8" fill="currentColor" stroke="none"/><rect x="9.1" y="3.5" width="2.4" height="9" rx=".8" fill="currentColor" stroke="none"/>',
  replay: '<path d="M3.5 8a4.5 4.5 0 1 0 1.3-3.2L3.2 6.2"/><path d="M3.2 3.2v3h3"/>',
  next: '<path d="M3.5 8h9M9 4.5 12.5 8 9 11.5"/>',
};

export const AG = {
  claude: { n: 'Claude', ic: '/icons/claude.svg', c: '#d97757' }, codex: { n: 'Codex', ic: '/icons/codex.png', c: '#6b5cf5' }, gpt: { n: 'GPT', ic: '/icons/gpt.svg', c: '#3c3c44' },
  antigravity: { n: 'Antigravity', ic: '/icons/antigravity.png', c: '#3b9ae8' }, sys: { n: '工作台', c: '#8e8e98' }, you: { n: '等你', c: '#b26a00' },
};
export const ex = (a, z = 24) => (!AG[a]?.ic ? `<span class="ex sys" style="--z:${z}px" title="工作台">${ic(I.git)}</span>`
  : `<span class="ex" style="--z:${z}px" title="${AG[a].n}"><img src="${AG[a].ic}" alt="${AG[a].n}"></span>`);

// 时间一律北京时间；时长用完整时间戳算，跨天也对
export const hm = t => formatBeijingTime(t);
export const minsOf = (a, b) => Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 60_000));
export const dur = m => (m < 1 ? '不到 1 分钟' : m >= 60 ? `${Math.floor(m / 60)} 小时 ${m % 60} 分` : `${m} 分钟`);
const dayOf = t => { const p = getBeijingParts(t); return `${p.year}-${p.month}-${p.day}`; };
export const dateTag = t => { const p = getBeijingParts(t); return p ? `${Number(p.month)}/${Number(p.day)}` : ''; };
export function when(t, now = new Date()) {
  const h = Number(getBeijingParts(t).hour), gap = Math.round((Date.parse(dayOf(t)) - Date.parse(dayOf(now))) / 86_400_000);
  const day = gap === 0 ? (h >= 18 ? '今晚' : '今天') : gap === 1 ? (h < 12 ? '明早' : '明天') : gap === -1 ? '昨天' : dateTag(t);
  return `${day} ${hm(t)}`;
}
// 侧栏悬停提示里的时间：今天的写「今天 08:08」，其余写月日
export const fmt = t => `${dayOf(t) === dayOf(new Date()) ? '今天' : dateTag(t)} ${hm(t)}`;
export const ago = t => { const m = Math.max(1, minsOf(t, new Date())); return m < 60 ? `${m} 分钟` : m < 1440 ? `${Math.round(m / 60)} 小时` : `${Math.round(m / 1440)} 天`; };

// 项目的彩色文件夹：同一个项目颜色不变
const COLORS = { indigo: ['#8a86da', '#c4c2ef'], sky: ['#63bde0', '#b6e3f3'], orange: ['#e8845a', '#f4b597'], yellow: ['#e2b532', '#f4d77e'], violet: ['#9a7bf2', '#cdbbf8'], green: ['#86c662', '#ccecb2'], brown: ['#a77a5a', '#d6b195'], teal: ['#7fbcaf', '#c2e4dc'], blue: ['#6c9ad9', '#bad1ef'], pink: ['#df5aae', '#efb6dc'] };
const FIXED = { 'personal-ai-os': 'indigo', 'personal-ai-workbench': 'sky', postpane: 'orange', 'work-desk': 'yellow', 'digital-twin': 'violet', 'trainee-hub': 'green', carvomoto: 'brown', 'agent-kit': 'teal', 'agent-autoloop': 'blue', 'my-skills': 'pink' };
// 项目的排列顺序也照定稿；名册里新加的排在后面
export const byPlace = (a, b) => { const at = p => { const i = Object.keys(FIXED).indexOf(p.id); return i < 0 ? 99 : i; }; return at(a) - at(b); };
export const folder = (id, w = 17) => {
  const names = Object.keys(COLORS), [d, l] = COLORS[FIXED[id] ?? names[[...String(id)].reduce((n, c) => n + c.charCodeAt(0), 0) % names.length]];
  return `<svg class="fd" width="${w}" height="${Math.round(w * 0.82)}" viewBox="0 0 24 20" aria-hidden="true"><path d="M1.5 4.2A2.7 2.7 0 0 1 4.2 1.5h4.4c.7 0 1.3.3 1.8.8l1.2 1.3h8.2a2.7 2.7 0 0 1 2.7 2.7V8H1.5z" fill="${d}"/><rect x="1.5" y="5.6" width="21" height="12.9" rx="2.7" fill="${l}"/><path d="M4.2 6.2h15.6" stroke="#fff" stroke-opacity=".55" stroke-width=".8" stroke-linecap="round"/></svg>`;
};
// 项目只写英文名
export const en = n => String(n ?? '').replace(/\s*[一-鿿].*$/, '') || String(n ?? '');

let toastT;
export function toast(m, ms = 2400) {
  const t = $('#toast');
  t.textContent = m;
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('show'), ms);
}

// 煤球怪：只从这里改状态，直接设状态会取消还没执行的延时状态
const bot = document.createElement('pixel-meiqiu');
Object.entries({ id: 'bot', size: '104', interactive: '', 'track-mouse': '', 'aria-label': '煤球怪' }).forEach(([k, v]) => bot.setAttribute(k, v));
let ipT = 0;
export const ip = (m, ...a) => { if (m === 'setState') clearTimeout(ipT); if (typeof bot[m] === 'function') bot[m](...a); };
export const ipAfter = (s, ms) => { clearTimeout(ipT); ipT = setTimeout(() => ip('setState', s), ms); };
// 跟着当前这一步换地方：首页输入框、设置页面板、报告框的右上沿
export function seatBot(step) {
  const to = $(step === 2 ? '#s2Panel' : step === 4 ? '#rpCat' : '#composer');
  if (bot.parentNode !== to) to.prepend(bot);
}
