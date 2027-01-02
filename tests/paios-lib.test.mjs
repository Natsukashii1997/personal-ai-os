// paios.ts 里不能单元测试的纯函数（额度解析、检查归类、PR 归属核对）：@paios-lib 段在 workflows/paios.ts 和 scripts/paios-lib.mjs 各有一份，这里比对文本一致并测行为。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import * as L from "../scripts/paios-lib.mjs";

const grab = (file) => {
  const t = readFileSync(new URL(file, import.meta.url), "utf8");
  const a = t.indexOf("// @paios-lib-begin");
  const b = t.indexOf("// @paios-lib-end");
  assert.ok(a >= 0 && b > a, `${file} 里没有 @paios-lib 段`);
  return t.slice(a, b + "// @paios-lib-end".length);
};
const T = new URL("../workflows/paios.ts", import.meta.url);

test("workflows/paios.ts 和 scripts/paios-lib.mjs 里的纯函数文本一致", () => {
  assert.equal(grab("../workflows/paios.ts"), grab("../scripts/paios-lib.mjs"));
});

// 「paios.ts 去掉类型后语法正确」原来用 node --check 查 .mts，抓不到同一个块里的重复声明（PR #43 第二轮复核 P0，docs/LESSONS.md L-08），
// 已换成 tests/workflow-load.test.mjs：对 workflows/ 下每个 .ts 以 ES 模块真的导入，并用假的 T3 把关键分支跑一遍。
test("版本：paios-dev 第 4 版原样保留、新版本已升，旧版辅助函数带 V4 后缀", () => {
  const t = readFileSync(T, "utf8");
  assert.match(t, /const devV4 = workflow\(\s*"paios-dev",\s*\{ version: 4,/);
  assert.match(t, /const devV5 = workflow\(\s*"paios-dev",\s*\{ version: 5,/);
  assert.match(t, /const devV7 = workflow\("paios-dev", \{ version: 7, .*devBody\(7\)\);/);
  assert.match(t, /const dev = workflow\("paios-dev", \{ version: 8, .*devBody\(8\)\);/);
  assert.match(t, /const nightV3 = workflow\(\s*"paios-night",\s*\{ version: 3,/);
  assert.match(t, /const night = workflow\(\s*"paios-night",\s*\{ version: 5,/);
  assert.match(t, /workflow\("paios-task", \{ version: 2, .*taskBody\(2\)\);/);
  assert.match(t, /const taskWf = workflow\("paios-task", \{ version: 3, .*taskBody\(3\)\);/);
  assert.match(t, /"paios-precheck-assigned",\s*\{ version: 1,/);
  assert.match(t, /"paios-review",\s*\{ version: 3,/);
  assert.match(t, /"paios-precheck",\s*\{ version: 3,/);
  assert.match(t, /"paios-review",\s*\{ version: 2,/);
  assert.match(t, /const ReviewV4 = Schema\.Struct\(\{ verdict: Schema\.Literals\(\["pass", "fix"\]\), issues: Schema\.Array\(Schema\.String\), summary: Schema\.String \}\);/);
  assert.match(t, /brief: reviewBriefV4\(prUrl, p\.task\), returns: ReviewV4,/);
  // 合并请求前同一个 step 里过最后一道门
  assert.equal((t.match(/const g = yield\* lastGate\(/g) || []).length, 2); // dev 5 和 7 各一处（交合并执行器之前）
  for (const n of ["tryAgentsV4", "watchMainV4", "openPrV4", "quotaUntilV4", "reviewBriefV4"]) assert.match(t, new RegExp(`const ${n} =`));
});

test("重放确定性：mark-current 的时钟在步骤里读；工作流体里没有裸的 Date.now()/new Date() 参与步骤参数", () => {
  const t = readFileSync(T, "utf8");
  assert.match(t, /"mark-current", \{ returns: Schema\.Void \}, Effect\.suspend\(/);
  // 第 5 版 tryAgents 不再有 quotaUntil（读时钟的解析在 -quota 步骤里）
  const v5 = t.slice(t.indexOf("const tryAgents = "), t.indexOf("const OpenPr"));
  assert.doesNotMatch(v5, /quotaUntil\(/);
});

const NOW = Date.parse("2026-12-02T12:00:00Z");

test("额度解析：30 秒短限流只冷却约 35 秒", () => {
  const q = L.parseQuota("rate limit; retry in 30s", NOW);
  assert.equal(q.kind, "short");
  assert.equal(q.untilMs - NOW, 35_000);
});

test("额度解析：1h14m 额度耗尽，冷却 1h14m 加 5 分钟余量", () => {
  const q = L.parseQuota("You have exhausted your usage limit. Try again in 1h14m", NOW);
  assert.equal(q.kind, "exhausted");
  assert.equal(q.untilMs - NOW, (74 + 5) * 60_000);
});

test("额度解析：绝对重置时刻优先，长周期不会每 65 分钟误试", () => {
  const q = L.parseQuota("weekly quota exhausted, resets at 2026-12-05T08:00:00Z", NOW);
  assert.equal(q.kind, "exhausted");
  assert.equal(q.untilMs, Date.parse("2026-12-05T08:01:00Z"));
  const e = L.parseQuota("usage limit reached, resets_at 1796299200", NOW);
  assert.equal(e.untilMs, 1796299200 * 1000 + 60_000);
});

test("额度解析：没写时间的耗尽按 65 分钟探测，没写时间的限流按 5 分钟；无关错误不算额度；上限 7 天", () => {
  assert.equal(L.parseQuota("quota exceeded", NOW).untilMs - NOW, 65 * 60_000);
  assert.equal(L.parseQuota("429 too many requests", NOW).untilMs - NOW, 5 * 60_000);
  assert.equal(L.parseQuota("the agent's turn was cut short: failed", NOW).kind, "none");
  assert.equal(L.parseQuota("quota exhausted, try again in 30d", NOW).untilMs - NOW, 7 * 86_400_000);
  assert.equal(L.parseQuota("rate limit retry in 500ms", NOW).untilMs - NOW, 300_000);
});

test("额度并发失败：只推后不提前", () => {
  assert.equal(L.laterIso("2026-12-02T13:00:00.000Z", "2026-12-02T12:30:00.000Z"), "2026-12-02T13:00:00.000Z");
  assert.equal(L.laterIso("2026-12-02T12:00:00.000Z", "2026-12-02T12:30:00.000Z"), "2026-12-02T12:30:00.000Z");
  assert.equal(L.laterIso("", "2026-12-02T12:30:00.000Z"), "2026-12-02T12:30:00.000Z");
});

test("等额度的睡眠：单次 ≤30 分钟、累计 ≤6 小时、不超过截止时间", () => {
  assert.equal(L.boundWait(3 * 3_600_000, NOW, NaN, 0).ms, 30 * 60_000);
  assert.deepEqual(L.boundWait(60_000, NOW, NaN, 6 * 3_600_000), { ms: 0, giveUp: true });
  assert.equal(L.boundWait(3_600_000, NOW, NOW + 10 * 60_000, 0).ms, 10 * 60_000);
  assert.equal(L.boundWait(3_600_000, NOW, NOW - 1, 0).giveUp, true);
});

const R = (s, c) => ({ s, c });
test("检查归类：全绿、有失败、有取消、空、读取失败、待定", () => {
  const ok = { ok: true, status: { state: "success", total: 0 } };
  assert.equal(L.classifyChecks({ ...ok, runs: [R("completed", "success"), R("completed", "skipped")] }), "passing");
  assert.equal(L.classifyChecks({ ...ok, runs: [R("completed", "success"), R("completed", "failure")] }), "failing");
  assert.equal(L.classifyChecks({ ...ok, runs: [R("completed", "failure"), R("in_progress", null)] }), "failing");
  assert.equal(L.classifyChecks({ ...ok, runs: [R("completed", "success"), R("completed", "cancelled")] }), "cancelled");
  assert.equal(L.classifyChecks({ ...ok, runs: [] }), "none");
  assert.equal(L.classifyChecks({ ok: false, runs: [], status: {} }), "unknown");
  assert.equal(L.classifyChecks({ ...ok, runs: [R("completed", "success"), R("queued", null)] }), "pending");
  assert.equal(L.classifyChecks({ ok: true, runs: [], status: { state: "pending", total: 1 } }), "pending");
  assert.equal(L.classifyChecks({ ok: true, runs: [R("completed", "success")], status: { state: "failure", total: 2 } }), "failing");
  assert.equal(L.classifyChecks({ ok: true, runs: [], status: { state: "success", total: 1 } }), "passing");
  assert.equal(L.classifyChecks({ ...ok, runs: [R("completed", "weird")] }), "unknown");
});

test("主干检查决策：只有通过算绿；取消、读取失败、待定接着等，到头记结果不明；没有检查等两轮后记结果不明，哪个仓库都一样", () => {
  assert.equal(L.mainDecision("passing", 0), "green");
  assert.equal(L.mainDecision("failing", 0), "red");
  for (const s of ["cancelled", "unknown", "pending"]) assert.equal(L.mainDecision(s, 5), "continue");
  assert.equal(L.mainDecision("none", 1), "continue");
  assert.equal(L.mainDecision("none", 2), "unknown");
});

test("合并门：只有通过才合并；没有检查再等（哪个仓库都不放行）；失败就停", () => {
  assert.equal(L.mergeGate("passing"), "merge");
  assert.equal(L.mergeGate("none"), "wait");
  assert.equal(L.mergeGate("failing"), "stop");
  assert.equal(L.mergeGate("pending"), "wait");
});

test("第 5 版起合并和退回只走合并执行器：自己合并只留在第 4 版原样副本（watchMainV4 的 gh pr merge、devV4 的 pullRequests.act merge）", () => {
  const src = readFileSync(T, "utf8");
  const watchV4 = [src.indexOf("const watchMainV4 = "), src.indexOf("const devV4 = workflow(")];
  const devV4 = [watchV4[1], src.indexOf("\n);\n", watchV4[1])];               // devV4 定义到它自己的结尾
  assert.ok(watchV4[0] > 0 && watchV4[1] > watchV4[0] && devV4[1] > devV4[0]);
  const inside = (i, [a, b]) => i > a && i < b;
  const where = (i) => src.slice(i - 80, i + 40);
  // 两种自己合并的写法：gh pr merge、T3 的 pullRequests.act(..., "merge")；各自只许出现在第 4 版副本里
  const gh = [...src.matchAll(/"pr", "merge"/g)].map((m) => m.index);
  const act = [...src.matchAll(/pullRequests\.act\([^)]*"merge"/g)].map((m) => m.index);
  assert.ok(gh.length > 0 && act.length > 0);
  for (const i of gh) assert.ok(inside(i, watchV4), `第 4 版副本之外出现 gh pr merge：${where(i)}`);
  for (const i of act) assert.ok(inside(i, devV4), `第 4 版副本之外出现 pullRequests.act merge：${where(i)}`);
  const now = src.slice(src.indexOf("// 主干变红后退回："));               // 第 5 版起的代码从 revertMain 开始
  assert.ok(now.length < src.length && now.length > 0);
  assert.equal((now.match(/merge_act\.py`, "auto"/g) ?? []).length, 2);   // dev 和 devV5 两处合并
  assert.equal((now.match(/merge_act\.py`, "revert"/g) ?? []).length, 1); // revertMain 一处退回
});


test("PR 归属核对：仓库、目标分支、来源分支、跨仓库来源", () => {
  const info = { url: "https://github.com/Natsukashii1997/trainee-hub/pull/90", baseRefName: "main", headRefName: "paios/x", isCrossRepository: false };
  assert.equal(L.prIdentity(info, "natsukashii1997/trainee-hub", "paios/x"), "");
  assert.match(L.prIdentity({ ...info, url: "https://github.com/other/trainee-hub/pull/90" }, "Natsukashii1997/trainee-hub", "paios/x"), /不是当前项目仓库/);
  assert.match(L.prIdentity({ ...info, baseRefName: "dev" }, "Natsukashii1997/trainee-hub", "paios/x"), /不是 main/);
  assert.match(L.prIdentity({ ...info, headRefName: "other" }, "Natsukashii1997/trainee-hub", "paios/x"), /预定的 paios\/x/);
  assert.match(L.prIdentity({ ...info, isCrossRepository: true }, "Natsukashii1997/trainee-hub", "paios/x"), /跨仓库/);
  assert.match(L.prIdentity({ url: "nope" }, "a/b", "x"), /看不懂/);
  assert.deepEqual(L.parsePrUrl(info.url), { full: "Natsukashii1997/trainee-hub", short: "trainee-hub", num: "90" });
});


test("审查方排除所有改过这个 PR 的执行方", () => {
  assert.deepEqual(L.independentReviewers(["codex", "claude", "antigravity"], ["claude"]), ["codex", "antigravity"]);
  assert.deepEqual(L.independentReviewers(["codex", "claude", "antigravity"], ["claude", "codex"]), ["antigravity"]);
  assert.deepEqual(L.independentReviewers(["codex", "claude", "antigravity"], ["claude", "codex", "antigravity"]), []);
});

// ───── 分步推进与指派模式 ─────
const S = (title, deps = [], extra = {}) => ({ title, goal: "", acceptance: `${title}做完`, dependsOn: deps, ...extra });
const mk = (raw) => L.validateSteps(raw).steps.map((s) => ({ ...s, status: "pending", prUrl: "", merged: "", reason: "" }));

test("拆解校验：1 到 8 步、必须有标题和验收、依赖只能指向更早的步骤", () => {
  assert.equal(L.validateSteps([S("a"), S("b", [1])]).ok, true);
  assert.deepEqual(L.validateSteps([S("a"), S("b", [1, 1])]).steps[1].dependsOn, [1]);
  assert.match(L.validateSteps([]).why, /没有拆出/);
  assert.equal(L.validateSteps(Array.from({ length: 9 }, (_, i) => S(`s${i}`))).ok, false);
  assert.equal(L.validateSteps(Array.from({ length: 8 }, (_, i) => S(`s${i}`))).ok, true);
  assert.match(L.validateSteps([{ ...S("a"), title: " " }]).why, /没有标题/);
  assert.match(L.validateSteps([{ ...S("a"), acceptance: "" }]).why, /没有写验收/);
  assert.match(L.validateSteps([S("a", [1])]).why, /不是更早的步骤/);
  assert.match(L.validateSteps([S("a"), S("b", [3])]).why, /不是更早的步骤/);
  assert.match(L.validateSteps([S("a"), S("b", [0])]).why, /不是更早的步骤/);
});

test("依赖跳步：前面卡住时跳到不依赖它的下一步，依赖它的都跳过，都依赖就没有下一步", () => {
  let steps = mk([S("a"), S("b", [1]), S("c"), S("d", [3])]);
  let nx = L.nextStep(steps);
  assert.equal(nx.next.n, 1);
  steps = nx.steps;
  steps[0].status = "waiting"; // 第 1 步等常浩
  nx = L.nextStep(steps);
  assert.equal(nx.next.n, 3); // 跳到不依赖第 1 步的第 3 步
  assert.equal(nx.steps[1].status, "skipped");
  assert.match(nx.steps[1].reason, /第 1 步/);
  steps = nx.steps;
  steps[2].status = "done";
  nx = L.nextStep(steps);
  assert.equal(nx.next.n, 4);
  steps = nx.steps;
  steps[3].status = "done";
  assert.equal(L.nextStep(steps).next, null);
  // 都依赖
  const all = mk([S("a"), S("b", [1]), S("c", [2])]);
  all[0].status = "parked";
  const r = L.nextStep(all);
  assert.equal(r.next, null);
  assert.deepEqual(r.steps.map((x) => x.status), ["parked", "skipped", "skipped"]);
  assert.equal(L.taskOutcome(r.steps), "parked");
});

test("任务总状态：全部做完 done，有等常浩 waiting-owner，其余 parked；被调整掉的不算", () => {
  const st = (...xs) => xs.map((status, i) => ({ n: i + 1, status }));
  assert.equal(L.taskOutcome(st("done", "done")), "done");
  assert.equal(L.taskOutcome(st("done", "replaced")), "done");
  assert.equal(L.taskOutcome(st("done", "waiting", "skipped")), "waiting-owner");
  assert.equal(L.taskOutcome(st("done", "parked")), "parked");
  assert.equal(L.taskOutcome([]), "parked");
});

test("调整剩余步骤：替换所有没做的，序号接在后面，总步数和调整次数有上限", () => {
  let steps = mk([S("a"), S("b", [1]), S("c", [2])]);
  steps[0].status = "done";
  // 调整时每个新步骤用 deliverable 写明它接替哪一个还没开工的步骤（PR #43 复审 P1-4）
  const ok = L.applyAdjust(steps, [S("b2", [1], { deliverable: 2 }), S("c2", [4], { deliverable: 3 })], 0);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.steps.map((x) => `${x.n}:${x.status}`), ["1:done", "2:replaced", "3:replaced", "4:pending", "5:pending"]);
  // 总步数：有效步骤（不含被调整掉的）≤ 8
  // 一个交付只能换一个做法（PR #43 第二轮复核 P1-4）：调整出来的步数不会比没开工的交付多，总步数上限由拆解时把住
  const many = L.applyAdjust(steps, Array.from({ length: 8 }, (_, i) => S(`n${i}`, [], { deliverable: 2 })), 0);
  assert.equal(many.ok, false);
  assert.match(many.why, /一个交付只能换一个做法/);
  assert.equal(L.applyAdjust(steps, [S("n0", [], { deliverable: 2 }), S("n1", [], { deliverable: 3 })], 0).ok, true);
  // 标题和验收沿用被接替的那一步
  assert.deepEqual(ok.steps.slice(3).map((x) => [x.title, x.acceptance]), [["b", "b做完"], ["c", "c做完"]]);
  assert.match(L.applyAdjust(steps, [S("x")], 3).why, /调整次数已用完/);
  assert.match(L.applyAdjust(steps, [S("x", [2], { deliverable: 2 })], 0).why, /被调整掉/);
  assert.equal(steps[1].status, "pending"); // 不改原数组
});

test("本步任务说明：带总任务、已完成步骤摘要、本步验收", () => {
  const steps = mk([S("建表"), S("做页面", [1])]);
  steps[0].status = "done";
  steps[0].prUrl = "https://github.com/a/b/pull/1";
  steps[0].merged = "已合并";
  const t = L.composeStepTask("做一个成员页", steps, steps[1], "");
  assert.match(t, /做一个成员页/);
  assert.match(t, /第 1 步「建表」：已合并（https:\/\/github\.com\/a\/b\/pull\/1）/);
  assert.match(t, /第 2 步「做页面」/);
  assert.match(t, /验收：做页面做完/);
  assert.match(L.composeStepTask("x", mk([S("a")]), mk([S("a")])[0], ""), /（还没有）/);
});

test("队列排序：order 小的先做，没有 order 的排最后，再按加入时间和编号", () => {
  const q = [{ id: "c" }, { id: "b", order: 2 }, { id: "a", order: 1, addedAt: "5" }, { id: "e", addedAt: "2" }, { id: "d", addedAt: "1" }, { id: "z", order: 1, addedAt: "0" }];
  assert.deepEqual(L.sortQueue(q).map((x) => x.id), ["z", "a", "b", "c", "d", "e"]);
  const orig = [...q];
  L.sortQueue(q);
  assert.deepEqual(q, orig);
});

test("指派模式早报：按任务写，含拆几步、做完几步、各步 PR、代定的事、卡点、提前收工", () => {
  const text = L.assignedReport({
    date: "2026-12-03", startedAt: "12-03 23:00", endedAt: "12-04 02:10", haltReason: "", ends: ["队列做完了"], early: true,
    items: [{
      id: "q-1", title: "做成员页", kind: "task", status: "waiting-owner", prUrl: "https://github.com/a/b/pull/1", reason: "第 3 步要常浩定版式",
      steps: [
        { n: 1, title: "建表", status: "done", prUrl: "https://github.com/a/b/pull/1", reason: "" },
        { n: 2, title: "接口", status: "done", prUrl: "https://github.com/a/b/pull/2", reason: "" },
        { n: 3, title: "页面", status: "waiting", prUrl: "", reason: "等常浩：版式" },
        { n: 4, title: "旧步骤", status: "replaced", prUrl: "", reason: "" },
      ],
      decisions: ["分页大小按推荐 20"], blockers: ["第 3 步：版式要常浩定"],
    }],
  });
  assert.match(text, /指派模式/);
  // 队列取空提前收工，但这件任务在等常浩：不能写「提前做完」（L-07，全做完的情形在 tests/night-idle.test.mjs）
  assert.match(text, /提前收工/);
  assert.doesNotMatch(text, /提前做完/);
  assert.match(text, /拆成 3 步，做完 2 步/);
  assert.match(text, /pull\/2/);
  assert.doesNotMatch(text, /旧步骤/);
  assert.match(text, /代你定的事：\n {2}· 做成员页：分页大小按推荐 20/);
  assert.match(text, /卡在哪：/);
  assert.match(text, /下一步建议：先回工作台处理「等你」的事/);
  const empty = L.assignedReport({ date: "d", startedAt: "a", endedAt: "b", items: [], haltReason: "连续 3 件失败，整晚停下", ends: ["已停班：x"], early: false });
  assert.match(empty, /今晚没有做任何任务/);
  assert.match(empty, /中途停班：连续 3 件失败/);
  assert.match(empty, /代你定的事：没有/);
});

test("测试模式不变：night 第 5 版去掉指派模式新增的部分后，和第 3 版逐字一致（只差版本号和 dev 的版本）", () => {
  const t = readFileSync(T, "utf8");
  const cut = (name, next) => t.slice(t.indexOf(`const ${name} = workflow(`), t.indexOf(next));
  const v3 = cut("nightV3", "const night = workflow(");
  let v4 = cut("night", "// ───────────────────────── paios-night-tick");
  const drop = (from, to) => {
    const a = v4.indexOf(from);
    const b = v4.indexOf(to, a);
    assert.ok(a >= 0 && b > a, `找不到 ${from.slice(0, 20)}`);
    v4 = v4.slice(0, a) + v4.slice(b);
  };
  drop("    // 模式：assigned（指派）", "    const fails = ");
  drop("    // 指派模式：只按队列 order", "    const lanes = ");
  v4 = v4.replace('    const lanes = mode === "assigned" ? [yield* assignedLane] : yield* Effect.all', "    const lanes = yield* Effect.all");
  v4 = v4.replace(/      const early = mode === "assigned"[^\n]*\n      const leftMinutes = [^\n]*\n      \/\/ early 只表示[^\n]*\n/, "");
  v4 = v4.replace(", counts, ...(mode === \"assigned\" ? { mode, early, stepCounts: stepCounts(results), headline: nightHeadline({ items: results, early, leftMinutes }) } : {}) };", ", counts };");
  drop('      if (mode === "assigned") {', "      const lines = [");
  v4 = v4.replace("{ version: 5, payload: NightPayload", "{ version: 3, payload: NightPayload").replace("const night = workflow(", "const nightV3 = workflow(");
  assert.equal(v4.trim(), v3.trim());
});

test("paios-dev 第 7 版：autoloop 缺省 true，false 才问；asks 注册了 decide", () => {
  const t = readFileSync(T, "utf8");
  // 在第 7 版自己的入口里核对（分步推进里也有同样的写法，整份文件里搜会被它顶替）
  const v7 = t.slice(t.indexOf('const devBody = '), t.indexOf("// ───────────────────────── paios-night ─────────────────────────"));
  assert.match(v7, /\{ version: 7, payload: DevPayloadV7, returns: DevResult, concurrency: 4, asks: \{ decide:/);
  assert.match(v7, /const auto = p\.autoloop !== false;/);
  assert.match(v7, /yield\* ask\(`ask-impl-\$\{q\}`/);
  // 提示词里要被替换的那句确实存在，否则 autoloop=false 的简报不会生效
  const m = t.match(/const old = "([^"]+)";/);
  assert.ok(m && t.slice(0, t.indexOf("const implBriefFor")).includes(m[1]));
});

test("任务总状态：进度员判定整件已做完而跳过的步骤（notNeeded）算做完", () => {
  const steps = [{ n: 1, status: "done" }, { n: 2, status: "skipped", notNeeded: true }];
  assert.equal(L.taskOutcome(steps), "done");
  // 因依赖没做成而跳过的仍不算做完
  assert.equal(L.taskOutcome([{ n: 1, status: "done" }, { n: 2, status: "skipped" }]), "parked");
});

test("拆解问题：只挡某几步的把那几步标成等常浩，依赖它们的跳过，其余照做；挡整件、没写步骤或写错的整件等", () => {
  const base = mk([S("a"), S("b", [1]), S("c")]);
  const r = L.applyPlanQuestions(base, [{ q: "删旧数据吗", recommendation: "先备份再删", blocksAll: false, steps: [1] }]);
  assert.equal(r.whole, false);
  assert.equal(r.steps[0].status, "waiting");
  assert.match(r.steps[0].reason, /删旧数据吗/);
  assert.equal(r.blockers.length, 1);
  assert.equal(base[0].status, "pending"); // 不改原数组
  const nx = L.nextStep(r.steps);
  assert.equal(nx.next.n, 3); // 第 2 步依赖第 1 步，跳过
  assert.equal(nx.steps[1].status, "skipped");
  assert.equal(L.taskOutcome([...nx.steps.slice(0, 2), { ...nx.steps[2], status: "done" }]), "waiting-owner");
  for (const q of [
    { q: "x", recommendation: "y", blocksAll: true, steps: [] },
    { q: "x", recommendation: "y", blocksAll: false, steps: [] },
    { q: "x", recommendation: "y", blocksAll: false },
    { q: "x", recommendation: "y", blocksAll: false, steps: [9] },
  ]) assert.equal(L.applyPlanQuestions(base, [q]).whole, true, JSON.stringify(q));
  assert.equal(L.applyPlanQuestions([], []).whole, true); // 没拆出步骤
  assert.equal(L.applyPlanQuestions(base, []).whole, false);
});

test("指派模式修复点：分步的每一步和指派的一次做完都带上收工时间（2026-12-22 改，原来做到底不收工），拆解问题不再按推荐记成代定", () => {
  const t = readFileSync(T, "utf8");
  const task = t.slice(t.indexOf('"paios-task",'), t.indexOf("// ───────────────────────── paios-precheck-assigned"));
  assert.match(task, /invoke\(`step-\$\{s\.n\}`, v === 3 \? dev : devV7, \{[^}]*\}/);
  assert.match(task, /fixes: fixBudget\(steps, s\.n\), softUntil: p\.until,/);
  assert.match(task, /lastGate\(haltDate, p\.night !== undefined, p\.until\)/); // 开下一步之前先看截止
  assert.match(task, /returns: ProgressOut[^\n]*\n\s*\}\), opts\)/); // 进度复核也到点收工
  assert.doesNotMatch(task, /按推荐（已问过）/);
  assert.match(task, /applyPlanQuestions\(raw, qs\)/);
  const night = t.slice(t.indexOf("const runAssigned"), t.indexOf("const assignedLane"));
  const devCall = night.match(/invoke\(`item-\$\{it\.id\}`, dev, \{[^}]*\}/)[0];
  assert.match(devCall, /softUntil: p\.until/);
  // 预检第 2 版定义保留且没有定时触发
  assert.match(t, /"paios-precheck",\n  \{ version: 2, payload: Tick \}/);
});

test("paios-dev 第 7 版：独立审查排除所有派过实现的执行方；第 3 轮答复也会交给实现方", () => {
  const t = readFileSync(T, "utf8");
  const v6 = t.slice(t.indexOf("const devBody = "), t.indexOf("// ───────────────────────── paios-review"));
  assert.match(v6, /for \(const x of im\.ran \?\? \[\]\)/);
  assert.match(v6, /for \(let q = 0; q < 4; q\+\+\)/);
  assert.match(v6, /if \(q === 3\) return yield\* stop\(`等常浩：问了 3 轮/);
  assert.match(v6, /选了「换个做法」但没写怎么做/);
  assert.match(t, /return \{ r, who, ran: dispatched \}/);
});

test("审查说明按审查契约 v0.4：只有 P0、P1 判 fix，P2、P3 只作建议", () => {
  const t = readFileSync(T, "utf8");
  const a = t.indexOf("const reviewBrief = ");
  const b = t.indexOf("`;", a);
  const brief = t.slice(a, b);
  assert.ok(a >= 0 && b > a, "找不到 reviewBrief");
  assert.match(brief, /没有 P0、P1 就写 pass/);
  assert.match(brief, /issues：只列 P0、P1/);
  assert.match(brief, /P2、P3[^。]*不挡合并/);
  assert.match(brief, /验收要求的证据[^。]*也算 P1/);
  assert.match(brief, /会把已有功能改坏、缺了关键测试/);
  assert.match(brief, /hardList：[^；]*summary 开头写清/);
  // 等常浩的停止原因要带上 summary，pass 时 issues 为空也不丢理由
  const stops = t.match(/`等常浩：审查方（\$\{reviewedBy\}）判定碰到了硬清单或要常浩定的事[^`]*`/g) || [];
  assert.equal(stops.length, 2);
  // 报告按停止原因里第一个 PR 链接取 prUrl：本次 PR 链接必须排在审查方自由文本前面，摘要里引用别的 PR 也不能取错
  // 用报告实际取链的 L.prLink；摘要里的链接紧贴中文、没有空格也不能取错
  const me = "https://github.com/o/r/pull/34";
  for (const s of stops) {
    for (const summary of ["改了 https://github.com/o/r/pull/26 定过的文案", "改了https://github.com/o/r/pull/26定过的文案"]) {
      // 第 5 版的模板读 rv.value，第 7 版的读 rvv、nx（审查结论和 reviewNext 的结果）
      const reason = new Function("reviewedBy", "prUrl", "rv", "rvv", "nx", `return ${s};`)("codex", me, { value: { issues: [], summary } }, { summary }, { issues: [] });
      assert.ok(reason.includes("改了"), "停止原因要带上 summary");
      assert.equal(L.prLink(reason), me);
    }
  }
  // 读停止原因取链的地方都走 prLink，不再各写一份宽松正则
  assert.doesNotMatch(t, /github\\\.com\\\/\\S\+/);
});

test("prLink：取第一个 PR 链接，紧贴全角标点和中文也不多吞", () => {
  assert.equal(L.prLink("见 https://github.com/a-b/c.d_e/pull/12）：改了https://github.com/x/y/pull/3"), "https://github.com/a-b/c.d_e/pull/12");
  assert.equal(L.prLink("改了https://github.com/x/y/pull/3定过的"), "https://github.com/x/y/pull/3");
  assert.equal(L.prLink("没有链接"), "");
});

test("执行器返回 3 的停班说明：第 5、7 版照录原话、写明名册不一致先拉齐；第 4 版副本原样（digital-twin#498）", () => {
  const src = readFileSync(T, "utf8");
  const v4 = [src.indexOf("const devV4 = workflow("), src.indexOf("const devV5 = workflow(")];
  assert.ok(v4[0] > 0 && v4[1] > v4[0]);
  const fresh = [...src.matchAll(/res\.code === 3\) return yield\* stop\(`等常浩：合并执行器没按策略合（返回 3：[^`]*名册不一致先拉齐名册[^`]*执行器原话：/g)].map((m) => m.index);
  assert.equal(fresh.length, 2);
  for (const i of fresh) assert.ok(i > v4[1], "新说法只在第 5 版起");
  const old = [...src.matchAll(/合并执行器判为例外，要常浩回「合并」/g)].map((m) => m.index);
  assert.equal(old.length, 1);
  assert.ok(old[0] > v4[0] && old[0] < v4[1], "旧说法只留在第 4 版副本");
});

// 把源码按字符分成代码和文字，长度不变：code 只抹掉注释；mask 再抹掉字符串、模板、正则里的文字，
// 模板里 ${…} 的表达式仍算代码。内容正好是 workspace 或 runtimeMode 的字符串留着（带引号的键要认得出来）。
const lex = (raw) => {
  const code = raw.split(""), mask = raw.split(""), stack = [];
  const blank = (arr, a, b) => { for (let k = a; k < b; k += 1) if (arr[k] !== "\n") arr[k] = " "; };
  let i = 0, depth = 0, prev = "\n";
  const text = () => { // 模板里的文字：读到反引号结束，或读到 ${ 进表达式
    const a = i;
    while (i < raw.length && raw[i] !== "`" && !(raw[i] === "$" && raw[i + 1] === "{")) i += raw[i] === "\\" ? 2 : 1;
    blank(mask, a, i);
    if (raw[i] === "`") { i += 1; prev = "`"; } else if (i < raw.length) { stack.push(depth); depth = 0; i += 2; prev = "{"; }
  };
  while (i < raw.length) {
    const c = raw[i], n = raw[i + 1];
    if (c === "/" && (n === "/" || n === "*")) {
      const j = n === "/" ? raw.indexOf("\n", i) : raw.indexOf("*/", i + 2), e = j < 0 ? raw.length : n === "/" ? j : j + 2;
      blank(code, i, e); blank(mask, i, e); i = e;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < raw.length && raw[j] !== c && raw[j] !== "\n") j += raw[j] === "\\" ? 2 : 1;
      if (!/^(workspace|runtimeMode)$/.test(raw.slice(i + 1, j))) blank(mask, i + 1, j);
      i = j + 1; prev = c;
    } else if (c === "`") { i += 1; text(); } else if (c === "/" && /[(,=:[!&|?{};\n]/.test(prev)) {
      let j = i + 1, cls = false;
      while (j < raw.length && raw[j] !== "\n" && (cls || raw[j] !== "/")) { if (raw[j] === "\\") j += 1; else if (raw[j] === "[") cls = true; else if (raw[j] === "]") cls = false; j += 1; }
      blank(mask, i + 1, j); i = j + 1; prev = "/";
    } else if (c === "}" && depth === 0 && stack.length) { depth = stack.pop(); i += 1; text(); } else {
      if (c === "{") depth += 1; else if (c === "}") depth -= 1;
      if (!/\s/.test(c)) prev = c;
      i += 1;
    }
  }
  return { src: code.join(""), mask: mask.join(""), open: stack.length };
};

// 派给执行方的调用：一律 full-access，且在从 origin/main 开的独立 worktree 里做。
// Antigravity 的审批卡看不到命令，夜里不给全权限就卡在没人批的卡上；不开 worktree 会改到主目录。
// 这是源码层的检查，管测试跑不到的路径；真正交给 T3 的参数由 tests/helpers/fake-t3.mjs 在每次派活时查。
const threadProblems = (raw) => {
  const out = [];
  const { src, mask, open } = lex(raw);
  if (open) out.push(`源码没读完整：有 ${open} 层模板没合上，下面的检查不可信`);
  const line = (i) => src.slice(i, src.indexOf("\n", i)).slice(0, 60);
  const span = (open) => { let b = open, d = 0; for (; b < mask.length; b += 1) { if (mask[b] === "{") d += 1; else if (mask[b] === "}") { d -= 1; if (d === 0) break; } } return [open, b + 1]; };
  const around = (i) => { let a = i, d = 0; for (; a >= 0; a -= 1) { if (mask[a] === "}") d += 1; else if (mask[a] === "{") { if (d === 0) break; d -= 1; } } return span(a); };
  const words = (word, a = 0, b = mask.length) => [...mask.slice(a, b).matchAll(new RegExp(String.raw`\b${word}\b`, "g"))].map((m) => a + m.index);
  // 只有「只交报告」（#196）许从 reportBase 开：没接 GitHub 的项目没有 origin/main。照样得是独立 worktree，出了那条工作流就不许用
  const WT = String.raw`\{\s*type:\s*"worktree"(?: as const)?,\s*baseRef:\s*(?:"origin\/main"|reportBase),?\s*\}`;
  const from = src.search(/workflow\(\s*"paios-report"/), next = mask.slice(from + 1).search(/\n(?:const \w+ = )?workflow\(/), to = next < 0 ? src.length : from + 1 + next;
  for (const i of words("reportBase")) if (from < 0 || i < from || i >= to) out.push(`reportBase 只许「只交报告」用：${line(i)}`);
  // 共用的 worktree 配置：叫什么名字、带不带类型标注、包不包 Object.freeze 都行，但只许定义后原样交给 workspace，不许再改、再传给别处
  const defs = [...src.matchAll(new RegExp(String.raw`const (\w+)(?:\s*:[^=]+?)?\s*=\s*(?:Object\.freeze\(\s*)?${WT}\s*\)?;`, "g"))].filter((m) => mask.startsWith("const ", m.index));
  const names = [...new Set(defs.map((m) => m[1]))], defAt = new Set(defs.map((m) => m.index + 6));
  for (const n of names) {
    for (const i of words(n)) {
      const isUse = /workspace: $/.test(mask.slice(Math.max(0, i - 11), i)) && /^\s*[,}]/.test(mask.slice(i + n.length, i + n.length + 3));
      if (!defAt.has(i) && !isUse) out.push(`${n} 只许定义后原样交给 workspace，不许改写或另作他用：${line(i)}`);
    }
  }
  const okSpace = (i) => new RegExp(String.raw`^workspace:\s*(?:(?:${names.join("|") || "(?!)"})\b|${WT})`).test(src.slice(i, i + 160));
  const okMode = (i) => src.startsWith('runtimeMode: "full-access"', i);
  // workspace、runtimeMode 这两个词在代码里（字符串和注释里的不算）每出现一次都得是规定写法：调用处展开后再覆盖、换成别的变量、写成带引号的键，都过不去
  for (const i of words("workspace")) if (!okSpace(i)) out.push(`workspace 只许交从 origin/main 开的 worktree：${line(i)}`);
  for (const i of words("runtimeMode")) if (!okMode(i)) out.push(`runtimeMode 只许 full-access：${line(i)}`);
  // 派活的配置（同时带 brief 和 returns 的对象）：两样都得写在这个对象里
  const calls = [...mask.matchAll(/[{,]\s*brief: /g)].map((m) => around(m.index + m[0].length)).filter(([a, b]) => /[{,]\s*returns: /.test(mask.slice(a, b)));
  for (const [a, b] of calls) {
    const head = src.slice(a, b).replace(/\s+/g, " ").slice(0, 90);
    if (!words("runtimeMode", a, b).some(okMode)) out.push(`没带 runtimeMode: "full-access"：${head}`);
    if (!words("workspace", a, b).some(okSpace)) out.push(`没在 worktree 里做：${head}`);
  }
  // 调用处：要么直接写全，要么展开一份配置后只补 model（怎么换行、带不带末尾逗号不管）；派活只有 agent.try 一个入口
  for (const m of mask.matchAll(/\bagent\.try\(/g)) {
    const [a, b] = span(mask.indexOf("{", mask.indexOf(",", m.index))), arg = mask.slice(a, b), flat = src.slice(a, b).replace(/\s+/g, " ").replace(/,\s*\}$/, " }");
    const fine = arg.includes("...") ? /^\{ \.\.\.\w+\([\w[\].]+\), model: (?:MODELS|models)\[[\w[\].]+\] \}$/.test(flat) : /[{,]\s*brief: /.test(arg) && /[{,]\s*returns: /.test(arg);
    if (!fine) out.push(`调用处展开之后只许补 model：${flat.slice(0, 90)}`);
  }
  for (const m of mask.matchAll(/\bagent\.(?!try\()\w+\(|(?<![.\w])agent\(/g)) out.push(`派活只许走 agent.try：${m[0]}`);
  return { calls: calls.length, out };
};

test("派给执行方的每一处调用都是 full-access 加独立 worktree（workflows/ 下每个文件）", () => {
  for (const [f, atLeast] of [["paios.ts", 20], ["paios-verify.ts", 4]]) {
    const r = threadProblems(readFileSync(new URL(`../workflows/${f}`, import.meta.url), "utf8"));
    assert.ok(r.calls >= atLeast, `${f} 里只认出 ${r.calls} 处派给执行方的调用，认法失效了`);
    assert.deepEqual(r.out, [], f);
  }
});

test("反例：漏写权限、换权限、不开 worktree、改写共用配置、调用处展开后覆盖，各自变红；换名字、加类型、换排版、文字里提到这两个词不红", () => {
  const src = readFileSync(new URL("../workflows/paios-verify.ts", import.meta.url), "utf8");
  const DEF = 'const ws = { type: "worktree" as const, baseRef: "origin/main" };';
  const bad = (from, to, s = src) => { assert.ok(s.includes(from), from); return threadProblems(s.replace(from, to)).out.join("\n"); };
  assert.match(bad(', runtimeMode: "full-access", timeout: "1 minute"', ', timeout: "1 minute"'), /没带 runtimeMode/);
  assert.match(bad('runtimeMode: "full-access", timeout: "1 minute"', 'runtimeMode: "approval-required", timeout: "1 minute"'), /只许 full-access/);
  assert.match(bad("model: CLAUDE, workspace: ws,", "model: CLAUDE,"), /没在 worktree 里做/);
  assert.match(bad(DEF, 'const ws = { type: "project" as const };'), /workspace 只许交从 origin\/main 开的 worktree/);
  // #80 审查第 3 轮：定义没变、用法没变，中途把共用配置改掉
  assert.match(bad(DEF, `${DEF} ws.baseRef = "HEAD";`), /ws 只许定义后原样交给 workspace，不许改写/);
  assert.match(bad(DEF, `${DEF} Object.assign(ws, { type: "project" });`), /ws 只许定义后原样交给 workspace/);
  assert.match(bad(DEF, `${DEF} const alias = ws;`), /ws 只许定义后原样交给 workspace/);
  // #80 审查第 4 轮：改写藏在模板的 ${} 里、藏在带 // 的字符串后面，照样认得出
  assert.match(bad(DEF, `${DEF} const note = \`看这里 \${Object.assign(ws, { baseRef: "HEAD" })} 完\`;`), /ws 只许定义后原样交给 workspace/);
  assert.match(bad(DEF, `${DEF} const u = "https://example.test/a"; ws.baseRef = "HEAD";`), /ws 只许定义后原样交给 workspace/);
  // #80 审查第 2 轮：配置对象本身没问题，调用处展开之后再覆盖
  const main = readFileSync(T, "utf8"), site = "{ ...mk(who), model: models[who] }";
  const over = (extra) => bad(site, `{ ...mk(who), model: models[who], ${extra} }`, main);
  assert.match(over('workspace: { type: "project" }'), /workspace 只许交从.*\n调用处展开之后只许补 model/);
  assert.match(over("workspace: here"), /workspace 只许交从/);
  assert.match(over('"workspace": { type: "project" }'), /workspace 只许交从.*\n调用处展开之后只许补 model/);
  assert.match(over('["runtimeMode"]: "approval-required"'), /只许 full-access.*\n调用处展开之后只许补 model/);
  assert.match(over('runtimeMode: "approval-required"'), /只许 full-access.*\n调用处展开之后只许补 model/);
  assert.match(over("...loose"), /调用处展开之后只许补 model/);
  assert.match(bad(site, `${site}; yield* agent.run(name, mk(who))`, main), /派活只许走 agent\.try/);
  // #196：只交报告能从本地分支开，但还得是独立 worktree、全权限；这个口子别的工作流用不了，也不能换成随便一个变量
  const REP = 'const reportWs = { type: "worktree" as const, baseRef: reportBase };';
  assert.match(bad(REP, 'const reportWs = { type: "project" as const };', main), /workspace 只许交从/);
  assert.match(bad(REP, 'const reportWs = { type: "worktree" as const, baseRef: p.project };', main), /workspace 只许交从/);
  assert.match(bad(REP, `${REP} reportWs.type = "project";`, main), /reportWs 只许定义后原样交给 workspace/);
  assert.match(bad('workspace: reportWs, runtimeMode: "full-access"', "workspace: reportWs", main), /没带 runtimeMode/);
  assert.match(bad(DEF, 'const ws = { type: "worktree" as const, baseRef: reportBase };'), /reportBase 只许「只交报告」用/);
  assert.match(bad(DEF, 'const ws = { type: "worktree" as const, baseRef: reportBase };', main), /reportBase 只许「只交报告」用/);
  // 紧跟在它后面新加一条、写成 const 名字 = workflow( 的，也借不到
  const NEXT = "// ───────────────────────── paios-precheck";
  assert.match(bad(NEXT, `const evil = workflow("evil", {}, function* (p) { const reportBase = "HEAD"; const evilWs = { type: "worktree" as const, baseRef: reportBase }; });\n${NEXT}`, main), /reportBase 只许「只交报告」用/);
  // 同名的共用配置有一处不是 worktree：那一处算另作他用
  assert.match(bad(DEF, 'const ws = { type: "project" as const };', main), /ws 只许定义后原样交给 workspace/);
  // 不该红的：换个名字并冻结、带类型标注并换行、调用处换行加末尾逗号、注释和字符串里提到这两个词
  const renamed = (def) => threadProblems(src.replace(DEF, def).replaceAll("workspace: ws", "workspace: worktree")).out.join("\n");
  assert.equal(renamed('const worktree = Object.freeze({ type: "worktree" as const, baseRef: "origin/main" });'), "");
  assert.equal(renamed('const worktree: Readonly<Workspace> = Object.freeze({\n      type: "worktree",\n      baseRef: "origin/main",\n    });'), "");
  assert.equal(bad(site, "{\n        ...mk(who),\n        model: models[who],\n      }", main), "");
  assert.equal(bad(DEF, `// workspace 必须用独立 worktree，runtimeMode 必须给全\n    ${DEF} // workspace 就是它`), "");
  assert.equal(bad(DEF, `${DEF} const note = "runtimeMode is full access"; const tip = 'workspace: use a worktree'; const t = \`workspace 和 runtimeMode 都别动，ws 也别动\`;`), "");
});

test("各家默认模型：paios-verify.ts 里那三行和 paios.ts 的 MODELS 逐字一致", () => {
  const main = readFileSync(T, "utf8"), verify = readFileSync(new URL("../workflows/paios-verify.ts", import.meta.url), "utf8");
  const lit = (src, re) => { const m = src.match(re); assert.ok(m, String(re)); return m[1]; };
  for (const [who, name] of [["claude", "CLAUDE"], ["codex", "CODEX"], ["antigravity", "AGY"]]) {
    assert.equal(lit(verify, new RegExp(`const ${name} = (\\{.*\\});`)), lit(main, new RegExp(`^  ${who}: (\\{.*\\}),$`, "m")), who);
  }
});

// 第 4 版是原样副本：还没结束的旧运行靠它按原路径重放，改一个字重放就对不上（PR #50 第一次提交就误改过 devV4 的停班说明）。
const v4Print = (src) => {
  const a = src.indexOf("const quotaUntilV4 = "), d = src.indexOf("const devV4 = workflow("), b = src.indexOf("\n);\n", d) + 4, r = src.indexOf("const reviewBriefV4 = ");
  assert.ok(a > 0 && d > a && b > d && r > 0, "没找到第 4 版副本的起止");
  const parts = [src.slice(a, b), src.match(/^const MERGE_EXECUTOR_REPOS_V4 = .*$/m)[0], src.slice(r, src.indexOf("`;\n", r) + 2)];
  return createHash("sha256").update(parts.join("\n")).digest("hex");
};
const V4_PRINT = "da19c1093401b55a37eaae66903bce7a6cdad4c0a168dd7a5b42c962c0968cb0";

test("第 4 版原样副本一个字不改：quotaUntilV4 到 devV4 结尾、旧的 7 个仓库名单、reviewBriefV4 的指纹不变", () => {
  const src = readFileSync(T, "utf8");
  assert.equal(v4Print(src), V4_PRINT, "第 4 版副本被改了。它只为旧运行重放保留，新行为写进第 5 版起的代码；确实要动它，先用 t3 workflow list 确认没有还没结束的第 4 版运行，再更新这里的指纹");
  // 反例：副本里改一个字、名单里加一个仓库，指纹都会变；副本之外的改动不影响
  assert.notEqual(v4Print(src.replace("合并执行器判为例外，要常浩回「合并」", "合并执行器没按策略合")), V4_PRINT);
  assert.notEqual(v4Print(src.replace('const MERGE_EXECUTOR_REPOS_V4 = ["digital-twin"', 'const MERGE_EXECUTOR_REPOS_V4 = ["personal-ai-os", "digital-twin"')), V4_PRINT);
  assert.equal(v4Print(src.replace("const devV5 = workflow(", "/* 别处的改动 */ const devV5 = workflow(")), V4_PRINT);
});
