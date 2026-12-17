// 只有隔离测试组装追加能力。工作台不注册此日志、写入口或恢复动作。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hash, journal } from '../workbench/journal.mjs';
import { objectiveReport } from '../workbench/outcome-evidence.mjs';

const target = { project: 'desk', id: 'test' };
const goal = { ...target, version: 'v1' };
const scope = { project: 'app', chain: 'first', object: 'build', version: 'r1' };
const decide = { type: 'confirm', goal, actor: 'owner', ref: 'confirm', seq: 1, at: 10, seenAt: 11,
  statement: '核对实际使用', deadline: null, budget: { runs: null, wallMs: 500 },
  criteria: [{ ...scope, dimension: 'adoption', description: '已在使用', id: 'use', required: true }] };
const proof = { ...scope, goal, at: 15, seenAt: 16, ref: 'readback', criterion: 'use',
  source: 'runtime', trust: 'verified', mode: 'actual', verdict: 'pass' };
const batch = (decisions, evidence) => ({ size: decisions.length + evidence.length, decisions, evidence });
const initial = () => ({ decisions: [], evidence: [] });
const report = data => objectiveReport(target, { ...data, asOf: 20 });

function sampleLog(dir) {
  const invalid = () => { throw Error('样例不完整'); };
  return journal({ dir, now: () => new Date(20), initial, invalid, stale: invalid, writeError: invalid,
    apply(c, { event, checksum }) {
      const { size, decisions, evidence } = event;
      if (hash([c.revision, event]) !== checksum || !Array.isArray(decisions) || !Array.isArray(evidence) ||
          !size || size !== decisions.length + evidence.length) invalid();
      const next = { decisions: c.decisions.concat(decisions), evidence: c.evidence.concat(evidence) };
      report(next);
      Object.assign(c, next, { count: c.count + 1, revision: checksum });
    }
  });
}

async function exercise(root) {
  const dir = join(root, 'objective-sample');
  const log = sampleLog(dir);
  const before = await log.read();
  await log.append(structuredClone(before), batch([decide], []));
  const first = await log.read();
  assert.equal(report(first).versions[0].results.adoption, 'missing');
  await assert.rejects(log.append(structuredClone(first), { ...batch([], [proof]), size: 2 }), /不完整/);
  assert.deepEqual(await log.read(), first);
  await log.append(structuredClone(first), batch([], [proof]));
  const complete = await sampleLog(dir).read();
  assert.equal(complete.count, 2);
  assert.equal(report(complete).versions[0].results.adoption, 'met');
  assert.deepEqual(report(complete), report(batch([decide], [proof])));
  return { dir, complete };
}

test('隔离追加拒绝半批，重开与一次性计算一致。断尾不发布前缀或沿用成功', async t => {
  const root = await fs.mkdtemp(join(tmpdir(), 'objective-example-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const { dir, complete } = await exercise(root);
  const file = join(dir, '2.json'), raw = await fs.readFile(file);
  await fs.writeFile(file, raw.subarray(0, -1));
  await assert.rejects(sampleLog(dir).read(), /不完整/);
  assert.equal((await fs.stat(file)).size, raw.length - 1);
  await fs.writeFile(file, raw);
  assert.deepEqual(await sampleLog(dir).read(), complete);
});
