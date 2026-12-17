import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { appendSegment, development, handback, permission, readBatch, initialReview } from './helpers/objective-cases.mjs';

const read = key => JSON.parse(readFileSync(new URL('./fixtures/objectives/' + key + '.json', import.meta.url)));
const expected = read('expected');
const unknown = { adoption: 'unknown', acceptance: 'unknown', quality: 'unknown' };

// 输入是增量。先完成断言，才会打开下一份文件。核算函数没有文件名、原编号或答案。
function checkSeries(keys, mode) {
  let snapshot;
  for (const key of keys) {
    snapshot = appendSegment(snapshot, read(key));
    const { dimensions, source, ...facts } = development(snapshot);
    assert.deepEqual(facts, expected[key], key);
    assert.equal(source, mode);
    assert.deepEqual(dimensions, unknown);
  }
}

test('A 首次、再次、最后一次分别核算，建议暂停不抹掉真实后续投入', () => {
  checkSeries(['A1', 'A2', 'A5'], 'first');
});

test('A 不接收未来记录或晚于截点的步骤，也不靠运行名猜连续耗尽', () => {
  const a = read('A1'), b = read('A2');
  assert.throws(() => appendSegment(null, { ...a, runs: a.runs.concat(b.runs) }), /截点/);
  assert.throws(() => appendSegment(null, b), /缺少原计划/);
  const invalid = structuredClone(a);
  invalid.runs[0].steps[0][2] = a.until + 1;
  assert.throws(() => appendSegment(null, invalid), /时间/);
  const pair = appendSegment(appendSegment(null, a), b);
  pair.runs.forEach((r, i) => { r.id = 'attempt-' + i; });
  assert.equal(development(pair).pause, true);
  for (const change of [{ reason: null }, { reason: 'retry' }, { item: 'second' }, { status: 'failed' }]) {
    const other = structuredClone(pair);
    Object.assign(other.runs[1], change);
    assert.equal(development(other).pause, false);
  }
});

test('相邻时段不能拼错链或漏掉中间一段', () => {
  const first = appendSegment(null, read('A1'));
  assert.throws(() => appendSegment(first, read('C2')), /来源链/);
  assert.throws(() => appendSegment(first, read('A5')), /不连续/);
});

test('A 五次开发逐段核对，不能用累计值掩盖中途错误', () => {
  const a = appendSegment(appendSegment(appendSegment(null, read('A1')), read('A2')), read('A5'));
  assert.deepEqual(a.runs.map(r => [
    r.end - r.start, r.steps.reduce((n, [, start, end]) => n + end - start, 0),
    r.steps.filter(s => s[4] === 'fix').length, r.steps.filter(s => s[0].startsWith('fix-')).length,
    r.status, r.reason ?? null
  ]), [
    [2644801, 2641819, 3, 2, 'stopped', 'fix-limit'],
    [4089982, 3915217, 3, 2, 'stopped', 'fix-limit'],
    [5965495, 5961184, 3, 2, 'stopped', 'fix-limit'],
    [3774547, 3770350, 3, 2, 'stopped', 'fix-limit'],
    [2510650, 2167278, 1, 1, 'completed', null]
  ]);
});

test('B 父完子停，缺候选，保留认领且不重派', () => {
  const original = read('B');
  assert.deepEqual([original.order.status, original.order.outcome, original.worker.status,
    original.worker.repair, original.worker.bundle], ['completed', 'stopped', 'stopped', 'failed', null]);
  const { dimensions, ...facts } = handback(original);
  assert.deepEqual(facts, expected.B);
  assert.deepEqual(dimensions, unknown);
});

test('C 试跑两步交齐，工程之外三项仍要各自的证据', () => {
  checkSeries(['C1', 'C2'], 'trial');
  const both = appendSegment(appendSegment(null, read('C1')), read('C2'));
  for (const change of [{ merged: 'other' }, { checked: 'other' }, { checks: 'failed' }, { reviewed: null }]) {
    const sample = structuredClone(both);
    Object.assign(sample.runs[1].proof, change);
    assert.deepEqual(development(sample).missing, ['second']);
  }
});

test('反例 1 复测错版时明确缺当前版本，即使候选和复测都来自旧版', () => {
  const x = read('controls');
  x.retest.version = 'v1';
  for (const version of ['v2', 'v1']) {
    x.worker.bundle.version = version;
    assert.equal(handback(x).delivered, false);
    assert.equal(handback(x).next, 'verify-version-v2');
  }
});

test('反例 2 同号跨项目、对象或委托链，产物、复测、许可均不能串用', () => {
  for (const field of ['project', 'object', 'chain']) {
    const x = read('controls');
    const [allow] = x.decisions;
    for (const evidence of [x.worker.bundle, x.retest]) {
      const old = evidence[field];
      evidence[field] = 'elsewhere';
      assert.equal(handback(x).delivered, false);
      evidence[field] = old;
    }
    assert.equal(permission(x.scope, [{ ...allow, [field]: 'elsewhere' }]).valid, false);
    assert.equal(permission({ ...x.scope, [field]: 'elsewhere' }, [], permission(x.scope, [allow])).valid, false);
  }
  for (const patch of [{ parent: 'another' }, { id: 'another' }, { claim: 'another' }]) {
    const x = read('controls');
    Object.assign(x.worker, patch);
    assert.equal(handback(x).delivered, false);
    assert.equal(handback(x).redispatch, false);
  }
});

test('反例 3 乱序、重复、断后重开，旧决定迟到，新决定仍有效', () => {
  const { scope, decisions: [yes, no] } = read('controls');
  const first = permission(scope, [yes]);
  assert.equal(first.valid, true);
  const reopened = JSON.parse(JSON.stringify(first));
  const end = permission(scope, [yes, no]);
  assert.equal(end.valid, false);
  assert.deepEqual(permission(scope, [no, yes, no]), end);
  assert.deepEqual(permission(scope, [no], reopened), end);
  assert.deepEqual(permission(scope, [yes], end), end);
  const sample = appendSegment(appendSegment(null, read('A1')), read('A2'));
  const [a, b] = sample.runs;
  assert.deepEqual(development({ ...sample, runs: [b, a, b] }), development(sample));
  assert.equal(development({ ...sample, runs: [a, a] }).pause, false);
  assert.throws(() => development({ ...sample, runs: [a, { ...a, reason: 'other' }] }), /冲突/);
});

test('反例 4 断尾、半批和无权不推进检查点，不把未知当成没有新增', () => {
  const { scope, decisions: [yes, no] } = read('controls');
  const before = permission(scope, [yes]);
  const complete = () => JSON.stringify({ count: 1, events: [no] });
  for (const pull of [
    () => complete().slice(0, -1),
    () => JSON.stringify({ count: 2, events: [no] }),
    () => { throw Object.assign(Error('无读取权限'), { code: 'EACCES' }); }
  ]) {
    const after = readBatch(scope, pull, before);
    assert.deepEqual(after, { scope, checkpoint: 1, valid: null, state: 'unknown' });
    assert.deepEqual(readBatch(scope, complete, after), permission(scope, [yes, no]));
  }
  assert.equal(permission(scope, [no]).state, 'unknown');
  assert.equal(permission(scope, [yes, { ...yes, kind: 'withdraw' }]).state, 'unknown');
});

test('反例 5 换版或撤回使原开工资格失效，保留历史交付与投入', () => {
  const { scope, decisions: [yes, no] } = read('controls');
  const past = appendSegment(null, read('C1'));
  const before = development(past);
  const first = permission(scope, [yes]);
  for (const decision of [no, { ...no, kind: 'replace', to: 'v3' }]) {
    assert.equal(permission(scope, [decision], first).valid, false);
    assert.deepEqual(development(past), before);
  }
  assert.equal(permission({ ...scope, version: 'v3' }, [yes], first).valid, false);
  assert.ok(before.wallMs > 0);
  assert.deepEqual(before.missing, ['second']);
});

test('反例 6 正常交回只确认工程，换人、换件和缺独立复测会改变判断', () => {
  const x = read('controls');
  const got = handback(x);
  assert.equal(got.delivered, true);
  assert.equal(got.result, 'verified');
  assert.equal(got.redispatch, false);
  assert.deepEqual(got.dimensions, unknown);
  for (const patch of [{ reviewer: x.worker.bundle.author }, { artifact: 'other' }, { verdict: 'fail' }]) {
    assert.equal(handback({ ...x, retest: { ...x.retest, ...patch } }).delivered, false);
  }
  assert.equal(handback({ ...x, order: { ...x.order, outcome: 'stopped' } }).delivered, false);
  assert.equal(handback({ ...x, worker: { ...x.worker, status: 'stopped' } }).delivered, false);
  assert.equal(handback({ ...x, retest: null }).delivered, false);
  assert.equal(handback({ ...x, worker: { ...x.worker, bundle: null } }).delivered, false);
});

test('首审按单次开发的唯一主审裁决计，复审、补核、重复尝试均不追加首审', () => {
  const steps = read('A2').runs[0].steps;
  const first = steps.find(([name]) => name === 'review-0-0');
  assert.equal(initialReview(steps), 'fix');
  assert.equal(initialReview([...steps, first]), 'fix');
  assert.equal(initialReview([['review-0', 1, 2, 1, 'pass'], ['review-1', 3, 4, 1, 'fix']]), 'pass');
  assert.equal(initialReview([['review-extra', 1, 2, 1, 'pass']]), 'unknown');
  assert.equal(initialReview([first, [...first.slice(0, 4), 'pass']]), 'unknown');
  assert.equal(initialReview([['review-0', 1, 2, 1, null]]), 'unknown');
  assert.equal(initialReview([]), 'unknown');
});
