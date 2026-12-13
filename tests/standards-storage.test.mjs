import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStandards } from '../workbench/standards.mjs';

const digest = (previous, event) => createHash('sha256').update(JSON.stringify([previous, event])).digest('hex');
class Fault extends Error {
  constructor(status, code, message) { super(message); this.code = code; this.status = status; }
}

test('开发版本日志兼容：读取已落盘的分步版本，再保存一次做完，旧文件不动且末条可回读', async t => {
  const root = mkdtempSync(join(tmpdir(), 'paios-versions-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'standards'), first = join(dir, '1.json'), head = dir + '.head';
  mkdirSync(dir);
  const at = '2026-12-13T01:23:45.000Z';
  const saved = { type: 'save', workflow: 'task', engine: 3, dev: 8, name: '旧版', implementer: 'claude',
    note: '保留原样', acceptance: '验证回退', at };
  const revision = digest('initial', saved);
  const original = JSON.stringify({ event: saved, checksum: revision });
  writeFileSync(first, original);
  linkSync(first, head);
  const open = () => createStandards({ dir, now: () => new Date(at), HttpError: Fault });
  const start = await open().read();
  assert.equal(start.task.versions[1].key, revision);
  assert.equal(start.task.versions[1].acceptance, saved.acceptance);
  const request = { revision, workflow: 'dev', name: '新版', implementer: 'codex', note: '只保存', acceptance: '核对结果' };
  const next = await open().save(request);
  assert.deepEqual(next.task, start.task);
  assert.equal(next.dev.selected, 0);
  assert.equal(readFileSync(first, 'utf8'), original);
  const second = join(dir, '2.json'), record = JSON.parse(readFileSync(second, 'utf8'));
  assert.equal(record.event.at, at);
  assert.equal(digest(revision, record.event), next.revision);
  assert.equal(statSync(second).ino, statSync(head).ino);
  assert.deepEqual(await open().read(), next);
  await assert.rejects(open().save(request), { code: 'STANDARD_CHANGED' });
  writeFileSync(first, original.replace('验证回退', '改写'));
  await assert.rejects(open().read(), { code: 'STANDARD_DAMAGED' });
});
