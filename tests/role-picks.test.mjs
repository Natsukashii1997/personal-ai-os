// 负责人可选（#160，常浩 2026-12-22 定）：流程固定，每个环节选一个首选、一个备用；首选不行自动换备用，只换一次。
// 用假 T3 真跑工作流，只能算「替身通过」。
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { loadWorkflows } from "./helpers/fake-t3.mjs";
import * as L from "../scripts/paios-lib.mjs";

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
// T3 线程里的真实报错原文（运行 07bee198、4e6aeea1 同类，2026-12-22 从运行库抄出，去掉编号）
const QUOTA = (iso) => JSON.stringify({ type: "error", status: "failed", title: "Usage limit reached", failure: { class: "usage_limit", message: "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h34m18s.", code: "RESOURCE_EXHAUSTED", retryable: true, resetAt: iso } });
const SILENT = JSON.stringify({ type: "error", failure: { class: "transport_error", message: "Claude sent nothing for 10 minutes. The API or a gateway in front of it is not responding.", code: "claude_request_unanswered", retryable: false } });

// script[步骤名] = 交回什么；字符串是失败原因；errors[步骤名] 是线程里的报错原文
function world({ text = file(), out = {}, errors = {}, store = new Map() } = {}) {
  const w = { agents: [], state: "OPEN", head: "paios/t1", rounds: 0, text };
  const ok = (o) => ({ code: 0, out: o });
  const sha = () => (w.rounds ? String(w.rounds).repeat(40) : A);
  const script = {
    exists: (p) => p.endsWith("/workbench/roles.json") && w.text !== null,
    readFile: () => w.text,
    DatabaseSync: class {
      prepare() { return { get: (_run, name) => (errors[name] ? { p: errors[name] } : undefined) }; }
      close() {}
    },
    sh: (_cmd, args) => {
      const a = args.join(" ");
      if (a.includes("remote get-url")) return ok("https://github.com/o/r.git\n");
      if (a.startsWith("pr view") && a.includes("url,state,baseRefName")) return ok(JSON.stringify({ url: PR, state: w.state, baseRefName: "main", headRefName: w.head, headRefOid: sha(), isCrossRepository: false, mergeCommit: w.state === "MERGED" ? { oid: "c".repeat(40) } : null }));
      if (a.startsWith("pr view")) return ok(`${"c".repeat(40)}\n`);
      if (a.startsWith("pr list")) return ok("[]");
      if (a.includes("check-runs")) return ok('{"s":"completed","c":"success"}\n');
      if (a.includes("/status")) return ok('{"state":"success","total":0}');
      if (a.includes("merge_act.py auto")) { w.state = "MERGED"; return ok("merged"); }
      return { code: 1, out: a };
    },
    agent: async (name, cfg) => {
      w.agents.push([name, cfg.model.instanceId === "claudeAgent" ? "claude" : cfg.model.instanceId, cfg.model]);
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
  assert.match(r.reason, /首选用不了，没有可换的备用：Antigravity 调用失败/);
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
  assert.deepEqual(w.swaps(), ["原定 Claude，换备用 Codex：Claude 改过这个 PR，不能自审"]);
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
  assert.deepEqual(L.fixPicks(SET, "codex", "claude").map((x) => x.who), ["codex", "antigravity"]);
  assert.deepEqual(L.fixPicks({ ...SET, impl: pair(CLAUDE, CODEX) }, "claude", "codex").map((x) => x.who), ["claude"]);
});

test("真实报错回归：两条额度原文都认得出并记下恢复时间；没回应和网络拦截不算额度", async () => {
  const iso = new Date(Date.now() + 5 * 3600_000).toISOString();
  for (const text of [file(), null]) { // 有没有设置都要认得出
    const store = new Map();
    const w = world({ text, store, out: { "impl-0": "the agent's turn was cut short: failed" }, errors: { "impl-0": QUOTA(iso) } });
    await w.dev({ implementer: "antigravity" });
    assert.equal(Date.parse(store.get("paios/quota/antigravity")), Date.parse(iso) + 60_000);
  }
  assert.equal(L.providerError(SILENT).limit, false);
  assert.equal(L.providerError("不是 JSON").limit, false);
  assert.equal(L.providerError(JSON.stringify({ failure: { class: "provider_error", message: "API Error: Request blocked before it reached Anthropic's API (HTTP 403)" } })).limit, false);
});

test("设置坏了就停下说明，不猜也不派", async () => {
  for (const [text, why] of [["{", "内容不完整"], ["", "内容不完整"], ['{"version":2,"roles":{}}', "格式不认识"], [file({ ...SET, review: pair(null) }), "「审查」的首选没选好"],
    [file({ ...SET, impl: pair(AGY, AGY) }), "「写代码」的首选和备用是同一家"], [file({ ...SET, plan: pair({ who: "gpt", model: "x" }) }), "「拆解」的首选没选好"], [file({ ...SET, plan: pair(CLAUDE, { who: "codex", model: "a b" }) }), "「拆解」的备用没选好"]]) {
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
