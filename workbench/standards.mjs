// 只在查看设置、使用模版或核对试跑时访问。每次变更独占一个序号，跨进程也不能覆盖已有记录。
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ENGINE, FOOTER, labelOf } from './public/standard-plan.js';
import { IMPLEMENTERS } from './public/workflows.js';

const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const builtIn = () => ({ number: 0, key: 'builtin', name: '内置版', implementer: 'claude', acceptance: '', note: '沿用工作台原有设置', trials: [] });
const series = () => ({ selected: 0, versions: [builtIn()] });
const proof = p => hash([p.id, p.project, p.task, p.implementer, p.merge, p.autoloop]);
const matchesEngine = (kind, v) => !v.number || (v.engine === ENGINE[kind] && v.dev === ENGINE.dev);

export function createStandards({ dir, now, HttpError, readDb, validateTaskInput, buildWork, github }) {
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
        break;
      default: invalid();
    }
    c.revision = checksum;
    c.count++;
  }
  async function read() {
    const c = { revision: 'initial', count: 0, dev: series(), task: series() };
    let files;
    try { files = await fs.readdir(dir); }
    catch (err) { if (err.code === 'ENOENT') return c; invalid(); }
    const n = files.filter(f => !f.endsWith('.tmp') && f !== '.DS_Store').length;
    try {
      for (let i = 1; i <= n; i++) apply(c, JSON.parse(await fs.readFile(path.join(dir, `${i}.json`), 'utf8')));
    } catch { invalid(); }
    return c;
  }
  async function append(c, data) {
    const event = { ...data, at: now().toISOString() };
    const record = { event, checksum: hash([c.revision, event]) };
    apply(c, record);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const temp = path.join(dir, randomUUID() + '.tmp');
    try {
      await fs.writeFile(temp, JSON.stringify(record), { flag: 'wx', mode: 0o600, flush: true });
      await fs.link(temp, path.join(dir, `${c.count}.json`));
    } catch (err) {
      if (err.code === 'EEXIST') stale();
      fail('未能保存工作流版本，请检查本机存储后重新打开', 'STANDARD_WRITE', 500);
    } finally { await fs.unlink(temp).catch(() => {}); }
    return c;
  }
  async function lookup(body, checkRevision = true) {
    const workflow = body?.workflow;
    if (!Object.hasOwn(ENGINE, workflow) || typeof workflow !== 'string') fail('请选择一次做完或分步推进');
    const catalog = await read(), flow = catalog[workflow];
    if (checkRevision && body.revision !== catalog.revision) stale();
    const v = flow.versions.find(x => x.key === body.standard);
    return { catalog, flow, workflow, v };
  }
  async function save(body) {
    const { catalog, workflow } = await lookup(body);
    const data = fields(body);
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
    if (!v.number) return input;
    if (input.task.includes(FOOTER)) fail('任务中已有版本要求，请只填写本次任务');
    if (v.acceptance) input.task += FOOTER + v.acceptance;
    if (input.task.length > 20_000) fail('含验收要求的任务不能超过 20000 字');
    input.id = `${trial ? 'try' : 'std'}-${v.number}-${hash([workflow, v.key, input.id]).slice(0, 32)}`;
    if (trial) {
      const digest = proof({ ...input, merge: workflow === 'dev' ? true : undefined, autoloop: false });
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
  // 看的是发给各步的原始输入。实际执行允许换家，分步计划也可能在总任务后追加本人的答复。
  function childMatches(child, parent, v) {
    const p = child.input;
    const n = child.parentWait?.match(/^step-(\d+)$/)?.[1];
    return child.workflow === 'paios-dev' && child.version === v.dev && n && p?.merge === true &&
      p.autoloop === false && p.implementer === parent.implementer && p.resume == null && p.night == null &&
      p.until == null && p.softUntil == null && typeof p.task === 'string' &&
      p.task.startsWith(`## 总任务（分步推进，你只做其中的第 ${n} 步）\n${parent.task}\n\n`);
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
        r.key !== `${workflow}/${trial.id}/` || proof(r.input) !== trial.digest ||
        ['resume', 'fixes', 'night', 'until', 'softUntil'].some(k => r.input[k] != null) ||
        tree.children.some(t => workflow !== 'task' || !childMatches(t.run, r.input, v))) fail('试跑的项目、任务、版本或执行方不一致', 'TRIAL_MISMATCH', 409);
    const first = buildWork(tree);
    if (!first.report?.ok) fail(first.issues?.[0] || '试跑尚未完成或没通过，请查看工程报告', 'TRIAL_INCOMPLETE', 409);
    const urls = first.art.prs.map(p => p.url);
    const prs = await github.prs(urls);
    if (!urls.length || urls.some(url => prs[url.toLowerCase()]?.state !== 'MERGED')) fail('尚未核实所有试跑改动都已合并，请稍后再核对', 'TRIAL_INCOMPLETE', 409);
    const work = buildWork(tree, { prs });
    if (r.status !== 'completed' || !r.endedAt || !work.report?.ok)
      fail(work.issues?.[0] || '试跑尚未完成或没通过，请查看工程报告', 'TRIAL_INCOMPLETE', 409);
    return append(catalog, { type: 'verify', workflow, key: v.key, id: trial.id, runId: r.runId });
  }
  return { read, save, select, prepare, preview, verify };
}
