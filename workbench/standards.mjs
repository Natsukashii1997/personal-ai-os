// 只在查看设置、使用模版或核对试跑时访问。每次变更独占一个序号，跨进程也不能覆盖已有记录。
import { hash, journal } from './journal.mjs';
import { ENGINE, FOOTER, labelOf } from './public/standard-plan.js';
import { composeStepTask, fixBudget, nextStep } from '../scripts/paios-lib.mjs';
import { buildWork, dispatchedText, taskSteps } from './works.mjs';
import { IMPLEMENTERS } from './public/workflows.js';

const builtIn = () => ({ number: 0, key: 'builtin', name: '内置版', implementer: 'claude', acceptance: '', note: '沿用工作台原有设置', trials: [] });
const series = () => ({ selected: 0, versions: [builtIn()] });
export const trialProof = p => hash([p.id, p.project, p.task, p.implementer, p.merge, p.autoloop]);
const matchesEngine = (kind, v) => !v.number || (v.engine === ENGINE[kind] && v.dev === ENGINE.dev);

export function createStandards({ dir, now, HttpError, readDb, validateTaskInput, github }) {
  const fail = (message, code = 'STANDARD_INVALID', status = 400) => { throw new HttpError(status, code, message); };
  const stale = () => fail('版本已变化，请重新打开设置或模版核对', 'STANDARD_CHANGED', 409);
  const invalid = () => fail('工作流版本记录不完整，请检查本机版本文件', 'STANDARD_DAMAGED', 500);
  function fields(body) {
    const text = (k, max, label, required = true) => {
      const value = body[k] ?? '';
      if (typeof value !== 'string' || (required && !value.trim()) || value.length > max || value.includes('\0')) fail(`请检查${label}（最多 ${max} 字）`);
      return value.trim();
    };
    if (!IMPLEMENTERS.includes(body.implementer)) fail('请选择首选执行方');
    const acceptance = text('acceptance', 1500, '验收要求', false);
    if (acceptance.includes(FOOTER) || acceptance.includes('\n\n常浩睡前答复：')) fail('验收要求不能包含派单分隔标记');
    return { name: text('name', 32, '版本名称'), implementer: body.implementer, note: text('note', 200, '改动说明'), acceptance };
  }

  // 记录带上前一条校验值。序号缺失、文件损坏或读不到都不能默认降回内置版。
  const selectedAt = new WeakMap();
  function apply(c, record) {
    const { event, checksum } = record;
    if (hash([c.revision, event]) !== checksum || !Object.hasOwn(ENGINE, event.workflow)) invalid();
    const flow = c[event.workflow], v = flow.versions.find(x => x.key === event.key);
    switch (event.type) {
      case 'save':
        flow.versions.push({ ...fields(event), number: flow.versions.length, key: checksum, engine: event.engine, dev: event.dev, at: event.at, trials: [] });
        break;
      case 'trial':
        if (!v?.number || v.verified) invalid();
        v.trials.push({ id: event.id, digest: event.digest, at: event.at });
        break;
      case 'verify':
        if (!v?.trials.some(t => t.id === event.id) || !event.runId) invalid();
        v.verified = { id: event.id, runId: event.runId, at: event.at };
        break;
      case 'select':
        if (!v || (v.number && !v.verified)) invalid();
        flow.selected = v.number;
        if (!selectedAt.has(flow)) selectedAt.set(flow, []);
        selectedAt.get(flow).push({ key: v.key, at: Date.parse(event.at) });
        break;
      default: invalid();
    }
    c.revision = checksum;
    c.count++;
  }
  const { read, append } = journal({ dir, now, apply, invalid, stale,
    initial: () => ({ dev: series(), task: series() }),
    writeError: () => fail('未能保存工作流版本，请检查本机存储后重新打开', 'STANDARD_WRITE', 500) });
  async function lookup(body, checkRevision = true) {
    const workflow = body?.workflow;
    if (!Object.hasOwn(ENGINE, workflow) || typeof workflow !== 'string') fail('请选择一次做完或分步推进');
    const catalog = await read(), flow = catalog[workflow];
    if (checkRevision && body.revision !== catalog.revision) stale();
    const v = flow.versions.find(x => x.key === body.standard);
    return { catalog, flow, workflow, v };
  }
  async function save(body) {
    const { catalog, workflow, flow, v } = await lookup(body);
    // 负责人在「负责人」页签选（#161）。没带执行方就沿用所复制的那一版，没有设置过负责人时派单还要用它
    const data = fields({ ...body, implementer: body.implementer ?? (v ?? flow.versions[flow.selected]).implementer });
    return append(catalog, { type: 'save', workflow, engine: ENGINE[workflow], dev: ENGINE.dev, ...data });
  }
  async function select(body) {
    const { catalog, workflow, flow, v } = await lookup(body);
    if (!v) stale();
    if (v.number && !v.verified) fail('试跑核对通过后才能选用', 'TRIAL_REQUIRED', 409);
    if (!matchesEngine(workflow, v)) stale();
    if (flow.selected === v.number) return catalog;
    return append(catalog, { type: 'select', workflow, key: v.key });
  }

  // 首选执行方和整段要求由服务端重建。客户端只能引用不可变版本，不能自己声明试跑成功。
  async function prepare(body, trial = false) {
    const input = await validateTaskInput(body);
    if (labelOf(input.id)) fail('该编号保留给工作流版本');
    if (body.standard === undefined && !trial) return input; // 旧入口及报告的接着做、撤回
    const { catalog, flow, workflow, v } = await lookup(body, false);
    if (!v || !matchesEngine(workflow, v) || (!trial && flow.selected !== v.number)) stale();
    if (trial && (!v.number || v.verified || !input.clientSuppliedId)) fail('请选择待试跑的版本和一件小任务');
    input.implementer = v.implementer;
    if (!trial) input.handoff = true;
    if (!v.number) return input;
    if (input.task.includes(FOOTER)) fail('任务中已有版本要求，请只填写本次任务');
    if (v.acceptance) input.task += FOOTER + v.acceptance;
    if (input.task.length > 20_000) fail('含验收要求的任务不能超过 20000 字');
    input.id = `${trial ? 'try' : 'std'}-${v.number}-${hash([workflow, v.key, input.id]).slice(0, 32)}`;
    if (trial) {
      const digest = trialProof({ ...input, merge: workflow === 'dev' ? true : undefined, autoloop: false });
      const previous = v.trials.find(t => t.id === input.id);
      if (previous && previous.digest !== digest) stale();
      input.preview = digest;
      input.reserve = async () => {
        if (body.confirm !== digest) fail('请先核对项目和试跑内容', 'PREVIEW_REQUIRED', 409);
        if (!previous) await append(catalog, { type: 'trial', workflow, key: v.key, id: input.id, digest });
      };
    }
    return input;
  }
  async function preview(body) {
    const { task, project, workflow, implementer, preview } = await prepare(body, true);
    return { task, project, workflow, implementer, preview };
  }
  // 用派出当时的依赖和剩余步骤计算预算，不能倒用最终结果。执行时仍允许按原规则换家。
  function checkChildren(tree, v) {
    const mismatch = () => fail('分步试跑的子任务正文、返修预算或执行设置不符', 'TRIAL_MISMATCH', 409);
    const text = dispatchedText(tree);
    if (!text) mismatch();
    let checked = 0;
    const plan = taskSteps(tree.run, tree.steps, tree.children, (steps, n, kid) => {
      const { next, steps: current } = nextStep(steps);
      const child = kid?.run, p = child?.input;
      if (next?.n !== n || child?.workflow !== 'paios-dev' || child.version !== v.dev ||
          p?.merge !== true || p.autoloop !== false || p.implementer !== tree.run.input.implementer ||
          p.resume != null || p.night != null || p.until != null || p.softUntil != null ||
          p.fixes !== fixBudget(current, n) || p.task !== composeStepTask(text, current, next, '')) mismatch();
      checked++;
    });
    if (!checked || checked !== tree.children.length || plan.length !== checked || plan.some(s => s.status !== 'done')) mismatch();
  }
  async function verify(body) {
    const { catalog, workflow, v } = await lookup(body);
    const trial = v?.trials.at(-1);
    if (!trial || trial.id !== body.id || v.verified || !matchesEngine(workflow, v)) stale();
    const tree = readDb(db => {
      const matches = db.dispatchRuns().filter(r => r.input?.id === trial.id);
      return matches.length === 1 && db.work(matches[0].runId);
    });
    if (!tree) fail('没有找到唯一的试跑记录，请到过程页核对', 'TRIAL_UNKNOWN', 409);
    const r = tree.run;
    if (r.parentRunId || r.workflow !== `paios-${workflow}` || r.version !== v.engine ||
        r.key !== `${workflow}/${trial.id}/` || trialProof(r.input) !== trial.digest ||
        [tree, ...tree.children].some(t => t.run.input?.handoff != null || t.run.input?.handoffRoot != null || t.run.input?.handoffUntil != null || t.steps.some(s => s.name.startsWith('relay-'))) ||
        ['resume', 'fixes', 'night', 'until', 'softUntil'].some(k => r.input[k] != null) ||
        (workflow !== 'task' && tree.children.length)) fail('试跑的项目、任务、版本或执行方不一致', 'TRIAL_MISMATCH', 409);
    const first = buildWork(tree);
    if (!first.report?.ok) fail(first.issues?.[0] || '试跑尚未完成或没通过，请查看工程报告', 'TRIAL_INCOMPLETE', 409);
    if (workflow === 'task') checkChildren(tree, v);
    const urls = first.art.prs.map(p => p.url);
    const prs = await github.prs(urls);
    if (!urls.length || urls.some(url => prs[url.toLowerCase()]?.state !== 'MERGED')) fail('尚未核实所有试跑改动都已合并，请稍后再核对', 'TRIAL_INCOMPLETE', 409);
    const work = buildWork(tree, { prs });
    if (r.status !== 'completed' || !r.endedAt || !work.report?.ok)
      fail(work.issues?.[0] || '试跑尚未完成或没通过，请查看工程报告', 'TRIAL_INCOMPLETE', 409);
    return append(catalog, { type: 'verify', workflow, key: v.key, id: trial.id, runId: r.runId });
  }
  // 只向本机对照提供选用历史。原版本接口和日志不增加字段。
  async function forComparisons() {
    const c = await read();
    for (const f of [c.dev, c.task]) f.selections = selectedAt.get(f) ?? [];
    return c;
  }
  return { read, save, select, prepare, preview, verify, forComparisons };
}
