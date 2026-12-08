// 工作流文件要真的能被加载、关键分支要真的被执行过。
// 来由：PR #43 第二轮复核发现 workflows/paios.ts 同一个块里声明了两次 `const pre`，T3 一加载就报 SyntaxError；
// 原来那条「去掉类型后语法正确」的测试用的是 node --check，对 .mts 抓不到重复声明——检查方法本身有漏洞（docs/LESSONS.md L-08）。
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadWorkflows } from "./helpers/fake-t3.mjs";

const DIR = fileURLToPath(new URL("../workflows/", import.meta.url));
const FILE = join(DIR, "paios.ts");
// 以 ES 模块真的导入去掉类型后的文件（和 T3 加载它的方式一样会完整解析），T3、Schema、Effect 等全局用什么都能点能调的占位顶上
const LOADER = `
const P = new Proxy(function () {}, { get: (_, k) => (k === "then" || typeof k === "symbol" ? undefined : P), apply: () => P, construct: () => P });
for (const k of ["T3", "Schema", "Effect", "Option", "Duration", "Schedule", "Layer", "Stream", "Data"]) globalThis[k] = P;
try { await import(process.argv[1]); console.log("loaded"); } catch (e) { console.log(e && e.name + ": " + e.message); process.exit(1); }
`;
function importAsModule(path) {
  const dir = mkdtempSync(join(tmpdir(), "paios-load-"));
  const target = join(dir, "wf.mts");
  copyFileSync(path, target);
  return spawnSync(process.execPath, ["--input-type=module", "-e", LOADER, target], { encoding: "utf8" });
}

test("workflows/ 下每个 .ts 去掉类型后都能以 ES 模块导入（完整解析加顶层执行）", () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith(".ts"));
  assert.ok(files.includes("paios.ts") && files.includes("paios-verify.ts"), files.join(","));
  for (const f of files) {
    const r = importAsModule(join(DIR, f));
    assert.equal(r.status, 0, `${f} 加载失败：${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /loaded/);
  }
});

test("反例：同一个块里重复声明会让加载测试变红（node --check 抓不到的那一类）", () => {
  const dir = mkdtempSync(join(tmpdir(), "paios-load-bad-"));
  const bad = join(dir, "bad.ts");
  writeFileSync(bad, 'const { workflow } = T3;\nworkflow("x", { version: 1 }, function* (p: any) {\n  for (let r = 0; r < 2; r++) {\n    const pre = r;\n    const pre = r + 1;\n  }\n});\n');
  const r = importAsModule(bad);
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /SyntaxError: Identifier 'pre' has already been declared/);
  // 缺运行环境不算解析错误：没有占位的全局会报 ReferenceError，和 SyntaxError 分得开
  const ref = join(dir, "ref.ts");
  writeFileSync(ref, "const x: number = notDefinedAnywhere.value;\n");
  assert.match(importAsModule(ref).stdout, /ReferenceError/);
});

// ───── 用假的 T3 把 paios-dev 第 7 版真的跑起来 ─────
const PR = "https://github.com/o/r/pull/7";
const HOLD = "https://github.com/o/r/pull/8";
const A = "a".repeat(40);
const B = "b".repeat(40);
const done = (value) => ({ outcome: "done", value });
const PASS = { verdict: "pass", issues: [], summary: "通过" };
const IMPL = { prUrl: PR, summary: "做完了", blocked: "" };
// 一个假的仓库和 gh：PR 的状态、待合小 PR 名单、diff 都能在用例里改
function world(over = {}) {
  const w = {
    pr: { url: PR, state: "OPEN", baseRefName: "main", headRefName: "paios/t1", headRefOid: A, isCrossRepository: false, mergeCommit: null },
    holds: [], holdsFail: false, readyFail: false, commits: { [PR]: ["m1"] }, diff: "", calls: [], briefs: {}, ...over,
  };
  w.sh = (cmd, args) => {
    const a = args.join(" ");
    w.calls.push(`${cmd} ${a}`);
    const ok = (out) => ({ code: 0, out });
    if (cmd === "git" && a.includes("remote get-url")) return ok("https://github.com/o/r.git\n");
    if (cmd === "gh" && args[0] === "pr" && args[1] === "view" && a.includes("url,state,baseRefName")) return ok(JSON.stringify(w.pr));
    if (cmd === "gh" && args[0] === "pr" && args[1] === "view" && a.includes("commits")) return w.commits[args[2]] ? ok(JSON.stringify(w.commits[args[2]])) : { code: 1, out: "no" };
    if (cmd === "gh" && args[0] === "pr" && args[1] === "view" && a.includes("mergeCommit")) return ok(`${"c".repeat(40)}\n`);
    if (cmd === "gh" && args[0] === "pr" && args[1] === "list" && a.includes("isDraft")) return w.holdsFail ? { code: 1, out: "API rate limit" } : ok(JSON.stringify(w.holds));
    if (cmd === "gh" && args[0] === "pr" && args[1] === "list") return ok("[]");
    if (cmd === "gh" && args[0] === "pr" && args[1] === "ready") return w.readyFail ? { code: 1, out: "denied" } : ok("");
    if (cmd === "gh" && args[0] === "api" && a.includes("/compare/")) return ok(typeof w.diff === "function" ? w.diff(a) : w.diff);
    if (cmd === "gh" && args[0] === "api" && a.includes("check-runs")) return ok('{"s":"completed","c":"success"}\n');
    if (cmd === "gh" && args[0] === "api" && a.includes("/status")) return ok('{"state":"success","total":0}');
    if (cmd === "python3" && a.includes("merge_act.py auto")) { w.pr = { ...w.pr, state: "MERGED", mergeCommit: { oid: "c".repeat(40) } }; return ok("merged"); }
    return { code: 1, out: `没有桩：${cmd} ${a}` };
  };
  w.prWait = async () => ({ state: "open", checks: "passing" });
  w.agents = (handlers) => async (name, cfg) => {
    w.briefs[name] = cfg.brief;
    for (const [prefix, f] of Object.entries(handlers)) if (name.startsWith(prefix)) return done(typeof f === "function" ? f(name, cfg) : f);
    return { outcome: "failed", reason: `没有脚本：${name}` };
  };
  return w;
}
const runDev = (w, handlers, payload = {}, extra = {}) =>
  loadWorkflows(FILE, { sh: w.sh, prWait: (...a) => w.prWait(...a), agent: w.agents(handlers), ...extra }).run("paios-dev", { project: "/p", task: "精修设置页", id: "t1", ...payload });

test("第 7 版真的跑一遍：实现 → 审查通过 → 交合并执行器 → 主干检查通过", async () => {
  const w = world();
  const r = await runDev(w, { impl: IMPL, review: PASS });
  assert.equal(r.outcome, "completed", JSON.stringify(r));
  assert.equal(r.value.merged, "已合并");
  assert.equal(r.value.prUrl, PR);
  assert.ok(w.calls.some((c) => c.includes(`merge_act.py auto o/r#7@${A}`)), "合并执行器收到的是审查通过的那个提交");
});

test("复核 P2：第 7 版白天（autoloop 为 false）实现方有要选的事就停下问；夜里不问、照做", async () => {
  const asks = [];
  let n = 0;
  const impl = () => ({ ...IMPL, ...(n++ === 0 ? { question: "用哪个库？", recommendation: "用内置模块" } : {}) });
  let w = world();
  const day = await runDev(w, { impl, review: PASS }, { autoloop: false }, { ask: (name, cfg) => { asks.push(`${name}：${cfg.title}`); return { choice: "按推荐" }; } });
  assert.deepEqual(asks, ["ask-impl-0：用哪个库？"]);
  assert.equal(day.outcome, "completed", JSON.stringify(day));
  assert.match(w.briefs["impl-q1-0"], /常浩的答复（问：用哪个库？）：按推荐：用内置模块/);
  assert.match(w.briefs["impl-0"], /把问题写进 question/);
  // 夜里：同样的实现方结果，不提问，也不重做
  n = 0;
  asks.length = 0;
  w = world();
  const night = await runDev(w, { impl, review: PASS }, {}, { ask: (name) => { asks.push(name); return { choice: "按推荐" }; } });
  assert.deepEqual(asks, []);
  assert.equal(night.outcome, "completed");
  assert.equal(w.briefs["impl-q1-0"], undefined);
  assert.doesNotMatch(w.briefs["impl-0"], /把问题写进 question/);
  // 白天没人答复：等常浩
  n = 0;
  const silent = await runDev(world(), { impl, review: PASS }, { autoloop: false }, { ask: () => null });
  assert.equal(silent.outcome, "stopped");
  assert.match(silent.reason, /^等常浩：用哪个库？（没人答复/);
});

test("复核 P1-1：审查通过的是 A，别人先把另一个提交 B 合进去了——不能记成成功", async () => {
  // 等检查时发现 PR 已被合并，回读 head 是 B（不是受审的 A）
  let w = world();
  w.prWait = async () => { w.pr = { ...w.pr, state: "MERGED", headRefOid: B, mergeCommit: { oid: "c".repeat(40) } }; return { state: "merged", checks: "passing" }; };
  const other = await runDev(w, { impl: IMPL, review: PASS });
  assert.equal(other.outcome, "stopped", JSON.stringify(other));
  assert.match(other.reason, /^等常浩：PR 已被合并，但合并时的版本 bbbbbbb 不是审查通过的 aaaaaaa/);
  // 合并前回读时才发现被合了、合的是 B：同样不算成功
  w = world();
  let reads = 0;
  const sh0 = w.sh;
  w.sh = (cmd, args) => {
    if (cmd === "gh" && args.join(" ").includes("url,state,baseRefName") && ++reads === 2) w.pr = { ...w.pr, state: "MERGED", headRefOid: B, mergeCommit: { oid: "c".repeat(40) } };
    return sh0(cmd, args);
  };
  const late = await runDev(w, { impl: IMPL, review: PASS });
  assert.equal(late.outcome, "stopped", JSON.stringify(late));
  assert.match(late.reason, /不是审查通过的 aaaaaaa/);
  // 别人合进去的正好是受审的 A：照常算已被合并
  w = world();
  w.prWait = async () => { w.pr = { ...w.pr, state: "MERGED", mergeCommit: { oid: "c".repeat(40) } }; return { state: "merged", checks: "passing" }; };
  const same = await runDev(w, { impl: IMPL, review: PASS });
  assert.equal(same.outcome, "completed", JSON.stringify(same));
  assert.equal(same.value.merged, "已被合并");
});

const NAV = '<nav class="topbar">数据 设置</nav>';
const diffNav = (withNav) => ["diff --git a/web/index.html b/web/index.html", "--- a/web/index.html", "+++ b/web/index.html", "@@ -1 +1 @@", ...(withNav ? ['-<nav class="sidebar">数据 设置</nav>', `+${NAV}`] : []), "-.hint { color: #999; }", "+.hint { color: #6b6b6b; }"].join("\n");
const HARD_NAV = { verdict: "pass", issues: [], summary: "把已定的左侧栏导航改成了顶栏", hardList: true, hardKind: "identity", hardEvidence: [{ file: "web/index.html", line: NAV }] };

test("第 7 版真的跑一遍：主 PR 里动了结构和身份 → 那一处挪到待合小 PR → 复核时 diff 里没有了 → 合并，挂起项带回", async () => {
  const w = world({ commits: { [PR]: ["m1"], [HOLD]: ["h1"] } });
  let fixed = false;
  w.diff = () => diffNav(!fixed);
  const r = await runDev(w, {
    impl: IMPL,
    "review-0": HARD_NAV,
    "fix-0": () => { fixed = true; w.pr = { ...w.pr, headRefOid: B }; w.holds = [{ url: HOLD, title: "待常浩确认：左侧栏改成顶栏", headRefName: "paios/t1-hold-1", isDraft: true, baseRefName: "main", isCrossRepository: false }]; return { prUrl: PR, summary: "挪走了", blocked: "", pending: [{ what: "左侧栏改成顶栏", recommend: "先不改", prUrl: HOLD }] }; },
    "review-1": PASS,
  });
  assert.equal(r.outcome, "completed", JSON.stringify(r));
  assert.ok(w.calls.some((c) => c.includes(`merge_act.py auto o/r#7@${B}`)));
  assert.deepEqual(r.value.pending, [{ what: "左侧栏改成顶栏", why: "", recommend: "先不改", prUrl: HOLD, hold: "ready" }]);
  assert.match(w.briefs["fix-0-0"], /要挪出这个 PR 的改动：web\/index\.html：<nav class="topbar">/);
  // 对账用的 diff 是按受审提交取的
  assert.ok(w.calls.some((c) => c.includes(`repos/o/r/compare/main...${A}`)) && w.calls.some((c) => c.includes(`repos/o/r/compare/main...${B}`)));
});

test("复核 P1-7：命中 B 类但引的行对不上时先让审查方补核，补上了才算数；补核说不成立就照常合并", async () => {
  // 审查方判了 identity，但引的行和 diff 对不上（抄错了）
  const wrong = { ...HARD_NAV, hardEvidence: [{ file: "web/index.html", line: "导航改成了顶栏" }] };
  let w = world({ diff: diffNav(true) });
  const stopAfterFix = { prUrl: PR, summary: "", blocked: "这一步离了导航改动做不成" };
  const fixedUp = await runDev(w, { impl: IMPL, "review-0-ev": HARD_NAV, "review-0": wrong, "fix-0": stopAfterFix });
  assert.ok(w.briefs["review-0-ev-0"], "要有一次补核");
  assert.match(w.briefs["review-0-ev-0"], /导航改成了顶栏/);
  assert.match(w.briefs["fix-0-0"], /要挪出这个 PR 的改动/, "补核给出对得上的改动行后按 B 类处理");
  assert.equal(fixedUp.outcome, "stopped");
  // 补核后审查方确认不成立：不返修，照常合并
  w = world({ diff: diffNav(false) });
  const cleared = await runDev(w, { impl: IMPL, "review-0-ev": { ...PASS, hardList: false }, "review-0": wrong });
  assert.equal(cleared.outcome, "completed", JSON.stringify(cleared));
  assert.equal(w.briefs["fix-0-0"], undefined);
});

test("复核 P1-8、P1-9：待合小 PR 核实过才给合并口令——建在主 PR 上的标出依赖；查询失败不清掉已知链接、标待核；转不成草稿的标待核", async () => {
  const hold = { url: HOLD, title: "待常浩确认：左侧栏改成顶栏", headRefName: "paios/t1-hold-1", isDraft: true, baseRefName: "main", isCrossRepository: false };
  const impl = { ...IMPL, pending: [{ what: "左侧栏改成顶栏", recommend: "先不改", prUrl: HOLD }] };
  const state = async (over) => {
    const w = world({ holds: [hold], commits: { [PR]: ["m1"], [HOLD]: ["h1"] }, ...over });
    const r = await runDev(w, { impl, review: PASS });
    assert.equal(r.outcome, "completed", JSON.stringify(r));
    return r.value.pending;
  };
  // 从 main 单独开的、是草稿、目标 main：可以直接合
  assert.deepEqual(await state({}), [{ what: "左侧栏改成顶栏", why: "", recommend: "先不改", prUrl: HOLD, hold: "ready" }]);
  // 建在主 PR 的提交上：标出依赖
  assert.equal((await state({ commits: { [PR]: ["m1"], [HOLD]: ["m1", "h1"] } }))[0].hold, "stacked");
  // 查待合 PR 名单失败：链接留着，标待核
  const failed = await state({ holdsFail: true });
  assert.deepEqual(failed.map((x) => [x.prUrl, x.hold]), [[HOLD, "unverified"]]);
  // 不是草稿、又转不成草稿：标待核
  assert.equal((await state({ holds: [{ ...hold, isDraft: false }], readyFail: true }))[0].hold, "unverified");
  // 目标分支不是 main、读不到它的提交：标待核
  assert.equal((await state({ holds: [{ ...hold, baseRefName: "dev" }] }))[0].hold, "unverified");
  assert.equal((await state({ commits: { [PR]: ["m1"] } }))[0].hold, "unverified");
  // 名单查到了、实现方写的链接不在里面：链接作废
  assert.deepEqual((await state({ holds: [] })).map((x) => [x.prUrl, x.hold]), [["", ""]]);
});

test("分步推进真的跑一遍：两步都交给第 7 版做完，挂起项汇总进返回值", async () => {
  const w = world();
  let k = 0;
  const wf = loadWorkflows(FILE, {
    sh: w.sh, prWait: w.prWait,
    agent: w.agents({
      plan: { steps: [{ title: "工程页精修", goal: "", acceptance: "工程页精修完成", dependsOn: [] }, { title: "数据页重构", goal: "", acceptance: "数据页重构完成", dependsOn: [], refs: [1] }], questions: [] },
      prog: { finished: false, summary: "", decisions: [], adjust: false, steps: [] },
    }),
    invoke: async (name, _wf, payload) => {
      k++;
      assert.match(payload.task, k === 1 ? /本步：第 1 步「工程页精修」/ : /本步：第 2 步「数据页重构」/);
      return { outcome: "completed", value: { prUrl: `https://github.com/o/r/pull/${10 + k}`, merged: "已合并", pending: k === 1 ? [{ what: "左侧栏改成顶栏", prUrl: HOLD, hold: "ready" }] : [] } };
    },
  });
  const r = await wf.run("paios-task", { project: "/p", task: "深度优化两个页面", id: "t1" });
  assert.equal(r.outcome, "completed", JSON.stringify(r));
  assert.equal(r.value.outcome, "done");
  assert.deepEqual(r.value.steps.map((s) => s.status), ["done", "done"]);
  assert.deepEqual(r.value.pending.map((x) => [x.step, x.what, x.hold]), [[1, "左侧栏改成顶栏", "ready"]]);
});
