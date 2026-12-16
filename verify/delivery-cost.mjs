// A1：一次只读快照，按实际开发运行对账。root 仅为已核对的原运行候选，不判定业务目标完成。
import { isDeepStrictEqual } from 'node:util';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { readT3 } from '../workbench/t3-db.mjs';
import { childIssue, pullReferences, prUrlOf } from '../workbench/execution.mjs';
import { digest, commandKey } from '../workbench/handoff.mjs';
import { handoffEvidence } from '../workbench/handoff-evidence.mjs';
import { summarizeWork, taskSteps } from '../workbench/works.mjs';
import { labelOf } from '../workbench/public/standard-plan.js';

const time = t => typeof t === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(t) ? Date.parse(t) : NaN;
const finished = s => s?.status === 'completed' && time(s.startedAt) <= time(s.endedAt);
const byTime = (a, b) => (time(a.startedAt) || 0) - (time(b.startedAt) || 0);
const terminal = new Set(['completed', 'stopped', 'cancelled', 'failed', 'skipped']);
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_:-]{1,128}$/.test(id);
const urlOf = value => typeof value === 'string' ? prUrlOf(value).toLowerCase() : '';

// 步骤的库内主键是 (run_id, name)。重复快照可复用，冲突副本或无法区分的同名记录不能选一条猜。
function indexNodes(nodes) {
  const byId = new Map();
  for (const { run, steps, refs = [] } of nodes) {
    if (!validId(run.runId) || !['paios-dev', 'paios-task'].includes(run.workflow)) throw Error('工程身份无效');
    const names = new Set();
    for (const s of steps) {
      if (s.runId != null && s.runId !== run.runId) throw Error('步骤所属运行冲突');
      if (!s.name || names.has(s.name)) throw Error('步骤身份缺失或重复');
      names.add(s.name);
    }
    if (refs.some(r => r.runId != null && r.runId !== run.runId)) throw Error('引用所属运行冲突');
    const node = { run, steps: steps.toSorted((a, b) => byTime(a, b) || a.ordinal - b.ordinal || a.name.localeCompare(b.name)),
      refs: refs.toSorted((a, b) => String(a.url).localeCompare(String(b.url)) || String(a.at).localeCompare(String(b.at))) };
    if (byId.has(run.runId) && !isDeepStrictEqual(byId.get(run.runId), node)) throw Error('运行副本冲突');
    byId.set(run.runId, node);
  }
  return [...byId.values()].sort((a, b) => byTime(a.run, b.run) || a.run.runId.localeCompare(b.run.runId));
}

function emptyCost() {
  return { agents: 0, impl: 0, reviews: 0, returned: 0, fixes: 0, other: 0, failed: 0,
    retried: 0, attemptsUnknown: 0, knownMs: 0, unknownTime: 0 };
}

function countSteps({ run, steps }, at) {
  const cost = emptyCost();
  for (const s of steps) {
    if (s.kind !== 'agent') continue;
    cost.agents++;
    if (/^impl(?:-|$)/.test(s.name)) cost.impl++;
    else if (/^review-\d/.test(s.name)) {
      cost.reviews++;
      if (finished(s) && s.result?.verdict === 'fix') cost.returned++;
    } else if (/^fix-\d/.test(s.name)) cost.fixes++;
    else cost.other++;
    if (s.status === 'failed') cost.failed++;
    if (!Number.isSafeInteger(s.attempts) || s.attempts < 1) cost.attemptsUnknown++;
    else if (s.attempts > 1) cost.retried++;
    const from = time(s.startedAt), to = time(s.endedAt);
    if (time(run.startedAt) <= from && from <= to && to <= at && to <= (run.endedAt == null ? at : time(run.endedAt)))
      cost.knownMs += to - from;
    else cost.unknownTime++;
  }
  return cost;
}

export function sum(rows) {
  const total = emptyCost();
  for (const { cost } of rows) for (const key of Object.keys(total)) total[key] += cost[key];
  return total;
}

function pullIdentity(node, row) {
  const { run, steps } = node;
  const resume = run.input?.resume;
  const open = steps.find(s => s.name === 'open-pr')?.result;
  const raw = [...pullReferences(node), steps.find(s => s.name === 'impl' && s.kind === 'agent')?.result?.prUrl,
    typeof open === 'string' ? open : open?.url]
    .filter(v => v != null && v !== '');
  const urls = new Set(raw.map(urlOf));
  if (urls.size !== 1 || urls.has('')) return urls.size ? '改动地址无效或冲突' : '没有可核对的 PR';
  const [url] = urls;
  row.url = url;
  const repo = steps.find(s => s.name === 'repo-full');
  if (repo?.kind !== 'step' || !finished(repo) || typeof repo.result !== 'string' ||
      !url.startsWith('https://github.com/' + repo.result.toLowerCase() + '/pull/')) return '仓库归属待核对';
  // 对应工作流 readPr 已核对来源分支 paios/<原任务编号>。没有当时的成功回读，保留地址线索。
  const proof = steps.find(s => s.name === (resume != null ? 'resume-pr' : 'head-0'));
  const impl = steps.filter(s => s.kind === 'agent' && /^impl-/.test(s.name));
  if (![5, 6, 7, 8].includes(run.version) || proof?.kind !== 'step' || !finished(proof) || proof.result?.ok !== true || !/^[0-9a-f]{40}$/.test(proof.result.sha) ||
      !(time(repo.endedAt) <= time(proof.startedAt)) ||
      (resume == null && !(time(repo.endedAt) <= time(impl[0]?.startedAt) && time(impl.at(-1)?.endedAt) <= time(proof.startedAt)))) return '缺少分支回读';
  if (resume != null && (run.version !== 8 || urlOf(resume.url) !== url || !resume.id ||
      proof.result.state !== 'OPEN' || steps.some(s => s.kind === 'agent' && time(s.startedAt) < time(proof.endedAt))))
    return '续办来源或开工顺序待核对';
  return '';
}

// 拆解、确认和父任务身份约束整件工程。每个等待点单独核实，缺一份不能抹掉其他派发。
function checkChildren(tree, plan, handoff, linked) {
  const { run, steps, children } = tree;
  const version = { 1: 6, 2: 7, 3: 8 }[run.version];
  if (!version) return '分步与子运行版本不符';
  const split = steps.findLast(s => s.kind === 'agent' && /^plan/.test(s.name) && finished(s) && s.result?.steps?.length);
  const confirm = handoff ? handoff.confirm?.host === false : run.version >= 3 && run.input?.autoloop === false;
  const answer = steps.findLast(s => s.kind === 'ask' && /^ask-plan-ok-/.test(s.name));
  const approved = finished(answer) && answer.result?.choice === '按这个拆' && time(split?.endedAt) <= time(answer.startedAt);
  if (children.length && (!split || (confirm && !approved))) return '缺少派发前的拆解或确认';
  const waits = steps.filter(s => /^step-\d+$/.test(s.name));
  const starts = steps.filter(s => /^step-\d+\/start$/.test(s.name));
  const byWait = Map.groupBy(children, c => c.run.parentWait);
  const boundary = confirm ? answer : split;
  let issue = waits.length !== children.length || starts.length !== children.length ? '派发与子运行数量不符' : '';
  for (const [i, wait] of waits.entries()) {
    const n = Number(wait.name.slice(5));
    const kids = byWait.get(wait.name) ?? [];
    const items = plan.filter(p => p.n === n);
    const start = starts.find(s => s.name === wait.name + '/start');
    // 即使上一步的子运行脱落，下一步也必须在其等待结束及拆解确认后派出。
    const previous = waits[i - 1] ?? boundary;
    const [kid] = kids;
    let why = '';
    if (start?.kind !== 'step' || wait.kind !== 'wait' || !n || wait.name !== 'step-' + n || kids.length !== 1 || items.length !== 1 || !finished(wait))
      why = '子任务与计划不唯一';
    else if (kid.run.version !== version) why = '分步与子运行版本不符';
    else if ((i && previous.kind !== 'wait') || !finished(previous) || !(time(boundary?.endedAt) <= time(start.startedAt))) why = '启动或结束顺序不符';
    else if (kid.run.workflow !== 'paios-dev' || kid.run.input?.resume != null ||
        !Number.isFinite(time(kid.run.endedAt)) || wait.result?.outcome !== kid.run.status) why = '子任务结束记录不符';
    else why = childIssue(tree, kid.run, n, previous, wait);
    if (why) {
      issue ||= why;
      for (const child of kids) child.row.reason ||= why;
      continue;
    }
    linked.add(kid);
    // 停下时父任务会单独按分支查 PR。缺少子证据不能靠它认领，也不牵连其他有效子运行。
    const recovered = steps.find(s => s.name === 'pr-' + n)?.result?.pr;
    const links = [items[0].prUrl, wait.result?.value?.prUrl, recovered].filter(Boolean);
    if (kid.row.url && links.some(u => urlOf(u) !== kid.row.url)) kid.row.reason ||= '父子改动地址不一致';
  }
  return issue;
}

function measure(node, at) {
  const { run, steps } = node;
  const task = run.workflow === 'paios-task';
  const input = run.input;
  const source = input?.resume != null ? 'resume' : labelOf(input?.id).startsWith('试跑') ? 'trial' : 'first';
  const cost = countSteps(node, at);
  const row = { id: run.runId, parent: run.parentRunId ?? null, root: null, status: run.status, source,
    startedAt: run.startedAt, endedAt: run.endedAt, kind: task ? 'task' : 'dev', url: null, cost,
    answers: steps.filter(s => s.kind === 'ask' && finished(s) && time(run.startedAt) <= time(s.startedAt) &&
      time(s.endedAt) <= (run.endedAt ? time(run.endedAt) : at) && time(s.endedAt) <= at &&
      typeof s.result?.choice === 'string' && s.result.choice.trim()).length,
    blocked: steps.some(s => s.kind === 'agent' && typeof s.result?.blocked === 'string' && s.result.blocked.trim()),
    version: run.version, parentWait: run.parentWait ?? null, changes: [], reason: '' };
  // 开发来源由派发凭据决定，PR 缺失只影响成本的归属。
  node.pullIssue = task ? '' : pullIdentity(node, row);
  if (typeof input?.project !== 'string' || !input.project || typeof input.id !== 'string' || !input.id || run.key !== row.kind + '/' + input.id + '/') row.reason = '任务身份待核对';
  else if (!terminal.has(run.status) || !(time(run.startedAt) <= time(run.endedAt) && time(run.endedAt) <= at) || cost.unknownTime ||
      steps.some(s => !(time(run.startedAt) <= time(s.startedAt) && time(s.startedAt) <= time(s.endedAt) && time(s.endedAt) <= time(run.endedAt))))
    row.reason = '在途或时间不完整';
  return row;
}

export function nightIssue(run, night) {
  const p = run.input;
  if (run.parentRunId == null) return run.parentWait || p?.night ? '缺少派出记录' : '';
  const date = night?.input?.date, prefix = 'night-' + date + '-';
  if (!date || night.workflow !== 'paios-night' || typeof p?.id !== 'string' || !p.id.startsWith(prefix) ||
      run.parentWait !== 'item-' + p.id.slice(prefix.length) || p.night !== date ||
      (p.until != null && p.until !== night.input.until)) return '夜班身份不符';
  const starts = night.steps.filter(s => s.name === run.parentWait + '/start');
  const waits = night.steps.filter(s => s.name === run.parentWait);
  const [start] = starts, [wait] = waits;
  return starts.length === 1 && waits.length === 1 && start.kind === 'step' && finished(start) &&
    start.result === run.runId && wait.kind === 'wait' && finished(wait) && wait.result?.outcome === run.status &&
    time(night.startedAt) <= time(start.startedAt) && time(start.startedAt) <= time(run.startedAt) &&
    time(run.startedAt) <= time(start.endedAt) && time(start.endedAt) <= time(wait.startedAt) &&
    time(run.endedAt) <= time(wait.endedAt) && time(wait.endedAt) <= time(night.endedAt)
    ? '' : '夜班派出或等待待核对';
}

function bindRoots(nodes, nights, effective, goalRoots) {
  const parents = new Map(nodes.map(n => [n.run.runId, n]));
  const shifts = new Map(nights.map(n => [n.runId, n]));
  const groups = Map.groupBy(nodes, n => n.run.parentRunId);
  // 双向核实。丢失了父指针的子任务不能重新冒充顶层首发。
  for (const owner of [...nodes.map(n => ({ runId: n.run.runId, steps: n.steps })), ...nights]) {
    for (const s of owner.steps) {
      if (!/^(?:step-\d+|item-.+)\/start$/.test(s.name)) continue;
      const kid = parents.get(s.result);
      if (kid && (kid.run.parentRunId !== owner.runId || s.name !== kid.run.parentWait + '/start')) {
        kid.reverseConflict = true;
        kid.row.reason ||= '反向派出记录不符';
      }
    }
  }
  for (const node of nodes) {
    const { row, run } = node;
    const parent = parents.get(run.parentRunId);
    if (parent?.run.workflow === 'paios-task') continue;
    const night = shifts.get(run.parentRunId);
    row.reason ||= node.pullIssue || nightIssue(run, night);
    const children = row.kind === 'task' ? groups.get(row.id) ?? [] : [];
    const tree = { ...node, children, night };
    const handoff = handoffEvidence(tree);
    const plan = row.kind === 'task' ? taskSteps(run, node.steps, children) : [];
    const summary = summarizeWork(tree, { plan, handoff });
    row.outcome = summary.outcome;
    row.reason ||= handoff?.issue || '';
    const linked = new Set();
    if (row.kind === 'task') row.reason ||= checkChildren(tree, plan, handoff, linked);
    if (!row.reason) row.root = row.id;
    if (!handoff?.issue && (row.kind !== 'task' || !row.reason)) {
      for (const c of handoff?.changes ?? []) {
        if (!c.expired) effective.set(c.request, c);
      }
      row.changes = (handoff?.changes ?? []).map(c => ({ run: c.run, at: c.at,
        action: c.expired ? '到期' : c.previousUntil ? '调整截止' : c.host ? '交出' : '接回' }));
    }
    for (const kid of children) {
      const child = kid.row;
      if (!linked.has(kid)) child.reason ||= row.reason || '缺少派发等待记录';
      // 来源只取决于双向派发。PR 冲突、步骤时间缺失仍各自阻止成本归属。
      else if (!kid.reverseConflict && Number.isFinite(time(kid.run.startedAt))) child.source = row.source;
      // A2 目标层可保留有确切派出证据但未开 PR 的投入。A1 的 PR 归属仍需单独核实。
      if (!child.reason && kid.pullIssue === '没有可核对的 PR') goalRoots?.set(child.id, row.id);
      child.reason ||= kid.pullIssue;
      if (!child.reason) child.root = row.id;
      child.outcome = summarizeWork({ ...kid, children: [] }, { handoff: null }).outcome;
    }
  }
  for (const { row } of nodes) if (!row.root && !row.reason) row.reason = '根运行待核对';
}

function bindResumes(nodes) {
  const origins = Map.groupBy(nodes.filter(n => n.row.kind === 'dev' && n.row.source !== 'resume'), n => n.run.input?.id);
  const lastEnd = new Map();
  for (const { row, run } of nodes) {
    if (row.source !== 'resume' || row.reason) continue;
    const matches = (origins.get(run.input.resume.id) ?? []).filter(n => n.run.input.project === run.input.project);
    const [origin] = matches;
    if (matches.length !== 1 || origin.row.reason || origin.row.url !== row.url ||
        !(time(origin.run.endedAt) <= time(run.startedAt)) || lastEnd.get(row.url) > time(run.startedAt)) {
      row.reason = '未能核实唯一的原运行';
      row.root = null;
    } else {
      row.root = origin.row.root;
      row.resumedFrom = origin.row.id;
      lastEnd.set(row.url, time(run.endedAt));
    }
  }
}

// 命令和实际交接分账。登记可被覆盖或到期；仅用真实派发凭据核对生效，不能凭验证反推。
function requestsOf(commands, nodes, effective, at) {
  const roots = new Map(nodes.map(n => [n.run.runId, n.run]));
  const registered = Map.groupBy(commands.filter(c => c.steps.some(s => s.name === 'change-mode' && s.result === true)),
    c => c.input?.request);
  return commands.map(cmd => {
    const p = cmd.input, run = roots.get(p?.root);
    const row = { id: cmd.runId, root: run?.runId ?? null, state: '待核对' };
    if (!run?.input?.handoff || cmd.workflow !== 'paios-handoff' || cmd.version !== 1 ||
        p.taskId !== run.input.id || cmd.key !== commandKey(p) || typeof p.target !== 'boolean' ||
        p.request !== digest(p.root, p.turn, p.revision, p.target, p.until)) return row;
    row.action = p.target ? '交出' : '接回';
    const owner = cmd.steps.find(s => s.name === 'owner'), record = cmd.steps.find(s => s.name === 'change-mode');
    if (owner?.kind !== 'step' || !finished(owner) || owner.result !== run.input.project ||
        !(time(run.startedAt) <= time(owner.startedAt) && time(owner.endedAt) < p.expires && time(owner.endedAt) <= at)) return row;
    row.state = '已验证，未见登记';
    if (record?.kind !== 'step' || !finished(record) || record.result !== true ||
        !(time(owner.endedAt) <= time(record.startedAt) && time(record.endedAt) <= at)) return row;
    if (registered.get(p.request)?.length !== 1) return row;
    const c = effective.get(p.request);
    row.state = c && c.root === p.root && c.turn === p.turn + 1 && c.revision === p.revision + 1 &&
      c.host === p.target && c.until === p.until && time(record.startedAt) <= time(c.at) ? '已生效' : '已登记，未见生效';
    return row;
  });
}

export function deliveryCost({ nodes, nights, commands = [] }, at, goalRoots = null) {
  if (!Number.isFinite(at)) throw Error('缺少核对时刻');
  const all = indexNodes(nodes);
  const ids = new Map(all.map(n => [n.run.runId, n]));
  function unique(records) {
    const list = [];
    for (const r of records) {
      if (!validId(r.runId) || !Array.isArray(r.steps) || new Set(r.steps.map(s => s.name)).size !== r.steps.length ||
          r.steps.some(s => s.runId != null && s.runId !== r.runId)) throw Error('夜班或命令身份冲突');
      if (ids.has(r.runId)) {
        if (!isDeepStrictEqual(ids.get(r.runId), r)) throw Error('运行副本冲突');
        continue;
      }
      list.push(r);
      ids.set(r.runId, r);
    }
    return list.sort((a, b) => byTime(a, b) || a.runId.localeCompare(b.runId));
  }
  nights = unique(nights);
  commands = unique(commands);
  for (const n of all) n.row = measure(n, at);
  const effective = new Map();
  bindRoots(all, nights, effective, goalRoots);
  bindResumes(all);
  const rows = all.map(n => n.row);
  for (const r of rows) {
    r.bucket = r.reason ? 'unassigned' : 'assigned';
    if (r.reason) r.root = null;
  }
  const pulls = [];
  const unresolved = Map.groupBy(rows.filter(r => r.url && r.reason), r => r.url);
  for (const [url, group] of Map.groupBy(rows.filter(r => r.url && !r.reason), r => r.url)) {
    const roots = [...new Set(group.map(r => r.root))];
    if (roots.length > 1) for (const row of group) {
      // 保留各自经核实的发起关系，供目标两边展示引用并暂停比较。成本仍只进共享项。
      goalRoots?.set(row.id, row.root);
      row.bucket = 'shared';
      row.reason = '同一 PR 关联多个根运行';
      row.root = null;
    }
    pulls.push({ url, roots, runs: group.map(r => r.id), unresolved: (unresolved.get(url) ?? []).map(r => r.id),
      cost: sum(group), resumed: sum(group.filter(r => r.source === 'resume')) });
  }
  const buckets = Object.fromEntries(['assigned', 'shared', 'unassigned'].map(k => [k, sum(rows.filter(r => r.bucket === k))]));
  return { at, total: sum(rows), buckets, pulls, rows, requests: requestsOf(commands, all, effective, at) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const data = readT3(join(homedir(), '.t3/userdata/statev2.sqlite'), db => db.costs());
    console.log(JSON.stringify(deliveryCost(data, Date.now()), null, 2));
  } catch {
    console.error('执行记录读取不全或身份冲突，未生成对账表');
    process.exitCode = 1;
  }
}
