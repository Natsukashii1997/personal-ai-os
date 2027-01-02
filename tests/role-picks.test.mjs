// 负责人可选（#160，常浩 2026-12-22 定）：流程固定，每个环节选一个首选、一个备用；首选不行自动换备用，只换一次。
// 用假 T3 真跑工作流，只能算「替身通过」。
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { loadWorkflows } from "./helpers/fake-t3.mjs";
import * as L from "../scripts/paios-lib.mjs";
import { extractNightEvidence } from "../verify/check.mjs";
import { goalFacts } from "../workbench/goal-evidence.mjs";

const FILE = fileURLToPath(new URL("../workflows/paios.ts", import.meta.url));
const A = "a".repeat(40), PR = "https://github.com/o/r/pull/7";
const IMPL = { prUrl: PR, summary: "做完了", blocked: "" };
const PASS = { verdict: "pass", issues: [], summary: "通过" };
const FIX = { verdict: "fix", issues: ["P1：漏了一种情况"], summary: "要改" };
const CLAUDE = { who: "claude", model: "claude-opus-5-6", level: "high" };
const CODEX = { who: "codex", model: "gpt-6.2-sol", level: "high" };
const AGY = { who: "antigravity", model: "gemini-4-neon" };
const pair = (first, backup = null) => ({ first, backup });
const SET = { plan: pair(CLAUDE, AGY), impl: pair(AGY, CODEX), review: pair(CLAUDE, CODEX) };
const file = (roles = SET) => JSON.stringify({ version: 1, roles });
// T3 线程里的报错格式照真实运行抄（2026-12-22 从运行库取出，去掉编号）
const QUOTA = (iso) => JSON.stringify({ type: "error", status: "failed", title: "Usage limit reached", failure: { class: "usage_limit", message: "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h34m18s.", code: "RESOURCE_EXHAUSTED", retryable: true, resetAt: iso } });
const SILENT = JSON.stringify({ type: "error", failure: { class: "transport_error", message: "Claude sent nothing for 10 minutes. The API or a gateway in front of it is not responding.", code: "claude_request_unanswered", retryable: false } });

// script[步骤名] = 交回什么；字符串是失败原因；errors[步骤名] 是线程里的报错原文
function world({ text = file(), out = {}, errors = {}, store = new Map(), clock = false, onSleep } = {}) {
  const w = { agents: [], state: "OPEN", head: "paios/t1", rounds: 0, text, files: {}, sent: [], t: Date.now(), t0: Date.now(), answer: null, onAgent: null };
  const ok = (o) => ({ code: 0, out: o });
  const sha = () => (w.rounds ? String(w.rounds).repeat(40) : A);
  const script = {
    exists: (p) => p.endsWith("/workbench/roles.json") && w.text !== null,
    readFile: (p) => (p.endsWith("/workbench/roles.json") ? w.text : "x"),
    writeFile: (p, body) => { w.files[p.split("/").pop()] = body; },
    ...(clock ? { now: () => w.t, sleep: (ms) => { w.t += ms; onSleep?.(w); } } : {}),
    ask: async () => w.answer,
    DatabaseSync: class {
      prepare() { return { get: (_run, name) => (errors[name] ? { p: errors[name] } : undefined) }; }
      close() {}
    },
    sh: (_cmd, args) => {
      const a = args.join(" ");
      if (a.includes("+messages-send")) { w.sent.push(args[args.indexOf("--text") + 1]); return ok("{}"); }
      if (a.includes("remote get-url")) return ok("https://github.com/o/r.git\n");
      if (a.startsWith("pr view") && a.includes("url,state,baseRefName")) return ok(JSON.stringify({ url: PR, state: w.state, baseRefName: "main", headRefName: w.head, headRefOid: sha(), isCrossRepository: false, mergeCommit: w.state === "MERGED" ? { oid: "c".repeat(40) } : null }));
      if (a.startsWith("pr view")) return ok(`${"c".repeat(40)}\n`);
      if (a.startsWith("pr list")) return ok("[]");
      if (a.includes("/compare/main...")) return ok("diff --git a/web/index.html b/web/index.html\n--- a/web/index.html\n+++ b/web/index.html\n@@ -1 +1 @@\n-<nav>旧</nav>\n+<nav>新</nav>\n");
      if (a.includes("check-runs")) return ok('{"s":"completed","c":"success"}\n');
      if (a.includes("/status")) return ok('{"state":"success","total":0}');
      if (a.includes("merge_act.py auto")) { w.state = "MERGED"; return ok("merged"); }
      return { code: 1, out: a };
    },
    agent: async (name, cfg) => {
      w.agents.push([name, cfg.model.instanceId === "claudeAgent" ? "claude" : cfg.model.instanceId, cfg.model]);
      w.onAgent?.(name);
      const v = out[name] ?? (name.startsWith("impl") ? IMPL : name.startsWith("review") ? PASS : name.startsWith("fix") ? IMPL : assert.fail(name));
      if (name.startsWith("fix") && typeof v !== "string") w.rounds++;
      return typeof v === "string" ? { outcome: "failed", reason: v } : { outcome: "done", value: v };
    },
    prWait: async () => ({ state: "open", checks: "passing" }),
  };
  w.wf = loadWorkflows(FILE, script, store);
  w.dev = (over = {}) => w.wf.run("paios-dev", { project: "/p", task: "修一处", id: "t1", implementer: "codex", ...over });
  w.who = () => w.agents.map(([n, a]) => `${n}:${a}`);
  w.swaps = () => w.wf.records.flatMap((r) => r.steps).map((s) => s.result?.swap).filter(Boolean);
  return w;
}

test("按设置派：写代码和审查都是选的人、选的模型和档位，没选的那家一次都不派", async () => {
  const w = world({ text: file({ plan: pair(CLAUDE), impl: pair(AGY), review: pair(CLAUDE) }) });
  const r = await w.dev();
  assert.equal(r.outcome, "completed", JSON.stringify(r));
  assert.deepEqual(w.who(), ["impl-0:antigravity", "review-0-0:claude"]);
  assert.deepEqual(w.agents[0][2], { instanceId: "antigravity", model: "gemini-4-neon" });
  assert.deepEqual(w.agents[1][2], { instanceId: "claudeAgent", model: "claude-opus-5-6", options: [{ id: "effort", value: "high" }] });
  assert.deepEqual([r.value.implementer, r.value.reviewer], ["antigravity", "claude"]);
  assert.deepEqual(w.swaps(), []);
});

test("改了设置，下一次派活就按新的走；没有设置文件时照旧用默认顺序", async () => {
  const w = world();
  await w.dev();
  w.text = file({ ...SET, impl: pair(CODEX), review: pair(CLAUDE) }); w.state = "OPEN";
  await w.dev({ id: "t1" });
  w.text = null; w.state = "OPEN";
  await w.dev({ implementer: "claude" });
  assert.deepEqual(w.who(), ["impl-0:antigravity", "review-0-0:claude", "impl-0:codex", "review-0-0:claude", "impl-0:claude", "review-0-0:codex"]);
  assert.equal(w.agents.at(-1)[2].model, "gpt-6.2-sol");
});

test("首选失败、超时、额度用完，各换一次备用，并写明原定谁、为什么换", async () => {
  const cut = "the agent's turn was cut short: failed";
  for (const [reason, errors, why] of [
    [cut, { "impl-0": SILENT }, "调用失败"],
    ["the agent's turn was stopped: it was not done after 3h", {}, "到时限没做完"],
    [cut, { "impl-0": QUOTA(new Date(Date.now() + 3 * 3600_000).toISOString()) }, "额度用完"],
  ]) {
    const w = world({ out: { "impl-0": reason }, errors });
    const r = await w.dev();
    assert.equal(r.outcome, "completed", JSON.stringify(r));
    assert.deepEqual(w.who(), ["impl-0:antigravity", "impl-1:codex", "review-0-0:claude"]);
    assert.deepEqual(w.swaps(), [`原定 Antigravity，换备用 Codex：Antigravity ${why}`]);
  }
});

test("首选和备用都不行就放下：不派第三家，不回头再试，不原地等额度", async () => {
  const w = world({ out: { "impl-0": "cut short: failed", "impl-1": "cut short: failed" }, errors: { "impl-1": QUOTA(new Date(Date.now() + 3600_000).toISOString()) } });
  const r = await w.dev();
  assert.equal(r.outcome, "stopped");
  assert.match(r.reason, /^放一边：实现失败（首选和备用都用不了：Antigravity 调用失败；Codex 额度用完/);
  assert.deepEqual(w.who(), ["impl-0:antigravity", "impl-1:codex"]);
  assert.ok(!w.wf.log.some((x) => x.startsWith("sleep")), "不等额度");
});

test("没选备用：首选不行就放下", async () => {
  const w = world({ text: file({ ...SET, impl: pair(AGY) }), out: { "impl-0": "cut short: failed" } });
  const r = await w.dev();
  assert.match(r.reason, /首选用不了，没设备用：Antigravity 调用失败/);
  assert.deepEqual(w.who(), ["impl-0:antigravity"]);
});

test("首选还在额度冷却里：不派他，直接用备用；换到备用后首选恢复了也不回头", async () => {
  const until = new Date(Date.now() + 3600_000).toISOString();
  const w = world({ store: new Map([["paios/quota/antigravity", until]]), out: { "impl-0": "cut short: failed" } });
  const r = await w.dev();
  assert.deepEqual(w.who(), ["impl-0:codex"]);
  assert.match(w.swaps()[0], /^原定 Antigravity，换备用 Codex：Antigravity 额度用完，.* 恢复$/);
  assert.equal(r.outcome, "stopped");
  assert.match(r.reason, /首选和备用都用不了/);
});

test("写代码的不审自己：首选改过这个 PR 就由备用审并写明；两个都改过就停下", async () => {
  const w = world({ text: file({ ...SET, impl: pair(CLAUDE), review: pair(CLAUDE, CODEX) }) });
  await w.dev();
  assert.deepEqual(w.who(), ["impl-0:claude", "review-0-0:codex"]);
  assert.deepEqual(w.swaps(), ["原定 Claude，换备用 Codex：Claude 派去写过这个 PR，不能自审"]);
  const x = world({ text: file({ ...SET, impl: pair(CLAUDE, CODEX), review: pair(CLAUDE, CODEX) }), out: { "impl-0": "cut short: failed" } });
  const r = await x.dev();
  assert.equal(r.outcome, "stopped");
  assert.match(r.reason, /没有独立的审查方/);
  assert.deepEqual(x.who(), ["impl-0:claude", "impl-1:codex"]);
});

test("返修先找写这一版的人；他不行才换写代码的另一家，不找审过它的那家", async () => {
  const w = world({ out: { "review-0-0": FIX } });
  const r = await w.dev();
  assert.equal(r.outcome, "completed", JSON.stringify(r));
  assert.deepEqual(w.who(), ["impl-0:antigravity", "review-0-0:claude", "fix-0-0:antigravity", "review-1-0:claude"]);
  assert.deepEqual(L.fixPicks(SET, "codex").map((x) => x.who), ["codex", "antigravity"]);
});

// 07bee198、4e6aeea1 两次运行的 impl-0：[失败时刻, 原文]
const REAL = [
  ["2026-12-02T03:38:30Z", "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h9m41s.", "2026-12-02T04:48:09.529Z"],
  ["2026-12-08T16:37:00Z", "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h13m21s.", "2026-12-08T18:50:19.001Z"],
];
const usage = (message, resetAt, code = "RESOURCE_EXHAUSTED") => JSON.stringify({ type: "error", status: "failed", title: "Usage limit reached", failure: { class: "usage_limit", message, code, retryable: true, ...(resetAt ? { resetAt } : {}) } });
const CUT = "the agent's turn was cut short: failed";

test("真实报错回归：两次额度用完的原文都认得出，恢复时间照原文；没回应和网络拦截不算额度", () => {
  for (const [at, msg, reset] of REAL) {
    const q = L.quotaOf(CUT, L.providerError(usage(msg, reset)), Date.parse(at));
    assert.deepEqual([q.kind, q.untilMs], ["exhausted", Date.parse(reset) + 60_000], msg);
  }
  const now = Date.now();
  for (const e of [SILENT, "不是 JSON", JSON.stringify({ failure: { class: "provider_error", message: "API Error: Request blocked before it reached Anthropic's API (HTTP 403)" } })])
    assert.equal(L.quotaOf(CUT, L.providerError(e), now).kind, "none");
});

test("短时限流只歇几分钟；恢复时间已过的、因超时停下的，都不再记冷却", () => {
  const now = Date.now(), old = new Date(now - 3600_000).toISOString();
  const short = L.quotaOf(CUT, L.providerError(usage("Claude API rate limit reached. Try again later.", "", "api_error_429")), now);
  assert.deepEqual([short.kind, short.untilMs - now], ["short", 300_000]);
  assert.equal(L.quotaOf(CUT, L.providerError(usage(REAL[0][1], old)), now).kind, "none", "已经恢复了");
  assert.equal(L.quotaOf("the agent's turn was stopped: it was not done after 3h", L.providerError(usage(REAL[0][1], new Date(now + 3600_000).toISOString())), now).kind, "none", "这次是超时，不是额度");
  assert.equal(L.quotaOf("usage limit reached, try again in 30m", L.providerError(""), now).kind, "exhausted", "原因里写明的照旧认");
});

test("额度用完会记下恢复时间，有没有设置都一样；分步推进的拆解也认", async () => {
  const iso = new Date(Date.now() + 5 * 3600_000).toISOString();
  for (const text of [file(), null]) {
    const store = new Map();
    const w = world({ text, store, out: { "impl-0": CUT }, errors: { "impl-0": QUOTA(iso) } });
    await w.dev({ implementer: "antigravity" });
    assert.equal(Date.parse(store.get("paios/quota/antigravity")), Date.parse(iso) + 60_000);
  }
  const store = new Map();
  const w = world({ store, out: { "plan-0": CUT, "plan-1": { steps: [], questions: [] }, "plan-2-0": { steps: [], questions: [] } }, errors: { "plan-0": QUOTA(iso) } });
  await w.wf.run("paios-task", { project: "/p", task: "改两处", id: "k1" });
  assert.deepEqual(w.who(), ["plan-0:claude", "plan-1:antigravity", "plan-2-0:antigravity"]);
  assert.equal(Date.parse(store.get("paios/quota/claude")), Date.parse(iso) + 60_000);
});

test("设置坏了就停下说明，不猜也不派", async () => {
  for (const [text, why] of [["{", "内容不完整"], ["", "内容不完整"], ['{"version":2,"roles":{}}', "格式不认识"], [file({ ...SET, review: pair(null) }), "「审查」的首选没选好"],
    [file({ ...SET, impl: pair(AGY, AGY) }), "「写代码」的首选和备用是同一家"], [file({ ...SET, impl: pair(CLAUDE), review: pair(CLAUDE) }), "写代码的首选和审查只选了同一个型号（Claude claude-opus-5-6），自己不能审自己"], [file({ ...SET, plan: pair({ who: "gpt", model: "x" }) }), "「拆解」的首选没选好"], [file({ ...SET, plan: pair(CLAUDE, { who: "codex", model: "a b" }) }), "「拆解」的备用没选好"]]) {
    const w = world({ text });
    const r = await w.dev();
    assert.equal(r.outcome, "stopped");
    assert.ok(r.reason.includes(`等常浩：负责人设置用不了（${why}）`), r.reason);
    assert.deepEqual(w.agents, []);
  }
});

test("分步推进：拆解用拆解的负责人；开工时锁定，做到一半改设置不影响后面的步骤", async () => {
  const S = (title) => ({ title, goal: "", acceptance: `${title}做完`, dependsOn: [] });
  const PROG = { finished: false, summary: "", decisions: [], adjust: false, steps: [] };
  const w = world({ out: { "plan-0": { steps: [S("第一处"), S("第二处")], questions: [] }, "prog-0-0": PROG, "prog-1-0": PROG } });
  const merged = w.wf.find("paios-dev", 8), fn = merged.fn;
  merged.fn = (p, run) => { w.state = "OPEN"; w.head = `paios/${p.id}`; if (p.id.endsWith("-s2")) w.text = file({ plan: pair(CODEX), impl: pair(CODEX), review: pair(AGY) }); return fn(p, run); };
  const r = await w.wf.run("paios-task", { project: "/p", task: "改两处", id: "k1", implementer: "codex" });
  assert.equal(r.outcome, "completed", JSON.stringify(r));
  assert.deepEqual(r.value.steps.map((s) => s.status), ["done", "done"], JSON.stringify(r.value));
  const by = (p) => [...new Set(w.who().filter((x) => x.startsWith(p)).map((x) => x.split(":")[1]))];
  assert.deepEqual([by("plan"), by("prog"), by("impl"), by("review")], [["claude"], ["claude"], ["antigravity"], ["claude"]]);
});

test("查报错原文的语句能在 T3 的表结构上跑：只取这次运行这一步的失败记录", () => {
  const sql = /db\.prepare\(`(SELECT i\.payload_json AS p[\s\S]*?)`\)/.exec(readFileSync(FILE, "utf8"))[1];
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE workflow_steps(run_id TEXT,name TEXT,thread_id TEXT); CREATE TABLE orchestration_v2_projection_turn_items(thread_id TEXT,ordinal INTEGER,type TEXT,status TEXT,payload_json TEXT)");
  db.exec("INSERT INTO workflow_steps VALUES('r1','impl-0','t1'),('r2','impl-0','t2')");
  db.exec("INSERT INTO orchestration_v2_projection_turn_items VALUES('t1',1,'error','completed','恢复过'),('t1',2,'error','failed','旧'),('t1',3,'error','failed','新'),('t2',9,'error','failed','别人的')");
  assert.equal(db.prepare(sql).get("r1", "impl-0").p, "新");
  assert.equal(db.prepare(sql).get("r1", "impl-1"), undefined);
});

test("换到备用以后，同一件活里这个环节都由他做，不再回头派首选", async () => {
  // 审查：第一轮 Claude 失败换 Codex，返修后第二轮直接派 Codex
  const w = world({ out: { "review-0-0": CUT, "review-0-1": FIX } });
  assert.equal((await w.dev()).outcome, "completed");
  assert.deepEqual(w.who(), ["impl-0:antigravity", "review-0-0:claude", "review-0-1:codex", "fix-0-0:antigravity", "review-1-0:codex"]);
  // 写代码：首选失败、备用写完，返修时备用也不行就放下，不去找失败过的首选
  const x = world({ out: { "impl-0": CUT, "review-0-0": FIX, "fix-0-0": CUT } });
  const r = await x.dev();
  assert.deepEqual(x.who(), ["impl-0:antigravity", "impl-1:codex", "review-0-0:claude", "fix-0-0:codex"]);
  assert.match(r.reason, /返修失败（首选和备用都用不了：Codex 调用失败；Antigravity 调用失败/);
  // 白天答完问题重做，接着用交回问题的那一家
  const y = world({ out: { "impl-0": CUT, "impl-1": { ...IMPL, prUrl: "", question: "用哪种？", recommendation: "第一种" } } });
  y.answer = { choice: "按推荐" };
  await y.dev({ autoloop: false });
  assert.deepEqual(y.who().slice(0, 3), ["impl-0:antigravity", "impl-1:codex", "impl-q1-0:codex"]);
});

test("返修换了人以后，下一次返修先找新改的人", async () => {
  const w = world({ out: { "review-0-0": FIX, "fix-0-0": CUT, "review-1-0": FIX } });
  await w.dev();
  assert.deepEqual(w.who(), ["impl-0:antigravity", "review-0-0:claude", "fix-0-0:antigravity", "fix-0-1:codex", "review-1-0:claude", "fix-1-0:codex", "review-2-0:claude"]);
  assert.deepEqual(w.swaps(), ["写这一版的 Antigravity 做不了，换 Codex：Antigravity 调用失败"]);
});

test("停下时写清备用为什么不能用", async () => {
  const w = world({ text: file({ ...SET, impl: pair(CLAUDE), review: pair(CODEX, CLAUDE) }), out: { "review-0-0": CUT } });
  assert.match((await w.dev()).reason, /审查失败（首选和备用都用不了：Codex 调用失败；Claude 派去写过这个 PR，不能自审/);
  const x = world({ text: file({ ...SET, impl: pair(CLAUDE, CODEX), review: pair(CODEX, AGY) }), out: { "review-0-0": FIX, "fix-0-0": CUT } });
  assert.match((await x.dev()).reason, /返修失败（首选和备用都用不了：Claude 调用失败；Codex 审过这个 PR，不能去改/);
});

test("接着做已有 PR：选的审查方都动过它，开工前就停下，不白跑一轮", async () => {
  const w = world();
  w.head = "paios/old";
  const r = await w.dev({ resume: { url: PR, id: "old", touched: ["claude", "codex"] } });
  assert.match(r.reason, /没有独立的审查方/);
  assert.deepEqual(w.agents, []);
});

test("分步推进开工时没有设置：中途才保存（或存坏）也不影响这一件", async () => {
  const S = (title) => ({ title, goal: "", acceptance: `${title}做完`, dependsOn: [] });
  for (const later of [file(), "{"]) {
    const w = world({ text: null, out: { "plan-0": { steps: [S("第一处"), S("第二处")], questions: [] }, "prog-0-0": { finished: false, summary: "", decisions: [], adjust: false, steps: [] } } });
    const wf = w.wf.find("paios-dev", 8), fn = wf.fn;
    wf.fn = (p, run) => { w.state = "OPEN"; w.head = `paios/${p.id}`; if (p.id.endsWith("-s2")) w.text = later; return fn(p, run); };
    const r = await w.wf.run("paios-task", { project: "/p", task: "改两处", id: "k1", implementer: "claude" });
    assert.deepEqual(r.value.steps.map((s) => s.status), ["done", "done"], JSON.stringify(r.value));
    assert.deepEqual(w.who().filter((x) => /^(impl|review)/.test(x)), ["impl-0:claude", "review-0-0:codex", "impl-0:claude", "review-0-0:codex"]);
  }
});

test("单独审查和两条预检也按设置派；指定了审查方的照指定来，不看设置", async () => {
  const ask = { "review-0": PASS, "precheck-0": { items: [] }, "pc-0-0": { questions: [] } };
  const w = world({ out: ask });
  await w.wf.run("paios-review", { project: "/p", brief: "看一眼", label: "x" });
  w.text = "{";
  assert.equal((await w.wf.run("paios-review", { project: "/p", brief: "看一眼", label: "y", reviewers: ["codex"] })).outcome, "completed");
  assert.match((await w.wf.run("paios-review", { project: "/p", brief: "看一眼", label: "z" })).reason, /负责人设置用不了/);
  assert.deepEqual(w.who(), ["review-0:claude", "review-0:codex"]);
  const row = { id: "k1", project: "/p", task: "做一件事", implementer: "codex", workflow: "dev", order: 1, addedAt: "2026-12-08T12:00:00Z" };
  const until = new Date(Date.now() + 3600_000).toISOString();
  const x = world({ out: ask, store: new Map([["paios/queue/k1", row], ["paios/autoloop", { on: true, mode: "backlog", until }]]) });
  await x.wf.run("paios-precheck-assigned", {});
  await x.wf.run("paios-precheck", { scheduledAt: new Date().toISOString() });
  assert.deepEqual(x.who(), ["pc-0-0:claude", "precheck-0:claude"]);
});

// 指派模式的夜班：队列里 n 件「一次做完」
const night = async ({ n = 5, workflow = "dev", hours = 7, now, ...over }) => {
  const t0 = now ?? Date.now(), until = new Date(t0 + hours * 3600_000).toISOString();
  const store = new Map([["paios/autoloop", { on: true, mode: "assigned", until }], ...(over.quota ?? [])]);
  for (let i = 1; i <= n; i++) store.set(`paios/queue/k${i}`, { id: `k${i}`, project: "/p", task: `第 ${i} 件`, implementer: "antigravity", workflow, order: i, addedAt: "2026-12-08T12:00:00Z" });
  const w = world({ ...over, store });
  if (over.onAgent) w.onAgent = (name) => over.onAgent(w, name, store);
  const wf = w.wf.find("paios-dev", 8), fn = wf.fn;
  wf.fn = (p, run) => { w.state = "OPEN"; w.head = `paios/${p.id}`; return fn(p, run); };
  w.r = await w.wf.run("paios-night", { date: "2026-12-08", until, maxItems: 10, repos: ["o/r"], implementer: "claude" });
  assert.equal(w.r.outcome, "completed", JSON.stringify(w.r));
  w.report = JSON.parse(w.files["2026-12-08.json"]);
  w.left = [...store.keys()].filter((k) => k.startsWith("paios/queue/")).length;
  return w;
};

test("夜班遇到坏设置：一件都不取，队列原样留着，早报写明原因", async () => {
  for (const workflow of ["dev", "task"]) {
    const w = await night({ text: "{", workflow });
    assert.deepEqual(w.agents, []);
    assert.equal(w.left, 5);
    assert.ok(![...w.wf.store.keys()].some((k) => k.includes("/claimed/")), "没有认领，修好后还能取");
    assert.match(w.sent[0], /负责人设置用不了（内容不完整）/);
    assert.doesNotMatch(w.sent[0], /提前做完/);
  }
});

test("夜班遇到首选和备用都没额度：不取活、不算失败，睡到恢复再接着做完", async () => {
  const soon = new Date(Date.now() + 25 * 60_000).toISOString();
  const w = await night({ quota: [["paios/quota/antigravity", soon], ["paios/quota/codex", soon]], clock: true });
  assert.equal(w.agents.filter(([n]) => n === "impl-0").length, 5);
  assert.equal(w.report.counts.merged, 5);
  assert.equal(w.left, 0);
  assert.ok(!w.wf.store.has("paios/night/2026-12-08/halt"));
  // 审查那边都没额度也一样先不取
  const x = await night({ n: 1, quota: [["paios/quota/claude", soon], ["paios/quota/codex", soon]], clock: true });
  assert.deepEqual(x.who(), ["impl-0:antigravity", "review-0-0:claude"]);
});

test("核对脚本把等额度和收工分开认：等着的那几轮不算收工，醒来取的活算取到", async () => {
  const soon = new Date(Date.now() + 25 * 60_000).toISOString();
  const w = await night({ n: 2, quota: [["paios/quota/antigravity", soon], ["paios/quota/codex", soon]], clock: true });
  const run = w.wf.records.find((r) => r.workflow === "paios-night");
  const steps = run.steps.map((s) => ({ name: s.name, kind: s.kind, status: "completed", result: s.result ?? null, started_at: s.from, ended_at: s.to }));
  assert.match(steps.find((s) => s.name === "apick-0").result.why, /^等额度恢复：/);
  // 替身的 sleep 不记步骤，真 T3 会记，按它的样子补上
  const at = steps.findIndex((s) => s.name === "apick-0");
  steps.splice(at + 1, 0, { name: "wait-a-0", kind: "sleep", status: "completed", result: null, started_at: steps[at].ended_at, ended_at: steps[at + 1].started_at });
  assert.ok(w.wf.log.includes("sleep wait-a-0"));
  const e = extractNightEvidence({ parentRun: { runId: run.id, version: 5, status: "completed" }, dateKey: "2026-12-08", stepsByRun: new Map([[run.id, steps]]) });
  assert.deepEqual(e.pickSteps.map((x) => x.kind), ["wait", "item", "item", "done"]);
  assert.deepEqual(e.laneEndReasons.map((x) => x.why), ["队列做完了"]);
  assert.deepEqual(e.waitSteps.map((x) => [x.lane, x.why.slice(0, 5)]), [["a", "等额度恢复"]]);
});

// 全程一家（#165，常浩 2026-12-22：「都是 Claude，只是用的不同的 Claude」）
const FABLE = { who: "claude", model: "claude-fable-5-2", level: "medium" };
const ONE = { plan: pair(CLAUDE), impl: pair(CLAUDE), review: pair(FABLE) };
test("全程 Claude：一个型号写，另一个型号审；退回后还是写的那个改、审的那个复审", async () => {
  const w = world({ text: file(ONE), out: { "review-0-0": FIX } });
  const r = await w.dev();
  assert.equal(r.outcome, "completed", JSON.stringify(r));
  assert.deepEqual(w.agents.map(([n, , m]) => `${n}:${m.model}`), ["impl-0:claude-opus-5-6", "review-0-0:claude-fable-5-2", "fix-0-0:claude-opus-5-6", "review-1-0:claude-fable-5-2"]);
  assert.deepEqual(w.swaps(), []);
  assert.deepEqual(L.roleWait(ONE, ["impl", "review"], {}), { at: 0, who: "" });
  // 返修的那个也不行就停，不让审的那个去改
  const x = world({ text: file(ONE), out: { "review-0-0": FIX, "fix-0-0": "连不上" } });
  const rx = await x.dev();
  assert.match(rx.reason, /返修失败/);
  assert.equal(x.agents.length, 3);
  // 返修换到备用以后不回头：写的那家和审的那家同名，也要记住写的那个型号已经不行
  const z = world({ text: file({ ...ONE, impl: pair(CLAUDE, AGY) }), out: { "review-0-0": FIX, "fix-0-0": "连不上", "review-1-0": FIX } });
  assert.equal((await z.dev()).outcome, "completed");
  assert.deepEqual(z.who(), ["impl-0:claude", "review-0-0:claude", "fix-0-0:claude", "fix-0-1:antigravity", "review-1-0:claude", "fix-1-0:antigravity", "review-2-0:claude"]);
  // 硬清单补核也由审的那个型号做
  const e = world({ text: file(ONE), out: { "review-0-0": { ...PASS, hardList: true, hardKind: "identity", hardEvidence: [{ file: "web/index.html", line: "抄错的一行" }] }, "review-0-ev-0": { ...PASS, hardList: false } } });
  await e.dev();
  assert.deepEqual(e.agents.slice(0, 3).map(([n, , m]) => `${n}:${m.model}`), ["impl-0:claude-opus-5-6", "review-0-0:claude-fable-5-2", "review-0-ev-0:claude-fable-5-2"]);
  // 同一家的额度一起算：在冷却就等它恢复
  assert.deepEqual(L.roleWait(ONE, ["impl", "review"], { claude: 9 }), { at: 9, who: "claude" });
});

test("同一家按型号认人：同型号不能自审，换备用后也照算；接着做旧 PR 时没有型号记录，同一家不审", async () => {
  assert.equal(L.parseRoles(file(ONE)).ok, true);
  assert.equal(L.parseRoles(file({ ...ONE, review: pair({ ...CLAUDE, level: "low" }) })).ok, false);
  // 审查首选就是写代码的那个型号：直接由备用来审
  const w = world({ text: file({ ...ONE, review: pair(CLAUDE, AGY) }) });
  assert.equal((await w.dev()).outcome, "completed");
  assert.deepEqual(w.who(), ["impl-0:claude", "review-0-0:antigravity"]);
  // 写代码换到备用 Claude Fable，审查选的也是它：没人能审，停下
  const x = world({ text: file({ plan: pair(CLAUDE), impl: pair(AGY, FABLE), review: pair(FABLE) }), out: { "impl-0": "连不上" } });
  assert.match((await x.dev()).reason, /没有独立的审查方/);
  // 带进来的设置没过校验（同一环节两个 Claude）：停下，不能让备用型号写完又自己审
  const bad = { ...ONE, impl: pair(CLAUDE, FABLE) };
  const v = world({ text: null });
  assert.match((await v.dev({ rolesLocked: true, roles: bad })).reason, /负责人设置用不了/);
  assert.equal(v.agents.length, 0);
  assert.equal(L.tookPart(bad, FABLE, ["claude"], []), true);
  const y = world({ text: file(ONE) });
  assert.match((await y.dev({ resume: { url: PR, id: "t1", touched: ["claude"] } })).reason, /没有独立的审查方/);
  assert.equal(y.agents.length, 0);
});

test("工作台核对独立审查：没指定审查方时按开工锁定的负责人认，不在名单里的照旧不认", () => {
  const at = (m) => new Date(Date.parse("2026-12-22T10:00:00Z") + m * 60_000).toISOString();
  const facts = (who, roles) => {
    const value = { verdict: "pass", issues: [], summary: "通过" };
    const step = (name, kind, over) => ({ runId: "r1", name, kind, status: "completed", startedAt: at(1), endedAt: at(2), ordinal: 1, ...over });
    const run = { runId: "r1", workflow: "paios-review", version: 3, status: "completed", key: "review/x", startedAt: at(0), endedAt: at(9), input: { project: "/p", brief: "看", label: "x" }, result: { ...value, reviewer: who } };
    return goalFacts({ nodes: [], nights: [], reviews: [{ run, steps: [step("roles", "step", { result: { why: "", roles } }), step("review-0", "agent", { startedAt: at(3), endedAt: at(8), ordinal: 2, who, threadId: "t", result: value })] }] }, Date.parse(at(10)));
  };
  assert.match(JSON.stringify(facts("claude", SET)), /"engineering":"done"/);
  assert.doesNotMatch(JSON.stringify(facts("antigravity", SET)), /"engineering":"done"/);
  assert.match(JSON.stringify(facts("codex", null)), /"engineering":"done"/);
  assert.doesNotMatch(JSON.stringify(facts("claude", null)), /"engineering":"done"/);
});

const mins = (n) => new Date(Date.now() + n * 60_000).toISOString();

test("夜班：审查首选没额度、备用正好要去写代码，也先不取，等能审的人恢复", async () => {
  const roles = { plan: pair(CLAUDE), impl: pair(CLAUDE, AGY), review: pair(CODEX, CLAUDE) };
  const w = await night({ text: file(roles), quota: [["paios/quota/codex", mins(120)]], clock: true });
  assert.equal(w.report.counts.merged, 5, JSON.stringify(w.report.counts));
  assert.deepEqual([...new Set(w.who())], ["impl-0:claude", "review-0-0:codex"]);
  // 首选写不了、备用去写就没人审：等首选恢复，不硬来
  const x = await night({ n: 1, text: file({ ...roles, review: pair(AGY) }), quota: [["paios/quota/claude", mins(50)]], clock: true });
  assert.deepEqual(x.who(), ["impl-0:claude", "review-0-0:antigravity"]);
  const now = Date.now();
  assert.deepEqual(L.roleWait(roles, ["impl", "review"], {}), { at: 0, who: "" });
  assert.deepEqual(L.roleWait(roles, ["impl", "review"], { claude: now + 5, codex: now + 9 }), { at: now + 9, who: "codex" });
  assert.deepEqual(L.roleWait({ ...roles, plan: pair(CODEX) }, ["plan", "impl", "review"], { claude: now + 5, codex: now + 3 }), { at: now + 3, who: "codex" });
});

test("夜班等额度时每半小时醒一次：中途换了负责人，醒来就按新的接着做", async () => {
  const only = { ...SET, review: pair(CODEX) };
  const w = await night({ n: 1, text: file(only), quota: [["paios/quota/codex", mins(300)]], clock: true, onSleep: (x) => { x.text = file(); } });
  assert.deepEqual(w.who(), ["impl-0:antigravity", "review-0-0:claude"]);
  assert.equal(w.wf.log.filter((x) => x.startsWith("sleep wait-a-")).length, 1);
  assert.ok(w.t - w.t0 <= 31 * 60_000, "睡了不到 31 分钟");
});

test("夜班等到收工额度也没恢复：到点就停，不越过收工；早报写明在等谁，队列都还在", async () => {
  const w = await night({ text: file({ ...SET, review: pair(CODEX) }), quota: [["paios/quota/codex", mins(20 * 60)]], clock: true });
  assert.deepEqual(w.agents, []);
  assert.equal(w.left, 5);
  assert.ok(w.t - w.t0 <= 7 * 3600_000 + 60_000);
  assert.match(w.sent[0], /到点了，一直在等额度（Codex .* 恢复），没做的都还在队列里/);
  assert.match(w.sent[0], /下一步建议：到工作台「设置 → 负责人」看一眼/);
});

test("做完过活再等额度等到收工、设置中途坏了：早报也写明在等谁，下一步建议带上换人", async () => {
  const only = file({ ...SET, review: pair(CODEX) });
  // 第一件做完以后 Codex 才没额度，后面的等到收工
  const store = [], w = await night({ n: 3, text: only, clock: true, onAgent: (x, name, s) => { if (name.startsWith("review") && !store.length) { store.push(1); s.set("paios/quota/codex", mins(20 * 60)); } } });
  assert.equal(w.report.items.length, 1);
  assert.match(w.sent[0], /收工原因：到点了，一直在等额度（Codex .* 恢复），没做的都还在队列里。/);
  assert.match(w.sent[0], /下一步建议：.*到工作台「设置 → 负责人」看一眼/);
  const x = await night({ n: 3, text: file(), clock: true, onAgent: (y, name) => { if (name.startsWith("review")) y.text = "{"; } });
  assert.match(x.sent[0], /收工原因：负责人设置用不了（内容不完整）/);
  // 有放一边的活时，两句建议都在
  const both = L.assignedReport({ date: "d", startedAt: "", endedAt: "", items: [{ id: "a", title: "甲", kind: "dev", status: "parked", reason: "放一边" }], ends: ["到点了，一直在等额度（Codex 03:00 恢复），没做的都还在队列里"] });
  assert.match(both, /下一步建议：看一下放一边的原因，决定重做还是改任务。到工作台/);
  assert.doesNotMatch(L.assignedReport({ date: "d", startedAt: "", endedAt: "", items: [{ id: "a", kind: "dev", status: "merged" }], ends: ["队列做完了"] }), /收工原因/);
});

test("审查名单在补核时用尽：不再白派一轮返修", async () => {
  const HARD = { ...PASS, hardList: true, hardKind: "identity", hardEvidence: [{ file: "web/index.html", line: "抄错的一行" }] };
  const w = world({ text: file({ ...SET, review: pair(CLAUDE) }), out: { "review-0-0": HARD, "review-0-ev-0": CUT } });
  const r = await w.dev();
  assert.deepEqual(w.who(), ["impl-0:antigravity", "review-0-0:claude", "review-0-ev-0:claude"], r.reason);
  assert.match(r.reason, /审查选的人都用不了.*没有再返修，PR 保留 \S+。最后一轮意见：\S/);
  // 有备用时，补核首选失败由备用补
  const x = world({ out: { "review-0-0": HARD, "review-0-ev-0": CUT, "review-0-ev-1": { ...PASS, hardList: false } } });
  await x.dev();
  assert.deepEqual(x.who().slice(0, 4), ["impl-0:antigravity", "review-0-0:claude", "review-0-ev-0:claude", "review-0-ev-1:codex"]);
});

test("返修连着换人，和首选中途恢复：都不回头", async () => {
  const w = world({ out: { "review-0-0": FIX, "fix-0-0": CUT, "review-1-0": FIX, "fix-1-0": CUT } });
  assert.match((await w.dev()).reason, /返修失败（首选和备用都用不了/);
  assert.deepEqual(w.who().slice(-2), ["review-1-0:claude", "fix-1-0:codex"]);
  const store = new Map([["paios/quota/claude", mins(60)]]);
  const x = world({ store, out: { "review-0-0": FIX } }), agent = x.onAgent;
  x.onAgent = (name) => { agent?.(name); if (name === "fix-0-0") store.delete("paios/quota/claude"); };
  await x.dev();
  assert.deepEqual(x.who(), ["impl-0:antigravity", "review-0-0:codex", "fix-0-0:antigravity", "review-1-0:codex"]);
});

test("单独审查和两条预检也认额度用完；分步推进拆解换了人，进度核对接着用他", async () => {
  const iso = mins(300), S = (title) => ({ title, goal: "", acceptance: `${title}做完`, dependsOn: [] });
  const row = { id: "k1", project: "/p", task: "做一件事", implementer: "codex", workflow: "dev", order: 1, addedAt: "2026-12-08T12:00:00Z" };
  for (const [wf, input, step, value] of [["paios-review", { project: "/p", brief: "看", label: "x" }, "review", PASS], ["paios-precheck-assigned", {}, "pc-0", { questions: [] }], ["paios-precheck", { scheduledAt: mins(0) }, "precheck", { items: [] }]]) {
    const store = new Map([["paios/queue/k1", row], ["paios/autoloop", { on: true, mode: "backlog", until: mins(60) }]]);
    const w = world({ store, out: { [`${step}-0`]: CUT, [`${step}-1`]: value }, errors: { [`${step}-0`]: QUOTA(iso) } });
    await w.wf.run(wf, input);
    assert.equal(Date.parse(store.get("paios/quota/claude")), Date.parse(iso) + 60_000, wf);
  }
  const PROG = { finished: false, summary: "", decisions: [], adjust: false, steps: [] };
  const w = world({ out: { "plan-0": CUT, "plan-1": { steps: [S("第一处"), S("第二处")], questions: [] }, "prog-0-0": PROG } });
  const dev = w.wf.find("paios-dev", 8), fn = dev.fn;
  dev.fn = (p, run) => { w.state = "OPEN"; w.head = `paios/${p.id}`; return fn(p, run); };
  await w.wf.run("paios-task", { project: "/p", task: "改两处", id: "k1" });
  assert.deepEqual(w.who().filter((x) => /^(plan|prog)/.test(x)), ["plan-0:claude", "plan-1:antigravity", "prog-0-0:antigravity"]);
});

test("分步推进带着换的人（#195）：拆解和每一步都照它，不读设置文件；带进来的不合格就停下，谁都不派", async () => {
  const own = { plan: pair(CODEX), impl: pair(CODEX), review: pair(CLAUDE) };
  const S = (title) => ({ title, goal: "", acceptance: `${title}做完`, dependsOn: [] });
  const PROG = { finished: false, summary: "", decisions: [], adjust: false, steps: [] };
  const w = world({ text: file({ plan: pair(AGY), impl: pair(AGY), review: pair(CLAUDE) }), out: { "plan-0": { steps: [S("第一处"), S("第二处")], questions: [] }, "prog-0-0": PROG, "prog-1-0": PROG } });
  const dev = w.wf.find("paios-dev", 8), fn = dev.fn;
  dev.fn = (p, run) => { w.state = "OPEN"; w.head = `paios/${p.id}`; return fn(p, run); };
  const done = await w.wf.run("paios-task", { project: "/p", task: "改两处", id: "k1", rolesLocked: true, roles: own });
  assert.deepEqual(done.value?.steps.map((s) => s.status), ["done", "done"], JSON.stringify(done));
  const by = (p) => [...new Set(w.who().filter((x) => x.startsWith(p)).map((x) => x.split(":")[1]))];
  assert.deepEqual([by("plan"), by("prog"), by("impl"), by("review")], [["codex"], ["codex"], ["codex"], ["claude"]]);
  assert.equal(w.wf.records.flatMap((r) => r.steps).some((s) => s.name === "roles"), false);
  const bad = world({ text: file() });
  const r = await bad.wf.run("paios-task", { project: "/p", task: "改两处", id: "k2", rolesLocked: true, roles: { ...own, review: pair(CODEX) } });
  assert.match(JSON.stringify(r), /负责人设置用不了/);
  assert.equal(bad.agents.length, 0);
});
