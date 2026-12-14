// 设置中按需记录取舍，复盘只读本机记录。工作台不代替原会话发送、补发或审批，也不写驿窗与协同台账。
import { hash, journal } from './journal.mjs';
import { history, inspectBook, inspectRelay, uuid } from './thinking-source.mjs';

function packet(d) {
  const title = `思维评审｜${d.question}｜${d.id.slice(0, 12)}`;
  const brief = `${title}
依据：${d.facts}
原判断：${d.judgment}
改变判断的条件：${d.condition}
请独立质疑原判断，只作思维评审，不执行。先考虑最强反例，再给出建议及其证伪方法。正文只写一至五条，每条独占一行，严格用“意见｜反证或关键判断｜建议及验证办法｜待定项（没有填无）”，不要标题、编号或表格。
末尾另写两行，选一对出口和结论。成熟退出或转其他路径对应通过，继续深化或证据不足暂停对应需修改，决策升级对应交常浩裁决。格式为
评审出口：所选出口
结论：对应结论`;
  return { title, brief };
}

// 原问答指纹稳定，分条规则却可能随版本纠正。旧取舍只在逐条内容、次序和轮次
// 全部一致时恢复。不能按旧版意见 key 回填，也不要求内容相同的旧记录重写。
function matchesNote(note, source) {
  const points = source.points;
  return points?.length > 0 && note.fingerprint === source.fingerprint && note.handoff === source.handoff
    && note.rounds === source.rounds && note.exit === source.exit && note.decisions.length === points.length
    && points.every((p, i) => {
      const d = note.decisions[i];
      return d.round === p.round && d.argument === p.argument && d.suggestion === p.suggestion && d.pending === p.pending;
    });
}

export function createThinking({ dir, homeDir, now, HttpError }) {
  const fail = (message, code = 'THINKING_INVALID', status = 400) => { throw new HttpError(status, code, message); };
  const invalid = () => fail('思维评审记录不完整，请先检查本机记录', 'THINKING_DAMAGED', 500);
  const stale = () => fail('记录或回信有变化，请重新核对', 'THINKING_CHANGED', 409);
  const text = (v, max) => {
    if (typeof v !== 'string' || !v.trim() || v.length > max || /[\x00-\x1f]/.test(v)) fail(`请填写完整的单行内容，每项最多 ${max} 字`);
    return v.trim();
  };
  const { read, append } = journal({ dir, now, invalid, stale, initial: () => ({ cases: new Map() }),
    writeError: () => fail('本机未能保存，请重新打开核对', 'THINKING_WRITE', 500),
    apply(c, { event, checksum }) {
      if (hash([c.revision, event]) !== checksum) invalid();
      const item = c.cases.get(event.id);
      if (!item && event.type === 'prepare') c.cases.set(event.id, { ...event, notes: [] });
      else if (item && event.type === 'record') item.notes.push(event);
      else invalid();
      c.revision = checksum;
      c.count++;
    } });

  async function list() {
    const c = await read();
    const local = [...c.cases.values()].reverse().map(({ id, question, at }) => ({ id, question, at }));
    return { local, ...await history(homeDir) };
  }

  const preparing = new Map();
  async function prepare(body) {
    const { id, actor, session } = body ?? {};
    if (!uuid(id) || !uuid(session) || !['codex', 'claude'].includes(actor)) fail('请选择推进方并填写原会话编号');
    const input = { id, actor, session, question: text(body.question, 44), facts: text(body.facts, 120),
      judgment: text(body.judgment, 100), condition: text(body.condition, 80) };
    const form = { ...input, ...packet(input), version: 1 };
    // 驿窗只保留 600 字送审摘要。必须能全字比对，不能接受相同开头的另一份材料。
    if ([...form.brief].length > 600) fail('请缩短材料，以便逐字核对送审内容');
    // 两个窗口同时确认时，先等同号写完，再从已发布的日志核对全部输入。
    const prior = preparing.get(id);
    const same = entry => entry && Object.keys(form).every(k => form[k] === entry[k]);
    if (prior) {
      if (!same(prior.form)) stale();
      await prior.done;
      if (!same((await read()).cases.get(id))) stale();
      return { id };
    }
    const done = saveForm(form, same);
    preparing.set(id, { form, done });
    try { await done; return { id }; }
    finally { preparing.delete(id); }
  }

  async function saveForm(form, same) {
    const c = await read(), existing = c.cases.get(form.id);
    if (existing) {
      if (!same(existing)) stale();
      return;
    }
    if ([...c.cases.values()].some(x => x.title === form.title)) stale();
    try { await append(c, { type: 'prepare', ...form }); }
    catch (err) {
      // 另一服务先追加成功时，也只复用已经能读回的同号同内容记录。
      if (err.code !== 'THINKING_CHANGED' || !same((await read()).cases.get(form.id))) throw err;
    }
  }

  async function inspect({ id } = {}) {
    const c = await read();
    if (typeof id === 'string' && /^R-\d{8}-\d+$/.test(id)) return history(homeDir, id);
    const item = c.cases.get(id);
    if (!item) fail('没有这份评审记录');
    const source = await inspectRelay(homeDir, item);
    const lastIndex = item.notes.findLastIndex(note => matchesNote(note, source));
    return { item, source, revision: c.revision, lastIndex, last: item.notes[lastIndex] };
  }

  async function record(body) {
    const { id, revision, fingerprint, choices } = body ?? {};
    const c = await read(), item = c.cases.get(id);
    if (!item || revision !== c.revision) stale();
    const source = await inspectRelay(homeDir, item);
    if (!source.points?.length || !fingerprint || fingerprint !== source.fingerprint) stale();
    if (!Array.isArray(choices) || choices.length !== source.points.length) fail('请逐条记录意见的去向');
    const decisions = source.points.map((point, i) => {
      const choice = choices[i];
      if (choice?.key !== point.key || !['采纳', '不采纳', '补证据', '交常浩决定', '执行建议'].includes(choice.action)) fail('请按回信逐条选择取舍');
      return { ...point, action: choice.action, reason: text(choice.reason, 300), route: text(choice.route, 200) };
    });
    const recommendation = text(body.recommendation, 300);
    await append(c, { type: 'record', id, fingerprint, handoff: source.handoff, rounds: source.rounds,
      exit: source.exit, recommendation, decisions });
    return inspect({ id });
  }
  // 只复盘工作台准备的评审。协同台账的早期记录没有同一份分条取舍，不能凑入样本。
  async function results(since, at) {
    const c = await read();
    const rows = [];
    let inspect;
    for (const item of c.cases.values()) {
      const start = Date.parse(item.at);
      if (!Number.isFinite(start) || start > at) invalid();
      if (start < since) continue;
      inspect ??= await inspectBook(homeDir);
      const source = await inspect(item);
      const note = item.notes.findLast(n => matchesNote(n, source));
      rows.push({ id: item.id, start, kind: 'thinking', source: 'first', host: 'on', version: '', engine: item.version,
        outcome: note ? 'done' : 'unverified', rounds: source.rounds ?? null, points: source.points?.length ?? null,
        supplement: note?.decisions.some(x => x.action === '补证据') ?? null,
        evidence: note ? hash(note) : null });
    }
    return rows;
  }
  return { list, prepare, inspect, record, results };
}
