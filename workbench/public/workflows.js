// 工作流清单：名字、说明、流程图和确认点都是定稿里的原样（docs/design/workbench-home-b/index.html 的 WORKFLOWS），② 设置页和 ③ 排队页照它画。
// T3 里真实注册的只有 dev、task 两条（服务端 WORKFLOW_BY_KIND），别的点开始会如实说还没有。
// 和定稿不同的只有常浩 2026-12-10 定的：没有「合并前」这个确认点。
// flow 是从左到右的列，同一列多个节点表示并行，a 是执行方；cps 是确认点：after 指在第几列之后停下；loop 是没通过时退回的回路。
export const WORKFLOWS = [
  { id: 'dev', name: '一次做完', slug: 'paios-dev', eta: '约 25 分钟', tag: '开发', pinned: true, use: '一天内做得完的单线改动',
    flow: [[{ t: '实现', a: 'claude' }], [{ t: '审查', a: 'codex' }], [{ t: '合并', a: 'sys' }], [{ t: '主干检查', a: 'sys' }]],
    cps: [] },
  { id: 'task', name: '分步推进', slug: 'paios-task', eta: '约 45 分钟', tag: '并行', pinned: true, use: '大需求拆开，几条线同时做',
    flow: [[{ t: '拆解', a: 'claude' }], [{ t: '方案评审', a: 'gpt' }], [{ t: '接口线', a: 'claude' }, { t: '界面线', a: 'antigravity' }], [{ t: '汇合审查', a: 'codex' }], [{ t: '合并', a: 'sys' }], [{ t: '主干检查', a: 'sys' }]],
    cps: [{ after: 0, t: '拆解后', ask: '看怎么拆，定做不做' }] },
  { id: 'research', name: '调研与方案', slug: 'paios-research', eta: '约 15 分钟', tag: '调研', pinned: false, use: '多方查证、互相反驳后给方案',
    flow: [[{ t: '代码库', a: 'claude' }, { t: '文档检索', a: 'claude' }, { t: '外部基准', a: 'gpt' }], [{ t: '交叉反驳', a: 'gpt' }], [{ t: '决策简报', a: 'claude' }]],
    cps: [{ after: 2, t: '定稿前', ask: '看结论和依据' }] },
  { id: 'hotfix', name: '紧急修 Bug', slug: 'paios-fix', eta: '约 12 分钟', tag: '开发', pinned: false, use: '先复现再修，只动必要的地方',
    flow: [[{ t: '复现定位', a: 'claude' }], [{ t: '最小修复', a: 'claude' }], [{ t: '回归验证', a: 'codex' }]], loop: { from: 2, to: 1, label: '没通过就退回' },
    cps: [{ after: 2, t: '合并前', ask: '看回归结果' }] },
  { id: 'ui', name: '界面精修与验收', slug: 'paios-ui', eta: '约 30 分钟', tag: '开发', pinned: false, use: '两种宽度截图，逐处比对齐',
    flow: [[{ t: '改稿', a: 'antigravity' }], [{ t: '1440 截图', a: 'antigravity' }, { t: '1280 截图', a: 'antigravity' }], [{ t: '对齐终检', a: 'codex' }]],
    cps: [{ after: 2, t: '放行前', ask: '看两种宽度的截图' }] },
  { id: 'sweep', name: '规则与清理巡检', slug: 'paios-sweep', eta: '约 8 分钟', tag: '自动运维', pinned: false, use: '清点旧工作区和失效的任务',
    flow: [[{ t: '旧工作区', a: 'sys' }, { t: '失效任务', a: 'sys' }, { t: '定时脚本', a: 'sys' }], [{ t: '健康汇总', a: 'claude' }], [{ t: '出摘要', a: 'sys' }]],
    cps: [] },
];
export const WORKFLOW_BY_ID = Object.fromEntries(WORKFLOWS.map(w => [w.id, w]));
// ③ 排队页那张「今晚会这样走」：分步推进把并行的两条线写成一步「实现」，「汇合审查」写成「审查」
export const PLAN_STEPS = {
  dev: WORKFLOW_BY_ID.dev.flow.map(f => ({ n: f[0].t, who: f.map(x => x.a) })),
  task: [{ n: '拆解', who: ['claude'] }, { n: '方案评审', who: ['gpt'] }, { n: '实现', who: ['claude', 'antigravity'] }, { n: '审查', who: ['codex'] }, { n: '合并', who: ['sys'] }, { n: '主干检查', who: ['sys'] }],
};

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
