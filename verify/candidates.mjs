// 只读本机原件，结果仅写标准输出。无网络、派发、通知和日志写入。
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { readT3 } from '../workbench/t3-db.mjs';
import { createGoals } from '../workbench/goals.mjs';
import { createThinking } from '../workbench/thinking.mjs';
import { createMarks } from '../workbench/marks.mjs';
import { candidateReport } from '../workbench/candidate-cases.mjs';

class ReadError extends Error {
  constructor(status, code, message) { super(message); this.code = code; }
}
export async function readCandidates({ homeDir = homedir(), now = () => new Date(),
  dir = join(homeDir, 'Library/Application Support/personal-ai-os/workbench'),
  file = join(homeDir, '.t3/userdata/statev2.sqlite'), readDb = fn => readT3(file, fn),
} = {}) {
  // 在 A2 自己读取时保留同一快照。限定只读能力，既不重查 T3，也不为此改变原工作台路径。
  let snapshot;
  const capture = fn => readDb(db => fn({
    costs(options) {
      if (snapshot || !options?.forGoals) throw new Error('目标快照读取不一致');
      snapshot = db.costs(options);
      return snapshot;
    },
  }));
  const goals = createGoals({ dir: join(dir, 'goals'), now, readDb: capture, HttpError: ReadError,
    marks: createMarks(join(dir, 'marks.json')),
    thinking: createThinking({ dir: join(dir, 'thinking'), homeDir, now, HttpError: ReadError }) });
  const view = await goals.list();
  return candidateReport(view, snapshot);
}

const trackName = { flow: '工作流', host: '托管' };
const workflow = { dev: '一次做完', task: '分步推进', thinking: '思维评审' };
const mode = { mixed: '中途交接', night: '夜班', host: '托管', on: '在场' };
const refs = c => c.items?.filter(i => i.pr).map(i => '#' + i.pr).join('、') || c.goal.slice(0, 12);
function observation(c, x) {
  if (c.rule === 'stop') {
    const actions = x.changes.map(h => h.action).join('、') || '无中途交接';
    return actions + '，实际答复 ' + x.answers + ' 次。停点是否可避免待核对。';
  }
  if (c.rule === 'rework') {
    const clues = { original: '原验收遗漏', introduced: '返修新增', environment: '环境', unknown: '未分清' };
    const counts = Object.entries(clues).map(([key, name]) => name + ' ' + x.returns.filter(s => s.clue === key).length);
    return '退回文字线索（未证实）为' + counts.join('、') + '。';
  }
  if (c.rule === 'checks') {
    const t = x.checks;
    const ms = v => v === null ? '未知' : v + ' 毫秒';
    return '未知 ' + t.unknown + ' 次，等待跨度 ' + ms(t.waitMs) + '，查询 ' + ms(t.queryMs) + '，设备休眠和实际检查时长未知。';
  }
  if (c.rule === 'blocked') return (x.blocks.some(b => b.clue === 'quota') ? '有额度提示' : '原因待查') + '，没有据此重派。';
  return '核对原评审及补证依据。';
}

export function describeCandidates(report) {
  const { coverage, total, affected, exceptions, gaps, cards, primary } = report;
  const lines = ['# 哪些工作方法值得验证', '',
    '核对 ' + coverage.goals + ' 件目标，' + coverage.eligible + ' 件可用于找线索，' + coverage.excluded + ' 件单列。',
    coverage.totalRuns + ' 次运行共 ' + total.agents + ' 个执行步骤。两类线索合计涉及 ' +
      coverage.affected + ' 件目标、' + affected.agents + ' 步，已去重。',
    '候选只供核对，未改变工作流。不同候选可引用同一件目标，投入不能相加，可避免的次数和净收益尚未知。', ''];
  if (exceptions.length) {
    lines.push('## 优先核对的质量与权限线索', '');
    for (const e of exceptions) lines.push('- ' + [e.reason, e.run, e.step].filter(Boolean).join(' · '));
    lines.push('');
  }
  for (const [track, name] of Object.entries(trackName)) {
    const c = cards.find(c => c.key === primary[track]);
    if (!c) { lines.push('## ' + name + '暂缺可核对的触发证据', ''); continue; }
    const s = c.scope;
    lines.push('## ' + name + ' · ' + c.failure, '',
      [workflow[s.kind], s.version, '引擎 ' + s.engine, mode[s.host], s.project?.slice(0, 10)].filter(Boolean).join(' · '),
      '受影响 ' + c.count + ' 件，同范围另有 ' + c.other.length + ' 件未触发。', '');
    for (const x of c.cases) {
      const text = x.items ? '交齐 ' + x.items.filter(i => i.done).length + '/' + x.items.length +
        ' 项，退回 ' + x.cost.returned + ' 次，返修 ' + x.cost.fixes + ' 步，续办投入 ' + x.resume.agents + ' 步'
        : '评审 ' + x.rounds + ' 轮，' + x.points + ' 条意见';
      lines.push('- ' + refs(x) + ' · ' + text + '。' + observation(c, x));
    }
    lines.push('', '**只改一项**　' + c.change, '', '**另一种解释**　' + c.alternative,
      '', '**预期收益**　' + c.benefit, '', '**怎样验证**　' + c.verify + c.until,
      '', '**停止条件**　' + c.counter, '', '**怎样恢复**　' + c.restore, '');
  }
  lines.push('## 全部线索', '');
  for (const c of cards) {
    lines.push('- ' + c.failure + ' · ' + c.cases.map(refs).join('、') + ' · ' + c.key.slice(0, 12));
    if (['blocked', 'checks'].includes(c.rule)) for (const x of c.cases)
      lines.push('  - ' + refs(x) + ' · ' + observation(c, x));
  }
  lines.push('', '## 单列和待分析的记录', '');
  for (const [reason, items] of Map.groupBy(gaps, g => g.reason)) lines.push('- ' + reason + '　' + items.length + ' 条');
  lines.push('', '原件位置、证据指纹和其余候选的完整核对办法见同一命令的 --json 输出。');
  return lines.join('\n');
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await readCandidates();
    console.log(process.argv.includes('--json') ? JSON.stringify(result) : describeCandidates(result));
  } catch (err) {
    console.error(err instanceof ReadError ? err.message : '未能完整读取本机记录，请核对原件');
    process.exitCode = 1;
  }
}
