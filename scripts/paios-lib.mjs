// workflows/paios.ts 里 @paios-lib 段的同一份纯函数，供 tests/paios-lib.test.mjs 测试（两份文本必须一致，测试会比对）。
// @paios-lib-begin
// 纯函数：额度解析、检查结论归类、PR 归属核对等。scripts/paios-lib.mjs 里有同样的一份供测试用，两份文本必须一致（tests/paios-lib.test.mjs 会比对）。
// 没有仓库自带检查的仓库（完整仓库名，小写）。目前只有 postpane；其余仓库检查为「没有」时一律不合并。
const NO_CI_REPOS = ["natsukashii1997/postpane"];
const lowerRepo = (r) => String(r || "").toLowerCase();
// 合并走哪条路（#37，digital-twin#489：常浩 12-07 定所有项目默认交合并执行器）：executor 交 ~/.hermes 的合并执行器，
// 它判不覆盖的照常停下等常浩；self 只给没有 CI 的仓库（NO_CI_REPOS），由本工作流自己合
const mergeRoute = (repoFull) => (NO_CI_REPOS.includes(lowerRepo(repoFull)) ? "self" : "executor");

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

// ───── 分步推进（paios-task）和指派模式夜班的纯函数 ─────
const MAX_STEPS = 8; // 一件任务最多几步（不含被调整掉的）
const MAX_ADJUST = 3; // 做完一步后最多调整几次剩余步骤
// 拆解结果校验：opts.startN 是新步骤的起始序号（1 起），opts.existing 是已有的有效步骤数。
// raw: [{ title, goal, acceptance, dependsOn: [序号] }]，依赖只能指向序号更小的步骤。返回 { ok, why, steps }
function validateSteps(raw, opts) {
  const o = opts || {};
  const startN = o.startN || 1;
  const existing = o.existing || 0;
  if (!Array.isArray(raw) || raw.length === 0) return { ok: false, why: "没有拆出任何步骤", steps: [] };
  if (existing + raw.length > MAX_STEPS) return { ok: false, why: `总步数 ${existing + raw.length} 超过上限 ${MAX_STEPS}`, steps: [] };
  const steps = [];
  for (let i = 0; i < raw.length; i++) {
    const s = raw[i] || {};
    const n = startN + i;
    const title = String(s.title || "").trim();
    const acceptance = String(s.acceptance || "").trim();
    if (!title) return { ok: false, why: `第 ${n} 步没有标题`, steps: [] };
    if (!acceptance) return { ok: false, why: `第 ${n} 步没有写验收`, steps: [] };
    const deps = Array.isArray(s.dependsOn) ? s.dependsOn : [];
    for (const d of deps) {
      if (!Number.isInteger(d) || d < 1 || d >= n) return { ok: false, why: `第 ${n} 步的依赖 ${d} 不是更早的步骤`, steps: [] };
    }
    steps.push({ n, title, goal: String(s.goal || "").trim(), acceptance, dependsOn: [...new Set(deps)].sort((a, b) => a - b) });
  }
  return { ok: true, why: "", steps };
}
// 步骤状态：pending 还没做 | done 已合并 | waiting 等常浩 | parked 放一边 | skipped 依赖的步骤没做成而跳过 | replaced 被调整掉
// 取下一步：依赖了 waiting / parked / skipped 的步骤标成 skipped，其余按序取第一个依赖都 done 的 pending。返回 { steps（新数组）, next }
function nextStep(steps) {
  const out = steps.map((s) => ({ ...s }));
  const byN = new Map(out.map((s) => [s.n, s]));
  for (const s of out) {
    if (s.status !== "pending") continue;
    const bad = s.dependsOn.map((d) => byN.get(d)).find((d) => d && ["waiting", "parked", "skipped"].includes(d.status));
    if (bad) { s.status = "skipped"; s.reason = `依赖的第 ${bad.n} 步（${bad.title}）没做成`; continue; }
    if (s.dependsOn.every((d) => (byN.get(d) || {}).status === "done")) return { steps: out, next: s };
  }
  return { steps: out, next: null };
}
// 做完一步后调整剩余步骤：剩下还没做的 pending 全部换成 raw，序号接在已有步骤后面。返回 { ok, why, steps }
function applyAdjust(steps, raw, adjustsUsed) {
  if (adjustsUsed >= MAX_ADJUST) return { ok: false, why: `调整次数已用完（上限 ${MAX_ADJUST}）`, steps };
  const kept = steps.map((s) => (s.status === "pending" ? { ...s, status: "replaced", reason: "被调整掉" } : { ...s }));
  const live = kept.filter((s) => s.status !== "replaced").length;
  const v = validateSteps(raw, { startN: kept.length + 1, existing: live });
  if (!v.ok) return { ok: false, why: v.why, steps };
  const live2 = new Set(kept.filter((s) => s.status !== "replaced").map((s) => s.n));
  for (const s of v.steps) {
    const gone = s.dependsOn.find((d) => !live2.has(d) && d <= kept.length);
    if (gone) return { ok: false, why: `新步骤 ${s.n} 依赖了已被调整掉的第 ${gone} 步`, steps };
    live2.add(s.n);
  }
  return { ok: true, why: "", steps: [...kept, ...v.steps.map((s) => ({ ...s, status: "pending", prUrl: "", merged: "", reason: "" }))] };
}
// 给 paios-dev 的本步任务说明：总任务 + 已完成步骤摘要 + 本步验收
function composeStepTask(total, steps, step, answers) {
  const done = steps.filter((s) => s.status === "done");
  const lines = [
    `## 总任务（分步推进，你只做其中的第 ${step.n} 步）`,
    total,
    "",
    "## 已完成的步骤",
    ...(done.length ? done.map((s) => `- 第 ${s.n} 步「${s.title}」：${s.merged || "已合并"}${s.prUrl ? `（${s.prUrl}）` : ""}`) : ["- （还没有）"]),
    "",
    `## 本步：第 ${step.n} 步「${step.title}」`,
    step.goal ? `目标：${step.goal}` : "",
    `验收：${step.acceptance}`,
    "",
    "只做这一步，别的步骤另有 PR，不要提前做；PR 正文写明这是第几步、验收怎么满足的。",
  ];
  if (answers) lines.push("", "## 常浩的答复", answers);
  return lines.filter((l, i, a) => !(l === "" && a[i - 1] === "")).join("\n");
}
// 拆解后还没答复的问题（只有硬清单和要常浩本人定的事）：挡整件、没写受影响步骤或写错的，整件等常浩（返回 whole: true）；
// 否则把受影响的步骤标成 waiting，依赖它们的步骤之后会被 nextStep 跳过。返回 { whole, steps（新数组）, blockers }
function applyPlanQuestions(steps, qs) {
  const out = steps.map((s) => ({ ...s }));
  const byN = new Map(out.map((s) => [s.n, s]));
  const blockers = [];
  let whole = out.length === 0;
  for (const x of qs || []) {
    const line = `${x.q}（推荐：${x.recommendation}）`;
    blockers.push(line);
    const ns = Array.isArray(x.steps) ? x.steps : [];
    if (x.blocksAll || ns.length === 0 || ns.some((n) => !byN.has(n))) { whole = true; continue; }
    for (const n of ns) Object.assign(byN.get(n), { status: "waiting", reason: `要常浩先定：${line}` });
  }
  return { whole, steps: out, blockers };
}
// 指派队列的顺序：order 小的先做，没有 order 的排最后，再按加入时间、编号
function sortQueue(items) {
  const num = (x) => (typeof x.order === "number" && Number.isFinite(x.order) ? x.order : Infinity);
  return [...items].sort((a, b) => (num(a) === num(b) ? 0 : num(a) < num(b) ? -1 : 1) || String(a.addedAt || "").localeCompare(String(b.addedAt || "")) || String(a.id).localeCompare(String(b.id)));
}
// 一件指派任务做完后的总状态。进度员判定整件已做完而跳过的步骤（notNeeded）不算没做成
function taskOutcome(steps) {
  const live = steps.filter((s) => s.status !== "replaced" && !s.notNeeded);
  if (live.length > 0 && live.every((s) => s.status === "done")) return "done";
  if (live.some((s) => s.status === "waiting")) return "waiting-owner";
  return "parked";
}
// 指派模式的早报文本。input: { date, startedAt, endedAt（已格式化的字符串）, items, haltReason, ends: [字符串], early: 是否提前做完 }
// items: [{ id, title, kind: dev | task, status: merged | waiting-owner | parked | skipped, prUrl, reason, steps, decisions, blockers }]
function assignedReport(input) {
  const i = input;
  const tag = { merged: "做完", "waiting-owner": "等你", parked: "放一边", skipped: "没开始" };
  const lines = [`夜班报告 ${i.date}（指派模式，${i.startedAt} 到 ${i.endedAt}）`];
  if (i.early) lines.push("提前做完：队列里的任务都做完了，时间没到就收工，没有去做待办。");
  if (i.haltReason) lines.push(`⚠ 这一班中途停班：${i.haltReason}。停班后没有再合并，请先看主干状态。`);
  if (!i.items.length) lines.push("今晚没有做任何任务：" + (i.ends || []).join("；") + "。");
  const decisions = [];
  const blockers = [];
  for (const it of i.items) {
    lines.push(`· ${tag[it.status] || it.status}｜${it.title || it.id}${it.prUrl ? ` ${it.prUrl}` : ""}${it.reason ? `｜${String(it.reason).slice(0, 160)}` : ""}`);
    if (it.kind === "task" && Array.isArray(it.steps)) {
      const live = it.steps.filter((s) => s.status !== "replaced");
      const done = live.filter((s) => s.status === "done").length;
      lines.push(`  拆成 ${live.length} 步，做完 ${done} 步：`);
      for (const s of live) {
        const st = { done: "已合并", waiting: "等你", parked: "放一边", skipped: "跳过", pending: "没开始" }[s.status] || s.status;
        lines.push(`  ${s.n}. ${s.title}：${st}${s.prUrl ? ` ${s.prUrl}` : ""}${s.reason ? `｜${String(s.reason).slice(0, 120)}` : ""}`);
      }
    }
    for (const d of it.decisions || []) decisions.push(`${it.title || it.id}：${d}`);
    for (const b of it.blockers || []) blockers.push(`${it.title || it.id}：${b}`);
    if (it.status === "waiting-owner" && it.reason) blockers.push(`${it.title || it.id}：${String(it.reason).slice(0, 160)}`);
  }
  lines.push(decisions.length ? "代你定的事：" : "代你定的事：没有。", ...decisions.map((d) => `  · ${d}`));
  lines.push(blockers.length ? "卡在哪：" : "卡在哪：没有。", ...blockers.map((b) => `  · ${b}`));
  const waiting = i.items.some((x) => x.status === "waiting-owner");
  const parked = i.items.some((x) => x.status === "parked" || x.status === "skipped");
  lines.push(`下一步建议：${waiting ? "先回工作台处理「等你」的事。" : parked ? "看一下放一边的原因，决定重做还是改任务。" : "无需动作。"}`);
  return lines.join("\n");
}
// 从文本里取第一个 PR 链接：仓库名只认字母数字和 . _ -，链接紧贴中文或标点也不会多吞
const prLink = (s) => (s.match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/) ?? [""])[0];
// @paios-lib-end

export { prLink, NO_CI_REPOS, lowerRepo, mergeRoute, parseResetAt, parseDurationMs, parseQuota, laterIso, boundWait, classifyChecks, mainDecision, mergeGate, parsePrUrl, prIdentity, parentCount, revertArgs, independentReviewers, MAX_STEPS, MAX_ADJUST, validateSteps, nextStep, applyAdjust, composeStepTask, sortQueue, taskOutcome, applyPlanQuestions, assignedReport };
