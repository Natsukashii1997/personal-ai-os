import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { devRun, makeT3Db, at } from './helpers/t3-db.mjs';
import { readT3 } from '../workbench/t3-db.mjs';
import { readCandidates, describeCandidates } from '../verify/candidates.mjs';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'cases-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const task = devRun({ id:'work', key:'dev/work/' });
  task.input = { ...task.input, id: 'work', merge: true, task: '不可复制的原始任务' };
  task.steps.unshift(['repo-full', 'step', at('0:00'), at('0:00'), 'someone/demo'],
    ['head-0', 'step', at('0:10'), at('0:10'), { ok:true, state:'OPEN', sha:'c'.repeat(40) }]);
  task.steps.push(['main-check-1', 'step', at('0:36'), at('0:36'), { state:'unknown' }]);
  const file = makeT3Db(join(dir, 't3'), { runs:[task] });
  const options = { homeDir:dir, dir, file, now:() => new Date(at('5:00')) };
  return { options, file, dir };
}

test('单快照只读报告，重开无写入，原件变化即暂停，原始正文不进入输出', async t => {
  const { options, file, dir } = await fixture(t);
  const before = await readdir(dir);
  let reads = 0;
  const r = await readCandidates({ ...options, readDb(fn) { reads++; return readT3(file, fn); } });
  assert.equal(reads, 1);
  assert.equal(r.cards[0]?.rule, 'checks');
  assert.equal(r.primary.host, null);
  assert.match(describeCandidates(r), /主干/);
  assert.match(describeCandidates(r), /托管.*证据/);
  assert.doesNotMatch(JSON.stringify(r) + describeCandidates(r), /不可复制|repo\/demo|连点会导出/);
  assert.deepEqual(await readCandidates(options), r);
  assert.deepEqual(await readdir(dir), before);
  const db = new DatabaseSync(file);
  db.prepare("UPDATE workflow_runs SET idempotency_key = 'old'").run();
  db.close();
  const next = await readCandidates(options);
  assert.equal(next.primary.flow, null);
  assert.equal(next.total.agents, r.total.agents);
  assert.ok(next.gaps.length);
});

test('目标日志损坏停止计算，不能用空账或报告标题代替', async t => {
  const { options, dir } = await fixture(t);
  await writeFile(join(dir, 'goals.head'), 'bad');
  await assert.rejects(readCandidates(options), { code:'GOALS_DAMAGED' });
});
