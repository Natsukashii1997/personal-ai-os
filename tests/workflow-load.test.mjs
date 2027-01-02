// 工作流文件要真的能被加载、关键分支要真的被执行过。
// 来由：PR #43 第二轮复核发现 workflows/paios.ts 同一个块里声明了两次 `const pre`，T3 一加载就报 SyntaxError；
// 原来那条「去掉类型后语法正确」的测试用的是 node --check，对 .mts 抓不到重复声明——检查方法本身有漏洞（docs/LESSONS.md L-08）。
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { originDB } from "./helpers/pr-origin.mjs";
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
const A = "a".repeat(40);
const B = "b".repeat(40);
const done = (value) => ({ outcome: "done", value });
const PASS = { verdict: "pass", issues: [], summary: "通过" };
const IMPL = { prUrl: PR, summary: "做完了", blocked: "" };
// 一个假的仓库和 gh：PR 的状态、diff 都能在用例里改
function world(over = {}) {
  const w = {
    pr: { url: PR, state: "OPEN", baseRefName: "main", headRefName: "paios/t1", headRefOid: A, isCrossRepository: false, mergeCommit: null },
    diff: "", calls: [], briefs: {}, ...over,
  };
  w.sh = (cmd, args) => {
    const a = args.join(" ");
    w.calls.push(`${cmd} ${a}`);
    const ok = (out) => ({ code: 0, out });
    if (cmd === "git" && a.includes("remote get-url")) return ok("https://github.com/o/r.git\n");
    if (cmd === "gh" && args[0] === "pr" && args[1] === "view" && a.includes("url,state,baseRefName")) return ok(JSON.stringify(w.pr));
    if (cmd === "gh" && args[0] === "pr" && args[1] === "view" && a.includes("mergeCommit")) return ok(`${"c".repeat(40)}\n`);
    if (cmd === "gh" && args[0] === "pr" && args[1] === "list") return ok("[]");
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
const runDev = async (w, handlers, payload = {}, extra = {}) => {
  const wf = loadWorkflows(FILE, { sh: w.sh, prWait: (...a) => w.prWait(...a), agent: w.agents(handlers), ...extra });
  w.store = wf.store;
  return wf.run("paios-dev", { project: "/p", task: "精修设置页", id: "t1", ...payload });
};

test("第 7 版真的跑一遍：实现 → 审查通过 → 交合并执行器 → 主干检查通过", async () => {
  const w = world();
  const r = await runDev(w, { impl: IMPL, review: PASS });
  assert.equal(r.outcome, "completed", JSON.stringify(r));
  assert.equal(r.value.merged, "已合并");
  assert.equal(r.value.prUrl, PR);
  assert.ok(w.calls.some((c) => c.includes(`merge_act.py auto o/r#7@${A}`)), "合并执行器收到的是审查通过的那个提交");
});

// #80 审查 PAIOS80-P1-01：静态检查只看得到源码写法，这里查真正交给 T3 的那个对象（tests/helpers/fake-t3.mjs 每次派活都查，不对就抛错）
test("派活的最终参数：真跑一遍，每次交给执行方的都是 full-access 加从 origin/main 开的 worktree；调用处展开后再覆盖的一跑就抛错", async () => {
  const go = async (file) => {
    const w = world();
    const wf = loadWorkflows(file, { sh: w.sh, prWait: (...a) => w.prWait(...a), agent: w.agents({ impl: IMPL, review: PASS }) });
    return { wf, r: await wf.run("paios-dev", { project: "/p", task: "精修设置页", id: "t1" }) };
  };
  const ok = await go(FILE);
  assert.equal(ok.r.outcome, "completed", JSON.stringify(ok.r));
  assert.ok(ok.wf.threads.length >= 2, "实现和审查至少各派一次");
  for (const t of ok.wf.threads) assert.deepEqual([t.runtimeMode, t.workspace], ["full-access", { type: "worktree", baseRef: "origin/main" }], t.name);
  const src = readFileSync(FILE, "utf8"), site = "{ ...mk(who), model: models[who] }";
  assert.ok(src.includes(site), site);
  for (const [extra, re] of [['workspace: { type: "project" }', /派活参数不对（impl-0）.*"project"/], ['runtimeMode: "approval-required"', /派活参数不对（impl-0）.*approval-required/], ["workspace: undefined", /派活参数不对（impl-0）/]]) {
    const file = join(mkdtempSync(join(tmpdir(), "paios-thread-")), "paios.ts");
    writeFileSync(file, src.replace(site, `{ ...mk(who), model: models[who], ${extra} }`));
    await assert.rejects(go(file), re, extra);
  }
  // 调用处不动，把共用的 worktree 配置在定义之后改掉（#80 审查第 3 轮）
  const def = 'const ws = { type: "worktree" as const, baseRef: "origin/main" };';
  assert.equal(src.split(def).length - 1, 4, "paios.ts 里共用配置的定义处数变了");
  const file = join(mkdtempSync(join(tmpdir(), "paios-thread-")), "paios.ts");
  writeFileSync(file, src.replaceAll(def, `${def} ws.baseRef = "HEAD";`));
  await assert.rejects(go(file), /派活参数不对（impl-0）.*HEAD/);
});

// #80 审查第 3 轮：验证工作流（paios-verify.ts）原来只做了加载，没有真跑；它四次派活共用一个 ws 对象
test("验证工作流也真跑一遍：两家并行、Claude 失败后换 Antigravity，四次派活的最终参数都对；共用的 worktree 配置中途被改写，一跑就抛错", async () => {
  const VERIFY = join(DIR, "paios-verify.ts");
  const go = async (file) => {
    const wf = loadWorkflows(file, {
      agent: async (name) => (name === "slow-claude" ? { outcome: "failed", reason: "超时" } : done(name.endsWith("-pr") ? { prUrl: PR, summary: "开了" } : { ok: true, summary: "接手了" })),
      prWait: async () => ({ state: "open", checks: "passing" }),
    });
    return { wf, r: await wf.run("paios-verify", { project: "/p", label: "v9" }) };
  };
  const ok = await go(VERIFY);
  assert.equal(ok.r.outcome, "completed", JSON.stringify(ok.r));
  assert.deepEqual(ok.wf.threads.map((t) => t.name), ["codex-pr", "agy-pr", "slow-claude", "slow-fallback-agy"]);
  for (const t of ok.wf.threads) assert.deepEqual([t.runtimeMode, t.workspace], ["full-access", { type: "worktree", baseRef: "origin/main" }], t.name);
  assert.equal(ok.r.value.fallback.firstFailed, "超时");
  assert.deepEqual(ok.r.value.fallback.final, { ok: true, summary: "接手了" });
  const src = readFileSync(VERIFY, "utf8"), def = 'const ws = { type: "worktree" as const, baseRef: "origin/main" };';
  assert.ok(src.includes(def), def);
  const mutated = (from, to) => { const file = join(mkdtempSync(join(tmpdir(), "paios-verify-")), "paios-verify.ts"); writeFileSync(file, src.replace(from, to)); return file; };
  for (const [extra, re] of [['ws.baseRef = "HEAD";', /派活参数不对（codex-pr）.*HEAD/], ['Object.assign(ws, { type: "project" });', /派活参数不对（codex-pr）.*project/]]) {
    await assert.rejects(go(mutated(def, `${def} ${extra}`)), re, extra);
  }
  // 只在换家那一步之前改：前三次照常，第四次（换 Antigravity 接手）抛错
  const gate = 'if (slow.outcome === "failed") {';
  assert.ok(src.includes(gate), gate);
  await assert.rejects(go(mutated(gate, `${gate} ws.type = "project";`)), /派活参数不对（slow-fallback-agy）/);
});

// 上面两条只真跑了第 8 版和验证工作流。这里把登记在册、自己会派活的每条工作流、每个版本都跑到第一次派活为止（执行方一律答失败，只看交出去的参数）
test("每条会派活的工作流、每个登记的版本都真跑到派活：最终参数都是 full-access 加从 origin/main 开的 worktree", async () => {
  const seed = () => new Map([
    ["paios/autoloop", { on: true, until: new Date(Date.now() + 6 * 3600e3).toISOString(), repos: [] }],
    ["paios/queue/a", { id: "a", project: "/p", task: "精修设置页", addedAt: new Date().toISOString(), order: 1 }],
  ]);
  const sh = (cmd, args) => (cmd === "git" && args.join(" ").includes("remote get-url") ? { code: 0, out: "https://github.com/o/r.git\n" } : cmd === "git" && args.at(-1) === "origin/main" ? { code: 0, out: "abc\n" } : cmd === "gh" && args[1] === "list" ? { code: 0, out: "[]" } : { code: 1, out: "" });
  const DEV = { project: "/p", task: "精修设置页", id: "t1" }, REV = { project: "/p", brief: "审一下", label: "x" };
  const cases = [["paios-dev", 4, DEV], ["paios-dev", 5, DEV], ["paios-dev", 7, DEV], ["paios-dev", 8, DEV], ["paios-task", 2, DEV], ["paios-task", 3, DEV], ["paios-report", 1, DEV], ["paios-review", 2, REV], ["paios-review", 3, REV], ["paios-precheck", 2, {}], ["paios-precheck", 3, {}], ["paios-precheck-assigned", 1, {}]];
  let registered = [];
  for (const [name, version, payload] of cases) {
    const wf = loadWorkflows(FILE, { sh, prWait: async () => null, agent: async () => ({ outcome: "failed", reason: "没空" }) }, seed());
    registered = wf.registry.map((w) => `${w.name}@${w.version}`);
    const r = await wf.run(name, payload, version);
    assert.equal(r.outcome, "stopped", `${name}@${version}：${JSON.stringify(r)}`);
    assert.ok(wf.threads.length >= 2, `${name}@${version} 至少派出去两次（失败换家）`);
    for (const t of wf.threads) assert.deepEqual([t.runtimeMode, t.workspace], ["full-access", { type: "worktree", baseRef: "origin/main" }], `${name}@${version} ${t.name}`);
  }
  // 登记在册而没在这里跑的只有接力命令、夜班和它的巡视；新登记一条工作流或一个版本，这里会红，提醒把它加进上面的清单
  const ran = new Set(cases.map(([n, v]) => `${n}@${v}`));
  // 续办结果未知时不能换家重派。用已核实的冲突测到隔离工作区第一次派活。
  const live = { ref: "Natsukashii1997/demo#42", branch: "paios/t1", head: "a".repeat(40), base: B, exceptions: 0,
    reasons: [], exception_paths: [], evidence: "d".repeat(64), remote: "9".repeat(64), action: "conflict" };
  live.origin = { status: "matched", kind: "t3", source: "dev-run", taskId: "t1" };
  const follow = loadWorkflows(FILE, {
    DatabaseSync: originDB(() => follow),
    sh: cmd => ({ code: 0, out: cmd === "swift" ? "approved" : JSON.stringify(live) }),
    agent: async () => ({ outcome: "failed", reason: "结果不明" }),
  });
  const receipt = await follow.run("paios-pr-order", { items: [{ ...live, source: "dev-run", taskId: "t1",
    implementer: "claude", reviewer: "codex" }] }, 1);
  assert.equal(receipt.value[0].outcome, "stopped");
  assert.deepEqual(follow.threads, [{ name: "repair-0", runtimeMode: "full-access", workspace: { type: "worktree", baseRef: "origin/main" } }]);
  ran.add("paios-pr-followup@1");
  ran.add("paios-pr-order@1");
  assert.deepEqual(registered.filter((x) => !ran.has(x)).sort(), ["paios-handoff@1", "paios-night-tick@1", "paios-night@3", "paios-night@5"]);
});

// #80 审查 PAIOS80-P2-02：合并执行器没合上时按返回码分流（返回 3 停下等常浩、返回 1 放一边，来由见 #44），第 7、8 版都真跑一遍
test("合并执行器返回 3：停下等常浩并照录执行器原话；返回 1：放一边并附原话；两种都不再盯主干、不自己合", async () => {
  for (const version of [7, 8]) {
    for (const [code, out, re] of [
      [3, "例外：改了 docs/DECIDED.md 原有的行，要常浩回「合并」", /^等常浩：合并执行器没按策略合（返回 3.*执行器原话：例外：改了 docs\/DECIDED\.md 原有的行，要常浩回「合并」$/],
      [1, "名册里没有这个仓库", /^放一边：合并执行器返回 1（名册里没有这个仓库），PR 保留 /],
    ]) {
      const w = world(), sh0 = w.sh;
      w.sh = (cmd, args) => (cmd === "python3" && args.join(" ").includes("merge_act.py auto") ? (w.calls.push(`${cmd} ${args.join(" ")}`), { code, out }) : sh0(cmd, args));
      const wf = loadWorkflows(FILE, { sh: w.sh, prWait: (...a) => w.prWait(...a), agent: w.agents({ impl: IMPL, review: PASS }) });
      const r = await wf.run("paios-dev", { project: "/p", task: "精修设置页", id: "t1" }, version);
      assert.equal(r.outcome, "stopped", `第 ${version} 版返回 ${code}：${JSON.stringify(r)}`);
      assert.match(r.reason, re, `第 ${version} 版返回 ${code}`);
      assert.equal(w.calls.filter((c) => c.includes("merge_act.py auto")).length, 1, "只交一次，不重试");
      assert.ok(!w.calls.some((c) => /gh pr merge|merge_act\.py revert/.test(c)), "不自己合、不退回");
      assert.ok(!wf.log.some((x) => /^(wait merged|step merge-verify|step merged-verify-final)/.test(x)), wf.log.filter((x) => /merge/.test(x)).join(","));
    }
  }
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

test("第 7 版真的跑一遍：主 PR 里动了结构和身份 → 那一处从 PR 里拿掉、记成等常浩确认 → 复核时 diff 里没有了 → 合并，挂起项带回", async () => {
  const w = world();
  let fixed = false;
  w.diff = () => diffNav(!fixed);
  const item = { what: "web/index.html 的左侧栏改成顶栏导航", why: "横向空间不够", recommend: "先不改" };
  const r = await runDev(w, {
    impl: IMPL,
    "review-0": HARD_NAV,
    "fix-0": () => { fixed = true; w.pr = { ...w.pr, headRefOid: B }; return { prUrl: PR, summary: "拿掉了", blocked: "", pending: [item] }; },
    "review-1": PASS,
  });
  assert.equal(r.outcome, "completed", JSON.stringify(r));
  assert.ok(w.calls.some((c) => c.includes(`merge_act.py auto o/r#7@${B}`)));
  assert.deepEqual(r.value.pending, [item]);
  assert.match(w.briefs["fix-0-0"], /要挪出这个 PR 的改动：web\/index\.html：<nav class="topbar">/);
  assert.doesNotMatch(w.briefs["fix-0-0"], /--draft|开新分支/);
  assert.doesNotMatch(w.briefs["impl-0"], /--draft|开新分支/);
  // 对账用的 diff 是按受审提交取的
  assert.ok(w.calls.some((c) => c.includes(`repos/o/r/compare/main...${A}`)) && w.calls.some((c) => c.includes(`repos/o/r/compare/main...${B}`)));
  // 不再查、不再开、不再转任何别的 PR
  assert.ok(!w.calls.some((c) => /pr list .*isDraft|pr ready|pr create/.test(c)), w.calls.filter((c) => c.includes(" pr ")).join("\n"));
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

test("第三轮 P1-9：步骤停下时它挂起的事不丢——存在 store 里，分步推进照样带进返回值", async () => {
  const item = { what: "删掉 docs/design/old/ 旧截图目录", why: "", recommend: "先不删" };
  // 实现方交回一条挂起项，之后审查三轮都不过：这一步放一边，但挂起项已经存下来了
  const w = world();
  const r = await runDev(w, { impl: { ...IMPL, pending: [item] }, review: { verdict: "fix", issues: ["P1：少了测试"], summary: "" }, fix: () => { w.pr = { ...w.pr, headRefOid: `${w.pr.headRefOid.slice(1)}c` }; return { prUrl: PR, summary: "", blocked: "" }; } });
  assert.equal(r.outcome, "stopped");
  assert.match(r.reason, /^放一边：返修 2 次仍未通过审查/);
  assert.deepEqual(w.store.get("paios/pending/t1"), [item]);
  // 返修时新挂起的、审查方提到但没落到改动里的建议，也都在存下来的那一份里
  const w2 = world({ diff: diffNav(false) });
  const doc = { verdict: "fix", issues: ["P1：少了测试"], summary: "文档里建议改已定圆角", hardList: true, hardKind: "tune" };
  const r2 = await runDev(w2, { impl: IMPL, review: doc, fix: () => { w2.pr = { ...w2.pr, headRefOid: `${w2.pr.headRefOid.slice(1)}d` }; return { prUrl: PR, summary: "", blocked: "", pending: [item] }; } });
  assert.equal(r2.outcome, "stopped");
  const saved = w2.store.get("paios/pending/t1");
  assert.ok(saved.some((x) => x.what === item.what) && saved.some((x) => /文档里建议改已定圆角/.test(x.what)), JSON.stringify(saved));
  // 只有审查方提到的建议（返修方没交回新的挂起项）：也存下来了
  const w2b = world({ diff: diffNav(false) });
  const r2b = await runDev(w2b, { impl: IMPL, review: doc, fix: () => { w2b.pr = { ...w2b.pr, headRefOid: `${w2b.pr.headRefOid.slice(1)}e` }; return { prUrl: PR, summary: "", blocked: "" }; } });
  assert.equal(r2b.outcome, "stopped");
  assert.ok(w2b.store.get("paios/pending/t1").some((x) => /文档里建议改已定圆角/.test(x.what)), JSON.stringify(w2b.store.get("paios/pending/t1")));
  // 实现方做了一部分、挂起一处、说这一步离了那一处满足不了验收（blocked）：停下之前挂起项已经存了
  const w4 = world();
  const r4 = await runDev(w4, { impl: { ...IMPL, blocked: "任务本身就是删旧目录", pending: [item] } });
  assert.equal(r4.outcome, "stopped");
  assert.match(r4.reason, /^等常浩：已做部分的 PR/);
  assert.deepEqual(w4.store.get("paios/pending/t1"), [item]);
  // 同一个编号上一次运行留下的挂起项不会被当成这一次的：一开工就清掉（这一次实现失败、什么都没交回）
  const stale = new Map([["paios/pending/t1", [{ what: "上一次留下的", recommend: "" }]]]);
  const wf5 = loadWorkflows(FILE, { sh: world().sh, agent: async () => ({ outcome: "failed", reason: "超时" }) }, stale);
  const r5 = await wf5.run("paios-dev", { project: "/p", task: "精修设置页", id: "t1" });
  assert.equal(r5.outcome, "stopped", JSON.stringify(r5));
  assert.deepEqual(stale.get("paios/pending/t1"), []);
  // 分步推进：第 1 步没做成（paios-dev 停了），它存下来的挂起项照样进任务的返回值；第 2 步做成的随结果带回
  const w3 = world();
  let k = 0;
  const store = new Map([["paios/pending/t1-s1", [item]]]);
  const wf = loadWorkflows(FILE, {
    sh: w3.sh, prWait: w3.prWait,
    agent: w3.agents({
      plan: { steps: [{ title: "工程页精修", goal: "", acceptance: "工程页精修完成", dependsOn: [] }, { title: "数据页重构", goal: "", acceptance: "数据页重构完成", dependsOn: [] }], questions: [] },
      prog: { finished: false, summary: "", decisions: [], adjust: false, steps: [] },
    }),
    invoke: async () => (++k === 1 ? { outcome: "stopped", reason: "放一边：返修 2 次仍未通过审查，PR 保留 https://github.com/o/r/pull/11" } : { outcome: "completed", value: { prUrl: "https://github.com/o/r/pull/12", merged: "已合并", pending: [{ what: "左侧栏改成顶栏", recommend: "先不改" }] } }),
  }, store);
  const t3 = await wf.run("paios-task", { project: "/p", task: "深度优化两个页面", id: "t1" });
  assert.equal(t3.outcome, "completed", JSON.stringify(t3));
  assert.deepEqual(t3.value.steps.map((s) => s.status), ["parked", "done"]);
  assert.deepEqual(t3.value.pending.map((x) => [x.step, x.what]), [[1, item.what], [2, "左侧栏改成顶栏"]]);
});

test("第三轮 P1-1：只审不合（merge 为 false）时 PR 被别人合掉了，也要核对合进去的是不是受审的版本", async () => {
  // 审查通过的是 A；回读时发现 PR 已经被合并，合进去的是 B
  const merged = async (sha) => {
    const w = world();
    let reads = 0;
    const sh0 = w.sh;
    w.sh = (cmd, args) => {
      if (cmd === "gh" && args.join(" ").includes("url,state,baseRefName") && ++reads === 2) w.pr = { ...w.pr, state: "MERGED", headRefOid: sha, mergeCommit: { oid: "c".repeat(40) } };
      return sh0(cmd, args);
    };
    return runDev(w, { impl: IMPL, review: PASS }, { merge: false });
  };
  const other = await merged(B);
  assert.equal(other.outcome, "stopped", JSON.stringify(other));
  assert.match(other.reason, /^等常浩：PR 已被合并，但合并时的版本 bbbbbbb 不是审查通过的 aaaaaaa/);
  // 合进去的就是受审的 A：照实报告
  const same = await merged(A);
  assert.equal(same.outcome, "completed", JSON.stringify(same));
  assert.match(same.value.merged, /按要求不合并（PR 状态 MERGED/);
  // 没被合并：照旧
  const open = await runDev(world(), { impl: IMPL, review: PASS }, { merge: false });
  assert.equal(open.outcome, "completed");
  assert.match(open.value.merged, /按要求不合并（PR 状态 OPEN/);
});

test("第四轮 P1-9：白天实现方同时交回提问和挂起项、没人答复停下时，挂起项和直接改了的已定内容已经存下", async () => {
  const item = { what: "把侧栏导航从三项改成两项", why: "结构和身份，任务没点名", recommend: "先不改" };
  const tune = { what: "首页输入框圆角 28 改 24", before: "docs/a.png", after: "docs/b.png", undo: "git revert" };
  const w = world();
  const r = await runDev(w, { impl: { ...IMPL, question: "用哪个库？", recommendation: "用内置模块", pending: [item], tuned: [tune] }, review: PASS }, { autoloop: false }, { ask: () => null });
  assert.equal(r.outcome, "stopped", JSON.stringify(r));
  assert.match(r.reason, /^等常浩：用哪个库？（没人答复/);
  const saved = w.store.get("paios/pending/t1");
  assert.ok(saved.some((x) => x.what === item.what) && saved.some((x) => x.kind === "tuned" && x.what === tune.what), JSON.stringify(saved));
});

test("第四轮 P1-1：只审不合时回读发现 PR 归属对不上（改了目标分支后被合入）——停下报告，不记成审查通过", async () => {
  const w = world();
  let reads = 0;
  const sh0 = w.sh;
  w.sh = (cmd, args) => {
    if (cmd === "gh" && args.join(" ").includes("url,state,baseRefName") && ++reads === 2) w.pr = { ...w.pr, state: "MERGED", baseRefName: "release", headRefOid: B, mergeCommit: { oid: "c".repeat(40) } };
    return sh0(cmd, args);
  };
  const r = await runDev(w, { impl: IMPL, review: PASS }, { merge: false });
  assert.equal(r.outcome, "stopped", JSON.stringify(r));
  assert.match(r.reason, /^等常浩：审查通过后回读 PR 对不上/);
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
      return { outcome: "completed", value: { prUrl: `https://github.com/o/r/pull/${10 + k}`, merged: "已合并", pending: k === 1 ? [{ what: "左侧栏改成顶栏", recommend: "先不改" }] : [] } };
    },
  });
  const r = await wf.run("paios-task", { project: "/p", task: "深度优化两个页面", id: "t1" });
  assert.equal(r.outcome, "completed", JSON.stringify(r));
  assert.equal(r.value.outcome, "done");
  assert.deepEqual(r.value.steps.map((s) => s.status), ["done", "done"]);
  assert.deepEqual(r.value.pending.map((x) => [x.step, x.what, x.recommend]), [[1, "左侧栏改成顶栏", "先不改"]]);
});

// ───── paios-dev 第 8 版的报告字段、paios-task 第 3 版的拆解后确认（issue #65） ─────

test("第 8 版：实现方交回的报告字段随结果带回，返修重写了就用新的；第 7 版不要这个字段", async () => {
  const report = (x) => ({ headline: ["导出时，", "", x], lead: "", gain: [{ what: "点导出", before: "没反应", after: x }] });
  const briefs = [];
  const go = async (version, fixReport) => {
    const w = world();
    let n = 0;
    const wf = loadWorkflows(FILE, { sh: w.sh, prWait: (...a) => w.prWait(...a), agent: (name, cfg) => {
      briefs.push([version, name, cfg.brief]);
      if (name.startsWith("impl")) return done({ ...IMPL, report: report("有进度") });
      if (name.startsWith("fix")) { w.pr = { ...w.pr, headRefOid: B }; return done({ ...IMPL, ...(fixReport ? { report: report("有进度和剩余时间") } : {}) }); }
      return done(n++ === 0 ? { verdict: "fix", issues: ["P1：x"], summary: "" } : PASS);
    } });
    return wf.run("paios-dev", { project: "/p", task: "导出加进度", id: "t1" }, version);
  };
  const kept = await go(8, false);
  assert.equal(kept.value?.report.headline[2], "有进度", JSON.stringify(kept));
  assert.equal((await go(8, true)).value.report.headline[2], "有进度和剩余时间");
  await go(7, false);
  const asks = (v) => briefs.filter(([x, name]) => x === v && /^(impl|fix)/.test(name)).map(([, , b]) => b.includes("## 报告（交回的 report 字段）"));
  assert.ok(asks(8).length >= 4 && asks(8).every(Boolean));
  assert.ok(asks(7).length >= 2 && asks(7).every((x) => !x));
});

test("第 8 版接着做：用原来 PR 的分支、不另开，之前动过它的不当审查方；那个 PR 不在了就停下，不偷偷另开", async () => {
  const on = (over = {}) => { const w = world(); w.pr = { ...w.pr, headRefName: "paios/old-1", ...over }; return w; };
  const resume = { url: PR, id: "old-1", touched: ["codex"] };
  const go = (w) => { const wf = loadWorkflows(FILE, { sh: w.sh, prWait: (...a) => w.prWait(...a), agent: async (name, cfg) => { w.briefs[name] = cfg.brief; return done(name.startsWith("impl") ? { ...IMPL, prUrl: "" } : PASS); } }); return wf.run("paios-dev", { project: "/p", task: "接着做", id: "go-1", resume }, 8); };
  const w = on();
  const r = await go(w);
  assert.equal(r.outcome, "completed", JSON.stringify(r));
  assert.equal(r.value.prUrl, PR);
  assert.equal(r.value.reviewer, "antigravity", "实现的是 claude，codex 之前动过，都不能审");
  const brief = w.briefs["impl-0"];
  assert.match(brief, /不要新建分支、不要另开 PR：先 git fetch origin，再 git checkout paios\/old-1/);
  assert.match(brief, /接着已经开着的 PR https/);
  assert.doesNotMatch(brief, /2\. 新建分支|paios\/go-1/);
  assert.ok(!w.calls.some((c) => /pr create/.test(c)), "没有另开 PR");
  // 动手之前就核对：关了、别的仓库、别的分支、跨仓库、目标不是 main，一样不对就不让执行方碰
  for (const over of [{ state: "CLOSED" }, { state: "MERGED" }, { url: "https://github.com/x/y/pull/7" }, { headRefName: "paios/else" }, { isCrossRepository: true }, { baseRefName: "dev" }]) {
    const bad = on(over), got = await go(bad);
    assert.equal(got.outcome, "stopped", JSON.stringify(over));
    assert.match(got.reason, /^放一边：要接着做的 PR .* 接不了/);
    assert.deepEqual(Object.keys(bad.briefs), [], `${JSON.stringify(over)}：没有派任何执行方`);
  }
});

test("第 3 版分步推进：在场时拆完停一次等常浩看；要重拆就带着他的话再拆；没人答就停下；托管和第 2 版不停", async () => {
  const plan = (...titles) => ({ steps: titles.map((t) => ({ title: t, goal: t, acceptance: `${t}完成`, dependsOn: [] })), questions: [] });
  const go = async ({ answers = [], autoloop = false, version = 3 }) => {
    const w = world();
    const seen = { asks: [], briefs: [] };
    const wf = loadWorkflows(FILE, {
      sh: w.sh, prWait: w.prWait,
      agent: async (name, cfg) => { seen.briefs.push([name, cfg.brief]); return done(name.startsWith("plan-r") ? plan("只改工程页") : name.startsWith("plan") ? plan("工程页", "数据页") : { finished: false, summary: "", decisions: [], adjust: false, steps: [] }); },
      ask: async (name) => { seen.asks.push(name); return answers.shift() ?? null; },
      invoke: async (_n, child) => { seen.child = child.version; return { outcome: "completed", value: { prUrl: PR, merged: "已合并" } }; },
    });
    const r = await wf.run("paios-task", { project: "/p", task: "改两页", id: "t1", autoloop }, version);
    return { ...seen, r };
  };
  const ok = await go({ answers: [{ choice: "按这个拆" }] });
  assert.deepEqual(ok.asks, ["ask-plan-ok-0"]);
  assert.equal(ok.r.value.outcome, "done");
  assert.equal(ok.child, 8);

  const redo = await go({ answers: [{ choice: "再拆一次", reason: "数据页先不动" }, { choice: "按这个拆" }] });
  assert.deepEqual(redo.r.value.steps.map((s) => s.title), ["只改工程页"]);
  assert.match(redo.briefs.find(([n]) => n === "plan-r0-0")[1], /数据页先不动/);

  const silent = await go({});
  assert.equal(silent.r.value.outcome, "waiting-owner");
  assert.ok(silent.r.value.steps.every((s) => s.status === "pending"), "没点头就一步都不开工");
  assert.match(silent.r.value.blockers[0], /没人答复/);

  assert.deepEqual((await go({ autoloop: true })).asks, []);
  const v2 = await go({ version: 2 });
  assert.deepEqual(v2.asks, []);
  assert.equal(v2.child, 7);
});

test("开关已经关了才冒出来的夜班：一件活也不取，队列原样留着（关掉托管以后就算漏了一班，也不会开工）", async () => {
  for (const mode of ["assigned", undefined]) {
    const item = { id: "k1", project: "/p", task: "精修设置页", implementer: "claude", workflow: "dev", order: 1, addedAt: "2026-12-08T12:00:00Z" };
    const store = new Map([["paios/autoloop", { on: false, mode, until: "2099-01-01T07:00:00+08:00" }], ["paios/queue/k1", item]]);
    const w = world();
    const wf = loadWorkflows(FILE, { sh: (cmd, args) => (cmd === "gh" ? { code: 0, out: "[]" } : w.sh(cmd, args)), prWait: w.prWait, agent: w.agents({ impl: IMPL, review: PASS }) }, store);
    const r = await wf.run("paios-night", { date: "2026-12-08", until: "2099-01-01T07:00:00+08:00", maxItems: 10, repos: ["o/r"], implementer: "claude" }).catch((e) => ({ outcome: "threw", reason: String(e) }));
    assert.deepEqual(wf.log.filter((x) => /^(agent|invoke|ask) /.test(x)), [], JSON.stringify(r));
    assert.ok(wf.log.some((x) => /^step (apick|pick)-/.test(x)), "真的走到取活那一步：" + wf.log.join("、"));
    assert.deepEqual(store.get("paios/queue/k1"), item);
  }
});
