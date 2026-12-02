// workflows/paios.ts 里 @paios-lib 段的同一份纯函数，供 tests/paios-lib.test.mjs 测试（两份文本必须一致，测试会比对）。
// @paios-lib-begin
// 纯函数：额度解析、检查结论归类、PR 归属核对等。scripts/paios-lib.mjs 里有同样的一份供测试用，两份文本必须一致（tests/paios-lib.test.mjs 会比对）。
// 没有仓库自带检查的仓库（完整仓库名，小写）。目前只有 postpane；其余仓库检查为「没有」时一律不合并。
const NO_CI_REPOS = ["natsukashii1997/postpane"];
const lowerRepo = (r) => String(r || "").toLowerCase();

// 额度失败原文里的恢复时间：绝对时刻（ISO、带 reset 的 10 位秒级时间戳），读不出返回 NaN
function parseResetAt(text) {
  const t = String(text || "");
  const iso = t.match(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?/);
  if (iso) {
    let s = iso[0].replace(" ", "T");
    if (!/(?:Z|[+-]\d{2}:?\d{2})$/.test(s)) s += "Z";
    const v = Date.parse(s);
    if (Number.isFinite(v)) return v;
  }
  const ep = t.match(/reset\w*[^0-9]{0,24}(\d{10})(?!\d)/i);
  return ep ? Number(ep[1]) * 1000 : NaN;
}
// 额度失败原文里的相对时长（retry in 30s、1h14m、2 days），没有返回 0
function parseDurationMs(text) {
  const t = String(text || "");
  const num = (re) => Number((t.match(re) || [0, 0])[1]);
  const d = num(/(\d+)\s*(?:d|days?|天)(?![a-z])/i);
  const h = num(/(\d+)\s*(?:h|hrs?|hours?|小时)(?![a-z])/i);
  const m = num(/(\d+)\s*(?:m|mins?|minutes?|分钟?)(?![a-z])/i);
  const s = num(/(\d+(?:\.\d+)?)\s*(?:s|secs?|seconds?|秒)(?![a-z])/i);
  return ((d * 24 + h) * 60 + m) * 60_000 + s * 1000;
}
// 失败原文 → { kind: none | short | exhausted, untilMs }。short 是短限流（只冷却对应秒数），exhausted 是额度耗尽
function parseQuota(reason, nowMs) {
  const t = String(reason || "");
  const exhaustedWord = /quota|usage limit|exhaust|额度|upgrade your/i.test(t);
  const limitWord = /rate.?limit|too many requests|\b429\b|限流/i.test(t);
  if (!exhaustedWord && !limitWord) return { kind: "none", untilMs: 0 };
  const abs = parseResetAt(t);
  const dur = parseDurationMs(t);
  let kind = exhaustedWord ? "exhausted" : "short";
  let untilMs;
  if (Number.isFinite(abs) && abs > nowMs) {
    untilMs = abs + 60_000;
    if (abs - nowMs > 600_000) kind = "exhausted";
  } else if (dur > 0) {
    if (dur > 600_000) kind = "exhausted";
    untilMs = nowMs + dur + (kind === "short" ? 5_000 : 300_000);
  } else {
    untilMs = nowMs + (kind === "short" ? 300_000 : 3_900_000);
  }
  return { kind, untilMs: Math.min(untilMs, nowMs + 7 * 86_400_000) };
}
// 两个恢复时间取更晚的（并发失败时只会往后推，不会被较旧的失败覆盖）
const laterIso = (a, b) => {
  const x = Date.parse(a || "");
  const y = Date.parse(b || "");
  if (!Number.isFinite(x)) return b;
  if (!Number.isFinite(y)) return a;
  return x >= y ? a : b;
};
// 等额度恢复的睡眠时长：单次最多 30 分钟（醒来重新看开关和额度），累计不超过 6 小时，也不超过截止时间
function boundWait(waitMs, nowMs, deadlineMs, waitedMs) {
  const left = 6 * 3_600_000 - waitedMs;
  const toDeadline = Number.isFinite(deadlineMs) ? deadlineMs - nowMs : Infinity;
  if (left <= 1000 || toDeadline <= 1000) return { ms: 0, giveUp: true };
  return { ms: Math.max(15_000, Math.min(waitMs, left, toDeadline, 30 * 60_000)), giveUp: false };
}

// 一个提交上的检查 → passing 通过 | failing 失败 | cancelled 取消 | pending 待定 | unknown 读取失败 | none 没有检查
// input: { ok: 两个接口都读成功且解析成功, runs: [{ s: status, c: conclusion }], status: { state, total } }
function classifyChecks(input) {
  const i = input || {};
  if (!i.ok) return "unknown";
  const runs = Array.isArray(i.runs) ? i.runs : [];
  const st = i.status || {};
  const total = Number(st.total || 0);
  const FAIL = ["failure", "timed_out", "action_required", "startup_failure", "stale"];
  if (runs.some((x) => x.s === "completed" && FAIL.includes(x.c)) || (total > 0 && (st.state === "failure" || st.state === "error"))) return "failing";
  if (runs.some((x) => x.s !== "completed") || (total > 0 && st.state === "pending")) return "pending";
  if (runs.some((x) => x.c === "cancelled")) return "cancelled";
  if (runs.length === 0 && total === 0) return "none";
  return runs.every((x) => ["success", "skipped", "neutral"].includes(x.c)) ? "passing" : "unknown";
}
// 合并后主干检查的第 i 次（从 0 起）读到的结论 → green | red | unknown（定了）| continue（接着等）
function mainDecision(state, i, repoFull) {
  if (state === "passing") return "green";
  if (state === "failing") return "red";
  if (state === "none") {
    if (i < 2) return "continue";
    return NO_CI_REPOS.includes(lowerRepo(repoFull)) ? "green" : "unknown";
  }
  return "continue";
}
// 合并前看 PR 检查：merge 可合并 | wait 还没有结论（检查可能还没登记）| stop 失败
function mergeGate(checks, repoFull) {
  if (checks === "passing") return "merge";
  if (checks === "none") return NO_CI_REPOS.includes(lowerRepo(repoFull)) ? "merge" : "wait";
  if (checks === "failing") return "stop";
  return "wait";
}

// PR 地址 → { full, short, num }
function parsePrUrl(url) {
  const m = String(url || "").match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/);
  return m ? { full: `${m[1]}/${m[2]}`, short: m[2], num: m[3] } : null;
}
// PR 归属核对：属于当前项目仓库、目标是 main、来源是预定分支、不是跨仓库来源。返回空字符串表示没问题
function prIdentity(info, repoFull, branch) {
  const i = info || {};
  const m = parsePrUrl(i.url);
  if (!m) return "PR 地址看不懂";
  if (lowerRepo(m.full) !== lowerRepo(repoFull)) return `PR 属于 ${m.full}，不是当前项目仓库 ${repoFull}`;
  if (i.baseRefName !== "main") return `PR 的目标分支是 ${i.baseRefName}，不是 main`;
  if (i.headRefName !== branch) return `PR 的来源分支是 ${i.headRefName}，不是预定的 ${branch}`;
  if (i.isCrossRepository) return "PR 来自别的仓库（跨仓库来源）";
  return "";
}
// git rev-list --parents -n 1 的输出 → 父提交数
const parentCount = (line) => Math.max(0, String(line || "").trim().split(/\s+/).filter(Boolean).length - 1);
// 退回一个合并提交的 git revert 参数：合并提交（多父）要指定主线父提交
const revertArgs = (sha, parents) => ["revert", "--no-edit", ...(parents > 1 ? ["-m", "1"] : []), sha];
// 审查方名单：排除所有改过这个 PR 的执行方
const independentReviewers = (order, touched) => order.filter((x) => !touched.includes(x));
// @paios-lib-end

export { NO_CI_REPOS, lowerRepo, parseResetAt, parseDurationMs, parseQuota, laterIso, boundWait, classifyChecks, mainDecision, mergeGate, parsePrUrl, prIdentity, parentCount, revertArgs, independentReviewers };
