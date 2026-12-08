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

// ───── 分步推进（paios-task）和指派模式夜班的纯函数 ─────
const MAX_STEPS = 8; // 一件任务最多几步（不含被调整掉的）
const MAX_ADJUST = 3; // 做完一步后最多调整几次剩余步骤
const MAX_FIXES = 2; // 一个 PR 审查不通过最多返修几次
const MAX_FIXES_BLOCKER = 4; // 后面有步骤等着它合并的那一步，多给几轮返修（它卡住，后面全做不了）
// 拆解结果校验：opts.startN 是新步骤的起始序号（1 起），opts.existing 是已有的有效步骤数。
// raw: [{ title, goal, acceptance, dependsOn: [序号], kind? }]，依赖只能指向序号更小的步骤。返回 { ok, why, steps }
// kind：prep 是准备类（只产出文档、截图、调研，不改产品），别的步骤对它是软依赖——它结束了就能接着做，不要求它合并；其余都是 change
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
    steps.push({ n, title, goal: String(s.goal || "").trim(), acceptance, dependsOn: [...new Set(deps)].sort((a, b) => a - b), kind: s.kind === "prep" ? "prep" : "change" });
  }
  return { ok: true, why: "", steps };
}
// 拆解结果里要让拆解员重拆一次的毛病（步骤不合格、问题没写清挡哪几步、什么都没拆出来）。返回每条一句的数组，空数组表示没问题
function planProblems(rawSteps, qs) {
  const raw = Array.isArray(rawSteps) ? rawSteps : [];
  const out = [];
  if (raw.length === 0) {
    if (!(qs || []).some((x) => x && x.blocksAll)) out.push("没有拆出任何步骤，也没有用 blocksAll 为 true 的问题说明原因");
    return out;
  }
  const v = validateSteps(raw, { startN: 1, existing: 0 });
  if (!v.ok) out.push(`步骤不合格：${v.why}`);
  (qs || []).forEach((x, i) => {
    if (!x || x.blocksAll) return;
    const ns = Array.isArray(x.steps) ? x.steps : [];
    if (ns.length === 0 || ns.some((n) => !Number.isInteger(n) || n < 1 || n > raw.length)) {
      out.push(`第 ${i + 1} 个问题「${String(x.q || "").slice(0, 40)}」没写清挡哪几步：steps 要写 1 到 ${raw.length} 之间的序号；整件都得等才把 blocksAll 写 true`);
    }
  });
  return out;
}
// 步骤状态：pending 还没做 | done 已合并 | waiting 等常浩 | parked 放一边 | skipped 依赖的步骤没做成而跳过 | replaced 被调整掉
// 取下一步：真依赖（依赖的是 change 步骤）里有 waiting / parked / skipped 的标成 skipped；软依赖（依赖的是 prep 步骤）只要它已经结束就算满足。
// 其余按序取第一个依赖都满足的 pending。返回 { steps（新数组）, next }
function nextStep(steps) {
  const out = steps.map((s) => ({ ...s }));
  const byN = new Map(out.map((s) => [s.n, s]));
  for (const s of out) {
    if (s.status !== "pending") continue;
    const deps = s.dependsOn.map((d) => byN.get(d)).filter(Boolean);
    const bad = deps.find((d) => d.kind !== "prep" && ["waiting", "parked", "skipped"].includes(d.status));
    if (bad) { s.status = "skipped"; s.reason = `依赖的第 ${bad.n} 步（${bad.title}）没做成`; continue; }
    if (deps.length === s.dependsOn.length && deps.every((d) => (d.kind === "prep" ? d.status !== "pending" : d.status === "done"))) return { steps: out, next: s };
  }
  return { steps: out, next: null };
}
// paios-dev 的停止原因归类：owner 等常浩 | review 返修用完仍没过审 | agent 执行方失败或额度 | checks 检查没过 | plan 拆解阶段就要常浩先定 | other
function stopKind(reason) {
  const t = String(reason || "");
  if (t.startsWith("要常浩先定")) return "plan";
  if (t.startsWith("等常浩")) return "owner";
  if (/返修 \d+ 次仍未通过审查|审查和返修用完/.test(t)) return "review";
  if (/实现失败|审查失败|返修失败|没有独立的审查方|没有开出 PR/.test(t)) return "agent";
  if (/检查/.test(t)) return "checks";
  return "other";
}
// 步骤标题去掉括号里的补充说明、空白和标点（「……（严守已定规格版）」和原标题是同一件事）
const normTitle = (t) => String(t || "").replace(/[（(【\[][^（(【\[）)】\]]*[）)】\]]/g, "").replace(/[\s\p{P}\p{S}]/gu, "").toLowerCase();
// 两个标题是不是同一件事：去掉补充说明后相同，或一个包含另一个。只按字面判，句式相近的不同页面（工程页优化 / 数据页优化）不算
function sameWork(a, b) {
  const x = normTitle(a);
  const y = normTitle(b);
  if (!x || !y) return false;
  return x === y || (Math.min(x.length, y.length) >= 4 && (x.includes(y) || y.includes(x)));
}
// 现在还能不能调整剩余步骤：次数用完、或同一类原因已经让两步没做成（熔断，12-08 同一步重做了 4 遍）就不能。返回原因，空字符串表示可以
function adjustBlock(steps, adjustsUsed) {
  if (adjustsUsed >= MAX_ADJUST) return `调整次数已用完（上限 ${MAX_ADJUST}）`;
  const label = { owner: "要常浩本人定", review: "返修用完仍没过审", agent: "执行方失败", checks: "检查没通过", other: "其他原因放一边" };
  const count = {};
  for (const s of steps) {
    if (s.status !== "waiting" && s.status !== "parked") continue;
    const k = stopKind(s.reason);
    if (k === "plan") continue;
    count[k] = (count[k] || 0) + 1;
    if (count[k] >= 2) return `同一类原因（${label[k]}）已经让 ${count[k]} 步没做成，不再调整计划，照原计划把还能做的做完`;
  }
  return "";
}
// 还没开始的步骤：pending，或因为依赖没做成而跳过的（进度员判定不需要了的不算）
const notStarted = (s) => s.status === "pending" || (s.status === "skipped" && !s.notNeeded);
// 做完一步后调整剩余步骤：还没开始的步骤全部换成 raw，序号接在已有步骤后面。返回 { ok, why, steps }
// 不放行的调整：没做成的步骤换个名字重做（等常浩的、开过 PR 的只能在原 PR 上返修）；新步骤依赖没做成的步骤（准备类除外）
function applyAdjust(steps, raw, adjustsUsed) {
  const block = adjustBlock(steps, adjustsUsed);
  if (block) return { ok: false, why: block, steps };
  const kept = steps.map((s) => (notStarted(s) ? { ...s, status: "replaced", reason: "被调整掉" } : { ...s }));
  const live = kept.filter((s) => s.status !== "replaced").length;
  const v = validateSteps(raw, { startN: kept.length + 1, existing: live });
  if (!v.ok) return { ok: false, why: v.why, steps };
  const failed = kept.filter((s) => s.status === "waiting" || s.status === "parked");
  const byN = new Map(kept.map((s) => [s.n, s]));
  const live2 = new Set(kept.filter((s) => s.status !== "replaced").map((s) => s.n));
  for (const s of v.steps) {
    const redo = failed.find((f) => (f.status === "waiting" || f.prUrl) && sameWork(f.title, s.title));
    if (redo) return { ok: false, why: `新步骤「${s.title}」是在重做没做成的第 ${redo.n} 步「${redo.title}」：没做成的步骤留在原 PR 上等返修或等常浩，不能换个名字重开`, steps };
    const gone = s.dependsOn.find((d) => !live2.has(d) && d <= kept.length);
    if (gone) return { ok: false, why: `新步骤 ${s.n} 依赖了已被调整掉的第 ${gone} 步`, steps };
    const dead = s.dependsOn.map((d) => byN.get(d)).find((d) => d && d.kind !== "prep" && (d.status === "waiting" || d.status === "parked"));
    if (dead) return { ok: false, why: `新步骤 ${s.n} 依赖了没做成的第 ${dead.n} 步，排上也做不了`, steps };
    live2.add(s.n);
  }
  return { ok: true, why: "", steps: [...kept, ...v.steps.map((s) => ({ ...s, status: "pending", prUrl: "", merged: "", reason: "" }))] };
}
// 一步做完后把 paios-dev 的结果记到步骤上。res: { outcome: "completed", value: { prUrl, merged, deferred? } } 或 { outcome: 其他, reason }。返回新数组
function stepResult(steps, n, res) {
  return steps.map((s) => {
    if (s.n !== n) return { ...s };
    if (res && res.outcome === "completed") {
      const v = res.value || {};
      return { ...s, status: "done", prUrl: v.prUrl, merged: v.merged, ...(v.deferred ? { deferred: String(v.deferred) } : {}) };
    }
    const reason = String((res && (res.reason ?? res.outcome)) ?? "没有结果");
    return { ...s, status: reason.startsWith("等常浩") ? "waiting" : "parked", prUrl: prLink(reason), reason };
  });
}
// 只有文档和图片的文件清单（审核稿、截图、调研）
const docOnlyFiles = (files) => Array.isArray(files) && files.length > 0 && files.every((f) => /\.(md|mdx|txt|png|jpe?g|gif|webp|pdf)$/i.test(String(f)));
// 没做成的第 n 步如果 PR 里只有文档和图片，降成准备类：后面的步骤不用等它合并，照做并参考它的分支。返回 { steps（新数组）, soft }
function softenDocOnly(steps, n, files) {
  const me = steps.find((s) => s.n === n);
  const soft = Boolean(me && (me.status === "waiting" || me.status === "parked") && me.kind !== "prep" && docOnlyFiles(files));
  return { steps: steps.map((s) => (soft && s.n === n ? { ...s, kind: "prep" } : { ...s })), soft };
}
// 第 n 步最多返修几次：后面有还没做的步骤真依赖它时多给几轮
function fixBudget(steps, n) {
  const me = steps.find((s) => s.n === n);
  if (!me || me.kind === "prep") return MAX_FIXES;
  return steps.some((s) => s.status === "pending" && s.dependsOn.includes(n)) ? MAX_FIXES_BLOCKER : MAX_FIXES;
}
// 做完一步后要不要叫进度员：还有没做的步骤；或只剩因依赖跳过的步骤、且还能调整（看能不能换成不依赖那一步的做法）
function needProgress(steps, adjustsUsed) {
  if (steps.some((s) => s.status === "pending")) return true;
  return steps.some(notStarted) && adjustBlock(steps, adjustsUsed) === "";
}
// 采纳进度员的结论。pg: { finished, adjust, steps }，lastN 是刚做完的那一步。返回 { steps, adjusts, notes（没采纳的原因，记进报告） }
function applyProgress(steps, pg, adjustsUsed, lastN) {
  const p = pg || {};
  const same = () => steps.map((s) => ({ ...s }));
  const last = steps.find((s) => s.n === lastN);
  if (p.finished) {
    // 上一步没做成时说「整件做完了」不可信：照原计划接着做
    if (!last || last.status !== "done") return { steps: same(), adjusts: adjustsUsed, notes: [`进度员在第 ${lastN} 步没做成时判定整件已做完，没有采纳，照原计划接着做`] };
    return { steps: steps.map((s) => (s.status === "pending" ? { ...s, status: "skipped", notNeeded: true, reason: "进度员判定整件任务已做完，不需要了" } : { ...s })), adjusts: adjustsUsed, notes: [] };
  }
  if (p.adjust) {
    const ad = applyAdjust(steps, p.steps, adjustsUsed);
    if (ad.ok) return { steps: ad.steps, adjusts: adjustsUsed + 1, notes: [] };
    return { steps: same(), adjusts: adjustsUsed, notes: [`进度员想调整剩余步骤，被拒：${ad.why}`] };
  }
  return { steps: same(), adjusts: adjustsUsed, notes: [] };
}
// 审查结论 → 下一步。rv: { verdict, issues, summary, hardList }，fixes 是已返修次数。
// hardList 为 true 不直接停：先让实现方在原 PR 上撤掉那部分（算一次返修）；返修次数用完仍是 true 才等常浩（owner）。返回 { action: pass | fix | stop, hard, owner, issues }
function reviewNext(rv, fixes, maxFixes) {
  const r = rv || {};
  const hard = Boolean(r.hardList);
  if (!hard && r.verdict !== "fix") return { action: "pass", hard: false, owner: false, issues: [] };
  const summary = String(r.summary || "").trim();
  const listed = (Array.isArray(r.issues) ? r.issues : []).map((x) => String(x || "").trim()).filter(Boolean);
  const issues = hard ? [...listed, ...(summary ? [`碰到硬清单或已定内容：${summary}`] : [])] : listed.length ? listed : [summary || "审查方判了返修但没写意见，重新自查任务和验收"];
  if (fixes >= maxFixes) return { action: "stop", hard, owner: hard, issues };
  return { action: "fix", hard, owner: false, issues };
}
// 给 paios-dev 的本步任务说明：总任务 + 已完成步骤摘要 + 没合并的准备步骤（只供参考）+ 本步验收
function composeStepTask(total, steps, step, answers) {
  const done = steps.filter((s) => s.status === "done");
  const byN = new Map(steps.map((s) => [s.n, s]));
  const loose = step.dependsOn.map((d) => byN.get(d)).filter((d) => d && d.kind === "prep" && d.status !== "done" && d.status !== "pending");
  const lines = [
    `## 总任务（分步推进，你只做其中的第 ${step.n} 步）`,
    total,
    "",
    "## 已完成的步骤",
    ...(done.length ? done.map((s) => `- 第 ${s.n} 步「${s.title}」：${s.merged || "已合并"}${s.prUrl ? `（${s.prUrl}）` : ""}`) : ["- （还没有）"]),
    "",
    ...(loose.length ? [
      "## 没合并的准备步骤（只供参考，不用等它）",
      ...loose.map((s) => `- 第 ${s.n} 步「${s.title}」没合并${s.reason ? `（${String(s.reason).slice(0, 160)}）` : ""}。${s.prUrl ? `它的产出在 ${s.prUrl} 的分支上，可以用 gh pr diff 读来参考；` : "它没有留下可用的产出；"}审查没通过的结论不要照搬，本步要用的截图、数据、结论缺什么自己补。不要重做那一步，也不要把它的文件带进本步的 PR。`),
      "",
    ] : []),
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

// ───── 睡前预检的改动边界（开班前的演练）─────
// 预检员交回 { actions: [{ what, verdict: free | locked | owner, ref }], locked: [任务范围内登记过的已定内容] }
// → { free 可以直接做, locked 不动, owner 要常浩本人定或做, stuck 做不了的主要动作, total 主要动作数, conflict 大半做不了 }
function precheckBoundary(out) {
  const o = out || {};
  const acts = (Array.isArray(o.actions) ? o.actions : []).filter((a) => a && String(a.what || "").trim());
  const line = (a) => `${String(a.what).trim()}${String(a.ref || "").trim() ? `（${String(a.ref).trim()}）` : ""}`;
  const free = acts.filter((a) => a.verdict === "free").map((a) => String(a.what).trim());
  const owner = acts.filter((a) => a.verdict === "owner").map(line);
  const lockedActs = acts.filter((a) => a.verdict === "locked").map(line);
  const locked = [...new Set([...lockedActs, ...(Array.isArray(o.locked) ? o.locked : []).map((x) => String(x || "").trim()).filter(Boolean)])];
  const stuck = [...lockedActs, ...owner];
  return { free, locked, owner, stuck, total: acts.length, conflict: acts.length > 0 && (free.length === 0 || stuck.length * 2 > acts.length) };
}
// 边界合成一条睡前要常浩答的问题（工作台按普通预检问题显示，答复写回任务）。没碰到已定内容、也没有要他定的就返回 null
function boundaryQuestion(b) {
  const few = (xs, n) => `${xs.slice(0, n).map((x) => String(x).slice(0, 60)).join("；")}${xs.length > n ? `；等共 ${xs.length} 项` : ""}`;
  if (!b) return null;
  if (b.conflict) {
    return {
      q: `⚠ 这件任务照现在的规则夜里大半做不了：${b.total} 项主要动作里有 ${b.stuck.length} 项会碰到你定过的内容或要你本人定（${few(b.stuck, 6)}）。要怎么办？`,
      recommendation: b.free.length
        ? `今晚只做不碰这些的 ${b.free.length} 项（${few(b.free, 6)}），其余留给你定；要放开哪项，选「换个做法」写明「可以改：……」`
        : "把这件从今晚队列移除，改好范围再排（现在没有不碰已定内容的部分，开班也不会有产出）；要做就选「换个做法」写明「可以改：……」",
    };
  }
  const fixed = [...b.locked, ...b.owner];
  if (fixed.length === 0) return null;
  return {
    q: `这件任务范围内有 ${fixed.length} 处你定过的内容或要你本人定的事，夜里默认不动：${few(fixed, 8)}。按这个边界做可以吗？`,
    recommendation: "不动这些，只做其余部分，想改它们的建议写进 PR 的「待常浩确认」；要放开哪项，选「换个做法」写明「可以改：……」",
  };
}
// 边界写进任务说明的那一节（拆解、实现、审查共用）。没有要守的边界返回空字符串
function boundaryText(b) {
  if (!b || ((b.locked || []).length === 0 && (b.owner || []).length === 0)) return "";
  const sec = (head, xs) => ((xs || []).length ? [head, ...xs.map((x) => `- ${x}`)] : []);
  return [
    "## 改动边界（睡前预检对照 docs/DECIDED.md 列的，拆解、实现、审查共用；和「常浩睡前答复」不一致时以答复为准）",
    ...sec("不动（已定内容；答复里写了「可以改」的除外）：", b.locked),
    ...sec("要常浩本人定或做（夜里不做，想法写进 PR 正文「待常浩确认」一节）：", b.owner),
    ...sec("可以直接做：", b.free),
  ].join("\n");
}

// ───── 指派模式的早报 ─────
// 按步骤计数：分步任务按步骤算（不含被调整掉的），一次做完的任务和没拆出步骤的任务算一步
function stepCounts(items) {
  const c = { total: 0, done: 0, waiting: 0, parked: 0, skipped: 0, pending: 0 };
  const add = (k) => { c.total++; c[k]++; };
  for (const it of items || []) {
    const live = it.kind === "task" && Array.isArray(it.steps) ? it.steps.filter((s) => s.status !== "replaced") : [];
    if (live.length) { for (const s of live) add(["done", "waiting", "parked", "skipped"].includes(s.status) ? s.status : "pending"); continue; }
    add({ merged: "done", "waiting-owner": "waiting", parked: "parked" }[it.status] || "pending");
  }
  return c;
}
// 早报顶上那句真话。input: { items, early（队列取空且没到点）, leftMinutes（离收工还有几分钟） }
// 一个 PR 都没合并 → ⚠ 没有产出；提前收工只有每件都做完才叫「提前做完」，否则写「提前收工，不是都做完了」
function nightHeadline(input) {
  const items = input.items || [];
  if (!items.length) return "";
  const c = stepCounts(items);
  const m = Math.max(0, Math.round(Number(input.leftMinutes) || 0));
  const left = m > 0 ? `离收工还有${m >= 60 ? ` ${Math.floor(m / 60)} 小时` : ""} ${m % 60} 分` : "";
  const cnt = `按步骤算：共 ${c.total} 步，合并 ${c.done}，等你 ${c.waiting}，放一边 ${c.parked}，跳过 ${c.skipped}${c.pending ? `，没开始 ${c.pending}` : ""}。`;
  if (c.done === 0) return `⚠ 这一晚没有产出：一个 PR 都没合并。${input.early ? `${left ? `${left}就` : "提前"}收工了，是因为队列里没有能接着做的，不是做完了。` : ""}${cnt}`;
  if (input.early && items.every((x) => x.status === "merged")) return `提前做完：队列里的任务都做完了，时间没到就收工，没有去做待办。${cnt}`;
  if (input.early) return `提前收工${left ? `（${left}）` : ""}：队列里没有能接着做的了，不是都做完了。${cnt}`;
  return cnt;
}
// 指派模式的早报文本。input: { date, startedAt, endedAt（已格式化的字符串）, items, haltReason, ends: [字符串], early: 队列取空且没到点, leftMinutes }
// items: [{ id, title, kind: dev | task, status: merged | waiting-owner | parked | skipped, prUrl, reason, steps, decisions, blockers }]
function assignedReport(input) {
  const i = input;
  const tag = { merged: "做完", "waiting-owner": "等你", parked: "放一边", skipped: "没开始" };
  const head = nightHeadline(i);
  const title = `夜班报告 ${i.date}（指派模式，${i.startedAt} 到 ${i.endedAt}）`;
  // 没有产出时这句话放最前面（飞书预览第一眼就看到）
  const lines = head.startsWith("⚠") ? [head, title] : [title, ...(head ? [head] : [])];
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

export { prLink, NO_CI_REPOS, lowerRepo, parseResetAt, parseDurationMs, parseQuota, laterIso, boundWait, classifyChecks, mainDecision, mergeGate, parsePrUrl, prIdentity, parentCount, revertArgs, independentReviewers, MAX_STEPS, MAX_ADJUST, MAX_FIXES, MAX_FIXES_BLOCKER, validateSteps, planProblems, nextStep, stopKind, sameWork, adjustBlock, applyAdjust, stepResult, softenDocOnly, fixBudget, needProgress, applyProgress, reviewNext, composeStepTask, sortQueue, taskOutcome, applyPlanQuestions, precheckBoundary, boundaryQuestion, boundaryText, stepCounts, nightHeadline, assignedReport };
