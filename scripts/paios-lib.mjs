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
const MAX_FIXES = 2; // 一个 PR 审查不通过最多返修几次（这两次不看时间：已开工的一步正常收尾）
const MAX_FIXES_BLOCKER = 4; // 后面有步骤硬依赖它的那一步，最多可以再加两轮返修；加之前看有没有进展、离收工够不够（extraFixOk）
// 拆解结果校验：opts.startN 是新步骤的起始序号（1 起），opts.existing 是已有的有效步骤数。
// raw: [{ title, goal, acceptance, dependsOn: [序号], refs?: [序号], needs? }]。返回 { ok, why, steps }
// dependsOn 是硬依赖：要用到那一步合并进主干的产物，它没做成这一步就跳过；refs 是参考：只读它的材料，它结束了（不管成没成）就能做。
// 两种都只能指向序号更小的步骤。key 是这一步的交付标识，拆解时等于序号，调整时由接替它的新步骤沿用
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
    const refs = Array.isArray(s.refs) ? s.refs : [];
    for (const d of refs) {
      if (!Number.isInteger(d) || d < 1 || d >= n) return { ok: false, why: `第 ${n} 步的参考 ${d} 不是更早的步骤`, steps: [] };
    }
    const hard = [...new Set(deps)].sort((a, b) => a - b);
    steps.push({ n, key: n, title, goal: String(s.goal || "").trim(), acceptance, dependsOn: hard, refs: [...new Set(refs)].filter((d) => !hard.includes(d)).sort((a, b) => a - b), needs: String(s.needs || "").trim() });
  }
  return { ok: true, why: "", steps };
}
// 拆解结果里要让拆解员重拆一次的毛病：步骤不合格、硬依赖说不出要用主干上的什么、问题没写清挡哪几步、什么都没拆出来。返回每条一句的数组，空数组表示没问题
function planProblems(rawSteps, qs) {
  const raw = Array.isArray(rawSteps) ? rawSteps : [];
  const out = [];
  if (raw.length === 0) {
    if (!(qs || []).some((x) => x && x.blocksAll)) out.push("没有拆出任何步骤，也没有用 blocksAll 为 true 的问题说明原因");
    return out;
  }
  const v = validateSteps(raw, { startN: 1, existing: 0 });
  if (!v.ok) out.push(`步骤不合格：${v.why}`);
  for (const s of v.steps) {
    if (s.dependsOn.length > 0 && !s.needs) out.push(`第 ${s.n} 步「${s.title}」写了 dependsOn [${s.dependsOn.join(",")}] 却没写 needs：硬依赖要写清它要用到那一步合并进主干的什么产物（文件、接口、表）；只是读那一步的文档、截图、结论当参考的，挪到 refs`);
  }
  (qs || []).forEach((x, i) => {
    if (!x || x.blocksAll) return;
    const ns = Array.isArray(x.steps) ? x.steps : [];
    if (ns.length === 0 || ns.some((n) => !Number.isInteger(n) || n < 1 || n > raw.length)) {
      out.push(`第 ${i + 1} 个问题「${String(x.q || "").slice(0, 40)}」没写清挡哪几步：steps 要写 1 到 ${raw.length} 之间的序号；整件都得等才把 blocksAll 写 true`);
    }
  });
  return out;
}
// 步骤状态：pending 还没做 | done 已合并 | waiting 等常浩 | parked 放一边 | skipped 依赖的步骤没做成而跳过（或调整时被去掉）| replaced 被调整掉
// 取下一步：硬依赖里有 waiting / parked / skipped 的标成 skipped；其余按序取第一个硬依赖都 done 的 pending。返回 { steps（新数组）, next }
// refs（参考）不参与判断：步骤按序号一个一个做，被参考的步骤序号更小，轮到这一步时它一定已经结束了（成没成都行）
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
// 开过工又没做成的步骤（拆解阶段就标成等常浩的不算：它没开过工）
const failedRun = (s) => (s.status === "waiting" || s.status === "parked") && !String(s.reason || "").startsWith("要常浩先定");
// 现在还能不能调整剩余步骤：次数用完、或已经有 2 步没做成（熔断，不看原因是哪一类；12-08 同一步重做了 4 遍）就不能。返回原因，空字符串表示可以
function adjustBlock(steps, adjustsUsed) {
  if (adjustsUsed >= MAX_ADJUST) return `调整次数已用完（上限 ${MAX_ADJUST}）`;
  const n = steps.filter(failedRun).length;
  if (n >= 2) return `已经有 ${n} 步没做成，不再调整计划，照原计划把还能做的做完`;
  return "";
}
// 还没开工的步骤：pending，或因为依赖没做成而跳过、调整时被去掉的（进度员判定不需要了的不算）
const notStarted = (s) => s.status === "pending" || (s.status === "skipped" && !s.notNeeded);
// 因为依赖没做成而跳过的步骤（换个不依赖它的做法也许还能做）
const depSkipped = (s) => s.status === "skipped" && !s.notNeeded && !s.dropped;
const sameText = (a, b) => {
  const norm = (t) => String(t || "").replace(/[\s\p{P}\p{S}]/gu, "").toLowerCase();
  return norm(a) !== "" && norm(a) === norm(b);
};
// 做完一步后调整剩余步骤。只能改还没开工的交付的做法：raw 里每个新步骤用 deliverable 写明它接替哪一个还没开工的步骤（沿用那一步的交付标识 key）。
// 已经开工的步骤（做完的、等常浩的、放一边的）的交付绑在它自己的 PR 上，不能被接替，也不能照着它的目标或验收新开一步重做；
// 新步骤不能硬依赖没做成的步骤；没被接替的交付不会悄悄消失，标成 skipped 并记进 dropped。返回 { ok, why, steps, dropped }
function applyAdjust(steps, raw, adjustsUsed) {
  const no = (why) => ({ ok: false, why, steps, dropped: [] });
  const block = adjustBlock(steps, adjustsUsed);
  if (block) return no(block);
  const open = steps.filter(notStarted);
  const openByN = new Map(open.map((s) => [s.n, s]));
  const byN = new Map(steps.map((s) => [s.n, s]));
  const started = steps.filter((s) => ["done", "waiting", "parked"].includes(s.status));
  const list = Array.isArray(raw) ? raw : [];
  for (const r of list) {
    const title = String((r && r.title) || "").trim();
    const d = r && r.deliverable;
    if (!openByN.has(d)) {
      const at = byN.get(d);
      if (at && at.status !== "replaced") return no(`新步骤「${title}」要接替的第 ${d} 步已经开工（${at.status}）：它的交付留在原 PR 上等返修或等常浩，不能换个名字重开`);
      return no(`新步骤「${title}」没写清 deliverable（它接替哪一个还没开工的步骤）：只能是 ${open.map((s) => s.n).join("、") || "（没有）"} 之一，调整只能改还没开工的交付的做法，不能新增交付`);
    }
    const redo = started.find((s) => sameText(s.acceptance, r.acceptance) || sameText(s.goal, r.goal));
    if (redo) return no(`新步骤「${title}」的目标或验收和第 ${redo.n} 步「${redo.title}」一样，是在重做第 ${redo.n} 步：已经开工的步骤留在原 PR 上，不能换个名字重开`);
  }
  const carried = new Set(list.map((r) => r.deliverable));
  const kept = steps.map((s) => {
    if (!notStarted(s)) return { ...s };
    if (carried.has(s.n)) return { ...s, status: "replaced", reason: "被调整掉" };
    return { ...s, status: "skipped", dropped: true, reason: "调整时去掉了这一步的交付" };
  });
  const live = kept.filter((s) => s.status !== "replaced").length;
  const v = validateSteps(list, { startN: kept.length + 1, existing: live });
  if (!v.ok) return no(v.why);
  const liveN = new Set(kept.filter((s) => s.status !== "replaced").map((s) => s.n));
  const out = [];
  for (let i = 0; i < v.steps.length; i++) {
    const s = v.steps[i];
    const gone = [...s.dependsOn, ...s.refs].find((d) => !liveN.has(d) && d <= kept.length);
    if (gone) return no(`新步骤 ${s.n} 依赖了已被调整掉的第 ${gone} 步`);
    const dead = s.dependsOn.map((d) => byN.get(d)).find((d) => d && ["waiting", "parked", "skipped"].includes(kept[d.n - 1] ? kept[d.n - 1].status : d.status));
    if (dead) return no(`新步骤 ${s.n} 依赖了没做成的第 ${dead.n} 步，排上也做不了；只是读它的材料就写进 refs`);
    liveN.add(s.n);
    out.push({ ...s, key: openByN.get(list[i].deliverable).key ?? list[i].deliverable, status: "pending", prUrl: "", merged: "", reason: "" });
  }
  return { ok: true, why: "", steps: [...kept, ...out], dropped: kept.filter((s) => s.dropped && notStarted(byN.get(s.n)) && !byN.get(s.n).dropped).map((s) => s.n) };
}
// 一步做完后把 paios-dev 的结果记到步骤上。res: { outcome: "completed", value: { prUrl, merged, deferred? } } 或 { outcome: 其他, reason }。
// 没做成时 PR 用 ownPr（按这一步自己的分支查到的），不从停止原因的文字里猜——原因里先出现的可能是它引用的别的 PR。返回新数组
function stepResult(steps, n, res, ownPr) {
  return steps.map((s) => {
    if (s.n !== n) return { ...s };
    if (res && res.outcome === "completed") {
      const v = res.value || {};
      return { ...s, status: "done", prUrl: v.prUrl, merged: v.merged, ...(v.deferred ? { deferred: String(v.deferred) } : {}) };
    }
    const reason = String((res && (res.reason ?? res.outcome)) ?? "没有结果");
    return { ...s, status: reason.startsWith("等常浩") ? "waiting" : "parked", prUrl: String(ownPr || ""), reason };
  });
}
// 第 n 步最多返修几次：后面有还没做的步骤硬依赖它时可以多加两轮（加不加还要过 extraFixOk）
function fixBudget(steps, n) {
  return steps.some((s) => s.status === "pending" && s.dependsOn.includes(n)) ? MAX_FIXES_BLOCKER : MAX_FIXES;
}
// 步骤状态的摘要：同一个局面只问进度员一次
const stateSig = (steps) => steps.map((s) => `${s.n}:${s.status}`).join(",");
// 做完一步后要不要叫进度员：还有没做的步骤；或有因依赖跳过的步骤、且还能调整（看能不能换成不依赖那一步的做法）
function needProgress(steps, adjustsUsed) {
  if (steps.some((s) => s.status === "pending")) return true;
  return steps.some(depSkipped) && adjustBlock(steps, adjustsUsed) === "";
}
// 没有能开工的步骤时（包括拆解后一上来就这样）要不要让进度员救一次：有因依赖跳过的步骤、还能调整、而且这个局面还没问过。asked 是上次问时的 stateSig
function needRescue(steps, adjustsUsed, asked) {
  return steps.some(depSkipped) && adjustBlock(steps, adjustsUsed) === "" && stateSig(steps) !== asked;
}
// 采纳进度员的结论。pg: { finished, adjust, steps }，lastN 是刚做完的那一步（没有刚做的步骤传 0）。返回 { steps, adjusts, notes（没采纳的原因、去掉的交付，记进报告） }
function applyProgress(steps, pg, adjustsUsed, lastN) {
  const p = pg || {};
  const same = () => steps.map((s) => ({ ...s }));
  const last = steps.find((s) => s.n === lastN);
  if (p.finished) {
    // 上一步没做成（或根本没有刚做成的步骤）时说「整件做完了」不可信：照原计划接着做
    if (!last || last.status !== "done") return { steps: same(), adjusts: adjustsUsed, notes: [`进度员在${last ? `第 ${lastN} 步没做成` : "没有刚做成的步骤"}时判定整件已做完，没有采纳，照原计划接着做`] };
    return { steps: steps.map((s) => (s.status === "pending" ? { ...s, status: "skipped", notNeeded: true, reason: "进度员判定整件任务已做完，不需要了" } : { ...s })), adjusts: adjustsUsed, notes: [] };
  }
  if (p.adjust) {
    const ad = applyAdjust(steps, p.steps, adjustsUsed);
    if (!ad.ok) return { steps: same(), adjusts: adjustsUsed, notes: [`进度员想调整剩余步骤，被拒：${ad.why}`] };
    return { steps: ad.steps, adjusts: adjustsUsed + 1, notes: ad.dropped.map((n) => `进度员调整时去掉了第 ${n} 步「${steps.find((s) => s.n === n).title}」，这一步没有做`) };
  }
  return { steps: same(), adjusts: adjustsUsed, notes: [] };
}

// ───── paios-dev 第 7 版的审查循环 ─────
// 状态：fixes 已返修次数；hardHits 审查判过「真的碰到硬清单或已定内容」的证据，整次运行都留着；lastIssues 上一轮要求改的意见（只在紧跟返修的那一轮有）；prevSha 上一轮受审的提交
const reviewInit = (maxFixes) => ({ fixes: 0, maxFixes, hardHits: [], lastIssues: [], prevSha: "" });
// 这一轮怎么审：unchanged 返修没有推任何提交（不用再审，上一轮的意见都还在）| recheck 返修后的复核 | full 完整审查
function reviewMode(state, sha) {
  if (state.lastIssues.length === 0) return "full";
  return sha === state.prevSha ? "unchanged" : "recheck";
}
// 返修没有推任何提交时的结论：上一轮的意见原样算没改；判过 hardList 的仍算碰到
const unchangedReview = (state) => ({ verdict: "fix", issues: [...state.lastIssues], summary: "返修没有推送任何提交，上一轮指出的问题都还在", hardList: state.hardHits.length > 0, unchanged: true });
// 审查通过后、合并前 head 又变了：新提交做完整审查（不带上一轮意见做局部复核）；判过的 hardList 命中留着，新一轮还要再确认
const reviewRestart = (state) => ({ ...state, lastIssues: [], prevSha: "" });
// 审查结论 → 下一步。rv: { verdict, issues, summary, hardList, hardResolved }。返回 { action: pass | fix | stop, hard, owner, issues }
// hardList 为 true 不直接停：先让实现方在原 PR 上撤掉那部分（算一次返修）。判过 hardList 之后，审查方不明确写 hardResolved 为 retracted（已撤掉）
// 或 misjudged（独立核对后撤销误判），就一直按「还碰着」算，不会通过。返修次数用完仍碰着才等常浩（owner）。
// extraOk：超过 MAX_FIXES 的返修要先过 extraFixOk（有进展、离收工够），不过就停
function reviewNext(rv, state, extraOk) {
  const r = rv || {};
  const resolved = r.hardResolved === "retracted" || r.hardResolved === "misjudged";
  const hard = Boolean(r.hardList) || (state.hardHits.length > 0 && !resolved);
  if (!hard && r.verdict !== "fix") return { action: "pass", hard: false, owner: false, issues: [] };
  const summary = String(r.summary || "").trim();
  const listed = (Array.isArray(r.issues) ? r.issues : []).map((x) => String(x || "").trim()).filter(Boolean);
  let issues;
  if (r.unchanged) issues = listed;
  else if (r.hardList) issues = [...listed, ...(summary ? [`碰到硬清单或已定内容：${summary}`] : [])];
  else if (hard) issues = [...listed, `之前判定碰到硬清单或已定内容的改动，这一轮审查没有明确确认已撤掉或属于误判：${state.hardHits.join("；").slice(0, 400)}`];
  else issues = listed;
  if (issues.length === 0) issues = [summary || "审查方判了返修但没写意见，重新自查任务和验收"];
  if (state.fixes >= state.maxFixes || (state.fixes >= MAX_FIXES && !extraOk)) return { action: "stop", hard, owner: hard, issues };
  return { action: "fix", hard, owner: false, issues };
}
// 一轮返修派出去之后的状态：记下这一轮的意见和受审提交；审查方新判的 hardList 命中把证据留下
function reviewAfter(state, sha, rv, nx) {
  const r = rv || {};
  const hit = r.hardList && !r.unchanged ? [[...(Array.isArray(r.issues) ? r.issues : []), r.summary].map((x) => String(x || "").trim()).filter(Boolean).join("；")] : [];
  return { ...state, fixes: state.fixes + (nx.action === "fix" ? 1 : 0), hardHits: [...state.hardHits, ...hit], lastIssues: nx.action === "fix" ? nx.issues : state.lastIssues, prevSha: sha };
}
// 超过 MAX_FIXES 的返修给不给：上一轮返修要让意见变少（有实质进展）；有当班收工时间时，剩下的时间要够再返修一轮并让后面的步骤开工（按这次运行到目前每轮的平均用时估）
function extraFixOk(i) {
  if (!(i.issuesNow < i.issuesPrev)) return { ok: false, why: "上一轮返修没有让意见变少" };
  if (Number.isFinite(i.untilMs)) {
    const avg = (i.nowMs - i.startedMs) / (i.fixes + 1);
    if (i.untilMs - i.nowMs < 2 * avg) return { ok: false, why: "离收工不够再返修一轮并让后面的步骤开工" };
  }
  return { ok: true, why: "" };
}

// 给 paios-dev 的本步任务说明：总任务 + 已完成步骤摘要 + 没合并的参考步骤 + 本步验收
function composeStepTask(total, steps, step, answers) {
  const done = steps.filter((s) => s.status === "done");
  const byN = new Map(steps.map((s) => [s.n, s]));
  const loose = (step.refs || []).map((d) => byN.get(d)).filter((d) => d && d.status !== "done" && d.status !== "pending" && d.status !== "replaced");
  const lines = [
    `## 总任务（分步推进，你只做其中的第 ${step.n} 步）`,
    total,
    "",
    "## 已完成的步骤",
    ...(done.length ? done.map((s) => `- 第 ${s.n} 步「${s.title}」：${s.merged || "已合并"}${s.prUrl ? `（${s.prUrl}）` : ""}`) : ["- （还没有）"]),
    "",
    ...(loose.length ? [
      "## 没合并的参考步骤（只供参考，不用等它）",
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
// 一个有效的主要动作都没列：预检没做成（不能当成「没有要定的事」放行开班）。返回原因，空字符串表示没问题
function precheckProblem(out) {
  const acts = (Array.isArray(out && out.actions) ? out.actions : []).filter((a) => a && String(a.what || "").trim());
  return acts.length === 0 ? "预检员没有列出任何主要动作，没法判断这件任务夜里做不做得了" : "";
}
// → { free 预检判断不碰已定内容的动作（只作参考）, locked 不动, owner 要常浩本人定或做, stuck 做不了的主要动作, total 主要动作数, conflict 大半做不了 }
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
// 边界合成一条睡前要常浩答的问题（工作台按普通预检问题显示，答复写回任务）。不动的、要他定的每一项都写全，不截断：他确认的就是夜班守的。
// 没有一项能做时推荐「从今晚队列移除」并带 drop: true，工作台按推荐答就真的移除。没碰到已定内容、也没有要他定的就返回 null
function boundaryQuestion(b) {
  if (!b) return null;
  if (b.conflict) {
    const q = `⚠ 这件任务照现在的规则夜里大半做不了：${b.total} 项主要动作里有 ${b.stuck.length} 项会碰到你定过的内容或要你本人定（${b.stuck.join("；")}）。${b.locked.length > b.stuck.length ? `范围内你定过的内容：${b.locked.join("；")}。` : ""}要怎么办？`;
    if (b.free.length === 0) return { q, recommendation: "把这件从今晚队列移除，改好范围再排（现在没有不碰已定内容的部分，开班也不会有产出）；要做就选「换个做法」写明「可以改：……」", drop: true };
    return { q, recommendation: `今晚只做不碰这些的部分（预检判断有 ${b.free.length} 项：${b.free.join("；")}），其余留给你定；要放开哪项，选「换个做法」写明「可以改：……」` };
  }
  const fixed = [...b.locked, ...b.owner];
  if (fixed.length === 0) return null;
  return {
    q: `这件任务范围内有 ${fixed.length} 处你定过的内容或要你本人定的事，夜里默认不动：${fixed.join("；")}。按这个边界做可以吗？`,
    recommendation: "不动这些，只做其余部分，想改它们的建议写进 PR 的「待常浩确认」；要放开哪项，选「换个做法」写明「可以改：……」",
  };
}
// 边界写进任务说明的那一节（拆解、实现、审查共用）。没有要守的边界返回空字符串
function boundaryText(b) {
  if (!b || ((b.locked || []).length === 0 && (b.owner || []).length === 0)) return "";
  const sec = (head, xs) => ((xs || []).length ? [head, ...xs.map((x) => `- ${x}`)] : []);
  return [
    "## 改动边界（常浩开班时确认的那一份，拆解、实现、审查共用）",
    ...sec("不动（已定内容；只有「常浩睡前答复」里对具体改动写了「可以改」的才算放开）：", b.locked),
    ...sec("要常浩本人定或做（夜里不做，想法写进 PR 正文「待常浩确认」一节）：", b.owner),
    ...sec("预检判断不碰已定内容的动作（只作参考：和上面的「不动」或 docs/DECIDED.md 对不上时，以「不动」为准）：", b.free),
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
// items: [{ id, title, kind: dev | task, status: merged | waiting-owner | parked | skipped, prUrl, reason, deferred（合并了、但留给常浩定的事）, steps, decisions, blockers }]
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
    if (it.deferred) blockers.push(`${it.title || it.id}：已合并，留给你定：${String(it.deferred).slice(0, 200)}`);
  }
  lines.push(decisions.length ? "代你定的事：" : "代你定的事：没有。", ...decisions.map((d) => `  · ${d}`));
  lines.push(blockers.length ? "卡在哪：" : "卡在哪：没有。", ...blockers.map((b) => `  · ${b}`));
  const waiting = i.items.some((x) => x.status === "waiting-owner");
  const parked = i.items.some((x) => x.status === "parked" || x.status === "skipped");
  lines.push(`下一步建议：${waiting ? "先回工作台处理「等你」的事。" : parked ? "看一下放一边的原因，决定重做还是改任务。" : blockers.length ? "看一下「卡在哪」里留给你定的事。" : "无需动作。"}`);
  return lines.join("\n");
}
// 从文本里取第一个 PR 链接：仓库名只认字母数字和 . _ -，链接紧贴中文或标点也不会多吞
const prLink = (s) => (s.match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/) ?? [""])[0];
// @paios-lib-end

export { prLink, NO_CI_REPOS, lowerRepo, mergeRoute, parseResetAt, parseDurationMs, parseQuota, laterIso, boundWait, classifyChecks, mainDecision, mergeGate, parsePrUrl, prIdentity, parentCount, revertArgs, independentReviewers, MAX_STEPS, MAX_ADJUST, MAX_FIXES, MAX_FIXES_BLOCKER, validateSteps, planProblems, nextStep, adjustBlock, applyAdjust, stepResult, fixBudget, stateSig, needProgress, needRescue, applyProgress, reviewInit, reviewMode, unchangedReview, reviewRestart, reviewNext, reviewAfter, extraFixOk, composeStepTask, sortQueue, taskOutcome, applyPlanQuestions, precheckProblem, precheckBoundary, boundaryQuestion, boundaryText, stepCounts, nightHeadline, assignedReport };
