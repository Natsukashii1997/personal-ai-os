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
import { createWorkbenchServer, inferCurrentActor } from '../workbench/server.mjs';
import {
  buildMorningReportHtml,
  buildVerifyHtml,
  initWorkbenchApp,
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
    { runId: 'p-2', workflow: 'paios-night', title: '夜班进行中', status: 'running', endedAt: null },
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
