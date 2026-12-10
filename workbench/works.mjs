// 把一次运行（连同它派出的子运行）整理成过程页、报告页直接能画的数据。全是纯函数：输入是 t3-db.mjs 读出来的树
// 和 github.mjs 查到的 PR，输出不含任何推测——拿不到的字段就没有，由页面决定不显示。
// 时间一律是完整的 ISO 时间戳，跨天也算得对；显示成北京时间由页面统一处理。
import crypto from 'node:crypto';
import { applyPlanQuestions, applyProgress, nextStep, parsePrUrl, stepResult, validateSteps } from '../scripts/paios-lib.mjs';
import { WORKFLOW_BY_ID } from './public/workflows.js';

const KIND = { 'paios-dev': 'dev', 'paios-task': 'task' };
export const WHO_NAME = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity', sys: '工作台', you: '你' };
const DEV_NODES = ['实现', '审查', '合并', '主干检查'];
const TERMINAL = new Set(['completed', 'stopped', 'cancelled', 'failed', 'skipped']);

const ms = t => Date.parse(t);
export const shortId = text => crypto.createHash('sha1').update(String(text)).digest('hex').slice(0, 10);
// PR 地址是执行方自己填的字符串：只认 GitHub 的 PR 链接并重新拼一遍，别的（javascript: 之类）一律当没有，页面就不会生成链接
const prUrlOf = url => { const m = String(url ?? '').trim().match(/^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?!\w)/); return m ? `https://github.com/${m[1]}/${m[2]}/pull/${m[3]}` : ''; };
const prNum = url => parsePrUrl(url)?.num ?? '';
const list = x => (Array.isArray(x) ? x : []);
export const isRunning = run => !run.endedAt && !TERMINAL.has(run.status);

// 执行方失败的原话是英文，翻成人话；认不出的原样给
export function failText(detail) {
  const t = String(detail || '');
  const late = t.match(/not done after (\d+)\s*([hm])/);
  if (late) return `${late[1]} ${late[2] === 'h' ? '小时' : '分钟'}没做完，停下了`;
  if (/cut short/.test(t)) return '做到一半中断了';
  if (/could not be started/.test(t)) return '没能启动';
  if (/limit|quota|额度/i.test(t)) return '额度用完';
  if (/cancel/i.test(t)) return '被停下';
  return t || '没有写原因';
}
// T3 的 completed 只表示这一轮跑完，不等于做完，更不等于合并了。合没合并只认明确的记录，依次是：
// 合并后的回读；运行交回的结果里写着「已合并」；没有回读的旧版本停在合并以后的，看合并命令自己报的成功。都没有就是没有
const saysMerged = t => /^已(被)?合并/.test(String(t ?? ''));
// 合进去的不是审查通过的那一版：PR 确实合了，但工作流不认、停下等常浩（停止原因是 scripts/paios-lib.mjs 的 mergedCheck 写的）
const strayOf = run => /PR 已被合并，但(合并时的版本|没有任何版本通过审查)/.test(run.detail ?? '');
const STRAY = '合进去的不是审过的版本';
function mergeOf(run, steps) {
  if (strayOf(run)) return null;
  // 回读要 ok 才算：PR 的仓库、目标或来源分支对不上时 ok 是 false，state 照样可能写着 MERGED
  const read = steps.findLast(s => s.name === 'merged-verify-final' && s.endedAt);
  if (read) return read.result?.ok === true && read.result.state === 'MERGED' ? read : null;
  if (run.status === 'completed') return saysMerged(run.result?.merged) ? steps.findLast(s => /^merge/.test(s.name) && s.endedAt) ?? { startedAt: run.endedAt, endedAt: run.endedAt } : null;
  return steps.findLast(s => /^merge(-executor)?$/.test(s.name) && s.endedAt && s.result?.code === 0 && s.result.merged !== false) ?? null;
}
// 停止原因：去掉「放一边：/等常浩：」的记号和整串链接，留给人看的那句
export function reasonText(reason) {
  return String(reason || '').replace(/^(放一边|等常浩)：/, '')
    .replace(/（?(the agent's turn[^（）]*)）?/g, (_, x) => `：${failText(x)}`)
    .replace(/[，（(]?\s*PR 保留\s*https:\/\/\S+?\/pull\/(\d+)/g, '，PR #$1 还留着')
    .replace(/https:\/\/github\.com\/[^\s/]+\/[^\s/]+\/pull\/(\d+)/g, '#$1').replace(/PR #?#/g, 'PR #').trim();
}
// 一句话：到第一个句末为止，太长就截
export function brief(text, max = 80) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  const end = t.search(/[。；！？]/);
  const s = end > 0 && end <= max ? t.slice(0, end) : t;
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
const clip = (text, max) => { const t = String(text || '').replace(/\s+/g, ' ').trim(); return t.length > max ? `${t.slice(0, max - 1)}…` : t; };
const issueText = list => list.slice(0, 2).map(x => brief(String(x).replace(/^P\d[：:]\s*/, ''), 60)).join('；') + (list.length > 2 ? `；还有 ${list.length - 2} 条` : '');

function taskTitle(task) {
  const line = String(task || '').split('\n').map(x => x.replace(/^#+\s*/, '').trim()).find(Boolean) || '没有写任务说明';
  // 夜班从待办里取的活，说明开头是固定套话，只留待办的标题
  const issue = line.match(/^完成(?:本仓库的?)? ?GitHub issue (\S*?#\d+)?(?:「([^」]+)」)?/);
  return brief(issue ? issue[2] || `待办 ${issue[1]}` : line, 40);
}

// ───── 一次「实现 → 审查 → 合并 → 主干检查」 ─────

function phaseOf(name) {
  if (/^impl/.test(name)) return { p: 'impl' };
  const m = name.match(/^(review|fix)-(\d+)/);
  return m ? { p: m[1], round: Number(m[2]) + 1 } : null;
}

// stageOf(节点名) 给出事件属于页面上的第几步；单独跑时四个节点各是一步，分步推进里整个子运行是一步
function devEvents({ run, steps, refs }, stageOf) {
  const ev = [];
  const spans = [];
  const agents = steps.filter(s => s.kind === 'agent' && phaseOf(s.name));
  const url = [run.result?.prUrl, refs.at(-1)?.url, ...agents.map(s => s.result?.prUrl).reverse()].map(prUrlOf).find(Boolean) ?? '';
  const pr = prNum(url) ? `PR #${prNum(url)}` : 'PR';
  const ref = refs.find(r => r.url?.toLowerCase() === url.toLowerCase());
  // 动过这个 PR 的执行方：接着它做的时候，这几家不能当审查方。有一处说不清是谁，就整个当不知道（null），不当成没人动过
  const hands = [...list(run.input?.resume?.touched), ...agents.filter(s => phaseOf(s.name).p !== 'review').map(s => s.who)];
  const by = hands.length && hands.every(Boolean) ? [...new Set(hands)] : null;
  let opened = false, editor = null, issues = [], question = null;
  const put = e => ev.push({ ...e, s: stageOf(e.node), run: run.runId });
  const openPr = t => {
    if (!url || opened) return;
    opened = true;
    put({ node: '实现', t, a: 'sys', k: 'ms', ti: `开了 ${pr}`, r: ref?.title || '', url });
  };

  for (const s of steps) {
    const ph = s.kind === 'agent' ? phaseOf(s.name) : null;
    if (ph) {
      const a = s.who ?? editor ?? 'sys';
      const node = ph.p === 'impl' ? '实现' : '审查';
      const base = { node, a, th: s.threadId };
      const next = agents.slice(agents.indexOf(s) + 1).find(x => phaseOf(x.name).p === ph.p && phaseOf(x.name).round === ph.round);
      const retry = agents.slice(0, agents.indexOf(s)).some(x => phaseOf(x.name).p === ph.p && phaseOf(x.name).round === ph.round);
      if (ph.p === 'impl' && !retry) put({ ...base, t: s.startedAt, k: 'ev', ti: '开始实现', r: '' });
      if (ph.p === 'review' && !retry) put({ ...base, t: s.startedAt, k: 'ho', a: editor ?? 'sys', to: a, ti: `交给 ${WHO_NAME[a]} 审查`, gv: [pr, `第 ${ph.round} 轮`] });
      if (ph.p === 'fix' && !retry) put({ ...base, t: s.startedAt, k: 'ho', a: ev.findLast(e => e.verdict)?.a ?? 'sys', to: a, ti: `退回给 ${WHO_NAME[a]} 修`, gv: [`${issues.length} 条问题`] });
      spans.push({ a, from: s.startedAt, to: s.endedAt });
      if (ph.p !== 'review') editor = a;
      if (!s.endedAt) continue;
      const t = s.endedAt, d = ms(s.endedAt) - ms(s.startedAt), v = s.result ?? {};
      if (s.status !== 'completed') {
        put({ ...base, t, d, k: 'err', to: next?.who ?? null, ti: `${WHO_NAME[a]} 没做完`, r: failText(s.detail), nx: next ? `换 ${WHO_NAME[next.who]} 接着做` : '' });
      } else if (ph.p === 'impl') {
        question = String(v.question || '').trim() ? v : null;
        put({ ...base, t, d, k: 'ev', ok: 1, ti: question ? '先做到要你定的地方' : '实现做完', r: brief(v.summary), full: v.summary });
        openPr(t);
      } else if (ph.p === 'fix') {
        put({ ...base, t, d, k: 'ev', ok: 1, ti: `${issues.length} 条都修完`, r: brief(v.summary), full: v.summary });
      } else if (v.verdict === 'pass') {
        issues = [];
        put({ ...base, t, d, k: 'ms', verdict: 'pass', round: ph.round, ti: '审查通过', r: `第 ${ph.round} 轮，没有新问题`, full: v.summary });
      } else {
        issues = list(v.issues);
        put({ ...base, t, d, k: 'ev', warn: 1, verdict: 'fix', round: ph.round, n: issues.length, ti: `审查退回 ${issues.length} 条`, r: issueText(issues), full: issues.join('\n') });
      }
    } else if (s.kind === 'ask') {
      askEvents(s, { node: '实现', q: question?.question, rec: question?.recommendation }, put, spans);
    } else if (s.kind === 'wait' && /^checks/.test(s.name) && s.endedAt) {
      const ok = s.result?.checks === 'passing';
      put({ node: '合并', t: s.endedAt, a: 'sys', k: ok ? 'ev' : 'err', ok: ok ? 1 : 0, ti: ok ? `${pr} 的检查通过` : `${pr} 的检查没过`, r: '', url });
    }
  }

  const done = mergeOf(run, steps);
  const merged = Boolean(done), stray = strayOf(run);
  if (stray) put({ node: '合并', t: run.endedAt, a: 'sys', k: 'err', to: null, ti: STRAY, r: reasonText(run.detail), url, nx: '' });
  if (merged) {
    const at = steps.filter(s => /^merge/.test(s.name) && s.endedAt && s.startedAt <= done.startedAt).at(-1)?.endedAt ?? done.endedAt;
    put({ node: '合并', t: at, a: 'sys', k: 'ms', ti: '已合并', r: `${pr} 合进 main`, url });
    const checks = steps.filter(s => /^main-check/.test(s.name) && s.endedAt);
    const state = s => (typeof s?.result === 'string' ? s.result : s?.result?.state);
    if (checks.length) {
      const last = checks.at(-1), ok = ['passing', 'green'].includes(state(last)), bad = ['failing', 'red'].includes(state(last));
      put({ node: '主干检查', t: last.endedAt, d: ms(last.endedAt) - ms(at), a: 'sys', k: ok ? 'ms' : 'err', ok: ok ? 1 : 0,
        ti: ok ? '主干检查通过' : bad ? '主干检查变红' : '主干检查还没结果', r: ok ? '' : bad ? reasonText(run.detail) : '' });
    }
  }
  ev.sort((a, b) => ms(a.t) - ms(b.t));
  const seen = DEV_NODES.map(n => ({ n, t: ev.find(e => e.node === n)?.t ?? null }));
  const far = seen.findLastIndex(x => x.t);
  return {
    ev, spans, merged, stray, url, editor, by,
    nodes: seen.filter(x => x.t),
    // 跳过：后面的走了、它没走（顺序不对的也会落在这里）；miss：还没走到的
    gaps: seen.filter((x, i) => !x.t && i < far).map(x => x.n),
    // 到了「合并」这一步但没合进去的（比如检查没过），合并也算没走完
    miss: seen.slice(merged || stray ? far + 1 : Math.min(far + 1, 2)).map(x => x.n),
  };
}

function askEvents(s, { node, q, rec }, put, spans) {
  const v = s.result;
  const split = /^ask-plan-ok/.test(s.name);
  const e = { node, t: s.startedAt, a: 'you', k: 'cp', wait: s.name, ti: split ? '拆解后确认' : '等你确认', q: q || '要你定一件事', rec: rec || '', by: 'ask' };
  spans.push({ a: 'you', from: s.startedAt, to: s.endedAt });
  if (!s.endedAt) return put({ ...e, st: 'wait' });
  if (!v?.choice) return put({ ...e, k: 'err', a: 'sys', to: null, ti: '没等到你的答复', r: e.q, nx: '' });
  return put({ ...e, st: 'done', ti: split ? e.ti : e.q, ans: v.reason ? `${v.choice}：${v.reason}` : v.choice, at: s.endedAt });
}

// ───── 分步推进 ─────

// 各步当前状态：做完的运行以返回值为准；在跑的照工作流同一套规则（scripts/paios-lib.mjs）从头推一遍
export function taskSteps(run, steps, children) {
  if (run.result?.steps) return list(run.result.steps);
  const plan = steps.findLast(s => /^plan/.test(s.name) && s.kind === 'agent' && s.status === 'completed' && s.result?.steps);
  if (!plan) return [];
  const v = validateSteps(plan.result.steps, { startN: 1, existing: 0 });
  const raw = (v.ok ? v.steps : list(plan.result.steps).map((s, i) => ({ dependsOn: [], refs: [], ...s, n: i + 1 })))
    .map(s => ({ ...s, status: 'pending', prUrl: '', merged: '', reason: '' }));
  let cur = applyPlanQuestions(raw, list(plan.result.questions)).steps ?? raw;
  let adjusts = 0, last = 0;
  for (const s of steps) {
    const n = Number(s.name.match(/^step-(\d+)$/)?.[1] ?? 0);
    if (n && s.endedAt && s.result) {
      const kid = children.find(c => stepNo(c.run) === n);
      cur = nextStep(stepResult(cur, n, s.result, kid?.refs.at(-1)?.url ?? '', [])).steps;
      last = n;
    } else if (/^prog-\d+-\d+$/.test(s.name) && s.status === 'completed' && s.result) {
      const ap = applyProgress(cur, s.result, adjusts, last);
      cur = ap.steps;
      adjusts = ap.adjusts;
    }
  }
  return cur.filter(s => s.status !== 'replaced');
}
const stepNo = run => Number(String(run.input?.id ?? run.key ?? '').match(/-s(\d+)\/?$/)?.[1] ?? 0);

function taskEvents({ run, steps, children }) {
  const ev = [], spans = [], decisions = [], subs = {};
  const plan = taskSteps(run, steps, children);
  const autoPass = run.version >= 3 && run.input?.autoloop !== false;
  const stage = n => plan.findIndex(s => s.n === n) + 1;
  const put = e => ev.push({ ...e, run: run.runId });
  let lastStage = 0, asked = [], titles = [];
  for (const s of steps) {
    const n = Number(s.name.match(/^step-(\d+)$/)?.[1] ?? 0);
    if (n) { lastStage = stage(n) || lastStage; continue; }
    if (/^ask-plan-ok/.test(s.name)) {
      askEvents(s, { node: '拆解', q: '按这个拆法往下做吗？', rec: '按这个拆' }, e => put({ ...e, s: 0, facts: titles }), spans);
      continue;
    }
    if (s.kind === 'ask') { const q = asked.shift(); askEvents(s, { node: '拆解', q: q?.q, rec: q?.recommendation }, e => put({ ...e, s: 0 }), spans); continue; }
    if (s.kind !== 'agent') continue;
    const a = s.who ?? 'sys', isPlan = /^plan/.test(s.name), base = { a, th: s.threadId, s: isPlan ? 0 : lastStage };
    spans.push({ a, from: s.startedAt, to: s.endedAt });
    if (isPlan) put({ ...base, t: s.startedAt, k: 'ev', ti: /^plan-(2|r)/.test(s.name) ? '重新拆解' : '开始拆解', r: '' });
    if (!s.endedAt) continue;
    const t = s.endedAt, d = ms(s.endedAt) - ms(s.startedAt), v = s.result ?? {};
    if (s.status !== 'completed') { put({ ...base, t, d, k: 'err', to: null, ti: `${WHO_NAME[a]} 没做完`, r: failText(s.detail), nx: '' }); continue; }
    if (isPlan) {
      asked = list(v.questions);
      titles = list(v.steps).map(x => x.title);
      // 重拆的不合格，工作流没有采用它：照实写，不当成新的拆法
      const rv = validateSteps(list(v.steps), { startN: 1, existing: 0 });
      if (/^plan-r/.test(s.name) && (!rv.ok || applyPlanQuestions(rv.steps, asked).whole)) {
        put({ ...base, t, d, k: 'err', to: null, ti: '重拆的没有采用', r: titles.length ? `拆成 ${titles.length} 步：${titles.join('、')}` : '没有拆出步骤', nx: '' });
        continue;
      }
      put({ ...base, t, d, k: 'ms', ti: '拆解完成', r: titles.length ? `拆成 ${titles.length} 步：${titles.join('、')}` : '没有拆出步骤' });
      // 托管时拆解后的确认点自动通过，照样记一笔代定
      if (autoPass && titles.length) { const x = `按这个拆法往下做，${titles.length} 步`; decisions.push({ t, what: x }); put({ ...base, t, k: 'dg', dg: x, ti: x, r: '', full: x }); }
    } else {
      put({ ...base, t, d, k: 'ev', ti: '看了一眼整体进度', r: brief(v.summary), full: v.summary });
      for (const x of list(v.decisions)) { decisions.push({ t, what: x }); put({ ...base, t, k: 'dg', dg: clip(x, 30), ti: clip(x, 30), r: x.length > 30 ? clip(x, 120) : '', full: x }); }
    }
  }
  for (const c of children) {
    const s = stage(stepNo(c.run));
    if (s < 1) continue;
    const sub = devEvents(c, () => s);
    subs[stepNo(c.run)] = { ...sub, run: c.run };
    ev.push(...sub.ev);
    spans.push(...sub.spans);
    if (c.run.endedAt && c.run.status !== 'completed' && !sub.stray) {
      const owner = /^等常浩/.test(c.run.detail ?? '');
      ev.push({ s, run: c.run.runId, t: c.run.endedAt, a: 'sys', k: 'err', to: null, ti: owner ? '这一步停下，等你定' : '这一步放一边', r: brief(reasonText(c.run.detail), 90), full: reasonText(c.run.detail), nx: '' });
    }
  }
  ev.sort((a, b) => ms(a.t) - ms(b.t));
  return { ev, spans, decisions, plan, subs };
}

// ───── 合成一件工程 ─────

// done 做完并且合并了 / review 按要求只审不合 / unknown 跑完了但没交回能认的结果 / parked 放一边 / owner 等常浩 / time 到点收工 / stop 被停下 / fail 出错 / run 在跑
export function outcomeOf(run, steps = []) {
  if (isRunning(run)) return 'run';
  if (run.status === 'cancelled') return 'stop';
  if (run.status === 'failed') return 'fail';
  if (run.workflow === 'paios-task' && run.result) {
    if (run.result.outcome === 'done') return 'done';
    if (/到点|截止|收工/.test(run.result.ended ?? '')) return 'time';
    return run.result.outcome === 'waiting-owner' ? 'owner' : 'parked';
  }
  if (run.status === 'completed') return run.workflow === 'paios-dev' && mergeOf(run, steps) ? 'done' : /^按要求不合并/.test(run.result?.merged ?? '') ? 'review' : 'unknown';
  if (/^等常浩/.test(run.detail ?? '')) return 'owner';
  return /截止时间/.test(run.detail ?? '') ? 'time' : 'parked';
}
export const OUTCOME_TEXT = { done: '做完', review: '审完，按要求不合并', unknown: '没交回结果', parked: '放一边', owner: '等你定', time: '到点收工', stop: '被停下', fail: '出错', run: '进行中' };

export function nightDateOf(night) {
  return night ? (String(night.key ?? '').match(/^night\/([^/]+)\//)?.[1] ?? null) : null;
}

const modeOf = (run, night) => (night || run.input?.night || run.input?.autoloop !== false ? 'host' : 'on');

// 正在做什么：最后一个没结束的步骤
function nowOf(tree) {
  const open = [...tree.steps, ...tree.children.flatMap(c => c.steps)].filter(s => !s.endedAt && !/^(step-\d+|@pool)/.test(s.name)).at(-1);
  const queued = [...tree.steps, ...tree.children.flatMap(c => c.steps)].some(s => /^@pool/.test(s.name) && !s.endedAt);
  if (!open) return { a: 'sys', t: queued ? '在排队' : '在准备下一步', since: null, threadId: null };
  const ph = phaseOf(open.name);
  const t = ph?.p === 'impl' ? '在实现' : ph?.p === 'review' ? `在审查，第 ${ph.round} 轮` : ph?.p === 'fix' ? '在修退回的意见'
    : /^plan/.test(open.name) ? '在拆解' : /^prog/.test(open.name) ? '在看整体进度' : /quota-wait/.test(open.name) ? '在等额度恢复'
      : /^checks/.test(open.name) ? '在等 PR 的检查' : /^main/.test(open.name) ? '在等主干检查' : open.kind === 'ask' ? '等你确认' : '在处理';
  return { a: open.who ?? 'sys', t, since: open.startedAt, threadId: open.threadId ?? null };
}

// 在跑的走到第几步、一共几步，和过程页数的一样；分步推进还没拆完时不知道几步，给 null
function stepAt(kind, plan, steps) {
  if (kind === 'task') return plan.length ? [Math.min(plan.filter(s => s.status === 'done').length + 2, plan.length + 1), plan.length + 1] : null;
  const has = re => steps.some(s => re.test(s.name));
  return [has(/^main-check/) ? 4 : has(/^(checks|merge)/) ? 3 : has(/^(review|fix)/) ? 2 : 1, DEV_NODES.length];
}

// 侧栏一行要的
export function summarizeWork(tree, { waiting = new Set() } = {}) {
  const { run, night } = tree;
  const outcome = outcomeOf(run, tree.steps);
  const asks = [run.runId, ...tree.children.map(c => c.run.runId)].some(id => waiting.has(id));
  const kind = KIND[run.workflow];
  const plan = kind === 'task' ? taskSteps(run, tree.steps, tree.children) : [];
  return {
    id: run.runId, title: taskTitle(run.input?.task ?? run.title), project: run.input?.project ?? null,
    workflow: kind, wfName: WORKFLOW_BY_ID[kind].name, mode: modeOf(run, night), nightDate: nightDateOf(night),
    outcome: outcome === 'run' && asks ? 'wait' : outcome,
    at: outcome === 'run' ? stepAt(kind, plan, tree.steps) : null,
    startedAt: run.startedAt, endedAt: run.endedAt,
    queueId: night ? String(run.input?.id ?? '').replace(`night-${nightDateOf(night)}-`, '').replace(/^q-/, '') : null,
  };
}

// 过程页和报告页要的全部。prs：PR 链接（小写）→ github.mjs 查到的；questions：T3 现在等着答的；held：这次运行存下来的挂起项
export function buildWork(tree, { prs = {}, questions = [], held = [], verify = null } = {}) {
  const { run } = tree;
  const sum = summarizeWork(tree, { waiting: new Set(questions.map(q => q.runId)) });
  const task = sum.workflow === 'task' ? taskEvents(tree) : null;
  const dev = task ? null : devEvents(tree, n => DEV_NODES.indexOf(n));
  const ended = !isRunning(run);
  const ev = [{ t: run.startedAt, s: 0, a: 'sys', k: 'start', ti: '工程开始', r: '', run: run.runId }, ...(task ?? dev).ev];

  // 等着答的问题：标题、推荐以 T3 的提问为准
  for (const q of questions) {
    const e = ev.findLast(x => x.k === 'cp' && x.st === 'wait' && x.run === q.runId && x.wait === q.wait);
    if (e) Object.assign(e, { q: q.title, rec: q.data?.recommendation ?? e.rec, choices: q.choices });
  }
  const outcome = sum.outcome;
  if (ended) {
    if (!task && outcome === 'review') ev.push({ t: run.endedAt, s: ev.at(-1).s, a: 'sys', k: 'ms', ti: '按要求不合并', r: '审查通过，改动留在 PR 上' });
    else if (!task && outcome === 'unknown') ev.push({ t: run.endedAt, s: ev.at(-1).s, a: 'sys', k: 'err', to: null, ti: '跑完了，没交回结果', r: '运行记录里没写合没合并', nx: '' });
    else if (!task && outcome !== 'done' && !dev.stray) ev.push({ t: run.endedAt, s: ev.at(-1).s, a: 'sys', k: 'err', to: null, ti: outcome === 'owner' ? '停下，等你定' : OUTCOME_TEXT[outcome], r: brief(reasonText(run.detail), 90), full: reasonText(run.detail), nx: '' });
    // 做成了才是绿色的收工点；没做成的收工是一个普通节点
    ev.push({ t: run.endedAt, s: ev.at(-1).s, a: 'sys', ...(outcome === 'done' ? { k: 'end' } : { k: 'ms', last: 1 }), ti: '收工', r: '报告已生成' });
  }
  ev.forEach((e, i) => { e.id = i; });

  const now = ended ? null : nowOf(tree);
  const stages = task ? taskStages(task, ev, ended) : devStages(dev, ev, outcome, ended, now);
  // 分步推进里某一步的运行记录丢了时，用父运行记下的 PR 和合没合并补上，不当成没有
  const parts = task ? task.plan.map(s => task.subs[s.n] ?? { ev: [], gaps: [], url: prUrlOf(s.prUrl), merged: saysMerged(s.merged) }) : [dev];
  const urls = [...new Set(parts.map(x => x.url).filter(Boolean))];
  const pulls = urls.map(u => ({ num: prNum(u), ...(prs[u.toLowerCase()] ?? {}), url: u, by: parts.find(x => x.url === u)?.by ?? null }));
  ev[0].r = `${sum.wfName} v${run.version}${stages.length > 1 ? ` · 共 ${stages.length} 步` : ''}`;
  // 「开了 PR」那一条写改了多少，用 GitHub 查到的数；没查到就留着 PR 标题
  for (const e of ev) { const p = /^开了 PR/.test(e.ti) && pulls.find(x => x.url === e.url); if (p?.additions !== undefined) e.r = `改了 ${p.files} 个文件，+${p.additions} −${p.deletions}`; }
  const spans = (task ?? dev).spans.map(s => ({ ...s, to: s.to ?? run.endedAt ?? new Date().toISOString() }));
  const work = {
    ...sum, version: run.version, task: run.input?.task ?? '', implementer: run.input?.implementer ?? null, merge: run.input?.merge !== false,
    gaps: task ? Object.entries(task.subs).flatMap(([n, x]) => x.gaps.map(g => `「${task.plan.find(s => s.n === Number(n))?.title}」的${g}`)) : dev.gaps,
    steps: stages, events: ev, now, art: artifacts(pulls, ev),
  };
  return { ...work, report: ended ? buildReport({ tree, work, task, dev, parts, pulls, spans, held, verify }) : null };
}

function devStages(dev, ev, outcome, ended, now) {
  const cur = now ? Math.max(0, ...ev.map(e => e.s ?? 0)) : -1;
  return DEV_NODES.map((n, i) => {
    const own = ev.filter(e => e.s === i && e.k !== 'start' && e.ti !== '收工'), reached = dev.nodes.some(x => x.n === n);
    const state = i >= 2 && outcome === 'review' ? 'skip' : i >= 2 && outcome === 'unknown' ? 'pend' : !reached ? (dev.gaps.includes(n) ? 'gap' : i === cur ? 'run' : 'pend') : i === cur ? 'run'
      : ended && !['done', 'review'].includes(outcome) && dev.nodes.at(-1).n === n ? 'stop' : 'done';
    return { n, state, from: own[0]?.t ?? null, to: own.length ? (own.at(-1).at ?? own.at(-1).t) : null };
  });
}
function taskStages(task, ev, ended) {
  const range = i => { const own = ev.filter(e => e.s === i && e.k !== 'start' && e.ti !== '收工'); return { from: own[0]?.t ?? null, to: own.length ? (own.at(-1).at ?? own.at(-1).t) : null }; };
  const MAP = { done: 'done', waiting: 'stop', parked: 'stop', skipped: 'skip' };
  return [{ n: '拆解', state: task.plan.length || ended ? 'done' : 'run', ...range(0) }, ...task.plan.map((s, i) => {
    const sub = task.subs[s.n], live = sub && isRunning(sub.run);
    return { n: s.title, no: s.n, state: live ? 'run' : MAP[s.status] ?? 'pend', status: s.status, gaps: sub?.gaps ?? [], ...range(i + 1) };
  })];
}

function artifacts(pulls, ev) {
  const known = pulls.filter(p => p.additions !== undefined);
  const reviews = ev.filter(e => e.verdict);
  const add = k => known.reduce((n, p) => n + p[k], 0);
  return {
    prs: pulls.map(p => ({ num: p.num, url: p.url, state: p.state ?? null, head: p.head ?? null, by: p.by })),
    diff: known.length ? { files: add('files'), add: add('additions'), del: add('deletions') } : null,
    checks: known.at(-1)?.checks ?? null,
    review: reviews.length ? { round: reviews.at(-1).round, verdict: reviews.at(-1).verdict, n: reviews.at(-1).n ?? 0 } : null,
  };
}

// ───── 报告 ─────

const bar = (g, w = 0, n = 0) => [['g', g], ['w', w], ['n', n]].flatMap(([c, k]) => Array.from({ length: k }, () => [1, c]));

// 分步推进里接着做某一步，要交给新任务的：只做哪一步、它的目标和验收、前面做完了什么。
// 父运行交回的步骤只有标题和状态，目标和验收从拆解记录里推一遍拿回来
function stepContext(tree, task, step) {
  const full = taskSteps({ ...tree.run, result: null }, tree.steps, tree.children).find(x => x.n === step.n) ?? step;
  const did = n => { const c = tree.children.find(x => stepNo(x.run) === n); return c?.steps.findLast(s => s.kind === 'agent' && /^(impl|fix)/.test(s.name) && s.result?.summary)?.result.summary ?? ''; };
  const row = s => `- 「${s.title}」${s.prUrl ? ` ${s.prUrl}${s.merged ? ` ${s.merged}` : ''}` : ''}`;
  const done = task.plan.filter(s => s.status === 'done'), rest = task.plan.filter(s => s.status !== 'done' && s.n !== step.n);
  return [
    `只做这一步：第 ${step.n} 步「${step.title}」`,
    full.goal ? `这一步的目标：${full.goal}` : '', full.acceptance ? `这一步的验收：${full.acceptance}` : '',
    step.prUrl ? `这一步之前的 PR：${step.prUrl}` : '', did(step.n) ? `这一步已经做到：${clip(did(step.n), 600)}` : '',
    done.length ? `前面已经做完、不要重做的：\n${done.map(s => `${row(s)}${did(s.n) ? `：${clip(did(s.n), 300)}` : ''}`).join('\n')}` : '',
    rest.length ? `别的步骤这次不做：\n${rest.map(row).join('\n')}` : '',
  ].filter(Boolean).join('\n');
}

function buildReport({ tree, work, task, dev, parts, pulls, spans, held, verify }) {
  const { run, night } = tree;
  const o = work.outcome, ok = o === 'done';
  const subs = parts;
  const given = [run.result?.report, ...tree.children.map(c => c.run.result?.report)].filter(Boolean);
  // 做成了什么只认合进去的：没合并的改动还在 PR 上，不算成果
  const landed = task ? tree.children.filter(c => task.subs[stepNo(c.run)]?.merged).map(c => c.run.result?.report) : ok ? [run.result?.report] : [];
  // 执行方写的标题说的是「做成以后怎样」：没做成、没合并的不用，免得一步的成果当成整件的
  const own = ok ? run.result?.report ?? (given.length === 1 ? given[0] : null) : null;
  const summary = [...tree.steps, ...tree.children.flatMap(c => c.steps)].findLast(s => s.kind === 'agent' && /^impl/.test(s.name) && s.result?.summary)?.result.summary ?? '';
  const total = task ? task.plan.length : DEV_NODES.length;
  const done = task ? task.plan.filter(s => s.status === 'done').length : o === 'review' ? dev.nodes.filter(x => DEV_NODES.indexOf(x.n) < 2).length : dev.nodes.length - (ok ? 0 : 1);
  const prs = pulls.map(p => `PR #${p.num}`);

  const h = own?.headline?.length === 3 ? own.headline
    : ok ? (task ? [`${total} 步都做完，`, '', task.plan.every(s => saysMerged(s.merged)) ? '全部合并' : `合并了 ${task.plan.filter(s => saysMerged(s.merged)).length} 步`] : ['做完了，', prs[0] ? `${prs[0]} ` : '', '已经合并'])
      : o === 'review' ? ['审查通过了，', prs[0] ? `${prs[0]} ` : '', '按要求没有合并']
      : o === 'unknown' ? ['跑完了，', '', task ? '没有交回结果' : '合没合并没有记录']
      : dev?.stray ? ['PR 已经合并，', '', STRAY]
      : o === 'owner' ? (task ? [`${total} 步里做完 ${done} 步，`, '', '有事等你定'] : ['做到一半，', '', '等你定一件事'])
        : task ? (total ? [`${total} 步里做完 ${done} 步，`, '', done === total ? '已经合并' : '其余放在一边'] : ['没有拆出步骤，', '', '放在一边'])
          : ['没有做成，', prs[0] ? `${prs[0]} ` : '', prs[0] ? '没有合并' : '没有开 PR'];
  const stuck = task?.plan.filter(s => ['waiting', 'parked'].includes(s.status)).map(s => `「${s.title}」${reasonText(s.reason)}`).join('；');
  const lead = own?.lead || (ok || o === 'review' ? brief(summary, 110) : o === 'unknown' ? `运行记录里没有交回能认的结果。${pulls[0]?.state ? `GitHub 上 PR #${pulls[0].num} ${pulls[0].state === 'MERGED' ? '已经合并' : '还没有合并'}。` : '到 T3 或 GitHub 看一眼。'}` : clip(stuck || (task ? list(run.result?.blockers)[0] : reasonText(run.detail)), 110));

  const diff = work.art.diff;
  const rounds = work.events.filter(e => e.verdict), back = rounds.filter(e => e.verdict === 'fix'), caught = back.reduce((n, e) => n + e.n, 0);
  const mergedPrs = subs.filter(s => s.merged).length;
  const one = mergedPrs ? '已合并' : dev?.stray ? `已合并，但${STRAY}` : o !== 'unknown' ? '没有合并' : pulls[0]?.state === 'MERGED' ? 'GitHub 上已经合并' : '合没合并没有记录';
  const fig = [...list(own?.figs).slice(0, 2).map(f => [f.value, f.unit ?? '', f.label, f.note ?? '', bar(1)])];
  if (diff) fig.push([`+${diff.add}`, `−${diff.del}`, '代码改动', `${diff.files} 个文件，${prs.length > 1 ? `合并 ${mergedPrs} / ${prs.length} 个 PR` : `${prs[0]} ${one}`}`, [[Math.max(1, diff.add), 'g'], [diff.del, 'n']].filter(x => x[0])]);
  if (rounds.length) fig.push([caught, '条', '审查退回的问题', `审了 ${rounds.length} 轮${rounds.at(-1).verdict === 'pass' ? '，最后一轮通过' : '，最后一轮没过'}`, bar(rounds.length - back.length, back.length)]);
  fig.push([done, `/ ${total}`, '走完的步骤', ok ? '一步没落' : task ? `${total - done} 步没做成` : o === 'review' ? '按要求不合并' : dev.miss.length ? `没走到${dev.miss[0]}` : '', bar(done, 0, total - done)]);

  // 「原来 / 现在」只认执行方按固定字段交回的；没有就列做成了什么
  const gain = landed.filter(Boolean).flatMap(g => list(g.gain)).map(g => [g.what, g.before, g.after]);
  const out = task ? task.plan.filter(s => s.status === 'done').map(s => `${s.title}${s.prUrl ? `（PR #${prNum(s.prUrl)} ${s.merged || ''}）` : ''}`)
    : ok ? [pulls[0]?.title || work.title] : o === 'review' ? [`改动在 ${prs.join('、')} 上，审查通过，没有合并`] : o === 'unknown' ? [] : prs.length ? [`改动留在 ${prs.join('、')} 上，修好可以接着走`] : [];

  const holds = list(run.result?.pending).length ? run.result.pending : list(held);
  // 同一份报告里可能有两条写得一样的：编号带上是第几步，再一样的加序号，回一条不会带走另一条
  const seen = {};
  const only = text => { const k = shortId(text), n = seen[k] = (seen[k] ?? 0) + 1; return n > 1 ? `${k}-${n}` : k; };
  const pending = holds.filter(x => x.kind !== 'tuned' && x.what).map(x => ({
    id: only(`${x.step ?? ''}|${x.what}`), q: x.what, from: task?.plan.find(s => s.n === x.step)?.title ?? WHO_NAME[dev?.editor] ?? '实现时', why: x.why || '', cost: x.recommend ? `推荐：${x.recommend}` : '', act: 'change', pr: (task ? task.subs[x.step]?.url : dev.url) || '',
  }));
  const owners = task ? task.plan.filter(s => s.status === 'waiting').map(s => ({ id: only(`${s.n}${s.reason}`), context: stepContext(tree, task, s), q: `「${s.title}」接着做？`, from: '停下等你', why: reasonText(s.reason), cost: '', act: 'resume', no: s.n, pr: task.subs[s.n]?.url || prUrlOf(s.prUrl) }))
    : o === 'owner' ? [{ id: shortId(run.detail), q: '接着做这一件？', from: '停下等你', why: reasonText(run.detail), cost: '', act: 'resume', pr: dev.url }] : [];
  if (task && !task.plan.length) owners.push(...list(run.result?.blockers).map(b => ({ id: only(b), q: brief(b, 60), from: '拆解', why: b, cost: '', act: 'resume' })));

  const handled = [
    ...(task?.decisions ?? []).map(d => ({ id: only(`dg${d.t}${d.what}`), t: d.t, q: `代你定了：${d.what}`, r: '', undo: d.what })),
    ...work.events.filter(e => e.k === 'err' && e.nx).map(e => ({ t: e.t, q: `${e.ti}，${e.nx}`, r: e.r })),
    ...back.filter(e => rounds.some(x => x.run === e.run && x.verdict === 'pass' && x.t > e.t)).map(e => ({ t: e.t, q: `${WHO_NAME[e.a]} 退回的 ${e.n} 条，已经修完`, r: e.r })),
    // 直接改了的已定内容：只列合进去的；没合并的还留在 PR 上，不算改了
    ...holds.filter(x => x.kind === 'tuned').map(x => ({ x, sub: task ? task.subs[x.step] : dev })).filter(({ sub }) => sub?.merged).map(({ x, sub }) => ({ id: only(`tuned${x.step ?? ''}|${x.what}`), undo: `${x.what}${x.before && x.after ? `（改前 ${x.before}，改后 ${x.after}）` : ''}${x.undo ? `。撤回办法：${x.undo}` : ''}`, t: sub.ev.findLast(e => e.node === '合并').t, q: `直接改了：${brief(x.what, 90)}`, r: `${x.before && x.after ? `改前 ${x.before}，改后 ${x.after}。` : ''}撤回：${x.undo || '没写撤回办法'}` })),
  ].sort((a, b) => ms(a.t) - ms(b.t));

  const aside = task ? task.plan.filter(s => ['parked', 'skipped', 'pending'].includes(s.status)).map(s => ({ id: `s${s.n}`, q: `「${s.title}」${s.status === 'parked' ? '没做成' : '没有做'}`, title: s.title, r: brief(reasonText(s.reason) || run.result?.ended || '', 110), url: s.prUrl || null }))
    : o === 'parked' || o === 'time' ? [{ id: 'self', q: '这件活没有做成', r: brief(reasonText(run.detail), 110), url: pulls[0]?.url ?? null }] : [];

  const you = spans.filter(s => s.a === 'you').length;
  const note = {};
  for (const a of ['claude', 'codex', 'antigravity']) {
    const bad = work.events.find(e => e.k === 'err' && e.a === a), n = back.filter(e => e.a === a).reduce((k, e) => k + e.n, 0);
    if (bad) note[a] = bad.r; else if (n) note[a] = `退回 ${n} 条${rounds.at(-1).verdict === 'pass' ? '，修完通过' : ''}`;
  }
  // 每家名字下那行小字：只写有记录的。一件工程各家用掉多少额度，T3 和驿窗都没有记，不写
  const quota = { ...(you ? { you: `确认 ${you} 次` } : {}) };
  for (const a of ['claude', 'codex', 'antigravity']) if (work.events.some(e => e.k === 'err' && e.a === a && e.r === '额度用完')) quota[a] = '额度用完';
  const mergedAt = work.events.findLast(e => e.ti === '已合并')?.t ?? null;
  return {
    wf: work.wfName, host: work.mode === 'host', t0: run.startedAt, t1: run.endedAt, st: { done: '已做完', parked: '没做成', owner: '等你定', time: '到点收工', stop: '被打断', fail: '没做成', review: '审完了', unknown: '没确认' }[o],
    c: ok ? 'ok' : ['time', 'review'].includes(o) ? 'neu' : 'warn', ok, h, lead, fig: fig.slice(0, 3), gain, out,
    live: subs.some(s => s.merged) ? '已上线' : dev?.stray ? STRAY : o === 'unknown' ? '合没合并没有记录' : '还没上线', liveAt: mergedAt, n: done,
    steps: (task ? [{ n: '拆解', from: run.startedAt }, ...work.steps.slice(1).map(s => ({ n: clip(s.n, 8), from: s.from }))] : work.steps).filter(s => s.from).map(s => [s.n, s.from]),
    miss: task ? task.plan.filter(s => s.status !== 'done').map(s => s.title) : ok ? [] : o === 'review' ? DEV_NODES.slice(2) : dev.miss, gaps: work.gaps,
    spans, note, quota, pending: [...owners, ...pending], handled, aside,
    check: checkRows({ run, night, pulls, subs, verify, unknown: o === 'unknown' }), src: 'GitHub 和 T3 的记录', cmd: prs.length ? `gh pr diff ${pulls.at(-1).num} -R ${parsePrUrl(pulls.at(-1).url).full}` : '',
  };
}

// 独立核对：左边是工作流自己记的，右边是从 GitHub 现查的、或核对脚本单独算的。右边查不到、检查还在跑给 null，不算一致也不算对不上
function checkRows({ run, night, pulls, subs, verify, unknown }) {
  const rows = [];
  for (const p of pulls) {
    const s = subs.find(x => x.url === p.url);
    const one = pulls.length === 1;
    rows.push([one ? 'PR' : `PR #${p.num}`, `#${p.num} ${s.merged || s.stray ? '已合并' : unknown ? '没有记录' : '没合并'}`, p.state ? `#${p.num} ${p.state === 'MERGED' ? '已合并' : '没合并'}` : null]);
    const m = s.ev.findLast(e => e.node === '主干检查');
    if (m) rows.push([one ? '主干检查' : `#${p.num} 主干检查`, m.ok ? '通过' : '没通过', { passing: '通过', failing: '没通过' }[p.main] ?? null]);
  }
  if (night && verify) {
    // 夜班派出的运行编号是 night-<日期>-<队列编号>，核对脚本按队列编号记
    const id = String(run.input?.id ?? '').replace(`night-${nightDateOf(night)}-`, '');
    for (const c of list(verify.reportComparison?.checks).filter(c => id && String(c.target ?? '').startsWith(id))) {
      const name = String(c.target).slice(id.length).replace(/\(run [0-9a-f]+\)/, '').trim() || '早报里的这一件';
      rows.push([name === 'steps' ? '早报里的各步' : name, '和早报一致', c.status === '一致' ? '和早报一致' : (c.detail || c.status)]);
    }
  }
  return rows;
}

// 正在跑的线程最近几条动作，翻成一行话；cls 是页面上的记号：now 正在做、warn 没成功
export function activityLine(item) {
  const cls = item.status === 'running' || item.status === 'in_progress' ? 'now' : item.exitCode ? 'warn' : '';
  if (item.type === 'file_change') return { text: `改 ${String(item.fileName ?? '').split('/').pop() || '文件'}`, cls };
  if (item.type === 'web_search') return { text: `查资料 ${brief(item.patterns?.[0] ?? '', 40)}`, cls };
  const cmd = String(item.input ?? '').replace(/^\/bin\/(zsh|bash|sh) -l?c\s+/, '').replace(/^(['"])([\s\S]*)\1$/, '$2')
    .split('\n').map(x => x.trim()).find(x => x && !/^(#|\w+=|set |cd |export )/.test(x)) ?? '';
  return { text: brief(cmd.replace(/'"'"'/g, "'"), 60) || '跑命令', cls };
}

// 飞书私发的文字版报告
export function reportText(work) {
  const r = work.report;
  const lines = [`${r.st}｜${work.title}`, r.h.join(''), r.lead];
  for (const [n, u, k, d] of r.fig) lines.push(`${k}：${n}${u ? ` ${u}` : ''}${d ? `（${d}）` : ''}`);
  if (r.pending.length) lines.push('', `等你定 ${r.pending.length} 件：`, ...r.pending.map((p, i) => `${i + 1}. ${p.q}${p.why ? `：${brief(p.why, 80)}` : ''}`), '到工作台的报告页里回。');
  if (r.aside.length) lines.push('', '放一边：', ...r.aside.map(a => `· ${a.q}${a.r ? `：${a.r}` : ''}`));
  return lines.filter((x, i, a) => x !== '' || a[i - 1] !== '').join('\n');
}
