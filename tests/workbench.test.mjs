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
import { createWorkbenchServer, inferActualImplementer, inferCurrentActor } from '../workbench/server.mjs';
import {
  buildMorningReportHtml,
  buildVerifyHtml,
  initWorkbenchApp,
  translateStepName,
} from '../workbench/public/app.js';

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
    now: options.now ?? (() => new Date('2026-12-01T16:16:08.000Z')), // 北京时间 2026-12-02 00:16:08
    randomHex: options.randomHex ?? (() => 'a1b2c3'),
    runT3,
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    await fn({ port, calls, tmpDir, dataDir, projectsPath });
  } finally {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function makeFakeElement(id) {
  const listeners = new Map();
  const classes = new Set();
  const attrs = new Map();
  return {
    id,
    value: '',
    textContent: '',
    innerHTML: '',
    hidden: false,
    disabled: false,
    dataset: {},
    classList: {
      add: (...xs) => xs.forEach(x => classes.add(x)),
      remove: (...xs) => xs.forEach(x => classes.delete(x)),
      toggle: (x, force) => { if (force === undefined) classes.has(x) ? classes.delete(x) : classes.add(x); else if (force) classes.add(x); else classes.delete(x); },
      contains: x => classes.has(x),
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: k => attrs.get(k) ?? null,
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch: async (type, event = {}) => {
      const fns = listeners.get(type) || [];
      for (const fn of fns) {
        await fn({ preventDefault: () => {}, target: { closest: () => null }, ...event });
      }
    },
    focus: () => {},
    querySelector: () => null,
  };
}

function makeFakeDoc() {
  const map = new Map();
  const docListeners = new Map();
  return {
    hidden: false,
    activeElement: null,
    getElementById(id) {
      if (!map.has(id)) map.set(id, makeFakeElement(id));
      return map.get(id);
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
  };
}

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

    const res = await request(port, 'GET', '/api/projects');
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.projects[0].id, 'personal-ai-os');
    assert.equal(res.json.projects[0].path, '/Users/tester/Documents/ChatGPT/个人/work/personal-ai-os');
    const uiSys = res.json.projects.find(p => p.id === 'ui-system');
    assert.equal(uiSys.writeAllowed, false);
  });

  await withServer({ projectsJson: false }, async ({ port }) => {
    const res = await request(port, 'GET', '/api/projects');
    assert.equal(res.status, 200);
    assert.equal(res.json.projects.length, 1);
    assert.equal(res.json.projects[0].id, 'personal-ai-os');
    assert.ok(res.json.warning);
  });
});

test('运行列表、当前步骤执行方与步骤 PR 带入：审查中显示实际审查方并带出已开 PR', async () => {
  const fakeRuns = [
    {
      runId: 'run-reviewing',
      workflow: 'paios-dev',
      title: 'issue-1 做核对脚本',
      status: 'waiting',
      detail: 'agent review-0',
      result: null,
      tags: ['paios-dev', 'antigravity'],
      startedAt: '2026-12-01T16:16:08.056Z',
      updatedAt: '2026-12-01T16:30:13.512Z',
      endedAt: null,
    },
    {
      runId: 'run-fallback-fix',
      workflow: 'paios-dev',
      title: 'issue-7 换家后返修',
      status: 'waiting',
      detail: 'agent fix-0',
      result: null,
      tags: ['paios-dev', 'antigravity'],
      startedAt: '2026-12-01T15:30:00Z',
      updatedAt: '2026-12-01T16:10:00Z',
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
      detail: 'item-1',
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
  const fakeShows = {
    'run-reviewing': {
      run: fakeRuns[0],
      steps: [
        { name: 'impl', kind: 'agent', status: 'completed', result: { prUrl: 'https://github.com/Natsukashii1997/personal-ai-os/pull/3', summary: 'done', blocked: '' } },
        { name: 'review-0', kind: 'agent', status: 'running', threadId: 'workflow:rev0' },
      ],
    },
    'run-fallback-fix': {
      run: fakeRuns[1],
      steps: [
        { name: 'impl', kind: 'agent', status: 'failed' },
        { name: 'impl-fallback', kind: 'agent', status: 'completed', result: { prUrl: 'https://github.com/Natsukashii1997/personal-ai-os/pull/7', summary: 'done', blocked: '' } },
        { name: 'review-0', kind: 'agent', status: 'completed', result: { verdict: 'fix', issues: ['修一处'] } },
        { name: 'fix-0', kind: 'agent', status: 'running' },
      ],
    },
  };

  // 纯函数补充校验：review-0-fallback 与 checks
  assert.equal(inferCurrentActor(fakeRuns[0], [{ name: 'impl', status: 'completed' }, { name: 'review-0-fallback', status: 'running' }]), 'claude');
  assert.equal(inferCurrentActor(fakeRuns[0], [{ name: 'impl', status: 'completed' }, { name: 'checks', status: 'waiting' }]), 'system');

  await withServer({
    runT3: async args => {
      if (args[1] === 'list') return { stdout: JSON.stringify(fakeRuns), stderr: '' };
      if (args[1] === 'questions') return { stdout: JSON.stringify(fakeQuestions), stderr: '' };
      if (args[1] === 'show' && fakeShows[args[2]]) return { stdout: JSON.stringify(fakeShows[args[2]]), stderr: '' };
      return { stdout: '{}', stderr: '' };
    },
  }, async ({ port }) => {
    const res = await request(port, 'GET', '/api/runs');
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.runs.map(r => r.runId), ['run-reviewing', 'run-fallback-fix', 'run-dev-owner', 'run-dev-parked', 'run-night-1']);

    // 审查中的运行：列表直接带出已完成 impl 的 PR #3，且当前执行方为 codex（不是最初的 antigravity）
    const reviewing = res.json.runs[0];
    assert.equal(reviewing.prUrl, 'https://github.com/Natsukashii1997/personal-ai-os/pull/3');
    assert.equal(reviewing.currentActor, 'codex');

    // impl-fallback 后的 fix-0：实际执行方为 claude（antigravity 的 fallback），PR 为 #7
    const fbFix = res.json.runs[1];
    assert.equal(fbFix.prUrl, 'https://github.com/Natsukashii1997/personal-ai-os/pull/7');
    assert.equal(fbFix.currentActor, 'claude');

    // 「等你」只包含 detail 以「等常浩：」开头的，不包含「放一边：」；且不允许通过工作台向外部发信号
    assert.deepEqual(res.json.waitingRuns.map(r => r.runId), ['run-dev-owner']);
    assert.equal(res.json.questions.length, 1);

    const noAnswer = await request(port, 'POST', '/api/questions/answer', {
      headers: { origin: `http://127.0.0.1:${port}` },
      body: { runId: 'run-night-1', wait: 'confirm-scope', choice: '跳过' },
    });
    assert.equal(noAnswer.status, 404);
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
        return { stdout: JSON.stringify(run), stderr: '' };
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

    const forbidQueue = await request(port, 'POST', '/api/queue', {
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

    const outQueue = await request(port, 'POST', '/api/queue', {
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

    const startCountBefore = calls.filter(c => c[1] === 'start').length;
    const d2 = await request(port, 'POST', '/api/dispatch', {
      headers: originHeader,
      body: { id: '20261202-001608-retry1', project: allowedProj, task: '修导出按钮' },
    });
    assert.equal(d2.status, 200);
    assert.equal(d2.json.deduplicated, true);
    assert.equal(calls.filter(c => c[1] === 'start').length, startCountBefore);

    // 4. 入队幂等重试：相同 id 与内容不重复写；同 id 不同内容报 409
    const q1 = await request(port, 'POST', '/api/queue', {
      headers: originHeader,
      body: { id: '20261202-001608-qretry', project: allowedProj, task: '今晚跑一次', implementer: 'antigravity' },
    });
    assert.equal(q1.status, 201);
    const setCountBefore = calls.filter(c => c[1] === 'store' && c[2] === 'set').length;

    const q2 = await request(port, 'POST', '/api/queue', {
      headers: originHeader,
      body: { id: '20261202-001608-qretry', project: allowedProj, task: '今晚跑一次', implementer: 'antigravity' },
    });
    assert.equal(q2.status, 200);
    assert.equal(q2.json.deduplicated, true);
    assert.equal(calls.filter(c => c[1] === 'store' && c[2] === 'set').length, setCountBefore);

    const qConflict = await request(port, 'POST', '/api/queue', {
      headers: originHeader,
      body: { id: '20261202-001608-qretry', project: allowedProj, task: '另一件事', implementer: 'antigravity' },
    });
    assert.equal(qConflict.status, 409);

    // 5. 动态更新 projects.json 把 niuma-home 设为禁写后，立刻生效
    fs.writeFileSync(projectsPath, JSON.stringify({
      projects: [{ id: 'niuma-home', name: 'NiumaHome 牛马之家', path: '~/Documents/ChatGPT/个人/work/niuma-home', category: '活跃', write_allowed: false }],
    }));
    const nowForbidden = await request(port, 'POST', '/api/queue', {
      headers: originHeader,
      body: { project: allowedProj, task: '动态禁写后尝试' },
    });
    assert.equal(nowForbidden.status, 403);
  });
});

test('夜班开关与全部停止：保留 maxItems/repos、绝不写 until:null、串行防竞态且回读确认', async () => {
  const store = new Map([
    ['paios/autoloop', { on: true, until: '2026-12-03T07:00:00+08:00', by: 'cli', maxItems: 3, repos: ['Natsukashii1997/niuma-home'] }],
  ]);
  const runs = [
    { runId: 'p-1', workflow: 'paios-dev', title: '进行中1', status: 'waiting', endedAt: null },
    { runId: 'p-2', workflow: 'paios-night', title: '夜班 2026-12-02（到 2026-12-03 05:30）', status: 'running', endedAt: null },
    { runId: 'p-3', workflow: 'paios-dev', title: '已完成', status: 'completed', endedAt: '2026-12-01T16:00:00Z' },
    { runId: 'x-1', workflow: 'other-wf', title: '非 paios', status: 'running', endedAt: null },
  ];

  let slowNextSet = false;
  let releaseSlowSet = null;

  await withServer({
    runT3: async args => {
      if (args[1] === 'store' && args[2] === 'list') {
        const prefix = args[3] === '--json' ? '' : args[3];
        const items = [...store.entries()].filter(([k]) => !prefix || k.startsWith(prefix)).map(([key, value]) => ({ key, value }));
        return { stdout: JSON.stringify(items), stderr: '' };
      }
      if (args[1] === 'store' && args[2] === 'set') {
        if (typeof slowNextSet === 'function') {
          const notify = slowNextSet;
          slowNextSet = false;
          notify();
          await new Promise(resolve => { releaseSlowSet = resolve; });
        }
        store.set(args[3], JSON.parse(args[4]));
        return { stdout: `Set ${args[3]}.\n`, stderr: '' };
      }
      if (args[1] === 'list') {
        return { stdout: JSON.stringify(runs), stderr: '' };
      }
      if (args[1] === 'cancel') {
        const hit = runs.find(r => r.runId === args[2]);
        if (hit) { hit.status = 'cancelled'; hit.endedAt = '2026-12-01T16:20:00Z'; }
        return { stdout: '{}', stderr: '' };
      }
      return { stdout: '[]', stderr: '' };
    },
  }, async ({ port }) => {
    const originHeader = { origin: `http://127.0.0.1:${port}` };

    // 1. 关开关：保留 maxItems / repos 且 until 保持字符串而非 null
    const off = await request(port, 'POST', '/api/autoloop', {
      headers: originHeader,
      body: { on: false },
    });
    assert.equal(off.status, 200);
    assert.deepEqual(store.get('paios/autoloop'), {
      on: false,
      until: '2026-12-03T07:00:00+08:00',
      by: 'workbench',
      maxItems: 3,
      repos: ['Natsukashii1997/niuma-home'],
    });

    // 2. 并发竞态：先发出的开启请求在写入过程中收到全部停止，全部停止排队写关并胜出
    let slowSetEnteredResolve = null;
    const slowSetEntered = new Promise(resolve => { slowSetEnteredResolve = resolve; });
    slowNextSet = () => slowSetEnteredResolve();
    const enablePromise = request(port, 'POST', '/api/autoloop', {
      headers: originHeader,
      body: { on: true, until: '2026-12-03T05:30' },
    });
    await slowSetEntered;
    const stopPromise = request(port, 'POST', '/api/stop-all', {
      headers: originHeader,
      body: { confirm: true },
    });
    await new Promise(r => setTimeout(r, 25));
    releaseSlowSet();
    const [enableRes, stopRes] = await Promise.all([enablePromise, stopPromise]);

    assert.equal(enableRes.status, 409);
    assert.equal(stopRes.status, 200);
    assert.equal(stopRes.json.verified, true);
    assert.deepEqual(stopRes.json.cancelled.map(r => r.runId), ['p-1', 'p-2']);
    assert.equal(store.get('paios/autoloop').on, false);
    assert.equal(typeof store.get('paios/autoloop').until, 'string');
    assert.equal(store.get('paios/autoloop').maxItems, 3);
    assert.deepEqual(store.get('paios/autoloop').repos, ['Natsukashii1997/niuma-home']);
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

test('页面交互回归：先选 05:30 再打开夜班开关不被默认值覆盖；派单超时重试复用同一编号', async () => {
  const doc = makeFakeDoc();
  const requests = [];
  let failFirstQueue = true;

  const fetchFn = async (url, opts = {}) => {
    const method = opts.method || 'GET';
    const body = opts.body ? JSON.parse(opts.body) : null;
    requests.push({ method, url, body });

    if (url.startsWith('/api/overview')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          serverTime: '2026-12-02T00:16:08+08:00',
          defaultUntil: '2026-12-02T07:00:00+08:00',
          projects: [{ id: 'personal-ai-os', name: 'Personal AI OS 个人 AI 底座', path: '/repo/paios', category: '活跃', writeAllowed: true }],
          autoloop: { on: false, until: null, by: null },
          nightCurrent: null,
          queue: [],
          runs: [],
          waitingRuns: [],
          questions: [{ runId: 'r1', wait: 'w1', workflow: 'other-wf', title: '确认继续？', choices: [{ label: '是', value: '是' }], askedAt: '2026-12-01T16:10:00Z' }],
          reportData: { date: null, dates: [], reportStatus: 'missing', verifyStatus: 'missing' },
          errors: {},
        }),
      };
    }
    if (url === '/api/autoloop' && method === 'POST') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, autoloop: { on: body.on, until: '2026-12-02T05:30:00+08:00', by: 'workbench' } }),
      };
    }
    if (url === '/api/queue' && method === 'POST') {
      if (failFirstQueue) {
        failFirstQueue = false;
        return { ok: false, status: 504, json: async () => ({ ok: false, error: { message: '超时' } }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, key: `paios/queue/${body.id}`, item: { id: body.id, ...body }, deduplicated: true }),
      };
    }
    throw new Error(`unexpected fetch ${method} ${url}`);
  };

  const app = initWorkbenchApp({ doc, fetchFn, pollMs: 0, nowFn: () => new Date('2026-12-01T16:16:08.000Z') });
  await app.refreshAll();
  assert.equal(app.els.autoloopUntil.value, '2026-12-02T07:00');
  // 「等你」只读展示问题，不含回答按钮
  assert.match(app.els.waitingPanel.innerHTML, /请在 T3 中处理/);
  assert.doesNotMatch(app.els.waitingPanel.innerHTML, /btn-answer-question/);

  // 1. 用户先选 05:30（即使中间触发一次后台轮询，选择仍应保留），再点打开开关
  app.els.autoloopUntil.value = '2026-12-02T05:30';
  await app.els.autoloopUntil.dispatch('input');
  await app.els.autoloopUntil.dispatch('change');
  await app.refreshAll({ silent: true });
  assert.equal(app.els.autoloopUntil.value, '2026-12-02T05:30');

  await app.els.autoloopSwitch.dispatch('click');
  const autoloopPost = requests.find(r => r.url === '/api/autoloop' && r.method === 'POST');
  assert.ok(autoloopPost);
  assert.equal(autoloopPost.body.on, true);
  assert.equal(autoloopPost.body.until, '2026-12-02T05:30');

  // 2. 入队超时后重试：两次请求发送完全相同的 id
  app.els.taskInput.value = '重试不重复入队';
  app.els.projectSelect.value = '/repo/paios';
  app.els.implementerSelect.value = 'claude';
  await app.handleDispatch('queue');
  await app.handleDispatch('queue');
  const queuePosts = requests.filter(r => r.url === '/api/queue' && r.method === 'POST');
  assert.equal(queuePosts.length, 2);
  assert.equal(queuePosts[0].body.id, queuePosts[1].body.id);
});

test('早报与核对渲染：未开始单列且不计入已处理；核对数据源失败时不显示零值', () => {
  const reportHtml = buildMorningReportHtml({
    date: '2026-12-02',
    items: [
      { id: 'a1', project: '/repo/a', status: 'merged', prUrl: 'https://github.com/Natsukashii1997/personal-ai-os/pull/10', implementer: 'antigravity', reviewer: 'codex' },
      { id: 'a2', project: '/repo/a', status: 'parked', reason: '检查失败' },
      { id: 'a3', project: '/repo/a', status: 'skipped', reason: '到点了' },
      { id: 'a4', project: '/repo/a', status: 'skipped', reason: '开关已关' },
    ],
    decisions: [],
    counts: { merged: 1, parked: 1, waitingOwner: 0, skipped: 2 },
  }, () => '测试项目');

  // 已处理 = 2（1 合并 + 1 放一边），未开始 = 2（单列原因）
  assert.match(reportHtml, /已处理<\/span>\s*<span[^>]*>2<\/span>/);
  assert.match(reportHtml, /未开始<\/span>\s*<span[^>]*>2<\/span>/);
  assert.match(reportHtml, /未开始和原因/);
  assert.match(reportHtml, /原因：到点了/);
  assert.match(reportHtml, /原因：开关已关/);

  const verifyRendered = buildVerifyHtml({
    github: { status: 'error', errors: ['gh 鉴权失效'], totals: { mergedPrs: 0, commits: 0 } },
    t3: { status: 'error', error: '无法打开 SQLite', totalActiveMinutes: 0 },
    reverts: { status: 'error', errors: ['API 限流'], count: 0 },
    mainChecks: { status: 'error', error: '检查读取失败' },
    buttonClicks: { status: 'unavailable', reason: '未找到会话记录', totalEqualButton: 0 },
    reportComparison: { status: '无报告', checks: [] },
  });
  assert.equal(verifyRendered.statusLabel, '部分数据源失败');
  assert.match(verifyRendered.html, /读取失败/);
  assert.match(verifyRendered.html, /gh 鉴权失效/);
  assert.match(verifyRendered.html, /无法打开 SQLite/);
  assert.match(verifyRendered.html, /未计算（未找到会话记录）/);
  assert.doesNotMatch(verifyRendered.html, /<span class="kpi-value num[^"]*">0<\/span>/);
});

test('早上的报告与核对结果接口：最新一份报告并排读同日 verify，缺文件返回 missing', async () => {
  await withServer({}, async ({ port, dataDir }) => {
    const emptyRes = await request(port, 'GET', '/api/reports');
    assert.equal(emptyRes.status, 200);
    assert.equal(emptyRes.json.reportStatus, 'missing');
    assert.equal(emptyRes.json.verifyStatus, 'missing');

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

    const latest = await request(port, 'GET', '/api/reports');
    assert.equal(latest.status, 200);
    assert.equal(latest.json.date, '2026-12-02');
    assert.equal(latest.json.reportStatus, 'ready');
    assert.equal(latest.json.verifyStatus, 'missing');

    const prev = await request(port, 'GET', '/api/reports?date=2026-12-01');
    assert.equal(prev.status, 200);
    assert.equal(prev.json.verifyStatus, 'ready');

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

// ───────── 第 2 轮审查返修（6843305）的回归测试 ─────────

function makeStoreT3({ store, runs, steps = {}, onCancel = null, onList = null }) {
  let listCalls = 0;
  return async args => {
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

test('夜班开关结束时间：隔天重开不沿用过期时间、拒绝已过的时间；夜班进行中锁定结束时间', async () => {
  // 当前北京时间 2026-12-02 00:16；开关里留着上一晚的 12-01 07:00
  const store = new Map([['paios/autoloop', { on: false, until: '2026-12-01T07:00:00+08:00', by: 'workbench', maxItems: 4 }]]);
  const runs = [];
  await withServer({ runT3: makeStoreT3({ store, runs }) }, async ({ port }) => {
    const origin = { origin: `http://127.0.0.1:${port}` };
    const past = await request(port, 'POST', '/api/autoloop', { headers: origin, body: { on: true, until: '2026-12-01T23:00' } });
    assert.equal(past.status, 400);
    assert.equal(past.json.error.code, 'UNTIL_PAST');
    assert.equal(store.get('paios/autoloop').on, false);

    const reopen = await request(port, 'POST', '/api/autoloop', { headers: origin, body: { on: true } });
    assert.equal(reopen.status, 200);
    assert.deepEqual(store.get('paios/autoloop'), { on: true, until: '2026-12-02T07:00:00+08:00', by: 'workbench', maxItems: 4 });

    // 关开关时留着的时间即使过期也照旧保留为字符串（不写 null）
    store.set('paios/autoloop', { on: true, until: '2026-12-01T07:00:00+08:00' });
    const off = await request(port, 'POST', '/api/autoloop', { headers: origin, body: { on: false } });
    assert.equal(off.status, 200);
    assert.equal(store.get('paios/autoloop').until, '2026-12-01T07:00:00+08:00');
  });

  // 夜班进行中：这一班按标题里开班时定的 07:00 收工，改成 05:30 要拒绝，不能显示「已生效」
  const store2 = new Map([['paios/autoloop', { on: true, until: '2026-12-02T07:00:00+08:00', by: 'workbench' }]]);
  const runs2 = [{ runId: 'n-1', workflow: 'paios-night', title: '夜班 2026-12-01（到 2026-12-02 07:00）', status: 'waiting', endedAt: null }];
  await withServer({ runT3: makeStoreT3({ store: store2, runs: runs2 }) }, async ({ port }) => {
    const origin = { origin: `http://127.0.0.1:${port}` };
    const overview = await request(port, 'GET', '/api/overview');
    assert.deepEqual(overview.json.nightActive, { runId: 'n-1', title: '夜班 2026-12-01（到 2026-12-02 07:00）', until: '2026-12-02T07:00:00+08:00' });

    const change = await request(port, 'POST', '/api/autoloop', { headers: origin, body: { on: true, until: '2026-12-02T05:30' } });
    assert.equal(change.status, 409);
    assert.equal(change.json.error.code, 'NIGHT_UNTIL_LOCKED');
    assert.match(change.json.error.message, /2026-12-02 07:00/);
    assert.equal(store2.get('paios/autoloop').until, '2026-12-02T07:00:00+08:00');

    const same = await request(port, 'POST', '/api/autoloop', { headers: origin, body: { on: true, until: '2026-12-02T07:00' } });
    assert.equal(same.status, 200);
    assert.equal(same.json.nightActive.until, '2026-12-02T07:00:00+08:00');

    // 班中关开关不受锁定影响，结束时间不变
    const off = await request(port, 'POST', '/api/autoloop', { headers: origin, body: { on: false } });
    assert.equal(off.status, 200);
    assert.deepEqual(store2.get('paios/autoloop'), { on: false, until: '2026-12-02T07:00:00+08:00', by: 'workbench' });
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
    const rejected = await request(port, 'POST', '/api/autoloop', { headers: { origin: 'http://evil.example' }, body: { on: true } });
    assert.equal(rejected.headers['x-frame-options'], 'DENY');
  });
});

test('核对卡片部分覆盖：按核对脚本实际格式展示已有数据和缺口，不显示成完整的「一致」', () => {
  // 字段取自 verify/check.mjs 实际产出（2026-12-01.json）的结构，主干检查有一个仓库读失败 → partial
  const v = {
    schemaVersion: 1,
    date: '2026-12-01',
    github: { status: 'partial', totals: { commits: 129, openedPrs: 43, mergedPrs: 18 }, warnings: [], errors: ['digital-twin 提交列表超时'] },
    t3: { status: 'ok', error: null, totalRuns: 1, totalActiveMinutes: 1.5 },
    mainChecks: {
      status: 'partial',
      summary: {
        reposWithActions: 9, reposWithoutActions: 7, reposErrored: 1,
        before: { total: 267, decisive: 260, passed: 253, failed: 7, other: 7, passRate: 0.9731 },
        during: { total: 12, decisive: 11, passed: 11, failed: 0, other: 1, passRate: 1 },
        after: { total: 4, decisive: 4, passed: 4, failed: 0, other: 0, passRate: 1 },
        delta: 0.0269, degraded: false,
      },
      byRepo: [
        { repo: 'Natsukashii1997/niuma-home', status: 'ok', hasActions: true },
        { repo: 'Natsukashii1997/trainee-hub', status: 'error', hasActions: null, error: 'gh run list 失败' },
      ],
    },
    reverts: { status: 'partial', observationComplete: false, count: 0, prs: [], warnings: ['观察窗未满 24 小时'], errors: [] },
    buttonClicks: { status: '部分覆盖', reason: 'session_retro.py 报告 coverage_status=partial', totalEqualButton: null, days: [] },
    reportComparison: { exists: true, status: '一致', error: null, mismatchCount: 0, checks: [{ item: '合并数', status: '一致' }] },
  };
  const out = buildVerifyHtml(v);
  assert.equal(out.statusLabel, '一致（部分覆盖）');
  assert.match(out.html, /97\.3% → 100\.0%（部分覆盖）/);
  assert.match(out.html, /1 个仓库的检查记录没读到（trainee-hub）/);
  assert.match(out.html, /没覆盖全的部分/);
  // GitHub 部分覆盖时已有数据照样展示，不写成读取失败
  assert.match(out.html, />18</);
  assert.match(out.html, /digital-twin 提交列表超时/);
  assert.doesNotMatch(out.html, /读取失败/);
  assert.match(out.html, /推荐按钮点击次数[\s\S]*部分覆盖，未汇总/);

  // 全部完整时仍显示原状态
  const full = buildVerifyHtml({ ...v, github: { ...v.github, status: 'ok', errors: [] }, mainChecks: { ...v.mainChecks, status: 'ok', byRepo: [] }, reverts: { ...v.reverts, status: 'ok' }, buttonClicks: { status: 'ok', totalEqualButton: 19 } });
  assert.equal(full.statusLabel, '一致');
});

test('页面：夜班进行中锁住结束时间并写明实际收工时间；隔天重开不沿用上一晚过期的时间', async () => {
  const makeOverview = over => ({
    ok: true,
    serverTime: '2026-12-02T00:16:08+08:00',
    defaultUntil: '2026-12-02T07:00:00+08:00',
    projects: [{ id: 'personal-ai-os', name: 'Personal AI OS 个人 AI 底座', path: '/repo/paios', category: '活跃', writeAllowed: true }],
    autoloop: { on: false, until: '2026-12-01T07:00:00+08:00', by: 'workbench' },
    nightCurrent: null,
    nightActive: null,
    queue: [], runs: [], waitingRuns: [], questions: [],
    reportData: { date: null, dates: [], reportStatus: 'missing', verifyStatus: 'missing' },
    errors: {},
    ...over,
  });

  // 场景 A：开关里留着上一晚 12-01 07:00，输入框应显示下一个 07:00，打开时发的也是它
  {
    const doc = makeFakeDoc();
    const posts = [];
    const fetchFn = async (url, opts = {}) => {
      if (url.startsWith('/api/overview')) return { ok: true, status: 200, json: async () => makeOverview({}) };
      if (url === '/api/autoloop') {
        const body = JSON.parse(opts.body);
        posts.push(body);
        return { ok: true, status: 200, json: async () => ({ ok: true, autoloop: { on: true, until: '2026-12-02T07:00:00+08:00' }, nightActive: null }) };
      }
      throw new Error(`unexpected ${url}`);
    };
    const app = initWorkbenchApp({ doc, fetchFn, pollMs: 0, nowFn: () => new Date('2026-12-01T16:16:08.000Z') });
    await app.refreshAll();
    assert.equal(app.els.autoloopUntil.value, '2026-12-02T07:00');
    await app.els.autoloopSwitch.dispatch('click');
    assert.equal(posts[0].until, '2026-12-02T07:00');
  }

  // 场景 B：夜班进行中，输入框锁住、写明这一班 07:00 收工；改时间不会触发保存，打开开关不发结束时间
  {
    const doc = makeFakeDoc();
    const posts = [];
    const fetchFn = async (url, opts = {}) => {
      if (url.startsWith('/api/overview')) {
        return { ok: true, status: 200, json: async () => makeOverview({
          autoloop: { on: false, until: '2026-12-02T07:00:00+08:00', by: 'workbench' },
          nightActive: { runId: 'n-1', title: '夜班 2026-12-01（到 2026-12-02 07:00）', until: '2026-12-02T07:00:00+08:00' },
        }) };
      }
      if (url === '/api/autoloop') {
        posts.push(JSON.parse(opts.body));
        return { ok: true, status: 200, json: async () => ({ ok: true, autoloop: { on: true, until: '2026-12-02T07:00:00+08:00' }, nightActive: { runId: 'n-1', until: '2026-12-02T07:00:00+08:00' } }) };
      }
      throw new Error(`unexpected ${url}`);
    };
    const app = initWorkbenchApp({ doc, fetchFn, pollMs: 0, nowFn: () => new Date('2026-12-01T16:16:08.000Z') });
    await app.refreshAll();
    assert.equal(app.els.autoloopUntil.disabled, true);
    assert.equal(app.els.autoloopUntil.value, '2026-12-02T07:00');
    assert.equal(app.els.autoloopUntilNote.hidden, false);
    assert.match(app.els.autoloopUntilNote.textContent, /12-02 07:00 收工/);

    await app.els.autoloopSwitch.dispatch('click');
    assert.equal(posts.length, 1);
    assert.equal(posts[0].until, undefined);
    await new Promise(r => setTimeout(r, 0)); // 开关点击里的保存不被事件分发等待
    assert.match(app.els.globalBannerText.textContent, /开班时定的北京时间 12-02 07:00 收工/);

    app.els.autoloopUntil.value = '2026-12-02T05:30';
    await app.els.autoloopUntil.dispatch('change');
    assert.equal(posts.length, 1);
  }
});

test('第 3 版工作流按可用名单换家：谁在做按 -avail- 步骤记下的名单推断，不按派单时选的执行方', () => {
  // 派给 Antigravity，但它额度用完，可用名单是 [claude, codex]，impl-0 实际是 Claude
  const run = { runId: 'r-v3', workflow: 'paios-dev', tags: ['paios-dev', 'antigravity'], status: 'running', detail: 'agent impl-0', endedAt: null };
  const implSteps = [
    { name: 'impl-avail-0', kind: 'step', status: 'completed', result: { avail: ['claude', 'codex'], waitMs: 0 } },
    { name: 'impl-0', kind: 'agent', status: 'running' },
  ];
  assert.equal(inferCurrentActor(run, implSteps), 'claude');
  assert.equal(inferActualImplementer(run, implSteps), 'claude');

  // 审查第 0 轮：可用名单 [codex, antigravity]，review-0-0 失败后 review-0-1 由 Antigravity 在做
  const reviewSteps = [
    ...implSteps.slice(0, 1),
    { name: 'impl-0', kind: 'agent', status: 'completed', result: { prUrl: 'https://github.com/Natsukashii1997/personal-ai-os/pull/4' } },
    { name: 'review-0-avail-0', kind: 'step', status: 'completed', result: { avail: ['codex', 'antigravity'], waitMs: 0 } },
    { name: 'review-0-0', kind: 'agent', status: 'completed', result: null },
    { name: 'review-0-1', kind: 'agent', status: 'running' },
  ];
  assert.equal(inferCurrentActor({ ...run, detail: 'agent review-0-1' }, reviewSteps), 'antigravity');
  assert.equal(inferActualImplementer(run, reviewSteps), 'claude');

  // 返修第 0 轮：结果字段是字符串形式也能读
  const fixSteps = [...reviewSteps.slice(0, -1), { name: 'review-0-1', kind: 'agent', status: 'completed', result: { verdict: 'fix' } }, { name: 'fix-0-avail-0', kind: 'step', status: 'completed', result: JSON.stringify({ avail: ['codex'], waitMs: 0 }) }, { name: 'fix-0-0', kind: 'agent', status: 'running' }];
  assert.equal(inferCurrentActor(run, fixSteps), 'codex');
});

test('第 5 版工作流：同序号的 -avail- 步骤结果里的 who 就是这一次派给谁（第一家冷却、第二次才轮到别家）', () => {
  const run = { runId: 'r-v5', workflow: 'paios-dev', tags: ['paios-dev', 'claude'], status: 'running', detail: 'agent review-0-2', endedAt: null };
  const steps = [
    { name: 'review-0-avail-0', kind: 'step', status: 'completed', result: { avail: ['codex', 'antigravity'], who: 'codex', waitMs: 0, stop: '' } },
    { name: 'review-0-0', kind: 'agent', status: 'completed', result: null },
    { name: 'review-0-avail-1', kind: 'step', status: 'completed', result: { avail: [], who: '', waitMs: 600000, stop: '' } },
    { name: 'review-0-quota-wait-1', kind: 'sleep', status: 'completed' },
    { name: 'review-0-avail-2', kind: 'step', status: 'completed', result: { avail: ['antigravity'], who: 'antigravity', waitMs: 0, stop: '' } },
    { name: 'review-0-2', kind: 'agent', status: 'running' },
  ];
  assert.equal(inferCurrentActor(run, steps), 'antigravity');
});

test('当前步骤用中文：第 3 版步骤名和夜班步骤名都翻成人话，旧版本名照旧', () => {
  assert.equal(translateStepName('agent impl-0'), '实现中');
  assert.equal(translateStepName('impl-1'), '换家实现');
  assert.equal(translateStepName('review-0-0'), '第 1 轮审查');
  assert.equal(translateStepName('review-1-1'), '第 2 轮换家审查');
  assert.equal(translateStepName('fix-0-0'), '第 1 轮返修');
  assert.equal(translateStepName('review-0-quota-wait-0'), '等额度恢复');
  assert.equal(translateStepName('impl-avail-0'), '查哪家有额度');
  assert.equal(translateStepName('impl-0-quota'), '记下额度用完');
  assert.equal(translateStepName('open-pr'), '补开 PR');
  assert.equal(translateStepName('item-trainee-hub-49'), '正在做 trainee-hub-49');
  assert.equal(translateStepName('item-trainee-hub-49/start'), '正在做 trainee-hub-49');
  assert.equal(translateStepName('gate-q-20261202-001608-a1b2c3'), '看能否开工 q-20261202-001608-a1b2c3');
  // 旧版本运行
  assert.equal(translateStepName('impl-fallback'), '换家实现');
  assert.equal(translateStepName('review-0-fallback'), '第 1 轮换家审查');
  assert.equal(translateStepName('fix-1'), '第 2 轮返修');
});
