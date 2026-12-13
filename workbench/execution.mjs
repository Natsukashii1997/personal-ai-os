// 仅重放持久化步骤，不依赖展示节点、模型摘要或 GitHub 此刻的状态。
// 缺证据与记录矛盾都需要核对，不能从缺记录推断当时违规。
const done = s => s?.status === 'completed' && Date.parse(s.startedAt) <= Date.parse(s.endedAt);
const before = (a, b) => Date.parse(a?.endedAt) <= Date.parse(b?.startedAt);
const phase = (s, pattern) => s.kind === 'agent' && pattern.test(s.name);
export const stepNo = run => Number(String(run.input?.id ?? run.key ?? '').match(/-s(\d+)\/?$/)?.[1] ?? 0);
export const mainCheck = steps => steps.findLast(s => /^main-check-\d+$/.test(s.name)
  || (s.name === 'revert-confirm' && s.result?.ok === true && s.result.ancestor === true && s.result.state === 'passing'));
export const mainState = s => done(s) ? (typeof s.result === 'string' ? s.result : s.result?.state) : null;

function devIssues({ run, steps }) {
  const issues = [];
  const review = steps.findLast(s => phase(s, /^review-\d+/));
  const edits = steps.filter(s => phase(s, /^(impl|fix)-/));
  const resumed = run.input?.resume?.touched;
  const authors = [...(Array.isArray(resumed) ? resumed : []), ...edits.map(s => s.who)];
  const merge = steps.findLast(s => /^merge(-executor)?$/.test(s.name));
  const final = steps.findLast(s => s.name === 'merged-verify-final');
  const main = mainCheck(steps);
  if (!review) issues.push('缺少审查记录');
  else {
    if (!done(review) || review.result?.verdict !== 'pass') issues.push('最后一轮审查未确认通过');
    if (!authors.length || !authors.every(Boolean) || !review.who) issues.push('执行或审查方身份不明');
    else if (authors.includes(review.who)) issues.push('最后一轮不是独立审查');
    if (edits.some(s => !before(s, review)) || !before(review, merge ?? final)) issues.push('改动、审查与合并顺序待核对');
    const round = review.name.split('-')[1];
    const head = steps.find(s => s.name === 'head-' + round);
    const pre = steps.find(s => s.name === 'pre-merge-' + round);
    const versions = [head?.result?.sha, pre?.result?.info?.sha, final?.result?.sha];
    if (new Set(versions.filter(Boolean)).size > 1) issues.push('受审与合入的版本不一致');
    else if (![head, pre, final].every(done) || !versions.every(x => /^[a-f0-9]{40}$/.test(x))
        || head.result?.ok !== true || pre.result?.info?.ok !== true || final.result?.ok !== true
        || final.result.state !== 'MERGED') issues.push('版本记录不全');
    else if (!before(head, review) || !before(review, pre) || !before(pre, merge ?? final)
        || (merge && !before(merge, final))) issues.push('版本核对顺序不符');
  }
  if (!main) issues.push('缺少主干检查记录');
  else {
    if (!before(final ?? merge, main)) issues.push('合并与主干检查顺序待核对');
    const state = mainState(main);
    if (['red', 'failing'].includes(state)) issues.push('主干检查没通过');
    else if (!['green', 'passing'].includes(state) || /结果不明|夜班已停班/.test(run.result?.merged)) issues.push('主干检查结果不明');
  }
  return issues;
}

// 分步推进按实际派出的编号串起来。改过计划允许跳号，不能给同一步认两份结果。
export function deliveryIssues(tree, plan) {
  const { run, steps, children } = tree;
  if (run.workflow === 'paios-dev') return devIssues(tree);
  const issues = [];
  const split = steps.findLast(s => phase(s, /^plan/) && done(s) && s.result?.steps?.length);
  const answer = steps.findLast(s => s.kind === 'ask' && /^ask-plan-ok-/.test(s.name));
  const confirm = run.version >= 3 && run.input?.autoloop === false;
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
      if (!before(previous, call) || !before(previous, child.run)) issues.push(prefix + '启动顺序不符');
      if ([item.prUrl, call.result.value?.prUrl].some(url => url && url !== child.run.result?.prUrl)) issues.push(prefix + '改动编号不一致');
      issues.push(...devIssues(child).map(x => prefix + x));
    }
    previous = call;
    seen.add(item.n);
  }
  if (children.some(c => !seen.has(stepNo(c.run))) || steps.some(s => /^step-\d+$/.test(s.name) && !seen.has(Number(s.name.slice(5))))) issues.push('有子任务未列入报告');
  return issues;
}
