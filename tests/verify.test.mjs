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
  extractNightEvidence,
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
  resolveNightRun,
  runVerify,
  validateOutputPath,
} from '../verify/check.mjs';

function makeTempDir(prefix = 'paios-verify-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createTempT3Db(dir, rows = [], steps = null, store = null) {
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
    INSERT INTO workflow_runs (run_id, workflow, version, idempotency_key, title, status, detail, result_json, started_at, updated_at, ended_at, parent_run_id, parent_wait, input_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const r of rows) {
    ins.run(
      r.run_id,
      r.workflow ?? 'paios-dev',
      r.version ?? 1,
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
      r.input_json ?? null,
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
        result_json TEXT,
        PRIMARY KEY (run_id, name)
      );
    `);
    const insStep = db.prepare(`
      INSERT INTO workflow_steps (run_id, name, kind, status, started_at, ended_at, result_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    for (const s of steps) {
      insStep.run(s.run_id, s.name, s.kind, s.status, s.started_at, s.ended_at ?? null, s.result_json ?? null);
    }
  }
  if (store !== null) {
    db.exec(`
      CREATE TABLE workflow_store (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    const insStore = db.prepare(`
      INSERT INTO workflow_store (key, value_json, updated_at)
      VALUES (?, ?, ?)
    `);
    for (const e of store) {
      insStore.run(
        e.key,
        typeof e.value_json === 'string' ? e.value_json : JSON.stringify(e.value),
        e.updated_at ?? '2026-12-02T16:00:00.000Z',
      );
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
      /重合|符号链接/,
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

test('输出边界独立确定：默认核对目录或其子目录被符号链接重定向到外部时拒绝写入，不替换外部同名文件', () => {
  const tmp = makeTempDir();
  try {
    const reportsDir = path.join(tmp, 'reports');
    const outside = path.join(tmp, 'outside');
    fs.mkdirSync(reportsDir, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    const victim = path.join(outside, '2026-12-02.json');
    fs.writeFileSync(victim, '{"victim":true}');

    // 1. 默认核对目录本身是指向外部的符号链接 -> 不把链接目标当作允许边界
    const allowedRoot = path.join(tmp, 'verify');
    fs.symlinkSync(outside, allowedRoot);
    assert.throws(
      () => validateOutputPath({ outDir: allowedRoot, dateKey: '2026-12-02', reportsDir, allowedRoot }),
      /符号链接|重定向/,
    );
    // 直接写链接目标（外部目录）也不在独立边界内
    assert.throws(
      () => validateOutputPath({ outDir: outside, dateKey: '2026-12-02', reportsDir, allowedRoot }),
      /允许的核对目录|符号链接|重定向/,
    );
    fs.unlinkSync(allowedRoot);

    // 2. 核对目录正常，但其下子目录是指向外部的符号链接 -> 拒绝
    fs.mkdirSync(allowedRoot);
    const sub = path.join(allowedRoot, 'sub');
    fs.symlinkSync(outside, sub);
    assert.throws(
      () => validateOutputPath({ outDir: sub, dateKey: '2026-12-02', reportsDir, allowedRoot }),
      /允许的核对目录|符号链接|重定向/,
    );
    assert.equal(fs.readFileSync(victim, 'utf8'), '{"victim":true}');

    // 3. 正常子目录（尚不存在）允许写入，目标落在独立边界内
    const ok = validateOutputPath({ outDir: path.join(allowedRoot, 'ok'), dateKey: '2026-12-02', reportsDir, allowedRoot });
    assert.equal(ok.target, path.join(fs.realpathSync(allowedRoot), 'ok', '2026-12-02.json'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('退回 PR 判定：正文 This reverts commit 后跟提交号（裸 SHA、Markdown 链接、提交网址）或标题以 Revert 开头，排除只提这串字的说明与标题碰巧含「撤回」', () => {
  assert.deepEqual(isRevertPr({ title: 'Revert "修复登录"', body: '' }), { isRevert: true, matchedBy: 'title' });
  assert.deepEqual(isRevertPr({ title: 'revert: back out #12', body: '' }), { isRevert: true, matchedBy: 'title' });
  assert.deepEqual(isRevertPr({ title: '恢复旧逻辑', body: 'This reverts commit abc1234.' }), { isRevert: true, matchedBy: 'body' });
  // 用 Markdown 链接标注提交的真实退回 PR（GitHub 网页上常见写法）
  assert.deepEqual(
    isRevertPr({ title: '回退登录改动', body: 'This reverts commit [`abc1234`](https://github.com/org/app/commit/abc1234def).' }),
    { isRevert: true, matchedBy: 'body' },
  );
  assert.deepEqual(
    isRevertPr({ title: '回退', body: 'This reverts commit https://github.com/org/app/commit/abc1234def' }),
    { isRevert: true, matchedBy: 'body' },
  );
  assert.deepEqual(isRevertPr({ title: '支持撤回草稿功能', body: '普通说明' }), { isRevert: false, matchedBy: null });
  // 正文只在说明规则时提到这串字、后面没有提交号（12-01 真跑里 PR #3 的情形）-> 不算
  assert.deepEqual(
    isRevertPr({ title: '新增核对脚本', body: '统计正文含 `This reverts commit` 或标题以 `Revert` 开头的 PR 数' }),
    { isRevert: false, matchedBy: null },
  );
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
  assert.deepEqual(mainChecks.summary.pairedRepos, ['org/app-a']);
  assert.equal(mainChecks.summary.trendStatus, '持平');

  // 退回观察窗已完整走完：status=ok
  assert.equal(reverts.status, 'ok');
  assert.equal(reverts.observationComplete, true);
  assert.equal(reverts.count, 1);
  assert.equal(reverts.prs[0].number, 11);
});

test('主干检查趋势只用前后都有结果的同一批仓库：前后仓库无重叠时标「无数据」，不报通过率提高', async () => {
  const fromMs = Date.parse('2026-12-01T00:00:00+08:00');
  const toMs = Date.parse('2026-12-02T00:00:00+08:00');
  const repos = [
    { repo: 'org/only-before', branch: 'main' },
    { repo: 'org/only-after', branch: 'main' },
  ];
  const runGh = async (args) => {
    if (args[0] === 'run' && args[1] === 'list') {
      const repo = args[args.indexOf('--repo') + 1];
      if (repo === 'org/only-before') {
        // 只有时段前：1 成 1 败 -> 50%
        return JSON.stringify([
          { conclusion: 'success', status: 'completed', createdAt: '2026-11-30T10:00:00Z' },
          { conclusion: 'failure', status: 'completed', createdAt: '2026-11-30T11:00:00Z' },
        ]);
      }
      // 只有时段后：全成功 -> 100%
      return JSON.stringify([{ conclusion: 'success', status: 'completed', createdAt: '2026-12-02T03:00:00Z' }]);
    }
    if (args[0] === 'api') return '[[]]';
    return '[]';
  };
  const { mainChecks } = await collectGithubData({ repos, fromMs, toMs, nowMs: toMs + 25 * 3600_000, runGh });
  // 全体原始分布仍保留
  assert.equal(mainChecks.summary.before.passRate, 0.5);
  assert.equal(mainChecks.summary.after.passRate, 1);
  // 但无配对仓库，趋势必须是无数据
  assert.deepEqual(mainChecks.summary.pairedRepos, []);
  assert.equal(mainChecks.summary.delta, null);
  assert.equal(mainChecks.summary.degraded, null);
  assert.equal(mainChecks.summary.trendStatus, '无数据');
  const summary = renderSummary({
    date: '2026-12-01',
    window: { from: formatBeijingIso(fromMs), to: formatBeijingIso(toMs) },
    github: { status: 'ok', repos: [], totals: { commits: 0, openedPrs: 0, mergedPrs: 0 }, hourly: [], errors: [], warnings: [] },
    t3: { status: 'ok', totalRuns: 0, totalActiveMinutes: 0, runs: [], hourly: [] },
    mainChecks,
    reverts: { status: 'ok', count: 0, prs: [], warnings: [], errors: [], windowFrom: '', windowTo: '', observedUntil: '', observationComplete: true },
    buttonClicks: { status: 'ok', days: [] },
    reportComparison: { exists: false, reportPath: '/none', status: '无报告', checks: [] },
  });
  assert.match(summary, /同批仓库前后趋势：无数据/);
  assert.doesNotMatch(summary, /变好/);
});

test('提交覆盖：候选 PR 扩到时段后仍有更新的历史 PR，查分叉源分支完整历史；只能回退且触及 250 条上限时标部分覆盖', async () => {
  const fromMs = Date.parse('2026-12-02T23:00:00+08:00');
  const toMs = Date.parse('2026-12-03T07:00:00+08:00');
  const nowMs = Date.parse('2026-12-05T12:00:00+08:00');
  const calls = [];
  const runGh = async (args) => {
    calls.push(args.join(' '));
    if (args[0] === 'pr' && args[1] === 'list') {
      const search = args[args.indexOf('--search') + 1];
      if (search.startsWith('updated:')) {
        return JSON.stringify([
          // 分叉 PR：时段内有提交，但时段后又被评论，updatedAt 晚于 toMs
          {
            number: 7, createdAt: '2026-11-20T00:00:00Z', updatedAt: '2026-12-04T10:00:00Z',
            headRefName: 'feature', headRefOid: 'oid7',
            headRepository: { name: 'app' }, headRepositoryOwner: { login: 'forker' },
          },
          // 源分支不可达的 PR：只能回退 pulls/8/commits，且返回刚好 250 条
          { number: 8, createdAt: '2026-11-21T00:00:00Z', updatedAt: '2026-12-03T00:00:00Z', headRefName: 'gone', headRefOid: 'oid8' },
          // 时段后才创建的 PR 不纳入
          { number: 9, createdAt: '2026-12-04T00:00:00Z', updatedAt: '2026-12-04T00:00:00Z', headRefName: 'late', headRefOid: 'oid9' },
        ]);
      }
      return '[]';
    }
    if (args[0] === 'api') {
      const endpoint = args[3];
      if (endpoint.startsWith('repos/forker/app/commits?sha=oid7')) {
        return JSON.stringify([[{ sha: 'fork-c1', commit: { committer: { date: '2026-12-02T16:00:00Z' } } }]]);
      }
      if (endpoint.startsWith('repos/org/app/commits?sha=oid8')) throw new Error('HTTP 404: No commit found');
      if (endpoint === 'repos/org/app/pulls/8/commits?per_page=100') {
        const items = Array.from({ length: 250 }, (_, i) => ({ sha: `p8-${i}`, commit: { committer: { date: '2026-11-25T00:00:00Z' } } }));
        items[249] = { sha: 'p8-in', commit: { committer: { date: '2026-12-02T17:00:00Z' } } };
        return JSON.stringify([items]);
      }
      return '[[]]';
    }
    return '[]';
  };
  const { github } = await collectGithubData({ repos: [{ repo: 'org/app', branch: 'main' }], fromMs, toMs, nowMs, runGh });
  // updated 查询窗口延到 now，才能捕捉时段后又有更新的 PR
  const updatedCall = calls.find(c => c.includes('updated:'));
  assert.ok(updatedCall.includes('2026-12-02T23:00:00+08:00..2026-12-05T12:00:00+08:00'), updatedCall);
  assert.equal(github.totals.commits, 2); // fork-c1 + p8-in
  assert.ok(!calls.some(c => c.includes('oid9') || c.includes('pulls/9/')), '时段后才创建的 PR 不应查提交');
  assert.equal(github.status, 'partial');
  assert.ok(github.warnings.some(w => /#8.*250 条上限/.test(w)));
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
          // 纯排队 waiting 整晚 8 小时（只有 queue 步骤）-> 绝对不能虚增 480 分钟！
          run_id: 'r-queued-8h',
          workflow: 'paios-dev',
          title: '纯排队任务',
          status: 'waiting',
          detail: 'queued',
          started_at: '2026-12-02T15:00:00.000Z',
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
    assert.equal(t3.activeTimeStatus, 'ok');
    assert.equal(t3.totalRuns, 3);
    // 绝不是 480 分钟，而是严格 65 分钟（r1+r2 并集）
    assert.equal(t3.totalActiveMinutes, 65);
    assert.equal(t3.runs.find(r => r.runId === 'r-queued-8h').activeMinutesInWindow, 0);
    assert.deepEqual(t3.hourly.find(h => h.hour === '2026-12-02 23:00'), {
      hour: '2026-12-02 23:00',
      activeMinutes: 50,
      activeTimeKnown: true,
      runCount: 2,
    });
    assert.deepEqual(t3.hourly.find(h => h.hour === '2026-12-03 00:00'), {
      hour: '2026-12-03 00:00',
      activeMinutes: 15,
      activeTimeKnown: true,
      runCount: 1,
    });
    assert.deepEqual(t3.hourly.find(h => h.hour === '2026-12-03 03:00'), {
      hour: '2026-12-03 03:00',
      activeMinutes: 0,
      activeTimeKnown: true,
      runCount: 0,
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('T3 缺少步骤明细：保留运行清单，活跃时间标「未知」，绝不把起止整段算成执行（不出现 480 分钟）', () => {
  const tmp = makeTempDir();
  try {
    // 没有 workflow_steps 表：一个整晚 8 小时的 completed run + 一个 waiting run
    const dbPath = createTempT3Db(tmp, [
      { run_id: 'whole-night', workflow: 'paios-dev', status: 'completed', started_at: '2026-12-02T15:00:00.000Z', ended_at: '2026-12-02T23:00:00.000Z' },
      { run_id: 'w', workflow: 'paios-dev', status: 'waiting', started_at: '2026-12-02T16:00:00.000Z' },
    ]);
    const fromMs = Date.parse('2026-12-02T23:00:00+08:00');
    const toMs = Date.parse('2026-12-03T07:00:00+08:00');
    const { t3 } = readT3WorkflowRuns({ dbPath, fromMs, toMs, nowMs: toMs });
    assert.equal(t3.status, 'ok');
    assert.equal(t3.totalRuns, 2, '运行清单必须保留');
    assert.equal(t3.activeTimeStatus, '未知');
    assert.equal(t3.totalActiveMinutes, null);
    assert.equal(t3.knownActiveMinutes, 0);
    assert.deepEqual([...t3.unknownActiveRuns].sort(), ['w', 'whole-night']);
    assert.equal(t3.runs.find(r => r.runId === 'whole-night').activeMinutesInWindow, null);
    assert.ok(t3.hourly.every(h => h.activeMinutes === null && h.activeTimeKnown === false));
    const summary = renderSummary({
      date: '2026-12-02',
      window: { from: formatBeijingIso(fromMs), to: formatBeijingIso(toMs) },
      github: { status: 'ok', repos: [], totals: { commits: 0, openedPrs: 0, mergedPrs: 0 }, hourly: [], errors: [], warnings: [] },
      t3,
      mainChecks: { status: 'ok', byRepo: [], summary: { before: {}, during: {}, after: {}, pairedRepos: [], reposWithActions: 0, reposWithoutActions: 0, reposErrored: 0 } },
      reverts: { status: 'ok', count: 0, prs: [], warnings: [], errors: [], windowFrom: '', windowTo: '', observedUntil: '', observationComplete: true },
      buttonClicks: { status: 'ok', days: [] },
      reportComparison: { exists: false, reportPath: '/none', status: '无报告', checks: [] },
    });
    assert.match(summary, /累计实际执行 未知/);
    assert.match(summary, /执行时长未知/);
    assert.doesNotMatch(summary, /480/);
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
    const plan = ['trainee-hub-17', 'trainee-hub-18', 'q-3', 'trainee-hub-19'].map(id => ({ id, project: '/p', task: 't', source: 'issue', issue: '', implementer: 'antigravity' }));
    const gate = (id, go, why = '') => ({
      run_id: 'night-run-1', name: `gate-${id}`, kind: 'step', status: 'completed',
      started_at: '2026-12-02T15:01:00.000Z', ended_at: '2026-12-02T15:01:00.000Z',
      result_json: JSON.stringify({ go, why, at: '2026-12-02T15:01:00.000Z' }),
    });

    const dbPath = createTempT3Db(
      tmp,
      [
        // 本晚夜班父运行
        {
          run_id: 'night-run-1',
          workflow: 'paios-night',
          idempotency_key: 'night/2026-12-02/',
          input_json: JSON.stringify({ date: '2026-12-02' }),
          status: 'completed',
          started_at: '2026-12-02T15:00:00.000Z',
          ended_at: '2026-12-02T20:00:00.000Z',
        },
        // 前一晚的夜班父运行（用于错班报告）
        {
          run_id: 'night-run-prev',
          workflow: 'paios-night',
          idempotency_key: 'night/2026-12-01/',
          input_json: JSON.stringify({ date: '2026-12-01' }),
          status: 'completed',
          started_at: '2026-12-01T15:00:00.000Z',
          ended_at: '2026-12-01T20:00:00.000Z',
        },
        // 子运行 1：合并成功（result_json 带 prUrl）
        {
          run_id: 'child-1',
          workflow: 'paios-dev',
          idempotency_key: 'dev/night-2026-12-02-trainee-hub-17/',
          parent_run_id: 'night-run-1',
          parent_wait: 'item-trainee-hub-17',
          input_json: JSON.stringify({ id: 'night-2026-12-02-trainee-hub-17' }),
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
          result_json: JSON.stringify({ prUrl: 'https://github.com/org/trainee-hub/pull/40', merged: '已合并' }),
          started_at: '2026-12-01T16:00:00.000Z',
          ended_at: '2026-12-01T16:30:00.000Z',
        },
      ],
      [
        { run_id: 'night-run-1', name: 'plan', kind: 'step', status: 'completed', started_at: '2026-12-02T15:00:30.000Z', ended_at: '2026-12-02T15:00:40.000Z', result_json: JSON.stringify(plan) },
        gate('trainee-hub-17', true),
        gate('trainee-hub-18', true),
        gate('q-3', true),
        gate('trainee-hub-19', false, '到点了'),
        { run_id: 'night-run-prev', name: 'plan', kind: 'step', status: 'completed', started_at: '2026-12-01T15:00:30.000Z', ended_at: '2026-12-01T15:00:40.000Z', result_json: JSON.stringify([{ id: 'x' }]) },
        { run_id: 'night-run-prev', name: 'gate-x', kind: 'step', status: 'completed', started_at: '2026-12-01T15:01:00.000Z', ended_at: '2026-12-01T15:01:00.000Z', result_json: JSON.stringify({ go: true, why: '', at: '' }) },
      ],
    );

    const { t3, runsById, allRuns, stepsByRun, refsByRun } = readT3WorkflowRuns({ dbPath, fromMs, toMs });
    const mergedPrList = [
      {
        url: 'https://github.com/org/trainee-hub/pull/51',
        mergedAt: '2026-12-02T15:55:00Z',
        mergedAtBeijing: '2026-12-02 23:55:00',
      },
    ];
    const compare = (reportPath, extra = {}) => compareWithReport({
      reportPath,
      dateKey: '2026-12-02',
      fromMs,
      toMs,
      mergedPrList,
      runsById,
      allRuns,
      // 默认不许调真的 gh：漏传 runGh 的用例以前每跑一遍就真去查一次 GitHub（2026-12-11 文字审计时发现）
      runGh: async () => { throw new Error('测试没注入 runGh，不调真实的 gh'); },
      stepsByRun,
      refsByRun,
      t3Status: t3.status,
      ...extra,
    });
    const writeReport = (name, obj) => {
      const p = path.join(tmp, name);
      fs.writeFileSync(p, JSON.stringify(obj));
      return p;
    };
    const okItems = [
      { id: 'trainee-hub-17', status: 'merged', prUrl: 'https://github.com/org/trainee-hub/pull/51', reason: '' },
      { id: 'trainee-hub-18', status: 'parked', prUrl: '', reason: '放一边：返修 2 次仍未通过审查' },
      { id: 'q-3', status: 'waiting-owner', prUrl: '', reason: '等常浩：需要删除旧表数据' },
      { id: 'trainee-hub-19', status: 'skipped', prUrl: '', reason: '到点了' },
    ];
    const okCounts = { merged: 1, parked: 1, waitingOwner: 1, skipped: 1 };

    // 1) 生产格式正常报告（无 item.runId，含经 plan+gate 核实的 skipped）-> 全一致
    const prodOk = await compare(writeReport('prod-ok.json', {
      date: '2026-12-02', runId: 'night-run-1', startedAt: '2026-12-02T15:00:00Z', endedAt: '2026-12-02T20:00:00Z',
      items: okItems, decisions: [], counts: okCounts,
    }));
    assert.equal(prodOk.status, '一致', JSON.stringify(prodOk.checks, null, 2));
    assert.equal(prodOk.mismatchCount, 0);

    // 2) 漏报全部子运行（items=[]，counts 全 0）-> 必须检出漏报 3 个子运行、漏报 skipped 与计数不一致！
    const omitRes = await compare(writeReport('omit-all.json', {
      date: '2026-12-02', runId: 'night-run-1', items: [], counts: { merged: 0, parked: 0, waitingOwner: 0, skipped: 0 },
    }));
    assert.equal(omitRes.status, '不一致');
    assert.equal(omitRes.checks.filter(c => c.target.startsWith('漏报子运行')).length, 3);
    assert.ok(omitRes.checks.some(c => c.target === '漏报 skipped (trainee-hub-19)'));
    for (const t of ['counts.merged', 'counts.parked', 'counts.waitingOwner', 'counts.skipped']) {
      assert.ok(omitRes.checks.some(c => c.target === t && c.status === '不一致'), t);
    }

    // 3) 重复列出同一 PR / 同一子运行、把已开跑标成 skipped、引用别的夜班子运行 -> 全部检出
    const fraudRes = await compare(
      writeReport('fraud.json', {
        date: '2026-12-02',
        runId: 'night-run-1',
        items: [
          { id: 'trainee-hub-17', status: 'merged', prUrl: 'https://github.com/org/trainee-hub/pull/51' },
          { id: 'trainee-hub-17', status: 'merged', prUrl: 'https://github.com/org/trainee-hub/pull/51' },
          { id: 'trainee-hub-18', status: 'skipped', prUrl: '', reason: '到点了' },
          { id: 'stolen', runId: 'other-night-child', status: 'merged', prUrl: 'https://github.com/org/trainee-hub/pull/40' },
        ],
        counts: { merged: 3, parked: 0, waitingOwner: 0, skipped: 1 },
      }),
      { runGh: async () => JSON.stringify({ state: 'MERGED', mergedAt: '2026-12-02T16:00:00Z', url: 'https://github.com/org/trainee-hub/pull/40' }) },
    );
    assert.equal(fraudRes.status, '不一致');
    assert.ok(fraudRes.checks.some(c => /重复引用同一个 T3 子运行/.test(c.detail)));
    assert.ok(fraudRes.checks.some(c => /重复列出同一个已合并 PR/.test(c.detail)));
    assert.ok(fraudRes.checks.some(c => /报告标为 skipped 未开跑，但 T3 存在对应子运行/.test(c.detail)));
    assert.ok(fraudRes.checks.some(c => /不属于 2026-12-02 夜班/.test(c.detail)));
    assert.ok(fraudRes.checks.some(c => c.target === 'counts.merged' && c.status === '不一致'));

    // 4) 审查意见 1：错班报告——报告把另一晚的父运行当成本晚 -> 不一致，且不认其子运行
    const wrongNight = await compare(writeReport('wrong-night.json', {
      date: '2026-12-02', runId: 'night-run-prev',
      items: [{ id: 'x', status: 'merged', prUrl: 'https://github.com/org/trainee-hub/pull/40' }],
      counts: { merged: 1, parked: 0, waitingOwner: 0 },
    }), { runGh: async () => JSON.stringify({ state: 'MERGED', mergedAt: '2026-12-02T16:00:00Z', url: 'https://github.com/org/trainee-hub/pull/40' }) });
    assert.equal(wrongNight.status, '不一致');
    assert.ok(wrongNight.checks.some(c => /疑似错班报告/.test(c.detail)));
    assert.ok(!wrongNight.checks.some(c => c.category === 'count' && c.status === '一致'));

    // 4b) 请求日期在 T3 根本没有夜班父运行：即使报告内部自洽、引用的子运行真实存在，也停止给出一致结论
    const noParent = await compare(writeReport('no-parent.json', {
      date: '2026-12-01', runId: 'night-run-prev',
      items: [{ id: 'x', status: 'merged', prUrl: 'https://github.com/org/trainee-hub/pull/40' }],
      counts: { merged: 1, parked: 0, waitingOwner: 0 },
    }), { dateKey: '2026-12-05' });
    assert.equal(noParent.status, '不一致');
    assert.ok(noParent.checks.some(c => /找不到 2026-12-05 对应的 paios-night 父运行，停止给出一致结论/.test(c.detail)));
    assert.ok(noParent.checks.some(c => /报告声明日期为 2026-12-01/.test(c.detail)));
    assert.equal(noParent.checks.filter(c => c.status === '一致').length, 0);

    // 5) 审查意见 2：显式 runId 与条目编号不符 -> 不一致
    const idMismatch = await compare(writeReport('id-mismatch.json', {
      date: '2026-12-02', runId: 'night-run-1',
      items: [
        { id: 'trainee-hub-18', runId: 'child-1', status: 'merged', prUrl: 'https://github.com/org/trainee-hub/pull/51' },
        { id: 'q-3', status: 'waiting-owner', prUrl: '' },
        { id: 'trainee-hub-19', status: 'skipped', prUrl: '' },
      ],
      counts: { merged: 1, parked: 0, waitingOwner: 1, skipped: 1 },
    }));
    assert.equal(idMismatch.status, '不一致');
    assert.ok(idMismatch.checks.some(c => /条目 id="trainee-hub-18" 与 T3 子运行 child-1 的 parent_wait="item-trainee-hub-17" 不符/.test(c.detail)));
    assert.ok(idMismatch.checks.some(c => c.category === 'pr' && c.status === '不一致' && /未通过身份/.test(c.detail)));

    // 6) 审查意见 3：未进入 plan 的条目标 skipped、gate 放行却标 skipped -> 不一致
    const badSkip = await compare(writeReport('bad-skip.json', {
      date: '2026-12-02', runId: 'night-run-1',
      items: [...okItems, { id: 'never-planned', status: 'skipped', prUrl: '' }],
      counts: { ...okCounts, skipped: 2 },
    }));
    assert.equal(badSkip.status, '不一致');
    assert.ok(badSkip.checks.some(c => /never-planned.*未进入 T3 夜班 plan 计划清单/.test(c.detail)));
    assert.ok(badSkip.checks.some(c => c.target === 'counts.skipped' && c.status === '不一致'));

    // 7) waiting 不能算 waiting-owner；PR 须与 T3 记录一致；T3 缺 PR 证据时即使 GitHub 已合并也不放行
    const wDir = path.join(tmp, 'waiting-case');
    fs.mkdirSync(wDir, { recursive: true });
    const waitingDbPath = createTempT3Db(wDir, [
      { run_id: 'n2', workflow: 'paios-night', idempotency_key: 'night/2026-12-03/', status: 'waiting', started_at: '2026-12-02T15:00:00Z' },
      { run_id: 'c-wait', workflow: 'paios-dev', parent_run_id: 'n2', parent_wait: 'item-w1', status: 'waiting', detail: 'agent impl', started_at: '2026-12-02T15:10:00Z' },
      {
        run_id: 'c-pr-mismatch', workflow: 'paios-dev', parent_run_id: 'n2', parent_wait: 'item-m1', status: 'completed',
        result_json: JSON.stringify({ prUrl: 'https://github.com/org/app/pull/100', merged: '已合并' }),
        started_at: '2026-12-02T15:10:00Z', ended_at: '2026-12-02T15:30:00Z',
      },
      {
        run_id: 'c-no-pr', workflow: 'paios-dev', parent_run_id: 'n2', parent_wait: 'item-m2', status: 'completed',
        result_json: JSON.stringify({ merged: '已合并' }),
        started_at: '2026-12-02T15:10:00Z', ended_at: '2026-12-02T15:30:00Z',
      },
    ]);
    const wT3 = readT3WorkflowRuns({ dbPath: waitingDbPath, fromMs, toMs });
    const wRes = await compareWithReport({
      reportPath: writeReport('waiting-not-owner.json', {
        date: '2026-12-03',
        runId: 'n2',
        items: [
          { id: 'w1', status: 'waiting-owner', prUrl: '' },
          { id: 'm1', status: 'merged', prUrl: 'https://github.com/org/app/pull/200' },
          { id: 'm2', status: 'merged', prUrl: 'https://github.com/org/app/pull/300' },
        ],
        counts: { merged: 2, parked: 0, waitingOwner: 1 },
      }),
      dateKey: '2026-12-03',
      fromMs,
      toMs,
      mergedPrList: [
        { url: 'https://github.com/org/app/pull/200', mergedAt: '2026-12-02T15:25:00Z', mergedAtBeijing: '2026-12-02 23:25:00' },
        { url: 'https://github.com/org/app/pull/300', mergedAt: '2026-12-02T15:26:00Z', mergedAtBeijing: '2026-12-02 23:26:00' },
      ],
      runsById: wT3.runsById,
      allRuns: wT3.allRuns,
      stepsByRun: wT3.stepsByRun,
      refsByRun: wT3.refsByRun,
      t3Status: wT3.t3.status,
    });
    assert.equal(wRes.status, '不一致');
    assert.ok(wRes.checks.some(c => c.target.includes('c-wait') && c.status === '不一致'));
    assert.ok(wRes.checks.some(c => /记录的 PR 为 https:\/\/github\.com\/org\/app\/pull\/100/.test(c.detail)));
    assert.ok(wRes.checks.some(c => c.target.includes('pull/300') && c.status === '不一致' && /缺少 PR 地址证据/.test(c.detail)));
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

    assert.equal(outputPath, path.join(fs.realpathSync(tmp), 'verify', '2026-12-01.json'));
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

    // 4. 项目清单读不到：仓库范围缺失要同时降级 GitHub 产出、主干检查与退回统计，并写进终端摘要
    const noProj = await runVerify({
      mode: 'range',
      date: '2026-12-01',
      fromMs: Date.parse('2026-12-01T00:00:00+08:00'),
      toMs: Date.parse('2026-12-02T00:00:00+08:00'),
      nowMs: Date.parse('2026-12-03T12:00:00+08:00'),
      projectsFile: path.join(tmp, 'missing-projects.json'),
      t3Db: dbPath,
      reportsDir,
      outDir,
      write: false,
      runGh: async () => '[]',
      runRetroDay: async () => ({ ok: false, reason: 'skip' }),
    });
    assert.equal(noProj.outputPath, null);
    assert.equal(noProj.result.github.status, 'partial');
    assert.equal(noProj.result.mainChecks.status, 'partial');
    assert.equal(noProj.result.reverts.status, 'partial');
    assert.ok(noProj.result.mainChecks.projectsLoadError);
    assert.ok(noProj.result.reverts.projectsLoadError);
    assert.match(noProj.summary, /主干检查仓库范围不完整/);
    assert.match(noProj.summary, /退回统计仓库范围不完整/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('终端摘要折叠 skipped 的 paios-night-tick 巡视运行为末尾一行汇总，JSON 输出保留完整数据', async () => {
  const tmp = makeTempDir();
  try {
    const projectsFile = path.join(tmp, 'projects.json');
    fs.writeFileSync(projectsFile, JSON.stringify({ projects: [] }));
    const fromMs = Date.parse('2026-12-01T23:00:00+08:00');
    const toMs = Date.parse('2026-12-02T07:00:00+08:00');

    const dbPath = createTempT3Db(
      tmp,
      [
        {
          run_id: 'tick-skip-1',
          workflow: 'paios-night-tick',
          status: 'skipped',
          detail: '开关关着',
          started_at: '2026-12-01T16:25:52.905Z', // 2026-12-02 00:25:52 北京
          ended_at: '2026-12-01T16:25:52.932Z',
        },
        {
          run_id: 'tick-ok',
          workflow: 'paios-night-tick',
          status: 'completed',
          detail: '夜班 2026-12-01 运行 night-1',
          started_at: '2026-12-01T16:35:53.276Z', // 2026-12-02 00:35:53 北京
          ended_at: '2026-12-01T16:35:53.303Z',
        },
        {
          run_id: 'night-1',
          workflow: 'paios-night',
          status: 'completed',
          started_at: '2026-12-01T16:35:54.000Z', // 2026-12-02 00:35:54 北京
          ended_at: '2026-12-01T17:05:54.000Z',   // 2026-12-02 01:05:54 北京
        },
        {
          run_id: 'tick-skip-2',
          workflow: 'paios-night-tick',
          status: 'skipped',
          detail: '夜班 2026-12-01 已开过（running）',
          started_at: '2026-12-01T16:40:53.560Z', // 2026-12-02 00:40:53 北京
          ended_at: '2026-12-01T16:40:53.579Z',
        },
        {
          run_id: 'dev-skip',
          workflow: 'paios-dev',
          status: 'skipped',
          detail: '人工取消',
          started_at: '2026-12-01T16:50:00.000Z', // 2026-12-02 00:50:00 北京
          ended_at: '2026-12-01T16:50:01.000Z',   // 2026-12-02 00:50:01 北京
        },
        {
          run_id: 'tick-skip-3',
          workflow: 'paios-night-tick',
          status: 'skipped',
          detail: '已过结束时间',
          started_at: '2026-12-01T22:55:53.100Z', // 2026-12-02 06:55:53 北京
          ended_at: '2026-12-01T22:55:54.200Z',   // 2026-12-02 06:55:54 北京
        },
      ],
      [
        { run_id: 'tick-ok', name: 'check', kind: 'step', status: 'completed', started_at: '2026-12-01T16:35:53.276Z', ended_at: '2026-12-01T16:35:53.303Z' },
        { run_id: 'night-1', name: 'plan', kind: 'step', status: 'completed', started_at: '2026-12-01T16:35:54.000Z', ended_at: '2026-12-01T16:36:54.000Z' },
      ],
    );

    const reportsDir = path.join(tmp, 'reports');
    const outDir = path.join(tmp, 'verify');
    fs.mkdirSync(reportsDir, { recursive: true });

    const { result, summary, outputPath } = await runVerify({
      mode: 'night',
      date: '2026-12-01',
      fromMs,
      toMs,
      nowMs: Date.parse('2026-12-03T12:00:00+08:00'),
      projectsFile,
      t3Db: dbPath,
      reportsDir,
      outDir,
      runGh: async () => '[]',
      runRetroDay: async () => ({ ok: false, reason: 'skip' }),
    });

    // JSON 输出（返回值与落盘文件）保留全部运行明细
    const disk = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
    assert.equal(result.t3.totalRuns, 6);
    assert.equal(disk.t3.totalRuns, 6);
    assert.deepEqual(
      disk.t3.runs.filter(r => r.workflow === 'paios-night-tick' && r.status === 'skipped').map(r => r.runId),
      ['tick-skip-1', 'tick-skip-2', 'tick-skip-3'],
    );

    // 终端摘要：只看 T3 运行清单段落
    const summaryLines = summary.split('\n');
    const t3HeaderIdx = summaryLines.findIndex(l => l.includes('- T3 工作流：'));
    const sec2Idx = summaryLines.findIndex(l => l.startsWith('2. '));
    const runLines = summaryLines.slice(t3HeaderIdx + 1, sec2Idx).filter(l => l.trim().startsWith('·'));

    assert.equal(runLines.length, 4, `应保留 3 条非跳过巡视运行 + 1 行汇总，实际：\n${runLines.join('\n')}`);
    assert.match(runLines[0], /paios-night-tick \[completed\] 2026-12-02 00:35:53/);
    assert.match(runLines[1], /paios-night \[completed\] 2026-12-02 00:35:54/);
    assert.match(runLines[2], /paios-dev \[skipped\] 2026-12-02 00:50:00/);
    assert.equal(
      runLines[3],
      '     · paios-night-tick [skipped] 巡视跳过汇总：共 3 次（2026-12-02 00:25:52 ～ 2026-12-02 06:55:54）',
    );
    assert.doesNotMatch(summary, /开关关着/);
    assert.doesNotMatch(summary, /已开过/);
    assert.doesNotMatch(summary, /已过结束时间/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('终端摘要 skipped 巡视汇总边界：乱序时间、单次跳过、缺北京字段与无跳过巡视', () => {
  const baseResult = (runs) => ({
    date: '2026-12-02',
    window: { from: '2026-12-02T23:00:00+08:00', to: '2026-12-03T07:00:00+08:00' },
    github: { status: 'ok', repos: [], totals: { commits: 0, openedPrs: 0, mergedPrs: 0 }, hourly: [], errors: [], warnings: [] },
    t3: { status: 'ok', activeTimeStatus: 'ok', totalRuns: runs.length, totalActiveMinutes: 0, knownActiveMinutes: 0, unknownActiveRuns: [], runs, hourly: [] },
    mainChecks: { status: 'ok', byRepo: [], summary: { before: {}, during: {}, after: {}, pairedRepos: [], reposWithActions: 0, reposWithoutActions: 0, reposErrored: 0 } },
    reverts: { status: 'ok', count: 0, prs: [], warnings: [], errors: [], windowFrom: '', windowTo: '', observedUntil: '', observationComplete: true },
    buttonClicks: { status: 'ok', days: [] },
    reportComparison: { exists: false, reportPath: '/none', status: '无报告', checks: [] },
  });

  // 1) 乱序 + 仅 ISO 时间：正确按北京时间取最早与最晚
  const unordered = renderSummary(baseResult([
    { workflow: 'paios-night-tick', status: 'skipped', startedAt: '2026-12-02T17:10:00.000Z', endedAt: '2026-12-02T17:10:01.000Z' },
    { workflow: 'paios-night-tick', status: 'skipped', startedAt: '2026-12-02T15:05:00.000Z', endedAt: '2026-12-02T15:05:00.000Z' },
  ]));
  assert.match(unordered, /paios-night-tick \[skipped\] 巡视跳过汇总：共 2 次（2026-12-02 23:05:00 ～ 2026-12-03 01:10:01）/);

  // 2) 单次跳过且起止同秒：只显示单个时间点，不重复 A ～ A
  const single = renderSummary(baseResult([
    { workflow: 'paios-night-tick', status: 'skipped', startedAtBeijing: '2026-12-02 23:05:00', endedAtBeijing: '2026-12-02 23:05:00' },
  ]));
  assert.match(single, /paios-night-tick \[skipped\] 巡视跳过汇总：共 1 次（2026-12-02 23:05:00）/);

  // 3) 缺失时间戳：不输出 null，显式写「时间未知」
  const noTime = renderSummary(baseResult([
    { workflow: 'paios-night-tick', status: 'skipped', startedAt: null, startedAtBeijing: null, endedAt: null, endedAtBeijing: null },
  ]));
  assert.match(noTime, /paios-night-tick \[skipped\] 巡视跳过汇总：共 1 次（时间未知）/);

  // 4) 无跳过巡视：不出现汇总行
  const none = renderSummary(baseResult([
    { workflow: 'paios-dev', status: 'completed', startedAtBeijing: '2026-12-02 23:10:00', endedAtBeijing: '2026-12-02 23:20:00', activeTimeKnown: true, activeMinutesInWindow: 10 },
  ]));
  assert.doesNotMatch(none, /巡视跳过汇总/);
});

test('新旧两版夜班同库共存（临时 SQLite）：旧版 v1 plan 与新版 v3 流水线（pick/gate/item/after/wait + claimed/count/halt）都能准确核算取活、预检剔出与停班', async () => {
  const tmp = makeTempDir();
  try {
    const haltReason = 'trainee-hub#61 合并后主干检查结果不明（最后读到：pending）';
    const v1FromMs = Date.parse('2026-12-01T23:00:00+08:00');
    const v1ToMs = Date.parse('2026-12-02T07:00:00+08:00');
    const v3FromMs = Date.parse('2026-12-02T23:00:00+08:00');
    const v3ToMs = Date.parse('2026-12-03T07:00:00+08:00');

    const dbPath = createTempT3Db(
      tmp,
      [
        // 1) 旧版 v1 夜班（2026-12-01）
        {
          run_id: 'night-v1',
          workflow: 'paios-night',
          version: 1,
          idempotency_key: 'night/2026-12-01/',
          input_json: JSON.stringify({ date: '2026-12-01' }),
          status: 'completed',
          started_at: '2026-12-01T15:00:00.000Z',
          ended_at: '2026-12-01T17:00:00.000Z',
        },
        {
          run_id: 'v1-child-1',
          workflow: 'paios-dev',
          version: 4,
          idempotency_key: 'dev/night-2026-12-01-v1-a/',
          parent_run_id: 'night-v1',
          parent_wait: 'item-v1-a',
          input_json: JSON.stringify({ id: 'night-2026-12-01-v1-a' }),
          status: 'completed',
          result_json: JSON.stringify({ prUrl: 'https://github.com/org/app/pull/11', merged: '已合并', implementer: 'antigravity', reviewer: 'codex' }),
          started_at: '2026-12-01T15:05:00.000Z',
          ended_at: '2026-12-01T15:35:00.000Z',
        },
        // 2) 新版 v3 流水线夜班（2026-12-02）
        {
          run_id: 'night-v3',
          workflow: 'paios-night',
          version: 3,
          idempotency_key: 'night/2026-12-02/',
          input_json: JSON.stringify({ date: '2026-12-02' }),
          status: 'completed',
          started_at: '2026-12-02T15:00:00.000Z',
          ended_at: '2026-12-02T17:30:00.000Z',
        },
        {
          run_id: 'v3-child-1',
          workflow: 'paios-dev',
          version: 5,
          idempotency_key: 'dev/night-2026-12-02-trainee-hub-10/',
          parent_run_id: 'night-v3',
          parent_wait: 'item-trainee-hub-10',
          input_json: JSON.stringify({ id: 'night-2026-12-02-trainee-hub-10' }),
          status: 'completed',
          result_json: JSON.stringify({
            prUrl: 'https://github.com/org/trainee-hub/pull/61',
            merged: `已合并，但${haltReason}，夜班已停班`,
            implementer: 'antigravity',
            reviewer: 'codex',
          }),
          started_at: '2026-12-02T15:02:00.000Z',
          ended_at: '2026-12-02T15:22:00.000Z',
        },
        {
          run_id: 'v3-child-2',
          workflow: 'paios-dev',
          version: 5,
          idempotency_key: 'dev/night-2026-12-02-q-5/',
          parent_run_id: 'night-v3',
          parent_wait: 'item-q-5',
          input_json: JSON.stringify({ id: 'night-2026-12-02-q-5' }),
          status: 'stopped',
          detail: '等常浩：需要改产品定位',
          started_at: '2026-12-02T15:02:00.000Z',
          ended_at: '2026-12-02T15:12:00.000Z',
        },
      ],
      [
        // v1 步骤
        {
          run_id: 'night-v1', name: 'plan', kind: 'step', status: 'completed',
          started_at: '2026-12-01T15:00:10.000Z', ended_at: '2026-12-01T15:00:20.000Z',
          result_json: JSON.stringify([{ id: 'v1-a' }, { id: 'v1-b' }]),
        },
        {
          run_id: 'night-v1', name: 'gate-v1-a', kind: 'step', status: 'completed',
          started_at: '2026-12-01T15:01:00.000Z', ended_at: '2026-12-01T15:01:00.000Z',
          result_json: JSON.stringify({ go: true, why: '', at: '2026-12-01T15:01:00.000Z' }),
        },
        {
          run_id: 'night-v1', name: 'item-v1-a/start', kind: 'step', status: 'completed',
          started_at: '2026-12-01T15:05:00.000Z', ended_at: '2026-12-01T15:05:00.000Z',
          result_json: JSON.stringify('v1-child-1'),
        },
        {
          run_id: 'night-v1', name: 'item-v1-a', kind: 'wait', status: 'completed',
          started_at: '2026-12-01T15:05:00.000Z', ended_at: '2026-12-01T15:35:00.000Z',
          result_json: JSON.stringify({ outcome: 'completed', value: { prUrl: 'https://github.com/org/app/pull/11', merged: '已合并' } }),
        },
        {
          run_id: 'night-v1', name: 'after-v1-a', kind: 'step', status: 'completed',
          started_at: '2026-12-01T15:35:01.000Z', ended_at: '2026-12-01T15:35:02.000Z',
          result_json: JSON.stringify('2026-12-01T15:35:02.000Z'),
        },
        {
          run_id: 'night-v1', name: 'gate-v1-b', kind: 'step', status: 'completed',
          started_at: '2026-12-01T16:59:00.000Z', ended_at: '2026-12-01T16:59:00.000Z',
          result_json: JSON.stringify({ go: false, why: '到点了', at: '2026-12-01T16:59:00.000Z' }),
        },
        {
          run_id: 'v1-child-1', name: 'impl-0', kind: 'agent', status: 'completed',
          started_at: '2026-12-01T15:05:00.000Z', ended_at: '2026-12-01T15:35:00.000Z',
        },
        // v3 流水线步骤（无 plan 步骤）
        {
          run_id: 'night-v3', name: 'pick-0-0', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:01:00.000Z', ended_at: '2026-12-02T15:01:05.000Z',
          result_json: JSON.stringify({ kind: 'item', item: { id: 'trainee-hub-10', project: '/p', task: 't1', source: 'issue', issue: 'trainee-hub#10', implementer: 'antigravity' }, waitMs: 0, why: '' }),
        },
        {
          run_id: 'night-v3', name: 'pick-1-0', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:01:00.000Z', ended_at: '2026-12-02T15:01:05.000Z',
          result_json: JSON.stringify({ kind: 'item', item: { id: 'q-5', project: '/p', task: 't2', source: 'queue', issue: '', implementer: 'antigravity' }, waitMs: 0, why: '' }),
        },
        {
          run_id: 'night-v3', name: 'gate-trainee-hub-10', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:01:10.000Z', ended_at: '2026-12-02T15:01:10.000Z',
          result_json: JSON.stringify({ go: true, why: '', at: '2026-12-02T15:01:10.000Z' }),
        },
        {
          run_id: 'night-v3', name: 'gate-q-5', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:01:10.000Z', ended_at: '2026-12-02T15:01:10.000Z',
          result_json: JSON.stringify({ go: true, why: '', at: '2026-12-02T15:01:10.000Z' }),
        },
        {
          run_id: 'night-v3', name: 'item-trainee-hub-10/start', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:02:00.000Z', ended_at: '2026-12-02T15:02:00.000Z',
          result_json: JSON.stringify('v3-child-1'),
        },
        {
          run_id: 'night-v3', name: 'item-trainee-hub-10', kind: 'wait', status: 'completed',
          started_at: '2026-12-02T15:02:00.000Z', ended_at: '2026-12-02T15:22:00.000Z',
          result_json: JSON.stringify({ outcome: 'completed', value: { prUrl: 'https://github.com/org/trainee-hub/pull/61', merged: `已合并，但${haltReason}，夜班已停班` } }),
        },
        {
          run_id: 'night-v3', name: 'after-trainee-hub-10', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:22:01.000Z', ended_at: '2026-12-02T15:22:02.000Z',
          result_json: JSON.stringify('2026-12-02T15:22:02.000Z'),
        },
        {
          run_id: 'night-v3', name: 'item-q-5/start', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:02:00.000Z', ended_at: '2026-12-02T15:02:00.000Z',
          result_json: JSON.stringify('v3-child-2'),
        },
        {
          run_id: 'night-v3', name: 'item-q-5', kind: 'wait', status: 'completed',
          started_at: '2026-12-02T15:02:00.000Z', ended_at: '2026-12-02T15:12:00.000Z',
          result_json: JSON.stringify({ outcome: 'stopped', reason: '等常浩：需要改产品定位' }),
        },
        {
          run_id: 'night-v3', name: 'after-q-5', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:12:01.000Z', ended_at: '2026-12-02T15:12:02.000Z',
          result_json: JSON.stringify('2026-12-02T15:12:02.000Z'),
        },
        // 流水线等额度 30 分钟（sleep 不应计入活跃执行时间）
        {
          run_id: 'night-v3', name: 'pick-0-1', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:23:00.000Z', ended_at: '2026-12-02T15:23:02.000Z',
          result_json: JSON.stringify({ kind: 'wait', item: null, waitMs: 1_800_000, why: '可用的执行方不到两家（实现和审查要不同家）' }),
        },
        {
          run_id: 'night-v3', name: 'wait-0-1', kind: 'sleep', status: 'completed',
          started_at: '2026-12-02T15:23:02.000Z', ended_at: '2026-12-02T15:53:02.000Z',
        },
        // 认领第 3 件后在 gate 阶段因停班被跳过
        {
          run_id: 'night-v3', name: 'pick-0-2', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:53:05.000Z', ended_at: '2026-12-02T15:53:06.000Z',
          result_json: JSON.stringify({ kind: 'item', item: { id: 'trainee-hub-11', project: '/p', task: 't3', source: 'issue', issue: 'trainee-hub#11', implementer: 'antigravity' }, waitMs: 0, why: '' }),
        },
        {
          run_id: 'night-v3', name: 'gate-trainee-hub-11', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:53:10.000Z', ended_at: '2026-12-02T15:53:10.000Z',
          result_json: JSON.stringify({ go: false, why: `已停班：${haltReason}`, at: '2026-12-02T15:53:10.000Z' }),
        },
        {
          run_id: 'night-v3', name: 'pick-0-3', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:53:12.000Z', ended_at: '2026-12-02T15:53:12.000Z',
          result_json: JSON.stringify({ kind: 'done', item: null, waitMs: 0, why: `已停班：${haltReason}` }),
        },
        {
          run_id: 'night-v3', name: 'pick-1-1', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:12:05.000Z', ended_at: '2026-12-02T15:12:05.000Z',
          result_json: JSON.stringify({ kind: 'done', item: null, waitMs: 0, why: `已停班：${haltReason}` }),
        },
        // v3 子运行执行步骤（合并执行 20 分钟 + 等常浩 10 分钟，重叠取并集 = 20 分钟）
        {
          run_id: 'v3-child-1', name: 'impl-0', kind: 'agent', status: 'completed',
          started_at: '2026-12-02T15:02:00.000Z', ended_at: '2026-12-02T15:22:00.000Z',
        },
        {
          run_id: 'v3-child-2', name: 'impl-0', kind: 'agent', status: 'completed',
          started_at: '2026-12-02T15:02:00.000Z', ended_at: '2026-12-02T15:12:00.000Z',
        },
      ],
      [
        // 2026-12-02 store 记录（含夜班认领、预检剔出、count、halt）
        { key: 'paios/night/2026-12-02/claimed/trainee-hub-10', value: 'lane 0' },
        { key: 'paios/night/2026-12-02/claimed/q-5', value: 'lane 1' },
        { key: 'paios/night/2026-12-02/claimed/trainee-hub-11', value: 'lane 0' },
        { key: 'paios/night/2026-12-02/claimed/trainee-hub-65', value: '预检剔出：还没定版式' },
        { key: 'paios/night/2026-12-02/claimed/niuma-home-24', value: '预检剔出：需要本人确认试跑结果' },
        { key: 'paios/night/2026-12-02/count', value: 3 },
        { key: 'paios/night/2026-12-02/halt', value: haltReason },
        { key: 'paios/night/2026-12-02/fails', value: 0 },
        { key: 'paios/night/2026-12-02/settled/trainee-hub-10', value: 'ok' },
        { key: 'paios/night/2026-12-02/settled/q-5', value: 'ok' },
        // 其他日期的 store 键绝不能串扰 2026-12-01 或 2026-12-02
        { key: 'paios/night/2026-12-03/halt', value: '其他晚上的停班' },
        { key: 'paios/night/2026-12-02-smoke/claimed/smoke-1', value: 'lane 0' },
      ],
    );

    const writeReport = (name, obj) => {
      const p = path.join(tmp, name);
      fs.writeFileSync(p, JSON.stringify(obj));
      return p;
    };

    // --- 验证 A：旧版 v1（2026-12-01）照旧一致 ---
    const v1T3 = readT3WorkflowRuns({ dbPath, fromMs: v1FromMs, toMs: v1ToMs });
    const v1Report = writeReport('v1-ok.json', {
      date: '2026-12-01',
      runId: 'night-v1',
      items: [
        { id: 'v1-a', status: 'merged', prUrl: 'https://github.com/org/app/pull/11', reason: '' },
        { id: 'v1-b', status: 'skipped', prUrl: '', reason: '到点了' },
      ],
      counts: { merged: 1, parked: 0, waitingOwner: 0, skipped: 1 },
    });
    const v1Res = await compareWithReport({
      reportPath: v1Report,
      dateKey: '2026-12-01',
      fromMs: v1FromMs,
      toMs: v1ToMs,
      mergedPrList: [{ url: 'https://github.com/org/app/pull/11', mergedAt: '2026-12-01T15:30:00Z', mergedAtBeijing: '2026-12-01 23:30:00' }],
      runsById: v1T3.runsById,
      allRuns: v1T3.allRuns,
      stepsByRun: v1T3.stepsByRun,
      refsByRun: v1T3.refsByRun,
      storeByKey: v1T3.storeByKey,
      t3Status: v1T3.t3.status,
    });
    assert.equal(v1Res.status, '一致', JSON.stringify(v1Res.checks, null, 2));
    assert.equal(v1Res.night.mode, 'plan');
    assert.equal(v1Res.night.workflowVersion, 1);
    assert.deepEqual(v1Res.night.takenIds, ['v1-a', 'v1-b']);
    assert.deepEqual(v1Res.night.precheckExcluded, []);
    assert.equal(v1Res.night.halted, false);
    assert.equal(v1Res.night.haltReason, null);

    // --- 验证 B：新版 v3（2026-12-02）正常报告全一致 + 活跃时间不计入 wait-0-1 ---
    const v3T3 = readT3WorkflowRuns({ dbPath, fromMs: v3FromMs, toMs: v3ToMs });
    // wait-0-1 睡 30 分钟不应把 20 分钟真实执行拉成 50 分钟
    assert.ok(v3T3.t3.totalActiveMinutes < 25, `wait-0-1 不应计入活跃时长，实际=${v3T3.t3.totalActiveMinutes}`);

    const v3MergedPrList = [
      { url: 'https://github.com/org/trainee-hub/pull/61', mergedAt: '2026-12-02T15:20:00Z', mergedAtBeijing: '2026-12-02 23:20:00' },
    ];
    const compareV3 = (reportPath) => compareWithReport({
      runGh: async () => { throw new Error('测试没注入 runGh，不调真实的 gh'); },
      reportPath,
      dateKey: '2026-12-02',
      fromMs: v3FromMs,
      toMs: v3ToMs,
      mergedPrList: v3MergedPrList,
      runsById: v3T3.runsById,
      allRuns: v3T3.allRuns,
      stepsByRun: v3T3.stepsByRun,
      refsByRun: v3T3.refsByRun,
      storeByKey: v3T3.storeByKey,
      t3Status: v3T3.t3.status,
    });

    const v3OkItems = [
      { id: 'trainee-hub-10', status: 'merged', prUrl: 'https://github.com/org/trainee-hub/pull/61', reason: `已合并，但${haltReason}，夜班已停班` },
      { id: 'q-5', status: 'waiting-owner', prUrl: '', reason: '等常浩：需要改产品定位' },
      { id: 'trainee-hub-11', status: 'skipped', prUrl: '', reason: `已停班：${haltReason}` },
    ];
    const v3OkRes = await compareV3(writeReport('v3-ok.json', {
      date: '2026-12-02',
      runId: 'night-v3',
      items: v3OkItems,
      decisions: [],
      counts: { merged: 1, parked: 0, waitingOwner: 1, skipped: 1 },
    }));
    assert.equal(v3OkRes.status, '一致', JSON.stringify(v3OkRes.checks, null, 2));
    assert.equal(v3OkRes.mismatchCount, 0);
    assert.equal(v3OkRes.night.mode, 'pipeline');
    assert.equal(v3OkRes.night.workflowVersion, 3);
    assert.deepEqual(v3OkRes.night.takenIds, ['trainee-hub-10', 'q-5', 'trainee-hub-11']);
    assert.deepEqual(v3OkRes.night.takenBySource.item, ['trainee-hub-10', 'q-5']);
    assert.deepEqual(v3OkRes.night.takenBySource.after, ['q-5', 'trainee-hub-10']);
    assert.deepEqual(v3OkRes.night.takenBySource.claimed, ['q-5', 'trainee-hub-10', 'trainee-hub-11']);
    assert.deepEqual(v3OkRes.night.precheckExcluded, [
      { id: 'niuma-home-24', reason: '需要本人确认试跑结果' },
      { id: 'trainee-hub-65', reason: '还没定版式' },
    ]);
    assert.equal(v3OkRes.night.storeCount, 3);
    assert.equal(v3OkRes.night.halted, true);
    assert.equal(v3OkRes.night.haltReason, haltReason);
    assert.equal(v3OkRes.night.haltSource, 'store:halt');
    assert.equal(v3OkRes.night.waitSteps.length, 1);
    assert.equal(v3OkRes.night.waitSteps[0].name, 'wait-0-1');
    assert.equal(v3OkRes.night.waitSteps[0].why, '可用的执行方不到两家（实现和审查要不同家）');
    assert.equal(v3OkRes.night.laneEndReasons.length, 2);

    // 终端摘要展示新版流水线取活、预检剔出、停班原因与等额度次数
    const summary = renderSummary({
      date: '2026-12-02',
      window: { from: formatBeijingIso(v3FromMs), to: formatBeijingIso(v3ToMs) },
      github: { status: 'ok', repos: [], totals: { commits: 0, openedPrs: 0, mergedPrs: 1 }, hourly: [], errors: [], warnings: [] },
      t3: v3T3.t3,
      mainChecks: { status: 'ok', byRepo: [], summary: { before: {}, during: {}, after: {}, pairedRepos: [], reposWithActions: 0, reposWithoutActions: 0, reposErrored: 0 } },
      reverts: { status: 'ok', count: 0, prs: [], warnings: [], errors: [], windowFrom: '', windowTo: '', observedUntil: '', observationComplete: true },
      buttonClicks: { status: 'ok', days: [] },
      reportComparison: v3OkRes,
    });
    assert.match(summary, /夜班独立核算（新版流水线）：取活 3 件/);
    assert.match(summary, /睡前预检剔出：2 件/);
    assert.match(summary, /trainee-hub-65（还没定版式）/);
    assert.match(summary, /停班状态：已停班（trainee-hub#61 合并后主干检查结果不明（最后读到：pending））/);
    assert.match(summary, /流水线等额度：1 次/);

    // --- 验证 C：新版 v3 异常报告拦截 ---
    // C1) 把预检剔出条目塞进 report.items 冒充 skipped -> 判不一致
    const fakePrecheckSkip = await compareV3(writeReport('v3-precheck-skip.json', {
      date: '2026-12-02',
      runId: 'night-v3',
      items: [...v3OkItems, { id: 'trainee-hub-65', status: 'skipped', prUrl: '', reason: '预检剔出' }],
      counts: { merged: 1, parked: 0, waitingOwner: 1, skipped: 2 },
    }));
    assert.equal(fakePrecheckSkip.status, '不一致');
    assert.ok(fakePrecheckSkip.checks.some(c => /trainee-hub-65.*已被睡前预检剔出/.test(c.detail)));
    assert.ok(fakePrecheckSkip.checks.some(c => c.target === 'night.count' && c.status === '不一致'));

    // C2) 漏报 gate 跳过条目 trainee-hub-11 -> 检出漏报 skipped 与 night.count 不一致
    const omitSkip = await compareV3(writeReport('v3-omit-skip.json', {
      date: '2026-12-02',
      runId: 'night-v3',
      items: v3OkItems.slice(0, 2),
      counts: { merged: 1, parked: 0, waitingOwner: 1, skipped: 0 },
    }));
    assert.equal(omitSkip.status, '不一致');
    assert.ok(omitSkip.checks.some(c => c.target === '漏报 skipped (trainee-hub-11)'));
    assert.ok(omitSkip.checks.some(c => c.target === 'counts.skipped' && c.status === '不一致'));
    assert.ok(omitSkip.checks.some(c => c.target === 'night.count' && c.status === '不一致'));

    // C3) 报告显式声明 halted=false 但 store 有 halt -> night.halt 判不一致；声明一致则通过
    const denyHalt = await compareV3(writeReport('v3-deny-halt.json', {
      date: '2026-12-02',
      runId: 'night-v3',
      halted: false,
      items: v3OkItems,
      counts: { merged: 1, parked: 0, waitingOwner: 1, skipped: 1 },
    }));
    assert.equal(denyHalt.status, '不一致');
    assert.ok(denyHalt.checks.some(c => c.target === 'night.halt' && c.status === '不一致'));

    const matchHalt = await compareV3(writeReport('v3-match-halt.json', {
      date: '2026-12-02',
      runId: 'night-v3',
      halted: true,
      haltReason,
      items: v3OkItems,
      counts: { merged: 1, parked: 0, waitingOwner: 1, skipped: 1 },
    }));
    assert.equal(matchHalt.status, '一致', JSON.stringify(matchHalt.checks, null, 2));
    assert.ok(matchHalt.checks.some(c => c.target === 'night.halt' && c.status === '一致'));

    // C4) 尚无报告文件时仍独立带出 night 状态（取活、预检剔出、停班）
    const noReportRes = await compareV3(path.join(tmp, 'not-yet.json'));
    assert.equal(noReportRes.status, '无报告');
    assert.equal(noReportRes.night.mode, 'pipeline');
    assert.deepEqual(noReportRes.night.takenIds, ['trainee-hub-10', 'q-5', 'trainee-hub-11']);
    assert.equal(noReportRes.night.precheckExcluded.length, 2);
    assert.equal(noReportRes.night.halted, true);
    assert.equal(noReportRes.night.haltReason, haltReason);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('paios-night 第 2 版与边界：无 halt 键靠连续失败停班、0 件取活全部预检剔出、漏报已取条目与 v5 按要求不合并', async () => {
  const tmp = makeTempDir();
  try {
    const fromMs = Date.parse('2026-12-02T23:00:00+08:00');
    const toMs = Date.parse('2026-12-03T07:00:00+08:00');
    const writeReport = (name, obj) => {
      const p = path.join(tmp, name);
      fs.writeFileSync(p, JSON.stringify(obj));
      return p;
    };

    // 1) 第 2 版夜班：无 halt store 键，靠 pick 的「连续 3 件失败，整晚停下」与 fails=3 识别停班；
    //    同时仅靠 item/after + claimed 也能算出取活清单，漏报已取条目会被抓到
    const v2Dir = path.join(tmp, 'v2');
    fs.mkdirSync(v2Dir, { recursive: true });
    const v2Db = createTempT3Db(
      v2Dir,
      [
        {
          run_id: 'night-v2',
          workflow: 'paios-night',
          version: 2,
          idempotency_key: 'night/2026-12-02/',
          input_json: JSON.stringify({ date: '2026-12-02' }),
          status: 'completed',
          started_at: '2026-12-02T15:00:00.000Z',
          ended_at: '2026-12-02T16:30:00.000Z',
        },
        {
          run_id: 'v2-c1',
          workflow: 'paios-dev',
          version: 5,
          idempotency_key: 'dev/night-2026-12-02-a1/',
          parent_run_id: 'night-v2',
          parent_wait: 'item-a1',
          status: 'completed',
          result_json: JSON.stringify({
            prUrl: 'https://github.com/org/app/pull/88',
            merged: '按要求不合并（PR 状态 OPEN，head abcdef1）',
          }),
          started_at: '2026-12-02T15:05:00.000Z',
          ended_at: '2026-12-02T15:20:00.000Z',
        },
      ],
      [
        {
          run_id: 'night-v2', name: 'item-a1/start', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:05:00.000Z', ended_at: '2026-12-02T15:05:00.000Z',
          result_json: JSON.stringify('v2-c1'),
        },
        {
          run_id: 'night-v2', name: 'after-a1', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:20:01.000Z', ended_at: '2026-12-02T15:20:02.000Z',
          result_json: JSON.stringify('2026-12-02T15:20:02.000Z'),
        },
        {
          run_id: 'night-v2', name: 'after-orphan', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:25:01.000Z', ended_at: '2026-12-02T15:25:02.000Z',
          result_json: JSON.stringify('2026-12-02T15:25:02.000Z'),
        },
        {
          run_id: 'night-v2', name: 'pick-0-1', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:26:00.000Z', ended_at: '2026-12-02T15:26:00.000Z',
          result_json: JSON.stringify({ kind: 'done', item: null, waitMs: 0, why: '连续 3 件失败，整晚停下' }),
        },
      ],
      [
        { key: 'paios/night/2026-12-02/claimed/a1', value: 'lane 0' },
        { key: 'paios/night/2026-12-02/claimed/orphan', value: 'lane 1' },
        { key: 'paios/night/2026-12-02/count', value: 2 },
        { key: 'paios/night/2026-12-02/fails', value: 3 },
      ],
    );
    const v2T3 = readT3WorkflowRuns({ dbPath: v2Db, fromMs, toMs });
    const v2Res = await compareWithReport({
      reportPath: writeReport('v2-bad.json', {
        date: '2026-12-02',
        runId: 'night-v2',
        items: [{ id: 'a1', status: 'merged', prUrl: 'https://github.com/org/app/pull/88' }],
        counts: { merged: 1, parked: 0, waitingOwner: 0, skipped: 0 },
      }),
      dateKey: '2026-12-02',
      fromMs,
      toMs,
      mergedPrList: [{ url: 'https://github.com/org/app/pull/88', mergedAt: '2026-12-02T15:19:00Z', mergedAtBeijing: '2026-12-02 23:19:00' }],
      runsById: v2T3.runsById,
      allRuns: v2T3.allRuns,
      stepsByRun: v2T3.stepsByRun,
      refsByRun: v2T3.refsByRun,
      storeByKey: v2T3.storeByKey,
      t3Status: v2T3.t3.status,
    });
    assert.equal(v2Res.status, '不一致');
    assert.equal(v2Res.night.mode, 'pipeline');
    assert.equal(v2Res.night.halted, true);
    assert.equal(v2Res.night.haltReason, '连续 3 件失败，整晚停下');
    assert.equal(v2Res.night.haltSource, 'step:pick');
    assert.ok(v2Res.checks.some(c => /按要求不合并/.test(c.detail) && c.status === '不一致'), 'v5 按要求不合并不能算 merged');
    assert.ok(v2Res.checks.some(c => c.target === '漏报已取条目 (orphan)' && c.status === '不一致'), '漏报 after/claimed 条目必须检出');

    // 2) 0 件取活（候选全被睡前预检剔出，store 无 count 键）-> 报告空清单 + counts 全 0 应判一致
    const emptyDir = path.join(tmp, 'empty-v3');
    fs.mkdirSync(emptyDir, { recursive: true });
    const emptyDb = createTempT3Db(
      emptyDir,
      [
        {
          run_id: 'night-empty',
          workflow: 'paios-night',
          version: 3,
          idempotency_key: 'night/2026-12-02/',
          input_json: JSON.stringify({ date: '2026-12-02' }),
          status: 'completed',
          started_at: '2026-12-02T15:00:00.000Z',
          ended_at: '2026-12-02T15:01:00.000Z',
        },
      ],
      [
        {
          run_id: 'night-empty', name: 'pick-0-0', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:00:10.000Z', ended_at: '2026-12-02T15:00:11.000Z',
          result_json: JSON.stringify({ kind: 'done', item: null, waitMs: 0, why: '队列空了，待办里也没有满足条件的' }),
        },
        {
          run_id: 'night-empty', name: 'pick-1-0', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:00:10.000Z', ended_at: '2026-12-02T15:00:11.000Z',
          result_json: JSON.stringify({ kind: 'done', item: null, waitMs: 0, why: '队列空了，待办里也没有满足条件的' }),
        },
      ],
      [
        { key: 'paios/night/2026-12-02/claimed/only-1', value: '预检剔出：需要三版视觉挑版' },
      ],
    );
    const emptyT3 = readT3WorkflowRuns({ dbPath: emptyDb, fromMs, toMs });
    const emptyRes = await compareWithReport({
      reportPath: writeReport('empty-ok.json', {
        date: '2026-12-02',
        runId: 'night-empty',
        items: [],
        decisions: [],
        counts: { merged: 0, parked: 0, waitingOwner: 0, skipped: 0 },
      }),
      dateKey: '2026-12-02',
      fromMs,
      toMs,
      mergedPrList: [],
      runsById: emptyT3.runsById,
      allRuns: emptyT3.allRuns,
      stepsByRun: emptyT3.stepsByRun,
      refsByRun: emptyT3.refsByRun,
      storeByKey: emptyT3.storeByKey,
      t3Status: emptyT3.t3.status,
    });
    assert.equal(emptyRes.status, '一致', JSON.stringify(emptyRes.checks, null, 2));
    assert.deepEqual(emptyRes.night.takenIds, []);
    assert.deepEqual(emptyRes.night.precheckExcluded, [{ id: 'only-1', reason: '需要三版视觉挑版' }]);
    assert.equal(emptyRes.night.storeCount, null);
    assert.equal(emptyRes.night.halted, false);

    // 3) extractNightEvidence 直接验证 fails>=3 兜底停班
    const failsOnly = extractNightEvidence({
      parentRun: { runId: 'n-f', version: 2 },
      dateKey: '2026-12-02',
      stepsByRun: new Map([['n-f', []]]),
      storeByKey: new Map([
        ['paios/night/2026-12-02/fails', { key: 'paios/night/2026-12-02/fails', value: 3, rawValue: '3' }],
      ]),
    });
    assert.equal(failsOnly.halted, true);
    assert.equal(failsOnly.haltSource, 'store:fails');
    assert.equal(failsOnly.haltReason, '连续 3 件失败，整晚停下');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('审查返修回归：failed 归 parked、晚到预检覆写 claimed 冲突、skipped 核对 gate.why、缺报告无唯一父运行不误报取活 0 件', async () => {
  const tmp = makeTempDir();
  try {
    const fromMs = Date.parse('2026-12-02T23:00:00+08:00');
    const toMs = Date.parse('2026-12-03T07:00:00+08:00');
    const writeReport = (name, obj) => {
      const p = path.join(tmp, name);
      fs.writeFileSync(p, JSON.stringify(obj));
      return p;
    };
    const mkSummary = (t3, reportComparison) => renderSummary({
      date: '2026-12-02',
      window: { from: formatBeijingIso(fromMs), to: formatBeijingIso(toMs) },
      github: { status: 'ok', repos: [], totals: { commits: 0, openedPrs: 0, mergedPrs: 0 }, hourly: [], errors: [], warnings: [] },
      t3,
      mainChecks: { status: 'ok', byRepo: [], summary: { before: {}, during: {}, after: {}, pairedRepos: [], reposWithActions: 0, reposWithoutActions: 0, reposErrored: 0 } },
      reverts: { status: 'ok', count: 0, prs: [], warnings: [], errors: [], windowFrom: '', windowTo: '', observedUntil: '', observationComplete: true },
      buttonClicks: { status: 'ok', days: [] },
      reportComparison,
    });

    // 1) item-<id> 返回 failed -> 报告 parked 与 counts.parked 一致；
    //    同时覆盖：晚到预检覆写已认领 claimed（a2）、真实预检剔出（a3）、gate.why 核对（s1）
    const d1 = path.join(tmp, 'case1');
    fs.mkdirSync(d1, { recursive: true });
    const db1 = createTempT3Db(
      d1,
      [
        {
          run_id: 'night-r1',
          workflow: 'paios-night',
          version: 3,
          idempotency_key: 'night/2026-12-02/',
          input_json: JSON.stringify({ date: '2026-12-02' }),
          status: 'completed',
          started_at: '2026-12-02T15:00:00.000Z',
          ended_at: '2026-12-02T16:30:00.000Z',
        },
        {
          run_id: 'c-fail',
          workflow: 'paios-dev',
          version: 5,
          idempotency_key: 'dev/night-2026-12-02-fail-1/',
          parent_run_id: 'night-r1',
          parent_wait: 'item-fail-1',
          input_json: JSON.stringify({ id: 'night-2026-12-02-fail-1' }),
          status: 'failed',
          detail: 'step impl-0 threw Error: boom',
          started_at: '2026-12-02T15:02:00.000Z',
          ended_at: '2026-12-02T15:12:00.000Z',
        },
        {
          run_id: 'c-wait-owner',
          workflow: 'paios-dev',
          version: 5,
          idempotency_key: 'dev/night-2026-12-02-a2/',
          parent_run_id: 'night-r1',
          parent_wait: 'item-a2',
          input_json: JSON.stringify({ id: 'night-2026-12-02-a2' }),
          status: 'stopped',
          detail: '', // detail 为空，验证按关联 item-a2 的 reason 识别 waiting-owner
          started_at: '2026-12-02T15:02:00.000Z',
          ended_at: '2026-12-02T15:18:00.000Z',
        },
      ],
      [
        {
          run_id: 'night-r1', name: 'pick-0-0', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:01:00.000Z', ended_at: '2026-12-02T15:01:01.000Z',
          result_json: JSON.stringify({ kind: 'item', item: { id: 'fail-1' }, waitMs: 0, why: '' }),
        },
        {
          run_id: 'night-r1', name: 'pick-1-0', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:01:00.000Z', ended_at: '2026-12-02T15:01:01.000Z',
          result_json: JSON.stringify({ kind: 'item', item: { id: 'a2' }, waitMs: 0, why: '' }),
        },
        {
          run_id: 'night-r1', name: 'gate-fail-1', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:01:05.000Z', ended_at: '2026-12-02T15:01:05.000Z',
          result_json: JSON.stringify({ go: true, why: '', at: '2026-12-02T15:01:05.000Z' }),
        },
        {
          run_id: 'night-r1', name: 'gate-a2', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:01:05.000Z', ended_at: '2026-12-02T15:01:05.000Z',
          result_json: JSON.stringify({ go: true, why: '', at: '2026-12-02T15:01:05.000Z' }),
        },
        {
          run_id: 'night-r1', name: 'item-fail-1/start', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:02:00.000Z', ended_at: '2026-12-02T15:02:00.000Z',
          result_json: JSON.stringify('c-fail'),
        },
        {
          run_id: 'night-r1', name: 'item-fail-1', kind: 'wait', status: 'completed',
          started_at: '2026-12-02T15:02:00.000Z', ended_at: '2026-12-02T15:12:00.000Z',
          result_json: JSON.stringify({ outcome: 'failed', reason: 'step impl-0 threw Error: boom' }),
        },
        {
          run_id: 'night-r1', name: 'after-fail-1', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:12:01.000Z', ended_at: '2026-12-02T15:12:02.000Z',
          result_json: JSON.stringify('2026-12-02T15:12:02.000Z'),
        },
        {
          run_id: 'night-r1', name: 'item-a2/start', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:02:00.000Z', ended_at: '2026-12-02T15:02:00.000Z',
          result_json: JSON.stringify('c-wait-owner'),
        },
        {
          run_id: 'night-r1', name: 'item-a2', kind: 'wait', status: 'completed',
          started_at: '2026-12-02T15:02:00.000Z', ended_at: '2026-12-02T15:18:00.000Z',
          result_json: JSON.stringify({ outcome: 'stopped', reason: '等常浩：需要决定定价' }),
        },
        {
          run_id: 'night-r1', name: 'after-a2', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:18:01.000Z', ended_at: '2026-12-02T15:18:02.000Z',
          result_json: JSON.stringify('2026-12-02T15:18:02.000Z'),
        },
        {
          run_id: 'night-r1', name: 'pick-0-1', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:19:00.000Z', ended_at: '2026-12-02T15:19:01.000Z',
          result_json: JSON.stringify({ kind: 'item', item: { id: 's1' }, waitMs: 0, why: '' }),
        },
        {
          run_id: 'night-r1', name: 'gate-s1', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:19:05.000Z', ended_at: '2026-12-02T15:19:05.000Z',
          result_json: JSON.stringify({ go: false, why: '开关已关', at: '2026-12-02T15:19:05.000Z' }),
        },
        // 两条线都已收尾（结束原因是队列空，排在停班判断之后）
        {
          run_id: 'night-r1', name: 'pick-0-2', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:19:10.000Z', ended_at: '2026-12-02T15:19:11.000Z',
          result_json: JSON.stringify({ kind: 'done', item: null, waitMs: 0, why: '队列空了，待办里也没有满足条件的' }),
        },
        {
          run_id: 'night-r1', name: 'pick-1-1', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:19:12.000Z', ended_at: '2026-12-02T15:19:13.000Z',
          result_json: JSON.stringify({ kind: 'done', item: null, waitMs: 0, why: '队列空了，待办里也没有满足条件的' }),
        },
      ],
      [
        { key: 'paios/night/2026-12-02/claimed/fail-1', value: 'lane 0' },
        // 预检晚到覆写了已认领并执行的 a2
        { key: 'paios/night/2026-12-02/claimed/a2', value: '预检剔出：需要本人确认' },
        { key: 'paios/night/2026-12-02/claimed/s1', value: 'lane 0' },
        // 真正被睡前预检剔出、未进入夜班执行的 a3
        { key: 'paios/night/2026-12-02/claimed/a3', value: '预检剔出：需要三版挑版' },
        { key: 'paios/night/2026-12-02/count', value: 3 },
        { key: 'paios/night/2026-12-02/settled/fail-1', value: 'fail' },
        { key: 'paios/night/2026-12-02/settled/a2', value: 'ok' },
      ],
    );
    const t3_1 = readT3WorkflowRuns({ dbPath: db1, fromMs, toMs });
    const cmp1 = (rep) => compareWithReport({
      reportPath: writeReport(`r1-${Math.random().toString(36).slice(2)}.json`, rep),
      dateKey: '2026-12-02',
      fromMs,
      toMs,
      mergedPrList: [],
      runsById: t3_1.runsById,
      allRuns: t3_1.allRuns,
      stepsByRun: t3_1.stepsByRun,
      refsByRun: t3_1.refsByRun,
      storeByKey: t3_1.storeByKey,
      t3Status: t3_1.t3.status,
    });

    // 1A) 正常报告：failed -> parked，item reason -> waiting-owner，s1 reason 与 gate.why 一致，a2 晚到覆写不误算剔出且 count 一致
    const ok1 = await cmp1({
      date: '2026-12-02',
      runId: 'night-r1',
      items: [
        { id: 'fail-1', status: 'parked', prUrl: '', reason: 'step impl-0 threw Error: boom' },
        { id: 'a2', status: 'waiting-owner', prUrl: '', reason: '等常浩：需要决定定价' },
        { id: 's1', status: 'skipped', prUrl: '', reason: '开关已关' },
      ],
      counts: { merged: 0, parked: 1, waitingOwner: 1, skipped: 1 },
    });
    assert.equal(ok1.status, '一致', JSON.stringify(ok1.checks, null, 2));
    assert.deepEqual(ok1.night.takenIds, ['fail-1', 'a2', 's1']);
    assert.deepEqual(ok1.night.precheckExcluded, [{ id: 'a3', reason: '需要三版挑版' }]);
    assert.equal(ok1.night.precheckOverwrites.length, 1);
    assert.equal(ok1.night.precheckOverwrites[0].id, 'a2');
    assert.ok(ok1.night.precheckOverwrites[0].sources.includes('pick'));
    assert.ok(ok1.night.precheckOverwrites[0].sources.includes('item'));
    assert.ok(ok1.night.precheckOverwrites[0].sources.includes('after'));
    const sum1 = mkSummary(t3_1.t3, ok1);
    assert.match(sum1, /预检覆写冲突：1 件已由夜班取活执行，晚到预检覆写 claimed（a2（晚到预检：需要本人确认））/);
    assert.match(sum1, /睡前预检剔出：1 件（a3（需要三版挑版））/);

    // 1B) 跳过原因反例：gate-s1 为「开关已关」，报告篡改为「因主干异常停班」-> 必须判不一致（且不误报漏报 skipped）
    const badSkipReason = await cmp1({
      date: '2026-12-02',
      runId: 'night-r1',
      items: [
        { id: 'fail-1', status: 'parked', prUrl: '', reason: 'step impl-0 threw Error: boom' },
        { id: 'a2', status: 'waiting-owner', prUrl: '', reason: '等常浩：需要决定定价' },
        { id: 's1', status: 'skipped', prUrl: '', reason: '因主干异常停班' },
      ],
      counts: { merged: 0, parked: 1, waitingOwner: 1, skipped: 1 },
    });
    assert.equal(badSkipReason.status, '不一致');
    assert.ok(badSkipReason.checks.some(c => c.target === 's1 (skipped)' && c.status === '不一致' && /开关已关.*因主干异常停班/.test(c.detail)));
    assert.ok(!badSkipReason.checks.some(c => c.target === '漏报 skipped (s1)'), '报告已列 s1 为 skipped，不应误报漏报');
    assert.ok(badSkipReason.checks.some(c => c.target === 'counts.skipped' && c.status === '不一致'));

    // 1C) 跳过原因反例：gate-s1 有 why，报告漏填 reason -> 必须判不一致
    const emptySkipReason = await cmp1({
      date: '2026-12-02',
      runId: 'night-r1',
      items: [
        { id: 'fail-1', status: 'parked', prUrl: '', reason: 'step impl-0 threw Error: boom' },
        { id: 'a2', status: 'waiting-owner', prUrl: '', reason: '等常浩：需要决定定价' },
        { id: 's1', status: 'skipped', prUrl: '', reason: '' },
      ],
      counts: { merged: 0, parked: 1, waitingOwner: 1, skipped: 1 },
    });
    assert.equal(emptySkipReason.status, '不一致');
    assert.ok(emptySkipReason.checks.some(c => c.target === 's1 (skipped)' && c.status === '不一致' && /缺少对应的 reason/.test(c.detail)));

    // 1D) failed 子运行若被报告误标为 waiting-owner -> 判不一致
    const badFailStatus = await cmp1({
      date: '2026-12-02',
      runId: 'night-r1',
      items: [
        { id: 'fail-1', status: 'waiting-owner', prUrl: '', reason: 'step impl-0 threw Error: boom' },
        { id: 'a2', status: 'waiting-owner', prUrl: '', reason: '等常浩：需要决定定价' },
        { id: 's1', status: 'skipped', prUrl: '', reason: '开关已关' },
      ],
      counts: { merged: 0, parked: 0, waitingOwner: 2, skipped: 1 },
    });
    assert.equal(badFailStatus.status, '不一致');
    assert.ok(badFailStatus.checks.some(c => c.target.includes('fail-1') && c.status === '不一致'));
    assert.ok(badFailStatus.checks.some(c => c.target === 'counts.parked' && c.status === '不一致'));

    // 2) 子运行与父运行 item-<id> 终态冲突（子运行 completed 但 item 返回 failed）-> 必须判不一致
    const dConflict = path.join(tmp, 'conflict');
    fs.mkdirSync(dConflict, { recursive: true });
    const dbConflict = createTempT3Db(
      dConflict,
      [
        {
          run_id: 'night-cf', workflow: 'paios-night', version: 3, idempotency_key: 'night/2026-12-02/',
          input_json: JSON.stringify({ date: '2026-12-02' }), status: 'completed',
          started_at: '2026-12-02T15:00:00.000Z', ended_at: '2026-12-02T15:30:00.000Z',
        },
        {
          run_id: 'cf-c1', workflow: 'paios-dev', version: 5, idempotency_key: 'dev/night-2026-12-02-x1/',
          parent_run_id: 'night-cf', parent_wait: 'item-x1', status: 'completed',
          result_json: JSON.stringify({ prUrl: 'https://github.com/org/app/pull/77', merged: '已合并' }),
          started_at: '2026-12-02T15:02:00.000Z', ended_at: '2026-12-02T15:10:00.000Z',
        },
      ],
      [
        {
          run_id: 'night-cf', name: 'item-x1', kind: 'wait', status: 'completed',
          started_at: '2026-12-02T15:02:00.000Z', ended_at: '2026-12-02T15:10:00.000Z',
          result_json: JSON.stringify({ outcome: 'failed', reason: 'timeout' }),
        },
      ],
    );
    const t3Cf = readT3WorkflowRuns({ dbPath: dbConflict, fromMs, toMs });
    const cfRes = await compareWithReport({
      reportPath: writeReport('cf.json', {
        date: '2026-12-02', runId: 'night-cf',
        items: [{ id: 'x1', status: 'parked', prUrl: '', reason: 'timeout' }],
        counts: { merged: 0, parked: 1, waitingOwner: 0, skipped: 0 },
      }),
      dateKey: '2026-12-02', fromMs, toMs, mergedPrList: [],
      runsById: t3Cf.runsById, allRuns: t3Cf.allRuns, stepsByRun: t3Cf.stepsByRun, refsByRun: t3Cf.refsByRun,
      storeByKey: t3Cf.storeByKey, t3Status: t3Cf.t3.status,
    });
    assert.equal(cfRes.status, '不一致');
    assert.ok(cfRes.checks.some(c => /终态口径冲突/.test(c.detail)));

    // 3) 缺报告且找不到唯一父运行（0 个或 2 个父运行）：
    //    3A) 0 个父运行 + store 已有 claimed/k1 与 count=1 -> 展示可确认当日认领并标明无法归属，绝不显示「取活 0 件」
    const dNoParent = path.join(tmp, 'no-parent-store');
    fs.mkdirSync(dNoParent, { recursive: true });
    const dbNoParent = createTempT3Db(
      dNoParent,
      [],
      [],
      [
        { key: 'paios/night/2026-12-02/claimed/k1', value: 'lane 0' },
        { key: 'paios/night/2026-12-02/count', value: 1 },
      ],
    );
    const t3Np = readT3WorkflowRuns({ dbPath: dbNoParent, fromMs, toMs });
    const npRes = await compareWithReport({
      reportPath: path.join(tmp, 'missing-1.json'),
      dateKey: '2026-12-02', fromMs, toMs, mergedPrList: [],
      runsById: t3Np.runsById, allRuns: t3Np.allRuns, stepsByRun: t3Np.stepsByRun, refsByRun: t3Np.refsByRun,
      storeByKey: t3Np.storeByKey, t3Status: t3Np.t3.status,
    });
    assert.equal(npRes.status, '无报告');
    assert.equal(npRes.night.attributionStatus, 'missing');
    assert.equal(npRes.night.takenScope, 'store-unattributed');
    assert.deepEqual(npRes.night.takenIds, ['k1']);
    assert.equal(npRes.night.storeCount, 1);
    const sumNp = mkSummary(t3Np.t3, npRes);
    assert.doesNotMatch(sumNp, /取活 0 件/);
    assert.match(sumNp, /未找到当日 paios-night 父运行，无法归属单次运行步骤/);
    assert.match(sumNp, /已确认当日认领 1 件（k1），store 计数 1/);

    //    3B) 2 个同名日期父运行（无法唯一归属）+ store 有 claimed/k1 与 count=1 -> 标明多父运行无法唯一归属
    const dMultiParent = path.join(tmp, 'multi-parent-store');
    fs.mkdirSync(dMultiParent, { recursive: true });
    const dbMultiParent = createTempT3Db(
      dMultiParent,
      [
        {
          run_id: 'night-m1', workflow: 'paios-night', version: 3, idempotency_key: 'night/2026-12-02/',
          input_json: JSON.stringify({ date: '2026-12-02' }), status: 'stopped',
          started_at: '2026-12-02T15:00:00.000Z', ended_at: '2026-12-02T15:10:00.000Z',
        },
        {
          run_id: 'night-m2', workflow: 'paios-night', version: 3, idempotency_key: 'night/2026-12-02/',
          input_json: JSON.stringify({ date: '2026-12-02' }), status: 'completed',
          started_at: '2026-12-02T15:20:00.000Z', ended_at: '2026-12-02T16:00:00.000Z',
        },
      ],
      [],
      [
        { key: 'paios/night/2026-12-02/claimed/k1', value: 'lane 0' },
        { key: 'paios/night/2026-12-02/count', value: 1 },
      ],
    );
    const t3Mp = readT3WorkflowRuns({ dbPath: dbMultiParent, fromMs, toMs });
    const mpRes = await compareWithReport({
      reportPath: path.join(tmp, 'missing-2.json'),
      dateKey: '2026-12-02', fromMs, toMs, mergedPrList: [],
      runsById: t3Mp.runsById, allRuns: t3Mp.allRuns, stepsByRun: t3Mp.stepsByRun, refsByRun: t3Mp.refsByRun,
      storeByKey: t3Mp.storeByKey, t3Status: t3Mp.t3.status,
    });
    assert.equal(mpRes.status, '无报告');
    assert.equal(mpRes.night.attributionStatus, 'ambiguous');
    assert.equal(mpRes.night.parentMatchCount, 2);
    assert.equal(mpRes.night.takenScope, 'store-unattributed');
    assert.deepEqual(mpRes.night.takenIds, ['k1']);
    const sumMp = mkSummary(t3Mp.t3, mpRes);
    assert.doesNotMatch(sumMp, /取活 0 件/);
    assert.match(sumMp, /当日存在 2 个 paios-night 父运行，无法唯一归属单次运行/);
    assert.match(sumMp, /已确认当日认领 1 件（k1），store 计数 1/);

    //    3C) 0 个父运行 + store 只有 count=1 无 claimed -> 明确标「取活未知」，绝不显示「取活 0 件」
    const dCountOnly = path.join(tmp, 'count-only-store');
    fs.mkdirSync(dCountOnly, { recursive: true });
    const dbCountOnly = createTempT3Db(
      dCountOnly,
      [],
      [],
      [{ key: 'paios/night/2026-12-02/count', value: 1 }],
    );
    const t3Co = readT3WorkflowRuns({ dbPath: dbCountOnly, fromMs, toMs });
    const coRes = await compareWithReport({
      reportPath: path.join(tmp, 'missing-3.json'),
      dateKey: '2026-12-02', fromMs, toMs, mergedPrList: [],
      runsById: t3Co.runsById, allRuns: t3Co.allRuns, stepsByRun: t3Co.stepsByRun, refsByRun: t3Co.refsByRun,
      storeByKey: t3Co.storeByKey, t3Status: t3Co.t3.status,
    });
    assert.equal(coRes.status, '无报告');
    assert.equal(coRes.night.takenScope, 'unknown');
    assert.deepEqual(coRes.night.takenIds, []);
    const sumCo = mkSummary(t3Co.t3, coRes);
    assert.doesNotMatch(sumCo, /取活 0 件/);
    assert.match(sumCo, /取活未知，store 计数 1/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('二轮审查返修（1）：失败/未完成 pick、仅初始化步骤或仅等待步骤不构成取活与未停班证据，空报告必拒且标未知', async () => {
  const tmp = makeTempDir();
  try {
    const fromMs = Date.parse('2026-12-02T23:00:00+08:00');
    const toMs = Date.parse('2026-12-03T07:00:00+08:00');
    const writeReport = (name, obj) => {
      const p = path.join(tmp, name);
      fs.writeFileSync(p, JSON.stringify(obj));
      return p;
    };
    const mkSummary = (t3, reportComparison) => renderSummary({
      date: '2026-12-02',
      window: { from: formatBeijingIso(fromMs), to: formatBeijingIso(toMs) },
      github: { status: 'ok', repos: [], totals: { commits: 0, openedPrs: 0, mergedPrs: 0 }, hourly: [], errors: [], warnings: [] },
      t3,
      mainChecks: { status: 'ok', byRepo: [], summary: { before: {}, during: {}, after: {}, pairedRepos: [], reposWithActions: 0, reposWithoutActions: 0, reposErrored: 0 } },
      reverts: { status: 'ok', count: 0, prs: [], warnings: [], errors: [], windowFrom: '', windowTo: '', observedUntil: '', observationComplete: true },
      buttonClicks: { status: 'ok', days: [] },
      reportComparison,
    });

    // 1A) 仅初始化步骤（caffeinate + mark-current）尚未产出任何 pick 结果
    const dInit = path.join(tmp, 'init-only');
    fs.mkdirSync(dInit, { recursive: true });
    const dbInit = createTempT3Db(
      dInit,
      [
        {
          run_id: 'night-init', workflow: 'paios-night', version: 3, idempotency_key: 'night/2026-12-02/',
          input_json: JSON.stringify({ date: '2026-12-02' }), status: 'completed',
          started_at: '2026-12-02T15:00:00.000Z', ended_at: '2026-12-02T15:01:00.000Z',
        },
      ],
      [
        {
          run_id: 'night-init', name: 'caffeinate', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:00:01.000Z', ended_at: '2026-12-02T15:00:02.000Z', result_json: '30000',
        },
        {
          run_id: 'night-init', name: 'mark-current', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:00:02.000Z', ended_at: '2026-12-02T15:00:03.000Z', result_json: 'null',
        },
      ],
      [],
    );
    const t3Init = readT3WorkflowRuns({ dbPath: dbInit, fromMs, toMs });
    // 空报告（即使省略 counts.skipped）也必须判不一致；声明 halted:false 也必须判不一致
    const initEmptyRes = await compareWithReport({
      reportPath: writeReport('init-empty.json', {
        date: '2026-12-02', runId: 'night-init', halted: false,
        items: [], counts: { merged: 0, parked: 0 },
      }),
      dateKey: '2026-12-02', fromMs, toMs, mergedPrList: [],
      runsById: t3Init.runsById, allRuns: t3Init.allRuns, stepsByRun: t3Init.stepsByRun, refsByRun: t3Init.refsByRun,
      storeByKey: t3Init.storeByKey, t3Status: t3Init.t3.status,
    });
    assert.equal(initEmptyRes.status, '不一致');
    assert.equal(initEmptyRes.night.hasTakeEvidence, false);
    assert.equal(initEmptyRes.night.takenScope, 'unknown');
    assert.equal(initEmptyRes.night.hasHaltEvidence, false);
    assert.equal(initEmptyRes.night.haltStatus, 'unknown');
    assert.equal(initEmptyRes.night.halted, null);
    assert.ok(initEmptyRes.checks.some(c => c.target === 'night.take' && c.status === '不一致'));
    assert.ok(initEmptyRes.checks.some(c => c.target === 'night.halt' && c.status === '不一致'));
    const initSum = mkSummary(t3Init.t3, initEmptyRes);
    assert.match(initSum, /取活未知/);
    assert.match(initSum, /停班状态：未知/);
    assert.doesNotMatch(initSum, /停班状态：未停班/);

    // 1B) 失败/未完成的 pick-0-0（无事务 pick 记录）-> 同样拒给空报告通过，且不显示未停班
    const dFailPick = path.join(tmp, 'failed-pick');
    fs.mkdirSync(dFailPick, { recursive: true });
    const dbFailPick = createTempT3Db(
      dFailPick,
      [
        {
          run_id: 'night-fp', workflow: 'paios-night', version: 3, idempotency_key: 'night/2026-12-02/',
          input_json: JSON.stringify({ date: '2026-12-02' }), status: 'failed',
          started_at: '2026-12-02T15:00:00.000Z', ended_at: '2026-12-02T15:01:00.000Z',
        },
      ],
      [
        {
          run_id: 'night-fp', name: 'pick-0-0', kind: 'step', status: 'failed',
          started_at: '2026-12-02T15:00:10.000Z', ended_at: '2026-12-02T15:00:20.000Z', result_json: null,
        },
      ],
      [],
    );
    const t3Fp = readT3WorkflowRuns({ dbPath: dbFailPick, fromMs, toMs });
    const fpRes = await compareWithReport({
      reportPath: writeReport('fp-empty.json', {
        date: '2026-12-02', runId: 'night-fp',
        items: [], counts: { merged: 0, parked: 0, waitingOwner: 0, skipped: 0 },
      }),
      dateKey: '2026-12-02', fromMs, toMs, mergedPrList: [],
      runsById: t3Fp.runsById, allRuns: t3Fp.allRuns, stepsByRun: t3Fp.stepsByRun, refsByRun: t3Fp.refsByRun,
      storeByKey: t3Fp.storeByKey, t3Status: t3Fp.t3.status,
    });
    assert.equal(fpRes.status, '不一致');
    assert.equal(fpRes.night.hasTakeEvidence, false);
    assert.equal(fpRes.night.takenScope, 'unknown');
    assert.equal(fpRes.night.haltStatus, 'unknown');
    assert.equal(fpRes.night.halted, null);
    assert.ok(fpRes.checks.some(c => c.target === 'night.take' && c.status === '不一致'));
    assert.ok(fpRes.checks.some(c => c.target === 'counts.skipped' && c.status === '不一致'));
    const fpSum = mkSummary(t3Fp.t3, fpRes);
    assert.match(fpSum, /停班状态：未知/);
    assert.doesNotMatch(fpSum, /停班状态：未停班/);

    // 1C) 仅有等待步骤（pick-0-0 kind=wait + wait-0-0）或仅单线 done -> 仍不足以证明 0 件取活与未停班
    const dWaitOnly = path.join(tmp, 'wait-only');
    fs.mkdirSync(dWaitOnly, { recursive: true });
    const dbWaitOnly = createTempT3Db(
      dWaitOnly,
      [
        {
          run_id: 'night-wo', workflow: 'paios-night', version: 3, idempotency_key: 'night/2026-12-02/',
          input_json: JSON.stringify({ date: '2026-12-02' }), status: 'waiting',
          started_at: '2026-12-02T15:00:00.000Z',
        },
      ],
      [
        {
          run_id: 'night-wo', name: 'pick-0-0', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:00:05.000Z', ended_at: '2026-12-02T15:00:06.000Z',
          result_json: JSON.stringify({ kind: 'wait', item: null, waitMs: 600_000, why: '可用的执行方不到两家' }),
        },
        {
          run_id: 'night-wo', name: 'wait-0-0', kind: 'sleep', status: 'waiting',
          started_at: '2026-12-02T15:00:06.000Z', ended_at: null,
        },
      ],
      [],
    );
    const t3Wo = readT3WorkflowRuns({ dbPath: dbWaitOnly, fromMs, toMs });
    const woRes = await compareWithReport({
      reportPath: writeReport('wo-empty.json', {
        date: '2026-12-02', runId: 'night-wo',
        items: [], counts: { merged: 0, parked: 0, waitingOwner: 0, skipped: 0 },
      }),
      dateKey: '2026-12-02', fromMs, toMs, mergedPrList: [],
      runsById: t3Wo.runsById, allRuns: t3Wo.allRuns, stepsByRun: t3Wo.stepsByRun, refsByRun: t3Wo.refsByRun,
      storeByKey: t3Wo.storeByKey, t3Status: t3Wo.t3.status,
    });
    assert.equal(woRes.status, '不一致');
    assert.equal(woRes.night.hasTakeEvidence, false);
    assert.equal(woRes.night.haltStatus, 'unknown');
    assert.equal(woRes.night.halted, null);

    // 1D) 取活与停班独立核实：仅有 caffeinate + 可归属 store:halt -> 停班已核实(true)，取活仍未知且空报告仍被拒绝
    const dHaltOnly = path.join(tmp, 'halt-no-take');
    fs.mkdirSync(dHaltOnly, { recursive: true });
    const dbHaltOnly = createTempT3Db(
      dHaltOnly,
      [
        {
          run_id: 'night-ho', workflow: 'paios-night', version: 3, idempotency_key: 'night/2026-12-02/',
          input_json: JSON.stringify({ date: '2026-12-02' }), status: 'failed',
          started_at: '2026-12-02T15:00:00.000Z', ended_at: '2026-12-02T15:01:00.000Z',
        },
      ],
      [
        {
          run_id: 'night-ho', name: 'caffeinate', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:00:01.000Z', ended_at: '2026-12-02T15:00:02.000Z', result_json: '30000',
        },
      ],
      [{ key: 'paios/night/2026-12-02/halt', value: '主干检查结果不明' }],
    );
    const t3Ho = readT3WorkflowRuns({ dbPath: dbHaltOnly, fromMs, toMs });
    const hoRes = await compareWithReport({
      reportPath: writeReport('ho-empty.json', {
        date: '2026-12-02', runId: 'night-ho', halted: true, haltReason: '主干检查结果不明',
        items: [], counts: { merged: 0, parked: 0 },
      }),
      dateKey: '2026-12-02', fromMs, toMs, mergedPrList: [],
      runsById: t3Ho.runsById, allRuns: t3Ho.allRuns, stepsByRun: t3Ho.stepsByRun, refsByRun: t3Ho.refsByRun,
      storeByKey: t3Ho.storeByKey, t3Status: t3Ho.t3.status,
    });
    assert.equal(hoRes.status, '不一致');
    assert.equal(hoRes.night.hasTakeEvidence, false);
    assert.equal(hoRes.night.takenScope, 'unknown');
    assert.equal(hoRes.night.hasHaltEvidence, true);
    assert.equal(hoRes.night.haltStatus, 'halted');
    assert.equal(hoRes.night.halted, true);
    assert.ok(hoRes.checks.some(c => c.target === 'night.halt' && c.status === '一致'));
    assert.ok(hoRes.checks.some(c => c.target === 'night.take' && c.status === '不一致'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('二轮审查返修（2）：同日多父运行选中单班时隔离日期级 claimed/count/halt，不跨班误报漏报或串扰停班', async () => {
  const tmp = makeTempDir();
  try {
    const fromMs = Date.parse('2026-12-02T23:00:00+08:00');
    const toMs = Date.parse('2026-12-03T07:00:00+08:00');
    const writeReport = (name, obj) => {
      const p = path.join(tmp, name);
      fs.writeFileSync(p, JSON.stringify(obj));
      return p;
    };
    const haltReason = 'repo#2 合并后主干检查结果不明（最后读到：pending）';

    const dbPath = createTempT3Db(
      tmp,
      [
        // 第一班 night-a：正常取 a1 合并后双线队列空正常收工，未停班
        {
          run_id: 'night-a', workflow: 'paios-night', version: 3, idempotency_key: 'night/2026-12-02/',
          input_json: JSON.stringify({ date: '2026-12-02' }), status: 'completed',
          started_at: '2026-12-02T15:00:00.000Z', ended_at: '2026-12-02T15:30:00.000Z',
        },
        {
          run_id: 'child-a1', workflow: 'paios-dev', version: 5, idempotency_key: 'dev/night-2026-12-02-a1/',
          parent_run_id: 'night-a', parent_wait: 'item-a1', input_json: JSON.stringify({ id: 'night-2026-12-02-a1' }),
          status: 'completed', result_json: JSON.stringify({ prUrl: 'https://github.com/org/repo/pull/1', merged: '已合并' }),
          started_at: '2026-12-02T15:02:00.000Z', ended_at: '2026-12-02T15:20:00.000Z',
        },
        // 同日第二班 night-b：取 b1 后主干检查不明触发停班，双线因停班结束
        {
          run_id: 'night-b', workflow: 'paios-night', version: 3, idempotency_key: 'night/2026-12-02/rerun',
          input_json: JSON.stringify({ date: '2026-12-02' }), status: 'completed',
          started_at: '2026-12-02T16:00:00.000Z', ended_at: '2026-12-02T16:40:00.000Z',
        },
        {
          run_id: 'child-b1', workflow: 'paios-dev', version: 5, idempotency_key: 'dev/night-2026-12-02-b1/',
          parent_run_id: 'night-b', parent_wait: 'item-b1', input_json: JSON.stringify({ id: 'night-2026-12-02-b1' }),
          status: 'completed',
          result_json: JSON.stringify({ prUrl: 'https://github.com/org/repo/pull/2', merged: `已合并，但${haltReason}，夜班已停班` }),
          started_at: '2026-12-02T16:02:00.000Z', ended_at: '2026-12-02T16:25:00.000Z',
        },
      ],
      [
        // night-a 步骤
        {
          run_id: 'night-a', name: 'pick-0-0', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:01:00.000Z', ended_at: '2026-12-02T15:01:02.000Z',
          result_json: JSON.stringify({ kind: 'item', item: { id: 'a1' }, waitMs: 0, why: '' }),
        },
        {
          run_id: 'night-a', name: 'gate-a1', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:01:05.000Z', ended_at: '2026-12-02T15:01:05.000Z',
          result_json: JSON.stringify({ go: true, why: '', at: '2026-12-02T15:01:05.000Z' }),
        },
        {
          run_id: 'night-a', name: 'item-a1/start', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:02:00.000Z', ended_at: '2026-12-02T15:02:00.000Z', result_json: JSON.stringify('child-a1'),
        },
        {
          run_id: 'night-a', name: 'item-a1', kind: 'wait', status: 'completed',
          started_at: '2026-12-02T15:02:00.000Z', ended_at: '2026-12-02T15:20:00.000Z',
          result_json: JSON.stringify({ outcome: 'completed', value: { prUrl: 'https://github.com/org/repo/pull/1', merged: '已合并' } }),
        },
        {
          run_id: 'night-a', name: 'after-a1', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:20:01.000Z', ended_at: '2026-12-02T15:20:02.000Z', result_json: JSON.stringify('2026-12-02T15:20:02.000Z'),
        },
        {
          run_id: 'night-a', name: 'pick-0-1', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:20:05.000Z', ended_at: '2026-12-02T15:20:06.000Z',
          result_json: JSON.stringify({ kind: 'done', item: null, waitMs: 0, why: '队列空了，待办里也没有满足条件的' }),
        },
        {
          run_id: 'night-a', name: 'pick-1-0', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:01:02.000Z', ended_at: '2026-12-02T15:01:03.000Z',
          result_json: JSON.stringify({ kind: 'done', item: null, waitMs: 0, why: '队列空了，待办里也没有满足条件的' }),
        },
        // night-b 步骤
        {
          run_id: 'night-b', name: 'pick-0-0', kind: 'step', status: 'completed',
          started_at: '2026-12-02T16:01:00.000Z', ended_at: '2026-12-02T16:01:02.000Z',
          result_json: JSON.stringify({ kind: 'item', item: { id: 'b1' }, waitMs: 0, why: '' }),
        },
        {
          run_id: 'night-b', name: 'gate-b1', kind: 'step', status: 'completed',
          started_at: '2026-12-02T16:01:05.000Z', ended_at: '2026-12-02T16:01:05.000Z',
          result_json: JSON.stringify({ go: true, why: '', at: '2026-12-02T16:01:05.000Z' }),
        },
        {
          run_id: 'night-b', name: 'item-b1/start', kind: 'step', status: 'completed',
          started_at: '2026-12-02T16:02:00.000Z', ended_at: '2026-12-02T16:02:00.000Z', result_json: JSON.stringify('child-b1'),
        },
        {
          run_id: 'night-b', name: 'item-b1', kind: 'wait', status: 'completed',
          started_at: '2026-12-02T16:02:00.000Z', ended_at: '2026-12-02T16:25:00.000Z',
          result_json: JSON.stringify({ outcome: 'completed', value: { prUrl: 'https://github.com/org/repo/pull/2', merged: `已合并，但${haltReason}，夜班已停班` } }),
        },
        {
          run_id: 'night-b', name: 'after-b1', kind: 'step', status: 'completed',
          started_at: '2026-12-02T16:25:01.000Z', ended_at: '2026-12-02T16:25:02.000Z', result_json: JSON.stringify('2026-12-02T16:25:02.000Z'),
        },
        {
          run_id: 'night-b', name: 'pick-0-1', kind: 'step', status: 'completed',
          started_at: '2026-12-02T16:25:05.000Z', ended_at: '2026-12-02T16:25:06.000Z',
          result_json: JSON.stringify({ kind: 'done', item: null, waitMs: 0, why: `已停班：${haltReason}` }),
        },
        {
          run_id: 'night-b', name: 'pick-1-0', kind: 'step', status: 'completed',
          started_at: '2026-12-02T16:01:02.000Z', ended_at: '2026-12-02T16:01:03.000Z',
          result_json: JSON.stringify({ kind: 'done', item: null, waitMs: 0, why: '队列空了，待办里也没有满足条件的' }),
        },
        {
          run_id: 'child-b1', name: 'main-halt-unknown', kind: 'step', status: 'completed',
          started_at: '2026-12-02T16:24:00.000Z', ended_at: '2026-12-02T16:24:01.000Z', result_json: 'null',
        },
      ],
      [
        // 同日共享日期级 store 记录（两班共用 count=2、两班各自的 claimed 与 night-b 写入的 halt）
        { key: 'paios/night/2026-12-02/claimed/a1', value: 'lane 0' },
        { key: 'paios/night/2026-12-02/claimed/b1', value: 'lane 0' },
        { key: 'paios/night/2026-12-02/pick/night-a/0-0', value: JSON.stringify({ kind: 'item', item: { id: 'a1' }, waitMs: 0, why: '' }) },
        { key: 'paios/night/2026-12-02/pick/night-b/0-0', value: JSON.stringify({ kind: 'item', item: { id: 'b1' }, waitMs: 0, why: '' }) },
        { key: 'paios/night/2026-12-02/count', value: 2 },
        { key: 'paios/night/2026-12-02/halt', value: haltReason },
        { key: 'paios/night/2026-12-02/settled/a1', value: 'ok' },
        { key: 'paios/night/2026-12-02/settled/b1', value: 'ok' },
      ],
    );
    const t3 = readT3WorkflowRuns({ dbPath, fromMs, toMs });
    const mergedPrList = [
      { url: 'https://github.com/org/repo/pull/1', mergedAt: '2026-12-02T15:19:00Z', mergedAtBeijing: '2026-12-02 23:19:00' },
      { url: 'https://github.com/org/repo/pull/2', mergedAt: '2026-12-02T16:24:00Z', mergedAtBeijing: '2026-12-03 00:24:00' },
    ];

    // 2A) 核对第一班 night-a：必须判一致，不把 night-b 的 b1 当漏报，不把全日 count=2 判错，不把 night-b 的 halt 归到 night-a
    const resA = await compareWithReport({
      reportPath: writeReport('night-a.json', {
        date: '2026-12-02', runId: 'night-a', halted: false,
        items: [{ id: 'a1', status: 'merged', prUrl: 'https://github.com/org/repo/pull/1', reason: '' }],
        counts: { merged: 1, parked: 0, waitingOwner: 0, skipped: 0 },
      }),
      dateKey: '2026-12-02', fromMs, toMs, mergedPrList,
      runsById: t3.runsById, allRuns: t3.allRuns, stepsByRun: t3.stepsByRun, refsByRun: t3.refsByRun,
      storeByKey: t3.storeByKey, t3Status: t3.t3.status,
    });
    assert.equal(resA.status, '一致', JSON.stringify(resA.checks, null, 2));
    assert.equal(resA.night.dateStoreAttributed, false);
    assert.deepEqual(resA.night.takenIds, ['a1']);
    assert.equal(resA.night.haltStatus, 'not-halted');
    assert.equal(resA.night.halted, false);
    assert.ok(!resA.checks.some(c => c.target === '漏报已取条目 (b1)'));
    assert.ok(!resA.checks.some(c => c.target === 'night.count'));
    assert.ok(resA.checks.some(c => c.target === 'night.halt' && c.status === '一致'));

    // 2B) 核对第二班 night-b：必须判一致，自身步骤检出停班，不把 night-a 的 a1 当漏报
    const resB = await compareWithReport({
      reportPath: writeReport('night-b.json', {
        date: '2026-12-02', runId: 'night-b', halted: true, haltReason,
        items: [{ id: 'b1', status: 'merged', prUrl: 'https://github.com/org/repo/pull/2', reason: `已合并，但${haltReason}，夜班已停班` }],
        counts: { merged: 1, parked: 0, waitingOwner: 0, skipped: 0 },
      }),
      dateKey: '2026-12-02', fromMs, toMs, mergedPrList,
      runsById: t3.runsById, allRuns: t3.allRuns, stepsByRun: t3.stepsByRun, refsByRun: t3.refsByRun,
      storeByKey: t3.storeByKey, t3Status: t3.t3.status,
    });
    assert.equal(resB.status, '一致', JSON.stringify(resB.checks, null, 2));
    assert.equal(resB.night.dateStoreAttributed, false);
    assert.deepEqual(resB.night.takenIds, ['b1']);
    assert.equal(resB.night.haltStatus, 'halted');
    assert.equal(resB.night.halted, true);
    assert.equal(resB.night.haltReason, haltReason);
    assert.equal(resB.night.haltSource, 'step:pick');
    assert.ok(!resB.checks.some(c => c.target === '漏报已取条目 (a1)'));

    // 2C) 同日多父运行下，若某班缺少双线 done 收尾步骤且日期级 store 有 halt，停班状态必须标 unknown（不盲目判停也不放行 halted:false）
    const stepsWithoutDone = new Map(t3.stepsByRun);
    stepsWithoutDone.set(
      'night-a',
      (t3.stepsByRun.get('night-a') ?? []).filter(s => s.name !== 'pick-0-1' && s.name !== 'pick-1-0'),
    );
    const resAAmbiguousHalt = await compareWithReport({
      reportPath: writeReport('night-a-unknown-halt.json', {
        date: '2026-12-02', runId: 'night-a', halted: false,
        items: [{ id: 'a1', status: 'merged', prUrl: 'https://github.com/org/repo/pull/1', reason: '' }],
        counts: { merged: 1, parked: 0, waitingOwner: 0, skipped: 0 },
      }),
      dateKey: '2026-12-02', fromMs, toMs, mergedPrList,
      runsById: t3.runsById, allRuns: t3.allRuns, stepsByRun: stepsWithoutDone, refsByRun: t3.refsByRun,
      storeByKey: t3.storeByKey, t3Status: t3.t3.status,
    });
    assert.equal(resAAmbiguousHalt.status, '不一致');
    assert.equal(resAAmbiguousHalt.night.haltStatus, 'unknown');
    assert.equal(resAAmbiguousHalt.night.halted, null);
    assert.ok(resAAmbiguousHalt.checks.some(c => c.target === 'night.halt' && c.status === '不一致' && /未知/.test(c.detail)));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('二轮审查返修（3）：第 3 版认领事务键 pick/<runId>/<线>-<轮> 在 pick 步骤未落库前识别晚到预检覆写，不误算剔出', async () => {
  const tmp = makeTempDir();
  try {
    const fromMs = Date.parse('2026-12-02T23:00:00+08:00');
    const toMs = Date.parse('2026-12-03T07:00:00+08:00');
    const writeReport = (name, obj) => {
      const p = path.join(tmp, name);
      fs.writeFileSync(p, JSON.stringify(obj));
      return p;
    };

    // 3A) pick-0-0 尚未落库（status=running, result_json=null），无 gate/item/after/child/settled，
    //     仅事务内写入了 pick/night-txn/0-0，随后晚到预检覆写了 claimed/txn-1
    const d1 = path.join(tmp, 'txn-running');
    fs.mkdirSync(d1, { recursive: true });
    const db1 = createTempT3Db(
      d1,
      [
        {
          run_id: 'night-txn', workflow: 'paios-night', version: 3, idempotency_key: 'night/2026-12-02/',
          input_json: JSON.stringify({ date: '2026-12-02' }), status: 'running',
          started_at: '2026-12-02T15:00:00.000Z',
        },
      ],
      [
        {
          run_id: 'night-txn', name: 'pick-0-0', kind: 'step', status: 'running',
          started_at: '2026-12-02T15:00:10.000Z', ended_at: null, result_json: null,
        },
      ],
      [
        {
          key: 'paios/night/2026-12-02/pick/night-txn/0-0',
          value: JSON.stringify({
            kind: 'item',
            item: { id: 'txn-1', project: '/p', task: 't', source: 'issue', issue: 'repo#1', implementer: 'antigravity' },
            waitMs: 0,
            why: '',
          }),
        },
        { key: 'paios/night/2026-12-02/claimed/txn-1', value: '预检剔出：晚到预检覆写' },
        { key: 'paios/night/2026-12-02/claimed/real-ex', value: '预检剔出：确实需要三版挑版' },
        { key: 'paios/night/2026-12-02/count', value: 1 },
      ],
    );
    const t3_1 = readT3WorkflowRuns({ dbPath: db1, fromMs, toMs });
    const noRep = await compareWithReport({
      reportPath: path.join(tmp, 'none.json'),
      dateKey: '2026-12-02', fromMs, toMs, mergedPrList: [],
      runsById: t3_1.runsById, allRuns: t3_1.allRuns, stepsByRun: t3_1.stepsByRun, refsByRun: t3_1.refsByRun,
      storeByKey: t3_1.storeByKey, t3Status: t3_1.t3.status,
    });
    assert.equal(noRep.status, '无报告');
    assert.deepEqual(noRep.night.takenIds, ['txn-1']);
    assert.deepEqual(noRep.night.takenBySource.storePick, ['txn-1']);
    assert.deepEqual(noRep.night.precheckExcluded, [{ id: 'real-ex', reason: '确实需要三版挑版' }]);
    assert.equal(noRep.night.precheckOverwrites.length, 1);
    assert.equal(noRep.night.precheckOverwrites[0].id, 'txn-1');
    assert.deepEqual(noRep.night.precheckOverwrites[0].sources, ['store:pick']);
    // 此时若提交空报告，必须检出漏报 txn-1 与 night.count 不一致
    const emptyRep = await compareWithReport({
      reportPath: writeReport('txn-empty.json', {
        date: '2026-12-02', runId: 'night-txn',
        items: [], counts: { merged: 0, parked: 0, waitingOwner: 0, skipped: 0 },
      }),
      dateKey: '2026-12-02', fromMs, toMs, mergedPrList: [],
      runsById: t3_1.runsById, allRuns: t3_1.allRuns, stepsByRun: t3_1.stepsByRun, refsByRun: t3_1.refsByRun,
      storeByKey: t3_1.storeByKey, t3Status: t3_1.t3.status,
    });
    assert.equal(emptyRep.status, '不一致');
    assert.ok(emptyRep.checks.some(c => c.target === '漏报已取条目 (txn-1)' && c.status === '不一致'));
    assert.ok(emptyRep.checks.some(c => c.target === 'night.count' && c.status === '不一致'));

    // 3B) 后续门控跳过 txn-1（无 pick 步骤落库，仅靠事务 pick/night-txn/0-0 + gate-txn-1）-> 报告如实列 skipped 一致且 count 一致
    const d2 = path.join(tmp, 'txn-skipped');
    fs.mkdirSync(d2, { recursive: true });
    const db2 = createTempT3Db(
      d2,
      [
        {
          run_id: 'night-txn-2', workflow: 'paios-night', version: 3, idempotency_key: 'night/2026-12-02/',
          input_json: JSON.stringify({ date: '2026-12-02' }), status: 'completed',
          started_at: '2026-12-02T15:00:00.000Z', ended_at: '2026-12-02T15:05:00.000Z',
        },
      ],
      [
        {
          run_id: 'night-txn-2', name: 'gate-txn-1', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:00:20.000Z', ended_at: '2026-12-02T15:00:20.000Z',
          result_json: JSON.stringify({ go: false, why: '开关已关', at: '2026-12-02T15:00:20.000Z' }),
        },
        {
          run_id: 'night-txn-2', name: 'pick-0-1', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:00:30.000Z', ended_at: '2026-12-02T15:00:31.000Z',
          result_json: JSON.stringify({ kind: 'done', item: null, waitMs: 0, why: '队列空了，待办里也没有满足条件的' }),
        },
        {
          run_id: 'night-txn-2', name: 'pick-1-0', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:00:30.000Z', ended_at: '2026-12-02T15:00:31.000Z',
          result_json: JSON.stringify({ kind: 'done', item: null, waitMs: 0, why: '队列空了，待办里也没有满足条件的' }),
        },
      ],
      [
        {
          key: 'paios/night/2026-12-02/pick/night-txn-2/0-0',
          value: JSON.stringify({ kind: 'item', item: { id: 'txn-1' }, waitMs: 0, why: '' }),
        },
        { key: 'paios/night/2026-12-02/claimed/txn-1', value: '预检剔出：晚到预检覆写' },
        { key: 'paios/night/2026-12-02/count', value: 1 },
      ],
    );
    const t3_2 = readT3WorkflowRuns({ dbPath: db2, fromMs, toMs });
    const skipRes = await compareWithReport({
      reportPath: writeReport('txn-skip-ok.json', {
        date: '2026-12-02', runId: 'night-txn-2',
        items: [{ id: 'txn-1', status: 'skipped', prUrl: '', reason: '开关已关' }],
        counts: { merged: 0, parked: 0, waitingOwner: 0, skipped: 1 },
      }),
      dateKey: '2026-12-02', fromMs, toMs, mergedPrList: [],
      runsById: t3_2.runsById, allRuns: t3_2.allRuns, stepsByRun: t3_2.stepsByRun, refsByRun: t3_2.refsByRun,
      storeByKey: t3_2.storeByKey, t3Status: t3_2.t3.status,
    });
    assert.equal(skipRes.status, '一致', JSON.stringify(skipRes.checks, null, 2));
    assert.equal(skipRes.night.precheckExcluded.length, 0);
    assert.equal(skipRes.night.precheckOverwrites.length, 1);
    assert.ok(skipRes.checks.some(c => c.target === 'night.count' && c.status === '一致'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('二轮审查返修（4）：第 1 版缺少有效 plan 时绝不因 item/after 误切流水线，单独的 gate 不能核准 skipped', async () => {
  const tmp = makeTempDir();
  try {
    const fromMs = Date.parse('2026-12-02T23:00:00+08:00');
    const toMs = Date.parse('2026-12-03T07:00:00+08:00');
    const writeReport = (name, obj) => {
      const p = path.join(tmp, name);
      fs.writeFileSync(p, JSON.stringify(obj));
      return p;
    };
    const mergedPrList = [
      { url: 'https://github.com/org/app/pull/501', mergedAt: '2026-12-02T15:20:00Z', mergedAtBeijing: '2026-12-02 23:20:00' },
    ];

    // 4A) 显式 version=1 缺少有效 plan（仅有 item-a1 + after-a1 + 单独的 gate-s1）-> 必须判不一致，不切到 pipeline
    const dV1 = path.join(tmp, 'v1-no-plan');
    fs.mkdirSync(dV1, { recursive: true });
    const dbV1 = createTempT3Db(
      dV1,
      [
        {
          run_id: 'night-v1-noplan', workflow: 'paios-night', version: 1, idempotency_key: 'night/2026-12-02/',
          input_json: JSON.stringify({ date: '2026-12-02' }), status: 'completed',
          started_at: '2026-12-02T15:00:00.000Z', ended_at: '2026-12-02T16:00:00.000Z',
        },
        {
          run_id: 'v1-c1', workflow: 'paios-dev', version: 4, idempotency_key: 'dev/night-2026-12-02-a1/',
          parent_run_id: 'night-v1-noplan', parent_wait: 'item-a1', input_json: JSON.stringify({ id: 'night-2026-12-02-a1' }),
          status: 'completed', result_json: JSON.stringify({ prUrl: 'https://github.com/org/app/pull/501', merged: '已合并' }),
          started_at: '2026-12-02T15:05:00.000Z', ended_at: '2026-12-02T15:25:00.000Z',
        },
      ],
      [
        {
          run_id: 'night-v1-noplan', name: 'item-a1/start', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:05:00.000Z', ended_at: '2026-12-02T15:05:00.000Z', result_json: JSON.stringify('v1-c1'),
        },
        {
          run_id: 'night-v1-noplan', name: 'item-a1', kind: 'wait', status: 'completed',
          started_at: '2026-12-02T15:05:00.000Z', ended_at: '2026-12-02T15:25:00.000Z',
          result_json: JSON.stringify({ outcome: 'completed', value: { prUrl: 'https://github.com/org/app/pull/501', merged: '已合并' } }),
        },
        {
          run_id: 'night-v1-noplan', name: 'after-a1', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:25:01.000Z', ended_at: '2026-12-02T15:25:02.000Z', result_json: JSON.stringify('2026-12-02T15:25:02.000Z'),
        },
        {
          run_id: 'night-v1-noplan', name: 'gate-s1', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:30:00.000Z', ended_at: '2026-12-02T15:30:00.000Z',
          result_json: JSON.stringify({ go: false, why: '到点了', at: '2026-12-02T15:30:00.000Z' }),
        },
      ],
    );
    const t3V1 = readT3WorkflowRuns({ dbPath: dbV1, fromMs, toMs });
    const v1Res = await compareWithReport({
      reportPath: writeReport('v1-noplan.json', {
        date: '2026-12-02', runId: 'night-v1-noplan',
        items: [
          { id: 'a1', status: 'merged', prUrl: 'https://github.com/org/app/pull/501', reason: '' },
          { id: 's1', status: 'skipped', prUrl: '', reason: '到点了' },
        ],
        counts: { merged: 1, parked: 0, waitingOwner: 0, skipped: 1 },
      }),
      dateKey: '2026-12-02', fromMs, toMs, mergedPrList,
      runsById: t3V1.runsById, allRuns: t3V1.allRuns, stepsByRun: t3V1.stepsByRun, refsByRun: t3V1.refsByRun,
      storeByKey: t3V1.storeByKey, t3Status: t3V1.t3.status,
    });
    assert.equal(v1Res.status, '不一致');
    assert.equal(v1Res.night.mode, 'unknown');
    assert.equal(v1Res.night.hasTakeEvidence, false);
    assert.ok(v1Res.checks.some(c => c.target === 's1 (skipped)' && c.status === '不一致' && /plan/.test(c.detail)));
    assert.ok(v1Res.checks.some(c => c.target === 'counts.skipped' && c.status === '不一致'));

    // 4B) 无 version 列的旧结构（parentRun.version === null）缺少 plan 但有 item/after/gate -> 同样绝不误切流水线
    const legacyRunsById = new Map(t3V1.runsById);
    const legacyParent = { ...t3V1.runsById.get('night-v1-noplan'), version: null };
    legacyRunsById.set('night-v1-noplan', legacyParent);
    const legacyAllRuns = t3V1.allRuns.map(r => (r.runId === 'night-v1-noplan' ? legacyParent : r));
    const legacyRes = await compareWithReport({
      reportPath: writeReport('v1-legacy-noplan.json', {
        date: '2026-12-02', runId: 'night-v1-noplan',
        items: [
          { id: 'a1', status: 'merged', prUrl: 'https://github.com/org/app/pull/501', reason: '' },
          { id: 's1', status: 'skipped', prUrl: '', reason: '到点了' },
        ],
        counts: { merged: 1, parked: 0, waitingOwner: 0, skipped: 1 },
      }),
      dateKey: '2026-12-02', fromMs, toMs, mergedPrList,
      runsById: legacyRunsById, allRuns: legacyAllRuns, stepsByRun: t3V1.stepsByRun, refsByRun: t3V1.refsByRun,
      storeByKey: t3V1.storeByKey, t3Status: t3V1.t3.status,
    });
    assert.equal(legacyRes.status, '不一致');
    assert.equal(legacyRes.night.mode, 'unknown');
    assert.equal(legacyRes.night.hasTakeEvidence, false);
    assert.ok(legacyRes.checks.some(c => c.target === 's1 (skipped)' && c.status === '不一致'));

    // 4C) 即使在第 3 版流水线模式下，未进入 pick/store:pick/claimed 的单独 gate-ghost 也不能核准 skipped
    const dV3Ghost = path.join(tmp, 'v3-ghost-gate');
    fs.mkdirSync(dV3Ghost, { recursive: true });
    const dbV3Ghost = createTempT3Db(
      dV3Ghost,
      [
        {
          run_id: 'night-v3-g', workflow: 'paios-night', version: 3, idempotency_key: 'night/2026-12-02/',
          input_json: JSON.stringify({ date: '2026-12-02' }), status: 'completed',
          started_at: '2026-12-02T15:00:00.000Z', ended_at: '2026-12-02T16:00:00.000Z',
        },
        {
          run_id: 'v3-gc1', workflow: 'paios-dev', version: 5, idempotency_key: 'dev/night-2026-12-02-a1/',
          parent_run_id: 'night-v3-g', parent_wait: 'item-a1', input_json: JSON.stringify({ id: 'night-2026-12-02-a1' }),
          status: 'completed', result_json: JSON.stringify({ prUrl: 'https://github.com/org/app/pull/501', merged: '已合并' }),
          started_at: '2026-12-02T15:05:00.000Z', ended_at: '2026-12-02T15:25:00.000Z',
        },
      ],
      [
        {
          run_id: 'night-v3-g', name: 'pick-0-0', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:01:00.000Z', ended_at: '2026-12-02T15:01:02.000Z',
          result_json: JSON.stringify({ kind: 'item', item: { id: 'a1' }, waitMs: 0, why: '' }),
        },
        {
          run_id: 'night-v3-g', name: 'item-a1/start', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:05:00.000Z', ended_at: '2026-12-02T15:05:00.000Z', result_json: JSON.stringify('v3-gc1'),
        },
        {
          run_id: 'night-v3-g', name: 'item-a1', kind: 'wait', status: 'completed',
          started_at: '2026-12-02T15:05:00.000Z', ended_at: '2026-12-02T15:25:00.000Z',
          result_json: JSON.stringify({ outcome: 'completed', value: { prUrl: 'https://github.com/org/app/pull/501', merged: '已合并' } }),
        },
        // 单独的 gate-ghost，从未被 pick / store:pick / claimed 取活
        {
          run_id: 'night-v3-g', name: 'gate-ghost', kind: 'step', status: 'completed',
          started_at: '2026-12-02T15:30:00.000Z', ended_at: '2026-12-02T15:30:00.000Z',
          result_json: JSON.stringify({ go: false, why: '到点了', at: '2026-12-02T15:30:00.000Z' }),
        },
      ],
      [{ key: 'paios/night/2026-12-02/claimed/a1', value: 'lane 0' }],
    );
    const t3Ghost = readT3WorkflowRuns({ dbPath: dbV3Ghost, fromMs, toMs });
    const ghostRes = await compareWithReport({
      reportPath: writeReport('v3-ghost-gate.json', {
        date: '2026-12-02', runId: 'night-v3-g',
        items: [
          { id: 'a1', status: 'merged', prUrl: 'https://github.com/org/app/pull/501', reason: '' },
          { id: 'ghost', status: 'skipped', prUrl: '', reason: '到点了' },
        ],
        counts: { merged: 1, parked: 0, waitingOwner: 0, skipped: 1 },
      }),
      dateKey: '2026-12-02', fromMs, toMs, mergedPrList,
      runsById: t3Ghost.runsById, allRuns: t3Ghost.allRuns, stepsByRun: t3Ghost.stepsByRun, refsByRun: t3Ghost.refsByRun,
      storeByKey: t3Ghost.storeByKey, t3Status: t3Ghost.t3.status,
    });
    assert.equal(ghostRes.status, '不一致');
    assert.ok(!ghostRes.night.takenIds.includes('ghost'));
    assert.ok(ghostRes.checks.some(c => c.target === 'ghost (skipped)' && c.status === '不一致' && /未进入 T3 夜班取活记录/.test(c.detail)));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ───────────── 续做：Codex 最后一轮三条意见的回归 + 夜班第 4 版（指派模式） ─────────────

function nightStep(run_id, name, result, { status = 'completed', kind = 'step', at = '2026-12-02T15:10:00.000Z', endAt } = {}) {
  return {
    run_id, name, kind, status,
    started_at: at, ended_at: status === 'completed' ? (endAt ?? at) : null,
    result_json: result === undefined ? null : JSON.stringify(result),
  };
}
const NIGHT_WIN = {
  fromMs: Date.parse('2026-12-02T23:00:00+08:00'),
  toMs: Date.parse('2026-12-03T07:00:00+08:00'),
};
const doneQueueEmpty = { kind: 'done', item: null, waitMs: 0, why: '队列空了，待办里也没有满足条件的' };
const doneTimeUp = { kind: 'done', item: null, waitMs: 0, why: '到点了' };

async function compareNight(tmp, t3, reportName, report, mergedPrList = []) {
  const reportPath = path.join(tmp, reportName);
  fs.writeFileSync(reportPath, JSON.stringify(report));
  return compareWithReport({
    reportPath, dateKey: '2026-12-02', ...NIGHT_WIN, mergedPrList,
    runsById: t3.runsById, allRuns: t3.allRuns, stepsByRun: t3.stepsByRun, refsByRun: t3.refsByRun,
    storeByKey: t3.storeByKey, t3Status: t3.t3.status,
  });
}

test('续做（1）：同日后一班或定位不到单班时，前一班已取、被晚到预检覆写的条目不算预检剔出，也不并入本班取活', async () => {
  const tmp = makeTempDir();
  try {
    // 第 2 版（没有事务 pick 记录）：night-a 取了 x1 并做完，随后预检晚到把 claimed/x1 覆写成「预检剔出」；night-b 同日重开只取 y1
    const runs = [
      { run_id: 'night-a', workflow: 'paios-night', version: 2, idempotency_key: 'night/2026-12-02/', input_json: JSON.stringify({ date: '2026-12-02' }), status: 'completed', started_at: '2026-12-02T15:00:00.000Z', ended_at: '2026-12-02T15:30:00.000Z' },
      { run_id: 'child-x1', workflow: 'paios-dev', version: 5, idempotency_key: 'dev/night-2026-12-02-x1/', parent_run_id: 'night-a', parent_wait: 'item-x1', input_json: JSON.stringify({ id: 'night-2026-12-02-x1' }), status: 'completed', result_json: JSON.stringify({ prUrl: 'https://github.com/org/repo/pull/1', merged: '已合并' }), started_at: '2026-12-02T15:02:00.000Z', ended_at: '2026-12-02T15:20:00.000Z' },
      { run_id: 'night-b', workflow: 'paios-night', version: 2, idempotency_key: 'night/2026-12-02/rerun', input_json: JSON.stringify({ date: '2026-12-02' }), status: 'completed', started_at: '2026-12-02T16:00:00.000Z', ended_at: '2026-12-02T16:30:00.000Z' },
      { run_id: 'child-y1', workflow: 'paios-dev', version: 5, idempotency_key: 'dev/night-2026-12-02-y1/', parent_run_id: 'night-b', parent_wait: 'item-y1', input_json: JSON.stringify({ id: 'night-2026-12-02-y1' }), status: 'completed', result_json: JSON.stringify({ prUrl: 'https://github.com/org/repo/pull/2', merged: '已合并' }), started_at: '2026-12-02T16:02:00.000Z', ended_at: '2026-12-02T16:20:00.000Z' },
    ];
    const lane = (run, id, other) => [
      nightStep(run, 'pick-0-0', { kind: 'item', item: { id }, waitMs: 0, why: '' }),
      nightStep(run, `gate-${id}`, { go: true, why: '', at: '2026-12-02T15:10:00.000Z' }),
      nightStep(run, `item-${id}/start`, `child-${id}`),
      nightStep(run, `item-${id}`, { outcome: 'completed', value: { prUrl: id === 'x1' ? 'https://github.com/org/repo/pull/1' : 'https://github.com/org/repo/pull/2', merged: '已合并' } }, { kind: 'wait' }),
      nightStep(run, `after-${id}`, '2026-12-02T15:25:00.000Z'),
      nightStep(run, 'pick-0-1', doneQueueEmpty),
      nightStep(run, 'pick-1-0', doneQueueEmpty),
    ];
    const dbPath = createTempT3Db(tmp, runs, [...lane('night-a', 'x1'), ...lane('night-b', 'y1')], [
      { key: 'paios/night/2026-12-02/claimed/x1', value: '预检剔出：晚到预检覆写' },
      { key: 'paios/night/2026-12-02/claimed/y1', value: 'lane 0' },
      { key: 'paios/night/2026-12-02/claimed/z9', value: '预检剔出：确实要常浩定' },
      { key: 'paios/night/2026-12-02/count', value: 2 },
    ]);
    const t3 = readT3WorkflowRuns({ dbPath, ...NIGHT_WIN });
    const merged = [
      { url: 'https://github.com/org/repo/pull/1', mergedAt: '2026-12-02T15:19:00Z', mergedAtBeijing: '2026-12-02 23:19:00' },
      { url: 'https://github.com/org/repo/pull/2', mergedAt: '2026-12-02T16:19:00Z', mergedAtBeijing: '2026-12-03 00:19:00' },
    ];
    // 核对后一班 night-b：x1 是 night-a 取的，不算 b 班的预检剔出；真正被剔出的 z9 仍算
    const resB = await compareNight(tmp, t3, 'b.json', {
      date: '2026-12-02', runId: 'night-b',
      items: [{ id: 'y1', status: 'merged', prUrl: 'https://github.com/org/repo/pull/2', reason: '' }],
      counts: { merged: 1, parked: 0, waitingOwner: 0, skipped: 0 },
    }, merged);
    assert.equal(resB.status, '一致', JSON.stringify(resB.checks.filter(c => c.status !== '一致'), null, 2));
    assert.deepEqual(resB.night.precheckExcluded.map(x => x.id), ['z9']);
    assert.deepEqual(resB.night.precheckOverwritesOtherRun.map(x => x.id), ['x1']);
    assert.deepEqual(resB.night.precheckOverwritesOtherRun[0].sources, ['run:night-a']);
    assert.deepEqual(resB.night.precheckOverwrites, []);
    assert.deepEqual(resB.night.takenIds, ['y1']);
    // 报告计数仍按单班核对：x1 不会被当成 b 班漏报
    assert.ok(!resB.checks.some(c => /x1/.test(c.target)));
    // 同日两班又没有报告可定位单班：用两班全部取活证据核对，x1 是覆写，z9 才是剔出
    const none = await compareWithReport({
      reportPath: path.join(tmp, 'none.json'), dateKey: '2026-12-02', ...NIGHT_WIN, mergedPrList: [],
      runsById: t3.runsById, allRuns: t3.allRuns, stepsByRun: t3.stepsByRun, refsByRun: t3.refsByRun,
      storeByKey: t3.storeByKey, t3Status: t3.t3.status,
    });
    assert.equal(none.status, '无报告');
    assert.deepEqual(none.night.precheckExcluded.map(x => x.id), ['z9']);
    assert.deepEqual(none.night.precheckOverwrites.map(x => x.id), ['x1']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('续做（2）：同日多班时本班已完成的报告步骤写明停班就判已停班；两条线都因到点结束又缺报告证据时标未知', async () => {
  const tmp = makeTempDir();
  try {
    const haltWhy = '连续 3 件失败，整晚停下';
    const failedChild = (id, run, n) => ({
      run_id: id, workflow: 'paios-dev', version: 5, idempotency_key: `dev/night-2026-12-02-${n}/`, parent_run_id: run, parent_wait: `item-${n}`,
      input_json: JSON.stringify({ id: `night-2026-12-02-${n}` }), status: 'failed', detail: 'boom',
      started_at: '2026-12-02T16:02:00.000Z', ended_at: '2026-12-02T16:10:00.000Z',
    });
    const runs = [
      { run_id: 'night-a', workflow: 'paios-night', version: 3, idempotency_key: 'night/2026-12-02/', input_json: JSON.stringify({ date: '2026-12-02' }), status: 'completed', started_at: '2026-12-02T15:00:00.000Z', ended_at: '2026-12-02T15:30:00.000Z' },
      { run_id: 'night-b', workflow: 'paios-night', version: 3, idempotency_key: 'night/2026-12-02/rerun', input_json: JSON.stringify({ date: '2026-12-02' }), status: 'completed', started_at: '2026-12-02T16:00:00.000Z', ended_at: '2026-12-02T17:00:00.000Z' },
      failedChild('child-b1', 'night-b', 'b1'),
    ];
    const reportText = (withWarn) => ['夜班报告 2026-12-02（x 到 y）', '取了 1 件：合并 0，放一边 1，等你 0，没开始 0。',
      ...(withWarn ? [`⚠ 这一班中途停班：${haltWhy}。停班后没有再合并，请先看主干状态。`] : []),
      '两条线结束原因：线1：到点了；线2：到点了。'].join('\n');
    const bSteps = (withReport, withWarn) => [
      nightStep('night-b', 'pick-0-0', { kind: 'item', item: { id: 'b1' }, waitMs: 0, why: '' }),
      nightStep('night-b', 'gate-b1', { go: true, why: '', at: '2026-12-02T16:01:00.000Z' }),
      nightStep('night-b', 'item-b1/start', 'child-b1'),
      nightStep('night-b', 'item-b1', { outcome: 'failed', reason: 'boom' }, { kind: 'wait' }),
      nightStep('night-b', 'after-b1', '2026-12-02T16:11:00.000Z'),
      // 到点了排在停班判断之前：结束原因看不出有没有停班
      nightStep('night-b', 'pick-0-1', doneTimeUp),
      nightStep('night-b', 'pick-1-0', doneTimeUp),
      ...(withReport ? [nightStep('night-b', 'report', reportText(withWarn))] : []),
    ];
    const store = [
      { key: 'paios/night/2026-12-02/claimed/b1', value: 'lane 0' },
      { key: 'paios/night/2026-12-02/halt', value: haltWhy },
      { key: 'paios/night/2026-12-02/fails', value: 3 },
      { key: 'paios/night/2026-12-02/count', value: 1 },
    ];
    const reportFile = { date: '2026-12-02', runId: 'night-b', halted: true, haltReason: haltWhy,
      items: [{ id: 'b1', status: 'parked', prUrl: '', reason: 'boom' }], counts: { merged: 0, parked: 1, waitingOwner: 0, skipped: 0 } };
    const mk = (sub, steps) => {
      const d = path.join(tmp, sub); fs.mkdirSync(d, { recursive: true });
      return readT3WorkflowRuns({ dbPath: createTempT3Db(d, runs, steps, store), ...NIGHT_WIN });
    };

    // 2A 本班报告步骤带停班告警：判已停班，来源 step:report，报告声明停班一致
    const a = await compareNight(tmp, mk('a', bSteps(true, true)), 'a.json', reportFile);
    assert.equal(a.night.haltStatus, 'halted', JSON.stringify(a.night));
    assert.equal(a.night.haltSource, 'step:report');
    assert.equal(a.night.haltReason, haltWhy);
    assert.ok(a.checks.some(c => c.target === 'night.halt' && c.status === '一致'));

    // 2B 缺本班报告步骤：同日日期级 store 有停班记录、两条线又都是到点结束，证据不足，标未知，不放行「未停班」
    const b = await compareNight(tmp, mk('b', bSteps(false, false)), 'b.json', { ...reportFile, halted: false, haltReason: undefined });
    assert.equal(b.night.haltStatus, 'unknown', JSON.stringify(b.night));
    assert.equal(b.night.halted, null);
    assert.ok(b.checks.some(c => c.target === 'night.halt' && c.status === '不一致' && /未知/.test(c.detail)));

    // 2C 报告步骤已完成且没有停班告警：本班报告生成时没停班，可判未停班（不受日期级 store 里其他班的停班记录影响）
    const c = await compareNight(tmp, mk('c', bSteps(true, false)), 'c.json', { ...reportFile, halted: false, haltReason: undefined });
    assert.equal(c.night.haltStatus, 'not-halted', JSON.stringify(c.night));
    assert.equal(c.night.haltSource, null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('续做（3）：只有一条线取到活、另一条线还没出首个步骤时，已确认条目不等于全班取活完成，整份报告不判一致', async () => {
  const tmp = makeTempDir();
  try {
    const runs = [
      { run_id: 'night-p', workflow: 'paios-night', version: 3, idempotency_key: 'night/2026-12-02/', input_json: JSON.stringify({ date: '2026-12-02' }), status: 'running', started_at: '2026-12-02T15:00:00.000Z' },
      { run_id: 'child-a1', workflow: 'paios-dev', version: 5, idempotency_key: 'dev/night-2026-12-02-a1/', parent_run_id: 'night-p', parent_wait: 'item-a1', input_json: JSON.stringify({ id: 'night-2026-12-02-a1' }), status: 'completed', result_json: JSON.stringify({ prUrl: 'https://github.com/org/repo/pull/1', merged: '已合并' }), started_at: '2026-12-02T15:02:00.000Z', ended_at: '2026-12-02T15:20:00.000Z' },
    ];
    const base = [
      nightStep('night-p', 'pick-0-0', { kind: 'item', item: { id: 'a1' }, waitMs: 0, why: '' }),
      nightStep('night-p', 'gate-a1', { go: true, why: '', at: '2026-12-02T15:01:00.000Z' }),
      nightStep('night-p', 'item-a1/start', 'child-a1'),
      nightStep('night-p', 'item-a1', { outcome: 'completed', value: { prUrl: 'https://github.com/org/repo/pull/1', merged: '已合并' } }, { kind: 'wait' }),
      nightStep('night-p', 'after-a1', '2026-12-02T15:21:00.000Z'),
    ];
    const store = [{ key: 'paios/night/2026-12-02/claimed/a1', value: 'lane 0' }, { key: 'paios/night/2026-12-02/count', value: 1 }];
    const rep = { date: '2026-12-02', runId: 'night-p', items: [{ id: 'a1', status: 'merged', prUrl: 'https://github.com/org/repo/pull/1', reason: '' }], counts: { merged: 1, parked: 0, waitingOwner: 0, skipped: 0 } };
    const merged = [{ url: 'https://github.com/org/repo/pull/1', mergedAt: '2026-12-02T15:19:00Z', mergedAtBeijing: '2026-12-02 23:19:00' }];
    const mk = (sub, steps, status) => {
      const d = path.join(tmp, sub); fs.mkdirSync(d, { recursive: true });
      const rs = runs.map(r => (r.run_id === 'night-p' ? { ...r, status } : r));
      return readT3WorkflowRuns({ dbPath: createTempT3Db(d, rs, steps, store), ...NIGHT_WIN });
    };
    // 3A 线 0 做完 a1 并正在取下一件，线 1 还没有任何步骤：条目本身逐条核得上，但整份报告不能判一致
    const partial = await compareNight(tmp, mk('a', base, 'running'), 'a.json', rep, merged);
    assert.equal(partial.status, '不一致');
    assert.equal(partial.night.takeComplete, false);
    assert.deepEqual(partial.night.takenIds, ['a1']);
    assert.ok(partial.checks.some(c => c.target === 'night.take' && c.status === '不一致' && /尚未收尾/.test(c.detail)));
    assert.ok(partial.checks.some(c => c.target === 'a1 (run child-a1)' && c.status === '一致'));
    assert.equal(partial.night.haltStatus, 'unknown');

    // 3B 只有线 0 收尾、线 1 仍缺：还是部分
    const oneLane = await compareNight(tmp, mk('b', [...base, nightStep('night-p', 'pick-0-1', doneQueueEmpty)], 'running'), 'b.json', rep, merged);
    assert.equal(oneLane.status, '不一致');
    assert.equal(oneLane.night.takeComplete, false);

    // 3C 两条线都出了结束步骤：整班取活完成，报告判一致
    const full = await compareNight(tmp, mk('c', [...base, nightStep('night-p', 'pick-0-1', doneQueueEmpty), nightStep('night-p', 'pick-1-0', doneQueueEmpty)], 'completed'), 'c.json', rep, merged);
    assert.equal(full.status, '一致', JSON.stringify(full.checks.filter(c => c.status !== '一致'), null, 2));
    assert.equal(full.night.takeComplete, true);

    // 3D 报告步骤已完成（它在所有取活线结束后才跑）也能证明收尾
    const withReport = await compareNight(tmp, mk('d', [...base, nightStep('night-p', 'report', '夜班报告')], 'completed'), 'd.json', rep, merged);
    assert.equal(withReport.night.takeComplete, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('续做（4）：夜班第 4 版指派模式——一件一次做完、一件分步推进（一步合并、一步等常浩）逐件对上；少报一件、early、步骤、kind 对不上都判不一致', async () => {
  const tmp = makeTempDir();
  try {
    const P = n => `https://github.com/org/repo/pull/${n}`;
    const taskValue = {
      outcome: 'waiting-owner',
      steps: [
        { n: 1, title: '先做接口', status: 'done', prUrl: P(2), merged: '已合并', reason: '' },
        { n: 2, title: '再改界面', status: 'waiting', prUrl: '', merged: '', reason: '等常浩：要定新的视觉方向' },
      ],
      decisions: ['接口字段按推荐命名'], blockers: ['再改界面：要定新的视觉方向'], ended: '第 2 步等常浩',
    };
    const until = '2026-12-02T22:00:00.000Z';
    const runs = [
      { run_id: 'night-v4', workflow: 'paios-night', version: 4, idempotency_key: 'night/2026-12-02/', input_json: JSON.stringify({ date: '2026-12-02', until }), status: 'completed', started_at: '2026-12-02T15:00:00.000Z', ended_at: '2026-12-02T17:00:00.000Z' },
      { run_id: 'c-q1', workflow: 'paios-dev', version: 6, idempotency_key: 'dev/night-2026-12-02-q-1/', parent_run_id: 'night-v4', parent_wait: 'item-q-1', input_json: JSON.stringify({ id: 'night-2026-12-02-q-1' }), status: 'completed', result_json: JSON.stringify({ prUrl: P(1), merged: '已合并' }), started_at: '2026-12-02T15:02:00.000Z', ended_at: '2026-12-02T15:40:00.000Z' },
      { run_id: 'c-q2', workflow: 'paios-task', version: 1, idempotency_key: 'task/night-2026-12-02-q-2/', parent_run_id: 'night-v4', parent_wait: 'item-q-2', input_json: JSON.stringify({ id: 'night-2026-12-02-q-2' }), status: 'completed', result_json: JSON.stringify(taskValue), started_at: '2026-12-02T15:41:00.000Z', ended_at: '2026-12-02T16:50:00.000Z' },
      { run_id: 'g-q2-s1', workflow: 'paios-dev', version: 6, idempotency_key: 'dev/night-2026-12-02-q-2-s1/', parent_run_id: 'c-q2', parent_wait: 'step-1', input_json: JSON.stringify({ id: 'night-2026-12-02-q-2-s1' }), status: 'completed', result_json: JSON.stringify({ prUrl: P(2), merged: '已合并' }), started_at: '2026-12-02T15:50:00.000Z', ended_at: '2026-12-02T16:20:00.000Z' },
      { run_id: 'g-q2-s2', workflow: 'paios-dev', version: 6, idempotency_key: 'dev/night-2026-12-02-q-2-s2/', parent_run_id: 'c-q2', parent_wait: 'step-2', input_json: JSON.stringify({ id: 'night-2026-12-02-q-2-s2' }), status: 'stopped', detail: '等常浩：要定新的视觉方向', started_at: '2026-12-02T16:21:00.000Z', ended_at: '2026-12-02T16:40:00.000Z' },
    ];
    const item = (id, v, wf) => ({ item: { id, project: '/p', task: 't', source: 'queue', issue: '', implementer: 'claude', wf, answers: '' }, why: '' });
    const steps = [
      nightStep('night-v4', 'mode', 'assigned'),
      nightStep('night-v4', 'apick-0', item('q-1', 0, 'dev')),
      nightStep('night-v4', 'gate-q-1', { go: true, why: '', at: '2026-12-02T15:01:00.000Z' }),
      nightStep('night-v4', 'item-q-1/start', 'c-q1'),
      nightStep('night-v4', 'item-q-1', { outcome: 'completed', value: { prUrl: P(1), merged: '已合并' } }, { kind: 'wait' }),
      nightStep('night-v4', 'after-q-1', '2026-12-02T15:41:00.000Z'),
      nightStep('night-v4', 'apick-1', item('q-2', 1, 'task')),
      nightStep('night-v4', 'gate-q-2', { go: true, why: '', at: '2026-12-02T15:41:00.000Z' }),
      nightStep('night-v4', 'item-q-2/start', 'c-q2'),
      nightStep('night-v4', 'item-q-2', { outcome: 'completed', value: taskValue }, { kind: 'wait' }),
      nightStep('night-v4', 'after-q-2', '2026-12-02T16:51:00.000Z'),
      nightStep('night-v4', 'apick-2', { item: null, why: '队列做完了' }),
      nightStep('night-v4', 'report', '夜班报告 2026-12-02（指派模式）', { at: '2026-12-02T16:55:00.000Z', endAt: '2026-12-02T16:55:05.000Z' }),
    ];
    const store = [
      { key: 'paios/night/2026-12-02/claimed/q-1', value: 'assigned' },
      { key: 'paios/night/2026-12-02/claimed/q-2', value: 'assigned' },
      { key: 'paios/night/2026-12-02/pick/night-v4/a-0', value: JSON.stringify(item('q-1', 0, 'dev')) },
      { key: 'paios/night/2026-12-02/pick/night-v4/a-1', value: JSON.stringify(item('q-2', 1, 'task')) },
      { key: 'paios/night/2026-12-02/settled/q-1', value: 'ok' },
      { key: 'paios/night/2026-12-02/settled/q-2', value: 'ok' },
    ];
    const dbPath = createTempT3Db(tmp, runs, steps, store);
    const t3 = readT3WorkflowRuns({ dbPath, ...NIGHT_WIN });
    const merged = [
      { url: P(1), mergedAt: '2026-12-02T15:39:00Z', mergedAtBeijing: '2026-12-02 23:39:00' },
      { url: P(2), mergedAt: '2026-12-02T16:19:00Z', mergedAtBeijing: '2026-12-03 00:19:00' },
    ];
    const good = () => ({
      date: '2026-12-02', runId: 'night-v4', mode: 'assigned', early: true,
      items: [
        { id: 'q-1', project: '/p', source: 'queue', status: 'merged', kind: 'dev', title: '一次做完', prUrl: P(1), reason: '' },
        { id: 'q-2', project: '/p', source: 'queue', status: 'waiting-owner', kind: 'task', title: '分步推进', prUrl: P(2), reason: '第 2 步等常浩',
          steps: structuredClone(taskValue.steps), decisions: [...taskValue.decisions], blockers: [...taskValue.blockers] },
      ],
      decisions: [], counts: { merged: 1, parked: 0, waitingOwner: 1, skipped: 0 },
    });
    const bad = (res) => res.checks.filter(c => c.status !== '一致');

    // 4A 正常对照
    const ok = await compareNight(tmp, t3, 'ok.json', good(), merged);
    assert.equal(ok.status, '一致', JSON.stringify(bad(ok), null, 2));
    assert.equal(ok.night.assigned, true);
    assert.equal(ok.night.workflowMode, 'assigned');
    assert.equal(ok.night.takeComplete, true);
    assert.deepEqual(ok.night.takenIds.sort(), ['q-1', 'q-2']);
    assert.equal(ok.night.haltStatus, 'not-halted');
    assert.ok(ok.checks.some(c => c.target === 'night.early' && c.status === '一致'));
    assert.ok(ok.checks.some(c => /第 1 步（done）/.test(c.target) && c.status === '一致'));
    assert.ok(ok.checks.some(c => /第 2 步（waiting）/.test(c.target) && c.status === '一致'));

    // 4B 少报一件（q-2 没列）：判不一致，点名漏报
    const missing = good(); missing.items.pop(); missing.counts = { merged: 1, parked: 0, waitingOwner: 0, skipped: 0 };
    const rMissing = await compareNight(tmp, t3, 'missing.json', missing, merged);
    assert.equal(rMissing.status, '不一致');
    assert.ok(rMissing.checks.some(c => c.target === '漏报已取条目 (q-2)' || c.target === '漏报子运行 (c-q2)'));

    // 4C early 与结束原因不符：T3 是「队列做完了」且在截止前收工，报告写 early=false
    const early = good(); early.early = false;
    const rEarly = await compareNight(tmp, t3, 'early.json', early, merged);
    assert.ok(rEarly.checks.some(c => c.target === 'night.early' && c.status === '不一致'));
    // 报告没写 mode，或把指派班写成测试班
    const noMode = good(); delete noMode.mode;
    assert.ok((await compareNight(tmp, t3, 'nomode.json', noMode, merged)).checks.some(c => c.target === 'night.mode' && c.status === '不一致'));

    // 4D 分步任务的步骤状态与 T3 对不上：报告把等常浩的第 2 步写成 done
    const wrongStep = good(); wrongStep.items[1].steps[1].status = 'done';
    const rStep = await compareNight(tmp, t3, 'step.json', wrongStep, merged);
    assert.equal(rStep.status, '不一致');
    assert.ok(rStep.checks.some(c => /steps/.test(c.target) && c.status === '不一致' && /第 2 步/.test(c.detail)));
    // 报告漏写一步：T3 有孙运行而报告 steps 没有
    const fewer = good(); fewer.items[1].steps.pop();
    assert.ok((await compareNight(tmp, t3, 'fewer.json', fewer, merged)).checks.some(c => /漏报第 2 步/.test(c.target)));
    // 条目 kind 写错（一件分步任务写成 dev）
    const wrongKind = good(); wrongKind.items[1].kind = 'dev';
    assert.ok((await compareNight(tmp, t3, 'kind.json', wrongKind, merged)).checks.some(c => /kind=dev/.test(c.detail) && c.status === '不一致'));
    // 分步任务的 done 步骤 PR 没合并：GitHub 清单里没有 P(2) 时判不一致
    const rUnmerged = await compareWithReport({
      reportPath: (() => { const f = path.join(tmp, 'unmerged.json'); fs.writeFileSync(f, JSON.stringify(good())); return f; })(),
      dateKey: '2026-12-02', ...NIGHT_WIN, mergedPrList: [merged[0]],
      runsById: t3.runsById, allRuns: t3.allRuns, stepsByRun: t3.stepsByRun, refsByRun: t3.refsByRun,
      storeByKey: t3.storeByKey, t3Status: t3.t3.status,
      runGh: async () => JSON.stringify({ state: 'OPEN', mergedAt: null, url: P(2) }),
    });
    assert.ok(rUnmerged.checks.some(c => /第 1 步（done）/.test(c.target) && c.status === '不一致' && /未合并/.test(c.detail)));

    // 4D2 每步的 merged 也要和任务返回值一致；decisions、blockers 必须带，缺字段或内容不同都判不一致
    const wrongMerged = good(); wrongMerged.items[1].steps[0].merged = '按要求不合并';
    const rMerged = await compareNight(tmp, t3, 'merged.json', wrongMerged, merged);
    assert.ok(rMerged.checks.some(c => /steps/.test(c.target) && c.status === '不一致' && /第 1 步 merged/.test(c.detail)));
    const noDecisions = good(); delete noDecisions.items[1].decisions;
    const rNoDec = await compareNight(tmp, t3, 'nodec.json', noDecisions, merged);
    assert.ok(rNoDec.checks.some(c => /steps/.test(c.target) && c.status === '不一致' && /缺少 decisions/.test(c.detail)));
    const noBlockers = good(); noBlockers.items[1].blockers = [];
    assert.ok((await compareNight(tmp, t3, 'noblk.json', noBlockers, merged)).checks.some(c => /steps/.test(c.target) && c.status === '不一致' && /blockers 与 T3/.test(c.detail)));

    // 4E 指派线还没出结束步骤（队列没取空、也没报告步骤）：不判一致，early 无法核实
    const noEnd = new Map(t3.stepsByRun);
    noEnd.set('night-v4', (t3.stepsByRun.get('night-v4') ?? []).filter(s => s.name !== 'apick-2' && s.name !== 'report'));
    const rNoEnd = await compareWithReport({
      reportPath: path.join(tmp, 'ok.json'), dateKey: '2026-12-02', ...NIGHT_WIN, mergedPrList: merged,
      runsById: t3.runsById, allRuns: t3.allRuns, stepsByRun: noEnd, refsByRun: t3.refsByRun,
      storeByKey: t3.storeByKey, t3Status: t3.t3.status,
    });
    assert.equal(rNoEnd.status, '不一致');
    assert.equal(rNoEnd.night.takeComplete, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('续做（5）：指派班按父运行实际开班收工时间核对（22:30 开班、次日 07:10 前还在合并都算本班）；测试班窗口不变', async () => {
  const tmp = makeTempDir();
  try {
    const P = n => `https://github.com/org/repo/pull/${n}`;
    const projectsFile = path.join(tmp, 'projects.json');
    fs.writeFileSync(projectsFile, JSON.stringify({ projects: [{ id: 'demo', github: 'org/demo', main: 'main' }] }));
    const mk = (sub, { version, assigned, start, end }) => {
      const d = path.join(tmp, sub); fs.mkdirSync(d, { recursive: true });
      const child = (id, n, s0, e0) => ({ run_id: `c-${id}`, workflow: 'paios-dev', version: 6, idempotency_key: `dev/night-2026-12-02-${id}/`, parent_run_id: 'night-w', parent_wait: `item-${id}`, input_json: JSON.stringify({ id: `night-2026-12-02-${id}` }), status: 'completed', result_json: JSON.stringify({ prUrl: P(n), merged: '已合并' }), started_at: s0, ended_at: e0 });
      const runs = [
        { run_id: 'night-w', workflow: 'paios-night', version, idempotency_key: 'night/2026-12-02/', input_json: JSON.stringify({ date: '2026-12-02', until: '2026-12-02T23:00:00.000Z' }), status: 'completed', started_at: start, ended_at: end },
        child('q-1', 1, '2026-12-02T14:31:00.000Z', '2026-12-02T14:45:00.000Z'),
        child('q-2', 2, '2026-12-02T22:50:00.000Z', '2026-12-02T23:08:00.000Z'),
      ];
      const stp = [
        ...(assigned ? [nightStep('night-w', 'mode', 'assigned')] : []),
        ...['q-1', 'q-2'].flatMap((id, i) => [
          nightStep('night-w', assigned ? `apick-${i}` : `pick-0-${i}`, assigned ? { item: { id }, why: '' } : { kind: 'item', item: { id }, waitMs: 0, why: '' }),
          nightStep('night-w', `gate-${id}`, { go: true, why: '', at: start }),
          nightStep('night-w', `item-${id}/start`, `c-${id}`),
          nightStep('night-w', `item-${id}`, { outcome: 'completed', value: { prUrl: P(i + 1), merged: '已合并' } }, { kind: 'wait' }),
          nightStep('night-w', `after-${id}`, end),
        ]),
        ...(assigned ? [nightStep('night-w', 'apick-2', { item: null, why: '队列做完了' })] : [nightStep('night-w', 'pick-0-2', doneQueueEmpty), nightStep('night-w', 'pick-1-0', doneQueueEmpty)]),
      ];
      const dbPath = createTempT3Db(d, runs, stp, [
        { key: 'paios/night/2026-12-02/claimed/q-1', value: 'x' }, { key: 'paios/night/2026-12-02/claimed/q-2', value: 'x' },
      ]);
      const reportsDir = path.join(d, 'reports'); fs.mkdirSync(reportsDir);
      fs.writeFileSync(path.join(reportsDir, '2026-12-02.json'), JSON.stringify({
        date: '2026-12-02', runId: 'night-w', ...(assigned ? { mode: 'assigned', early: false } : {}),
        items: [1, 2].map(n => ({ id: `q-${n}`, status: 'merged', prUrl: P(n), reason: '', ...(assigned ? { kind: 'dev' } : {}) })),
        counts: { merged: 2, parked: 0, waitingOwner: 0, skipped: 0 },
      }));
      return { dbPath, reportsDir, d };
    };
    const mergedAt = { 1: '2026-12-02T14:40:00Z', 2: '2026-12-02T23:05:00Z' }; // 22:40 与次日 07:05（北京）
    const run = ({ dbPath, reportsDir, d }) => runVerify({
      mode: 'night', date: '2026-12-02', ...NIGHT_WIN, nowMs: Date.parse('2026-12-03T12:00:00+08:00'),
      projectsFile, t3Db: dbPath, reportsDir, outDir: path.join(d, 'out'), write: false,
      runGh: async (args) => {
        if (args[0] === 'pr' && args[1] === 'view') {
          const n = Number(args[2].split('/').pop());
          return JSON.stringify({ state: 'MERGED', mergedAt: mergedAt[n], url: args[2] });
        }
        return '[]';
      },
      runRetroDay: async () => ({ ok: false, reason: 'skip' }),
    });

    // 指派班：窗口 = 父运行 22:30 ～ 次日 07:10，两个合并都在窗口内，整份报告一致
    const a = await run(mk('assigned', { version: 4, assigned: true, start: '2026-12-02T14:30:00.000Z', end: '2026-12-02T23:10:00.000Z' }));
    assert.equal(a.result.window.from, '2026-12-02T22:30:00+08:00');
    assert.equal(a.result.window.source, 'assigned-parent-run');
    assert.ok(a.result.window.to >= '2026-12-03T07:10:00+08:00');
    assert.equal(a.result.reportComparison.status, '一致', JSON.stringify(a.result.reportComparison.checks.filter(c => c.status !== '一致'), null, 2));
    // 同一窗口统计分时产出：时段从 22:00 小时段开始
    assert.equal(a.result.t3.hourly[0].hour, '2026-12-02 22:00');

    // 测试班（第 3 版）：窗口仍是固定 23:00 ～ 07:00，时段外的合并不会因此被放进来
    const v3 = await run(mk('backlog', { version: 3, assigned: false, start: '2026-12-02T14:30:00.000Z', end: '2026-12-02T23:10:00.000Z' }));
    assert.equal(v3.result.window.from, '2026-12-02T23:00:00+08:00');
    assert.equal(v3.result.window.to, '2026-12-03T07:00:00+08:00');
    assert.equal(v3.result.window.source, undefined);
    assert.equal(v3.result.reportComparison.status, '不一致');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('续做（6）：同日别的运行写入停班键时，已正常收工、报告步骤无告警的本班不判停班；缺报告步骤才回退到停班键', async () => {
  const tmp = makeTempDir();
  try {
    const run = { run_id: 'night-h', workflow: 'paios-night', version: 4, idempotency_key: 'night/2026-12-02/', input_json: JSON.stringify({ date: '2026-12-02' }), status: 'completed', started_at: '2026-12-02T15:00:00.000Z', ended_at: '2026-12-02T16:00:00.000Z' };
    const base = [nightStep('night-h', 'mode', 'assigned'), nightStep('night-h', 'apick-0', { item: null, why: '队列做完了' })];
    const store = [{ key: 'paios/night/2026-12-02/halt', value: '另一个 paios-dev 写入的停班原因' }];
    const mk = (sub, steps) => { const d = path.join(tmp, sub); fs.mkdirSync(d); return readT3WorkflowRuns({ dbPath: createTempT3Db(d, [run], steps, store), ...NIGHT_WIN }); };
    const rep = { date: '2026-12-02', runId: 'night-h', mode: 'assigned', early: false, items: [], counts: { merged: 0, parked: 0, waitingOwner: 0, skipped: 0 } };
    const withReport = await compareNight(tmp, mk('a', [...base, nightStep('night-h', 'report', '夜班报告 2026-12-02（指派模式）\n今晚没有做任何任务')]), 'a.json', { ...rep, halted: false });
    assert.equal(withReport.night.haltStatus, 'not-halted', JSON.stringify(withReport.night));
    assert.ok(withReport.checks.some(c => c.target === 'night.halt' && c.status === '一致'));
    // 报告步骤带告警：照样判停班
    const warned = await compareNight(tmp, mk('b', [...base, nightStep('night-h', 'report', '夜班报告\n⚠ 这一班中途停班：撞了停班键。停班后没有再合并，请先看主干状态。')]), 'b.json', rep);
    assert.equal(warned.night.haltStatus, 'halted');
    assert.equal(warned.night.haltReason, '撞了停班键');
    // 没有报告步骤：回退到日期级停班键（单班可归属）
    const noReportStep = await compareNight(tmp, mk('c', base), 'c.json', rep);
    assert.equal(noReportStep.night.haltStatus, 'halted');
    assert.equal(noReportStep.night.haltSource, 'store:halt');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('续做（7）：同日混合班次（短指派班 + v3 测试班）按早报 runId 选班：选中 v3 保留固定窗口，选中指派班用它自己的起止；无早报多班取最近一班并写明', async () => {
  const tmp = makeTempDir();
  try {
    const P = n => `https://github.com/org/repo/pull/${n}`;
    const projectsFile = path.join(tmp, 'projects.json');
    fs.writeFileSync(projectsFile, JSON.stringify({ projects: [{ id: 'demo', github: 'org/demo', main: 'main' }] }));
    const d = path.join(tmp, 'mixed'); fs.mkdirSync(d);
    const child = (id, n) => ({ run_id: `c-${id}`, workflow: 'paios-dev', version: 5, idempotency_key: `dev/night-2026-12-02-${id}/`, parent_run_id: 'night-b', parent_wait: `item-${id}`, input_json: JSON.stringify({ id: `night-2026-12-02-${id}` }), status: 'completed', result_json: JSON.stringify({ prUrl: P(n), merged: '已合并' }), started_at: '2026-12-02T15:05:00.000Z', ended_at: '2026-12-02T22:50:00.000Z' });
    const runs = [
      // 指派班 22:00～22:40（北京）；v3 测试班 23:00 开、次日 06:58 收
      { run_id: 'night-a', workflow: 'paios-night', version: 4, idempotency_key: 'night/2026-12-02/', input_json: JSON.stringify({ date: '2026-12-02' }), status: 'completed', started_at: '2026-12-02T14:00:00.000Z', ended_at: '2026-12-02T14:40:00.000Z' },
      { run_id: 'night-b', workflow: 'paios-night', version: 3, idempotency_key: 'night/2026-12-02/rerun', input_json: JSON.stringify({ date: '2026-12-02' }), status: 'completed', started_at: '2026-12-02T15:00:00.000Z', ended_at: '2026-12-02T22:58:00.000Z' },
      child('b1', 11), child('b2', 12),
    ];
    const steps = [
      nightStep('night-a', 'mode', 'assigned'), nightStep('night-a', 'apick-0', { item: null, why: '队列做完了' }),
      ...['b1', 'b2'].flatMap((id, i) => [
        nightStep('night-b', `pick-0-${i}`, { kind: 'item', item: { id }, waitMs: 0, why: '' }),
        nightStep('night-b', `gate-${id}`, { go: true, why: '', at: '2026-12-02T15:01:00.000Z' }),
        nightStep('night-b', `item-${id}/start`, `c-${id}`),
        nightStep('night-b', `item-${id}`, { outcome: 'completed', value: { prUrl: P(11 + i), merged: '已合并' } }, { kind: 'wait' }),
        nightStep('night-b', `after-${id}`, '2026-12-02T22:51:00.000Z'),
      ]),
      nightStep('night-b', 'pick-0-2', doneQueueEmpty), nightStep('night-b', 'pick-1-0', doneQueueEmpty),
    ];
    const dbPath = createTempT3Db(d, runs, steps, [
      { key: 'paios/night/2026-12-02/claimed/b1', value: 'lane 0' }, { key: 'paios/night/2026-12-02/claimed/b2', value: 'lane 0' },
    ]);
    const mergedAt = { 11: '2026-12-02T16:30:00Z', 12: '2026-12-02T22:55:00Z' }; // 次日 00:30、06:55（北京）
    const reportsDir = path.join(d, 'reports'); fs.mkdirSync(reportsDir);
    const writeRep = (obj) => fs.writeFileSync(path.join(reportsDir, '2026-12-02.json'), JSON.stringify(obj));
    const run = () => runVerify({
      mode: 'night', date: '2026-12-02', ...NIGHT_WIN, nowMs: Date.parse('2026-12-03T12:00:00+08:00'),
      projectsFile, t3Db: dbPath, reportsDir, outDir: path.join(d, 'out'), write: false,
      runGh: async (args) => {
        if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify({ state: 'MERGED', mergedAt: mergedAt[Number(args[2].split('/').pop())], url: args[2] });
        return '[]';
      },
      runRetroDay: async () => ({ ok: false, reason: 'skip' }),
    });
    // 早报指向 v3 测试班：保留固定 23:00～07:00，两次合并都在窗口内，整份一致，不被同日短指派班的 22:00～22:40 带偏
    writeRep({ date: '2026-12-02', runId: 'night-b', items: [11, 12].map((n, i) => ({ id: `b${i + 1}`, status: 'merged', prUrl: P(n), reason: '' })), counts: { merged: 2, parked: 0, waitingOwner: 0, skipped: 0 } });
    const b = await run();
    assert.equal(b.result.window.from, '2026-12-02T23:00:00+08:00');
    assert.equal(b.result.window.to, '2026-12-03T07:00:00+08:00');
    assert.equal(b.result.window.source, undefined);
    assert.equal(b.result.reportComparison.status, '一致', JSON.stringify(b.result.reportComparison.checks.filter(c => c.status !== '一致'), null, 2));
    // 早报指向指派班：只用它自己的实际起止
    writeRep({ date: '2026-12-02', runId: 'night-a', mode: 'assigned', early: true, items: [], counts: { merged: 0, parked: 0, waitingOwner: 0, skipped: 0 } });
    const a = await run();
    assert.equal(a.result.window.from, '2026-12-02T22:00:00+08:00');
    assert.equal(a.result.window.runId, 'night-a');
    assert.ok(a.result.window.to < '2026-12-02T22:41:00+08:00');
    // 早报 runId 不在同日父运行里：不改窗口
    writeRep({ date: '2026-12-02', runId: 'night-zzz', items: [], counts: { merged: 0, parked: 0, waitingOwner: 0, skipped: 0 } });
    assert.equal((await run()).result.window.from, '2026-12-02T23:00:00+08:00');

    // 没有早报：同日多班取最近开班的一班（这里是 v3 → 固定窗口）；最近一班是指派班时用它并写明
    const latestV3 = resolveNightRun({ dbPath, dateKey: '2026-12-02', reportText: null });
    assert.equal(latestV3.runId, 'night-b');
    assert.equal(latestV3.window, null);
    assert.match(latestV3.note, /2 个夜班父运行.*night-b/);
    const d2 = path.join(tmp, 'mixed2'); fs.mkdirSync(d2);
    const db2 = createTempT3Db(d2, [
      { run_id: 'night-x', workflow: 'paios-night', version: 3, idempotency_key: 'night/2026-12-02/', input_json: JSON.stringify({ date: '2026-12-02' }), status: 'completed', started_at: '2026-12-02T15:00:00.000Z', ended_at: '2026-12-02T16:00:00.000Z' },
      { run_id: 'night-y', workflow: 'paios-night', version: 4, idempotency_key: 'night/2026-12-02/rerun', input_json: JSON.stringify({ date: '2026-12-02' }), status: 'completed', started_at: '2026-12-02T17:00:00.000Z', ended_at: '2026-12-02T18:00:00.000Z' },
    ], [nightStep('night-y', 'mode', 'assigned')]);
    const w = resolveNightRun({ dbPath: db2, dateKey: '2026-12-02', reportText: null });
    assert.equal(w.runId, 'night-y');
    assert.match(w.note, /2 个夜班父运行.*night-y/);
    // 同日只有一个指派班：直接用它，没有 note
    const single = resolveNightRun({ dbPath: db2, dateKey: '2026-12-02', reportText: JSON.stringify({ runId: 'night-y' }) });
    assert.equal(single.runId, 'night-y');
    assert.equal(single.note, null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('续做（8）：整次核对只读一次早报，核对途中同日另一班覆盖早报不串班；无早报多班时取活和停班按选中的同一班核验（测试班也一样）', async () => {
  const tmp = makeTempDir();
  try {
    const projectsFile = path.join(tmp, 'projects.json');
    fs.writeFileSync(projectsFile, JSON.stringify({ projects: [{ id: 'demo', github: 'org/demo', main: 'main' }] }));
    const nowMs = Date.parse('2026-12-03T12:00:00+08:00');
    const noRetro = async () => ({ ok: false, reason: 'skip' });

    // A) 早报原指向指派班 night-a（22:00～22:40）；查 GitHub 期间同日后一班 night-b 把早报覆盖成自己的
    const d = path.join(tmp, 'swap'); fs.mkdirSync(d);
    const dbPath = createTempT3Db(d, [
      { run_id: 'night-a', workflow: 'paios-night', version: 4, idempotency_key: 'night/2026-12-02/', input_json: JSON.stringify({ date: '2026-12-02' }), status: 'completed', started_at: '2026-12-02T14:00:00.000Z', ended_at: '2026-12-02T14:40:00.000Z' },
      { run_id: 'night-b', workflow: 'paios-night', version: 4, idempotency_key: 'night/2026-12-02/rerun', input_json: JSON.stringify({ date: '2026-12-02' }), status: 'completed', started_at: '2026-12-02T15:00:00.000Z', ended_at: '2026-12-02T15:40:00.000Z' },
    ], [
      nightStep('night-a', 'mode', 'assigned'), nightStep('night-a', 'apick-0', { item: null, why: '队列做完了' }), nightStep('night-a', 'report', '夜班报告'),
      nightStep('night-b', 'mode', 'assigned'), nightStep('night-b', 'apick-0', { item: null, why: '队列做完了' }), nightStep('night-b', 'report', '夜班报告'),
    ]);
    const reportsDir = path.join(d, 'reports'); fs.mkdirSync(reportsDir);
    const repFile = path.join(reportsDir, '2026-12-02.json');
    const rep = (runId) => JSON.stringify({ date: '2026-12-02', runId, mode: 'assigned', early: true, items: [], counts: { merged: 0, parked: 0, waitingOwner: 0, skipped: 0 } });
    fs.writeFileSync(repFile, rep('night-a'));
    let swapped = false;
    const res = await runVerify({
      mode: 'night', date: '2026-12-02', ...NIGHT_WIN, nowMs,
      projectsFile, t3Db: dbPath, reportsDir, outDir: path.join(d, 'out'), write: false,
      runGh: async () => { if (!swapped) { swapped = true; fs.writeFileSync(repFile, rep('night-b')); } return '[]'; },
      runRetroDay: noRetro,
    });
    assert.ok(swapped, '覆盖动作没有发生在核对途中，测试没测到');
    assert.equal(res.result.window.runId, 'night-a');
    const located = res.result.reportComparison.checks.filter(c => c.category === 'run' && c.status === '一致').map(c => c.target);
    assert.deepEqual(located, ['夜班主运行 (night-a)'], JSON.stringify(res.result.reportComparison.checks, null, 2));

    // B) 没有早报、同日两班：前一班 v3 测试班写了共享停班键，最近一班是正常收工的指派班
    const d2 = path.join(tmp, 'nohalt'); fs.mkdirSync(d2);
    const db2 = createTempT3Db(d2, [
      { run_id: 'night-x', workflow: 'paios-night', version: 3, idempotency_key: 'night/2026-12-02/', input_json: JSON.stringify({ date: '2026-12-02' }), status: 'completed', started_at: '2026-12-02T13:00:00.000Z', ended_at: '2026-12-02T13:30:00.000Z' },
      { run_id: 'night-y', workflow: 'paios-night', version: 4, idempotency_key: 'night/2026-12-02/rerun', input_json: JSON.stringify({ date: '2026-12-02' }), status: 'completed', started_at: '2026-12-02T14:00:00.000Z', ended_at: '2026-12-02T14:30:00.000Z' },
    ], [
      nightStep('night-y', 'mode', 'assigned'), nightStep('night-y', 'apick-0', { item: null, why: '队列做完了' }), nightStep('night-y', 'report', '夜班报告'),
    ], [{ key: 'paios/night/2026-12-02/halt', value: '前一班撞了停班键' }]);
    const r2Dir = path.join(d2, 'reports'); fs.mkdirSync(r2Dir);
    const res2 = await runVerify({
      mode: 'night', date: '2026-12-02', ...NIGHT_WIN, nowMs,
      projectsFile, t3Db: db2, reportsDir: r2Dir, outDir: path.join(d2, 'out'), write: false,
      runGh: async () => '[]', runRetroDay: noRetro,
    });
    assert.equal(res2.result.window.runId, 'night-y');
    assert.match(res2.result.window.note, /night-y/);
    assert.equal(res2.result.reportComparison.night.haltStatus, 'not-halted', JSON.stringify(res2.result.reportComparison.night));

    // C) 定位不到单班（早报的 runId 在 T3 同日父运行里找不到）：停班只有日期级记录时，摘要写明未归属单班
    const d3 = path.join(tmp, 'datelevel'); fs.mkdirSync(d3);
    const db3 = createTempT3Db(d3, [
      { run_id: 'night-p', workflow: 'paios-night', version: 3, idempotency_key: 'night/2026-12-02/', input_json: JSON.stringify({ date: '2026-12-02' }), status: 'completed', started_at: '2026-12-02T15:00:00.000Z', ended_at: '2026-12-02T15:30:00.000Z' },
      { run_id: 'night-q', workflow: 'paios-night', version: 3, idempotency_key: 'night/2026-12-02/rerun', input_json: JSON.stringify({ date: '2026-12-02' }), status: 'completed', started_at: '2026-12-02T16:00:00.000Z', ended_at: '2026-12-02T16:30:00.000Z' },
    ], [], [{ key: 'paios/night/2026-12-02/halt', value: '撞了停班键' }]);
    const r3Dir = path.join(d3, 'reports'); fs.mkdirSync(r3Dir);
    fs.writeFileSync(path.join(r3Dir, '2026-12-02.json'), JSON.stringify({ date: '2026-12-02', runId: 'night-zzz', items: [], counts: { merged: 0, parked: 0, waitingOwner: 0, skipped: 0 } }));
    const res3 = await runVerify({
      mode: 'night', date: '2026-12-02', ...NIGHT_WIN, nowMs,
      projectsFile, t3Db: db3, reportsDir: r3Dir, outDir: path.join(d3, 'out'), write: false,
      runGh: async () => '[]', runRetroDay: noRetro,
    });
    assert.equal(res3.result.window.runId, undefined);
    assert.equal(res3.result.reportComparison.night.haltStatus, 'halted');
    assert.match(res3.summary, /停班状态：已停班（撞了停班键；依据是当日共享停班记录，未归属单班）/);

    // D) 没有早报、同日两班，最近一班是正常收工的测试班（v3）：时段保留固定窗口，但取活和停班仍按选中的这一班核验
    const d4 = path.join(tmp, 'v3latest'); fs.mkdirSync(d4);
    const db4 = createTempT3Db(d4, [
      { run_id: 'night-m', workflow: 'paios-night', version: 4, idempotency_key: 'night/2026-12-02/', input_json: JSON.stringify({ date: '2026-12-02' }), status: 'completed', started_at: '2026-12-02T13:00:00.000Z', ended_at: '2026-12-02T13:30:00.000Z' },
      { run_id: 'night-n', workflow: 'paios-night', version: 3, idempotency_key: 'night/2026-12-02/rerun', input_json: JSON.stringify({ date: '2026-12-02' }), status: 'completed', started_at: '2026-12-02T15:00:00.000Z', ended_at: '2026-12-02T22:58:00.000Z' },
    ], [
      nightStep('night-m', 'mode', 'assigned'),
      nightStep('night-n', 'pick-0-0', doneQueueEmpty), nightStep('night-n', 'pick-1-0', doneQueueEmpty), nightStep('night-n', 'report', '夜班报告'),
    ], [{ key: 'paios/night/2026-12-02/halt', value: '前一班撞了停班键' }]);
    const r4Dir = path.join(d4, 'reports'); fs.mkdirSync(r4Dir);
    const res4 = await runVerify({
      mode: 'night', date: '2026-12-02', ...NIGHT_WIN, nowMs,
      projectsFile, t3Db: db4, reportsDir: r4Dir, outDir: path.join(d4, 'out'), write: false,
      runGh: async () => '[]', runRetroDay: noRetro,
    });
    assert.equal(res4.result.window.from, '2026-12-02T23:00:00+08:00');
    assert.equal(res4.result.window.source, undefined);
    assert.equal(res4.result.window.runId, 'night-n');
    assert.match(res4.summary, /核对班次：.*night-n/);
    assert.equal(res4.result.reportComparison.night.haltStatus, 'not-halted', JSON.stringify(res4.result.reportComparison.night));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
