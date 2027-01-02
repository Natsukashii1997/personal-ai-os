// 「只交报告」（#196）的一次运行整理成过程页、报告页能画的数据，字段和 works.mjs 给另外两条流程的一样。
// 没有 PR、没有合并，做成只有一个标准：交回了报告。核对没过、没核对成都照实写，不当成通过。
import { brief, calls, cells, failText, isRunning, nameOf, nowOf, reasonText, swaps } from './works.mjs';
import { dot, fileLinks, issuesSay, stopSay } from './say.mjs';

export const REPORT_NODES = ['写报告', '核对', '交回'];
const list = x => (Array.isArray(x) ? x : []);
const ms = t => Date.parse(t);
const kindOf = s => (s.kind !== 'agent' ? null : /^impl/.test(s.name) ? 'impl' : /^review-/.test(s.name) ? 'review' : /^fix-/.test(s.name) ? 'fix' : null);
const roundOf = s => Number(s.name.match(/^review-(\d+)/)?.[1] ?? 0) + 1;
// 走到第几步：页面进度和侧栏共用
export const reportAt = steps => [steps.some(s => ['review', 'fix'].includes(kindOf(s))) ? 2 : 1, REPORT_NODES.length];

function eventsOf({ run, steps }, nm) {
  const agents = steps.filter(kindOf), ev = [], spans = [], result = run.result;
  const put = e => ev.push({ run: run.runId, ...e });
  let writer = null, issues = [];
  agents.forEach((s, i) => {
    const k = kindOf(s), a = s.who ?? 'sys', me = calls(a, nm(s)), stage = k === 'impl' ? 0 : 1;
    const same = x => kindOf(x) === k && (k !== 'review' || roundOf(x) === roundOf(s));
    const first = !agents.slice(0, i).some(same), next = agents.slice(i + 1).find(same);
    const base = { s: stage, node: REPORT_NODES[stage], a, nm: nm(s), th: s.threadId };
    if (first && k === 'impl') put({ ...base, t: s.startedAt, k: 'ev', ti: '开始写报告', r: '' });
    if (first && k === 'review') put({ ...base, t: s.startedAt, k: 'ho', a: writer?.a ?? 'sys', nm: writer?.nm, to: a, toNm: nm(s), ti: `交给 ${me} 核对`, gv: ['报告', `第 ${roundOf(s)} 轮`] });
    if (first && k === 'fix') { const by = ev.findLast(e => e.verdict); put({ ...base, t: s.startedAt, k: 'ho', a: by?.a ?? 'sys', nm: by?.nm, to: a, toNm: nm(s), ti: `退回给 ${me} 改`, gv: [`${issues.length} 条问题`] }); }
    spans.push({ a, nm: nm(s), from: s.startedAt, to: s.endedAt });
    if (k !== 'review') writer = { a, nm: nm(s) };
    if (!s.endedAt) return;
    const t = s.endedAt, d = ms(t) - ms(s.startedAt), v = s.result ?? {};
    if (s.status !== 'completed') put({ ...base, t, d, k: 'err', to: next?.who ?? null, ti: `${me} 没做完`, r: failText(s.detail), nx: next?.who ? `换 ${calls(next.who, nm(next))} 接着做` : '' });
    else if (k === 'review' && v.verdict === 'pass') { issues = []; put({ ...base, t, d, k: 'ms', verdict: 'pass', round: roundOf(s), ti: '核对通过', r: `第 ${roundOf(s)} 轮，出处都对得上`, full: v.summary }); }
    else if (k === 'review') { issues = list(v.issues).length ? v.issues : [v.summary].filter(Boolean); put({ ...base, t, d, k: 'ev', warn: 1, verdict: 'fix', round: roundOf(s), n: issues.length, ti: `核对出 ${issues.length} 条问题`, r: issuesSay(issues), full: issues.join('\n') }); }
    else put({ ...base, t, d, k: 'ev', ok: 1, ti: k === 'impl' ? '报告写完' : '第二稿写完', r: brief(v.summary), full: v.summary });
  });
  if (!isRunning(run) && result?.text && result.verdict !== 'pass') put({ s: 1, node: '核对', t: run.endedAt, a: 'sys', k: 'err', to: null, ti: result.verdict === 'fix' ? '核对没过，照样交回' : '没核对成，照样交回', r: brief(reasonText(result.why)) || `${list(result.issues).length} 条没改好`, full: [reasonText(result.why), ...list(result.issues)].filter(Boolean).join('\n'), nx: '' });
  return { ev: ev.sort((a, b) => ms(a.t) - ms(b.t)), spans };
}

// 交回的每段文字都先把本机文件链接收短，页面、复制全文用的是同一份
const short = x => (typeof x === 'string' ? fileLinks(x) : Array.isArray(x) ? x.map(short) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, short(v)])) : x);

// sum 是 works.mjs 的 summarizeWork
export function buildReportWork(raw, sum, nm) {
  const tree = { ...raw, run: { ...raw.run, result: short(raw.run.result) }, steps: raw.steps.map(s => ({ ...s, result: short(s.result) })) };
  const { run } = tree, ended = !isRunning(run), result = run.result ?? {}, done = sum.outcome === 'done';
  const { ev: own, spans: open } = eventsOf(tree, nm), now = ended ? null : nowOf(tree, nm, { impl: '在写报告', review: '在核对', fix: '在改第二稿' });
  const ev = [{ t: run.startedAt, s: 0, a: 'sys', k: 'start', ti: '工程开始', r: `${sum.wfName} v${run.version} · 共 3 步`, run: run.runId }, ...own], at = Math.max(0, ...own.map(e => e.s));
  const why = done ? null : stopSay(reasonText(run.detail));
  if (ended) {
    if (done) ev.push({ t: run.endedAt, s: 2, node: '交回', a: 'sys', k: 'ms', ti: '报告交回', r: '全文在报告页' });
    else ev.push({ t: run.endedAt, s: at, a: 'sys', k: 'err', to: null, ti: sum.mine ? '你停掉了' : '没有写成', r: why.say, full: reasonText(run.detail), nx: '' });
    ev.push({ t: run.endedAt, s: done ? 2 : at, a: 'sys', ...(done ? { k: 'end' } : { k: 'ms', last: 1 }), ti: '收工', r: '报告已生成' });
  }
  ev.forEach((e, i) => { e.id = i; });
  const steps = REPORT_NODES.map((n, i) => {
    const mine = ev.filter(e => e.s === i && e.k !== 'start' && e.ti !== '收工');
    return { n, state: mine.length || i === at ? (!ended && i === at ? 'run' : ended && !done && i === at ? 'stop' : 'done') : 'pend', from: mine[0]?.t ?? null, to: mine.at(-1)?.t ?? null };
  });
  const spans = open.map(s => ({ ...s, to: s.to ?? run.endedAt ?? new Date().toISOString() }));
  const work = {
    ...sum, version: run.version, task: run.input?.task ?? '', implementer: run.input?.implementer ?? null, merge: true, gaps: [],
    steps, events: ev, now, art: { prs: [], diff: null, checks: null, tests: null, review: null },
  };
  return { ...work, report: ended ? reportOf({ run, work, own, spans, result, done, why, at }) : null };
}

// 没核对成时，上一轮指出的问题改没改好没人看过，不写成「没改好」
function docOf(result, checked, open) {
  const why = brief(reasonText(result.why), 120), none = result.verdict === 'none';
  const say = [!why || why.includes(checked) ? why || checked : `${checked}：${why}`, open.length ? none ? `上一轮指出 ${open.length} 条，改没改好没核对` : `还有 ${open.length} 条没改好` : ''].filter(Boolean).join('，');
  return { text: result.text, checked, open, why, label: none ? '上一轮指出的，改没改好没核对' : '核对指出、还没改好的', say: dot(say) };
}

function reportOf({ run, work, own, spans, result, done, why, at }) {
  const rounds = own.filter(e => e.verdict), caught = rounds.filter(e => e.verdict === 'fix').reduce((n, e) => n + e.n, 0), left = list(result.issues);
  const card = done ? result.report : null, checked = result.verdict === 'pass' ? '核对通过' : result.verdict === 'fix' ? '核对没过' : '没核对成';
  const lead = !done ? dot(why.say) : card?.lead || dot(result.summary || '报告交回了');
  const fig = list(card?.figs).slice(0, 2).map(f => [f.value, f.unit ?? '', f.label, f.note ?? '', cells(1)]);
  // 剩下的单独数，不和前一轮的相减：同一条两轮都没过，不能算成改好了一条
  if (left.length) fig.push([left.length, '条', result.verdict === 'none' ? '改没改好没核对' : '还没改好的问题', rounds.length ? `第 1 轮指出 ${rounds[0].n ?? 0} 条` : '', cells(0, left.length)]);
  else if (caught) fig.push([caught, '条', '核对出来的问题', '都改好了', cells(caught)]);
  else if (rounds.length) fig.push([rounds.length, '轮', '核对一次通过', `${nameOf(rounds[0])} 没有挑出问题`, cells(rounds.length)]);
  const walked = done ? 3 : at;
  if (fig.length < 3) fig.push([walked, '/ 3', '走完的步骤', done ? '一步没落' : `停在${REPORT_NODES[at]}`, cells(walked, done ? 0 : 1, done ? 0 : 2 - at)]);
  const note = {}, quota = {};
  for (const a of ['claude', 'codex', 'antigravity']) {
    const bad = own.find(e => e.k === 'err' && e.a === a);
    if (bad) note[a] = bad.nx ? `${bad.r}，${bad.nx.replace(/^换 /, '')}` : bad.r;
    if (own.some(e => e.k === 'err' && e.a === a && e.r === '额度用完')) quota[a] = '额度用完';
  }
  return {
    wf: work.wfName, host: work.mode === 'host', t0: run.startedAt, t1: run.endedAt,
    st: done ? `报告交回，${checked}` : work.mine ? '你停掉了' : work.outcome === 'fail' ? '出错' : work.outcome === 'owner' ? '等你定' : '没写成',
    c: done ? (result.verdict === 'pass' ? 'ok' : 'warn') : 'warn', ok: done,
    h: card?.headline?.length === 3 ? card.headline : done ? ['报告写好了，', '', checked] : ['报告没有写成，', '', work.mine ? '你停掉了' : `停在${REPORT_NODES[at]}`],
    lead, full: done ? result.summary || lead : reasonText(run.detail), fig: fig.slice(0, 3), gain: [], out: [], live: '', liveAt: null,
    // 报告全文，和没改好的问题
    doc: done ? docOf(result, checked, left) : null,
    n: walked, steps: work.steps.filter(s => s.from).map(s => [s.n, s.from]), miss: done ? [] : REPORT_NODES.slice(at), gaps: [], walked: '',
    spans, note, quota, pending: [], handled: swaps(own.filter(e => e.k === 'err' && e.nx)),
    aside: done ? [] : [{ id: 'self', q: work.mine ? '这件活停掉了' : '这份报告没有写成', r: why.say, full: reasonText(run.detail), url: null }],
    adjustments: [], check: [], src: '', cmd: '',
  };
}
