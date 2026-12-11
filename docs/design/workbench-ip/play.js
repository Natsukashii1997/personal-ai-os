/** 试玩页的桥：外壳点播一个动作，就在定稿页里真的做一遍（真打字、真发送、真走到报告）；拨状态改的是定稿页的示例数 */
(() => {
  const D = window.__duty, $ = q => document.querySelector(q), post = m => parent.postMessage({ mq: 1, ...m }, '*'), nap = ms => new Promise(r => setTimeout(r, ms));
  const TEXT = '把待处理的三个入口合成一个，回一处三处都消失';
  // 输入框宽度的三档，只在试玩页里比
  const css = document.head.appendChild(document.createElement('style'));
  let box = 1113, job = 0, sayT = 0, last = '', where = '';
  const rest = () => post({ t: 'say', what: D.mascot.line(), why: '它身上拿着的就是这些' });
  D.say = (what, why) => { post({ t: 'say', what: what ?? D.mascot.line(), why }); clearTimeout(sayT); sayT = setTimeout(rest, 4200); };
  D.frame = (h, page) => {
    const n = +$('#waitCount').textContent || 0, s = JSON.stringify([page, D.DUTY, n, box]);
    if (s !== last) { last = s; post({ t: 'state', page, S: { ...D.DUTY, wait: n, box } }); }
    if (!h) return;
    const r = h.getBoundingClientRect(), k = [page, Math.round(r.left / 8), Math.round(r.top / 8)].join();
    if (k !== where) { where = k; post({ t: 'rect', x: r.left, y: r.top }); }
  };
  const go = (p, o) => D.jumpToStep({ home: '1', settings: '2', process: '3', report: '4' }[p], p === 'process' ? { live: true } : o ?? {});
  const at = async (p, ms = 1300) => { if (D.page() !== p) { go(p); await nap(ms); } };
  const input = v => { D.ta.value = v; D.ta.setSelectionRange(v.length, v.length); D.ta.dispatchEvent(new Event('input')); };
  const type = async (j, s) => { D.ta.focus(); input(''); await nap(400); for (let i = 1; i <= s.length && j === job; i += 1) { input(s.slice(0, i)); await nap(110); } };
  // 没事的样子：首页、没活、没人等
  const off = async () => { await at('home', 1700); Object.assign(D.DUTY, { run: 0, host: false, low: '', online: true, fresh: '' }); if (D.WAIT.length) { D.WAIT.length = 0; D.renderWait(); await nap(1300); } };
  const DO = {
    event: async () => { await at('process', 1900); clearTimeout(D.RUN.timer); D.RUN.paused = false; if (!D.step()) go('process'); },
    done: async () => go('report'), fail: async () => go('report', { end: 'fail' }),
    decided: async j => { await at('report', 4200); if (j === job) $('#s4 [data-pend-act][data-choice=yes]')?.click(); },
    type: async j => { await at('home'); await type(j, TEXT); }, pause: async j => { await at('home'); await type(j, TEXT.slice(0, 9)); },
    paste: async () => { await at('home'); D.ta.focus(); input(''); await nap(300); input(`${TEXT}。`.repeat(5)); },
    empty: async () => { await at('home'); input(''); await nap(100); D.submit(false); },
    submit: async j => { await at('home'); D.fill(TEXT, 'personal-ai-os'); await nap(500); if (j === job) D.submit(false); },
    poke: async () => D.mascot.poke(), poke4: async () => { for (let i = 0; i < 4; i += 1) { D.mascot.poke(); await nap(320); } },
    pet: async () => { D.mascot.stroke(true); D.say('眯眼蹭手', '鼠标在它头上来回摸'); await nap(2400); D.mascot.stroke(false); },
    pull: async () => { D.say('被你拎着拉长', '按住往上拖，松手弹回'); for (let i = 1; i <= 12; i += 1) { D.mascot.hold({ sy: 1 + 0.5 * Math.sin(i / 12 * Math.PI / 2), lean: -i * 0.5 }); await nap(70); } await nap(350); D.mascot.hold(null); },
    idle: async () => D.mascot.event('sleep'),
    tour: async () => { await off(); D.mascot.tour(); },
    day: async (j, k) => { await off(); D.mascot.daily(k); },
    rare: async (j, k) => { await off(); D.mascot.special(k); },
    nest: async () => { await at('settings', 1900); D.selectWorkflow('dev'); await nap(900); D.selectWorkflow('task'); },
    nestback: async () => { await at('settings', 1900); D.selectWorkflow('dev'); },
    nestrun: async () => go('process'),
    nestnight: async () => { await at('home', 1700); D.DUTY.host = true; },
    scatter: async () => { if (!D.mascot.kids) { await DO.nestrun(); await nap(2600); } D.mascot.scatter(); D.say('小的吓跑了', '鼠标从它们头上快速划过'); },
  };
  const WAITS = [['合并前看一眼审查结果？', '工作台首页设计', '合并', '2026-12-06T17:13:00+08:00'], ['失效的待处理要不要清掉？', '核对脚本认指派班', '清掉', '2026-12-06T16:40:00+08:00'], ['开机自启改完要不要重启一次？', '开机自启修复', '要', '2026-12-06T15:20:00+08:00']];
  addEventListener('message', e => {
    const m = e.data;
    if (!m?.mq || e.source !== parent) return;
    if (m.t === 'page') { job += 1; go(m.p); }
    if (m.t === 'knob') { if (m.k === 'wait') { D.WAIT.length = 0; D.WAIT.push(...WAITS.slice(0, m.v)); D.renderWait(); } else if (m.k === 'box') { box = m.v; css.textContent = `.hero .col{width:min(calc(${box}*var(--u)),calc(100% - 72px))!important}`; dispatchEvent(new Event('resize')); last = ''; } else D.DUTY[m.k] = m.v; }
    if (m.t === 'do') { job += 1; const [k, sub] = m.k.split(':'); DO[k]?.(job, sub); }
  });
  rest();
})();
