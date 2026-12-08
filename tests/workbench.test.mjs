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
import { agentForStep, createWorkbenchServer, inferActualImplementer, inferCurrentActor, precheckVersion, sortQueueItems } from '../workbench/server.mjs';
import {
  buildAssignedReportHtml,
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
    // 本机 T3 `workflow questions --json` 的真实形状：标题、选项、推荐在 request 里，问题名叫 name（没有顶层 title / choices / workflow）
    {
      runId: 'run-night-1',
      name: 'confirm-scope',
      request: { title: '是否跳过高风险改动？', choices: ['跳过', '继续'], kind: 'decide', data: { question: '是否跳过高风险改动？', recommendation: '跳过', id: 'q-1', prUrl: 'https://github.com/Natsukashii1997/personal-ai-os/pull/3' } },
      kind: 'decide',
      askedAt: '2026-12-01T16:10:00Z',
      thread: null,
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

  const signals = [];
  await withServer({
    runT3: async args => {
      if (args[1] === 'list') return { stdout: JSON.stringify(fakeRuns), stderr: '' };
      if (args[1] === 'questions') return { stdout: JSON.stringify(signals.length ? [] : fakeQuestions), stderr: '' };
      if (args[1] === 'signal') { signals.push(args); return { stdout: '{}', stderr: '' }; }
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

    // 「等你」只包含 detail 以「等常浩：」开头的，不包含「放一边：」
    assert.deepEqual(res.json.waitingRuns.map(r => r.runId), ['run-dev-owner']);
    assert.equal(res.json.questions.length, 1);
    // 标题、两个按钮选项、推荐都从 request 里读出来（不是通用标题加自由输入框）
    assert.deepEqual(
      { wait: res.json.questions[0].wait, title: res.json.questions[0].title, kind: res.json.questions[0].kind, choices: res.json.questions[0].choices.map(c => c.value), rec: res.json.questions[0].data.recommendation },
      { wait: 'confirm-scope', title: '是否跳过高风险改动？', kind: 'decide', choices: ['跳过', '继续'], rec: '跳过' },
    );

    // 工作流提问在工作台直接答：不在可选项里的拒绝，选中的经 t3 workflow signal 交回，回读问题消失才算收到
    const origin = { origin: `http://127.0.0.1:${port}` };
    const bad = await request(port, 'POST', '/api/questions/answer', { headers: origin, body: { runId: 'run-night-1', wait: 'confirm-scope', choice: '随便' } });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.error.code, 'INVALID_CHOICE');
    assert.equal(signals.length, 0);
    const gone = await request(port, 'POST', '/api/questions/answer', { headers: origin, body: { runId: 'run-night-1', wait: 'no-such', choice: '跳过' } });
    assert.equal(gone.status, 404);

    const ok = await request(port, 'POST', '/api/questions/answer', { headers: origin, body: { runId: 'run-night-1', wait: 'confirm-scope', choice: '跳过', reason: '先别动' } });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.verified, true);
    assert.equal(signals.length, 1);
    const sig = signals[0];
    assert.deepEqual(sig.slice(0, 7), ['workflow', 'signal', '--run', 'run-night-1', '--wait', 'confirm-scope', '--id']);
    assert.match(sig[7], /^workbench-[0-9a-f]{16}$/);
    assert.deepEqual(JSON.parse(sig[8]), { choice: '跳过', reason: '先别动' });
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
      assert.equal(body.workflow, 'dev');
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
  // 「等你」里的工作流提问带回答按钮（按可选项一项一个）
  assert.match(app.els.waitingPanel.innerHTML, /btn-answer-question[^>]*data-choice="是"/);

  // 1. 用户先选 05:30（即使中间触发一次后台轮询，选择仍应保留），再点打开开关
  app.els.autoloopUntil.value = '2026-12-02T05:30';
  await app.els.autoloopUntil.dispatch('input');
  await app.els.autoloopUntil.dispatch('change');
  await app.refreshAll({ silent: true });
  assert.equal(app.els.autoloopUntil.value, '2026-12-02T05:30');

  // 打开开关先弹出开班面板，面板里的「做到几点」沿用刚选的 05:30，不直接写开关
  await app.els.autoloopSwitch.dispatch('click');
  assert.equal(app.els.assignModal.hidden, false);
  assert.equal(app.els.assignUntil.value, '2026-12-02T05:30');
  assert.equal(requests.filter(r => r.url === '/api/autoloop' && r.method === 'POST').length, 0);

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
    // 打开开关弹出开班面板，「做到几点」默认下一个 07:00（不沿用上一晚过期的时间）
    await app.els.autoloopSwitch.dispatch('click');
    assert.equal(app.els.assignModal.hidden, false);
    assert.equal(app.els.assignUntil.value, '2026-12-02T07:00');
    assert.equal(posts.length, 0);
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

// ───── 指派模式（issue #12）：派单带工作流、今晚队列排序、睡前预检、开班、早报按任务 ─────

const PAIOS = '/Users/tester/Documents/ChatGPT/个人/work/personal-ai-os';

test('放进今晚队列：带 workflow（默认一次做完）和 order（排队尾）；上移下移改 order 并回读；夜班进行中不让改顺序', async () => {
  const store = new Map();
  const runs = [];
  let hex = 0;
  await withServer({ runT3: makeStoreT3({ store, runs }), randomHex: () => `00000${++hex}` }, async ({ port }) => {
    const origin = { origin: `http://127.0.0.1:${port}` };
    const a = await request(port, 'POST', '/api/queue', { headers: origin, body: { project: PAIOS, task: '任务甲' } });
    assert.equal(a.status, 201);
    assert.equal(a.json.item.workflow, 'dev');
    assert.equal(a.json.item.order, 1);
    assert.equal(a.json.item.answers, '');
    const b = await request(port, 'POST', '/api/queue', { headers: origin, body: { project: PAIOS, task: '任务乙', workflow: 'task' } });
    assert.equal(b.json.item.workflow, 'task');
    assert.equal(b.json.item.order, 2);
    const c = await request(port, 'POST', '/api/queue', { headers: origin, body: { project: PAIOS, task: '任务丙' } });
    assert.equal(c.json.item.order, 3);
    const bad = await request(port, 'POST', '/api/queue', { headers: origin, body: { project: PAIOS, task: '任务丁', workflow: 'night' } });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.error.code, 'INVALID_WORKFLOW');
    assert.equal(store.get(`paios/queue/${b.json.item.id}`).workflow, 'task');

    // 同编号重试：工作流不同算冲突，相同算去重
    const dupDiff = await request(port, 'POST', '/api/queue', { headers: origin, body: { id: a.json.item.id, project: PAIOS, task: '任务甲', workflow: 'task' } });
    assert.equal(dupDiff.status, 409);
    const dupSame = await request(port, 'POST', '/api/queue', { headers: origin, body: { id: a.json.item.id, project: PAIOS, task: '任务甲' } });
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
    const overview = await request(port, 'GET', '/api/overview');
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
  await withServer({ runT3: makeStoreT3({ store, runs }) }, async ({ port }) => {
    const origin = { origin: `http://127.0.0.1:${port}` };
    const ok = await request(port, 'POST', '/api/autoloop/start', { headers: origin, body: { precheck: boundPrecheck(store),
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
    const again = await request(port, 'POST', '/api/autoloop/start', { headers: origin, body: { precheck: boundPrecheck(store), answers: {} } });
    assert.equal(again.status, 200);
    assert.deepEqual(store.get('paios/autoloop'), { on: true, until: '2026-12-02T07:00:00+08:00', by: 'workbench', mode: 'assigned' });

    // 夜班进行中不能重新开班
    runs.push({ runId: 'n-1', workflow: 'paios-night', title: '夜班 2026-12-01（到 2026-12-02 07:00）', status: 'running', endedAt: null });
    const busy = await request(port, 'POST', '/api/autoloop/start', { headers: origin, body: { precheck: boundPrecheck(store), answers: {} } });
    assert.equal(busy.status, 409);
    assert.equal(busy.json.error.code, 'NIGHT_ACTIVE');

    // 这一班期（北京时间 00:16 算 12-01 班）已开过夜班：定时检查不会再开，开班要拦住，开关不动
    store.set('paios/autoloop', { on: false, until: '2026-12-01T07:00:00+08:00', by: 'workbench' });
    runs[runs.length - 1] = { ...runs[runs.length - 1], status: 'completed', endedAt: '2026-12-01T16:10:00Z' };
    const done = await request(port, 'POST', '/api/autoloop/start', { headers: origin, body: { precheck: boundPrecheck(store), answers: {} } });
    assert.equal(done.status, 409);
    assert.equal(done.json.error.code, 'NIGHT_DONE');
    runs[runs.length - 1] = { ...runs[runs.length - 1], title: 'paios-night night/2026-12-01/' };
    assert.equal((await request(port, 'POST', '/api/autoloop/start', { headers: origin, body: { precheck: boundPrecheck(store), answers: {} } })).json.error.code, 'NIGHT_DONE');
    // 结束时间跨过中午 12 点：下一班期（12-02）没开过，定时检查会在那一班开，放行
    const cross = await request(port, 'POST', '/api/autoloop/start', { headers: origin, body: { precheck: boundPrecheck(store), until: '2026-12-02T13:00', answers: {} } });
    assert.equal(cross.status, 200);
    store.set('paios/autoloop', { on: false, until: '2026-12-01T07:00:00+08:00', by: 'workbench' });
    // 别的班期（测试用日期键）开过不算
    runs[runs.length - 1] = { ...runs[runs.length - 1], title: '夜班 2026-12-01-asg（到 2026-12-01 17:00）' };
    // 结束时间赶不上下一次定时检查（5 分钟一次）：拦住
    const soon = await request(port, 'POST', '/api/autoloop/start', { headers: origin, body: { precheck: boundPrecheck(store), until: '2026-12-02T00:20', answers: {} } });
    assert.equal(soon.status, 400);
    assert.equal(soon.json.error.code, 'UNTIL_TOO_SOON');
    assert.equal(store.get('paios/autoloop').on, false);
    const later = await request(port, 'POST', '/api/autoloop/start', { headers: origin, body: { precheck: boundPrecheck(store), until: '2026-12-02T00:23', answers: {} } });
    assert.equal(later.status, 200);
    assert.equal(store.get('paios/autoloop').on, true);
  });

  // 队列空：不开班
  const empty = new Map([['paios/autoloop', { on: false, until: '2026-12-01T07:00:00+08:00' }]]);
  await withServer({ runT3: makeStoreT3({ store: empty, runs: [] }) }, async ({ port }) => {
    const res = await request(port, 'POST', '/api/autoloop/start', { headers: { origin: `http://127.0.0.1:${port}` }, body: { answers: {} } });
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
    const res = await request(port, 'POST', '/api/autoloop/start', { headers: origin, body: { precheck: boundPrecheck(noonStore), until: '2026-12-02T12:00:30', answers: {} } });
    assert.equal(res.status, 409);
    assert.equal(res.json.error.code, 'NIGHT_DONE');
    assert.match(res.json.error.message, /2026-12-01 这一班已经开过.*2026-12-02 这一班到结束时间不足 6 分钟/);
    assert.equal(noonStore.get('paios/autoloop').on, false);
    // 截止 12:10：12-02 班留得出一个检查间隔，放行
    const ok = await request(port, 'POST', '/api/autoloop/start', { headers: origin, body: { precheck: boundPrecheck(noonStore), until: '2026-12-02T12:10', answers: {} } });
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
    const res = await request(port, 'POST', '/api/autoloop/start', { headers: { origin: `http://127.0.0.1:${port}` }, body: { precheck: boundPrecheck(slowStore), until: '2026-12-02T00:23', answers: { 'q-aaaa': [{ q: '改不改？', choice: 'recommend' }] } } });
    assert.equal(res.status, 400);
    assert.equal(res.json.error.code, 'UNTIL_TOO_SOON');
    assert.equal(slowStore.get('paios/autoloop').on, false);
    assert.deepEqual(autoloopWrites, []);
  });
});

test('页面：上一班留下的开关过期了按没开显示，不拦放任务，点开关直接进开班面板；夜班还在跑时照旧显示开、点了是关', async () => {
  const posts = [];
  const make = (over) => {
    const doc = makeFakeDoc();
    const fetchFn = async (url, opts = {}) => {
      if (url.startsWith('/api/overview')) return jsonRes(makeAssignOverview(over));
      if (opts.method === 'POST') { posts.push({ url, body: JSON.parse(opts.body || '{}') }); return jsonRes({ ok: true, autoloop: { ...over.autoloop, on: false, active: false }, nightActive: over.nightActive ?? null }); }
      return jsonRes({ ok: true });
    };
    return initWorkbenchApp({ doc, fetchFn, pollMs: 0, nowFn: () => new Date('2026-12-05T13:30:00.000Z') });
  };
  const expired = { on: true, active: false, mode: 'assigned', until: '2026-12-05T07:00:00+08:00', by: 'workbench' };
  const a = make({ autoloop: expired });
  await a.refreshAll();
  assert.equal(a.els.autoloopSwitch.getAttribute('aria-checked'), 'false');
  assert.equal(a.els.btnEnqueue.disabled, false);
  await a.els.autoloopSwitch.dispatch('click');
  assert.equal(a.els.assignModal.hidden, false);
  assert.equal(posts.length, 0);

  // 读不到运行列表（夜班状态不明）：存的开关开着就照旧显示开，点了是关，不进开班面板
  const unknown = make({ autoloop: expired, nightCurrent: { unknown: true } });
  await unknown.refreshAll();
  assert.equal(unknown.els.autoloopSwitch.getAttribute('aria-checked'), 'true');
  await unknown.els.autoloopSwitch.dispatch('click');
  assert.equal(posts.length, 1); // 走的是关开关分支（和开班面板分支互斥）
  assert.equal(posts[0].body.on, false);
  assert.equal('until' in posts[0].body, false); // 关开关不带结束时间
  posts.length = 0;
  // 状态不明时改结束时间：不自动保存（否则会绕过预检把过期的指派班续上）
  const unknown2 = make({ autoloop: expired, nightCurrent: { unknown: true } });
  await unknown2.refreshAll();
  unknown2.els.autoloopUntil.value = '2026-12-06T07:00';
  await unknown2.els.autoloopUntil.dispatch('change');
  // 过期、确定没夜班时改时间也不保存
  await a.refreshAll();
  a.els.autoloopUntil.value = '2026-12-06T07:00';
  await a.els.autoloopUntil.dispatch('change');
  assert.equal(posts.length, 0);

  const running = make({ autoloop: { ...expired, mode: undefined }, nightActive: { runId: 'n-1', title: '夜班 2026-12-04（到 2026-12-05 07:00）' } });
  await running.refreshAll();
  assert.equal(running.els.autoloopSwitch.getAttribute('aria-checked'), 'true');
  await running.els.autoloopSwitch.dispatch('click');
  assert.equal(posts.length, 1);
  assert.equal(posts[0].body.on, false);
});

test('开关接口：指派模式下从关着或已过期直接写开一律拒绝（要走开班预检）；还生效时改结束时间照常', async () => {
  const store = new Map();
  let listFails = false;
  const inner = makeStoreT3({ store, runs: [] });
  const t3 = async args => {
    if (listFails && args[1] === 'list') { const e = new Error('t3 workflow list 失败'); e.code = 'T3_EXEC_FAILED'; throw e; }
    return inner(args);
  };
  await withServer({ runT3: t3 }, async ({ port }) => {
    const origin = { origin: `http://127.0.0.1:${port}` };
    const post = body => request(port, 'POST', '/api/autoloop', { headers: origin, body });
    // 过期的开（页面上次读到还生效，写入时已过结束时间）
    const expired = { on: true, mode: 'assigned', until: '2026-12-01T07:00:00+08:00', by: 'workbench' };
    store.set('paios/autoloop', expired);
    const r1 = await post({ on: true, until: '2026-12-02T07:00' });
    assert.equal(r1.status, 409);
    assert.equal(r1.json.error.code, 'ASSIGNED_NEEDS_PRECHECK');
    assert.deepEqual(store.get('paios/autoloop'), expired);
    // 另一页已经关了
    store.set('paios/autoloop', { ...expired, on: false, until: '2026-12-02T07:00:00+08:00' });
    assert.equal((await post({ on: true, until: '2026-12-02T06:30' })).json.error.code, 'ASSIGNED_NEEDS_PRECHECK');
    assert.equal(store.get('paios/autoloop').on, false);
    // 还生效：改结束时间照常
    store.set('paios/autoloop', { ...expired, until: '2026-12-02T07:00:00+08:00' });
    const ok = await post({ on: true, until: '2026-12-02T06:30' });
    assert.equal(ok.status, 200);
    assert.equal(store.get('paios/autoloop').until, '2026-12-02T06:30:00+08:00');
    // 运行列表读不到时：照样先给开班提示，不写入
    store.set('paios/autoloop', expired);
    listFails = true;
    const r3 = await post({ on: true, until: '2026-12-02T07:00' });
    assert.equal(r3.status, 409);
    assert.equal(r3.json.error.code, 'ASSIGNED_NEEDS_PRECHECK');
    assert.deepEqual(store.get('paios/autoloop'), expired);
    // 运行列表读不到时关开关照样关得掉，结束时间不动
    store.set('paios/autoloop', { ...expired, until: '2026-12-02T07:00:00+08:00' });
    const off = await post({ on: false, until: '2026-12-03T07:00' });
    assert.equal(off.status, 200);
    assert.equal(store.get('paios/autoloop').on, false);
    assert.equal(store.get('paios/autoloop').until, '2026-12-02T07:00:00+08:00');
    listFails = false;
    store.set('paios/autoloop', { ...expired, until: '2026-12-02T07:00:00+08:00' });
    // 关开关不受影响；测试模式（没有 mode）从关打开照常
    assert.equal((await post({ on: false })).status, 200);
    store.set('paios/autoloop', { on: false, until: '2026-12-02T07:00:00+08:00' });
    assert.equal((await post({ on: true, until: '2026-12-02T07:00' })).status, 200);
  });
});

function makeAssignOverview(over = {}) {
  return {
    ok: true,
    serverTime: '2026-12-02T21:30:00+08:00',
    defaultUntil: '2026-12-03T07:00:00+08:00',
    projects: [{ id: 'personal-ai-os', name: 'Personal AI OS 个人 AI 底座', path: '/repo/paios', category: '活跃', writeAllowed: true }],
    autoloop: { on: false, until: '2026-12-02T07:00:00+08:00', by: 'workbench' },
    precheck: {},
    nightCurrent: null,
    nightActive: null,
    queue: [
      { id: 'q-aaaa', project: '/repo/paios', task: '任务甲\n第二行', implementer: 'claude', workflow: 'dev', order: 1, answers: '', addedAt: '2026-12-02T13:00:00Z' },
      { id: 'q-bbbb', project: '/repo/paios', task: '任务乙', implementer: 'claude', workflow: 'task', order: 2, answers: '', addedAt: '2026-12-02T13:01:00Z' },
    ],
    runs: [], waitingRuns: [], questions: [],
    reportData: { date: null, dates: [], reportStatus: 'missing', verifyStatus: 'missing' },
    errors: {},
    ...over,
  };
}

function jsonRes(payload, status = 200) {
  return { ok: status < 400, status, json: async () => payload };
}

test('页面：今晚队列显示顺序和工作流，第一件不能上移；派单区切换工作流时说明跟着变', async () => {
  const doc = makeFakeDoc();
  const moves = [];
  const fetchFn = async (url, opts = {}) => {
    if (url.startsWith('/api/overview')) return jsonRes(makeAssignOverview());
    if (url.endsWith('/move')) { moves.push([url, JSON.parse(opts.body)]); return jsonRes({ ok: true, items: makeAssignOverview().queue.reverse(), moved: true }); }
    throw new Error(`unexpected ${url}`);
  };
  const app = initWorkbenchApp({ doc, fetchFn, pollMs: 0, nowFn: () => new Date('2026-12-02T13:30:00.000Z') });
  await app.refreshAll();
  const html = app.els.queueContainer.innerHTML;
  assert.match(html, /queue-order num">1<[\s\S]*一次做完[\s\S]*queue-order num">2<[\s\S]*分步推进/);
  assert.match(html, /data-queue-id="q-aaaa" data-direction="up" aria-label="上移" title="上移" disabled>/);
  assert.doesNotMatch(html, /data-queue-id="q-bbbb" data-direction="up"[^>]*disabled/);
  assert.match(html, /data-queue-id="q-bbbb" data-direction="down"[^>]*disabled/);

  await app.els.queueContainer.dispatch('click', { target: { closest: sel => (sel === '.btn-move-queue' ? { dataset: { queueId: 'q-bbbb', direction: 'up' }, disabled: false } : null) } });
  assert.deepEqual(moves, [['/api/queue/q-bbbb/move', { direction: 'up' }]]);

  assert.match(app.els.workflowHint.textContent, /实现、审查、合并一口气走完/);
  app.els.workflowSelect.value = 'task';
  await app.els.workflowSelect.dispatch('change');
  assert.match(app.els.workflowHint.textContent, /先拆成几步，一步一个 PR/);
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
  await withServer({ runT3: makeStoreT3({ store, runs: [] }) }, async ({ port }) => {
    const res = await request(port, 'POST', '/api/autoloop/start', { headers: { origin: `http://127.0.0.1:${port}` }, body: { until: '2026-12-02T06:30' } });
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
    await withServer({ runT3: makeStoreT3({ store, runs }) }, async ({ port }) => {
      const res = await request(port, 'POST', '/api/autoloop/start', { headers: { origin: `http://127.0.0.1:${port}` }, body: { until: '2026-12-02T06:30', precheck: boundPrecheck(store), answers: {} } });
      assert.equal(res.status, 200, runs[0].status);
      assert.equal(store.get('paios/autoloop').on, true);
      assert.equal(store.get('paios/queue/q-aaaa').answers, '');
      assert.equal(answeredMark(store, 'q-aaaa'), undefined, '没答、没答完都不标已答');
      assert.equal(store.get('paios/precheck/q-aaaa').answeredAt, undefined);
    });
  }

  // 三、只答了一个（另一个「自己填」但内容是空的，不算答了）：开班，答了的那条附进任务，没答完所以不标「已答」，下次还能接着答
  store = fresh([['paios/precheck/q-aaaa', QS]]);
  await withServer({ runT3: makeStoreT3({ store, runs: [PC_RUN] }) }, async ({ port }) => {
    const origin = { origin: `http://127.0.0.1:${port}` };
    const res = await request(port, 'POST', '/api/autoloop/start', { headers: origin, body: { until: '2026-12-02T06:30', precheck: boundPrecheck(store),
      answers: { 'q-aaaa': [{ q: '改不改？', choice: 'recommend' }, { q: '用哪个库？', choice: 'custom', text: '   ' }] } } });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.answered, ['q-aaaa']);
    assert.equal(store.get('paios/queue/q-aaaa').answers, '问：改不改？\n答：按推荐：不改');
    assert.equal(answeredMark(store, 'q-aaaa'), undefined, '没答、没答完都不标已答');
    assert.equal(store.get('paios/precheck/q-aaaa').answeredAt, undefined);
    assert.equal(store.get('paios/autoloop').on, true);
    // 之后把另一个也答了：两条都在，标上「已答」
    store.set('paios/autoloop', { on: false, until: '2026-12-01T07:00:00+08:00', by: 'workbench' });
    const more = await request(port, 'POST', '/api/autoloop/start', { headers: origin, body: { until: '2026-12-02T06:30', precheck: boundPrecheck(store),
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
    const past = await request(port, 'POST', '/api/autoloop/start', { headers: origin, body: { precheck: boundPrecheck(store), until: '2026-12-01T06:30', answers } });
    assert.equal(past.status, 400);
    assert.equal(past.json.error.code, 'UNTIL_PAST');
    assert.ok(untouched());
    // 格式不对：同样
    const bad = await request(port, 'POST', '/api/autoloop/start', { headers: origin, body: { precheck: boundPrecheck(store), until: 'abc', answers } });
    assert.equal(bad.status, 400);
    assert.ok(untouched());

    // 答复没写进去：502，开关没开，也没标已答
    dropQueueWrites = true;
    const lost = await request(port, 'POST', '/api/autoloop/start', { headers: origin, body: { precheck: boundPrecheck(store), until: '2026-12-02T06:30', answers } });
    assert.equal(lost.status, 502);
    assert.equal(lost.json.error.code, 'START_UNVERIFIED');
    assert.ok(untouched());

    // 恢复后重试：这条没有被跳过，答复、已答标记和开关都写上
    dropQueueWrites = false;
    const retry = await request(port, 'POST', '/api/autoloop/start', { headers: origin, body: { precheck: boundPrecheck(store), until: '2026-12-02T06:30', answers } });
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
  await withServer({ runT3: makeStoreT3({ store, runs: [PC_RUN] }) }, async ({ port }) => {
    const origin = { origin: `http://127.0.0.1:${port}` };
    const first = await request(port, 'POST', '/api/autoloop/start', { headers: origin, body: { precheck: boundPrecheck(store), until: '2026-12-02T06:30', answers: { 'q-aaaa': [{ q: '改不改文案？', choice: 'custom', text: '只改标题' }] } } });
    assert.equal(first.status, 200);
    assert.equal(store.get('paios/queue/q-aaaa').answers, '问：改不改文案？\n答：只改标题');

    // 重新预检：T3 把本次的问题写回预检键（带一个新问题，旧问题也再问了一遍），答复标记随之没了
    store.set('paios/autoloop', { on: false, until: '2026-12-01T07:00:00+08:00', by: 'workbench' });
    store.set('paios/precheck/q-aaaa', { questions: [{ q: '用哪个库？', recommendation: '内置模块' }, { q: '改不改文案？', recommendation: '不改' }] });
    const second = await request(port, 'POST', '/api/autoloop/start', { headers: origin, body: { precheck: boundPrecheck(store), until: '2026-12-02T06:30', answers: { 'q-aaaa': [
      { q: '用哪个库？', choice: 'recommend' },
      { q: '改不改文案？', choice: 'custom', text: '全都不改' },
    ] } } });
    assert.equal(second.status, 200);
    assert.equal(store.get('paios/queue/q-aaaa').answers, '问：改不改文案？\n答：全都不改\n\n问：用哪个库？\n答：按推荐：内置模块');

    // 只多了新问题：旧答复原样保留
    store.set('paios/autoloop', { on: false, until: '2026-12-01T07:00:00+08:00', by: 'workbench' });
    store.set('paios/precheck/q-aaaa', { questions: [{ q: '拆几步？', recommendation: '三步' }] });
    const third = await request(port, 'POST', '/api/autoloop/start', { headers: origin, body: { precheck: boundPrecheck(store), until: '2026-12-02T06:30', answers: { 'q-aaaa': [{ q: '拆几步？', choice: 'recommend' }] } } });
    assert.equal(third.status, 200);
    assert.equal(store.get('paios/queue/q-aaaa').answers, '问：改不改文案？\n答：全都不改\n\n问：用哪个库？\n答：按推荐：内置模块\n\n问：拆几步？\n答：按推荐：三步');
  });
});

test('入队：升级前没有 order 的旧队列项先按当前顺序补上顺序号，新任务排在它们后面', async () => {
  const store = new Map([
    ['paios/queue/old-b', { id: 'old-b', project: PAIOS, task: '旧乙', implementer: 'claude', workflow: 'dev', addedAt: '2026-12-01T15:05:00Z' }],
    ['paios/queue/old-a', { id: 'old-a', project: PAIOS, task: '旧甲', implementer: 'claude', workflow: 'task', addedAt: '2026-12-01T15:00:00Z' }],
  ]);
  await withServer({ runT3: makeStoreT3({ store, runs: [PC_RUN] }) }, async ({ port }) => {
    const origin = { origin: `http://127.0.0.1:${port}` };
    const res = await request(port, 'POST', '/api/queue', { headers: origin, body: { project: PAIOS, task: '新丙' } });
    assert.equal(res.status, 201);
    assert.equal(store.get('paios/queue/old-a').order, 1);
    assert.equal(store.get('paios/queue/old-b').order, 2);
    assert.equal(res.json.item.order, 3);
    assert.equal(store.get('paios/queue/old-a').workflow, 'task');
    const q = await request(port, 'GET', '/api/queue');
    assert.deepEqual(q.json.items.map(x => x.task), ['旧甲', '旧乙', '新丙']);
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
  await withServer({ runT3: makeStoreT3({ store, runs }) }, async ({ port }) => {
    const origin = { origin: `http://127.0.0.1:${port}` };
    const untouched = () => store.get('paios/autoloop').on === false && store.get('paios/queue/q-aaaa').answers === '' && store.get('paios/precheck/q-aaaa').answeredAt === undefined;
    const go = body => request(port, 'POST', '/api/autoloop/start', { headers: origin, body: { until: '2026-12-02T06:30', answers, ...body } });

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
  await withServer({ runT3: makeStoreT3({ store, runs: [{ ...PC_RUN }], calls }) }, async ({ port }) => {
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

test('指派班开着时不让放进今晚队列；测试模式（没有 mode）照旧；页面按钮灰掉并写明原因', async () => {
  const q1 = { id: 'q-aaaa', project: PAIOS, task: '任务甲', implementer: 'claude', workflow: 'dev', order: 1, answers: '', addedAt: '2026-12-01T15:00:00Z' };
  const store = new Map([['paios/queue/q-aaaa', q1], ['paios/autoloop', { on: true, mode: 'assigned', until: '2026-12-02T07:00:00+08:00', by: 'workbench' }]]);
  const nightRuns = [];
  await withServer({ runT3: makeStoreT3({ store, runs: nightRuns }) }, async ({ port }) => {
    const origin = { origin: `http://127.0.0.1:${port}` };
    const body = { id: 'q-after-open', project: PAIOS, task: '开班后才加的任务' };
    const res = await request(port, 'POST', '/api/queue', { headers: origin, body });
    assert.equal(res.status, 409);
    assert.equal(res.json.error.code, 'ASSIGNED_OPEN');
    assert.match(res.json.error.message, /指派班还没结束，明天白天再加，或用「现在做」/);
    assert.equal([...store.keys()].filter(k => k.startsWith('paios/queue/')).length, 1);
    // Codex 复现顺序：夜班还在做当前任务（paios/night/current 在），按提示关了开关再入队，仍然拒绝
    store.set('paios/autoloop', { on: false, mode: 'assigned', until: '2026-12-02T07:00:00+08:00' });
    store.set('paios/night/current', { runId: 'n-1', startedAt: '2026-12-01T15:30:00Z' });
    nightRuns.push({ runId: 'n-1', workflow: 'paios-night', status: 'running', title: '夜班 2026-12-01（到 2026-12-02 07:00）', startedAt: '2026-12-01T15:30:00Z' });
    const afterOff = await request(port, 'POST', '/api/queue', { headers: origin, body });
    assert.equal(afterOff.status, 409);
    assert.equal(afterOff.json.error.code, 'ASSIGNED_OPEN');
    // Codex 第四轮复现：「全部停止」取消了夜班、关了开关，但 paios/night/current 残留（取消跳过末尾清理）；运行已结束就能加
    nightRuns[0] = { ...nightRuns[0], status: 'cancelled', endedAt: '2026-12-01T16:00:00Z' };
    assert.equal((await request(port, 'POST', '/api/queue', { headers: origin, body: { id: 'q-after-cancel', project: PAIOS, task: '停止后次日加的' } })).status, 201);
    nightRuns[0] = { ...nightRuns[0], status: 'running', endedAt: undefined };
    // 测试模式（没有 mode）夜班在做时照旧能加
    store.set('paios/autoloop', { on: false, until: '2026-12-02T07:00:00+08:00' });
    assert.equal((await request(port, 'POST', '/api/queue', { headers: origin, body: { id: 'q-test-night', project: PAIOS, task: '测试模式夜里加的' } })).status, 201);
    // 指派班收工（运行结束、night/current 没了）、开关关着：能加
    store.delete('paios/night/current');
    nightRuns[0] = { ...nightRuns[0], status: 'completed', endedAt: '2026-12-01T23:00:00Z' };
    store.set('paios/autoloop', { on: false, mode: 'assigned', until: '2026-12-02T07:00:00+08:00' });
    assert.equal((await request(port, 'POST', '/api/queue', { headers: origin, body })).status, 201);
    // 测试模式开着（没有 mode）：照旧能加
    store.set('paios/autoloop', { on: true, until: '2026-12-02T07:00:00+08:00' });
    assert.equal((await request(port, 'POST', '/api/queue', { headers: origin, body: { id: 'q-test-mode', project: PAIOS, task: '测试模式加的' } })).status, 201);
    // 上一班留下的 on:true 已过结束时间（定时检查不会再开班）：按关算，第二天能加；总览也显示没开
    store.set('paios/autoloop', { on: true, mode: 'assigned', until: '2026-12-01T07:00:00+08:00', by: 'workbench' });
    assert.equal((await request(port, 'POST', '/api/queue', { headers: origin, body: { id: 'q-next-day', project: PAIOS, task: '第二天加的' } })).status, 201);
    const ov = await request(port, 'GET', '/api/overview');
    assert.equal(ov.json.autoloop.on, true); // 存的原值照给（关开关、全部停止按它回读）
    assert.equal(ov.json.autoloop.active, false);
    assert.equal(ov.json.autoloop.mode, 'assigned');
  });

  const doc = makeFakeDoc();
  let loop = { on: true, until: '2026-12-03T07:00:00+08:00', by: 'workbench', mode: 'assigned' };
  let nightCurrent = null;
  const fetchFn = async url => {
    if (url.startsWith('/api/overview')) return jsonRes({ ...makeAssignOverview({ autoloop: loop }), nightCurrent });
    throw new Error(`unexpected ${url}`);
  };
  const app = initWorkbenchApp({ doc, fetchFn, pollMs: 0, nowFn: () => new Date('2026-12-02T13:30:00.000Z') });
  await app.refreshAll();
  assert.equal(app.els.btnEnqueue.disabled, true);
  assert.match(app.els.btnEnqueue.title, /指派班还没结束，明天白天再加/);
  assert.match(app.els.dispatchFeedback.textContent, /指派班还没结束/);
  // 开关关了但夜班还没收工：仍然灰着
  loop = { ...loop, on: false };
  nightCurrent = { runId: 'n-1', startedAt: '2026-12-02T13:00:00Z' };
  await app.refreshAll();
  assert.equal(app.els.btnEnqueue.disabled, true);
  nightCurrent = null;
  await app.refreshAll();
  assert.equal(app.els.btnEnqueue.disabled, false);
  assert.equal(app.els.dispatchFeedback.hidden, true);
});

test('页面顶栏开关：指派模式下夜班还在做时重新打开也走预检开班面板，不直接写开关；测试模式照旧直接打开', async () => {
  const run = async (mode) => {
    const doc = makeFakeDoc();
    const calls = [];
    const fetchFn = async (url, opts = {}) => {
      calls.push(`${opts.method || 'GET'} ${url}`);
      if (url.startsWith('/api/overview')) {
        return jsonRes({ ...(await (await jsonRes(makeAssignOverview({ autoloop: { on: false, until: '2026-12-03T07:00:00+08:00', by: 'workbench', ...(mode ? { mode } : {}) } }))).json()), nightActive: { runId: 'n-1', until: '2026-12-03T07:00:00+08:00' }, nightCurrent: { runId: 'n-1', startedAt: '2026-12-02T13:00:00Z' } });
      }
      if (url === '/api/autoloop' && opts.method === 'POST') return jsonRes({ ok: true, autoloop: { on: true, until: '2026-12-03T07:00:00+08:00', by: 'workbench' }, nightActive: { runId: 'n-1' } });
      throw new Error(`unexpected ${url}`);
    };
    const app = initWorkbenchApp({ doc, fetchFn, pollMs: 0, nowFn: () => new Date('2026-12-02T13:30:00.000Z') });
    await app.refreshAll();
    await app.els.autoloopSwitch.dispatch('click');
    await new Promise(r => setTimeout(r, 0));
    return { app, calls };
  };
  const assigned = await run('assigned');
  assert.equal(assigned.app.els.assignModal.hidden, false);
  assert.equal(assigned.calls.filter(c => c !== 'GET /api/overview').length, 0);
  assert.equal(assigned.calls.includes('POST /api/autoloop'), false);
  const legacy = await run(null);
  assert.equal(legacy.calls.includes('POST /api/autoloop'), true);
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

  // 页面：失败时保留原任务和重试编号
  const doc = makeFakeDoc();
  const ids = [];
  const fetchFn = async (url, opts = {}) => {
    if (url.startsWith('/api/overview')) return jsonRes(makeAssignOverview());
    if (url === '/api/dispatch') { ids.push(JSON.parse(opts.body).id); return { ok: false, status: 502, json: async () => ({ ok: false, error: { message: '启动后没有拿到运行编号' } }) }; }
    throw new Error(`unexpected ${url}`);
  };
  const app = initWorkbenchApp({ doc, fetchFn, pollMs: 0, nowFn: () => new Date('2026-12-02T13:30:00.000Z') });
  await app.refreshAll();
  app.els.taskInput.value = '小活';
  app.els.projectSelect.value = '/repo/paios';
  await app.handleDispatch('now');
  await app.handleDispatch('now');
  assert.equal(app.els.taskInput.value, '小活');
  assert.match(app.els.dispatchFeedback.textContent, /没有拿到运行编号/);
  assert.equal(ids.length, 2);
  assert.equal(ids[0], ids[1]);
});

test('开班：用户自填的多行答复（带空行和「问：」示例）重新预检后不被截断，答复字符串仍是夜班能读的格式', async () => {
  const q1 = { id: 'q-aaaa', project: PAIOS, task: '任务甲', implementer: 'claude', workflow: 'dev', order: 1, answers: '', addedAt: '2026-12-01T15:00:00Z' };
  const store = new Map([
    ['paios/autoloop', { on: false, until: '2026-12-01T07:00:00+08:00', by: 'workbench' }],
    ['paios/queue/q-aaaa', q1],
    ['paios/precheck/q-aaaa', { questions: [{ q: '格式怎么写？', recommendation: '照旧' }] }],
  ]);
  await withServer({ runT3: makeStoreT3({ store, runs: [{ ...PC_RUN }] }) }, async ({ port }) => {
    const origin = { origin: `http://127.0.0.1:${port}` };
    const tricky = '照下面写：\n\n问：示例问题\n答：示例答案\n\n结束';
    const first = await request(port, 'POST', '/api/autoloop/start', { headers: origin, body: { precheck: boundPrecheck(store), until: '2026-12-02T06:30', answers: { 'q-aaaa': [{ q: '格式怎么写？', choice: 'custom', text: tricky }] } } });
    assert.equal(first.status, 200);
    assert.equal(store.get('paios/queue/q-aaaa').answers, `问：格式怎么写？\n答：${tricky}`);
    // 重新预检，回答另一个同名无关的新问题
    store.set('paios/autoloop', { on: false, until: '2026-12-01T07:00:00+08:00', by: 'workbench' });
    store.set('paios/precheck/q-aaaa', { questions: [{ q: '示例问题', recommendation: '推荐' }] });
    const second = await request(port, 'POST', '/api/autoloop/start', { headers: origin, body: { precheck: boundPrecheck(store), until: '2026-12-02T06:30', answers: { 'q-aaaa': [{ q: '示例问题', choice: 'recommend' }] } } });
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
    const res = await request(port, 'POST', '/api/queue', { headers: { origin: `http://127.0.0.1:${port}` }, body: { project: PAIOS, task: '新丙' } });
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
    const res = await request(port, 'POST', '/api/queue', { headers: { origin: `http://127.0.0.1:${port}` }, body: { project: PAIOS, task: '新丙' } });
    assert.equal(res.status, 201);
    const del = await delP;
    assert.equal(del.status, 200);
    assert.ok(log.indexOf('delete paios/queue/old-b') > log.lastIndexOf(`set paios/queue/${res.json.item.id}`));
    assert.equal(store2.has('paios/queue/old-b'), false);
  });
});

test('页面：打开开关就能开班；预检可选——答了的随开班交上去，没答的不挡，不点预检也能开', async () => {
  const mk = () => {
    const doc = makeFakeDoc();
    const posts = [];
    const state = { polls: 0 };
    const fetchFn = async (url, opts = {}) => {
      const method = opts.method || 'GET';
      if (url.startsWith('/api/overview')) return jsonRes(makeAssignOverview());
      if (url === '/api/precheck' && method === 'POST') return jsonRes({ ok: true, available: true, runId: 'pc-1', ids: ['q-aaaa', 'q-bbbb'] });
      if (url.startsWith('/api/precheck?runId=pc-1')) {
        state.polls += 1;
        if (state.polls === 1) return jsonRes({ ok: true, run: { runId: 'pc-1', status: 'running', isActive: true }, results: {} });
        return jsonRes({ ok: true, run: { runId: 'pc-1', status: 'completed', isActive: false }, results: {
          'q-aaaa': { questions: [{ q: '要不要顺手改文案？', recommendation: '不改' }, { q: '用哪个库？', recommendation: '用内置模块' }], answeredAt: null },
          'q-bbbb': { questions: [], answeredAt: null },
        }, versions: { 'q-aaaa': 'v-a', 'q-bbbb': 'v-b' } });
      }
      if (url === '/api/autoloop/start') {
        posts.push(JSON.parse(opts.body));
        return jsonRes({ ok: true, autoloop: { on: true, mode: 'assigned', until: '2026-12-03T06:30:00+08:00', by: 'workbench' }, verified: true });
      }
      throw new Error(`unexpected ${method} ${url}`);
    };
    return { posts, state, app: initWorkbenchApp({ doc, fetchFn, pollMs: 0, precheckPollMs: 0, nowFn: () => new Date('2026-12-02T13:30:00.000Z') }) };
  };

  // 一、不点预检：打开面板就能开班，交上去的答复是空的
  let t = mk();
  await t.app.refreshAll();
  await t.app.els.autoloopSwitch.dispatch('click');
  assert.equal(t.app.els.assignModal.hidden, false);
  assert.equal(t.app.els.assignUntil.value, '2026-12-03T07:00');
  assert.match(t.app.els.assignQueue.innerHTML, /任务甲[\s\S]*一次做完[\s\S]*任务乙[\s\S]*分步推进/);
  assert.doesNotMatch(t.app.els.assignQueue.innerHTML, /第二行/);
  assert.equal(t.app.els.btnAssignStart.disabled, false, '没预检也能开班');
  assert.match(t.app.els.assignPrecheckStatus.textContent, /可选[\s\S]*不点也能开班/);
  t.app.els.assignUntil.value = '2026-12-03T06:30';
  await t.app.confirmStartAssigned();
  assert.deepEqual(t.posts, [{ answers: {}, precheck: { runId: null, versions: {} }, until: '2026-12-03T06:30' }]);
  assert.equal(t.state.polls, 0, '开班流程里不会自己去跑预检');
  assert.equal(t.app.els.assignModal.hidden, true);
  assert.match(t.app.els.globalBannerText.textContent, /已开班：今晚按队列顺序做 2 件指派任务，做到北京时间 12-03 06:30/);

  // 二、想先定几件事：点预检，答一部分就开班——只交答了的那几条
  t = mk();
  await t.app.refreshAll();
  await t.app.els.autoloopSwitch.dispatch('click');
  await t.app.startPrecheck();
  assert.equal(t.state.polls, 2);
  assert.equal(t.app.els.assignPrecheckStatus.textContent, '预检完成');
  assert.match(t.app.els.assignQuestions.innerHTML, /共 2 个预计要你定的事，还剩 2 个没答[\s\S]*没答的不挡开班/);
  assert.match(t.app.els.assignQuestions.innerHTML, /class="assign-q-summary"/);
  assert.match(t.app.els.assignQuestions.innerHTML, /推荐：不改/);
  assert.match(t.app.els.assignQuestions.innerHTML, /没有要你定的事。/);
  assert.equal(t.app.els.btnAssignStart.disabled, false, '问题没答也能开班');

  const clickReply = (key, choice) => t.app.els.assignQuestions.dispatch('click', { target: { closest: sel => (sel === '.btn-q-reply' ? { dataset: { key, choice } } : null) } });
  await clickReply('q-aaaa#0', 'recommend');
  await clickReply('q-aaaa#1', 'custom');
  assert.match(t.app.els.assignQuestions.innerHTML, /q-custom-input" data-key="q-aaaa#1"/);
  // 选了「自己填」但还没写：不算答了，也不挡开班
  assert.match(t.app.els.assignQuestions.innerHTML, /还剩 1 个没答/);
  assert.equal(t.app.els.btnAssignStart.disabled, false);
  t.app.els.assignUntil.value = '2026-12-03T06:30';
  await t.app.confirmStartAssigned();
  assert.deepEqual(t.posts, [{
    answers: { 'q-aaaa': [{ q: '要不要顺手改文案？', choice: 'recommend', text: '' }] },
    // 带上页面展示的预检版本，服务端核对答复对应的是不是这一版的问题
    precheck: { runId: 'pc-1', versions: { 'q-aaaa': 'v-a', 'q-bbbb': 'v-b' } },
    until: '2026-12-03T06:30',
  }]);

  // 三、都答了：两条都交
  t = mk();
  await t.app.refreshAll();
  await t.app.els.autoloopSwitch.dispatch('click');
  await t.app.startPrecheck();
  const click2 = (key, choice) => t.app.els.assignQuestions.dispatch('click', { target: { closest: sel => (sel === '.btn-q-reply' ? { dataset: { key, choice } } : null) } });
  await click2('q-aaaa#0', 'recommend');
  await click2('q-aaaa#1', 'custom');
  await t.app.els.assignQuestions.dispatch('input', { target: { dataset: { key: 'q-aaaa#1' }, classList: { contains: c => c === 'q-custom-input' }, value: '用 node:test' } });
  await t.app.confirmStartAssigned();
  assert.deepEqual(t.posts[0].answers, { 'q-aaaa': [{ q: '要不要顺手改文案？', choice: 'recommend', text: '' }, { q: '用哪个库？', choice: 'custom', text: '用 node:test' }] });
});

test('页面：预检还没上线、有任务没有以前的结果，也能开班；开关已开时点击直接关掉', async () => {
  const doc = makeFakeDoc();
  const calls = [];
  let on = false;
  const existing = { 'q-aaaa': { questions: [], answeredAt: null }, 'q-bbbb': null };
  const fetchFn = async (url, opts = {}) => {
    const method = opts.method || 'GET';
    calls.push(`${method} ${url}`);
    if (url.startsWith('/api/overview')) return jsonRes(makeAssignOverview({ autoloop: { on, until: '2026-12-03T07:00:00+08:00', by: 'workbench', mode: on ? 'assigned' : undefined } }));
    if (url === '/api/precheck' && method === 'POST') return jsonRes({ ok: true, available: false, message: '预检还没上线', results: existing });
    if (url === '/api/autoloop/start') { on = true; return jsonRes({ ok: true, autoloop: { on: true, mode: 'assigned', until: '2026-12-03T07:00:00+08:00', by: 'workbench' } }); }
    if (url === '/api/autoloop' && method === 'POST') { on = false; return jsonRes({ ok: true, autoloop: { on: false, mode: 'assigned', until: '2026-12-03T07:00:00+08:00' }, nightActive: null }); }
    throw new Error(`unexpected ${method} ${url}`);
  };
  const app = initWorkbenchApp({ doc, fetchFn, pollMs: 0, precheckPollMs: 0, nowFn: () => new Date('2026-12-02T13:30:00.000Z') });
  await app.refreshAll();
  await app.els.autoloopSwitch.dispatch('click');

  await app.startPrecheck();
  assert.match(app.els.assignPrecheckStatus.textContent, /预检还没上线[\s\S]*不影响开班/);
  assert.match(app.els.assignQuestions.innerHTML, /有 1 件任务没有预检结果，不影响开班/);
  assert.doesNotMatch(app.els.assignQuestions.innerHTML, /不能开班/);
  assert.equal(app.els.btnAssignStart.disabled, false);
  await app.confirmStartAssigned();
  assert.ok(calls.includes('POST /api/autoloop/start'));
  assert.match(app.els.autoloopStateText.textContent, /做指派任务/);

  await app.els.autoloopSwitch.dispatch('click');
  await new Promise(r => setTimeout(r, 0));
  assert.ok(calls.includes('POST /api/autoloop'));
});

test('页面：预检启动失败、运行失败、或跑完却缺某件任务的结果，都不挡开班，并写明不影响', async () => {
  const mk = (precheckHandler) => {
    const doc = makeFakeDoc();
    const calls = [];
    const fetchFn = async (url, opts = {}) => {
      const method = opts.method || 'GET';
      calls.push(`${method} ${url}`);
      if (url.startsWith('/api/overview')) return jsonRes(makeAssignOverview());
      const r = precheckHandler(url, method);
      if (r) return r;
      if (url === '/api/autoloop/start') return jsonRes({ ok: true, autoloop: { on: true, mode: 'assigned', until: '2026-12-03T07:00:00+08:00', by: 'workbench' } });
      throw new Error(`unexpected ${method} ${url}`);
    };
    return { calls, app: initWorkbenchApp({ doc, fetchFn, pollMs: 0, precheckPollMs: 0, nowFn: () => new Date('2026-12-02T13:30:00.000Z') }) };
  };
  const fail504 = { ok: false, status: 504, json: async () => ({ ok: false, error: { message: '调用 t3 超时（15000ms）' } }) };
  const started = { ok: true, available: true, runId: 'pc-1', ids: ['q-aaaa', 'q-bbbb'] };
  const cases = [
    // 1. 启动预检就超时
    [(url, method) => (url === '/api/precheck' && method === 'POST' ? fail504 : null), /预检没跑完（调用 t3 超时[\s\S]*不影响开班/],
    // 2. 预检运行失败（没有结果）
    [(url, method) => {
      if (url === '/api/precheck' && method === 'POST') return jsonRes(started);
      if (url.startsWith('/api/precheck?runId=pc-1')) return jsonRes({ ok: true, run: { runId: 'pc-1', status: 'failed', isActive: false, detail: '预检出错' }, results: { 'q-aaaa': null, 'q-bbbb': null } });
      return null;
    }, /预检没跑完（预检出错）[\s\S]*不影响开班/],
    // 3. 预检显示跑完，但只有一件有结果
    [(url, method) => {
      if (url === '/api/precheck' && method === 'POST') return jsonRes(started);
      if (url.startsWith('/api/precheck?runId=pc-1')) return jsonRes({ ok: true, run: { runId: 'pc-1', status: 'completed', isActive: false }, results: { 'q-aaaa': { questions: [], answeredAt: null }, 'q-bbbb': null } });
      return null;
    }, /预检完成/],
  ];
  for (const [handler, status] of cases) {
    const t = mk(handler);
    await t.app.refreshAll();
    await t.app.els.autoloopSwitch.dispatch('click');
    await t.app.startPrecheck();
    assert.match(t.app.els.assignPrecheckStatus.textContent, status);
    assert.match(t.app.els.assignQuestions.innerHTML, /不影响开班|可以直接开班/);
    assert.doesNotMatch(t.app.els.assignQuestions.innerHTML, /不能开班/);
    assert.equal(t.app.els.btnAssignStart.disabled, false);
    await t.app.confirmStartAssigned();
    assert.equal(t.calls.includes('POST /api/autoloop/start'), true);
  }
});

test('页面：「等你」里的工作流提问能直接答，「换个做法」要先写一句；轮询不冲掉正在写的说明', async () => {
  const doc = makeFakeDoc();
  const answers = [];
  let answered = false;
  const question = { runId: 'run-day-1', wait: 'ask-impl-0', workflow: 'paios-dev', kind: 'decide', title: '登录页要不要加记住我？', choices: [{ label: '按推荐', value: '按推荐' }, { label: '换个做法', value: '换个做法' }], data: { recommendation: '先不加', prUrl: 'https://github.com/Natsukashii1997/personal-ai-os/pull/21' }, askedAt: '2026-12-02T03:00:00Z' };
  const fetchFn = async (url, opts = {}) => {
    if (url.startsWith('/api/overview')) return jsonRes(makeAssignOverview({ questions: answered ? [] : [question] }));
    if (url === '/api/questions/answer') { answers.push(JSON.parse(opts.body)); answered = true; return jsonRes({ ok: true, verified: true }); }
    throw new Error(`unexpected ${url}`);
  };
  const app = initWorkbenchApp({ doc, fetchFn, pollMs: 0, nowFn: () => new Date('2026-12-02T03:30:00.000Z') });
  await app.refreshAll();
  const html = app.els.waitingPanel.innerHTML;
  assert.match(html, /推荐：先不加/);
  assert.match(html, /data-choice="按推荐">按推荐</);
  assert.match(html, /data-choice="换个做法">换个做法</);
  assert.match(html, /pull\/21/);

  // 「换个做法」没写说明：不发
  await app.answerQuestion('run-day-1', 'ask-impl-0', '换个做法');
  assert.equal(answers.length, 0);
  assert.match(app.els.globalBannerText.textContent, /写一句具体怎么做/);

  // 写了说明，轮询时内容没变不重画
  await app.els.waitingPanel.dispatch('input', { target: { classList: { contains: c => c === 'answer-reason' }, dataset: { runId: 'run-day-1', wait: 'ask-impl-0' }, value: '加，默认不勾' } });
  app.els.waitingPanel.innerHTML = '<!-- 正在编辑 -->';
  await app.refreshAll({ silent: true });
  assert.equal(app.els.waitingPanel.innerHTML, '<!-- 正在编辑 -->');

  await app.els.waitingPanel.dispatch('click', { target: { closest: sel => (sel === '.btn-answer-question' ? { dataset: { runId: 'run-day-1', wait: 'ask-impl-0', choice: '换个做法' } } : null) } });
  await new Promise(r => setTimeout(r, 0));
  assert.deepEqual(answers, [{ runId: 'run-day-1', wait: 'ask-impl-0', choice: '换个做法', reason: '加，默认不勾' }]);
  assert.match(app.els.waitingPanel.innerHTML, /目前没有需要你亲自拍板的事/);
});

test('早报：指派模式按任务写步骤、PR、代定的事、卡点、下一步建议；测试模式的旧报告照旧', () => {
  const projectNameFor = p => (p === '/repo/paios' ? 'Personal AI OS' : p);
  const report = {
    date: '2026-12-03', mode: 'assigned', early: true,
    items: [
      { id: 'q-aaaa', title: '工作台加设置页', kind: 'task', project: '/repo/paios', status: 'waiting-owner', prUrl: 'https://github.com/Natsukashii1997/personal-ai-os/pull/30', reason: '等常浩答复第 3 步',
        steps: [
          { n: 1, title: '拆出设置接口', status: 'done', prUrl: 'https://github.com/Natsukashii1997/personal-ai-os/pull/30', merged: '已合并', reason: '' },
          { n: 2, title: '页面骨架', status: 'done', prUrl: 'https://github.com/Natsukashii1997/personal-ai-os/pull/31', merged: '已合并', reason: '' },
          { n: 3, title: '改配色', status: 'waiting', prUrl: '', reason: '要定新的视觉方向' },
          { n: 4, title: '旧方案', status: 'replaced', prUrl: '', reason: '' },
        ],
        decisions: ['接口用 JSON 文件存（推荐：零依赖）'], blockers: ['第 3 步要你定配色'] },
      { id: 'q-bbbb', title: '修错别字', kind: 'dev', project: '/repo/paios', status: 'merged', prUrl: 'https://github.com/Natsukashii1997/personal-ai-os/pull/32', reason: '' },
    ],
    decisions: [], counts: { merged: 1, parked: 0, waitingOwner: 1, skipped: 0 },
  };
  const html = buildMorningReportHtml(report, projectNameFor);
  assert.equal(html, buildAssignedReportHtml(report, projectNameFor));
  // 提前收工但有一件在等常浩：不能写「提前做完」（L-07）；每件都做完才写
  assert.match(html, /提前收工：队列里没有能接着做的了，不是都做完了/);
  assert.doesNotMatch(html, /提前做完/);
  assert.match(buildAssignedReportHtml({ ...report, items: [report.items[1]] }, projectNameFor), /提前做完：队列里的任务都做完了/);
  assert.doesNotMatch(buildAssignedReportHtml({ ...report, early: false }, projectNameFor), /提前/);
  // 夜班第 5 版起报告自带 headline，照着显示（转义）
  assert.match(buildAssignedReportHtml({ ...report, headline: '⚠ 这一晚没有产出：一个 PR 都没合并。<b>' }, projectNameFor), /<p class="report-note">⚠ 这一晚没有产出：一个 PR 都没合并。&lt;b&gt;<\/p>/);
  assert.match(html, /工作台加设置页[\s\S]*等你[\s\S]*分步推进/);
  assert.match(html, /拆成 3 步，做完 2 步/);
  assert.match(html, /1\. 拆出设置接口[\s\S]*已合并[\s\S]*#30[\s\S]*2\. 页面骨架[\s\S]*#31[\s\S]*3\. 改配色[\s\S]*等你/);
  assert.doesNotMatch(html, /旧方案/);
  assert.match(html, /修错别字[\s\S]*做完[\s\S]*一次做完 · <a[^>]*>#32/);
  assert.match(html, /代你定了哪些（1）[\s\S]*工作台加设置页：接口用 JSON 文件存/);
  assert.match(html, /卡在哪[\s\S]*第 3 步要你定配色[\s\S]*等常浩答复第 3 步/);
  assert.match(html, /下一步建议[\s\S]*先在上面「等你」里处理要你定的事/);

  // 测试模式（没有 mode）照旧：合了哪些 / 放一边和原因
  const legacy = buildMorningReportHtml({ date: '2026-12-02', items: [{ id: 'a1', project: '/repo/paios', status: 'merged', prUrl: 'https://github.com/x/y/pull/1', implementer: 'claude', reviewer: 'codex' }], decisions: [] }, projectNameFor);
  assert.match(legacy, /合了哪些/);
  assert.doesNotMatch(legacy, /每件任务/);
});

test('当前步骤用中文：分步推进和指派模式的步骤名', () => {
  assert.equal(translateStepName('plan-0'), '拆解任务');
  assert.equal(translateStepName('plan-2-1'), '重新拆解任务');
  assert.equal(translateStepName('prog-1-0'), '看整体进度');
  assert.equal(translateStepName('pr-3'), '查这一步的 PR');
  assert.equal(translateStepName('pend-impl'), '记下挂起等你确认的事');
  assert.equal(translateStepName('pend-r1'), '记下挂起等你确认的事');
  assert.equal(translateStepName('pend-f0'), '记下挂起等你确认的事');
  assert.equal(translateStepName('pend-q-20261208-000934-8b2a5c'), '记下挂起等你确认的事');
  assert.equal(translateStepName('harddiff-1'), '核对审查意见和改动对不对得上');
  assert.equal(translateStepName('review-0-ev-0'), '补核审查意见对不对得上改动');
  assert.equal(agentForStep('review-0-ev-0', [{ name: 'review-0-ev-avail-0', status: 'completed', result: { avail: ['codex'], who: 'codex' } }]), 'codex');
  assert.equal(translateStepName('fixgate-2'), '看要不要再加一轮返修');
  assert.equal(translateStepName('started-at'), '记下开工时间');
  assert.equal(translateStepName('step-3'), '做第 3 步');
  assert.equal(translateStepName('tgate-2'), '看能否开始下一步');
  assert.equal(translateStepName('ask-impl-0'), '等你回答');
  assert.equal(translateStepName('apick-0'), '取下一件指派任务');
  assert.equal(translateStepName('plan'), '取活');
  // 分步推进的拆解按可用名单换家：谁在做照 -avail- 记下的名单
  const run = { runId: 't-1', workflow: 'paios-task', tags: ['paios-task', 'claude'], status: 'running' };
  const steps = [{ name: 'plan-avail-0', status: 'completed', result: { avail: ['antigravity', 'claude'] } }, { name: 'plan-0', status: 'running' }];
  assert.equal(inferCurrentActor(run, steps), 'antigravity');
});

test('总览读不到运行列表时，夜班状态按「不明」返回，指派模式页面继续拦住入队', async () => {
  const store = new Map([['paios/autoloop', { on: false, mode: 'assigned', until: '2026-12-02T07:00:00+08:00' }]]);
  await withServer({
    runT3: async args => {
      if (args[1] === 'store' && args[2] === 'list') return { stdout: JSON.stringify([...store.entries()].map(([key, value]) => ({ key, value }))), stderr: '' };
      if (args[1] === 'list') return { stdout: '{"error":"unexpected"}', stderr: '' };
      return { stdout: '[]', stderr: '' };
    },
  }, async ({ port }) => {
    const res = await request(port, 'GET', '/api/overview');
    assert.equal(res.status, 200);
    assert.ok(res.json.errors.runs);
    assert.equal(res.json.nightCurrent?.unknown, true);
  });
});

// ───── 等你确认：挂起的 B 类改动（没执行、不开 PR，只有文字）单独列出来（常浩 12-08 定：只挂起那一处，不挡整步）─────

test('早报：挂起等常浩确认的改动单独列一节——没执行的文字项逐条编号，写建议怎么改、为什么、推荐、回哪句话；下一步建议引用它', () => {
  const projectNameFor = p => p;
  const report = { date: '2026-12-08', mode: 'assigned', early: true, items: [
    { id: 'q-aaaa', title: '精修设置页', kind: 'task', project: '/repo/paios', status: 'merged', prUrl: 'https://github.com/Natsukashii1997/personal-ai-os/pull/50', reason: '',
      steps: [{ n: 1, title: '精修', status: 'done', prUrl: 'https://github.com/Natsukashii1997/personal-ai-os/pull/50', reason: '' }], decisions: [], blockers: [],
      pending: [{ step: 1, what: 'index.html 的左侧栏改成顶栏 <b>', why: '横向空间不够', recommend: '先不改' }, { step: 1, what: '删旧截图目录', recommend: '先不删' }] },
    { id: 'q-bbbb', title: '修文案', kind: 'dev', project: '/repo/paios', status: 'merged', prUrl: 'https://github.com/Natsukashii1997/personal-ai-os/pull/51', reason: '', pending: [{ what: '首页标语换一句', recommend: '换' }] },
  ], decisions: [], counts: { merged: 2, parked: 0, waitingOwner: 0, skipped: 0 } };
  const html = buildAssignedReportHtml(report, projectNameFor);
  assert.match(html, /等你确认（3）[\s\S]*第 1 项[\s\S]*精修设置页 第 1 步：index\.html 的左侧栏改成顶栏 &lt;b&gt;[\s\S]*为什么：横向空间不够[\s\S]*推荐：先不改[\s\S]*回「改 第 1 项」就派一件小任务去改/);
  assert.match(html, /第 2 项[\s\S]*删旧截图目录[\s\S]*回「改 第 2 项」/);
  assert.match(html, /第 3 项[\s\S]*修文案：首页标语换一句[\s\S]*回「改 第 3 项」/);
  assert.doesNotMatch(html, /待合 PR|回「合并/);
  assert.match(html, /下一步建议[\s\S]*看一下「等你确认」，要改的回对应那句话/);
  assert.doesNotMatch(html, /无需动作/);
  // 没有挂起项：不出这一节，照旧
  const clean = buildAssignedReportHtml({ ...report, items: report.items.map(i => ({ ...i, pending: [] })) }, projectNameFor);
  assert.doesNotMatch(clean, /等你确认/);
  assert.match(clean, /无需动作/);
});

// ───── PR #43 第二轮复核 P1-10：开班时交来的答复不能被静默丢掉，也不能拿旧的预检内容去盖新的 ─────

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
    await withServer({ runT3: makeStoreT3({ store, runs: [PC_RUN] }) }, async ({ port }) => {
      res = await request(port, 'POST', '/api/autoloop/start', { headers: { origin: `http://127.0.0.1:${port}` }, body: { until: '2026-12-02T06:30', ...body } });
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
    const res = await request(port, 'POST', '/api/autoloop/start', { headers: { origin: `http://127.0.0.1:${port}` }, body });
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
    await withServer({ runT3: async args => {
      if (args[1] === 'store' && args[2] === 'set') sets.push(args[3]);
      if (when(args)) store.set('paios/precheck/q-aaaa', NEW); // 赶在这次写之前，另一轮预检写入了新题
      return inner(args);
    } }, async ({ port }) => {
      const origin = { origin: `http://127.0.0.1:${port}` };
      const res = await request(port, 'POST', '/api/autoloop/start', { headers: origin, body });
      assert.equal(res.status, 200, JSON.stringify(res.json));
      assert.deepEqual(res.json.answered, ['q-aaaa']);
      assert.equal(store.get('paios/queue/q-aaaa').answers, '问：改不改？\n答：按推荐：不改');
      assert.deepEqual(store.get('paios/precheck/q-aaaa'), NEW, '新题原样在，没被旧的一份盖掉');
      assert.ok(!sets.some(k => k.startsWith('paios/precheck/')), `开班接口不该写预检键：${sets.join('、')}`);
      assert.equal(store.get(oldKey)?.answeredAt, '2026-12-01T16:16:08.000Z');
      assert.equal(store.has(newKey), false);
      assert.equal(store.get('paios/autoloop').on, true);
      // 读的时候只认当前版本：新题这一版没答过
      const ov = await request(port, 'GET', '/api/overview');
      assert.equal(ov.json.precheck['q-aaaa'].answeredAt, null);
      assert.equal(ov.json.precheck['q-aaaa'].questions.length, 2);
    });
  }

  // 三、中间没人动：这一版标成已答，读出来是已答；预检键里没有 answeredAt
  store = mk();
  await withServer({ runT3: makeStoreT3({ store, runs: [PC_RUN] }) }, async ({ port }) => {
    const origin = { origin: `http://127.0.0.1:${port}` };
    const res = await request(port, 'POST', '/api/autoloop/start', { headers: origin, body });
    assert.equal(res.status, 200);
    assert.equal(res.json.unmarked, undefined);
    assert.equal(store.get(oldKey)?.answeredAt, '2026-12-01T16:16:08.000Z');
    assert.deepEqual(store.get('paios/precheck/q-aaaa'), OLD);
    const ov = await request(port, 'GET', '/api/overview');
    assert.equal(ov.json.precheck['q-aaaa'].answeredAt, '2026-12-01T16:16:08.000Z');
  });

  // 四、以前写在预检键里的 answeredAt（旧数据）照样认
  store = mk();
  store.set('paios/precheck/q-aaaa', { ...OLD, answeredAt: '2026-12-01T10:00:00.000Z' });
  await withServer({ runT3: makeStoreT3({ store, runs: [PC_RUN] }) }, async ({ port }) => {
    const ov = await request(port, 'GET', '/api/overview');
    assert.equal(ov.json.precheck['q-aaaa'].answeredAt, '2026-12-01T10:00:00.000Z');
  });
});
