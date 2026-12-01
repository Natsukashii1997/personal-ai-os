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
} from '../verify/check.mjs';

function makeTempDir(prefix = 'paios-verify-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createTempT3Db(dir, rows = []) {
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
    INSERT INTO workflow_runs (run_id, workflow, idempotency_key, title, status, detail, started_at, updated_at, ended_at, parent_run_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const r of rows) {
    ins.run(
      r.run_id,
      r.workflow ?? 'paios-dev',
      r.idempotency_key ?? r.run_id,
      r.title ?? '',
      r.status,
      r.detail ?? null,
      r.started_at,
      r.updated_at ?? r.ended_at ?? r.started_at,
      r.ended_at ?? null,
      r.parent_run_id ?? null,
    );
  }
  db.close();
  return dbPath;
}

test('北京时间转换覆盖跨日与跨年，参数解析校验非法输入', () => {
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

  // 非法参数均拒绝
  assert.throws(() => parseArgs(['--night', '2026-02-30']), /无效|--night/);
  assert.throws(() => parseArgs(['--night', '2026-12-01', '--from', '2026-12-01T00:00:00+08:00']), /不能同时/);
  assert.throws(() => parseArgs(['--from', '2026-12-02T00:00:00+08:00', '--to', '2026-12-01T00:00:00+08:00']), /必须早于/);
  assert.throws(() => parseArgs(['--from', '2026-12-01T00:00:00+08:00', '--to', '2026-12-02T00:00:00+08:00', '--date', '../evil']), /--date/);
});

test('退回 PR 判定：命中 This reverts commit 或标题以 Revert 开头，排除标题含「撤回」的普通 PR', () => {
  assert.deepEqual(isRevertPr({ title: 'Revert "修复登录"', body: '' }), { isRevert: true, matchedBy: 'title' });
  assert.deepEqual(isRevertPr({ title: 'revert: back out #12', body: '' }), { isRevert: true, matchedBy: 'title' });
  assert.deepEqual(isRevertPr({ title: '恢复旧逻辑', body: 'This reverts commit abc1234.' }), { isRevert: true, matchedBy: 'body' });
  assert.deepEqual(isRevertPr({ title: '支持撤回草稿功能', body: '普通说明' }), { isRevert: false, matchedBy: null });
  assert.deepEqual(isRevertPr({ title: 'Reverting guide docs', body: '' }), { isRevert: false, matchedBy: null });
});

test('GitHub 统计：按北京时间小时分桶、主干通过率前后对比、无检查标注、退回 PR 与截断告警', async () => {
  const fromMs = Date.parse('2026-12-02T23:00:00+08:00');
  const toMs = Date.parse('2026-12-03T07:00:00+08:00');
  const repos = [
    { repo: 'org/app-a', branch: 'main' },
    { repo: 'org/no-ci', branch: 'main' },
  ];

  const fakeRunGh = async (args) => {
    if (args[0] === 'api' && args[3].startsWith('repos/org/app-a/commits')) {
      // 多页 slurp 结果 + 重复 sha + 一条越界提交
      return JSON.stringify([
        [
          { sha: 's1', commit: { committer: { date: '2026-12-02T15:30:00Z' } } }, // 北京 12-02 23:30
          { sha: 's1', commit: { committer: { date: '2026-12-02T15:30:00Z' } } }, // 重复 sha
        ],
        [
          { sha: 's2', commit: { committer: { date: '2026-12-02T17:15:00Z' } } }, // 北京 12-03 01:15
          { sha: 's3', commit: { committer: { date: '2026-12-02T23:00:00Z' } } }, // 北京 12-03 07:00（右端点不含）
        ],
      ]);
    }
    if (args[0] === 'api' && args[3].startsWith('repos/org/no-ci/commits')) {
      const err = new Error('HTTP 409: Git Repository is empty.');
      err.stderr = 'Git Repository is empty';
      throw err;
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
      if (isRevertWindow && search.startsWith('created:')) {
        return JSON.stringify([
          { number: 11, title: 'Revert "新功能"', url: 'https://github.com/org/app-a/pull/11', createdAt: '2026-12-03T02:00:00Z', mergedAt: '2026-12-03T02:10:00Z', state: 'MERGED', body: 'This reverts commit s1.' },
          { number: 12, title: '消息撤回提示文案优化', url: 'https://github.com/org/app-a/pull/12', createdAt: '2026-12-03T03:00:00Z', mergedAt: null, state: 'OPEN', body: '改文案' },
        ]);
      }
      return '[]';
    }
    if (args[0] === 'run' && args[1] === 'list') {
      const repo = args[args.indexOf('--repo') + 1];
      if (repo === 'org/no-ci') return '[]';
      return JSON.stringify([
        // 时段前：3 成 1 败 1 取消 -> 通过率 3/4 = 0.75
        { conclusion: 'success', status: 'completed', createdAt: '2026-12-02T10:00:00Z' },
        { conclusion: 'success', status: 'completed', createdAt: '2026-12-02T11:00:00Z' },
        { conclusion: 'success', status: 'completed', createdAt: '2026-12-02T12:00:00Z' },
        { conclusion: 'failure', status: 'completed', createdAt: '2026-12-02T13:00:00Z' },
        { conclusion: 'cancelled', status: 'completed', createdAt: '2026-12-02T14:00:00Z' },
        // 时段开始后（时段内 1 成 + 之后 1 败 -> 通过率 1/2 = 0.50，变差 -0.25）
        { conclusion: 'success', status: 'completed', createdAt: '2026-12-02T16:00:00Z' },
        { conclusion: 'failure', status: 'completed', createdAt: '2026-12-03T01:00:00Z' },
        { conclusion: '', status: 'in_progress', createdAt: '2026-12-03T01:30:00Z' },
      ]);
    }
    throw new Error(`未预期的 gh 调用：${args.join(' ')}`);
  };

  const { github, mainChecks, reverts } = await collectGithubData({
    repos,
    fromMs,
    toMs,
    runGh: fakeRunGh,
  });

  assert.equal(github.status, 'ok');
  assert.deepEqual(github.totals, { commits: 2, openedPrs: 1, mergedPrs: 1 });
  const h23 = github.hourly.find(h => h.hour === '2026-12-02 23:00');
  const h01 = github.hourly.find(h => h.hour === '2026-12-03 01:00');
  assert.deepEqual(h23, { hour: '2026-12-02 23:00', commits: 1, openedPrs: 1, mergedPrs: 1 });
  assert.deepEqual(h01, { hour: '2026-12-03 01:00', commits: 1, openedPrs: 0, mergedPrs: 0 });

  assert.equal(mainChecks.summary.reposWithActions, 1);
  assert.equal(mainChecks.summary.reposWithoutActions, 1);
  assert.equal(mainChecks.byRepo.find(r => r.repo === 'org/no-ci').status, '无检查');
  assert.equal(mainChecks.summary.before.passRate, 0.75);
  assert.equal(mainChecks.summary.after.passRate, 0.5);
  assert.equal(mainChecks.summary.delta, -0.25);
  assert.equal(mainChecks.summary.degraded, true);

  // 退回 PR：只命中 #11，不误命中 #12（标题含「撤回」）
  assert.equal(reverts.count, 1);
  assert.equal(reverts.prs[0].number, 11);
  assert.equal(reverts.prs[0].matchedBy, 'body');
});

test('T3 只读 SQLite：列出时段内运行、并发区间并集不超 60 分钟、只读文件可读', () => {
  const tmp = makeTempDir();
  try {
    const dbPath = createTempT3Db(tmp, [
      // 跨小时且相互重叠的两个 run：
      // r1: 北京 2026-12-02 23:10 ~ 23:40（30分）
      // r2: 北京 2026-12-02 23:25 ~ 2026-12-03 00:15（50分）
      // 23:00 小时并集 = 23:10~24:00 = 50 分（不是 30+35=65）；00:00 小时 = 15 分；总活跃 65 分
      {
        run_id: 'r1',
        workflow: 'paios-dev',
        title: '任务 1',
        status: 'completed',
        started_at: '2026-12-02T15:10:00.000Z',
        ended_at: '2026-12-02T15:40:00.000Z',
      },
      {
        run_id: 'r2',
        workflow: 'paios-dev',
        title: '任务 2',
        status: 'stopped',
        detail: '放一边：审查未过',
        started_at: '2026-12-02T15:25:00.000Z',
        ended_at: '2026-12-02T16:15:00.000Z',
      },
      // 时段外的 run，不应计入
      {
        run_id: 'r-old',
        workflow: 'paios-spike',
        title: '更早的测试',
        status: 'completed',
        started_at: '2026-12-01T10:00:00.000Z',
        ended_at: '2026-12-01T10:05:00.000Z',
      },
    ]);
    // 设为只读权限，确保脚本绝不尝试写库
    fs.chmodSync(dbPath, 0o444);

    const fromMs = Date.parse('2026-12-02T23:00:00+08:00');
    const toMs = Date.parse('2026-12-03T07:00:00+08:00');
    const { t3, runsById } = readT3WorkflowRuns({ dbPath, fromMs, toMs, lookupRunIds: ['r-old'] });

    assert.equal(t3.status, 'ok');
    assert.equal(t3.totalRuns, 2);
    assert.equal(t3.totalActiveMinutes, 65);
    assert.equal(t3.runs[0].startedAtBeijing, '2026-12-02 23:10:00');
    assert.equal(t3.runs[1].detail, '放一边：审查未过');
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
    // lookupRunIds 也能查到时段外 run 供报告核对
    assert.equal(runsById.get('r-old')?.workflow, 'paios-spike');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('推荐按钮统计：正常按天汇总、部分覆盖标注、拿不到标「没算」不估算', async () => {
  const fromMs = Date.parse('2026-12-02T23:00:00+08:00');
  const toMs = Date.parse('2026-12-03T07:00:00+08:00');

  const okRes = await collectButtonClicks({
    fromMs,
    toMs,
    runRetroDay: async ({ date }) => ({
      ok: true,
      partial: date === '2026-12-03',
      data: {
        coverage_status: date === '2026-12-03' ? 'partial' : 'complete_for_found_files',
        signals: {
          repeats: {
            short_messages_total: 20,
            short_equal_button_total: date === '2026-12-02' ? 7 : 3,
            short_equal_recommended_total: date === '2026-12-02' ? 6 : 2,
          },
        },
      },
    }),
  });
  assert.equal(okRes.status, '部分覆盖');
  assert.equal(okRes.totalEqualButton, 10);
  assert.equal(okRes.totalEqualRecommended, 8);
  assert.equal(okRes.days[0].status, 'ok');
  assert.equal(okRes.days[1].status, '部分覆盖');

  const failRes = await collectButtonClicks({
    fromMs,
    toMs,
    runRetroDay: async ({ date }) =>
      date === '2026-12-02'
        ? { ok: false, reason: '找不到脚本' }
        : { ok: true, data: { signals: { repeats: { short_equal_button_total: 2 } } } },
  });
  assert.equal(failRes.status, '没算');
  assert.equal(failRes.totalEqualButton, null);
  assert.match(failRes.reason, /找不到脚本/);
  assert.equal(failRes.days[0].status, '没算');
  assert.equal(failRes.days[0].equalButton, null);
});

test('夜班报告逐项对照：全一致通过；PR 未合并/越界、run 状态不符、计数不符均检出不一致', async () => {
  const tmp = makeTempDir();
  try {
    const fromMs = Date.parse('2026-12-02T23:00:00+08:00');
    const toMs = Date.parse('2026-12-03T07:00:00+08:00');

    // 场景 1：报告不存在 -> 无报告
    const noReport = await compareWithReport({
      reportPath: path.join(tmp, 'missing.json'),
      fromMs,
      toMs,
      mergedPrList: [],
      runsById: new Map(),
      t3Status: 'ok',
    });
    assert.equal(noReport.exists, false);
    assert.equal(noReport.status, '无报告');

    // 场景 2：完全一致
    const goodReportPath = path.join(tmp, '2026-12-02.json');
    fs.writeFileSync(
      goodReportPath,
      JSON.stringify({
        date: '2026-12-02',
        startedAt: '2026-12-02T23:00:00+08:00',
        endedAt: '2026-12-03T07:00:00+08:00',
        items: [
          { id: 'i1', status: 'merged', prUrl: 'https://github.com/org/app/pull/1', runId: 'r1' },
          { id: 'i2', status: 'parked', prUrl: null, runId: 'r2' },
          { id: 'i3', status: 'waiting-owner', prUrl: null, runId: 'r3' },
        ],
        counts: { merged: 1, parked: 1, waitingOwner: 1 },
      }),
    );
    const runsById = new Map([
      ['r1', { runId: 'r1', status: 'completed', detail: null }],
      ['r2', { runId: 'r2', status: 'stopped', detail: '放一边：检查未过' }],
      ['r3', { runId: 'r3', status: 'stopped', detail: '等常浩：涉及删数据' }],
    ]);
    const goodRes = await compareWithReport({
      reportPath: goodReportPath,
      fromMs,
      toMs,
      mergedPrList: [
        { url: 'https://github.com/org/app/pull/1', mergedAt: '2026-12-02T16:00:00Z', mergedAtBeijing: '2026-12-03 00:00:00' },
      ],
      runsById,
      t3Status: 'ok',
    });
    assert.equal(goodRes.status, '一致');
    assert.equal(goodRes.mismatchCount, 0);

    // 场景 3：报告造假（PR 实际 OPEN、另一个 PR 合并时间不在时段内、parked 对应 run 却是 completed、计数不对）
    const badReportPath = path.join(tmp, 'bad.json');
    fs.writeFileSync(
      badReportPath,
      JSON.stringify({
        date: '2026-12-02',
        items: [
          { id: 'fake-open', status: 'merged', prUrl: 'https://github.com/org/app/pull/99', runId: 'r1' },
          { id: 'out-of-window', status: 'merged', prUrl: 'https://github.com/org/app/pull/88', runId: 'r-missing' },
          { id: 'wrong-parked', status: 'parked', prUrl: null, runId: 'r1' },
        ],
        counts: { merged: 2, parked: 1, waitingOwner: 0 },
      }),
    );
    const fakeRunGh = async (args) => {
      if (args[0] === 'pr' && args[1] === 'view' && args[2].endsWith('/99')) {
        return JSON.stringify({ state: 'OPEN', mergedAt: null, url: args[2] });
      }
      if (args[0] === 'pr' && args[1] === 'view' && args[2].endsWith('/88')) {
        return JSON.stringify({ state: 'MERGED', mergedAt: '2026-12-01T00:00:00Z', url: args[2] });
      }
      throw new Error(`unexpected gh: ${args.join(' ')}`);
    };
    const badRes = await compareWithReport({
      reportPath: badReportPath,
      fromMs,
      toMs,
      mergedPrList: [],
      runsById,
      t3Status: 'ok',
      runGh: fakeRunGh,
    });
    assert.equal(badRes.status, '不一致');
    assert.ok(badRes.mismatchCount >= 5);
    assert.ok(badRes.checks.some(c => c.target.includes('fake-open') && c.status === '不一致' && /OPEN/.test(c.detail)));
    assert.ok(badRes.checks.some(c => c.target.includes('out-of-window') && c.status === '不一致' && /不在核对时段内/.test(c.detail)));
    assert.ok(badRes.checks.some(c => c.target.includes('r-missing') && c.status === '不一致'));
    assert.ok(badRes.checks.some(c => c.target.includes('wrong-parked') && c.status === '不一致'));
    assert.ok(badRes.checks.some(c => c.target === 'counts.merged' && c.status === '不一致'));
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
