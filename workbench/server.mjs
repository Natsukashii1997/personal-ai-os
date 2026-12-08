// Personal AI OS 本地工作台服务端（仅监听 127.0.0.1:4317，零外部依赖，通过 execFile 调用 t3 命令行）
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  defaultAutoloopUntil,
  formatBeijingDateTime,
  formatBeijingIso,
  generateTaskId,
  normalizeBeijingUntil,
} from './time.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

export const DEFAULT_PORT = 4317;
export const DEFAULT_HOST = '127.0.0.1';
const MAX_BODY_BYTES = 64 * 1024;
const T3_TIMEOUT_MS = 15_000;
const T3_MAX_BUFFER = 8 * 1024 * 1024;
const MAX_ENRICH_RUNS = 20;

const IMPLEMENTERS = new Set(['claude', 'codex', 'antigravity']);
// 派单可选的两条工作流（docs/接口约定.md 第 5 节）：一次做完 = paios-dev，分步推进 = paios-task
export const WORKFLOW_BY_KIND = { dev: 'paios-dev', task: 'paios-task' };
const PRECHECK_WORKFLOW = 'paios-precheck-assigned';
const MAX_ANSWER_LENGTH = 2_000;
const IMPL_FALLBACK = { claude: 'antigravity', antigravity: 'claude', codex: 'claude' };
const REVIEW_ORDER = ['codex', 'claude', 'antigravity'];
const WORKBENCH_WORKFLOWS = new Set(['paios-dev', 'paios-task', 'paios-night']);
const TERMINAL_RUN_STATUSES = new Set(['completed', 'stopped', 'cancelled', 'failed', 'skipped']);
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const STOP_ALL_MAX_ROUNDS = 3;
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

export function extractPrUrl(run, steps = []) {
  const pattern = /https:\/\/github\.com\/[^\s"'<>()]+\/pull\/\d+/;
  if (run?.result && typeof run.result === 'object') {
    if (typeof run.result.prUrl === 'string' && pattern.test(run.result.prUrl)) {
      return run.result.prUrl.match(pattern)[0];
    }
    const serialized = JSON.stringify(run.result);
    const hit = serialized.match(pattern);
    if (hit) return hit[0];
  }
  if (typeof run?.detail === 'string') {
    const hit = run.detail.match(pattern);
    if (hit) return hit[0];
  }
  // 从已完成或进行中的步骤里找 PR（倒序优先拿最新的 fix/impl 输出）
  for (let i = (steps || []).length - 1; i >= 0; i -= 1) {
    const step = steps[i];
    if (step?.result && typeof step.result === 'object') {
      if (typeof step.result.prUrl === 'string' && pattern.test(step.result.prUrl)) {
        return step.result.prUrl.match(pattern)[0];
      }
      const serialized = JSON.stringify(step.result);
      const hit = serialized.match(pattern);
      if (hit) return hit[0];
    }
    if (typeof step?.said === 'string') {
      const hit = step.said.match(pattern);
      if (hit) return hit[0];
    }
  }
  return null;
}

function extractStepNameFromDetail(detail) {
  if (typeof detail !== 'string') return '';
  const trimmed = detail.trim();
  const match = trimmed.match(/^(?:agent|step|pullRequest|wait)\s+([^\s]+)$/);
  return match ? match[1] : trimmed;
}

function parseStepResult(step) {
  let result = step?.result;
  if (typeof result === 'string') {
    try { result = JSON.parse(result); } catch { result = null; }
  }
  return result && typeof result === 'object' ? result : null;
}

// paios-dev 第 3 版起，每一棒按可用名单试：先记 `<棒>-avail-<n>` 步骤（结果里 avail 是这次可用的执行方，额度没恢复的已跳过），
// 再跑 `<棒>-<i>`，第 i 个就是 avail[i]（第 5 版起结果里有 who，同序号的那个步骤直接给出）。棒名是 impl、review-<轮>、fix-<轮>（workflows/paios.ts 的 tryAgents）。
// 旧版本运行用 impl / impl-fallback / review-<轮> / review-<轮>-fallback / fix-<轮>，不走这里。
export function agentForStep(stepName, steps = []) {
  // paios-task 的拆解（plan、重新拆解 plan-2）和进度员（prog-<k>）也按可用名单换家
  const m = typeof stepName === 'string' ? stepName.match(/^(impl|review-\d+|fix-\d+|plan|plan-2|prog-\d+)-(\d+)$/) : null;
  if (!m) return null;
  let avail = null;
  let exact = null; // 第 5 版起：同序号的 `<棒>-avail-<n>` 步骤结果里直接写了这一次派给谁（who）
  for (const s of steps || []) {
    if (!s || typeof s.name !== 'string' || !s.name.startsWith(`${m[1]}-avail-`) || s.status !== 'completed') continue;
    const r = parseStepResult(s);
    if (s.name === `${m[1]}-avail-${m[2]}` && typeof r?.who === 'string') exact = r.who;
    if (Array.isArray(r?.avail)) avail = r.avail;
  }
  const who = exact !== null ? exact : avail ? avail[Number(m[2])] : null;
  return IMPLEMENTERS.has(who) ? who : null;
}

// 第 3 版：实现这一棒最后跑的那一步（impl-0 失败才会有 impl-1）
function lastImplAgent(steps = []) {
  let who = null;
  for (const s of steps || []) {
    if (s && typeof s.name === 'string' && /^impl-\d+$/.test(s.name)) who = agentForStep(s.name, steps) || who;
  }
  return who;
}

export function inferBaseImplementer(run) {
  if (Array.isArray(run?.tags)) {
    for (const tag of run.tags) {
      if (IMPLEMENTERS.has(tag)) return tag;
    }
  }
  const fromResult = run?.result?.implementer;
  if (typeof fromResult === 'string' && IMPLEMENTERS.has(fromResult)) return fromResult;
  if (run?.workflow === 'paios-night') return 'night';
  return null;
}

export function inferActualImplementer(run, steps = []) {
  const fromResult = run?.result?.implementer;
  if (typeof fromResult === 'string' && IMPLEMENTERS.has(fromResult)) return fromResult;
  const base = inferBaseImplementer(run);
  if (!base || base === 'night') return base;
  const v3Impl = lastImplAgent(steps);
  if (v3Impl) return v3Impl;
  const usedFallback = (steps || []).some(s => s && s.name === 'impl-fallback')
    || extractStepNameFromDetail(run?.detail) === 'impl-fallback';
  return usedFallback ? (IMPL_FALLBACK[base] || base) : base;
}

export function inferCurrentActor(run, steps = []) {
  if (run?.workflow === 'paios-night') return 'night';
  const base = inferBaseImplementer(run);
  if (!base) return null;
  const actualImpl = inferActualImplementer(run, steps) || base;
  const reviewers = REVIEW_ORDER.filter(r => r !== actualImpl);

  const runningStep = (steps || []).find(s => s && (s.status === 'running' || s.status === 'waiting'));
  const stepName = runningStep?.name || (isRunActive(run) ? extractStepNameFromDetail(run?.detail) : '');

  if (stepName) {
    const v3Agent = agentForStep(stepName, steps);
    if (v3Agent) return v3Agent;
    if (stepName === 'impl') return base;
    if (stepName === 'impl-fallback') return IMPL_FALLBACK[base] || base;
    if (/^fix-\d+$/.test(stepName)) return actualImpl;
    if (/^review-\d+-fallback$/.test(stepName)) return reviewers[1] || reviewers[0] || actualImpl;
    if (/^review-\d+$/.test(stepName)) return reviewers[0] || actualImpl;
    if (stepName === 'checks' || stepName === 'merge' || stepName === 'merge-executor' || stepName === 'merged') {
      return 'system';
    }
  }

  return actualImpl;
}

export function isRunActive(run) {
  if (!run || typeof run !== 'object') return false;
  if (run.endedAt) return false;
  const status = String(run.status || '').toLowerCase();
  return !TERMINAL_RUN_STATUSES.has(status);
}

export function isActivePaiosRun(run) {
  return Boolean(run) && typeof run.workflow === 'string' && run.workflow.startsWith('paios') && isRunActive(run);
}

// 夜班运行的标题是「夜班 <日期>（到 YYYY-MM-DD HH:MM）」（workflows/paios.ts），结束时间以开班时写进标题的为准
export function parseNightUntilFromTitle(title) {
  const m = typeof title === 'string' ? title.match(/到 (\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2})/) : null;
  return m ? `${m[1]}T${m[2]}:${m[3]}:00+08:00` : null;
}

export function isWaitingOwnerRun(run) {
  return typeof run?.detail === 'string' && run.detail.startsWith('等常浩：');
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

function summarizeRun(run, steps = []) {
  const prUrl = extractPrUrl(run, steps);
  const implementer = inferActualImplementer(run, steps);
  const currentActor = inferCurrentActor(run, steps);
  const runningStep = (steps || []).find(s => s && (s.status === 'running' || s.status === 'waiting'));
  return {
    runId: run.runId,
    workflow: run.workflow,
    title: run.title || run.runId,
    status: run.status || 'unknown',
    detail: run.detail ?? null,
    result: run.result ?? null,
    tags: Array.isArray(run.tags) ? run.tags : [],
    startedAt: run.startedAt ?? null,
    updatedAt: run.updatedAt ?? null,
    endedAt: run.endedAt ?? null,
    pauses: Number(run.pauses ?? 0),
    prUrl,
    implementer,
    currentActor,
    activeStep: runningStep?.name ?? null,
    isActive: isRunActive(run),
    isWaitingOwner: isWaitingOwnerRun(run),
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

// 预检结果的「版本」：这件任务预检键里问题列表和改动边界的哈希（不含 answeredAt，开班写已答标记不会让版本变）
// 页面展示哪一版，开班就只认这一版；预检期间结果被改写了就不一致，要求重新预检。
// 边界也算进去：问题没变、边界被改写了，常浩确认的就不是夜班要守的那一份（没有边界的旧记录仍只按问题算，版本号不变）
export function precheckVersion(rawValue) {
  const row = rawValue && typeof rawValue === 'object' && !Array.isArray(rawValue) ? rawValue : {};
  const qs = row.questions;
  if (qs === undefined) return null;
  const basis = row.boundary === undefined ? JSON.stringify(qs) : JSON.stringify({ questions: qs, boundary: row.boundary });
  return crypto.createHash('sha1').update(basis).digest('hex').slice(0, 16);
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

export function checkRequestOrigin(req) {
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
    if (!contentType.toLowerCase().startsWith('application/json')) {
      throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', '写入请求必须使用 application/json');
    }
  }
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) {
      throw new HttpError(413, 'PAYLOAD_TOO_LARGE', '请求内容超出 64KB 限制');
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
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

export function createWorkbenchApi(options = {}) {
  const homeDir = options.homeDir ?? os.homedir();
  const runT3 = options.runT3 ?? ((args) => defaultRunT3(args, { t3Bin: options.t3Bin, baseDir: options.t3BaseDir }));
  const projectsPath = options.projectsPath ?? path.join(homeDir, 'Documents/ChatGPT/个人/work/digital-twin/projects.json');
  const personalAiOsPath = options.personalAiOsPath ?? path.join(homeDir, 'Documents/ChatGPT/个人/work/personal-ai-os');
  const dataDir = options.dataDir ?? path.join(homeDir, 'Library/Application Support/personal-ai-os');
  const now = options.now ?? (() => new Date());
  const randomHex = options.randomHex ?? ((bytes = 3) => crypto.randomBytes(bytes).toString('hex'));

  // 串行协调今晚队列的写入（入队、调顺序、开班写答复），避免并发改 order 互相覆盖
  let queueChain = Promise.resolve();
  function withQueueLock(fn) {
    const run = queueChain.then(fn, fn);
    queueChain = run.then(() => {}, () => {});
    return run;
  }

  // 串行协调夜班开关与全部停止的写入，防止先发出的开启请求在停止之后覆盖开关
  let controlChain = Promise.resolve();
  let stopGeneration = 0;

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

  async function fetchRunStepsSafe(runId) {
    try {
      return await fetchRunSteps(runId);
    } catch {
      return [];
    }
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

  async function enrichRuns(rawRuns) {
    const targetRuns = rawRuns.filter(r => r && WORKBENCH_WORKFLOWS.has(r.workflow));
    const stepMap = new Map();
    const toEnrich = targetRuns
      .filter(r => r.workflow === 'paios-dev' && (isRunActive(r) || !extractPrUrl(r)))
      .slice(0, MAX_ENRICH_RUNS);

    await Promise.all(toEnrich.map(async r => {
      const steps = await fetchRunStepsSafe(r.runId);
      stepMap.set(r.runId, steps);
    }));

    return targetRuns.map(r => summarizeRun(r, stepMap.get(r.runId) || []));
  }

  async function getRunsData() {
    const [allRuns, questions] = await Promise.all([fetchAllRuns(), fetchQuestions()]);
    const runs = await enrichRuns(allRuns);
    const waitingRuns = allRuns
      .filter(r => r && typeof r.workflow === 'string' && r.workflow.startsWith('paios') && isWaitingOwnerRun(r))
      .map(r => {
        const enriched = runs.find(x => x.runId === r.runId);
        return enriched || summarizeRun(r);
      });
    return { runs, waitingRuns, questions };
  }

  async function getRunDetail(runId) {
    if (!/^[A-Za-z0-9_:-]{1,128}$/.test(runId)) {
      throw new HttpError(400, 'INVALID_RUN_ID', '运行编号格式不正确');
    }
    const { stdout } = await runT3(['workflow', 'show', runId, '--json']);
    const parsed = parseJsonOutput(stdout, 't3 workflow show');
    if (!parsed || typeof parsed !== 'object' || !parsed.run) {
      throw new HttpError(404, 'RUN_NOT_FOUND', '未找到对应的工作流运行');
    }
    const steps = Array.isArray(parsed.steps) ? parsed.steps : [];
    const run = summarizeRun(parsed.run, steps);
    return { run, steps };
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

  // paios/precheck/<队列编号> = { questions: [{ q, recommendation, drop? }], answeredAt?, boundary? }（docs/接口约定.md 第 5.3 节）
  // drop：按推荐答这条问题就是「今晚不做这件」，开班时把它移出队列；boundary：改动边界，开班时连同答复一起写进队列项
  function extractPrecheck(entries) {
    const out = {};
    for (const e of entries) {
      if (!e || typeof e.key !== 'string' || !e.key.startsWith('paios/precheck/')) continue;
      const val = e.value && typeof e.value === 'object' && !Array.isArray(e.value) ? e.value : {};
      const questions = (Array.isArray(val.questions) ? val.questions : [])
        .filter(x => x && typeof x.q === 'string' && x.q.trim())
        .map(x => ({ q: x.q, recommendation: typeof x.recommendation === 'string' ? x.recommendation : '', ...(x.drop === true ? { drop: true } : {}) }));
      out[e.key.slice('paios/precheck/'.length)] = {
        questions,
        answeredAt: typeof val.answeredAt === 'string' ? val.answeredAt : null,
        ...(val.boundary && typeof val.boundary === 'object' && !Array.isArray(val.boundary) ? { boundary: val.boundary } : {}),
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
    // on 是存的原值（关开关、全部停止都按它回读）；active 是开关是否还生效：开着且没过结束时间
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

  function extractNightCurrent(entries) {
    const hit = entries.find(e => e && e.key === 'paios/night/current');
    if (!hit?.value || typeof hit.value !== 'object') return null;
    return {
      runId: hit.value.runId ? String(hit.value.runId) : null,
      startedAt: hit.value.startedAt ? String(hit.value.startedAt) : null,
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

    const implementer = body?.implementer === undefined || body?.implementer === ''
      ? 'claude'
      : String(body.implementer);
    if (!IMPLEMENTERS.has(implementer)) {
      throw new HttpError(400, 'INVALID_IMPLEMENTER', '执行方只能选 Claude、Codex 或 Antigravity');
    }

    const workflow = body?.workflow === undefined || body?.workflow === '' ? 'dev' : String(body.workflow);
    if (!WORKFLOW_BY_KIND[workflow]) {
      throw new HttpError(400, 'INVALID_WORKFLOW', '工作流只能选「一次做完」或「分步推进」');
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

    return { task, project: matched.path, implementer, workflow, id, clientSuppliedId };
  }

  // 白天「现在做」：常浩在场，autoloop:false，遇到要定的事工作流用提问停下，在「等你」里答
  async function dispatchNow(body) {
    const { task, project, implementer, workflow, id, clientSuppliedId } = await validateTaskInput(body);
    const workflowName = WORKFLOW_BY_KIND[workflow];
    const key = `${workflow}/${id}/`;
    const payload = workflow === 'dev'
      ? { project, task, id, implementer, merge: true, autoloop: false }
      : { project, task, id, implementer, autoloop: false };

    if (clientSuppliedId) {
      const existingRuns = await fetchAllRuns();
      const dup = existingRuns.find(r => r && r.workflow === workflowName && (
        r.idempotencyKey === key
        || (typeof r.title === 'string' && (r.title === id || r.title.startsWith(`${id} `)))
      ));
      if (dup) {
        return { id, key, payload, run: dup, deduplicated: true };
      }
    }

    const { stdout } = await runT3([
      'workflow', 'start', workflowName,
      '--input', JSON.stringify(payload),
      '--key', key,
      '--json',
    ]);
    let run = null;
    try {
      run = unwrapStartedRun(parseJsonOutput(stdout, 't3 workflow start'));
    } catch {
      run = null;
    }
    if (!run || !run.runId) {
      // 回包里没有运行编号：不知道有没有真的启动，不报成功；页面保留原任务和重试编号，重试时会按编号回读去重
      throw new HttpError(502, 'DISPATCH_NO_RUN', `启动后没有拿到运行编号，不能确认任务已启动（编号 ${id}）：请到 T3 看一眼，没有的话点「现在做」重试`);
    }
    return { id, key, payload, run, deduplicated: false, workflow };
  }

  async function enqueueTask(body) {
    const { task, project, implementer, workflow, id } = await validateTaskInput(body);
    const key = `paios/queue/${id}`;

    return withQueueLock(async () => {
      // 指派模式下，开关开着、或夜班运行还没结束时，夜班每轮都会重读队列，
      // 新加的任务没有经过预检就可能被领走：一律拒绝。测试模式（mode 缺省或 backlog）照旧。
      // 「还没结束」看 T3 里 paios-night 运行的真实状态，不看 paios/night/current：夜班被取消时跳过末尾清理，那个标记会一直留着
      const gate = await listStore('paios/');
      const loop = extractRawAutoloop(gate);
      if (loop && loop.mode === 'assigned' && (extractAutoloop(gate).active || getActiveNight(await fetchAllRuns()))) {
        throw new HttpError(409, 'ASSIGNED_OPEN', '今晚的指派班还没结束，明天白天再加，或用「现在做」');
      }
      // 写入前回读，重试同一编号时避免重复写入
      const entries = await listStore('paios/queue/');
      const hit = entries.find(e => e && e.key === key);
      if (hit && hit.value && typeof hit.value === 'object') {
        const ex = hit.value;
        const same = ex.project === project && ex.task === task
          && (ex.implementer || 'claude') === implementer
          && (ex.workflow || 'dev') === workflow;
        if (same) {
          return { key, item: ex, deduplicated: true };
        }
        throw new HttpError(409, 'ID_CONFLICT', '该任务编号已被另一条队列任务占用，请刷新后重试');
      }

      // 排在队尾。升级前留下的队列项没有 order（排序时它们排在有 order 的后面）：先按当前顺序给它们依次补上，再让新任务排在最后
      const current = extractQueueItems(entries);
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
        addedAt: now().toISOString(),
      };
      await setStore(key, item);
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

  // 睡前预检：启动 paios-precheck-assigned（docs/接口约定.md 第 5.5 节），结果写在 paios/precheck/<队列编号>
  // 本机 T3 对没注册的工作流回 `No workflow named <名字> is registered.`（实测 `t3 workflow start` 对不存在的名字）；只认这一句且名字对得上
  function isWorkflowMissingError(err, name) {
    const text = `${err?.message || ''}\n${err?.stderr || ''}\n${err?.stdout || ''}`;
    const m = text.match(/No workflow named (\S+) is registered/);
    return Boolean(m) && m[1] === name;
  }

  const UNREGISTERED_TTL_MS = 12 * 60 * 60 * 1000;
  // 指派开班的结束时间至少留这么久：定时检查 5 分钟一次，再留 1 分钟给检查本身和开夜班
  const MIN_ASSIGNED_WINDOW_MS = 6 * 60 * 1000;
  let unregisteredSeen = null;
  const idsKey = ids => [...ids].sort().join('+');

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
      const { stdout } = await runT3([
        'workflow', 'start', PRECHECK_WORKFLOW,
        '--input', JSON.stringify({ ids }),
        '--key', key,
        '--json',
      ]);
      run = unwrapStartedRun(parseJsonOutput(stdout, 't3 workflow start'));
    } catch (err) {
      if (isWorkflowMissingError(err, PRECHECK_WORKFLOW)) {
        // 预检工作流还没装上：按已有的 paios/precheck/<id> 读结果，页面写明「预检还没上线」
        // 服务端自己看到「没注册」才记下：开班的回退只认这条记录（按队列编号集合），不信页面传来的声明
        unregisteredSeen = { key: idsKey(ids), at: now().getTime() };
        return { available: false, message: '预检还没上线', ids, results: pickPrecheck(entries, ids), versions: pickVersions(entries, ids) };
      }
      throw err;
    }
    const runId = run ? String(run.runId || '') : '';
    if (!runId) throw new HttpError(502, 'PRECHECK_NO_RUN', '启动预检后没有拿到运行编号，请到 T3 检查');
    return { available: true, runId, ids, run: summarizeRun({ ...run, runId }) };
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
      run = summarizeRun(parsed.run);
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
  async function startAssigned(body) {
    if (body?.until !== undefined && body?.until !== null && body?.until !== '' && !normalizeBeijingUntil(body.until)) {
      throw new HttpError(400, 'INVALID_UNTIL', '结束时间格式不正确');
    }
    const rawAnswers = body?.answers && typeof body.answers === 'object' && !Array.isArray(body.answers) ? body.answers : {};

    const requestStopGen = stopGeneration;
    return withControlLock(() => withQueueLock(async () => {
      if (stopGeneration > requestStopGen) {
        throw new HttpError(409, 'CONTROL_SUPERSEDED', '已触发全部停止，本次开班已取消');
      }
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
      // 指派模式开班就是现在开始：丢掉测试模式留下的开班时间（from），否则 from 在以后时夜班要等到那时才开，甚至晚于结束时间永远不开
      const { from: _staleFrom, ...opened } = buildAutoloopValue(extractRawAutoloop(entries), { on: true, until: body?.until });
      const value = { ...opened, mode: 'assigned' };
      const untilMs = new Date(value.until).getTime();
      const nightRuns = allRuns.filter(r => r && r.workflow === 'paios-night');
      const early = assignedWindowProblem(untilMs, now().getTime(), nightRuns);
      if (early) throw early;

      // 本批队列每一件都要有预检结果（没问题也要有一条空记录）；没有就是没预检过或预检没跑完，不能开班
      const noResult = items.filter(it => !prechecks[it.id]);
      if (noResult.length) {
        throw new HttpError(409, 'PRECHECK_MISSING', `还有 ${noResult.length} 件任务没有预检结果（${noResult.slice(0, 2).map(it => String(it.task).split('\n')[0].slice(0, 20)).join('、')}）：预检没跑完或没跑过，请先点「重新预检」`);
      }

      // 开班绑定页面展示的那一批预检：运行必须是预检工作流、已成功结束；每件任务预检键现在的版本必须和页面展示的一致。
      // 没有运行号只允许「预检还没上线」的回退（页面声明），同样要求版本一致。
      const pre = body?.precheck && typeof body.precheck === 'object' && !Array.isArray(body.precheck) ? body.precheck : null;
      if (!pre) throw new HttpError(409, 'PRECHECK_REQUIRED', '开班要先预检：请点「预检」，跑完再开班');
      if (pre.runId) {
        const runId = String(pre.runId);
        if (!/^[A-Za-z0-9_:-]{1,128}$/.test(runId)) throw new HttpError(400, 'INVALID_RUN_ID', '运行编号格式不正确');
        const { stdout } = await runT3(['workflow', 'show', runId, '--json']);
        const shown = parseJsonOutput(stdout, 't3 workflow show')?.run;
        if (!shown || shown.workflow !== PRECHECK_WORKFLOW) {
          throw new HttpError(409, 'PRECHECK_RUN_INVALID', '页面带来的预检运行不是预检工作流的运行，请重新预检');
        }
        if (String(shown.status).toLowerCase() !== 'completed') {
          throw new HttpError(409, 'PRECHECK_NOT_DONE', '这次预检没有成功跑完（还在跑、失败或被取消），不能开班：请点「重新预检」');
        }
        // 预检运行的结果 { checked: [{ id, questions }] } 要覆盖当前队列每一件，否则没被这次预检看过的任务可能只是留着旧记录
        const checked = new Set((Array.isArray(shown.result?.checked) ? shown.result.checked : []).map(c => String(c?.id)));
        if (items.some(it => !checked.has(it.id))) {
          throw new HttpError(409, 'PRECHECK_QUEUE_CHANGED', '队列和预检时不一样，请重新预检');
        }
      } else {
        // 没有运行号：只有服务端自己启动预检时确认过「预检工作流没装」、且队列没变，才能按已有结果回退
        const seen = unregisteredSeen;
        if (!seen || seen.key !== idsKey(items.map(it => it.id)) || now().getTime() - seen.at > UNREGISTERED_TTL_MS) {
          throw new HttpError(409, 'PRECHECK_REQUIRED', '开班要先预检：请点「预检」，跑完再开班');
        }
      }
      const pageVersions = pre.versions && typeof pre.versions === 'object' && !Array.isArray(pre.versions) ? pre.versions : {};
      const stale = items.filter(it => pageVersions[it.id] !== precheckVersion(precheckRaw.get(`paios/precheck/${it.id}`)));
      if (stale.length) {
        throw new HttpError(409, 'PRECHECK_STALE', `${stale.length} 件任务的预检结果和页面上看到的不一样（预检期间被更新了）：请点「重新预检」，确认后再开班`);
      }

      // 每件任务：预检列出、还没答过的问题都要有答复；推荐以预检写的为准，不信页面传来的
      // 开班快照：这一版预检的改动边界、预检运行号、版本号和答复写进同一个队列项，夜班只读队列项（预检键以后被改写也不影响这一班）
      const answerWrites = [];
      const markWrites = [];
      const unanswered = [];
      const dropped = []; // 按推荐答了「从今晚队列移除」的任务：结构化的「今晚不做」，开班时真的移除
      for (const it of items) {
        const pc = prechecks[it.id];
        const snapshot = pc.boundary
          ? { boundary: pc.boundary, precheckRun: pre.runId ? String(pre.runId) : null, precheckVersion: precheckVersion(precheckRaw.get(`paios/precheck/${it.id}`)) }
          : {};
        const snapJson = JSON.stringify(snapshot.boundary ?? null);
        const snapOk = v => !pc.boundary || (JSON.stringify(v?.boundary ?? null) === snapJson && v?.precheckVersion === snapshot.precheckVersion);
        if (pc.questions.length === 0 || pc.answeredAt) {
          if (pc.boundary) answerWrites.push({ key: it.key, value: { ...rawByKey.get(it.key), ...snapshot }, check: snapOk });
          continue;
        }
        const given = Array.isArray(rawAnswers[it.id]) ? rawAnswers[it.id] : [];
        const rows = [];
        let drop = false;
        for (const q of pc.questions) {
          const a = given.find(x => x && x.q === q.q);
          let answer = '';
          if (a?.choice === 'recommend') answer = `按推荐：${q.recommendation || '（预检没写推荐，按最合理的做）'}`;
          else if (a?.choice === 'custom' && typeof a.text === 'string' && a.text.trim()) answer = a.text.trim().slice(0, MAX_ANSWER_LENGTH);
          if (!answer) unanswered.push(q.q);
          if (q.drop && a?.choice === 'recommend') drop = true;
          rows.push({ q: q.q, answer });
        }
        if (drop && rows.every(r => r.answer)) { dropped.push(it); continue; }
        if (rows.every(r => r.answer)) {
          // 同一任务重新预检后，历次答过的决定都要留着；同一个问题以最新的答复为准
          const merged = mergePrecheckAnswers(rawByKey.get(it.key)?.answerRows, it.answers, rows);
          const text = composePrecheckAnswers(merged);
          const rowsJson = JSON.stringify(merged);
          // answers 是夜班读的字符串；answerRows 是工作台自己留的结构化问答，下次合并用，不靠拆字符串
          answerWrites.push({ key: it.key, value: { ...rawByKey.get(it.key), answers: text, answerRows: merged, ...snapshot }, check: v => v?.answers === text && JSON.stringify(v?.answerRows) === rowsJson && snapOk(v) });
          const pk = `paios/precheck/${it.id}`;
          const answeredAt = now().toISOString();
          markWrites.push({ key: pk, value: { ...precheckRaw.get(pk), answeredAt }, check: v => v?.answeredAt === answeredAt });
        }
      }
      if (unanswered.length) {
        throw new HttpError(409, 'PRECHECK_UNANSWERED', `还有 ${unanswered.length} 个预检问题没答：${unanswered.slice(0, 2).join('；')}`);
      }

      // 先执行「今晚不做」：把这些任务移出队列并回读确认。队列因此空了就不开班
      if (dropped.length) {
        for (const it of dropped) await deleteStore(it.key);
        const left = new Set((await listStore('paios/')).map(e => e.key));
        if (dropped.some(it => left.has(it.key))) {
          throw new HttpError(502, 'START_UNVERIFIED', '回读发现要移除的任务还在今晚队列里，夜班开关没有打开，请刷新后重试或到 T3 检查');
        }
        if (dropped.length === items.length) {
          throw new HttpError(409, 'QUEUE_ALL_DROPPED', `按你的答复，${dropped.length} 件任务都已从今晚队列移除，没有可做的任务，没有开班`);
        }
      }

      // 分三步写，每步回读确认再往下：答复 → 标「已答」→ 打开开关。任何一步没写成，后面的都不写
      const writeVerified = async (list) => {
        for (const w of list) await setStore(w.key, w.value);
        if (!list.length) return;
        const byKey = new Map((await listStore('paios/')).map(e => [e.key, e.value]));
        if (list.some(w => !w.check(byKey.get(w.key)))) {
          throw new HttpError(502, 'START_UNVERIFIED', '回读发现预检答复没写成功，夜班开关没有打开，请刷新后重试或到 T3 检查');
        }
      };
      await writeVerified(answerWrites);
      await writeVerified(markWrites);
      if (stopGeneration > requestStopGen) {
        throw new HttpError(409, 'CONTROL_SUPERSEDED', '已触发全部停止，本次开班已取消');
      }
      // 开关一写上定时检查就可能开班：写之前按这一刻再核一次时间窗口（前面写答复可能花掉了时间），不够就不写
      const late = assignedWindowProblem(untilMs, now().getTime(), nightRuns);
      if (late) throw late;
      await setStore('paios/autoloop', value);

      const sw = extractRawAutoloop(await listStore('paios/'));
      if (!sw || sw.on !== true || sw.mode !== 'assigned' || sw.until !== value.until) {
        throw new HttpError(502, 'START_UNVERIFIED', '回读发现开班没写成功，请刷新后重试或到 T3 检查');
      }
      if (stopGeneration > requestStopGen) {
        throw new HttpError(409, 'CONTROL_SUPERSEDED', '已触发全部停止，本次开班已取消');
      }
      return { autoloop: sw, answered: markWrites.map(w => w.key.slice('paios/precheck/'.length)), dropped: dropped.map(it => it.id), verified: true };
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
    if (q.choices.length && !q.choices.some(c => c.value === choice)) {
      throw new HttpError(400, 'INVALID_CHOICE', '答复不在这个问题的可选项里');
    }
    if (choice === '换个做法' && !reason) {
      throw new HttpError(400, 'REASON_REQUIRED', '选「换个做法」要写一句具体怎么做');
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
      throw new HttpError(409, 'QUEUE_ITEM_STARTED', '这条今晚的夜班已经开始做了，移除不了；要停下请用「全部停止」或到 T3 取消对应的运行');
    }

    await deleteStore(key);

    // 回读：键确实没了；同时再看一次夜班，防止删除的同一刻这条刚好被开工
    const remaining = await listStore(key);
    if (remaining.some(e => e && e.key === key)) {
      throw new HttpError(502, 'QUEUE_DELETE_UNVERIFIED', '回读发现这条仍在今晚队列里，请重试或到 T3 检查');
    }
    const startedAfter = await findStartedNight(nights, id);
    if (startedAfter) {
      throw new HttpError(409, 'QUEUE_ITEM_STARTED', '已从队列里删掉，但删除的同一刻夜班刚好开始做这条，它会继续做完；要停下请用「全部停止」或到 T3 取消对应的运行');
    }
    return { id, deleted: true, verified: true };
  }

  async function getQueue() {
    const entries = await listStore('paios/queue/');
    return { items: extractQueueItems(entries) };
  }

  async function getAutoloop() {
    const entries = await listStore('paios/autoloop');
    const nightActive = getActiveNight(await fetchAllRuns());
    return {
      autoloop: extractAutoloop(entries),
      defaultUntil: defaultAutoloopUntil(now()),
      nightActive,
    };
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

  async function setAutoloop(body) {
    if (typeof body?.on !== 'boolean') {
      throw new HttpError(400, 'INVALID_ON', '夜班开关状态必须是布尔值');
    }
    if (body.until !== undefined && body.until !== null && body.until !== '') {
      if (!normalizeBeijingUntil(body.until)) {
        throw new HttpError(400, 'INVALID_UNTIL', '结束时间格式不正确');
      }
    }

    const requestStopGen = stopGeneration;
    return withControlLock(async () => {
      if (body.on && stopGeneration > requestStopGen) {
        throw new HttpError(409, 'CONTROL_SUPERSEDED', '已触发全部停止，本次开启夜班已取消');
      }
      const existingEntries = await listStore('paios/autoloop');
      const existing = extractRawAutoloop(existingEntries);
      // 指派模式下这里写 on:true 只能是给还生效的开关改结束时间；从关着或已过期打开，必须走开班（先预检）。
      // 页面上次读到的状态可能已经过时（另一页关了开关、跨过了结束时间），以存的值为准：先拦，再查运行列表，写入前再核一次
      const needsPrecheck = () => body.on && existing?.mode === 'assigned' && !extractAutoloop(existingEntries).active;
      if (needsPrecheck()) {
        throw new HttpError(409, 'ASSIGNED_NEEDS_PRECHECK', '指派模式开班要先预检：点夜班开关走开班流程');
      }
      // 关开关不看运行列表、不改结束时间：读不到运行列表时也要关得掉
      if (!body.on) {
        const value = buildAutoloopValue(existing, { on: false, until: undefined });
        await setStore('paios/autoloop', value);
        return { autoloop: value };
      }
      const nightActive = getActiveNight(await fetchAllRuns());
      if (needsPrecheck()) {
        throw new HttpError(409, 'ASSIGNED_NEEDS_PRECHECK', '指派模式开班要先预检：点夜班开关走开班流程');
      }
      let until = body.until;
      if (nightActive) {
        // 这一班按开班时定的结束时间跑，中途改开关里的 until 不会生效，不能让页面显示「已生效」
        const lockedUntil = nightActive.until ?? (typeof existing?.until === 'string' ? existing.until : null);
        const hasUntil = until !== undefined && until !== null && until !== '';
        if (hasUntil && (!lockedUntil || Date.parse(normalizeBeijingUntil(until)) !== Date.parse(lockedUntil))) {
          throw new HttpError(409, 'NIGHT_UNTIL_LOCKED', `夜班正在进行，这一班按开班时定的结束时间${lockedUntil ? `（北京时间 ${formatBeijingDateTime(lockedUntil)}）` : ''}收工，中途改不了；要提前收工请关掉开关`);
        }
        until = undefined;
      }
      const value = buildAutoloopValue(existing, { on: body.on, until });
      await setStore('paios/autoloop', value);
      if (body.on && stopGeneration > requestStopGen) {
        throw new HttpError(409, 'CONTROL_SUPERSEDED', '已触发全部停止，本次开启夜班已取消');
      }
      return { autoloop: value, nightActive };
    });
  }

  async function stopAll(body) {
    if (body?.confirm !== true) {
      throw new HttpError(400, 'CONFIRM_REQUIRED', '全部停止需要二次确认');
    }
    // 立即抬升代次，拦截在途或排队中的开启夜班请求
    stopGeneration += 1;

    return withControlLock(async () => {
      const existingEntries = await listStore('paios/autoloop');
      const existing = extractRawAutoloop(existingEntries);
      const nextAutoloop = buildAutoloopValue(existing, { on: false, until: undefined });
      await setStore('paios/autoloop', nextAutoloop);

      // 每轮重新列出全部在跑的 paios 运行再取消：两次查询之间新起的运行（例如夜班刚派出的子任务）也要停
      const cancelled = [];
      const errors = [];
      const cancelledIds = new Set();
      for (let round = 0; round < STOP_ALL_MAX_ROUNDS; round += 1) {
        const active = (await fetchAllRuns()).filter(isActivePaiosRun);
        if (active.length === 0) break;
        for (const run of active) {
          try {
            await runT3(['workflow', 'cancel', run.runId, '--reason', '工作台全部停止', '--json']);
            if (!cancelledIds.has(run.runId)) {
              cancelledIds.add(run.runId);
              cancelled.push({ runId: run.runId, workflow: run.workflow, title: run.title || run.runId });
            }
          } catch (err) {
            errors.push({ runId: run.runId, message: err.message });
          }
        }
      }

      // 回读确认：开关已关闭，且全部 paios 运行（不只是第一次列出的那些）都已停止
      const verifiedStore = await listStore('paios/autoloop');
      const verifiedAutoloop = extractAutoloop(verifiedStore);
      if (verifiedAutoloop.on !== false) {
        throw new HttpError(502, 'STOP_ALL_INCOMPLETE', '回读发现夜班开关仍未关闭，请重试或到 T3 检查');
      }

      const stillActive = (await fetchAllRuns()).filter(isActivePaiosRun);
      if (stillActive.length > 0) {
        const detailParts = [`${stillActive.length} 条运行回读仍在进行中（${stillActive.slice(0, 3).map(r => r.title || r.runId).join('、')}）`];
        if (errors.length > 0) detailParts.push(`${errors.length} 次取消命令失败`);
        throw new HttpError(502, 'STOP_ALL_INCOMPLETE', `全部停止未完全生效：${detailParts.join('，')}，请到 T3 检查`);
      }

      return { autoloop: verifiedAutoloop, cancelled, errors, verified: true };
    });
  }

  async function listDateFiles(dir) {
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      return entries
        .filter(e => e.isFile() && /^\d{4}-\d{2}-\d{2}\.json$/.test(e.name))
        .map(e => e.name.slice(0, 10))
        .sort((a, b) => b.localeCompare(a));
    } catch {
      return [];
    }
  }

  async function readJsonFileSafe(filePath) {
    try {
      const text = await fs.readFile(filePath, 'utf8');
      return { status: 'ready', data: JSON.parse(text), error: null };
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return { status: 'missing', data: null, error: null };
      }
      return { status: 'error', data: null, error: `文件读取失败：${err.message}` };
    }
  }

  async function getReportData(requestedDate = null) {
    const reportsDir = path.join(dataDir, 'reports');
    const verifyDir = path.join(dataDir, 'verify');

    if (requestedDate !== null && requestedDate !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(requestedDate)) {
      throw new HttpError(400, 'INVALID_DATE', '日期格式必须为 YYYY-MM-DD');
    }

    const reportDates = await listDateFiles(reportsDir);
    const verifyDates = await listDateFiles(verifyDir);
    const allDates = Array.from(new Set([...reportDates, ...verifyDates])).sort((a, b) => b.localeCompare(a));
    const date = requestedDate || reportDates[0] || verifyDates[0] || null;

    if (!date) {
      return {
        date: null,
        dates: [],
        report: null,
        reportStatus: 'missing',
        reportError: null,
        verify: null,
        verifyStatus: 'missing',
        verifyError: null,
      };
    }

    const [rep, ver] = await Promise.all([
      readJsonFileSafe(path.join(reportsDir, `${date}.json`)),
      readJsonFileSafe(path.join(verifyDir, `${date}.json`)),
    ]);

    return {
      date,
      dates: allDates,
      report: rep.data,
      reportStatus: rep.status,
      reportError: rep.error,
      verify: ver.data,
      verifyStatus: ver.status,
      verifyError: ver.error,
    };
  }

  async function getOverview(requestedDate = null) {
    const errors = {};
    const currentNow = now();

    const [projectsRes, runsRes, storeRes, questionsRes, reportRes] = await Promise.all([
      loadProjects().catch(err => { errors.projects = err.message; return { projects: [], warning: err.message }; }),
      fetchAllRuns().catch(err => { errors.runs = err.message; return []; }),
      listStore('paios/').catch(err => { errors.store = err.message; return []; }),
      fetchQuestions().catch(err => { errors.questions = err.message; return []; }),
      getReportData(requestedDate).catch(err => {
        errors.reports = err.message;
        return { date: null, dates: [], report: null, reportStatus: 'error', reportError: err.message, verify: null, verifyStatus: 'missing', verifyError: null };
      }),
    ]);

    const runs = await enrichRuns(runsRes);
    const waitingRuns = runsRes
      .filter(r => r && typeof r.workflow === 'string' && r.workflow.startsWith('paios') && isWaitingOwnerRun(r))
      .map(r => runs.find(x => x.runId === r.runId) || summarizeRun(r));

    return {
      serverTime: formatBeijingIso(currentNow),
      defaultUntil: defaultAutoloopUntil(currentNow),
      projects: projectsRes.projects,
      projectsWarning: projectsRes.warning,
      autoloop: extractAutoloop(storeRes),
      precheck: extractPrecheck(storeRes),
      // 运行已结束（含被取消）时标记可能残留，不算夜班在做；运行列表读不到时状态不明，按「还在做」处理，页面继续拦住入队
      nightCurrent: errors.runs
        ? { ...(extractNightCurrent(storeRes) || {}), unknown: true }
        : (getActiveNight(runsRes) ? extractNightCurrent(storeRes) : null),
      nightActive: getActiveNight(runsRes),
      queue: extractQueueItems(storeRes),
      runs,
      waitingRuns,
      questions: questionsRes,
      reportData: reportRes,
      errors,
    };
  }

  return {
    loadProjects,
    getOverview,
    getRunsData,
    getRunDetail,
    dispatchNow,
    getQueue,
    enqueueTask,
    moveQueueItem,
    deleteQueueItem,
    startPrecheck,
    getPrecheck,
    startAssigned,
    answerQuestion,
    getAutoloop,
    setAutoloop,
    stopAll,
    getReportData,
  };
}

export function createWorkbenchServer(options = {}) {
  const api = createWorkbenchApi(options);
  const publicDir = options.publicDir ?? PUBLIC_DIR;

  const server = http.createServer(async (req, res) => {
    try {
      checkRequestOrigin(req);
      const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      const { pathname, searchParams } = url;

      if (pathname.startsWith('/api/')) {
        if (req.method === 'GET' && pathname === '/api/health') {
          return sendJson(res, 200, { ok: true });
        }
        if (req.method === 'GET' && pathname === '/api/projects') {
          const data = await api.loadProjects();
          return sendJson(res, 200, { ok: true, ...data });
        }
        if (req.method === 'GET' && pathname === '/api/overview') {
          const date = searchParams.get('date');
          const data = await api.getOverview(date);
          return sendJson(res, 200, { ok: true, ...data });
        }
        if (req.method === 'GET' && pathname === '/api/runs') {
          const data = await api.getRunsData();
          return sendJson(res, 200, { ok: true, ...data });
        }
        const runMatch = pathname.match(/^\/api\/runs\/([^/]+)$/);
        if (req.method === 'GET' && runMatch) {
          const data = await api.getRunDetail(decodeURIComponent(runMatch[1]));
          return sendJson(res, 200, { ok: true, ...data });
        }
        if (req.method === 'POST' && pathname === '/api/dispatch') {
          const body = await readJsonBody(req);
          const data = await api.dispatchNow(body);
          return sendJson(res, data.deduplicated ? 200 : 201, { ok: true, ...data });
        }
        if (req.method === 'GET' && pathname === '/api/queue') {
          const data = await api.getQueue();
          return sendJson(res, 200, { ok: true, ...data });
        }
        if (req.method === 'POST' && pathname === '/api/queue') {
          const body = await readJsonBody(req);
          const data = await api.enqueueTask(body);
          return sendJson(res, data.deduplicated ? 200 : 201, { ok: true, ...data });
        }
        const moveMatch = pathname.match(/^\/api\/queue\/([^/]+)\/move$/);
        if (req.method === 'POST' && moveMatch) {
          const body = await readJsonBody(req);
          const data = await api.moveQueueItem(decodeURIComponent(moveMatch[1]), body);
          return sendJson(res, 200, { ok: true, ...data });
        }
        if (req.method === 'POST' && pathname === '/api/precheck') {
          const data = await api.startPrecheck();
          return sendJson(res, 200, { ok: true, ...data });
        }
        if (req.method === 'GET' && pathname === '/api/precheck') {
          const data = await api.getPrecheck(searchParams.get('runId'));
          return sendJson(res, 200, { ok: true, ...data });
        }
        if (req.method === 'POST' && pathname === '/api/autoloop/start') {
          const body = await readJsonBody(req);
          const data = await api.startAssigned(body);
          return sendJson(res, 200, { ok: true, ...data });
        }
        if (req.method === 'POST' && pathname === '/api/questions/answer') {
          const body = await readJsonBody(req);
          const data = await api.answerQuestion(body);
          return sendJson(res, 200, { ok: true, ...data });
        }
        const queueMatch = pathname.match(/^\/api\/queue\/([^/]+)$/);
        if (req.method === 'DELETE' && queueMatch) {
          const data = await api.deleteQueueItem(decodeURIComponent(queueMatch[1]));
          return sendJson(res, 200, { ok: true, ...data });
        }
        if (req.method === 'GET' && pathname === '/api/autoloop') {
          const data = await api.getAutoloop();
          return sendJson(res, 200, { ok: true, ...data });
        }
        if (req.method === 'POST' && pathname === '/api/autoloop') {
          const body = await readJsonBody(req);
          const data = await api.setAutoloop(body);
          return sendJson(res, 200, { ok: true, ...data });
        }
        if (req.method === 'POST' && pathname === '/api/stop-all') {
          const body = await readJsonBody(req);
          const data = await api.stopAll(body);
          return sendJson(res, 200, { ok: true, ...data });
        }
        if (req.method === 'GET' && pathname === '/api/reports') {
          const date = searchParams.get('date');
          const data = await api.getReportData(date);
          return sendJson(res, 200, { ok: true, ...data });
        }
        throw new HttpError(404, 'API_NOT_FOUND', '接口不存在');
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        throw new HttpError(405, 'METHOD_NOT_ALLOWED', '不支持的请求方法');
      }
      await serveStatic(req, res, pathname, publicDir);
    } catch (err) {
      if (err instanceof HttpError) {
        return sendJson(res, err.status, { ok: false, error: { code: err.code, message: err.message } });
      }
      const status = err?.code === 'T3_TIMEOUT' ? 504 : err?.code === 'T3_EXEC_FAILED' ? 502 : 500;
      const code = err?.code || 'INTERNAL_ERROR';
      const message = err?.message || '服务内部错误';
      sendJson(res, status, { ok: false, error: { code, message } });
    }
  });

  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.WORKBENCH_PORT || DEFAULT_PORT);
  const server = createWorkbenchServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(`Personal AI OS 工作台已启动：http://127.0.0.1:${port}`);
  });
}
