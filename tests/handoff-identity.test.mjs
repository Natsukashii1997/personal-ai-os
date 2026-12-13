import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkbenchApi } from '../workbench/server.mjs';

// 只替代 T3。让服务端从入口决定是否支持接力，重试时回读第一次实际派出或入队的内容。
function fixture() {
  const runs = [], queue = [], writes = [];
  const out = value => ({ stdout: JSON.stringify(value) });
  const api = createWorkbenchApi({
    homeDir: '/__handoff_identity__', personalAiOsPath: '/repo/demo',
    readDb: fn => fn({ store: () => queue, dispatchRuns: () => runs }),
    runT3: async ([, verb, sub, key, value]) => {
      if (verb === 'list') return out(runs);
      if (verb === 'store' && sub === 'list') return out(queue);
      const input = JSON.parse(value);
      writes.push(input);
      if (verb === 'start') {
        const run = { runId: 'run-1', workflow: sub, input, status: 'running' };
        runs.push(run);
        return out({ run });
      }
      if (verb === 'store' && sub === 'set') {
        queue.push({ key, value: input });
        return out({});
      }
      assert.fail('未约定的调用 ' + verb);
    },
  });
  return { api, writes };
}

for (const workflow of ['dev', 'task']) {
  for (const action of ['dispatchNow', 'enqueueTask']) {
    for (const handoff of [undefined, false, true]) {
      test(`${workflow} ${action} 已有接力标记 ${handoff}：同入口重试复用，另一入口同号拒绝`, async () => {
        const { api, writes } = fixture();
        const legacy = { workflow, id: 'same-id', project: '/repo/demo', task: '核对导出进度' };
        const standard = { ...legacy, standard: 'builtin' };
        const [same, other] = handoff ? [standard, legacy] : [legacy, standard];
        const first = await api[action](same);
        assert.equal(first.deduplicated, false);
        assert.equal(writes[0].handoff, handoff || undefined);
        if (handoff === false) writes[0].handoff = false; // 老记录也可能显式关闭
        const retry = await api[action](same);
        assert.equal(retry.deduplicated, true);
        assert.equal(retry.run?.runId ?? retry.item.id, first.run?.runId ?? first.item.id);
        await assert.rejects(api[action](other), { code: 'ID_CONFLICT', status: 409 });
        assert.equal(writes.length, 1);
        assert.equal(writes[0].handoff, handoff);
      });
    }
  }
}
