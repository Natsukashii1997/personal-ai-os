// 到点收工：2026-12-08 晚第 4 步 05:59 开工，过了 07:00 还在换执行方重开，早报拖到 10:03（docs/LESSONS.md L-10）。
// 常浩 2026-12-22 定：到点后不再派新一轮、不再发起合并；在跑的那一轮最多再给 30 分钟。
// 假 T3 按脚本推进时钟，超时照派活时写的时长算；只能算「替身通过」。
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { loadWorkflows } from "./helpers/fake-t3.mjs";
import * as L from "../scripts/paios-lib.mjs";

const FILE = fileURLToPath(new URL("../workflows/paios.ts", import.meta.url));
const MIN = 60_000;
const T = (hm) => Date.parse(`2026-12-09T${hm}:00+08:00`);
const UNTIL = "2026-12-09T07:00:00+08:00";
const A = "a".repeat(40);
const PR = "https://github.com/o/r/pull/7";
const IMPL = { prUrl: PR, summary: "做完了", blocked: "" };
const PASS = { verdict: "pass", issues: [], summary: "通过" };
const PROG = { finished: false, summary: "", decisions: [], adjust: false, steps: [] };
const S = (title) => ({ title, goal: "", acceptance: `${title}做完`, dependsOn: [] });

// takes：每个执行方轮次 [步骤名前缀, 要跑几分钟, 交回什么（null 是失败）]，按顺序找第一个对得上的
function world(at, takes, over = {}) {
  const w = { t: T(at), agents: [], calls: [], waits: [], files: {}, sent: [], head: "paios/t1", state: "OPEN" };
  const ok = (out) => ({ code: 0, out });
  const script = {
    now: () => w.t,
    writeFile: (path, text) => { w.files[path.split("/").pop()] = text; },
    sh: (cmd, args) => {
      const a = args.join(" ");
      w.calls.push(a);
      if (a.includes("+messages-send")) { w.sent.push(args[args.indexOf("--text") + 1]); return ok("{}"); }
      if (a.includes("remote get-url")) return ok("https://github.com/o/r.git\n");
      if (a.startsWith("pr view") && a.includes("url,state,baseRefName")) return ok(JSON.stringify({ url: PR, state: w.state, baseRefName: "main", headRefName: w.head, headRefOid: A, isCrossRepository: false, mergeCommit: w.state === "MERGED" ? { oid: "c".repeat(40) } : null }));
      if (a.startsWith("pr view")) return ok(`${"c".repeat(40)}\n`);
      if (a.startsWith("pr list")) return ok("[]");
      if (a.includes("/compare/main...")) return ok("diff --git a/web/index.html b/web/index.html\n--- a/web/index.html\n+++ b/web/index.html\n@@ -1 +1 @@\n-<nav>旧</nav>\n+<nav>新</nav>\n");
      if (a.includes("check-runs")) return ok('{"s":"completed","c":"success"}\n');
      if (a.includes("/status")) return ok('{"state":"success","total":0}');
      if (a.includes("merge_act.py auto")) { if (!over.slowMerge) w.state = "MERGED"; return ok("merged"); }
      return { code: 1, out: `没有桩：${cmd} ${a}` };
    },
    agent: async (name, cfg) => {
      const [, mins, value] = takes.find(([p]) => name.startsWith(p)) ?? assert.fail(`没有脚本：${name}`);
      const limit = L.parseDurationMs(cfg.timeout);
      w.agents.push({ name, at: w.t, limit });
      w.t += Math.min(mins * MIN, limit);
      if (mins * MIN > limit) return { outcome: "failed", reason: `the agent's turn was stopped: it was not done after ${cfg.timeout}` };
      return value ? { outcome: "done", value } : { outcome: "failed", reason: "cut short: failed" };
    },
    prWait: async (name, _pr, opts) => {
      const limit = L.parseDurationMs(opts.timeout);
      w.waits.push({ name, at: w.t, limit });
      if (over.stuck || (over.slowMerge && opts.until === "merged")) { w.t += limit; return null; }
      return { state: "open", checks: "passing" };
    },
    ask: async (name, cfg) => { w.waits.push({ name, at: w.t, limit: L.parseDurationMs(cfg.timeout) }); return null; },
  };
  w.wf = loadWorkflows(FILE, script, over.store);
  w.late = () => w.agents.filter((x) => x.at >= T("07:00")).map((x) => x.name);
  return w;
}
const night = async (at, takes, workflow = "task") => {
  const id = "k1";
  const store = new Map([
    ["paios/autoloop", { on: true, mode: "assigned", until: UNTIL }],
    [`paios/queue/${id}`, { id, project: "/p", task: "深度优化三个页面", implementer: "antigravity", workflow, order: 1, addedAt: "2026-12-08T12:00:00Z" }],
  ]);
  const w = world(at, takes, { store });
  w.head = `paios/night-2026-12-08-q-${id}${workflow === "task" ? "-s1" : ""}`;
  w.r = await w.wf.run("paios-night", { date: "2026-12-08", until: UNTIL, maxItems: 10, repos: ["o/r"], implementer: "claude" });
  assert.equal(w.r.outcome, "completed", JSON.stringify(w.r));
  w.report = JSON.parse(w.files["2026-12-08.json"]);
  return w;
};
const dev = (w, over = {}) => w.wf.run("paios-dev", { project: "/p", task: "精修设置页", id: "t1", implementer: "antigravity", night: "2026-12-08", softUntil: UNTIL, ...over.payload }, over.version);
const openNight = () => new Map([["paios/autoloop", { on: true, mode: "assigned", until: UNTIL }]]);

test("12-08 重放：第 4 步 05:59 开工、第一家超时后不换家，07:30 前后收工，早报写明哪步到点没做完", async () => {
  const w = await night("05:57", [["plan", 2, { steps: [S("设置页重构"), S("收口")], questions: [] }], ["impl-0", 181, null], ["impl-1", 18, null], ["impl-2", 26, IMPL], ["review", 10, PASS], ["prog", 5, PROG]]);
  assert.deepEqual(w.late(), [], "过了 07:00 一轮都不再派");
  assert.deepEqual(w.agents.map((x) => x.name), ["plan-0", "impl-0"]);
  assert.ok(Date.parse(w.report.endedAt) <= T("07:31"), `早报 ${w.report.endedAt}`);
  const [one, two] = w.report.items[0].steps;
  assert.match(one.reason, /已到当班截止时间/);
  assert.equal(two.status, "pending");
  assert.match(w.report.items[0].reason, /截止时间/);
  assert.match(w.report.headline, /到点没做完：第 1 步「设置页重构」/);
  assert.match(w.sent[0], /到点没做完：第 1 步「设置页重构」/);
});

test("最后一步到点没做完：后面没有步骤了，任务也写明是到点停的", async () => {
  const w = await night("06:00", [["plan", 2, { steps: [S("设置页重构")], questions: [] }], ["impl", 181, null]]);
  assert.match(w.report.items[0].reason, /第 1 步到点没做完/);
});

test("夜班里的「一次做完」同样到点收工，不换家", async () => {
  const w = await night("06:00", [["impl", 181, null]], "dev");
  assert.deepEqual(w.agents.map((x) => x.name), ["impl-0"]);
  assert.ok(Date.parse(w.report.endedAt) <= T("07:31"));
  assert.match(w.report.headline, /到点没做完：「深度优化三个页面」/);
});

test("在跑的一轮在宽限里做完：PR 留着，不派审查；审查在宽限里通过：不等检查、不合并", async () => {
  for (const version of [7, 8]) {
    const a = world("06:00", [["impl", 70, IMPL], ["review", 10, PASS]], { store: openNight() });
    const ra = await dev(a, { version });
    assert.deepEqual(a.agents.map((x) => x.name), ["impl-0"]);
    assert.match(ra.reason, /^放一边：审查失败（已到当班截止时间.*PR 保留 https:/);
    const b = world("06:00", [["impl", 50, IMPL], ["review", 15, PASS]], { store: openNight() });
    const rb = await dev(b, { version });
    assert.match(rb.reason, /^放一边：审查已通过，已到当班截止时间.*PR 保留 https:/);
    assert.deepEqual(b.waits, []);
    assert.ok(!b.calls.some((c) => c.includes("merge_act.py")));
  }
});

test("审查方说碰到硬清单、补核却到点没派出：写到点没核完，不写成等常浩", async () => {
  const claim = { verdict: "pass", issues: [], summary: "参照 https://github.com/o/r/pull/3 ，导航改了", hardList: true, hardKind: "identity", hardEvidence: [] };
  const w = world("06:00", [["impl", 50, IMPL], ["review", 15, claim]], { store: openNight() });
  const r = await dev(w);
  assert.deepEqual(w.agents.map((x) => x.name), ["impl-0", "review-0-0"]);
  assert.match(r.reason, /^放一边：审查失败（已到当班截止时间.*PR 保留 https:.*没核完：.*导航改了/);
  assert.equal(r.reason.match(/https:\/\/\S+/)[0], PR, "早报取第一个链接当这个任务的 PR");
});

test("等检查只等到收工；已交出去的合并最多再等 30 分钟", async () => {
  const a = world("06:00", [["impl", 20, IMPL], ["review", 10, PASS]], { store: openNight(), stuck: true });
  const ra = await dev(a);
  assert.match(ra.reason, /已到当班截止时间/);
  assert.ok(a.t <= T("07:01"), new Date(a.t).toISOString());
  const b = world("06:00", [["impl", 40, IMPL], ["review", 10, PASS]], { store: openNight(), slowMerge: true });
  const rb = await dev(b);
  assert.match(rb.reason, /没合上（已到当班截止时间，已登记/);
  assert.equal(b.waits.at(-1).name, "merged");
  assert.ok(b.t <= T("07:31"), new Date(b.t).toISOString());
});

test("等额度恢复不越过收工时间", async () => {
  const store = openNight();
  for (const who of ["antigravity", "claude", "codex"]) store.set(`paios/quota/${who}`, new Date(T("12:00")).toISOString());
  const w = world("06:50", [], { store });
  await dev(w);
  const first = w.wf.records.at(-1).steps.find((s) => s.name === "impl-avail-0");
  assert.ok(first.result.waitMs <= 10 * MIN, JSON.stringify(first.result));
});

test("中途接回在场时，没人答的提问也不会把夜班拖过收工后 30 分钟", async () => {
  const w = world("06:00", [["impl", 10, { ...IMPL, question: "用哪种？", recommendation: "第一种" }]], { store: openNight() });
  await dev(w, { payload: { autoloop: false } });
  assert.equal(w.waits[0].name, "ask-impl-0");
  assert.ok(w.waits[0].at + w.waits[0].limit <= T("07:30"));
});

test("时间够的夜班和没有收工时间的白天，时限和流程都不变", async () => {
  const fine = [["impl", 20, IMPL], ["review", 10, PASS]];
  const a = world("01:00", fine, { store: openNight() });
  assert.equal((await dev(a)).value.merged, "已合并");
  const b = world("06:50", fine);
  assert.equal((await dev(b, { payload: { night: undefined, softUntil: undefined } })).value.merged, "已合并");
  for (const w of [a, b]) {
    assert.deepEqual(w.agents.map((x) => x.limit), [180 * MIN, 45 * MIN]);
    assert.deepEqual(w.waits.map((x) => x.limit), [60 * MIN]);
  }
  assert.ok(!b.wf.log.some((x) => /^step (due|left)-/.test(x)), "白天不多记步骤");
});

test("capTimeout：只往短里收，至少留 1 分钟", () => {
  assert.equal(L.capTimeout("3 hours", 200 * MIN), "3 hours");
  assert.equal(L.capTimeout("3 hours", 90 * MIN), "5400 seconds");
  assert.equal(L.capTimeout("1 hour", -5), "60 seconds");
  assert.equal(L.capTimeout("45 minutes", Infinity), "45 minutes");
});
