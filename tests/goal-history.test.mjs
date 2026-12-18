import test from 'node:test';
import assert from 'node:assert/strict';
import { replayHistory } from '../workbench/goal-history.mjs';
import { replayArchive } from '../workbench/goal-replay.mjs';

const ref = n => n.toString(16).padStart(64, '0');
const time = n => new Date(n).toISOString();
function row(n, patch = {}) {
  return { id: ref(n), kind: 'dev', version: 1, source: 'first', status: 'completed',
    outcome: 'done', startedAt: time(10), endedAt: time(20), root: ref(1), parent: ref(1),
    bucket: 'assigned', reason: '', resumedFrom: null, pull: ref(n + 10), ...patch };
}
function criterion(n) {
  return { step: n - 1, requirement: ref(n + 20), review: false, dropped: false, skipped: false,
    attempts: [ref(n)], pull: ref(n + 10), done: true };
}
function batch() {
  const root = row(1, { kind: 'task', parent: null, pull: null, startedAt: time(1), endedAt: time(25) });
  const unit = { id: ref(40), root: ref(1), project: ref(41), source: 'snapshot', mode: 'first',
    evidence: ref(42), runs: [ref(1), ref(2), ref(3)], items: [criterion(2), criterion(3)] };
  return { asOf: 100, complete: true, units: [unit], rows: [root, row(2), row(3)],
    loose: [], counts: { units: 1, rows: 3, loose: 0 } };
}
function goal(input) {
  const result = replayHistory(input);
  assert.equal(result.status, 'ok');
  return result.goals[0];
}

test('旧目标须逐项核对，工程交齐不推算采用、验收、质量或开工资格', () => {
  const b = batch();
  const g = goal(b);
  assert.equal(g.engineering, 'done');
  assert.deepEqual(g.criteria.map(c => c.done), [true, true]);
  assert.deepEqual(g.refs, b.units[0].runs);
  assert.equal(g.mayWork, false);
  assert.deepEqual([g.adoption, g.acceptance, g.quality], ['unknown', 'unknown', 'unknown']);
  b.units[0].engineering = 'done';
  Object.assign(b.rows[2], { outcome: 'parked', status: 'stopped' });
  assert.notEqual(goal(b).engineering, 'done');
});

test('半批、缺段、冲突或时点损坏时整批未知，无部分放行', () => {
  const changes = [
    b => { b.complete = false; }, b => { delete b.counts; }, b => { b.counts.rows++; },
    b => { b.rows.pop(); b.counts.rows--; }, b => { b.units[0].items[1].step = 3; },
    b => { b.rows[2].endedAt = time(101); }, b => { b.rows[2].startedAt = 'bad'; },
    b => { b.rows[1].startedAt = time(21); }, b => { b.rows[1].version = -1; },
    b => { b.units[0].project = '私密原文'; }, b => { b.units[0].items[1].done = 'false'; },
    b => { b.rows.push({ ...b.rows[0], outcome: 'owner' }); },
    b => { b.units.push({ ...b.units[0], project: ref(99) }); },
    b => { b.units.push({ ...b.units[0], id: ref(99) }); b.counts.units++; },
    b => { b.loose.push(ref(1)); b.counts.loose++; },
    b => { b.units[0].items.pop(); b.units[0].runs.pop(); },
    b => { b.units[0].items = []; }, b => { b.units[0].items[0].attempts.push(ref(99)); },
  ];
  for (const change of changes) {
    const b = batch();
    change(b);
    const result = replayHistory(b);
    assert.equal(result.status, 'unknown', String(change));
    assert.deepEqual(result.goals, []);
    assert.ok(!JSON.stringify(result).includes('私密原文'));
  }
  assert.equal(replayHistory(null).status, 'unknown');
});

test('按唯一标识计数，乱序和相同记录重放不改结果。无归属行保留且不另立目标', () => {
  const b = batch();
  b.loose.push(ref(8));
  b.rows.push(row(8, { bucket: 'unassigned', reason: '任务身份待核对', root: null, parent: null }));
  b.counts.loose++;
  b.counts.rows++;
  b.rows[0].note = '私密原文';
  const expected = replayHistory(b);
  assert.equal(expected.goals.length, 1);
  assert.deepEqual(expected.loose, [ref(8)]);
  assert.ok(!JSON.stringify(expected).includes('私密原文'));
  b.units[0].items.reverse();
  b.units[0].runs.reverse();
  b.rows.reverse();
  for (const key of ['units', 'rows', 'loose']) b[key].push(structuredClone(b[key][0]));
  const copy = structuredClone(b);
  assert.deepEqual(replayHistory(b), expected);
  assert.deepEqual(b, copy);
});

test('试跑只核工程事实，整链来源必须一致，不能拿正常运行冒充试跑', () => {
  const b = batch();
  b.units[0].mode = 'trial';
  assert.equal(goal(b).engineering, 'unverified');
  for (const row of b.rows) row.source = 'trial';
  const g = goal(b);
  assert.equal(g.engineering, 'done');
  assert.equal(g.mode, 'trial');
  assert.equal(g.mayWork, false);
  assert.match(g.next, /试跑/);
});

test('缺交付、跳过、删项均保留原范围，证据矛盾和无归属须列明', () => {
  for (const field of ['skipped', 'dropped']) {
    const b = batch();
    b.units[0].items[0][field] = true;
    assert.notEqual(goal(b).engineering, 'done');
    assert.equal(goal(b).criteria.length, 2);
  }
  const b = batch();
  b.rows[0].outcome = 'parked';
  Object.assign(b.rows[1], { bucket: 'unassigned', root: null, pull: null, reason: '没有可核对的 PR',
    outcome: 'parked', status: 'stopped' });
  Object.assign(b.units[0].items[0], { pull: null, done: false });
  assert.equal(goal(b).engineering, 'incomplete');
  b.rows[1].reason = '仓库归属待核对';
  assert.equal(goal(b).engineering, 'unverified');
  assert.ok(goal(b).blockers.length);
});

test('不能跨父运行、同单复用、跨根、漏掉子项，或仅凭父完成/仅凭子完成', () => {
  for (const change of [
    b => { b.rows[1].parent = ref(9); }, b => { b.rows[0].root = ref(9); },
    b => { b.rows[1].root = ref(9); }, b => { b.rows[1].reason = '仓库归属待核对'; },
    b => { b.rows[2].pull = b.units[0].items[1].pull = ref(12); },
    b => { b.units[0].items.pop(); }, b => { b.rows[0].outcome = 'parked'; },
    b => { b.rows[0].parent = ref(3); }, b => { b.rows[2].endedAt = time(26); },
    b => { b.units[0].items[0].done = false; },
  ]) {
    const b = batch();
    change(b);
    assert.equal(goal(b).engineering, 'unverified', String(change));
  }
});

test('续跑沿原链逐项补齐，不能重排、错接或重复签收', () => {
  const b = batch();
  b.rows[0].outcome = 'parked';
  Object.assign(b.rows[1], { status: 'stopped', outcome: 'parked' });
  b.rows.push(row(4, { source: 'resume', resumedFrom: ref(2), parent: null,
    startedAt: time(30), endedAt: time(50), pull: ref(12) }));
  b.counts.rows++;
  b.units[0].runs.push(ref(4));
  b.units[0].items[0].attempts.push(ref(4));
  assert.equal(goal(b).engineering, 'done');
  b.rows[3].resumedFrom = ref(3);
  assert.equal(goal(b).engineering, 'unverified');
  b.rows[3].resumedFrom = ref(2);
  b.units[0].items[0].attempts.reverse();
  assert.equal(goal(b).engineering, 'unverified');
});

test('单独开发只认本链，待核的相同交付物不能借给它签收', () => {
  const b = batch();
  Object.assign(b.units[0], { root: ref(2), items: [criterion(2)], runs: [ref(2)] });
  b.rows = [row(2, { root: ref(2), parent: null })];
  b.counts.rows = 1;
  assert.equal(goal(b).engineering, 'done');
  b.loose.push(ref(5));
  b.rows.push(row(5, { root: null, parent: null, pull: ref(12), bucket: 'unassigned', reason: '任务身份待核对' }));
  b.counts.rows++; b.counts.loose++;
  assert.equal(goal(b).engineering, 'unverified');
});

test('若有逐行项目证据，必须匹配目标。截止时间含当刻，跨出一毫秒整批未知', () => {
  const b = batch();
  b.asOf = 25;
  b.rows[2].project = b.units[0].project;
  assert.equal(goal(b).engineering, 'done');
  b.rows[2].project = ref(99);
  assert.equal(goal(b).engineering, 'unverified');
  b.asOf--;
  assert.equal(replayHistory(b).status, 'unknown');
});

test('同一项目下也须按根区分目标，不允许借用其他目标的签收', () => {
  const b = batch();
  b.units.push({ ...b.units[0], id: ref(77), evidence: ref(78), root: ref(7),
    items: [{ ...criterion(7), step: 1 }], runs: [ref(7)] });
  b.rows.push(row(7, { root: ref(7), parent: null }));
  b.counts.rows++; b.counts.units++;
  const original = replayHistory(b);
  assert.deepEqual(original.goals.map(g => g.engineering), ['done', 'done']);
  b.units.reverse();
  b.rows.reverse();
  assert.deepEqual(replayHistory(b), original);
  b.units[0].items[0].pull = b.rows[0].pull = ref(12);
  assert.deepEqual(replayHistory(b).goals.map(g => g.engineering), ['unverified', 'unverified']);
});

test('按冻结清单分批，重开前后与整批一致。最后一批短缺、跨来源、改计数、坏前缀均不能出进度', () => {
  const full = { ...batch(), source: ref(99), final: true, previous: null, loose: [ref(7)],
    counts: { units: 1, rows: 4, loose: 1 } };
  const loose = row(7, { parent: null, root: null, bucket: 'unassigned', pull: null });
  full.rows.push(loose);
  const expected = replayArchive(full);
  assert.equal(expected.goals[0].engineering, 'done');
  const a = { ...full, final: false, rows: [loose], units: [] };
  const prefix = replayArchive(a);
  assert.equal(prefix.status, 'pending');
  assert.deepEqual(prefix.goals, []);
  const old = prefix.checkpoint;
  const b = { ...full, rows: batch().rows.reverse(), loose: [], previous: old.digest };
  for (const patch of [{ source: ref(1) }, { complete: false }, { previous: null }, { asOf: 101 },
    { rows: [] }, { counts: batch().counts }, { rows: [...b.rows, row(7)] }]) {
    const r = replayArchive({ ...b, ...patch }, old);
    assert.equal(r.status, 'unknown');
    assert.deepEqual(r.checkpoint, old);
    assert.deepEqual(r.goals, []);
  }
  assert.equal(replayArchive(b, { ...old, loose: [] }).checkpoint, null);
  const saved = JSON.stringify(old);
  assert.equal(JSON.stringify(replayArchive(JSON.stringify(b), saved)), JSON.stringify(expected));
  assert.deepEqual(replayArchive({ ...full, rows: [...full.rows, ...full.rows].reverse() }), expected);
  assert.equal(replayArchive('{', expected.checkpoint).status, 'unknown');
});
