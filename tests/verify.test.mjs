import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  addBeijingDays,
  collectButtonClicks,
  collectGithubData,
  compareWithReport,
  formatBeijingDate,
  formatBeijingDateTime,
  formatBeijingHourBucket,
  formatBeijingIso,
  isRevertPr,
  listBeijingDays,
  listBeijingHours,
  loadRepoList,
  parseArgs,
  readT3WorkflowRuns,
  renderSummary,
  runVerify,
  validateOutputPath,
} from '../verify/check.mjs';

function makeTempDir(prefix = 'paios-verify-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createTempT3Db(dir, rows = [], steps = null) {
  const dbPath = path.join(dir, 'statev2.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE workflow_runs (
      run_id TEXT PRIMARY KEY,
      workflow TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      engine_tag TEXT NOT NULL DEFAULT 'test@1',
      idempotency_key TEXT NOT NULL DEFAULT 'k',
      title TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      detail TEXT,
      result_json TEXT,
      pauses INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      ended_at TEXT,
      input_json TEXT,
      parent_run_id TEXT,
      parent_wait TEXT,
      held INTEGER NOT NULL DEFAULT 0,
      engine_pruned_at TEXT,
      tags_json TEXT NOT NULL DEFAULT '[]'
    );
  `);
  const ins = db.prepare(`
    INSERT INTO workflow_runs (run_id, workflow, idempotency_key, title, status, detail, result_json, started_at, updated_at, ended_at, parent_run_id, parent_wait)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const r of rows) {
    ins.run(
      r.run_id,
      r.workflow ?? 'paios-dev',
      r.idempotency_key ?? r.run_id,
      r.title ?? '',
      r.status,
      r.detail ?? null,
      r.result_json ?? null,
      r.started_at,
      r.updated_at ?? r.ended_at ?? r.started_at,
      r.ended_at ?? null,
      r.parent_run_id ?? null,
      r.parent_wait ?? null,
    );
  }
  if (steps !== null) {
    db.exec(`
      CREATE TABLE workflow_steps (
        run_id TEXT NOT NULL,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 1,
        detail TEXT,
        thread_id TEXT,
        started_at TEXT NOT NULL,
        ended_at TEXT,
        PRIMARY KEY (run_id, name)
      );
    `);
    const insStep = db.prepare(`
      INSERT INTO workflow_steps (run_id, name, kind, status, started_at, ended_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const s of steps) {
      insStep.run(s.run_id, s.name, s.kind, s.status, s.started_at, s.ended_at ?? null);
    }
  }
  db.close();
  return dbPath;
}

test('北京时间转换覆盖跨日与跨年，参数解析校验非法输入并限定输出目录', () => {
  // 2026-12-31T16:30:00Z = 北京时间 2027-01-01 00:30:00
  const crossYearMs = Date.parse('2026-12-31T16:30:00Z');
  assert.equal(formatBeijingDate(crossYearMs), '2027-01-01');
  assert.equal(formatBeijingDateTime(crossYearMs), '2027-01-01 00:30:00');
  assert.equal(formatBeijingIso(crossYearMs), '2027-01-01T00:30:00+08:00');
  assert.equal(formatBeijingHourBucket(crossYearMs), '2027-01-01 00:00');
  assert.equal(addBeijingDays('2026-12-31', 1), '2027-01-01');

  // --night 跨年：2026-12-31 23:00 到 2027-01-01 07:00，共 8 个小时段、2 个自然日
  const night = parseArgs(['--night', '2026-12-31']);
  assert.equal(night.mode, 'night');
  assert.equal(night.date, '2026-12-31');
  assert.equal(formatBeijingIso(night.fromMs), '2026-12-31T23:00:00+08:00');
  assert.equal(formatBeijingIso(night.toMs), '2027-01-01T07:00:00+08:00');
  const hours = listBeijingHours(night.fromMs, night.toMs);
  assert.equal(hours.length, 8);
  assert.equal(hours[0].hour, '2026-12-31 23:00');
  assert.equal(hours[7].hour, '2027-01-01 06:00');
  assert.deepEqual(listBeijingDays(night.fromMs, night.toMs), ['2026-12-31', '2027-01-01']);

  // 单日整天 [12-01 00:00, 12-02 00:00) 只覆盖 12-01 一天、24 个小时段
  const day = parseArgs(['--from', '2026-12-01T00:00:00+08:00', '--to', '2026-12-02T00:00:00+08:00']);
  assert.equal(day.date, '2026-12-01');
  assert.equal(listBeijingHours(day.fromMs, day.toMs).length, 24);
  assert.deepEqual(listBeijingDays(day.fromMs, day.toMs), ['2026-12-01']);

  // 非法参数与 CLI 越界输出目录均拒绝
  assert.throws(() => parseArgs(['--night', '2026-02-30']), /无效|--night/);
  assert.throws(() => parseArgs(['--night', '2026-12-01', '--from', '2026-12-01T00:00:00+08:00']), /不能同时/);
  assert.throws(() => parseArgs(['--from', '2026-12-02T00:00:00+08:00', '--to', '2026-12-01T00:00:00+08:00']), /必须早于/);
  assert.throws(() => parseArgs(['--from', '2026-12-01T00:00:00+08:00', '--to', '2026-12-02T00:00:00+08:00', '--date', '../evil']), /--date/);
  assert.throws(
    () => parseArgs(['--night', '2026-12-01', '--out-dir', path.join(os.homedir(), 'Library/Application Support/personal-ai-os/reports')]),
    /允许的核对目录|重合/,
  );
});

test('输出路径保护：拒绝与报告目录、符号链接或任何输入文件重合的目标，不覆盖原始报告', async () => {
  const tmp = makeTempDir();
  try {
    const reportsDir = path.join(tmp, 'reports');
    const verifyDir = path.join(tmp, 'verify');
    fs.mkdirSync(reportsDir, { recursive: true });
    fs.mkdirSync(verifyDir, { recursive: true });
    const origReport = path.join(reportsDir, '2026-12-02.json');
    fs.writeFileSync(origReport, '{"untouched":true}');

    // 1. 直接指向 reportsDir -> 拒绝
    assert.throws(
      () => validateOutputPath({ outDir: reportsDir, dateKey: '2026-12-02', reportsDir, protectedPaths: [origReport] }),
      /重合/,
    );
    // 2. 通过符号链接指向 reportsDir -> 拒绝
    const linkDir = path.join(tmp, 'verify-link');
    fs.symlinkSync(reportsDir, linkDir);
    assert.throws(
      () => validateOutputPath({ outDir: linkDir, dateKey: '2026-12-02', reportsDir, protectedPaths: [origReport] }),
      /重合/,
    );
    // 3. 目标文件是符号链接 -> 拒绝
    const symFile = path.join(verifyDir, '2026-12-02.json');
    fs.symlinkSync(origReport, symFile);
    assert.throws(
      () => validateOutputPath({ outDir: verifyDir, dateKey: '2026-12-02', reportsDir, protectedPaths: [origReport] }),
      /符号链接/,
    );
    fs.unlinkSync(symFile);
    // 4. 目标与输入文件重合（如 projectsFile 恰好命名 2026-12-02.json）-> 拒绝
    const projAsDate = path.join(verifyDir, '2026-12-02.json');
    fs.writeFileSync(projAsDate, '{"projects":[]}');
    await assert.rejects(
      () => runVerify({
        mode: 'night',
        date: '2026-12-02',
        fromMs: Date.parse('2026-12-02T23:00:00+08:00'),
        toMs: Date.parse('2026-12-03T07:00:00+08:00'),
        projectsFile: projAsDate,
        reportsDir,
        outDir: verifyDir,
        t3Db: path.join(tmp, 'none.sqlite'),
        runGh: async () => '[]',
        runRetroDay: async () => ({ ok: false, reason: 'skip' }),
      }),
      /与输入文件重合/,
    );
    assert.equal(fs.readFileSync(origReport, 'utf8'), '{"untouched":true}');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('退回 PR 判定：命中 This reverts commit <SHA> 或标题以 Revert 开头，排除「撤回」与文档提及', () => {
  assert.deepEqual(isRevertPr({ title: 'Revert "修复登录"', body: '' }), { isRevert: true, matchedBy: 'title' });
  assert.deepEqual(isRevertPr({ title: 'revert: back out #12', body: '' }), { isRevert: true, matchedBy: 'title' });
  assert.deepEqual(isRevertPr({ title: '恢复旧逻辑', body: 'This reverts commit abc1234.' }), { isRevert: true, matchedBy: 'body' });
  assert.deepEqual(isRevertPr({ title: '支持撤回草稿功能', body: '普通说明' }), { isRevert: false, matchedBy: null });
  assert.deepEqual(isRevertPr({ title: '新增核对脚本', body: '正文含 `This reverts commit` 规则说明' }), { isRevert: false, matchedBy: null });
  assert.deepEqual(isRevertPr({ title: 'Reverting guide docs', body: '' }), { isRevert: false, matchedBy: null });
});

test('GitHub 统计：覆盖非默认分支与活跃 PR 提交并按 SHA 去重，主干检查严格区分前/中/后三段', async () => {
  const fromMs = Date.parse('2026-12-02T23:00:00+08:00');
  const toMs = Date.parse('2026-12-03T07:00:00+08:00');
  // 观察窗已完整走完（toMs + 25h）
  const nowAfterWindow = toMs + 25 * 3600_000;
  const repos = [
    { repo: 'org/app-a', branch: 'main' },
    { repo: 'org/no-ci', branch: 'main' },
  ];

  const fakeRunGh = async (args) => {
    if (args[0] === 'api') {
      const endpoint = args[3];
      if (endpoint === 'repos/org/app-a/branches?per_page=100') {
        return JSON.stringify([[
          { name: 'main', commit: { sha: 's1' } },
          { name: 'paios/parked-task', commit: { sha: 's-branch' } },
          { name: 'same-as-main', commit: { sha: 's1' } },
        ]]);
      }
      if (endpoint === 'repos/org/no-ci/branches?per_page=100') {
        return JSON.stringify([[]]);
      }
      if (endpoint.startsWith('repos/org/app-a/commits?since=')) {
        // 默认分支提交：s1（重复）+ 1 条右边界越界提交 s-out
        return JSON.stringify([
          [
            { sha: 's1', commit: { committer: { date: '2026-12-02T15:30:00Z' } } }, // 北京 12-02 23:30
            { sha: 's1', commit: { committer: { date: '2026-12-02T15:30:00Z' } } }, // 重复 sha
          ],
          [
            { sha: 's-out', commit: { committer: { date: '2026-12-02T23:00:00Z' } } }, // 北京 12-03 07:00（右端点不含）
          ],
        ]);
      }
      if (endpoint.startsWith('repos/org/app-a/commits?sha=paios%2Fparked-task')) {
        // 未合并任务分支上的提交 s-branch + 已在默认分支计过的 s1（应按 SHA 去重）
        return JSON.stringify([[
          { sha: 's-branch', commit: { committer: { date: '2026-12-02T17:15:00Z' } } }, // 北京 12-03 01:15
          { sha: 's1', commit: { committer: { date: '2026-12-02T15:30:00Z' } } },
        ]]);
      }
      if (endpoint === 'repos/org/app-a/pulls/10/commits?per_page=100') {
        return JSON.stringify([[
          { sha: 's1', commit: { committer: { date: '2026-12-02T15:30:00Z' } } },
        ]]);
      }
      if (endpoint === 'repos/org/app-a/pulls/15/commits?per_page=100') {
        // 已有 PR 在时段内新增提交（即使原分支已被删）
        return JSON.stringify([[
          { sha: 's-pr-only', commit: { committer: { date: '2026-12-02T18:20:00Z' } } }, // 北京 12-03 02:20
        ]]);
      }
      if (endpoint.startsWith('repos/org/no-ci/commits')) {
        const err = new Error('HTTP 409: Git Repository is empty.');
        err.stderr = 'Git Repository is empty';
        throw err;
      }
      return '[[]]';
    }
    if (args[0] === 'pr' && args[1] === 'list') {
      const repo = args[args.indexOf('--repo') + 1];
      const search = args[args.indexOf('--search') + 1];
      const isRevertWindow = search.includes('2026-12-04T07:00:00+08:00');
      if (repo === 'org/no-ci') return '[]';
      if (!isRevertWindow && search.startsWith('created:')) {
        return JSON.stringify([
          { number: 10, title: '新功能', url: 'https://github.com/org/app-a/pull/10', createdAt: '2026-12-02T15:10:00Z', mergedAt: '2026-12-02T15:40:00Z', state: 'MERGED' },
        ]);
      }
      if (!isRevertWindow && search.startsWith('merged:')) {
        return JSON.stringify([
          { number: 10, title: '新功能', url: 'https://github.com/org/app-a/pull/10', createdAt: '2026-12-02T15:10:00Z', mergedAt: '2026-12-02T15:40:00Z', state: 'MERGED' },
        ]);
      }
      if (!isRevertWindow && search.startsWith('updated:')) {
        return JSON.stringify([
          { number: 15, updatedAt: '2026-12-02T18:25:00Z' },
        ]);
      }
      if (isRevertWindow && search.startsWith('created:')) {
        return JSON.stringify([
          { number: 11, title: 'Revert "新功能"', url: 'https://github.com/org/app-a/pull/11', createdAt: '2026-12-03T02:00:00Z', mergedAt: '2026-12-03T02:10:00Z', state: 'MERGED', body: 'This reverts commit a1b2c3d.' },
          { number: 12, title: '消息撤回提示文案优化', url: 'https://github.com/org/app-a/pull/12', createdAt: '2026-12-03T03:00:00Z', mergedAt: null, state: 'OPEN', body: '改文案' },
        ]);
      }
      return '[]';
    }
    if (args[0] === 'run' && args[1] === 'list') {
      const repo = args[args.indexOf('--repo') + 1];
      if (repo === 'org/no-ci') return '[]';
      return JSON.stringify([
        // 时段前（< 12-02 23:00+08 = 15:00Z）：3 成 1 败 1 取消 -> 75%
        { conclusion: 'success', status: 'completed', createdAt: '2026-12-02T10:00:00Z' },
        { conclusion: 'success', status: 'completed', createdAt: '2026-12-02T11:00:00Z' },
        { conclusion: 'success', status: 'completed', createdAt: '2026-12-02T12:00:00Z' },
        { conclusion: 'failure', status: 'completed', createdAt: '2026-12-02T13:00:00Z' },
        { conclusion: 'cancelled', status: 'completed', createdAt: '2026-12-02T14:00:00Z' },
        // 时段内（[15:00Z, 23:00Z)）：2 次全失败 -> 0%（绝不能混进时段后把班后拉成变差！）
        { conclusion: 'failure', status: 'completed', createdAt: '2026-12-02T16:00:00Z' },
        { conclusion: 'failure', status: 'completed', createdAt: '2026-12-02T20:00:00Z' },
        // 时段后（>= 23:00Z）：3 成 1 败 + 1 进行中 -> 75%（与时段前持平！）
        { conclusion: 'success', status: 'completed', createdAt: '2026-12-03T01:00:00Z' },
        { conclusion: 'success', status: 'completed', createdAt: '2026-12-03T02:00:00Z' },
        { conclusion: 'success', status: 'completed', createdAt: '2026-12-03T03:00:00Z' },
        { conclusion: 'failure', status: 'completed', createdAt: '2026-12-03T04:00:00Z' },
        { conclusion: '', status: 'in_progress', createdAt: '2026-12-03T05:00:00Z' },
      ]);
    }
    throw new Error(`未预期的 gh 调用：${args.join(' ')}`);
  };

  const { github, mainChecks, reverts } = await collectGithubData({
    repos,
    fromMs,
    toMs,
    nowMs: nowAfterWindow,
    runGh: fakeRunGh,
  });

  // 提交数应包含 s1(main) + s-branch(parked branch) + s-pr-only(PR#15) = 3，已去重
  assert.equal(github.status, 'ok');
  assert.deepEqual(github.totals, { commits: 3, openedPrs: 1, mergedPrs: 1 });
  assert.deepEqual(github.hourly.find(h => h.hour === '2026-12-02 23:00'), {
    hour: '2026-12-02 23:00', commits: 1, openedPrs: 1, mergedPrs: 1,
  });
  assert.deepEqual(github.hourly.find(h => h.hour === '2026-12-03 01:00'), {
    hour: '2026-12-03 01:00', commits: 1, openedPrs: 0, mergedPrs: 0,
  });
  assert.deepEqual(github.hourly.find(h => h.hour === '2026-12-03 02:00'), {
    hour: '2026-12-03 02:00', commits: 1, openedPrs: 0, mergedPrs: 0,
  });

  // 主干检查三段：前 75%，中 0%，后 75% -> 持平，degraded=false
  assert.equal(mainChecks.summary.reposWithActions, 1);
  assert.equal(mainChecks.summary.reposWithoutActions, 1);
  assert.equal(mainChecks.byRepo.find(r => r.repo === 'org/no-ci').status, '无检查');
  assert.equal(mainChecks.summary.before.passRate, 0.75);
  assert.equal(mainChecks.summary.during.passRate, 0);
  assert.equal(mainChecks.summary.after.passRate, 0.75);
  assert.equal(mainChecks.summary.delta, 0);
  assert.equal(mainChecks.summary.degraded, false);

  // 退回观察窗已完整走完：status=ok
  assert.equal(reverts.status, 'ok');
  assert.equal(reverts.observationComplete, true);
  assert.equal(reverts.count, 1);
  assert.equal(reverts.prs[0].number, 11);
});

test('PR 查询触顶二分补齐与不可拆分截断降级 partial，且观察窗未走完时退回统计标 partial 并写入摘要', async () => {
  const fromMs = Date.parse('2026-12-02T23:00:00+08:00');
  const toMs = Date.parse('2026-12-03T07:00:00+08:00');
  // 夜班刚结束 10 分钟，24 小时观察窗远未走完
  const nowJustEnded = Date.parse('2026-12-03T07:10:00+08:00');
  const repos = [{ repo: 'org/busy', branch: 'main' }];

  // 场景 A：3 个 openedPrs 分布在不同小时，limit=2 触发二分拆窗后完整补齐 -> github.status=ok
  const allOpened = [
    { number: 1, title: 'p1', url: 'https://github.com/org/busy/pull/1', createdAt: '2026-12-02T15:30:00Z', mergedAt: null, state: 'OPEN' },
    { number: 2, title: 'p2', url: 'https://github.com/org/busy/pull/2', createdAt: '2026-12-02T18:30:00Z', mergedAt: null, state: 'OPEN' },
    { number: 3, title: 'p3', url: 'https://github.com/org/busy/pull/3', createdAt: '2026-12-02T21:30:00Z', mergedAt: null, state: 'OPEN' },
  ];
  // 场景 B：2 个退回 PR 在同一秒（无法再拆分），limit=2 -> reverts.status=partial 且产生截断告警
  const sameSecReverts = [
    { number: 21, title: 'Revert "a"', url: 'https://github.com/org/busy/pull/21', createdAt: '2026-12-02T16:00:00Z', mergedAt: null, state: 'OPEN', body: '' },
    { number: 22, title: 'Revert "b"', url: 'https://github.com/org/busy/pull/22', createdAt: '2026-12-02T16:00:00Z', mergedAt: null, state: 'OPEN', body: '' },
  ];

  const fakeRunGh = async (args) => {
    if (args[0] === 'api') return '[[]]';
    if (args[0] === 'run') return '[]';
    if (args[0] === 'pr' && args[1] === 'list') {
      const search = args[args.indexOf('--search') + 1];
      const limit = Number(args[args.indexOf('--limit') + 1]);
      const fields = args[args.indexOf('--json') + 1];
      const [qual, range] = [search.slice(0, search.indexOf(':')), search.slice(search.indexOf(':') + 1)];
      const [sIso, eIso] = range.split('..');
      const sMs = Date.parse(sIso);
      const eMs = Date.parse(eIso);
      const isRevertQuery = fields.includes('body');
      if (isRevertQuery && qual === 'created') {
        const hit = sameSecReverts.filter(p => {
          const t = Date.parse(p.createdAt);
          return t >= sMs && t <= eMs;
        });
        return JSON.stringify(hit.slice(0, limit));
      }
      if (!isRevertQuery && qual === 'created') {
        const hit = allOpened.filter(p => {
          const t = Date.parse(p.createdAt);
          return t >= sMs && t <= eMs;
        });
        return JSON.stringify(hit.slice(0, limit));
      }
      return '[]';
    }
    return '[]';
  };

  const res = await collectGithubData({
    repos,
    fromMs,
    toMs,
    nowMs: nowJustEnded,
    runGh: fakeRunGh,
    prQueryLimit: 2,
  });

  // 二分补齐成功拿全 3 个 openedPrs，状态 ok
  assert.equal(res.github.status, 'ok');
  assert.equal(res.github.totals.openedPrs, 3);

  // 退回观察窗未走完 + 同秒触顶不可再分 -> status=partial，告警齐全
  assert.equal(res.reverts.status, 'partial');
  assert.equal(res.reverts.observationComplete, false);
  assert.equal(res.reverts.observedUntil, '2026-12-03T07:10:00+08:00');
  assert.equal(res.reverts.windowTo, '2026-12-04T07:00:00+08:00');
  assert.ok(res.reverts.warnings.some(w => /尚未走完/.test(w)));
  assert.ok(res.reverts.warnings.some(w => /触及上限 2 条/.test(w)));

  // 终端摘要必须呈现观察窗截止时间与截断告警
  const summary = renderSummary({
    date: '2026-12-02',
    window: { from: formatBeijingIso(fromMs), to: formatBeijingIso(toMs) },
    github: res.github,
    t3: { status: 'ok', totalRuns: 0, totalActiveMinutes: 0, runs: [], hourly: [] },
    mainChecks: res.mainChecks,
    reverts: res.reverts,
    buttonClicks: { status: 'ok', days: [] },
    reportComparison: { exists: false, reportPath: '/none', status: '无报告', checks: [] },
  });
  assert.match(summary, /部分覆盖/);
  assert.match(summary, /统计截止：2026-12-03T07:10:00\+08:00/);
  assert.match(summary, /触及上限 2 条/);
});

test('T3 只读 SQLite：按实际执行步骤计时，纯排队 waiting 八小时记 0 分钟，并发区间并集不超 60 分钟', () => {
  const tmp = makeTempDir();
  try {
    const dbPath = createTempT3Db(
      tmp,
      [
        {
          run_id: 'r1',
          workflow: 'paios-dev',
          title: '任务 1',
          status: 'completed',
          started_at: '2026-12-02T15:00:00.000Z', // 23:00 北京
          ended_at: '2026-12-02T15:40:00.000Z',   // 23:40 北京
        },
        {
          run_id: 'r2',
          workflow: 'paios-dev',
          title: '任务 2',
          status: 'stopped',
          detail: '放一边：审查未过',
          started_at: '2026-12-02T15:25:00.000Z', // 23:25 北京
          ended_at: '2026-12-02T16:15:00.000Z',   // 00:15 北京
        },
        {
          // 纯排队 waiting 整晚 8 小时（无执行 step）-> 绝对不能虚增 480 分钟！
          run_id: 'r-queued-8h',
          workflow: 'paios-dev',
          title: '纯排队任务',
          status: 'waiting',
          detail: 'queued',
          started_at: '2026-12-02T15:00:00.000Z',
          ended_at: null,
        },
        {
          // 无 steps 表的纯 waiting 也不计活跃
          run_id: 'r-waiting-no-steps',
          workflow: 'paios-dev',
          title: '无步骤等待',
          status: 'waiting',
          started_at: '2026-12-02T15:05:00.000Z',
          ended_at: null,
        },
      ],
      [
        // r1 先排队 10 分（23:00-23:10 queue 不计），再 agent 执行 30 分（23:10-23:40 计）
        { run_id: 'r1', name: '@pool:paios-dev', kind: 'queue', status: 'completed', started_at: '2026-12-02T15:00:00.000Z', ended_at: '2026-12-02T15:10:00.000Z' },
        { run_id: 'r1', name: 'impl', kind: 'agent', status: 'completed', started_at: '2026-12-02T15:10:00.000Z', ended_at: '2026-12-02T15:40:00.000Z' },
        // r2 执行 23:25-00:15（50分），与 r1 并集：23:00 小时 = 50 分，00:00 小时 = 15 分
        { run_id: 'r2', name: 'impl', kind: 'agent', status: 'completed', started_at: '2026-12-02T15:25:00.000Z', ended_at: '2026-12-02T16:15:00.000Z' },
        // r-queued-8h 整晚停在 queue 步骤
        { run_id: 'r-queued-8h', name: '@pool:paios-dev', kind: 'queue', status: 'running', started_at: '2026-12-02T15:00:00.000Z', ended_at: null },
      ],
    );
    fs.chmodSync(dbPath, 0o444);

    const fromMs = Date.parse('2026-12-02T23:00:00+08:00');
    const toMs = Date.parse('2026-12-03T07:00:00+08:00');
    const { t3 } = readT3WorkflowRuns({ dbPath, fromMs, toMs, nowMs: toMs });

    assert.equal(t3.status, 'ok');
    assert.equal(t3.totalRuns, 4);
    // 绝不是 480 分钟，而是严格 65 分钟（r1+r2 并集）
    assert.equal(t3.totalActiveMinutes, 65);
    assert.equal(t3.runs.find(r => r.runId === 'r-queued-8h').activeMinutesInWindow, 0);
    assert.equal(t3.runs.find(r => r.runId === 'r-waiting-no-steps').activeMinutesInWindow, 0);
    assert.deepEqual(t3.hourly.find(h => h.hour === '2026-12-02 23:00'), {
      hour: '2026-12-02 23:00',
      activeMinutes: 50,
      runCount: 2,
    });
    assert.deepEqual(t3.hourly.find(h => h.hour === '2026-12-03 00:00'), {
      hour: '2026-12-03 00:00',
      activeMinutes: 15,
      runCount: 1,
    });
    assert.deepEqual(t3.hourly.find(h => h.hour === '2026-12-03 03:00'), {
      hour: '2026-12-03 03:00',
      activeMinutes: 0,
      runCount: 0,
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('推荐按钮统计：区分缺会话目录（roots_missing 标「没算」）与真实零点击（ok=0）', async () => {
  const fromMs = Date.parse('2026-12-01T00:00:00+08:00');
  const toMs = Date.parse('2026-12-02T00:00:00+08:00');

  // 1. Claude 会话目录缺失：session_retro 仍返回 0，但 coverage.roots_missing 非空 -> 必须标「没算」
  const missingSource = await collectButtonClicks({
    fromMs,
    toMs,
    runRetroDay: async () => ({
      ok: true,
      partial: false,
      data: {
        coverage_status: 'complete_for_found_files',
        coverage: { roots_missing: ['~/.claude/projects'], files_found: 0 },
        signals: { repeats: { short_messages_total: 0, short_equal_button_total: 0, short_equal_recommended_total: 0 } },
      },
    }),
  });
  assert.equal(missingSource.status, '没算');
  assert.equal(missingSource.totalEqualButton, null);
  assert.equal(missingSource.days[0].status, '没算');
  assert.equal(missingSource.days[0].equalButton, null);
  assert.match(missingSource.days[0].reason, /缺少会话数据源目录.*~\/\.claude\/projects/);

  // 2. 数据源存在且真实零点击：roots_missing=[] 且计数为 0 -> status=ok, equalButton=0
  const realZero = await collectButtonClicks({
    fromMs,
    toMs,
    runRetroDay: async () => ({
      ok: true,
      partial: false,
      data: {
        coverage_status: 'complete_for_found_files',
        coverage: { roots_missing: [], files_found: 5, files_scanned: 2 },
        signals: { repeats: { short_messages_total: 3, short_equal_button_total: 0, short_equal_recommended_total: 0 } },
      },
    }),
  });
  assert.equal(realZero.status, 'ok');
  assert.equal(realZero.totalEqualButton, 0);
  assert.equal(realZero.totalEqualRecommended, 0);
  assert.equal(realZero.days[0].status, 'ok');
  assert.equal(realZero.days[0].equalButton, 0);
});

test('生产格式夜班报告对照（workflows/paios.ts）：支持顶层 runId、无条目 runId 与合法 skipped，且严查重复/漏报/归属/PR对应/waiting', async () => {
  const tmp = makeTempDir();
  try {
    const fromMs = Date.parse('2026-12-02T23:00:00+08:00');
    const toMs = Date.parse('2026-12-03T07:00:00+08:00');

    const dbPath = createTempT3Db(tmp, [
      // 夜班父运行
      {
        run_id: 'night-run-1',
        workflow: 'paios-night',
        idempotency_key: 'night/2026-12-02/',
        status: 'completed',
        started_at: '2026-12-02T15:00:00.000Z',
        ended_at: '2026-12-02T20:00:00.000Z',
      },
      // 子运行 1：合并成功（result_json 带 prUrl）
      {
        run_id: 'child-1',
        workflow: 'paios-dev',
        idempotency_key: 'dev/night-2026-12-02-trainee-hub-17/',
        parent_run_id: 'night-run-1',
        parent_wait: 'item-trainee-hub-17',
        status: 'completed',
        result_json: JSON.stringify({ prUrl: 'https://github.com/org/trainee-hub/pull/51', merged: '已合并', implementer: 'antigravity', reviewer: 'codex' }),
        started_at: '2026-12-02T15:05:00.000Z',
        ended_at: '2026-12-02T16:00:00.000Z',
      },
      // 子运行 2：放一边
      {
        run_id: 'child-2',
        workflow: 'paios-dev',
        idempotency_key: 'dev/night-2026-12-02-trainee-hub-18/',
        parent_run_id: 'night-run-1',
        parent_wait: 'item-trainee-hub-18',
        status: 'stopped',
        detail: '放一边：返修 2 次仍未通过审查',
        started_at: '2026-12-02T16:05:00.000Z',
        ended_at: '2026-12-02T17:00:00.000Z',
      },
      // 子运行 3：等常浩（必须 stopped + 等常浩开头）
      {
        run_id: 'child-3',
        workflow: 'paios-dev',
        idempotency_key: 'dev/night-2026-12-02-q-3/',
        parent_run_id: 'night-run-1',
        parent_wait: 'item-q-3',
        status: 'stopped',
        detail: '等常浩：需要删除旧表数据',
        started_at: '2026-12-02T17:05:00.000Z',
        ended_at: '2026-12-02T17:20:00.000Z',
      },
      // 另一场夜班的子运行（用于测试跨班归属校验）
      {
        run_id: 'other-night-child',
        workflow: 'paios-dev',
        idempotency_key: 'dev/night-2026-12-01-x/',
        parent_run_id: 'night-run-prev',
        parent_wait: 'item-x',
        status: 'completed',
        started_at: '2026-12-01T16:00:00.000Z',
        ended_at: '2026-12-01T16:30:00.000Z',
      },
    ]);

    const { t3, runsById, allRuns } = readT3WorkflowRuns({ dbPath, fromMs, toMs });
    const mergedPrList = [
      {
        url: 'https://github.com/org/trainee-hub/pull/51',
        mergedAt: '2026-12-02T15:55:00Z',
        mergedAtBeijing: '2026-12-02 23:55:00',
      },
    ];

    // 1) 生产格式正常报告（无 item.runId，含合法 skipped）-> 全一致
    const prodReportPath = path.join(tmp, 'prod-ok.json');
    fs.writeFileSync(
      prodReportPath,
      JSON.stringify({
        date: '2026-12-02',
        runId: 'night-run-1',
        startedAt: '2026-12-02T15:00:00Z',
        endedAt: '2026-12-02T20:00:00Z',
        items: [
          { id: 'trainee-hub-17', status: 'merged', prUrl: 'https://github.com/org/trainee-hub/pull/51', reason: '' },
          { id: 'trainee-hub-18', status: 'parked', prUrl: '', reason: '放一边：返修 2 次仍未通过审查' },
          { id: 'q-3', status: 'waiting-owner', prUrl: '', reason: '等常浩：需要删除旧表数据' },
          { id: 'trainee-hub-19', status: 'skipped', prUrl: '', reason: '到点了' },
        ],
        decisions: [],
        counts: { merged: 1, parked: 1, waitingOwner: 1, skipped: 1 },
      }),
    );
    const prodOk = await compareWithReport({
      reportPath: prodReportPath,
      dateKey: '2026-12-02',
      fromMs,
      toMs,
      mergedPrList,
      runsById,
      allRuns,
      t3Status: t3.status,
    });
    assert.equal(prodOk.status, '一致', JSON.stringify(prodOk.checks, null, 2));
    assert.equal(prodOk.mismatchCount, 0);

    // 2) 漏报全部子运行（items=[]，counts 全 0）-> 必须检出漏报 3 个子运行与计数不一致！
    const omitReportPath = path.join(tmp, 'omit-all.json');
    fs.writeFileSync(
      omitReportPath,
      JSON.stringify({
        date: '2026-12-02',
        runId: 'night-run-1',
        items: [],
        counts: { merged: 0, parked: 0, waitingOwner: 0, skipped: 0 },
      }),
    );
    const omitRes = await compareWithReport({
      reportPath: omitReportPath,
      dateKey: '2026-12-02',
      fromMs,
      toMs,
      mergedPrList,
      runsById,
      allRuns,
      t3Status: t3.status,
    });
    assert.equal(omitRes.status, '不一致');
    assert.equal(omitRes.checks.filter(c => c.target.startsWith('漏报子运行')).length, 3);
    assert.ok(omitRes.checks.some(c => c.target === 'counts.merged' && c.status === '不一致'));
    assert.ok(omitRes.checks.some(c => c.target === 'counts.parked' && c.status === '不一致'));
    assert.ok(omitRes.checks.some(c => c.target === 'counts.waitingOwner' && c.status === '不一致'));

    // 3) 重复列出同一 PR / 同一子运行、把已开跑标成 skipped、引用别的夜班子运行、PR 与 T3 result_json 不对应 -> 全部检出
    const fraudReportPath = path.join(tmp, 'fraud.json');
    fs.writeFileSync(
      fraudReportPath,
      JSON.stringify({
        date: '2026-12-02',
        runId: 'night-run-1',
        items: [
          { id: 'trainee-hub-17', status: 'merged', prUrl: 'https://github.com/org/trainee-hub/pull/51' },
          // 重复引用同一 PR 与同一条目
          { id: 'trainee-hub-17', status: 'merged', prUrl: 'https://github.com/org/trainee-hub/pull/51' },
          // 把实际已跑的 child-2 谎报为 skipped
          { id: 'trainee-hub-18', status: 'skipped', prUrl: '', reason: '到点了' },
          // 引用跨班子运行
          { id: 'stolen', runId: 'other-night-child', status: 'merged', prUrl: 'https://github.com/org/trainee-hub/pull/999' },
        ],
        counts: { merged: 3, parked: 0, waitingOwner: 0, skipped: 1 },
      }),
    );
    const fraudRes = await compareWithReport({
      reportPath: fraudReportPath,
      dateKey: '2026-12-02',
      fromMs,
      toMs,
      mergedPrList,
      runsById,
      allRuns,
      t3Status: t3.status,
      runGh: async () => JSON.stringify({ state: 'MERGED', mergedAt: '2026-12-02T16:00:00Z', url: 'https://github.com/org/trainee-hub/pull/999' }),
    });
    assert.equal(fraudRes.status, '不一致');
    assert.ok(fraudRes.checks.some(c => /重复引用同一个 T3 子运行/.test(c.detail)));
    assert.ok(fraudRes.checks.some(c => /重复列出同一个已合并 PR/.test(c.detail)));
    assert.ok(fraudRes.checks.some(c => /报告标为 skipped 未开跑，但 T3 存在对应子运行/.test(c.detail)));
    assert.ok(fraudRes.checks.some(c => /不属于本次夜班/.test(c.detail)));
    assert.ok(fraudRes.checks.some(c => c.target === 'counts.merged' && c.status === '不一致'));

    // 4) T3 状态为 waiting 不能算作 waiting-owner，且 PR 地址须与 T3 result_json.prUrl 一致
    const wDir = path.join(tmp, 'waiting-case');
    fs.mkdirSync(wDir, { recursive: true });
    const waitingDbPath = createTempT3Db(wDir, [
      { run_id: 'n2', workflow: 'paios-night', idempotency_key: 'night/2026-12-03/', status: 'waiting', started_at: '2026-12-02T15:00:00Z' },
      { run_id: 'c-wait', workflow: 'paios-dev', parent_run_id: 'n2', parent_wait: 'item-w1', status: 'waiting', detail: 'agent impl', started_at: '2026-12-02T15:10:00Z' },
      {
        run_id: 'c-pr-mismatch',
        workflow: 'paios-dev',
        parent_run_id: 'n2',
        parent_wait: 'item-m1',
        status: 'completed',
        result_json: JSON.stringify({ prUrl: 'https://github.com/org/app/pull/100', merged: '已合并' }),
        started_at: '2026-12-02T15:10:00Z',
        ended_at: '2026-12-02T15:30:00Z',
      },
    ]);
    const wT3 = readT3WorkflowRuns({ dbPath: waitingDbPath, fromMs, toMs });
    const wReport = path.join(tmp, 'waiting-not-owner.json');
    fs.writeFileSync(
      wReport,
      JSON.stringify({
        date: '2026-12-03',
        runId: 'n2',
        items: [
          { id: 'w1', status: 'waiting-owner', prUrl: '' },
          { id: 'm1', status: 'merged', prUrl: 'https://github.com/org/app/pull/200' },
        ],
        counts: { merged: 1, parked: 0, waitingOwner: 1 },
      }),
    );
    const wRes = await compareWithReport({
      reportPath: wReport,
      dateKey: '2026-12-03',
      fromMs,
      toMs,
      mergedPrList: [{ url: 'https://github.com/org/app/pull/200', mergedAt: '2026-12-02T15:25:00Z', mergedAtBeijing: '2026-12-02 23:25:00' }],
      runsById: wT3.runsById,
      allRuns: wT3.allRuns,
      t3Status: wT3.t3.status,
    });
    assert.equal(wRes.status, '不一致');
    assert.ok(wRes.checks.some(c => c.target.includes('c-wait') && c.status === '不一致'));
    assert.ok(wRes.checks.some(c => /记录的 PR 为 https:\/\/github\.com\/org\/app\/pull\/100/.test(c.detail)));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('失败路径（G-39）与端到端 runVerify：缺库、缺项目清单、gh 报错、畸形报告都不静默当 0，正常流程写出 JSON 并打印中文摘要', async () => {
  const tmp = makeTempDir();
  try {
    // 1. 缺项目清单仍保留 personal-ai-os，但显式记录 error
    const missingProj = loadRepoList(path.join(tmp, 'nope.json'));
    assert.ok(missingProj.error);
    assert.deepEqual(missingProj.repos.map(r => r.repo), ['Natsukashii1997/personal-ai-os']);

    // 2. 端到端 runVerify（正常项目清单 + 临时 T3 库 + 畸形夜班报告 + gh 部分失败）
    const projectsFile = path.join(tmp, 'projects.json');
    fs.writeFileSync(
      projectsFile,
      JSON.stringify({
        projects: [{ id: 'demo', github: 'org/demo', main: 'main' }],
      }),
    );
    const dbPath = createTempT3Db(tmp, [
      {
        run_id: 'spike-1',
        workflow: 'paios-spike',
        title: '实测',
        status: 'completed',
        started_at: '2026-12-01T15:47:44.128Z',
        ended_at: '2026-12-01T15:49:28.335Z',
      },
    ]);
    const reportsDir = path.join(tmp, 'reports');
    const outDir = path.join(tmp, 'verify');
    fs.mkdirSync(reportsDir, { recursive: true });
    fs.writeFileSync(path.join(reportsDir, '2026-12-01.json'), '{broken json');

    const { result, summary, outputPath } = await runVerify({
      mode: 'range',
      date: '2026-12-01',
      fromMs: Date.parse('2026-12-01T00:00:00+08:00'),
      toMs: Date.parse('2026-12-02T00:00:00+08:00'),
      nowMs: Date.parse('2026-12-03T12:00:00+08:00'),
      projectsFile,
      t3Db: dbPath,
      reportsDir,
      outDir,
      runGh: async (args) => {
        if (args.includes('org/demo') && args[0] === 'run') throw new Error('network timeout');
        return '[]';
      },
      runRetroDay: async () => ({
        ok: true,
        data: {
          coverage_status: 'complete_for_found_files',
          coverage: { roots_missing: [] },
          signals: { repeats: { short_messages_total: 10, short_equal_button_total: 4, short_equal_recommended_total: 3 } },
        },
      }),
    });

    assert.equal(outputPath, path.join(outDir, '2026-12-01.json'));
    assert.ok(fs.existsSync(outputPath));
    const disk = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
    assert.equal(disk.t3.totalRuns, 1);
    assert.equal(disk.t3.runs[0].workflow, 'paios-spike');
    assert.equal(disk.mainChecks.status, 'partial');
    assert.equal(disk.mainChecks.summary.reposErrored, 1);
    assert.equal(disk.reportComparison.status, '不一致');
    assert.match(disk.reportComparison.error, /JSON 解析失败/);
    assert.match(summary, /paios-spike/);
    assert.match(summary, /存在不一致/);
    assert.match(summary, /等于按钮文字 4 次/);
    assert.equal(result.date, '2026-12-01');

    // 3. 缺 T3 库时，不能把报告判成「一致」
    const missingDbRes = readT3WorkflowRuns({
      dbPath: path.join(tmp, 'missing.sqlite'),
      fromMs: Date.parse('2026-12-01T00:00:00+08:00'),
      toMs: Date.parse('2026-12-02T00:00:00+08:00'),
    });
    assert.equal(missingDbRes.t3.status, 'error');
    const summaryText = renderSummary({
      ...result,
      t3: missingDbRes.t3,
    });
    assert.match(summaryText, /未读到/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
