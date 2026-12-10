// 工作流清单：只列 T3 里真实存在的（workflows/paios.ts），② 设置页的流程图、③ 过程页的步骤对照、服务端都读这一份。
// flow 从左到右一列一步，a 是谁做：impl 选定的实现方、review 审查方（不和实现方同一家）、plan 拆解的那家（和实现方同一家）、sys 工作台。
// cps 是固定确认点：after 指在第几列之后停下等常浩；loop 是回头再走的回路。
export const WORKFLOWS = [
  {
    id: 'dev', name: '一次做完', slug: 'paios-dev', use: '一天内做得完的单线改动',
    flow: [[{ t: '实现', a: 'impl' }], [{ t: '审查', a: 'review' }], [{ t: '合并', a: 'sys' }], [{ t: '主干检查', a: 'sys' }]],
    cps: [],
  },
  {
    id: 'task', name: '分步推进', slug: 'paios-task', use: '大需求先拆成几步，一步一个 PR',
    flow: [[{ t: '拆解', a: 'plan' }], [{ t: '实现', a: 'impl' }], [{ t: '审查', a: 'review' }], [{ t: '合并与检查', a: 'sys' }]],
    cps: [{ after: 0, t: '拆解后', ask: '看怎么拆，定做不做' }], loop: { from: 3, to: 1, label: '每一步走一遍，直到做完' },
  },
];
export const WORKFLOW_BY_ID = Object.fromEntries(WORKFLOWS.map(w => [w.id, w]));

// 审查方按固定顺序挑第一个没动过手的（workflows/paios.ts 的 REVIEW_ORDER）
export const REVIEW_ORDER = ['codex', 'claude', 'antigravity'];
export const IMPLEMENTERS = ['claude', 'codex', 'antigravity'];
export const whoDoes = (role, implementer) => role === 'sys' ? 'sys'
  : role === 'review' ? REVIEW_ORDER.find(x => x !== implementer)
    : implementer;
// 提问里选了这些要写一句理由才答得出去（workflows/paios.ts 按它重做、重拆）
export const NEED_REASON = { 换个做法: '写一句你想怎么做', 再拆一次: '写一句哪里拆得不对' };
// 答复发出去了、但回读时问题还在：不说已经送到
export const UNSURE = '答复发出去了，T3 还没确认收到，过一会儿再看一眼';
