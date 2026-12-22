// workflows/paios.ts 里 @paios-lib 段的同一份纯函数，供 tests/paios-lib.test.mjs 测试（两份文本必须一致，测试会比对）。
// @paios-lib-begin
// 纯函数：额度解析、检查结论归类、PR 归属核对等。scripts/paios-lib.mjs 里有同样的一份供测试用，两份文本必须一致（tests/paios-lib.test.mjs 会比对）。
// 合并一律交 ~/.hermes 的合并执行器（常浩 12-07 定所有项目默认走它，12-08 驿窗开 CI 后不再有自己合的仓库）；
// 检查为「没有」时一律不合并：等检查登记，等不到就放一边。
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

// 到点收工（常浩 2026-12-22 定）：收工后不再派新一轮、不再发起合并；在跑的那一轮最多再给 30 分钟。
const NIGHT_GRACE = 30 * 60_000;
// 把一次派活或等待的时限收到 leftMs 以内，只往短里收，至少留 1 分钟
function capTimeout(text, leftMs) {
  return leftMs >= parseDurationMs(text) ? text : `${Math.max(60, Math.floor(leftMs / 1000))} seconds`;
}
// 停止原因是不是到了当班收工时间
const cutByShift = (reason) => /已[到过]当班截止时间/.test(String(reason || ""));
// 早报里到点没做完的：分步任务写第几步，一次做完的写任务名
function shiftCuts(items) {
  return (items || []).flatMap((it) => (it.kind === "task" && Array.isArray(it.steps) && it.steps.length
    ? it.steps.filter((s) => s.status !== "replaced" && s.status !== "done" && cutByShift(s.reason)).map((s) => `第 ${s.n} 步「${s.title}」`)
    : it.status !== "merged" && cutByShift(it.reason) ? [`「${it.title || it.id}」`] : []));
}

// 负责人设置（#160，常浩 2026-12-22 定）：流程固定，每个环节由谁做可以选。每个环节一个首选、一个备用（可以不设），只换一次。
// plan 管拆解、进度核对和预检，impl 管写代码和返修，review 管审查
const ROLES = ["plan", "impl", "review"];
const ROLE_NAMES = { plan: "拆解", impl: "写代码", review: "审查" };
const PEOPLE = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" };
function parseRoles(text) {
  const no = (why) => ({ ok: false, why, roles: null });
  let raw;
  try { raw = JSON.parse(text); } catch { return no("内容不完整"); }
  if (!raw || raw.version !== 1 || !raw.roles || typeof raw.roles !== "object") return no("格式不认识");
  const pick = (v) => {
    if (!v || typeof v.who !== "string" || !Object.hasOwn(PEOPLE, v.who) || typeof v.model !== "string" || !/^[\w.-]{1,80}$/.test(v.model)) return null;
    if (v.level != null && !(typeof v.level === "string" && /^[a-z]{1,20}$/.test(v.level))) return null;
    return { who: v.who, model: v.model, ...(v.level ? { level: v.level } : {}) };
  };
  const roles = {};
  for (const k of ROLES) {
    const first = pick(raw.roles[k]?.first), wanted = raw.roles[k]?.backup ?? null, backup = wanted ? pick(wanted) : null;
    if (!first) return no(`「${ROLE_NAMES[k]}」的首选没选好`);
    if (wanted && !backup) return no(`「${ROLE_NAMES[k]}」的备用没选好`);
    if (backup && backup.who === first.who) return no(`「${ROLE_NAMES[k]}」的首选和备用是同一家`);
    roles[k] = { first, backup };
  }
  if (soloReview(roles)) return no(`写代码的首选和审查只选了同一个型号（${PEOPLE[roles.impl.first.who]} ${roles.impl.first.model}），自己不能审自己`);
  return { ok: true, why: "", roles };
}
// 一个环节的候选：首选在前，备用在后
const rolePicks = (roles, k) => [roles[k].first, roles[k].backup].filter(Boolean);
// 写代码的不能审自己，按型号算：同一家的不同型号可以一个写一个审（常浩 2026-12-22 定，#165）
const samePick = (a, b) => a.who === b.who && a.model === b.model;
const soloReview = (roles) => rolePicks(roles, "review").every((x) => samePick(x, roles.impl.first));
// 审查选的 x 是不是动过这个 PR。touched 是这次运行里派过的（型号照设置里写代码那一行），prior 是接着做之前动过的：没记型号，同一家就算
// 只有设置里这一家写代码的型号全都不是 x，才算没动过；对不上号的按动过算
function tookPart(roles, x, touched, prior) {
  const hands = rolePicks(roles, "impl").filter((y) => y.who === x.who);
  return prior.includes(x.who) || (touched.includes(x.who) && (!hands.length || hands.some((y) => y.model === x.model)));
}
// 夜班取活前算这件活最早什么时候能走完。cold 是各家还在冷却的恢复时刻（毫秒）。
// 返回 { at, who }：at 为 0 是现在就能做；否则是最早能做的时刻，who 是那时恢复的那家
function roleWait(roles, kinds, cold) {
  const free = (x, t) => (cold[x.who] ?? 0) <= t;
  const fits = (t) => {
    const writer = rolePicks(roles, "impl").find((x) => free(x, t));
    return kinds.every((k) => (k === "impl" ? writer : rolePicks(roles, k).some((x) => free(x, t) && (k !== "review" || !writer || !samePick(x, writer)))));
  };
  const at = [0, ...Object.values(cold)].sort((a, b) => a - b).find(fits) ?? 0;
  return { at, who: Object.keys(cold).find((x) => cold[x] === at) ?? "" };
}
// 返修：写这一版的人先来，写代码环节选的另一家当备用
const fixPicks = (roles, wrote) => rolePicks(roles, "impl").sort((a, b) => Number(b.who === wrote) - Number(a.who === wrote));
// 一次没做成的原因，写给常浩看的短话
const failWord = (reason, limited) => (limited ? "额度用完" : /not done after/.test(String(reason || "")) ? "到时限没做完" : "调用失败");
// T3 线程里供应方报错的原文 → { limit 是不是额度或限流, text, resetAt, rate 是不是短时限流 }。步骤失败原因只写「cut short: failed」，额度信息只在这里
function providerError(payload) {
  const none = { limit: false, rate: false, text: "", resetAt: "" };
  let f;
  try { f = JSON.parse(payload)?.failure; } catch { return none; }
  if (!f) return none;
  const text = String(f.message ?? ""), code = String(f.code ?? "");
  return { limit: /limit|quota/i.test(String(f.class ?? "")) || /EXHAUSTED/i.test(code), rate: /429/.test(code) || /rate.?limit|too many requests/i.test(text), text, resetAt: String(f.resetAt ?? "") };
}
// 这次失败算不算额度用完、歇到什么时候。恢复时间照报错写的来；已经过了就不再歇。超时停下的不看线程里的旧报错
function quotaOf(reason, err, nowMs) {
  if (!err.limit || /not done after/.test(String(reason || ""))) return parseQuota(reason, nowMs);
  const at = Date.parse(err.resetAt);
  if (at <= nowMs) return { kind: "none", untilMs: 0 };
  if (at > nowMs) return parseQuota(`quota reset at ${err.resetAt}`, nowMs);
  return parseQuota(err.rate ? err.text : `quota ${err.text}`, nowMs);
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
function mainDecision(state, i) {
  if (state === "passing") return "green";
  if (state === "failing") return "red";
  if (state === "none") return i < 2 ? "continue" : "unknown";
  return "continue";
}
// 合并前看 PR 检查：merge 可合并 | wait 还没有结论（检查可能还没登记）| stop 失败
function mergeGate(checks) {
  if (checks === "passing") return "merge";
  if (checks === "none") return "wait";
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
// 取下一步：硬依赖里有 waiting / parked / skipped 的标成 skipped；其余按序取第一个「硬依赖都 done、参考的步骤都已结束」的 pending。返回 { steps（新数组）, next }
function nextStep(steps) {
  const out = steps.map((s) => ({ ...s }));
  const byN = new Map(out.map((s) => [s.n, s]));
  for (const s of out) {
    if (s.status !== "pending") continue;
    const bad = s.dependsOn.map((d) => byN.get(d)).find((d) => d && ["waiting", "parked", "skipped"].includes(d.status));
    if (bad) { s.status = "skipped"; s.reason = `依赖的第 ${bad.n} 步（${bad.title}）没做成`; continue; }
    const hardOk = s.dependsOn.every((d) => (byN.get(d) || {}).status === "done");
    const refsOk = (s.refs || []).every((d) => (byN.get(d) || { status: "gone" }).status !== "pending");
    if (hardOk && refsOk) return { steps: out, next: s };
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
// 做完一步后调整剩余步骤。交付对象是拆解时定下的：每一步的标题和验收就是它的标识，调整改不了。
// raw 里每个新步骤用 deliverable 写明它接替哪一个还没开工的步骤，只能另写做法（approach）和依赖（dependsOn、refs、needs）；
// 标题、目标、验收、交付标识 key 一律沿用被接替的那一步，raw 里写的标题、目标、验收都不采用。这样没做成的步骤没法换个名字重做：
// 新步骤只可能是某个还没开工的交付，派给实现方的目标和验收还是那个交付自己的；做法里照抄已开工步骤的目标或验收的也拒掉。
// 一个交付只能有一个接替它的新步骤（不能把几个名额都拿去做同一件事）；已经开工的步骤（做完的、等常浩的、放一边的）不能被接替；
// 新步骤不能硬依赖没做成的步骤；没被接替的交付不会悄悄消失，标成 skipped 并记进 dropped。返回 { ok, why, steps, dropped }
function applyAdjust(steps, raw, adjustsUsed) {
  const no = (why) => ({ ok: false, why, steps, dropped: [] });
  const block = adjustBlock(steps, adjustsUsed);
  if (block) return no(block);
  const open = steps.filter(notStarted);
  const openByN = new Map(open.map((s) => [s.n, s]));
  const byN = new Map(steps.map((s) => [s.n, s]));
  const list = Array.isArray(raw) ? raw : [];
  const seen = new Set();
  for (const r of list) {
    const d = r && r.deliverable;
    if (!openByN.has(d)) {
      const at = byN.get(d);
      if (at && at.status !== "replaced") return no(`新步骤要接替的第 ${d} 步「${at.title}」已经开工（${at.status}）：它的交付留在原 PR 上等返修或等常浩，不能另开一步重做`);
      return no(`新步骤「${String((r && r.title) || "").trim()}」没写清 deliverable（它接替哪一个还没开工的步骤）：只能是 ${open.map((s) => s.n).join("、") || "（没有）"} 之一，调整只能给还没开工的交付换做法，不能新增交付`);
    }
    if (seen.has(d)) return no(`有两个新步骤都写了接替第 ${d} 步「${openByN.get(d).title}」：一个交付只能换一个做法，不能拆成几步、也不能把别的事塞进它的名额`);
    seen.add(d);
  }
  const kept = steps.map((s) => {
    if (!notStarted(s)) return { ...s };
    if (seen.has(s.n)) return { ...s, status: "replaced", reason: "被调整掉" };
    return { ...s, status: "skipped", dropped: true, reason: "调整时去掉了这一步的交付" };
  });
  const live = kept.filter((s) => s.status !== "replaced").length;
  // 做法不能是在照抄已开工步骤的目标或验收（拿别的交付的名额去做已经开过工的那件事）
  const squashText = (s) => String(s || "").replace(/[\s\p{P}\p{S}]/gu, "").toLowerCase();
  const started = steps.filter((s) => ["done", "waiting", "parked"].includes(s.status));
  for (const r of list) {
    const ap = squashText(r.approach);
    const hit = ap && started.find((s) => [s.goal, s.acceptance].map(squashText).some((x) => x.length >= 6 && ap.includes(x)));
    if (hit) return no(`新步骤的做法照抄了第 ${hit.n} 步「${hit.title}」的目标或验收：已经开工的步骤留在原 PR 上，不能借别的交付的名额重做`);
  }
  // 标题、目标、验收沿用被接替的那一步；进度员给的做法单独放在 approach 里
  const fixed = list.map((r) => { const o = openByN.get(r.deliverable); return { ...r, title: o.title, goal: o.goal, acceptance: o.acceptance }; });
  const v = validateSteps(fixed, { startN: kept.length + 1, existing: live });
  if (!v.ok) return no(v.why);
  const liveN = new Set(kept.filter((s) => s.status !== "replaced").map((s) => s.n));
  const out = [];
  for (let i = 0; i < v.steps.length; i++) {
    const s = v.steps[i];
    const gone = [...s.dependsOn, ...s.refs].find((d) => !liveN.has(d) && d <= kept.length);
    if (gone) return no(`新步骤 ${s.n} 依赖了已被调整掉的第 ${gone} 步`);
    const dead = s.dependsOn.find((d) => d <= kept.length && ["waiting", "parked", "skipped"].includes(kept[d - 1].status));
    if (dead) return no(`新步骤 ${s.n} 依赖了没做成的第 ${dead} 步，排上也做不了；只是读它的材料就写进 refs`);
    liveN.add(s.n);
    const o = openByN.get(list[i].deliverable);
    out.push({ ...s, key: o.key ?? o.n, approach: String(list[i].approach || "").trim(), status: "pending", prUrl: "", merged: "", reason: "" });
  }
  return { ok: true, why: "", steps: [...kept, ...out], dropped: kept.filter((s) => s.dropped && !byN.get(s.n).dropped).map((s) => s.n) };
}
// 要给常浩看的两种事项整理成统一的样子：
// 挂起项（等常浩确认的 B 类改动，没有执行、不开任何 PR）{ what, why, recommend }——what 写清建议怎么改，具体到文件和改成什么；
// 直接改了的已定内容（kind 为 tuned：任务授权范围内的、数值精修，已合并）{ kind: "tuned", what, before, after, undo }——before / after 是这一处改前改后截图在仓库里的路径
const normPending = (list) => (Array.isArray(list) ? list : []).map((x) => {
  const str = (k) => String((x && x[k]) || "").trim();
  return x && x.kind === "tuned"
    ? { kind: "tuned", what: str("what"), before: str("before"), after: str("after"), undo: str("undo") }
    : { what: str("what"), why: str("why"), recommend: str("recommend") };
}).filter((x) => x.what);
// 一步做完后把 paios-dev 的结果记到步骤上。res: { outcome: "completed", value: { prUrl, merged, pending? } } 或 { outcome: 其他, reason }。
// 没做成时 PR 用 ownPr（按这一步自己的分支查到的），不从停止原因的文字里猜——原因里先出现的可能是它引用的别的 PR；
// 挂起项用 saved（这一步运行时存下来的那一份）：步骤停下了，它挂起的事也不丢。返回新数组
function stepResult(steps, n, res, ownPr, saved) {
  return steps.map((s) => {
    if (s.n !== n) return { ...s };
    if (res && res.outcome === "completed") {
      const v = res.value || {};
      return { ...s, status: "done", prUrl: v.prUrl, merged: v.merged, pending: normPending(v.pending) };
    }
    const reason = String((res && (res.reason ?? res.outcome)) ?? "没有结果");
    return { ...s, status: reason.startsWith("等常浩") ? "waiting" : "parked", prUrl: String(ownPr || ""), reason, pending: normPending(saved) };
  });
}
// 一件分步任务里所有挂起、等常浩确认的改动：[{ step, what, why, recommend }]（直接改了的已定内容带 kind: "tuned"）
const taskPending = (steps) => steps.filter((s) => s.status !== "replaced").flatMap((s) => normPending(s.pending).map((x) => ({ step: s.n, ...x })));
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
// 状态：fixes 已返修次数；hardHits 对上了主 PR diff 的 hardList 命中 [{ file, line }]，整次运行都留着；suggest 审查方提到、但没落到改动里的已定内容建议；
// lastIssues 上一轮要求改的意见（只在紧跟返修的那一轮有）；prevSha 上一轮受审的提交
const reviewInit = (maxFixes) => ({ fixes: 0, maxFixes, hardHits: [], suggest: [], lastIssues: [], prevSha: "" });
// 这一轮怎么审：unchanged 返修没有推任何提交（不用再审，上一轮的意见都还在）| recheck 返修后的复核 | full 完整审查
function reviewMode(state, sha) {
  if (state.lastIssues.length === 0) return "full";
  return sha === state.prevSha ? "unchanged" : "recheck";
}
// 返修没有推任何提交时的结论：上一轮的意见原样算没改
const unchangedReview = (state) => ({ verdict: "fix", issues: [...state.lastIssues], summary: "返修没有推送任何提交，上一轮指出的问题都还在", hardList: state.hardHits.length > 0, unchanged: true });
// 审查通过后、合并前 head 又变了：新提交做完整审查（不带上一轮意见做局部复核）；判过的 hardList 命中留着，新一轮还要再对账
const reviewRestart = (state) => ({ ...state, lastIssues: [], prevSha: "" });
// 一份 diff（受审提交相对 main 的）→ [{ file, isNew, renamed, from, lines: [这次增删的行，去掉 + / - 、压掉多余空白] }]。带引号的路径（中文文件名）按 git 的八进制转义还原；
// 纯重命名没有增删行，renamed 为 true、from 是原路径
function parseDiff(text) {
  const unq = (s) => {
    if (!/^".*"$/.test(s)) return s;
    const bytes = [];
    const body = s.slice(1, -1);
    for (let i = 0; i < body.length; i++) {
      if (body[i] === "\\" && /^[0-7]{3}$/.test(body.slice(i + 1, i + 4))) { bytes.push(parseInt(body.slice(i + 1, i + 4), 8)); i += 3; continue; }
      if (body[i] === "\\" && i + 1 < body.length) { i++; bytes.push(...new TextEncoder().encode(body[i] === "n" ? "\n" : body[i] === "t" ? "\t" : body[i])); continue; }
      bytes.push(...new TextEncoder().encode(body[i]));
    }
    return new TextDecoder().decode(new Uint8Array(bytes));
  };
  const files = [];
  let cur = null;
  for (const raw of String(text || "").split("\n")) {
    const m = raw.match(/^diff --git ("a\/.*"|a\/.*?) ("b\/.*"|b\/.*)$/);
    if (m) { cur = { file: unq(m[2]).replace(/^b\//, ""), isNew: false, renamed: false, from: "", lines: [] }; files.push(cur); continue; }
    if (!cur) continue;
    if (raw.startsWith("new file mode")) { cur.isNew = true; continue; }
    if (raw.startsWith("rename from ")) { cur.renamed = true; cur.from = unq(raw.slice("rename from ".length).trim()); continue; }
    if (raw.startsWith("rename to ") || raw.startsWith("similarity index")) continue;
    if (raw.startsWith("+++") || raw.startsWith("---")) continue;
    if (raw.startsWith("+") || raw.startsWith("-")) { const s = raw.slice(1).replace(/\s+/g, " ").trim(); if (s) cur.lines.push(s); }
  }
  return files;
}
// 会被执行方、工具读取并生效的规则和配置文件（含 AGENTS.override.md、CLAUDE.local.md 这类会被优先读取的覆盖文件）：新增一份也是真实改动，不是「文档里的建议」
const ruleFile = (path) => /(^|\/)(AGENTS|CLAUDE|GEMINI|SKILL)(\.[\w-]+)*\.md$/i.test(path) || /(^|\/)\.(claude|codex|agents|cursor|github|t3)\//.test(path) || /(^|\/)(skills|hooks|commands)\//.test(path);
// 审查结论和确认点分类表、受审提交的 diff 对账。rv.hardKind：审查方判 hardList 时写的 B 类代号；rv.hardEvidence: [{ file, line }]（引的改动行）。
// files 是 parseDiff 的结果，diffOk 为 false 表示 diff 没读到；sw 是分类开关（不传用 CONFIRM_SWITCH）；verified 表示已经让审查方补核过一次。
// 返回 { fresh: 这一轮对上了的命中, still: 之前的命中里还在这一版 diff 里的, bogus: 判了 hardList 却不成立, verify: 代号成立但证据没对上，要先补核 }
// 证据怎么算对上：引的行确实是这次增删的行；或那个文件在这次改动里被重命名了（纯重命名没有增删行，按文件算）。
// 不成立（bogus）：hardKind 不是现在的 B 类代号（归了 A 类的数值精修、任务授权范围内的改动）；
// 引的行只出现在新增的普通文档（md、txt）里——那是建议不是改动；但新增的是生效规则文件（AGENTS.md、CLAUDE.md、skill、hooks 配置等）照样算真实改动。
// 代号成立、证据却没给或对不上：不直接放行，先补核一次（verify）；补核后还对不上才算不成立。
// diff 没读到时保守处理：审查方给的证据都算数，之前的命中都按还在算
function hardCheck(rv, state, files, diffOk, sw, verified) {
  const r = rv || {};
  const squash = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const sameFile = (a, b) => Boolean(a) && Boolean(b) && (a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`));
  // ok 对上了真实改动 | doc 只在新增的普通文档里 | miss 没对上
  const where = (e) => {
    let doc = false;
    for (const f of files || []) {
      if (!sameFile(f.file, e.file) && !sameFile(f.from, e.file)) continue;
      if (f.renamed) return "ok";
      if (!f.lines.some((l) => l.includes(e.line))) continue;
      if (f.isNew && /\.(md|mdx|txt)$/i.test(f.file) && !ruleFile(f.file)) { doc = true; continue; }
      return "ok";
    }
    return doc ? "doc" : "miss";
  };
  const stillThere = () => (diffOk ? state.hardHits.filter((h) => where(h) === "ok") : [...state.hardHits]);
  if (r.unchanged) return { fresh: [], still: [...state.hardHits], bogus: false, verify: false };
  if (!r.hardList) return { fresh: [], still: stillThere(), bogus: false, verify: false };
  const kindOk = CONFIRM_POINTS.some((x) => x.id === String(r.hardKind || "").trim() && confirmCls(x, sw) === "B");
  if (!kindOk) return { fresh: [], still: stillThere(), bogus: true, verify: false };
  const ev = (Array.isArray(r.hardEvidence) ? r.hardEvidence : []).map((e) => ({ file: String((e && e.file) || "").trim(), line: squash(e && e.line) })).filter((e) => e.file && e.line.length >= 4);
  if (!diffOk) return { fresh: hardAssume(r).fresh, still: [...state.hardHits], bogus: false, verify: false };
  const marks = ev.map(where);
  const fresh = ev.filter((_, i) => marks[i] === "ok");
  if (fresh.length > 0) return { fresh, still: stillThere(), bogus: false, verify: false };
  const onlyDocs = ev.length > 0 && marks.every((m) => m === "doc");
  if (onlyDocs || verified) return { fresh: [], still: stillThere(), bogus: true, verify: false };
  return { fresh: [], still: stillThere(), bogus: false, verify: true };
}
// 补核没做成（审查方失败）或 diff 读不到时的保守结论：审查方说碰着就按碰着算，证据用它给的，没给就用它的总结
function hardAssume(rv) {
  const r = rv || {};
  const squash = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const ev = (Array.isArray(r.hardEvidence) ? r.hardEvidence : []).map((e) => ({ file: String((e && e.file) || "").trim(), line: squash(e && e.line) })).filter((e) => e.file && e.line.length >= 4);
  return { fresh: ev.length ? ev : [{ file: "（没对上具体改动行）", line: squash(r.summary) || "审查方判定碰到硬清单或已定内容" }], still: [], bogus: false, verify: false };
}
// 「已合并」时核对合进去的是不是审查通过的那个提交。passedSha 是最近一次审查通过的提交（没有任何版本通过审查时为空）。返回原因，空字符串表示对得上
function mergedCheck(mergedSha, passedSha) {
  if (!passedSha) return "PR 已被合并，但没有任何版本通过审查";
  if (mergedSha !== passedSha) return `PR 已被合并，但合并时的版本 ${String(mergedSha).slice(0, 7)} 不是审查通过的 ${String(passedSha).slice(0, 7)}`;
  return "";
}
// 审查结论 → 下一步。rv: { verdict, issues, summary, hardList, hardEvidence, hardResolved }，check 是 hardCheck 的结果。返回 { action: pass | fix | stop, hard, owner, issues }
// 对上了 diff 的 hardList 命中不直接停：先让实现方把那一处从这个 PR 里拿掉、记成等常浩确认的事（算一次返修）。之前命中的行还在这一版 diff 里就一直按「还碰着」算，
// 只有它没了、或审查方独立核对后写 hardResolved 为 misjudged（撤销误判）才放行；行没了但审查方明说 still（换了个写法还在）也不放行。
// 返修次数用完仍碰着才整步等常浩（owner）。没对上的 hardList（bogus）不算碰着，照审查方其余的结论走。
// extraOk：超过 MAX_FIXES 的返修要先过 extraFixOk（有进展、离收工够），不过就停
function reviewNext(rv, state, extraOk, check) {
  const r = rv || {};
  const hc = check || { fresh: [], still: [], bogus: false };
  const hard = hc.fresh.length > 0 || (hc.still.length > 0 && r.hardResolved !== "misjudged") || (state.hardHits.length > 0 && r.hardResolved === "still");
  if (!hard && r.verdict !== "fix") return { action: "pass", hard: false, owner: false, issues: [] };
  const summary = String(r.summary || "").trim();
  const listed = (Array.isArray(r.issues) ? r.issues : []).map((x) => String(x || "").trim()).filter(Boolean);
  const cite = (xs) => xs.map((e) => `${e.file}：${e.line}`);
  let issues;
  if (r.unchanged) issues = listed;
  else if (hc.fresh.length > 0) issues = [...listed, ...(summary ? [`碰到硬清单或已定内容：${summary}`] : []), ...cite(hc.fresh).map((x) => `要挪出这个 PR 的改动：${x}`)];
  else if (hard) issues = [...listed, `之前判定碰到硬清单或已定内容的改动还在这个 PR 的改动里：${cite(hc.still.length ? hc.still : state.hardHits).join("；").slice(0, 400)}`];
  else issues = listed;
  if (issues.length === 0) issues = [summary || "审查方判了返修但没写意见，重新自查任务和验收"];
  if (state.fixes >= state.maxFixes || (state.fixes >= MAX_FIXES && !extraOk)) return { action: "stop", hard, owner: hard, issues };
  return { action: "fix", hard, owner: false, issues };
}
// 一轮审查之后的状态：对上了的命中留下；没对上的 hardList 记成一条「等常浩确认的建议」；要返修就记下这一轮的意见和受审提交
function reviewAfter(state, sha, rv, nx, check) {
  const r = rv || {};
  const hc = check || { fresh: [], still: [], bogus: false };
  const hits = [...state.hardHits, ...hc.fresh.filter((e) => !state.hardHits.some((h) => h.file === e.file && h.line === e.line))];
  const note = hc.bogus ? `审查方提到、但没落到这个 PR 改动里的已定内容建议：${[r.summary, ...(Array.isArray(r.issues) ? r.issues : [])].map((x) => String(x || "").trim()).filter(Boolean).join("；").slice(0, 300)}` : "";
  return { ...state, fixes: state.fixes + (nx.action === "fix" ? 1 : 0), hardHits: hits, suggest: note && !state.suggest.includes(note) ? [...state.suggest, note] : state.suggest, lastIssues: nx.action === "fix" ? nx.issues : state.lastIssues, prevSha: sha };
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

// 给 paios-dev 的本步任务说明：总任务 + 已完成步骤摘要 + 没合并的参考步骤 + 已挂起等常浩确认的改动 + 本步验收
function composeStepTask(total, steps, step, answers) {
  const done = steps.filter((s) => s.status === "done");
  const byN = new Map(steps.map((s) => [s.n, s]));
  const loose = (step.refs || []).map((d) => byN.get(d)).filter((d) => d && d.status !== "done" && d.status !== "pending" && d.status !== "replaced");
  const held = taskPending(steps.filter((s) => s.n !== step.n)).filter((x) => x.kind !== "tuned");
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
    ...(held.length ? [
      "## 已挂起、等常浩确认的改动（按没有它们继续做）",
      ...held.map((x) => `- 第 ${x.step} 步：${x.what}`),
      "这些改动还没有生效：不要依赖它们，也不要在本步里重做或顺手做掉。",
      "",
    ] : []),
    `## 本步：第 ${step.n} 步「${step.title}」`,
    step.goal ? `目标：${step.goal}` : "",
    step.approach ? `做法（进度员调整后的；目标和验收没变）：${step.approach}` : "",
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

// ───── 夜里要常浩确认的点分两类（常浩 2026-12-08 定，登记在 docs/DECIDED.md）─────
// 确认点分类表：唯一来源，要调整分类只改这张表和下面的开关。实现、审查、拆解三份说明都从 confirmRules 生成，
// 审查方判 hardList 时写的 hardKind 也按这张表核对；这张表是唯一来源，docs/接口约定.md 第 5.7 节只指到这里，不另抄一份。
// cls：A = AI 代常浩确认，直接做，随 PR 合并，做了的记进「代你定」；B = 必须常浩本人确认，夜里不执行、不合并，只挂起那一处；
//      switch = 归 A 还是 B 由 CONFIRM_SWITCH 里同名的开关决定。{HARD_LIST} 由工作流里的硬清单填进去
const CONFIRM_POINTS = [
  { id: "scope", cls: "A", text: "任务点名即授权：指派任务明确点名要优化、改版的范围（页面、区域、功能）里的已定内容，就是这次授权要改的东西，按任务写的限制改（比如「风格不变」、点名保留的元素照保留），不算碰已定内容" },
  { id: "tech", cls: "A", text: "技术选择：用哪个库、怎么拆模块、怎么命名、测试怎么写这类有多个合理做法的事" },
  { id: "replan", cls: "A", text: "拆解调整：一件任务拆成几步、先后顺序、某一步换个做法（不改任务目标）" },
  { id: "detail", cls: "A", text: "未登记的设计细节：docs/DECIDED.md 里没登记的间距、字阶、对比度、文案措辞、版式微调（沿用已有风格，不是换方向）" },
  { id: "merge", cls: "A", text: "审查和检查都通过之后的合并（照合并规则交合并执行器，合进 main 后一次 revert 就能恢复）" },
  { id: "tune", cls: "switch", text: "锁定界面的数值精修：已定界面上的圆角、间距、字号、颜色深浅、线条粗细、对比度微调，整体风格不变" },
  { id: "hard", cls: "B", text: "硬清单动作：{HARD_LIST}" },
  { id: "outside", cls: "B", text: "任务范围之外的已定内容，和任务明确说要保留的东西（docs/DECIDED.md 登记的，或 issue、PR 里常浩说过「定了」的）" },
  { id: "identity", cls: "B", text: "结构和身份：布局和导航结构、煤球怪、执行方配色、交互方式、文案语气——任务没有明确点名要动它们的时候" },
  { id: "visual", cls: "B", text: "新的视觉方向：整体风格或主视觉换方向（夜里先出三版预览放着等常浩挑，不挡别的）" },
  { id: "product", cls: "B", text: "产品方向：目标用户、定位、收费方式、核心业务流程" },
  { id: "owner", cls: "B", text: "只有常浩本人能做的操作：登录、输密码、两步验证、本人验收" },
  { id: "rules", cls: "B", text: "扩大 AI 权限或缩小常浩控制力的规则、全局配置改动" },
];
// 开关：switch 类的确认点现在归哪一类。tune（锁定界面的数值精修）常浩 12-08 定为 A；要改回挂起只改这一处
const CONFIRM_SWITCH = { tune: "A" };
const confirmCls = (p, sw) => (p.cls === "switch" ? ((sw || CONFIRM_SWITCH)[p.id] === "A" ? "A" : "B") : p.cls);
// 按开关把表分成两张清单 { a: [文字], b: [文字], bIds: [B 类的 id] }。sw 不传用 CONFIRM_SWITCH
function confirmPoints(hardList, sw) {
  const text = (x) => x.text.replace("{HARD_LIST}", hardList);
  const of = (c) => CONFIRM_POINTS.filter((x) => confirmCls(x, sw) === c);
  return { a: of("A").map(text), b: of("B").map(text), bIds: of("B").map((x) => x.id) };
}
// 写进三份说明的那一段（实现、审查、拆解共用）
function confirmRules(hardList, sw) {
  const s = sw || CONFIRM_SWITCH;
  const { a } = confirmPoints(hardList, s);
  const bs = CONFIRM_POINTS.filter((x) => confirmCls(x, s) === "B");
  return [
    "## 要常浩确认的事分两类（夜里没有人答复，照这张清单办）",
    "A 类——AI 代常浩确认，直接做，随 PR 合并，做了的写进 PR 正文「代常浩定的」：",
    ...a.map((x) => `- ${x}`),
    "B 类——必须常浩本人确认，夜里不执行、不合并（括号里是这一条的代号）：",
    ...bs.map((x) => `- （${x.id}）${x.text.replace("{HARD_LIST}", hardList)}`),
    "判断一处改动碰没碰已定内容，先对照任务原文：任务点名要改的范围里的改动是授权内的，不是 B 类。",
    "B 类只挂起那一处改动，不挂起整步：这一步其余部分按安全默认（不动那一处、不执行硬清单动作）照做、照审、照合并；被挂起的那一处不执行、不放进 PR（也不另开 PR），只写清建议怎么改（具体到哪个文件、改成什么）、为什么、推荐，等常浩早上确认后再派一件小任务去改。说不清影响的，按最保守的做法做完其余部分，只挂起那一处。任务说明或「常浩睡前答复」里已经写明可以做的 B 类事项，照写明的做。",
    s.tune === "A"
      ? "锁定界面的数值精修现在归 A 类：直接改、随 PR 合并；整体风格跟着变了就不是数值精修，按新的视觉方向办。"
      : "锁定界面的数值精修现在归 B 类（代号 tune）：不直接改，照 B 类挂起。",
    "凡是直接改了已定内容的地方（任务授权范围内的、数值精修），每一处都要留下改前改后截图和一句撤回办法（实现方在交回的 tuned 里逐处写 what、before、after、undo）。",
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
// 没有一步走完到确认合并 → ⚠ 没有产出；提前收工只有每件都做完才叫「提前做完」，否则写「提前收工，不是都做完了」
function nightHeadline(input) {
  const items = input.items || [];
  if (!items.length) return "";
  const c = stepCounts(items);
  const m = Math.max(0, Math.round(Number(input.leftMinutes) || 0));
  const left = m > 0 ? `离收工还有${m >= 60 ? ` ${Math.floor(m / 60)} 小时` : ""} ${m % 60} 分` : "";
  const cuts = shiftCuts(items);
  const cnt = `按步骤算：共 ${c.total} 步，合并 ${c.done}，等你 ${c.waiting}，放一边 ${c.parked}，跳过 ${c.skipped}${c.pending ? `，没开始 ${c.pending}` : ""}。${cuts.length ? `到点没做完：${cuts.join("、")}。` : ""}`;
  if (c.done === 0) return `⚠ 这一晚没有产出：没有一步走完到确认合并（合没合以 PR 和主干为准）。${input.early ? `${left ? `${left}就` : "提前"}收工了，是因为队列里没有能接着做的，不是做完了。` : ""}${cnt}`;
  if (input.early && items.every((x) => x.status === "merged")) return `提前做完：队列里的任务都做完了，时间没到就收工，没有去做待办。${cnt}`;
  if (input.early) return `提前收工${left ? `（${left}）` : ""}：队列里没有能接着做的了，不是都做完了。${cnt}`;
  return cnt;
}
// 指派模式的早报文本。input: { date, startedAt, endedAt（已格式化的字符串）, items, haltReason, ends: [字符串], early: 队列取空且没到点, leftMinutes }
// items: [{ id, title, kind: dev | task, status: merged | waiting-owner | parked | skipped, prUrl, reason, steps, decisions, blockers,
//   pending: [{ step?, what, why, recommend, prUrl }（挂起、等常浩确认的改动）| { step?, kind: "tuned", what, before, after, undo }（直接改了的已定数值精修）] }]
function assignedReport(input) {
  const i = input;
  const tag = { merged: "做完", "waiting-owner": "等你", parked: "放一边", skipped: "没开始" };
  const head = nightHeadline(i);
  const title = `夜班报告 ${i.date}（指派模式，${i.startedAt} 到 ${i.endedAt}）`;
  // 没有产出时这句话放最前面（飞书预览第一眼就看到）
  const lines = head.startsWith("⚠") ? [head, title] : [title, ...(head ? [head] : [])];
  if (i.haltReason) lines.push(`⚠ 这一班中途停班：${i.haltReason}。停班后没有再合并，请先看主干状态。`);
  // 等额度等到收工、负责人设置中途坏了：队列里还有活没做，做没做过别的都要写明
  const stuck = (i.ends || []).filter((x) => /负责人设置用不了|一直在等额度/.test(x));
  if (!i.items.length) lines.push("今晚没有做任何任务：" + (i.ends || []).join("；") + "。");
  else if (stuck.length) lines.push(`收工原因：${stuck.join("；")}。`);
  const decisions = [];
  const blockers = [];
  const pend = [];
  const tuned = [];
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
    const raw = Array.isArray(it.pending) ? it.pending.filter((y) => y && String(y.what || "").trim()) : [];
    for (const x of normPending(raw).map((y, k) => ({ ...y, step: raw[k].step }))) {
      const head = `${it.title || it.id}${x.step ? ` 第 ${x.step} 步` : ""}：${x.what}`;
      if (x.kind === "tuned") {
        tuned.push(`${head}｜${tunedMerged(it, x.step) ? "已合并" : "没确认已合并，以 PR 和主干为准"}｜${x.before && x.after ? `改前 ${x.before}｜改后 ${x.after}` : "⚠ 没附全改前改后截图"}｜撤回：${x.undo || "⚠ 没写撤回办法"}`);
        continue;
      }
      // 挂起项只是文字（没有执行、没有开 PR）：常浩回「改 第 N 项」，白天再派一件小任务去改
      const no = pend.length + 1;
      pend.push(`第 ${no} 项｜${head}${x.why ? `｜为什么：${x.why}` : ""}｜推荐：${x.recommend || "没写"}｜回「改 第 ${no} 项」就派一件小任务去改`);
    }
  }
  lines.push(decisions.length ? "代你定的事：" : "代你定的事：没有。", ...decisions.map((d) => `  · ${d}`));
  lines.push(blockers.length ? "卡在哪：" : "卡在哪：没有。", ...blockers.map((b) => `  · ${b}`));
  // 直接改了的已定内容（任务授权范围内的、数值精修）：已经合并，附改前改后截图和撤回办法
  if (tuned.length) lines.push(`代你改的已定内容（${tuned.length} 处，每处标了合没合并）：`, ...tuned.map((b) => `  · ${b}`));
  // 挂起的 B 类改动：都没有执行（也没有开 PR），等常浩一句话
  lines.push(pend.length ? `等你确认（${pend.length} 项，都没有执行）：` : "等你确认：没有。", ...pend.map((b) => `  · ${b}`));
  const waiting = i.items.some((x) => x.status === "waiting-owner");
  const parked = i.items.some((x) => x.status === "parked" || x.status === "skipped");
  const more = pend.length ? `「等你确认」里还有 ${pend.length} 项。` : "";
  lines.push(`下一步建议：${waiting ? `先回工作台处理「等你」的事。${more}` : parked ? `看一下放一边的原因，决定重做还是改任务。${more}` : pend.length ? "看一下「等你确认」，要执行的回对应那句话。" : tuned.length ? "看一眼「代你改的已定内容」的改前改后截图，不要的照撤回办法撤。" : stuck.length ? "" : "无需动作。"}${stuck.length ? "到工作台「设置 → 负责人」看一眼，换人或重新保存，队列里没做的活都还在。" : ""}`);
  return lines.join("\n");
}
// 早报里一处「代你改的已定内容」合没合并：分步任务看它所在那一步是否已合并，一次做完的看整件是否已合并
function tunedMerged(it, step) {
  if (it && it.kind === "task" && Array.isArray(it.steps) && step) {
    const s = it.steps.find((y) => y && String(y.n) === String(step));
    return Boolean(s && s.status === "done");
  }
  return Boolean(it && it.status === "merged");
}
// 从文本里取第一个 PR 链接：仓库名只认字母数字和 . _ -，链接紧贴中文或标点也不会多吞
const prLink = (s) => (s.match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/) ?? [""])[0];
// @paios-lib-end

export { ROLES, ROLE_NAMES, PEOPLE, parseRoles, rolePicks, samePick, soloReview, tookPart, roleWait, fixPicks, failWord, providerError, quotaOf, NIGHT_GRACE, capTimeout, prLink, lowerRepo, parseResetAt, parseDurationMs, parseQuota, laterIso, boundWait, classifyChecks, mainDecision, mergeGate, parsePrUrl, prIdentity, independentReviewers, MAX_STEPS, MAX_ADJUST, MAX_FIXES, MAX_FIXES_BLOCKER, validateSteps, planProblems, nextStep, adjustBlock, applyAdjust, stepResult, taskPending, fixBudget, stateSig, needProgress, needRescue, applyProgress, reviewInit, reviewMode, unchangedReview, reviewRestart, parseDiff, hardCheck, hardAssume, mergedCheck, reviewNext, reviewAfter, extraFixOk, composeStepTask, sortQueue, taskOutcome, applyPlanQuestions, CONFIRM_POINTS, CONFIRM_SWITCH, confirmPoints, confirmRules, stepCounts, nightHeadline, tunedMerged, assignedReport };
