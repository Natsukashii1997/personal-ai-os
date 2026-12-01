#!/usr/bin/env node
// 只读核对脚本：独立从 GitHub、T3 数据库、本机 Claude 会话记录三处原始记录算出夜班产出，
// 并与夜班报告逐项对照（施工方案 docs/最终施工方案.md 第 7 节、docs/接口约定.md 第 4 节）。
// 约束：只用 Node 24 内置模块；绝对只读（不写 GitHub、T3 数据库只读打开、不改会话记录）；时间一律按北京时间显示。
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const BEIJING_TZ = 'Asia/Shanghai';
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const EXTRA_REPOS = ['Natsukashii1997/personal-ai-os'];
const PR_QUERY_LIMIT = 1000;
const PR_SPLIT_MIN_WINDOW_MS = 60_000;
const PR_SPLIT_MAX_DEPTH = 12;
const ACTIONS_SAMPLE_LIMIT = 40;
const DEFAULT_GH_CONCURRENCY = 2;
const INNER_GH_CONCURRENCY = 2;

// workflow_steps 里不属于实际执行的等待/排队类型
const NON_ACTIVE_STEP_KINDS = new Set(['queue', 'wait', 'ask', 'sleep', 'timer', 'signal']);

const DEFAULT_PROJECTS_FILE = path.join(os.homedir(), 'Documents/ChatGPT/个人/work/digital-twin/projects.json');
const DEFAULT_T3_DB = path.join(os.homedir(), '.t3/userdata/statev2.sqlite');
const DEFAULT_APP_SUPPORT = path.join(os.homedir(), 'Library/Application Support/personal-ai-os');
const DEFAULT_REPORTS_DIR = path.join(DEFAULT_APP_SUPPORT, 'reports');
const DEFAULT_OUT_DIR = path.join(DEFAULT_APP_SUPPORT, 'verify');
const DEFAULT_RETRO_SCRIPT = path.join(
  os.homedir(),
  'Documents/ChatGPT/个人/work/my-skills/skills/session-retro/scripts/session_retro.py',
);

const BJ_PARTS_FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: BEIJING_TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

// ------------------------------------------------------------------ 北京时间工具（G-02）

function beijingParts(ms) {
  const parts = {};
  for (const p of BJ_PARTS_FMT.formatToParts(new Date(ms))) {
    if (p.type !== 'literal') parts[p.type] = p.value;
  }
  return parts;
}

export function formatBeijingDate(ms) {
  const p = beijingParts(ms);
  return `${p.year}-${p.month}-${p.day}`;
}

export function formatBeijingDateTime(ms) {
  const p = beijingParts(ms);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

export function formatBeijingIso(ms) {
  const p = beijingParts(ms);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}+08:00`;
}

export function formatBeijingHourBucket(ms) {
  const p = beijingParts(ms);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:00`;
}

export function isValidDateKey(str) {
  if (typeof str !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(str)) return false;
  const [y, m, d] = str.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function addBeijingDays(dateStr, days) {
  if (!isValidDateKey(dateStr)) throw new Error(`无效日期：${dateStr}`);
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const yy = String(dt.getUTCFullYear()).padStart(4, '0');
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function listBeijingHours(fromMs, toMs) {
  if (fromMs >= toMs) return [];
  // 将时间戳对齐到北京时间整点（Asia/Shanghai 固定 UTC+8，无夏令时）
  const startAligned = Math.floor((fromMs + BEIJING_OFFSET_MS) / 3600_000) * 3600_000 - BEIJING_OFFSET_MS;
  const hours = [];
  for (let t = startAligned; t < toMs; t += 3600_000) {
    hours.push({
      hour: formatBeijingHourBucket(t),
      startMs: t,
      endMs: t + 3600_000,
    });
  }
  return hours;
}

export function listBeijingDays(fromMs, toMs) {
  if (fromMs >= toMs) return [];
  const startDay = formatBeijingDate(fromMs);
  const endDay = formatBeijingDate(toMs - 1);
  const days = [];
  let cur = startDay;
  while (cur <= endDay) {
    days.push(cur);
    cur = addBeijingDays(cur, 1);
  }
  return days;
}

export function parseIsoMs(str) {
  if (typeof str !== 'string' || !str.trim()) return null;
  const ms = Date.parse(str);
  return Number.isFinite(ms) ? ms : null;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

// ------------------------------------------------------------------ 路径安全解析（防止覆盖报告或输入文件）

function resolveRealPath(targetPath) {
  const abs = path.resolve(targetPath);
  const tail = [];
  let cur = abs;
  while (true) {
    try {
      const real = fs.realpathSync(cur);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

function isSameOrInside(childPath, dirPath) {
  const c = resolveRealPath(childPath);
  const d = resolveRealPath(dirPath);
  return c === d || c.startsWith(`${d}${path.sep}`);
}

export function validateOutputPath({ outDir, dateKey, reportsDir, protectedPaths = [], allowedRoot = null }) {
  if (!isValidDateKey(dateKey)) throw new Error(`拒绝写入非法日期文件名：${dateKey}`);
  const resolvedDir = resolveRealPath(outDir);
  if (allowedRoot) {
    const resolvedAllowed = resolveRealPath(allowedRoot);
    if (!isSameOrInside(resolvedDir, resolvedAllowed)) {
      throw new Error(`拒绝写入：--out-dir 必须位于允许的核对目录 ${resolvedAllowed} 内（收到 ${resolvedDir}）`);
    }
  }
  const rawTarget = path.resolve(resolvedDir, `${dateKey}.json`);
  if (!rawTarget.startsWith(`${resolvedDir}${path.sep}`)) {
    throw new Error(`输出路径越界：${rawTarget}`);
  }
  // 禁止通过已有符号链接写出到目标目录外或输入文件
  if (fs.existsSync(rawTarget) && fs.lstatSync(rawTarget).isSymbolicLink()) {
    throw new Error(`拒绝覆盖符号链接目标：${rawTarget}`);
  }
  const resolvedTarget = resolveRealPath(rawTarget);
  if (!resolvedTarget.startsWith(`${resolvedDir}${path.sep}`)) {
    throw new Error(`解析后的输出路径越界：${resolvedTarget}`);
  }
  if (reportsDir) {
    const resolvedReports = resolveRealPath(reportsDir);
    if (isSameOrInside(resolvedDir, resolvedReports) || isSameOrInside(resolvedTarget, resolvedReports)) {
      throw new Error(`拒绝写入：输出目录/目标文件与夜班报告目录重合（${resolvedTarget} vs ${resolvedReports}）`);
    }
  }
  for (const inputPath of protectedPaths) {
    if (!inputPath) continue;
    const resolvedInput = resolveRealPath(inputPath);
    if (resolvedTarget === resolvedInput) {
      throw new Error(`拒绝写入：输出目标与输入文件重合（${resolvedTarget}）`);
    }
  }
  return { resolvedDir, target: resolvedTarget };
}

// ------------------------------------------------------------------ 参数解析

export function parseArgs(argv) {
  const opts = {
    night: null,
    from: null,
    to: null,
    date: null,
    projectsFile: DEFAULT_PROJECTS_FILE,
    t3Db: DEFAULT_T3_DB,
    reportsDir: DEFAULT_REPORTS_DIR,
    outDir: DEFAULT_OUT_DIR,
    retroScript: DEFAULT_RETRO_SCRIPT,
    write: true,
    help: false,
  };
  const take = (i, flag) => {
    if (i + 1 >= argv.length) throw new Error(`${flag} 缺少参数值`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--night') opts.night = take(i++, arg);
    else if (arg === '--from') opts.from = take(i++, arg);
    else if (arg === '--to') opts.to = take(i++, arg);
    else if (arg === '--date') opts.date = take(i++, arg);
    else if (arg === '--projects') opts.projectsFile = path.resolve(expandHome(take(i++, arg)));
    else if (arg === '--t3-db') opts.t3Db = path.resolve(expandHome(take(i++, arg)));
    else if (arg === '--reports-dir') opts.reportsDir = path.resolve(expandHome(take(i++, arg)));
    else if (arg === '--out-dir') opts.outDir = path.resolve(expandHome(take(i++, arg)));
    else if (arg === '--retro-script') opts.retroScript = path.resolve(expandHome(take(i++, arg)));
    else if (arg === '--no-write') opts.write = false;
    else throw new Error(`未知参数：${arg}`);
  }
  if (opts.help) return opts;

  if (opts.night && (opts.from || opts.to)) {
    throw new Error('--night 与 --from/--to 不能同时使用');
  }
  if (opts.night) {
    if (!isValidDateKey(opts.night)) throw new Error(`--night 须为有效日期 YYYY-MM-DD：${opts.night}`);
    const nextDay = addBeijingDays(opts.night, 1);
    const fromIso = `${opts.night}T23:00:00+08:00`;
    const toIso = `${nextDay}T07:00:00+08:00`;
    const dateKey = opts.date ?? opts.night;
    if (!isValidDateKey(dateKey)) throw new Error(`--date 须为有效日期 YYYY-MM-DD：${dateKey}`);
    const parsed = {
      ...opts,
      mode: 'night',
      date: dateKey,
      fromMs: Date.parse(fromIso),
      toMs: Date.parse(toIso),
      allowedOutRoot: DEFAULT_OUT_DIR,
    };
    if (parsed.write) {
      validateOutputPath({
        outDir: parsed.outDir,
        dateKey: parsed.date,
        reportsDir: parsed.reportsDir,
        protectedPaths: [path.join(parsed.reportsDir, `${parsed.date}.json`), parsed.projectsFile, parsed.t3Db, parsed.retroScript],
        allowedRoot: parsed.allowedOutRoot,
      });
    }
    return parsed;
  }
  if (!opts.from || !opts.to) {
    throw new Error('请指定 --night <YYYY-MM-DD> 或同时指定 --from <ISO> --to <ISO>');
  }
  const fromMs = parseIsoMs(opts.from);
  const toMs = parseIsoMs(opts.to);
  if (fromMs === null) throw new Error(`--from 不是有效 ISO 时间：${opts.from}`);
  if (toMs === null) throw new Error(`--to 不是有效 ISO 时间：${opts.to}`);
  if (fromMs >= toMs) throw new Error(`--from 必须早于 --to：${opts.from} >= ${opts.to}`);
  const dateKey = opts.date ?? formatBeijingDate(fromMs);
  if (!isValidDateKey(dateKey)) throw new Error(`--date 须为有效日期 YYYY-MM-DD：${dateKey}`);
  const parsed = {
    ...opts,
    mode: 'range',
    date: dateKey,
    fromMs,
    toMs,
    allowedOutRoot: DEFAULT_OUT_DIR,
  };
  if (parsed.write) {
    validateOutputPath({
      outDir: parsed.outDir,
      dateKey: parsed.date,
      reportsDir: parsed.reportsDir,
      protectedPaths: [path.join(parsed.reportsDir, `${parsed.date}.json`), parsed.projectsFile, parsed.t3Db, parsed.retroScript],
      allowedRoot: parsed.allowedOutRoot,
    });
  }
  return parsed;
}

function expandHome(p) {
  return typeof p === 'string' ? p.replace(/^~(?=\/|$)/, os.homedir()) : p;
}

// ------------------------------------------------------------------ 外部只读执行器

function execFileAsync(cmd, args, { timeoutMs = 45_000, maxBuffer = 16 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { encoding: 'utf8', timeout: timeoutMs, maxBuffer }, (err, stdout, stderr) => {
      if (err) {
        const e = new Error(`${cmd} ${args.slice(0, 3).join(' ')} 失败：${(stderr || err.message).trim()}`);
        e.code = err.code;
        e.stdout = stdout;
        e.stderr = stderr;
        reject(e);
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

const TRANSIENT_GH_ERR = /EOF|ECONNRESET|ETIMEDOUT|EAI_AGAIN|TLS|socket hang up|HTTP 5\d\d|secondary rate limit/i;

export async function defaultRunGh(args) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const { stdout } = await execFileAsync('gh', args, { timeoutMs: 45_000 });
      return stdout;
    } catch (err) {
      lastErr = err;
      const msg = `${err?.message || ''} ${err?.stderr || ''}`;
      if (attempt < 2 && TRANSIENT_GH_ERR.test(msg)) {
        await new Promise(r => setTimeout(r, (attempt + 1) * 800));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

export async function defaultRunRetroDay({ scriptPath, date, nextDate }) {
  if (!fs.existsSync(scriptPath)) {
    return { ok: false, reason: `找不到脚本：${scriptPath}` };
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paios-verify-retro-'));
  try {
    let exitCode = 0;
    let stderrText = '';
    try {
      await execFileAsync(
        'python3',
        [scriptPath, 'scan', '--start', date, '--end', nextDate, '--source', 'claude', '--no-default-rules', '--out', tmpDir],
        { timeoutMs: 120_000 },
      );
    } catch (err) {
      // session_retro.py 退出码 3 表示 coverage_status=partial，但已写出 signals.json
      if (err.code === 3) {
        exitCode = 3;
        stderrText = err.stderr || '';
      } else {
        return { ok: false, reason: (err.stderr || err.message || '执行 session_retro.py 失败').trim() };
      }
    }
    const signalsPath = path.join(tmpDir, 'signals.json');
    if (!fs.existsSync(signalsPath)) {
      return { ok: false, reason: `session_retro.py 未生成 signals.json${stderrText ? `：${stderrText.trim()}` : ''}` };
    }
    const raw = fs.readFileSync(signalsPath, 'utf8');
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      return { ok: false, reason: `signals.json 解析失败：${e.message}` };
    }
    return { ok: true, partial: exitCode === 3, data: parsed };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function mapWithConcurrency(items, concurrency, fn) {
  const results = new Array(items.length);
  let nextIdx = 0;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const idx = nextIdx++;
        if (idx >= items.length) return;
        results[idx] = await fn(items[idx], idx);
      }
    }),
  );
  return results;
}

// ------------------------------------------------------------------ 1. 仓库范围

export function loadRepoList(projectsFile, extraRepos = EXTRA_REPOS) {
  const seen = new Set();
  const repos = [];
  const add = (repo, branch = 'main') => {
    if (typeof repo !== 'string') return;
    const trimmed = repo.trim();
    if (!trimmed || !trimmed.includes('/') || seen.has(trimmed)) return;
    seen.add(trimmed);
    repos.push({ repo: trimmed, branch: typeof branch === 'string' && branch.trim() ? branch.trim() : 'main' });
  };

  let error = null;
  try {
    if (!fs.existsSync(projectsFile)) {
      error = `找不到项目清单：${projectsFile}`;
    } else {
      const parsed = JSON.parse(fs.readFileSync(projectsFile, 'utf8'));
      if (!parsed || !Array.isArray(parsed.projects)) {
        error = `项目清单格式错误（缺少 projects 数组）：${projectsFile}`;
      } else {
        for (const p of parsed.projects) {
          if (p && typeof p.github === 'string' && p.github.trim()) {
            add(p.github, p.main || 'main');
          }
        }
      }
    }
  } catch (err) {
    error = `读取项目清单失败：${err.message}`;
  }

  for (const r of extraRepos) add(r, 'main');
  return { repos, error };
}

// ------------------------------------------------------------------ 2. GitHub 产出、主干检查、退回 PR

export function isRevertPr(pr) {
  const body = typeof pr?.body === 'string' ? pr.body : '';
  const title = typeof pr?.title === 'string' ? pr.title.trim() : '';
  // Git / GitHub 自动生成的退回正文格式为「This reverts commit <7-40位十六进制SHA>」，避免文档/说明中提及字面短语误报
  if (/\bThis reverts commit [0-9a-f]{7,40}\b/i.test(body)) return { isRevert: true, matchedBy: 'body' };
  // 仅认标题以 Revert 开头（含 Revert "..." / Revert: ... / revert ...），标题里碰巧出现「撤回」的不算
  if (/^Revert(?:\b|[\s:："'“（(]|$)/i.test(title)) return { isRevert: true, matchedBy: 'title' };
  return { isRevert: false, matchedBy: null };
}

function normalizePrUrl(url) {
  if (typeof url !== 'string') return '';
  return url.trim().split(/[?#]/)[0].replace(/\/+$/, '');
}

function isValidGithubPrUrl(url) {
  return /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+$/.test(normalizePrUrl(url));
}

function parseGhJson(stdout, label) {
  try {
    return JSON.parse(stdout);
  } catch (err) {
    throw new Error(`${label} JSON 解析失败：${err.message}`);
  }
}

function flattenSlurpedArray(raw) {
  if (!Array.isArray(raw)) return [];
  if (raw.length > 0 && Array.isArray(raw[0])) return raw.flat();
  return raw;
}

function isEmptyRepoError(err) {
  const msg = `${err?.message || ''} ${err?.stderr || ''}`;
  return /Git Repository is empty|409/i.test(msg);
}

// 触及 PR 查询上限时自动二分时间窗口补齐；若拆分到最小粒度仍触顶则显式标记 truncated
async function fetchPrListWithSplit({
  runGh,
  repo,
  state,
  qualifier,
  fromMs,
  toMs,
  fields,
  limit = PR_QUERY_LIMIT,
  label,
  depth = 0,
}) {
  const search = `${qualifier}:${formatBeijingIso(fromMs)}..${formatBeijingIso(toMs)}`;
  const out = await runGh([
    'pr', 'list', '--repo', repo, '--state', state,
    '--search', search,
    '--limit', String(limit),
    '--json', fields,
  ]);
  const prs = parseGhJson(out, `${repo} ${label}`);
  if (!Array.isArray(prs)) {
    throw new Error(`${repo} ${label} 返回非数组`);
  }
  if (prs.length < limit) {
    return { prs, truncated: false, warnings: [] };
  }
  const span = toMs - fromMs;
  if (span <= PR_SPLIT_MIN_WINDOW_MS || depth >= PR_SPLIT_MAX_DEPTH) {
    return {
      prs,
      truncated: true,
      warnings: [
        `${repo} ${label} 在 ${formatBeijingIso(fromMs)}..${formatBeijingIso(toMs)} 触及上限 ${limit} 条且无法继续拆分，结果部分覆盖`,
      ],
    };
  }
  const midMs = Math.floor((fromMs + toMs) / 2);
  const left = await fetchPrListWithSplit({
    runGh, repo, state, qualifier, fromMs, toMs: midMs, fields, limit, label, depth: depth + 1,
  });
  const right = await fetchPrListWithSplit({
    runGh, repo, state, qualifier, fromMs: midMs, toMs, fields, limit, label, depth: depth + 1,
  });
  const merged = new Map();
  for (const pr of [...left.prs, ...right.prs]) {
    const key = normalizePrUrl(pr?.url) || `${repo}#${pr?.number}`;
    if (!merged.has(key)) merged.set(key, pr);
  }
  return {
    prs: Array.from(merged.values()),
    truncated: left.truncated || right.truncated,
    warnings: [...left.warnings, ...right.warnings],
  };
}

export function summarizeActionsRuns(runs) {
  let passed = 0;
  let failed = 0;
  let other = 0;
  for (const r of runs) {
    const status = r?.status ?? 'completed';
    const conclusion = r?.conclusion ?? '';
    if (status !== 'completed' || !conclusion) {
      other++;
    } else if (conclusion === 'success') {
      passed++;
    } else if (['failure', 'timed_out', 'startup_failure', 'action_required'].includes(conclusion)) {
      failed++;
    } else {
      other++;
    }
  }
  const decisive = passed + failed;
  return {
    total: runs.length,
    decisive,
    passed,
    failed,
    other,
    passRate: decisive > 0 ? round4(passed / decisive) : null,
  };
}

export async function collectGithubData({
  repos,
  fromMs,
  toMs,
  nowMs = Date.now(),
  runGh = defaultRunGh,
  concurrency = DEFAULT_GH_CONCURRENCY,
  prQueryLimit = PR_QUERY_LIMIT,
}) {
  const fromUtc = new Date(fromMs).toISOString();
  const toUtc = new Date(toMs).toISOString();
  const fromBjIso = formatBeijingIso(fromMs);
  const revertToMs = toMs + 24 * 60 * 60 * 1000;
  const revertToBjIso = formatBeijingIso(revertToMs);
  const observedUntilMs = Math.min(nowMs, revertToMs);
  const observedUntilBjIso = formatBeijingIso(observedUntilMs);
  const observationComplete = nowMs >= revertToMs;

  const hourDefs = listBeijingHours(fromMs, toMs);
  const hourMap = new Map(
    hourDefs.map(h => [h.hour, { hour: h.hour, commits: 0, openedPrs: 0, mergedPrs: 0 }]),
  );

  const githubErrors = [];
  const githubWarnings = [];
  let githubTruncated = false;
  const revertErrors = [];
  const revertWarnings = [];
  let revertTruncated = false;
  const mergedPrList = [];
  const revertPrs = [];
  const byRepo = [];
  const checksByRepo = [];

  if (!observationComplete) {
    revertWarnings.push(
      `24 小时退回观察窗尚未走完（计划观察至 ${revertToBjIso}，实际仅统计至 ${observedUntilBjIso}）`,
    );
  }

  const perRepoResults = await mapWithConcurrency(repos, concurrency, async ({ repo, branch }) => {
    const repoErrors = [];
    const repoWarnings = [];
    let repoTruncated = false;
    const seenSha = new Set();
    const repoCommitsHours = [];
    let openedCount = 0;
    let mergedCount = 0;
    const repoOpenedHours = [];
    const repoMergedPrs = [];
    const activePrNumbers = new Set();

    const recordCommits = (rawItems) => {
      for (const c of rawItems) {
        if (!c || !c.sha || seenSha.has(c.sha)) continue;
        const tsMs = parseIsoMs(c.commit?.committer?.date || c.commit?.author?.date);
        if (tsMs !== null && tsMs >= fromMs && tsMs < toMs) {
          seenSha.add(c.sha);
          repoCommitsHours.push(formatBeijingHourBucket(tsMs));
        }
      }
    };

    // 1) Opened PRs in [from, to)
    try {
      const res = await fetchPrListWithSplit({
        runGh, repo, state: 'all', qualifier: 'created',
        fromMs, toMs, fields: 'number,title,url,createdAt,mergedAt,state',
        limit: prQueryLimit, label: 'openedPrs',
      });
      if (res.truncated) repoTruncated = true;
      repoWarnings.push(...res.warnings);
      for (const pr of res.prs) {
        if (typeof pr?.number === 'number') activePrNumbers.add(pr.number);
        const tsMs = parseIsoMs(pr.createdAt);
        if (tsMs !== null && tsMs >= fromMs && tsMs < toMs) {
          openedCount++;
          repoOpenedHours.push(formatBeijingHourBucket(tsMs));
        }
      }
    } catch (err) {
      repoErrors.push(`openedPrs: ${err.message}`);
    }

    // 2) Merged PRs in [from, to)
    try {
      const res = await fetchPrListWithSplit({
        runGh, repo, state: 'merged', qualifier: 'merged',
        fromMs, toMs, fields: 'number,title,url,createdAt,mergedAt,state',
        limit: prQueryLimit, label: 'mergedPrs',
      });
      if (res.truncated) repoTruncated = true;
      repoWarnings.push(...res.warnings);
      for (const pr of res.prs) {
        if (typeof pr?.number === 'number') activePrNumbers.add(pr.number);
        const tsMs = parseIsoMs(pr.mergedAt);
        if (tsMs !== null && tsMs >= fromMs && tsMs < toMs) {
          mergedCount++;
          repoMergedPrs.push({
            repo,
            number: pr.number,
            title: pr.title ?? '',
            url: normalizePrUrl(pr.url),
            mergedAt: pr.mergedAt,
            mergedAtBeijing: formatBeijingDateTime(tsMs),
            hour: formatBeijingHourBucket(tsMs),
          });
        }
      }
    } catch (err) {
      repoErrors.push(`mergedPrs: ${err.message}`);
    }

    // 3) Updated PRs in [from, to)（捕捉跨时段已有 PR 上的新提交，如返修/放一边草稿 PR）
    try {
      const res = await fetchPrListWithSplit({
        runGh, repo, state: 'all', qualifier: 'updated',
        fromMs, toMs, fields: 'number,updatedAt',
        limit: prQueryLimit, label: 'updatedPrs',
      });
      if (res.truncated) repoTruncated = true;
      repoWarnings.push(...res.warnings);
      for (const pr of res.prs) {
        if (typeof pr?.number === 'number') activePrNumbers.add(pr.number);
      }
    } catch (err) {
      repoErrors.push(`updatedPrs: ${err.message}`);
    }

    // 4) Commits：默认分支 + 仓库其他分支 + 活跃 PR 提交，按 SHA 去重
    const defaultBranchName = branch || 'main';
    const queriedTips = new Set();
    try {
      const apiPath = `repos/${repo}/commits?since=${encodeURIComponent(fromUtc)}&until=${encodeURIComponent(toUtc)}&per_page=100`;
      const out = await runGh(['api', '--paginate', '--slurp', apiPath]);
      const items = flattenSlurpedArray(parseGhJson(out, `${repo} commits`));
      recordCommits(items);
    } catch (err) {
      if (!isEmptyRepoError(err)) {
        repoErrors.push(`commits: ${err.message}`);
      }
    }

    // 4b) 遍历仓库所有分支，捕捉未合并/已放一边任务分支上的提交
    try {
      const out = await runGh(['api', '--paginate', '--slurp', `repos/${repo}/branches?per_page=100`]);
      const branches = flattenSlurpedArray(parseGhJson(out, `${repo} branches`));
      const defaultTip = branches.find(b => b?.name === defaultBranchName)?.commit?.sha;
      if (defaultTip) queriedTips.add(defaultTip);
      const extraBranches = [];
      for (const b of branches) {
        const name = b?.name;
        const tipSha = b?.commit?.sha;
        if (!name || name === defaultBranchName) continue;
        if (tipSha && queriedTips.has(tipSha)) continue;
        if (tipSha) queriedTips.add(tipSha);
        extraBranches.push(name);
      }
      await mapWithConcurrency(extraBranches, INNER_GH_CONCURRENCY, async (bName) => {
        try {
          const apiPath = `repos/${repo}/commits?sha=${encodeURIComponent(bName)}&since=${encodeURIComponent(fromUtc)}&until=${encodeURIComponent(toUtc)}&per_page=100`;
          const bOut = await runGh(['api', '--paginate', '--slurp', apiPath]);
          recordCommits(flattenSlurpedArray(parseGhJson(bOut, `${repo} branch ${bName} commits`)));
        } catch (err) {
          if (!isEmptyRepoError(err)) {
            repoErrors.push(`branch-commits(${bName}): ${err.message}`);
          }
        }
      });
    } catch (err) {
      if (!isEmptyRepoError(err)) {
        repoErrors.push(`branches: ${err.message}`);
      }
    }

    // 4c) 覆盖活跃 PR 的提交（即使原分支已删或来自 fork）
    const prNums = Array.from(activePrNumbers);
    await mapWithConcurrency(prNums, INNER_GH_CONCURRENCY, async (num) => {
      try {
        const out = await runGh(['api', '--paginate', '--slurp', `repos/${repo}/pulls/${num}/commits?per_page=100`]);
        recordCommits(flattenSlurpedArray(parseGhJson(out, `${repo} PR#${num} commits`)));
      } catch (err) {
        repoErrors.push(`pr-commits(#${num}): ${err.message}`);
      }
    });

    // 5) Main branch Actions runs (last 40)，严格按 <fromMs / [fromMs, toMs) / >=toMs 三段切分
    let actionsEntry;
    try {
      const out = await runGh([
        'run', 'list', '--repo', repo, '--branch', defaultBranchName,
        '--limit', String(ACTIONS_SAMPLE_LIMIT),
        '--json', 'conclusion,createdAt,status',
      ]);
      const runs = parseGhJson(out, `${repo} actions runs`);
      if (!Array.isArray(runs) || runs.length === 0) {
        actionsEntry = {
          repo,
          branch: defaultBranchName,
          status: '无检查',
          hasActions: false,
          sampleCount: 0,
          before: null,
          during: null,
          after: null,
          error: null,
        };
      } else {
        const beforeRuns = [];
        const duringRuns = [];
        const afterRuns = [];
        for (const r of runs) {
          const tsMs = parseIsoMs(r.createdAt);
          if (tsMs === null) continue;
          if (tsMs < fromMs) beforeRuns.push(r);
          else if (tsMs < toMs) duringRuns.push(r);
          else afterRuns.push(r);
        }
        actionsEntry = {
          repo,
          branch: defaultBranchName,
          status: 'ok',
          hasActions: true,
          sampleCount: runs.length,
          before: summarizeActionsRuns(beforeRuns),
          during: summarizeActionsRuns(duringRuns),
          after: summarizeActionsRuns(afterRuns),
          error: null,
        };
      }
    } catch (err) {
      actionsEntry = {
        repo,
        branch: defaultBranchName,
        status: 'error',
        hasActions: null,
        sampleCount: 0,
        before: null,
        during: null,
        after: null,
        error: err.message,
      };
    }

    // 6) Revert PRs in [from, min(nowMs, to + 24h))
    const repoReverts = [];
    const repoRevertErrors = [];
    const repoRevertWarnings = [];
    let repoRevertTruncated = false;
    const seenRevert = new Map();
    const revertQueryEndMs = Math.max(fromMs, observedUntilMs);
    const collectCandidates = async (stateFlag, qualifier, label) => {
      if (revertQueryEndMs <= fromMs) return;
      try {
        const res = await fetchPrListWithSplit({
          runGh, repo, state: stateFlag, qualifier,
          fromMs, toMs: revertQueryEndMs,
          fields: 'number,title,url,createdAt,mergedAt,state,body',
          limit: prQueryLimit, label,
        });
        if (res.truncated) repoRevertTruncated = true;
        repoRevertWarnings.push(...res.warnings);
        for (const pr of res.prs) {
          const key = normalizePrUrl(pr.url) || `${repo}#${pr.number}`;
          if (!seenRevert.has(key)) seenRevert.set(key, pr);
        }
      } catch (err) {
        repoRevertErrors.push(`${repo} ${label}: ${err.message}`);
      }
    };
    await collectCandidates('all', 'created', 'revert-created');
    await collectCandidates('merged', 'merged', 'revert-merged');
    for (const pr of seenRevert.values()) {
      const cMs = parseIsoMs(pr.createdAt);
      const mMs = parseIsoMs(pr.mergedAt);
      const inRange =
        (cMs !== null && cMs >= fromMs && cMs < revertQueryEndMs) ||
        (mMs !== null && mMs >= fromMs && mMs < revertQueryEndMs);
      if (!inRange) continue;
      const match = isRevertPr(pr);
      if (match.isRevert) {
        repoReverts.push({
          repo,
          number: pr.number,
          title: pr.title ?? '',
          url: normalizePrUrl(pr.url),
          state: pr.state ?? null,
          createdAt: pr.createdAt ?? null,
          createdAtBeijing: cMs !== null ? formatBeijingDateTime(cMs) : null,
          mergedAt: pr.mergedAt ?? null,
          mergedAtBeijing: mMs !== null ? formatBeijingDateTime(mMs) : null,
          matchedBy: match.matchedBy,
        });
      }
    }

    return {
      repo,
      repoErrors,
      repoWarnings,
      repoTruncated,
      commitCount: seenSha.size,
      openedCount,
      mergedCount,
      repoCommitsHours,
      repoOpenedHours,
      repoMergedPrs,
      actionsEntry,
      repoReverts,
      repoRevertErrors,
      repoRevertWarnings,
      repoRevertTruncated,
    };
  });

  let totalCommits = 0;
  let totalOpenedPrs = 0;
  let totalMergedPrs = 0;
  for (const r of perRepoResults) {
    totalCommits += r.commitCount;
    totalOpenedPrs += r.openedCount;
    totalMergedPrs += r.mergedCount;
    if (r.repoTruncated) githubTruncated = true;
    githubWarnings.push(...r.repoWarnings);
    for (const h of r.repoCommitsHours) {
      const bucket = hourMap.get(h);
      if (bucket) bucket.commits++;
    }
    for (const h of r.repoOpenedHours) {
      const bucket = hourMap.get(h);
      if (bucket) bucket.openedPrs++;
    }
    for (const pr of r.repoMergedPrs) {
      const bucket = hourMap.get(pr.hour);
      if (bucket) bucket.mergedPrs++;
      const { hour: _hour, ...prOut } = pr;
      mergedPrList.push(prOut);
    }
    for (const err of r.repoErrors) githubErrors.push(`${r.repo}: ${err}`);
    byRepo.push({
      repo: r.repo,
      commits: r.commitCount,
      openedPrs: r.openedCount,
      mergedPrs: r.mergedCount,
      errors: r.repoErrors,
    });
    checksByRepo.push(r.actionsEntry);
    revertPrs.push(...r.repoReverts);
    revertErrors.push(...r.repoRevertErrors);
    revertWarnings.push(...r.repoRevertWarnings);
    if (r.repoRevertTruncated) revertTruncated = true;
  }

  mergedPrList.sort((a, b) => (a.mergedAt || '').localeCompare(b.mergedAt || ''));
  revertPrs.sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));

  // 汇总主干检查通过率：严格以时段结束 toMs 为班后起点，不混入班内失败
  const agg = (field) => {
    let total = 0, decisive = 0, passed = 0, failed = 0, other = 0;
    for (const entry of checksByRepo) {
      const s = entry[field];
      if (!s) continue;
      total += s.total;
      decisive += s.decisive;
      passed += s.passed;
      failed += s.failed;
      other += s.other;
    }
    return {
      total,
      decisive,
      passed,
      failed,
      other,
      passRate: decisive > 0 ? round4(passed / decisive) : null,
    };
  };
  const beforeAgg = agg('before');
  const duringAgg = agg('during');
  const afterAgg = agg('after');
  const delta =
    beforeAgg.passRate !== null && afterAgg.passRate !== null
      ? round4(afterAgg.passRate - beforeAgg.passRate)
      : null;
  const reposWithActions = checksByRepo.filter(c => c.hasActions === true).length;
  const reposWithoutActions = checksByRepo.filter(c => c.hasActions === false).length;
  const reposErrored = checksByRepo.filter(c => c.status === 'error').length;

  const githubStatus =
    githubErrors.length >= repos.length * 4
      ? 'error'
      : githubErrors.length > 0 || githubTruncated
        ? 'partial'
        : 'ok';
  const checksStatus =
    reposErrored === 0 ? 'ok' : reposErrored >= repos.length ? 'error' : 'partial';
  const revertsStatus =
    revertErrors.length >= repos.length * 2
      ? 'error'
      : revertErrors.length > 0 || revertTruncated || !observationComplete
        ? 'partial'
        : 'ok';

  return {
    github: {
      status: githubStatus,
      repos: repos.map(r => r.repo),
      projectsLoadError: null,
      totals: {
        commits: totalCommits,
        openedPrs: totalOpenedPrs,
        mergedPrs: totalMergedPrs,
      },
      hourly: Array.from(hourMap.values()),
      byRepo,
      mergedPrList,
      warnings: githubWarnings,
      errors: githubErrors,
    },
    mainChecks: {
      status: checksStatus,
      summary: {
        reposWithActions,
        reposWithoutActions,
        reposErrored,
        before: beforeAgg,
        during: duringAgg,
        after: afterAgg,
        delta,
        degraded: delta !== null ? delta < 0 : null,
      },
      byRepo: checksByRepo,
    },
    reverts: {
      status: revertsStatus,
      windowFrom: fromBjIso,
      windowTo: revertToBjIso,
      observedUntil: observedUntilBjIso,
      observationComplete,
      count: revertPrs.length,
      prs: revertPrs,
      warnings: revertWarnings,
      errors: revertErrors,
    },
  };
}

// ------------------------------------------------------------------ 3. T3 SQLite（严格只读）

export function mergeIntervals(intervals) {
  if (!intervals.length) return [];
  const sorted = intervals
    .filter(([s, e]) => Number.isFinite(s) && Number.isFinite(e) && e > s)
    .sort((a, b) => a[0] - b[0]);
  if (!sorted.length) return [];
  const merged = [[sorted[0][0], sorted[0][1]]];
  for (let i = 1; i < sorted.length; i++) {
    const [s, e] = sorted[i];
    const last = merged[merged.length - 1];
    if (s <= last[1]) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  return merged;
}

function safeParseJson(str) {
  if (typeof str !== 'string' || !str.trim()) return null;
  try {
    return JSON.parse(str);
  } catch {
    return null;
  }
}

export function readT3WorkflowRuns({ dbPath, fromMs, toMs, nowMs = Date.now() }) {
  const hourDefs = listBeijingHours(fromMs, toMs);
  const emptyHourly = hourDefs.map(h => ({ hour: h.hour, activeMinutes: 0, runCount: 0 }));
  const emptyMeta = { runsById: new Map(), allRuns: [] };
  if (!fs.existsSync(dbPath)) {
    return {
      t3: {
        status: 'error',
        dbPath,
        error: `找不到 T3 数据库：${dbPath}`,
        totalRuns: 0,
        totalActiveMinutes: 0,
        runs: [],
        hourly: emptyHourly,
      },
      ...emptyMeta,
    };
  }

  let db;
  try {
    // 绝对只读打开
    db = new DatabaseSync(dbPath, { readOnly: true });
    const table = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='workflow_runs'")
      .get();
    if (!table) {
      return {
        t3: {
          status: 'error',
          dbPath,
          error: 'T3 数据库中缺少 workflow_runs 表',
          totalRuns: 0,
          totalActiveMinutes: 0,
          runs: [],
          hourly: emptyHourly,
        },
        ...emptyMeta,
      };
    }

    // 读取表结构，兼容缺少新列（如 parent_wait / result_json）的极简测试库
    const cols = new Set(db.prepare('PRAGMA table_info(workflow_runs)').all().map(c => c.name));
    const sel = (name) => (cols.has(name) ? name : `NULL AS ${name}`);
    const rows = db
      .prepare(
        `SELECT run_id, workflow, title, status, detail,
                ${sel('result_json')}, started_at, updated_at, ended_at,
                ${sel('parent_run_id')}, ${sel('parent_wait')}, ${sel('idempotency_key')}
         FROM workflow_runs
         ORDER BY started_at ASC`,
      )
      .all();

    // 若存在 workflow_steps 表，读取实际执行步骤区间（排除排队 queue / 等待 wait / 人工 ask）
    const stepsByRun = new Map();
    const stepsTable = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='workflow_steps'")
      .get();
    if (stepsTable) {
      const stepRows = db
        .prepare('SELECT run_id, name, kind, status, started_at, ended_at FROM workflow_steps ORDER BY started_at ASC')
        .all();
      for (const s of stepRows) {
        if (!stepsByRun.has(s.run_id)) stepsByRun.set(s.run_id, []);
        stepsByRun.get(s.run_id).push(s);
      }
    }

    const runsById = new Map();
    const allRuns = [];
    const runsInWindow = [];
    const activeIntervals = [];
    const perRunActiveIntervals = [];

    for (const row of rows) {
      const startMs = parseIsoMs(row.started_at);
      const endMs = parseIsoMs(row.ended_at);
      const steps = stepsByRun.get(row.run_id) ?? null;

      // 计算该 run 的真实执行区间（绝不把纯排队 / waiting 状态虚增成活跃时长）
      const rawRunIntervals = [];
      if (steps && steps.length > 0) {
        for (const s of steps) {
          if (NON_ACTIVE_STEP_KINDS.has(s.kind)) continue;
          const sStart = parseIsoMs(s.started_at);
          if (sStart === null) continue;
          let sEnd = parseIsoMs(s.ended_at);
          if (sEnd === null) {
            if (s.status === 'running') sEnd = Math.max(sStart, nowMs);
            else continue;
          }
          if (sEnd >= sStart) rawRunIntervals.push([sStart, sEnd]);
        }
      } else if (startMs !== null) {
        // 没有 workflow_steps 明细时的回退：仅对已结束的非等待 run 或明确处于 running 的 run 计时；
        // 纯 waiting（未结束且无执行 step）与 skipped 不计活跃时长，避免排队 8 小时虚增 480 分钟
        if (endMs !== null && endMs >= startMs && row.status !== 'waiting' && row.status !== 'skipped') {
          rawRunIntervals.push([startMs, endMs]);
        } else if (row.status === 'running') {
          rawRunIntervals.push([startMs, Math.max(startMs, nowMs)]);
        }
      }

      const clippedRunIntervals = [];
      let hasZeroLenInWindow = false;
      for (const [s, e] of rawRunIntervals) {
        if (e === s) {
          if (s >= fromMs && s < toMs) hasZeroLenInWindow = true;
          continue;
        }
        const lo = Math.max(s, fromMs);
        const hi = Math.min(e, toMs);
        if (hi > lo) clippedRunIntervals.push([lo, hi]);
      }

      const runActiveMerged = mergeIntervals(clippedRunIntervals);
      let runActiveMs = 0;
      for (const [s, e] of runActiveMerged) runActiveMs += e - s;

      const normalized = {
        runId: row.run_id,
        workflow: row.workflow,
        title: row.title ?? '',
        status: row.status,
        detail: row.detail ?? null,
        result: safeParseJson(row.result_json),
        startedAt: row.started_at,
        startedAtBeijing: startMs !== null ? formatBeijingDateTime(startMs) : null,
        endedAt: row.ended_at ?? null,
        endedAtBeijing: endMs !== null ? formatBeijingDateTime(endMs) : null,
        durationMinutes:
          startMs !== null && endMs !== null && endMs >= startMs
            ? round2((endMs - startMs) / 60_000)
            : null,
        activeMinutesInWindow: round2(runActiveMs / 60_000),
        parentRunId: row.parent_run_id ?? null,
        parentWait: row.parent_wait ?? null,
        idempotencyKey: row.idempotency_key ?? null,
      };
      runsById.set(row.run_id, normalized);
      allRuns.push(normalized);

      // 判定该 run 是否属于本时段：
      // 1) 有实际执行区间落入 [fromMs, toMs)，或
      // 2) started_at / ended_at 落入 [fromMs, toMs)（即便处于排队/瞬时完成也能被列出，但活跃分钟数为真实值 0）
      const startedInWindow = startMs !== null && startMs >= fromMs && startMs < toMs;
      const endedInWindow = endMs !== null && endMs > fromMs && endMs <= toMs;
      const inWindow =
        runActiveMerged.length > 0 || hasZeroLenInWindow || startedInWindow || endedInWindow;
      if (!inWindow) continue;

      runsInWindow.push(normalized);
      activeIntervals.push(...runActiveMerged);
      perRunActiveIntervals.push({ intervals: runActiveMerged, startMs });
    }

    const merged = mergeIntervals(activeIntervals);
    let totalActiveMs = 0;
    for (const [s, e] of merged) totalActiveMs += e - s;

    const hourly = hourDefs.map(h => {
      let activeMs = 0;
      for (const [s, e] of merged) {
        const lo = Math.max(s, h.startMs);
        const hi = Math.min(e, h.endMs);
        if (hi > lo) activeMs += hi - lo;
      }
      let runCount = 0;
      for (const r of perRunActiveIntervals) {
        const hasActiveInHour = r.intervals.some(([s, e]) => s < h.endMs && e > h.startMs);
        if (hasActiveInHour) runCount++;
      }
      return {
        hour: h.hour,
        activeMinutes: round2(activeMs / 60_000),
        runCount,
      };
    });

    return {
      t3: {
        status: 'ok',
        dbPath,
        error: null,
        totalRuns: runsInWindow.length,
        totalActiveMinutes: round2(totalActiveMs / 60_000),
        runs: runsInWindow,
        hourly,
      },
      runsById,
      allRuns,
    };
  } catch (err) {
    return {
      t3: {
        status: 'error',
        dbPath,
        error: `读取 T3 数据库失败：${err.message}`,
        totalRuns: 0,
        totalActiveMinutes: 0,
        runs: [],
        hourly: emptyHourly,
      },
      ...emptyMeta,
    };
  } finally {
    if (db) {
      try { db.close(); } catch { /* ignore */ }
    }
  }
}

// ------------------------------------------------------------------ 4. 推荐按钮点击（复用 session_retro.py）

export async function collectButtonClicks({
  fromMs,
  toMs,
  retroScript = DEFAULT_RETRO_SCRIPT,
  runRetroDay = defaultRunRetroDay,
}) {
  const days = listBeijingDays(fromMs, toMs);
  const results = [];
  let allOk = true;
  let anyPartial = false;
  let anyFailed = false;
  let totalEqualButton = 0;
  let totalEqualRecommended = 0;
  const reasons = [];

  for (const date of days) {
    const nextDate = addBeijingDays(date, 1);
    const res = await runRetroDay({ scriptPath: retroScript, date, nextDate });
    if (!res || !res.ok) {
      allOk = false;
      anyFailed = true;
      const reason = res?.reason || '未知错误';
      reasons.push(`${date}: ${reason}`);
      results.push({
        date,
        status: '没算',
        reason,
        coverageStatus: null,
        shortMessagesTotal: null,
        equalButton: null,
        equalRecommended: null,
      });
      continue;
    }

    // 检查数据源目录是否缺失（session_retro.py 遇到目录不存在时仍可能退出 0 且把按钮点击报成 0）
    const rootsMissing = Array.isArray(res.data?.coverage?.roots_missing)
      ? res.data.coverage.roots_missing.filter(Boolean)
      : [];
    if (rootsMissing.length > 0) {
      allOk = false;
      anyFailed = true;
      const reason = `缺少会话数据源目录：${rootsMissing.join('、')}`;
      reasons.push(`${date}: ${reason}`);
      results.push({
        date,
        status: '没算',
        reason,
        coverageStatus: res.data?.coverage_status ?? null,
        shortMessagesTotal: null,
        equalButton: null,
        equalRecommended: null,
      });
      continue;
    }

    const rep = res.data?.signals?.repeats;
    const eqBtn = rep?.short_equal_button_total;
    const eqRec = rep?.short_equal_recommended_total;
    const shortTotal = rep?.short_messages_total;
    if (typeof eqBtn !== 'number' || !Number.isFinite(eqBtn)) {
      allOk = false;
      anyFailed = true;
      const reason = 'signals.json 缺少有效的 signals.repeats.short_equal_button_total';
      reasons.push(`${date}: ${reason}`);
      results.push({
        date,
        status: '没算',
        reason,
        coverageStatus: res.data?.coverage_status ?? null,
        shortMessagesTotal: typeof shortTotal === 'number' ? shortTotal : null,
        equalButton: null,
        equalRecommended: null,
      });
      continue;
    }
    const isPartial = Boolean(res.partial || res.data?.coverage_status === 'partial');
    if (isPartial) anyPartial = true;
    totalEqualButton += eqBtn;
    if (typeof eqRec === 'number' && Number.isFinite(eqRec)) totalEqualRecommended += eqRec;
    results.push({
      date,
      status: isPartial ? '部分覆盖' : 'ok',
      reason: isPartial ? 'session_retro.py 报告 coverage_status=partial' : null,
      coverageStatus: res.data?.coverage_status ?? null,
      shortMessagesTotal: typeof shortTotal === 'number' ? shortTotal : null,
      equalButton: eqBtn,
      equalRecommended: typeof eqRec === 'number' ? eqRec : null,
    });
  }

  const status = anyFailed ? '没算' : anyPartial ? '部分覆盖' : 'ok';
  return {
    status,
    reason: reasons.length ? reasons.join('；') : null,
    source: 'claude',
    days: results,
    totalEqualButton: allOk ? totalEqualButton : null,
    totalEqualRecommended: allOk ? totalEqualRecommended : null,
  };
}

// ------------------------------------------------------------------ 5. 与夜班报告对照（独立提取 T3 子运行 + 唯一核对）

function classifyT3ChildRun(t3Run) {
  const detail = typeof t3Run?.detail === 'string' ? t3Run.detail : '';
  if (t3Run?.status === 'completed') {
    const mergedLabel = t3Run.result?.merged;
    if (mergedLabel === '按要求不合并') return 'completed-unmerged';
    return 'merged';
  }
  // 严格依据 docs/接口约定.md：只有 stopped 且 detail 以「等常浩」开头才算 waiting-owner，waiting 状态不算
  if (t3Run?.status === 'stopped') {
    return detail.startsWith('等常浩') ? 'waiting-owner' : 'parked';
  }
  return t3Run?.status ?? 'unknown';
}

function matchesT3Status(reportStatus, t3Run) {
  const detail = typeof t3Run.detail === 'string' ? t3Run.detail : '';
  const kind = classifyT3ChildRun(t3Run);
  if (reportStatus === 'merged') {
    if (kind === 'merged') return { ok: true, reason: 'T3 状态为 completed' };
    return {
      ok: false,
      reason: `报告标为 merged，T3 run ${t3Run.runId} 实际为 ${t3Run.status}${detail ? `（${detail}）` : ''}${t3Run.result?.merged === '按要求不合并' ? '（按要求不合并）' : ''}`,
    };
  }
  if (reportStatus === 'parked') {
    if (kind === 'parked') return { ok: true, reason: `T3 状态为 stopped${detail ? `（${detail}）` : ''}` };
    return {
      ok: false,
      reason: `报告标为 parked，T3 run ${t3Run.runId} 实际为 ${t3Run.status}${detail ? `（${detail}）` : ''}`,
    };
  }
  if (reportStatus === 'waiting-owner') {
    if (kind === 'waiting-owner') return { ok: true, reason: `T3 状态为 stopped（${detail}）` };
    return {
      ok: false,
      reason: `报告标为 waiting-owner，T3 run ${t3Run.runId} 实际为 ${t3Run.status}${detail ? `（${detail}）` : ''}`,
    };
  }
  return { ok: false, reason: `报告状态未知：${reportStatus}` };
}

export async function compareWithReport({
  reportPath,
  dateKey,
  fromMs,
  toMs,
  mergedPrList,
  runsById,
  allRuns = [],
  t3Status,
  runGh = defaultRunGh,
}) {
  if (!fs.existsSync(reportPath)) {
    return {
      exists: false,
      reportPath,
      status: '无报告',
      error: null,
      mismatchCount: 0,
      checks: [],
    };
  }

  let report;
  try {
    report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  } catch (err) {
    return {
      exists: true,
      reportPath,
      status: '不一致',
      error: `报告文件 JSON 解析失败：${err.message}`,
      mismatchCount: 1,
      checks: [
        {
          category: 'report',
          target: reportPath,
          status: '不一致',
          detail: `报告文件无法解析：${err.message}`,
        },
      ],
    };
  }

  if (!report || !Array.isArray(report.items)) {
    return {
      exists: true,
      reportPath,
      status: '不一致',
      error: '报告缺少 items 数组',
      mismatchCount: 1,
      checks: [
        {
          category: 'report',
          target: reportPath,
          status: '不一致',
          detail: '报告格式畸形：缺少 items 数组',
        },
      ],
    };
  }

  const checks = [];
  const mergedByUrl = new Map(mergedPrList.map(pr => [normalizePrUrl(pr.url), pr]));
  const reportDate = typeof report.date === 'string' && isValidDateKey(report.date) ? report.date : dateKey;
  const runList = allRuns.length ? allRuns : Array.from(runsById.values());

  // 1) 独立定位本次夜班在 T3 中的父运行（paios-night）及其全部实际子运行
  let nightParentRun = null;
  if (t3Status === 'ok') {
    if (report.runId) {
      const found = runsById.get(report.runId);
      if (!found) {
        checks.push({
          category: 'run',
          target: `夜班主运行 (${report.runId})`,
          status: '不一致',
          detail: `T3 数据库中找不到报告声明的夜班主运行 runId=${report.runId}`,
        });
      } else if (found.workflow !== 'paios-night') {
        checks.push({
          category: 'run',
          target: `夜班主运行 (${report.runId})`,
          status: '不一致',
          detail: `报告声明的 runId=${report.runId} 实际工作流为 ${found.workflow}，不是 paios-night`,
        });
      } else {
        nightParentRun = found;
        checks.push({
          category: 'run',
          target: `夜班主运行 (${report.runId})`,
          status: '一致',
          detail: `T3 存在 paios-night 主运行（状态 ${found.status}）`,
        });
      }
    } else if (reportDate) {
      nightParentRun =
        runList.find(r => r.workflow === 'paios-night' && r.idempotencyKey === `night/${reportDate}/`) ?? null;
    }
  }

  // 从 T3 独立提取本次夜班的全部子运行
  const nightChildRunsMap = new Map();
  if (t3Status === 'ok') {
    if (nightParentRun) {
      for (const r of runList) {
        if (r.parentRunId === nightParentRun.runId) nightChildRunsMap.set(r.runId, r);
      }
    }
    if (reportDate) {
      const keyPrefix = `dev/night-${reportDate}-`;
      for (const r of runList) {
        if (r.workflow === 'paios-dev' && typeof r.idempotencyKey === 'string' && r.idempotencyKey.startsWith(keyPrefix)) {
          // 若已有明确的 nightParentRun，只纳入归属同一父运行或无父运行的条目；不同父运行的留在归属检查报错
          if (!nightParentRun || !r.parentRunId || r.parentRunId === nightParentRun.runId) {
            nightChildRunsMap.set(r.runId, r);
          }
        }
      }
    }
  }
  const nightChildRuns = Array.from(nightChildRunsMap.values());
  const childByParentWait = new Map();
  const childByKey = new Map();
  for (const r of nightChildRuns) {
    if (r.parentWait) childByParentWait.set(r.parentWait, r);
    if (r.idempotencyKey) childByKey.set(r.idempotencyKey, r);
  }

  const findChildForItem = (item) => {
    if (item?.runId) return runsById.get(item.runId) ?? null;
    if (!item?.id) return null;
    const byWait = childByParentWait.get(`item-${item.id}`);
    if (byWait) return byWait;
    if (reportDate) {
      const byKey = childByKey.get(`dev/night-${reportDate}-${item.id}/`);
      if (byKey) return byKey;
    }
    return null;
  };

  // 用于唯一性防重与独立计数核对
  const seenItemIds = new Set();
  const matchedChildRunIds = new Set();
  const seenMergedPrUrls = new Set();
  const verifiedMergedPrUrls = new Set();
  const verifiedMergedRunIds = new Set();
  const validSkippedIds = new Set();
  const uniqueReportMergedIds = new Set();
  const uniqueReportParkedIds = new Set();
  const uniqueReportWaitingIds = new Set();

  for (let idx = 0; idx < report.items.length; idx++) {
    const item = report.items[idx];
    const itemId = typeof item?.id === 'string' && item.id.trim() ? item.id.trim() : null;
    const label = itemId || item?.prUrl || item?.runId || `(第 ${idx + 1} 条)`;
    const status = item?.status;

    if (itemId) {
      if (seenItemIds.has(itemId)) {
        checks.push({
          category: 'report',
          target: label,
          status: '不一致',
          detail: `报告中重复出现条目 id="${itemId}"`,
        });
      }
      seenItemIds.add(itemId);
    }

    // 生产格式合法的 skipped（gate 拦截未开跑条目）
    if (status === 'skipped') {
      if (t3Status !== 'ok') {
        checks.push({
          category: 'run',
          target: `${label} (skipped)`,
          status: '不一致',
          detail: 'T3 数据库读取失败，无法确认该 skipped 条目是否真的未开跑',
        });
      } else {
        const unexpectedChild = findChildForItem(item);
        if (unexpectedChild) {
          matchedChildRunIds.add(unexpectedChild.runId);
          checks.push({
            category: 'run',
            target: `${label} (skipped)`,
            status: '不一致',
            detail: `报告标为 skipped 未开跑，但 T3 存在对应子运行 ${unexpectedChild.runId}（状态 ${unexpectedChild.status}）`,
          });
        } else {
          validSkippedIds.add(itemId ?? `#${idx}`);
          checks.push({
            category: 'run',
            target: `${label} (skipped)`,
            status: '一致',
            detail: `未开跑条目（${item?.reason || '门控跳过'}），T3 中无对应子运行`,
          });
        }
      }
      continue;
    }

    // 非 skipped 条目：先解析并核对 T3 子运行归属与状态
    let resolvedRun = null;
    let runIsUniqueAndOwned = false;
    let runStatusMatched = false;

    if (t3Status !== 'ok') {
      checks.push({
        category: 'run',
        target: `${label} (run ${item?.runId ?? '未关联'})`,
        status: '不一致',
        detail: 'T3 数据库读取失败，无法核对该条目的子运行状态',
      });
    } else {
      resolvedRun = findChildForItem(item);
      if (!resolvedRun) {
        checks.push({
          category: 'run',
          target: `${label}${item?.runId ? ` (run ${item.runId})` : ''}`,
          status: '不一致',
          detail: item?.runId
            ? `T3 数据库中找不到 runId=${item.runId}`
            : `T3 中找不到条目 ${label} 对应的夜班子运行（parent_wait=item-${itemId ?? '?'}）`,
        });
      } else if (matchedChildRunIds.has(resolvedRun.runId)) {
        checks.push({
          category: 'run',
          target: `${label} (run ${resolvedRun.runId})`,
          status: '不一致',
          detail: `报告重复引用同一个 T3 子运行 ${resolvedRun.runId}`,
        });
      } else if (nightParentRun && resolvedRun.parentRunId !== nightParentRun.runId) {
        checks.push({
          category: 'run',
          target: `${label} (run ${resolvedRun.runId})`,
          status: '不一致',
          detail: `子运行 ${resolvedRun.runId} 归属父运行 ${resolvedRun.parentRunId ?? '无'}，不属于本次夜班 ${nightParentRun.runId}`,
        });
      } else {
        matchedChildRunIds.add(resolvedRun.runId);
        runIsUniqueAndOwned = true;
        const m = matchesT3Status(status, resolvedRun);
        runStatusMatched = m.ok;
        checks.push({
          category: 'run',
          target: `${label} (run ${resolvedRun.runId})`,
          status: m.ok ? '一致' : '不一致',
          detail: m.reason,
        });
      }
    }

    const uniqueKey = itemId ?? `#${idx}`;
    if (status === 'merged') uniqueReportMergedIds.add(uniqueKey);
    else if (status === 'parked') uniqueReportParkedIds.add(uniqueKey);
    else if (status === 'waiting-owner') uniqueReportWaitingIds.add(uniqueKey);

    // 核对 merged 条目的 GitHub PR 真实状态、时段归属、唯一性与 T3 result.prUrl 对应关系
    if (status === 'merged') {
      const prUrl = normalizePrUrl(item?.prUrl);
      if (!prUrl || !isValidGithubPrUrl(prUrl)) {
        checks.push({
          category: 'pr',
          target: `${label} (${item?.prUrl ?? '无 prUrl'})`,
          status: '不一致',
          detail: '报告标为 merged，但缺少合法 GitHub PR 地址',
        });
      } else if (seenMergedPrUrls.has(prUrl)) {
        checks.push({
          category: 'pr',
          target: `${label} (${prUrl})`,
          status: '不一致',
          detail: `报告重复列出同一个已合并 PR：${prUrl}`,
        });
      } else {
        seenMergedPrUrls.add(prUrl);
        // 检查 PR 与 T3 子运行记录的 prUrl 是否对应
        const t3PrUrl = normalizePrUrl(resolvedRun?.result?.prUrl);
        if (resolvedRun && t3PrUrl && t3PrUrl !== prUrl) {
          checks.push({
            category: 'pr',
            target: `${label} (${prUrl})`,
            status: '不一致',
            detail: `报告 PR 为 ${prUrl}，但对应 T3 子运行 ${resolvedRun.runId} 记录的 PR 为 ${t3PrUrl}`,
          });
          continue;
        }
        let ghMergedInWindow = false;
        let ghDetail = '';
        if (mergedByUrl.has(prUrl)) {
          const hit = mergedByUrl.get(prUrl);
          ghMergedInWindow = true;
          ghDetail = `GitHub 已合并于 ${hit.mergedAtBeijing}（在核对时段内）`;
        } else {
          try {
            const out = await runGh(['pr', 'view', prUrl, '--json', 'state,mergedAt,url']);
            const info = parseGhJson(out, `pr view ${prUrl}`);
            const mMs = parseIsoMs(info.mergedAt);
            if (info.state !== 'MERGED' || mMs === null) {
              ghDetail = `GitHub 上实际状态为 ${info.state ?? '未知'}，未合并`;
            } else if (mMs < fromMs || mMs >= toMs) {
              ghDetail = `GitHub 已合并，但合并时间 ${formatBeijingDateTime(mMs)} 不在核对时段内`;
            } else {
              ghMergedInWindow = true;
              ghDetail = `GitHub 已合并于 ${formatBeijingDateTime(mMs)}（在核对时段内，仓库未在项目清单中）`;
            }
          } catch (err) {
            ghDetail = `无法从 GitHub 核实该 PR：${err.message}`;
          }
        }
        if (ghMergedInWindow) {
          verifiedMergedPrUrls.add(prUrl);
          if (runIsUniqueAndOwned && runStatusMatched) {
            verifiedMergedRunIds.add(resolvedRun.runId);
          }
          checks.push({
            category: 'pr',
            target: `${label} (${prUrl})`,
            status: '一致',
            detail: ghDetail,
          });
        } else {
          checks.push({
            category: 'pr',
            target: `${label} (${prUrl})`,
            status: '不一致',
            detail: ghDetail,
          });
        }
      }
    }
  }

  // 2) 检查 T3 本次夜班是否存在报告漏报的子运行
  if (t3Status === 'ok') {
    for (const child of nightChildRuns) {
      if (!matchedChildRunIds.has(child.runId)) {
        checks.push({
          category: 'run',
          target: `漏报子运行 (${child.runId})`,
          status: '不一致',
          detail: `T3 本次夜班存在子运行 ${child.runId}（${child.parentWait || child.idempotencyKey || child.workflow}，状态 ${child.status}），但夜班报告未列出`,
        });
      }
    }
  }

  // 3) 按 T3 独立提取的唯一子运行 + 唯一已验 PR 核对汇总计数
  // 若有 nightChildRuns（生产夜班模式），以 T3 全部真实子运行为基准；否则（无父运行的兼容测试格式）以唯一匹配到的子运行集合为基准
  const baselineRuns =
    t3Status !== 'ok'
      ? []
      : nightChildRuns.length > 0 || nightParentRun
        ? nightChildRuns
        : Array.from(matchedChildRunIds).map(id => runsById.get(id)).filter(Boolean);

  const uniqueT3Merged = baselineRuns.filter(r => classifyT3ChildRun(r) === 'merged').length;
  const uniqueT3Parked = baselineRuns.filter(r => classifyT3ChildRun(r) === 'parked').length;
  const uniqueT3Waiting = baselineRuns.filter(r => classifyT3ChildRun(r) === 'waiting-owner').length;

  const counts = report.counts && typeof report.counts === 'object' ? report.counts : {};
  const itemMergedRaw = report.items.filter(i => i?.status === 'merged').length;
  const itemParkedRaw = report.items.filter(i => i?.status === 'parked').length;
  const itemWaitingRaw = report.items.filter(i => i?.status === 'waiting-owner').length;
  const itemSkippedRaw = report.items.filter(i => i?.status === 'skipped').length;

  const reportedMerged = counts.merged;
  const mergedOk =
    typeof reportedMerged === 'number' &&
    t3Status === 'ok' &&
    reportedMerged === itemMergedRaw &&
    reportedMerged === uniqueReportMergedIds.size &&
    reportedMerged === uniqueT3Merged &&
    reportedMerged === verifiedMergedPrUrls.size &&
    reportedMerged === verifiedMergedRunIds.size;
  checks.push({
    category: 'count',
    target: 'counts.merged',
    status: mergedOk ? '一致' : '不一致',
    detail: mergedOk
      ? `报告 counts.merged=${reportedMerged}，与唯一条目(${uniqueReportMergedIds.size})、T3 唯一 completed 子运行(${uniqueT3Merged})、GitHub 唯一已合并 PR(${verifiedMergedPrUrls.size}) 一致`
      : `报告 counts.merged=${reportedMerged ?? '缺失'}，items 中 merged=${itemMergedRaw}（去重 ${uniqueReportMergedIds.size}），T3 唯一 completed 子运行=${t3Status === 'ok' ? uniqueT3Merged : '未读到'}，GitHub 唯一已合并 PR=${verifiedMergedPrUrls.size}，PR 与 T3 双向核验=${verifiedMergedRunIds.size}`,
  });

  const reportedParked = counts.parked;
  const parkedOk =
    typeof reportedParked === 'number' &&
    t3Status === 'ok' &&
    reportedParked === itemParkedRaw &&
    reportedParked === uniqueReportParkedIds.size &&
    reportedParked === uniqueT3Parked;
  checks.push({
    category: 'count',
    target: 'counts.parked',
    status: parkedOk ? '一致' : '不一致',
    detail: parkedOk
      ? `报告 counts.parked=${reportedParked}，与唯一条目(${uniqueReportParkedIds.size})、T3 唯一 stopped(放一边) 子运行(${uniqueT3Parked}) 一致`
      : `报告 counts.parked=${reportedParked ?? '缺失'}，items 中 parked=${itemParkedRaw}（去重 ${uniqueReportParkedIds.size}），T3 唯一 stopped(放一边)=${t3Status === 'ok' ? uniqueT3Parked : '未读到'}`,
  });

  if (counts.waitingOwner !== undefined || itemWaitingRaw > 0 || uniqueT3Waiting > 0) {
    const reportedWaiting = counts.waitingOwner;
    const waitingOk =
      typeof reportedWaiting === 'number' &&
      t3Status === 'ok' &&
      reportedWaiting === itemWaitingRaw &&
      reportedWaiting === uniqueReportWaitingIds.size &&
      reportedWaiting === uniqueT3Waiting;
    checks.push({
      category: 'count',
      target: 'counts.waitingOwner',
      status: waitingOk ? '一致' : '不一致',
      detail: waitingOk
        ? `报告 counts.waitingOwner=${reportedWaiting}，与唯一条目(${uniqueReportWaitingIds.size})、T3 唯一 stopped(等常浩) 子运行(${uniqueT3Waiting}) 一致`
        : `报告 counts.waitingOwner=${reportedWaiting ?? '缺失'}，items 中 waiting-owner=${itemWaitingRaw}（去重 ${uniqueReportWaitingIds.size}），T3 唯一 stopped(等常浩)=${t3Status === 'ok' ? uniqueT3Waiting : '未读到'}`,
    });
  }

  if (counts.skipped !== undefined || itemSkippedRaw > 0) {
    const reportedSkipped = counts.skipped;
    const skippedOk =
      typeof reportedSkipped === 'number' &&
      t3Status === 'ok' &&
      reportedSkipped === itemSkippedRaw &&
      reportedSkipped === validSkippedIds.size;
    checks.push({
      category: 'count',
      target: 'counts.skipped',
      status: skippedOk ? '一致' : '不一致',
      detail: skippedOk
        ? `报告 counts.skipped=${reportedSkipped}，与未开跑唯一条目(${validSkippedIds.size}) 一致`
        : `报告 counts.skipped=${reportedSkipped ?? '缺失'}，items 中 skipped=${itemSkippedRaw}，经 T3 确认未开跑=${t3Status === 'ok' ? validSkippedIds.size : '未读到'}`,
    });
  }

  const mismatchCount = checks.filter(c => c.status !== '一致').length;
  return {
    exists: true,
    reportPath,
    status: mismatchCount === 0 ? '一致' : '不一致',
    error: null,
    mismatchCount,
    checks,
  };
}

// ------------------------------------------------------------------ 6. 主流程 & 摘要渲染

function pct(rate) {
  if (rate === null || rate === undefined) return '无数据';
  return `${(rate * 100).toFixed(1)}%`;
}

function summarizeActiveHours(hourly, predicate) {
  const active = hourly.filter(predicate).map(h => h.hour);
  if (!active.length) return '无';
  const short = h => h.slice(11, 16); // 北京时间 HH:00
  if (active.length === 1) return `${active[0]}（1 个小时段）`;
  return `${active[0]} ～ ${active[active.length - 1]}（共 ${active.length} 个活跃小时段：${active.map(short).join('、')}）`;
}

export function renderSummary(result) {
  const lines = [];
  const { window: win, github, t3, mainChecks, reverts, buttonClicks, reportComparison } = result;
  lines.push(`【夜班独立核对摘要｜${result.date}】`);
  lines.push(`核对时段（北京时间）：${win.from} ～ ${win.to}`);
  lines.push('');

  // 1. 有没有在干活
  const ghActiveDesc = summarizeActiveHours(
    github.hourly,
    h => h.commits > 0 || h.openedPrs > 0 || h.mergedPrs > 0,
  );
  const t3ActiveDesc = summarizeActiveHours(t3.hourly, h => h.activeMinutes > 0 || h.runCount > 0);
  const ghTag = github.status === 'partial' ? '（部分覆盖）' : github.status === 'error' ? '（读取失败）' : '';
  lines.push(`1. 时段内真实产出${ghTag}`);
  lines.push(
    `   - GitHub（覆盖 ${github.repos.length} 个仓库，含全部分支与活跃 PR 提交）：提交 ${github.totals.commits} 次、开 PR ${github.totals.openedPrs} 个、合并 PR ${github.totals.mergedPrs} 个`,
  );
  lines.push(`   - GitHub 有产出的小时段：${ghActiveDesc}`);
  if (github.projectsLoadError) lines.push(`   - 注意：项目清单读取异常（${github.projectsLoadError}）`);
  if (github.errors.length) lines.push(`   - 注意：GitHub 查询有 ${github.errors.length} 处失败，结果可能不完整`);
  if (github.warnings.length) lines.push(`   - 截断/覆盖告警：${github.warnings.join('；')}`);
  if (t3.status !== 'ok') {
    lines.push(`   - T3 工作流：未读到（${t3.error}）`);
  } else {
    lines.push(
      `   - T3 工作流：共 ${t3.totalRuns} 次运行，累计实际执行 ${t3.totalActiveMinutes} 分钟（活跃时段：${t3ActiveDesc}）`,
    );
    for (const run of t3.runs) {
      const endLabel = run.endedAtBeijing ?? '进行中';
      const detailText = run.detail ? `｜${run.detail}` : '';
      lines.push(
        `     · ${run.workflow} [${run.status}] ${run.startedAtBeijing} ～ ${endLabel}（执行 ${run.activeMinutesInWindow} 分）${detailText}`,
      );
    }
  }
  lines.push('');

  // 2. 主干检查通过率（严格三段：前 / 中 / 后，前后对比以时段结束为班后起点）
  const mc = mainChecks.summary;
  lines.push('2. 主干自动检查通过率（main 分支近 40 次）');
  const beforeStr = `${pct(mc.before.passRate)}（${mc.before.passed}/${mc.before.decisive}）`;
  const duringStr = `${pct(mc.during.passRate)}（${mc.during.passed}/${mc.during.decisive}）`;
  const afterStr = `${pct(mc.after.passRate)}（${mc.after.passed}/${mc.after.decisive}）`;
  const verdictStr =
    mc.degraded === null
      ? '缺前后对比数据'
      : mc.degraded
        ? `变差（${(mc.delta * 100).toFixed(1)} 个百分点）`
        : mc.delta > 0
          ? `变好（+${(mc.delta * 100).toFixed(1)} 个百分点）`
          : '持平';
  lines.push(`   - 时段前：${beforeStr} ｜ 时段内：${duringStr} ｜ 时段后：${afterStr}（前后对比：${verdictStr}）`);
  const noCheckRepos = mainChecks.byRepo.filter(r => r.status === '无检查').map(r => r.repo.split('/')[1] || r.repo);
  lines.push(
    `   - 有检查的仓库 ${mc.reposWithActions} 个，无检查的仓库 ${mc.reposWithoutActions} 个${noCheckRepos.length ? `（${noCheckRepos.join('、')}）` : ''}`,
  );
  if (mc.reposErrored > 0) lines.push(`   - 注意：${mc.reposErrored} 个仓库的检查记录读取失败`);
  lines.push('');

  // 3. 退回 PR
  const revTag = reverts.status === 'partial' ? '（部分覆盖）' : reverts.status === 'error' ? '（读取失败）' : '';
  lines.push(`3. 合并后是否被退回（时段内及之后 24 小时）${revTag}`);
  lines.push(
    `   - 退回类 PR：${reverts.count} 个（统计截止：${reverts.observedUntil}${reverts.observationComplete ? '，24 小时观察窗已完整' : `，观察窗计划至 ${reverts.windowTo}`}）`,
  );
  for (const pr of reverts.prs) {
    lines.push(`     · ${pr.repo}#${pr.number} ${pr.title}（${pr.url}）`);
  }
  if (reverts.warnings.length) lines.push(`   - 告警：${reverts.warnings.join('；')}`);
  if (reverts.errors.length) lines.push(`   - 注意：退回 PR 查询有 ${reverts.errors.length} 处失败`);
  lines.push('');

  // 4. 推荐按钮点击
  lines.push('4. 常浩点推荐按钮次数（Claude 会话记录，按天）');
  for (const d of buttonClicks.days) {
    if (d.status === '没算') {
      lines.push(`   - ${d.date}：没算（${d.reason}）`);
    } else {
      const partialTag = d.status === '部分覆盖' ? '（部分覆盖）' : '';
      lines.push(
        `   - ${d.date}：等于按钮文字 ${d.equalButton} 次（其中首个推荐按钮 ${d.equalRecommended ?? '未知'} 次，短回复共 ${d.shortMessagesTotal ?? '未知'} 次）${partialTag}`,
      );
    }
  }
  lines.push('');

  // 5. 和夜班报告对照
  lines.push('5. 与夜班报告逐项对照');
  if (!reportComparison.exists) {
    lines.push(`   - 未找到对应夜班报告（${reportComparison.reportPath}），跳过对照`);
  } else if (reportComparison.status === '一致') {
    lines.push(`   - 全部一致（共核对 ${reportComparison.checks.length} 项，无差异）`);
  } else {
    lines.push(
      `   - 存在不一致：共 ${reportComparison.checks.length} 项中有 ${reportComparison.mismatchCount} 项对不上`,
    );
    for (const c of reportComparison.checks) {
      lines.push(`     · [${c.status}] ${c.target}：${c.detail}`);
    }
  }

  return lines.join('\n');
}

function writeJsonAtomic({ outDir, dateKey, reportsDir, protectedPaths, allowedRoot = null, data }) {
  const { resolvedDir, target } = validateOutputPath({ outDir, dateKey, reportsDir, protectedPaths, allowedRoot });
  fs.mkdirSync(resolvedDir, { recursive: true });
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, target);
  return target;
}

export async function runVerify(options) {
  const {
    mode = 'range',
    date,
    fromMs,
    toMs,
    projectsFile = DEFAULT_PROJECTS_FILE,
    t3Db = DEFAULT_T3_DB,
    reportsDir = DEFAULT_REPORTS_DIR,
    outDir = DEFAULT_OUT_DIR,
    allowedOutRoot = null,
    retroScript = DEFAULT_RETRO_SCRIPT,
    write = true,
    nowMs = Date.now(),
    runGh = defaultRunGh,
    runRetroDay = defaultRunRetroDay,
    concurrency = DEFAULT_GH_CONCURRENCY,
    prQueryLimit = PR_QUERY_LIMIT,
  } = options;

  const dateKey = date ?? formatBeijingDate(fromMs);
  const reportPath = path.join(reportsDir, `${dateKey}.json`);
  const protectedPaths = [reportPath, projectsFile, t3Db, retroScript];

  // 写盘前先校验输出路径，防止与报告目录或任何输入文件重合
  if (write) {
    validateOutputPath({ outDir, dateKey, reportsDir, protectedPaths, allowedRoot: allowedOutRoot });
  }

  const { repos, error: projectsLoadError } = loadRepoList(projectsFile);
  const [ghRes, buttonClicks] = await Promise.all([
    collectGithubData({ repos, fromMs, toMs, nowMs, runGh, concurrency, prQueryLimit }),
    collectButtonClicks({ fromMs, toMs, retroScript, runRetroDay }),
  ]);
  if (projectsLoadError) {
    ghRes.github.projectsLoadError = projectsLoadError;
    if (ghRes.github.status === 'ok') ghRes.github.status = 'partial';
  }

  const { t3, runsById, allRuns } = readT3WorkflowRuns({
    dbPath: t3Db,
    fromMs,
    toMs,
    nowMs,
  });

  const reportComparison = await compareWithReport({
    reportPath,
    dateKey,
    fromMs,
    toMs,
    mergedPrList: ghRes.github.mergedPrList,
    runsById,
    allRuns,
    t3Status: t3.status,
    runGh,
  });

  const result = {
    schemaVersion: 1,
    generatedAt: formatBeijingIso(nowMs),
    date: dateKey,
    mode,
    window: {
      from: formatBeijingIso(fromMs),
      to: formatBeijingIso(toMs),
      fromUtc: new Date(fromMs).toISOString(),
      toUtc: new Date(toMs).toISOString(),
      timezone: BEIJING_TZ,
    },
    github: ghRes.github,
    t3,
    mainChecks: ghRes.mainChecks,
    reverts: ghRes.reverts,
    buttonClicks,
    reportComparison,
  };

  let outputPath = null;
  if (write) {
    outputPath = writeJsonAtomic({ outDir, dateKey, reportsDir, protectedPaths, allowedRoot: allowedOutRoot, data: result });
  }

  const summary = renderSummary(result);
  return { result, summary, outputPath };
}

const HELP_TEXT = `用法：
  node verify/check.mjs --night <YYYY-MM-DD>
      统计 <日期> 23:00 到次日 07:00（北京时间），写出 verify/<日期>.json 并打印中文摘要。
  node verify/check.mjs --from <ISO> --to <ISO> [--date <YYYY-MM-DD>]
      统计任意时段 [from, to)（左闭右开）。

可选项：
  --projects <路径>      项目清单 projects.json（默认 ~/Documents/ChatGPT/个人/work/digital-twin/projects.json）
  --t3-db <路径>         T3 数据库路径（默认 ~/.t3/userdata/statev2.sqlite，始终只读打开）
  --reports-dir <路径>   夜班报告目录（默认 ~/Library/Application Support/personal-ai-os/reports）
  --out-dir <路径>       核对结果输出目录（默认 ~/Library/Application Support/personal-ai-os/verify，禁止与报告目录或输入文件重合）
  --retro-script <路径>  session_retro.py 路径
  --no-write             只打印摘要，不写 JSON 文件
  --help                 显示帮助`;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
      console.log(HELP_TEXT);
      process.exit(0);
    }
    const { summary, outputPath } = await runVerify(opts);
    console.log(summary);
    if (outputPath) console.log(`\n核对结果已写入：${outputPath}`);
  } catch (err) {
    console.error(`核对脚本运行失败：${err.message}`);
    process.exit(2);
  }
}
