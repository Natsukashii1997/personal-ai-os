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
} from '../workbench/time.mjs';
import { createWorkbenchServer } from '../workbench/server.mjs';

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
        { id: 'niuma-home', name: 'NiumaHome 牛马之家', path: '~/Documents/ChatGPT/个人/work/niuma-home', category: '活跃', github: 'Natsukashii1997/niuma-home' },
        { id: 'frozen-proj', name: 'Frozen 冻结项目', path: '~/work/frozen', category: '冻结', github: 'Natsukashii1997/frozen' },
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
    now: options.now ?? (() => new Date('2026-12-01T16:16:08.000Z')), // 北京时间 2026-12-02 00:16:08
    randomHex: options.randomHex ?? (() => 'a1b2c3'),
    runT3,
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    await fn({ port, calls, tmpDir, dataDir });
  } finally {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

test('北京时间格式化：覆盖跨日与跨年转换，不直接截取 UTC', () => {
  // 2026-12-01 16:16 UTC = 北京时间 2026-12-02 00:16（跨日）
  assert.equal(formatBeijingDateTime('2026-12-01T16:16:08.056Z'), '2026-12-02 00:16');
  assert.equal(formatBeijingDate('2026-12-01T16:16:08.056Z'), '2026-12-02');
  assert.equal(formatBeijingTime('2026-12-01T16:16:08.056Z'), '00:16');

  // 2026-12-31 16:30 UTC = 北京时间 2027-01-01 00:30（跨年）
  assert.equal(formatBeijingDateTime('2026-12-31T16:30:00.000Z'), '2027-01-01 00:30');
  assert.equal(formatBeijingDateTime('invalid'), '—');

  // 默认结束时间：22:30 -> 次日 07:00；00:30 -> 当日 07:00；12-31 23:00 -> 次年 01-01 07:00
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

    const res = await request(port, 'GET', '/api/projects');
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.projects[0].id, 'personal-ai-os');
    assert.equal(res.json.projects[0].path, '/Users/tester/Documents/ChatGPT/个人/work/personal-ai-os');
    const niuma = res.json.projects.find(p => p.id === 'niuma-home');
    assert.equal(niuma.path, '/Users/tester/Documents/ChatGPT/个人/work/niuma-home');
  });

  // projects.json 不存在时保底返回 personal-ai-os
  await withServer({ projectsJson: false }, async ({ port }) => {
    const res = await request(port, 'GET', '/api/projects');
    assert.equal(res.status, 200);
    assert.equal(res.json.projects.length, 1);
    assert.equal(res.json.projects[0].id, 'personal-ai-os');
    assert.ok(res.json.warning);
  });
});

test('运行列表、时间线与「等你」筛选：只列 paios-dev/paios-night，等你只收等常浩与 questions', async () => {
  const fakeRuns = [
    {
      runId: 'run-dev-active',
      workflow: 'paios-dev',
      title: 'issue-2 做工作台',
      status: 'waiting',
      detail: 'agent impl',
      result: null,
      tags: ['paios-dev', 'antigravity'],
      startedAt: '2026-12-01T16:16:08.056Z',
      updatedAt: '2026-12-01T16:16:08.104Z',
      endedAt: null,
    },
    {
      runId: 'run-dev-owner',
      workflow: 'paios-dev',
      title: 'issue-9 改发布配置',
      status: 'stopped',
      detail: '等常浩：合并执行器判为例外，要常浩回「合并」。PR https://github.com/Natsukashii1997/personal-ai-os/pull/9。',
      result: null,
      tags: ['paios-dev', 'claude'],
      startedAt: '2026-12-01T15:00:00Z',
      updatedAt: '2026-12-01T15:20:00Z',
      endedAt: '2026-12-01T15:20:00Z',
    },
    {
      runId: 'run-dev-parked',
      workflow: 'paios-dev',
      title: 'issue-8 超时任务',
      status: 'stopped',
      detail: '放一边：等检查超时，PR 保留 https://github.com/Natsukashii1997/personal-ai-os/pull/8',
      result: null,
      tags: ['paios-dev', 'codex'],
      startedAt: '2026-12-01T14:00:00Z',
      updatedAt: '2026-12-01T14:30:00Z',
      endedAt: '2026-12-01T14:30:00Z',
    },
    {
      runId: 'run-night-1',
      workflow: 'paios-night',
      title: '2026-12-02 夜班',
      status: 'running',
      detail: 'dispatching',
      result: null,
      tags: ['paios-night'],
      startedAt: '2026-12-01T15:30:00Z',
      updatedAt: '2026-12-01T16:00:00Z',
      endedAt: null,
    },
    {
      runId: 'run-other',
      workflow: 'c3-idem',
      title: '其他测试工作流',
      status: 'completed',
      detail: null,
      result: {},
      tags: [],
      startedAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-01T10:01:00Z',
      endedAt: '2026-12-01T10:01:00Z',
    },
  ];
  const fakeQuestions = [
    {
      runId: 'run-night-1',
      wait: 'confirm-scope',
      workflow: 'paios-night',
      title: '是否跳过高风险改动？',
      choices: ['跳过', '继续'],
      askedAt: '2026-12-01T16:10:00Z',
    },
  ];
  const fakeShow = {
    run: fakeRuns[0],
    steps: [
      { name: 'impl', kind: 'agent', status: 'running', attempts: 1, threadId: 'workflow:abc', startedAt: '2026-12-01T16:16:08Z', endedAt: null },
    ],
  };

  await withServer({
    runT3: async args => {
      if (args[1] === 'list') return { stdout: JSON.stringify(fakeRuns), stderr: '' };
      if (args[1] === 'questions') return { stdout: JSON.stringify(fakeQuestions), stderr: '' };
      if (args[1] === 'show' && args[2] === 'run-dev-active') return { stdout: JSON.stringify(fakeShow), stderr: '' };
      return { stdout: '[]', stderr: '' };
    },
  }, async ({ port }) => {
    const res = await request(port, 'GET', '/api/runs');
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.runs.map(r => r.runId), ['run-dev-active', 'run-dev-owner', 'run-dev-parked', 'run-night-1']);
    assert.equal(res.json.runs[0].implementer, 'antigravity');
    assert.equal(res.json.runs[1].prUrl, 'https://github.com/Natsukashii1997/personal-ai-os/pull/9');

    // 「等你」只包含 detail 以「等常浩：」开头的，不包含「放一边：」
    assert.deepEqual(res.json.waitingRuns.map(r => r.runId), ['run-dev-owner']);
    assert.equal(res.json.questions.length, 1);
    assert.equal(res.json.questions[0].wait, 'confirm-scope');

    const detail = await request(port, 'GET', '/api/runs/run-dev-active');
    assert.equal(detail.status, 200);
    assert.equal(detail.json.steps.length, 1);
    assert.equal(detail.json.steps[0].name, 'impl');

    const bad = await request(port, 'GET', '/api/runs/bad$id');
    assert.equal(bad.status, 400);
  });
});

test('派单接口：写对 paios-dev 参数与幂等键，并拦截空任务与非法路径', async () => {
  const calls = [];
  await withServer({
    runT3: async args => {
      calls.push(args);
      return { stdout: JSON.stringify({ runId: 'new-run-1', status: 'running' }), stderr: '' };
    },
  }, async ({ port }) => {
    const res = await request(port, 'POST', '/api/dispatch', {
      headers: { origin: `http://127.0.0.1:${port}` },
      body: {
        project: '/Users/tester/Documents/ChatGPT/个人/work/personal-ai-os',
        task: '修好导出按钮\n并补单测',
      },
    });
    assert.equal(res.status, 201);
    assert.equal(res.json.id, '20261202-001608-a1b2c3');
    assert.equal(res.json.key, 'dev/20261202-001608-a1b2c3/');

    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].slice(0, 4), ['workflow', 'start', 'paios-dev', '--input']);
    const sentPayload = JSON.parse(calls[0][4]);
    assert.deepEqual(sentPayload, {
      project: '/Users/tester/Documents/ChatGPT/个人/work/personal-ai-os',
      task: '修好导出按钮\n并补单测',
      id: '20261202-001608-a1b2c3',
      implementer: 'claude',
      merge: true,
    });
    assert.equal(calls[0][5], '--key');
    assert.equal(calls[0][6], 'dev/20261202-001608-a1b2c3/');

    const emptyTask = await request(port, 'POST', '/api/dispatch', {
      headers: { origin: `http://127.0.0.1:${port}` },
      body: { project: '/Users/tester/repo', task: '   ' },
    });
    assert.equal(emptyTask.status, 400);

    const badProj = await request(port, 'POST', '/api/dispatch', {
      headers: { origin: `http://127.0.0.1:${port}` },
      body: { project: '../relative/path', task: '做一件事' },
    });
    assert.equal(badProj.status, 400);

    const badImpl = await request(port, 'POST', '/api/dispatch', {
      headers: { origin: `http://127.0.0.1:${port}` },
      body: { project: '/Users/tester/repo', task: '做一件事', implementer: 'unknown' },
    });
    assert.equal(badImpl.status, 400);
  });
});

test('今晚队列读写删与夜班开关：正确读写 paios/queue/* 与 paios/autoloop', async () => {
  const store = new Map();
  const calls = [];
  await withServer({
    runT3: async args => {
      calls.push(args);
      if (args[1] === 'store' && args[2] === 'set') {
        store.set(args[3], JSON.parse(args[4]));
        return { stdout: `Set ${args[3]}.\n`, stderr: '' };
      }
      if (args[1] === 'store' && args[2] === 'delete') {
        store.delete(args[3]);
        return { stdout: `Deleted ${args[3]}.\n`, stderr: '' };
      }
      if (args[1] === 'store' && args[2] === 'list') {
        const prefix = args[3] === '--json' ? '' : args[3];
        const items = [...store.entries()]
          .filter(([k]) => !prefix || k.startsWith(prefix))
          .map(([key, value]) => ({ key, value }));
        return { stdout: JSON.stringify(items), stderr: '' };
      }
      return { stdout: '[]', stderr: '' };
    },
  }, async ({ port }) => {
    const originHeader = { origin: `http://127.0.0.1:${port}` };

    // 1. 加入今晚队列
    const add = await request(port, 'POST', '/api/queue', {
      headers: originHeader,
      body: {
        project: '/Users/tester/Documents/ChatGPT/个人/work/niuma-home',
        task: '检查夜班队列写入',
        implementer: 'antigravity',
      },
    });
    assert.equal(add.status, 201);
    assert.equal(add.json.key, 'paios/queue/20261202-001608-a1b2c3');
    assert.deepEqual(store.get('paios/queue/20261202-001608-a1b2c3'), {
      id: '20261202-001608-a1b2c3',
      project: '/Users/tester/Documents/ChatGPT/个人/work/niuma-home',
      task: '检查夜班队列写入',
      implementer: 'antigravity',
      addedAt: '2026-12-01T16:16:08.000Z',
    });

    // 2. 读取队列
    const listed = await request(port, 'GET', '/api/queue');
    assert.equal(listed.status, 200);
    assert.equal(listed.json.items.length, 1);
    assert.equal(listed.json.items[0].task, '检查夜班队列写入');

    // 3. 删除队列项
    const del = await request(port, 'DELETE', '/api/queue/20261202-001608-a1b2c3', { headers: originHeader });
    assert.equal(del.status, 200);
    assert.equal(store.has('paios/queue/20261202-001608-a1b2c3'), false);

    // 4. 打开夜班开关（选定结束时间）
    const on = await request(port, 'POST', '/api/autoloop', {
      headers: originHeader,
      body: { on: true, until: '2026-12-03T07:30' },
    });
    assert.equal(on.status, 200);
    assert.deepEqual(store.get('paios/autoloop'), {
      on: true,
      until: '2026-12-03T07:30:00+08:00',
      by: 'workbench',
    });

    // 5. 关闭夜班开关
    const off = await request(port, 'POST', '/api/autoloop', {
      headers: originHeader,
      body: { on: false },
    });
    assert.equal(off.status, 200);
    assert.deepEqual(store.get('paios/autoloop'), {
      on: false,
      until: null,
      by: 'workbench',
    });
  });
});

test('全部停止与回复问题：需二次确认，只取消运行中的 paios 任务并关开关', async () => {
  const calls = [];
  const fakeRuns = [
    { runId: 'p-1', workflow: 'paios-dev', title: '进行中1', status: 'waiting', endedAt: null },
    { runId: 'p-2', workflow: 'paios-night', title: '夜班进行中', status: 'running', endedAt: null },
    { runId: 'p-3', workflow: 'paios-dev', title: '已完成', status: 'completed', endedAt: '2026-12-01T16:00:00Z' },
    { runId: 'x-1', workflow: 'other-wf', title: '非 paios', status: 'running', endedAt: null },
  ];

  await withServer({
    runT3: async args => {
      calls.push(args);
      if (args[1] === 'list') return { stdout: JSON.stringify(fakeRuns), stderr: '' };
      return { stdout: '{}', stderr: '' };
    },
  }, async ({ port }) => {
    const originHeader = { origin: `http://127.0.0.1:${port}` };

    const noConfirm = await request(port, 'POST', '/api/stop-all', {
      headers: originHeader,
      body: {},
    });
    assert.equal(noConfirm.status, 400);
    assert.equal(calls.length, 0);

    const stopped = await request(port, 'POST', '/api/stop-all', {
      headers: originHeader,
      body: { confirm: true },
    });
    assert.equal(stopped.status, 200);
    assert.deepEqual(stopped.json.cancelled.map(r => r.runId), ['p-1', 'p-2']);
    assert.equal(calls[0][1], 'store');
    assert.equal(calls[0][2], 'set');
    assert.equal(calls[0][3], 'paios/autoloop');
    assert.deepEqual(JSON.parse(calls[0][4]), { on: false, until: null, by: 'workbench' });

    const ans = await request(port, 'POST', '/api/questions/answer', {
      headers: originHeader,
      body: { runId: 'p-2', wait: 'confirm-scope', choice: '跳过' },
    });
    assert.equal(ans.status, 200);
    const lastCall = calls[calls.length - 1];
    assert.deepEqual(lastCall, ['workflow', 'signal', '--run', 'p-2', '--wait', 'confirm-scope', '{"choice":"跳过"}']);
  });
});

test('早上的报告与核对结果：最新一份报告并排读同日 verify，缺文件返回 missing', async () => {
  await withServer({}, async ({ port, dataDir }) => {
    // 1. 两个目录都空
    const emptyRes = await request(port, 'GET', '/api/reports');
    assert.equal(emptyRes.status, 200);
    assert.equal(emptyRes.json.reportStatus, 'missing');
    assert.equal(emptyRes.json.verifyStatus, 'missing');

    // 2. 写入两天的报告，只写其中一天的核对
    fs.mkdirSync(path.join(dataDir, 'reports'), { recursive: true });
    fs.mkdirSync(path.join(dataDir, 'verify'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'reports/2026-12-01.json'), JSON.stringify({
      date: '2026-12-01',
      items: [],
      decisions: [],
      counts: { merged: 1, parked: 0, waitingOwner: 0 },
    }));
    fs.writeFileSync(path.join(dataDir, 'verify/2026-12-01.json'), JSON.stringify({
      summary: '12-01 核对一致',
      comparisons: [{ item: '合并数', status: '一致', match: true }],
    }));
    fs.writeFileSync(path.join(dataDir, 'reports/2026-12-02.json'), JSON.stringify({
      date: '2026-12-02',
      startedAt: '2026-12-01T15:00:00Z',
      endedAt: '2026-12-01T23:00:00Z',
      items: [{ id: 't1', project: '/Users/tester/repo', status: 'merged', prUrl: 'https://github.com/Natsukashii1997/personal-ai-os/pull/5' }],
      decisions: [{ what: '采用默认配色', why: '符合 DESIGN.md' }],
      counts: { merged: 1, parked: 0, waitingOwner: 0 },
    }));

    // 默认读最新一份（12-02），同日核对不存在
    const latest = await request(port, 'GET', '/api/reports');
    assert.equal(latest.status, 200);
    assert.equal(latest.json.date, '2026-12-02');
    assert.equal(latest.json.reportStatus, 'ready');
    assert.equal(latest.json.report.counts.merged, 1);
    assert.equal(latest.json.verifyStatus, 'missing');

    // 指定 12-01，两边都有
    const prev = await request(port, 'GET', '/api/reports?date=2026-12-01');
    assert.equal(prev.status, 200);
    assert.equal(prev.json.reportStatus, 'ready');
    assert.equal(prev.json.verifyStatus, 'ready');
    assert.equal(prev.json.verify.summary, '12-01 核对一致');

    // 非法日期参数防路径穿越
    const badDate = await request(port, 'GET', '/api/reports?date=../../etc');
    assert.equal(badDate.status, 400);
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

    const badOrigin = await request(port, 'POST', '/api/autoloop', {
      headers: { origin: 'https://evil.example' },
      body: { on: true },
    });
    assert.equal(badOrigin.status, 403);

    const nullOrigin = await request(port, 'POST', '/api/autoloop', {
      headers: { origin: 'null' },
      body: { on: true },
    });
    assert.equal(nullOrigin.status, 403);

    const crossSite = await request(port, 'DELETE', '/api/queue/abc', {
      headers: { 'sec-fetch-site': 'cross-site' },
    });
    assert.equal(crossSite.status, 403);

    const badMime = await request(port, 'POST', '/api/autoloop', {
      headers: { origin: `http://127.0.0.1:${port}`, 'content-type': 'text/plain' },
      body: '{"on":true}',
    });
    assert.equal(badMime.status, 415);

    const tooBig = await request(port, 'POST', '/api/dispatch', {
      headers: { origin: `http://127.0.0.1:${port}` },
      body: JSON.stringify({ project: '/a', task: 'x'.repeat(70 * 1024) }),
    });
    assert.equal(tooBig.status, 413);

    const badJson = await request(port, 'POST', '/api/autoloop', {
      headers: { origin: `http://127.0.0.1:${port}` },
      body: '{broken',
    });
    assert.equal(badJson.status, 400);

    const timedOut = await request(port, 'GET', '/api/runs');
    assert.equal(timedOut.status, 504);
    assert.equal(timedOut.json.error.code, 'T3_TIMEOUT');

    const badT3Json = await request(port, 'GET', '/api/queue');
    assert.equal(badT3Json.status, 502);
    assert.equal(badT3Json.json.error.code, 'T3_BAD_JSON');
  });
});
