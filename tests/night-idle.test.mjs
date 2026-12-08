// 防空转：12-08 夜里「整晚空转、0 合并」的重放和每个根因的回归测试（docs/LESSONS.md L-07）。
// 12-08 的序列：第 1 步（改前截图 + 审核文档）被审查判成 hardList 直接停 → 进度员把同一步换名重建 3 次 → 真正改页面的步骤全跳过 → 早报写「提前做完」。
// 证据：~/Library/Application Support/personal-ai-os/reports/2026-12-07.json、evidence/2026-12-08-night-acceptance.md、PR #39～#42。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as L from "../scripts/paios-lib.mjs";

const SRC = readFileSync(new URL("../workflows/paios.ts", import.meta.url), "utf8");
const cut = (from, to) => {
  const a = SRC.indexOf(from);
  const b = SRC.indexOf(to, a + from.length);
  assert.ok(a >= 0 && b > a, `workflows/paios.ts 里找不到 ${from.slice(0, 30)}`);
  return SRC.slice(a, b);
};
const briefOf = (name) => cut(`const ${name} = `, "`;");
const DEV = () => cut('const dev = workflow(\n  "paios-dev",', "// ───────────────────────── paios-night ─────────────────────────");
const TASK = () => cut('"paios-task",', "// ───────────────────────── paios-precheck-assigned");

const S = (title, deps = [], extra = {}) => ({ title, goal: "", acceptance: `${title}做完`, dependsOn: deps, ...extra });
const mk = (raw) => L.validateSteps(raw).steps.map((s) => ({ ...s, status: "pending", prUrl: "", merged: "", reason: "" }));
const pr = (n) => `https://github.com/Natsukashii1997/personal-ai-os/pull/${n}`;

// 12-08 那一晚的原始输入
const AUDIT = "三页改前整页截图与深度视觉审核";
const PLAN_1208 = [
  S(AUDIT),
  S("统一三页视觉基底与共用壳层精修", [1]),
  S("工程页 ①②③ 精修", [1]),
  S("工程页 ④ 报告重构", [1]),
  S("数据页深度排版重构", [1]),
  S("设置页深度排版重构与收口", [1]),
];
const REDO_TITLES = [`${AUDIT}（严守已定规格版）`, `${AUDIT}（零改已定几何版）`, `${AUDIT}（严格零改已定几何与内边距版）`];
const HARD_REASON = (n) => `等常浩：审查方（codex）判定碰到了硬清单或要常浩定的事（PR ${pr(n)} ）：P1：docs/design/review-1208/审核.md:92 将已定 28px 圆角改为 24px 列入可执行改法；触及已定内容：页面代码未改`;
// 12-08 审查方的结论：页面代码没改，只是审核文档里写了「建议把 28px 圆角改 24px」，却判了 hardList
const REVIEW_DOC_SUGGESTION = { verdict: "fix", hardList: true, issues: ["P1：审核.md:92 把已定 28px 圆角改 24px 列入可执行改法"], summary: "触及已定内容：页面代码未改" };
const PASS = { verdict: "pass", hardList: false, issues: [], summary: "通过" };

// 和 workflows/paios.ts 里 paios-dev 审查循环同一套判定（reviewNext）：按给定的各轮审查结论走到结束
function simDev(n, reviews, maxFixes = L.MAX_FIXES) {
  let fixes = 0;
  const trail = [];
  for (const rv of reviews) {
    const nx = L.reviewNext(rv, fixes, maxFixes);
    trail.push(nx.action);
    if (nx.action === "pass") return { res: { outcome: "completed", value: { prUrl: pr(n), merged: "已合并" } }, trail, fixes };
    if (nx.action === "stop") {
      const reason = nx.owner ? HARD_REASON(n) : `放一边：返修 ${fixes} 次仍未通过审查，PR 保留 ${pr(n)}。最后一轮意见：${nx.issues.join("；")}`;
      return { res: { outcome: "stopped", reason }, trail, fixes };
    }
    fixes++;
  }
  throw new Error("审查结论不够用");
}
// 和 paios-task 的循环同一套纯函数、同一个顺序：nextStep → 做一步（stepResult）→ 文档类没合并就降级（softenDocOnly）→ nextStep → needProgress → applyProgress
function simTask(plan, dev, prog) {
  let steps = mk(plan);
  let adjusts = 0;
  const ran = [];
  const notes = [];
  for (let k = 0; k < 24; k++) {
    const nx = L.nextStep(steps);
    steps = nx.steps;
    if (!nx.next) break;
    const s = nx.next;
    const d = dev(s, steps, L.fixBudget(steps, s.n));
    ran.push(s.n);
    steps = L.stepResult(steps, s.n, d.res);
    const sf = L.softenDocOnly(steps, s.n, d.files || []);
    steps = sf.steps;
    if (sf.soft) notes.push(`第 ${s.n} 步降级为准备类`);
    steps = L.nextStep(steps).steps;
    if (L.needProgress(steps, adjusts)) {
      const ap = L.applyProgress(steps, prog(s, steps), adjusts, s.n);
      steps = ap.steps;
      adjusts = ap.adjusts;
      notes.push(...ap.notes);
    }
  }
  return { steps, ran, notes, adjusts, live: steps.filter((x) => x.status !== "replaced") };
}

test("测试用的循环和工作流里的循环是同一套纯函数、同一个顺序", () => {
  const body = TASK();
  const order = ["nextStep(steps)", "fixBudget(steps, s.n)", "stepResult(steps, s.n, res)", "softenDocOnly(steps, s.n,", "nextStep(steps).steps", "needProgress(steps, adjusts)", "applyProgress(steps,"];
  let at = body.indexOf("for (let k = 0;");
  assert.ok(at > 0, "找不到逐步循环");
  for (const call of order) {
    const i = body.indexOf(call, at);
    assert.ok(i > at, `循环里没有按顺序出现 ${call}`);
    at = i;
  }
  const dev = DEV();
  assert.match(dev, /const nx = reviewNext\(rv\.value, fixes, maxFixes\)/);
});

// ───── 12-08 重放 ─────

test("12-08 重放 ①：审查把文档里的建议判成 hardList——先让实现方在原 PR 上撤掉那部分，不再直接停", () => {
  // 第一轮判 hardList：返修（撤掉），不是停
  const first = L.reviewNext(REVIEW_DOC_SUGGESTION, 0, L.MAX_FIXES);
  assert.equal(first.action, "fix");
  assert.equal(first.hard, true);
  assert.ok(first.issues.some((x) => x.includes("28px")), "撤回的返修单要带上审查方指出的那一处");
  // 撤掉后通过 → 这一步合并
  const ok = simDev(39, [REVIEW_DOC_SUGGESTION, PASS]);
  assert.deepEqual(ok.trail, ["fix", "pass"]);
  assert.equal(ok.res.outcome, "completed");
  // 返修次数用完审查方仍判 hardList，才等常浩
  const stuck = simDev(39, [REVIEW_DOC_SUGGESTION, REVIEW_DOC_SUGGESTION, REVIEW_DOC_SUGGESTION]);
  assert.deepEqual(stuck.trail, ["fix", "fix", "stop"]);
  assert.match(stuck.res.reason, /^等常浩/);
  // 工作流里不再有「hardList 为 true 就直接停」
  assert.doesNotMatch(DEV(), /if \(rv\.value\.hardList\) return yield\* stop/);
});

test("12-08 重放 ②：进度员把没做成的第 1 步换个名字重建——三次都被拒，原计划不动", () => {
  let steps = mk(PLAN_1208);
  steps = L.nextStep(steps).steps;
  steps[0] = { ...steps[0], status: "waiting", prUrl: pr(39), reason: HARD_REASON(39) };
  for (const [i, title] of REDO_TITLES.entries()) {
    const ad = L.applyAdjust(steps, [S(title), S("统一三页视觉基底与共用壳层精修", [7])], i);
    assert.equal(ad.ok, false, `「${title}」是在重做第 1 步，必须拒掉`);
    assert.match(ad.why, /第 1 步/);
    assert.match(ad.why, /原 PR/);
    assert.equal(ad.steps, steps, "被拒时原计划原样返回");
  }
  // 不是重做的调整照常放行
  assert.equal(L.applyAdjust(steps, [S("数据页图表质感升级")], 0).ok, true);
});

test("12-08 重放 ③：第 1 步只产出文档和截图，没合并也不挡后面改页面的步骤", () => {
  // 拆解员标了准备类：没做成，后面照做
  let steps = mk([S(AUDIT, [], { kind: "prep" }), ...PLAN_1208.slice(1)]);
  steps[0] = { ...steps[0], status: "waiting", prUrl: pr(39), reason: HARD_REASON(39) };
  let nx = L.nextStep(steps);
  assert.equal(nx.next.n, 2);
  assert.deepEqual(nx.steps.map((s) => s.status), ["waiting", "pending", "pending", "pending", "pending", "pending"]);
  // 拆解员没标，但它的 PR 只有文档和截图：按证据降级
  steps = mk(PLAN_1208);
  steps[0] = { ...steps[0], status: "waiting", prUrl: pr(39), reason: HARD_REASON(39) };
  assert.equal(L.nextStep(steps).next, null, "没降级前：真依赖没做成，后面都做不了");
  const sf = L.softenDocOnly(steps, 1, ["docs/design/review-1208/审核.md", "docs/design/review-1208/before/workbench-new-s1-1440.png"]);
  assert.equal(sf.soft, true);
  nx = L.nextStep(sf.steps);
  assert.equal(nx.next.n, 2);
  // 给后面步骤的任务说明里写明：第 1 步没合并、材料在哪、怎么用
  const text = L.composeStepTask("深度优化三个页面", nx.steps, nx.next, "");
  assert.match(text, /第 1 步「三页改前整页截图与深度视觉审核」没合并/);
  assert.ok(text.includes(pr(39)));
  assert.match(text, /自己补/);
});

// 12-07 那一晚报告里的条目（标题、状态、PR 照 reports/2026-12-07.json，原因截短）
const ITEM_1208 = {
  id: "q-20261208-000934-8b2a5c", title: "把工作台的三个页面做一次深度审核优化", kind: "task", status: "waiting-owner", prUrl: pr(39), reason: "",
  steps: [
    { n: 1, title: AUDIT, status: "waiting", prUrl: pr(39), reason: HARD_REASON(39) },
    { n: 7, title: REDO_TITLES[0], status: "waiting", prUrl: pr(40), reason: HARD_REASON(40) },
    { n: 13, title: REDO_TITLES[1], status: "waiting", prUrl: pr(41), reason: HARD_REASON(41) },
    { n: 19, title: REDO_TITLES[2], status: "parked", prUrl: pr(42), reason: "放一边：返修 2 次仍未通过审查" },
    { n: 20, title: "统一三页视觉基底与共用壳层精修", status: "skipped", prUrl: "", reason: "依赖的第 19 步没做成" },
    { n: 21, title: "工程页深度优化", status: "skipped", prUrl: "", reason: "依赖的第 19 步没做成" },
    { n: 22, title: "数据页深度排版重构与图表质感升级", status: "skipped", prUrl: "", reason: "依赖的第 19 步没做成" },
    { n: 23, title: "设置页深度排版重构、信息层次升级与三页审核收口", status: "skipped", prUrl: "", reason: "依赖的第 19 步没做成" },
  ],
  decisions: [], blockers: [],
};

test("12-08 重放 ④：0 步做完、02:44 收工的早报——第一行就说没有产出，不写「提前做完」，按步骤计数", () => {
  const text = L.assignedReport({ date: "2026-12-07", startedAt: "2026-12-08 00:19", endedAt: "2026-12-08 02:44", haltReason: "", ends: ["队列做完了"], early: true, leftMinutes: 256, items: [ITEM_1208] });
  const lines = text.split("\n");
  assert.match(lines[0], /^⚠ 这一晚没有产出/);
  assert.match(lines[0], /4 小时 16 分/);
  assert.match(lines[0], /不是做完了/);
  assert.doesNotMatch(text, /提前做完/);
  assert.match(text, /按步骤算：共 8 步，合并 0，等你 3，放一边 1，跳过 4/);
  assert.deepEqual(L.stepCounts([ITEM_1208]), { total: 8, done: 0, waiting: 3, parked: 1, skipped: 4, pending: 0 });
});

test("12-08 重放 ⑤：同样的拆解、同样的审查和进度员，从头走一遍——不再空转", () => {
  // 最坏情况：拆解员没标准备类；审查方每一轮都把文档里的建议判成 hardList；进度员每次都想把第 1 步换名重建
  let budget1 = 0;
  const dev = (s, _steps, budget) => {
    if (s.title.startsWith(AUDIT)) {
      budget1 = budget;
      const d = simDev(39, Array.from({ length: budget + 1 }, () => REVIEW_DOC_SUGGESTION), budget);
      return { res: d.res, files: ["docs/design/review-1208/审核.md", "docs/design/review-1208/before/a.png"] };
    }
    return { res: simDev(50 + s.n, [PASS]).res, files: [] };
  };
  let redo = 0;
  const prog = (_s, steps) => {
    const failed = steps.some((x) => x.status === "waiting" && x.title.startsWith(AUDIT));
    if (!failed || redo >= REDO_TITLES.length) return { finished: false, adjust: false, steps: [], decisions: [], summary: "" };
    const first = steps.length + 1;
    return { finished: false, adjust: true, decisions: [], summary: "", steps: [S(REDO_TITLES[redo++]), S("统一三页视觉基底与共用壳层精修", [first])] };
  };
  const worst = simTask(PLAN_1208, dev, prog);
  assert.equal(budget1, L.MAX_FIXES_BLOCKER, "卡着别人的步骤多给几轮返修");
  assert.deepEqual(worst.ran, [1, 2, 3, 4, 5, 6], "审核那一步只做一遍，后面五步都做了");
  assert.deepEqual(worst.live.map((x) => x.status), ["waiting", "done", "done", "done", "done", "done"]);
  assert.equal(worst.adjusts, 0, "重做同一步的调整一次都没生效");
  assert.ok(worst.notes.some((n) => /被拒/.test(n) && /第 1 步/.test(n)));
  assert.equal(L.taskOutcome(worst.steps), "waiting-owner");
  // 早报：做完 5 步、1 步等常浩；提前收工但不写「提前做完」
  const item = { ...ITEM_1208, steps: worst.live };
  const text = L.assignedReport({ date: "2026-12-07", startedAt: "a", endedAt: "b", haltReason: "", ends: ["队列做完了"], early: true, leftMinutes: 90, items: [item] });
  assert.match(text, /按步骤算：共 6 步，合并 5，等你 1/);
  assert.match(text, /提前收工/);
  assert.doesNotMatch(text, /提前做完|没有产出/);

  // 一般情况：审查方只在第一轮误判，实现方撤掉后通过——一路做完
  const usual = simTask(PLAN_1208, (s) => ({ res: simDev(60 + s.n, s.n === 1 ? [REVIEW_DOC_SUGGESTION, PASS] : [PASS]).res, files: [] }), () => ({ finished: false, adjust: false, steps: [], decisions: [], summary: "" }));
  assert.deepEqual(usual.live.map((x) => x.status), ["done", "done", "done", "done", "done", "done"]);
  assert.equal(L.taskOutcome(usual.steps), "done");
});

// ───── 根因 1：审查的 hardList ─────

test("根因 1：审查说明——hardList 只看 diff 里真实发生的改动，文档里的建议不算；返修后的轮次只做复核", () => {
  const brief = briefOf("reviewBrief");
  assert.match(brief, /hardList：只有 diff 里真的发生了才写 true/);
  assert.match(brief, /文档、审核稿、计划里的「建议」「待确认」「可选改法」都不算/);
  assert.match(brief, /改动边界/);
  assert.match(brief, /只加或只改文档、截图、调研/);
  // 复核轮：不重新全面扫描，新报的 P1 要写从哪来（审查契约 v0.4 第 2 轮起）
  assert.match(SRC, /不重新全面扫描/);
  assert.match(SRC, /新报的 P1 要再写一句它从哪来/);
  // 返修单：碰到已定内容的先撤掉，其余继续；撤不掉才写 blocked
  const fix = briefOf("fixBrief");
  assert.match(fix, /撤掉、改回原样，其余改动保留并做完/);
  assert.match(fix, /待常浩确认/);
  // 第 7 版的审查循环按 reviewNext 走；复核轮把上一轮意见交给审查方
  const dev = DEV();
  assert.match(dev, /reviewBrief\(prUrl, task, h0\.sha, \{ retract: true, prev: lastIssues \}\)/);
  assert.match(dev, /fixBrief\(task, branch, prUrl, reviewedBy, nx\.issues, nx\.hard\)/);
});

test("根因 1：reviewNext——通过、返修、撤回、次数用完各走哪条路", () => {
  assert.deepEqual(L.reviewNext(PASS, 0, 2), { action: "pass", hard: false, owner: false, issues: [] });
  const fix = L.reviewNext({ verdict: "fix", hardList: false, issues: ["P1：少了测试"], summary: "s" }, 1, 2);
  assert.deepEqual(fix, { action: "fix", hard: false, owner: false, issues: ["P1：少了测试"] });
  const out = L.reviewNext({ verdict: "fix", hardList: false, issues: ["P1：少了测试"], summary: "s" }, 2, 2);
  assert.equal(out.action, "stop");
  assert.equal(out.owner, false);
  // hardList 为 true 但 verdict 写了 pass、issues 为空：照样先撤回，理由取 summary
  const hard = L.reviewNext({ verdict: "pass", hardList: true, issues: [], summary: "改了已定的圆角" }, 0, 2);
  assert.equal(hard.action, "fix");
  assert.deepEqual(hard.issues, ["碰到硬清单或已定内容：改了已定的圆角"]);
  assert.equal(L.reviewNext({ verdict: "pass", hardList: true, issues: [], summary: "x" }, 4, 4).owner, true);
  // 卡着别人的步骤给 4 轮返修
  assert.equal(L.reviewNext({ verdict: "fix", hardList: false, issues: ["a"], summary: "" }, 3, 4).action, "fix");
});

// ───── 根因 2：不换名重做，同一原因出现两次就不再调整 ─────

test("根因 2：sameWork——去掉括号里的补充说明后相同或互相包含才算同一件事，句式相近的不同页面不算", () => {
  for (const t of REDO_TITLES) assert.equal(L.sameWork(AUDIT, t), true, t);
  assert.equal(L.sameWork("数据页重构", "数据页重构：筛选条"), true);
  assert.equal(L.sameWork("工程页深度优化", "数据页深度优化"), false);
  assert.equal(L.sameWork(AUDIT, "统一三页视觉基底与共用壳层精修"), false);
  assert.equal(L.sameWork("", "x"), false);
  assert.equal(L.sameWork("（只有括号）", "（只有括号）"), false);
});

test("根因 2：applyAdjust——等常浩的步骤不能重做；开过 PR 又放一边的不能重做；没开出 PR 的失败可以重排；新步骤不能依赖没做成的步骤", () => {
  let steps = mk([S("建表"), S("接口", [1]), S("页面", [2])]);
  steps[0] = { ...steps[0], status: "parked", prUrl: pr(1), reason: `放一边：返修 2 次仍未通过审查，PR 保留 ${pr(1)}` };
  steps = L.nextStep(steps).steps; // 2、3 因依赖跳过
  assert.match(L.applyAdjust(steps, [S("建表（简化版）")], 0).why, /重做没做成的第 1 步/);
  // 换做法：不依赖第 1 步的新步骤可以，且把因依赖跳过的 2、3 一起换掉
  const ok = L.applyAdjust(steps, [S("只做静态页面")], 0);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.steps.map((x) => `${x.n}:${x.status}`), ["1:parked", "2:replaced", "3:replaced", "4:pending"]);
  assert.match(L.applyAdjust(steps, [S("接口二", [1])], 0).why, /依赖了没做成的第 1 步/);
  // 没开出 PR 的失败（执行方都失败了）：没有原 PR 可返修，允许重排
  const noPr = mk([S("建表"), S("接口", [1])]);
  noPr[0] = { ...noPr[0], status: "parked", prUrl: "", reason: "放一边：实现失败（三家额度都没恢复）" };
  assert.equal(L.applyAdjust(L.nextStep(noPr).steps, [S("建表")], 0).ok, true);
  // 等常浩的，没有 PR 也不能重做
  noPr[0] = { ...noPr[0], status: "waiting", reason: "等常浩：要删旧数据" };
  assert.equal(L.applyAdjust(L.nextStep(noPr).steps, [S("建表")], 0).ok, false);
});

test("根因 2：熔断——同一类原因让两步没做成后不再调整计划，剩下的照原计划做", () => {
  assert.equal(L.stopKind(HARD_REASON(39)), "owner");
  assert.equal(L.stopKind("放一边：返修 2 次仍未通过审查，PR 保留 x"), "review");
  assert.equal(L.stopKind("放一边：返修 4 次仍未通过审查，PR 保留 x"), "review");
  assert.equal(L.stopKind("放一边：实现失败（quota）"), "agent");
  assert.equal(L.stopKind("放一边：检查没通过，PR 保留 x"), "checks");
  assert.equal(L.stopKind("要常浩先定：删旧数据吗（推荐：先备份）"), "plan");
  const steps = mk([S("甲"), S("乙"), S("丙"), S("丁")]);
  steps[0] = { ...steps[0], status: "waiting", reason: HARD_REASON(1) };
  assert.equal(L.adjustBlock(steps, 0), "");
  steps[1] = { ...steps[1], status: "waiting", reason: HARD_REASON(2) };
  assert.match(L.adjustBlock(steps, 0), /同一类原因/);
  assert.match(L.applyAdjust(steps, [S("戊")], 0).why, /同一类原因/);
  // 拆解阶段就标成等常浩的步骤不算进熔断
  const planned = mk([S("甲"), S("乙"), S("丙")]);
  planned[0] = { ...planned[0], status: "waiting", reason: "要常浩先定：x（推荐：y）" };
  planned[1] = { ...planned[1], status: "waiting", reason: "要常浩先定：z（推荐：w）" };
  assert.equal(L.adjustBlock(planned, 0), "");
  assert.match(L.adjustBlock(planned, L.MAX_ADJUST), /调整次数已用完/);
  // 进度员的说明里写了这几条规矩
  const brief = briefOf("progressBrief");
  assert.match(brief, /不能换个名字重做/);
  assert.match(brief, /原 PR/);
});

// ───── 根因 3：一步卡住不拖垮全晚 ─────

test("根因 3：准备类步骤（prep）是软依赖——结束了就不挡后面；真依赖照旧跳过", () => {
  const v = L.validateSteps([S("审核", [], { kind: "prep" }), S("改页面", [1]), S("收口", [2])]);
  assert.deepEqual(v.steps.map((s) => s.kind), ["prep", "change", "change"]);
  let steps = v.steps.map((s) => ({ ...s, status: "pending", prUrl: "", merged: "", reason: "" }));
  assert.equal(L.nextStep(steps).next.n, 1, "准备类还没做时，依赖它的不抢跑");
  steps[0].status = "parked";
  assert.equal(L.nextStep(steps).next.n, 2);
  steps[1].status = "parked"; // 改页面是真依赖，没做成
  const nx = L.nextStep(steps);
  assert.equal(nx.next, null);
  assert.equal(nx.steps[2].status, "skipped");
});

test("根因 3：softenDocOnly——没合并的步骤 PR 里只有文档和截图才降级；改了页面或代码的不降级；已合并的不动", () => {
  const steps = mk([S("甲"), S("乙", [1])]);
  steps[0] = { ...steps[0], status: "parked", prUrl: pr(1), reason: "放一边：返修 2 次仍未通过审查" };
  assert.equal(L.softenDocOnly(steps, 1, ["docs/a.md", "docs/b.PNG"]).soft, true);
  assert.equal(L.softenDocOnly(steps, 1, ["docs/a.md", "docs/design/workbench-new/index.html"]).soft, false);
  assert.equal(L.softenDocOnly(steps, 1, ["src/x.ts"]).soft, false);
  assert.equal(L.softenDocOnly(steps, 1, []).soft, false, "读不到文件清单时不降级");
  assert.equal(L.softenDocOnly([{ ...steps[0], status: "done" }, steps[1]], 1, ["docs/a.md"]).soft, false);
  assert.equal(steps[0].kind, "change", "不改原数组");
});

test("根因 3：卡着别人的步骤多给几轮返修；拆解说明要求准备类单独标出、不拿审核文档当所有步骤的前置", () => {
  const steps = mk([S("甲"), S("乙", [1]), S("丙"), S("丁", [], { kind: "prep" }), S("戊", [4])]);
  assert.equal(L.fixBudget(steps, 1), L.MAX_FIXES_BLOCKER);
  assert.equal(L.fixBudget(steps, 3), L.MAX_FIXES);
  assert.equal(L.fixBudget(steps, 4), L.MAX_FIXES, "准备类没做成也不挡别人，不用多给");
  assert.ok(L.MAX_FIXES_BLOCKER > L.MAX_FIXES);
  const plan = briefOf("planBrief");
  assert.match(plan, /kind/);
  assert.match(plan, /prep/);
  assert.match(plan, /不要把「先出一份审核、调研、截图」拆成所有步骤都依赖的第 1 步/);
  // 第 7 版 paios-dev 接受返修上限，分步推进按 fixBudget 传
  assert.match(DEV(), /const maxFixes = Math\.min\(MAX_FIXES_BLOCKER, Math\.max\(1, p\.fixes \?\? MAX_FIXES\)\)/);
  assert.match(TASK(), /fixes: fixBudget\(steps, s\.n\)/);
});

test("根因 3：进度员——依赖没做成而跳过的步骤可以换成不依赖它的做法；上一步没做成时说「整件做完了」不采纳", () => {
  let steps = mk([S("建表"), S("接口", [1])]);
  steps[0] = { ...steps[0], status: "parked", prUrl: "", reason: "放一边：实现失败（x）" };
  steps = L.nextStep(steps).steps;
  assert.equal(L.needProgress(steps, 0), true, "只剩因依赖跳过的步骤、还能调整时，要让进度员看能不能换做法");
  assert.equal(L.needProgress(steps, L.MAX_ADJUST), false);
  const fin = L.applyProgress(steps, { finished: true, adjust: false, steps: [] }, 0, 1);
  assert.deepEqual(fin.steps.map((s) => s.status), ["parked", "skipped"]);
  assert.ok(!fin.steps[1].notNeeded);
  assert.match(fin.notes[0], /没有采纳/);
  const ad = L.applyProgress(steps, { finished: false, adjust: true, steps: [S("用现成的表做接口")] }, 0, 1);
  assert.equal(ad.adjusts, 1);
  assert.equal(ad.steps[2].status, "pending");
  // 上一步做成时，「整件做完了」才生效
  const ok = mk([S("甲"), S("乙")]);
  ok[0].status = "done";
  const done = L.applyProgress(ok, { finished: true, adjust: false, steps: [] }, 0, 1);
  assert.equal(done.steps[1].notNeeded, true);
  assert.equal(L.taskOutcome(done.steps), "done");
  // 全做完或全是等常浩时不用叫进度员
  assert.equal(L.needProgress([{ n: 1, status: "done", dependsOn: [] }], 0), false);
});

// ───── 根因 4：开班前的演练 ─────

test("根因 4：预检把任务对照已定内容分成可做、不动、要你定；大半做不了时开班前就说", () => {
  const some = L.precheckBoundary({
    actions: [
      { what: "精修工程页间距和对比度", verdict: "free", ref: "" },
      { what: "重排 ④ 报告", verdict: "free", ref: "" },
      { what: "改 ① 输入框圆角", verdict: "locked", ref: "DECIDED 12-06 首页" },
    ],
    locked: ["① 输入框 780 宽、圆角 28", "③ A 轨道线"],
  });
  assert.equal(some.conflict, false);
  assert.deepEqual(some.free, ["精修工程页间距和对比度", "重排 ④ 报告"]);
  assert.deepEqual(some.locked, ["改 ① 输入框圆角（DECIDED 12-06 首页）", "① 输入框 780 宽、圆角 28", "③ A 轨道线"]);
  const q = L.boundaryQuestion(some);
  assert.match(q.q, /3 处你定过的内容/);
  assert.match(q.q, /圆角 28/);
  assert.match(q.recommendation, /可以改/);
  const text = L.boundaryText(some);
  assert.match(text, /## 改动边界/);
  assert.match(text, /不动[^\n]*\n- 改 ① 输入框圆角/);
  assert.match(text, /可以直接做：\n- 精修工程页间距和对比度/);
  // 大半做不了：问题以 ⚠ 开头，写明几项里有几项做不了
  const most = L.precheckBoundary({ actions: [{ what: "重做首页输入框", verdict: "locked", ref: "" }, { what: "换主视觉", verdict: "owner", ref: "" }, { what: "修错字", verdict: "free", ref: "" }], locked: [] });
  assert.equal(most.conflict, true);
  assert.match(L.boundaryQuestion(most).q, /^⚠ 这件任务照现在的规则夜里大半做不了：3 项主要动作里有 2 项/);
  const none = L.precheckBoundary({ actions: [{ what: "换主视觉", verdict: "owner", ref: "" }], locked: [] });
  assert.equal(none.conflict, true);
  assert.match(L.boundaryQuestion(none).recommendation, /从今晚队列移除/);
  // 没碰到已定内容：不出问题，也不往任务里加边界
  const free = L.precheckBoundary({ actions: [{ what: "修错字", verdict: "free", ref: "" }], locked: [] });
  assert.equal(L.boundaryQuestion(free), null);
  assert.equal(L.boundaryText(free), "");
  assert.equal(L.boundaryText(null), "");
});

test("根因 4：边界写进预检结果、夜班把它附进任务说明，拆解、实现、审查三方的说明都认它", () => {
  const pre = cut('"paios-precheck-assigned",', "\n);\n");
  assert.match(pre, /const b = precheckBoundary\(r\.r\.value\)/);
  assert.match(pre, /const bq = boundaryQuestion\(b\)/);
  assert.match(pre, /questions: bq \? \[bq, \.\.\.r\.r\.value\.questions\] : r\.r\.value\.questions, boundary: b/);
  const night = cut("const runAssigned", "const assignedLane");
  assert.match(night, /boundaryText\(/);
  assert.match(night, /gate\.boundary/);
  const pcBrief = briefOf("assignedPrecheckBrief");
  assert.match(pcBrief, /演练/);
  assert.match(pcBrief, /逐条写到具体对象和数值/);
  for (const name of ["planBrief", "implBrief", "reviewBrief"]) assert.match(briefOf(name), /改动边界/, name);
});

// ───── 根因 5：早报说真话 ─────

test("根因 5：早报——都做完才写「提前做完」；做了一部分写「提前收工」；到点收工不写提前；一次做完的任务算一步", () => {
  const dev = (status) => ({ id: "q-1", title: "修错字", kind: "dev", status, prUrl: pr(9), reason: "" });
  const all = L.assignedReport({ date: "d", startedAt: "a", endedAt: "b", haltReason: "", ends: ["队列做完了"], early: true, leftMinutes: 200, items: [dev("merged")] });
  assert.match(all, /提前做完：队列里的任务都做完了，时间没到就收工，没有去做待办。/);
  assert.match(all, /按步骤算：共 1 步，合并 1/);
  assert.match(all.split("\n")[0], /^夜班报告/);
  const part = L.assignedReport({ date: "d", startedAt: "a", endedAt: "b", haltReason: "", ends: ["队列做完了"], early: true, leftMinutes: 61, items: [dev("merged"), dev("parked")] });
  assert.match(part, /提前收工（离收工还有 1 小时 1 分）：队列里没有能接着做的了，不是都做完了。/);
  assert.doesNotMatch(part, /提前做完/);
  const late = L.assignedReport({ date: "d", startedAt: "a", endedAt: "b", haltReason: "", ends: ["到点了"], early: false, leftMinutes: 0, items: [dev("parked")] });
  assert.match(late.split("\n")[0], /^⚠ 这一晚没有产出/);
  assert.doesNotMatch(late, /提前/);
  assert.deepEqual(L.stepCounts([dev("merged"), dev("waiting-owner"), dev("skipped"), { kind: "task", status: "parked", steps: [] }]), { total: 4, done: 1, waiting: 1, parked: 1, skipped: 0, pending: 1 });
  // 报告文件里也写了这句话和按步骤的计数，工作台照着显示
  const rep = cut("const night = workflow(", "// ───────────────────────── paios-night-tick");
  assert.match(rep, /stepCounts: stepCounts\(results\)/);
  assert.match(rep, /headline: nightHeadline\(/);
});

// ───── 其他会空转的路径 ─────

test("其他：拆解不合格先让拆解员重拆一次，不直接整件放一边；问题没写清挡哪几步也算不合格", () => {
  assert.deepEqual(L.planProblems([S("a"), S("b", [1])], []), []);
  assert.match(L.planProblems(Array.from({ length: 9 }, (_, i) => S(`s${i}`)), [])[0], /超过上限/);
  assert.match(L.planProblems([S("a")], [{ q: "删旧数据吗", recommendation: "r", blocksAll: false, steps: [9] }])[0], /没写清挡哪几步/);
  assert.match(L.planProblems([S("a")], [{ q: "删旧数据吗", recommendation: "r", blocksAll: false }])[0], /没写清挡哪几步/);
  assert.deepEqual(L.planProblems([S("a")], [{ q: "x", recommendation: "r", blocksAll: true, steps: [] }]), []);
  assert.match(L.planProblems([], [])[0], /没有拆出任何步骤/);
  assert.deepEqual(L.planProblems([], [{ q: "x", recommendation: "r", blocksAll: true, steps: [] }]), []);
  const task = TASK();
  assert.match(task, /const problems = planProblems\(plan\.r\.value\.steps, qs\)/);
  assert.match(task, /planBrief\(task, problems\)/);
});

test("其他：实现方做完能做的、只剩一件要常浩定的事时，PR 照常审查合并，那件事写进报告", () => {
  const impl = briefOf("implBrief");
  assert.match(impl, /deferred/);
  assert.match(impl, /待常浩确认/);
  const dev = DEV();
  assert.match(dev, /deferred/);
  const steps = L.stepResult(mk([S("甲")]), 1, { outcome: "completed", value: { prUrl: pr(1), merged: "已合并", deferred: "圆角要不要改" } });
  assert.equal(steps[0].status, "done");
  assert.equal(steps[0].deferred, "圆角要不要改");
  const stopped = L.stepResult(mk([S("甲")]), 1, { outcome: "stopped", reason: `放一边：检查没通过，PR 保留 ${pr(2)}` });
  assert.equal(stopped[0].status, "parked");
  assert.equal(stopped[0].prUrl, pr(2));
  assert.equal(L.stepResult(mk([S("甲")]), 1, { outcome: "stopped", reason: "等常浩：x" })[0].status, "waiting");
});
