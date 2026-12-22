#!/usr/bin/env node
// 只读核对脚本：独立从 GitHub、T3 数据库、本机 Claude 会话记录三处原始记录算出夜班产出，
// 并与夜班报告逐项对照（施工方案 docs/最终施工方案.md 第 7 节、docs/接口约定.md 第 4 节）。
// 约束：只用 Node 24 内置模块；绝对只读（不写 GitHub、T3 数据库只读打开、不改会话记录）；时间一律按北京时间显示。
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';

const BEIJING_TZ = 'Asia/Shanghai';
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const EXTRA_REPOS = ['Natsukashii1997/personal-ai-os'];
const PR_QUERY_LIMIT = 1000;
const PR_COMMITS_REST_CAP = 250;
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

// ------------------------------------------------------------------ 路径安全解析（独立边界 + 防符号链接重定向）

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

function isLexicallySameOrInside(childAbs, dirAbs) {
  return childAbs === dirAbs || childAbs.startsWith(`${dirAbs}${path.sep}`);
}

function assertNoSymlinkSegments(baseAbs, leafAbs) {
  const rel = path.relative(baseAbs, leafAbs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`路径越出允许目录边界：${leafAbs} 不在 ${baseAbs} 内`);
  }
  const parts = rel ? rel.split(path.sep) : [];
  let cur = baseAbs;
  if (fs.existsSync(cur) && fs.lstatSync(cur).isSymbolicLink()) {
    throw new Error(`拒绝写入：允许目录本身是符号链接（${cur}）`);
  }
  for (const seg of parts) {
    cur = path.join(cur, seg);
    if (fs.existsSync(cur) && fs.lstatSync(cur).isSymbolicLink()) {
      throw new Error(`拒绝写入：输出路径包含符号链接重定向（${cur}）`);
    }
  }
}

export function validateOutputPath({ outDir, dateKey, reportsDir, protectedPaths = [], allowedRoot = null }) {
  if (!isValidDateKey(dateKey)) throw new Error(`拒绝写入非法日期文件名：${dateKey}`);
  const outAbs = path.resolve(outDir);

  // 若限定了允许的根目录，必须独立确定其父目录真实边界，绝不把根目录自身的符号链接目标当作合法边界
  if (allowedRoot) {
    const allowedAbs = path.resolve(allowedRoot);
    const allowedParentReal = resolveRealPath(path.dirname(allowedAbs));
    const expectedAllowedBoundary = path.join(allowedParentReal, path.basename(allowedAbs));
    if (fs.existsSync(allowedAbs) && fs.lstatSync(allowedAbs).isSymbolicLink()) {
      throw new Error(`拒绝写入：默认核对目录本身是符号链接，已被重定向到外部（${allowedAbs}）`);
    }
    const allowedReal = resolveRealPath(allowedAbs);
    if (allowedReal !== expectedAllowedBoundary) {
      throw new Error(`拒绝写入：核对目录被重定向到外部边界（${allowedReal} !== ${expectedAllowedBoundary}）`);
    }
    // 解析 outDir：先检查词法/真实路径都在 expectedAllowedBoundary 内，且中间无符号链接重定向
    const resolvedOut = resolveRealPath(outAbs);
    if (!isLexicallySameOrInside(resolvedOut, expectedAllowedBoundary)) {
      throw new Error(`拒绝写入：--out-dir 必须位于允许的核对目录 ${expectedAllowedBoundary} 内（收到 ${resolvedOut}）`);
    }
    if (isLexicallySameOrInside(outAbs, allowedAbs)) {
      assertNoSymlinkSegments(allowedAbs, outAbs);
    } else if (isLexicallySameOrInside(outAbs, expectedAllowedBoundary)) {
      assertNoSymlinkSegments(expectedAllowedBoundary, outAbs);
    } else {
      throw new Error(`拒绝写入：--out-dir 通过外部链接进入允许目录（${outAbs}）`);
    }
  } else {
    // 未传 allowedRoot（如程序/测试调用）：仍禁止 outDir 本身是符号链接
    if (fs.existsSync(outAbs) && fs.lstatSync(outAbs).isSymbolicLink()) {
      throw new Error(`拒绝写入：输出目录本身是符号链接（${outAbs}）`);
    }
  }

  const resolvedDir = resolveRealPath(outAbs);
  const rawTarget = path.resolve(resolvedDir, `${dateKey}.json`);
  if (!rawTarget.startsWith(`${resolvedDir}${path.sep}`)) {
    throw new Error(`输出路径越界：${rawTarget}`);
  }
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
  let mode, dateKey, fromMs, toMs;
  if (opts.night) {
    if (!isValidDateKey(opts.night)) throw new Error(`--night 须为有效日期 YYYY-MM-DD：${opts.night}`);
    const nextDay = addBeijingDays(opts.night, 1);
    mode = 'night';
    dateKey = opts.date ?? opts.night;
    fromMs = Date.parse(`${opts.night}T23:00:00+08:00`);
    toMs = Date.parse(`${nextDay}T07:00:00+08:00`);
  } else {
    if (!opts.from || !opts.to) {
      throw new Error('请指定 --night <YYYY-MM-DD> 或同时指定 --from <ISO> --to <ISO>');
    }
    fromMs = parseIsoMs(opts.from);
    toMs = parseIsoMs(opts.to);
    if (fromMs === null) throw new Error(`--from 不是有效 ISO 时间：${opts.from}`);
    if (toMs === null) throw new Error(`--to 不是有效 ISO 时间：${opts.to}`);
    if (fromMs >= toMs) throw new Error(`--from 必须早于 --to：${opts.from} >= ${opts.to}`);
    mode = 'range';
    dateKey = opts.date ?? formatBeijingDate(fromMs);
  }
  if (!isValidDateKey(dateKey)) throw new Error(`--date 须为有效日期 YYYY-MM-DD：${dateKey}`);

  const parsed = {
    ...opts,
    mode,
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
  // 按 issue #1 约定：正文含 This reverts commit 或标题以 Revert 开头；标题里碰巧出现「撤回」的不算。
  // 正文要求短语后同一行内出现提交号（裸 SHA、`SHA`、[SHA](…/commit/SHA)、提交网址都算），
  // 只在说明文字里提到这串字的不算（12-01 真跑中 PR #3 正文介绍规则时提到它，曾被误判为退回）。
  if (/This reverts commit\b[^\n]{0,200}?(?<![0-9a-z])[0-9a-f]{7,40}(?![0-9a-z])/i.test(body)) {
    return { isRevert: true, matchedBy: 'body' };
  }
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

function resolvePrHeadInfo(pr, fallbackRepo) {
  const headRepo =
    pr?.headRepository?.nameWithOwner ||
    (pr?.headRepositoryOwner?.login && pr?.headRepository?.name
      ? `${pr.headRepositoryOwner.login}/${pr.headRepository.name}`
      : fallbackRepo);
  const headRef = pr?.headRefOid || pr?.headRefName || null;
  return { headRepo, headRef, headOid: pr?.headRefOid || null };
}

export async function collectGithubData({
  repos,
  fromMs,
  toMs,
  nowMs = Date.now(),
  runGh = defaultRunGh,
  concurrency = DEFAULT_GH_CONCURRENCY,
  prQueryLimit = PR_QUERY_LIMIT,
  prCommitsCap = PR_COMMITS_REST_CAP,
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

  const PR_DETAIL_FIELDS = 'number,title,url,createdAt,mergedAt,updatedAt,state,headRefName,headRefOid,headRepository,headRepositoryOwner';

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
    // candidatePrs: number -> pr 对象（包含 headRefOid / headRepository 等用于查完整源分支历史）
    const candidatePrs = new Map();
    const addCandidatePr = (pr) => {
      if (typeof pr?.number !== 'number') return;
      const existing = candidatePrs.get(pr.number);
      if (!existing || (!existing.headRefOid && pr.headRefOid)) {
        candidatePrs.set(pr.number, { ...existing, ...pr });
      }
    };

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
        fromMs, toMs, fields: PR_DETAIL_FIELDS,
        limit: prQueryLimit, label: 'openedPrs',
      });
      if (res.truncated) repoTruncated = true;
      repoWarnings.push(...res.warnings);
      for (const pr of res.prs) {
        addCandidatePr(pr);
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
        fromMs, toMs, fields: PR_DETAIL_FIELDS,
        limit: prQueryLimit, label: 'mergedPrs',
      });
      if (res.truncated) repoTruncated = true;
      repoWarnings.push(...res.warnings);
      for (const pr of res.prs) {
        addCandidatePr(pr);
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

    // 3) 扩大候选 PR 覆盖范围：查询 updated 落在 [fromMs, max(toMs, nowMs)] 的全部 PR，
    //    捕捉「时段内有提交、但在时段后又有新评论/更新导致 updatedAt 晚于 toMs」的历史 PR（如分叉/长期 PR）
    try {
      const updatedEndMs = Math.max(toMs, nowMs);
      const res = await fetchPrListWithSplit({
        runGh, repo, state: 'all', qualifier: 'updated',
        fromMs, toMs: updatedEndMs,
        fields: 'number,createdAt,updatedAt,headRefName,headRefOid,headRepository,headRepositoryOwner',
        limit: prQueryLimit, label: 'updatedPrs',
      });
      if (res.truncated) repoTruncated = true;
      repoWarnings.push(...res.warnings);
      for (const pr of res.prs) {
        const createdMs = parseIsoMs(pr.createdAt);
        // 仅跳过明确创建晚于 toMs 的 PR（但保留 createdAt 缺失者以免漏判）
        if (createdMs === null || createdMs < toMs) {
          addCandidatePr(pr);
        }
      }
    } catch (err) {
      repoErrors.push(`updatedPrs: ${err.message}`);
    }

    // 4) Commits：默认分支 + 仓库全部非默认分支 + 候选 PR 的完整源分支提交历史，按 SHA 去重
    const defaultBranchName = branch || 'main';
    const queriedTips = new Set(); // key: `${targetRepo}@${sha}`
    try {
      const apiPath = `repos/${repo}/commits?since=${encodeURIComponent(fromUtc)}&until=${encodeURIComponent(toUtc)}&per_page=100`;
      const out = await runGh(['api', '--paginate', '--slurp', apiPath]);
      recordCommits(flattenSlurpedArray(parseGhJson(out, `${repo} commits`)));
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
      if (defaultTip) queriedTips.add(`${repo}@${defaultTip}`);
      const extraBranches = [];
      for (const b of branches) {
        const name = b?.name;
        const tipSha = b?.commit?.sha;
        if (!name || name === defaultBranchName) continue;
        if (tipSha && queriedTips.has(`${repo}@${tipSha}`)) continue;
        if (tipSha) queriedTips.add(`${repo}@${tipSha}`);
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

    // 4c) 候选 PR 完整提交历史：优先查源仓库/源分支的 commits?sha=<headRefOid|headRefName>（不受 250 条上限限制），
    //     若源分支/fork 不可达则回退 pulls/{n}/commits；若回退结果触及 250 条接口上限则显式标 partial 告警
    const prListForCommits = Array.from(candidatePrs.values());
    await mapWithConcurrency(prListForCommits, INNER_GH_CONCURRENCY, async (pr) => {
      const num = pr.number;
      const { headRepo, headRef, headOid } = resolvePrHeadInfo(pr, repo);
      if (headOid && queriedTips.has(`${headRepo}@${headOid}`)) return;
      if (headRef) {
        if (headOid) queriedTips.add(`${headRepo}@${headOid}`);
        try {
          const apiPath = `repos/${headRepo}/commits?sha=${encodeURIComponent(headRef)}&since=${encodeURIComponent(fromUtc)}&until=${encodeURIComponent(toUtc)}&per_page=100`;
          const out = await runGh(['api', '--paginate', '--slurp', apiPath]);
          recordCommits(flattenSlurpedArray(parseGhJson(out, `${headRepo} PR#${num} head commits`)));
          return;
        } catch {
          // 源分支可能已删除或 fork 不可达，尝试回退到 PR commits 接口
        }
      }
      try {
        const out = await runGh(['api', '--paginate', '--slurp', `repos/${repo}/pulls/${num}/commits?per_page=100`]);
        const items = flattenSlurpedArray(parseGhJson(out, `${repo} PR#${num} commits`));
        recordCommits(items);
        if (items.length >= prCommitsCap) {
          repoTruncated = true;
          repoWarnings.push(
            `${repo}#${num} 源分支提交历史不可达，回退 pulls/${num}/commits 触及 ${prCommitsCap} 条上限，提交记录部分覆盖`,
          );
        }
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

  // 汇总主干检查通过率：保留全量三段汇总，同时严格用「前后均有有效结论的同一批仓库」计算趋势
  const aggEntries = (entries, field) => {
    let total = 0, decisive = 0, passed = 0, failed = 0, other = 0;
    for (const entry of entries) {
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
  const beforeAgg = aggEntries(checksByRepo, 'before');
  const duringAgg = aggEntries(checksByRepo, 'during');
  const afterAgg = aggEntries(checksByRepo, 'after');

  const pairedEntries = checksByRepo.filter(
    c => c.hasActions === true && c.before?.decisive > 0 && c.after?.decisive > 0,
  );
  const pairedRepos = pairedEntries.map(c => c.repo);
  const pairedBefore = aggEntries(pairedEntries, 'before');
  const pairedAfter = aggEntries(pairedEntries, 'after');
  const delta =
    pairedRepos.length > 0 && pairedBefore.passRate !== null && pairedAfter.passRate !== null
      ? round4(pairedAfter.passRate - pairedBefore.passRate)
      : null;
  const degraded = delta !== null ? delta < 0 : null;
  const trendStatus =
    delta === null ? '无数据' : delta < 0 ? '变差' : delta > 0 ? '变好' : '持平';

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
      projectsLoadError: null,
      summary: {
        reposWithActions,
        reposWithoutActions,
        reposErrored,
        before: beforeAgg,
        during: duringAgg,
        after: afterAgg,
        pairedRepos,
        pairedBefore,
        pairedAfter,
        delta,
        degraded,
        trendStatus,
      },
      byRepo: checksByRepo,
    },
    reverts: {
      status: revertsStatus,
      projectsLoadError: null,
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

// 夜班第 4 版（指派模式）不按固定 23:00～07:00：可以 23:00 前开班，已开工的一步也可以在截止后做完。
// 先按日期和早报 runId 定位本次核对的那一班（和 compareWithReport 选班一致）：
//   - 早报有 runId：只认同日父运行里 runId 相同的那一班，找不到就不改窗口（早报对照会报不一致）；
//   - 没有早报或早报没写 runId：同日只有一班就用它；多班取最近开班的一班，并在返回值 note 里写明；
// 返回 { runId, note, window }：选班和定时段分开——选中的那一班（不论版本）交给报告对照核验取活和停班；
// window 只在选中指派班时给出它的实际开班到实际收工（还在跑到 nowMs），选中测试班（第 3 版及以前）为 null，保留固定窗口。
// 只读：读不到库、表或没有可选的班时返回 null。合并归属仍由子运行、孙运行和 PR 地址确认，窗口只决定统计范围。
// reportText 是调用方读好的早报原文（没有早报传 null）：整次核对只读一次早报，窗口和报告对照用同一份，
// 核对途中同日另一班覆盖早报文件也不会一半按前班、一半按后班。
export function resolveNightRun({ dbPath, dateKey, reportText = null, nowMs = Date.now() }) {
  if (!dateKey || !fs.existsSync(dbPath)) return null;
  let reportRunId = null;
  const rep = safeParseJson(reportText);
  if (typeof rep?.runId === 'string' && rep.runId.trim()) reportRunId = rep.runId.trim();
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const has = (name) => Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name));
    if (!has('workflow_runs') || !has('workflow_steps')) return null;
    const cols = new Set(db.prepare('PRAGMA table_info(workflow_runs)').all().map(c => c.name));
    if (!cols.has('idempotency_key')) return null;
    const rows = db
      .prepare(`SELECT run_id, started_at, ended_at, idempotency_key, ${cols.has('input_json') ? 'input_json' : 'NULL AS input_json'} FROM workflow_runs WHERE workflow = 'paios-night' ORDER BY started_at ASC`)
      .all();
    const parents = rows.filter(r =>
      (typeof r.idempotency_key === 'string' && r.idempotency_key.startsWith(`night/${dateKey}/`)) ||
      safeParseJson(r.input_json)?.date === dateKey);
    let chosen = null;
    let note = null;
    if (reportRunId) {
      chosen = parents.find(r => r.run_id === reportRunId) ?? null;
    } else if (parents.length === 1) {
      chosen = parents[0];
    } else if (parents.length > 1) {
      chosen = parents[parents.length - 1];
      note = `同日有 ${parents.length} 个夜班父运行且没有早报 runId，按最近开班的一班 ${chosen.run_id} 核对`;
    }
    if (!chosen) return null;
    const picked = { runId: chosen.run_id, note, window: null };
    const mode = db.prepare("SELECT result_json FROM workflow_steps WHERE run_id = ? AND name = 'mode' AND status = 'completed'").get(chosen.run_id);
    if (safeParseJson(mode?.result_json) !== 'assigned') return picked;
    const start = parseIsoMs(chosen.started_at);
    if (start === null) return picked;
    const end = parseIsoMs(chosen.ended_at) ?? nowMs;
    // 右端开区间，收工那一刻的合并也算在内
    return { ...picked, window: { fromMs: start, toMs: end + 1 } };
  } catch {
    return null;
  } finally {
    try { db?.close(); } catch { /* 只读库，关不掉也无妨 */ }
  }
}

export function readT3WorkflowRuns({ dbPath, fromMs, toMs, nowMs = Date.now() }) {
  const hourDefs = listBeijingHours(fromMs, toMs);
  const emptyHourly = hourDefs.map(h => ({ hour: h.hour, activeMinutes: 0, activeTimeKnown: true, runCount: 0 }));
  const emptyMeta = { runsById: new Map(), allRuns: [], stepsByRun: new Map(), refsByRun: new Map(), storeByKey: new Map() };
  if (!fs.existsSync(dbPath)) {
    return {
      t3: {
        status: 'error',
        activeTimeStatus: '未知',
        dbPath,
        error: `找不到 T3 数据库：${dbPath}`,
        totalRuns: 0,
        totalActiveMinutes: null,
        knownActiveMinutes: 0,
        unknownActiveRuns: [],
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
          activeTimeStatus: '未知',
          dbPath,
          error: 'T3 数据库中缺少 workflow_runs 表',
          totalRuns: 0,
          totalActiveMinutes: null,
          knownActiveMinutes: 0,
          unknownActiveRuns: [],
          runs: [],
          hourly: emptyHourly,
        },
        ...emptyMeta,
      };
    }

    const cols = new Set(db.prepare('PRAGMA table_info(workflow_runs)').all().map(c => c.name));
    const sel = (name) => (cols.has(name) ? name : `NULL AS ${name}`);
    const rows = db
      .prepare(
        `SELECT run_id, workflow, ${sel('version')}, title, status, detail,
                ${sel('result_json')}, ${sel('input_json')}, started_at, updated_at, ended_at,
                ${sel('parent_run_id')}, ${sel('parent_wait')}, ${sel('idempotency_key')}
         FROM workflow_runs
         ORDER BY started_at ASC`,
      )
      .all();

    // 读取 workflow_steps（同时用于精确计算实际执行区间与核实 plan/pick/gate/item/after/wait/PR 证据）
    const stepsByRun = new Map();
    const stepsTable = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='workflow_steps'")
      .get();
    if (stepsTable) {
      const stepCols = new Set(db.prepare('PRAGMA table_info(workflow_steps)').all().map(c => c.name));
      const stepSel = (name) => (stepCols.has(name) ? name : `NULL AS ${name}`);
      const stepRows = db
        .prepare(
          `SELECT run_id, name, kind, status, ${stepSel('result_json')}, ${stepSel('detail')}, started_at, ended_at
           FROM workflow_steps ORDER BY started_at ASC`,
        )
        .all();
      for (const s of stepRows) {
        if (!stepsByRun.has(s.run_id)) stepsByRun.set(s.run_id, []);
        stepsByRun.get(s.run_id).push({
          ...s,
          result: safeParseJson(s.result_json),
        });
      }
    }

    // 读取 workflow_run_references（若存在，供核对 PR 归属证据）
    const refsByRun = new Map();
    const refsTable = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='workflow_run_references'")
      .get();
    const refCols = refsTable
      ? new Set(db.prepare('PRAGMA table_info(workflow_run_references)').all().map(c => c.name))
      : new Set();
    // 只是 PR 归属的辅助证据：缺 run_id / url 列时跳过，不拖垮整个 T3 读取
    if (refsTable && refCols.has('run_id') && refCols.has('url')) {
      const refSel = (name) => (refCols.has(name) ? name : `NULL AS ${name}`);
      const refRows = db
        .prepare(`SELECT run_id, ${refSel('kind')}, ${refSel('key')}, url, ${refSel('state')} FROM workflow_run_references`)
        .all();
      for (const ref of refRows) {
        if (!refsByRun.has(ref.run_id)) refsByRun.set(ref.run_id, []);
        refsByRun.get(ref.run_id).push(ref);
      }
    }

    // 读取 workflow_store（若存在，供核对 paios-night 第 2、3 版的 claimed/count/halt/fails/settled 记录）
    const storeByKey = new Map();
    const storeTable = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='workflow_store'")
      .get();
    const storeCols = storeTable
      ? new Set(db.prepare('PRAGMA table_info(workflow_store)').all().map(c => c.name))
      : new Set();
    if (storeTable && storeCols.has('key') && storeCols.has('value_json')) {
      const storeSel = (name) => (storeCols.has(name) ? name : `NULL AS ${name}`);
      const storeRows = db
        .prepare(`SELECT key, value_json, ${storeSel('updated_at')} FROM workflow_store ORDER BY key ASC`)
        .all();
      for (const sr of storeRows) {
        if (typeof sr.key !== 'string') continue;
        storeByKey.set(sr.key, {
          key: sr.key,
          value: safeParseJson(sr.value_json),
          rawValue: sr.value_json,
          updatedAt: sr.updated_at ?? null,
        });
      }
    }

    const runsById = new Map();
    const allRuns = [];
    const runsInWindow = [];
    const activeIntervals = [];
    const perRunActiveIntervals = [];
    const unknownRunsInWindow = [];

    for (const row of rows) {
      const startMs = parseIsoMs(row.started_at);
      const endMs = parseIsoMs(row.ended_at);
      const steps = stepsByRun.get(row.run_id) ?? null;
      const hasStepEvidence = Boolean(stepsTable && steps && steps.length > 0);

      // 仅在存在 workflow_steps 明细时计算实际执行区间；
      // 缺少步骤明细时绝不把 [started_at, ended_at] 整段当成执行时长（保留运行清单并标活跃时间为未知）
      const rawRunIntervals = [];
      let activeTimeKnown = hasStepEvidence;
      if (hasStepEvidence) {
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
      } else if (row.status === 'skipped') {
        // 明确 skipped 的 run 无执行时长
        activeTimeKnown = true;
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
        version: typeof row.version === 'number' ? row.version : null,
        title: row.title ?? '',
        status: row.status,
        detail: row.detail ?? null,
        result: safeParseJson(row.result_json),
        input: safeParseJson(row.input_json),
        startedAt: row.started_at,
        startedAtBeijing: startMs !== null ? formatBeijingDateTime(startMs) : null,
        endedAt: row.ended_at ?? null,
        endedAtBeijing: endMs !== null ? formatBeijingDateTime(endMs) : null,
        durationMinutes:
          startMs !== null && endMs !== null && endMs >= startMs
            ? round2((endMs - startMs) / 60_000)
            : null,
        activeTimeKnown,
        activeMinutesInWindow: activeTimeKnown ? round2(runActiveMs / 60_000) : null,
        parentRunId: row.parent_run_id ?? null,
        parentWait: row.parent_wait ?? null,
        idempotencyKey: row.idempotency_key ?? null,
      };
      runsById.set(row.run_id, normalized);
      allRuns.push(normalized);

      // 判定该 run 是否属于本时段
      const startedInWindow = startMs !== null && startMs >= fromMs && startMs < toMs;
      const endedInWindow = endMs !== null && endMs > fromMs && endMs <= toMs;
      const spansWindow =
        startMs !== null && endMs !== null && startMs < toMs && endMs > fromMs;
      const inWindow =
        runActiveMerged.length > 0 || hasZeroLenInWindow || startedInWindow || endedInWindow || spansWindow;
      if (!inWindow) continue;

      runsInWindow.push(normalized);
      if (activeTimeKnown) {
        activeIntervals.push(...runActiveMerged);
        perRunActiveIntervals.push({ intervals: runActiveMerged });
      } else {
        const spanLo = startMs !== null ? Math.max(startMs, fromMs) : fromMs;
        const spanHi = endMs !== null ? Math.min(endMs, toMs) : Math.min(Math.max(spanLo, nowMs), toMs);
        unknownRunsInWindow.push({ runId: row.run_id, lo: spanLo, hi: Math.max(spanLo, spanHi) });
      }
    }

    const merged = mergeIntervals(activeIntervals);
    let totalActiveMs = 0;
    for (const [s, e] of merged) totalActiveMs += e - s;
    const knownActiveMinutes = round2(totalActiveMs / 60_000);
    const hasUnknownActive = unknownRunsInWindow.length > 0;

    const hourly = hourDefs.map(h => {
      let activeMs = 0;
      for (const [s, e] of merged) {
        const lo = Math.max(s, h.startMs);
        const hi = Math.min(e, h.endMs);
        if (hi > lo) activeMs += hi - lo;
      }
      let runCount = 0;
      for (const r of perRunActiveIntervals) {
        if (r.intervals.some(([s, e]) => s < h.endMs && e > h.startMs)) runCount++;
      }
      const unknownOverlap = unknownRunsInWindow.some(u =>
        u.hi === u.lo ? u.lo >= h.startMs && u.lo < h.endMs : u.lo < h.endMs && u.hi > h.startMs,
      );
      if (unknownOverlap) {
        return {
          hour: h.hour,
          activeMinutes: null,
          activeTimeKnown: false,
          runCount,
        };
      }
      return {
        hour: h.hour,
        activeMinutes: round2(activeMs / 60_000),
        activeTimeKnown: true,
        runCount,
      };
    });

    return {
      t3: {
        status: 'ok',
        activeTimeStatus: hasUnknownActive ? '未知' : 'ok',
        dbPath,
        error: null,
        totalRuns: runsInWindow.length,
        totalActiveMinutes: hasUnknownActive ? null : knownActiveMinutes,
        knownActiveMinutes,
        unknownActiveRuns: unknownRunsInWindow.map(u => u.runId),
        runs: runsInWindow,
        hourly,
      },
      runsById,
      allRuns,
      stepsByRun,
      refsByRun,
      storeByKey,
    };
  } catch (err) {
    return {
      t3: {
        status: 'error',
        activeTimeStatus: '未知',
        dbPath,
        error: `读取 T3 数据库失败：${err.message}`,
        totalRuns: 0,
        totalActiveMinutes: null,
        knownActiveMinutes: 0,
        unknownActiveRuns: [],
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

// ------------------------------------------------------------------ 5. 与夜班报告对照（按请求日期独立定位 T3 父运行 + 计划/门控/身份/PR 全链路证据）

const TERMINAL_NON_COMPLETED_OUTCOMES = new Set(['stopped', 'failed', 'cancelled']);

// 夜班子运行的幂等键：测试模式和一次做完走 paios-dev（dev/night-<日期>-<编号>/），指派模式的分步推进走 paios-task（task/night-<日期>-<编号>/）
const NIGHT_CHILD_KEY_KINDS = ['dev', 'task'];
function nightChildKeys(dateKey, id) {
  return NIGHT_CHILD_KEY_KINDS.map(k => `${k}/night-${dateKey}-${id}/`);
}
function nightChildKeyItemId(key, dateKey) {
  if (!dateKey || typeof key !== 'string' || !key.endsWith('/')) return null;
  for (const k of NIGHT_CHILD_KEY_KINDS) {
    const prefix = `${k}/night-${dateKey}-`;
    if (key.startsWith(prefix)) {
      const id = key.slice(prefix.length, -1).trim();
      return id || null;
    }
  }
  return null;
}

function resolveChildItemStep(t3Run, itemSteps, dateKey, itemIdHint = null) {
  if (!itemSteps || typeof itemSteps.get !== 'function') return null;
  if (itemIdHint && itemSteps.has(itemIdHint)) return itemSteps.get(itemIdHint);
  if (typeof t3Run?.parentWait === 'string' && t3Run.parentWait.startsWith('item-')) {
    const id = t3Run.parentWait.slice('item-'.length).trim();
    if (id && itemSteps.has(id)) return itemSteps.get(id);
  }
  const keyId = nightChildKeyItemId(t3Run?.idempotencyKey, dateKey);
  if (keyId && itemSteps.has(keyId)) return itemSteps.get(keyId);
  if (t3Run?.runId) {
    for (const entry of itemSteps.values()) {
      if (entry?.startRunId === t3Run.runId) return entry;
    }
  }
  return null;
}

function getCompletedItemStepOutcome(itemStep) {
  if (!itemStep || itemStep.waitStatus !== 'completed') return null;
  if (typeof itemStep.outcome !== 'string' || !itemStep.outcome.trim()) return null;
  return itemStep.outcome.trim();
}

function resolveTerminalReason(t3Run, itemStep, fallbackOutcome) {
  const stepReason = typeof itemStep?.result?.reason === 'string' ? itemStep.result.reason : '';
  if (stepReason) return stepReason;
  const runDetail = typeof t3Run?.detail === 'string' ? t3Run.detail : '';
  if (runDetail) return runDetail;
  return fallbackOutcome ?? '';
}

// 分步推进（paios-task）的返回值：{ outcome: done | waiting-owner | parked, steps, decisions, blockers, ended }
const TASK_OUTCOME_KIND = { done: 'merged', 'waiting-owner': 'waiting-owner', parked: 'parked' };
function isTaskResult(v) {
  return Boolean(v && typeof v === 'object' && typeof v.outcome === 'string' && Array.isArray(v.steps));
}
function resolveTaskResult(t3Run, itemStep) {
  const fromStep = itemStep?.result?.value;
  if (isTaskResult(fromStep)) return fromStep;
  if (isTaskResult(t3Run?.result)) return t3Run.result;
  return null;
}
function isTaskChild(t3Run, itemStep) {
  return t3Run?.workflow === 'paios-task' || isTaskResult(itemStep?.result?.value);
}

function classifyT3ChildRun(t3Run, itemStep = null) {
  const stepOutcome = getCompletedItemStepOutcome(itemStep);
  const runStatus = typeof t3Run?.status === 'string' ? t3Run.status : null;

  if (runStatus && stepOutcome && runStatus !== stepOutcome) {
    return 'outcome-conflict';
  }

  const outcome = stepOutcome ?? runStatus;
  if (outcome === 'completed' && isTaskChild(t3Run, itemStep)) {
    const stepVal = itemStep?.result?.value;
    const runVal = t3Run?.result;
    if (isTaskResult(stepVal) && isTaskResult(runVal) && stepVal.outcome !== runVal.outcome) return 'outcome-conflict';
    const tv = resolveTaskResult(t3Run, itemStep);
    return (tv && TASK_OUTCOME_KIND[tv.outcome]) || 'unknown';
  }
  if (outcome === 'completed') {
    const stepMerged = itemStep?.result?.value?.merged;
    const runMerged = t3Run?.result?.merged;
    if (
      (typeof stepMerged === 'string' && stepMerged.startsWith('按要求不合并')) ||
      (typeof runMerged === 'string' && runMerged.startsWith('按要求不合并'))
    ) {
      return 'completed-unmerged';
    }
    return 'merged';
  }
  if (TERMINAL_NON_COMPLETED_OUTCOMES.has(outcome)) {
    const reason = resolveTerminalReason(t3Run, itemStep, outcome);
    return reason.startsWith('等常浩') ? 'waiting-owner' : 'parked';
  }
  return outcome ?? 'unknown';
}

function matchesT3Status(reportStatus, t3Run, itemStep = null) {
  const stepOutcome = getCompletedItemStepOutcome(itemStep);
  const runStatus = typeof t3Run?.status === 'string' ? t3Run.status : null;
  const actualOutcome = stepOutcome ?? runStatus ?? 'unknown';
  const reasonText = resolveTerminalReason(t3Run, itemStep, '');
  const kind = classifyT3ChildRun(t3Run, itemStep);
  const runLabel = t3Run?.runId ? `T3 run ${t3Run.runId}` : `父运行 item-${itemStep?.id ?? '?'}`;

  if (kind === 'outcome-conflict') {
    return {
      ok: false,
      reason: `T3 run ${t3Run.runId} 状态为 ${runStatus}，但父运行 item-${itemStep.id} 返回 outcome=${stepOutcome}，终态口径冲突`,
    };
  }
  if (reportStatus === 'merged') {
    if (kind === 'merged') return { ok: true, reason: 'T3 状态为 completed' };
    const stepMerged = itemStep?.result?.value?.merged;
    const runMerged = t3Run?.result?.merged;
    const unmergedText =
      typeof stepMerged === 'string' && stepMerged.startsWith('按要求不合并')
        ? stepMerged
        : typeof runMerged === 'string' && runMerged.startsWith('按要求不合并')
          ? runMerged
          : '';
    const unmergedNote = unmergedText ? `（${unmergedText}）` : '';
    return {
      ok: false,
      reason: `报告标为 merged，${runLabel} 实际为 ${actualOutcome}${reasonText ? `（${reasonText}）` : ''}${unmergedNote}`,
    };
  }
  if (reportStatus === 'parked') {
    if (kind === 'parked') {
      return { ok: true, reason: `T3 终态为 ${actualOutcome}${reasonText ? `（${reasonText}）` : ''}` };
    }
    return {
      ok: false,
      reason: `报告标为 parked，${runLabel} 实际为 ${actualOutcome}${reasonText ? `（${reasonText}）` : ''}`,
    };
  }
  if (reportStatus === 'waiting-owner') {
    if (kind === 'waiting-owner') {
      return { ok: true, reason: `T3 终态为 ${actualOutcome}${reasonText ? `（${reasonText}）` : ''}` };
    }
    return {
      ok: false,
      reason: `报告标为 waiting-owner，${runLabel} 实际为 ${actualOutcome}${reasonText ? `（${reasonText}）` : ''}`,
    };
  }
  return { ok: false, reason: `报告状态未知：${reportStatus}` };
}

function verifyChildIdentity(itemId, dateKey, t3Run) {
  if (!itemId) {
    return { ok: false, reason: '报告条目缺少 id，无法与 T3 子运行身份核对' };
  }
  const expectedWait = `item-${itemId}`;
  const expectedKeys = dateKey ? nightChildKeys(dateKey, itemId) : [];
  const expectedInputId = dateKey ? `night-${dateKey}-${itemId}` : null;

  let matchedAny = false;
  if (t3Run.parentWait) {
    if (t3Run.parentWait !== expectedWait) {
      return {
        ok: false,
        reason: `条目 id="${itemId}" 与 T3 子运行 ${t3Run.runId} 的 parent_wait="${t3Run.parentWait}" 不符`,
      };
    }
    matchedAny = true;
  }
  if (
    expectedKeys.length > 0 &&
    typeof t3Run.idempotencyKey === 'string' &&
    NIGHT_CHILD_KEY_KINDS.some(k => t3Run.idempotencyKey.startsWith(`${k}/night-`))
  ) {
    if (!expectedKeys.includes(t3Run.idempotencyKey)) {
      return {
        ok: false,
        reason: `条目 id="${itemId}" 与 T3 子运行 ${t3Run.runId} 的 idempotency_key="${t3Run.idempotencyKey}" 不符`,
      };
    }
    matchedAny = true;
  }
  if (t3Run.input && typeof t3Run.input.id === 'string') {
    if (t3Run.input.id !== itemId && t3Run.input.id !== expectedInputId) {
      return {
        ok: false,
        reason: `条目 id="${itemId}" 与 T3 子运行 ${t3Run.runId} 的 input.id="${t3Run.input.id}" 不符`,
      };
    }
    matchedAny = true;
  }
  if (!matchedAny) {
    return {
      ok: false,
      reason: `T3 子运行 ${t3Run.runId} 缺少与条目 id="${itemId}" 对应的身份字段（parent_wait / idempotency_key / input.id）`,
    };
  }
  return { ok: true, reason: '条目身份与 T3 子运行一致' };
}

function extractT3PrUrls(t3Run, stepsByRun, refsByRun) {
  const urls = new Set();
  const addIfPr = (u) => {
    const n = normalizePrUrl(u);
    if (n && isValidGithubPrUrl(n)) urls.add(n);
  };
  if (t3Run?.result?.prUrl) addIfPr(t3Run.result.prUrl);
  // 分步推进：任务返回值里每一步的 PR 都算这件任务的 PR 证据
  if (Array.isArray(t3Run?.result?.steps)) {
    for (const st of t3Run.result.steps) if (st?.prUrl) addIfPr(st.prUrl);
  }
  const steps = stepsByRun?.get(t3Run?.runId) ?? [];
  for (const s of steps) {
    if (s?.result?.prUrl) addIfPr(s.result.prUrl);
  }
  const refs = refsByRun?.get(t3Run?.runId) ?? [];
  for (const ref of refs) {
    if (ref?.url) addIfPr(ref.url);
  }
  return Array.from(urls);
}

const CHILD_HALT_STEP_NAMES = new Set([
  'main-halt-sha',
  'main-halt-unknown',
  'main-halt-confirm',
  'revert-halt',
]);

function extractHaltReasonFromText(why) {
  if (typeof why !== 'string') return null;
  const trimmed = why.trim();
  if (!trimmed) return null;
  if (/^已停班[：:]/.test(trimmed)) {
    return trimmed.replace(/^已停班[：:]\s*/, '').trim() || trimmed;
  }
  if (trimmed.includes('整晚停下')) return trimmed;
  return null;
}

function extractHaltReasonFromChildText(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed || !trimmed.includes('夜班已停班')) return null;
  const mergedMatch = trimmed.match(/已合并，但(.+?)，夜班已停班/);
  if (mergedMatch && mergedMatch[1].trim()) return mergedMatch[1].trim();
  const wrappedMatch = trimmed.match(/夜班已停班[（(]([^）)]+)[）)]/);
  if (wrappedMatch && wrappedMatch[1].trim()) return wrappedMatch[1].trim();
  return trimmed;
}

function extractHaltFromChildren(childRuns = [], itemSteps = new Map(), stepsByRun = new Map(), dateKey = null) {
  const checkedStepIds = new Set();
  for (const child of childRuns ?? []) {
    const itemStep = resolveChildItemStep(child, itemSteps, dateKey);
    if (itemStep?.id) checkedStepIds.add(itemStep.id);
    const mergedCandidates = [child?.result?.merged, itemStep?.result?.value?.merged];
    for (const m of mergedCandidates) {
      const r = extractHaltReasonFromChildText(m);
      if (r) return { reason: r, source: 'child:result' };
    }
    const detailCandidates = [itemStep?.result?.reason, child?.detail];
    for (const d of detailCandidates) {
      const r = extractHaltReasonFromChildText(d);
      if (r) return { reason: r, source: 'child:detail' };
    }
    const childSteps = child?.runId ? (stepsByRun?.get(child.runId) ?? []) : [];
    const haltStep = childSteps.find(
      s => s.status === 'completed' && CHILD_HALT_STEP_NAMES.has(s.name),
    );
    if (haltStep) {
      const fallback =
        (typeof child?.detail === 'string' && child.detail.trim()) ||
        (typeof child?.result?.merged === 'string' && child.result.merged.trim()) ||
        `子运行 ${child.runId} 触发停班步骤 ${haltStep.name}`;
      return { reason: fallback, source: 'child:step' };
    }
  }
  for (const [id, itemStep] of itemSteps?.entries?.() ?? []) {
    if (checkedStepIds.has(id)) continue;
    const mergedReason = extractHaltReasonFromChildText(itemStep?.result?.value?.merged);
    if (mergedReason) return { reason: mergedReason, source: 'child:result' };
    const detailReason = extractHaltReasonFromChildText(itemStep?.result?.reason);
    if (detailReason) return { reason: detailReason, source: 'child:detail' };
  }
  return null;
}

function extractChildItemIds(childRuns = [], dateKey = null) {
  const ids = new Set();
  for (const child of childRuns ?? []) {
    if (typeof child?.parentWait === 'string' && child.parentWait.startsWith('item-')) {
      const id = child.parentWait.slice('item-'.length).trim();
      if (id) ids.add(id);
    }
    const keyId = nightChildKeyItemId(child?.idempotencyKey, dateKey);
    if (keyId) ids.add(keyId);
    if (dateKey && typeof child?.input?.id === 'string') {
      const inputPrefix = `night-${dateKey}-`;
      if (child.input.id.startsWith(inputPrefix)) {
        const id = child.input.id.slice(inputPrefix.length).trim();
        if (id) ids.add(id);
      }
    }
  }
  return ids;
}

// 一班夜班（任意版本）自己的步骤和子运行里出现过的条目编号：取活（plan / pick / apick）、执行（item / after）、子运行
function collectRunTakenIds(entry, stepsByRun, dateKey) {
  const ids = new Set();
  const runId = entry?.parentRun?.runId;
  for (const s of runId ? (stepsByRun?.get(runId) ?? []) : []) {
    if (typeof s?.name !== 'string') continue;
    if (s.name === 'plan' && s.status === 'completed' && Array.isArray(s.result)) {
      for (const it of s.result) if (typeof it?.id === 'string' && it.id.trim()) ids.add(it.id.trim());
      continue;
    }
    if (/^a?pick-/.test(s.name)) {
      const id = s.status === 'completed' ? s.result?.item?.id : null;
      if (typeof id === 'string' && id.trim()) ids.add(id.trim());
      continue;
    }
    for (const prefix of ['item-', 'after-']) {
      if (!s.name.startsWith(prefix)) continue;
      const id = (prefix === 'item-' && s.name.endsWith('/start')
        ? s.name.slice(prefix.length, -'/start'.length)
        : s.name.slice(prefix.length)).trim();
      if (id) ids.add(id);
    }
  }
  for (const id of extractChildItemIds(entry?.childRuns ?? [], dateKey)) ids.add(id);
  return ids;
}

// 停班告警：夜班报告步骤的文字里「⚠ 这一班中途停班：<原因>。停班后没有再合并…」（第 3、4 版同一句）
function extractHaltFromReportText(text) {
  if (typeof text !== 'string') return null;
  const m = text.match(/⚠ 这一班中途停班：([\s\S]*?)。停班后没有再合并/);
  return m && m[1].trim() ? m[1].trim() : null;
}

export function extractNightEvidence({
  parentRun = null,
  parentMatchCount = undefined,
  parentMismatch = false,
  dateKey = null,
  stepsByRun = new Map(),
  storeByKey = new Map(),
  childRuns = [],
  // 同日全部 paios-night 父运行及各自的子运行（含 parentRun 自己）；用来核对晚到预检覆写的是不是别班已取的条目
  sameDayRuns = [],
} = {}) {
  const resolvedParentMatchCount =
    typeof parentMatchCount === 'number' ? parentMatchCount : (parentRun ? 1 : 0);
  const steps = parentRun?.runId ? (stepsByRun?.get(parentRun.runId) ?? []) : [];
  const childItemIds = extractChildItemIds(childRuns, dateKey);

  // 1) 旧版（v1）plan 步骤
  const planStep = steps.find(s => s.name === 'plan' && s.status === 'completed');
  const hasPlanEvidence = Boolean(planStep && Array.isArray(planStep.result));
  const plannedIds = new Set();
  if (hasPlanEvidence) {
    for (const it of planStep.result) {
      if (it && typeof it.id === 'string' && it.id.trim()) plannedIds.add(it.id.trim());
    }
  }
  // 显式第 1 版（version === 1）或已产出有效 plan 步骤时，固定走旧版规则，绝不因 item/after 误切到流水线模式
  const isExplicitV1 = Boolean(parentRun && (parentRun.version === 1 || hasPlanEvidence));

  // 2) 新版（v2/v3）流水线步骤：pick-<线>-<轮>、wait-<线>-<轮>、gate-<编号>、item-<编号>(/start)、after-<编号>
  const pickSteps = [];
  const incompletePickSteps = [];
  const pickedIds = new Set();
  const completedDoneLanes = new Set();
  const pickWaitByKey = new Map();
  const laneEndReasons = [];
  const rawWaitSteps = [];
  const incompleteWaitSteps = [];
  const gates = new Map();
  const itemSteps = new Map();
  const afterSteps = new Map();
  let modeStepValue = null;
  let reportStep = null;
  let sawAssignedPick = false;

  for (const s of steps) {
    if (typeof s.name !== 'string') continue;

    // 第 4 版：开班时记下的模式（assigned 指派 / backlog 测试）
    if (s.name === 'mode') {
      if (s.status === 'completed' && typeof s.result === 'string') modeStepValue = s.result;
      continue;
    }
    // 报告步骤：写完报告文件、拼好飞书文字；它在所有取活线结束之后才跑
    if (s.name === 'report') {
      if (s.status === 'completed') {
        reportStep = { text: typeof s.result === 'string' ? s.result : null, startedAt: s.started_at ?? null, endedAt: s.ended_at ?? null };
      }
      continue;
    }

    // 第 4 版指派模式单线取活：apick-<轮>，结果 { item | null, why }；带 waitMs 的是等额度恢复，不是收工（#160）
    const apickMatch = s.name.match(/^apick-(\d+)$/);
    if (apickMatch) {
      sawAssignedPick = true;
      const round = Number(apickMatch[1]);
      const res = s.status === 'completed' && s.result && typeof s.result === 'object' && 'item' in s.result ? s.result : null;
      const itemId = typeof res?.item?.id === 'string' && res.item.id.trim() ? res.item.id.trim() : null;
      const validCompleted = Boolean(res) && (Boolean(itemId) || res.item === null);
      const waitMs = validCompleted && !itemId && Number.isFinite(res.waitMs) && res.waitMs > 0 ? res.waitMs : 0;
      const kind = validCompleted ? (itemId ? 'item' : waitMs ? 'wait' : 'done') : null;
      const why = validCompleted && typeof res?.why === 'string' ? res.why : '';
      pickSteps.push({ name: s.name, lane: 'a', round, status: s.status, valid: validCompleted, kind, itemId, waitMs, why });
      if (validCompleted) {
        if (itemId) pickedIds.add(itemId);
        if (kind === 'wait') pickWaitByKey.set(`a-${round}`, { waitMs, why });
        if (kind === 'done') {
          laneEndReasons.push({ lane: 'a', round, why });
          completedDoneLanes.add('a');
        }
      } else {
        incompletePickSteps.push({ name: s.name, lane: 'a', round, status: s.status ?? 'unknown' });
      }
      continue;
    }

    const pickMatch = s.name.match(/^pick-(\d+)-(\d+)$/);
    if (pickMatch) {
      const lane = Number(pickMatch[1]);
      const round = Number(pickMatch[2]);
      const res = s.status === 'completed' && s.result && typeof s.result === 'object' ? s.result : null;
      const rawKind = typeof res?.kind === 'string' ? res.kind : null;
      const itemId = rawKind === 'item' && typeof res?.item?.id === 'string' && res.item.id.trim()
        ? res.item.id.trim()
        : null;
      const validKind =
        (rawKind === 'item' && Boolean(itemId)) ||
        rawKind === 'wait' ||
        rawKind === 'done';
      const validCompleted = s.status === 'completed' && validKind;
      const kind = validCompleted ? rawKind : null;
      const waitMs = validCompleted && typeof res?.waitMs === 'number' && Number.isFinite(res.waitMs) ? res.waitMs : 0;
      const why = validCompleted && typeof res?.why === 'string' ? res.why : '';
      pickSteps.push({ name: s.name, lane, round, status: s.status, valid: validCompleted, kind, itemId, waitMs, why });
      if (validCompleted) {
        if (itemId) pickedIds.add(itemId);
        if (kind === 'wait') pickWaitByKey.set(`${lane}-${round}`, { waitMs, why });
        if (kind === 'done') {
          laneEndReasons.push({ lane, round, why });
          completedDoneLanes.add(lane);
        }
      } else {
        incompletePickSteps.push({ name: s.name, lane, round, status: s.status ?? 'unknown' });
      }
      continue;
    }

    const waitMatch = s.name.match(/^wait-(\d+|a)-(\d+)$/);
    if (waitMatch) {
      const w = {
        name: s.name,
        lane: waitMatch[1] === 'a' ? 'a' : Number(waitMatch[1]),
        round: Number(waitMatch[2]),
        kind: s.kind ?? null,
        status: s.status ?? null,
        startedAt: s.started_at ?? null,
        endedAt: s.ended_at ?? null,
      };
      rawWaitSteps.push(w);
      if (s.status !== 'completed') incompleteWaitSteps.push(w);
      continue;
    }

    if (s.name.startsWith('gate-')) {
      const id = s.name.slice('gate-'.length).trim();
      if (id && s.status === 'completed' && s.result && typeof s.result === 'object') {
        gates.set(id, s.result);
      }
      continue;
    }

    if (s.name.startsWith('item-')) {
      const isStart = s.name.endsWith('/start');
      const id = (isStart ? s.name.slice('item-'.length, -'/start'.length) : s.name.slice('item-'.length)).trim();
      if (!id) continue;
      const entry = itemSteps.get(id) ?? {
        id,
        startStatus: null,
        startRunId: null,
        waitStatus: null,
        outcome: null,
        result: null,
      };
      if (isStart) {
        entry.startStatus = s.status ?? null;
        entry.startRunId = typeof s.result === 'string' && s.result.trim() ? s.result.trim() : null;
      } else {
        entry.waitStatus = s.status ?? null;
        entry.outcome = typeof s.result?.outcome === 'string' ? s.result.outcome : null;
        entry.result = s.result ?? null;
      }
      itemSteps.set(id, entry);
      continue;
    }

    if (s.name.startsWith('after-')) {
      const id = s.name.slice('after-'.length).trim();
      if (!id) continue;
      afterSteps.set(id, {
        id,
        status: s.status ?? null,
        endedAt: typeof s.result === 'string' ? s.result : (s.ended_at ?? null),
      });
    }
  }

  const waitSteps = rawWaitSteps.map(w => {
    const pw = pickWaitByKey.get(`${w.lane}-${w.round}`);
    return {
      ...w,
      waitMs: pw ? pw.waitMs : null,
      why: pw ? pw.why : null,
    };
  });

  // 3) workflow_store：
  //    - 运行级（第 3 版认领事务内写入）：paios/night/<日期>/pick/<runId>/<线>-<轮>
  //    - 日期级（仅在同日唯一父运行且无其他运行事务记录时归属单班）：claimed/、count、halt、fails、settled/
  const rawClaimed = [];
  const settledByStore = new Map();
  const storePickIds = new Set();
  const storePickBySlot = new Map();
  const otherRunStorePickIds = new Set();
  const anyStorePickIds = new Set();
  let storeCount = null;
  let storeFails = null;
  let storeHaltReason = null;

  if (dateKey && storeByKey && typeof storeByKey.entries === 'function') {
    const prefix = `paios/night/${dateKey}/`;
    const claimedPrefix = `${prefix}claimed/`;
    const settledPrefix = `${prefix}settled/`;
    const pickPrefix = `${prefix}pick/`;
    for (const [key, entry] of storeByKey.entries()) {
      if (typeof key !== 'string' || !key.startsWith(prefix)) continue;
      if (key.startsWith(pickPrefix)) {
        const rest = key.slice(pickPrefix.length);
        const slashIdx = rest.lastIndexOf('/');
        if (slashIdx <= 0) continue;
        const pickRunId = rest.slice(0, slashIdx).trim();
        const slot = rest.slice(slashIdx + 1).trim();
        const slotMatch = slot.match(/^(\d+|a)-(\d+)$/);
        if (!pickRunId || !slotMatch) continue;
        const rawVal = entry?.value;
        const parsed = typeof rawVal === 'string'
          ? safeParseJson(rawVal)
          : (rawVal && typeof rawVal === 'object' ? rawVal : null);
        const kind = typeof parsed?.kind === 'string' ? parsed.kind : null;
        // 第 3 版的记录带 kind；第 4 版指派模式（a-<轮>）只有 { item, why }
        const itemId = (kind === 'item' || kind === null) && typeof parsed?.item?.id === 'string' && parsed.item.id.trim()
          ? parsed.item.id.trim()
          : null;
        if (!itemId) continue;
        anyStorePickIds.add(itemId);
        if (parentRun?.runId && pickRunId === parentRun.runId) {
          storePickIds.add(itemId);
          const slotLane = slotMatch[1] === 'a' ? 'a' : Number(slotMatch[1]);
          storePickBySlot.set(`${slotLane}-${Number(slotMatch[2])}`, {
            key,
            runId: pickRunId,
            lane: slotLane,
            round: Number(slotMatch[2]),
            itemId,
            task: parsed.item.task,
          });
        } else if (parentRun?.runId && pickRunId !== parentRun.runId) {
          otherRunStorePickIds.add(itemId);
        }
      } else if (key.startsWith(claimedPrefix)) {
        const id = key.slice(claimedPrefix.length).trim();
        if (!id) continue;
        const val = typeof entry?.value === 'string'
          ? entry.value
          : typeof entry?.rawValue === 'string'
            ? entry.rawValue
            : '';
        rawClaimed.push({ id, value: val });
      } else if (key === `${prefix}count`) {
        if (typeof entry?.value === 'number' && Number.isFinite(entry.value)) {
          storeCount = entry.value;
        }
      } else if (key === `${prefix}halt`) {
        if (typeof entry?.value === 'string' && entry.value.trim()) {
          storeHaltReason = entry.value.trim();
        }
      } else if (key === `${prefix}fails`) {
        if (typeof entry?.value === 'number' && Number.isFinite(entry.value)) {
          storeFails = entry.value;
        }
      } else if (key.startsWith(settledPrefix)) {
        const id = key.slice(settledPrefix.length).trim();
        if (id) settledByStore.set(id, typeof entry?.value === 'string' ? entry.value : String(entry?.value ?? ''));
      }
    }
  }

  // 若 pick-<线>-<轮> 步骤尚未落库但事务内已写入同槽位 pick/<runId>/<线>-<轮>，视为已确认该槽位取活
  const unresolvedIncompletePicks = incompletePickSteps.filter(
    p => !storePickBySlot.has(`${p.lane}-${p.round}`),
  );

  const hasOtherRunStorePicks = Boolean(parentRun?.runId && otherRunStorePickIds.size > 0);
  const dateStoreAttributableToRun =
    Boolean(parentRun) &&
    resolvedParentMatchCount === 1 &&
    !isExplicitV1 &&
    !hasOtherRunStorePicks;

  const claimedNight = [];
  const claimedNightIds = new Set();
  const precheckExcluded = [];
  const precheckExcludedIds = new Set();
  const precheckOverwrites = [];
  const precheckOverwriteIds = new Set();
  // 晚到预检覆写了 claimed，但取活证据在同日另一班（本班没有）：不算预检剔出，也不并入本班取活清单、计数
  const precheckOverwritesOtherRun = [];

  // 同日其他班（parentRun 为空时是同日全部班）已取、已执行或已结算的条目：编号 -> 来源
  const otherRunTaken = new Map();
  for (const entry of sameDayRuns ?? []) {
    if (!entry?.parentRun?.runId || entry.parentRun.runId === parentRun?.runId) continue;
    for (const id of collectRunTakenIds(entry, stepsByRun, dateKey)) {
      const list = otherRunTaken.get(id) ?? [];
      list.push(`run:${entry.parentRun.runId}`);
      otherRunTaken.set(id, list);
    }
  }
  const getOtherRunSources = (id) => {
    const sources = [...(otherRunTaken.get(id) ?? [])];
    if (parentRun?.runId && otherRunStorePickIds.has(id)) sources.push('store:pick(其他班)');
    // 结算记录只有夜班的 after 步骤会写；本班取不到归属时，它说明某一班做过这一件
    if (parentRun && !dateStoreAttributableToRun && settledByStore.has(id)) sources.push('settled(日期级)');
    return sources;
  };

  const getTakenEvidenceSources = (id) => {
    const sources = [];
    if (plannedIds.has(id)) sources.push('plan');
    if (pickedIds.has(id)) sources.push('pick');
    if (parentRun?.runId ? storePickIds.has(id) : anyStorePickIds.has(id)) sources.push('store:pick');
    if (itemSteps.has(id)) sources.push('item');
    if (afterSteps.has(id)) sources.push('after');
    if (childItemIds.has(id)) sources.push('child');
    if ((dateStoreAttributableToRun || !parentRun) && settledByStore.has(id)) sources.push('settled');
    return sources;
  };

  for (const { id, value } of rawClaimed) {
    if (/^预检剔出/.test(value)) {
      const reason = value.replace(/^预检剔出[：:]?\s*/, '').trim();
      const sources = getTakenEvidenceSources(id);
      const otherSources = getOtherRunSources(id);
      if (sources.length > 0 || (!parentRun && otherSources.length > 0)) {
        // 已有步骤/事务取活/结算证据表明夜班先认领了该条目，预检晚到覆写了 claimed，不算剔出
        // （定位不到单班时，同日任何一班的取活证据都算）
        precheckOverwrites.push({ id, reason, value, sources: [...sources, ...(!parentRun ? otherSources : [])] });
        precheckOverwriteIds.add(id);
      } else if (otherSources.length > 0) {
        precheckOverwritesOtherRun.push({ id, reason, value, sources: otherSources });
      } else {
        precheckExcluded.push({ id, reason, value });
        precheckExcludedIds.add(id);
      }
    } else {
      claimedNight.push({ id, value });
      claimedNightIds.add(id);
    }
  }

  // 4) 分别核实版本模式与取活证据（不把失败/未完成 pick、任意初始化步骤或旧版 item/after 当成有效流水线取活）
  const hasValidCompletedPickItem = pickedIds.size > 0;
  // 取活线：第 3 版两条（0、1），第 4 版指派模式一条（a）。线收尾 = 该线有已完成的「结束」取活步骤；
  // 报告步骤已完成也能证明所有线都收了尾（它在所有取活线结束后才跑）
  const isAssigned = modeStepValue === 'assigned' || sawAssignedPick;
  const expectedLanes = isAssigned ? ['a'] : [0, 1];
  const allLanesClosed = expectedLanes.every(l => completedDoneLanes.has(l));
  const lanesClosureProof = allLanesClosed || reportStep !== null;
  const hasAnyCompletedDonePick = completedDoneLanes.size > 0;
  const hasAttributableNightStoreTake =
    dateStoreAttributableToRun &&
    (claimedNightIds.size > 0 ||
      precheckOverwriteIds.size > 0 ||
      settledByStore.size > 0);
  const hasAnyAttributablePipelineStore =
    dateStoreAttributableToRun &&
    (claimedNightIds.size > 0 ||
      precheckOverwriteIds.size > 0 ||
      storeCount !== null ||
      storeHaltReason !== null ||
      storeFails !== null ||
      settledByStore.size > 0);
  const hasRunScopedExecItems =
    itemSteps.size > 0 || afterSteps.size > 0 || childItemIds.size > 0;
  const hasPipelineMarkers =
    Boolean(parentRun) &&
    !isExplicitV1 &&
    ((typeof parentRun.version === 'number' && parentRun.version >= 2) ||
      pickSteps.length > 0 ||
      waitSteps.length > 0 ||
      storePickIds.size > 0 ||
      hasAnyAttributablePipelineStore);

  const hasPipelinePositiveTake =
    hasValidCompletedPickItem ||
    storePickIds.size > 0 ||
    hasAttributableNightStoreTake ||
    (hasAnyCompletedDonePick && hasRunScopedExecItems);
  const hasPipelineVerifiedZeroTake =
    allLanesClosed && (!dateStoreAttributableToRun || storeCount === null || storeCount === 0);

  const hasPipelineEvidence =
    hasPipelineMarkers &&
    unresolvedIncompletePicks.length === 0 &&
    incompleteWaitSteps.length === 0 &&
    (hasPipelinePositiveTake || hasPipelineVerifiedZeroTake);

  const mode = hasPlanEvidence ? 'plan' : hasPipelineEvidence ? 'pipeline' : 'unknown';
  const hasTakeEvidence = hasPlanEvidence || hasPipelineEvidence;

  const attributionStatus = parentRun
    ? 'unique'
    : parentMismatch
      ? 'report-mismatch'
      : resolvedParentMatchCount > 1
        ? 'ambiguous'
        : 'missing';
  const attributionNote =
    attributionStatus === 'unique'
      ? null
      : attributionStatus === 'ambiguous'
        ? `当日存在 ${resolvedParentMatchCount} 个 paios-night 父运行，无法唯一归属单次运行`
        : attributionStatus === 'report-mismatch'
          ? '报告声明的 runId 与当日父运行不符，未归属单次运行步骤'
          : '未找到当日 paios-night 父运行，无法归属单次运行步骤';

  const hasAnyDateStore =
    claimedNightIds.size > 0 ||
    storeCount !== null ||
    storeHaltReason !== null ||
    storeFails !== null ||
    settledByStore.size > 0;
  const dateStoreNote =
    parentRun && !isExplicitV1 && !dateStoreAttributableToRun && hasAnyDateStore
      ? (resolvedParentMatchCount > 1
          ? `当日存在 ${resolvedParentMatchCount} 个 paios-night 父运行，日期级 store 记录未归属单班`
          : '当日 store 含其他运行的 pick 事务记录，日期级 store 记录未归属单班')
      : null;

  let takeNote = null;
  if (!hasTakeEvidence) {
    if (!parentRun) {
      takeNote = attributionNote;
    } else if (unresolvedIncompletePicks.length > 0) {
      takeNote = `存在未完成或结果无效的 pick 步骤（${unresolvedIncompletePicks.map(p => `${p.name}:${p.status}`).join('、')}），无法确认取活结果`;
    } else if (incompleteWaitSteps.length > 0) {
      takeNote = `流水线存在未完成等待步骤（${incompleteWaitSteps.map(w => `${w.name}:${w.status}`).join('、')}），尚未产出最终取活结果`;
    } else if (isExplicitV1) {
      takeNote = '旧版第 1 版缺少有效的已完成 plan 步骤，无法核实取活清单';
    } else if (hasPipelineMarkers) {
      takeNote = completedDoneLanes.size === 1
        ? `流水线仅有单条线完成结束取活（lane ${Array.from(completedDoneLanes)[0]}），另一条线缺少有效取活结果`
        : '流水线尚未产出有效的已完成 pick 取活或结束结果';
    } else {
      takeNote = '缺少有效的 plan 或流水线取活（pick/claimed）证据';
    }
  }

  // 取活是否整班收尾：已确认的条目（takenIds）不等于全班取活完成。
  // 流水线只有取活线都收尾（或报告步骤已完成）才算全班取活完成；任一条线还没出结束步骤，已确认条目只能算部分。
  const takeComplete = mode === 'plan' ? true : mode === 'pipeline' ? lanesClosureProof : false;
  const unclosedLanes = mode === 'pipeline' && !lanesClosureProof
    ? expectedLanes.filter(l => !completedDoneLanes.has(l))
    : [];
  const takeIncompleteNote = hasTakeEvidence && !takeComplete
    ? `取活尚未收尾：${unclosedLanes.map(l => (l === 'a' ? '指派线' : `线 ${l}`)).join('、')}还没有完成的结束取活步骤，也没有已完成的报告步骤，只能确认已取的条目，不能证明全班取活清单完整`
    : null;

  // 独立取活清单：
  // - plan 模式：只认 plan + item/after（不混入日期级 store）
  // - pipeline 模式（含部分已取的流水线）：只认本运行的 pick / store:pick / item / after / child，
  //   日期级 claimed/settled 仅在 dateStoreAttributableToRun 时并入；绝不把单独的 gate 加入 takenIds
  const takenIds = new Set();
  let takenScope = 'unknown';
  if (mode === 'plan') {
    takenScope = 'run';
    for (const id of plannedIds) takenIds.add(id);
    for (const id of itemSteps.keys()) takenIds.add(id);
    for (const id of afterSteps.keys()) takenIds.add(id);
  } else if (hasPipelineMarkers) {
    for (const id of pickedIds) takenIds.add(id);
    for (const id of storePickIds) takenIds.add(id);
    if (dateStoreAttributableToRun) {
      for (const id of claimedNightIds) takenIds.add(id);
      for (const id of precheckOverwriteIds) takenIds.add(id);
    }
    for (const id of itemSteps.keys()) takenIds.add(id);
    for (const id of afterSteps.keys()) takenIds.add(id);
    for (const id of childItemIds) takenIds.add(id);
    if (dateStoreAttributableToRun) {
      for (const id of settledByStore.keys()) takenIds.add(id);
    }
    takenScope = hasTakeEvidence ? 'run' : 'unknown';
  } else if (!parentRun) {
    for (const id of anyStorePickIds) takenIds.add(id);
    for (const id of claimedNightIds) takenIds.add(id);
    for (const id of precheckOverwriteIds) takenIds.add(id);
    for (const id of settledByStore.keys()) takenIds.add(id);
    takenScope = takenIds.size > 0 ? 'store-unattributed' : 'unknown';
  }

  // 5) 独立停班判定：区分 已停班(halted) / 未停班(not-halted) / 未知(unknown)
  //    日期级 store halt / fails 仅在可归属单班（或无父运行展示当日状态）时采用；多班同日按父运行自身步骤与子运行核对
  let haltStatus = 'unknown';
  let halted = null;
  let haltReason = null;
  let haltSource = null;
  let haltNote = null;

  const canUseDateStoreForHalt = dateStoreAttributableToRun || !parentRun;
  // 本班已完成的报告步骤里的停班告警：同日多班时只有它是本班自己的记录，优先于取活线结束原因
  // （取活线先判到点、开关，再判停班，所以「到点了」的结束原因看不出有没有停班）
  const reportHaltReason = parentRun ? extractHaltFromReportText(reportStep?.text) : null;
  // 第 3、4 版本班已完成的报告步骤带完整报告文字：以它为准（报告在写入时读过停班键；
  // 日期级停班键同日也会被别的运行写入，正常收工后的写入不是本班停班）
  const reportTextAuthoritative = Boolean(
    parentRun && !isExplicitV1 && typeof reportStep?.text === 'string' && reportStep.text.trim() &&
    ((typeof parentRun.version === 'number' && parentRun.version >= 3) || isAssigned),
  );
  if (reportTextAuthoritative && !reportHaltReason) {
    haltStatus = 'not-halted';
    halted = false;
  } else if (reportHaltReason) {
    haltStatus = 'halted';
    halted = true;
    haltReason = reportHaltReason;
    haltSource = 'step:report';
  } else if (canUseDateStoreForHalt && storeHaltReason) {
    haltStatus = 'halted';
    halted = true;
    haltReason = storeHaltReason;
    haltSource = 'store:halt';
  } else {
    for (const le of laneEndReasons) {
      const r = extractHaltReasonFromText(le.why);
      if (r) {
        haltStatus = 'halted';
        halted = true;
        haltReason = r;
        haltSource = 'step:pick';
        break;
      }
    }
    if (haltStatus !== 'halted') {
      for (const [, g] of gates) {
        if (g && g.go === false) {
          const r = extractHaltReasonFromText(g.why);
          if (r) {
            haltStatus = 'halted';
            halted = true;
            haltReason = r;
            haltSource = 'step:gate';
            break;
          }
        }
      }
    }
    if (haltStatus !== 'halted' && parentRun) {
      const childHalt = extractHaltFromChildren(childRuns, itemSteps, stepsByRun, dateKey);
      if (childHalt) {
        haltStatus = 'halted';
        halted = true;
        haltReason = childHalt.reason;
        haltSource = childHalt.source;
      }
    }
    if (haltStatus !== 'halted' && canUseDateStoreForHalt && storeFails !== null && storeFails >= 3) {
      haltStatus = 'halted';
      halted = true;
      haltReason = '连续 3 件失败，整晚停下';
      haltSource = 'store:fails';
    }
  }

  if (haltStatus === 'unknown') {
    const parentFinished = !parentRun?.status || parentRun.status === 'completed';
    const dateStoreHasHalt = Boolean(storeHaltReason || (storeFails !== null && storeFails >= 3));
    // 本班报告步骤已完成且没有停班告警：报告在写入时读过停班键，说明那时没有停班（停班键只写不删）
    const reportShowsNoHalt = Boolean(reportStep && typeof reportStep.text === 'string' && !reportHaltReason);
    // 取活线结束原因里「到点了」「开关已关」排在停班判断之前，看不出有没有停班；其余原因都在停班判断之后
    const laneEndsSeeHalt =
      expectedLanes.length > 0 &&
      expectedLanes.every(l => {
        const ends = laneEndReasons.filter(le => le.lane === l);
        return ends.length > 0 && ends.every(le => !/^(到点了|开关已关)/.test(le.why));
      });
    const haltVisible = dateStoreAttributableToRun || !dateStoreHasHalt || reportShowsNoHalt || laneEndsSeeHalt;
    if (parentRun && mode === 'plan' && parentFinished) {
      haltStatus = 'not-halted';
      halted = false;
    } else if (
      parentRun &&
      mode === 'pipeline' &&
      hasTakeEvidence &&
      unresolvedIncompletePicks.length === 0 &&
      incompleteWaitSteps.length === 0 &&
      lanesClosureProof &&
      haltVisible
    ) {
      haltStatus = 'not-halted';
      halted = false;
    } else {
      haltStatus = 'unknown';
      halted = null;
      if (!parentRun) {
        haltNote = attributionNote;
      } else if (unresolvedIncompletePicks.length > 0 || incompleteWaitSteps.length > 0) {
        haltNote = '流水线存在未完成或失败的 pick/wait 步骤，无法确认是否停班';
      } else if (!hasTakeEvidence) {
        haltNote = '缺少有效取活/结束步骤证据，无法确认是否停班';
      } else if (!parentFinished) {
        haltNote = `父运行状态为 ${parentRun.status}（未正常结束），无法确认是否停班`;
      } else if (!lanesClosureProof) {
        haltNote = '取活线尚未全部收尾（缺少结束取活步骤和已完成的报告步骤），无法确认是否停班';
      } else if (!dateStoreAttributableToRun && dateStoreHasHalt) {
        haltNote = '同日日期级 store 有停班记录且无法归属单班，本班又没有已完成的报告步骤或不受到点影响的取活线结束原因，无法确认是否停班';
      } else {
        haltNote = '缺少足够停班核验依据';
      }
    }
  }
  const hasHaltEvidence = haltStatus !== 'unknown';

  return {
    mode,
    hasPlanEvidence,
    hasPipelineEvidence,
    hasPipelineMarkers,
    hasTakeEvidence,
    takeNote,
    takeComplete,
    takeIncompleteNote,
    isAssigned,
    modeStepValue,
    reportStep,
    attributionStatus,
    attributionNote,
    parentMatchCount: resolvedParentMatchCount,
    dateStoreAttributableToRun,
    dateStoreNote,
    takenScope,
    plannedIds,
    pickSteps,
    incompletePickSteps,
    unresolvedIncompletePicks,
    pickedIds,
    storePickIds,
    storePickBySlot,
    waitSteps,
    incompleteWaitSteps,
    laneEndReasons,
    gates,
    itemSteps,
    afterSteps,
    claimedNight,
    claimedNightIds,
    precheckExcluded,
    precheckExcludedIds,
    precheckOverwrites,
    precheckOverwriteIds,
    precheckOverwritesOtherRun,
    settledByStore,
    storeCount,
    storeFails,
    takenIds,
    hasHaltEvidence,
    haltStatus,
    haltNote,
    halted,
    haltReason,
    haltSource,
  };
}

function toNightSummary(evidence, parentRun = null) {
  if (!evidence) return null;
  const hasAnyInfo =
    evidence.mode !== 'unknown' ||
    evidence.hasTakeEvidence ||
    evidence.hasHaltEvidence ||
    evidence.hasPipelineMarkers ||
    Boolean(parentRun && (evidence.takeNote || evidence.haltNote)) ||
    evidence.precheckExcluded.length > 0 ||
    evidence.precheckOverwrites.length > 0 ||
    evidence.halted === true ||
    evidence.storeCount !== null ||
    evidence.claimedNight.length > 0 ||
    evidence.settledByStore.size > 0;
  if (!hasAnyInfo) return null;
  return {
    mode: evidence.mode,
    workflowVersion: typeof parentRun?.version === 'number' ? parentRun.version : null,
    attributionStatus: evidence.attributionStatus,
    attributionNote: evidence.attributionNote,
    parentMatchCount: evidence.parentMatchCount,
    dateStoreAttributed: evidence.dateStoreAttributableToRun,
    dateStoreNote: evidence.dateStoreNote,
    hasTakeEvidence: evidence.hasTakeEvidence,
    takeNote: evidence.takeNote,
    takeComplete: evidence.takeComplete,
    takeIncompleteNote: evidence.takeIncompleteNote,
    assigned: evidence.isAssigned,
    workflowMode: evidence.modeStepValue,
    takenScope: evidence.takenScope,
    takenIds: Array.from(evidence.takenIds),
    takenBySource: {
      plan: Array.from(evidence.plannedIds),
      pick: Array.from(evidence.pickedIds),
      storePick: Array.from(evidence.storePickIds),
      claimed: evidence.dateStoreAttributableToRun || !parentRun
        ? evidence.claimedNight.map(c => c.id)
        : [],
      item: Array.from(evidence.itemSteps.keys()),
      after: Array.from(evidence.afterSteps.keys()),
      settled: evidence.dateStoreAttributableToRun || !parentRun
        ? Array.from(evidence.settledByStore.keys())
        : [],
    },
    precheckExcluded: evidence.precheckExcluded.map(({ id, reason }) => ({ id, reason })),
    precheckOverwrites: evidence.precheckOverwrites.map(({ id, reason, sources }) => ({ id, reason, sources })),
    precheckOverwritesOtherRun: evidence.precheckOverwritesOtherRun.map(({ id, reason, sources }) => ({ id, reason, sources })),
    storeCount: evidence.storeCount,
    storeFails: evidence.storeFails,
    hasHaltEvidence: evidence.hasHaltEvidence,
    haltStatus: evidence.haltStatus,
    haltNote: evidence.haltNote,
    halted: evidence.halted,
    haltReason: evidence.haltReason,
    haltSource: evidence.haltSource,
    waitSteps: evidence.waitSteps,
    laneEndReasons: evidence.laneEndReasons,
    incompletePickSteps: evidence.unresolvedIncompletePicks,
  };
}

// 第 5 版指派班。只以本班运行记录重建摘要，不用报告里的 items、counts 或飞书文本作依据。
function checkAssignedReport({ report, parent, evidence, parentSteps, findChildForItem, skippedIds, early, checks }) {
  const check = (target, ok, detail) => checks.push({ category: 'night', target, status: ok ? '一致' : '不一致', detail });
  // 取活步骤可能同时写入（或重放），顺序按轮次，不按时间戳或条目编号排。
  const picks = evidence.pickSteps.filter(p => p.lane === 'a' && p.valid && p.kind === 'item');
  const byRound = new Map(picks.map(p => [p.round, p.itemId]));
  let conflict = byRound.size !== picks.length;
  for (const p of evidence.storePickBySlot.values()) {
    if (p.lane !== 'a') continue;
    if (byRound.has(p.round) && byRound.get(p.round) !== p.itemId) conflict = true;
    byRound.set(p.round, p.itemId);
  }
  const ids = Array.from(byRound).sort(([a], [b]) => a - b).map(([, id]) => id);
  const known = !conflict && ids.length === evidence.takenIds.size && new Set(ids).size === ids.length &&
    ids.every((id, i) => evidence.takenIds.has(id) && byRound.get(i) === id);
  const ordered = known && isDeepStrictEqual(ids, report.items.map(i => i?.id));
  check('night.items.order', ordered, ordered ? '任务顺序与本班取活记录一致' : '报告任务顺序与本班取活轮次不符，或取活记录不完整');

  const c = { total: 0, done: 0, waiting: 0, parked: 0, skipped: 0, pending: 0 };
  let complete = known, allMerged = true;
  // 到点没做完的，照 T3 的停止原因重算；标题取自取活步骤里任务说明的第一行
  const cuts = [];
  const isCut = reason => /已[到过]当班截止时间/.test(String(reason ?? ''));
  const titles = new Map([
    ...[...evidence.storePickBySlot.values()].map(p => [p.itemId, p.task]),
    ...parentSteps.filter(s => s.status === 'completed' && /^apick-\d+$/.test(s.name ?? '') && s.result?.item?.id)
      .map(s => [s.result.item.id, s.result.item.task]),
  ].map(([id, task]) => [id, String(task ?? '').split('\n')[0].slice(0, 40)]));
  const count = status => {
    if (typeof status !== 'string' || status === 'total' || !Object.hasOwn(c, status)) { complete = false; return; }
    c[status]++;
    c.total++;
  };
  const saved = new Map(parentSteps.filter(s => s.status === 'completed' && typeof s.name === 'string' && s.name.startsWith('pend-'))
    .map(s => [s.name.slice(5), s.result]));
  const items = new Map(report.items.map(it => [it?.id, it]));
  for (const id of ids) {
    const item = items.get(id);
    const child = findChildForItem({ id });
    const entry = evidence.itemSteps.get(id);
    const status = skippedIds.has(id) ? 'skipped' : classifyT3ChildRun(child, entry);
    const task = resolveTaskResult(child, entry);
    const result = child?.result ?? entry?.result?.value;
    const stepValue = entry?.result?.value;
    if (status !== 'merged') allMerged = false;
    // 未开工的整件、没拆出步骤的任务、一次做完，各只计一步。被替换的旧步骤不计。
    const live = task?.steps.filter(s => s?.status !== 'replaced') ?? [];
    if (live.length) {
      for (const step of live) {
        count(step?.status);
        if (step?.status !== 'done' && isCut(step?.reason)) cuts.push(`第 ${step.n} 步「${step.title}」`);
      }
    } else {
      const reason = task ? task.ended : resolveTerminalReason(child, entry);
      if (!['merged', 'skipped'].includes(status) && isCut(reason)) cuts.push(`「${titles.get(id) || id}」`);
      count(({ merged: 'done', 'waiting-owner': 'waiting', parked: 'parked', skipped: 'pending' })[status]);
    }
    if (task && stepValue && child?.result && !isDeepStrictEqual(stepValue.steps, child.result.steps)) {
      complete = false;
      check(id + ' steps', false, '父步骤与子运行记录的步骤明细不一致');
    }
    if ((!task && item?.steps !== undefined) || (child && item?.kind !== (child.workflow === 'paios-task' ? 'task' : 'dev'))) {
      check(id + ' steps', false, '任务类型或步骤明细缺少对应的 T3 记录');
    }

    // 停下时没有正常返回值，要用当班 pend 步骤的快照，不能拿后来可能改过的 store 反推。
    const ended = getCompletedItemStepOutcome(entry) ?? child?.status;
    let expected;
    if (status === 'skipped') expected = [];
    else if (ended === 'completed' && result && typeof result === 'object') {
      // 第 5 版指派班的分步结果始终交回数组。单步开发没挂起项时仍可省略。
      const pendingOf = value => task ? value.pending : value.pending ?? [];
      expected = pendingOf(result);
      if (stepValue && !isDeepStrictEqual(expected, pendingOf(stepValue))) expected = null;
    } else if (TERMINAL_NON_COMPLETED_OUTCOMES.has(ended)) expected = saved.get(id);
    const actual = status === 'skipped' && item?.pending === undefined ? [] : item?.pending;
    const ok = Array.isArray(expected) && isDeepStrictEqual(expected, actual);
    check(id + ' pending', ok, ok ? '待确认及已调整事项与本班记录一致' : '待确认或已调整事项与本班记录不同，或缺少当班证据');
  }

  const numbersOk = complete && isDeepStrictEqual(report.stepCounts, c);
  check('stepCounts', numbersOk, complete
    ? (numbersOk ? '步骤计数与 T3 一致' : '步骤计数缺失或有误，T3 核得 ' + JSON.stringify(c))
    : '任务或步骤证据不完整，无法核实步骤计数');
  const titleOk = complete && early !== null && assignedHeadlineMatches(report.headline, c, allMerged, early, parent, evidence.reportStep, cuts);
  check('headline', titleOk, titleOk ? '报告首句与 T3 的收工情况和步骤计数一致' : '报告首句缺失，或收工结论、剩余时间、步骤数字、到点没做完的清单无法与 T3 对上');
}

function assignedHeadlineMatches(text, c, allMerged, early, parent, reportStep, cuts) {
  if (!c.total) return text === '';
  const suffix = `按步骤算：共 ${c.total} 步，合并 ${c.done}，等你 ${c.waiting}，放一边 ${c.parked}，跳过 ${c.skipped}${c.pending ? `，没开始 ${c.pending}` : ''}。${cuts.length ? `到点没做完：${cuts.join('、')}。` : ''}`;
  if (typeof text !== 'string' || !text.endsWith(suffix)) return false;
  const lead = text.slice(0, -suffix.length);
  const warning = '⚠ 这一晚没有产出：没有一步走完到确认合并（合没合以 PR 和主干为准）。';
  if (!early) return lead === (c.done ? '' : warning);
  if (c.done && allMerged) return lead === '提前做完：队列里的任务都做完了，时间没到就收工，没有去做待办。';

  // 生成时刻落在 report 步骤的起止之间，允许跨过分钟取整边界。
  const until = parseIsoMs(parent.input?.until);
  const start = parseIsoMs(reportStep?.startedAt ?? reportStep?.endedAt ?? parent.endedAt);
  const end = parseIsoMs(reportStep?.endedAt) ?? start;
  if (until === null || start === null || end < start) return false;
  const match = lead.match(/离收工还有(?: (\d+) 小时)? (\d+) 分/);
  const minutes = match ? Number(match[1] ?? 0) * 60 + Number(match[2]) : 0;
  if (minutes < Math.max(0, Math.round((until - end) / 60000)) || minutes > Math.round((until - start) / 60000)) return false;
  const left = minutes ? `离收工还有${minutes >= 60 ? ` ${Math.floor(minutes / 60)} 小时` : ''} ${minutes % 60} 分` : '';
  return lead === (c.done
    ? `提前收工${left ? `（${left}）` : ''}：队列里没有能接着做的了，不是都做完了。`
    : `${warning}${left ? left + '就' : '提前'}收工了，是因为队列里没有能接着做的，不是做完了。`);
}

// reportText：调用方读好的早报原文（没有早报传 null）；不传时按 reportPath 读文件。
// windowRunId：没有早报、同日多班时，resolveNightRun 选中的那一班（不论版本），停班和取活按同一班核验。
export async function compareWithReport({
  reportPath,
  reportText,
  windowRunId = null,
  dateKey,
  fromMs,
  toMs,
  mergedPrList,
  runsById,
  allRuns = [],
  stepsByRun = new Map(),
  refsByRun = new Map(),
  storeByKey = new Map(),
  t3Status,
  runGh = defaultRunGh,
}) {
  const runList = allRuns.length ? allRuns : Array.from(runsById.values());
  const expectedDate = dateKey;
  const findMatchingParents = () =>
    t3Status === 'ok'
      ? runList.filter(
          r =>
            r.workflow === 'paios-night' &&
            (r.idempotencyKey === `night/${expectedDate}/` ||
              (typeof r.idempotencyKey === 'string' && r.idempotencyKey.startsWith(`night/${expectedDate}/`)) ||
              r.input?.date === expectedDate),
        )
      : [];

  const buildSameDayRuns = (parents) =>
    parents.map(pr => ({ parentRun: pr, childRuns: runList.filter(r => r.parentRunId === pr.runId) }));

  const rawReport =
    reportText !== undefined ? reportText : fs.existsSync(reportPath) ? fs.readFileSync(reportPath, 'utf8') : null;

  if (rawReport === null) {
    const matchingParents = findMatchingParents();
    const soloParent =
      matchingParents.length === 1
        ? matchingParents[0]
        : (windowRunId && matchingParents.find(r => r.runId === windowRunId)) || null;
    const soloChildRuns = soloParent
      ? runList.filter(r => r.parentRunId === soloParent.runId)
      : [];
    const noReportEvidence = extractNightEvidence({
      parentRun: soloParent,
      parentMatchCount: matchingParents.length,
      dateKey: expectedDate,
      stepsByRun,
      storeByKey,
      childRuns: soloChildRuns,
      sameDayRuns: buildSameDayRuns(matchingParents),
    });
    return {
      exists: false,
      reportPath,
      status: '无报告',
      error: null,
      mismatchCount: 0,
      checks: [],
      night: toNightSummary(noReportEvidence, soloParent),
    };
  }

  let report;
  try {
    report = JSON.parse(rawReport);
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
      night: null,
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
      night: null,
    };
  }

  const checks = [];
  const mergedByUrl = new Map(mergedPrList.map(pr => [normalizePrUrl(pr.url), pr]));
  // GitHub 上这个 PR 是否在核对时段内已合并（先看时段内已合并清单，不在清单里再单查）
  const checkGhMergedInWindow = async (prUrl) => {
    if (mergedByUrl.has(prUrl)) {
      const hit = mergedByUrl.get(prUrl);
      return { ok: true, detail: `GitHub 已合并于 ${hit.mergedAtBeijing}（在核对时段内）` };
    }
    try {
      const out = await runGh(['pr', 'view', prUrl, '--json', 'state,mergedAt,url']);
      const info = parseGhJson(out, `pr view ${prUrl}`);
      const mMs = parseIsoMs(info.mergedAt);
      if (info.state !== 'MERGED' || mMs === null) {
        return { ok: false, detail: `GitHub 上实际状态为 ${info.state ?? '未知'}，未合并` };
      }
      if (mMs < fromMs || mMs >= toMs) {
        return { ok: false, detail: `GitHub 已合并，但合并时间 ${formatBeijingDateTime(mMs)} 不在核对时段内` };
      }
      return { ok: true, detail: `GitHub 已合并于 ${formatBeijingDateTime(mMs)}（在核对时段内，仓库未在项目清单中）` };
    } catch (err) {
      return { ok: false, detail: `无法从 GitHub 核实该 PR：${err.message}` };
    }
  };

  // 校验报告自身声明的 date 与本次请求的核对日期是否一致
  if (report.date && expectedDate && report.date !== expectedDate) {
    checks.push({
      category: 'report',
      target: 'report.date',
      status: '不一致',
      detail: `报告声明日期为 ${report.date}，与本次核对日期 ${expectedDate} 不一致`,
    });
  }

  // 1) 按请求日期从 T3 独立定位该晚的 paios-night 父运行（绝不轻信报告自报的另一晚 runId）
  let nightParentRun = null;
  let parentLocated = false;
  let matchingParents = [];
  if (t3Status !== 'ok') {
    checks.push({
      category: 'run',
      target: `夜班主运行 (night/${expectedDate}/)`,
      status: '不一致',
      detail: 'T3 数据库读取失败，无法独立定位夜班主运行',
    });
  } else {
    matchingParents = findMatchingParents();
    if (matchingParents.length === 0) {
      checks.push({
        category: 'run',
        target: `夜班主运行 (night/${expectedDate}/)`,
        status: '不一致',
        detail: `T3 数据库中找不到 ${expectedDate} 对应的 paios-night 父运行，停止给出一致结论`,
      });
      if (report.runId) {
        const claimed = runsById.get(report.runId);
        checks.push({
          category: 'run',
          target: `报告声明的 runId (${report.runId})`,
          status: '不一致',
          detail: claimed
            ? `报告声明的 runId=${report.runId}（${claimed.workflow}，key=${claimed.idempotencyKey ?? '无'}）不属于 ${expectedDate} 夜班`
            : `报告声明的 runId=${report.runId} 在 T3 中不存在`,
        });
      }
    } else {
      if (matchingParents.length === 1) {
        nightParentRun = matchingParents[0];
        parentLocated = true;
      } else if (report.runId && matchingParents.some(r => r.runId === report.runId)) {
        nightParentRun = matchingParents.find(r => r.runId === report.runId);
        parentLocated = true;
      } else {
        checks.push({
          category: 'run',
          target: `夜班主运行 (night/${expectedDate}/)`,
          status: '不一致',
          detail: `T3 中 ${expectedDate} 存在 ${matchingParents.length} 个 paios-night 父运行，无法唯一匹配`,
        });
      }
      if (nightParentRun) {
        if (report.runId && report.runId !== nightParentRun.runId) {
          checks.push({
            category: 'run',
            target: `夜班主运行 (${report.runId})`,
            status: '不一致',
            detail: `报告声明 runId=${report.runId}，但 T3 中 ${expectedDate} 的实际 paios-night 父运行是 ${nightParentRun.runId}（疑似错班报告）`,
          });
          // 错班报告：不认可其声称的父运行
          parentLocated = false;
        }
      }
    }
  }

  // 2) 从已独立定位的父运行提取全部真实子运行，以及新旧两版步骤（plan / pick / wait / gate / item / after）和 store 记录
  const nightChildRuns =
    parentLocated && nightParentRun
      ? runList.filter(r => r.parentRunId === nightParentRun.runId)
      : [];
  const nightEvidence = extractNightEvidence({
    parentRun: parentLocated ? nightParentRun : null,
    parentMatchCount: matchingParents.length,
    parentMismatch: Boolean(nightParentRun && !parentLocated),
    dateKey: expectedDate,
    stepsByRun,
    storeByKey,
    childRuns: nightChildRuns,
    sameDayRuns: buildSameDayRuns(matchingParents),
  });

  if (parentLocated && nightParentRun) {
    const modeTag =
      nightEvidence.mode === 'plan'
        ? '，旧版 plan'
        : nightEvidence.mode === 'pipeline'
          ? '，新版流水线'
          : '';
    checks.push({
      category: 'run',
      target: `夜班主运行 (${nightParentRun.runId})`,
      status: '一致',
      detail: `T3 独立定位到 ${expectedDate} 的 paios-night 父运行（状态 ${nightParentRun.status}${modeTag}）`,
    });
  }

  const childByParentWait = new Map();
  const childByKey = new Map();
  for (const r of nightChildRuns) {
    if (r.parentWait) childByParentWait.set(r.parentWait, r);
    if (r.idempotencyKey) childByKey.set(r.idempotencyKey, r);
  }

  const { hasTakeEvidence, takenIds, gates, itemSteps, afterSteps, precheckExcludedIds } = nightEvidence;

  // 独立算出 T3 中真实被 gate 跳过的条目集合（旧版 plan 与新版流水线统一按 takenIds + gate 判定）
  const t3SkippedIds = new Set();
  if (parentLocated && hasTakeEvidence) {
    for (const pid of takenIds) {
      const gate = gates.get(pid);
      const hasChild =
        childByParentWait.has(`item-${pid}`) ||
        (expectedDate && nightChildKeys(expectedDate, pid).some(k => childByKey.has(k))) ||
        itemSteps.has(pid) ||
        afterSteps.has(pid);
      if (gate && gate.go === false && !hasChild) {
        t3SkippedIds.add(pid);
      }
    }
  }

  const findChildForItem = (item) => {
    if (item?.runId) return runsById.get(item.runId) ?? null;
    if (!item?.id) return null;
    const byWait = childByParentWait.get(`item-${item.id}`);
    if (byWait) return byWait;
    if (expectedDate) {
      for (const k of nightChildKeys(expectedDate, item.id)) {
        const byKey = childByKey.get(k);
        if (byKey) return byKey;
      }
    }
    const startRunId = itemSteps.get(item.id)?.startRunId;
    if (startRunId) {
      const byStart = runsById.get(startRunId);
      if (byStart) return byStart;
    }
    return null;
  };

  // 用于唯一性防重与独立计数核对
  const seenItemIds = new Set();
  const matchedChildRunIds = new Set();
  const seenMergedPrUrls = new Set();
  const verifiedMergedPrUrls = new Set();
  const verifiedMergedRunIds = new Set();
  const reportedSkippedIds = new Set();
  const validSkippedIds = new Set();
  const uniqueReportMergedIds = new Set();
  const uniqueReportParkedIds = new Set();
  const uniqueReportWaitingIds = new Set();

  const sameList = (a, b) => JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
  const TASK_STEP_KIND = { done: 'merged', waiting: 'waiting-owner', parked: 'parked' };

  // 分步推进（paios-task）条目：报告里的 steps / decisions / blockers 必须和 T3 任务返回值一致，
  // 每个做过的步骤都要有孙运行（paios-dev，编号 <条目>-s<序号>）对得上状态和 PR，done 的 PR 还要在 GitHub 时段内已合并；
  // T3 里存在而报告没写的孙运行算漏报
  const verifyTaskSteps = async (item, label, taskRun, linkedItemStep) => {
    const push = (status, target, detail) => checks.push({ category: 'run', target: `${label} ${target}`, status, detail });
    const tr = resolveTaskResult(taskRun, linkedItemStep);
    const reportSteps = Array.isArray(item?.steps) ? item.steps : null;
    if (!tr) {
      if (reportSteps) push('不一致', 'steps', `报告写了 ${reportSteps.length} 步，但 T3 任务运行 ${taskRun.runId} 没有任务返回值（steps），无法核实`);
      return;
    }
    if (!reportSteps) {
      push('不一致', 'steps', `T3 任务运行 ${taskRun.runId} 返回了 ${tr.steps.length} 步，但报告条目缺少 steps`);
      return;
    }
    const t3ByN = new Map(tr.steps.map(x => [x?.n, x]));
    const reportByN = new Map(reportSteps.map(x => [x?.n, x]));
    const diffs = [];
    if (t3ByN.size !== tr.steps.length || reportByN.size !== reportSteps.length ||
        tr.steps.some((s, i) => !Number.isInteger(s?.n) || s.n < 1 || s.n !== reportSteps[i]?.n)) {
      diffs.push('步骤编号重复、缺失或顺序与 T3 不一致');
    }
    for (const [n, t] of t3ByN) {
      if (!t) continue;
      const r = reportByN.get(n);
      if (!r) diffs.push(`T3 有第 ${n} 步（${t.status}）但报告没写`);
      else if (r.status !== t.status) diffs.push(`第 ${n} 步报告 ${r.status}，T3 ${t.status}`);
      else if ((r.prUrl ?? '') !== (t.prUrl ?? '')) diffs.push(`第 ${n} 步报告 PR「${r.prUrl ?? ''}」，T3「${t.prUrl ?? ''}」`);
      else {
        for (const f of ['merged', 'title', 'reason']) {
          if ((r[f] ?? '') !== (t[f] ?? '')) diffs.push(`第 ${n} 步 ${f} 报告「${r[f] ?? ''}」，T3「${t[f] ?? ''}」`);
        }
      }
    }
    for (const n of reportByN.keys()) if (!t3ByN.has(n)) diffs.push(`报告有第 ${n} 步但 T3 没有`);
    // 分步任务的报告条目必带 decisions 和 blockers（可为空数组）；缺字段、不是数组或内容不同都算不一致
    for (const f of ['decisions', 'blockers']) {
      if (!Array.isArray(item[f])) diffs.push(`报告条目缺少 ${f} 数组`);
      else if (!sameList(item[f], tr[f])) diffs.push(`${f} 与 T3 任务返回值不同`);
    }
    push(diffs.length ? '不一致' : '一致', 'steps', diffs.length
      ? `报告与 T3 任务返回值不符：${diffs.join('；')}`
      : `报告 ${reportSteps.length} 步的状态、PR、decisions、blockers 与 T3 任务返回值一致`);

    const grandchildren = runList.filter(r => r.parentRunId === taskRun.runId);
    const gcByN = new Map();
    for (const gc of grandchildren) {
      const m = typeof gc.parentWait === 'string' ? gc.parentWait.match(/^step-(\d+)$/) : null;
      if (m && gcByN.has(Number(m[1]))) push('不一致', 'steps', '同一个任务步骤对应多个子运行');
      else if (m) gcByN.set(Number(m[1]), gc);
      else push('不一致', `孙运行 ${gc.runId}`, `T3 任务运行 ${taskRun.runId} 的子运行 ${gc.runId} 不是 step-<序号> 步骤，无法对上报告的 steps`);
    }
    // 第 5 版：任务汇总和父步骤可能一起漏项。用各步骤自身的交回结果或当时暂存的挂起项复核。
    if (nightEvidence.isAssigned && nightParentRun.version >= 5) {
      const taskRecords = stepsByRun.get(taskRun.runId) ?? [];
      const combined = [];
      let complete = true;
      for (const { n } of tr.steps) {
        const gc = gcByN.get(n);
        if (!gc) continue;
        const pending = gc.status === 'completed' ? gc.result?.pending ?? []
          : taskRecords.find(s => s.name === 'pr-' + n && s.status === 'completed')?.result?.pending;
        if (!Array.isArray(pending)) { complete = false; break; }
        combined.push(...pending.map(p => ({ ...p, step: n })));
      }
      if (!complete || !isDeepStrictEqual(combined, tr.pending)) {
        push('不一致', 'pending', '逐步重建的待确认或调整事项与任务汇总不同，或缺少当班暂存记录');
      }
    }
    for (const r of reportSteps) {
      const n = r?.n;
      const gc = gcByN.get(n);
      const tag = `第 ${n} 步（${r?.status}）`;
      if (['skipped', 'pending'].includes(r?.status)) {
        push(gc ? '不一致' : '一致', tag, gc ? `报告标为没做，但 T3 存在孙运行 ${gc.runId}（状态 ${gc.status}）` : 'T3 没有这一步的孙运行，与报告「没做」一致');
        continue;
      }
      if (!gc) {
        // 拆解后要常浩先定的步骤直接标 waiting，从没开过孙运行
        if (r?.status === 'waiting') push('一致', tag, 'T3 没有这一步的孙运行（拆解阶段要常浩先定，没开工）');
        else push('不一致', tag, `T3 任务运行 ${taskRun.runId} 下找不到这一步的孙运行（parent_wait=step-${n}）`);
        continue;
      }
      gcByN.delete(n);
      const expectedKey = `dev/night-${expectedDate}-${item.id}-s${n}/`;
      if (typeof gc.idempotencyKey === 'string' && gc.idempotencyKey.startsWith('dev/') && gc.idempotencyKey !== expectedKey) {
        push('不一致', tag, `孙运行 ${gc.runId} 的 idempotency_key="${gc.idempotencyKey}" 与期望 ${expectedKey} 不符`);
        continue;
      }
      const kind = classifyT3ChildRun(gc, null);
      if (kind !== TASK_STEP_KIND[r.status]) {
        push('不一致', tag, `孙运行 ${gc.runId} 实际为 ${gc.status}（归类 ${kind}），与报告 ${r.status} 不符`);
        continue;
      }
      if (r.status !== 'done') {
        push('一致', tag, `孙运行 ${gc.runId} 终态为 ${gc.status}，与报告一致`);
        continue;
      }
      const prUrl = normalizePrUrl(r.prUrl);
      const gcPrs = extractT3PrUrls(gc, stepsByRun, refsByRun);
      if (!prUrl || !isValidGithubPrUrl(prUrl)) {
        push('不一致', tag, '报告标为已合并，但缺少合法 GitHub PR 地址');
      } else if (!gcPrs.includes(prUrl)) {
        push('不一致', tag, `报告 PR 为 ${prUrl}，但孙运行 ${gc.runId} 记录的 PR 为 ${gcPrs.join('、') || '无'}`);
      } else {
        const gh = await checkGhMergedInWindow(prUrl);
        push(gh.ok ? '一致' : '不一致', tag, gh.ok ? `${gh.detail}，且与孙运行 ${gc.runId} 记录的 PR 一致` : gh.detail);
      }
    }
    for (const [n, gc] of gcByN) {
      push('不一致', `漏报第 ${n} 步`, `T3 存在孙运行 ${gc.runId}（step-${n}，状态 ${gc.status}），但报告 steps 没有第 ${n} 步`);
    }
  };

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

    // 生产格式合法的 skipped：必须用 T3 的 plan（旧版）或 pick/claimed（新版）与 gate-<id> 步骤记录独立核实
    if (status === 'skipped') {
      if (!parentLocated) {
        checks.push({
          category: 'run',
          target: `${label} (skipped)`,
          status: '不一致',
          detail: `未在 T3 独立定位到 ${expectedDate} 的 paios-night 父运行，无法核实 skipped 条目`,
        });
      } else if (!itemId) {
        checks.push({
          category: 'run',
          target: `${label} (skipped)`,
          status: '不一致',
          detail: 'skipped 条目缺少 id，无法对照 T3 取活与 gate 步骤记录',
        });
      } else if (!hasTakeEvidence) {
        checks.push({
          category: 'run',
          target: `${label} (skipped)`,
          status: '不一致',
          detail: `T3 夜班父运行 ${nightParentRun.runId} ${nightEvidence.takeNote || '缺少有效 plan 或流水线取活（pick/claimed）步骤记录'}，无法核实 skipped 条目`,
        });
      } else if (!takenIds.has(itemId)) {
        const notTakenReason = precheckExcludedIds.has(itemId)
          ? `条目 id="${itemId}" 已被睡前预检剔出，未进入夜班取活清单，不能核准为 skipped`
          : nightEvidence.mode === 'plan'
            ? `条目 id="${itemId}" 未进入 T3 夜班 plan 计划清单，不能核准为 skipped`
            : `条目 id="${itemId}" 未进入 T3 夜班取活记录（pick/claimed），不能核准为 skipped`;
        checks.push({
          category: 'run',
          target: `${label} (skipped)`,
          status: '不一致',
          detail: notTakenReason,
        });
      } else {
        const unexpectedChild = findChildForItem(item);
        const gate = gates.get(itemId);
        const hasExecStep = itemSteps.has(itemId) || afterSteps.has(itemId);
        if (unexpectedChild) {
          matchedChildRunIds.add(unexpectedChild.runId);
          checks.push({
            category: 'run',
            target: `${label} (skipped)`,
            status: '不一致',
            detail: `报告标为 skipped 未开跑，但 T3 存在对应子运行 ${unexpectedChild.runId}（状态 ${unexpectedChild.status}）`,
          });
        } else if (hasExecStep) {
          checks.push({
            category: 'run',
            target: `${label} (skipped)`,
            status: '不一致',
            detail: `报告标为 skipped 未开跑，但 T3 父运行存在对应 item/after 步骤记录`,
          });
        } else if (!gate) {
          checks.push({
            category: 'run',
            target: `${label} (skipped)`,
            status: '不一致',
            detail: `条目 id="${itemId}" 在 T3 缺少 gate-${itemId} 门控步骤记录，无法核实是否真实跳过`,
          });
        } else if (gate.go !== false) {
          checks.push({
            category: 'run',
            target: `${label} (skipped)`,
            status: '不一致',
            detail: `T3 中 gate-${itemId} 记录 go=${String(gate.go)}（非 false），与报告 skipped 不符`,
          });
        } else {
          reportedSkippedIds.add(itemId);
          const gateWhy = typeof gate.why === 'string' ? gate.why.trim() : '';
          const reportReason = typeof item?.reason === 'string' ? item.reason.trim() : '';
          if (reportReason !== gateWhy) {
            const reasonDetail = !gateWhy
              ? `T3 中 gate-${itemId} 未记录跳过原因，但报告填写 reason「${reportReason}」`
              : !reportReason
                ? `T3 中 gate-${itemId} 记录跳过原因为「${gateWhy}」，但报告缺少对应的 reason`
                : `T3 中 gate-${itemId} 记录跳过原因为「${gateWhy}」，与报告 reason「${reportReason}」不符`;
            checks.push({
              category: 'run',
              target: `${label} (skipped)`,
              status: '不一致',
              detail: reasonDetail,
            });
          } else {
            validSkippedIds.add(itemId);
            const sourceDesc = nightEvidence.mode === 'plan' ? 'plan 清单' : '流水线取活/claimed 记录';
            checks.push({
              category: 'run',
              target: `${label} (skipped)`,
              status: '一致',
              detail: `已在 T3 ${sourceDesc}中且 gate-${itemId} 记录 go=false（${gateWhy || '门控跳过'}），跳过原因与报告一致，T3 无对应子运行`,
            });
          }
        }
      }
      continue;
    }

    // 非 skipped 条目：严格核对父运行归属、唯一性、条目身份与 T3 状态（结合父运行 item-<id> 返回值统一核对）
    let resolvedRun = null;
    let runVerified = false;

    if (!parentLocated) {
      checks.push({
        category: 'run',
        target: `${label}${item?.runId ? ` (run ${item.runId})` : ''}`,
        status: '不一致',
        detail: `未在 T3 独立定位到 ${expectedDate} 的 paios-night 父运行，无法核准该条目`,
      });
    } else {
      resolvedRun = findChildForItem(item);
      const directItemStep = itemId ? (itemSteps.get(itemId) ?? null) : null;
      const directStepOutcome = getCompletedItemStepOutcome(directItemStep);
      const canVerifyByItemStepOnly =
        !resolvedRun &&
        !item?.runId &&
        Boolean(directItemStep) &&
        !directItemStep.startRunId &&
        TERMINAL_NON_COMPLETED_OUTCOMES.has(directStepOutcome);
      if (!resolvedRun && canVerifyByItemStepOnly) {
        const m = matchesT3Status(status, null, directItemStep);
        runVerified = m.ok;
        checks.push({
          category: 'run',
          target: `${label} (item-${itemId})`,
          status: m.ok ? '一致' : '不一致',
          detail: m.reason,
        });
      } else if (!resolvedRun) {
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
      } else if (resolvedRun.parentRunId !== nightParentRun.runId) {
        checks.push({
          category: 'run',
          target: `${label} (run ${resolvedRun.runId})`,
          status: '不一致',
          detail: `子运行 ${resolvedRun.runId} 归属父运行 ${resolvedRun.parentRunId ?? '无'}，不属于 ${expectedDate} 夜班 ${nightParentRun.runId}`,
        });
      } else {
        matchedChildRunIds.add(resolvedRun.runId);
        // 核对条目编号与 T3 子运行身份一致（防止显式 runId 张冠李戴）
        const idCheck = verifyChildIdentity(itemId, expectedDate, resolvedRun);
        if (!idCheck.ok) {
          checks.push({
            category: 'run',
            target: `${label} (run ${resolvedRun.runId})`,
            status: '不一致',
            detail: idCheck.reason,
          });
        } else {
          const linkedItemStep = resolveChildItemStep(resolvedRun, itemSteps, expectedDate, itemId);
          const m = matchesT3Status(status, resolvedRun, linkedItemStep);
          runVerified = m.ok;
          checks.push({
            category: 'run',
            target: `${label} (run ${resolvedRun.runId})`,
            status: m.ok ? '一致' : '不一致',
            detail: m.reason,
          });
        }
      }
    }

    if (parentLocated && resolvedRun && resolvedRun.parentRunId === nightParentRun.runId) {
      const isTaskRun = resolvedRun.workflow === 'paios-task';
      if (typeof item?.kind === 'string') {
        const expectedKind = isTaskRun ? 'task' : 'dev';
        if (item.kind !== expectedKind) {
          runVerified = false;
          checks.push({
            category: 'run',
            target: `${label} (run ${resolvedRun.runId})`,
            status: '不一致',
            detail: `报告条目 kind=${item.kind}，但 T3 子运行是 ${resolvedRun.workflow}（应为 ${expectedKind}）`,
          });
        }
      }
      if (isTaskRun) {
        await verifyTaskSteps(item, label, resolvedRun, resolveChildItemStep(resolvedRun, itemSteps, expectedDate, itemId));
      }
    }

    const uniqueKey = itemId ?? `#${idx}`;
    if (status === 'merged') uniqueReportMergedIds.add(uniqueKey);
    else if (status === 'parked') uniqueReportParkedIds.add(uniqueKey);
    else if (status === 'waiting-owner') uniqueReportWaitingIds.add(uniqueKey);

    // 核对 merged 条目的 PR：必须同时有 T3 PR 证据一致 + GitHub 时段内已合并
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

        // 先校验 T3 子运行上的 PR 地址证据（缺失证据绝不放行）
        let t3PrMatched = false;
        let t3PrError = null;
        if (!parentLocated || !resolvedRun) {
          t3PrError = '缺少对应的 T3 夜班子运行，无法核实该 PR 与夜班任务的对应关系';
        } else {
          const t3PrUrls = extractT3PrUrls(resolvedRun, stepsByRun, refsByRun);
          if (t3PrUrls.length === 0) {
            t3PrError = `T3 子运行 ${resolvedRun.runId} 缺少 PR 地址证据（result_json / workflow_steps / workflow_run_references 均无记录），无法仅凭 GitHub 合并记录确认归属`;
          } else if (!t3PrUrls.includes(prUrl)) {
            t3PrError = `报告 PR 为 ${prUrl}，但对应 T3 子运行 ${resolvedRun.runId} 记录的 PR 为 ${t3PrUrls.join('、')}`;
          } else {
            t3PrMatched = true;
          }
        }

        const { ok: ghMergedInWindow, detail: ghDetail } = await checkGhMergedInWindow(prUrl);

        if (ghMergedInWindow && t3PrMatched && runVerified) {
          verifiedMergedPrUrls.add(prUrl);
          verifiedMergedRunIds.add(resolvedRun.runId);
          checks.push({
            category: 'pr',
            target: `${label} (${prUrl})`,
            status: '一致',
            detail: `${ghDetail}，且与 T3 子运行 ${resolvedRun.runId} 记录的 PR 一致`,
          });
        } else {
          const reasons = [];
          if (t3PrError) reasons.push(t3PrError);
          if (!ghMergedInWindow) reasons.push(ghDetail);
          else if (!runVerified && !t3PrError) reasons.push(`GitHub 虽已合并，但对应 T3 子运行未通过身份/状态核验`);
          checks.push({
            category: 'pr',
            target: `${label} (${prUrl})`,
            status: '不一致',
            detail: reasons.join('；'),
          });
        }
      }
    }
  }

  // 2b) 夜班模式（第 4 版）：报告的 mode / early 必须和 T3 的 mode 步骤、指派线结束原因一致
  if (parentLocated) {
    const t3Assigned = nightEvidence.isAssigned;
    const reportClaimsAssigned = report.mode === 'assigned' || report.early !== undefined;
    if (t3Assigned || reportClaimsAssigned) {
      if (!t3Assigned) {
        checks.push({
          category: 'night',
          target: 'night.mode',
          status: '不一致',
          detail: `报告声明 mode=${report.mode ?? '无'}、early=${String(report.early)}，但 T3 夜班父运行 ${nightParentRun.runId} 没有指派模式记录（mode 步骤=${nightEvidence.modeStepValue ?? '无'}）`,
        });
      } else if (report.mode !== 'assigned') {
        checks.push({
          category: 'night',
          target: 'night.mode',
          status: '不一致',
          detail: `T3 记录本班为指派模式（mode 步骤=${nightEvidence.modeStepValue ?? '无，凭 apick 步骤判定'}），但报告 mode=${report.mode ?? '缺失'}`,
        });
      } else {
        checks.push({
          category: 'night',
          target: 'night.mode',
          status: '一致',
          detail: `报告与 T3 都是指派模式（mode 步骤=${nightEvidence.modeStepValue ?? '无，凭 apick 步骤判定'}）`,
        });
      }
      if (t3Assigned) {
        // early = 指派线结束原因是「队列做完了」且报告生成时还没到截止时间
        const endReasons = nightEvidence.laneEndReasons.filter(le => le.lane === 'a');
        const endWhy = endReasons.length ? endReasons[endReasons.length - 1].why : null;
        const untilMs = parseIsoMs(nightParentRun.input?.until);
        const reportAtMs = parseIsoMs(nightEvidence.reportStep?.startedAt ?? nightEvidence.reportStep?.endedAt ?? nightParentRun.endedAt);
        let expectedEarly = null;
        let earlyBasis = '';
        if (endWhy === null) {
          earlyBasis = '缺少指派线的结束取活步骤（apick 返回 item=null），无法核实 early';
        } else if (endWhy !== '队列做完了') {
          expectedEarly = false;
          earlyBasis = `指派线结束原因是「${endWhy}」，不是「队列做完了」`;
        } else if (untilMs === null || reportAtMs === null) {
          earlyBasis = '指派线结束原因是「队列做完了」，但缺少截止时间或报告生成时间，无法判断是否提前';
        } else if (reportAtMs < untilMs && parseIsoMs(nightEvidence.reportStep?.endedAt) >= untilMs) {
          // 取停班状态以后才读时钟，报告步骤本身可能跨过截止点。仅以当班回执的固定行核对。
          const line = nightEvidence.reportStep.text?.split('\n').find(x => x.includes('按步骤算：'));
          if (line && /^(提前做完|提前收工|⚠ 这一晚没有产出|按步骤算：)/.test(line)) {
            expectedEarly = /提前做完|提前收工|离收工还有/.test(line);
          }
          earlyBasis = '报告生成跨过截止点，核对当班留存的收工说明';
        } else {
          expectedEarly = reportAtMs < untilMs;
          earlyBasis = `指派线结束原因是「队列做完了」，报告生成于 ${formatBeijingDateTime(reportAtMs)}，截止 ${formatBeijingDateTime(untilMs)}`;
        }
        const reportEarly = report.early;
        const earlyOk = expectedEarly !== null && typeof reportEarly === 'boolean' && reportEarly === expectedEarly;
        checks.push({
          category: 'night',
          target: 'night.early',
          status: earlyOk ? '一致' : '不一致',
          detail: earlyOk
            ? `报告 early=${reportEarly}，与 T3 一致（${earlyBasis}）`
            : `报告 early=${String(reportEarly ?? '缺失')}，T3 判定 early=${expectedEarly === null ? '未知' : expectedEarly}（${earlyBasis}）`,
        });
        if (nightParentRun.version >= 5) {
          checkAssignedReport({
            report, parent: nightParentRun, evidence: nightEvidence,
            parentSteps: stepsByRun.get(nightParentRun.runId) ?? [], findChildForItem,
            skippedIds: t3SkippedIds, early: expectedEarly, checks,
          });
        }
      }
    }
  }

  // 3) 反向漏报检查：T3 独立提取的全部子运行、全部真实 skipped 条目、以及已取/已执行步骤条目都必须在报告里出现
  if (parentLocated) {
    const childCoveredItemIds = new Set();
    for (const child of nightChildRuns) {
      if (typeof child.parentWait === 'string' && child.parentWait.startsWith('item-')) {
        childCoveredItemIds.add(child.parentWait.slice('item-'.length));
      }
      const coveredKeyId = nightChildKeyItemId(child.idempotencyKey, expectedDate);
      if (coveredKeyId) childCoveredItemIds.add(coveredKeyId);
      if (!matchedChildRunIds.has(child.runId)) {
        checks.push({
          category: 'run',
          target: `漏报子运行 (${child.runId})`,
          status: '不一致',
          detail: `T3 ${expectedDate} 夜班存在子运行 ${child.runId}（${child.parentWait || child.idempotencyKey || child.workflow}，状态 ${child.status}），但夜班报告未列出`,
        });
      }
    }
    const modeSourceLabel = nightEvidence.mode === 'plan' ? 'plan' : '流水线取活/claimed';
    for (const sid of t3SkippedIds) {
      if (!reportedSkippedIds.has(sid)) {
        checks.push({
          category: 'run',
          target: `漏报 skipped (${sid})`,
          status: '不一致',
          detail: `T3 ${expectedDate} 夜班 ${modeSourceLabel} 与 gate-${sid} 显示该条目已跳过，但夜班报告未列为 skipped`,
        });
      }
    }
    if (hasTakeEvidence || takenIds.size > 0) {
      for (const tid of takenIds) {
        if (seenItemIds.has(tid) || t3SkippedIds.has(tid) || childCoveredItemIds.has(tid)) continue;
        const fromExec = itemSteps.has(tid) || afterSteps.has(tid);
        checks.push({
          category: 'run',
          target: `漏报已取条目 (${tid})`,
          status: '不一致',
          detail: fromExec
            ? `T3 ${expectedDate} 夜班父运行存在 ${tid} 的 item/after 执行步骤记录，但夜班报告未列出`
            : `T3 ${expectedDate} 夜班 ${modeSourceLabel} 已认领/取活 ${tid}，但夜班报告未列出`,
        });
      }
    }
  }

  // 3b) 取活证据完整性检查：流水线或旧版尚未产出有效取活/结束证据时，拒绝给空报告或含未完成 pick/wait 的报告判为一致
  if (parentLocated && !hasTakeEvidence) {
    if (
      report.items.length === 0 ||
      nightEvidence.unresolvedIncompletePicks.length > 0 ||
      nightEvidence.incompleteWaitSteps.length > 0
    ) {
      checks.push({
        category: 'night',
        target: 'night.take',
        status: '不一致',
        detail:
          nightEvidence.takeNote ||
          `T3 夜班父运行 ${nightParentRun.runId} 缺少有效取活/结束证据，拒绝给报告判为一致`,
      });
    }
  }

  // 3c) 已确认条目 ≠ 全班取活完成：只有取活线都收尾（或报告步骤已完成）才能给整份报告判一致
  if (parentLocated && hasTakeEvidence && !nightEvidence.takeComplete) {
    checks.push({
      category: 'night',
      target: 'night.take',
      status: '不一致',
      detail: `${nightEvidence.takeIncompleteNote}（已确认取活 ${takenIds.size} 件：${Array.from(takenIds).join('、') || '无'}）`,
    });
  }

  // 4) 按独立定位到的 T3 夜班子运行、关联 item-<id> 返回值与计划/流水线/门控记录验核汇总计数（定位失败绝不给一致）
  const childCoveredItemStepIds = new Set();
  const childClassifications = parentLocated
    ? nightChildRuns.map(r => {
        const stepEntry = resolveChildItemStep(r, itemSteps, expectedDate);
        if (stepEntry?.id) childCoveredItemStepIds.add(stepEntry.id);
        return classifyT3ChildRun(r, stepEntry);
      })
    : [];
  const stepOnlyClassifications = [];
  if (parentLocated) {
    for (const [sid, stepEntry] of itemSteps.entries()) {
      if (childCoveredItemStepIds.has(sid) || stepEntry.startRunId) continue;
      const stepOutcome = getCompletedItemStepOutcome(stepEntry);
      if (TERMINAL_NON_COMPLETED_OUTCOMES.has(stepOutcome)) {
        stepOnlyClassifications.push(classifyT3ChildRun(null, stepEntry));
      }
    }
  }
  const allTerminalClassifications = [...childClassifications, ...stepOnlyClassifications];
  const uniqueT3Merged = parentLocated
    ? allTerminalClassifications.filter(k => k === 'merged').length
    : null;
  const uniqueT3Parked = parentLocated
    ? allTerminalClassifications.filter(k => k === 'parked').length
    : null;
  const uniqueT3Waiting = parentLocated
    ? allTerminalClassifications.filter(k => k === 'waiting-owner').length
    : null;

  const counts = report.counts && typeof report.counts === 'object' ? report.counts : {};
  const itemMergedRaw = report.items.filter(i => i?.status === 'merged').length;
  const itemParkedRaw = report.items.filter(i => i?.status === 'parked').length;
  const itemWaitingRaw = report.items.filter(i => i?.status === 'waiting-owner').length;
  const itemSkippedRaw = report.items.filter(i => i?.status === 'skipped').length;

  const reportedMerged = counts.merged;
  const mergedOk =
    parentLocated &&
    typeof reportedMerged === 'number' &&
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
      ? `报告 counts.merged=${reportedMerged}，与唯一条目(${uniqueReportMergedIds.size})、T3 唯一 completed 子运行(${uniqueT3Merged})、PR 与 T3 双向核验(${verifiedMergedRunIds.size}) 一致`
      : `报告 counts.merged=${reportedMerged ?? '缺失'}，items 中 merged=${itemMergedRaw}（去重 ${uniqueReportMergedIds.size}），T3 独立子运行 completed=${parentLocated ? uniqueT3Merged : '未定位父运行'}，PR 与 T3 双向核验=${verifiedMergedRunIds.size}`,
  });

  const reportedParked = counts.parked;
  const parkedOk =
    parentLocated &&
    typeof reportedParked === 'number' &&
    reportedParked === itemParkedRaw &&
    reportedParked === uniqueReportParkedIds.size &&
    reportedParked === uniqueT3Parked;
  checks.push({
    category: 'count',
    target: 'counts.parked',
    status: parkedOk ? '一致' : '不一致',
    detail: parkedOk
      ? `报告 counts.parked=${reportedParked}，与唯一条目(${uniqueReportParkedIds.size})、T3 唯一放一边终态(stopped/failed/cancelled)记录(${uniqueT3Parked}) 一致`
      : `报告 counts.parked=${reportedParked ?? '缺失'}，items 中 parked=${itemParkedRaw}（去重 ${uniqueReportParkedIds.size}），T3 独立放一边终态(stopped/failed/cancelled)=${parentLocated ? uniqueT3Parked : '未定位父运行'}`,
  });

  if (counts.waitingOwner !== undefined || itemWaitingRaw > 0 || (uniqueT3Waiting ?? 0) > 0) {
    const reportedWaiting = counts.waitingOwner;
    const waitingOk =
      parentLocated &&
      typeof reportedWaiting === 'number' &&
      reportedWaiting === itemWaitingRaw &&
      reportedWaiting === uniqueReportWaitingIds.size &&
      reportedWaiting === uniqueT3Waiting;
    checks.push({
      category: 'count',
      target: 'counts.waitingOwner',
      status: waitingOk ? '一致' : '不一致',
      detail: waitingOk
        ? `报告 counts.waitingOwner=${reportedWaiting}，与唯一条目(${uniqueReportWaitingIds.size})、T3 唯一等常浩终态记录(${uniqueT3Waiting}) 一致`
        : `报告 counts.waitingOwner=${reportedWaiting ?? '缺失'}，items 中 waiting-owner=${itemWaitingRaw}（去重 ${uniqueReportWaitingIds.size}），T3 独立等常浩终态=${parentLocated ? uniqueT3Waiting : '未定位父运行'}`,
    });
  }

  if (counts.skipped !== undefined || itemSkippedRaw > 0 || t3SkippedIds.size > 0) {
    const reportedSkipped = counts.skipped;
    const skippedOk =
      parentLocated &&
      hasTakeEvidence &&
      typeof reportedSkipped === 'number' &&
      reportedSkipped === itemSkippedRaw &&
      reportedSkipped === validSkippedIds.size &&
      reportedSkipped === t3SkippedIds.size;
    const modeLabel = nightEvidence.mode === 'plan' ? 'plan+gate' : '流水线取活+gate';
    checks.push({
      category: 'count',
      target: 'counts.skipped',
      status: skippedOk ? '一致' : '不一致',
      detail: skippedOk
        ? `报告 counts.skipped=${reportedSkipped}，与 T3 ${modeLabel} 实际跳过条目(${t3SkippedIds.size}) 一致`
        : `报告 counts.skipped=${reportedSkipped ?? '缺失'}，items 中 skipped=${itemSkippedRaw}，T3 ${modeLabel} 独立核实跳过=${parentLocated && hasTakeEvidence ? t3SkippedIds.size : '缺少父运行或取活证据'}，逐条核准=${validSkippedIds.size}`,
    });
  }

  // 新版流水线 store 计数核对：仅在日期级 store 能唯一归属本父运行时参与单班核验，
  // 且 paios/night/<日期>/count 仅计夜班认领条目，不含真正预检剔出（计入晚到预检覆写 claimed 的已取条目）
  if (parentLocated && nightEvidence.dateStoreAttributableToRun && nightEvidence.storeCount !== null) {
    const effectiveClaimedCount =
      nightEvidence.claimedNightIds.size + nightEvidence.precheckOverwriteIds.size;
    const claimedMatch =
      effectiveClaimedCount === 0 ||
      nightEvidence.storeCount === effectiveClaimedCount;
    const countOk =
      nightEvidence.storeCount === takenIds.size &&
      claimedMatch &&
      nightEvidence.storeCount === report.items.length &&
      nightEvidence.storeCount === seenItemIds.size;
    const overwriteNote = nightEvidence.precheckOverwrites.length > 0
      ? `；含 ${nightEvidence.precheckOverwrites.length} 件晚到预检覆写 claimed 但已有步骤/事务取活证据（${nightEvidence.precheckOverwrites.map(x => x.id).join('、')}）`
      : '';
    checks.push({
      category: 'count',
      target: 'night.count',
      status: countOk ? '一致' : '不一致',
      detail: countOk
        ? `store 键 count=${nightEvidence.storeCount}，与夜班认领/步骤取活(${takenIds.size})、报告条目(${seenItemIds.size}) 一致（另预检剔出 ${nightEvidence.precheckExcluded.length} 件不计入${overwriteNote}）`
        : `store 键 count=${nightEvidence.storeCount}，有效夜班 claimed=${effectiveClaimedCount}（未覆写 ${nightEvidence.claimedNightIds.size} + 预检覆写冲突 ${nightEvidence.precheckOverwriteIds.size}）、步骤+认领取活=${takenIds.size}、报告条目=${report.items.length}（去重 ${seenItemIds.size}）不一致`,
    });
  }

  // 若报告显式声明了停班字段，核对是否与 T3 独立核实的停班状态一致；停班状态未知时拒绝放行
  const reportDeclaresHalt =
    report.halted !== undefined || report.halt !== undefined || report.haltReason !== undefined;
  if (parentLocated && reportDeclaresHalt) {
    const reportHalted =
      typeof report.halted === 'boolean'
        ? report.halted
        : Boolean(
            (typeof report.halt === 'boolean' && report.halt) ||
            (typeof report.halt === 'string' && report.halt.trim()) ||
            (typeof report.haltReason === 'string' && report.haltReason.trim()),
          );
    const reportHaltReason =
      (typeof report.haltReason === 'string' && report.haltReason.trim()) ||
      (typeof report.halt === 'string' && report.halt.trim()) ||
      null;
    if (!nightEvidence.hasHaltEvidence || nightEvidence.haltStatus === 'unknown') {
      checks.push({
        category: 'night',
        target: 'night.halt',
        status: '不一致',
        detail: `报告声明停班=${reportHalted}${reportHaltReason ? `（${reportHaltReason}）` : ''}，但 T3 停班状态未知（${nightEvidence.haltNote || '缺少停班核验依据'}），无法核准`,
      });
    } else {
      const actualHalted = nightEvidence.halted === true;
      const haltMatch =
        reportHalted === actualHalted &&
        (!reportHalted || !reportHaltReason || !nightEvidence.haltReason || reportHaltReason === nightEvidence.haltReason);
      checks.push({
        category: 'night',
        target: 'night.halt',
        status: haltMatch ? '一致' : '不一致',
        detail: haltMatch
          ? (actualHalted
              ? `停班状态一致：已停班（${nightEvidence.haltReason}）`
              : '停班状态一致：未停班')
          : `报告声明停班=${reportHalted}${reportHaltReason ? `（${reportHaltReason}）` : ''}，T3 独立核实停班=${actualHalted}${nightEvidence.haltReason ? `（${nightEvidence.haltReason}）` : ''}`,
      });
    }
  }

  const mismatchCount = checks.filter(c => c.status !== '一致').length;
  return {
    exists: true,
    reportPath,
    status: mismatchCount === 0 ? '一致' : '不一致',
    error: null,
    mismatchCount,
    checks,
    night: toNightSummary(nightEvidence, parentLocated ? nightParentRun : null),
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

const SKIPPED_TICK_WORKFLOW = 'paios-night-tick';

function isSkippedNightTick(run) {
  return run?.workflow === SKIPPED_TICK_WORKFLOW && run?.status === 'skipped';
}

function resolveRunTimePoint(isoStr, beijingStr) {
  const ms = parseIsoMs(isoStr);
  if (ms !== null) {
    return { ms, label: beijingStr || formatBeijingDateTime(ms) };
  }
  if (typeof beijingStr === 'string' && beijingStr.trim()) {
    return { ms: null, label: beijingStr.trim() };
  }
  return null;
}

function compareTimePoints(a, b) {
  if (a.ms !== null && b.ms !== null) return a.ms - b.ms;
  return a.label.localeCompare(b.label);
}

function formatSkippedTickSummary(skippedRuns) {
  let earliest = null;
  let latest = null;
  for (const run of skippedRuns) {
    const startPt = resolveRunTimePoint(run.startedAt, run.startedAtBeijing);
    const endPt = resolveRunTimePoint(run.endedAt, run.endedAtBeijing);
    for (const pt of [startPt, endPt]) {
      if (!pt) continue;
      if (!earliest || compareTimePoints(pt, earliest) < 0) earliest = pt;
      if (!latest || compareTimePoints(pt, latest) > 0) latest = pt;
    }
  }
  let rangeText = '时间未知';
  if (earliest && latest) {
    rangeText = earliest.label === latest.label ? earliest.label : `${earliest.label} ～ ${latest.label}`;
  } else if (earliest || latest) {
    rangeText = (earliest || latest).label;
  }
  return `     · ${SKIPPED_TICK_WORKFLOW} [skipped] 巡视跳过汇总：共 ${skippedRuns.length} 次（${rangeText}）`;
}

export function renderSummary(result) {
  const lines = [];
  const { window: win, github, t3, mainChecks, reverts, buttonClicks, reportComparison } = result;
  lines.push(`【夜班独立核对摘要｜${result.date}】`);
  lines.push(`核对时段（北京时间）：${win.from} ～ ${win.to}`);
  if (win.note) lines.push(`核对班次：${win.note}`);
  lines.push('');

  // 1. 有没有在干活
  const ghActiveDesc = summarizeActiveHours(
    github.hourly,
    h => h.commits > 0 || h.openedPrs > 0 || h.mergedPrs > 0,
  );
  const t3ActiveDesc = summarizeActiveHours(
    t3.hourly,
    h => (typeof h.activeMinutes === 'number' && h.activeMinutes > 0) || h.runCount > 0,
  );
  const ghTag = github.status === 'partial' ? '（部分覆盖）' : github.status === 'error' ? '（读取失败）' : '';
  lines.push(`1. 时段内真实产出${ghTag}`);
  lines.push(
    `   - GitHub（覆盖 ${github.repos.length} 个仓库，含全部分支与候选 PR 源分支提交）：提交 ${github.totals.commits} 次、开 PR ${github.totals.openedPrs} 个、合并 PR ${github.totals.mergedPrs} 个`,
  );
  lines.push(`   - GitHub 有产出的小时段：${ghActiveDesc}`);
  if (github.projectsLoadError) lines.push(`   - 注意：项目清单读取异常，仓库范围不完整（${github.projectsLoadError}）`);
  if (github.errors.length) lines.push(`   - 注意：GitHub 查询有 ${github.errors.length} 处失败，结果可能不完整`);
  if (github.warnings.length) lines.push(`   - 截断/覆盖告警：${github.warnings.join('；')}`);
  if (t3.status !== 'ok') {
    lines.push(`   - T3 工作流：未读到（${t3.error}）`);
  } else {
    const activeSummary =
      t3.activeTimeStatus === '未知'
        ? `未知（${t3.unknownActiveRuns.length} 个运行缺少步骤明细，已核实部分 ${t3.knownActiveMinutes} 分钟）`
        : `${t3.totalActiveMinutes} 分钟（活跃时段：${t3ActiveDesc}）`;
    lines.push(`   - T3 工作流：共 ${t3.totalRuns} 次运行，累计实际执行 ${activeSummary}`);
    const skippedTickRuns = [];
    for (const run of t3.runs ?? []) {
      if (isSkippedNightTick(run)) {
        skippedTickRuns.push(run);
        continue;
      }
      const endLabel = run.endedAtBeijing ?? '进行中';
      const detailText = run.detail ? `｜${run.detail}` : '';
      const execLabel = run.activeTimeKnown ? `执行 ${run.activeMinutesInWindow} 分` : '执行时长未知：缺步骤明细';
      lines.push(
        `     · ${run.workflow} [${run.status}] ${run.startedAtBeijing} ～ ${endLabel}（${execLabel}）${detailText}`,
      );
    }
    if (skippedTickRuns.length > 0) {
      lines.push(formatSkippedTickSummary(skippedTickRuns));
    }
  }
  lines.push('');

  // 2. 主干检查通过率（同批配对仓库计算前后趋势，无重叠配对仓库标无数据）
  const mc = mainChecks.summary;
  const mcTag = mainChecks.status === 'partial' ? '（部分覆盖）' : mainChecks.status === 'error' ? '（读取失败）' : '';
  lines.push(`2. 主干自动检查通过率（main 分支近 40 次）${mcTag}`);
  const beforeStr = `${pct(mc.before.passRate)}（${mc.before.passed}/${mc.before.decisive}）`;
  const duringStr = `${pct(mc.during.passRate)}（${mc.during.passed}/${mc.during.decisive}）`;
  const afterStr = `${pct(mc.after.passRate)}（${mc.after.passed}/${mc.after.decisive}）`;
  lines.push(`   - 全体仓库原始分布：时段前 ${beforeStr} ｜ 时段内 ${duringStr} ｜ 时段后 ${afterStr}`);
  if (!mc.pairedRepos || mc.pairedRepos.length === 0) {
    lines.push('   - 同批仓库前后趋势：无数据（时段前与时段后均有有效检查结果的同一批仓库为 0 个）');
  } else {
    const pbStr = `${pct(mc.pairedBefore.passRate)}（${mc.pairedBefore.passed}/${mc.pairedBefore.decisive}）`;
    const paStr = `${pct(mc.pairedAfter.passRate)}（${mc.pairedAfter.passed}/${mc.pairedAfter.decisive}）`;
    const deltaDesc =
      mc.trendStatus === '变差'
        ? `变差（${(mc.delta * 100).toFixed(1)} 个百分点）`
        : mc.trendStatus === '变好'
          ? `变好（+${(mc.delta * 100).toFixed(1)} 个百分点）`
          : mc.trendStatus;
    const names = mc.pairedRepos.map(r => r.split('/')[1] || r).join('、');
    lines.push(`   - 同批仓库前后趋势（${mc.pairedRepos.length} 个配对仓库：${names}）：${pbStr} → ${paStr}（${deltaDesc}）`);
  }
  const noCheckRepos = mainChecks.byRepo.filter(r => r.status === '无检查').map(r => r.repo.split('/')[1] || r.repo);
  lines.push(
    `   - 有检查的仓库 ${mc.reposWithActions} 个，无检查的仓库 ${mc.reposWithoutActions} 个${noCheckRepos.length ? `（${noCheckRepos.join('、')}）` : ''}`,
  );
  if (mainChecks.projectsLoadError) lines.push(`   - 注意：项目清单读取异常，主干检查仓库范围不完整（${mainChecks.projectsLoadError}）`);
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
  if (reverts.projectsLoadError) lines.push(`   - 注意：项目清单读取异常，退回统计仓库范围不完整（${reverts.projectsLoadError}）`);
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
  const night = reportComparison.night;
  if (night) {
    const modeLabel =
      night.mode === 'plan'
        ? '旧版 plan'
        : night.mode === 'pipeline'
          ? (night.assigned ? '指派模式' : '新版流水线')
          : typeof night.workflowVersion === 'number' && night.workflowVersion >= 2
            ? '新版流水线'
            : night.attributionStatus === 'unique'
              ? '模式未知'
              : '仅 store 记录';
    const scopeParts = [];
    if (night.attributionNote) scopeParts.push(night.attributionNote);
    if (night.dateStoreNote) scopeParts.push(night.dateStoreNote);
    const scopeSuffix = scopeParts.length ? `｜${scopeParts.join('；')}` : '';
    const takenIds = Array.isArray(night.takenIds) ? night.takenIds : [];
    const takenText = takenIds.length ? `（${takenIds.join('、')}）` : '';
    const countText =
      night.storeCount !== null && night.storeCount !== undefined
        ? (night.dateStoreAttributed === false && night.attributionStatus === 'unique'
            ? `，当日共享 store 计数 ${night.storeCount}（未归属单班）`
            : `，store 计数 ${night.storeCount}`)
        : '';
    let takenSummary;
    if (night.takenScope === 'store-unattributed') {
      takenSummary = `已确认当日认领 ${takenIds.length} 件${takenText}${countText}`;
    } else if (night.takenScope === 'unknown' || night.hasTakeEvidence === false) {
      const unknownDetail =
        night.takeNote && night.attributionStatus === 'unique'
          ? `（${night.takeNote}）`
          : '';
      takenSummary = `取活未知${countText}${unknownDetail}`;
    } else {
      takenSummary = `取活 ${takenIds.length} 件${takenText}${countText}`;
    }
    lines.push(`   - 夜班独立核算（${modeLabel}${scopeSuffix}）：${takenSummary}`);
    if (night.takeComplete === false && night.takeIncompleteNote) {
      lines.push(`   - 取活未收尾：${night.takeIncompleteNote}`);
    }
    if (Array.isArray(night.precheckOverwrites) && night.precheckOverwrites.length > 0) {
      const owList = night.precheckOverwrites
        .map(x => `${x.id}${x.reason ? `（晚到预检：${x.reason}）` : ''}`)
        .join('；');
      lines.push(`   - 预检覆写冲突：${night.precheckOverwrites.length} 件已由夜班取活执行，晚到预检覆写 claimed（${owList}），不计入预检剔出`);
    }
    if (Array.isArray(night.precheckOverwritesOtherRun) && night.precheckOverwritesOtherRun.length > 0) {
      const owList = night.precheckOverwritesOtherRun
        .map(x => `${x.id}（${x.sources.join('、')}${x.reason ? `；晚到预检：${x.reason}` : ''}）`)
        .join('；');
      lines.push(`   - 预检覆写（别班已取）：${night.precheckOverwritesOtherRun.length} 件由同日其他班取活执行，晚到预检覆写 claimed，不计入本班取活，也不算预检剔出（${owList}）`);
    }
    if (Array.isArray(night.precheckExcluded) && night.precheckExcluded.length > 0) {
      const exList = night.precheckExcluded
        .map(x => (x.reason ? `${x.id}（${x.reason}）` : x.id))
        .join('；');
      lines.push(`   - 睡前预检剔出：${night.precheckExcluded.length} 件（${exList}）`);
    }
    if (night.haltStatus === 'halted' || night.halted === true) {
      // 停班依据只有日期级 store、又没归属到单班：写明是这一天的记录，不说成某一班停了
      const dateLevel =
        typeof night.haltSource === 'string' && night.haltSource.startsWith('store:') && night.dateStoreAttributed === false
          ? '；依据是当日共享停班记录，未归属单班'
          : '';
      lines.push(`   - 停班状态：已停班（${night.haltReason || '原因未知'}${dateLevel}）`);
    } else if (night.haltStatus === 'not-halted' || night.halted === false) {
      lines.push('   - 停班状态：未停班');
    } else {
      const haltUnknownDetail = night.haltNote ? `（${night.haltNote}）` : '';
      lines.push(`   - 停班状态：未知${haltUnknownDetail}`);
    }
    if (Array.isArray(night.waitSteps) && night.waitSteps.length > 0) {
      lines.push(`   - 流水线等额度：${night.waitSteps.length} 次`);
    }
  }

  return lines.join('\n');
}

function writeJsonAtomic({ outDir, dateKey, reportsDir, protectedPaths, allowedRoot = null, data }) {
  const { resolvedDir, target } = validateOutputPath({ outDir, dateKey, reportsDir, protectedPaths, allowedRoot });
  fs.mkdirSync(resolvedDir, { recursive: true });
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(data, null, 2) + '\n', 'utf8');
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, target);
  return target;
}

export async function runVerify(options) {
  const {
    mode = 'range',
    date,
    fromMs: nominalFromMs,
    toMs: nominalToMs,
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
    prCommitsCap = PR_COMMITS_REST_CAP,
  } = options;

  const dateKey = date ?? formatBeijingDate(nominalFromMs);
  const reportPath = path.join(reportsDir, `${dateKey}.json`);
  // 早报只读这一次：窗口选班和报告对照共用同一份，核对途中同日另一班覆盖早报也不会串班
  const reportText = fs.existsSync(reportPath) ? fs.readFileSync(reportPath, 'utf8') : null;
  // 指派班按父运行实际开班、收工时间核对，GitHub 产出、分时统计、按钮点击和报告对照共用这同一个窗口
  const nightRun = mode === 'night' ? resolveNightRun({ dbPath: t3Db, dateKey, reportText, nowMs }) : null;
  const assignedWindow = nightRun?.window ?? null;
  const fromMs = assignedWindow?.fromMs ?? nominalFromMs;
  const toMs = assignedWindow?.toMs ?? nominalToMs;
  const protectedPaths = [reportPath, projectsFile, t3Db, retroScript];

  if (write) {
    validateOutputPath({ outDir, dateKey, reportsDir, protectedPaths, allowedRoot: allowedOutRoot });
  }

  const { repos, error: projectsLoadError } = loadRepoList(projectsFile);
  const [ghRes, buttonClicks] = await Promise.all([
    collectGithubData({ repos, fromMs, toMs, nowMs, runGh, concurrency, prQueryLimit, prCommitsCap }),
    collectButtonClicks({ fromMs, toMs, retroScript, runRetroDay }),
  ]);

  // 项目清单读取失败时，仓库范围缺失同时降级 GitHub 产出、主干检查与退回统计三项完整性
  if (projectsLoadError) {
    ghRes.github.projectsLoadError = projectsLoadError;
    if (ghRes.github.status === 'ok') ghRes.github.status = 'partial';

    ghRes.mainChecks.projectsLoadError = projectsLoadError;
    if (ghRes.mainChecks.status === 'ok') ghRes.mainChecks.status = 'partial';

    ghRes.reverts.projectsLoadError = projectsLoadError;
    if (ghRes.reverts.status === 'ok') ghRes.reverts.status = 'partial';
    ghRes.reverts.warnings.push(`项目清单读取失败，退回统计仅覆盖兜底仓库（${projectsLoadError}）`);
  }

  const { t3, runsById, allRuns, stepsByRun, refsByRun, storeByKey } = readT3WorkflowRuns({
    dbPath: t3Db,
    fromMs,
    toMs,
    nowMs,
  });

  const reportComparison = await compareWithReport({
    reportPath,
    reportText,
    windowRunId: nightRun?.runId ?? null,
    dateKey,
    fromMs,
    toMs,
    mergedPrList: ghRes.github.mergedPrList,
    runsById,
    allRuns,
    stepsByRun,
    refsByRun,
    storeByKey,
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
      ...(assignedWindow ? { source: 'assigned-parent-run' } : {}),
      ...(nightRun ? { runId: nightRun.runId, ...(nightRun.note ? { note: nightRun.note } : {}) } : {}),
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
  --out-dir <路径>       核对结果输出目录（默认 ~/Library/Application Support/personal-ai-os/verify，禁止与报告目录、符号链接或输入文件重合）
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
