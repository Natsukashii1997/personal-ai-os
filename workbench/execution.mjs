// 仅重放持久化步骤，不依赖展示节点、模型摘要或 GitHub 此刻的状态。
// 缺证据与记录矛盾都需要核对，不能从缺记录推断当时违规。
import { parseRoles, rolePicks, tookPart } from '../scripts/paios-lib.mjs';
import { handoffEvidence } from './handoff-evidence.mjs';

const done = s => s?.status === 'completed' && Date.parse(s.startedAt) <= Date.parse(s.endedAt);
const before = (a, b) => Date.parse(a?.endedAt) <= Date.parse(b?.startedAt);
const phase = (s, pattern) => s.kind === 'agent' && pattern.test(s.name);
export const stepNo = run => Number(String(run.input?.id ?? run.key ?? '').match(/-s(\d+)\/?$/)?.[1] ?? 0);
export const mainCheck = steps => steps.findLast(s => /^main-check-\d+$/.test(s.name)
  || (s.name === 'revert-confirm' && s.result?.ok === true && s.result.ancestor === true && s.result.state === 'passing'));
export const mainState = s => done(s) ? (typeof s.result === 'string' ? s.result : s.result?.state) : null;

// 最后一轮是不是自己审自己。按负责人设置派的看型号（#165）：同一家的另一个型号写的可以审。
// 认设置的顺序和引擎一样：第 8 版起才有；锁定的只认输入里那份，否则只认 roles 步骤那份。没有、不合规、接着做之前动过的，同一家就算
export function selfReviewed({ run, steps }, who, authors, prior) {
  const used = !(run.version >= 8) ? null : run.input?.rolesLocked ? run.input.roles : steps.find(s => s.name === 'roles' && done(s))?.result?.roles;
  const { roles } = parseRoles(JSON.stringify({ version: 1, roles: used ?? null }));
  const pick = roles && rolePicks(roles, 'review').find(x => x.who === who);
  return pick ? tookPart(roles, pick, authors, prior) : [...prior, ...authors].includes(who);
}

// 展示和核对用同一组地址，仓库和编号都算身份，不能只比 PR 号。
export function prUrlOf(url) {
  const m = String(url ?? '').trim().match(/^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/([1-9]\d*)(?=$|[/?#])/);
  return m && ![m[1], m[2]].some(x => x === '.' || x === '..') ? m[0] : '';
}
export function pullReferences({ run, steps, refs = [] }) {
  const results = steps.filter(s => phase(s, /^(impl|fix)-/) || /^checks-\d+-\d+$/.test(s.name))
    .map(s => s.kind === 'agent' ? s.result?.prUrl : s.result?.url);
  return [run.result?.prUrl, ...refs.map(r => r.url).reverse(), ...results.reverse(), run.input?.resume?.url];
}
export function pullSources(tree) {
  return pullReferences(tree).map(prUrlOf).filter(Boolean);
}
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);

function checkedBeforeMerge(steps, review, round, pre, merge) {
  // 外部已经合入的路径没有执行器步骤，不能拿检查缺席推断执行器放行。
  if (!merge) return pre?.result?.info?.state === 'MERGED';
  const check = steps.findLast(s => /^checks-\d+-\d+$/.test(s.name) && s.name.split('-')[1] === round);
  return done(check) && check.result?.state === 'open' && check.result.checks === 'passing'
    && pre?.result?.info?.state === 'OPEN' && before(review, check) && before(check, pre) && before(pre, merge);
}

export function checkedMainCommit(steps, final, main) {
  const read = steps.findLast(s => /^main-sha-\d+$/.test(s.name));
  const poll = steps.findLast(s => /^main-check-\d+$/.test(s.name));
  if (!done(read) || !sha(read.result) || read.result !== final?.result?.mergeSha
      || !before(final, read) || !done(poll) || !before(read, poll)) return false;
  if (main.name !== 'revert-confirm') return true;
  // 复查允许主干已有新提交，但必须确认包含原合并提交，且该主干提交已转绿。
  return mainState(poll) === 'failing' && before(poll, main) && sha(main.result.head)
    && main.result.ok === true && main.result.ancestor === true && mainState(main) === 'passing';
}

function devIssues(tree) {
  const { run, steps } = tree;
  const issues = [];
  const review = steps.findLast(s => phase(s, /^review-\d+/));
  const edits = steps.filter(s => phase(s, /^(impl|fix)-/));
  const resumed = run.input?.resume?.touched;
  const prior = Array.isArray(resumed) ? resumed : [], hands = edits.map(s => s.who), authors = [...prior, ...hands];
  const merge = steps.findLast(s => /^merge(-executor)?$/.test(s.name));
  const final = steps.findLast(s => s.name === 'merged-verify-final');
  const main = mainCheck(steps);
  if (!review) issues.push('缺少审查记录');
  else {
    if (!done(review) || review.result?.verdict !== 'pass') issues.push('最后一轮审查未确认通过');
    if (!authors.length || !authors.every(Boolean) || !review.who) issues.push('执行或审查方身份不明');
    else if (selfReviewed(tree, review.who, hands, prior)) issues.push('最后一轮不是独立审查');
    if (edits.some(s => !before(s, review)) || !before(review, merge ?? final)) issues.push('改动、审查与合并顺序待核对');
    const round = review.name.split('-')[1];
    const head = steps.find(s => s.name === 'head-' + round);
    const pre = steps.find(s => s.name === 'pre-merge-' + round);
    // 第 3、4 版只有 checks，没有逐轮的 pre-merge 记录。
    if (!(run.version < 5) && !checkedBeforeMerge(steps, review, round, pre, merge)) issues.push('合并前检查缺失、顺序不符或未通过');
    const versions = [head?.result?.sha, pre?.result?.info?.sha, final?.result?.sha];
    if (new Set(versions.filter(Boolean)).size > 1) issues.push('受审与合入的版本不一致');
    else if (![head, pre, final].every(done) || !versions.every(sha)
        || head.result?.ok !== true || pre.result?.info?.ok !== true || final.result?.ok !== true
        || final.result.state !== 'MERGED') issues.push('版本记录不全');
    else if (!before(head, review) || !before(review, pre) || !before(pre, merge ?? final)
        || (merge && !before(merge, final))) issues.push('版本核对顺序不符');
  }
  if (!main) issues.push('缺少主干检查记录');
  else {
    if (!before(final ?? merge, main)) issues.push('合并与主干检查顺序待核对');
    if (!(run.version < 5) && !checkedMainCommit(steps, final, main)) issues.push('主干检查与合并提交未能对上');
    const state = mainState(main);
    if (['red', 'failing'].includes(state)) issues.push('主干检查没通过');
    else if (!['green', 'passing'].includes(state) || /结果不明|夜班已停班/.test(run.result?.merged)) issues.push('主干检查结果不明');
  }
  const urls = new Set(pullSources(tree).map(s => s.toLowerCase()));
  if (urls.size !== 1) issues.push(urls.size ? '改动地址互相冲突' : '缺少可核对的改动地址');
  return issues;
}

// T3 的 step-N 是等待，实际派出动作是 step-N/start，返回子运行编号。
// 历史库中子运行会早于等待登记，须核对派出、子运行、等待结束的时序。
export function childIssue(parent, child, n, previous, call) {
  const starts = parent.steps.filter(s => s.name === call.name + '/start');
  const [start] = starts;
  const { run } = parent;
  const id = run.input?.id + '-s' + n;
  if (starts.length !== 1 || !run.input?.id || !run.input.project || !run.runId || !child.runId || !done(start)
      || start.result !== child.runId || child.parentRunId !== run.runId || child.parentWait !== call.name
      || child.input?.id !== id || child.key !== 'dev/' + id + '/' || child.input.project !== run.input.project) {
    return '子任务归属待核对';
  }
  if (!before(previous, start) || !before(start, call) || Date.parse(start.startedAt) > Date.parse(child.startedAt)
      || Date.parse(child.startedAt) > Date.parse(start.endedAt) || Date.parse(child.endedAt) > Date.parse(call.endedAt)) return '启动或结束顺序不符';
  return '';
}

// 分步推进按实际派出的编号串起来。改过计划允许跳号，不能给同一步认两份结果。
export function deliveryIssues(tree, plan, handoff = handoffEvidence(tree)) {
  const { run, steps, children } = tree;
  const issues = handoff?.issue ? [handoff.issue] : [];
  if (run.workflow === 'paios-dev') return issues.concat(devIssues(tree));
  const split = steps.findLast(s => phase(s, /^plan/) && done(s) && s.result?.steps?.length);
  const answer = steps.findLast(s => s.kind === 'ask' && /^ask-plan-ok-/.test(s.name));
  const confirm = handoff ? handoff.confirm?.host === false : run.version >= 3 && run.input?.autoloop === false;
  if (!plan.length || !split) issues.push('拆解记录不全');
  if (confirm && (!done(answer) || answer.result?.choice !== '按这个拆' || !before(split, answer))) issues.push('没有确认最终拆法的记录');
  let previous = confirm ? answer : split;
  const seen = new Set();
  for (const [i, item] of plan.entries()) {
    const kids = children.filter(c => stepNo(c.run) === item.n);
    const child = kids[0];
    const calls = steps.filter(s => s.name === 'step-' + item.n);
    const call = calls[0];
    const prefix = '第 ' + (i + 2) + ' 步';
    if (item.status !== 'done') issues.push(prefix + '未确认完成');
    else if (seen.has(item.n) || kids.length > 1 || calls.length > 1) issues.push(prefix + '记录重复');
    else if (!child || !done(child.run) || child.run.workflow !== 'paios-dev' || !done(call) || call.result?.outcome !== 'completed') issues.push(prefix + '子任务完成记录不全');
    else {
      const issue = childIssue(tree, child.run, item.n, previous, call);
      if (issue) issues.push(prefix + issue);
      const pr = pullSources(child)[0]?.toLowerCase();
      if ([item.prUrl, call.result.value?.prUrl].some(url => url && prUrlOf(url).toLowerCase() !== pr)) issues.push(prefix + '改动编号不一致');
      issues.push(...devIssues(child).map(x => prefix + x));
    }
    previous = call;
    seen.add(item.n);
  }
  if (children.some(c => !seen.has(stepNo(c.run))) || steps.some(s => /^step-\d+(?:\/start)?$/.test(s.name) && !seen.has(Number(s.name.split(/[-/]/)[1])))) issues.push('有子任务未列入报告');
  return issues;
}
