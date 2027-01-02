// 目标关联只在本机追加。核准只对当前工程范围有效，既不签收，也不派发或改变工作流。
import { journal, hash } from './journal.mjs';
import { goalFacts, goalId, receipt } from './goal-evidence.mjs';
import { sum } from '../verify/delivery-cost.mjs';

const digest = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const reference = s => typeof s === 'string' && /^[a-zA-Z0-9#][a-zA-Z0-9#._/-]{0,95}$/.test(s);
const actions = ['link', 'unlink', 'reopen', 'withdraw', 'undo', 'verify'];
const singleton = id => ({ id, members: [id], withdrawn: false });

// 每个单位代表一次有唯一发起依据的目标。手工纠错只改变归组，不替代其中任一必交项。
function describe(group, index) {
  const units = group.members.map(id => index.get(id)).filter(Boolean);
  const missing = units.length !== group.members.length;
  const unknown = missing || units.some(u => u.engineering === 'unverified');
  const engineering = unknown ? 'unverified' : units.every(u => u.engineering === 'done') ? 'done' : 'incomplete';
  const blocked = unknown || group.withdrawn || units.some(u => u.quality !== 'unknown');
  const stamp = hash(units);
  return { id: group.id, members: group.members, withdrawn: group.withdrawn, engineering, missing,
    cost: sum(units), stamp, paused: blocked || !!group.stamp && (!group.verified || stamp !== group.stamp),
    // 冻结的是可回到原件的编号与范围，不复制任务、问答或审查正文。
    scope: units.map(({ id, root, project, evidence, items, versions, runs }) =>
      ({ id, root, project, evidence, items, versions, runs })) };
}

function assemble(c, units, invalid) {
  const index = new Map(units.map(u => [u.id, u]));
  const covered = new Set(), goals = [];
  for (const g of c.groups.values()) {
    for (const id of g.members) {
      if (covered.has(id)) invalid();
      covered.add(id);
    }
    goals.push(describe(g, index));
  }
  for (const id of index.keys()) if (!covered.has(id)) goals.push(describe(singleton(id), index));
  return { goals, index };
}

function revise(c, view, op, stale) {
  const { id, member, action } = op;
  const current = k => view.goals.find(g => g.id === k);
  const root = current(id);
  if (!root || root.missing) stale();
  let before = [root], after;
  if (action === 'undo') {
    // 核准不抹去最近一次纠错。只要涉及的目标没再改组，就能撤回该次修订。
    const last = c.history.find(x => x.request === op.undoOf);
    if (!last || last.id !== id || last.action === 'verify') stale();
    const involved = new Set(last.after.flatMap(g => g.members));
    if (c.history.slice(c.history.indexOf(last) + 1).some(x => x.action !== 'verify' &&
        x.before.some(g => g.members.some(k => involved.has(k))))) stale();
    before = last.after.map(g => current(g.id));
    if (before.some(g => !g || g.missing)) stale();
    after = last.before;
  } else if (action === 'reopen') {
    after = [{ ...root, withdrawn: false }];
  } else {
    if (root.withdrawn) stale();
    if (action === 'link') {
      const other = current(member), a = view.index.get(id), b = view.index.get(member);
      if (member === id || !other || other.withdrawn || other.missing || other.members.length !== 1 ||
          a.project !== b.project || a.mode !== b.mode || a.source === 'conflict' || b.source === 'conflict') stale();
      before.push(other);
      after = [{ ...root, members: [...root.members, member] }];
    } else if (action === 'unlink') {
      if (member === id || !root.members.includes(member)) stale();
      after = [{ ...root, members: root.members.filter(x => x !== member) }, singleton(member)];
    } else after = [{ ...root, withdrawn: action === 'withdraw' }];
  }
  const verified = action === 'verify';
  after = after.map(g => {
    const fresh = describe({ id: g.id, members: g.members, withdrawn: g.withdrawn }, view.index);
    if (verified && fresh.paused) stale();
    return { ...fresh, verified, paused: !verified };
  });
  return { before, after };
}

// 入队和本机回执不能跨库一起提交。利用同一只读快照里的原始队列补出尚未开工的目标，
// 不把它写成工作台回执。取活后队列键可能还在，按请求去重，原件冲突则保留待核对。
function requestSources(receipts, queue) {
  const sources = new Map(receipts);
  const tickets = new Map([...receipts.values()].map(r => [r.ticket, r]));
  for (const { key, value: p } of queue) {
    if (![p?.id, p?.project, p?.task].every(s => typeof s === 'string' && s.trim()) ||
        key !== 'paios/queue/' + p.id || !['dev', 'task'].includes(p.workflow ?? 'dev'))
      throw Error('队列条目无法核实');
    const q = receipt(p, p.workflow ?? 'dev', null);
    const prior = tickets.get(q.ticket);
    if (!prior) sources.set(q.request, { ...q, source: 'snapshot' });
    else if (prior.request !== q.request || prior.scope !== q.scope) {
      sources.set(prior.request, { ...prior, source: 'conflict' });
      if (prior.request !== q.request) sources.set(q.request, { ...q, source: 'conflict' });
    }
  }
  return sources;
}

export function createGoals({ dir, now, HttpError, readDb, thinking, marks, withQueueLock = read => read() }) {
  const fail = (code, status, message) => { throw new HttpError(status, code, message); };
  const invalid = () => fail('GOALS_DAMAGED', 500, '目标记录不完整，请核对本机原件');
  const stale = () => fail('GOALS_CHANGED', 409, '目标、依据或修订不符，请重新核对');
  const log = journal({ dir, now, invalid, stale,
    writeError: () => fail('GOALS_WRITE', 500, '本机未能完整保存，请重开核对'),
    initial: () => ({ receipts: new Map(), groups: new Map(), history: [] }),
    apply(c, { event, checksum }) {
      if (event.v !== 1 || checksum !== hash([c.revision, event]) || !Number.isFinite(Date.parse(event.at))) invalid();
      if (event.type === 'receipt') {
        const r = event.data;
        if (event.id !== goalId(r) || ![r.request, r.scope, r.project, r.ticket].every(digest) || c.receipts.has(r.request)) invalid();
        c.receipts.set(r.request, r);
      } else if (event.type === 'change') {
        if (!actions.includes(event.action) || !reference(event.basis) || !reference(event.request) ||
            c.history.some(x => x.request === event.request) || !event.before.length || !event.after.length) invalid();
        for (const g of event.before) c.groups.delete(g.id);
        for (const g of event.after) {
          if (!digest(g.stamp) || g.id !== g.members[0] || !g.members.every(digest)) invalid();
          c.groups.set(g.id, g);
        }
        c.history.push(event);
      } else invalid();
      c.count++;
      c.revision = checksum;
    }
  });

  // T3 已收件后才登记。日志故障不把已成功的派单变成失败，不在此处重试 T3。
  const missed = new Set();
  async function remember(p, kind, runId, origin) {
    if (p.resume || kind === 'report') return; // 续办只认 A1 的原分支、项目、PR 和前后运行证据；只交报告的不进目标账（#196）
    let data;
    try {
      data = receipt(p, kind, runId, origin);
      const c = await log.read();
      if (!c.receipts.has(data.request)) {
        await log.append(c, { v: 1, type: 'receipt', id: goalId(data), data });
      }
      if (hash((await log.read()).receipts.get(data.request) ?? null) !== hash(data)) stale();
      missed.delete(data.request);
    } catch { if (data) missed.add(data.request); }
  }

  async function load(c, cycle) {
    const [saved, notes] = await Promise.all([marks.read().catch(() => null),
      cycle?.notes ?? thinking.results(0, now().getTime()).catch(() => null)]);
    if (cycle && (!saved?.works || !Array.isArray(notes))) fail('GOALS_UNAVAILABLE', 503, '签收或评审记录未能读全');
    let facts, sources;
    try {
      const snapshot = cycle?.snapshot ?? readDb(db => db.costs({ forGoals: true, ...(cycle?.recovery && { recovery: true }) }));
      if (cycle) {
        cycle.snapshot = snapshot;
        cycle.asOf ??= now().getTime();
      }
      sources = requestSources(c.receipts, snapshot.queue ?? []);
      facts = goalFacts(snapshot, cycle?.asOf ?? now().getTime(), sources);
    } catch { fail('GOALS_UNAVAILABLE', 503, '未能核实运行记录，目标核准暂停'); }
    const roots = new Map(facts.units.map(u => [u.root, u]));
    // 历史记录没有工作台回执时，已冻结的运行也不能换一个请求编号冒充新目标。
    for (const group of c.groups.values()) for (const saved of group.scope) {
      const u = roots.get(saved.root);
      if (u && u.id !== saved.id) u.engineering = 'unverified';
    }
    for (const u of facts.units) {
      if (missed.has(u.request)) u.engineering = 'unverified';
      const sign = saved?.works?.[u.root]?.sign;
      if (!saved?.works) u.quality = 'unavailable';
      if (sign && ['pass', 'cond', 'reject'].includes(sign.status) && Number.isFinite(Date.parse(sign.at))) {
        u.sign = { status: sign.status, at: sign.at };
        if (sign.status === 'reject') u.quality = 'rejected';
      }
      const prior = roots.get(u.origin?.root);
      if (prior && u.source === 'receipt' && prior.project === u.project) {
        (prior.followUps ??= []).push({ root: u.root, action: u.origin.action });
        prior.quality = 'follow-up';
        u.autonomy = 'owner';
      }
    }
    const found = new Set(facts.units.map(u => u.request));
    const pending = [...sources.values()].filter(r => !found.has(r.request)).map(r =>
      ({ id: goalId(r), request: r.request, project: r.project, runId: r.runId, scope: r.scope,
        source: r.source ?? 'receipt', engineering: 'unverified' }));
    const evidence = hash([facts, pending]);
    return { ...facts, pending, evidence, revision: c.revision, history: c.history, thinking: notes,
      ...assemble(c, facts.units, invalid) };
  }
  async function list() {
    const { index, ...view } = await load(await log.read());
    return view;
  }
  async function change(input) {
    const { action, id, request, basis, revision, evidence, member, undoOf } = input ?? {};
    const pair = action === 'link' || action === 'unlink';
    if (!actions.includes(action) || !reference(request) || !reference(basis) || !digest(id) || !digest(evidence) ||
        !(revision === 'initial' || digest(revision)) || (pair ? !digest(member) : member !== undefined) ||
        (action === 'undo' ? !reference(undoOf) : undoOf !== undefined) ||
        Object.keys(input).length !== 6 + Number(pair || action === 'undo'))
      fail('GOALS_INPUT', 400, '请提供修订动作、编号、出处和当前依据');
    const fingerprint = hash([action, id, member, undoOf, request, basis, revision, evidence]);
    const c = await log.read();
    const prior = c.history.find(x => x.request === request);
    if (prior) {
      if (prior.fingerprint !== fingerprint) stale();
      return list();
    }
    if (revision !== c.revision) stale();
    const view = await load(c);
    if (evidence !== view.evidence) stale();
    const op = { action, id, member, undoOf, request, basis };
    const delta = revise(c, view, op, stale);
    await log.append(c, { v: 1, type: 'change', ...op, fingerprint, evidence, ...delta });
    // 只重读本机校验链。返回核准当时的同一份事实，下一次 GET 再发现新的运行或变化。
    const saved = await log.read();
    if (saved.revision !== c.revision || saved.history.at(-1)?.fingerprint !== fingerprint) stale();
    const { index, ...result } = view;
    return { ...result, revision: saved.revision, history: saved.history, goals: assemble(saved, view.units, invalid).goals };
  }
  // 只在服务内部向候选核对提供原快照，不经目标接口返回原文。
  // 只在取得目标账时与发布互斥，随后的原件核对不占用派单锁。
  const forCandidates = async cycle => load(await withQueueLock(log.read), cycle);
  return { list, change, remember, forCandidates };
}
