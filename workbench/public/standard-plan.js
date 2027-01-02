// 个人版只附加验收要求，执行方沿用所复制的那一版，换人在「负责人」页签。授权、替补和审查独立性仍由 T3 工作流决定。
export const ENGINE = { dev: 8, task: 3 };
export const FOOTER = '\n\n【本版验收要求】\n';
export function plan(kind, implementer) {
  const reviewer = implementer === 'codex' ? 'claude' : 'codex';
  const steps = [
    { t: '实现', a: implementer, output: '提交改动并开 PR' },
    { t: '审查', a: reviewer, output: '由没改过代码的一方独立审查' },
    { t: '合并', a: 'sys', output: '核对审查、版本和检查结果，按原授权合并' },
    { t: '主干检查', a: 'sys', output: '核对合并提交的检查结果' },
  ];
  if (kind === 'dev') return steps;
  if (kind === 'report') return [
    { t: '写报告', a: implementer, output: '写出结论和出处' },
    { t: '核对', a: reviewer, output: '照原件核对，没过退回改一次' },
    { t: '交回', a: 'sys', output: '交回报告全文，不开 PR' },
  ];
  return [
    { t: '拆解', a: implementer, output: '列出步骤和验收条件，在场时等你确认' },
    ...steps,
    { t: '进度核对', a: implementer, output: '每步结束复核剩余计划，再推进下一步' },
  ];
}

// 负责人设置（#163）：每一步归哪个环节。crew 是 /api/state 的 roles，没设置过是 null，照默认画；系统步骤不归它管
const ROLE = { 拆解: 'plan', 进度核对: 'plan', 实现: 'impl', 审查: 'review', 写报告: 'impl', 核对: 'review' };
export const byCrew = (step, agent, crew) => crew?.[ROLE[step]] ?? agent;

// 同一编号进入夜班后多一层日期和 q-。显示用派出时的版本，绝不拿今天的默认版补历史。
export function labelOf(id) {
  const m = /^(?:night-\d{4}-\d\d-\d\d-q-)?(std|try)-([1-9]\d*)-[a-f0-9]{32}$/.exec(id);
  return m ? `${m[1] === 'try' ? '试跑 ' : ''}第 ${m[2]} 版` : '';
}
export function originalTask(item) {
  const task = item?.task;
  if (!labelOf(item?.id) || typeof task !== 'string') return task;
  const from = task.indexOf(FOOTER);
  if (from < 0) return task;
  const answers = task.indexOf('\n\n常浩睡前答复：', from + FOOTER.length);
  return task.slice(0, from) + (answers < 0 ? '' : task.slice(answers));
}

// 推荐来的任务改过字以后，还是不是那一件（#192）。拿不准就当还是：说明带着看得见、去得掉，悄悄丢了他不知道；
// 但换成一段不相干的长说明要认得出来：字一多，一半的字碰巧按顺序出现很常见，所以「一半的字对得上」只用在两句长短差不多、又是短标题的时候
export function sameTask(was, now) {
  if (!now) return false;
  const n = Math.min(6, was.length);
  for (let i = 0; i + n <= was.length; i += 1) if (now.includes(was.slice(i, i + n))) return true;
  if (was.length > 60 || now.length > Math.max(12, was.length * 2)) return false;
  let row = new Array(now.length + 1).fill(0);
  for (const x of was) { const next = [0]; for (let j = 0; j < now.length; j += 1) next.push(x === now[j] ? row[j] + 1 : Math.max(row[j + 1], next[j])); row = next; }
  return row.at(-1) * 2 >= Math.min(was.length, now.length);
}
