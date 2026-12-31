// 夜班工作流、工作台、核对脚本各自独立，只通过 T3 的 store、T3 的运行记录和夜班报告交换数据。
// 这里让三处真的代码用同一份数据走一圈：工作台排活、预检、开班 → 定时检查开出夜班 → 夜班一件件做完、写报告 → 核对脚本和工作台读同一份记录。
// 哪一处改了键名、字段、类型、步骤名或状态的写法，另外两处没跟上，这里就红。数据格式不用另写文档，以代码里的声明为准。
// 替身：T3、执行方、gh 都是假的（tests/helpers/fake-t3.mjs），真实 T3 的事务、并发认领、崩溃重放由 verify/t3-probe/run.mjs 在真 T3 上实测，超时不在这里验。
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadWorkflows } from "./helpers/fake-t3.mjs";
import { makeT3Db } from "./helpers/t3-db.mjs";
import { CHROME, openPage } from "./helpers/chrome.mjs";
import { NEED_REASON } from "../workbench/public/workflows.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const FILE = join(ROOT, "workflows/paios.ts");
// 工作台和核对脚本的模块；side 是对它们的改动（反例用）：整套拷到临时目录里改了再加载，仓库里的文件不动
async function modules(dir, side = []) {
  let root = ROOT;
  if (side.length) {
    root = join(dir, "repo");
    for (const d of ["workbench", "verify", "scripts"]) cpSync(join(ROOT, d), join(root, d), { recursive: true });
    for (const [file, from, to] of side) {
      const p = join(root, file), src = readFileSync(p, "utf8"), out = src.replace(from, to);
      assert.notEqual(out, src, `${file}：没找到要改的地方，这条反例失效了`);
      writeFileSync(p, out);
    }
  }
  const load = (f) => import(pathToFileURL(join(root, f)).href);
  const [{ createWorkbenchServer }, { parsePr }, { readT3 }, { runVerify }] = await Promise.all(["workbench/server.mjs", "workbench/github.mjs", "workbench/t3-db.mjs", "verify/check.mjs"].map(load));
  return { createWorkbenchServer, parsePr, readT3, runVerify };
}
const PAIOS = "/home/test/Documents/ChatGPT/个人/work/personal-ai-os";
const REPO = "Natsukashii1997/personal-ai-os";
const DATE = "2026-12-08", UNTIL = "2026-12-09T07:00:00+08:00";
const SHA = "a".repeat(40), MERGED = "c".repeat(40);
const HOLD = { what: "侧栏改成顶栏", why: "横向空间不够", recommend: "先不改" };
const VISUAL = { what: "首页换成深色", recommend: "先看三版" };
const REPORT = { headline: ["以后", "导出时", "看得到进度"], lead: "原来不知道导到哪了，现在有进度。", gain: [{ what: "导出", before: "没有反应", after: "显示进度" }] };

// 一台假的机器：同一份 store、同一个时钟，GitHub 上的 PR 按来源分支记
async function machine({ source, side } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "paios-contract-"));
  const { createWorkbenchServer, parsePr, readT3, runVerify } = await modules(dir, side);
  const dataDir = join(dir, "data");
  mkdirSync(join(dataDir, "reports"), { recursive: true });
  let file = FILE;
  if (source) { file = join(dir, "paios.ts"); writeFileSync(file, source(readFileSync(FILE, "utf8"))); }
  let t = Date.parse(`${DATE}T22:30:00+08:00`);
  const now = () => (t += 5_000);
  const prs = new Map();
  const openPr = (branch) => {
    if (!prs.has(branch)) prs.set(branch, { number: prs.size + 1, url: `https://github.com/${REPO}/pull/${prs.size + 1}`, state: "OPEN", baseRefName: "main", headRefName: branch, headRefOid: SHA, isCrossRepository: false, mergeCommit: null, mergedAt: null, title: branch });
    return prs.get(branch);
  };
  const byNum = (n) => [...prs.values()].find((p) => p.number === Number(n));
  const sh = (cmd, args) => {
    const a = args.join(" "), ok = (out) => ({ code: 0, out });
    if (cmd === "swift") {
      (hooks.prompts ??= []).push(args.at(-1));
      return hooks.owner ? hooks.owner() : ok("approved\n");
    }
    if (cmd === "git" && a.includes("remote get-url")) return ok(`https://github.com/${REPO}.git\n`);
    if (cmd === "gh" && args[0] === "pr" && args[1] === "view") {
      const pr = byNum(args[2].match(/(\d+)$/)[1]);
      return ok(a.includes("-q .mergeCommit.oid") ? `${pr.mergeCommit?.oid ?? null}\n` : JSON.stringify(pr));
    }
    if (cmd === "gh" && args[0] === "pr" && args[1] === "list") { const pr = prs.get(args[args.indexOf("--head") + 1]); return ok(JSON.stringify(pr ? [pr] : [])); }
    if (cmd === "gh" && a.includes("/compare/")) return ok("");
    if (cmd === "gh" && a.includes("check-runs")) return ok('{"s":"completed","c":"success"}\n');
    if (cmd === "gh" && a.includes("/status")) return ok('{"state":"success","total":0}');
    if (cmd === "python3" && a.includes("merge_act.py auto")) { Object.assign(byNum(a.match(/#(\d+)@/)[1]), { state: "MERGED", mergeCommit: { oid: MERGED }, mergedAt: new Date(now()).toISOString() }); return ok("已按策略合并"); }
    if (cmd === "") return ok("{}"); // 发飞书的命令路径读自本机文件，假机器上没有
    return { code: 1, out: `没有桩：${cmd} ${a}` };
  };
  // 执行方：任务说明里写着「做不成」的两家都失败，写着「这件要人定」的和分步的第 2 步停下等常浩，其余做完，并挂起一处
  const agent = async (name, cfg) => {
    // 按要交回的结果分派，不看步骤名：步骤改名是反例要测的东西
    const done = (value) => ({ outcome: "done", value }), brief = cfg.brief, has = (k) => k in (cfg.returns?.fields ?? {});
    if (has("questions") && !has("steps")) return done({ questions: [{ q: "导出放哪", recommendation: "放右上角", why: "" }] });
    if (has("questions") && has("steps")) return done(await hooks.plan?.(name) ?? { steps: [{ title: "先做接口", goal: "接口", acceptance: "接口能用", dependsOn: [] }, { title: "再改界面", goal: "界面", acceptance: "界面改好，版式要人定", dependsOn: [] }], questions: [] });
    if (has("finished")) await hooks.progress?.();
    if (has("finished")) return done({ finished: false, summary: "接着做", decisions: ["接口按推荐命名"], adjust: false, steps: [] });
    if (has("verdict")) return done({ verdict: "pass", issues: [], summary: "通过" });
    if (brief.includes("做不成")) return { outcome: "failed", reason: "没做完" };
    const pr = openPr(brief.match(/paios\/[A-Za-z0-9-]+/)[0]);
    briefs[pr.headRefName] = brief;
    const question = await hooks.working?.(pr.headRefName, brief);
    if (question) return done({ prUrl: "", summary: "等答复", blocked: "", question, recommendation: "右上角" });
    if ((!hooks.finish && brief.includes("本步：第 2 步")) || brief.includes("这件要人定")) return done({ prUrl: pr.url, summary: "停下", blocked: "要定新的视觉方向", pending: [VISUAL] });
    return done({ prUrl: pr.url, summary: "做完了", blocked: "", pending: [HOLD], report: REPORT });
  };
  const store = new Map(), briefs = {}, jobs = [], asking = [], hooks = {};
  // 工作流停下提问：挂在那里，等工作台的答复送到才往下走
  const ask = (name, cfg, runId) => new Promise((resolve) => asking.push({ runId, name, request: JSON.parse(JSON.stringify(cfg)), askedAt: new Date(now()).toISOString(), resolve }));
  // 工作流只能只读这台假机器自己的运行库，验证步骤也留在这里。
  class Snapshot {
    constructor(_, opts) {
      assert.equal(opts.readOnly, true);
      saveDb();
      return new DatabaseSync(dbPath, opts);
    }
  }
  const t3 = loadWorkflows(file, { sh, agent, ask, now, DatabaseSync: Snapshot,
    readFile: name => name.endsWith("/projects.json") ? JSON.stringify({ projects: [{ path: PAIOS, write_allowed: hooks.writable !== false }] }) : "",
    prWait: async () => ({ state: "open", checks: "passing" }), writeFile: (p, text) => writeFileSync(join(dataDir, "reports", basename(p)), text) }, store);
  const cli = (r) => ({ runId: r.id, workflow: r.workflow, version: r.version, title: r.title, status: r.status, detail: r.detail, idempotencyKey: r.key, startedAt: r.from, endedAt: r.to });
  // 工作台用的 t3 命令行，接在同一份 store 和同一批运行上
  const runT3 = async ([, what, ...a]) => {
    const out = (v) => ({ stdout: JSON.stringify(v), stderr: "" });
    if (what === "store" && a[0] === "list") return out([...store].filter(([k]) => k.startsWith(a[1] ?? "")).map(([key, value]) => ({ key, value })));
    if (what === "store" && a[0] === "set") { store.set(a[1], JSON.parse(a[2])); return out({}); }
    if (what === "store" && a[0] === "delete") { store.delete(a[1]); return out({}); }
    if (what === "list") return out(t3.records.map(cli));
    if (what === "questions") return out(asking.map(({ resolve, ...q }) => q));
    if (what === "signal") { const i = asking.findIndex((q) => q.runId === a[a.indexOf("--run") + 1] && q.name === a[a.indexOf("--wait") + 1]); asking.splice(i, 1)[0].resolve(JSON.parse(a.at(-1))); return out({}); }
    if (what === "show") return out({ run: cli(t3.records.find((r) => r.id === a[0])), steps: t3.records.find((r) => r.id === a[0]).steps.map((s) => ({ name: s.name, status: s.failed ? "failed" : s.to ? "completed" : "running", result: s.result })) });
    if (what === "start") { jobs.push(t3.run(a[0], JSON.parse(a[a.indexOf("--input") + 1]), undefined, a[a.indexOf("--key") + 1])); return out(hooks.lostAck ? {} : { run: cli(t3.records.at(-1)) }); } // 和真的一样：启动了就返回，不等它做完
    throw new Error(`没有桩：t3 workflow ${what}`);
  };
  const dbPath = join(dir, "state.sqlite");
  const saveDb = () => { rmSync(dbPath, { force: true }); makeT3Db(dbPath, { store: Object.fromEntries(store), runs: t3.records.map((r) => ({ ...r, steps: r.steps.map((s) => [s.name, s.kind, s.from, s.to, s.result, { who: s.who, ...(s.failed ? { failed: s.failed } : {}) }]) })) }); };
  const server = createWorkbenchServer({ homeDir: "/home/test", personalAiOsPath: PAIOS, projectsPath: join(dir, "没有名册.json"), dataDir, readDb: (fn) => { saveDb(); return readT3(dbPath, fn); }, now: () => new Date(now()), randomHex: () => "a1b2c3", runT3, github: { prs: async (urls) => Object.fromEntries(urls.map((u) => [u.toLowerCase(), parsePr(byNum(u.match(/(\d+)$/)[1]))]).filter(([, p]) => p)), issues: async () => [] }, sendFeishu: async () => {} });
  const wb = server.api;
  const verify = async () => {
    saveDb();
    return (await runVerify({
      mode: "night", date: DATE, fromMs: Date.parse(`${DATE}T23:00:00+08:00`), toMs: Date.parse(UNTIL), nowMs: Date.parse("2026-12-10T12:00:00+08:00"),
      projectsFile: join(dir, "没有名册.json"), t3Db: dbPath, reportsDir: join(dataDir, "reports"), outDir: join(dataDir, "verify"),
      runGh: async (args) => (args.includes(REPO) && args[0] === "pr" && args.includes("merged") ? JSON.stringify([...prs.values()].filter((p) => p.state === "MERGED").map((p) => ({ ...p, createdAt: p.mergedAt, updatedAt: p.mergedAt, body: "" }))) : "[]"),
      runRetroDay: async () => ({ ok: true, data: { coverage_status: "complete_for_found_files", coverage: { roots_missing: [] }, signals: { repeats: { short_messages_total: 0, short_equal_button_total: 0, short_equal_recommended_total: 0 } } } }),
    })).result;
  };
  const report = () => JSON.parse(readFileSync(join(dataDir, "reports", `${DATE}.json`), "utf8"));
  // 等启动过的都跑完；只要有一件抛错就抛错
  const idle = async () => { while (jobs.length) await jobs.shift(); };
  // 等工作流停下提问；没问就跑完了的当场报错，不干等
  const question = async () => {
    while (!asking.length) {
      assert.ok(t3.records.some((r) => r.status === "running"), `没有停下提问就结束了：${JSON.stringify(t3.records.map((r) => [r.workflow, r.status, r.detail ?? r.result]))}`);
      await new Promise((r) => setTimeout(r, 1));
    }
    return (await wb.getState()).waits.find((w) => w.kind === "ask");
  };
  return { store, t3, prs, briefs, hooks, wb, server, verify, report, idle, question, advance: ms => { t += ms; }, clean: () => rmSync(dir, { recursive: true, force: true }) };
}

// 按先后顺序出现过（中间可以夹别的）
const inOrder = (list, want) => { let i = 0; for (const x of list) if (x === want[i]) i += 1; assert.equal(i, want.length, `少了「${want[i]}」：\n${list.join("\n")}`); };
// 分步推进在工作台流程页上的样子：第几步｜谁｜做了什么（拆解是第 0 步）
const STEPS_STORY = ["0｜claude｜开始拆解", "0｜claude｜拆解完成", "1｜claude｜开始实现", "1｜codex｜审查通过", "1｜sys｜已合并", "1｜claude｜看了一眼整体进度", "2｜claude｜开始实现", "2｜claude｜做到一半停下", "2｜sys｜这一步停下，等你定"];
const IDS = { ok: "item-ok", steps: "item-steps", fail: "item-fail", ask: "item-ask", gone: "item-gone" };
// 从排活到收工，三处对一遍：一次做完的一件、分步推进的一件（第 2 步要常浩定）、做不成的一件、要常浩定才能做的一件、刚取到就被移除的一件
async function oneNight(m) {
  const { wb } = m;
  for (const [id, workflow, task] of [[IDS.ok, "dev", "给导出加进度"], [IDS.steps, "task", "导出分两步改"], [IDS.fail, "dev", "这件做不成"], [IDS.ask, "dev", "这件要人定"], [IDS.gone, "dev", "不做了"]]) await wb.enqueueTask({ project: PAIOS, task, workflow, implementer: "claude", id });
  // 预检写下问题 → 工作台读得到 → 答了一件，写回队列
  await wb.startPrecheck();
  await m.idle();
  const asked = (await wb.getState()).waits.filter((w) => w.kind === "precheck");
  assert.deepEqual(asked.map((w) => [w.queueId, w.q, w.rec]), Object.values(IDS).map((id) => [id, "导出放哪", "放右上角"]));
  await wb.startAssigned({ until: UNTIL, precheck: { versions: (await wb.getPrecheck()).versions }, answers: { [IDS.ok]: [{ q: "导出放哪", choice: "recommend" }] } });
  assert.ok(!(await wb.getState()).waits.some((w) => w.queueId === IDS.ok), "答过的不再问");
  // 工作台写的开关，定时检查认得，开出一班；工作台答应的「今晚会开工」是真的
  assert.equal((await wb.getState()).hosting.willStart, true);
  const tick = await m.t3.run("paios-night-tick", {});
  assert.equal(m.t3.started.length, 1, `定时检查没有开出夜班：${JSON.stringify(tick)}`);
  const s = m.t3.started.shift();
  // 做到一半想移除：已经开工的移除不了。取到了还没开工的，队列里没了就不做
  let refused = null, building = null;
  m.hooks.working = async (branch) => {
    if (!branch.endsWith(`q-${IDS.ok}`) || refused) return;
    refused = await wb.deleteQueueItem(IDS.ok).catch((e) => e.code);
    building = (await wb.getWork(m.t3.records.findLast((r) => r.workflow === "paios-dev").id)).work.now?.t;
  };
  const set = m.store.set.bind(m.store);
  m.store.set = (k, v) => { set(k, v); if (k.endsWith(`/claimed/q-${IDS.gone}`)) m.store.delete(`paios/queue/${IDS.gone}`); return m.store; };
  // 进度员正在看的时候，流程页写着在看整体进度（按步骤名认的）
  let looking = null;
  m.hooks.progress = async () => { looking ??= (await wb.getWork(m.t3.records.findLast((r) => r.workflow === "paios-task").id)).work.now?.t ?? "没有"; };
  const night = await m.t3.run(s.workflow, s.payload, s.version, s.key);
  assert.equal(night.outcome, "completed", JSON.stringify(night));
  assert.equal(refused, "QUEUE_ITEM_STARTED");
  assert.deepEqual([building, looking], ["在实现", "在看整体进度"]);

  // 夜班：照工作台排的顺序和工作流做，睡前答复送到了执行方，做完从队列里删掉
  const rep = m.report();
  assert.equal(rep.mode, "assigned");
  assert.deepEqual(rep.items.map((x) => [x.id, x.kind, x.status]), [["q-item-ok", "dev", "merged"], ["q-item-steps", "task", "waiting-owner"], ["q-item-fail", "dev", "parked"], ["q-item-ask", "dev", "waiting-owner"], ["q-item-gone", "dev", "skipped"]]);
  // 停下的那两件，挂着等常浩定的事没丢
  assert.deepEqual([rep.items[1], rep.items[3]].map((x) => x.pending.some((p) => p.what === VISUAL.what)), [true, true]);
  assert.match(m.briefs[`paios/night-${DATE}-q-item-ok`], /常浩睡前答复：\n问：导出放哪\n答：按推荐：放右上角/);
  assert.deepEqual([...m.store.keys()].filter((k) => k.startsWith("paios/queue/") || k === "paios/night/current"), []);

  // 核对脚本：独立从 T3 记录算出来的，和夜班报告逐项一致（第 5 版包含 stepCounts、headline、pending）
  const v = await m.verify();
  assert.equal(v.window.source, "assigned-parent-run");
  assert.deepEqual(v.reportComparison.checks.filter((c) => c.status !== "一致"), []);
  assert.equal(v.reportComparison.status, "一致");
  for (const id of Object.values(IDS)) assert.ok(v.reportComparison.checks.some((c) => c.target.startsWith(`q-${id}`)), `核对脚本没核 ${id}`);
  assert.deepEqual([...v.reportComparison.night.takenIds].sort(), rep.items.map((x) => x.id).sort());

  // 工作台：同一份记录里每件的结局、等常浩的事、报告字段、核对结果都读得出来
  const st = await wb.getState();
  assert.deepEqual(st.errors, {});
  const works = Object.fromEntries(st.works.map((w) => [w.queueId, w]));
  assert.equal(works[IDS.gone], undefined);
  assert.deepEqual([IDS.ok, IDS.steps, IDS.fail, IDS.ask].map((id) => [works[id]?.workflow, works[id]?.mode, works[id]?.nightDate, works[id]?.outcome]), [["dev", "host", DATE, "done"], ["task", "host", DATE, "owner"], ["dev", "host", DATE, "parked"], ["dev", "host", DATE, "owner"]]);
  const ok = (await wb.getWork(works[IDS.ok].id)).work.report;
  assert.deepEqual(ok.pending.map((p) => p.q), [HOLD.what]);
  const change = st.waits.find(w => w.workId === works[IDS.ok].id && w.kind === "report");
  assert.deepEqual([change.rec, change.recommendedChoice], ["先不改", "no"]);
  await assert.rejects(wb.act(change.workId, { kind: "answer", id: change.pendId, choice: "yes", recommended: change.rec }), { code: "RECOMMENDATION_CHANGED" });
  assert.ok(JSON.stringify(ok).includes(REPORT.gain[0].after), "报告里的「现在」没显示出来");
  // 流程页：工作台按步骤名认出每一步是谁、在做什么（docs/LESSONS.md L-04：工作流改了步骤名，工作台不报错、只显示错）
  const story = async (id) => (await wb.getWork(works[id].id)).work.events.filter((e) => e.node).map((e) => `${e.node}｜${e.a}｜${e.ti}`);
  assert.deepEqual(await story(IDS.ok), ["实现｜claude｜开始实现", "实现｜claude｜实现做完", "实现｜sys｜开了 PR #1", "审查｜claude｜交给 Codex 审查", "审查｜codex｜审查通过", "合并｜sys｜PR #1 的检查通过", "合并｜sys｜已合并", "主干检查｜sys｜主干检查通过"]);
  inOrder((await wb.getWork(works[IDS.steps].id)).work.events.map((e) => `${e.s}｜${e.a}｜${e.ti}`), STEPS_STORY);
  assert.deepEqual(await story(IDS.fail), ["实现｜claude｜开始实现", "实现｜claude｜Claude 没做完", "实现｜antigravity｜Antigravity 没做完", "实现｜codex｜Codex 没做完"]);
  assert.ok((await wb.getWork(works[IDS.ask].id)).work.report.pending.some((p) => p.q === VISUAL.what), "停下的那件挂着的事，工作台没读到");
}

test("托管一晚：工作台排活、预检、开班，夜班做完写报告，核对脚本和工作台读同一份记录——三处逐项对得上", async () => {
  const m = await machine();
  try { await oneNight(m); } finally { m.clean(); }
});

// 白天：派活、停下提问、答复、报告里点「改」「接着做」
async function day(m) {
    const { wb } = m;
    await wb.dispatchNow({ project: PAIOS, task: "导出分两步改", workflow: "task", implementer: "claude", id: "day-task" });
    const q1 = await m.question();
    // 停下来问的时候，流程页写着在等你确认拆法
    const paused = (await wb.getWork(q1.runId)).work;
    assert.equal(paused.now?.t, "等你确认");
    assert.equal(paused.events.at(-1)?.ti, "拆解后确认");
    assert.deepEqual([q1.rec, q1.choices.map((c) => c.value)], ["按这个拆", ["按这个拆", "再拆一次"]]);
    assert.equal((await wb.answerQuestion({ runId: q1.runId, wait: q1.wait, choice: "再拆一次", reason: "界面先不动" })).verified, true);
    const q2 = await m.question();
    assert.notEqual(q2.wait, q1.wait, "带着理由重拆了一次，再问一遍");
    await wb.answerQuestion({ runId: q2.runId, wait: q2.wait, choice: q2.rec });
    await m.idle();
    const task = m.t3.records.find((r) => r.workflow === "paios-task");
    assert.deepEqual(task.result.steps.map((s) => s.status), ["done", "waiting"]);
    inOrder((await wb.getWork(task.id)).work.events.map((e) => `${e.s}｜${e.a}｜${e.ti}`), ["0｜you｜拆解后确认", "0｜claude｜重新拆解", "0｜you｜拆解后确认", ...STEPS_STORY.slice(2)]);

    await wb.dispatchNow({ project: PAIOS, task: "给导出加进度", workflow: "dev", implementer: "claude", id: "day-dev" });
    await m.idle();
    const dev = m.t3.records.findLast((r) => r.workflow === "paios-dev" && r.parent === null);
    assert.equal(dev.status, "completed", dev.detail);
    const item = (await wb.getWork(dev.id)).work.report.pending[0];
    await wb.act(dev.id, { kind: "answer", id: item.id, choice: "yes" });
    await m.idle();
    const fix = m.t3.records.at(-1);
    assert.equal(fix.status, "completed", fix.detail);
    assert.match(fix.input.task, /侧栏改成顶栏/);

    // 停在半路的那一步，原来的 PR 还开着：点「接着做」要接着那个 PR，不另开
    const before = m.prs.size, held = (await wb.getWork(task.id)).work.report.pending.find((p) => p.act !== "change" && p.pr);
    await wb.act(task.id, { kind: "answer", id: held.id, choice: "yes" });
    await m.idle();
    const go = m.t3.records.at(-1);
    assert.equal(go.status, "completed", go.detail);
    assert.equal(go.input.resume.url, go.result.prUrl);
    assert.equal(m.prs.size, before);
}

test("白天：工作台派的活工作流接得住；拆完停下提问，工作台的答复工作流读得懂；报告里点「改」派出去的活也接得住", async () => {
  const m = await machine();
  try { await day(m); } finally { m.clean(); }
});

// 故意改坏工作流这一边，另外两处没跟着改：上面那一圈必须红。每条都是真发生过或很容易发生的改法
const BREAKS = [
  ["队列换了键名", /"paios\/queue\/"/g, '"paios/tonight/"'],
  ["队列项的字段换了名字", "workflow: Schema.optional(Schema.NullOr(Schema.String)), order:", "flow: Schema.optional(Schema.NullOr(Schema.String)), order:"],
  ["队列项的字段换了类型", "order: Schema.optional(Schema.Number), answers:", "order: Schema.optional(Schema.String), answers:"],
  ["开关的指派模式换了叫法", /mode === "assigned"/g, 'mode === "owner"'],
  ["预检结果换了键名", "`paios/precheck/${it.id}`", "`paios/prechecks/${it.id}`"],
  ["挂起项换了键名", /`paios\/pending\//g, "`paios/held/"],
  ["报告里的状态换了写法", /"waiting-owner": "waiting-owner", parked: "parked"/g, '"waiting-owner": "waiting", parked: "parked"'],
  ["报告少写了分步明细", "reason: v.ended, steps: v.steps,", "reason: v.ended,"],
  ["报告的计数换了名字", /waitingOwner: results/g, "waiting: results"],
  ["派活的步骤换了名字", /invoke\(`item-\$\{it\.id\}`/g, "invoke(`job-${it.id}`"],
  ["分步的每一步换了名字", /invoke\(`step-\$\{/g, "invoke(`part-${"],
  ["取活的步骤换了名字", "step(`apick-${k}`", "step(`take-${k}`"],
  ["实现的步骤换了名字", 'tryAgents(q === 0 ? "impl" : `impl-q${q}`', 'tryAgents(q === 0 ? "build" : `build-q${q}`'],
  ["审查的步骤换了名字", /tryAgents\(`review-\$\{r\}`/g, "tryAgents(`check-${r}`"],
  ["拆解的步骤换了名字", 'tryAgents("plan"', 'tryAgents("split"'],
  ["进度员的步骤换了名字", "tryAgents(`prog-${k}`", "tryAgents(`look-${k}`"],
  ["开工前那道门换了名字", /step\(`gate-\$\{/g, "step(`door-${"],
  ["等常浩的开头换了说法", /"等常浩" : "放一边"|等常浩：已做部分的 PR/g, (x) => x.replace("等常浩", "待定")],
];
test("反例：工作流那边单独改了键名、字段、类型、状态或步骤名，走一圈就会红", async () => {
  for (const [what, from, to] of BREAKS) {
    const m = await machine({ source: (src) => { const out = src.replace(from, to); assert.notEqual(out, src, `${what}：没找到要改的地方，这条反例失效了`); return out; } });
    try { await assert.rejects(oneNight(m), undefined, `${what}，却没有红`); } finally { m.clean(); }
  }
});

// 故意改坏工作台或核对脚本这一边，工作流没跟着改：同样必须红
const SIDE_BREAKS = [
  ["工作台入队写的字段换了名字", "workbench/server.mjs", "workflow,\n        order,\n        answers: '',", "kind: workflow,\n        order,\n        answers: '',"],
  ["工作台开班写的模式换了叫法", "workbench/server.mjs", "mode: 'assigned', ...(from", "mode: 'host', ...(from"],
  ["工作台读挂起项的键换了名字", "workbench/server.mjs", "paios/pending/${tree.run.input?.id}`)?.value", "paios/held/${tree.run.input?.id}`)?.value"],
  ["工作台答复的理由换了字段名（白天）", "workbench/server.mjs", "const value = reason ? { choice, reason } : { choice };", "const value = reason ? { choice, why: reason } : { choice };"],
  ["工作台认「等常浩」的开头换了", "workbench/works.mjs", "/^等常浩/.test(run.detail ?? '')) return 'owner'", "/^等你/.test(run.detail ?? '')) return 'owner'"],
  ["核对脚本认取活步骤换了名字", "verify/check.mjs", /apick-/g, "take-"],
  ["核对脚本认开工门步骤换了名字", "verify/check.mjs", /gate-/g, "door-"],
  ["核对脚本认「等常浩」的开头换了", "verify/check.mjs", "return reason.startsWith('等常浩') ? 'waiting-owner' : 'parked';", "return reason.startsWith('等你') ? 'waiting-owner' : 'parked';"],
];
test("反例：工作台或核对脚本那边单独改了字段、键名、步骤名或状态的认法，走一圈就会红", async () => {
  for (const [what, file, from, to] of SIDE_BREAKS) {
    const m = await machine({ side: [[file, from, to]] });
    try { await assert.rejects(what.includes("白天") ? day(m) : oneNight(m), undefined, `${what}，却没有红`); } finally { m.clean(); }
  }
});

test("store 里的东西格式不对，工作流一读就失败，不会带着错数据往下跑", async () => {
  const m = await machine();
  try {
    m.store.set("paios/autoloop", { on: true, until: UNTIL, mode: "assigned" });
    m.store.set("paios/queue/x", { id: "x", project: PAIOS, task: "t", order: "1" });
    await assert.rejects(m.t3.run("paios-night", { date: DATE, until: UNTIL, maxItems: 10, repos: [], implementer: "claude" }), /数据格式不对（store paios\/queue\/x\.order）：要 number，实际 "1"/);
    await assert.rejects(m.t3.run("paios-dev", { project: PAIOS, task: "t", id: "x", implementer: "gpt" }), /数据格式不对（paios-dev 的输入\.implementer）/);
    // 和真 T3 一样：可省的字段写成 null 当成没写，数字可以存成 "NaN"
    m.store.set("paios/queue/x", { id: "x", project: PAIOS, task: "t", order: "NaN", implementer: null, workflow: null });
    m.store.set("paios/autoloop", { on: false, until: UNTIL, mode: "assigned", from: null });
    const r = await m.t3.run("paios-night", { date: DATE, until: UNTIL, maxItems: 10, repos: [], implementer: "claude" });
    assert.equal(r.outcome, "completed", JSON.stringify(r));
  } finally { m.clean(); }
});

test("要写理由的选项，工作台都会要；停下的原因只有「放一边：」「等常浩：」两种开头", () => {
  const src = readFileSync(FILE, "utf8");
  const choices = [...src.matchAll(/yield\* ask\([^\n]*?choices: (\[[^\]]+\])[^\n]*?recommendation: ([^,]+),/g)].map((m) => JSON.parse(m[1]));
  assert.ok(choices.length >= 3, `只认出 ${choices.length} 处提问`);
  assert.equal(choices.length, src.match(/yield\* ask\(/g).length, "有提问没认出来");
  // 每处提问第一个选项是照推荐办，其余的工作流都要一句理由（没写就停下等常浩）
  assert.deepEqual([...new Set(choices.flatMap((c) => c.slice(1)))].sort(), Object.keys(NEED_REASON).sort());
  // 夜班、工作台、核对脚本都按开头判是「等你」还是「放一边」；审查、预检这两条单独的工作流不进报告，不管
  const heads = [...src.matchAll(/stop\((`(?:\$\{impl\.value\.prUrl \? [`"](等常浩)[^}]*?[`"](放一边)|([^$：`]{0,12}))|"([^："]{0,12}))/g)].flatMap((m) => [m[2], m[3], m[4], m[5]].filter(Boolean));
  assert.ok(heads.length >= 80, `只认出 ${heads.length} 处`);
  assert.deepEqual([...new Set(heads)].filter((h) => !/^(预检没做成|审查失败)/.test(h)).sort(), ["放一边", "等常浩"].sort());
});

// 同一版本经过工作台、真实工作流代码、临时 SQLite 和报告，再由夜班读回。只有外部执行器是替身。
for (const workflow of ["dev", "task"]) test(`标准工作流 ${workflow}：试跑核准、启用、在场派单、排队后回退、夜班按原版执行`, async (t) => {
  const m = await machine();
  t.after(m.clean);
  m.hooks.finish = true;
  const { wb } = m, s = wb.standards;
  const saved = await s.save({ workflow, revision: "initial", name: "接口核对", note: "改用 Codex", implementer: "codex", acceptance: "核对字段顺序" });
  const standard = saved[workflow].versions[1].key;
  const request = { project: PAIOS, task: "补一个字段顺序例子", id: "small-test", workflow, standard };
  const choice = async (key = standard) => ({ workflow, standard: key, revision: (await s.read()).revision });
  await assert.rejects(s.select(await choice()), { code: "TRIAL_REQUIRED" });
  await assert.rejects(wb.enqueueTask(request), { code: "STANDARD_CHANGED" });
  const { preview, task } = await s.preview(request);
  assert.equal(task, "补一个字段顺序例子\n\n【本版验收要求】\n核对字段顺序");
  await assert.rejects(s.trial({ ...request, task: "另一件事", confirm: preview }), { code: "PREVIEW_REQUIRED" });
  assert.equal(m.t3.records.length + m.store.size, 0);
  const handle = async () => {
    if (workflow === "task") {
      const q = await m.question();
      await wb.answerQuestion({ runId: q.runId, wait: q.wait, choice: q.rec });
    }
    await m.idle();
  };
  const trial = await s.trial({ ...request, confirm: preview, handoff: true });
  assert.equal(trial.payload.handoff, undefined);
  assert.deepEqual(wb.handoff.list(), []);
  await handle();
  const checks = { ...await choice(), id: trial.id };
  const record = m.t3.records.find(r => r.id === trial.run.runId);
  const { input, version, key } = record;
  for (const change of [{ input: { ...input, handoff: true } }, { version: version - 1 }, { key: "other" }, { input: { ...input, task: "别的活" } }, { input: { ...input, implementer: "claude" } }]) {
    Object.assign(record, change);
    await assert.rejects(s.verify(checks), { code: "TRIAL_MISMATCH" });
    Object.assign(record, { input, version, key });
  }
  if (workflow === "task") {
    const child = m.t3.records.find(r => r.parent === record.id), original = child.input;
    for (const patch of [{ handoffRoot: record.id }, { implementer: "claude" }, { autoloop: true }, { merge: false }, { task: original.task.replace("核对字段顺序", "其他要求") },
      { fixes: original.fixes + 1 }, { fixes: undefined }, { task: original.task + "\n多做未确认的一件事" },
      { task: original.task.replace("目标：接口", "目标：重做接口") }, { task: original.task.replace("验收：接口能用", "验收：不用测") }]) {
      child.input = { ...original, ...patch };
      await assert.rejects(s.verify(checks), { code: "TRIAL_MISMATCH" });
    }
    child.input = original;
    const second = m.t3.records.find(r => r.parent === record.id && r !== child);
    const previous = second.input.task;
    second.input.task = previous.replace("## 已完成的步骤", "## 没有前置工作");
    await assert.rejects(s.verify(checks), { code: "TRIAL_MISMATCH" });
    second.input.task = previous;
  }
  const verified = await s.verify(checks);
  assert.equal(verified[workflow].selected, 0);
  assert.equal(verified[workflow].versions[1].verified.runId, trial.run.runId);
  const active = await s.select(await choice());
  assert.equal(active[workflow].selected, 1);
  assert.equal(active[workflow === "dev" ? "task" : "dev"].selected, 0);
  await assert.rejects(wb.dispatchNow({ ...request, standard: "builtin" }), { code: "STANDARD_CHANGED" });
  if (workflow === "dev") {
    await wb.dispatchNow({ ...request, id: "failed-idea", task: "这件做不成" });
    await m.idle();
    const idea = (await wb.getIdeas()).park.find(x => x.task.includes("这件做不成"));
    assert.ok(idea);
    assert.doesNotMatch(idea.task, /核对字段顺序/);
    const retry = await wb.dispatchNow({ ...request, id: "retry-idea", task: idea.task });
    assert.equal(retry.payload.task.split("核对字段顺序").length, 2);
    await m.idle();
  }
  const normal = { ...request, implementer: "claude", id: "day-version", task: "白天做" };
  const day = await wb.dispatchNow(normal);
  await handle();
  assert.equal((await wb.dispatchNow(normal)).deduplicated, true);
  assert.equal(day.payload.implementer, "codex");
  assert.match(day.payload.task, /核对字段顺序/);
  const report = (await wb.getWork(day.run.runId)).work;
  assert.equal(report.originalTask, normal.task);
  assert.match(report.report.wf, /第 1 版/);
  const { item } = await wb.enqueueTask({ ...request, id: "night-version", task: "晚上做" });
  await s.select(await choice("builtin"));
  await assert.rejects(wb.dispatchNow({ ...request, standard: "builtin", id: "other-task", task: "晚上做" }), { code: "TASK_ACTIVE" });
  await assert.rejects(wb.enqueueTask({ ...request, task: "另一个" }), { code: "STANDARD_CHANGED" });
  await wb.startAssigned({ until: UNTIL });
  await m.t3.run("paios-night-tick", {});
  const start = m.t3.started.shift();
  await m.t3.run(start.workflow, start.payload, start.version, start.key);
  const night = (await wb.getState()).works.find(w => w.queueId === item.id);
  assert.equal(night.outcome, "done");
  const work = (await wb.getWork(night.id)).work;
  assert.deepEqual([work.task, work.implementer, work.mode, work.report.wf], ["晚上做\n\n【本版验收要求】\n核对字段顺序", "codex", "host", report.report.wf]);
  const fresh = await wb.dispatchNow({ ...normal, id: "new-builtin", standard: "builtin", task: "回退后验证" });
  assert.deepEqual([fresh.payload.implementer, fresh.payload.task], ["claude", "回退后验证"]);
  await handle();
  assert.equal((await s.select(await choice()))[workflow].selected, 1);
});

test("试跑回执丢失：原编号重试只启动一次，答复、重拆与依赖追加预算仍能核准", async t => {
  const m = await machine();
  t.after(m.clean);
  m.hooks.finish = m.hooks.lostAck = true;
  m.hooks.plan = name => ({
    steps: [{ title: "先做接口", goal: "先对齐结构", acceptance: "字段一致", dependsOn: [] },
      { title: "再接页面", goal: "显示记录", acceptance: "列表可用", dependsOn: [1], needs: "接口字段" }],
    questions: name === "plan-0" ? [{ q: "数据来源", recommendation: "本地", blocksAll: true }] : [],
  });
  const s = m.wb.standards;
  const c = await s.save({ workflow: "task", revision: "initial", name: "依赖校验", note: "确认依赖", implementer: "claude" });
  const request = { workflow: "task", standard: c.task.versions[1].key, project: PAIOS, task: "给接口加列表", id: "lost-ack" };
  const body = { ...request, confirm: (await s.preview(request)).preview };
  await assert.rejects(s.trial(body), { code: "DISPATCH_NO_RUN" });
  m.hooks.lostAck = false;
  const retry = await s.trial(body);
  assert.equal(retry.deduplicated, true);
  assert.equal(m.t3.records.length, 1);
  await assert.rejects(s.trial({ ...body, task: "换内容" }), { code: "STANDARD_CHANGED" });
  for (const [choice, reason] of [["按推荐", "离线可用"], ["再拆一次", "确认依赖"], ["按这个拆", ""]]) {
    const q = await m.question();
    assert.ok(q.choices.some(o => o.value === choice));
    await m.wb.answerQuestion({ runId: q.runId, wait: q.wait, choice, reason, recommended: choice === "按推荐" ? q.rec : undefined });
  }
  await m.idle();
  const records = m.t3.records.filter(r => r.parent === retry.run.runId);
  assert.ok(records[0].input.fixes > records[1].input.fixes);
  assert.match(records[0].input.task, /常浩的答复.*离线可用[\s\S]*要求重拆：确认依赖/);
  const latest = await s.read();
  assert.equal(latest.task.versions[1].trials.length, 1);
  const checked = await s.verify({ ...request, id: retry.id, revision: latest.revision });
  assert.equal(checked.task.versions[1].verified.runId, retry.run.runId);
});

test("分步推进浏览器：试跑确认拆法后逐步交付，核准选用、刷新并回退", { skip: !CHROME && !process.env.CI }, async t => {
  const m = await machine();
  m.hooks.finish = true;
  const { server } = m;
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); m.clean(); });
  const url = `http://127.0.0.1:${server.address().port}/`;
  const p = await openPage(t, { width: 1280, height: 800 });
  const click = action => p.click(`#standards [data-do="${action}"]`);
  const open = async () => {
    await p.mouse("mouseMoved", { x: 50, y: 450 });
    await p.click("#navSettings");
    await p.click('[data-kind="task"]');
  };
  await p.go(url);
  await open();
  await click("new");
  for (const [key, value] of [["name", "分步核对"], ["acceptance", "逐步验证"], ["note", "明确字段"]]) {
    await p.click(`#standards [name="${key}"]`);
    await p.type(value);
  }
  await click("save");
  await click("test");
  await p.click('#standards [name="task"]');
  await p.type("做一个列表");
  await click("preview");
  await p.until("显示确认", () => p.has('[data-do="confirm"]'));
  assert.match(await p.text("#standards"), /逐步验证/);
  assert.match(await p.text("#standards"), /示意/);
  assert.equal(m.t3.records.length, 0);
  await click("confirm");
  await p.until("停在真实拆解确认", () => p.has('.cpa [data-cp="按这个拆"]'));
  assert.equal(m.t3.records.length, 1);
  await p.click('.cpa [data-cp="按这个拆"]');
  await p.until("两件子任务均完成", () => m.t3.records[0]?.status === "completed");
  await m.idle();
  assert.equal(m.t3.records.filter(r => r.parent).length, 2);
  await open();
  await p.click('[data-ver="1"]');
  await click("verify");
  await click("select");
  await p.until("选用个人版", async () => /正在用/.test(await p.text('[data-ver="1"]')));
  await p.go(url);
  await p.click("#ta"); await p.type("新任务"); await p.click("#send");
  await p.click('.wfr[data-wf="task"]');
  await p.until("模版回读第 1 版", async () => /第 1 版.*Claude/.test(await p.text("#wfMeta")));
  assert.match(await p.text("#wfViz"), /进度核对/);
  assert.doesNotMatch(await p.text("#wfViz"), /汇合审查/);
  await open();
  await p.click('[data-ver="0"]'); await click("select");
  await p.until("回退读回", async () => /正在用/.test(await p.text('[data-ver="0"]')));
  await click("close");
  await p.until("回到内置模版", async () => /paios-task/.test(await p.text("#wfMeta")));
  assert.equal(m.t3.records.length, 3);
  assert.deepEqual(p.errors, []);
});

// 让执行方确实停在原处，再经工作台交接。没有重跑、撤销或自动答复接口。
const relayJob = { id: "relay-test", project: PAIOS, task: "补导出记录", standard: "builtin" };
function pauseOnce() {
  const reached = Promise.withResolvers(), gate = Promise.withResolvers();
  return { reached: reached.promise, release: gate.resolve, pause: async () => { reached.resolve(); await gate.promise; } };
}
function relayOrder(row, host) {
  return { root: row.root, observed: row.observed, turn: row.turn, revision: row.revision, host, until: host ? UNTIL : "" };
}
test("日夜接力：拆解中交给托管，第一步开工后接回，第二步沿用原编号和进度", async () => {
  const m = await machine(), plan = pauseOnce(), build = pauseOnce();
  try {
    m.hooks.finish = true;
    m.hooks.plan = plan.pause;
    m.hooks.working = build.pause;
    const { run } = await m.wb.dispatchNow({ ...relayJob, workflow: "task" });
    await plan.reached;
    const api = m.wb.handoff;
    const [start] = api.list();
    assert.equal(start.root, run.runId);
    const order = relayOrder(start, true);
    await assert.rejects(api.change({ ...order, observed: order.observed - 301_000 }), { code: "HANDOFF_STALE" });
    const [first, retry] = await Promise.all([api.change(order), api.change(order)]);
    assert.equal(first.revision, retry.revision);
    assert.equal(first.pending, true);
    assert.equal(first.host, false);
    assert.equal(m.t3.records.filter(r => r.workflow === "paios-handoff").length, 1);
    plan.release();
    await build.reached;
    const [after] = api.list();
    assert.equal(after.host, true);
    assert.equal(after.pending, false);
    await assert.rejects(api.change({ ...order, host: false, until: "" }), { code: "HANDOFF_STALE" });
    const child = m.t3.records.find(r => r.workflow === "paios-dev");
    await assert.rejects(api.change({ ...relayOrder(after, false), root: child.id }), { code: "HANDOFF_STALE" });
    await api.change(relayOrder(after, false));
    build.release();
    await m.idle();
    assert.deepEqual(api.list(), []);
    await assert.rejects(api.change(order), { code: "HANDOFF_STALE" });
    const kids = m.t3.records.filter(r => r.workflow === "paios-dev");
    assert.deepEqual(kids.map(k => [k.input.id, k.input.autoloop, k.input.handoffRoot]), [["relay-test-s1", true, run.runId], ["relay-test-s2", false, run.runId]]);
    assert.equal(m.prs.size, 2);
    assert.equal(m.store.has("paios/autoloop"), false);
    const w = (await m.wb.getWork(run.runId)).work;
    assert.equal(w.report?.ok, true, JSON.stringify(w.issues));
  } finally { plan.release(); build.release(); m.clean(); }
});

test("日夜接力：一次做完，已发给本人的问题不代答，丢回执可核对，下一轮才换模式", async () => {
  const m = await machine(), briefs = [];
  try {
    m.hooks.working = (_, brief) => { briefs.push(brief); if (briefs.length === 1) return "导出放哪"; };
    const { run } = await m.wb.dispatchNow({ ...relayJob, workflow: "dev" });
    const q = await m.question();
    const [row] = m.wb.handoff.list();
    const request = relayOrder(row, true);
    await assert.rejects(m.wb.handoff.change({ ...request, until: "2026-12-07T23:00:00+08:00" }), { code: "HANDOFF_UNTIL" });
    m.hooks.lostAck = true;
    await m.wb.handoff.change(request);
    assert.equal((await m.question()).wait, q.wait);
    assert.equal(briefs.length, 1);
    await m.wb.answerQuestion({ runId: q.runId, wait: q.wait, choice: "按推荐", recommended: q.rec });
    await m.idle();
    assert.equal(briefs.length, 2);
    assert.match(briefs[0], /把问题写进 question/);
    assert.doesNotMatch(briefs[1], /把问题写进 question/);
    assert.match(briefs[1], /常浩的答复.*右上角/);
    const dev = m.t3.records.filter(r => r.workflow === "paios-dev");
    assert.equal(dev.length, 1);
    assert.equal(dev[0].id, run.runId);
    assert.deepEqual(dev[0].steps.filter(s => s.name.startsWith("relay-impl")).map(s => s.result.host), [false, true]);
    assert.equal((await m.wb.getWork(run.runId)).work.report?.ok, true);
  } finally { m.clean(); }
});

test("日夜接力：夜班接回恢复拆解确认，不能延长班次，交还也不能跳过已经提出的问题", async () => {
  const m = await machine(), plan = pauseOnce();
  try {
    m.hooks.plan = plan.pause;
    m.hooks.finish = true;
    await m.wb.enqueueTask({ ...relayJob, workflow: "task" });
    await m.wb.startAssigned({ until: UNTIL });
    const sw = structuredClone(m.store.get("paios/autoloop"));
    await m.t3.run("paios-night-tick", {});
    const s = m.t3.started.shift();
    const night = m.t3.run(s.workflow, s.payload, s.version, s.key);
    await plan.reached;
    const [start] = m.wb.handoff.list();
    assert.ok(start, "夜班取活、认领和派出后仍保留接力标记");
    assert.equal(start.host, true);
    assert.equal(start.limit, UNTIL);
    await m.wb.handoff.change(relayOrder(start, false));
    plan.release();
    const q = await m.question();
    assert.equal(q.wait, "ask-plan-ok-0");
    const [day] = m.wb.handoff.list();
    assert.equal(day.host, false);
    await assert.rejects(m.wb.handoff.change({ ...relayOrder(day, true), until: "2026-12-09T07:01:00+08:00" }), { code: "HANDOFF_UNTIL" });
    await m.wb.handoff.change(relayOrder(day, true));
    assert.equal((await m.question()).wait, q.wait);
    await m.wb.answerQuestion({ runId: q.runId, wait: q.wait, choice: q.rec });
    assert.equal((await night).outcome, "completed");
    await m.idle();
    assert.equal(m.report().items.length, 1);
    assert.deepEqual((await m.verify()).reportComparison.checks.filter(c => c.status !== "一致"), []);
    assert.deepEqual(m.store.get("paios/autoloop"), sw);
    assert.equal((await m.wb.getWork(start.root)).work.report?.ok, true);
    assert.equal(m.t3.records.filter(r => r.workflow === "paios-dev").length, 2);
  } finally { plan.release(); m.clean(); }
});

// 不经夜班，本人直接托管一件（#186）：两条工作流都从头按托管走，到点回在场接着做，也能中途接回、再交出去。
test("直接托管：分步推进从拆解起不停下问，报告核对得上，不碰夜班开关", async () => {
  const m = await machine();
  try {
    m.hooks.finish = true;
    const { run } = await m.wb.booked.host({ ...relayJob, workflow: "task" });
    await m.idle();
    const root = m.t3.records.find(r => r.id === run.runId);
    assert.equal(root.input.autoloop, true);
    assert.equal(root.steps.find(s => s.name === "relay-open").result.limit, "");
    assert.deepEqual(m.t3.records.filter(r => r.workflow === "paios-dev").map(k => k.input.autoloop), [true, true]);
    assert.equal(m.store.has("paios/autoloop"), false);
    const { work } = await m.wb.getWork(run.runId);
    assert.equal(work.report?.ok, true, JSON.stringify(work.issues));
    assert.equal(work.modeLabel, "托管");
  } finally { m.clean(); }
});

test("直接托管：中途能接回，也能再交出去", async () => {
  const m = await machine(), plan = pauseOnce();
  try {
    m.hooks.plan = plan.pause;
    m.hooks.finish = true;
    const { run } = await m.wb.booked.host({ ...relayJob, workflow: "task" });
    await plan.reached;
    const [start] = m.wb.handoff.list();
    assert.deepEqual([start.root, start.host, start.limit], [run.runId, true, ""]);
    await m.wb.handoff.change(relayOrder(start, false));
    plan.release();
    const q = await m.question();
    assert.equal(q.wait, "ask-plan-ok-0");
    const [day] = m.wb.handoff.list();
    assert.equal(day.host, false);
    await m.wb.handoff.change(relayOrder(day, true));
    await m.wb.answerQuestion({ runId: q.runId, wait: q.wait, choice: q.rec });
    await m.idle();
    assert.deepEqual(m.t3.records.filter(r => r.workflow === "paios-dev").map(k => k.input.autoloop), [true, true]);
    assert.equal((await m.wb.getWork(run.runId)).work.report?.ok, true);
  } finally { plan.release(); m.clean(); }
});

test("直接托管：到了最晚时间没有接回，任务接着做，下一步回在场问你", async () => {
  const m = await machine(), plan = pauseOnce();
  try {
    m.hooks.plan = plan.pause;
    m.hooks.finish = true;
    const { run } = await m.wb.booked.host({ ...relayJob, workflow: "task" });
    await plan.reached;
    assert.equal(m.wb.handoff.list()[0].host, true);
    m.advance(24 * 3600_000);
    plan.release();
    const q = await m.question();
    assert.equal(q.wait, "ask-plan-ok-0");
    assert.equal(m.wb.handoff.list()[0].host, false);
    await m.wb.answerQuestion({ runId: q.runId, wait: q.wait, choice: q.rec });
    await m.idle();
    assert.equal((await m.wb.getWork(run.runId)).work.report?.ok, true);
  } finally { plan.release(); m.clean(); }
});

test("直接托管：派出时没写期限、期限超过一天的，工作流不认，停下", async () => {
  for (const handoffUntil of [undefined, "", "2036-12-09T07:00:00+08:00"]) for (const [wf, version, kind] of [["paios-dev", 8, "dev"], ["paios-task", 3, "task"]]) {
    const m = await machine();
    try {
      const input = { id: "bad-until", project: PAIOS, task: "补导出记录", implementer: "claude", autoloop: true, handoff: true, ...(kind === "dev" && { merge: true }), ...(handoffUntil !== undefined && { handoffUntil }) };
      const got = await m.t3.run(wf, input, version, `${kind}/bad-until/`);
      assert.equal(got.outcome, "stopped", `${wf} ${handoffUntil}`);
      assert.match(String(got.reason), /日夜接力记录不全/);
      assert.equal(m.prs.size, 0);
    } finally { m.clean(); }
  }
});

test("日夜接力：到期回在场，旧入口和过期命令不能改回托管", async () => {
  const m = await machine(), plan = pauseOnce();
  try {
    m.hooks.plan = plan.pause;
    m.hooks.finish = true;
    await m.wb.dispatchNow({ ...relayJob, workflow: "task" });
    await plan.reached;
    const [start] = m.wb.handoff.list();
    await m.wb.handoff.change({ ...relayOrder(start, true), until: new Date(start.observed + 3600_000).toISOString() });
    const cmd = m.t3.records.find(r => r.workflow === "paios-handoff");
    const key = "paios/handoff/" + start.root;
    const original = m.store.get(key);
    const reverse = { ...cmd.input, revision: original.revision, request: "a".repeat(64), target: false, until: "" };
    for (const bad of [{ expires: 0 }, { turn: 0 }, { taskId: "other" }, { revision: 0 }]) {
      assert.equal((await m.t3.run("paios-handoff", { ...reverse, ...bad })).value, false);
      assert.deepEqual(m.store.get(key), original);
    }
    m.advance(3600_000);
    plan.release();
    const q = await m.question();
    assert.equal(q.wait, "ask-plan-ok-0");
    assert.equal(m.wb.handoff.list()[0].host, false);
    await m.wb.answerQuestion({ runId: q.runId, wait: q.wait, choice: q.rec });
    await m.idle();
    assert.equal((await m.wb.getWork(start.root)).work.report?.ok, true);
    assert.equal(m.t3.records.filter(r => r.workflow === "paios-handoff").flatMap(r => r.steps).some(s => s.kind === "agent"), false);
    const legacy = await m.wb.dispatchNow({ ...relayJob, id: "legacy-dev", standard: undefined, handoff: true });
    assert.equal(legacy.payload.handoff, undefined);
    await m.idle();
  } finally { plan.release(); m.clean(); }
});

for (const [width, height] of [[1440, 900], [1280, 800]]) {
  test(`日夜接力浏览器 ${width}：交出接回、刷新、保留两处草稿、不重复派发`, { skip: !CHROME && !process.env.CI }, async t => {
    const m = await machine(), plan = pauseOnce(), build = pauseOnce();
    const { server } = m;
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    t.after(async () => {
      plan.release(); build.release();
      server.closeAllConnections();
      await new Promise(r => server.close(r));
      m.clean();
    });
    const url = `http://127.0.0.1:${server.address().port}/`;
    const p = await openPage(t, { width, height });
    const click = action => p.click(`#standards [data-do="${action}"]`);
    const see = text => p.until(text, async () => (await p.text("#standards")).includes(text));
    async function open() {
      await p.mouse("mouseMoved", { x: 50, y: 450 });
      await p.click("#navSettings");
    }
    m.hooks.finish = true;
    m.hooks.plan = plan.pause;
    m.hooks.working = build.pause;
    await p.go(url);
    await open();
    await click("handoff");
    await see("暂无可接力");
    await click("close");
    await m.wb.dispatchNow({ ...relayJob, workflow: "task" });
    await plan.reached;
    await open();
    await click("new");
    await p.click('#standards [name="name"]');
    await p.type("新版本草稿");
    await click("thinking");
    await p.click('#standards [name="question"]');
    await p.type("评审草稿");
    await click("handoff");
    await see("交给托管");
    const owner = pauseOnce();
    m.hooks.owner = async () => { await owner.pause(); return { code: 0, out: "approved\n" }; };
    try {
      await click("switch");
      await see("等待本人验证");
      await click("refresh");
      await see("等待本人验证");
      assert.equal(await p.has('#standards [data-do="switch"]'), false);
      assert.equal(m.hooks.prompts.length, 1);
    } finally { owner.release(); }
    await p.until("本人验证通过", () => m.wb.handoff.list()[0]?.pending);
    await click("refresh");
    await see("待交接");
    await click("thinking");
    assert.equal(await p.value('#standards [name="question"]'), "评审草稿");
    await p.click('[data-kind="dev"]');
    assert.equal(await p.value('#standards [name="name"]'), "新版本草稿");
    plan.release();
    await build.reached;
    await click("handoff");
    await see("上次生效 · 托管");
    await click("switch");
    await see("待交接");
    await click("close");
    await p.go(url);
    await open();
    await click("handoff");
    await see("待交接");
    build.release();
    await m.idle();
    await click("refresh");
    await see("暂无可接力");
    assert.deepEqual(m.t3.records.filter(r => r.workflow === "paios-dev").map(k => k.input.autoloop), [true, false]);
    assert.equal(m.prs.size, 2);
    assert.deepEqual(p.errors, []);
  });
}

test("日夜接力：不可信的待交接状态既不能从页面放行，也不能改变下一次派发", async () => {
  const m = await machine(), plan = pauseOnce();
  try {
    m.hooks.plan = plan.pause;
    const { run } = await m.wb.dispatchNow({ ...relayJob, workflow: "task" });
    await plan.reached;
    const api = m.wb.handoff, [row] = api.list();
    await api.change(relayOrder(row, true));
    const key = "paios/handoff/" + run.runId, saved = m.store.get(key);
    for (const patch of [{ taskId: "different" }, { turn: 2 }, { request: "" }, { until: "not a date" }, { target: false, until: "" }]) {
      m.store.set(key, { ...saved, ...patch });
      assert.deepEqual(api.list(), []);
      await assert.rejects(api.change(relayOrder(row, false)), { code: "HANDOFF_STALE" });
    }
    plan.release();
    await m.idle();
    assert.equal(m.t3.records[0].status, "stopped");
    assert.match(m.t3.records[0].detail, /接力记录/);
    assert.equal(m.prs.size, 0);
  } finally { plan.release(); m.clean(); }
});

test("日夜接力：第一步期间取消待交接要求，用最新版本继续，不重派、也不将请求算作本人回答", async () => {
  const m = await machine(), build = pauseOnce();
  try {
    m.hooks.working = build.pause;
    m.hooks.finish = true;
    const { run } = await m.wb.dispatchNow({ ...relayJob, workflow: "task" });
    const q = await m.question();
    await m.wb.answerQuestion({ runId: q.runId, wait: q.wait, choice: q.rec });
    await build.reached;
    const api = m.wb.handoff, [row] = api.list();
    const old = relayOrder(row, true);
    const received = await api.change(old);
    const cancelled = await api.change(relayOrder(received, false));
    assert.equal(cancelled.revision, 2);
    await assert.rejects(api.change(old), { code: "HANDOFF_STALE" });
    build.release();
    await m.idle();
    const w = (await m.wb.getWork(run.runId)).work;
    assert.equal(w.report.ok, true);
    assert.equal(w.report.quota.you, "确认 1 次");
    assert.equal(w.events.some(e => e.handoff), false);
    assert.deepEqual(m.t3.records.filter(r => r.workflow === "paios-dev").map(r => r.input.autoloop), [false, false]);
  } finally { build.release(); m.clean(); }
});

test("日夜接力：拆解确认时申请托管，停班拦截后不取值、不派子任务、也不报交接生效", async () => {
  const m = await machine();
  try {
    const { run } = await m.wb.dispatchNow({ ...relayJob, workflow: "task" });
    const q = await m.question();
    const [row] = m.wb.handoff.list();
    await m.wb.handoff.change(relayOrder(row, true));
    m.store.set(`paios/night/${DATE}/halt`, "已停班");
    await m.wb.answerQuestion({ runId: q.runId, wait: q.wait, choice: q.rec });
    await m.idle();
    const { steps } = m.t3.records[0];
    assert.equal(steps.find(s => s.name === "tgate-0").result.go, false);
    assert.equal(steps.some(s => s.name === "relay-step-1" || s.name === "step-1/start"), false);
    assert.equal(m.t3.records.some(r => r.workflow === "paios-dev"), false);
    assert.equal((await m.wb.getWork(run.runId)).work.events.some(e => e.handoff), false);
  } finally { m.clean(); }
});

function commandFor(row, target = true) {
  const { root, turn, revision, observed, id: taskId } = row;
  const until = target ? UNTIL : "";
  const request = createHash("sha256").update(JSON.stringify([root, turn, revision, target, until])).digest("hex");
  const expires = observed + 300_000;
  const input = { root, turn, revision, taskId, request, target, until, expires };
  return { input, key: `handoff/${root}/${request}/${expires}` };
}

test("日夜接力：本机 HTTP 请求不能代替本人验证，取消后刷新可重试", async () => {
  const m = await machine(), plan = pauseOnce();
  try {
    m.hooks.plan = plan.pause;
    m.hooks.owner = () => ({ code: 1, out: "approved" });
    await m.wb.dispatchNow({ ...relayJob, workflow: "task" });
    await plan.reached;
    await new Promise(r => m.server.listen(0, "127.0.0.1", r));
    const origin = `http://127.0.0.1:${m.server.address().port}`;
    const [row] = m.wb.handoff.list();
    const res = await fetch(origin + "/api/handoff", {
      method: "POST", headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ ...relayOrder(row, true), approved: true }),
    });
    assert.equal(res.status, 409);
    assert.equal((await res.json()).error.code, "HANDOFF_OWNER");
    assert.equal(m.wb.handoff.list()[0].revision, 0);
    assert.match(m.hooks.prompts[0], /托管.*07:00/);
    assert.match(m.hooks.prompts[0], /personal-ai-os/);
    assert.match(m.hooks.prompts[0], /relay-test/);
    m.hooks.owner = undefined;
    const retry = await m.wb.handoff.change(relayOrder(m.wb.handoff.list()[0], true));
    assert.equal(retry.pending, true);
    assert.equal(new Set(m.t3.records.filter(r => r.workflow === "paios-handoff").map(r => r.key)).size, 2);
    plan.release();
    await m.idle();
  } finally { m.server.closeAllConnections(); m.server.close(); plan.release(); m.clean(); }
});

test("日夜接力：直接启动命令也要本人验证，名册只读、过期、取消和不明确的回执都不写入", async () => {
  const m = await machine(), plan = pauseOnce();
  try {
    m.hooks.plan = plan.pause;
    await m.wb.dispatchNow({ ...relayJob, workflow: "task" });
    await plan.reached;
    const call = async () => {
      const { input, key } = commandFor(m.wb.handoff.list()[0]);
      const ret = await m.t3.run("paios-handoff", { ...input, approved: true }, 1, key);
      assert.equal(ret.value, false);
      assert.equal(m.wb.handoff.list()[0].revision, 0);
    };
    m.hooks.writable = false;
    await call();
    assert.equal(m.hooks.prompts, undefined);
    m.hooks.writable = true;
    for (const owner of [
      () => ({ code: 1, out: "" }),
      () => ({ code: 0, out: "not-approved" }),
      () => { m.advance(300_000); return { code: 0, out: "approved\n" }; },
      () => { m.hooks.writable = false; return { code: 0, out: "approved\n" }; },
    ]) {
      m.hooks.owner = owner;
      await call();
    }
    assert.equal(m.hooks.prompts.length, 4);
    plan.release();
    const q = await m.question();
    assert.equal(q.wait, "ask-plan-ok-0");
    await m.wb.answerQuestion({ runId: q.runId, wait: q.wait, choice: q.rec });
    await m.idle();
  } finally { plan.release(); m.clean(); }
});

test("日夜接力：只有正确摘要和待交接字段，没有本人验证步骤，原运行不能切入托管", async () => {
  const m = await machine(), plan = pauseOnce();
  try {
    m.hooks.plan = plan.pause;
    await m.wb.dispatchNow({ ...relayJob, workflow: "task" });
    await plan.reached;
    const [row] = m.wb.handoff.list(), { input } = commandFor(row);
    const key = "paios/handoff/" + row.root;
    m.store.set(key, { ...m.store.get(key), revision: 1, target: true, request: input.request, until: input.until });
    assert.deepEqual(m.wb.handoff.list(), [], "没有批准回执，工作台不能显示已记录");
    plan.release();
    await m.idle();
    assert.equal(m.t3.records[0].status, "stopped");
    assert.equal(m.prs.size, 0);
    assert.deepEqual(m.wb.handoff.list(), []);
  } finally { plan.release(); m.clean(); }
});

test("日夜接力：普通自定义编号 try-demo 仍能开工，只有完整的试跑编号需要隔离", async () => {
  const m = await machine();
  try {
    const { run } = await m.wb.dispatchNow({ ...relayJob, id: "try-demo", workflow: "dev" });
    await m.idle();
    assert.equal((await m.wb.getWork(run.runId)).work.report?.ok, true);
    assert.equal(m.hooks.prompts, undefined);
  } finally { m.clean(); }
});

test("日夜接力：本人验证期间刷新重试不重复弹窗，保留原模式和秒数，进度已变不能迟到写入", async () => {
  const m = await machine(), plan = pauseOnce(), owner = pauseOnce();
  try {
    m.hooks.plan = plan.pause;
    m.hooks.owner = async () => { await owner.pause(); return { code: 0, out: "approved\n" }; };
    await m.wb.dispatchNow({ ...relayJob, workflow: "task" });
    await plan.reached;
    const api = m.wb.handoff;
    const order = () => ({ ...relayOrder(api.list()[0], true), until: "2026-12-09T06:50:32+08:00" });
    const first = await api.change(order());
    assert.equal(first.verifying, true);
    assert.equal(first.host, false);
    assert.equal(first.pending, false);
    const next = await api.change(order());
    assert.equal(next.verifying, true);
    assert.equal(m.hooks.prompts.length, 1);
    assert.match(m.hooks.prompts[0], /06:50:32/);
    plan.release();
    const q = await m.question();
    owner.release();
    await m.wb.answerQuestion({ runId: q.runId, wait: q.wait, choice: q.rec });
    await m.idle();
    assert.equal(m.t3.records.find(r => r.workflow === "paios-handoff").result, false);
    assert.equal(m.t3.records.find(r => r.workflow === "paios-dev").input.autoloop, false);
  } finally { owner.release(); plan.release(); m.clean(); }
});
