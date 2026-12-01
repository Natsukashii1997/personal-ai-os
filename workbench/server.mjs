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

const IMPLEMENTERS = new Set(['claude', 'codex', 'antigravity']);
const WORKBENCH_WORKFLOWS = new Set(['paios-dev', 'paios-night']);
const TERMINAL_RUN_STATUSES = new Set(['completed', 'stopped', 'cancelled', 'failed', 'skipped']);
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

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

export function defaultRunT3(args, { timeout = T3_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    execFile('t3', args, { timeout, maxBuffer: T3_MAX_BUFFER, encoding: 'utf8' }, (err, stdout, stderr) => {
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

function parseJsonOutput(raw, label) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    // 某些 t3 子命令可能在 JSON 前后带日志行；只接受单行或尾部完整 JSON 数组/对象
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
  for (const step of steps || []) {
    if (step?.result && typeof step.result === 'object') {
      if (typeof step.result.prUrl === 'string' && pattern.test(step.result.prUrl)) {
        return step.result.prUrl.match(pattern)[0];
      }
    }
  }
  return null;
}

export function inferImplementer(run) {
  const fromResult = run?.result?.implementer;
  if (typeof fromResult === 'string' && IMPLEMENTERS.has(fromResult)) return fromResult;
  if (Array.isArray(run?.tags)) {
    for (const tag of run.tags) {
      if (IMPLEMENTERS.has(tag)) return tag;
    }
  }
  if (run?.workflow === 'paios-night') return 'night';
  return null;
}

export function isRunActive(run) {
  if (!run || typeof run !== 'object') return false;
  if (run.endedAt) return false;
  const status = String(run.status || '').toLowerCase();
  return !TERMINAL_RUN_STATUSES.has(status);
}

export function isWaitingOwnerRun(run) {
  return typeof run?.detail === 'string' && run.detail.startsWith('等常浩：');
}

export function normalizeQuestion(q) {
  const runId = String(q?.runId ?? q?.run ?? '');
  const wait = String(q?.wait ?? q?.name ?? q?.step ?? '');
  const title = String(q?.title ?? q?.prompt ?? q?.question ?? '等待确认的问题');
  const rawChoices = Array.isArray(q?.choices) ? q.choices : [];
  const choices = rawChoices.map(c => {
    if (typeof c === 'string') return { label: c, value: c };
    if (c && typeof c === 'object') {
      return { label: String(c.label ?? c.value ?? ''), value: String(c.value ?? c.label ?? '') };
    }
    return null;
  }).filter(c => c && c.value);
  return {
    runId,
    wait,
    workflow: String(q?.workflow ?? ''),
    kind: q?.kind ? String(q.kind) : null,
    title,
    choices,
    askedAt: q?.askedAt ?? q?.createdAt ?? q?.startedAt ?? null,
    data: q?.data ?? null,
  };
}

function summarizeRun(run) {
  const prUrl = extractPrUrl(run);
  const implementer = inferImplementer(run);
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
    isActive: isRunActive(run),
    isWaitingOwner: isWaitingOwnerRun(run),
  };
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
    'Content-Type': contentType,
    'Content-Length': buf.length,
    'Cache-Control': ext === '.html' ? 'no-store' : 'no-cache',
  };
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : buf);
}

export function createWorkbenchApi(options = {}) {
  const homeDir = options.homeDir ?? os.homedir();
  const runT3 = options.runT3 ?? defaultRunT3;
  const projectsPath = options.projectsPath ?? path.join(homeDir, 'Documents/ChatGPT/个人/work/digital-twin/projects.json');
  const personalAiOsPath = options.personalAiOsPath ?? path.join(homeDir, 'Documents/ChatGPT/个人/work/personal-ai-os');
  const dataDir = options.dataDir ?? path.join(homeDir, 'Library/Application Support/personal-ai-os');
  const now = options.now ?? (() => new Date());
  const randomHex = options.randomHex ?? ((bytes = 3) => crypto.randomBytes(bytes).toString('hex'));

  async function loadProjects() {
    const list = [];
    let warning = null;
    try {
      const raw = await fs.readFile(projectsPath, 'utf8');
      const parsed = JSON.parse(raw);
      const items = Array.isArray(parsed?.projects) ? parsed.projects : [];
      for (const p of items) {
        if (!p || typeof p !== 'object' || !p.path) continue;
        list.push({
          id: String(p.id || p.name || p.path),
          name: String(p.name || p.id || p.path),
          path: expandHome(String(p.path), homeDir),
          category: String(p.category || '活跃'),
          github: p.github ? String(p.github) : null,
          writeAllowed: p.write_allowed !== false,
        });
      }
    } catch (err) {
      warning = `读取项目名册失败（已保底保留 personal-ai-os）：${err.message}`;
    }

    const resolvedSelfPath = expandHome(personalAiOsPath, homeDir);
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
    const parsed = parseJsonOutput(stdout, 't3 workflow store list');
    return Array.isArray(parsed) ? parsed : [];
  }

  async function setStore(key, value) {
    await runT3(['workflow', 'store', 'set', key, JSON.stringify(value)]);
  }

  async function deleteStore(key) {
    await runT3(['workflow', 'store', 'delete', key]);
  }

  async function fetchAllRuns() {
    const { stdout } = await runT3(['workflow', 'list', '--json']);
    const parsed = parseJsonOutput(stdout, 't3 workflow list');
    return Array.isArray(parsed) ? parsed : [];
  }

  async function fetchQuestions() {
    const { stdout } = await runT3(['workflow', 'questions', '--json']);
    const parsed = parseJsonOutput(stdout, 't3 workflow questions');
    return Array.isArray(parsed) ? parsed.map(normalizeQuestion) : [];
  }

  async function getRunsData() {
    const [allRuns, questions] = await Promise.all([fetchAllRuns(), fetchQuestions()]);
    const runs = allRuns
      .filter(r => r && WORKBENCH_WORKFLOWS.has(r.workflow))
      .map(summarizeRun);
    const waitingRuns = allRuns
      .filter(r => r && typeof r.workflow === 'string' && r.workflow.startsWith('paios') && isWaitingOwnerRun(r))
      .map(summarizeRun);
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
    const run = {
      ...summarizeRun(parsed.run),
      prUrl: extractPrUrl(parsed.run, steps),
    };
    return { run, steps };
  }

  function extractQueueItems(entries) {
    return entries
      .filter(e => e && typeof e.key === 'string' && e.key.startsWith('paios/queue/'))
      .map(e => {
        const val = e.value && typeof e.value === 'object' ? e.value : {};
        const keyId = e.key.slice('paios/queue/'.length);
        return {
          key: e.key,
          id: String(val.id || keyId),
          project: String(val.project || ''),
          task: String(val.task || ''),
          implementer: IMPLEMENTERS.has(val.implementer) ? val.implementer : 'claude',
          addedAt: val.addedAt ?? null,
        };
      })
      .sort((a, b) => String(a.addedAt || a.id).localeCompare(String(b.addedAt || b.id)));
  }

  function extractAutoloop(entries) {
    const hit = entries.find(e => e && e.key === 'paios/autoloop');
    const val = hit?.value && typeof hit.value === 'object' ? hit.value : null;
    return {
      on: Boolean(val?.on),
      until: typeof val?.until === 'string' ? val.until : null,
      by: typeof val?.by === 'string' ? val.by : null,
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

  function validateTaskInput(body) {
    const task = typeof body?.task === 'string' ? body.task.trim() : '';
    if (!task) throw new HttpError(400, 'EMPTY_TASK', '请填写任务说明');
    if (task.length > 20_000) throw new HttpError(400, 'TASK_TOO_LONG', '任务说明不能超过 20000 字');

    const project = typeof body?.project === 'string' ? body.project.trim() : '';
    if (!isSafeAbsolutePath(project)) {
      throw new HttpError(400, 'INVALID_PROJECT', '请选择有效的项目路径');
    }

    const implementer = body?.implementer === undefined || body?.implementer === ''
      ? 'claude'
      : String(body.implementer);
    if (!IMPLEMENTERS.has(implementer)) {
      throw new HttpError(400, 'INVALID_IMPLEMENTER', '执行方只能选 Claude、Codex 或 Antigravity');
    }

    return { task, project, implementer };
  }

  async function dispatchNow(body) {
    const { task, project, implementer } = validateTaskInput(body);
    const id = generateTaskId(now(), randomHex(3));
    const key = `dev/${id}/`;
    const payload = { project, task, id, implementer, merge: true };
    const { stdout } = await runT3([
      'workflow', 'start', 'paios-dev',
      '--input', JSON.stringify(payload),
      '--key', key,
      '--json',
    ]);
    let run = null;
    try {
      run = parseJsonOutput(stdout, 't3 workflow start');
    } catch {
      run = null;
    }
    return { id, key, payload, run };
  }

  async function enqueueTask(body) {
    const { task, project, implementer } = validateTaskInput(body);
    const id = generateTaskId(now(), randomHex(3));
    const key = `paios/queue/${id}`;
    const item = {
      id,
      project,
      task,
      implementer,
      addedAt: now().toISOString(),
    };
    await setStore(key, item);
    return { key, item };
  }

  async function deleteQueueItem(id) {
    if (!/^[A-Za-z0-9-]+$/.test(id)) {
      throw new HttpError(400, 'INVALID_QUEUE_ID', '队列编号格式不正确');
    }
    await deleteStore(`paios/queue/${id}`);
    return { id, deleted: true };
  }

  async function getQueue() {
    const entries = await listStore('paios/queue/');
    return { items: extractQueueItems(entries) };
  }

  async function getAutoloop() {
    const entries = await listStore('paios/autoloop');
    return {
      autoloop: extractAutoloop(entries),
      defaultUntil: defaultAutoloopUntil(now()),
    };
  }

  async function setAutoloop(body) {
    if (typeof body?.on !== 'boolean') {
      throw new HttpError(400, 'INVALID_ON', '夜班开关状态必须是布尔值');
    }
    let until = null;
    if (body.on) {
      if (body.until === undefined || body.until === null || body.until === '') {
        until = defaultAutoloopUntil(now());
      } else {
        until = normalizeBeijingUntil(body.until);
        if (!until) throw new HttpError(400, 'INVALID_UNTIL', '结束时间格式不正确');
      }
    } else if (body.until) {
      until = normalizeBeijingUntil(body.until);
    }
    const value = { on: body.on, until, by: 'workbench' };
    await setStore('paios/autoloop', value);
    return { autoloop: value };
  }

  async function stopAll(body) {
    if (body?.confirm !== true) {
      throw new HttpError(400, 'CONFIRM_REQUIRED', '全部停止需要二次确认');
    }
    const autoloop = { on: false, until: null, by: 'workbench' };
    await setStore('paios/autoloop', autoloop);

    const allRuns = await fetchAllRuns();
    const targets = allRuns.filter(r => r && typeof r.workflow === 'string' && r.workflow.startsWith('paios') && isRunActive(r));

    const cancelled = [];
    const errors = [];
    for (const run of targets) {
      try {
        await runT3(['workflow', 'cancel', run.runId, '--reason', '工作台全部停止', '--json']);
        cancelled.push({ runId: run.runId, workflow: run.workflow, title: run.title || run.runId });
      } catch (err) {
        errors.push({ runId: run.runId, message: err.message });
      }
    }
    return { autoloop, cancelled, errors };
  }

  async function answerQuestion(body) {
    const runId = typeof body?.runId === 'string' ? body.runId.trim() : '';
    const wait = typeof body?.wait === 'string' ? body.wait.trim() : '';
    const choice = typeof body?.choice === 'string' ? body.choice.trim() : '';
    if (!/^[A-Za-z0-9_:-]{1,128}$/.test(runId)) {
      throw new HttpError(400, 'INVALID_RUN_ID', '运行编号格式不正确');
    }
    if (!wait || wait.length > 128) {
      throw new HttpError(400, 'INVALID_WAIT', '问题标识不正确');
    }
    if (!choice || choice.length > 1000) {
      throw new HttpError(400, 'INVALID_CHOICE', '请提供有效回答');
    }
    await runT3(['workflow', 'signal', '--run', runId, '--wait', wait, JSON.stringify({ choice })]);
    return { runId, wait, choice };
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

    const runs = runsRes
      .filter(r => r && WORKBENCH_WORKFLOWS.has(r.workflow))
      .map(summarizeRun);
    const waitingRuns = runsRes
      .filter(r => r && typeof r.workflow === 'string' && r.workflow.startsWith('paios') && isWaitingOwnerRun(r))
      .map(summarizeRun);

    return {
      serverTime: formatBeijingIso(currentNow),
      defaultUntil: defaultAutoloopUntil(currentNow),
      projects: projectsRes.projects,
      projectsWarning: projectsRes.warning,
      autoloop: extractAutoloop(storeRes),
      nightCurrent: extractNightCurrent(storeRes),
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
    deleteQueueItem,
    getAutoloop,
    setAutoloop,
    stopAll,
    answerQuestion,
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
          return sendJson(res, 201, { ok: true, ...data });
        }
        if (req.method === 'GET' && pathname === '/api/queue') {
          const data = await api.getQueue();
          return sendJson(res, 200, { ok: true, ...data });
        }
        if (req.method === 'POST' && pathname === '/api/queue') {
          const body = await readJsonBody(req);
          const data = await api.enqueueTask(body);
          return sendJson(res, 201, { ok: true, ...data });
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
        if (req.method === 'POST' && pathname === '/api/questions/answer') {
          const body = await readJsonBody(req);
          const data = await api.answerQuestion(body);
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
