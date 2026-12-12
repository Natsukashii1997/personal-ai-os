// 真实 T3 探针（verify/t3-probe/paios-probe.ts）里的认领事务是按夜班取活那段另写的一份，不会跟着 workflows/paios.ts 自动变：
// 这里锁住两边读、判断、写的先后一样，夜班改了认领顺序就红，提醒去改探针、重跑 node verify/t3-probe/run.mjs。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
// 认领事务里各步的标志，按应有的先后：查停班 → 查上限 → 已被认领 → 写认领 → 计数加一 → 成功
const ORDER = ['halt.get', 'return "full"', 'return "taken"', 'c.set(', 'count.update(', 'return "ok"'];

// 每一段事务（夜班写 store.transaction(Effect.gen(…)，探针写 tx(Effect.gen(…)，好切换对照组）里含认领键的，取出那段代码
function claimBlocks(src, key, open = 'store.transaction(Effect.gen(') {
  const out = [];
  for (let at = src.indexOf(open); at >= 0; at = src.indexOf(open, at + 1)) {
    let depth = 0, end = at;
    for (let i = src.indexOf('(', at); i < src.length; i += 1) { if (src[i] === '(') depth += 1; else if (src[i] === ')' && --depth === 0) { end = i; break; } }
    const body = src.slice(at, end + 1);
    if (body.includes(key)) out.push(body);
  }
  return out;
}
const order = body => ORDER.map(t => [t, body.indexOf(t)]).filter(([, i]) => i >= 0);
const sorted = pairs => pairs.every(([, i], k) => k === 0 || i > pairs[k - 1][1]);

test('夜班的认领事务都按同一个先后：查停班 → 查上限 → 已被认领 → 写认领 → 计数 → 成功', () => {
  const blocks = claimBlocks(read('workflows/paios.ts'), '${claimedPrefix}${it.id}');
  assert.equal(blocks.length, 3, '夜班里认领事务的处数变了：核对 verify/t3-probe/paios-probe.ts 是否还照着它，重跑真实 T3 探针，再改这里');
  for (const b of blocks) assert.ok(sorted(order(b)), `先后变了：${JSON.stringify(order(b).map(([t]) => t))}`);
  assert.equal(blocks.filter(b => order(b).length === ORDER.length).length, 2, '带上限和计数的认领（取活）应有两处');
});

test('真实 T3 探针的认领事务和夜班取活那段先后一样，六步一步不少', () => {
  const [probe] = claimBlocks(read('verify/t3-probe/paios-probe.ts'), '${base}/claimed/${id}', 'tx(Effect.gen(');
  assert.ok(probe, '探针里的认领事务没找到');
  assert.deepEqual(order(probe).map(([t]) => t), ORDER);
  assert.ok(sorted(order(probe)));
});
