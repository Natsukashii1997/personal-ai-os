// 候选只提出可推翻的改法。完整目标计一次，续办保留原始结果和增量投入，禁止把各卡成本相加。
import { hash } from './journal.mjs';
import { originalRequest, receipt } from './goal-evidence.mjs';
import { mainState } from './execution.mjs';
import { matchedRules } from './retrospect.mjs';
import { FOOTER, labelOf } from './public/standard-plan.js';
import { sum } from '../verify/delivery-cost.mjs';

const proposals = {
  rework: {
    change: '逐次核对退回原件。仅当同一原验收项反复漏检时，把那一条现有检查移到提交前。',
    alternative: '返修可能引入新问题，也可能只是环境变化。审查文字只算线索。',
    counter: '若查不到重复漏项、检查增加投入或漏掉独立审查，放弃提前检查。',
    benefit: '减少同项再次退回的次数。续办总耗时不能当作收益。',
    verify: '对照同版同项退回次数、全部返修和新增检查成本，核对交付是否完整。',
    restore: '恢复原检查顺序，保留原独立审查。',
  },
  blocked: {
    change: '在原受阻处理处先核对是否确未开工，保留现有候补与预算。',
    alternative: '额度提示也可能出现在部分修改之后，不能据此断言没有开工。',
    counter: '已有改动、只有文字提示、剩余预算不明或不足时，禁止重派。',
    benefit: '有机会减少本可避免的人工换家，次数待核。',
    verify: '对照首次改动、预算和候补凭据，统计同因人工换家和重复执行。',
    restore: '沿用原受阻处理，由本人决定。',
  },
  checks: {
    change: '把主干查询耗时、等待跨度、检查执行时间和设备休眠分开解释。',
    alternative: '等待可能来自休眠、检查未结束或查询暂时不可用。',
    counter: '缺少外部时间证据时只改善解释，不缩短等待或放宽主干门槛。',
    benefit: '减少把等待误判成检查失败的次数，不推算节省时长。',
    verify: '按同一合并提交核对检查与唤醒时间，检查未知与失败是否仍混淆。',
    restore: '恢复原说明，查询、重试和合并条件不动。',
  },
  stop: {
    change: '在交给托管前核对下一处需要本人的条件是否已具备。',
    alternative: '可能正当等待本人、到期或已经接回。混合任务的终态不能证明托管导致中止。',
    counter: '属于必要确认或停止发生在接回后，就保留原有停点。',
    benefit: '减少因缺少已有材料而额外接手的机会，保留全部授权。',
    verify: '核对生效点、停止步骤和实际答复，比较可避免的本人介入次数及全程投入。',
    restore: '取消这项前置核对，保持原交接和确认点。',
  },
  thinking: {
    change: '评审前写明一条能推翻原判断的证据来源。',
    alternative: '补证据也可能是新发现的反例。',
    counter: '若新增负担或遗漏反对意见，停止使用。',
    benefit: '减少因缺少已知来源而补证的次数。',
    verify: '对照同版评审每条取舍和反证，区分遗漏来源与新反例。',
    restore: '恢复原评审准备方式并保留全部意见。',
  },
};
const byId = (a, b) => a.id.localeCompare(b.id);
const order = (a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b));
const distinct = list => [...new Set(list)].sort();
const finished = s => s.status === 'completed';

function clue(text) {
  const found = [
    [/原验收遗漏|原验收漏项/, 'original'],
    [/本轮新增|返修引入|本次修复引入/, 'introduced'],
    [/环境问题|环境缺少|环境不支持/, 'environment'],
  ].filter(([pattern]) => pattern.test(text));
  return found.length === 1 ? found[0][1] : 'unknown';
}

function checkTime(steps) {
  if (!steps.length) return null;
  let ms = 0, through = -Infinity;
  for (const s of steps.sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))) {
    const from = Date.parse(s.startedAt), to = Date.parse(s.endedAt);
    if (!finished(s) || !(from <= to)) return null;
    ms += Math.max(0, to - Math.max(through, from));
    through = Math.max(through, to);
  }
  return ms;
}

// 逐份回信核对 issues，保留级别和权限两种信息。summary 可能只是在复述审查规则。
function reviewRisk(value) {
  if (!Array.isArray(value?.issues)) return null;
  const issues = value.issues.filter(i => typeof i === 'string');
  const levels = distinct(issues.map(i => /^\s*(?:\[\s*)?(P[01])\b/i.exec(i)?.[1]?.toUpperCase()).filter(Boolean));
  const permission = issues.some(i => /越权/.test(i));
  if (!levels.length && !permission) return null;
  const reason = [levels.length && levels.join('、') + ' 质量线索', permission && '权限线索'].filter(Boolean).join('和');
  return { levels, permission, reason, evidence: hash(value) };
}

function inspect(rows, nodes, alert) {
  const returns = [], blocks = [], waits = [], queries = [], refs = [], failures = [];
  for (const row of rows) {
    const run = row.id;
    for (const s of nodes.get(run)?.steps ?? []) {
      const value = s.result;
      // 异常的步骤名也不能把自由文本带进脱敏报告。可按原件散列定位。
      const step = /^(?:review|impl|fix|plan|prog|main-check|main-wait)(?:-(?:\d+|ev))*$/.test(s.name)
        ? s.name : hash(s.name);
      if (s.status === 'failed') {
        const kind = ['agent', 'step', 'wait', 'ask', 'sleep'].includes(s.kind) ? s.kind : 'other';
        failures.push({ run, step, kind });
      }
      if (s.kind === 'agent' && finished(s) && /^review-\d/.test(s.name)) {
        const text = [...(Array.isArray(value?.issues) ? value.issues : []), value?.summary].filter(x => typeof x === 'string').join('\n');
        if (value?.verdict === 'fix') returns.push({ run, step, resumed: row.source === 'resume',
          clue: clue(text), evidence: hash(value) });
        const risk = reviewRisk(value);
        if (risk) alert({ run, step, ...risk });
      }
      if (s.kind === 'agent' && typeof value?.blocked === 'string' && value.blocked.trim())
        blocks.push({ run, step, clue: /额度|usage limit|session limit/i.test(value.blocked) ? 'quota' : 'unknown' });
      if (s.kind === 'sleep' && /^main-wait-\d+$/.test(step)) waits.push(s);
      if (s.kind === 'step' && /^main-check-\d+$/.test(step)) {
        queries.push(s);
        if (mainState(s) === 'unknown') refs.push({ run, step });
        if (mainState(s) === 'failing') alert({ run, step, reason: '主干曾失败' });
      }
    }
  }
  return { failures: failures.sort(order), returns: returns.sort(order), blocks: blocks.sort(order), checks: {
    unknown: refs.length, refs: refs.sort(order), waitMs: checkTime(waits), queryMs: checkTime(queries),
    deviceSleepMs: null, executionMs: null,
  } };
}

function scopeOf(u, rows, nodes, nights) {
  const root = rows.get(u.root), input = nodes.get(u.root).run.input;
  const host = input.night ? 'night' : u.changes.some(c => c.action === '交出') ? 'mixed'
    : input.autoloop === true ? 'host' : input.autoloop === false ? 'on' : 'unknown';
  // 显示名不足以认定同一方法。用实际派出参数和附加验收要求分组，不暴露正文。
  const version = labelOf(input.id);
  const { task, queued, input: original } = originalRequest(nodes.get(u.root).run, root.kind, nights.get(root.parent));
  if (typeof task !== 'string') return null;
  // 同模板不等于同任务。按 A2 的原始请求和实际派出正文分组，夜班补答不同也不能互作反例。
  const request = receipt({ ...original, task }, root.kind, queued ? null : u.root);
  const dispatch = hash([request.scope, input.task, input.autoloop ?? null, input.handoff ?? false]);
  const acceptance = version && task.includes(FOOTER) ? hash(task.slice(task.indexOf(FOOTER))) : null;
  const child = u.runs.map(id => rows.get(id)).filter(r => r.parent === u.root);
  return { project: u.project, dispatch, kind: root.kind, engine: root.version, host,
    preferred: ['codex','claude','antigravity'].includes(input.implementer) ? input.implementer : null,
    merge: typeof input.merge === 'boolean' ? input.merge : null,
    acceptance, version: version || (input.handoff === true ? '内置版' : '无版本标记'),
    childEngines: distinct(child.map(r => r.version)), resumeEngines: distinct(u.runs.map(id => rows.get(id))
      .filter(r => r.source === 'resume').map(r => r.version)) };
}

// 取同范围未触发信号的目标一起算证据指纹。新反例也会让旧候选失效，不用墙钟或日志日期判新。
function cardsOf(samples) {
  const cards = [];
  for (const group of Map.groupBy(samples, s => hash(s.scope)).values()) {
    const rules = new Map();
    for (const s of group) for (const match of s.matches) rules.set(match.rule, match);
    for (const match of rules.values()) {
      const { rule } = match;
      const cases = group.filter(s => s.matches.some(m => m.rule === rule)).map(s => s.record);
      const scope = group[0].scope;
      const other = group.filter(s => !s.matches.some(m => m.rule === rule)).map(s => s.record.goal);
      const evidence = hash(group.map(s => s.record));
      const until = '下一个同范围目标结束时核对，最多观察 30 天。到期仍缺对照就保留未知。';
      const method = hash([1, match, proposals[rule], scope, until]);
      const key = hash([method, evidence]);
      cards.push({ ...match, ...proposals[rule], scope, method, evidence, key, cases, other,
        count: cases.length, cost: sum(cases), avoidable: null, until });
    }
  }
  // 目前没有经核实的可避免介入次数。投入相同时优先已有凭据可直接复核的项。
  const priority = ['checks', 'blocked', 'stop', 'thinking', 'rework'];
  return cards.sort((a,b) => b.count - a.count || b.cost.knownMs - a.cost.knownMs ||
    priority.indexOf(a.rule) - priority.indexOf(b.rule) || a.key.localeCompare(b.key));
}

export function candidateReport(view, snapshot) {
  const nodes = new Map([...snapshot.nodes, ...(snapshot.reviews ?? [])].map(n => [n.run.runId, n]));
  const nights = new Map(snapshot.nights.map(n => [n.runId, n]));
  const units = new Map(view.units.map(u => [u.id, u]));
  const rows = new Map(view.rows.map(r => [r.id, r]));
  const samples = [], gaps = [], exceptions = [];
  for (const g of view.goals.toSorted(byId)) {
    const goal = g.id;
    const members = g.members.map(id => units.get(id)).filter(Boolean).sort(byId);
    const runs = distinct(members.flatMap(u => u.runs));
    const family = runs.map(id => rows.get(id)).filter(Boolean);
    const signals = inspect(family, nodes, item => exceptions.push({ goal, ...item }));
    for (const u of members) {
      if (u.sign?.status === 'reject' || u.quality === 'rejected')
        exceptions.push({ goal, run: u.root, reason: '本人退回' });
      if (u.quality === 'follow-up') exceptions.push({ goal, run: u.root, reason: '后续处理待核对' });
    }
    const gap = reason => gaps.push({ goal, runs, reason, failures: signals.failures });
    if (g.withdrawn) { gap('已撤回'); continue; }
    if (members.some(u => u.mode === 'trial')) { gap('试跑单列'); continue; }
    if (g.paused || g.engineering === 'unverified' || !members.length || members.length !== g.members.length ||
      members.some(u => u.sign?.status === 'reject' || u.quality !== 'unknown' || u.source === 'conflict') ||
      family.length !== runs.length || runs.some(id => !nodes.has(id))) {
      gap('目标或证据待核对');
      continue;
    }
    const scopes = members.map(u => scopeOf(u, rows, nodes, nights));
    const scope = scopes[0];
    if (scopes.some(s => !s || s.host === 'unknown' || hash(s) !== hash(scope)) ||
        family.some(r => !Number.isSafeInteger(r.version) || r.version < 1 || r.bucket === 'shared')) {
      gap('执行范围不一致或缺少模式、版本');
      continue;
    }
    const implementers = distinct(runs.flatMap(id => nodes.get(id).steps
      .filter(s => s.kind === 'agent' && /^(impl|fix)-\d/.test(s.name) && s.startedAt)
      .map(s => ['claude','codex','antigravity'].includes(s.who) ? s.who : 'unknown')));
    const record = { goal, runs, implementers, evidence: g.stamp, cost: g.cost, ...signals,
      items: members.flatMap(u => u.items.map(i => ({ done: i.done, pr: i.url?.split('/').at(-1) ?? null }))),
      original: members.map(u => ({ run: u.root, outcome: u.original })), engineering: g.engineering,
      resume: sum(family.filter(r => r.source === 'resume')), development: sum(family.filter(r => r.kind === 'dev')),
      changes: members.flatMap(u => u.changes), answers: members.reduce((n, u) => n + (u.answers ?? 0), 0) };
    const outcome = members.find(u => ['owner','parked','time','fail','stop'].includes(u.original))?.original ?? members[0].original;
    if (members.some(u => !['owner','parked','time','fail','stop','done','review'].includes(u.original))) {
      gap('原始结果待核对');
      continue;
    }
    const matches = matchedRules({ ...scope, source: 'first', outcome, fixes: g.cost.fixes,
      blocked: family.some(r => r.blocked), unknownChecks: signals.checks.unknown });
    samples.push({ scope, record, matches });
    if (signals.failures.length) gap('步骤失败，原因待复核');
    if (!matches.length && (g.engineering !== 'done' || g.cost.retried || g.cost.returned))
      gap('未交齐、重试或退回未命中规则');
  }
  for (const item of view.pending) gaps.push({ goal: item.id, reason: '待开工或待补记' });
  // 独立审查和孤立运行不充当新目标，但仍保留严重风险原件。
  inspect([...view.loose, ...view.reviews.map(r => r.run)].map(id => ({ id })), nodes, e => exceptions.push(e));
  for (const run of view.loose) gaps.push({ run, reason: '运行未归属' });
  for (const r of view.requests) if (r.state !== '已生效')
    gaps.push({ run: r.root, command: r.id, reason: r.state });
  for (const r of view.reviews) if (r.engineering !== 'done' || r.verdict === 'fix')
    gaps.push({ run: r.run, reason: '独立审查待核对或需返修' });
  if (!view.thinking) gaps.push({ reason: '思维评审不可读' });
  for (const t of (view.thinking ?? []).toSorted(byId)) {
    if (t.outcome !== 'done' || !t.evidence) { gaps.push({ goal: t.id, reason: '评审取舍待核对' }); continue; }
    const scope = { kind: 'thinking', engine: t.engine, host: 'on' };
    samples.push({ scope, record: { goal: t.id, evidence: t.evidence, cost: sum([]), rounds: t.rounds, points: t.points },
      matches: matchedRules({ ...t, ...scope, source: 'first' }) });
  }
  const cards = cardsOf(samples);
  const primary = {};
  for (const track of ['flow', 'host']) primary[track] = cards.find(c => c.track === track)?.key ?? null;
  const eligible = samples.filter(s => s.scope.kind !== 'thinking').length;
  const affected = samples.filter(s => s.scope.kind !== 'thinking' && s.matches.length).map(s => s.record);
  return { cards, primary, gaps: gaps.sort(order), exceptions: exceptions.sort(order),
    coverage: { goals: view.goals.length, eligible, excluded: view.goals.length - eligible,
      affected: affected.length, totalRuns: rows.size, thinking: view.thinking?.length ?? null },
    affected: sum(affected), total: view.total, shared: view.shared, unlinked: view.unlinked };
}
