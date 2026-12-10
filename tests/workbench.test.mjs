import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  defaultAutoloopUntil,
  formatBeijingDate,
  formatBeijingDateTime,
  formatBeijingTime,
  formatDuration,
  generateTaskId,
  normalizeBeijingUntil,
} from '../workbench/public/time.js';
import { createWorkbenchServer, precheckVersion, sortQueueItems } from '../workbench/server.mjs';

function request(port, method, urlPath, { headers = {}, body = undefined } = {}) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { host: `127.0.0.1:${port}`, ...headers };
    const payload = body === undefined ? null : (typeof body === 'string' ? body : JSON.stringify(body));
    if (payload !== null && !Object.keys(reqHeaders).some(k => k.toLowerCase() === 'content-type')) {
      reqHeaders['content-type'] = 'application/json';
    }
    if (payload !== null) {
      reqHeaders['content-length'] = Buffer.byteLength(payload);
    }
    const req = http.request({ hostname: '127.0.0.1', port, method, path: urlPath, headers: reqHeaders }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* non-json */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

async function withServer(options, fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paios-wb-test-'));
  const projectsPath = path.join(tmpDir, 'projects.json');
  const dataDir = path.join(tmpDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  if (options.projectsJson !== false) {
    fs.writeFileSync(projectsPath, JSON.stringify(options.projectsJson ?? {
      projects: [
        { id: 'niuma-home', name: 'NiumaHome 牛马之家', path: '~/Documents/ChatGPT/个人/work/niuma-home', category: '活跃', github: 'Natsukashii1997/niuma-home', write_allowed: true },
        { id: 'ui-system', name: 'UI System 设计体系', path: '~/Documents/ChatGPT/个人/work/ui-system', category: '冻结', github: 'Natsukashii1997/ui-system', write_allowed: false },
      ],
    }));
  }

  const calls = [];
  const runT3 = options.runT3 ?? (async args => {
    calls.push(args);
    return { stdout: '[]', stderr: '' };
  });

  const server = createWorkbenchServer({
    homeDir: '/Users/tester',
    projectsPath: options.projectsPath ?? projectsPath,
    personalAiOsPath: '/Users/tester/Documents/ChatGPT/个人/work/personal-ai-os',
    dataDir,
    settleMs: 5,
    now: options.now ?? (() => new Date('2026-12-01T16:16:08.000Z')), // 北京时间 2026-12-02 00:16:08
    randomHex: options.randomHex ?? (() => 'a1b2c3'),
    runT3,
    // 运行记录默认是空的；store 和命令行那份共用，要真实形状的用 t3DbPath 指向夹具库
    ...(options.t3DbPath ? { t3DbPath: options.t3DbPath } : { readDb: fn => fn({ works: () => [], work: () => null, nights: () => options.nights ?? [], activity: () => [], store: prefix => [...(options.store ?? new Map())].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value })) }) }),
    github: options.github ?? { prs: async () => ({}), issues: async () => [] },
    sendFeishu: options.sendFeishu ?? (async () => { throw new Error('测试里不该发飞书'); }),
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    await fn({ port, calls, tmpDir, dataDir, projectsPath });
  } finally {
    // 断言失败时可能还有请求卡着没放行：直接断开，让测试变红而不是挂住
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

const PAIOS = '/Users/tester/Documents/ChatGPT/个人/work/personal-ai-os';

test('北京时间格式化：覆盖跨日与跨年转换，不直接截取 UTC', () => {
  assert.equal(formatBeijingDateTime('2026-12-01T16:16:08.056Z'), '2026-12-02 00:16');
  assert.equal(formatBeijingDate('2026-12-01T16:16:08.056Z'), '2026-12-02');
  assert.equal(formatBeijingTime('2026-12-01T16:16:08.056Z'), '00:16');
  assert.equal(formatBeijingDateTime('2026-12-31T16:30:00.000Z'), '2027-01-01 00:30');
  assert.equal(formatBeijingDateTime('invalid'), '—');

  assert.equal(defaultAutoloopUntil(new Date('2026-12-02T14:30:00.000Z')), '2026-12-03T07:00:00+08:00');
  assert.equal(defaultAutoloopUntil(new Date('2026-12-01T16:30:00.000Z')), '2026-12-02T07:00:00+08:00');
  assert.equal(defaultAutoloopUntil(new Date('2026-12-31T15:00:00.000Z')), '2027-01-01T07:00:00+08:00');

  assert.equal(normalizeBeijingUntil('2026-12-03T07:00'), '2026-12-03T07:00:00+08:00');
  assert.equal(normalizeBeijingUntil('2026-12-02T23:00:00Z'), '2026-12-03T07:00:00+08:00');
  assert.equal(normalizeBeijingUntil('2026-02-30T07:00'), null);
  assert.equal(normalizeBeijingUntil('not-a-date'), null);

  assert.equal(formatDuration('2026-12-02T00:00:00Z', '2026-12-02T00:00:42Z'), '42 秒');
  assert.equal(formatDuration('2026-12-02T00:00:00Z', '2026-12-02T00:15:00Z'), '15 分钟');
  assert.equal(formatDuration('2026-12-02T00:00:00Z', '2026-12-02T02:05:00Z'), '2 小时 5 分');
  assert.equal(generateTaskId(new Date('2026-12-01T16:16:08Z'), 'ab12ef'), '20261202-001608-ab12ef');
});

test('静态首页与项目名册：index.html 禁用缓存，projects.json 展开波浪线并附加 personal-ai-os', async () => {
  await withServer({}, async ({ port }) => {
    const home = await request(port, 'GET', '/');
    assert.equal(home.status, 200);
    assert.equal(home.headers['cache-control'], 'no-store');
    assert.match(home.text, /Personal AI OS 工作台/);

    const traversal = await request(port, 'GET', '/..%2Fserver.mjs');
    assert.equal(traversal.status, 400);

    const res = await request(port, 'GET', '/api/state');
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.projects[0].id, 'personal-ai-os');
    assert.equal(res.json.projects[0].path, '/Users/tester/Documents/ChatGPT/个人/work/personal-ai-os');
    const uiSys = res.json.projects.find(p => p.id === 'ui-system');
    assert.equal(uiSys.writeAllowed, false);
  });

  await withServer({ projectsJson: false }, async ({ port }) => {
    const res = await request(port, 'GET', '/api/state');
    assert.equal(res.status, 200);
    assert.equal(res.json.projects.length, 1);
    assert.equal(res.json.projects[0].id, 'personal-ai-os');
    assert.ok(res.json.projectsWarning);
  });
});

test('派单与入队权限校验与幂等重试：拦截禁写与名册外项目，同编号重试回读去重', async () => {
  const store = new Map();
  const startedRuns = [];
  const calls = [];
  await withServer({
    runT3: async args => {
      calls.push(args);
      if (args[1] === 'list') return { stdout: JSON.stringify(startedRuns), stderr: '' };
      if (args[1] === 'start') {
        const input = JSON.parse(args[4]);
        const run = { runId: `run-${input.id}`, workflow: 'paios-dev', title: `${input.id} ${input.task}`, status: 'waiting', detail: 'agent impl', idempotencyKey: args[6] };
        startedRuns.push(run);
        // 本机 T3 `workflow start --json` 的真实形状：{ run, steps }
        return { stdout: JSON.stringify({ run, steps: [] }), stderr: '' };
      }
      if (args[1] === 'store' && args[2] === 'set') {
        store.set(args[3], JSON.parse(args[4]));
        return { stdout: `Set ${args[3]}.\n`, stderr: '' };
      }
      if (args[1] === 'store' && args[2] === 'list') {
        const prefix = args[3] === '--json' ? '' : args[3];
        const items = [...store.entries()].filter(([k]) => !prefix || k.startsWith(prefix)).map(([key, value]) => ({ key, value }));
        return { stdout: JSON.stringify(items), stderr: '' };
      }
      return { stdout: '[]', stderr: '' };
    },
  }, async ({ port, projectsPath }) => {
    const originHeader = { origin: `http://127.0.0.1:${port}` };
    const allowedProj = '/Users/tester/Documents/ChatGPT/个人/work/niuma-home';
    const forbiddenProj = '/Users/tester/Documents/ChatGPT/个人/work/ui-system';
    const outsideProj = '/Users/tester/Documents/not-in-registry';

    // 1. 名册禁写项目：派单与入队均被 403 拒绝
    const forbidDispatch = await request(port, 'POST', '/api/dispatch', {
      headers: originHeader,
      body: { project: forbiddenProj, task: '改样式' },
    });
    assert.equal(forbidDispatch.status, 403);
    assert.equal(forbidDispatch.json.error.code, 'PROJECT_WRITE_FORBIDDEN');

    const forbidQueue = await request(port, 'POST', '/api/host', {
      headers: originHeader,
      body: { project: forbiddenProj, task: '改样式' },
    });
    assert.equal(forbidQueue.status, 403);

    // 2. 名册外路径：派单与入队均被 400 拒绝
    const outDispatch = await request(port, 'POST', '/api/dispatch', {
      headers: originHeader,
      body: { project: outsideProj, task: '乱写' },
    });
    assert.equal(outDispatch.status, 400);
    assert.equal(outDispatch.json.error.code, 'PROJECT_NOT_ALLOWED');

    const outQueue = await request(port, 'POST', '/api/host', {
      headers: originHeader,
      body: { project: outsideProj, task: '乱写' },
    });
    assert.equal(outQueue.status, 400);

    // 3. 派单幂等重试：相同客户端 id 第二次请求回读已存在运行，不再重复 start
    const d1 = await request(port, 'POST', '/api/dispatch', {
      headers: originHeader,
      body: { id: '20261202-001608-retry1', project: allowedProj, task: '修导出按钮' },
    });
    assert.equal(d1.status, 201);
    assert.equal(d1.json.deduplicated, false);
    assert.equal(d1.json.run.runId, 'run-20261202-001608-retry1');

    const startCountBefore = calls.filter(c => c[1] === 'start').length;
    const d2 = await request(port, 'POST', '/api/dispatch', {
      headers: originHeader,
      body: { id: '20261202-001608-retry1', project: allowedProj, task: '修导出按钮' },
    });
    assert.equal(d2.status, 200);
    assert.equal(d2.json.deduplicated, true);
    assert.equal(calls.filter(c => c[1] === 'start').length, startCountBefore);

    // 4. 入队幂等重试：相同 id 与内容不重复写；同 id 不同内容报 409
    const q1 = await request(port, 'POST', '/api/host', {
      headers: originHeader,
      body: { id: '20261202-001608-qretry', project: allowedProj, task: '今晚跑一次', implementer: 'antigravity' },
    });
    assert.equal(q1.status, 201);
    const setCountBefore = calls.filter(c => c[1] === 'store' && c[2] === 'set').length;

    const q2 = await request(port, 'POST', '/api/host', {
      headers: originHeader,
      body: { id: '20261202-001608-qretry', project: allowedProj, task: '今晚跑一次', implementer: 'antigravity' },
    });
    assert.equal(q2.status, 200);
    assert.equal(q2.json.deduplicated, true);
    assert.equal(calls.filter(c => c[1] === 'store' && c[2] === 'set').length, setCountBefore);

    const qConflict = await request(port, 'POST', '/api/host', {
      headers: originHeader,
      body: { id: '20261202-001608-qretry', project: allowedProj, task: '另一件事', implementer: 'antigravity' },
    });
    assert.equal(qConflict.status, 409);

    // 5. 动态更新 projects.json 把 niuma-home 设为禁写后，立刻生效
    fs.writeFileSync(projectsPath, JSON.stringify({
      projects: [{ id: 'niuma-home', name: 'NiumaHome 牛马之家', path: '~/Documents/ChatGPT/个人/work/niuma-home', category: '活跃', write_allowed: false }],
    }));
    const nowForbidden = await request(port, 'POST', '/api/host', {
      headers: originHeader,
      body: { project: allowedProj, task: '动态禁写后尝试' },
    });
    assert.equal(nowForbidden.status, 403);
  });
});

test('全部停止失败路径：运行列表非数组或回读仍有活跃运行时报错不谎报成功', async () => {
  // 场景 A：workflow list 返回非数组（如 {}），不能当空列表
  await withServer({
    runT3: async args => {
      if (args[1] === 'store' && args[2] === 'list') return { stdout: '[]', stderr: '' };
      if (args[1] === 'store' && args[2] === 'set') return { stdout: 'ok', stderr: '' };
      if (args[1] === 'list') return { stdout: '{"error":"unexpected"}', stderr: '' };
      return { stdout: '[]', stderr: '' };
    },
  }, async ({ port }) => {
    const res = await request(port, 'POST', '/api/stop-all', {
      headers: { origin: `http://127.0.0.1:${port}` },
      body: { confirm: true },
    });
    assert.equal(res.status, 502);
    assert.equal(res.json.error.code, 'T3_BAD_JSON');
  });

  // 场景 A2：关开关写入返回成功，回读仍是 on:true（哪怕结束时间已过）：按存的原值判断，不能报已停止
  await withServer({
    runT3: async args => {
      if (args[1] === 'store' && args[2] === 'list') return { stdout: JSON.stringify([{ key: 'paios/autoloop', value: { on: true, until: '2026-12-01T07:00:00+08:00' } }]), stderr: '' };
      if (args[1] === 'store' && args[2] === 'set') return { stdout: 'ok', stderr: '' };
      if (args[1] === 'list') return { stdout: '[]', stderr: '' };
      return { stdout: '[]', stderr: '' };
    },
  }, async ({ port }) => {
    const res = await request(port, 'POST', '/api/stop-all', { headers: { origin: `http://127.0.0.1:${port}` }, body: { confirm: true } });
    assert.equal(res.status, 502);
    assert.equal(res.json.error.code, 'STOP_ALL_INCOMPLETE');
  });

  // 场景 B：cancel 返回成功，但回读仍看到目标运行处于 running
  const store = new Map();
  await withServer({
    runT3: async args => {
      if (args[1] === 'store' && args[2] === 'list') {
        return { stdout: JSON.stringify([...store.entries()].map(([key, value]) => ({ key, value }))), stderr: '' };
      }
      if (args[1] === 'store' && args[2] === 'set') {
        store.set(args[3], JSON.parse(args[4]));
        return { stdout: 'ok', stderr: '' };
      }
      if (args[1] === 'list') {
        return { stdout: JSON.stringify([{ runId: 'stuck-1', workflow: 'paios-dev', status: 'running', endedAt: null }]), stderr: '' };
      }
      return { stdout: '{}', stderr: '' };
    },
  }, async ({ port }) => {
    const res = await request(port, 'POST', '/api/stop-all', {
      headers: { origin: `http://127.0.0.1:${port}` },
      body: { confirm: true },
    });
    assert.equal(res.status, 502);
    assert.equal(res.json.error.code, 'STOP_ALL_INCOMPLETE');
  });
});

test('安全守卫与失败路径（G-07 / G-39）：拦截跨源、非法 Host、超大正文及 t3 失败与超时', async () => {
  await withServer({
    runT3: async args => {
      if (args[1] === 'list') {
        const err = new Error('调用 t3 超时（15000ms）');
        err.code = 'T3_TIMEOUT';
        throw err;
      }
      return { stdout: 'not valid json', stderr: '' };
    },
  }, async ({ port }) => {
    const badHost = await request(port, 'GET', '/api/health', { headers: { host: 'evil.example:4317' } });
    assert.equal(badHost.status, 403);

    const badOrigin = await request(port, 'POST', '/api/hosting/open', {
      headers: { origin: 'https://evil.example' },
      body: { on: true },
    });
    assert.equal(badOrigin.status, 403);

    const nullOrigin = await request(port, 'POST', '/api/hosting/open', {
      headers: { origin: 'null' },
      body: { on: true },
    });
    assert.equal(nullOrigin.status, 403);

    const crossSite = await request(port, 'DELETE', '/api/queue/abc', {
      headers: { 'sec-fetch-site': 'cross-site' },
    });
    assert.equal(crossSite.status, 403);

    const badMime = await request(port, 'POST', '/api/hosting/open', {
      headers: { origin: `http://127.0.0.1:${port}`, 'content-type': 'text/plain' },
      body: '{"on":true}',
    });
    assert.equal(badMime.status, 415);

    const tooBig = await request(port, 'POST', '/api/dispatch', {
      headers: { origin: `http://127.0.0.1:${port}` },
      body: JSON.stringify({ project: '/a', task: 'x'.repeat(70 * 1024) }),
    });
    assert.equal(tooBig.status, 413);

    const badJson = await request(port, 'POST', '/api/hosting/open', {
      headers: { origin: `http://127.0.0.1:${port}` },
      body: '{broken',
    });
    assert.equal(badJson.status, 400);

    const timedOut = await request(port, 'DELETE', '/api/queue/some-id', { headers: { origin: `http://127.0.0.1:${port}` } });
    assert.equal(timedOut.status, 504);
    assert.equal(timedOut.json.error.code, 'T3_TIMEOUT');

    const badT3Json = await request(port, 'POST', '/api/precheck', { headers: { origin: `http://127.0.0.1:${port}` }, body: {} });
    assert.equal(badT3Json.status, 502);
    assert.equal(badT3Json.json.error.code, 'T3_BAD_JSON');
  });
});

// ───────── 第 2 轮审查返修（6843305）的回归测试 ─────────

function makeStoreT3({ store, runs, steps = {}, onCancel = null, onList = null, onStart = null, calls = null }) {
  let listCalls = 0;
  return async args => {
    if (calls) calls.push(args);
    if (args[1] === 'start' && onStart) return onStart(args);
    if (args[1] === 'store' && args[2] === 'list') {
      const prefix = args[3] === '--json' ? '' : args[3];
      const items = [...store.entries()].filter(([k]) => !prefix || k.startsWith(prefix)).map(([key, value]) => ({ key, value }));
      return { stdout: JSON.stringify(items), stderr: '' };
    }
    if (args[1] === 'store' && args[2] === 'set') {
      store.set(args[3], JSON.parse(args[4]));
      return { stdout: 'ok', stderr: '' };
    }
    if (args[1] === 'store' && args[2] === 'delete') {
      store.delete(args[3]);
      return { stdout: 'ok', stderr: '' };
    }
    if (args[1] === 'list') {
      listCalls += 1;
      if (onList) onList(listCalls, runs);
      return { stdout: JSON.stringify(runs), stderr: '' };
    }
    if (args[1] === 'show') {
      const s = typeof steps[args[2]] === 'function' ? steps[args[2]]() : (steps[args[2]] || []);
      const run = runs.find(r => r.runId === args[2]) || { runId: args[2] };
      return { stdout: JSON.stringify({ run, steps: s }), stderr: '' };
    }
    if (args[1] === 'cancel') {
      const hit = runs.find(r => r.runId === args[2]);
      if (onCancel) onCancel(hit, runs);
      else if (hit) { hit.status = 'cancelled'; hit.endedAt = '2026-12-01T16:20:00Z'; }
      return { stdout: '{}', stderr: '' };
    }
    return { stdout: '[]', stderr: '' };
  };
}

test('全部停止：两次查询之间新起的 paios 运行也要停；一直停不下来时如实报未停完', async () => {
  // 场景 A：取消夜班时它刚派出一条子任务，下一轮列出来继续取消，最后全部停下才报成功
  const store = new Map([['paios/autoloop', { on: true, until: '2026-12-02T07:00:00+08:00' }]]);
  const runs = [{ runId: 'n-1', workflow: 'paios-night', title: '夜班 2026-12-01（到 2026-12-02 07:00）', status: 'running', endedAt: null }];
  await withServer({
    runT3: makeStoreT3({
      store, runs,
      onCancel: (hit, all) => {
        hit.status = 'cancelled'; hit.endedAt = '2026-12-01T16:20:00Z';
        if (hit.runId === 'n-1') all.push({ runId: 'd-late', workflow: 'paios-dev', title: '刚派出的子任务', status: 'running', endedAt: null });
      },
    }),
  }, async ({ port }) => {
    const res = await request(port, 'POST', '/api/stop-all', { headers: { origin: `http://127.0.0.1:${port}` }, body: { confirm: true } });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.cancelled.map(r => r.runId), ['n-1', 'd-late']);
    assert.ok(runs.every(r => r.status === 'cancelled'));
    assert.equal(store.get('paios/autoloop').on, false);
  });

  // 场景 B：回读时有一条首轮之后才出现、而且取消不掉的运行：不能报成功
  const store2 = new Map();
  const runs2 = [{ runId: 'd-1', workflow: 'paios-dev', title: '任务一', status: 'running', endedAt: null }];
  await withServer({
    runT3: makeStoreT3({
      store: store2, runs: runs2,
      onCancel: (hit, all) => {
        if (hit.runId === 'd-1') {
          hit.status = 'cancelled'; hit.endedAt = '2026-12-01T16:20:00Z';
          all.push({ runId: 'd-stuck', workflow: 'paios-dev', title: '停不下来的任务', status: 'running', endedAt: null });
        }
      },
    }),
  }, async ({ port }) => {
    const res = await request(port, 'POST', '/api/stop-all', { headers: { origin: `http://127.0.0.1:${port}` }, body: { confirm: true } });
    assert.equal(res.status, 502);
    assert.equal(res.json.error.code, 'STOP_ALL_INCOMPLETE');
    assert.match(res.json.error.message, /停不下来的任务/);
  });
});

test('移除今晚队列：夜班已开工的如实拒绝；没开工的删掉并回读；删的同一刻开工也如实报告', async () => {
  const item = { id: '20261202-001608-a1b2c3', project: '/repo/paios', task: '任务', implementer: 'claude' };
  const key = `paios/queue/${item.id}`;
  const night = { runId: 'n-1', workflow: 'paios-night', title: '夜班 2026-12-01（到 2026-12-02 07:00）', status: 'waiting', endedAt: null };
  const gateGo = { name: `gate-q-${item.id}`, kind: 'step', status: 'completed', result: { go: true, why: '', at: '2026-12-01T16:30:00Z' } };

  // 场景 A：已过 gate，正在做：409，队列键保留
  const storeA = new Map([[key, item]]);
  await withServer({ runT3: makeStoreT3({ store: storeA, runs: [night], steps: { 'n-1': [{ name: 'plan', status: 'completed' }, gateGo] } }) }, async ({ port }) => {
    const res = await request(port, 'DELETE', `/api/queue/${item.id}`, { headers: { origin: `http://127.0.0.1:${port}` } });
    assert.equal(res.status, 409);
    assert.equal(res.json.error.code, 'QUEUE_ITEM_STARTED');
    assert.ok(storeA.has(key));
  });

  // 场景 B：夜班已把它记进计划但还没轮到：删掉、回读不在了
  const storeB = new Map([[key, item]]);
  await withServer({ runT3: makeStoreT3({ store: storeB, runs: [night], steps: { 'n-1': [{ name: 'plan', status: 'completed' }] } }) }, async ({ port }) => {
    const res = await request(port, 'DELETE', `/api/queue/${item.id}`, { headers: { origin: `http://127.0.0.1:${port}` } });
    assert.equal(res.status, 200);
    assert.equal(res.json.verified, true);
    assert.equal(storeB.has(key), false);
  });

  // 场景 C：删除前 gate 还没跑，删除后再看已经开工（删的同一刻被领走）：如实报告，不说移除成功
  const storeC = new Map([[key, item]]);
  let showCalls = 0;
  await withServer({
    runT3: makeStoreT3({ store: storeC, runs: [night], steps: { 'n-1': () => { showCalls += 1; return showCalls === 1 ? [] : [gateGo]; } } }),
  }, async ({ port }) => {
    const res = await request(port, 'DELETE', `/api/queue/${item.id}`, { headers: { origin: `http://127.0.0.1:${port}` } });
    assert.equal(res.status, 409);
    assert.match(res.json.error.message, /同一刻/);
  });

  // 夜班工作流开工前要再查一次队列键：被移除的不开工（工作台靠这个判断移除是否生效）
  const paiosTs = fs.readFileSync(new URL('../workflows/paios.ts', import.meta.url), 'utf8');
  const gateBlock = paiosTs.slice(paiosTs.indexOf('const gate = yield* step(`gate-'), paiosTs.indexOf('const base = {'));
  assert.match(gateBlock, /it\.source === "queue" && Option\.isNone\(yield\* store\.entry\(`paios\/queue\/\$\{it\.id\.slice\(2\)\}`/);
  assert.match(gateBlock, /已从今晚队列移除/);
});

test('页面和接口禁止被其他页面嵌入', async () => {
  await withServer({}, async ({ port }) => {
    for (const p of ['/', '/app.js', '/api/health']) {
      const res = await request(port, 'GET', p);
      assert.equal(res.headers['x-frame-options'], 'DENY', p);
      assert.match(res.headers['content-security-policy'], /frame-ancestors 'none'/, p);
    }
    const rejected = await request(port, 'POST', '/api/hosting/open', { headers: { origin: 'http://evil.example' }, body: { on: true } });
    assert.equal(rejected.headers['x-frame-options'], 'DENY');
  });
});

test('放进今晚队列：带 workflow（默认一次做完）和 order（排队尾）；上移下移改 order 并回读；夜班进行中不让改顺序', async () => {
  const store = new Map();
  const runs = [];
  let hex = 0;
  await withServer({ store, runT3: makeStoreT3({ store, runs }), randomHex: () => `00000${++hex}` }, async ({ port }) => {
    const origin = { origin: `http://127.0.0.1:${port}` };
    const a = await request(port, 'POST', '/api/host', { headers: origin, body: { project: PAIOS, task: '任务甲' } });
    assert.equal(a.status, 201);
    assert.equal(a.json.item.workflow, 'dev');
    assert.equal(a.json.item.order, 1);
    assert.equal(a.json.item.answers, '');
    const b = await request(port, 'POST', '/api/host', { headers: origin, body: { project: PAIOS, task: '任务乙', workflow: 'task' } });
    assert.equal(b.json.item.workflow, 'task');
    assert.equal(b.json.item.order, 2);
    const c = await request(port, 'POST', '/api/host', { headers: origin, body: { project: PAIOS, task: '任务丙' } });
    assert.equal(c.json.item.order, 3);
    const bad = await request(port, 'POST', '/api/host', { headers: origin, body: { project: PAIOS, task: '任务丁', workflow: 'night' } });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.error.code, 'INVALID_WORKFLOW');
    assert.equal(store.get(`paios/queue/${b.json.item.id}`).workflow, 'task');

    // 同编号重试：工作流不同算冲突，相同算去重
    const dupDiff = await request(port, 'POST', '/api/host', { headers: origin, body: { id: a.json.item.id, project: PAIOS, task: '任务甲', workflow: 'task' } });
    assert.equal(dupDiff.status, 409);
    const dupSame = await request(port, 'POST', '/api/host', { headers: origin, body: { id: a.json.item.id, project: PAIOS, task: '任务甲' } });
    assert.equal(dupSame.status, 200);
    assert.equal(dupSame.json.deduplicated, true);

    // 丙上移：顺序变成 甲、丙、乙，order 重排成 1..3；其余字段原样保留
    const up = await request(port, 'POST', `/api/queue/${c.json.item.id}/move`, { headers: origin, body: { direction: 'up' } });
    assert.equal(up.status, 200);
    assert.deepEqual(up.json.items.map(x => x.task), ['任务甲', '任务丙', '任务乙']);
    assert.equal(store.get(`paios/queue/${c.json.item.id}`).order, 2);
    assert.equal(store.get(`paios/queue/${b.json.item.id}`).order, 3);
    assert.equal(store.get(`paios/queue/${b.json.item.id}`).workflow, 'task');
    // 甲下移到第二
    const down = await request(port, 'POST', `/api/queue/${a.json.item.id}/move`, { headers: origin, body: { direction: 'down' } });
    assert.deepEqual(down.json.items.map(x => x.task), ['任务丙', '任务甲', '任务乙']);
    // 已在最前再上移：不动
    const top = await request(port, 'POST', `/api/queue/${c.json.item.id}/move`, { headers: origin, body: { direction: 'up' } });
    assert.equal(top.json.moved, false);
    const overview = await request(port, 'GET', '/api/state');
    assert.deepEqual(overview.json.queue.map(x => [x.task, x.order, x.workflow]), [['任务丙', 1, 'dev'], ['任务甲', 2, 'dev'], ['任务乙', 3, 'task']]);

    // 夜班进行中：拒绝改顺序，store 不变
    runs.push({ runId: 'n-1', workflow: 'paios-night', title: '夜班 2026-12-02（到 2026-12-03 07:00）', status: 'running', endedAt: null });
    const locked = await request(port, 'POST', `/api/queue/${a.json.item.id}/move`, { headers: origin, body: { direction: 'up' } });
    assert.equal(locked.status, 409);
    assert.equal(locked.json.error.code, 'NIGHT_ACTIVE');
    assert.equal(store.get(`paios/queue/${a.json.item.id}`).order, 2);
  });

  // 排序规则与夜班一致：order 小的先做，没有 order 的排最后，再按加入时间
  assert.deepEqual(sortQueueItems([
    { id: 'x', order: null, addedAt: '2026-12-01T01:00:00Z' },
    { id: 'y', order: 2, addedAt: '2026-12-01T03:00:00Z' },
    { id: 'z', order: 1, addedAt: '2026-12-01T04:00:00Z' },
    { id: 'w', addedAt: '2026-12-01T00:00:00Z' },
  ]).map(x => x.id), ['z', 'y', 'w', 'x']);
});

// 「已答」按任务和预检版本单独存（paios/precheck-answered/<编号>/<版本>），不写回预检键
const answeredMark = (store, id) => store.get(`paios/precheck-answered/${id}/${precheckVersion(store.get(`paios/precheck/${id}`))}`);

// 开班请求里「绑定本次预检」的部分：运行号 pc-ok（要在 runs 里是已完成的预检运行）+ 当前预检键的版本
const PC_RUN = { runId: 'pc-ok', workflow: 'paios-precheck-assigned', title: '预检', status: 'completed', endedAt: '2026-12-01T16:00:00Z', result: { checked: ['q-aaaa', 'q-bbbb', 'q-cccc'].map(id => ({ id, questions: [] })) } };
function boundPrecheck(store, extra = {}) {
  const versions = {};
  for (const k of store.keys()) {
    if (k.startsWith('paios/queue/')) {
      const id = k.slice('paios/queue/'.length);
      versions[id] = store.has(`paios/precheck/${id}`) ? precheckVersion(store.get(`paios/precheck/${id}`)) : null;
    }
  }
  return { runId: 'pc-ok', versions, ...extra };
}

test('白天「现在做」：带上所选工作流，autoloop:false；分步推进走 paios-task（key task/<id>/）', async () => {
  const store = new Map();
  const runs = [];
  const starts = [];
  await withServer({
    runT3: makeStoreT3({ store, runs, onStart: args => { starts.push(args); return { stdout: JSON.stringify({ run: { runId: `r-${starts.length}`, workflow: args[2], status: 'running' }, steps: [] }), stderr: '' }; } }),
  }, async ({ port }) => {
    const origin = { origin: `http://127.0.0.1:${port}` };
    const dev = await request(port, 'POST', '/api/dispatch', { headers: origin, body: { id: 'day-dev-1', project: PAIOS, task: '小活' } });
    assert.equal(dev.status, 201);
    const task = await request(port, 'POST', '/api/dispatch', { headers: origin, body: { id: 'day-task-1', project: PAIOS, task: '大活', workflow: 'task', implementer: 'codex' } });
    assert.equal(task.status, 201);
    assert.equal(task.json.run.runId, 'r-2');
  });
  assert.equal(starts[0][2], 'paios-dev');
  assert.deepEqual(JSON.parse(starts[0][4]), { project: PAIOS, task: '小活', id: 'day-dev-1', implementer: 'claude', merge: true, autoloop: false });
  assert.equal(starts[0][6], 'dev/day-dev-1/');
  assert.equal(starts[1][2], 'paios-task');
  assert.deepEqual(JSON.parse(starts[1][4]), { project: PAIOS, task: '大活', id: 'day-task-1', implementer: 'codex', autoloop: false });
  assert.equal(starts[1][6], 'task/day-task-1/');
});

test('睡前预检：启动 paios-precheck-assigned 并带上队列编号；预检还没上线时按已有结果返回；按运行编号读结果', async () => {
  const q1 = { id: 'q-aaaa', project: PAIOS, task: '任务甲', implementer: 'claude', workflow: 'dev', order: 1, addedAt: '2026-12-01T15:00:00Z' };
  const q2 = { id: 'q-bbbb', project: PAIOS, task: '任务乙', implementer: 'claude', workflow: 'task', order: 2, addedAt: '2026-12-01T15:01:00Z' };
  const store = new Map([['paios/queue/q-aaaa', q1], ['paios/queue/q-bbbb', q2]]);
  const runs = [{ runId: 'pc-1', workflow: 'paios-precheck-assigned', title: '预检', status: 'running', endedAt: null }];
  const starts = [];
  await withServer({
    runT3: makeStoreT3({ store, runs, onStart: args => { starts.push(args); return { stdout: JSON.stringify({ run: { runId: 'pc-1', workflow: 'paios-precheck-assigned', status: 'running', title: '预检' }, steps: [] }), stderr: '' }; } }),
  }, async ({ port }) => {
    const origin = { origin: `http://127.0.0.1:${port}` };
    const res = await request(port, 'POST', '/api/precheck', { headers: origin, body: {} });
    assert.equal(res.status, 200);
    assert.equal(res.json.available, true);
    assert.equal(res.json.runId, 'pc-1');
    assert.equal(starts[0][2], 'paios-precheck-assigned');
    assert.deepEqual(JSON.parse(starts[0][4]), { ids: ['q-aaaa', 'q-bbbb'] });
    assert.match(starts[0][6], /^precheck-assigned\/q-aaaa\+q-bbbb\/\d{14}$/);

    // 运行中：结果还没出
    const mid = await request(port, 'GET', '/api/precheck?runId=pc-1');
    assert.equal(mid.json.run.isActive, true);
    // 跑完：读 paios/precheck/<id>
    runs[0].status = 'completed'; runs[0].endedAt = '2026-12-01T15:10:00Z';
    store.set('paios/precheck/q-aaaa', { questions: [{ q: '要不要顺手改文案？', recommendation: '不改' }] });
    store.set('paios/precheck/q-bbbb', { questions: [] });
    const done = await request(port, 'GET', '/api/precheck?runId=pc-1');
    assert.equal(done.json.run.status, 'completed');
    assert.deepEqual(done.json.results, {
      'q-aaaa': { questions: [{ q: '要不要顺手改文案？', recommendation: '不改' }], answeredAt: null },
      'q-bbbb': { questions: [], answeredAt: null },
    });
  });

  // 预检工作流还没装上：不报错，返回「预检还没上线」和已有的结果
  const store2 = new Map([['paios/queue/q-aaaa', q1], ['paios/precheck/q-aaaa', { questions: [{ q: '旧问题', recommendation: '旧推荐' }] }]]);
  await withServer({
    runT3: makeStoreT3({ store: store2, runs: [], onStart: () => { const e = new Error('t3 命令执行失败：No workflow named paios-precheck-assigned is registered.'); e.code = 'T3_EXEC_FAILED'; e.stderr = 'No workflow named paios-precheck-assigned is registered.\n'; throw e; } }),
  }, async ({ port }) => {
    const res = await request(port, 'POST', '/api/precheck', { headers: { origin: `http://127.0.0.1:${port}` }, body: {} });
    assert.equal(res.status, 200);
    assert.equal(res.json.available, false);
    assert.equal(res.json.message, '预检还没上线');
    assert.deepEqual(res.json.results['q-aaaa'].questions, [{ q: '旧问题', recommendation: '旧推荐' }]);
  });

  // 启动回包不是 { run, steps } 的形状（拿不到运行编号）：照实报错，不当成已启动
  await withServer({
    runT3: makeStoreT3({ store: new Map([['paios/queue/q-aaaa', q1]]), runs: [], onStart: () => ({ stdout: JSON.stringify({ runId: 'pc-9', workflow: 'paios-precheck-assigned' }), stderr: '' }) }),
  }, async ({ port }) => {
    const res = await request(port, 'POST', '/api/precheck', { headers: { origin: `http://127.0.0.1:${port}` }, body: {} });
    assert.equal(res.status, 502);
    assert.equal(res.json.error.code, 'PRECHECK_NO_RUN');
  });

  // 「没找到」之类的别的错误文案不当成「没装」：照实报错
  await withServer({
    runT3: makeStoreT3({ store: new Map([['paios/queue/q-aaaa', q1]]), runs: [], onStart: () => { const e = new Error('t3 命令执行失败：workflow input not found'); e.code = 'T3_EXEC_FAILED'; e.stderr = 'workflow input not found'; throw e; } }),
  }, async ({ port }) => {
    const res = await request(port, 'POST', '/api/precheck', { headers: { origin: `http://127.0.0.1:${port}` }, body: {} });
    assert.equal(res.status, 502);
  });

  // 其他启动失败照实报错；队列空不预检
  await withServer({
    runT3: makeStoreT3({ store: new Map([['paios/queue/q-aaaa', q1]]), runs: [], onStart: () => { const e = new Error('调用 t3 超时（15000ms）'); e.code = 'T3_TIMEOUT'; throw e; } }),
  }, async ({ port }) => {
    const res = await request(port, 'POST', '/api/precheck', { headers: { origin: `http://127.0.0.1:${port}` }, body: {} });
    assert.equal(res.status, 504);
  });
  await withServer({ runT3: makeStoreT3({ store: new Map(), runs: [] }) }, async ({ port }) => {
    const res = await request(port, 'POST', '/api/precheck', { headers: { origin: `http://127.0.0.1:${port}` }, body: {} });
    assert.equal(res.status, 400);
    assert.equal(res.json.error.code, 'QUEUE_EMPTY');
  });
});

test('开班：答了的预检问题写进各项 answers、answeredAt，并写 paios/autoloop（mode:"assigned"、until、by）', async () => {
  const q1 = { id: 'q-aaaa', project: PAIOS, task: '任务甲', implementer: 'claude', workflow: 'dev', order: 1, answers: '', addedAt: '2026-12-01T15:00:00Z' };
  const q2 = { id: 'q-bbbb', project: PAIOS, task: '任务乙', implementer: 'antigravity', workflow: 'task', order: 2, answers: '', addedAt: '2026-12-01T15:01:00Z' };
  const q3 = { id: 'q-cccc', project: PAIOS, task: '任务丙', implementer: 'claude', workflow: 'dev', order: 3, answers: '', addedAt: '2026-12-01T15:02:00Z' };
  const store = new Map([
    ['paios/autoloop', { on: false, until: '2026-12-01T07:00:00+08:00', by: 'workbench', maxItems: 4 }],
    ['paios/queue/q-aaaa', q1], ['paios/queue/q-bbbb', q2], ['paios/queue/q-cccc', q3],
    ['paios/precheck/q-aaaa', { questions: [{ q: '要不要顺手改文案？', recommendation: '不改' }, { q: '用哪个库？', recommendation: '用内置模块' }] }],
    ['paios/precheck/q-bbbb', { questions: [{ q: '拆几步？', recommendation: '三步' }] }],
    ['paios/precheck/q-cccc', { questions: [] }],
  ]);
  const runs = [PC_RUN];
  await withServer({ store, runT3: makeStoreT3({ store, runs }) }, async ({ port }) => {
    const origin = { origin: `http://127.0.0.1:${port}` };
    const ok = await request(port, 'POST', '/api/hosting/open', { headers: origin, body: { precheck: boundPrecheck(store),
      until: '2026-12-02T06:30',
      answers: {
        'q-aaaa': [{ q: '要不要顺手改文案？', choice: 'recommend', text: '页面传来的推荐不算数' }, { q: '用哪个库？', choice: 'custom', text: '用 node:test' }],
        'q-bbbb': [{ q: '拆几步？', choice: 'recommend' }],
      },
    } });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.verified, true);
    assert.deepEqual(ok.json.answered.sort(), ['q-aaaa', 'q-bbbb']);
    assert.deepEqual(store.get('paios/autoloop'), { on: true, until: '2026-12-02T06:30:00+08:00', by: 'workbench', maxItems: 4, mode: 'assigned' });
    assert.equal(store.get('paios/queue/q-aaaa').answers, '问：要不要顺手改文案？\n答：按推荐：不改\n\n问：用哪个库？\n答：用 node:test');
    assert.equal(store.get('paios/queue/q-bbbb').answers, '问：拆几步？\n答：按推荐：三步');
    assert.equal(store.get('paios/queue/q-cccc').answers, '');
    // 其余字段原样保留
    assert.equal(store.get('paios/queue/q-bbbb').workflow, 'task');
    assert.equal(store.get('paios/queue/q-bbbb').order, 2);
    assert.equal(answeredMark(store, 'q-aaaa')?.answeredAt, '2026-12-01T16:16:08.000Z');
    assert.equal(store.get('paios/precheck/q-aaaa').answeredAt, undefined, '预检键本身不再被开班接口改写');
    assert.equal(answeredMark(store, 'q-cccc'), undefined, '没答的不标已答');
    assert.equal(store.get('paios/precheck/q-cccc').answeredAt, undefined);
    assert.equal(store.get('paios/precheck/q-aaaa').questions.length, 2);

    // 已答过（answeredAt 在）的不再要求重答；不带 until 用下一个 07:00；测试模式留下的开班时间（from）丢掉，开班即开始
    store.set('paios/autoloop', { on: false, from: '2026-12-02T15:00:00.000Z', until: '2026-12-01T07:00:00+08:00', by: 'workbench' });
    const again = await request(port, 'POST', '/api/hosting/open', { headers: origin, body: { precheck: boundPrecheck(store), answers: {} } });
    assert.equal(again.status, 200);
    assert.deepEqual(store.get('paios/autoloop'), { on: true, until: '2026-12-02T07:00:00+08:00', by: 'workbench', mode: 'assigned' });

    // 夜班进行中不能重新开班
    runs.push({ runId: 'n-1', workflow: 'paios-night', title: '夜班 2026-12-01（到 2026-12-02 07:00）', status: 'running', endedAt: null });
    const busy = await request(port, 'POST', '/api/hosting/open', { headers: origin, body: { precheck: boundPrecheck(store), answers: {} } });
    assert.equal(busy.status, 409);
    assert.equal(busy.json.error.code, 'NIGHT_ACTIVE');

    // 这一班期（北京时间 00:16 算 12-01 班）已开过夜班：定时检查不会再开，开班要拦住，开关不动
    store.set('paios/autoloop', { on: false, until: '2026-12-01T07:00:00+08:00', by: 'workbench' });
    runs[runs.length - 1] = { ...runs[runs.length - 1], status: 'completed', endedAt: '2026-12-01T16:10:00Z' };
    const done = await request(port, 'POST', '/api/hosting/open', { headers: origin, body: { precheck: boundPrecheck(store), answers: {} } });
    assert.equal(done.status, 409);
    assert.equal(done.json.error.code, 'NIGHT_DONE');
    runs[runs.length - 1] = { ...runs[runs.length - 1], title: 'paios-night night/2026-12-01/' };
    assert.equal((await request(port, 'POST', '/api/hosting/open', { headers: origin, body: { precheck: boundPrecheck(store), answers: {} } })).json.error.code, 'NIGHT_DONE');
    // 结束时间跨过中午 12 点：下一班期（12-02）没开过，定时检查会在那一班开，放行
    const cross = await request(port, 'POST', '/api/hosting/open', { headers: origin, body: { precheck: boundPrecheck(store), until: '2026-12-02T13:00', answers: {} } });
    assert.equal(cross.status, 200);
    store.set('paios/autoloop', { on: false, until: '2026-12-01T07:00:00+08:00', by: 'workbench' });
    // 别的班期（测试用日期键）开过不算
    runs[runs.length - 1] = { ...runs[runs.length - 1], title: '夜班 2026-12-01-asg（到 2026-12-01 17:00）' };
    // 结束时间赶不上下一次定时检查（5 分钟一次）：拦住
    const soon = await request(port, 'POST', '/api/hosting/open', { headers: origin, body: { precheck: boundPrecheck(store), until: '2026-12-02T00:20', answers: {} } });
    assert.equal(soon.status, 400);
    assert.equal(soon.json.error.code, 'UNTIL_TOO_SOON');
    assert.equal(store.get('paios/autoloop').on, false);
    const later = await request(port, 'POST', '/api/hosting/open', { headers: origin, body: { precheck: boundPrecheck(store), until: '2026-12-02T00:23', answers: {} } });
    assert.equal(later.status, 200);
    assert.equal(store.get('paios/autoloop').on, true);
  });

  // 队列空：不开班
  const empty = new Map([['paios/autoloop', { on: false, until: '2026-12-01T07:00:00+08:00' }]]);
  await withServer({ runT3: makeStoreT3({ store: empty, runs: [] }) }, async ({ port }) => {
    const res = await request(port, 'POST', '/api/hosting/open', { headers: { origin: `http://127.0.0.1:${port}` }, body: { answers: {} } });
    assert.equal(res.status, 400);
    assert.equal(res.json.error.code, 'QUEUE_EMPTY');
    assert.equal(empty.get('paios/autoloop').on, false);
  });
});

test('开班：时间窗口按开关生效时刻核对；中午前开班，新班期只剩不到一个检查间隔也拦住', async () => {
  const q1 = { id: 'q-aaaa', project: PAIOS, task: '任务甲', implementer: 'claude', workflow: 'dev', order: 1, answers: '', addedAt: '2026-12-01T15:00:00Z' };
  const fresh = () => new Map([
    ['paios/autoloop', { on: false, until: '2026-12-01T07:00:00+08:00', by: 'workbench' }],
    ['paios/queue/q-aaaa', q1], ['paios/precheck/q-aaaa', { questions: [] }],
  ]);
  // 北京时间 11:54 开班、12:00:30 截止：12-01 班已开过，12-02 班只剩 30 秒，赶不上一次检查
  const noonStore = fresh();
  const noonRuns = [PC_RUN, { runId: 'n-1', workflow: 'paios-night', title: '夜班 2026-12-01（到 2026-12-02 07:00）', status: 'completed', endedAt: '2026-12-01T23:00:00Z' }];
  await withServer({ runT3: makeStoreT3({ store: noonStore, runs: noonRuns }), now: () => new Date('2026-12-02T03:54:00Z') }, async ({ port }) => {
    const origin = { origin: `http://127.0.0.1:${port}` };
    const res = await request(port, 'POST', '/api/hosting/open', { headers: origin, body: { precheck: boundPrecheck(noonStore), until: '2026-12-02T12:00:30', answers: {} } });
    assert.equal(res.status, 409);
    assert.equal(res.json.error.code, 'NIGHT_DONE');
    assert.match(res.json.error.message, /2026-12-01 这一班已经开过.*2026-12-02 这一班到结束时间不足 6 分钟/);
    assert.equal(noonStore.get('paios/autoloop').on, false);
    // 截止 12:10：12-02 班留得出一个检查间隔，放行
    const ok = await request(port, 'POST', '/api/hosting/open', { headers: origin, body: { precheck: boundPrecheck(noonStore), until: '2026-12-02T12:10', answers: {} } });
    assert.equal(ok.status, 200);
  });

  // 申请时够 6 分钟，写预检答复花了 2 分钟，到写开关时不够了：开关一次都不打开（定时检查不会看到 on:true）
  // （开班不再核对预检运行，慢的那一步换成写答复；要核的是「写开关前按这一刻再看一次时间窗口」）
  const slowStore = fresh();
  slowStore.set('paios/precheck/q-aaaa', { questions: [{ q: '改不改？', recommendation: '不改' }] });
  let clock = new Date('2026-12-01T16:16:08.000Z').getTime();
  const inner = makeStoreT3({ store: slowStore, runs: [PC_RUN] });
  const autoloopWrites = [];
  const slowT3 = async args => {
    if (args[1] === 'store' && args[2] === 'set' && args[3] === 'paios/autoloop') autoloopWrites.push(JSON.parse(args[4]));
    const out = await inner(args);
    if (args[1] === 'store' && args[2] === 'set' && String(args[3]).startsWith('paios/queue/')) clock += 2 * 60_000; // 写答复这一步慢了 2 分钟
    return out;
  };
  await withServer({ runT3: slowT3, now: () => new Date(clock) }, async ({ port }) => {
    const res = await request(port, 'POST', '/api/hosting/open', { headers: { origin: `http://127.0.0.1:${port}` }, body: { precheck: boundPrecheck(slowStore), until: '2026-12-02T00:23', answers: { 'q-aaaa': [{ q: '改不改？', choice: 'recommend' }] } } });
    assert.equal(res.status, 400);
    assert.equal(res.json.error.code, 'UNTIL_TOO_SOON');
    assert.equal(slowStore.get('paios/autoloop').on, false);
    assert.deepEqual(autoloopWrites, []);
  });
});

test('开班不要求预检（常浩 12-08：不需要开班前演练）：没有预检记录、预检问题一个没答、只答了一部分，都能开班', async () => {
  const q1 = { id: 'q-aaaa', project: PAIOS, task: '任务甲', implementer: 'claude', workflow: 'dev', order: 1, answers: '', addedAt: '2026-12-01T15:00:00Z' };
  const q2 = { id: 'q-bbbb', project: PAIOS, task: '任务乙', implementer: 'claude', workflow: 'dev', order: 2, answers: '', addedAt: '2026-12-01T15:01:00Z' };
  const fresh = (precheck) => new Map([
    ['paios/autoloop', { on: false, until: '2026-12-01T07:00:00+08:00', by: 'workbench' }],
    ['paios/queue/q-aaaa', q1], ['paios/queue/q-bbbb', q2],
    ...precheck,
  ]);
  const QS = { questions: [{ q: '改不改？', recommendation: '不改' }, { q: '用哪个库？', recommendation: '用内置模块' }] };

  // 一、从没跑过预检，请求里也不带预检：直接开班，队列项原样
  let store = fresh([]);
  await withServer({ store, runT3: makeStoreT3({ store, runs: [] }) }, async ({ port }) => {
    const res = await request(port, 'POST', '/api/hosting/open', { headers: { origin: `http://127.0.0.1:${port}` }, body: { until: '2026-12-02T06:30' } });
    assert.equal(res.status, 200);
    assert.equal(res.json.verified, true);
    assert.deepEqual(res.json.answered, []);
    assert.deepEqual(store.get('paios/autoloop'), { on: true, until: '2026-12-02T06:30:00+08:00', by: 'workbench', mode: 'assigned' });
    assert.deepEqual(store.get('paios/queue/q-aaaa'), q1);
    assert.equal(store.has('paios/precheck/q-aaaa'), false);
  });

  // 二、预检跑过、有两个问题，一个都没答：照样开班，答复和「已答」标记都不写；预检还在跑、上次没跑完也不挡
  for (const runs of [[PC_RUN], [{ ...PC_RUN, status: 'running', endedAt: null }], [{ ...PC_RUN, status: 'failed' }]]) {
    store = fresh([['paios/precheck/q-aaaa', QS]]);
    await withServer({ store, runT3: makeStoreT3({ store, runs }) }, async ({ port }) => {
      const res = await request(port, 'POST', '/api/hosting/open', { headers: { origin: `http://127.0.0.1:${port}` }, body: { until: '2026-12-02T06:30', precheck: boundPrecheck(store), answers: {} } });
      assert.equal(res.status, 200, runs[0].status);
      assert.equal(store.get('paios/autoloop').on, true);
      assert.equal(store.get('paios/queue/q-aaaa').answers, '');
      assert.equal(answeredMark(store, 'q-aaaa'), undefined, '没答、没答完都不标已答');
      assert.equal(store.get('paios/precheck/q-aaaa').answeredAt, undefined);
    });
  }

  // 三、只答了一个（另一个「自己填」但内容是空的，不算答了）：开班，答了的那条附进任务，没答完所以不标「已答」，下次还能接着答
  store = fresh([['paios/precheck/q-aaaa', QS]]);
  await withServer({ store, runT3: makeStoreT3({ store, runs: [PC_RUN] }) }, async ({ port }) => {
    const origin = { origin: `http://127.0.0.1:${port}` };
    const res = await request(port, 'POST', '/api/hosting/open', { headers: origin, body: { until: '2026-12-02T06:30', precheck: boundPrecheck(store),
      answers: { 'q-aaaa': [{ q: '改不改？', choice: 'recommend' }, { q: '用哪个库？', choice: 'custom', text: '   ' }] } } });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.answered, ['q-aaaa']);
    assert.equal(store.get('paios/queue/q-aaaa').answers, '问：改不改？\n答：按推荐：不改');
    assert.equal(answeredMark(store, 'q-aaaa'), undefined, '没答、没答完都不标已答');
    assert.equal(store.get('paios/precheck/q-aaaa').answeredAt, undefined);
    assert.equal(store.get('paios/autoloop').on, true);
    // 之后把另一个也答了：两条都在，标上「已答」
    store.set('paios/autoloop', { on: false, until: '2026-12-01T07:00:00+08:00', by: 'workbench' });
    const more = await request(port, 'POST', '/api/hosting/open', { headers: origin, body: { until: '2026-12-02T06:30', precheck: boundPrecheck(store),
      answers: { 'q-aaaa': [{ q: '用哪个库？', choice: 'custom', text: '用 node:test' }] } } });
    assert.equal(more.status, 200);
    assert.equal(store.get('paios/queue/q-aaaa').answers, '问：改不改？\n答：按推荐：不改\n\n问：用哪个库？\n答：用 node:test');
    assert.equal(answeredMark(store, 'q-aaaa')?.answeredAt, '2026-12-01T16:16:08.000Z');
    assert.equal(store.get('paios/precheck/q-aaaa').answeredAt, undefined, '预检键本身不再被开班接口改写');
  });
});

test('开班：结束时间无效或已过，什么都不写；答复没写进去（回读不一致）时不标已答、不开开关，重试能成功', async () => {
  const q1 = { id: 'q-aaaa', project: PAIOS, task: '任务甲', implementer: 'claude', workflow: 'dev', order: 1, answers: '', addedAt: '2026-12-01T15:00:00Z' };
  const store = new Map([
    ['paios/autoloop', { on: false, until: '2026-12-01T07:00:00+08:00', by: 'workbench' }],
    ['paios/queue/q-aaaa', q1],
    ['paios/precheck/q-aaaa', { questions: [{ q: '改不改？', recommendation: '不改' }] }],
  ]);
  const base = makeStoreT3({ store, runs: [PC_RUN] });
  let dropQueueWrites = false;
  const runT3 = async args => {
    if (dropQueueWrites && args[1] === 'store' && args[2] === 'set' && args[3].startsWith('paios/queue/')) return { stdout: 'ok', stderr: '' };
    return base(args);
  };
  await withServer({ runT3 }, async ({ port }) => {
    const origin = { origin: `http://127.0.0.1:${port}` };
    const answers = { 'q-aaaa': [{ q: '改不改？', choice: 'recommend' }] };
    const untouched = () => store.get('paios/autoloop').on === false && store.get('paios/queue/q-aaaa').answers === '' && store.get('paios/precheck/q-aaaa').answeredAt === undefined;

    // 结束时间已过：400，没有任何写入
    const past = await request(port, 'POST', '/api/hosting/open', { headers: origin, body: { precheck: boundPrecheck(store), until: '2026-12-01T06:30', answers } });
    assert.equal(past.status, 400);
    assert.equal(past.json.error.code, 'UNTIL_PAST');
    assert.ok(untouched());
    // 格式不对：同样
    const bad = await request(port, 'POST', '/api/hosting/open', { headers: origin, body: { precheck: boundPrecheck(store), until: 'abc', answers } });
    assert.equal(bad.status, 400);
    assert.ok(untouched());

    // 答复没写进去：502，开关没开，也没标已答
    dropQueueWrites = true;
    const lost = await request(port, 'POST', '/api/hosting/open', { headers: origin, body: { precheck: boundPrecheck(store), until: '2026-12-02T06:30', answers } });
    assert.equal(lost.status, 502);
    assert.equal(lost.json.error.code, 'START_UNVERIFIED');
    assert.ok(untouched());

    // 恢复后重试：这条没有被跳过，答复、已答标记和开关都写上
    dropQueueWrites = false;
    const retry = await request(port, 'POST', '/api/hosting/open', { headers: origin, body: { precheck: boundPrecheck(store), until: '2026-12-02T06:30', answers } });
    assert.equal(retry.status, 200);
    assert.equal(store.get('paios/queue/q-aaaa').answers, '问：改不改？\n答：按推荐：不改');
    assert.equal(answeredMark(store, 'q-aaaa')?.answeredAt, '2026-12-01T16:16:08.000Z');
    assert.equal(store.get('paios/precheck/q-aaaa').answeredAt, undefined, '预检键本身不再被开班接口改写');
    assert.equal(store.get('paios/autoloop').on, true);
  });
});

test('开班：重新预检后只多了新问题，历次答复都留着，同一个问题以最新的为准', async () => {
  const q1 = { id: 'q-aaaa', project: PAIOS, task: '任务甲', implementer: 'claude', workflow: 'dev', order: 1, answers: '', addedAt: '2026-12-01T15:00:00Z' };
  const store = new Map([
    ['paios/autoloop', { on: false, until: '2026-12-01T07:00:00+08:00', by: 'workbench' }],
    ['paios/queue/q-aaaa', q1],
    ['paios/precheck/q-aaaa', { questions: [{ q: '改不改文案？', recommendation: '不改' }] }],
  ]);
  await withServer({ store, runT3: makeStoreT3({ store, runs: [PC_RUN] }) }, async ({ port }) => {
    const origin = { origin: `http://127.0.0.1:${port}` };
    const first = await request(port, 'POST', '/api/hosting/open', { headers: origin, body: { precheck: boundPrecheck(store), until: '2026-12-02T06:30', answers: { 'q-aaaa': [{ q: '改不改文案？', choice: 'custom', text: '只改标题' }] } } });
    assert.equal(first.status, 200);
    assert.equal(store.get('paios/queue/q-aaaa').answers, '问：改不改文案？\n答：只改标题');

    // 重新预检：T3 把本次的问题写回预检键（带一个新问题，旧问题也再问了一遍），答复标记随之没了
    store.set('paios/autoloop', { on: false, until: '2026-12-01T07:00:00+08:00', by: 'workbench' });
    store.set('paios/precheck/q-aaaa', { questions: [{ q: '用哪个库？', recommendation: '内置模块' }, { q: '改不改文案？', recommendation: '不改' }] });
    const second = await request(port, 'POST', '/api/hosting/open', { headers: origin, body: { precheck: boundPrecheck(store), until: '2026-12-02T06:30', answers: { 'q-aaaa': [
      { q: '用哪个库？', choice: 'recommend' },
      { q: '改不改文案？', choice: 'custom', text: '全都不改' },
    ] } } });
    assert.equal(second.status, 200);
    assert.equal(store.get('paios/queue/q-aaaa').answers, '问：改不改文案？\n答：全都不改\n\n问：用哪个库？\n答：按推荐：内置模块');

    // 只多了新问题：旧答复原样保留
    store.set('paios/autoloop', { on: false, until: '2026-12-01T07:00:00+08:00', by: 'workbench' });
    store.set('paios/precheck/q-aaaa', { questions: [{ q: '拆几步？', recommendation: '三步' }] });
    const third = await request(port, 'POST', '/api/hosting/open', { headers: origin, body: { precheck: boundPrecheck(store), until: '2026-12-02T06:30', answers: { 'q-aaaa': [{ q: '拆几步？', choice: 'recommend' }] } } });
    assert.equal(third.status, 200);
    assert.equal(store.get('paios/queue/q-aaaa').answers, '问：改不改文案？\n答：全都不改\n\n问：用哪个库？\n答：按推荐：内置模块\n\n问：拆几步？\n答：按推荐：三步');
  });
});

test('入队：升级前没有 order 的旧队列项先按当前顺序补上顺序号，新任务排在它们后面', async () => {
  const store = new Map([
    ['paios/queue/old-b', { id: 'old-b', project: PAIOS, task: '旧乙', implementer: 'claude', workflow: 'dev', addedAt: '2026-12-01T15:05:00Z' }],
    ['paios/queue/old-a', { id: 'old-a', project: PAIOS, task: '旧甲', implementer: 'claude', workflow: 'task', addedAt: '2026-12-01T15:00:00Z' }],
  ]);
  await withServer({ store, runT3: makeStoreT3({ store, runs: [PC_RUN] }) }, async ({ port }) => {
    const origin = { origin: `http://127.0.0.1:${port}` };
    const res = await request(port, 'POST', '/api/host', { headers: origin, body: { project: PAIOS, task: '新丙' } });
    assert.equal(res.status, 201);
    assert.equal(store.get('paios/queue/old-a').order, 1);
    assert.equal(store.get('paios/queue/old-b').order, 2);
    assert.equal(res.json.item.order, 3);
    assert.equal(store.get('paios/queue/old-a').workflow, 'task');
    const q = await request(port, 'GET', '/api/state');
    assert.deepEqual(q.json.queue.map(x => x.task), ['旧甲', '旧乙', '新丙']);
  });
});

// ───────── 第二轮复审（edbe3a0）的回归测试 ─────────

function startFixture() {
  const q1 = { id: 'q-aaaa', project: PAIOS, task: '任务甲', implementer: 'claude', workflow: 'dev', order: 1, answers: '', addedAt: '2026-12-01T15:00:00Z' };
  const store = new Map([
    ['paios/autoloop', { on: false, until: '2026-12-01T07:00:00+08:00', by: 'workbench' }],
    ['paios/queue/q-aaaa', q1],
    ['paios/precheck/q-aaaa', { questions: [{ q: '改不改？', recommendation: '甲' }] }],
  ]);
  return { store, answers: { 'q-aaaa': [{ q: '改不改？', choice: 'recommend' }] } };
}

test('开班时交来的预检答复要对得上预检键现在这一版的问题：版本变了就拒绝且什么都不写；不交答复就不受预检状态影响', async () => {
  const { store, answers } = startFixture();
  const runs = [
    { ...PC_RUN },
    { ...PC_RUN, runId: 'pc-failed', status: 'failed' },
    { ...PC_RUN, runId: 'pc-running', status: 'running', endedAt: null },
  ];
  await withServer({ store, runT3: makeStoreT3({ store, runs }) }, async ({ port }) => {
    const origin = { origin: `http://127.0.0.1:${port}` };
    const untouched = () => store.get('paios/autoloop').on === false && store.get('paios/queue/q-aaaa').answers === '' && store.get('paios/precheck/q-aaaa').answeredAt === undefined;
    const go = body => request(port, 'POST', '/api/hosting/open', { headers: origin, body: { until: '2026-12-02T06:30', answers, ...body } });

    // 竞态：页面展示的是推荐甲的版本，之后预检刚好写入推荐乙；开班不能把乙写成用户的答复
    const shown = boundPrecheck(store);
    store.set('paios/precheck/q-aaaa', { questions: [{ q: '改不改？', recommendation: '乙' }] });
    const stale = await go({ precheck: shown });
    assert.equal(stale.status, 409);
    assert.equal(stale.json.error.code, 'PRECHECK_STALE');
    assert.ok(untouched());
    // 交了答复却没带是哪一版的：同样拒绝
    assert.equal((await go({})).json.error.code, 'PRECHECK_STALE');
    assert.equal((await go({ precheck: { runId: null, versions: { 'q-aaaa': 'old' } } })).json.error.code, 'PRECHECK_STALE');
    assert.ok(untouched());

    // 不交答复：不管预检版本、预检运行是什么状态，都能开班，答复不写
    for (const runId of ['pc-failed', 'pc-running', null]) {
      store.set('paios/autoloop', { on: false, until: '2026-12-01T07:00:00+08:00', by: 'workbench' });
      const r = await go({ answers: {}, precheck: { runId, versions: { 'q-aaaa': 'old' } } });
      assert.equal(r.status, 200, String(runId));
      assert.equal(store.get('paios/queue/q-aaaa').answers, '');
    }

    // 页面展示新版本后交答复：写的是新版本的推荐
    store.set('paios/autoloop', { on: false, until: '2026-12-01T07:00:00+08:00', by: 'workbench' });
    const ok = await go({ precheck: boundPrecheck(store) });
    assert.equal(ok.status, 200);
    assert.equal(store.get('paios/queue/q-aaaa').answers, '问：改不改？\n答：按推荐：乙');
  });
});

test('预检读结果：先读运行状态再读预检键，并带上每件任务结果的版本', async () => {
  const { store } = startFixture();
  const calls = [];
  await withServer({ store, runT3: makeStoreT3({ store, runs: [{ ...PC_RUN }], calls }) }, async ({ port }) => {
    calls.length = 0;
    const res = await request(port, 'GET', '/api/precheck?runId=pc-ok');
    assert.equal(res.status, 200);
    const showAt = calls.findIndex(c => c[1] === 'show');
    const listAt = calls.findIndex(c => c[1] === 'store' && c[2] === 'list');
    assert.ok(showAt >= 0 && listAt > showAt);
    assert.deepEqual(res.json.versions, { 'q-aaaa': precheckVersion(store.get('paios/precheck/q-aaaa')) });
    assert.notEqual(precheckVersion({ questions: [{ q: 'a', recommendation: '甲' }] }), precheckVersion({ questions: [{ q: 'a', recommendation: '乙' }] }));
  });
});

test('白天派单回包里没有运行编号：报错，不当成已启动；同编号重试能回读去重', async () => {
  const store = new Map();
  const runs = [];
  let reply = { run: { status: 'running' }, steps: [] };
  await withServer({
    runT3: makeStoreT3({ store, runs, onStart: args => ({ stdout: JSON.stringify(reply), stderr: '' }) }),
  }, async ({ port }) => {
    const origin = { origin: `http://127.0.0.1:${port}` };
    const bad = await request(port, 'POST', '/api/dispatch', { headers: origin, body: { id: 'day-1', project: PAIOS, task: '小活' } });
    assert.equal(bad.status, 502);
    assert.equal(bad.json.error.code, 'DISPATCH_NO_RUN');
    assert.match(bad.json.error.message, /day-1/);
    // 回包整个不是 JSON 也一样
    reply = null;
    const bad2 = await request(port, 'POST', '/api/dispatch', { headers: origin, body: { id: 'day-1', project: PAIOS, task: '小活' } });
    assert.equal(bad2.status, 502);
  });
});

test('开班：用户自填的多行答复（带空行和「问：」示例）重新预检后不被截断，答复字符串仍是夜班能读的格式', async () => {
  const q1 = { id: 'q-aaaa', project: PAIOS, task: '任务甲', implementer: 'claude', workflow: 'dev', order: 1, answers: '', addedAt: '2026-12-01T15:00:00Z' };
  const store = new Map([
    ['paios/autoloop', { on: false, until: '2026-12-01T07:00:00+08:00', by: 'workbench' }],
    ['paios/queue/q-aaaa', q1],
    ['paios/precheck/q-aaaa', { questions: [{ q: '格式怎么写？', recommendation: '照旧' }] }],
  ]);
  await withServer({ store, runT3: makeStoreT3({ store, runs: [{ ...PC_RUN }] }) }, async ({ port }) => {
    const origin = { origin: `http://127.0.0.1:${port}` };
    const tricky = '照下面写：\n\n问：示例问题\n答：示例答案\n\n结束';
    const first = await request(port, 'POST', '/api/hosting/open', { headers: origin, body: { precheck: boundPrecheck(store), until: '2026-12-02T06:30', answers: { 'q-aaaa': [{ q: '格式怎么写？', choice: 'custom', text: tricky }] } } });
    assert.equal(first.status, 200);
    assert.equal(store.get('paios/queue/q-aaaa').answers, `问：格式怎么写？\n答：${tricky}`);
    // 重新预检，回答另一个同名无关的新问题
    store.set('paios/autoloop', { on: false, until: '2026-12-01T07:00:00+08:00', by: 'workbench' });
    store.set('paios/precheck/q-aaaa', { questions: [{ q: '示例问题', recommendation: '推荐' }] });
    const second = await request(port, 'POST', '/api/hosting/open', { headers: origin, body: { precheck: boundPrecheck(store), until: '2026-12-02T06:30', answers: { 'q-aaaa': [{ q: '示例问题', choice: 'recommend' }] } } });
    assert.equal(second.status, 200);
    assert.equal(store.get('paios/queue/q-aaaa').answers, `问：格式怎么写？\n答：${tricky}\n\n问：示例问题\n答：按推荐：推荐`);
    assert.deepEqual(store.get('paios/queue/q-aaaa').answerRows, [{ q: '格式怎么写？', answer: tricky }, { q: '示例问题', answer: '按推荐：推荐' }]);
    assert.equal(typeof store.get('paios/queue/q-aaaa').answers, 'string');
  });
});

test('补旧队列顺序不会把已被移除的任务写回；移除和入队共用一把锁', async () => {
  const mk = (id, t) => ({ id, project: PAIOS, task: t, implementer: 'claude', workflow: 'dev', addedAt: `2026-12-01T15:0${t === '旧甲' ? 0 : 5}:00Z` });
  // 场景 A：入队读完快照后，第二条旧任务被删掉（比如夜班做完删了）；补序时必须重新读，不能写回
  const store = new Map([['paios/queue/old-a', mk('old-a', '旧甲')], ['paios/queue/old-b', mk('old-b', '旧乙')]]);
  const base = makeStoreT3({ store, runs: [] });
  let dropped = false;
  await withServer({
    runT3: async args => {
      if (args[1] === 'store' && args[2] === 'set' && args[3] === 'paios/queue/old-a' && !dropped) { dropped = true; store.delete('paios/queue/old-b'); }
      return base(args);
    },
  }, async ({ port }) => {
    const res = await request(port, 'POST', '/api/host', { headers: { origin: `http://127.0.0.1:${port}` }, body: { project: PAIOS, task: '新丙' } });
    assert.equal(res.status, 201);
    assert.equal(store.has('paios/queue/old-b'), false);
    assert.equal(store.get('paios/queue/old-a').order, 1);
    assert.equal(res.json.item.order, 2);
  });

  // 场景 B：入队补序进行中，工作台的移除请求要等入队做完才执行
  const store2 = new Map([['paios/queue/old-a', mk('old-a', '旧甲')], ['paios/queue/old-b', mk('old-b', '旧乙')]]);
  const log = [];
  const base2 = makeStoreT3({ store: store2, runs: [] });
  let port2 = 0; let delP = null;
  await withServer({
    runT3: async args => {
      if (args[1] === 'store' && (args[2] === 'set' || args[2] === 'delete')) log.push(`${args[2]} ${args[3]}`);
      if (args[1] === 'store' && args[2] === 'set' && args[3] === 'paios/queue/old-a' && !delP) {
        delP = request(port2, 'DELETE', '/api/queue/old-b', { headers: { origin: `http://127.0.0.1:${port2}` } });
        await new Promise(r => setTimeout(r, 30));
      }
      return base2(args);
    },
  }, async ({ port }) => {
    port2 = port;
    const res = await request(port, 'POST', '/api/host', { headers: { origin: `http://127.0.0.1:${port}` }, body: { project: PAIOS, task: '新丙' } });
    assert.equal(res.status, 201);
    const del = await delP;
    assert.equal(del.status, 200);
    assert.ok(log.indexOf('delete paios/queue/old-b') > log.lastIndexOf(`set paios/queue/${res.json.item.id}`));
    assert.equal(store2.has('paios/queue/old-b'), false);
  });
});

test('复核 P1-10：交了答复就按交来的校验——题目被清空、改了字、没有这件任务的预检、任务不在队列里，都拒绝且什么都不写；不交答复照旧直接开班', async () => {
  const q1 = { id: 'q-aaaa', project: PAIOS, task: '任务甲', implementer: 'claude', workflow: 'dev', order: 1, answers: '', addedAt: '2026-12-01T15:00:00Z' };
  const fresh = (row) => new Map([
    ['paios/autoloop', { on: false, until: '2026-12-01T07:00:00+08:00', by: 'workbench' }],
    ['paios/queue/q-aaaa', q1],
    ...(row ? [['paios/precheck/q-aaaa', row]] : []),
  ]);
  const OLD = { questions: [{ q: '改不改？', recommendation: '不改' }] };
  const answers = { 'q-aaaa': [{ q: '改不改？', choice: 'recommend' }] };
  const start = async (store, body) => {
    let res;
    await withServer({ store, runT3: makeStoreT3({ store, runs: [PC_RUN] }) }, async ({ port }) => {
      res = await request(port, 'POST', '/api/hosting/open', { headers: { origin: `http://127.0.0.1:${port}` }, body: { until: '2026-12-02T06:30', ...body } });
    });
    return res;
  };
  const untouched = store => store.get('paios/autoloop').on === false && store.get('paios/queue/q-aaaa').answers === '';
  const seen = { runId: 'pc-ok', versions: { 'q-aaaa': precheckVersion(OLD) } };

  // 页面上答的是「改不改？」，之后预检重跑把这件任务的问题清空了：不能回 verified、answered: [] 把答复悄悄丢掉
  let store = fresh({ questions: [] });
  let res = await start(store, { answers, precheck: seen });
  assert.equal(res.status, 409);
  assert.equal(res.json.error.code, 'PRECHECK_STALE');
  assert.ok(untouched(store));
  // 题目改了字，页面带的却是新版本号（答复和题目对不上）：拒绝
  const NEW = { questions: [{ q: '要不要改？', recommendation: '不改' }] };
  store = fresh(NEW);
  res = await start(store, { answers, precheck: { runId: 'pc-ok', versions: { 'q-aaaa': precheckVersion(NEW) } } });
  assert.equal(res.json.error.code, 'PRECHECK_STALE');
  assert.ok(untouched(store));
  // 这件任务根本没有预检记录、或答复是给不在队列里的任务的：拒绝
  store = fresh(null);
  assert.equal((await start(store, { answers, precheck: seen })).json.error.code, 'PRECHECK_STALE');
  assert.ok(untouched(store));
  store = fresh(OLD);
  assert.equal((await start(store, { answers: { 'q-zzzz': [{ q: '改不改？', choice: 'recommend' }] }, precheck: seen })).json.error.code, 'PRECHECK_STALE');
  assert.ok(untouched(store));
  // 不交答复：这些情形都照旧直接开班
  for (const row of [{ questions: [] }, NEW, null]) {
    store = fresh(row);
    res = await start(store, { answers: {}, precheck: seen });
    assert.equal(res.status, 200, JSON.stringify(row));
    assert.deepEqual(res.json.answered, []);
  }
  // 空白的「自己填」和页面一样先不算答复，再校验版本和题目：只交了一条空白的，等于没交，照旧开班
  store = fresh(NEW);
  res = await start(store, { answers: { 'q-aaaa': [{ q: '改不改？', choice: 'custom', text: '   ' }] }, precheck: seen });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json.answered, []);
  // 已经标过「已答」的任务又交来答复（版本对得上）：照写，不丢
  store = fresh({ ...OLD, answeredAt: '2026-12-01T10:00:00.000Z' });
  res = await start(store, { answers: { 'q-aaaa': [{ q: '改不改？', choice: 'custom', text: '改' }] }, precheck: seen });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json.answered, ['q-aaaa']);
  assert.equal(store.get('paios/queue/q-aaaa').answers, '问：改不改？\n答：改');
});

test('复核 P1-10：「已答」按任务和预检版本单独存，开班接口不回写预检题目——最后一次读取之后另一轮预检写入新题，新题不会被盖掉、也不会被当成已答', async () => {
  const q1 = { id: 'q-aaaa', project: PAIOS, task: '任务甲', implementer: 'claude', workflow: 'dev', order: 1, answers: '', addedAt: '2026-12-01T15:00:00Z' };
  const OLD = { questions: [{ q: '改不改？', recommendation: '不改' }] };
  const NEW = { questions: [{ q: '改不改？', recommendation: '不改' }, { q: '新冒出来的问题', recommendation: '按默认' }] };
  const mk = () => new Map([['paios/autoloop', { on: false, until: '2026-12-01T07:00:00+08:00', by: 'workbench' }], ['paios/queue/q-aaaa', q1], ['paios/precheck/q-aaaa', OLD]]);
  const body = { until: '2026-12-02T06:30', answers: { 'q-aaaa': [{ q: '改不改？', choice: 'recommend' }] }, precheck: { runId: 'pc-ok', versions: { 'q-aaaa': precheckVersion(OLD) } } };
  const oldKey = `paios/precheck-answered/q-aaaa/${precheckVersion(OLD)}`;
  const newKey = `paios/precheck-answered/q-aaaa/${precheckVersion(NEW)}`;

  // 一、校验通过之后、写答复之前，预检键被重跑的预检改写了：什么都不写
  let store = mk();
  let inner = makeStoreT3({ store, runs: [PC_RUN] });
  let lists = 0;
  await withServer({ runT3: async args => {
    // 第一次读 store 是校验用的；之后（写之前再核）读到的已经是新的一份
    if (args[1] === 'store' && args[2] === 'list' && ++lists === 2) store.set('paios/precheck/q-aaaa', NEW);
    return inner(args);
  } }, async ({ port }) => {
    const res = await request(port, 'POST', '/api/hosting/open', { headers: { origin: `http://127.0.0.1:${port}` }, body });
    assert.equal(res.status, 409);
    assert.equal(res.json.error.code, 'PRECHECK_STALE');
    assert.equal(store.get('paios/queue/q-aaaa').answers, '');
    assert.equal(store.get('paios/autoloop').on, false);
    assert.deepEqual(store.get('paios/precheck/q-aaaa'), NEW);
    assert.equal(store.has(oldKey), false);
  });

  // 二、Codex 的那条替身：服务端最后一次读预检之后，另一轮预检才把新题写进来（卡在任何一次写之前都一样）。
  // 开班接口从头到尾不写预检键，所以新题原样在；「已答」记在旧版本名下，新版本没有标记，页面会照常问新题
  for (const when of [args => args[1] === 'store' && args[2] === 'set' && args[3] === 'paios/queue/q-aaaa', args => args[1] === 'store' && args[2] === 'set' && String(args[3]).startsWith('paios/precheck-answered/')]) {
    store = mk();
    inner = makeStoreT3({ store, runs: [PC_RUN] });
    const sets = [];
    await withServer({ store, runT3: async args => {
      if (args[1] === 'store' && args[2] === 'set') sets.push(args[3]);
      if (when(args)) store.set('paios/precheck/q-aaaa', NEW); // 赶在这次写之前，另一轮预检写入了新题
      return inner(args);
    } }, async ({ port }) => {
      const origin = { origin: `http://127.0.0.1:${port}` };
      const res = await request(port, 'POST', '/api/hosting/open', { headers: origin, body });
      assert.equal(res.status, 200, JSON.stringify(res.json));
      assert.deepEqual(res.json.answered, ['q-aaaa']);
      assert.equal(store.get('paios/queue/q-aaaa').answers, '问：改不改？\n答：按推荐：不改');
      assert.deepEqual(store.get('paios/precheck/q-aaaa'), NEW, '新题原样在，没被旧的一份盖掉');
      assert.ok(!sets.some(k => k.startsWith('paios/precheck/')), `开班接口不该写预检键：${sets.join('、')}`);
      assert.equal(store.get(oldKey)?.answeredAt, '2026-12-01T16:16:08.000Z');
      assert.equal(store.has(newKey), false);
      assert.equal(store.get('paios/autoloop').on, true);
      // 读的时候只认当前版本：新题这一版没答过
      const ov = await request(port, 'GET', '/api/state');
      assert.equal(ov.json.precheck['q-aaaa'].answeredAt, null);
      assert.equal(ov.json.precheck['q-aaaa'].questions.length, 2);
    });
  }

  // 三、中间没人动：这一版标成已答，读出来是已答；预检键里没有 answeredAt
  store = mk();
  await withServer({ store, runT3: makeStoreT3({ store, runs: [PC_RUN] }) }, async ({ port }) => {
    const origin = { origin: `http://127.0.0.1:${port}` };
    const res = await request(port, 'POST', '/api/hosting/open', { headers: origin, body });
    assert.equal(res.status, 200);
    assert.equal(res.json.unmarked, undefined);
    assert.equal(store.get(oldKey)?.answeredAt, '2026-12-01T16:16:08.000Z');
    assert.deepEqual(store.get('paios/precheck/q-aaaa'), OLD);
    const ov = await request(port, 'GET', '/api/state');
    assert.equal(ov.json.precheck['q-aaaa'].answeredAt, '2026-12-01T16:16:08.000Z');
  });

  // 四、以前写在预检键里的 answeredAt（旧数据）照样认
  store = mk();
  store.set('paios/precheck/q-aaaa', { ...OLD, answeredAt: '2026-12-01T10:00:00.000Z' });
  await withServer({ store, runT3: makeStoreT3({ store, runs: [PC_RUN] }) }, async ({ port }) => {
    const ov = await request(port, 'GET', '/api/state');
    assert.equal(ov.json.precheck['q-aaaa'].answeredAt, '2026-12-01T10:00:00.000Z');
  });
});

// ───── 换成四页时从旧接口测试移过来的服务端行为（#65）─────

test('全部停止和正在开班的请求撞在一起：停止胜出，开关最后是关的，别的配置都留着；没确认的不停', async () => {
  const store = new Map([
    ['paios/queue/q-aaaa', { id: 'q-aaaa', project: PAIOS, task: '任务甲', implementer: 'claude', workflow: 'dev', order: 1, answers: '', addedAt: '2026-12-01T15:00:00Z' }],
    ['paios/autoloop', { on: false, until: '2026-12-01T07:00:00+08:00', by: 'cli', maxItems: 3, repos: ['Natsukashii1997/niuma-home'] }],
  ]);
  const runs = [
    { runId: 'p-1', workflow: 'paios-dev', title: '进行中', status: 'waiting', endedAt: null },
    { runId: 'p-2', workflow: 'paios-dev', title: '已完成', status: 'completed', endedAt: '2026-12-01T16:00:00Z' },
    { runId: 'x-1', workflow: 'other-wf', title: '不是工作台派的', status: 'running', endedAt: null },
  ];
  const inner = makeStoreT3({ store, runs });
  let entered, release;
  const writing = new Promise(resolve => { entered = resolve; });
  let hold = true;
  await withServer({
    runT3: async args => {
      // 开班写开关写到一半：卡住，等全部停止的请求进来以后才放行
      if (hold && args[2] === 'set' && args[3] === 'paios/autoloop') {
        hold = false;
        entered();
        await new Promise(resolve => { release = resolve; });
      }
      return inner(args);
    },
  }, async ({ port }) => {
    const headers = { origin: `http://127.0.0.1:${port}` };
    const bare = await request(port, 'POST', '/api/stop-all', { headers, body: {} });
    assert.equal(bare.json.error.code, 'CONFIRM_REQUIRED');
    assert.equal(runs[0].status, 'waiting');

    const opening = request(port, 'POST', '/api/hosting/open', { headers, body: { until: '2026-12-02T05:30' } });
    await writing;
    const stopping = request(port, 'POST', '/api/stop-all', { headers, body: { confirm: true } });
    await new Promise(resolve => setTimeout(resolve, 25));
    release();
    const [open, stop] = await Promise.all([opening, stopping]);
    assert.equal(open.status, 409);
    assert.equal(open.json.error.code, 'CONTROL_SUPERSEDED');
    assert.equal(stop.status, 200);
    assert.deepEqual(stop.json.cancelled.map(r => r.runId), ['p-1']);
    assert.equal(runs[2].status, 'running');
    const sw = store.get('paios/autoloop');
    assert.equal(sw.on, false);
    assert.equal(typeof sw.until, 'string');
    assert.equal(sw.maxItems, 3);
    assert.deepEqual(sw.repos, ['Natsukashii1997/niuma-home']);
  });
});

test('隔天重开托管：不沿用上一晚过期的结束时间和开始时间；自己选的时间已经过了就拒绝、什么都不写', async () => {
  // 现在是北京时间 2026-12-02 00:16，开关里留着上一晚的时段
  const stale = { on: true, mode: 'assigned', from: '2026-11-30T23:00:00+08:00', until: '2026-12-01T07:00:00+08:00', by: 'workbench', maxItems: 4 };
  const store = new Map([
    ['paios/queue/q-aaaa', { id: 'q-aaaa', project: PAIOS, task: '任务甲', implementer: 'claude', workflow: 'dev', order: 1, answers: '', addedAt: '2026-12-01T15:00:00Z' }],
    ['paios/autoloop', stale],
  ]);
  await withServer({ store, runT3: makeStoreT3({ store, runs: [] }) }, async ({ port }) => {
    const headers = { origin: `http://127.0.0.1:${port}` };
    const before = (await request(port, 'GET', '/api/state')).json.hosting;
    assert.deepEqual([before.on, before.willStart, before.until], [false, false, null], '上一晚过期的开关按没开显示');

    const past = await request(port, 'POST', '/api/hosting/open', { headers, body: { until: '2026-12-01T23:00' } });
    assert.equal(past.status, 400);
    assert.equal(past.json.error.code, 'UNTIL_PAST');
    assert.deepEqual(store.get('paios/autoloop'), stale);

    const reopen = await request(port, 'POST', '/api/hosting/open', { headers, body: {} });
    assert.equal(reopen.status, 200);
    assert.deepEqual(store.get('paios/autoloop'), { on: true, mode: 'assigned', until: '2026-12-02T07:00:00+08:00', by: 'workbench', maxItems: 4 });
    const after = (await request(port, 'GET', '/api/state')).json.hosting;
    assert.deepEqual([after.on, after.willStart, after.until], [true, true, '2026-12-02T07:00:00+08:00']);
  });
});

test('夜班在跑：能接着往后排、不动已经定好的时段；开关关了以后排的如实说这一班不做', async () => {
  const sw = { on: true, mode: 'assigned', until: '2026-12-02T07:00:00+08:00', by: 'workbench' };
  const store = new Map([['paios/autoloop', sw]]);
  const night = { runId: 'n-1', workflow: 'paios-night', title: '夜班 2026-12-01（到 2026-12-02 07:00）', status: 'running', endedAt: null };
  await withServer({ store, nights: [night], runT3: makeStoreT3({ store, runs: [night] }) }, async ({ port }) => {
    const headers = { origin: `http://127.0.0.1:${port}` };
    const post = (id, until) => request(port, 'POST', '/api/host', { headers, body: { id, project: PAIOS, task: '夜里加的', until } });
    const hosting = (await request(port, 'GET', '/api/state')).json.hosting;
    assert.deepEqual([hosting.willStart, hosting.until, hosting.nightActive.runId], [true, '2026-12-02T07:00:00+08:00', 'n-1']);

    const added = await post('q-late', '2026-12-02T05:30');
    assert.equal(added.status, 201);
    assert.deepEqual([added.json.armed, added.json.position], [true, 1]);
    assert.deepEqual(store.get('paios/autoloop'), sw);

    const close = await request(port, 'POST', '/api/hosting/close', { headers, body: {} });
    assert.equal(close.status, 200);
    const off = await post('q-after-close', '2026-12-02T05:30');
    assert.equal(off.json.armed, false);
    assert.match(off.json.message, /夜班正在进行/);
    assert.ok(store.has('paios/queue/q-after-close'), '任务留在队列里');
    assert.equal(store.get('paios/autoloop').on, false);
  });
});

test('排入托管：任务已经放进队列、但运行列表读不到时报错；同编号重试认得出来，不会排两件', async () => {
  const store = new Map();
  const inner = makeStoreT3({ store, runs: [] });
  let down = true;
  await withServer({ runT3: async args => (down && args[1] === 'list' ? { stdout: '{"error":"unexpected"}', stderr: '' } : inner(args)) }, async ({ port }) => {
    const post = () => request(port, 'POST', '/api/host', { headers: { origin: `http://127.0.0.1:${port}` }, body: { id: 'q-retry', project: PAIOS, task: '重试不重复', until: '2026-12-02T07:00' } });
    assert.equal((await post()).json.error.code, 'T3_BAD_JSON');
    assert.equal(store.has('paios/autoloop'), false, '不清楚有没有夜班在跑，就不开');
    down = false;
    const again = await post();
    assert.equal(again.status, 200);
    assert.deepEqual([again.json.deduplicated, again.json.armed, again.json.position], [true, true, 1]);
    assert.equal([...store.keys()].filter(k => k.startsWith('paios/queue/')).length, 1);
  });
});

test('回答提问：按 T3 的真实形状读出标题、选项、推荐；不在选项里、已经不在、没写理由的都不发；发出后回读问题消失才算收到', async () => {
  // 本机 T3 `workflow questions --json` 的形状：标题、选项、推荐在 request 里，问题名叫 name
  const question = { runId: 'run-1', name: 'ask-impl-0', request: { title: '登录页要不要加记住我？', choices: ['按推荐', '换个做法'], kind: 'decide', data: { recommendation: '先不加' } }, kind: 'decide', askedAt: '2026-12-01T16:10:00Z', thread: null };
  const signals = [];
  let received = true;
  await withServer({
    runT3: async args => {
      if (args[1] === 'questions') return { stdout: JSON.stringify(signals.length && received ? [] : [question]), stderr: '' };
      if (args[1] === 'signal') { signals.push(args); return { stdout: '{}', stderr: '' }; }
      return { stdout: '[]', stderr: '' };
    },
  }, async ({ port }) => {
    const answer = body => request(port, 'POST', '/api/questions/answer', { headers: { origin: `http://127.0.0.1:${port}` }, body: { runId: 'run-1', wait: 'ask-impl-0', ...body } });
    const [wait] = (await request(port, 'GET', '/api/state')).json.waits;
    assert.deepEqual([wait.kind, wait.q, wait.rec, wait.choices.map(c => c.value)], ['ask', '登录页要不要加记住我？', '先不加', ['按推荐', '换个做法']]);

    assert.equal((await answer({ choice: '随便' })).json.error.code, 'INVALID_CHOICE');
    assert.equal((await answer({ wait: 'no-such', choice: '按推荐' })).json.error.code, 'QUESTION_GONE');
    assert.equal((await answer({ choice: '换个做法', reason: '  ' })).json.error.code, 'REASON_REQUIRED');
    assert.equal(signals.length, 0);

    const ok = await answer({ choice: '换个做法', reason: '加，默认不勾' });
    assert.equal(ok.json.verified, true);
    assert.deepEqual(signals[0].slice(0, 7), ['workflow', 'signal', '--run', 'run-1', '--wait', 'ask-impl-0', '--id']);
    assert.match(signals[0][7], /^workbench-[0-9a-f]{16}$/);
    assert.deepEqual(JSON.parse(signals[0][8]), { choice: '换个做法', reason: '加，默认不勾' });

    // 发出去了但问题还在：如实说没确认；重发用同一个编号，T3 不会当成两次答复
    received = false;
    const again = await answer({ choice: '按推荐' });
    assert.equal(again.json.verified, false);
    assert.equal(signals[1][7], signals[0][7]);
  });
});

// 在 t3 的某一次调用上卡住，等别的请求做完再放行
function holdAt(inner, when) {
  let entered, release;
  const reached = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  let armed = true;
  return {
    reached, release,
    runT3: async args => {
      if (!armed || !when(args)) return inner(args);
      armed = false;
      // 先取结果再卡住：和真的一样，拿到的是停止之前的样子
      const got = await inner(args);
      entered();
      await gate;
      return got;
    },
  };
}

test('排入托管做到一半时点了全部停止或关掉托管：后到的那个胜出，不管卡在入队、读队列还是读运行列表', async () => {
  const points = {
    写队列: args => args[2] === 'set' && args[3] === 'paios/queue/q-race',
    读队列和开关: args => args[2] === 'list' && args[3] === 'paios/',
    读运行列表: args => args[1] === 'list',
  };
  const armed = { on: true, mode: 'assigned', until: '2026-12-02T07:00:00+08:00', by: 'workbench' };
  for (const [where, when] of Object.entries(points)) for (const stopPath of ['/api/stop-all', '/api/hosting/close']) for (const before of [null, armed]) {
    const store = new Map(before ? [['paios/autoloop', before]] : []);
    const hold = holdAt(makeStoreT3({ store, runs: [] }), when);
    await withServer({ runT3: hold.runT3 }, async ({ port }) => {
      const headers = { origin: `http://127.0.0.1:${port}` };
      const hosting = request(port, 'POST', '/api/host', { headers, body: { id: 'q-race', project: PAIOS, task: '正在排的', until: '2026-12-02T07:00' } });
      await hold.reached;
      const stop = await request(port, 'POST', stopPath, { headers, body: { confirm: true } });
      assert.equal(stop.status, 200);
      hold.release();
      const res = await hosting, name = `${where} / ${stopPath} / ${before ? '原来开着' : '原来关着'}`;
      assert.equal(store.get('paios/autoloop').on, false, `${name}：托管不能又被打开`);
      assert.equal(res.json.armed, false, `${name}：不能说已经排好了会开工`);
      assert.match(res.json.message, /刚点过全部停止或关掉托管/, name);
      assert.ok(store.has('paios/queue/q-race'), `${name}：任务留在队列里`);
    });
  }
});

test('现在做、预检：启动前点了全部停止就不启动；启动的同一刻点的，全部停止等它落地再停，停不掉就报没停完', async () => {
  const item = ['paios/queue/q-aaaa', { id: 'q-aaaa', project: PAIOS, task: '任务甲', implementer: 'claude', workflow: 'dev', order: 1, answers: '', addedAt: '2026-12-01T15:00:00Z' }];
  const requests = { '/api/dispatch': { id: 'now-race', project: PAIOS, task: '正在派的' }, '/api/precheck': {} };
  for (const [url, body] of Object.entries(requests)) for (const moment of ['启动前', '启动的同一刻', '启动的同一刻、取消不掉']) {
    const calls = [], runs = [], name = `${url} ${moment}`;
    const onStart = () => { runs.push({ runId: 'fresh', workflow: 'paios-dev', title: '刚起的', status: 'running', endedAt: null }); return { stdout: JSON.stringify({ run: { runId: 'fresh' } }) }; };
    const inner = makeStoreT3({ store: new Map([item]), runs, calls, onStart, onCancel: moment.endsWith('取消不掉') ? () => { throw new Error('取消失败'); } : null });
    const before = url === '/api/dispatch' ? args => args[1] === 'list' : args => args[2] === 'list';
    const hold = holdAt(inner, moment === '启动前' ? before : args => args[1] === 'start');
    await withServer({ runT3: hold.runT3 }, async ({ port }) => {
      const headers = { origin: `http://127.0.0.1:${port}` };
      const going = request(port, 'POST', url, { headers, body });
      await hold.reached;
      let answered = false;
      const stopping = request(port, 'POST', '/api/stop-all', { headers, body: { confirm: true } }).then(r => { answered = true; return r; });
      await new Promise(resolve => setTimeout(resolve, 40));
      assert.equal(answered, moment === '启动前', `${name}：有启动还没回来时，不能先报都停了`);
      hold.release();
      const [res, stop] = await Promise.all([going, stopping]);
      assert.equal(res.json.error.code, 'CONTROL_SUPERSEDED', name);
      assert.equal(calls.filter(a => a[1] === 'start').length, moment === '启动前' ? 0 : 1, name);
      if (moment.endsWith('取消不掉')) {
        assert.equal(stop.json.error.code, 'STOP_ALL_INCOMPLETE', name);
        assert.match(stop.json.error.message, /刚起的/);
      } else {
        assert.equal(stop.json.verified, true, name);
        assert.deepEqual(stop.json.cancelled.map(r => r.runId), moment === '启动前' ? [] : ['fresh'], name);
        assert.ok(runs.every(r => r.status === 'cancelled'), name);
      }
    });
  }
});

test('启动没有回音（超时、回包里没编号）：一分钟内全部停止不说都停了；冒出来被停掉、或过了一分钟再点就能停完；T3 明说没收下的不算', async () => {
  const dispatch = { id: 'lost-1', project: PAIOS, task: '没有回音的' };
  const fail = (message, code = 'T3_EXEC_FAILED') => () => { throw Object.assign(new Error(message), { code }); };
  const cases = [
    ['超时', fail('调用 t3 超时（15000ms）', 'T3_TIMEOUT'), true],
    ['连接断了', fail('t3 命令执行失败：socket hang up'), true],
    ['回包没编号', () => ({ stdout: '{}' }), true],
    ['T3 没开', fail('t3 命令执行失败：No running T3 Code server uses /x'), false],
    ['没有这个工作流', fail('t3 命令执行失败：No workflow named paios-dev is registered.'), false],
  ];
  for (const [name, onStart, unsure] of cases) {
    let clock = Date.parse('2026-12-01T16:16:08.000Z');
    const runs = [];
    await withServer({ now: () => new Date(clock), runT3: makeStoreT3({ store: new Map(), runs, onStart }) }, async ({ port }) => {
      const headers = { origin: `http://127.0.0.1:${port}` };
      const stop = () => request(port, 'POST', '/api/stop-all', { headers, body: { confirm: true } });
      assert.ok((await request(port, 'POST', '/api/dispatch', { headers, body: dispatch })).status >= 500, name);
      const first = await stop();
      assert.equal(first.json.error?.code ?? 'ok', unsure ? 'STOP_ALL_INCOMPLETE' : 'ok', name);
      if (!unsure) return;
      assert.match(first.json.error.message, /1 件启动没有回音/);
      // 冒出来了：这一次认得出就是它，停掉以后算停完
      runs.push({ runId: 'late', workflow: 'paios-dev', title: 'lost-1 没有回音的', status: 'running', endedAt: null });
      const second = await stop();
      assert.deepEqual([second.json.verified, second.json.cancelled.map(r => r.runId)], [true, ['late']], name);
      runs.length = 0;
      assert.equal((await stop()).status, 502, name);
      clock += 61_000;
      assert.equal((await stop()).json.verified, true, name);
    });
  }
});

test('正在全部停止时新点的「现在做」：当场说等停完，不会先报成功又被停掉；停完再点照常', async () => {
  const calls = [];
  const hold = holdAt(makeStoreT3({ store: new Map(), runs: [], calls, onStart: () => ({ stdout: JSON.stringify({ run: { runId: 'fresh' } }) }) }), args => args[2] === 'set' && args[3] === 'paios/autoloop');
  await withServer({ runT3: hold.runT3 }, async ({ port }) => {
    const headers = { origin: `http://127.0.0.1:${port}` };
    const dispatch = id => request(port, 'POST', '/api/dispatch', { headers, body: { id, project: PAIOS, task: '停的时候点的' } });
    const stopping = request(port, 'POST', '/api/stop-all', { headers, body: { confirm: true } });
    await hold.reached;
    const during = await dispatch('during-stop');
    assert.deepEqual([during.status, during.json.error.code], [409, 'STOPPING']);
    assert.equal(calls.filter(a => a[1] === 'start').length, 0);
    hold.release();
    assert.equal((await stopping).json.verified, true);
    assert.equal((await dispatch('after-stop')).status, 201);
  });
});

test('关掉托管关到一半时又排进来一件：按后点的算，托管重新开好，不会说开着其实关了', async () => {
  const store = new Map([['paios/autoloop', { on: true, mode: 'assigned', until: '2026-12-02T07:00:00+08:00', by: 'workbench' }]]);
  const hold = holdAt(makeStoreT3({ store, runs: [] }), args => args[2] === 'list' && args[3] === 'paios/autoloop');
  await withServer({ runT3: hold.runT3 }, async ({ port }) => {
    const headers = { origin: `http://127.0.0.1:${port}` };
    const closing = request(port, 'POST', '/api/hosting/close', { headers, body: {} });
    await hold.reached;
    const adding = request(port, 'POST', '/api/host', { headers, body: { id: 'q-late', project: PAIOS, task: '后点的', until: '2026-12-02T06:00' } });
    await new Promise(resolve => setTimeout(resolve, 40));
    hold.release();
    await closing;
    assert.equal((await adding).json.armed, true);
    assert.deepEqual([store.get('paios/autoloop').on, store.get('paios/autoloop').until], [true, '2026-12-02T06:00:00+08:00']);
  });
});

test('全部停止撞上夜班的定时检查：它刚开出来的夜班晚一拍才出现，也等到、也停掉', async () => {
  const runs = [{ runId: 'tick', workflow: 'paios-night-tick', title: '检查', status: 'running', endedAt: null }];
  const onCancel = hit => {
    hit.status = 'cancelled';
    hit.endedAt = '2026-12-01T16:20:00Z';
    if (hit.runId === 'tick') setTimeout(() => runs.push({ runId: 'night', workflow: 'paios-night', title: '夜班 2026-12-01（到 2026-12-02 07:00）', status: 'running', endedAt: null }), 1);
  };
  await withServer({ runT3: makeStoreT3({ store: new Map(), runs, onCancel }) }, async ({ port }) => {
    const res = await request(port, 'POST', '/api/stop-all', { headers: { origin: `http://127.0.0.1:${port}` }, body: { confirm: true } });
    assert.deepEqual(res.json.cancelled.map(r => r.runId), ['tick', 'night']);
  });
});
