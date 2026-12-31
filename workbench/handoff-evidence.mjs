// 只按 T3 的派发顺序读取生效凭据。请求可能被覆盖、到期或直到收工都没有生效，不能据此倒推当时的模式。
// 这是下面这套凭据和派发顺序的历史版本。工作台未来升级默认引擎不会改变老记录的解释。
const HANDOFF_VERSION = Object.freeze({ dev: 8, task: 3 });

const conflict = Symbol('conflict'), unfinished = Symbol('unfinished');
const check = ok => { if (!ok) throw conflict; };
const iso = t => typeof t === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(t) && Number.isFinite(Date.parse(t));
const relay = s => s.name.startsWith('relay-');
const reason = answer => typeof answer.reason === 'string' && answer.reason.trim();
const choice = answer => answer.choice === '按推荐' || (answer.choice === '换个做法' && reason(answer));

// 交接入口和交付核对共用任务身份。这里只验来源，已收工的运行也能照原来的夜班回读。
// 夜班派出的以当班收工时间为限；本人直接托管的一件没有班次，期限单独写在 handoffUntil。
const limitOf = run => run.input?.night == null ? '' : (run.workflow === 'paios-task' ? run.input.until : run.input.handoffUntil) ?? '';
export function isHandoffRoot({ run, night }) {
  const p = run.input, kind = run.workflow === 'paios-task' ? 'task' : 'dev';
  if (!run.runId || run.workflow !== 'paios-' + kind || run.version !== HANDOFF_VERSION[kind] ||
      p?.handoff !== true || p.handoffRoot != null || p.resume != null || typeof p.autoloop !== 'boolean' || (night && !p.autoloop) ||
      typeof p.id !== 'string' || !p.id || /^(?:night-\d{4}-\d\d-\d\d-q-)?try-[1-9]\d*-[a-f0-9]{32}$/.test(p.id) || run.key !== `${kind}/${p.id}/` ||
      (kind === 'dev' && p.merge !== true)) return false;
  if (!night) return !run.parentRunId && p.night == null && (kind === 'dev' || p.until == null) &&
    (p.autoloop ? iso(p.handoffUntil) : !p.handoffUntil);
  const prefix = `night-${p.night}-`;
  return night.workflow === 'paios-night' && night.runId === run.parentRunId && typeof p.night === 'string' &&
    night.input?.date === p.night && iso(limitOf(run)) && night.input.until === limitOf(run) &&
    p.id.startsWith(prefix + 'q-') && run.parentWait === 'item-' + p.id.slice(prefix.length);
}

// 运行内部沿用 SQLite 的 started_at、rowid 顺序。同一毫秒的多次取值不能按时间重新排序。
function cursor({ run, steps }) {
  const relevant = steps.filter(s => relay(s) || s.kind === 'ask' ||
    (s.kind === 'agent' && /^(impl|plan)-/.test(s.name)) || /^(?:tgate-\d+|step-\d+\/start)$/.test(s.name));
  const counts = new Map();
  for (const s of relevant) counts.set(s.name, (counts.get(s.name) ?? 0) + 1);
  let i = 0, floor = Date.parse(run.startedAt);
  const peek = () => relevant[i]?.name;
  const take = (kind, name) => {
    const s = relevant[i++];
    if (!s) throw unfinished;
    check(s.kind === kind && s.name === name && counts.get(name) === 1 &&
      (s.runId == null || s.runId === run.runId) && floor <= Date.parse(s.startedAt));
    if (!s.endedAt && i === relevant.length && !run.endedAt) {
      if (kind === 'agent' && s.status === 'running' && (s.threadId || s.who)) return s;
      throw unfinished;
    }
    floor = Date.parse(s.endedAt);
    check(Date.parse(s.startedAt) <= floor && (!run.endedAt || floor <= Date.parse(run.endedAt)));
    if (kind !== 'agent') check(s.status === 'completed');
    return s;
  };
  const ask = name => {
    const { result } = take('ask', name);
    // 超时、要求换做法却没写理由，工作流会停下等本人。只能保留已生效记录，不能算交付。
    if ((!result?.choice || (['换个做法', '再拆一次'].includes(result.choice) && !reason(result))) && !peek()) throw unfinished;
    check(result?.choice);
    return result;
  };
  return { peek, take, ask, after: t => { floor = Date.parse(t); } };
}

function receipt(a, prev, limit) {
  check(a.target === a.host && typeof a.host === 'boolean' && a.limit === limit &&
    (a.host ? iso(a.until) && Date.parse(a.at) < Date.parse(a.until) &&
      (!limit || Date.parse(a.until) <= Date.parse(limit)) : a.until === ''));
  check(a.turn === prev.turn + 1 && Number.isSafeInteger(a.revision) && a.revision >= prev.revision);
  const delta = a.revision - prev.revision;
  if (delta) {
    // 两次派出之间可以改主意多次。请求只能切换模式，过期只能回到在场。
    check(prev.turn > 0 && typeof a.request === 'string' && /^[a-f0-9]{64}$/.test(a.request) && a.request !== prev.request);
    const requested = Boolean(delta % 2) !== prev.host;
    if (a.host) check(requested && Date.parse(a.until) <= Date.parse(a.at) + 86_400_000);
    return requested && !a.host;
  }
  const expired = prev.host && Date.parse(a.at) >= Date.parse(prev.until);
  check(a.request === prev.request && a.host === (prev.host && !expired) && a.until === (expired ? '' : prev.until));
  return expired;
}

function replay(tree, result) {
  const { run, children = [] } = tree, p = run.input;
  const task = run.workflow === 'paios-task';
  const limit = limitOf(run);
  check(isHandoffRoot(tree));
  let prior = { turn: 0, revision: 0, request: '', host: p.autoloop, until: limit || (p.handoffUntil ?? '') };
  const seen = new Set();
  // 取到模式以后仍可能停班、派发失败或被中断。先核对取值，再由实际派出的记录确认生效。
  function read(c, point) {
    const s = c.take('step', 'relay-' + point), a = s.result;
    check(!seen.has(point) && a?.point === point && a.root === run.runId && a.taskId === p.id &&
      iso(a.at) && Date.parse(s.startedAt) <= Date.parse(a.at) && Date.parse(a.at) <= Date.parse(s.endedAt));
    return a;
  }
  function apply(a, no = 0, owner = run) {
    const expired = receipt(a, prior, limit);
    const changedUntil = prior.host && a.host && Date.parse(prior.until) !== Date.parse(a.until);
    if (a.host !== prior.host || changedUntil) result.changes.push({
      ...a, no, run: owner.runId, expired, ...(changedUntil && { previousUntil: prior.until }),
    });
    seen.add(a.point);
    result.last = prior = a;
    return a;
  }
  // 额度等待可以跳号，真正的实施、换家、答完再做，每次都得有同名凭据。
  function implement(c, owner, no) {
    const prefix = no ? owner.input.id + '-' : '';
    let q = 0;
    for (;;) {
      const phase = q ? 'impl-q' + q + '-' : 'impl-';
      if (!c.peek()) throw unfinished;
      const name = c.peek().slice(('relay-' + prefix).length);
      check(name.startsWith(phase) && /^\d+$/.test(name.slice(phase.length)));
      const mode = read(c, prefix + name);
      const impl = c.take('agent', name);
      check(impl.threadId || impl.who);
      apply(mode, no, owner);
      if (!impl.endedAt) throw unfinished;
      if (impl.status !== 'completed' || !impl.result) continue;
      if (!String(impl.result.question ?? '').trim() || impl.result.blocked) break;
      if (q === 3 && !c.peek()) throw unfinished;
      check(q < 3);
      check(choice(c.ask('ask-impl-' + q++)));
    }
    check(!c.peek());
  }

  const c = cursor(tree);
  const open = read(c, 'open');
  check(limit || !open.host || Date.parse(open.until) <= Date.parse(open.at) + 86_400_000);
  apply(open);
  if (!task) return implement(c, run, 0);
  // 拆解问题、最终采用拆法、派出子运行是三个独立时点。要求重拆后仍须本人再次确认。
  const plan = prefix => {
    let value;
    while (c.peek()?.startsWith(prefix) && /^\d+$/.test(c.peek().slice(prefix.length))) {
      const s = c.take('agent', c.peek());
      if (s.status === 'completed' && s.result) { value = s.result; break; }
    }
    if (!value && !c.peek()) throw unfinished;
    return value;
  };
  const first = plan('plan-');
  check(first);
  const questions = apply(read(c, 'questions'));
  const count = questions.host ? 0 : Math.min(first.questions?.length ?? 0, 3);
  for (let i = 0; i < count; i++) check(choice(c.ask('ask-plan-' + i)));
  if (count || c.peek()?.startsWith('plan-2-')) check(plan('plan-2-') || !count);
  result.confirm = apply(read(c, 'confirm'));
  if (!result.confirm.host) {
    for (let k = 0; ; k++) {
      const answer = c.ask('ask-plan-ok-' + k);
      if (answer.choice === '按这个拆') break;
      if (k === 2 && answer.choice === '再拆一次' && !c.peek()) throw unfinished;
      check(k < 2 && answer.choice === '再拆一次' && reason(answer) && plan('plan-r' + k + '-'));
    }
  }
  let dispatched = 0;
  const gate = () => {
    if (!c.peek()) throw unfinished;
    check(/^tgate-\d+$/.test(c.peek()));
    const s = c.take('step', c.peek());
    if (s.result?.go === false && !c.peek() && dispatched === children.length) throw unfinished;
    check(s.result?.go === true);
  };
  while (c.peek()) {
    // 早期记录先取模式再过开工门。两种顺序都需要开工门明确放行和唯一对应的实际派发。
    const gateFirst = c.peek().startsWith('tgate-');
    if (gateFirst) gate();
    if (!c.peek()) throw unfinished;
    const no = Number(c.peek().match(/^relay-step-(\d+)$/)?.[1]);
    check(no > 0);
    const step = 'step-' + no;
    const mode = read(c, step);
    if (!gateFirst) gate();
    const start = c.take('step', step + '/start');
    const matches = children.filter(x => x.run.runId === start.result || x.run.parentWait === step);
    check(start.result && matches.length === 1);
    const [child] = matches;
    const kid = child.run, input = kid.input;
    check(kid.runId === start.result && kid.workflow === 'paios-dev' && kid.version === HANDOFF_VERSION.dev &&
      kid.parentRunId === run.runId && kid.parentWait === step &&
      input?.id === p.id + '-s' + no && input.project === p.project && input.handoffRoot === run.runId &&
      kid.key === 'dev/' + input.id + '/' && input.merge === true &&
      input.handoff == null && input.handoffUntil == null && input.resume == null && input.autoloop === mode.host &&
      // T3 会将派出时显式传入的 undefined 记作 null，父输入则可能省略这两个可选项。
      (input.night ?? null) === (p.night ?? null) && (input.softUntil ?? null) === (p.until ?? null) &&
      Date.parse(start.startedAt) <= Date.parse(kid.startedAt) && Date.parse(kid.startedAt) <= Date.parse(start.endedAt));
    apply(mode, no);
    result.firstDispatch ??= start;
    dispatched++;
    try { implement(cursor(child), kid, no); }
    catch (e) {
      if (e !== unfinished) throw e;
      check(kid.status !== 'completed');
    }
    // 等待记录登记时，子运行可能已经开始。下一次交接必须在本次等待结束以后。
    const wait = tree.steps.find(s => s.name === step);
    if (c.peek()) {
      check(Date.parse(kid.endedAt) <= Date.parse(wait?.endedAt));
      c.after(wait.endedAt);
    }
  }
  check(children.length === dispatched);
}

export function handoffEvidence(tree) {
  const { run, children = [] } = tree;
  if (run.input?.handoff !== true && !run.input?.handoffRoot && !tree.steps.some(relay) &&
      !children.some(c => c.run.input?.handoffRoot || c.steps.some(relay))) return null;
  const result = { changes: [] };
  try { replay(tree, result); }
  catch (e) {
    if (e !== conflict && e !== unfinished) throw e;
    if (e === conflict || (run.status === 'completed' && (run.workflow === 'paios-dev' || run.result?.outcome === 'done')))
      return { issue: '交接记录缺失或与实际派发不符', modeLabel: '交接待核对', last: result.last, changes: result.changes };
  }
  const modeLabel = !result.last ? '交接待核对' : result.last.host ? '托管' : '在场';
  return { ...result, modeLabel };
}
