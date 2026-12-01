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
const ACTIONS_SAMPLE_LIMIT = 40;
const DEFAULT_GH_CONCURRENCY = 4;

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
    return {
      ...opts,
      mode: 'night',
      date: opts.date ?? opts.night,
      fromMs: Date.parse(fromIso),
      toMs: Date.parse(toIso),
    };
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
  return {
    ...opts,
    mode: 'range',
    date: dateKey,
    fromMs,
    toMs,
  };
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

export async function defaultRunGh(args) {
  const { stdout } = await execFileAsync('gh', args, { timeoutMs: 45_000 });
  return stdout;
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
  if (body.includes('This reverts commit')) return { isRevert: true, matchedBy: 'body' };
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

function isEmptyRepoError(err) {
  const msg = `${err?.message || ''} ${err?.stderr || ''}`;
  return /Git Repository is empty|409/i.test(msg);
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

export async function collectGithubData({ repos, fromMs, toMs, runGh = defaultRunGh, concurrency = DEFAULT_GH_CONCURRENCY }) {
  const fromUtc = new Date(fromMs).toISOString();
  const toUtc = new Date(toMs).toISOString();
  const fromBjIso = formatBeijingIso(fromMs);
  const toBjIso = formatBeijingIso(toMs);
  const revertToMs = toMs + 24 * 60 * 60 * 1000;
  const revertToBjIso = formatBeijingIso(revertToMs);

  const hourDefs = listBeijingHours(fromMs, toMs);
  const hourMap = new Map(
    hourDefs.map(h => [h.hour, { hour: h.hour, commits: 0, openedPrs: 0, mergedPrs: 0 }]),
  );

  const githubErrors = [];
  const githubWarnings = [];
  const revertErrors = [];
  const revertWarnings = [];
  const mergedPrList = [];
  const revertPrs = [];
  const byRepo = [];
  const checksByRepo = [];

  const perRepoResults = await mapWithConcurrency(repos, concurrency, async ({ repo, branch }) => {
    const repoErrors = [];
    let commitCount = 0;
    let openedCount = 0;
    let mergedCount = 0;
    const repoCommitsHours = [];
    const repoOpenedHours = [];
    const repoMergedPrs = [];

    // 1) Commits
    try {
      const apiPath = `repos/${repo}/commits?since=${encodeURIComponent(fromUtc)}&until=${encodeURIComponent(toUtc)}&per_page=100`;
      const out = await runGh(['api', '--paginate', '--slurp', apiPath]);
      const raw = parseGhJson(out, `${repo} commits`);
      const items = Array.isArray(raw) ? (Array.isArray(raw[0]) ? raw.flat() : raw) : [];
      const seenSha = new Set();
      for (const c of items) {
        if (!c || (c.sha && seenSha.has(c.sha))) continue;
        if (c.sha) seenSha.add(c.sha);
        const tsMs = parseIsoMs(c.commit?.committer?.date || c.commit?.author?.date);
        if (tsMs !== null && tsMs >= fromMs && tsMs < toMs) {
          commitCount++;
          repoCommitsHours.push(formatBeijingHourBucket(tsMs));
        }
      }
    } catch (err) {
      if (!isEmptyRepoError(err)) {
        repoErrors.push(`commits: ${err.message}`);
      }
    }

    // 2) Opened PRs in [from, to)
    try {
      const out = await runGh([
        'pr', 'list', '--repo', repo, '--state', 'all',
        '--search', `created:${fromBjIso}..${toBjIso}`,
        '--limit', String(PR_QUERY_LIMIT),
        '--json', 'number,title,url,createdAt,mergedAt,state',
      ]);
      const prs = parseGhJson(out, `${repo} opened PRs`);
      if (Array.isArray(prs)) {
        if (prs.length >= PR_QUERY_LIMIT) {
          githubWarnings.push(`${repo} created PR 查询触及上限 ${PR_QUERY_LIMIT}，可能截断`);
        }
        for (const pr of prs) {
          const tsMs = parseIsoMs(pr.createdAt);
          if (tsMs !== null && tsMs >= fromMs && tsMs < toMs) {
            openedCount++;
            repoOpenedHours.push(formatBeijingHourBucket(tsMs));
          }
        }
      }
    } catch (err) {
      repoErrors.push(`openedPrs: ${err.message}`);
    }

    // 3) Merged PRs in [from, to)
    try {
      const out = await runGh([
        'pr', 'list', '--repo', repo, '--state', 'merged',
        '--search', `merged:${fromBjIso}..${toBjIso}`,
        '--limit', String(PR_QUERY_LIMIT),
        '--json', 'number,title,url,createdAt,mergedAt,state',
      ]);
      const prs = parseGhJson(out, `${repo} merged PRs`);
      if (Array.isArray(prs)) {
        if (prs.length >= PR_QUERY_LIMIT) {
          githubWarnings.push(`${repo} merged PR 查询触及上限 ${PR_QUERY_LIMIT}，可能截断`);
        }
        for (const pr of prs) {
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
      }
    } catch (err) {
      repoErrors.push(`mergedPrs: ${err.message}`);
    }

    // 4) Main branch Actions runs (last 40)
    let actionsEntry;
    try {
      const out = await runGh([
        'run', 'list', '--repo', repo, '--branch', branch || 'main',
        '--limit', String(ACTIONS_SAMPLE_LIMIT),
        '--json', 'conclusion,createdAt,status',
      ]);
      const runs = parseGhJson(out, `${repo} actions runs`);
      if (!Array.isArray(runs) || runs.length === 0) {
        actionsEntry = {
          repo,
          branch: branch || 'main',
          status: '无检查',
          hasActions: false,
          sampleCount: 0,
          before: null,
          after: null,
          during: null,
          strictlyAfter: null,
          error: null,
        };
      } else {
        const beforeRuns = [];
        const afterRuns = [];
        const duringRuns = [];
        const strictlyAfterRuns = [];
        for (const r of runs) {
          const tsMs = parseIsoMs(r.createdAt);
          if (tsMs === null) continue;
          if (tsMs < fromMs) beforeRuns.push(r);
          else {
            afterRuns.push(r);
            if (tsMs < toMs) duringRuns.push(r);
            else strictlyAfterRuns.push(r);
          }
        }
        actionsEntry = {
          repo,
          branch: branch || 'main',
          status: 'ok',
          hasActions: true,
          sampleCount: runs.length,
          before: summarizeActionsRuns(beforeRuns),
          after: summarizeActionsRuns(afterRuns),
          during: summarizeActionsRuns(duringRuns),
          strictlyAfter: summarizeActionsRuns(strictlyAfterRuns),
          error: null,
        };
      }
    } catch (err) {
      actionsEntry = {
        repo,
        branch: branch || 'main',
        status: 'error',
        hasActions: null,
        sampleCount: 0,
        before: null,
        after: null,
        during: null,
        strictlyAfter: null,
        error: err.message,
      };
    }

    // 5) Revert PRs in [from, to + 24h)
    const repoReverts = [];
    const repoRevertErrors = [];
    const seenRevert = new Map();
    const collectCandidates = async (stateFlag, searchExpr, label) => {
      try {
        const out = await runGh([
          'pr', 'list', '--repo', repo, '--state', stateFlag,
          '--search', searchExpr,
          '--limit', String(PR_QUERY_LIMIT),
          '--json', 'number,title,url,createdAt,mergedAt,state,body',
        ]);
        const prs = parseGhJson(out, `${repo} ${label}`);
        if (Array.isArray(prs)) {
          if (prs.length >= PR_QUERY_LIMIT) {
            revertWarnings.push(`${repo} ${label} 查询触及上限 ${PR_QUERY_LIMIT}，可能截断`);
          }
          for (const pr of prs) {
            const key = normalizePrUrl(pr.url) || `${repo}#${pr.number}`;
            if (!seenRevert.has(key)) seenRevert.set(key, pr);
          }
        }
      } catch (err) {
        repoRevertErrors.push(`${repo} ${label}: ${err.message}`);
      }
    };
    await collectCandidates('all', `created:${fromBjIso}..${revertToBjIso}`, 'revert-created');
    await collectCandidates('merged', `merged:${fromBjIso}..${revertToBjIso}`, 'revert-merged');
    for (const pr of seenRevert.values()) {
      const cMs = parseIsoMs(pr.createdAt);
      const mMs = parseIsoMs(pr.mergedAt);
      const inRange =
        (cMs !== null && cMs >= fromMs && cMs < revertToMs) ||
        (mMs !== null && mMs >= fromMs && mMs < revertToMs);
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
      commitCount,
      openedCount,
      mergedCount,
      repoCommitsHours,
      repoOpenedHours,
      repoMergedPrs,
      actionsEntry,
      repoReverts,
      repoRevertErrors,
    };
  });

  let totalCommits = 0;
  let totalOpenedPrs = 0;
  let totalMergedPrs = 0;
  for (const r of perRepoResults) {
    totalCommits += r.commitCount;
    totalOpenedPrs += r.openedCount;
    totalMergedPrs += r.mergedCount;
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
  }

  mergedPrList.sort((a, b) => (a.mergedAt || '').localeCompare(b.mergedAt || ''));
  revertPrs.sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));

  // 汇总主干检查通过率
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
  const afterAgg = agg('after');
  const duringAgg = agg('during');
  const strictlyAfterAgg = agg('strictlyAfter');
  const delta =
    beforeAgg.passRate !== null && afterAgg.passRate !== null
      ? round4(afterAgg.passRate - beforeAgg.passRate)
      : null;
  const reposWithActions = checksByRepo.filter(c => c.hasActions === true).length;
  const reposWithoutActions = checksByRepo.filter(c => c.hasActions === false).length;
  const reposErrored = checksByRepo.filter(c => c.status === 'error').length;

  const githubStatus =
    githubErrors.length === 0 ? 'ok' : githubErrors.length >= repos.length * 3 ? 'error' : 'partial';
  const checksStatus =
    reposErrored === 0 ? 'ok' : reposErrored >= repos.length ? 'error' : 'partial';
  const revertsStatus =
    revertErrors.length === 0 ? 'ok' : revertErrors.length >= repos.length * 2 ? 'error' : 'partial';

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
        after: afterAgg,
        during: duringAgg,
        strictlyAfter: strictlyAfterAgg,
        delta,
        degraded: delta !== null ? delta < 0 : null,
      },
      byRepo: checksByRepo,
    },
    reverts: {
      status: revertsStatus,
      windowFrom: fromBjIso,
      windowTo: revertToBjIso,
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

export function readT3WorkflowRuns({ dbPath, fromMs, toMs, nowMs = Date.now(), lookupRunIds = [] }) {
  const hourDefs = listBeijingHours(fromMs, toMs);
  const emptyHourly = hourDefs.map(h => ({ hour: h.hour, activeMinutes: 0, runCount: 0 }));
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
      runsById: new Map(),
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
        runsById: new Map(),
      };
    }

    const rows = db
      .prepare(
        `SELECT run_id, workflow, title, status, detail, started_at, updated_at, ended_at, parent_run_id, idempotency_key
         FROM workflow_runs
         ORDER BY started_at ASC`,
      )
      .all();

    const runsById = new Map();
    const lookupSet = new Set(lookupRunIds.filter(Boolean));
    const runsInWindow = [];
    const activeIntervals = [];
    const perRunClipped = [];

    for (const row of rows) {
      const startMs = parseIsoMs(row.started_at);
      const endMs = parseIsoMs(row.ended_at);
      const updatedMs = parseIsoMs(row.updated_at);
      const isActiveStatus = row.status === 'running' || row.status === 'waiting';
      // 尚未结束的活跃 run 以 nowMs 为有效上界；异常终态但 ended_at 为空时退回 updated_at
      let effectiveEndMs = endMs;
      if (effectiveEndMs === null) {
        effectiveEndMs = isActiveStatus ? Math.max(startMs ?? 0, nowMs) : (updatedMs ?? startMs);
      }

      const normalized = {
        runId: row.run_id,
        workflow: row.workflow,
        title: row.title ?? '',
        status: row.status,
        detail: row.detail ?? null,
        startedAt: row.started_at,
        startedAtBeijing: startMs !== null ? formatBeijingDateTime(startMs) : null,
        endedAt: row.ended_at ?? null,
        endedAtBeijing: endMs !== null ? formatBeijingDateTime(endMs) : null,
        durationMinutes:
          startMs !== null && endMs !== null && endMs >= startMs
            ? round2((endMs - startMs) / 60_000)
            : null,
        parentRunId: row.parent_run_id ?? null,
        idempotencyKey: row.idempotency_key ?? null,
      };
      if (lookupSet.has(row.run_id)) {
        runsById.set(row.run_id, normalized);
      }

      if (startMs === null || effectiveEndMs === null) continue;
      // 判定是否与 [fromMs, toMs) 重叠（零时长瞬间完成的 run 落在 [fromMs, toMs) 也计入）
      const overlaps =
        effectiveEndMs === startMs
          ? startMs >= fromMs && startMs < toMs
          : startMs < toMs && effectiveEndMs > fromMs;
      if (!overlaps) continue;

      runsById.set(row.run_id, normalized);
      runsInWindow.push(normalized);

      const clippedStart = Math.max(startMs, fromMs);
      const clippedEnd = Math.min(effectiveEndMs, toMs);
      if (clippedEnd > clippedStart) {
        activeIntervals.push([clippedStart, clippedEnd]);
        perRunClipped.push([clippedStart, clippedEnd]);
      } else {
        perRunClipped.push([clippedStart, clippedStart]);
      }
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
      for (const [s, e] of perRunClipped) {
        const overlapsHour =
          e === s ? s >= h.startMs && s < h.endMs : s < h.endMs && e > h.startMs;
        if (overlapsHour) runCount++;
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
      runsById: new Map(),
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

// ------------------------------------------------------------------ 5. 与夜班报告对照

function matchesT3Status(reportStatus, t3Run) {
  const detail = typeof t3Run.detail === 'string' ? t3Run.detail : '';
  if (reportStatus === 'merged') {
    if (t3Run.status === 'completed') return { ok: true, reason: `T3 状态为 completed` };
    return {
      ok: false,
      reason: `报告标为 merged，T3 run ${t3Run.runId} 实际状态为 ${t3Run.status}${detail ? `（${detail}）` : ''}`,
    };
  }
  if (reportStatus === 'parked') {
    if (t3Run.status === 'stopped' && !detail.startsWith('等常浩：')) {
      return { ok: true, reason: `T3 状态为 stopped${detail ? `（${detail}）` : ''}` };
    }
    return {
      ok: false,
      reason: `报告标为 parked，T3 run ${t3Run.runId} 实际状态为 ${t3Run.status}${detail ? `（${detail}）` : ''}`,
    };
  }
  if (reportStatus === 'waiting-owner') {
    if ((t3Run.status === 'stopped' && detail.startsWith('等常浩：')) || t3Run.status === 'waiting') {
      return { ok: true, reason: `T3 状态为 ${t3Run.status}${detail ? `（${detail}）` : ''}` };
    }
    return {
      ok: false,
      reason: `报告标为 waiting-owner，T3 run ${t3Run.runId} 实际状态为 ${t3Run.status}${detail ? `（${detail}）` : ''}`,
    };
  }
  return { ok: false, reason: `报告状态未知：${reportStatus}` };
}

export async function compareWithReport({
  reportPath,
  fromMs,
  toMs,
  mergedPrList,
  runsById,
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

  let verifiedMergedPrCount = 0;
  let t3CompletedForItems = 0;
  let t3ParkedForItems = 0;
  let t3WaitingOwnerForItems = 0;

  for (const item of report.items) {
    const label = item?.id || item?.prUrl || item?.runId || '(无标识条目)';
    const status = item?.status;

    // A. 报告里每个 merged 的 PR：核对 GitHub 是否真的已合并且时间在时段内
    if (status === 'merged') {
      const prUrl = normalizePrUrl(item.prUrl);
      if (!prUrl || !isValidGithubPrUrl(prUrl)) {
        checks.push({
          category: 'pr',
          target: `${label} (${item?.prUrl ?? '无 prUrl'})`,
          status: '不一致',
          detail: '报告标为 merged，但缺少合法 GitHub PR 地址',
        });
      } else if (mergedByUrl.has(prUrl)) {
        const hit = mergedByUrl.get(prUrl);
        verifiedMergedPrCount++;
        checks.push({
          category: 'pr',
          target: `${label} (${prUrl})`,
          status: '一致',
          detail: `GitHub 已合并于 ${hit.mergedAtBeijing}（在核对时段内）`,
        });
      } else {
        // 不在时段内已合并名单中：用 gh pr view 只读核实真实状态与合并时间
        try {
          const out = await runGh(['pr', 'view', prUrl, '--json', 'state,mergedAt,url']);
          const info = parseGhJson(out, `pr view ${prUrl}`);
          const mMs = parseIsoMs(info.mergedAt);
          if (info.state !== 'MERGED' || mMs === null) {
            checks.push({
              category: 'pr',
              target: `${label} (${prUrl})`,
              status: '不一致',
              detail: `GitHub 上实际状态为 ${info.state ?? '未知'}，未合并`,
            });
          } else if (mMs < fromMs || mMs >= toMs) {
            checks.push({
              category: 'pr',
              target: `${label} (${prUrl})`,
              status: '不一致',
              detail: `GitHub 已合并，但合并时间 ${formatBeijingDateTime(mMs)} 不在核对时段内`,
            });
          } else {
            verifiedMergedPrCount++;
            checks.push({
              category: 'pr',
              target: `${label} (${prUrl})`,
              status: '一致',
              detail: `GitHub 已合并于 ${formatBeijingDateTime(mMs)}（在核对时段内，仓库未在项目清单中）`,
            });
          }
        } catch (err) {
          checks.push({
            category: 'pr',
            target: `${label} (${prUrl})`,
            status: '不一致',
            detail: `无法从 GitHub 核实该 PR：${err.message}`,
          });
        }
      }
    }

    // B. 核对每个条目对应的 T3 run 状态
    if (t3Status !== 'ok') {
      checks.push({
        category: 'run',
        target: `${label} (run ${item?.runId ?? '缺失'})`,
        status: '不一致',
        detail: 'T3 数据库读取失败，无法核对该条目的 run 状态',
      });
    } else if (!item?.runId) {
      checks.push({
        category: 'run',
        target: label,
        status: '不一致',
        detail: '报告条目缺少 runId，无法与 T3 数据库对照',
      });
    } else {
      const t3Run = runsById.get(item.runId);
      if (!t3Run) {
        checks.push({
          category: 'run',
          target: `${label} (run ${item.runId})`,
          status: '不一致',
          detail: `T3 数据库中找不到 runId=${item.runId}`,
        });
      } else {
        const detail = typeof t3Run.detail === 'string' ? t3Run.detail : '';
        if (t3Run.status === 'completed') t3CompletedForItems++;
        else if (t3Run.status === 'stopped' && detail.startsWith('等常浩：')) t3WaitingOwnerForItems++;
        else if (t3Run.status === 'waiting') t3WaitingOwnerForItems++;
        else if (t3Run.status === 'stopped') t3ParkedForItems++;

        const m = matchesT3Status(status, t3Run);
        checks.push({
          category: 'run',
          target: `${label} (run ${item.runId})`,
          status: m.ok ? '一致' : '不一致',
          detail: m.reason,
        });
      }
    }
  }

  // C. 汇总计数对照（counts.merged / counts.parked / counts.waitingOwner）
  const counts = report.counts && typeof report.counts === 'object' ? report.counts : {};
  const itemMerged = report.items.filter(i => i?.status === 'merged').length;
  const itemParked = report.items.filter(i => i?.status === 'parked').length;
  const itemWaiting = report.items.filter(i => i?.status === 'waiting-owner').length;

  const reportedMerged = counts.merged;
  const mergedOk =
    typeof reportedMerged === 'number' &&
    reportedMerged === itemMerged &&
    t3Status === 'ok' &&
    reportedMerged === t3CompletedForItems &&
    reportedMerged === verifiedMergedPrCount;
  checks.push({
    category: 'count',
    target: 'counts.merged',
    status: mergedOk ? '一致' : '不一致',
    detail: mergedOk
      ? `报告 counts.merged=${reportedMerged}，与 items(${itemMerged})、T3 completed(${t3CompletedForItems})、GitHub 时段内已合并(${verifiedMergedPrCount}) 一致`
      : `报告 counts.merged=${reportedMerged ?? '缺失'}，items 中 merged=${itemMerged}，T3 completed=${t3Status === 'ok' ? t3CompletedForItems : '未读到'}，GitHub 时段内已合并=${verifiedMergedPrCount}`,
  });

  const reportedParked = counts.parked;
  const parkedOk =
    typeof reportedParked === 'number' &&
    reportedParked === itemParked &&
    t3Status === 'ok' &&
    reportedParked === t3ParkedForItems;
  checks.push({
    category: 'count',
    target: 'counts.parked',
    status: parkedOk ? '一致' : '不一致',
    detail: parkedOk
      ? `报告 counts.parked=${reportedParked}，与 items(${itemParked})、T3 stopped(${t3ParkedForItems}) 一致`
      : `报告 counts.parked=${reportedParked ?? '缺失'}，items 中 parked=${itemParked}，T3 stopped(非等常浩)=${t3Status === 'ok' ? t3ParkedForItems : '未读到'}`,
  });

  if (counts.waitingOwner !== undefined || itemWaiting > 0 || t3WaitingOwnerForItems > 0) {
    const reportedWaiting = counts.waitingOwner;
    const waitingOk =
      typeof reportedWaiting === 'number' &&
      reportedWaiting === itemWaiting &&
      t3Status === 'ok' &&
      reportedWaiting === t3WaitingOwnerForItems;
    checks.push({
      category: 'count',
      target: 'counts.waitingOwner',
      status: waitingOk ? '一致' : '不一致',
      detail: waitingOk
        ? `报告 counts.waitingOwner=${reportedWaiting}，与 items(${itemWaiting})、T3 等常浩(${t3WaitingOwnerForItems}) 一致`
        : `报告 counts.waitingOwner=${reportedWaiting ?? '缺失'}，items 中 waiting-owner=${itemWaiting}，T3 等常浩=${t3Status === 'ok' ? t3WaitingOwnerForItems : '未读到'}`,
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
  lines.push('1. 时段内真实产出');
  lines.push(
    `   - GitHub（覆盖 ${github.repos.length} 个仓库）：提交 ${github.totals.commits} 次、开 PR ${github.totals.openedPrs} 个、合并 PR ${github.totals.mergedPrs} 个`,
  );
  lines.push(`   - GitHub 有产出的小时段：${ghActiveDesc}`);
  if (github.projectsLoadError) lines.push(`   - 注意：项目清单读取异常（${github.projectsLoadError}）`);
  if (github.errors.length) lines.push(`   - 注意：GitHub 查询有 ${github.errors.length} 处失败，结果可能不完整`);
  if (github.warnings.length) lines.push(`   - 注意：${github.warnings.join('；')}`);
  if (t3.status !== 'ok') {
    lines.push(`   - T3 工作流：未读到（${t3.error}）`);
  } else {
    lines.push(
      `   - T3 工作流：共 ${t3.totalRuns} 次运行，累计活跃 ${t3.totalActiveMinutes} 分钟（活跃时段：${t3ActiveDesc}）`,
    );
    for (const run of t3.runs) {
      const endLabel = run.endedAtBeijing ?? '进行中';
      const detailText = run.detail ? `｜${run.detail}` : '';
      lines.push(
        `     · ${run.workflow} [${run.status}] ${run.startedAtBeijing} ～ ${endLabel}${detailText}`,
      );
    }
  }
  lines.push('');

  // 2. 主干检查通过率
  const mc = mainChecks.summary;
  lines.push('2. 主干自动检查通过率（main 分支近 40 次）');
  const beforeStr = `${pct(mc.before.passRate)}（${mc.before.passed}/${mc.before.decisive}）`;
  const afterStr = `${pct(mc.after.passRate)}（${mc.after.passed}/${mc.after.decisive}）`;
  const verdictStr =
    mc.degraded === null
      ? '缺对比数据'
      : mc.degraded
        ? `变差（${(mc.delta * 100).toFixed(1)} 个百分点）`
        : mc.delta > 0
          ? `变好（+${(mc.delta * 100).toFixed(1)} 个百分点）`
          : '持平';
  lines.push(`   - 时段前：${beforeStr} → 时段开始后（含时段内及之后）：${afterStr}（${verdictStr}）`);
  const noCheckRepos = mainChecks.byRepo.filter(r => r.status === '无检查').map(r => r.repo.split('/')[1] || r.repo);
  lines.push(
    `   - 有检查的仓库 ${mc.reposWithActions} 个，无检查的仓库 ${mc.reposWithoutActions} 个${noCheckRepos.length ? `（${noCheckRepos.join('、')}）` : ''}`,
  );
  if (mc.reposErrored > 0) lines.push(`   - 注意：${mc.reposErrored} 个仓库的检查记录读取失败`);
  lines.push('');

  // 3. 退回 PR
  lines.push('3. 合并后是否被退回（时段内及之后 24 小时）');
  lines.push(`   - 退回类 PR：${reverts.count} 个`);
  for (const pr of reverts.prs) {
    lines.push(`     · ${pr.repo}#${pr.number} ${pr.title}（${pr.url}）`);
  }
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

function writeJsonAtomic(outDir, dateKey, data) {
  if (!isValidDateKey(dateKey)) throw new Error(`拒绝写入非法日期文件名：${dateKey}`);
  fs.mkdirSync(outDir, { recursive: true });
  const target = path.resolve(outDir, `${dateKey}.json`);
  const resolvedDir = path.resolve(outDir);
  if (!target.startsWith(`${resolvedDir}${path.sep}`)) {
    throw new Error(`输出路径越界：${target}`);
  }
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
    retroScript = DEFAULT_RETRO_SCRIPT,
    write = true,
    nowMs = Date.now(),
    runGh = defaultRunGh,
    runRetroDay = defaultRunRetroDay,
    concurrency = DEFAULT_GH_CONCURRENCY,
  } = options;

  const dateKey = date ?? formatBeijingDate(fromMs);
  const reportPath = path.join(reportsDir, `${dateKey}.json`);

  // 先预读报告里引用的 runId，以便 T3 只读查询一并取出（即使 run 时间略微跨出时段）
  let reportRunIds = [];
  if (fs.existsSync(reportPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
      if (Array.isArray(parsed?.items)) {
        reportRunIds = parsed.items.map(i => i?.runId).filter(Boolean);
      }
    } catch {
      // 畸形 JSON 留给 compareWithReport 显式报「不一致」
    }
  }

  const { repos, error: projectsLoadError } = loadRepoList(projectsFile);
  const [ghRes, buttonClicks] = await Promise.all([
    collectGithubData({ repos, fromMs, toMs, runGh, concurrency }),
    collectButtonClicks({ fromMs, toMs, retroScript, runRetroDay }),
  ]);
  if (projectsLoadError) {
    ghRes.github.projectsLoadError = projectsLoadError;
    if (ghRes.github.status === 'ok') ghRes.github.status = 'partial';
  }

  const { t3, runsById } = readT3WorkflowRuns({
    dbPath: t3Db,
    fromMs,
    toMs,
    nowMs,
    lookupRunIds: reportRunIds,
  });

  const reportComparison = await compareWithReport({
    reportPath,
    fromMs,
    toMs,
    mergedPrList: ghRes.github.mergedPrList,
    runsById,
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
    outputPath = writeJsonAtomic(outDir, dateKey, result);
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
  --out-dir <路径>       核对结果输出目录（默认 ~/Library/Application Support/personal-ai-os/verify）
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
