// 把一次运行（连同它派出的子运行）整理成过程页、报告页直接能画的数据。全是纯函数：输入是 t3-db.mjs 读出来的树
// 和 github.mjs 查到的 PR，输出不含任何推测——拿不到的字段就没有，由页面决定不显示。
// 时间一律是完整的 ISO 时间戳，跨天也算得对；显示成北京时间由页面统一处理。
import crypto from 'node:crypto';
import { checkedMainCommit, deliveryIssues, mainCheck, mainState, stepNo, prUrlOf, pullSources } from './execution.mjs';
import { handoffEvidence } from './handoff-evidence.mjs';
import { buildReportWork, reportAt } from './report-only.mjs';
import { applyPlanQuestions, applyProgress, nextStep, parsePrUrl, stepResult, validateSteps } from '../scripts/paios-lib.mjs';
import { labelOf, originalTask } from './public/standard-plan.js';
import { formatBeijingDateTime, getBeijingParts } from './public/time.js';
import { WORKFLOW_BY_ID } from './public/workflows.js';
import { commandSay, decisionSay, didSay, dot, issuesSay, noParen, plain, stopSay, testsOf, titleSay } from './say.mjs';

const KIND = { 'paios-dev': 'dev', 'paios-task': 'task', 'paios-report': 'report' };
export const WHO_NAME = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity', sys: '工作台', you: '你' };
// 型号编号换成页面上的短名。T3 清单里有的用清单的叫法（和「负责人」页签一致），已经下架的照编号换：claude-opus-5-6 → Opus 5.6，gpt-6.2-sol → GPT-6.2 Sol
export function modelName(id) {
  const [head, ...rest] = String(id).replace(/\[.*\]$/, '').replace(/-\d{8}$/, '').split('-').filter(Boolean);
  if (!rest.length) return String(id);
  const words = (head === 'claude' ? rest : [head, ...rest]).map(x => x[0].toUpperCase() + x.slice(1));
  return words.join(' ').replace(/(?<= \d+) (?=\d+(?: |$))/g, '.').replace(/^Gpt /, 'GPT-');
}
// 名字先写型号，没记到型号的写哪一家
export const calls = (a, m) => m ?? WHO_NAME[a];
export const nameOf = e => calls(e.a, e.nm);
const namesOf = xs => [...new Set(xs.map(nameOf))].join('、');
const DEV_NODES = ['实现', '审查', '合并', '主干检查'];
const TERMINAL = new Set(['completed', 'stopped', 'cancelled', 'failed', 'skipped']);

const ms = t => Date.parse(t);
export const shortId = text => crypto.createHash('sha1').update(String(text)).digest('hex').slice(0, 10);
const prNum = url => parsePrUrl(url)?.num ?? '';
const list = x => (Array.isArray(x) ? x : []);
export const isRunning = run => !run.endedAt && !TERMINAL.has(run.status);
// 常浩在流程页点「停掉这一件」时写进 T3 的取消原因（#194）；报告照这个认出是他停的，不是被打断
export const STOP_MARK = '常浩在工作台停掉';
export const stoppedByOwner = run => run.status === 'cancelled' && String(run.detail ?? '').startsWith(STOP_MARK);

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

// 实现、返修做完的那一句：做了什么；后面带上执行方报的测试结果
const testSay = text => { const t = testsOf(text); return !t ? '' : t[1] || t[2] ? [`测试 ${t[0]} 条通过`, t[1] && `${t[1]} 条没过`, t[2] && `${t[2]} 条跳过`].filter(Boolean).join('，') : `${t[0]} 条测试全部通过`; };
const doneSay = (text, title) => [didSay(text, title, 50), testSay(text)].filter(Boolean).filter((x, i, a) => i === 0 || a[0].length + x.length < 50).join('，');
const splitSay = titles => { const names = titles.map(noParen).join('、'); return !titles.length ? '没有拆出步骤' : names.length > 36 ? `拆成 ${titles.length} 步` : `拆成 ${titles.length} 步：${names}`; };

function taskTitle(task) {
  const line = String(task || '').split('\n').map(x => x.replace(/^#+\s*/, '').trim()).find(Boolean) || '没有写任务说明';
  // 夜班从待办里取的活，说明开头是固定套话，只留待办的标题
  const issue = line.match(/^完成(?:本仓库的?)? ?GitHub issue ?(\S*?#\d+)?(?:「([^」]+)」)?/);
  return issue?.[2] ? plain(issue[2], 30) : issue?.[1] ? `待办 ${issue[1].split('/').pop()}` : plain(line, 30);
}

// ───── 一次「实现 → 审查 → 合并 → 主干检查」 ─────

function phaseOf(name) {
  if (/^impl/.test(name)) return { p: 'impl' };
  const m = name.match(/^(review|fix)-(\d+)/);
  return m ? { p: m[1], round: Number(m[2]) + 1 } : null;
}

// stageOf(节点名) 给出事件属于页面上的第几步；单独跑时四个节点各是一步，分步推进里整个子运行是一步
function devEvents({ run, steps, refs }, stageOf, nm) {
  const ev = [];
  const spans = [];
  const agents = steps.filter(s => s.kind === 'agent' && phaseOf(s.name));
  const url = pullSources({ run, steps, refs })[0] ?? '';
  const pr = prNum(url) ? `PR #${prNum(url)}` : 'PR';
  const ref = refs.find(r => r.url?.toLowerCase() === url.toLowerCase());
  // 动过这个 PR 的执行方：接着它做的时候，这几家不能当审查方。有一处说不清是谁，就整个当不知道（null），不当成没人动过
  const hands = [...list(run.input?.resume?.touched), ...agents.filter(s => phaseOf(s.name).p !== 'review').map(s => s.who)];
  const by = hands.length && hands.every(Boolean) ? [...new Set(hands)] : null;
  let opened = false, editor = null, editorNm, issues = [], question = null;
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
      const base = { node, a, nm: nm(s), th: s.threadId };
      const next = agents.slice(agents.indexOf(s) + 1).find(x => phaseOf(x.name).p === ph.p && phaseOf(x.name).round === ph.round);
      const retry = agents.slice(0, agents.indexOf(s)).some(x => phaseOf(x.name).p === ph.p && phaseOf(x.name).round === ph.round);
      if (ph.p === 'impl' && !retry) put({ ...base, t: s.startedAt, k: 'ev', ti: '开始实现', r: '' });
      if (ph.p === 'review' && !retry) put({ ...base, t: s.startedAt, k: 'ho', a: editor ?? 'sys', nm: editorNm, to: a, toNm: nm(s), ti: `交给 ${calls(a, nm(s))} 审查`, gv: [pr, `第 ${ph.round} 轮`] });
      if (ph.p === 'fix' && !retry) { const by = ev.findLast(e => e.verdict); put({ ...base, t: s.startedAt, k: 'ho', a: by?.a ?? 'sys', nm: by?.nm, to: a, toNm: nm(s), ti: `退回给 ${calls(a, nm(s))} 修`, gv: [`${issues.length} 条问题`] }); }
      spans.push({ a, nm: nm(s), from: s.startedAt, to: s.endedAt });
      if (ph.p !== 'review') [editor, editorNm] = [a, nm(s)];
      if (!s.endedAt) continue;
      const t = s.endedAt, d = ms(s.endedAt) - ms(s.startedAt), v = s.result ?? {};
      if (s.status !== 'completed') {
        put({ ...base, t, d, k: 'err', to: next?.who ?? null, ti: `${calls(a, nm(s))} 没做完`, r: failText(s.detail), nx: next ? `换 ${calls(next.who, nm(next))} 接着做` : '' });
      } else if (ph.p === 'impl') {
        question = String(v.question || '').trim() ? v : null;
        put({ ...base, t, d, k: 'ev', ok: 1, ti: question ? '先做到要你定的地方' : v.blocked ? '做到一半停下' : '实现做完', r: doneSay(v.summary, ref?.title), full: v.summary });
        openPr(t);
      } else if (ph.p === 'fix') {
        put({ ...base, t, d, k: 'ev', ok: 1, ti: `${issues.length} 条都修完`, r: testSay(v.summary) || `改动已经推到 ${pr}`, full: v.summary });
      } else if (v.verdict === 'pass') {
        issues = [];
        put({ ...base, t, d, k: 'ms', verdict: 'pass', round: ph.round, ti: '审查通过', r: `第 ${ph.round} 轮，没有新问题`, full: v.summary });
      } else {
        issues = list(v.issues);
        put({ ...base, t, d, k: 'ev', warn: 1, verdict: 'fix', round: ph.round, n: issues.length, ti: `审查退回 ${issues.length} 条`, r: issuesSay(issues), full: issues.join('\n') });
      }
    } else if (s.kind === 'ask') {
      askEvents(s, { node: '实现', q: question?.question, rec: question?.recommendation, more: { bg: question?.summary, doer: editor, doerNm: editorNm, pr: url } }, put, spans);
    } else if (s.kind === 'wait' && /^checks/.test(s.name) && s.endedAt) {
      const ok = s.result?.checks === 'passing';
      put({ node: '合并', t: s.endedAt, a: 'sys', k: ok ? 'ev' : 'err', ok: ok ? 1 : 0, ti: ok ? `${pr} 的检查通过` : `${pr} 的检查没过`, r: '', url });
    }
  }

  const done = mergeOf(run, steps);
  const merged = Boolean(done), stray = strayOf(run);
  if (stray) put({ node: '合并', t: run.endedAt, a: 'sys', k: 'err', to: null, ti: STRAY, r: plain(reasonText(run.detail), 60), full: reasonText(run.detail), url, nx: '' });
  if (merged) {
    const at = steps.filter(s => /^merge/.test(s.name) && s.endedAt && s.startedAt <= done.startedAt).at(-1)?.endedAt ?? done.endedAt;
    put({ node: '合并', t: at, a: 'sys', k: 'ms', ti: '已合并', r: `${pr} 合进 main`, url });
    const last = mainCheck(steps);
    if (last?.endedAt) {
      const linked = run.version < 5 || checkedMainCommit(steps, done, last);
      const ok = linked && ['passing', 'green'].includes(mainState(last)), bad = ['failing', 'red'].includes(mainState(last));
      put({ node: '主干检查', t: last.endedAt, d: ms(last.endedAt) - ms(at), a: 'sys', k: ok ? 'ms' : 'err', ok: ok ? 1 : 0,
        ti: ok ? '主干检查通过' : bad ? '主干检查变红' : linked ? '主干检查还没结果' : '主干检查待核对', r: bad ? plain(reasonText(run.detail), 60) : '', full: bad ? reasonText(run.detail) : undefined });
    }
  }
  ev.sort((a, b) => ms(a.t) - ms(b.t));
  // 返修也画在审查节点下，单有返修不能证明做过审查。
  const reviewed = agents.some(s => phaseOf(s.name).p === 'review');
  const seen = DEV_NODES.map(n => ({ n, t: n === '审查' && !reviewed ? null : ev.find(e => e.node === n)?.t ?? null }));
  const far = seen.findLastIndex(x => x.t);
  // 没有 PR 地址时，只有执行方明说没开（按约定交回空字符串）、或者压根没开过工，才算没开过；被打断、没交回结果的说不清
  const told = agents.findLast(s => phaseOf(s.name).p !== 'review' && s.status === 'completed');
  const noPr = !url && (!agents.length || told?.result?.prUrl === '');
  return {
    ev, spans, merged, stray, url, editor, editorNm, by, noPr,
    nodes: seen.filter(x => x.t),
    // gaps 只表示中间缺节点，miss 表示还没走到；时序另在 execution.mjs 核对。
    gaps: seen.filter((x, i) => !x.t && i < far).map(x => x.n),
    // 到了「合并」这一步但没合进去的（比如检查没过），合并也算没走完
    miss: seen.slice(merged || stray ? far + 1 : Math.min(far + 1, 2)).map(x => x.n),
  };
}

// more：背景说明、答复以后谁接着做、已经开的 PR，只有等着答的卡片用
function askEvents(s, { node, q, rec, more }, put, spans) {
  const v = s.result;
  const split = /^ask-plan-ok/.test(s.name);
  const e = { node, t: s.startedAt, a: 'you', k: 'cp', wait: s.name, ti: split ? '拆解后确认' : '等你确认', q: q || '要你定一件事', rec: rec || '', by: 'ask' };
  if (!s.endedAt) return put({ ...e, ...more, st: 'wait' });
  if (s.status !== 'completed' || typeof v?.choice !== 'string' || !v.choice.trim()) return put({ ...e, k: 'err', a: 'sys', to: null, ti: '没等到你的答复', r: e.q, nx: '' });
  // 提问到收到答复只有等待时长，不能当作人的操作时长。
  spans.push({ a: 'you', from: s.startedAt, to: s.endedAt });
  return put({ ...e, st: 'done', ti: split ? e.ti : e.q, ans: v.reason ? `${v.choice}：${v.reason}` : v.choice, at: s.endedAt });
}

// ───── 分步推进 ─────

// 还原工作流在总任务后追加的本人答复与重拆说明。这里不能拿子任务自身的文字当证据。
export function dispatchedText(tree) {
  let total = tree.run.input.task, questions = [], titles = [];
  for (const s of tree.steps) {
    if (/^step-\d+\/start$/.test(s.name)) break;
    if (s.status !== 'completed') continue;
    const v = s.result;
    if (s.kind === 'agent' && /^plan/.test(s.name)) {
      const plan = validateSteps(v?.steps);
      questions = v?.questions ?? [];
      titles = plan.ok ? applyPlanQuestions(plan.steps, questions).steps.map(x => x.n + '. ' + x.title) : [];
    } else if (s.kind === 'ask' && /^ask-plan-\d+$/.test(s.name)) {
      const q = questions[Number(s.name.slice(9))], why = String(v?.reason ?? '').trim();
      if (!q || (v?.choice !== '按推荐' && !why)) return null;
      total += `\n\n常浩的答复（问：${q.q}）：` + (v.choice === '按推荐'
        ? `按推荐：${q.recommendation}${why ? '；补充：' + why : ''}` : `换个做法：${why}`);
    } else if (s.kind === 'ask' && /^ask-plan-ok-/.test(s.name) && v?.choice === '再拆一次') {
      const why = String(v.reason ?? '').trim();
      if (!why || !titles.length) return null;
      total += `\n\n常浩看过上一次的拆法，要求重拆：${why}\n上一次拆成：${titles.join('；')}`;
    }
  }
  return total;
}

// 各步当前状态：做完的运行以返回值为准；在跑的照工作流同一套规则（scripts/paios-lib.mjs）从头推一遍
export function taskSteps(run, steps, children, beforeStep = null, onProgress = null) {
  if (!beforeStep && run.result?.steps) return list(run.result.steps);
  const plan = steps.findLast(s => /^plan/.test(s.name) && s.kind === 'agent' && s.status === 'completed' && s.result?.steps);
  if (!plan) return [];
  const v = validateSteps(plan.result.steps, { startN: 1, existing: 0 });
  if (beforeStep && !v.ok) return [];
  const raw = (v.ok ? v.steps : list(plan.result.steps).map((s, i) => ({ dependsOn: [], refs: [], ...s, n: i + 1 })))
    .map(s => ({ ...s, status: 'pending', prUrl: '', merged: '', reason: '' }));
  let cur = applyPlanQuestions(raw, list(plan.result.questions)).steps ?? raw;
  let adjusts = 0, last = 0;
  for (const s of steps) {
    const n = Number(s.name.match(/^step-(\d+)$/)?.[1] ?? 0);
    if (n && s.endedAt && s.result) {
      const kid = children.find(c => stepNo(c.run) === n);
      beforeStep?.(cur, n, kid);
      // v2 起，停下后的后续派发正文取父步骤当时按分支回读的记录。页面旧展示仍按原引用。
      const own = onProgress && run.version >= 2 && s.result.outcome !== 'completed'
        ? steps.find(t => t.name === 'pr-' + n && t.kind === 'step' && t.status === 'completed')?.result : null;
      cur = nextStep(stepResult(cur, n, s.result, own?.pr ?? kid?.refs.at(-1)?.url ?? '', own?.pending ?? [])).steps;
      last = n;
    } else if (/^prog-\d+-\d+$/.test(s.name) && s.status === 'completed' && s.result) {
      const ap = applyProgress(cur, s.result, adjusts, last);
      onProgress?.(s, cur, ap);
      cur = ap.steps;
      adjusts = ap.adjusts;
    }
  }
  return cur.filter(s => s.status !== 'replaced');
}

// applyProgress 的 notes 和进度员原话共用父任务 decisions。前者是只读的流程记录，不能生成撤回动作。
const isFlowNote = x => /^拆解不合格（.*），让拆解员重拆了一次$|^进度员(?:在.*时判定整件已做完，没有采纳|想调整剩余步骤，被拒：|调整时去掉了第 )/.test(x);
// 进度员的 decisions 默认保留撤回入口。只排除完整的本人答复和单纯转述，
// 引用用户的意见后另作决定，仍按进度员自己的决定处理。
function isRetelling(text) {
  if (!text) return true;
  const statement = /^(?:常浩|用户|本人|你)(?:本人|已经|已|明确|亲自|刚才|之前|最终|的)*(?:说|要求|希望|选择|确认|答复|决定|同意|指定|回复|选了|定了|意见)/;
  if (!statement.test(text)) return false;
  const outside = text.replace(/「[^」]*」|“[^”]*”|"[^"]*"/g, '');
  const decision = /(?:[，,。；;！？!?\n]\s*(?:但|所以|因此|故|最终)?\s*|(?:我(?:们)?|进度员|AI)[^，,。；;！？!?\n]{0,24})(?:决定|选择|改用|采用|改为)/;
  return !decision.test(outside);
}

// 同一条进度员记录可以夹带一条或多条答复。先分离答复，再判断剩余内容。
// 有原提问时按原文切分。没有时只去掉标记所附的问题，保留前面的独立决定。
function withoutAnswers(text, events) {
  if (!text.includes('：常浩答「')) return text;
  const questions = events.filter(e => e.k === 'cp' && e.st === 'done' && e.q)
    .map(e => e.q).sort((a, b) => b.length - a.length);
  const parts = text.split(/：常浩答「[^」]*」/);
  for (let i = 0; i < parts.length - 1; i++) {
    const prior = parts[i];
    const question = questions.find(q => prior.endsWith(q));
    if (question) { parts[i] = prior.slice(0, -question.length); continue; }
    const tail = prior.split(/[。；;！!\n]/).at(-1);
    const clauses = tail.split(/[，,]/);
    const last = clauses.at(-1);
    if (!/[？?]$/.test(last.trim()) && /(?:我|进度员|AI).*(?:决定|选择|改用|采用)|^(?:决定|改用|采用)/.test(last)) continue;
    const remove = clauses.length > 1 && /决定|选择|改用|采用/.test(tail) ? last : tail;
    parts[i] = prior.slice(0, prior.length - remove.length);
  }
  return parts.join('').replace(/^[，,。；;！!\s]+|[，,；;\s]+$/g, '');
}

function adjustmentRows(tree, at) {
  // 只读工作流当时实际写下的结论。扣掉进度员自己提供的同名文字，不能把提议当成已经执行的调整。
  const echoes = new Map();
  for (const s of tree.steps) {
    if (s.kind !== 'agent' || s.status !== 'completed' || !/^prog-\d+-\d+$/.test(s.name)) continue;
    for (const x of list(s.result?.decisions)) if (typeof x === 'string' && isFlowNote(x)) echoes.set(x, (echoes.get(x) ?? 0) + 1);
  }
  const rows = [];
  for (const full of list(tree.run.result?.decisions)) {
    if (typeof full !== 'string' || !isFlowNote(full)) continue;
    if (echoes.get(full)) { echoes.set(full, echoes.get(full) - 1); continue; }
    const text = full.replace(/第 (\d+) 步/g, (m, n) => at(+n) ? `第 ${at(+n)} 步` : m);
    rows.push({ q: plain(text, 96), full });
  }
  return rows;
}

function taskEvents({ run, steps, children }, plan, handoff, nm) {
  const ev = [], spans = [], decisions = [], subs = {};
  // 拆出一份计划不等于采用它。只认首次派出子任务前最后采用的那一份。
  const firstCall = handoff ? handoff.firstDispatch : steps.find(s => /^step-\d+$/.test(s.name));
  const auto = handoff ? handoff.confirm?.host === true : run.input?.autoloop !== false;
  const adopted = run.version >= 3 && auto && firstCall
    ? steps.findLast(s => s.kind === 'agent' && /^plan/.test(s.name) && s.status === 'completed' && s.endedAt <= firstCall.startedAt) : null;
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
    const a = s.who ?? 'sys', isPlan = /^plan/.test(s.name), base = { a, nm: nm(s), th: s.threadId, s: isPlan ? 0 : lastStage };
    spans.push({ a, nm: nm(s), from: s.startedAt, to: s.endedAt });
    if (isPlan) put({ ...base, t: s.startedAt, k: 'ev', ti: /^plan-(2|r)/.test(s.name) ? '重新拆解' : '开始拆解', r: '' });
    if (!s.endedAt) continue;
    const t = s.endedAt, d = ms(s.endedAt) - ms(s.startedAt), v = s.result ?? {};
    if (s.status !== 'completed') { put({ ...base, t, d, k: 'err', to: null, ti: `${calls(a, nm(s))} 没做完`, r: failText(s.detail), nx: '' }); continue; }
    if (isPlan) {
      // 补查合并信息后会再读同一棵运行记录，不能从原题列表里移除已答的问题。
      asked = list(v.questions).slice();
      titles = list(v.steps).map(x => x.title);
      // 重拆的不合格，工作流没有采用它：照实写，不当成新的拆法
      const rv = validateSteps(list(v.steps), { startN: 1, existing: 0 });
      if (/^plan-r/.test(s.name) && (!rv.ok || applyPlanQuestions(rv.steps, asked).whole)) {
        put({ ...base, t, d, k: 'err', to: null, ti: '重拆的没有采用', r: splitSay(titles), full: titles.join('\n'), nx: '' });
        continue;
      }
      put({ ...base, t, d, k: 'ms', ti: '拆解完成', r: splitSay(titles), full: titles.join('\n') });
      // 托管时拆解后的确认点自动通过，照样记一笔代定
      if (s === adopted && titles.length && rv.ok && !applyPlanQuestions(rv.steps, asked).whole) {
        const x = `按这个拆法往下做，${titles.length} 步`, when = handoff?.confirm.at ?? t;
        decisions.push({ t: when, s: 0, what: x });
        put({ ...base, t: when, k: 'dg', dg: x, ti: x, r: '', full: x });
      }
    } else {
      put({ ...base, t, d, k: 'ev', ti: '看了一眼整体进度', r: v.adjust ? '剩下的步骤想换个做法' : v.finished ? '该做的都做完了' : '照原计划接着做', full: v.summary });
      // 父任务的 decisions 还混有本人答复与过程记录。只接进度员的决定，剔除其照抄的工作流标记。
      if (!/^prog-\d+-\d+$/.test(s.name)) continue;
      for (const x of list(v.decisions)) {
        if (typeof x !== 'string' || !x.trim() || isFlowNote(x.trim())) continue;
        const what = withoutAnswers(x, ev);
        const retold = isRetelling(what.trim());
        if (what !== x || retold) put({ ...base, t, k: 'ev', ti: '进度员转述', r: plain(x, 40), full: x });
        if (retold || isFlowNote(what.trim())) continue;
        decisions.push({ t, s: lastStage, what });
        const say = decisionSay(what, 22);
        put({ ...base, t, k: 'dg', dg: say, ti: say, r: '不合适的话，到报告里点「撤回」', full: what });
      }
    }
  }
  for (const c of children) {
    const s = stage(stepNo(c.run));
    if (s < 1) continue;
    const sub = devEvents(c, () => s, nm);
    subs[stepNo(c.run)] = { ...sub, run: c.run };
    ev.push(...sub.ev);
    spans.push(...sub.spans);
    if (c.run.endedAt && c.run.status !== 'completed' && !sub.stray) {
      const owner = /^等常浩/.test(c.run.detail ?? '');
      ev.push({ s, run: c.run.runId, t: c.run.endedAt, a: 'sys', k: 'err', to: null, ti: owner ? '这一步停下，等你定' : '这一步放一边', r: stopSay(reasonText(c.run.detail)).say, full: reasonText(c.run.detail), nx: '' });
    }
  }
  ev.sort((a, b) => ms(a.t) - ms(b.t));
  // 一步的 PR 和合没合并有两处记录：子运行自己的、父运行计划里的。逐项合起来，哪边缺了用另一边补，子运行记得不全不会盖掉父运行已经确认的。
  // 合进去的不是审过的版本（stray）除外：那一条只认子运行的。合好以后写回计划的 prUrl、merged：交出去的计划只有这一份说法，别处读哪个都一样
  const proof = Object.fromEntries(plan.map(s => { const sub = subs[s.n]; return [s.n, { ev: [], gaps: [], ...sub, url: sub?.url || prUrlOf(s.prUrl), merged: Boolean(sub?.merged || (saysMerged(s.merged) && !sub?.stray)) }]; }));
  const sure = plan.map(s => { const { url, merged } = proof[s.n]; return { ...s, prUrl: url, merged: merged ? (saysMerged(s.merged) ? s.merged : '已合并') : saysMerged(s.merged) ? '' : s.merged }; });
  return { ev, spans, decisions, plan: sure, subs, proof };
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
  if (run.workflow === 'paios-report' && run.status === 'completed') return run.result?.text ? 'done' : 'unknown';
  if (run.status === 'completed') return run.workflow === 'paios-dev' && mergeOf(run, steps) ? 'done' : /^按要求不合并/.test(run.result?.merged ?? '') ? 'review' : 'unknown';
  if (/^等常浩/.test(run.detail ?? '')) return 'owner';
  return /截止时间/.test(run.detail ?? '') ? 'time' : 'parked';
}
export const OUTCOME_TEXT = { unverified: '执行记录待核对', done: '做完', review: '审完，按要求不合并', unknown: '没交回结果', parked: '放一边', owner: '等你定', time: '到点收工', stop: '被停下', fail: '出错', run: '进行中' };

export function nightDateOf(night) {
  return night ? (String(night.key ?? '').match(/^night\/([^/]+)\//)?.[1] ?? null) : null;
}

const modeOf = (run, night) => (night || run.input?.night || run.input?.autoloop !== false ? 'host' : 'on');

// 正在做什么：最后一个没结束的步骤
export function nowOf(tree, nm = () => undefined, say = { impl: '在实现', fix: '在修退回的意见' }) {
  const open = [...tree.steps, ...tree.children.flatMap(c => c.steps)].filter(s => !s.endedAt && !/^(step-\d+|@pool)/.test(s.name)).at(-1);
  const queued = [...tree.steps, ...tree.children.flatMap(c => c.steps)].some(s => /^@pool/.test(s.name) && !s.endedAt);
  if (!open) return { a: 'sys', t: queued ? '在排队' : '在准备下一步', since: null, threadId: null };
  const ph = phaseOf(open.name);
  const t = ph?.p === 'review' ? `${say.review ?? '在审查'}，第 ${ph.round} 轮` : ph ? say[ph.p]
    : /^plan/.test(open.name) ? '在拆解' : /^prog/.test(open.name) ? '在看整体进度' : /quota-wait/.test(open.name) ? '在等额度恢复'
      : /^checks/.test(open.name) ? '在等 PR 的检查' : /^main/.test(open.name) ? '在等主干检查' : open.kind === 'ask' ? '等你确认' : '在处理';
  return { a: open.who ?? 'sys', nm: nm(open), t, since: open.startedAt, threadId: open.threadId ?? null };
}

// 在跑的走到第几步、一共几步，和过程页数的一样；分步推进还没拆完时不知道几步，给 null
function stepAt(kind, plan, steps) {
  if (kind === 'report') return reportAt(steps);
  if (kind === 'task') return plan.length ? [Math.min(plan.filter(s => s.status === 'done').length + 2, plan.length + 1), plan.length + 1] : null;
  const has = re => steps.some(s => re.test(s.name));
  return [has(/^main-check/) ? 4 : has(/^(checks|merge)/) ? 3 : has(/^(review|fix)/) ? 2 : 1, DEV_NODES.length];
}

// 侧栏一行要的
export function summarizeWork(tree, { waiting = new Set(), plan = null, handoff = tree.run.workflow === 'paios-report' ? null : handoffEvidence(tree) } = {}) {
  const { run, night } = tree;
  const outcome = outcomeOf(run, tree.steps);
  const asks = [run.runId, ...tree.children.map(c => c.run.runId)].some(id => waiting.has(id));
  const kind = KIND[run.workflow];
  plan ??= kind === 'task' ? taskSteps(run, tree.steps, tree.children) : [];
  const issues = kind === 'report' ? [] : outcome === 'done' ? deliveryIssues(tree, plan, handoff)
    : outcome === 'review' && handoff?.issue ? [handoff.issue] : [];
  const mode = handoff?.last ? (handoff.last.host ? 'host' : 'on') : modeOf(run, night);
  const label = labelOf(run.input?.id), name = WORKFLOW_BY_ID[kind].name;
  const task = label ? originalTask(run.input) : run.input?.task;
  return {
    id: run.runId, title: taskTitle(task ?? run.title), project: run.input?.project ?? null,
    ...(label && { standardId: run.input.id }),
    workflow: kind, wfName: label ? `${name} · ${label}` : name, mode, nightDate: nightDateOf(night),
    ...(handoff && { modeLabel: handoff.modeLabel }),
    outcome: issues.length ? 'unverified' : outcome === 'run' && asks ? 'wait' : outcome, ...(stoppedByOwner(run) && { mine: true }),
    ...(issues.length ? { issues } : {}),
    at: outcome === 'run' ? stepAt(kind, plan, tree.steps) : null,
    startedAt: run.startedAt, endedAt: run.endedAt,
    // 约好的一件开工以后，页面凭任务编号接过去；夜班排队的凭队列编号
    queueId: !night ? run.input?.id ?? null : String(run.input?.id ?? '').replace(`night-${nightDateOf(night)}-`, '').replace(/^q-/, ''),
  };
}

// 只有实际交接进入过程和报告。沿用只读的流程调整，不能产生代定、确认或撤回入口。
function handoffEvents(handoff, plan) {
  const deadlineAt = t => {
    const { second } = getBeijingParts(t);
    return formatBeijingDateTime(t) + (second === '00' ? '' : ':' + second);
  };
  return (handoff?.changes ?? []).map(x => {
    const s = x.no ? plan.findIndex(item => item.n === x.no) + 1 : 0;
    const ti = x.previousUntil ? '调整托管截止时间' : x.expired ? '托管到期，回到在场' : x.host ? '交给托管' : '接回在场';
    const where = { open: '启动时', questions: '拆解后', confirm: '确认拆法前' }[x.point]
      ?? (x.point.startsWith('step-') ? '派出前' : '派出实现方前');
    const r = (s ? `第 ${s + 1} 步` : '') + where;
    const deadline = x.previousUntil ? `，托管截止从 ${deadlineAt(x.previousUntil)} 改到 ${deadlineAt(x.until)}`
      : x.until ? '，托管截止 ' + deadlineAt(x.until) : '';
    const full = `${r}，${ti}。生效时间 ${formatBeijingDateTime(x.at)}${deadline}`;
    return { t: x.at, s, a: 'sys', k: 'ms', ti, r, full, run: x.run, handoff: true };
  });
}

// 过程页和报告页要的全部。prs：PR 链接（小写）→ github.mjs 查到的；questions：T3 现在等着答的；held：这次运行存下来的挂起项
export function buildWork(tree, { prs = {}, questions = [], held = [], verify = null, models = {}, names = {} } = {}) {
  const nm = s => { const id = s.who && models[s.threadId]; return id ? names[id] ?? modelName(id) : undefined; };
  const { run } = tree;
  if (run.workflow === 'paios-report') return buildReportWork(tree, summarizeWork(tree, { waiting: new Set(questions.map(q => q.runId)) }), nm);
  const plan = run.workflow === 'paios-task' ? taskSteps(run, tree.steps, tree.children) : null;
  const handoff = handoffEvidence(tree);
  const sum = summarizeWork(tree, { waiting: new Set(questions.map(q => q.runId)), plan, handoff });
  const task = plan ? taskEvents(tree, plan, handoff, nm) : null;
  const dev = task ? null : devEvents(tree, n => DEV_NODES.indexOf(n), nm);
  const ended = !isRunning(run);
  const ev = [{ t: run.startedAt, s: 0, a: 'sys', k: 'start', ti: '工程开始', r: '', run: run.runId }, ...handoffEvents(handoff, plan), ...(task ?? dev).ev];
  if (handoff?.changes.length) ev.sort((a, b) => ms(a.t) - ms(b.t));

  // 等着答的问题：标题、推荐以 T3 的提问为准
  for (const q of questions) {
    const e = ev.findLast(x => x.k === 'cp' && x.st === 'wait' && x.run === q.runId && x.wait === q.wait);
    if (e) Object.assign(e, { q: q.title, rec: q.data?.recommendation ?? e.rec, choices: q.choices });
  }
  // 已经拿到的独立反证也不能被完成标题盖过去。查不到时仍保留当时可核实的事实。
  if (sum.outcome === 'done') {
    const parts = task ? Object.values(task.proof) : [dev];
    const mismatch = parts.some(p => {
      const pr = prs[p.url.toLowerCase()];
      return pr && (['OPEN', 'CLOSED'].includes(pr.state) || pr.main === 'failing' || ms(pr.mergedAt) > ms(run.endedAt));
    });
    if (mismatch) { sum.outcome = 'unverified'; sum.issues = ['合并或主干检查与现查记录不一致']; }
  }
  const outcome = sum.outcome;
  if (ended) {
    if (outcome === 'unverified') ev.push({ t: run.endedAt, s: ev.at(-1).s, a: 'sys', k: 'err', to: null, ti: OUTCOME_TEXT[outcome], r: sum.issues[0], full: sum.issues.join('。'), nx: '' });
    else if (!task && outcome === 'review') ev.push({ t: run.endedAt, s: ev.at(-1).s, a: 'sys', k: 'ms', ti: '按要求不合并', r: '审查通过，改动留在 PR 上' });
    else if (!task && outcome === 'unknown') ev.push({ t: run.endedAt, s: ev.at(-1).s, a: 'sys', k: 'err', to: null, ti: '跑完了，没交回结果', r: '运行记录里没写合没合并', nx: '' });
    else if (!task && outcome !== 'done' && !dev.stray) ev.push({ t: run.endedAt, s: ev.at(-1).s, a: 'sys', k: 'err', to: null, ti: outcome === 'owner' ? '停下，等你定' : sum.mine ? '你停掉了' : OUTCOME_TEXT[outcome], r: stopSay(reasonText(run.detail)).say, full: reasonText(run.detail), nx: '' });
    // 做成了才是绿色的收工点；没做成的收工是一个普通节点
    ev.push({ t: run.endedAt, s: ev.at(-1).s, a: 'sys', ...(outcome === 'done' ? { k: 'end' } : { k: 'ms', last: 1 }), ti: '收工', r: '报告已生成' });
  }
  ev.forEach((e, i) => { e.id = i; });

  const now = ended ? null : nowOf(tree, nm);
  const stages = task ? taskStages(task, ev, ended) : devStages(dev, ev, outcome, ended, now);
  const parts = task ? task.plan.map(s => task.proof[s.n]) : [dev];
  const urls = [...new Set(parts.map(x => x.url).filter(Boolean))];
  const pulls = urls.map(u => ({ num: prNum(u), ...(prs[u.toLowerCase()] ?? {}), url: u, by: parts.find(x => x.url === u)?.by ?? null, merged: Boolean(parts.find(x => x.url === u)?.merged) }));
  ev[0].r = `${sum.wfName} v${run.version}${stages.length > 1 ? ` · 共 ${stages.length} 步` : ''}`;
  // 「开了 PR」那一条写改了多少，用 GitHub 查到的数；没查到就留着 PR 标题
  for (const e of ev) { const p = /^开了 PR/.test(e.ti) && pulls.find(x => x.url === e.url); if (p?.additions !== undefined) e.r = `改了 ${p.files} 个文件，+${p.additions} −${p.deletions}`; }
  const spans = (task ?? dev).spans.map(s => ({ ...s, to: s.to ?? run.endedAt ?? new Date().toISOString() }));
  const work = {
    ...sum, version: run.version, ...(sum.standardId && { originalTask: originalTask(run.input) }),
    task: run.input?.task ?? '', implementer: run.input?.implementer ?? null, merge: run.input?.merge !== false,
    gaps: task ? Object.entries(task.subs).flatMap(([n, x]) => x.gaps.map(g => `第 ${task.plan.findIndex(s => s.n === Number(n)) + 2} 步的${g}`)) : dev.gaps,
    steps: stages, events: ev, now, art: artifacts(pulls, ev),
  };
  return { ...work, report: ended ? buildReport({ tree, work, task, dev, parts, pulls, spans, held, verify }) : null };
}

// 一步从什么时候开始：头一件事带着用时的（主干检查只在出结果时记一笔），往前推
const startOf = e => (!e ? null : e.d ? new Date(ms(e.t) - e.d).toISOString() : e.t);
function devStages(dev, ev, outcome, ended, now) {
  const cur = now ? Math.max(0, ...ev.map(e => e.s ?? 0)) : -1;
  return DEV_NODES.map((n, i) => {
    const own = ev.filter(e => e.s === i && e.k !== 'start' && e.ti !== '收工'), reached = dev.nodes.some(x => x.n === n);
    const state = i >= 2 && outcome === 'review' ? 'skip' : i >= 2 && outcome === 'unknown' ? 'pend' : !reached ? (dev.gaps.includes(n) ? 'gap' : i === cur ? 'run' : 'pend') : i === cur ? 'run'
      : ended && !['done', 'review'].includes(outcome) && dev.nodes.at(-1).n === n ? 'stop' : 'done';
    return { n, state, from: startOf(own[0]), to: own.length ? (own.at(-1).at ?? own.at(-1).t) : null };
  });
}
function taskStages(task, ev, ended) {
  const range = i => { const own = ev.filter(e => e.s === i && e.k !== 'start' && e.ti !== '收工'); return { from: startOf(own[0]), to: own.length ? (own.at(-1).at ?? own.at(-1).t) : null }; };
  const MAP = { done: 'done', waiting: 'stop', parked: 'stop', skipped: 'skip' };
  return [{ n: '拆解', state: task.plan.length ? 'done' : ended ? 'stop' : 'run', ...range(0) }, ...task.plan.map((s, i) => {
    const sub = task.subs[s.n], live = sub && isRunning(sub.run);
    const same = task.plan.slice(0, i + 1).filter(x => noParen(x.title) === noParen(s.title)).length;
    return { n: `${same > 1 ? `第 ${same} 次：` : ''}${noParen(s.title)}`, full: s.title, no: s.n, state: live ? 'run' : MAP[s.status] ?? 'pend', status: s.status, gaps: sub?.gaps ?? [], ...range(i + 1) };
  })];
}

function artifacts(pulls, ev) {
  const known = pulls.filter(p => p.additions !== undefined);
  const reviews = ev.filter(e => e.verdict);
  const add = k => known.reduce((n, p) => n + p[k], 0);
  return {
    prs: pulls.map(p => ({ num: p.num, url: p.url, state: p.state ?? null, head: p.head ?? null, by: p.by, merged: p.merged })),
    diff: known.length ? { files: add('files'), add: add('additions'), del: add('deletions') } : null,
    checks: known.at(-1)?.checks ?? null,
    tests: ev.map(e => (/^(实现做完|做到一半|先做到|\d+ 条都修完)/.test(e.ti) ? testsOf(e.full) : null)).findLast(Boolean) ?? null,
    review: reviews.length ? { round: reviews.at(-1).round, verdict: reviews.at(-1).verdict, n: reviews.at(-1).n ?? 0 } : null,
  };
}

// ───── 报告 ─────

// 数字下面那条色条：按真实条数一条一格。g 通过，w 没过或停在这里，n 没轮到；超过 MAX_CELLS 条就看不清了，按比例缩成 FEW_CELLS 格，有的至少留一格
const MAX_CELLS = 30, FEW_CELLS = 20;
export function cells(g, w = 0, n = 0) {
  const all = g + w + n, fit = k => (all > MAX_CELLS && k ? Math.max(1, Math.round((k * FEW_CELLS) / all)) : k);
  return [['g', fit(g)], ['w', fit(w)], ['n', fit(n)]].flatMap(([c, k]) => Array.from({ length: k }, () => [1, c]));
}
// 执行方自己交回的数字：整数按个数画，「18 / 20」这种后面的画成没过
function ownCells(value, unit) {
  const n = Number(value), of = Number(String(unit ?? '').match(/^\/\s*(\d+)/)?.[1] ?? n);
  return Number.isInteger(n) && n > 0 && of >= n ? cells(n, of - n) : cells(1);
}

// 「已替你处理」里换人接手的：一两次照常一行一次，再多就合成一行
export function swaps(list) {
  if (list.length < 3) return list.map(e => ({ t: e.t, q: `${e.ti}，${e.nx}`, r: e.r }));
  const why = [...new Set(list.map(e => e.r))].map(r => `${r}${list.filter(e => e.r === r).length > 1 ? ` ${list.filter(e => e.r === r).length} 次` : ''}`);
  return [{ t: list[0].t, q: `中途换过 ${list.length} 次执行方`, r: why.join('；'), full: list.map(e => `${e.ti}，${e.nx}：${e.r}`).join('\n') }];
}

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
  const disputed = o === 'unverified';
  const planOnly = task && o === 'owner' && !tree.children.length && !tree.steps.some(s => /^step-\d+$/.test(s.name))
    && (!task.plan.length || task.plan.every(s => s.status === 'pending') || run.result?.ended === '等常浩确认拆法');
  // 分步推进一步都没开工就被他停掉：拆法没确认过，接着做不能变成一次做完，要回模版重新发起
  const unsplit = Boolean(task && work.mine && !tree.children.length && !tree.steps.some(s => /^step-\d+$/.test(s.name)));
  const given = [run.result?.report, ...tree.children.map(c => c.run.result?.report)].filter(Boolean);
  // 做成了什么只认合进去的：没合并的改动还在 PR 上，不算成果
  const landed = task ? tree.children.filter(c => task.proof[stepNo(c.run)]?.merged).map(c => c.run.result?.report) : ok ? [run.result?.report] : [];
  // 执行方写的标题说的是「做成以后怎样」：没做成、没合并的不用，免得一步的成果当成整件的
  const own = ok ? run.result?.report ?? (given.length === 1 ? given[0] : null) : null;
  const summary = [...tree.steps, ...tree.children.flatMap(c => c.steps)].findLast(s => s.kind === 'agent' && /^impl/.test(s.name) && s.result?.summary)?.result.summary ?? '';
  // 步数和过程页数的一样：分步推进把「拆解」也算一步
  const total = task ? task.plan.length + 1 : DEV_NODES.length;
  const done = task ? (task.plan.length ? task.plan.filter(s => s.status === 'done').length + 1 : 0) : o === 'review' ? dev.nodes.filter(x => DEV_NODES.indexOf(x.n) < 2).length : Math.max(0, dev.nodes.length - (ok || disputed ? 0 : 1));
  const at = n => { const i = task?.plan.findIndex(s => s.n === n) ?? -1; return i < 0 ? null : i + 2; };
  // 原文里说的「第 N 步」是工作流自己的编号，换成页面上数得到的
  const stop = reason => stopSay(reasonText(reason), { at });
  const named = s => { const n = noParen(s.title); return n.length <= 14 && task.plan.filter(x => noParen(x.title) === n).length === 1 ? `「${n}」` : `第 ${at(s.n)} 步`; };
  const prs = pulls.map(p => `PR #${p.num}`), last = pulls.at(-1);
  // 收工以后别处又合了它：报告当时写的没错，不算对不上，但要说清现在的样子
  const later = p => p.state === 'MERGED' && Date.parse(p.mergedAt ?? '') > Date.parse(run.endedAt);
  const prNow = p => (!p ? '' : later(p) ? `PR #${p.num} 后来合并了` : p.state === 'CLOSED' ? `PR #${p.num} 已经关了，没有合并` : p.state === 'OPEN' ? `PR #${p.num} 还开着` : p.state === 'MERGED' ? `PR #${p.num} 在 GitHub 上已经合并` : `没查到 PR #${p.num} 现在合没合并`);
  const onPr = prs[0] ? `${prs[0]} ` : '';

  const count = st => task.plan.filter(s => s.status === st).length;
  const waiting = task ? count('waiting') : 0, why = task ? null : stop(run.detail);
  const rounds = work.events.filter(e => e.verdict), back = rounds.filter(e => e.verdict === 'fix'), caught = back.reduce((n, e) => n + e.n, 0);
  const passedAfter = e => rounds.some(x => x.run === e.run && x.verdict === 'pass' && x.t > e.t);

  const stuckAt = dev && !ok ? dev.nodes.at(-1)?.n ?? '实现' : '';
  // 这次运行没合，PR 却已经合进去了（之后别处接着做完的，或者合了没记到）：以 GitHub 现在的为准说，不再当成没做成、等你定
  const moved = Boolean(dev) && ['parked', 'owner', 'time', 'stop', 'fail'].includes(o) && !dev.stray && last?.state === 'MERGED';
  // 只有合进去了才不用再问；关掉的改动不在 main 上，还得他定
  const gone = url => pulls.find(p => p.url === url)?.state === 'MERGED';
  // 现在在不在 main 上，三种：在、不在、没查到。没查到的不能当成不在
  const inMain = p => subs.find(x => x.url === p.url)?.merged || p.state === 'MERGED', landedNow = pulls.filter(inMain).length, dark = pulls.filter(p => !inMain(p) && !p.state).length;
  const asking = task ? task.plan.filter(s => s.status === 'waiting' && !gone(task.proof[s.n].url)).length : 0;

  // 标题第一行说是哪件事：一个 PR 的用 PR 标题，其余用任务名；太长、说不成一句的换成说停在哪
  const named0 = (pulls.length === 1 && pulls[0].title ? titleSay(pulls[0].title, 24) : /^待办 /.test(work.title) ? '' : work.title.split(/[，：。]/)[0]).trim();
  const thing = named0.length >= 4 && named0.length <= 24 && !named0.endsWith('…') ? `${named0}，` : '';
  const h = planOnly ? [thing || '还没开工，', '', '等你定拆法']
    : disputed ? (task && task.plan.length > 1 && task.plan.some(s => !saysMerged(s.merged))
      ? [thing || '运行已结束，', task.plan.length + ' 步', '里合并了 ' + task.plan.filter(s => saysMerged(s.merged)).length + ' 步']
      : [thing || '运行已结束，', task ? '' : onPr, '执行记录待核对'])
    : own?.headline?.length === 3 ? own.headline
    : ok ? (task && task.plan.length > 1 ? [thing || '都做完了，', `${task.plan.length} 步`, task.plan.every(s => saysMerged(s.merged)) ? '全部合并' : `里合并了 ${task.plan.filter(s => saysMerged(s.merged)).length} 步`] : [thing || '做完了，', onPr, '已经合并'])
      : o === 'review' ? ['审查通过了，', onPr, '按要求没有合并']
      : o === 'unknown' ? ['跑完了，', '', task ? '没有交回结果' : '合没合并没有记录']
      : dev?.stray ? ['PR 已经合并，', '', STRAY]
      : moved ? [thing || `停在${stuckAt}，`, onPr, later(last) ? '后来合并了' : '已经合并']
      : work.mine ? [thing || '没有做完，', task ? '' : onPr, '你停掉了']
      : task ? (!task.plan.length ? [thing || '没有拆出步骤，', thing ? '没有拆出步骤，' : '', o === 'owner' ? '等你定' : '放在一边']
        : [thing || (o === 'time' ? '到点收工，' : '没有全做完，'), `${total} 步走完 ${done} 步，`, asking ? `${asking} 件等你定` : done === total ? '已经合并' : o === 'time' ? '其余留到下一班' : '其余没做成'])
      : why.kind === 'merge' ? [thing || '审查已经通过，', onPr, o === 'owner' ? '等你点头合并' : '没有合上']
      : o === 'owner' ? [thing || '做到一半，', onPr, '等你定一件事']
      : o === 'time' ? [thing || '到点收工，', onPr, prs[0] ? '留到下一班' : '到点还没做完']
      : [thing || '没有做成，', onPr, !prs[0] ? (thing ? '没有做成' : '没有开 PR') : why.kind === 'cut' ? `${why.stage}没做完` : why.kind === 'review' && rounds.length && back.length === rounds.length ? `审了 ${rounds.length} 轮没过` : '没有合并'];

  // 一句话说清停在哪、为什么、现在什么样。查清了都没合，才说 main 没有变
  const still = landedNow || dark ? '' : 'main 没有变';
  const says = xs => dot(xs.filter(Boolean).join('，'));
  const taskLead = () => {
    const bad = count('parked') + waiting - asking, skip = count('skipped') + count('pending');
    const first = task.plan.find(s => ['waiting', 'parked'].includes(s.status));
    return `${says([asking && `${asking} 步停下等你定`, bad && `${bad} 步没做成`, skip && `${skip} 步没轮到`])}${first ? `${dot(`先停的是第 ${at(first.n)} 步，${stop(first.reason).say}`)}` : ''}${still ? `${still}。` : ''}`;
  };
  const checked = work.events.findLast(e => e.node === '主干检查');
  const lead = disputed ? dot(work.issues.join('。')) : planOnly ? dot(plain(list(run.result?.blockers)[0] || '拆法还没有确认', 60)) : own?.lead || (ok ? okLead() : o === 'review' ? dot(didSay(summary, pulls.length === 1 ? pulls[0].title : ''))
    : o === 'unknown' ? `运行记录里没有交回能认的结果。${last?.state ? `GitHub 上 PR #${last.num} ${last.state === 'MERGED' ? '已经合并' : '还没有合并'}。` : '到 T3 或 GitHub 看一眼。'}`
      : task ? `${work.mine ? dot(stopSay(run.detail).say) : ''}${task.plan.length ? taskLead() : dot(plain(list(run.result?.blockers)[0], 60))}`
        : dev.stray ? dot(why.say) : `${moved ? '当时' : ''}停在第 ${DEV_NODES.indexOf(stuckAt) + 1} 步${stuckAt}。${says([why.say])}${prNow(last) || still ? says([prNow(last), still]) : ''}`);
  // 做完的：导语说这件活审得怎样、合得怎样，「做成了什么」说做了什么，两处不重复
  function okLead() {
    const fixers = namesOf(work.events.filter(e => /条都修完$/.test(e.ti)));
    return says([caught ? `审查退回 ${caught} 条，${fixers ? `${fixers} 都修完了` : '都修完了'}` : rounds.length ? '审查一次通过' : '没有审查就合并了', checked?.ok ? '合并以后主干检查也过了' : '主干检查没有记录']);
  }
  function didWhat() { const s = didSay(summary, ''); return s && !/…$|返修|意见|变基|[a-z][A-Z]\w/.test(s) ? s : titleSay(pulls[0]?.title || work.title); }
  // 停下的原文，页面上悬停看得到；打回返修时带给执行方
  const full = disputed ? lead : own?.lead || (ok || o === 'review' ? summary : task ? task.plan.filter(s => s.reason).map(s => `第 ${at(s.n)} 步「${s.title}」：${reasonText(s.reason)}`).join('\n') || list(run.result?.blockers).join('\n') : reasonText(run.detail)) || lead;

  const diff = work.art.diff;
  const mergedPrs = subs.filter(s => s.merged).length;
  const one = mergedPrs ? '已合并' : dev?.stray ? `已合并，但${STRAY}` : o === 'unknown' ? (last?.state === 'MERGED' ? 'GitHub 上已经合并' : '合没合并没有记录') : landedNow ? (later(last) ? '后来合并了' : '已合并') : dark ? '没查到合没合并' : '没有合并';
  const fig = [...list(own?.figs).slice(0, 2).map(f => [f.value, f.unit ?? '', f.label, f.note ?? '', ownCells(f.value, f.unit)])];
  if (diff) fig.push([`+${diff.add}`, `−${diff.del}`, '代码改动', `${diff.files} 个文件，${prs.length > 1 ? `合并 ${landedNow} / ${prs.length} 个 PR${dark ? `，${dark} 个没查到` : ''}` : `${prs[0]} ${one}`}`, [[Math.max(1, diff.add), 'g'], [diff.del, 'n']].filter(x => x[0])]);
  const tests = work.art.tests;
  if (tests) fig.push([tests[0], `/ ${tests[0] + tests[1] + tests[2]}`, tests[1] || tests[2] ? '测试通过' : '测试全过', tests[1] ? `还有 ${tests[1]} 条没过` : tests[2] ? `${tests[2]} 条跳过，没有没过的` : '执行方自己跑的', cells(...tests)]);
  // 退回的问题一条一格：后来审查通过了的算修完，每个没过的 PR 最后一轮退回的还没修完
  const lastBack = [...new Set(back.map(e => e.run))].map(id => back.findLast(e => e.run === id)).filter(e => !passedAfter(e)), sum = xs => xs.reduce((n, e) => n + e.n, 0);
  const open = sum(lastBack), redone = sum(lastBack.filter(e => work.events.some(x => x.run === e.run && x.t > e.t && /条都修完$/.test(x.ti))));
  const whoBack = namesOf(back), fixer = namesOf(work.events.filter(e => /条都修完$/.test(e.ti)));
  const figBack = disputed || !rounds.length ? null
    : !caught ? [rounds.length, '轮', '审查一次通过', `${namesOf(rounds)} 没有退回问题`, cells(rounds.length)]
      : !open ? [caught, `/ ${caught}`, mergedPrs ? '问题拦在合并前' : '退回的都修完了', `${whoBack} 退回${fixer ? `，${fixer} 修完` : ''}`, cells(caught)]
        : [caught, '条', '审查退回的问题', redone === open ? `改完 ${open} 条，还没复审` : `审了 ${rounds.length} 轮，还剩 ${open} 条`, cells(caught - open, open)];
  const unseen = dev ? DEV_NODES.filter(n => !dev.nodes.some(x => x.n === n)).join('、') : '';
  const halt = task ? waiting + count('parked') : ok || o === 'review' ? 0 : 1;
  const figSteps = [done, `/ ${total}`, '走完的步骤', disputed ? '执行记录待核对' : planOnly ? '等你定拆法' : done === total ? '一步没落' : ok ? `${unseen}没有记录`
    : o === 'review' ? '按要求不合并' : task ? (asking ? `${asking} 步等你定` : task.plan.length ? `${total - done} 步没做成` : '没有拆出步骤') : `停在${stuckAt}`, cells(done, Math.min(halt, total - done), Math.max(0, total - done - halt))];
  // 做成的先讲问题拦住了几条，没做成的先讲停在哪一步；有测试数时放不下的那个让位
  fig.push(...(ok ? [figBack, figSteps] : tests && diff ? [figSteps, figBack] : [figBack, figSteps]).filter(Boolean));

  // 四个数字凑不齐时，用这件活里确实有的补：没开 PR 就是没有改动，再就是几家上过手
  const worked = spans.filter(s => s.a !== 'you' && WHO_NAME[s.a]), hands = new Set(worked.map(s => s.a));
  if (fig.length < 3 && !prs.length && !disputed) fig.splice(-1, 0, [0, '行', '代码改动', '没有开 PR', cells(0, 0, 1)]);
  if (fig.length < 3 && hands.size) fig.splice(-1, 0, [hands.size, '家', '上手的执行方', namesOf(worked), cells(hands.size)]);

  // 「原来 / 现在」只认执行方按固定字段交回的；没有就列做成了什么
  const gain = landed.filter(Boolean).flatMap(g => list(g.gain)).map(g => [g.what, g.before, g.after]);
  const out = task ? task.plan.filter(s => s.status === 'done').map(s => `${noParen(s.title)}${s.prUrl ? `，PR #${prNum(s.prUrl)} ${s.merged || ''}`.trimEnd() : ''}`)
    : disputed ? [] : ok ? [didWhat()] : moved ? (thing ? [] : [titleSay(last.title || work.title)]) : o === 'review' ? [`改动在 ${prs.join('、')} 上，审查通过，没有合并`] : o === 'unknown' ? [] : prs.length ? [`改动留在 ${prs.join('、')} 上，修好可以接着走`] : [];

  const holds = list(run.result?.pending).length ? run.result.pending : list(held);
  // 同一份报告里可能有两条写得一样的：编号带上是第几步，再一样的加序号，回一条不会带走另一条
  const seen = {};
  const only = text => { const k = shortId(text), n = seen[k] = (seen[k] ?? 0) + 1; return n > 1 ? `${k}-${n}` : k; };
  // 这一件在哪个 PR 上：空串是没开过，null 是说不清是哪一步的（派活时核对全部 PR），lost 是做过、却说不清开没开过（记录丢了，或者没交回结果），不能当成没开
  const prOf = n => {
    if (!task) return { pr: dev.url || '', lost: !dev.url && !dev.noPr };
    const s = task.plan.find(x => x.n === n), pr = task.proof[n]?.url ?? '';
    return s ? { pr, lost: !pr && !['pending', 'skipped'].includes(s.status) && !task.subs[n]?.noPr } : { pr: null };
  };
  // raw 是原文，派活时带的是它；页面上只放一句话。编号也按原文算，改了说法不会把已经回过的又翻出来
  const partOf = n => (task ? task.subs[n] : dev), writer = p => calls(p?.editor, p?.editorNm);
  const pending = holds.filter(x => x.kind !== 'tuned' && x.what).map(x => ({
    id: only(`${x.step ?? ''}|${x.what}`), q: plain(x.what, 34), from: `${writer(partOf(x.step)) ?? '执行方'} · 实现时发现`, why: dot(plain(x.why, 50)), cost: x.recommend ? dot(`推荐：${plain(x.recommend, 40)}`) : '',
    raw: { q: x.what, why: x.why || '', cost: x.recommend ? `推荐：${x.recommend}` : '' }, act: 'change', ...prOf(x.step),
  }));
  const pullOf = url => pulls.find(p => p.url === url);
  const leave = p => (!p ? '' : p.state === 'CLOSED' ? `PR #${p.num} 已经关了，接着做会另开一个。` : p.state === 'OPEN' ? `不接的话，PR #${p.num} 会一直开着。` : `不接的话，PR #${p.num} 就停在这里。`);
  const fromOf = (x, p) => (x.kind === 'hard' ? `${calls(x.who, p?.ev.findLast(e => e.verdict && e.a === x.who)?.nm) ?? x.who} · 审查时拦下` : x.kind === 'merge' ? '工作台 · 合并前' : p?.editor ? `${writer(p)} · 实现时停下` : '停下等你');
  const resume = (id, reason, extra) => { const x = stop(reason); return { id, kind: x.kind, why: dot(x.say), raw: { q: extra.q, why: reasonText(reason), cost: '' }, cost: leave(pullOf(extra.pr)), gone: gone(extra.pr), act: 'resume', from: fromOf(x, partOf(extra.no)), ...extra }; };
  const owners = planOnly ? [] : task ? task.plan.filter(s => s.status === 'waiting').map(s => {
    const name = named(s), e = resume(only(`${s.n}${s.reason}`), s.reason, { q: `${name}接着做？`, context: stepContext(tree, task, s), no: s.n, ...prOf(s.n), editor: task.subs[s.n]?.editor });
    return name.startsWith('「') ? e : { ...e, why: `「${noParen(s.title)}」${e.kind === 'hard' ? '里' : '停在这里：'}${e.why}` };
  }) : o === 'owner' ? [resume(shortId(run.detail), run.detail, { q: prs[0] ? `${prs[0]} 接着做完？` : '接着做这一件？', pr: dev.url, editor: dev.editor })] : [];
  if (planOnly) {
    const blockers = list(run.result?.blockers).filter(Boolean);
    for (const b of blockers.length ? blockers : ['等你确认拆法']) owners.push({
      id: only(b), q: plain(b, 34), from: '拆解', why: '还没有开工。回到模版补充要求后，可以重新发起。', cost: '',
      raw: { q: b, why: task.plan.map(s => s.title).join('、'), cost: '' }, act: 'resume', planOnly: true,
    });
  } else if (task && !task.plan.length) owners.push(...list(run.result?.blockers).map(b => ({ id: only(b), q: plain(b, 34), from: '拆解', why: dot(plain(b, 60)), raw: { q: b, why: b, cost: '' }, cost: '', act: 'resume' })));

  const handled = [
    ...(task?.decisions ?? []).map(d => ({ id: only(`dg${d.t}${d.what}`), t: d.t, q: `代你定了：${decisionSay(d.what)}`, r: d.s ? `第 ${d.s + 1} 步之后定的` : '拆解之后定的', full: d.what, undo: d.what })),
    ...swaps(work.events.filter(e => e.k === 'err' && e.nx)),
    ...back.filter(passedAfter).map(e => ({ t: e.t, q: `${nameOf(e)} 退回的 ${e.n} 条，已经修完`, r: e.r, full: e.full })),
    // 直接改了的已定内容：只列合进去的；没合并的还留在 PR 上，不算改了
    ...holds.filter(x => x.kind === 'tuned').map(x => ({ x, sub: task ? task.proof[x.step] : dev })).filter(({ sub }) => sub?.merged).map(({ x, sub }) => ({ id: only(`tuned${x.step ?? ''}|${x.what}`), undo: `${x.what}${x.before && x.after ? `（改前 ${x.before}，改后 ${x.after}）` : ''}${x.undo ? `。撤回办法：${x.undo}` : ''}`, t: sub.ev.findLast(e => e.node === '合并')?.t ?? run.endedAt, q: `直接改了：${plain(x.what, 34)}`, r: x.before && x.after ? `改前 ${plain(x.before, 20)}，改后 ${plain(x.after, 20)}` : '', full: `${x.what}\n撤回：${x.undo || '没写撤回办法'}` })),
  ].sort((a, b) => ms(a.t) - ms(b.t));

  const aside = planOnly ? [] : task ? task.plan.filter(s => ['parked', 'skipped', 'pending'].includes(s.status) || (s.status === 'waiting' && gone(task.proof[s.n].url))).map(s => {
    const x = s.reason ? stop(s.reason) : { say: plain(run.result?.ended, 40) }, p = pullOf(task.proof[s.n].url);
    return { id: `s${s.n}`, q: noParen(s.title), title: s.title, context: stepContext(tree, task, s), r: [`第 ${at(s.n)} 步`, x.say, ['parked', 'waiting'].includes(s.status) ? prNow(p) : ''].filter(Boolean).join('，'), full: reasonText(s.reason), url: s.prUrl || null };
  }) : !moved && (o === 'parked' || o === 'time' || work.mine) ? [{ id: 'self', q: work.mine ? '这件活停掉了' : '这件活没有做成', r: [why.say, prNow(last)].filter(Boolean).join('，'), full: reasonText(run.detail), url: pulls[0]?.url ?? null }] : [];

  const you = spans.filter(s => s.a === 'you').length;
  const note = {};
  for (const a of ['claude', 'codex', 'antigravity']) {
    const bad = work.events.find(e => e.k === 'err' && e.a === a), n = back.filter(e => e.a === a).reduce((k, e) => k + e.n, 0);
    if (bad) note[a] = bad.nx ? `${bad.r}，${bad.nx.replace(/^换 /, '')}` : bad.r; else if (n) note[a] = `退回 ${n} 条${back.filter(e => e.a === a).every(passedAfter) ? '，修完通过' : ''}`;
  }
  // 每家名字下那行小字：只写有记录的。一件工程各家用掉多少额度，T3 和驿窗都没有记，不写
  const quota = { ...(you ? { you: `确认 ${you} 次` } : {}) };
  for (const a of ['claude', 'codex', 'antigravity']) if (work.events.some(e => e.k === 'err' && e.a === a && e.r === '额度用完')) quota[a] = '额度用完';
  const mergedAt = work.events.findLast(e => e.ti === '已合并')?.t ?? null;
  const changes = work.events.filter(e => e.handoff).map(e => ({ q: e.r + '，' + e.ti, full: e.full }));
  return {
    ...(work.modeLabel && { modeLabel: work.modeLabel }),
    wf: work.wfName, host: work.mode === 'host', t0: run.startedAt, t1: run.endedAt, st: moved ? (later(last) ? '后来合并了' : '已合并') : { unverified: '待核对', done: '已做完', parked: '没做成', owner: '等你定', time: '到点收工', stop: work.mine ? '你停掉的' : '被打断', fail: '没做成', review: '审完了', unknown: '没确认' }[o === 'owner' && !planOnly && task?.plan.length && !asking && !holds.some(x => x.kind !== 'tuned') ? 'parked' : o],
    c: ok ? 'ok' : moved || ['time', 'review'].includes(o) ? 'neu' : 'warn', ok, h, lead, full, fig: fig.slice(0, 3), gain, out,
    live: subs.some(s => s.merged) ? '已合并' : dev?.stray ? STRAY : landedNow ? (pulls.filter(inMain).every(later) ? (landedNow < pulls.length ? `后来合并了 ${landedNow} 个` : '后来合并了') : '已合并') : o === 'unknown' ? '合没合并没有记录' : dark ? '没查到合没合并' : '还没合并', liveAt: mergedAt, n: done,
    steps: (task ? [{ n: '拆解', from: run.startedAt }, ...work.steps.slice(1).map((s, i) => ({ n: noParen(s.n).length <= 6 ? noParen(s.n) : `第 ${i + 2} 步`, from: s.from }))] : work.steps).filter(s => s.from).map(s => [s.n, s.from]),
    miss: task && !task.plan.length ? ['拆解'] : task ? task.plan.filter(s => s.status !== 'done').map(s => noParen(s.title)) : ok || disputed ? dev.miss : o === 'review' ? DEV_NODES.slice(2) : [...new Set([stuckAt, ...dev.miss])].filter(n => !(dev.stray && n === '合并')), gaps: work.gaps,
    walked: disputed ? '执行记录待核对' : moved ? `当时停在${stuckAt}` : ok && done < total ? `${done} 步走完，${unseen}没有记录` : '',
    spans, note, quota, ...(unsplit && { unsplit }), pending: [...owners, ...pending], handled, aside, adjustments: task ? [...adjustmentRows(tree, at), ...changes] : changes,
    check: checkRows({ run, night, pulls, subs, verify, later, unknown: o === 'unknown' }), src: 'GitHub 和 T3 的记录', cmd: prs.length ? `gh pr diff ${pulls.at(-1).num} -R ${parsePrUrl(pulls.at(-1).url).full}` : '',
  };
}

// 独立核对：左边是工作流自己记的，右边是从 GitHub 现查的、或核对脚本单独算的。右边查不到、检查还在跑给 null，不算一致也不算对不上
function checkRows({ run, night, pulls, subs, verify, later, unknown }) {
  const rows = [];
  if (!pulls.length && subs.some(s => s.merged)) rows.push(['PR', '有合并记录，地址待核对', null]);
  for (const p of pulls) {
    const s = subs.find(x => x.url === p.url);
    const one = pulls.length === 1;
    rows.push([one ? 'PR' : `PR #${p.num}`, `#${p.num} ${s.merged || s.stray ? '已合并' : unknown ? '没有记录' : '没合并'}`, p.state ? `#${p.num} ${p.state === 'MERGED' && !later(p) ? '已合并' : '没合并'}` : null]);
    const m = s.ev.findLast(e => e.node === '主干检查');
    if (m) rows.push([one ? '主干检查' : `#${p.num} 主干检查`, m.ok ? '通过' : m.ti === '主干检查变红' ? '没通过' : '结果不明', { passing: '通过', failing: '没通过' }[p.main] ?? null]);
  }
  if (night && verify) {
    // 夜班派出的运行编号是 night-<日期>-<队列编号>，核对脚本按队列编号记
    const id = String(run.input?.id ?? '').replace(`night-${nightDateOf(night)}-`, '');
    const missing = new Set([...(id ? [`漏报已取条目 (${id})`, `漏报 skipped (${id})`] : []), `漏报子运行 (${run.runId})`]);
    const own = list(verify.reportComparison?.checks).filter(c => {
      const target = String(c.target ?? '');
      return missing.has(target) || id && target.startsWith(id) && !/^[\w-]/.test(target.slice(id.length));
    }), same = own.filter(c => c.status === '一致').length;
    // 早报一项一项比过，对得上的合成一行，对不上的逐条列出来
    if (same) rows.push(['早报', `${same} 处一致`, `${same} 处一致`]);
    for (const c of own.filter(x => x.status !== '一致')) {
      const name = missing.has(c.target) ? '漏报' : noParen(String(c.target).slice(id.length).replace(/\(run [0-9a-f]+\)/, ''));
      rows.push([name && name !== 'steps' ? `早报${name}` : '早报', '和记录一致', c.detail || c.status]);
    }
  }
  return rows;
}

// 正在跑的线程最近几条动作，翻成一行话，raw 是原来的命令；cls 是页面上的记号：now 正在做、warn 没成功
export function activityLine(item) {
  const cls = item.status === 'running' || item.status === 'in_progress' ? 'now' : item.exitCode ? 'warn' : '';
  if (item.type === 'file_change') return { text: `改 ${String(item.fileName ?? '').split('/').pop() || '文件'}`, cls };
  if (item.type === 'web_search') return { text: `查资料 ${brief(item.patterns?.[0] ?? '', 40)}`, cls };
  const cmd = String(item.input ?? '').replace(/^\/bin\/(zsh|bash|sh) -l?c\s+/, '').replace(/^(['"])([\s\S]*)\1$/, '$2').replace(/'"'"'/g, "'").trim();
  return { text: commandSay(cmd), raw: cmd.slice(0, 300), cls };
}

// 飞书私发的文字版报告
export function reportText(work) {
  const r = work.report;
  const lines = [`${r.st}｜${work.title}`, r.h.slice(r.h[0] === `${work.title}，` ? 1 : 0).join(''), r.lead];
  for (const [n, u, k, d] of r.fig) lines.push(`${k}：${n}${u ? ` ${u}` : ''}${d ? `（${d}）` : ''}`);
  const asks = r.pending.filter(p => !p.gone);
  if (r.doc) lines.push('', r.doc.open.length ? `${r.doc.checked}，还有 ${r.doc.open.length} 条没改好。` : `${r.doc.checked}${r.doc.why ? `：${r.doc.why}` : ''}。`, '全文在工作台的报告页。');
  if (asks.length) lines.push('', `等你定 ${asks.length} 件：`, ...asks.map((p, i) => `${i + 1}. ${p.q}${p.why ? `：${brief(p.why, 80)}` : ''}`), '到工作台的报告页里回。');
  if (r.aside.length) lines.push('', '放一边：', ...r.aside.map(a => `· ${a.q}${a.r ? `：${a.r}` : ''}`));
  return lines.filter((x, i, a) => x !== '' || a[i - 1] !== '').join('\n');
}
