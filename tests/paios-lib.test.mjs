// paios.ts 里不能单元测试的纯函数（额度解析、检查归类、PR 归属核对）：@paios-lib 段在 workflows/paios.ts 和 scripts/paios-lib.mjs 各有一份，这里比对文本一致并测行为。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { mkdtempSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

test("paios.ts 去掉类型后语法正确（按 .mts 检查）", () => {
  const dir = mkdtempSync(join(tmpdir(), "paios-syntax-"));
  copyFileSync(T, join(dir, "paios.mts"));
  const r = spawnSync(process.execPath, ["--check", join(dir, "paios.mts")], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});

test("版本：paios-dev 第 4 版原样保留、新版本已升，旧版辅助函数带 V4 后缀", () => {
  const t = readFileSync(T, "utf8");
  assert.match(t, /const devV4 = workflow\(\s*"paios-dev",\s*\{ version: 4,/);
  assert.match(t, /const dev = workflow\(\s*"paios-dev",\s*\{ version: 5,/);
  assert.match(t, /const night = workflow\(\s*"paios-night",\s*\{ version: 3,/);
  assert.match(t, /"paios-review",\s*\{ version: 3,/);
  assert.match(t, /"paios-precheck",\s*\{ version: 2,/);
  assert.match(t, /"paios-review",\s*\{ version: 2,/);
  assert.match(t, /const ReviewV4 = Schema\.Struct\(\{ verdict: Schema\.Literals\(\["pass", "fix"\]\), issues: Schema\.Array\(Schema\.String\), summary: Schema\.String \}\);/);
  assert.match(t, /brief: reviewBriefV4\(prUrl, p\.task\), returns: ReviewV4,/);
  // 合并请求前同一个 step 里过最后一道门
  assert.equal((t.match(/const g = yield\* lastGate\(/g) || []).length, 2);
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

test("主干检查决策：只有通过算绿；取消、读取失败、待定接着等，到头记结果不明；没有检查只有名单内的仓库算绿", () => {
  assert.equal(L.mainDecision("passing", 0, "a/b"), "green");
  assert.equal(L.mainDecision("failing", 0, "a/b"), "red");
  for (const s of ["cancelled", "unknown", "pending"]) assert.equal(L.mainDecision(s, 5, "a/b"), "continue");
  assert.equal(L.mainDecision("none", 1, "a/b"), "continue");
  assert.equal(L.mainDecision("none", 2, "a/b"), "unknown");
  assert.equal(L.mainDecision("none", 2, "Natsukashii1997/PostPane"), "green");
});

test("合并门：只有通过才合并；没有检查只有名单内的仓库放行，其余再等；失败就停", () => {
  assert.equal(L.mergeGate("passing", "a/b"), "merge");
  assert.equal(L.mergeGate("none", "a/b"), "wait");
  assert.equal(L.mergeGate("none", "natsukashii1997/postpane"), "merge");
  assert.equal(L.mergeGate("failing", "a/b"), "stop");
  assert.equal(L.mergeGate("pending", "a/b"), "wait");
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

test("退回参数：按实际父提交数决定是否加 -m 1", () => {
  assert.equal(L.parentCount("abc def"), 1);
  assert.equal(L.parentCount("abc def ghi"), 2);
  assert.deepEqual(L.revertArgs("abc", 1), ["revert", "--no-edit", "abc"]);
  assert.deepEqual(L.revertArgs("abc", 2), ["revert", "--no-edit", "-m", "1", "abc"]);
});

test("审查方排除所有改过这个 PR 的执行方", () => {
  assert.deepEqual(L.independentReviewers(["codex", "claude", "antigravity"], ["claude"]), ["codex", "antigravity"]);
  assert.deepEqual(L.independentReviewers(["codex", "claude", "antigravity"], ["claude", "codex"]), ["antigravity"]);
  assert.deepEqual(L.independentReviewers(["codex", "claude", "antigravity"], ["claude", "codex", "antigravity"]), []);
});
