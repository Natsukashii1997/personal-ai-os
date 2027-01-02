// Personal AI OS 本地工作台服务端（仅监听 127.0.0.1:4317，零外部依赖）。
// 读运行记录直接只读打开 T3 的数据库（t3-db.mjs），T3 Code 关着也能看；启动、答复、队列、开关这些写入一律经 t3 命令行。
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGithub } from './github.mjs';
import { createHandoff } from './handoff.mjs';
import { createThinking } from './thinking.mjs';
import { createGoals } from './goals.mjs';
import { recovery } from './recovery.mjs';
import { recoveryHtml } from './recovery-report.mjs';
import { diagnosis } from './diagnosis.mjs';
import { diagnosisHtml } from './diagnosis-report.mjs';
import { candidateHtml } from './candidate-report.mjs';
import { comparisonHtml } from './comparison-report.mjs';
import { methodHtml } from './method-report.mjs';
import { createMethods } from './methods.mjs';
import { createComparisons } from './comparisons.mjs';
import { createCandidates } from './candidates.mjs';
import { createResults } from './results.mjs';
import { createRoles } from './roles.mjs';
import { scoresOf } from './scores.mjs';
import { createStandards } from './standards.mjs';
import { originalTask } from './public/standard-plan.js';
import { createMarks } from './marks.mjs';
import { createBooked } from './booked.mjs';
import { titleSay } from './say.mjs';
import { namedFiles } from './named-files.mjs';
import { createFeishu, createWatch } from './notify.mjs';
import { createPrPatrol } from './pr-patrol.mjs';
import { IMPLEMENTERS as IMPLEMENTER_LIST, NEED_REASON, recommendedChoice } from './public/workflows.js';
import {
  defaultAutoloopUntil,
  defaultHostFrom,
  formatBeijingDateTime,
  formatBeijingIso,
  generateTaskId,
  normalizeBeijingUntil,
} from './public/time.js';
import { readT3 } from './t3-db.mjs';
import { fileLinks, nextSay, noParen, plain, repoPath } from './say.mjs';
import { STOP_MARK, activityLine, brief, buildWork, isRunning, nowOf, outcomeOf, reportText, shortId, stoppedByOwner, summarizeWork } from './works.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

export const DEFAULT_PORT = 4317;
export const DEFAULT_HOST = '127.0.0.1';
const MAX_BODY_BYTES = 64 * 1024;
const T3_TIMEOUT_MS = 15_000;
const T3_MAX_BUFFER = 8 * 1024 * 1024;

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const IDEAS_TTL_MS = 10 * 60_000;
// 报告里没回的事，过了这么多天不再占右上角「待处理」；报告里照样能回
const WAIT_DAYS = 7;
const DAY_MS = 86_400_000;

const IMPLEMENTERS = new Set(IMPLEMENTER_LIST);
// 派单可选的三条工作流（docs/接口约定.md 第 5 节）：一次做完 = paios-dev，分步推进 = paios-task，只交报告 = paios-report
export const WORKFLOW_BY_KIND = { dev: 'paios-dev', task: 'paios-task', report: 'paios-report' };
const PRECHECK_WORKFLOW = 'paios-precheck-assigned';
const MAX_ANSWER_LENGTH = 2_000;
const TERMINAL_RUN_STATUSES = new Set(['completed', 'stopped', 'cancelled', 'failed', 'skipped']);
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
// 所有响应都禁止被其他页面嵌入：嵌入后的页面与工作台同源，能绕过来源校验发出写入请求
const SECURITY_HEADERS = {
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function defaultRunT3(args, { timeout = T3_TIMEOUT_MS, t3Bin = process.env.WORKBENCH_T3_BIN || 't3', baseDir = process.env.WORKBENCH_T3_BASE_DIR || '' } = {}) {
  const fullArgs = baseDir ? [...args, '--base-dir', baseDir] : args;
  return new Promise((resolve, reject) => {
    execFile(t3Bin, fullArgs, { timeout, maxBuffer: T3_MAX_BUFFER, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (err) {
        const isTimeout = err.killed || err.code === 'ETIMEDOUT';
        const detail = (stderr || stdout || err.message || '').trim().slice(0, 600);
        const error = new Error(isTimeout ? `调用 t3 超时（${timeout}ms）` : `t3 命令执行失败：${detail || err.message}`);
        error.code = isTimeout ? 'T3_TIMEOUT' : 'T3_EXEC_FAILED';
        error.exitCode = typeof err.code === 'number' ? err.code : 1;
        error.stderr = stderr || '';
        error.stdout = stdout || '';
        return reject(error);
      }
      resolve({ stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

// 本机 T3 的 `workflow start --json` 回包是 { run: {...}, steps: [...] }（T3 打包代码 binCli 的 RunResult；`workflow show --json` 同一形状，已实际读过），运行在 .run 里
function unwrapStartedRun(parsed) {
  const run = parsed && typeof parsed === 'object' ? parsed.run : null;
  return run && typeof run === 'object' && !Array.isArray(run) ? run : null;
}

function parseJsonOutput(raw, label) {
  const text = String(raw ?? '').trim();
  if (!text) {
    throw new HttpError(502, 'T3_BAD_JSON', `${label} 返回为空`);
  }
  try {
    return JSON.parse(text);
  } catch {
    const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const candidate = lines.slice(i).join('\n');
      if (candidate.startsWith('{') || candidate.startsWith('[')) {
        try {
          return JSON.parse(candidate);
        } catch {
          // continue
        }
      }
    }
    throw new HttpError(502, 'T3_BAD_JSON', `${label} 返回的结果不是合法 JSON`);
  }
}

function parseJsonArrayOutput(raw, label) {
  const parsed = parseJsonOutput(raw, label);
  if (!Array.isArray(parsed)) {
    throw new HttpError(502, 'T3_BAD_JSON', `${label} 返回的结果不是数组`);
  }
  return parsed;
}

function expandHome(p, homeDir) {
  if (typeof p !== 'string') return '';
  if (p === '~') return homeDir;
  if (p.startsWith('~/')) return path.join(homeDir, p.slice(2));
  return p;
}

function isSafeAbsolutePath(p) {
  if (typeof p !== 'string' || !p.startsWith('/') || p.includes('\0')) return false;
  const parts = p.split('/');
  return !parts.includes('..');
}

export function isRunActive(run) {
  if (!run || typeof run !== 'object') return false;
  if (run.endedAt) return false;
  const status = String(run.status || '').toLowerCase();
  return !TERMINAL_RUN_STATUSES.has(status);
}

// 工作台白天直接传编号；夜班认领后把日期和 q- 放在它前面。标题可能截断，不能用来确认内容相同。
function runTaskId(run) {
  const key = run.idempotencyKey ?? run.key;
  return run.input?.id ?? key?.match(/^(?:dev|task)\/([^/]+)\/$/)?.[1] ?? (!key ? run.title?.split(' ')[0] : null);
}
const queueIdOf = id => id?.match(/^night-\d{4}-\d{2}-\d{2}-q-(.+)$/)?.[1];
const idConflict = () => new HttpError(409, 'ID_CONFLICT', '这条编号已经用于另一件任务或另一种模式，请到侧栏查看原任务');
const taskActive = () => new HttpError(409, 'TASK_ACTIVE', '同一项目的这件任务已经在排队或推进，请到侧栏查看原任务');
const sameTask = (a, b) => {
  const x = originalTask(a), y = originalTask(b);
  return a?.project === b.project && (a.task === b.task || x === y || x?.startsWith(y + '\n\n常浩睡前答复：'));
};
const identity = p => crypto.createHash('sha256').update(JSON.stringify([
  p.id, p.project, p.task, p.implementer, p.autoloop, p.merge, p.handoff ?? false,
  p.resume?.id, p.resume?.url, p.resume?.touched, p.roles,
])).digest('hex');

// 夜班运行的标题是「夜班 <日期>（到 YYYY-MM-DD HH:MM）」（workflows/paios.ts），结束时间以开班时写进标题的为准
export function parseNightUntilFromTitle(title) {
  const m = typeof title === 'string' ? title.match(/到 (\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2})/) : null;
  return m ? `${m[1]}T${m[2]}:${m[3]}:00+08:00` : null;
}

// 本机 T3 的 `workflow questions --json` 每条是 { runId, name, request: { title, choices: [字符串], kind?, data?, links? }, kind?, askedAt, thread }
// 标题、选项、推荐都在 request 里（从 T3 打包代码 WorkflowEngine 的 questions 与 workflowAgent 的 ask 确认）
export function normalizeQuestion(q) {
  const runId = String(q?.runId ?? '');
  const wait = String(q?.name ?? '');
  const req = q?.request && typeof q.request === 'object' && !Array.isArray(q.request) ? q.request : {};
  const title = String(req.title || '等待确认的问题');
  const rawChoices = Array.isArray(req.choices) ? req.choices : [];
  const choices = rawChoices.map(c => {
    if (typeof c === 'string') return { label: c, value: c };
    if (c && typeof c === 'object') {
      return { label: String(c.label ?? c.value ?? ''), value: String(c.value ?? c.label ?? '') };
    }
    return null;
  }).filter(c => c && c.value);
  const kind = req.kind ?? q?.kind;
  return {
    runId,
    wait,
    workflow: '',
    kind: kind ? String(kind) : null,
    title,
    choices,
    askedAt: q?.askedAt ?? null,
    data: req.data ?? null,
  };
}

// 今晚队列的顺序：order 小的先做，没有 order 的排最后，再按加入时间、编号（与 workflows/paios.ts 的 sortQueue 一致）
export function sortQueueItems(items) {
  const num = x => (typeof x.order === 'number' && Number.isFinite(x.order) ? x.order : Infinity);
  return [...items].sort((a, b) => (num(a) === num(b) ? 0 : num(a) < num(b) ? -1 : 1)
    || String(a.addedAt || '').localeCompare(String(b.addedAt || ''))
    || String(a.id).localeCompare(String(b.id)));
}

// 睡前预检的答复写进队列项 answers 的样子：一问一答，夜班把它附在任务说明末尾
export function composePrecheckAnswers(rows) {
  return rows.map(r => `问：${r.q}\n答：${r.answer}`).join('\n\n');
}

// 预检结果的「版本」：这件任务预检键里问题列表的哈希
// 页面展示哪一版，开班就只认这一版；预检期间结果被改写了就不一致，要求重新预检。
// 「已答」也按版本记（paios/precheck-answered/<队列编号>/<版本>）：题目换了，版本就换了，旧的已答标记自然不再算数
export function precheckVersion(rawValue) {
  const qs = rawValue && typeof rawValue === 'object' && !Array.isArray(rawValue) ? rawValue.questions : undefined;
  if (qs === undefined) return null;
  return crypto.createHash('sha1').update(JSON.stringify(qs)).digest('hex').slice(0, 16);
}

// 历次答复和这次的答复合并：同一个问题以这次为准，别的旧答复保留。
// 历次答复以结构化的 answerRows（队列项里工作台自己的字段）为准，答复里带空行、带「问：」都不会被拆坏；
// 只有升级前没有 answerRows 的旧项，才从 answers 文本里尽力拆回（夜班读的仍是 answers 字符串）
export function mergePrecheckAnswers(existingRows, existingText, rows) {
  const merged = new Map();
  if (Array.isArray(existingRows)) {
    for (const r of existingRows) {
      if (r && typeof r.q === 'string' && typeof r.answer === 'string') merged.set(r.q, r.answer);
    }
  } else {
    for (const block of String(existingText || '').split(/\n\n(?=问：)/)) {
      const m = block.match(/^问：([\s\S]*?)\n答：([\s\S]*)$/);
      if (m) merged.set(m[1], m[2]);
    }
  }
  for (const r of rows) merged.set(r.q, r.answer);
  return [...merged].map(([q, answer]) => ({ q, answer }));
}

export function checkRequestOrigin(req, bodyType = 'application/json') {
  const host = req.headers.host;
  if (typeof host !== 'string' || !/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host)) {
    throw new HttpError(403, 'HOST_REJECTED', '只允许通过本机地址访问工作台');
  }
  if (!WRITE_METHODS.has(req.method)) return;

  const origin = req.headers.origin;
  if (origin !== undefined) {
    if (origin === 'null' || origin.toLowerCase() !== `http://${host.toLowerCase()}`) {
      throw new HttpError(403, 'ORIGIN_REJECTED', '拒绝跨来源的写入请求');
    }
  }
  const fetchSite = req.headers['sec-fetch-site'];
  if (typeof fetchSite === 'string' && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    throw new HttpError(403, 'ORIGIN_REJECTED', '拒绝跨站点写入请求');
  }
  if (req.method !== 'DELETE') {
    const contentType = String(req.headers['content-type'] || '');
    if (!contentType.toLowerCase().startsWith(bodyType)) {
      throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', `写入请求必须使用 ${bodyType}`);
    }
  }
}

async function readBody(req, max, label) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > max) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', `请求内容超出 ${label} 限制`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req) {
  const text = (await readBody(req, MAX_BODY_BYTES, '64KB')).toString('utf8').trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new HttpError(400, 'INVALID_BODY', '请求正文必须是 JSON 对象');
    }
    return parsed;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, 'INVALID_JSON', '请求正文不是合法 JSON');
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

async function serveStatic(req, res, pathname, publicDir) {
  const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  if (relPath.includes('\0') || relPath.includes('..')) {
    throw new HttpError(400, 'INVALID_PATH', '非法路径');
  }
  const resolved = path.resolve(publicDir, relPath);
  const rootPrefix = publicDir.endsWith(path.sep) ? publicDir : `${publicDir}${path.sep}`;
  if (resolved !== publicDir && !resolved.startsWith(rootPrefix)) {
    throw new HttpError(403, 'FORBIDDEN_PATH', '禁止访问该路径');
  }
  let stat;
  try {
    stat = await fs.stat(resolved);
  } catch {
    throw new HttpError(404, 'NOT_FOUND', '页面或静态资源不存在');
  }
  if (!stat.isFile()) {
    throw new HttpError(404, 'NOT_FOUND', '页面或静态资源不存在');
  }
  const ext = path.extname(resolved).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const buf = await fs.readFile(resolved);
  const headers = {
    ...SECURITY_HEADERS,
    'Content-Type': contentType,
    'Content-Length': buf.length,
    'Cache-Control': ext === '.html' ? 'no-store' : 'no-cache',
  };
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : buf);
}

// 驿窗定时写的额度读数 → 还剩百分之几，取最紧的那个窗口。已过重置时间的窗口、超过一天没更新的不作数。
// Antigravity 按模型分窗口，这里只派 Gemini 的活，看 Gemini 的。文件里有账号邮箱，只取百分比，别的不往外带
export function quotaLeft(readings, agent, at) {
  const p = Array.isArray(readings?.providers) ? readings.providers.find(x => x?.provider === agent) : null;
  if (!p || p.notice || !(at - Date.parse(p.checkedAt) <= DAY_MS)) return null;
  const used = (Array.isArray(p.quotas) ? p.quotas : [])
    .filter(q => q?.windowDurationSeconds && typeof q.usedPercent === 'number' && !(q.resetAt && Date.parse(q.resetAt) <= at))
    .filter(q => (agent === 'antigravity' ? JSON.stringify(q.modelFamilies ?? '').toLowerCase().includes('gemini') : q.allModels === true))
    .map(q => q.usedPercent);
  return used.length ? Math.max(0, Math.min(100, Math.round(100 - Math.max(...used)))) : null;
}

export function createWorkbenchApi(options = {}) {
  const homeDir = options.homeDir ?? os.homedir();
  const runT3 = options.runT3 ?? ((args) => defaultRunT3(args, { t3Bin: options.t3Bin, baseDir: options.t3BaseDir }));
  const projectsPath = options.projectsPath ?? path.join(homeDir, 'Documents/ChatGPT/个人/work/digital-twin/projects.json');
  const personalAiOsPath = options.personalAiOsPath ?? path.join(homeDir, 'Documents/ChatGPT/个人/work/personal-ai-os');
  const dataDir = options.dataDir ?? path.join(homeDir, 'Library/Application Support/personal-ai-os');
  const now = options.now ?? (() => new Date());
  const readingsPath = options.readingsPath ?? path.join(homeDir, 'Library/Application Support/app.postpane.mac/last-account-readings.json');
  const t3DbPath = options.t3DbPath ?? path.join(homeDir, '.t3/userdata/statev2.sqlite');
  const readDb = options.readDb ?? (fn => readT3(t3DbPath, fn));
  const github = options.github ?? createGithub();
  const pullWaitMs = options.pullWaitMs ?? 2500;
  const stopTries = options.stopTries ?? 10;
  const openFile = options.openFile ?? (file => new Promise((ok, no) => { execFile('/usr/bin/open', [file], { timeout: 10_000 }, err => (err ? no(err) : ok())); }));
  const sendFeishu = options.sendFeishu ?? createFeishu({ dir: path.join(homeDir, 'Library/Application Support/DigitalTwin') });
  const standards = createStandards({ dir: path.join(dataDir, 'workbench/standards'), now, HttpError, readDb, validateTaskInput, github });
  const thinking = createThinking({ dir: path.join(dataDir, 'workbench/thinking'), homeDir, now, HttpError });
  const marks = createMarks(path.join(dataDir, 'workbench/marks.json'));
  const booked = createBooked({ file: path.join(dataDir, 'workbench/booked.json'), now, HttpError, lock: withQueueLock,
    prepare: body => standards.prepare(body), validate: validateTaskInput,
    // 约的时候就核对有没有同一件在排队、在推进；真要开工时派单还会再核对一次
    clash: async (input, items) => {
      const { queue, runs } = readDb(db => ({ queue: db.store('paios/queue/'), runs: dispatchRuns(db) }));
      if ([...extractQueueItems(queue), ...items].some(x => sameTask(x, input))) throw taskActive();
      findDispatch(runs, input.id, input);
    },
    started: id => readDb(dispatchRuns).some(r => runTaskId(r) === id),
    start: async (input, until) => {
      const result = await dispatchLocked(input, {}, until);
      await goals.remember(result.payload, result.workflow, result.run.runId, null);
      return result;
    } });
  const goals = createGoals({ dir: path.join(dataDir, 'workbench/goals'), now, HttpError, readDb, thinking, marks, withQueueLock });
  const candidates = createCandidates({ dir: path.join(dataDir, 'workbench/candidates'), now, HttpError, goals });
  const comparisons = createComparisons({ dir: path.join(dataDir,'workbench/comparisons'),
    receipts: path.join(dataDir,'evidence/comparison-checks'), now, HttpError, candidates,
    catalog: () => withQueueLock(standards.forComparisons) });
  const methods = createMethods({ dir: path.join(dataDir,'workbench/methods'), now, HttpError, comparisons });
  const results = createResults({ dir: path.join(dataDir, 'workbench/results'), now, HttpError, readDb, thinking, candidates, comparisons, methods });
  const randomHex = options.randomHex ?? ((bytes = 3) => crypto.randomBytes(bytes).toString('hex'));

  // 串行协调今晚队列的写入（入队、调顺序、开班写答复），避免并发改 order 互相覆盖
  let queueChain = Promise.resolve();
  function withQueueLock(fn) {
    const run = queueChain.then(fn, fn);
    queueChain = run.then(() => {}, () => {});
    return run;
  }

  // 串行协调夜班开关的写入，防止先发出的开启请求在关掉托管之后覆盖开关
  let controlChain = Promise.resolve();
  // 一个请求可能跨几把锁、几次等待（先入队再开班）。进门时就记下代次，真要打开之前再对一次：中途点过「关掉托管」的，不再把托管打开
  let hostGeneration = 0;
  let closing = 0;
  function notSince(then, current, message) {
    if (current() > then) throw new HttpError(409, 'CONTROL_SUPERSEDED', message);
  }

  function withControlLock(fn) {
    const run = controlChain.then(fn, fn);
    controlChain = run.then(() => {}, () => {});
    return run;
  }

  async function loadProjects() {
    const list = [];
    let warning = null;
    try {
      const raw = await fs.readFile(projectsPath, 'utf8');
      const parsed = JSON.parse(raw);
      const items = Array.isArray(parsed?.projects) ? parsed.projects : [];
      for (const p of items) {
        if (!p || typeof p !== 'object' || !p.path) continue;
        const expanded = path.resolve(expandHome(String(p.path), homeDir));
        list.push({
          id: String(p.id || p.name || expanded),
          name: String(p.name || p.id || expanded),
          path: expanded,
          category: String(p.category || '活跃'),
          github: p.github ? String(p.github) : null,
          writeAllowed: p.write_allowed !== false,
          aliases: (Array.isArray(p.aliases) ? p.aliases : []).map(String),
          noGithub: p.github === null, // 名册写明没有仓库的；没写这一项的不算
        });
      }
    } catch (err) {
      warning = `读取项目名册失败（已保底保留 personal-ai-os）：${err.message}`;
    }

    const resolvedSelfPath = path.resolve(expandHome(personalAiOsPath, homeDir));
    const hasSelf = list.some(p => p.id === 'personal-ai-os' || p.path === resolvedSelfPath);
    if (!hasSelf) {
      list.unshift({
        id: 'personal-ai-os',
        name: 'Personal AI OS 个人 AI 底座',
        path: resolvedSelfPath,
        category: '活跃',
        github: 'Natsukashii1997/personal-ai-os',
        writeAllowed: true,
      });
    }

    list.sort((a, b) => {
      if (a.id === 'personal-ai-os') return -1;
      if (b.id === 'personal-ai-os') return 1;
      const aActive = a.category === '活跃' ? 0 : 1;
      const bActive = b.category === '活跃' ? 0 : 1;
      if (aActive !== bActive) return aActive - bActive;
      return a.name.localeCompare(b.name, 'zh-CN');
    });

    return { projects: list, warning };
  }

  async function listStore(prefix) {
    const args = ['workflow', 'store', 'list'];
    if (prefix) args.push(prefix);
    args.push('--json');
    const { stdout } = await runT3(args);
    return parseJsonArrayOutput(stdout, 't3 workflow store list');
  }

  async function setStore(key, value) {
    await runT3(['workflow', 'store', 'set', key, JSON.stringify(value)]);
  }

  async function deleteStore(key) {
    await runT3(['workflow', 'store', 'delete', key]);
  }

  async function fetchAllRuns() {
    const { stdout } = await runT3(['workflow', 'list', '--json']);
    return parseJsonArrayOutput(stdout, 't3 workflow list');
  }

  async function fetchQuestions() {
    const { stdout } = await runT3(['workflow', 'questions', '--json']);
    const parsed = parseJsonArrayOutput(stdout, 't3 workflow questions');
    return parsed.map(normalizeQuestion);
  }

  async function fetchRunSteps(runId) {
    const { stdout } = await runT3(['workflow', 'show', runId, '--json']);
    const parsed = parseJsonOutput(stdout, 't3 workflow show');
    return Array.isArray(parsed?.steps) ? parsed.steps : [];
  }

  // 正在进行的夜班：结束时间按开班时定的为准（paios-night 运行中不再读开关里的 until）
  // 和 workflows/paios.ts 的 nightDate 同一算法：北京时间减 12 小时取日期（中午 12 点前算前一班）
  function nightDateOf(d) {
    return new Date(d.getTime() + 8 * 3600_000 - 12 * 3600_000).toISOString().slice(0, 10);
  }

  // 夜班运行属于哪一班：开始时标题是「paios-night night/<日期>/」，跑起来后改成「夜班 <日期>（到 …）」
  function nightDateOfRun(run) {
    const t = String(run?.title || '');
    return t.match(/^夜班 (\S+?)（/)?.[1] ?? t.match(/night\/([^/\s]+)\//)?.[1] ?? null;
  }

  // 指派开班后定时检查（paios-night-tick，5 分钟一次）能不能真的开出夜班：每个班期只开一次，班期按检查那一刻算，
  // 结束时间一到就不再开。从开关生效（startMs）起，候选班期是当前班期和结束前途经的每个北京中午 12 点起的新班期；
  // 某个班期没开过夜班、且它在结束前留得出一个完整检查间隔，就一定有一次检查落进去开班。一个都没有就不能显示「已开班」。
  // 夜班的运行键 night/<日期>/ 在运行列表里看不到，按标题里的日期认（定时检查起的夜班标题和键用同一个日期）
  function assignedWindowProblem(untilMs, startMs, nightRuns) {
    if (untilMs - startMs < MIN_ASSIGNED_WINDOW_MS) {
      return new HttpError(400, 'UNTIL_TOO_SOON', '结束时间离现在太近，夜班来不及开始：请选 6 分钟以后的时间');
    }
    const ran = new Set(nightRuns.map(nightDateOfRun).filter(Boolean));
    const DAY = 86400_000;
    const NOON_UTC = 4 * 3600_000; // 北京中午 12 点 = UTC 04:00
    const cands = [{ date: nightDateOf(new Date(startMs)), from: startMs }];
    for (let b = Math.floor((startMs - NOON_UTC) / DAY) * DAY + NOON_UTC + DAY; b < untilMs; b += DAY) {
      cands.push({ date: nightDateOf(new Date(b)), from: b });
    }
    if (cands.some(c => !ran.has(c.date) && untilMs - c.from >= MIN_ASSIGNED_WINDOW_MS)) return null;
    const done = cands.filter(c => ran.has(c.date)).map(c => c.date);
    const short = cands.filter(c => !ran.has(c.date)).map(c => c.date);
    return new HttpError(409, 'NIGHT_DONE', `${done.join('、')} 这一班已经开过夜班了，同一班期只开一次`
      + (short.length ? `；${short.join('、')} 这一班到结束时间不足 6 分钟，夜班来不及开始，请把结束时间往后选` : '：中午 12 点后再开就算下一班'));
  }

  function getActiveNight(allRuns) {
    const run = allRuns.find(r => r && r.workflow === 'paios-night' && isRunActive(r));
    if (!run) return null;
    return { runId: run.runId, title: run.title || run.runId, until: parseNightUntilFromTitle(run.title) };
  }

  function queueEntries(entries) {
    return entries.filter(e => e && typeof e.key === 'string' && e.key.startsWith('paios/queue/'));
  }

  function extractQueueItems(entries) {
    return sortQueueItems(queueEntries(entries).map(e => {
      const val = e.value && typeof e.value === 'object' ? e.value : {};
      const keyId = e.key.slice('paios/queue/'.length);
      return {
        key: e.key,
        id: String(val.id || keyId),
        project: String(val.project || ''),
        task: String(val.task || ''),
        implementer: IMPLEMENTERS.has(val.implementer) ? val.implementer : 'claude',
        workflow: val.workflow === 'task' ? 'task' : 'dev',
        order: typeof val.order === 'number' && Number.isFinite(val.order) ? val.order : null,
        answers: typeof val.answers === 'string' ? val.answers : '',
        addedAt: val.addedAt ?? null,
      };
    }));
  }

  // paios/precheck/<队列编号> = { questions: [{ q, recommendation }] }（格式见 workflows/paios.ts 的 PrecheckRow），只由预检工作流写。
  // 「已答」单独存在 paios/precheck-answered/<队列编号>/<版本> = { answeredAt }：只认当前这一版题目名下的那一条。
  // 以前写在预检键里的 answeredAt（旧数据）照样认
  function extractPrecheck(entries) {
    const out = {};
    const answered = new Map(entries.filter(e => e && typeof e.key === 'string' && e.key.startsWith('paios/precheck-answered/')).map(e => [e.key, e.value]));
    for (const e of entries) {
      if (!e || typeof e.key !== 'string' || !e.key.startsWith('paios/precheck/')) continue;
      const val = e.value && typeof e.value === 'object' && !Array.isArray(e.value) ? e.value : {};
      const questions = (Array.isArray(val.questions) ? val.questions : [])
        .filter(x => x && typeof x.q === 'string' && x.q.trim())
        .map(x => ({ q: x.q, recommendation: typeof x.recommendation === 'string' ? x.recommendation : '' }));
      const id = e.key.slice('paios/precheck/'.length);
      const mark = answered.get(`paios/precheck-answered/${id}/${precheckVersion(e.value)}`);
      out[id] = {
        questions,
        answeredAt: typeof mark?.answeredAt === 'string' ? mark.answeredAt : typeof val.answeredAt === 'string' ? val.answeredAt : null,
      };
    }
    return out;
  }

  function extractRawAutoloop(entries) {
    const hit = entries.find(e => e && e.key === 'paios/autoloop');
    return hit?.value && typeof hit.value === 'object' && !Array.isArray(hit.value) ? hit.value : null;
  }

  function extractAutoloop(entries) {
    const val = extractRawAutoloop(entries);
    if (!val) {
      return { on: false, active: false, until: null, by: null };
    }
    // on 是存的原值（关开关按它回读）；active 是开关是否还生效：开着且没过结束时间
    // （定时检查过了结束时间就不再开班）。上一班留下的 on:true 过期后 active 为假，页面按没开显示、不拦第二天放任务
    const until = typeof val.until === 'string' ? val.until : null;
    return {
      ...val,
      on: Boolean(val.on),
      active: Boolean(val.on) && until !== null && !isPastUntil(until),
      until,
      by: typeof val.by === 'string' ? val.by : null,
    };
  }

  async function validateTaskInput(body) {
    const task = typeof body?.task === 'string' ? body.task.trim() : '';
    if (!task) throw new HttpError(400, 'EMPTY_TASK', '请填写任务说明');
    if (task.length > 20_000) throw new HttpError(400, 'TASK_TOO_LONG', '任务说明不能超过 20000 字');

    const rawProject = typeof body?.project === 'string' ? body.project.trim() : '';
    if (!isSafeAbsolutePath(rawProject)) {
      throw new HttpError(400, 'INVALID_PROJECT', '请选择有效的项目路径');
    }

    const { projects } = await loadProjects();
    const resolvedTarget = path.resolve(rawProject);
    const matched = projects.find(p => path.resolve(p.path) === resolvedTarget);
    if (!matched) {
      throw new HttpError(400, 'PROJECT_NOT_ALLOWED', '只能向项目名册中登记的项目派单或加入今晚队列');
    }
    if (!matched.writeAllowed) {
      throw new HttpError(403, 'PROJECT_WRITE_FORBIDDEN', `项目「${matched.name}」在名册中禁止写入，不能派单或加入今晚队列`);
    }

    // 工作流开工第一步就要仓库地址，没有的当场停：派之前就说（#194）。只交报告不开 PR，不用仓库地址（#196）
    if (matched.noGithub && body?.workflow !== 'report') throw new HttpError(409, 'NO_GITHUB', `「${matched.name}」没接 GitHub，开不了 PR，这里派不了`);

    const implementer = body?.implementer === undefined || body?.implementer === ''
      ? 'claude'
      : String(body.implementer);
    if (!IMPLEMENTERS.has(implementer)) {
      throw new HttpError(400, 'INVALID_IMPLEMENTER', '执行方只能选 Claude、Codex 或 Antigravity');
    }

    const workflow = body?.workflow === undefined || body?.workflow === '' ? 'dev' : String(body.workflow);
    if (!Object.hasOwn(WORKFLOW_BY_KIND, workflow)) {
      throw new HttpError(400, 'INVALID_WORKFLOW', '这条工作流还没建好，现在能开始的是「一次做完」「分步推进」和「只交报告」');
    }

    let id = null;
    let clientSuppliedId = false;
    if (body?.id !== undefined && body?.id !== null && body?.id !== '') {
      const candidate = String(body.id).trim();
      if (!/^[A-Za-z0-9-]{4,64}$/.test(candidate)) {
        throw new HttpError(400, 'INVALID_TASK_ID', '任务编号只能包含字母、数字和连字符（4–64 位）');
      }
      id = candidate;
      clientSuppliedId = true;
    } else {
      id = generateTaskId(now(), randomHex(3));
    }

    // 这一件临时换的人：picks 是他选的，roles 是合上设置以后真正用的整份分工
    const own = await roles.forOne(body?.picks);
    return { task, project: matched.path, implementer, workflow, id, clientSuppliedId, ...(own && { picks: own.picks, roles: own.roles }) };
  }

  // 项目没在 T3 里登记过，派了必停（#200）：没登记就登记上，登记不成当场说，不派。读不到登记表时不拦，照常交给 T3
  async function ensureInT3(project) {
    let known;
    try { known = readDb(db => db.projects()); } catch { return; }
    if (known.some(x => path.resolve(x) === path.resolve(project))) return;
    const name = (await loadProjects()).projects.find(p => path.resolve(p.path) === path.resolve(project))?.name ?? path.basename(project);
    try { await runT3(['project', 'add', project, '--title', name]); } catch (err) {
      throw new HttpError(502, 'T3_PROJECT_MISSING', `T3 里没有「${name}」这个项目，登记也没成，没有派：${err.message}`);
    }
  }

  // 启动一个运行，拿不到运行编号返回 null
  async function startRun(workflow, input, key) {
    const { stdout } = await runT3(['workflow', 'start', workflow, '--input', JSON.stringify(input), '--key', key, '--json']);
    try {
      const run = unwrapStartedRun(parseJsonOutput(stdout, 't3 workflow start'));
      return run?.runId ? run : null;
    } catch { return null; }
  }

  // 只在派单时查，定时刷新不做这次读取。命令行可能只列编号，没带输入。短暂保留本服务
  // 收到的启动回执摘要，数据库中已有的实际输入优先；二者都没有时，不按标题认领。
  const receipts = new Map();
  const dispatchRuns = db => db.dispatchRuns ? db.dispatchRuns() : db.works().flatMap(t => [t.run, ...(t.children ?? []).map(c => c.run)]);
  function findDispatch(runs, id, payload, workflowName) {
    let previous = null;
    for (const r of runs) {
      if (!Object.values(WORKFLOW_BY_KIND).includes(r.workflow)) continue;
      const rid = runTaskId(r);
      if (queueIdOf(rid) === id) throw idConflict();
      if (rid !== id) {
        if (isRunActive(r) && sameTask(r.input, payload)) throw taskActive();
        continue;
      }
      const digest = r.input ? identity(r.input) : receipts.get(r.runId);
      if (r.parentRunId || !workflowName || r.workflow !== workflowName || !r.runId || !digest || digest !== identity(payload)) throw idConflict();
      if (previous && previous.runId !== r.runId) throw idConflict();
      previous = r;
    }
    return previous;
  }

  // 现在做和入队共用同一把锁。先查排队，再查已开工，避免夜班取走任务时漏掉两边。
  // extra 是服务端自己加的（接着哪个 PR 做、要不要合并），不从请求里读。
  async function dispatchNow(body, extra = {}, trial = false, origin = null) {
    return withQueueLock(async () => {
      const input = await standards.prepare(body, trial);
      const result = await dispatchLocked(input, extra);
      await goals.remember(result.payload, result.workflow, result.run.runId, origin);
      return result;
    });
  }
  // until 有值就是本人直接托管这一件：要选的事按推荐定，到这个时间回到在场
  async function dispatchLocked({ task, project, implementer, workflow, id, reserve, handoff, roles: own }, extra, until = null) {
    const workflowName = WORKFLOW_BY_KIND[workflow];
    const key = `${workflow}/${id}/`;
    const payload = workflow === 'dev'
      ? { project, task, id, implementer, merge: true, autoloop: false, ...extra }
      // 换过人的报告，打回和接着做沿用那几个人；接 PR、要不要合并和它无关
      : { project, task, id, implementer, autoloop: false, ...(extra.rolesLocked && extra.roles && { rolesLocked: true, roles: extra.roles }) };
    // 只交报告的流程不提问、不交接，也没有版本要求
    if (handoff && workflow !== 'report') payload.handoff = true;
    if (own) Object.assign(payload, { rolesLocked: true, roles: own });
    if (until) Object.assign(payload, { autoloop: true, ...(workflow !== 'report' && { handoffUntil: until }) });
    const listed = await fetchAllRuns();
    const { queue, runs } = readDb(db => ({ queue: db.store('paios/queue/'), runs: dispatchRuns(db) }));
    for (const item of extractQueueItems(queue)) {
      if (item.id === id || item.key === `paios/queue/${id}`) throw idConflict();
      if (sameTask(item, payload)) throw taskActive();
    }
    if ((await booked.read()).some(x => (x.id === id ? !until : sameTask(x, payload)))) throw taskActive();
    const known = new Map(listed.map(r => [r.runId, r]));
    for (const r of runs) known.set(r.runId, r);
    const dup = findDispatch(known.values(), id, payload, workflowName);
    if (dup) return { id, key, payload, run: dup, deduplicated: true, workflow };
    await ensureInT3(project);
    await reserve?.();
    const run = await startRun(workflowName, payload, key);
    if (!run) {
      throw new HttpError(502, 'DISPATCH_NO_RUN', `启动后没有拿到运行编号，不能确认任务已启动（编号 ${id}）：请到 T3 看一眼，没有的话再点一次开始`);
    }
    receipts.set(run.runId, identity(payload));
    if (receipts.size > 128) receipts.delete(receipts.keys().next().value);
    return { id, key, payload, run, deduplicated: false, workflow };
  }

  async function enqueueTask(body) {
    return withQueueLock(async () => {
      const { task, project, implementer, workflow, id, handoff, picks } = await standards.prepare(body);
      if (workflow === 'report') throw new HttpError(409, 'REPORT_NOT_QUEUED', '夜班不取只交报告的活，请在模版页约个时间托管');
      if (picks) throw new HttpError(409, 'PICKS_NOT_QUEUED', '排进夜班队列的带不了换的人，请在模版页约个时间托管');
      const key = `paios/queue/${id}`;
      // 写入前回读，重试同一编号时避免重复写入
      const entries = await listStore('paios/queue/');
      const hit = entries.find(e => e && e.key === key);
      if (hit && (!hit.value || hit.value.id !== id)) throw idConflict();
      if (hit) {
        const ex = hit.value;
        const same = ex.project === project && ex.task === task
          && (ex.implementer || 'claude') === implementer
          && (ex.workflow || 'dev') === workflow
          && (ex.handoff ?? false) === (handoff ?? false);
        if (same) {
          await goals.remember(ex, workflow, null);
          return { key, item: ex, deduplicated: true };
        }
        throw new HttpError(409, 'ID_CONFLICT', '该任务编号已被另一条队列任务占用，请刷新后重试');
      }

      findDispatch(readDb(dispatchRuns), id, { id, task, project });
      // 排在队尾。升级前留下的队列项没有 order（排序时它们排在有 order 的后面）：先按当前顺序给它们依次补上，再让新任务排在最后
      const current = extractQueueItems(entries);
      if ([...current, ...await booked.read()].some(item => sameTask(item, { id, task, project }))) throw taskActive();
      await ensureInT3(project);
      let order = Math.max(0, ...current.map(x => x.order).filter(x => x !== null));
      for (const it of current) {
        if (it.order !== null) continue;
        // 补序前重新读这一条：已经被移除或被夜班做完删掉的，不能用旧快照写回
        const fresh = (await listStore(it.key)).find(e => e && e.key === it.key);
        if (!fresh) continue;
        order += 1;
        await setStore(it.key, { ...(fresh.value && typeof fresh.value === 'object' ? fresh.value : {}), order });
      }
      order += 1;
      const item = {
        id,
        project,
        task,
        implementer,
        workflow,
        order,
        answers: '',
        ...(handoff && { handoff }),
        addedAt: now().toISOString(),
      };
      await setStore(key, item);
      await goals.remember(item, workflow, null);
      return { key, item, deduplicated: false };
    });
  }

  // 上移 / 下移：按当前顺序交换相邻两件，再把整列 order 重排成 1..n，只写变了的
  async function moveQueueItem(id, body) {
    if (!/^[A-Za-z0-9-]+$/.test(id)) {
      throw new HttpError(400, 'INVALID_QUEUE_ID', '队列编号格式不正确');
    }
    const direction = body?.direction;
    if (direction !== 'up' && direction !== 'down') {
      throw new HttpError(400, 'INVALID_DIRECTION', '只能上移或下移');
    }
    return withQueueLock(async () => {
      // 夜班进行中会边做边从队列里删掉做完的那件；这时改顺序可能把刚删掉的写回来，所以不让改
      if (getActiveNight(await fetchAllRuns())) {
        throw new HttpError(409, 'NIGHT_ACTIVE', '夜班正在进行，今晚队列的顺序改不了；要调整请先关掉开关或等这一班结束');
      }
      const entries = queueEntries(await listStore('paios/queue/'));
      const rawByKey = new Map(entries.map(e => [e.key, e.value && typeof e.value === 'object' ? e.value : {}]));
      const items = extractQueueItems(entries);
      const idx = items.findIndex(x => x.id === id);
      if (idx < 0) throw new HttpError(404, 'QUEUE_ITEM_NOT_FOUND', '今晚队列里没有这一件，请刷新');
      const target = direction === 'up' ? idx - 1 : idx + 1;
      if (target < 0 || target >= items.length) {
        return { items, moved: false };
      }
      [items[idx], items[target]] = [items[target], items[idx]];
      const writes = [];
      items.forEach((it, i) => {
        if (it.order !== i + 1) writes.push({ key: it.key, value: { ...rawByKey.get(it.key), order: i + 1 } });
      });
      for (const w of writes) await setStore(w.key, w.value);

      // 回读：顺序确实是新的样子
      const after = extractQueueItems(await listStore('paios/queue/'));
      const expected = items.map(x => x.id).join(',');
      if (after.map(x => x.id).join(',') !== expected) {
        throw new HttpError(502, 'QUEUE_MOVE_UNVERIFIED', '回读发现顺序没改成功，请刷新后重试');
      }
      return { items: after, moved: true };
    });
  }

  // 睡前预检（可选，不是开班的前提）：启动 paios-precheck-assigned，结果写在 paios/precheck/<队列编号>
  // 本机 T3 对没注册的工作流回 `No workflow named <名字> is registered.`（实测 `t3 workflow start` 对不存在的名字）；只认这一句且名字对得上
  function isWorkflowMissingError(err, name) {
    const text = `${err?.message || ''}\n${err?.stderr || ''}\n${err?.stdout || ''}`;
    const m = text.match(/No workflow named (\S+) is registered/);
    return Boolean(m) && m[1] === name;
  }

  // 指派开班的结束时间至少留这么久：定时检查 5 分钟一次，再留 1 分钟给检查本身和开夜班
  const MIN_ASSIGNED_WINDOW_MS = 6 * 60 * 1000;

  async function startPrecheck() {
    const entries = await listStore('paios/');
    const items = extractQueueItems(entries);
    if (!items.length) {
      throw new HttpError(400, 'QUEUE_EMPTY', '今晚队列是空的，先放一件任务进去再预检');
    }
    const ids = items.map(x => x.id);
    const stamp = formatBeijingIso(now()).replace(/[^0-9]/g, '').slice(0, 14);
    const key = `precheck-assigned/${ids.join('+')}/${stamp}`;
    let run = null;
    try {
      run = await startRun(PRECHECK_WORKFLOW, { ids }, key);
    } catch (err) {
      if (isWorkflowMissingError(err, PRECHECK_WORKFLOW)) {
        // 预检工作流还没装上：按已有的 paios/precheck/<id> 读结果，页面写明「预检还没上线」（预检是可选的，不影响开班）
        return { available: false, message: '预检还没上线', ids, results: pickPrecheck(entries, ids), versions: pickVersions(entries, ids) };
      }
      throw err;
    }
    const runId = run ? String(run.runId || '') : '';
    if (!runId) throw new HttpError(502, 'PRECHECK_NO_RUN', '启动预检后没有拿到运行编号，请到 T3 检查');
    return { available: true, runId, ids };
  }

  function pickPrecheck(entries, ids) {
    const all = extractPrecheck(entries);
    const out = {};
    for (const id of ids) out[id] = all[id] ?? null;
    return out;
  }

  async function getPrecheck(runId) {
    let run = null;
    if (runId) {
      if (!/^[A-Za-z0-9_:-]{1,128}$/.test(runId)) {
        throw new HttpError(400, 'INVALID_RUN_ID', '运行编号格式不正确');
      }
      const { stdout } = await runT3(['workflow', 'show', runId, '--json']);
      const parsed = parseJsonOutput(stdout, 't3 workflow show');
      if (!parsed?.run) throw new HttpError(404, 'RUN_NOT_FOUND', '未找到预检的运行');
      run = { runId, isActive: isRunActive(parsed.run), status: parsed.run.status, detail: parsed.run.detail ?? null };
    }
    // 先读运行状态、再读预检结果：读到「已完成」时，结果一定是这次运行写完之后的，不会把旧结果当成本次的
    const entries = await listStore('paios/');
    const ids = extractQueueItems(entries).map(x => x.id);
    return { ids, run, results: pickPrecheck(entries, ids), versions: pickVersions(entries, ids) };
  }

  function pickVersions(entries, ids) {
    const raw = new Map(entries.filter(e => e?.key?.startsWith('paios/precheck/')).map(e => [e.key.slice('paios/precheck/'.length), e.value]));
    const out = {};
    for (const id of ids) out[id] = raw.has(id) ? precheckVersion(raw.get(id)) : null;
    return out;
  }

  // 开班（指派模式）：把预检答复写进对应队列项的 answers，再写 paios/autoloop = { on, mode: "assigned", until, by }
  // body: { until?, answers: { <队列编号>: [{ q, choice: "recommend" | "custom", text? }] } }
  async function startAssigned(body, since = hostGeneration) {
    if (body?.until !== undefined && body?.until !== null && body?.until !== '' && !normalizeBeijingUntil(body.until)) {
      throw new HttpError(400, 'INVALID_UNTIL', '结束时间格式不正确');
    }
    // 几点开始：不给或已经过了就是现在
    const from = body?.from ? normalizeBeijingUntil(body.from) : null;
    if (body?.from && !from) throw new HttpError(400, 'INVALID_FROM', '开始时间格式不正确');
    const rawAnswers = body?.answers && typeof body.answers === 'object' && !Array.isArray(body.answers) ? body.answers : {};

    const stillWanted = () => notSince(since, () => hostGeneration, '刚点过关掉托管，这次没有开');
    return withControlLock(() => withQueueLock(async () => {
      stillWanted();
      const allRuns = await fetchAllRuns();
      if (getActiveNight(allRuns)) {
        throw new HttpError(409, 'NIGHT_ACTIVE', '夜班正在进行，这一班结束后才能重新开班');
      }
      const entries = await listStore('paios/');
      const items = extractQueueItems(entries);
      if (!items.length) {
        throw new HttpError(400, 'QUEUE_EMPTY', '今晚队列是空的，先放一件任务进去再开班');
      }
      const prechecks = extractPrecheck(entries);
      const rawByKey = new Map(queueEntries(entries).map(e => [e.key, e.value && typeof e.value === 'object' ? e.value : {}]));
      const precheckRaw = new Map(entries.filter(e => e?.key?.startsWith('paios/precheck/')).map(e => [e.key, e.value]));

      // 先把开关要写的值算好：结束时间不对在这里就报错，此时还什么都没写
      // 上一班留下的开始时间（from）一律丢掉，只认这次给的
      const { from: _staleFrom, ...opened } = buildAutoloopValue(extractRawAutoloop(entries), { on: true, until: body?.until });
      const value = { ...opened, mode: 'assigned', ...(from && !isPastUntil(from) ? { from } : {}) };
      const untilMs = new Date(value.until).getTime();
      const startMs = () => Math.max(now().getTime(), value.from ? new Date(value.from).getTime() : 0);
      if (startMs() >= untilMs) throw new HttpError(400, 'FROM_AFTER_UNTIL', '开始时间要早于结束时间');
      const nightRuns = allRuns.filter(r => r && r.workflow === 'paios-night');
      const early = assignedWindowProblem(untilMs, startMs(), nightRuns);
      if (early) throw early;

      // 睡前预检是可选的（常浩 2026-12-08：不需要开班前演练）：没跑过、没跑完、问题没答，都不挡开班。
      // 夜里要常浩确认的事按确认点分类办（docs/接口约定.md 第 5.7 节）：能代他定的直接做，必须他定的只挂起那一处，早报列「等你确认」。
      // 页面交来了答复的，先照页面的算法把没填的去掉（选了「自己填」却是空白的不算答复，和页面的 isReplyComplete 一样），
      // 剩下的按交来的东西校验，不按预检键现在的样子去筛：队列里要有这件任务、它要有预检记录、
      // 记录的版本就是页面上看到的那一版、每条答复的题目都在这一版里。有一条对不上就整单拒绝，什么都不写——不会把答复悄悄丢掉。
      // 推荐以预检写的为准，不信页面传来的
      const pre = body?.precheck && typeof body.precheck === 'object' && !Array.isArray(body.precheck) ? body.precheck : {};
      const pageVersions = pre.versions && typeof pre.versions === 'object' && !Array.isArray(pre.versions) ? pre.versions : {};
      const filled = x => x && typeof x.q === 'string' && (x.choice === 'recommend' || (x.choice === 'custom' && typeof x.text === 'string' && x.text.trim() !== ''));
      const submitted = id => (Array.isArray(rawAnswers[id]) ? rawAnswers[id] : []).filter(filled);
      const answerWrites = [];
      const toMark = [];
      const itemIds = new Set(items.map(it => it.id));
      let stale = Object.keys(rawAnswers).filter(id => !itemIds.has(id) && submitted(id).length > 0).length;
      for (const it of items) {
        const given = submitted(it.id);
        if (given.length === 0) continue;
        const pc = prechecks[it.id];
        const pk = `paios/precheck/${it.id}`;
        const version = precheckVersion(precheckRaw.get(pk));
        if (!pc || version === null || pageVersions[it.id] !== version || given.some(a => !pc.questions.some(q => q.q === a.q))) { stale += 1; continue; }
        const rows = [];
        for (const q of pc.questions) {
          const a = given.find(x => x.q === q.q);
          let answer = '';
          if (a?.choice === 'recommend') {
            if (!q.recommendation.trim()) throw new HttpError(409, 'NO_RECOMMENDATION', '这条预检没有推荐，请自行填写或留待确认');
            answer = `按推荐：${q.recommendation}`;
          } else if (a) answer = a.text.trim().slice(0, MAX_ANSWER_LENGTH);
          if (answer) rows.push({ q: q.q, answer });
        }
        // 同一任务重新预检后，历次答过的决定都要留着；同一个问题以最新的答复为准
        const merged = mergePrecheckAnswers(rawByKey.get(it.key)?.answerRows, it.answers, rows);
        const text = composePrecheckAnswers(merged);
        const rowsJson = JSON.stringify(merged);
        // answers 是夜班读的字符串；answerRows 是工作台自己留的结构化问答，下次合并用，不靠拆字符串
        answerWrites.push({ key: it.key, pk, version, value: { ...rawByKey.get(it.key), answers: text, answerRows: merged }, check: v => v?.answers === text && JSON.stringify(v?.answerRows) === rowsJson });
        // 这件任务的问题都答了（算上以前答过的）才标「已答」；只答了一部分的，下次打开还能接着答。
        // 标记记在这一版题目名下，不写回预检键
        const answeredQs = new Set(merged.map(r => r.q));
        if (pc.questions.every(q => answeredQs.has(q.q))) toMark.push(`paios/precheck-answered/${it.id}/${version}`);
      }
      const staleError = n => new HttpError(409, 'PRECHECK_STALE', `${n} 件任务的预检问题和你答的时候不一样了（预检被更新了，或答复对不上现在的题目）：请点「重新预检」再答，或不带答复直接开班`);
      if (stale) throw staleError(stale);

      // 分三步写，每步回读确认再往下：答复 → 标「已答」→ 打开开关。任何一步没写成，后面的都不写
      const writeVerified = async (list) => {
        for (const w of list) await setStore(w.key, w.value);
        if (!list.length) return;
        const byKey = new Map((await listStore('paios/')).map(e => [e.key, e.value]));
        if (list.some(w => !w.check(byKey.get(w.key)))) {
          throw new HttpError(502, 'START_UNVERIFIED', '回读发现预检答复没写成功，夜班开关没有打开，请刷新后重试或到 T3 检查');
        }
      };
      const precheckNow = async () => new Map((await listStore('paios/precheck/')).map(e => [e.key, e.value]));
      // 写答复之前按这一刻再核一次版本：校验到这里之间预检可能刚被重跑改写，那样的话答复对应的就不是现在的题目了
      if (answerWrites.length) {
        const cur = await precheckNow();
        const moved = answerWrites.filter(w => precheckVersion(cur.get(w.pk)) !== w.version).length;
        if (moved) throw staleError(moved);
      }
      await writeVerified(answerWrites);
      // 标「已答」：写的是「这件任务、这一版题目」名下的单独一条，从头到尾不碰预检键。
      // 这中间另一轮预检写进了新题目也不要紧：新题目是另一个版本，名下没有标记，页面照常会问
      const answeredAt = now().toISOString();
      await writeVerified(toMark.map(key => ({ key, value: { answeredAt }, check: v => v?.answeredAt === answeredAt })));
      stillWanted();
      // 开关一写上定时检查就可能开班：写之前按这一刻再核一次时间窗口（前面写答复可能花掉了时间），不够就不写
      const late = assignedWindowProblem(untilMs, startMs(), nightRuns);
      if (late) throw late;
      await setStore('paios/autoloop', value);

      const sw = extractRawAutoloop(await listStore('paios/'));
      if (!sw || sw.on !== true || sw.mode !== 'assigned' || sw.until !== value.until) {
        throw new HttpError(502, 'START_UNVERIFIED', '回读发现开班没写成功，请刷新后重试或到 T3 检查');
      }
      stillWanted();
      return { autoloop: sw, answered: answerWrites.map(w => w.key.slice('paios/queue/'.length)), verified: true };
    }));
  }

  // 「等你」里回答工作流的提问：t3 workflow signal --run <运行> --wait <问题名> '{"choice": ..., "reason"?: ...}'
  async function answerQuestion(body) {
    const runId = typeof body?.runId === 'string' ? body.runId : '';
    const wait = typeof body?.wait === 'string' ? body.wait : '';
    const choice = typeof body?.choice === 'string' ? body.choice.trim() : '';
    const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, MAX_ANSWER_LENGTH) : '';
    if (!/^[A-Za-z0-9_:-]{1,128}$/.test(runId) || !wait || wait.length > 200) {
      throw new HttpError(400, 'INVALID_QUESTION', '问题编号格式不正确');
    }
    if (!choice) throw new HttpError(400, 'EMPTY_CHOICE', '请选一个答复');

    const q = (await fetchQuestions()).find(x => x.runId === runId && x.wait === wait);
    if (!q) throw new HttpError(404, 'QUESTION_GONE', '这个问题已经不在了（可能已答复或超时），请刷新');
    if (q.choices.filter(c => c.value === choice).length !== 1) {
      throw new HttpError(400, 'INVALID_CHOICE', '答复不在这个问题的可选项里');
    }
    if (NEED_REASON[choice] && !reason) {
      throw new HttpError(400, 'REASON_REQUIRED', `选「${choice}」要${NEED_REASON[choice]}`);
    }
    const own = readDb(db => db.works().find(tree => runIds(tree).includes(runId)));
    if (!own || (body.workId && body.workId !== own.run.runId)) {
      throw new HttpError(409, 'QUESTION_NOT_OWNED', '没找到这条提问所属的工作台任务，请到 T3 查看');
    }
    if ((choice === '按推荐' || body.recommended !== undefined) && (body.recommended !== q.data?.recommendation || recommendedChoice(q.choices, body.recommended) !== choice)) {
      throw new HttpError(409, 'RECOMMENDATION_CHANGED', '推荐或选项已变化，请刷新后再确认');
    }
    const value = reason ? { choice, reason } : { choice };
    // 同一个问题重发用同一个 id，T3 当成同一次答复，不会答两遍
    const signalId = `workbench-${crypto.createHash('sha1').update(`${runId}\n${wait}`).digest('hex').slice(0, 16)}`;
    await runT3(['workflow', 'signal', '--run', runId, '--wait', wait, '--id', signalId, JSON.stringify(value)]);

    // 回读：问题从待答列表里消失才算 T3 收到了
    const still = (await fetchQuestions()).some(x => x.runId === runId && x.wait === wait);
    return { runId, wait, answer: value, verified: !still };
  }

  // 夜班取活时会把队列里的条目记进计划，开工前的 gate-q-<编号> 步骤再查一次队列键还在不在（workflows/paios.ts）。
  // 这里看正在进行的夜班里这一条是否已经过了 gate：过了就是已经开始做，移除不了，要如实告诉用户。
  async function findStartedNight(nights, id) {
    const gateName = `gate-q-${id}`;
    for (const night of nights) {
      const steps = await fetchRunSteps(night.runId);
      const gate = steps.find(s => s && s.name === gateName);
      if (!gate || gate.status !== 'completed') continue;
      let result = gate.result;
      if (typeof result === 'string') {
        try { result = JSON.parse(result); } catch { result = null; }
      }
      if (result && result.go === true) return night;
    }
    return null;
  }

  async function deleteQueueItem(id) {
    if (!/^[A-Za-z0-9-]+$/.test(id)) {
      throw new HttpError(400, 'INVALID_QUEUE_ID', '队列编号格式不正确');
    }
    // 和入队、调顺序、开班共用一把锁，不会在它们读完旧快照之后又被写回
    return withQueueLock(() => deleteQueueItemLocked(id));
  }

  async function deleteQueueItemLocked(id) {
    const key = `paios/queue/${id}`;
    const nights = (await fetchAllRuns()).filter(r => r && r.workflow === 'paios-night' && isRunActive(r));

    const startedBefore = await findStartedNight(nights, id);
    if (startedBefore) {
      throw new HttpError(409, 'QUEUE_ITEM_STARTED', '这条今晚的夜班已经开始做了，移除不了；要停下请到 T3 取消对应的运行');
    }

    await deleteStore(key);

    // 回读：键确实没了；同时再看一次夜班，防止删除的同一刻这条刚好被开工
    const remaining = await listStore(key);
    if (remaining.some(e => e && e.key === key)) {
      throw new HttpError(502, 'QUEUE_DELETE_UNVERIFIED', '回读发现这条仍在今晚队列里，请重试或到 T3 检查');
    }
    const startedAfter = await findStartedNight(nights, id);
    if (startedAfter) {
      throw new HttpError(409, 'QUEUE_ITEM_STARTED', '已从队列里删掉，但删除的同一刻夜班刚好开始做这条，它会继续做完；要停下请到 T3 取消对应的运行');
    }
    return { id, deleted: true, verified: true };
  }

  function isPastUntil(until) {
    const t = Date.parse(until);
    return !Number.isFinite(t) || t <= now().getTime();
  }

  function buildAutoloopValue(existing, { on, until }) {
    const base = existing && typeof existing === 'object' && !Array.isArray(existing) ? { ...existing } : {};
    let nextUntil = null;
    if (until !== undefined && until !== null && until !== '') {
      nextUntil = normalizeBeijingUntil(until);
      if (!nextUntil) throw new HttpError(400, 'INVALID_UNTIL', '结束时间格式不正确');
      // 开启时结束时间已过，调度会直接跳过，不能当成开启成功
      if (on && isPastUntil(nextUntil)) {
        throw new HttpError(400, 'UNTIL_PAST', '结束时间已经过了，请重新选一个以后的时间');
      }
    } else if (typeof base.until === 'string' && base.until.trim()) {
      nextUntil = base.until;
      // 隔天重开时，上一晚留下的结束时间已过期：改用下一个北京时间 07:00
      if (on && isPastUntil(nextUntil)) nextUntil = defaultAutoloopUntil(now());
    } else {
      nextUntil = defaultAutoloopUntil(now());
    }
    // 遵循 workflows/paios.ts 的 Autoloop schema：until 必须为字符串，且保留 maxItems / repos 等已有配置
    return {
      ...base,
      on,
      until: nextUntil,
      by: 'workbench',
    };
  }

  // 关掉托管：不看运行列表、不改结束时间，T3 的运行列表读不到时也要关得掉。开和改时间都走 startAssigned
  async function closeHosting() {
    hostGeneration += 1;
    closing += 1;
    return withControlLock(async () => {
      const value = buildAutoloopValue(extractRawAutoloop(await listStore('paios/autoloop')), { on: false, until: undefined });
      await setStore('paios/autoloop', value);
      return { autoloop: value };
    }).finally(() => { closing -= 1; });
  }

  // ───── 页面读的：整体状态、一件工程、任务推荐 ─────

  const minutes = ms => Math.round(ms / 60_000);
  const median = xs => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : null);
  // 做完的不到 3 件，中位数说明不了什么：不给，页面用定稿里的估计
  const typical = xs => (xs.length < 3 ? null : median(xs));
  const daysAgo = days => now().getTime() - days * DAY_MS;
  const askOf = q => ({ ...q, rec: q.data?.recommendation ?? '' });

  // 托管现在到底会不会开工：开关开着、没过结束时间，而且剩下的时段里还有一个没开过的班期
  function hostingOf(entries, nights) {
    const sw = extractAutoloop(entries);
    const nightActive = getActiveNight(nights);
    const from = typeof sw.from === 'string' && !isPastUntil(sw.from) ? sw.from : null;
    const problem = !sw.active || sw.mode !== 'assigned' ? null
      : assignedWindowProblem(new Date(sw.until).getTime(), from ? new Date(from).getTime() : now().getTime(), nights);
    return {
      on: sw.active || Boolean(nightActive), from, until: nightActive?.until ?? (sw.active ? sw.until : null), nightActive,
      willStart: Boolean(nightActive && sw.on) || (sw.active && sw.mode === 'assigned' && !problem), problem: problem?.message ?? '',
      defaults: { from: defaultHostFrom(now()), until: defaultAutoloopUntil(now()) },
    };
  }

  // T3 命令行有没有人应答，顺便拿到等着答的问题
  async function live() {
    try { return { online: true, questions: (await fetchQuestions()).map(askOf) }; } catch (err) { return { online: false, questions: [], message: err.message }; }
  }

  const heldOf = (entries, tree) => entries.find(e => e.key === `paios/pending/${tree.run.input?.id}`)?.value ?? [];
  const runIds = tree => [tree.run.runId, ...tree.children.map(c => c.run.runId)];

  // 一件已经收工的工程，连同它提到的 PR 在 GitHub 上的样子（只用已经查到的，顺手在后台更新）
  const pullCache = new Map(), pullAsked = new Set();
  // 服务刚起来时等第一次问回来（最多 pullWaitMs），等不到的 known 是 false。问过了、GitHub 查不到的也算问过
  async function peekPulls(urls) {
    const keys = urls.map(u => u.toLowerCase());
    const ask = github.prs(urls).then(found => { for (const [u, p] of Object.entries(found)) pullCache.set(u, p); }).catch(() => {}).finally(() => keys.forEach(u => pullAsked.add(u)));
    if (!keys.every(u => pullAsked.has(u))) { let timer; await Promise.race([ask, new Promise(r => { timer = setTimeout(r, pullWaitMs); })]); clearTimeout(timer); }
    return { known: keys.every(u => pullAsked.has(u)), prs: Object.fromEntries(keys.map(u => [u, pullCache.get(u)]).filter(([, p]) => p)) };
  }

  // 报告里还没回的：确认签收、打回的不算，太久以前的不算；有条件接收就是说好了留着，不管多久都留到回完（#192）。牵着 PR 的，合了的不用再问，关掉的报告里留着、右上角不催；
  // 还不知道 PR 关没关时先不列，免得列出来过几秒又消失，右上角的数字先多后少
  // 快捷答复只认能唯一对应按钮的原建议，不把「不改」或含糊的说明转换成同意。
  function reportChoice(p) {
    if (p.act !== 'change' || p.planOnly) return null;
    const rec = p.raw.cost.replace(/^推荐：/, '').trim();
    if (['改', '换', '同意改'].includes(rec)) return 'yes';
    if (['不改', '先不改', '不换', '先不换', '保持原样', '维持原样'].includes(rec)) return 'no';
    return null;
  }

  async function openItems(tree, entries, own) {
    const kept = own.sign?.status === 'cond';
    // 他自己停掉的不再拿里面的事来问，要接着做到那份报告里点；点了有条件接收就是要留着，照列
    if ((own.sign && !kept) || isRunning(tree.run) || (!kept && stoppedByOwner(tree.run)) || (!kept && Date.parse(tree.run.endedAt) < daysAgo(WAIT_DAYS))) return [];
    const held = heldOf(entries, tree);
    // 顶栏只收挂起项和停下等人的任务；没有候选的历史记录不必每次刷新都重画整份报告。
    const result = tree.run.result;
    if (!held.length && !result?.pending?.length && outcomeOf(tree.run, tree.steps) !== 'owner'
        && !result?.blockers?.length && !(Array.isArray(result?.steps) && result.steps.some(s => s?.status === 'waiting'))) return [];
    const first = buildWork(tree, { held });
    if (!first.report.pending.length) return [];
    const { known, prs } = await peekPulls(first.art.prs.map(p => p.url));
    const work = Object.keys(prs).length ? buildWork(tree, { held, prs }) : first;
    const shut = p => prs[String(p.pr).toLowerCase()]?.state === 'CLOSED';
    return work.report.pending.filter(p => !own.answers?.[p.id] && !p.gone && (!p.pr || (known && !shut(p))))
      .map(p => ({ kind: 'report', workId: work.id, pendId: p.id, act: p.act, q: p.q, from: plain(work.title, 16), planOnly: Boolean(p.planOnly), recommendedChoice: reportChoice(p), rec: p.planOnly ? '回到模版' : p.raw.cost.replace(/^推荐：/, ''), at: tree.run.endedAt }));
  }

  async function getState() {
    const errors = {};
    const [projects, t3, saved] = await Promise.all([
      loadProjects(), live(), marks.read().catch(err => { errors.marks = err.message; return { works: {} }; }),
    ]);
    let trees = [], nights = [], entries = [];
    try { ({ trees, nights, entries } = readDb(db => ({ trees: db.works(), nights: db.nights(), entries: db.store('paios/') }))); } catch (err) { errors.t3 = err.message; }

    const waiting = new Set(t3.questions.map(q => q.runId));
    const works = trees.map(t => ({ ...summarizeWork(t, { waiting }), sign: saved.works[t.run.runId]?.sign?.status ?? null }));
    const queue = extractQueueItems(entries);
    const precheck = extractPrecheck(entries);
    const etas = Object.fromEntries(Object.keys(WORKFLOW_BY_KIND).map(k => [k, typical(works.filter(w => w.workflow === k && w.outcome === 'done').map(w => minutes(Date.parse(w.endedAt) - Date.parse(w.startedAt))))]));
    const waits = [
      ...t3.questions.map(q => {
        const own = trees.find(t => runIds(t).includes(q.runId));
        return { kind: 'ask', workId: own?.run.runId ?? null, runId: q.runId, wait: q.wait, q: q.title, rec: q.rec, choices: q.choices, recommendedChoice: own ? recommendedChoice(q.choices, q.rec) : null, from: own ? plain(summarizeWork(own).title, 16) : 'T3', at: q.askedAt };
      }),
      ...queue.flatMap(it => (precheck[it.id] && !precheck[it.id].answeredAt ? precheck[it.id].questions : [])
        // 只答了其中一条的，答过的那条不再问
        .filter(q => !entries.find(e => e.key === it.key)?.value?.answerRows?.some(r => r.q === q.q))
        .map(q => ({ kind: 'precheck', workId: `queue-${it.id}`, queueId: it.id, q: q.q, rec: q.recommendation, from: '睡前预检', at: it.addedAt }))),
      ...(await Promise.all(trees.map(t => openItems(t, entries, saved.works[t.run.runId] ?? {})))).flat(),
    ];
    waits.unshift(...haltWait(entries, projects.projects));
    // 额度余量（百分比）：工作流自己记过用完、还没到恢复时间的是 0，其余读驿窗的读数；读不到是 null
    const readings = await fs.readFile(readingsPath, 'utf8').then(JSON.parse).catch(() => null);
    const quota = Object.fromEntries(IMPLEMENTER_LIST.map(a => { const t = entries.find(e => e.key === `paios/quota/${a}`)?.value; return [a, typeof t === 'string' && !isPastUntil(t) ? 0 : quotaLeft(readings, a, now().getTime())]; }));
    return {
      now: now().toISOString(), t3: { online: t3.online, message: t3.message ?? '' },
      projects: projects.projects, projectsWarning: projects.warning,
      works, queue, booked: await booked.read().then(xs => Promise.all(xs.map(async x => (x.picks ? { ...x, ...await roles.crewFor(x.picks) } : x)))).catch(err => { errors.booked = err.message; return []; }), precheck, versions: pickVersions(entries, queue.map(x => x.id)), hosting: hostingOf(entries, nights), waits, quota, etas, errors, ...await roles.now(),
    };
  }

  async function verifyOf(date) {
    if (!date) return null;
    try { return JSON.parse(await fs.readFile(path.join(dataDir, 'verify', `${date}.json`), 'utf8')); } catch { return null; }
  }

  const roles = createRoles({
    file: path.join(dataDir, 'workbench/roles.json'), cacheDir: path.join(homeDir, '.t3/caches'), HttpError,
    // 版本记录读不了时由版本页去报，这里只影响默认分工怎么显示
    writer: () => standards.read().then(c => c.dev.versions[c.dev.selected].implementer, () => 'claude'),
    // 读不了 T3 的记录就不给成绩，不影响选人
    scores: () => { try { return readDb(db => scoresOf(db.works(), ids => db.models?.(ids) ?? {})); } catch { return null; } },
  });
  // 一件工程的过程和报告。questions 为空时（T3 没开）等着答的那条照样显示，只是答不了
  async function loadWork(id, questions = []) {
    if (!/^[A-Za-z0-9_:-]{1,128}$/.test(id)) throw new HttpError(400, 'INVALID_RUN_ID', '运行编号格式不正确');
    const { tree, held, log, models } = readDb(db => {
      const tree = db.work(id);
      if (!tree) return {};
      const threadId = isRunning(tree.run) ? nowOf(tree).threadId : null;
      return { tree, models: db.models?.([tree, ...tree.children].flatMap(n => n.steps.map(s => s.threadId))) ?? {}, held: heldOf(db.store(`paios/pending/${tree.run.input?.id ?? ''}`), tree), log: threadId ? db.activity(threadId).map(activityLine) : [] };
    });
    if (!tree) throw new HttpError(404, 'RUN_NOT_FOUND', '没有这件工程的记录');
    const names = await roles.names();
    const first = buildWork(tree, { questions, held, models, names });
    const [prs, verify, saved] = await Promise.all([github.prs(first.art.prs.map(p => p.url)), verifyOf(first.nightDate), marks.read()]);
    const work = verify || Object.keys(prs).length ? buildWork(tree, { questions, held, prs, verify, models, names }) : first;
    return { ...work, log, marks: saved.works[id] ?? {} };
  }
  // T3 桌面应用的直达链接 t3code://threads/<环境编号>/<线程编号>：应用本来就登录着，没开会自己打开。
  // 不用 T3 自带的网页（127.0.0.1:3773）：浏览器没配对过，点过去只看到要配对码（#184）
  const t3Url = async () => { const env = (await fs.readFile(path.join(homeDir, '.t3/userdata/environment-id'), 'utf8').catch(() => '')).trim(); return /^[\w-]+$/.test(env) ? `t3code://threads/${env}` : null; };
  // 等你确认的卡片：说明里提到的文件给出文件名，点了由本机默认应用打开；页面拿不到、也传不了路径
  const askFiles = (work, e) => namedFiles(e.bg, { homeDir, roots: [dataDir, work.project, path.join(homeDir, '.t3/worktrees')] });
  const getWork = async id => {
    const t3 = await live(), work = await loadWork(id, t3.questions);
    const events = await Promise.all(work.events.map(async e => {
      if (e.st !== 'wait' || !e.bg) return e;
      const files = await askFiles(work, e);
      return { ...e, bg: files.reduce((t, f) => t.replaceAll(` ${f.raw}`, f.raw).replaceAll(f.raw, `「${f.name}」`), e.bg), files: files.map(f => f.name) };
    }));
    return { work: { ...work, events, online: t3.online, t3Url: await t3Url() } };
  };
  async function openAskFile(id, { run, wait, name } = {}) {
    const work = await loadWork(id, (await live()).questions);
    const e = work.events.find(x => x.st === 'wait' && x.run === run && x.wait === wait);
    const file = e && (await askFiles(work, e)).find(f => f.name === name);
    if (!file) throw new HttpError(404, 'FILE_NOT_FOUND', '这份文件找不到了，可能已经挪走或删掉');
    try { await openFile(file.path); } catch { throw new HttpError(500, 'OPEN_FAILED', `没能打开「${file.name}」`); }
    return { name: file.name };
  }

  // 停掉一件在跑的（#194）：用 T3 自带的取消，子任务一起停，正在跑的执行方当场停下。
  // 已经发出去的命令（比如合并）拦不住，停完照 GitHub 现在的样子写。停没停住以回读为准
  async function stopWork(id, body) {
    const reason = typeof body?.reason === 'string' ? body.reason.replace(/\s+/g, ' ').trim() : '';
    if (reason.length > 200) throw new HttpError(400, 'REASON_TOO_LONG', '原因写短一点，最多 200 字');
    const before = await loadWork(id);
    if (before.endedAt) throw new HttpError(409, 'ALREADY_ENDED', '这一件已经收工了，不用停');
    try { await runT3(['workflow', 'cancel', before.id, '--reason', reason ? `${STOP_MARK}：${reason}` : STOP_MARK, '--json']); } catch (err) {
      // 取消要等执行方收尾，可能比命令的时限长：超时不等于没停，看回读
      if (err.code !== 'T3_TIMEOUT') throw err;
    }
    const still = () => readDb(db => { const tree = db.work(id); return [tree, ...tree.children].some(n => isRunning(n.run)); });
    let running = still();
    for (let i = 0; running && i < stopTries; i += 1) { await new Promise(r => setTimeout(r, 400)); running = still(); }
    return { ...await getWork(id), verified: !running };
  }

  // 停班：合并后主干检查结果不明、或者该退回没退成，工作流就写下原因，这一班（到中午 12 点）所有项目都不再自动合并，白天的活也一样
  const haltKey = () => `paios/night/${nightDateOf(now())}/halt`;
  function haltWait(entries, projects) {
    const raw = entries.find(e => e.key === haltKey())?.value;
    if (typeof raw !== 'string' || !raw) return [];
    // 原因里的 PR 有两种写法：仓库#编号，或完整链接（退回失败时）；认不出就不给链接
    const full = raw.match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/)?.[0], at = raw.match(/([\w.-]+(?:\/[\w.-]+)?)#(\d+)/), repo = at && projects.find(p => p.github && (p.github === at[1] || p.github.endsWith(`/${at[1]}`)))?.github;
    const url = full ?? (repo ? `https://github.com/${repo}/pull/${at[2]}` : null);
    return [{ kind: 'halt', workId: null, q: `停班了，所有项目都先不自动合并。${raw}`, hint: /^连续 \d+ 件失败/.test(raw) ? '先看那几件为什么没做成' : '先看主干是不是好的', raw, url, rec: '', recommendedChoice: null, from: '工作台', at: null }];
  }
  // 只解他看到的那一条：原因变了说明又出了新的事，要重新看过
  async function clearHalt(body) {
    return withControlLock(async () => {
      const key = haltKey(), held = async () => (await listStore(key)).find(e => e.key === key)?.value;
      const was = await held();
      if (was === undefined) throw new HttpError(409, 'NOT_HALTED', '已经没有停班了，请刷新');
      if (typeof body?.raw !== 'string' || body.raw !== was) throw new HttpError(409, 'HALT_CHANGED', '停班的原因变了，请看过新的再解开');
      await deleteStore(key);
      return { verified: await held() === undefined };
    });
  }

  async function markAnswer(workId, pendId, choice, runId = null) {
    await marks.update(workId, m => { (m.answers ??= {})[pendId] = { choice, at: now().toISOString(), ...(runId ? { runId } : {}) }; });
  }

  // 同一个 PR 分支同一时间只让一件活改。查有没有人在改、登记自己，中间没有等待，两件同时点也只有一件过得去。
  // 登记一直留到运行记录里出现那件活（以后以记录为准），或者 T3 明说没收下；启动没有回音的不会到点自动放开，
  // 要把那一条重点一次：编号一样，T3 认得出是同一件。登记也存盘，服务重启不丢。own 是这次自己的编号，重点同一处不算别人
  const resumed = new Map();
  async function resumeOn(branch, own, num, label, start) {
    const saved = (await marks.read()).branches?.[branch];
    const runs = readDb(db => db.devRuns()), last = resumed.get(branch) ?? saved;
    if (runs.some(r => isRunning(r) && r.input?.id !== own && [r.input?.id, r.input?.resume?.id].includes(branch))) throw new HttpError(409, 'PR_BUSY', `还有一件活正在 PR #${num} 上改，等它做完再点`);
    if (last && last.id !== own && !runs.some(r => r.input?.id === last.id)) throw new HttpError(409, 'PR_BUSY', `刚派到 PR #${num} 的那件（${last.label}）还没看到开始：稍等，或者先把那一条再点一次`);
    const before = resumed.get(branch), mine = { id: own, label };
    resumed.set(branch, mine);
    const drop = () => { if (before) resumed.set(branch, before); else resumed.delete(branch); };
    try { await marks.branch(branch, mine); } catch (err) { drop(); throw err; }
    try {
      const got = await start();
      // 拿到运行编号就是真的开了：盘上的登记可以撤，内存里的留到运行记录里出现
      await marks.branch(branch, null).catch(() => {});
      return got;
    } catch (err) {
      // 这几样都是还没派出去
      if (err.code === 'T3_PROJECT_MISSING' || /No running T3 Code server|No workflow named/.test(`${err.message}\n${err.stderr ?? ''}`)) { resumed.delete(branch); await marks.branch(branch, null); }
      throw err;
    }
  }

  // 报告里的操作。answer：回一件「等你定」，同意的当场派活；undo：撤回替他定的一处，派一件小活改回来；aside：留到下次；
  // sign：签收 / 有条件 / 打回（当场派一件返修）/ 重新选；feishu：发一份到自己的飞书。派活的编号由哪件工程、哪个动作、哪一条定死：
  // 同一处点两次不会派出两件，别的工程里写得一样的一条也不会被当成同一件
  // 打回时还没回的事，一条一条带原文：页面上只有短句，执行方看不出要补什么
  const openRaw = work => {
    const rows = work.report.pending.filter(p => !p.gone && !work.marks.answers?.[p.id]).map(p => `- ${[p.raw.q, p.raw.why, p.raw.cost].filter(Boolean).join('\n  ')}`);
    return rows.length ? `\n报告里还没定的 ${rows.length} 件，原文：\n${rows.join('\n')}` : '';
  };
  async function act(id, body) {
    const work = await loadWork(id);
    if (!work.report) throw new HttpError(409, 'NOT_FINISHED', '这件工程还没收工，没有报告');
    const origin = `\n原来的任务：\n${work.task.length > 15_000 ? `${work.task.slice(0, 15_000)}\n（太长，后面还有 ${work.task.length - 15_000} 字没带上。先用 t3 workflow show ${id} --json 读输入里的 task 全文再动手）` : work.task}`;
    // 原来的 PR 还开着就接着它做，不另开一个；已经合并或关闭的在最新的 main 上另开。只说得清是哪一个时才接，PR 现在什么样查不到就先不派
    const send = async (tag, key, task, prUrl = null, lost = false) => {
      if (lost) throw new HttpError(409, 'PR_LINK_LOST', '这一步做过，但开没开过 PR 在运行记录里查不到，没有派，免得和原来的改动撞上。到 T3 里处理');
      const all = work.art.prs.filter(p => prUrl === null || p.url === prUrl), open = all.filter(p => p.state === 'OPEN');
      if (all.some(p => !p.state)) throw new HttpError(502, 'PR_STATE_UNKNOWN', `没查到 ${all.filter(p => !p.state).map(p => `PR #${p.num}`).join('、')} 现在合没合并，先没有派活，稍后再点一次`);
      // 原来那一件换过人的，返修和接着做还用那几个人
      const was = readDb(db => db.work(id))?.run.input, extra = { ...(work.merge ? {} : { merge: false }), ...(was?.rolesLocked && was.roles && { rolesLocked: true, roles: was.roles }) }, own = `${tag}-${shortId(`${id}|${key}`)}`;
      let at = null;
      if (open.length === 1) {
        at = String(open[0].head ?? '').match(/^paios\/([A-Za-z0-9-]{1,64})$/)?.[1];
        if (!at) throw new HttpError(409, 'PR_BRANCH_FOREIGN', `PR #${open[0].num} 的分支不是工作台开的，接不了，到 T3 里处理`);
        if (!open[0].by) throw new HttpError(409, 'PR_ACTORS_UNKNOWN', `PR #${open[0].num} 之前是哪几家改的，运行记录里查不全，没法保证审查的不是改过它的，所以没有派。到 T3 里处理`);
        extra.resume = { url: open[0].url, id: at, touched: open[0].by };
      }
      const note = all.map(p => (p.state === 'MERGED' ? `PR #${p.num} 已经合并，在最新的 main 上接着改。` : p.state === 'CLOSED' ? `PR #${p.num} 已经关闭、没有合并，它的改动不在 main 上。` : extra.resume ? `PR #${p.num} 还开着：接着它做，不要另开 PR。` : `PR #${p.num} 还开着，里面的改动不要重做。`));
      const start = () => dispatchNow({ project: work.project, workflow: work.workflow === 'report' ? 'report' : 'dev', id: own, implementer: work.implementer ?? undefined, task: `${task}${note.length ? `\n\n之前的 PR：\n${note.join('\n')}` : ''}` }, extra, false, { root: id, action: tag });
      return at ? resumeOn(at, own, open[0].num, task.split('\n')[0].slice(0, 40), start) : start();
    };
    // 打回过、点「重新选」、改了原因再打回：上一次那件已经派出去了，内容改不了，说清楚去哪看
    const redo = task => send('redo', '', task).catch(err => { throw err?.code === 'ID_CONFLICT' ? new HttpError(409, 'REDO_SENT', '这件已经派过一次了，改不了它的要求，到侧栏看它；要补要求，等它收工后在它的报告里打回') : err; });
    if (body.kind === 'answer') {
      const item = work.report.pending.find(p => p.id === body.id);
      if (!item) throw new HttpError(404, 'ITEM_GONE', '报告里没有这一件，请刷新');
      let run = null;
      if (body.recommended !== undefined && (body.choice !== reportChoice(item) || body.recommended !== item.raw.cost.replace(/^推荐：/, ''))) {
        throw new HttpError(409, 'RECOMMENDATION_CHANGED', '报告建议已变化，请刷新后再确认');
      }
      if (body.choice === 'yes' && item.planOnly) throw new HttpError(409, 'PLAN_ONLY', '拆法还没确认，请回到模版重新发起分步推进');
      if (body.choice === 'yes') {
        ({ run } = item.act === 'change'
          ? await send('fix', item.id, `${brief(item.raw.q, 60)}\n\n常浩在「${work.title}」的报告里确认要改这一处。\n建议怎么改：${item.raw.q}\n${item.raw.why ? `为什么：${item.raw.why}\n` : ''}${item.raw.cost}\n只改这一处。`, item.pr, item.lost)
          : await send('go', item.id, `接着做「${work.title}」里停下的地方\n\n停下的原因：${item.raw.why || item.raw.q}\n${item.context ? `${item.context}\n` : ''}常浩在报告里点了「接着做」，没有另外写要求：有推荐的按推荐接着做，没有推荐、又非他本人定不可的，用提问问他。\n${item.context ? origin.replace('原来的任务：', '整件工程原来的任务（只当背景，不要整件重做）：') : origin}`, item.pr, item.lost));
      } else if (body.choice !== 'no') throw new HttpError(400, 'INVALID_CHOICE', '答复只能是同意或不要');
      await markAnswer(id, item.id, body.choice, run?.runId);
    } else if (body.kind === 'undo') {
      const item = work.report.handled.find(h => h.id && h.id === body.id);
      if (!item) throw new HttpError(404, 'ITEM_GONE', '报告里没有这一件，请刷新');
      const { run } = await send('undo', item.id, `撤回「${work.title}」里替常浩定的一处\n\n常浩在报告里点了「撤回」，这一处不要了：${item.undo}\n把由它带来的改动改回原来的样子，别的不动。\n${origin}`);
      await marks.update(id, m => { (m.undo ??= {})[item.id] = { at: now().toISOString(), runId: run.runId }; });
    } else if (body.kind === 'aside') {
      const item = work.report.aside.find(a => a.id === body.id);
      // 取消只认编号：报告里已经没有这一件的（PR 后来合并了）也取消得掉
      if (!item && body.keep !== false) throw new HttpError(404, 'ITEM_GONE', '报告里没有这一件，请刷新');
      await marks.update(id, m => { if (body.keep === false) { if (Object.hasOwn(m.aside ?? {}, body.id)) delete m.aside[body.id]; } else { (m.aside ??= {})[item.id] = { q: item.q, at: now().toISOString() }; delete m.used?.[item.id]; } });
    } else if (body.kind === 'sign') {
      if (!['pass', 'cond', 'reject', null].includes(body.status)) throw new HttpError(400, 'INVALID_SIGN', '签收只能选通过、有条件或打回');
      if (body.status === 'reject' && (work.report.unsplit || work.report.pending.some(p => p.planOnly))) throw new HttpError(409, 'PLAN_ONLY', '拆法还没确认，请回到模版重新发起分步推进');
      const note = body.status === 'reject' && typeof body.note === 'string' ? body.note.trim() : '';
      if (note.length > MAX_ANSWER_LENGTH) throw new HttpError(400, 'NOTE_TOO_LONG', `哪里不对写短一点，最多 ${MAX_ANSWER_LENGTH} 字`);
      const lead = work.mine ? `接着做「${work.title}」\n\n这件活上次是常浩停掉的，现在他点了「接着做」。` : `返修「${work.title}」\n\n常浩在报告里点了「打回返修」${note ? '。' : '，没有另外写哪里不对：'}`;
      const said = note ? `\n常浩写的${work.mine ? '要求' : '哪里不对'}：\n${note}\n\n先照他写的做，再` : '';
      // 只交报告的打回：带上原来的任务和上一份报告全文，重写一份，不派开发活（#196）
      if (body.status === 'reject' && work.workflow === 'report') {
        // 问题清单最多带 1500 字，免得几样都长时整份说明超限、派不出去
        // 页面上的只留文件名，派活带项目里的相对路径：从原始记录取
        const raw = readDb(db => db.work(id))?.run, path1 = x => fileLinks(x, repoPath(raw?.input?.project)), old = work.report.doc && { ...work.report.doc, text: path1(raw?.result?.text ?? work.report.doc.text), open: (Array.isArray(raw?.result?.issues) ? raw.result.issues : []).map(path1) };
        const asked = (old?.open ?? []).map(x => `- ${x}`).join('\n');
        const open = asked && `\n${old.label}：\n${asked.length > 1500 ? `${asked.slice(0, 1500)}\n（太长，后面截掉了；全部运行 t3 workflow show ${id} --json 看 issues）` : asked}\n`;
        const head = `${work.mine ? `接着写「${work.title}」` : `重写「${work.title}」`}\n${note ? `\n常浩写的${work.mine ? '要求' : '哪里不对'}：\n${note}\n` : ''}${open}${origin}`;
        // 说明最多两万字：放不下就截上一份报告，并写明去哪看全文
        const room = 20_000 - head.length - 120;
        await redo(!old ? head : `${head}\n\n上一份报告：\n${old.text.length <= room ? old.text : `${old.text.slice(0, Math.max(0, room))}\n（上一份太长，后面截掉了；全文运行 t3 workflow show ${id} --json 看 text）`}`);
      } else if (body.status === 'reject') await redo(`${lead}${said}对照原来的任务逐条核对做成了什么、差在哪，把没做到的补齐，PR 说明里写清这次补了什么。\n报告里的说法：${work.report.h.join('')}${work.report.lead}${work.report.full !== work.report.lead ? `\n原文：${work.report.full}` : ''}${openRaw(work)}\n${origin}`);
      await marks.update(id, m => { if (body.status) m.sign = { status: body.status, at: now().toISOString(), ...(note && { note }) }; else delete m.sign; });
    } else if (body.kind === 'feishu') {
      await sendFeishu(reportText(work), `paios-report-${id.slice(0, 16)}-${now().getTime()}`);
    } else throw new HttpError(400, 'INVALID_ACTION', '不认识的操作');
    return getWork(id);
  }

  // 任务推荐，三个来源都是现成的记录，不让 AI 现编：可以交给 AI 的待办、各项目 CURRENT.md 的唯一下一步、报告里放一边的事
  // 待办和下一步要联网、读别的项目，缓存一会儿；放一边的事只读本机，每次现算，点了「留待下次」马上就对得上
  let ideas = null;
  async function getIdeas() {
    if (!ideas || now().getTime() >= ideas.until) ideas = { value: await farIdeas(), until: now().getTime() + IDEAS_TTL_MS };
    const { todo, next, errors } = ideas.value;
    try { return { todo, next, park: await parked(), errors }; } catch { return { todo, next, park: [], errors: { ...errors, park: '没读到以往的报告' } }; }
  }
  // 从推荐里选的事派出去或约好以后记一笔，不再推荐；约了又取消、T3 里没有这一件的，会自己回来
  async function useIdea(idea, id) {
    if (typeof idea?.work !== 'string' || typeof idea.aside !== 'string') return;
    // 活已经派出去了：记不上只是还会再推荐一次，不能当成没派成
    try { if (readDb(db => db.work(idea.work))) await marks.update(idea.work, m => { (m.used ??= {})[idea.aside] = id; }); } catch { /* 同上 */ }
  }
  // 点过「留待下次」的一直留着，签收、过多久都在；没点过的照旧：两周以内、没有确认签收。
  // 带上 PR 现在的样子再算，和报告里列的是同一份：后来合并了的不再推荐
  async function parked() {
    const [saved, appointed] = await Promise.all([marks.read(), booked.read()]);
    const { trees, ids } = readDb(db => ({ trees: db.works(), ids: new Set([...dispatchRuns(db).map(runTaskId), ...extractQueueItems(db.store('paios/queue/')).map(x => x.id)]) }));
    for (const x of appointed) ids.add(x.id);
    const near = trees.filter(t => !isRunning(t.run) && (Date.parse(t.run.endedAt) > daysAgo(WAIT_DAYS * 2) || Object.keys(saved.works[t.run.runId]?.aside ?? {}).length)).map(t => [t, buildWork(t)]);
    const { prs } = await peekPulls([...new Set(near.flatMap(([, w]) => w.art.prs.map(p => p.url)))]);
    return near.map(([t, w]) => (w.art.prs.some(p => prs[p.url.toLowerCase()]) ? buildWork(t, { prs }) : w))
      .flatMap(w => {
        const own = saved.works[w.id] ?? {}, fresh = !w.mine && own.sign?.status !== 'pass' && Date.parse(w.endedAt) > daysAgo(WAIT_DAYS * 2);
        return w.report.aside.filter(a => (own.aside?.[a.id] || fresh) && !ids.has(own.used?.[a.id])).map(a => {
          const self = a.id === 'self', was = a.full ? `\n上次停下的原因：${a.full}` : '';
          // t 给人看，task 交给执行方：带上原来的任务全文，分步的带那一步的目标、验收和前面做完的
          return { t: self ? w.title : noParen(a.title ?? a.q), full: self ? w.title : a.title ?? a.q, task: self ? `${w.originalTask ?? w.task}${was}` : `接着做「${w.title}」里没做成的一步${was}\n${a.context}`, project: w.project, ref: `${formatBeijingDateTime(w.endedAt).slice(5, 10)} 报告`, kept: Boolean(own.aside?.[a.id]), src: { work: w.id, aside: a.id, ...(w.workflow === 'report' && { workflow: 'report' }) } };
        });
      })
      .sort((a, b) => Number(b.kept) - Number(a.kept));
  }
  async function farIdeas() {
    const { projects } = await loadProjects();
    const usable = projects.filter(p => p.writeAllowed);
    const byRepo = new Map(usable.filter(p => p.github).map(p => [p.github.toLowerCase(), p]));
    const errors = {};
    const todo = await github.issues([...byRepo.values()].map(p => p.github))
      .then(xs => xs.map(x => ({ t: plain(x.title.replace(/^接力\s*[：:]\s*/, ''), 34), full: x.title, project: byRepo.get(x.repo.toLowerCase())?.path, ref: `#${x.number}`, url: x.url })).filter(x => x.project))
      .catch(() => { errors.todo = '没读到 GitHub 待办'; return []; });
    const next = (await Promise.all(usable.map(async p => {
      const text = await fs.readFile(path.join(p.path, 'CURRENT.md'), 'utf8').catch(() => '');
      const t = text.match(/唯一下一步\**\s*[：:|]\s*\**([^\n|]+)/)?.[1];
      // 「常浩……」开头的是要他本人做的，交不出去
      return t && !/^常浩/.test(t.trim()) ? { t: nextSay(t), full: t.replace(/[*`]/g, '').trim(), project: p.path, ref: '' } : null;
    }))).filter(Boolean);
    return { todo, next, errors };
  }

  // 附件存到本机数据目录，任务说明里写路径：执行方就在这台电脑上，直接读得到
  async function saveFile(name, buf) {
    const safe = path.basename(String(name || '')).replace(/[^\p{L}\p{N}._ -]/gu, '_').replace(/^\.+/, '').slice(-120);
    if (!safe) throw new HttpError(400, 'INVALID_NAME', '文件名不正确');
    if (!buf.length) throw new HttpError(400, 'EMPTY_FILE', '文件是空的');
    const dir = path.join(dataDir, 'attachments', generateTaskId(now(), randomHex(3)));
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, safe), buf);
    return { path: path.join(dir, safe), name: safe };
  }

  // 排入今晚托管：放进队列，再保证这一班真的会开。开不成（比如这一班已经开过）任务留在队列里，把原因带回去
  async function hostTask(body) {
    const since = hostGeneration;
    const { item, deduplicated } = await enqueueTask(body);
    const entries = await listStore('paios/');
    const position = extractQueueItems(entries).findIndex(x => x.id === item.id) + 1;
    const out = { item, id: item.id, position, deduplicated };
    const runs = await fetchAllRuns();
    // 已经开着、这一班还会开工（或正在跑）的，直接排进去，不改已经定好的时段
    if (hostingOf(entries, runs.filter(r => r?.workflow === 'paios-night')).willStart && hostGeneration === since && !closing) return { ...out, armed: true };
    try { return { ...out, armed: true, ...(await startAssigned({ from: body.from, until: body.until }, since)) }; } catch (err) { return { ...out, armed: false, message: err.message }; }
  }

  // 给通知用：T3 在不在、有没有新问题、白天的活有没有做完（夜班的报告夜班自己发）
  async function look(since) {
    const t3 = await live();
    const trees = readDb(db => db.works());
    const own = id => trees.find(t => runIds(t).includes(id));
    return {
      online: t3.online,
      // 约定记录读不了时页面会说；这里不能连累 T3 停了、等你定这些通知
      missed: (await booked.read().catch(() => [])).filter(x => x.missed > since).map(x => ({ id: `${x.id.slice(-12)}-${Date.parse(x.missed)}`, text: `约好的托管没有开工：${titleSay(originalTask(x))}\n原因：${x.problem}。任务还留着，到工作台左侧点开它，可以现在开始或重新约。` })),
      questions: t3.questions.filter(q => own(q.runId)).map(q => ({ ...q, from: summarizeWork(own(q.runId)).title })),
      finished: trees.filter(t => !t.night && !isRunning(t.run) && t.run.endedAt > since).map(t => ({ id: t.run.runId, text: reportText(buildWork(t)) })),
    };
  }

  return {
    getState, getWork, stopWork, clearHalt, openAskFile, getIdeas, act, saveFile, look, sendFeishu,
    async fromIdea(body, send) { const got = await send(body); await useIdea(body?.idea, got.item?.id ?? got.id); return got; },
    async recovery() {
      const cycle = { notes: [], recovery: true };
      const view = await goals.forCandidates(cycle);
      return recovery(view, cycle.snapshot, cycle.asOf);
    },
    async diagnosis() {
      // 只在打开本机报告时借用 A2 的一次快照。不需要读取思维评审或计算候选。
      const cycle = { notes: [] };
      const view = await goals.forCandidates(cycle);
      return diagnosis(view, cycle.snapshot, cycle.asOf);
    },
    handoff: createHandoff({ readDb, startRun, now, HttpError, loadProjects, withControlLock }),
    methods: { list: methods.list, change: methods.change, match: methods.match },
    roles,
    thinking, results, comparisons: { list: comparisons.list, change: comparisons.change }, candidates: { list: candidates.list },
    // 读目标和发布本机日志共用原队列锁，避免读到只追加编号文件、还没更新头文件的瞬间。
    goals: { list: () => withQueueLock(goals.list), change: body => withQueueLock(() => goals.change(body)) },
    standards: {
      read: standards.read, preview: standards.preview,
      save: body => withQueueLock(() => standards.save(body)),
      select: body => withQueueLock(() => standards.select(body)),
      trial: body => dispatchNow(body, {}, true),
      verify: standards.verify,
    },
    booked: { host: booked.host, remove: booked.remove, startNow: booked.startNow, tick: booked.tick },
    dispatchNow, enqueueTask, hostTask, moveQueueItem, deleteQueueItem,
    startPrecheck, getPrecheck, startAssigned, closeHosting, answerQuestion,
  };
}

export function createWorkbenchServer(options = {}) {
  const api = createWorkbenchApi(options);
  const publicDir = options.publicDir ?? PUBLIC_DIR;
  const arg = (pathname, re) => { const m = pathname.match(re); return m ? decodeURIComponent(m[1]) : null; };

  async function route(req, pathname, query) {
    const is = (method, p) => req.method === method && pathname === p;
    const json = () => readJsonBody(req);
    let id;
    if (is('GET', '/api/health')) return {};
    if (is('GET', '/api/state')) return api.getState();
    if (is('GET', '/api/handoff')) return { rows: api.handoff.list() };
    if (is('POST', '/api/handoff')) return api.handoff.change(await json());
    if (is('GET', '/api/roles')) return api.roles.list();
    if (is('POST', '/api/roles')) return api.roles.save(await json());
    if (is('POST', '/api/roles/one')) return { one: await api.roles.forOne((await json())?.picks) };
    if (is('GET', '/api/goals')) return api.goals.list();
    if (is('POST', '/api/goals')) return api.goals.change(await json());
    if (is('GET', '/api/methods')) return api.methods.list();
    if (is('POST', '/api/methods')) return api.methods.change(await json());
    if (is('POST', '/api/methods/match')) return api.methods.match(await json());
    if (is('GET', '/api/comparisons')) return api.comparisons.list();
    if (is('POST', '/api/comparisons')) return api.comparisons.change(await json());
    if (is('GET', '/api/candidates')) return api.candidates.list();
    if (is('GET', '/api/results')) return api.results.list(Number(query.get('days') ?? 7));
    if (is('POST', '/api/results')) return api.results.change(await json());
    if (is('GET', '/api/thinking')) return api.thinking.list();
    if (req.method === 'POST' && (id = arg(pathname, /^\/api\/thinking\/(prepare|inspect|record)$/))) return api.thinking[id](await json());
    if (is('GET', '/api/standards')) return api.standards.read();
    if (req.method === 'POST' && (id = arg(pathname, /^\/api\/standards\/(save|select|preview|trial|verify)$/))) return api.standards[id](await json());
    if (is('GET', '/api/ideas')) return api.getIdeas();
    if ((id = arg(pathname, /^\/api\/works\/([^/]+)$/))) {
      if (req.method === 'GET') return api.getWork(id);
      if (req.method === 'POST') return api.act(id, await json());
    }
    if (req.method === 'POST' && (id = arg(pathname, /^\/api\/works\/([^/]+)\/stop$/))) return api.stopWork(id, await json());
    if (is('POST', '/api/halt/clear')) return api.clearHalt(await json());
    if (req.method === 'POST' && (id = arg(pathname, /^\/api\/works\/([^/]+)\/open$/))) return api.openAskFile(id, await json());
    if (is('POST', '/api/files')) return api.saveFile(query.get('name'), await readBody(req, MAX_FILE_BYTES, '20MB'));
    if (is('POST', '/api/dispatch')) return api.fromIdea(await json(), body => api.dispatchNow(body));
    if (is('POST', '/api/host')) return api.hostTask(await json());
    if (is('POST', '/api/booked')) return api.fromIdea(await json(), body => api.booked.host(body));
    if (req.method === 'POST' && (id = arg(pathname, /^\/api\/booked\/([^/]+)\/start$/))) return api.booked.startNow(id);
    if (req.method === 'DELETE' && (id = arg(pathname, /^\/api\/booked\/([^/]+)$/))) return api.booked.remove(id);
    if (req.method === 'POST' && (id = arg(pathname, /^\/api\/queue\/([^/]+)\/move$/))) return api.moveQueueItem(id, await json());
    if (req.method === 'DELETE' && (id = arg(pathname, /^\/api\/queue\/([^/]+)$/))) return api.deleteQueueItem(id);
    if (is('POST', '/api/precheck')) return api.startPrecheck();
    if (is('GET', '/api/precheck')) return api.getPrecheck(query.get('runId'));
    if (is('POST', '/api/hosting/open')) return api.startAssigned(await json());
    if (is('POST', '/api/hosting/close')) return api.closeHosting();
    if (is('POST', '/api/questions/answer')) return api.answerQuestion(await json());
    throw new HttpError(404, 'API_NOT_FOUND', '接口不存在');
  }

  const reports = new Map([
    ['/candidates', async () => candidateHtml(await api.candidates.list())],
    ['/comparisons', async () => comparisonHtml(await api.comparisons.list())],
    ['/methods', async () => methodHtml(await api.methods.list())],
    ['/recovery', async () => recoveryHtml(await api.recovery())],
    ['/diagnosis', async () => diagnosisHtml(await api.diagnosis())],
  ]);
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      checkRequestOrigin(req, url.pathname === '/api/files' ? 'application/octet-stream' : 'application/json');
      if (reports.has(url.pathname) && req.method === 'GET') {
        const headers = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
          'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" };
        try {
          const html = await reports.get(url.pathname)();
          return res.writeHead(200, headers).end(html);
        } catch (err) {
          const status = err instanceof HttpError ? err.status : 500;
          return res.writeHead(status, headers).end('<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
            '<title>工作方法复盘</title><main role="alert"><h1>暂时无法核对工作方法</h1>' +
            '<p>本机记录未能读全。原任务不受影响。请稍后刷新，若仍无法读取，请保留原记录以便核对。</p></main></html>');
        }
      }
      if (url.pathname.startsWith('/api/')) {
        const data = await route(req, url.pathname, url.searchParams);
        // 真的新派、新排了一件是 201；同编号重试认出来的和其余都是 200
        return sendJson(res, data.deduplicated === false ? 201 : 200, { ok: true, ...data });
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        throw new HttpError(405, 'METHOD_NOT_ALLOWED', '不支持的请求方法');
      }
      await serveStatic(req, res, url.pathname, publicDir);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : { T3_TIMEOUT: 504, T3_EXEC_FAILED: 502, T3_DB_UNREADABLE: 502 }[err?.code] ?? 500;
      sendJson(res, status, { ok: false, error: { code: err?.code || 'INTERNAL_ERROR', message: err?.message || '服务内部错误' } });
    }
  });
  server.api = api;

  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.WORKBENCH_PORT || DEFAULT_PORT);
  const server = createWorkbenchServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(`NXT AIOS 工作台已启动：http://127.0.0.1:${port}`);
    // 只有成功监听正式端口的常驻工作台负责通知、复盘和巡视后的核查。
    if (port !== DEFAULT_PORT) return;
    const file = path.join(os.homedir(), 'Library/Application Support/personal-ai-os/workbench/watch.json');
    const tick = createWatch({ look: since => server.api.look(since), send: server.api.sendFeishu, file });
    const patrol = createPrPatrol();
    const check = () => {
      void server.api.booked.tick().catch(err => console.error(`约好的托管：${err.message}`));
      void tick();
      void server.api.results.daily().catch(() => console.error('自动复盘未完成'));
      patrol();
    };
    check();
    setInterval(check, 60_000);
  });
}
