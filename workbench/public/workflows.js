// 工作流清单：只列 T3 里真注册了、能开工的（服务端 WORKFLOW_BY_KIND），步骤照真实执行画（standard-plan.js 的 plan，tests/honest-ui.test.mjs 对账）。
// 定稿 docs/design/workbench-home-b/index.html 的 WORKFLOWS 是同一份，② 设置页和 ③ 排队页照它画。
// flow 是从左到右的列，同一列多个节点表示并行，a 是执行方，d 是一句话职责；cps 是确认点：after 指在第几列之后停下。
// 另有四条没接上的模版 2027-01-02 从页面拿掉（#192）。「只交报告」是同一天新接上的（#196）。
export const WORKFLOWS = [
  { id: 'dev', name: '一次做完', slug: 'paios-dev', tag: '开发', pinned: true, use: '一天内做得完的单线改动',
    flow: [
      [{ t: '实现', a: 'claude', d: '按需求写代码并补单测' }],
      [{ t: '审查', a: 'codex', d: '由没改过代码的一方独立审查' }],
      [{ t: '合并', a: 'sys', d: '审查和检查都通过才合并' }],
      [{ t: '主干检查', a: 'sys', d: '等合并后的主干检查出结果' }],
    ],
    cps: [] },
  { id: 'task', name: '分步推进', slug: 'paios-task', tag: '分步', pinned: true, use: '大需求拆开，一步一步做',
    flow: [
      [{ t: '拆解', a: 'claude', d: '拆成几步，写清每步怎么验收' }],
      [{ t: '实现', a: 'claude', d: '每步单独写代码、开 PR' }],
      [{ t: '审查', a: 'codex', d: '由没改过代码的一方独立审查' }],
      [{ t: '合并', a: 'sys', d: '这一步通过才合并' }],
      [{ t: '主干检查', a: 'sys', d: '等合并后的主干检查出结果' }],
      [{ t: '进度核对', a: 'claude', d: '复核剩下的步骤，再开始下一步' }],
    ],
    cps: [{ after: 0, t: '拆解后', ask: '看怎么拆，定做不做' }] },
  { id: 'report', name: '只交报告', slug: 'paios-report', tag: '报告', pinned: true, use: '调研和评审，不改代码',
    flow: [
      [{ t: '写报告', a: 'claude', d: '读项目写结论，每条带出处' }],
      [{ t: '核对', a: 'codex', d: '由没写过的一方照原件核对' }],
      [{ t: '交回', a: 'sys', d: '不开 PR，全文在报告页' }],
    ],
    cps: [] },
];
export const WORKFLOW_BY_ID = Object.fromEntries(WORKFLOWS.map(w => [w.id, w]));
// ③ 排队页那张「会这样走」
export const PLAN_STEPS = Object.fromEntries(WORKFLOWS.map(w => [w.id, w.flow.map(f => ({ n: f[0].t, who: f.map(x => x.a) }))]));
// 用时只写真实做完过的中位数（服务端 etas，不足三件是空的）
export const etaSay = eta => (eta ? `约 ${eta} 分钟` : '还没有用时记录');

export const IMPLEMENTERS = ['claude', 'codex', 'antigravity'];
// 提问里选了这些，工作流要一句理由才往下走（workflows/paios.ts 按它重做、重拆）
export const NEED_REASON = { 换个做法: '写一句你想怎么做', 再拆一次: '写一句哪里拆得不对' };
// 「再拆一次」在页面上点了就生效，不用写，替他带上这一句
export const RESPLIT = '常浩在工作台点了「再拆一次」，没有写具体哪里不对：重新读一遍任务说明，换一种拆法';
// 答复发出去了、但回读时问题还在：不说已经送到
export const UNSURE = '答复发出去了，T3 还没确认收到，过一会儿再看一眼';

// 推荐可能是一个选项的显示名、值，也可能是一段说明。后一种只认明确的「按推荐」动作。
export function recommendedChoice(choices, rec) {
  if (!Array.isArray(choices) || typeof rec !== 'string' || !rec.trim()) return null;
  const matches = choices.filter(c => c.label === rec || c.value === rec);
  const options = matches.length ? matches : choices.filter(c => c.value === '按推荐');
  if (options.length !== 1 || NEED_REASON[options[0].value]) return null;
  return options[0].value;
}
