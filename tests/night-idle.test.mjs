// 防空转：12-08 夜里「整晚空转、0 合并」的重放和每个根因的回归测试（docs/LESSONS.md L-07）。
// 12-08 的序列：第 1 步（改前截图 + 审核文档）被审查判成 hardList 直接停 → 进度员把同一步换名重建 3 次 → 真正改页面的步骤全跳过 → 早报写「提前做完」。
// 证据：~/Library/Application Support/personal-ai-os/reports/2026-12-07.json、evidence/2026-12-08-night-acceptance.md、PR #39～#42。
// 「复审」开头的用例是 PR #43 第一轮独立复审（Codex，受审 362c52a）指出的问题的回归测试（P1-2、P1-3 关于开班前边界的部分随方向调整作废）。
// 12-08 常浩定的方向：不要开班前演练；夜里要他确认的点分两类，A 类 AI 代定直接做，B 类只挂起那一处（不执行、不开 PR，只写清建议怎么改）、不挡整步，早报列「等你确认」。
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
const DEV = () => cut('const devBody = ', "// ───────────────────────── paios-night ─────────────────────────");
const TASK = () => cut('const taskBody = ', "// ───────────────────────── paios-precheck-assigned");
const NIGHT = () => cut("const night = workflow(", "// ───────────────────────── paios-night-tick");
const inOrder = (body, from, calls) => {
  let at = body.indexOf(from);
  assert.ok(at >= 0, `找不到 ${from}`);
  for (const call of calls) {
    const i = body.indexOf(call, at + 1);
    assert.ok(i > at, `没有按顺序出现 ${call}`);
    at = i;
  }
};

// 硬依赖（dependsOn）要写 needs：要用到被依赖步骤合并进主干的什么产物
const S = (title, deps = [], extra = {}) => ({ title, goal: "", acceptance: `${title}做完`, dependsOn: deps, needs: deps.length ? "要用它合并进主干的文件" : "", ...extra });
const mk = (raw) => {
  const v = L.validateSteps(raw);
  assert.equal(v.ok, true, v.why);
  return v.steps.map((s) => ({ ...s, status: "pending", prUrl: "", merged: "", reason: "" }));
};
const pr = (n) => `https://github.com/Natsukashii1997/personal-ai-os/pull/${n}`;
const NO_PROG = () => ({ finished: false, adjust: false, steps: [], decisions: [], summary: "" });

// 12-08 那一晚的原始输入
const AUDIT = "三页改前整页截图与深度视觉审核";
const PAGES = ["统一三页视觉基底与共用壳层精修", "工程页 ①②③ 精修", "工程页 ④ 报告重构", "数据页深度排版重构", "设置页深度排版重构与收口"];
// 那一晚的拆法：改页面的 5 步都硬依赖审核那一步
const PLAN_HARD = [S(AUDIT), ...PAGES.map((t) => S(t, [1]))];
// 照新的拆解说明：审核只是参考材料，后面 5 步用 refs（它结束了就做，不等它合并）
const PLAN_REFS = [S(AUDIT), ...PAGES.map((t) => S(t, [], { refs: [1] }))];
const REDO_TITLES = [`${AUDIT}（严守已定规格版）`, `${AUDIT}（零改已定几何版）`, `${AUDIT}（严格零改已定几何与内边距版）`];
const HARD_REASON = (n) => `等常浩：审查方（codex）判定碰到了硬清单或要常浩定的事（PR ${pr(n)} ）：P1：docs/design/review-1208/审核.md:92 将已定 28px 圆角改为 24px 列入可执行改法；触及已定内容：页面代码未改`;
// 主 PR 的 diff（gh pr diff 的样子）。files: [{ file, isNew, add: [行], del: [行] }]
const diffOf = (files) => files.map((f) => [
  `diff --git a/${f.file} b/${f.file}`,
  ...(f.isNew ? ["new file mode 100644", "--- /dev/null"] : [`--- a/${f.file}`]),
  `+++ b/${f.file}`,
  "@@ -1,3 +1,3 @@",
  " 没变的一行",
  ...(f.del || []).map((l) => `-${l}`),
  ...(f.add || []).map((l) => `+${l}`),
].join("\n")).join("\n");
const PAGE = "docs/design/workbench-new/index.html";
const AUDIT_MD = "docs/design/review-1208/审核.md";
// 12-08 第 1 步的 PR：只新增了审核文档和截图，文档里写着「建议把 28px 圆角改 24px」
const DIFF_AUDIT = diffOf([{ file: AUDIT_MD, isNew: true, add: ["E1-3：① 输入框圆角建议由 28px 改为 24px（可执行改法）", "其余精修项……"] }]);
// 审查方当时的结论：判了 hardList，证据指向审核文档里的那句建议
const HARD_DOC = { verdict: "fix", hardList: true, hardKind: "outside", issues: ["P1：审核.md:92 把已定 28px 圆角改 24px 列入可执行改法"], summary: "触及已定内容：页面代码未改", hardEvidence: [{ file: AUDIT_MD, line: "① 输入框圆角建议由 28px 改为 24px" }] };
// 改页面的步骤：任务点名要优化这三个页面，实现方把已定的圆角从 28 改成 24（数值精修）
const DIFF_TUNE = diffOf([{ file: PAGE, del: ["  .ask { border-radius: 28px; }", "  .hint { color: #999; }"], add: ["  .ask { border-radius: 24px; }", "  .hint { color: #6b6b6b; }"] }]);
// 审查方照 12-08 的老习惯把它判成 hardList（代号 tune）
const HARD_TUNE = { verdict: "pass", hardList: true, hardKind: "tune", issues: [], summary: "改了已定的输入框圆角 28→24", hardEvidence: [{ file: PAGE, line: ".ask { border-radius: 24px; }" }] };
// 改页面的步骤顺手把左侧栏导航改成了顶栏（结构和身份，任务没点名要动）
const NAV_LINE = '<nav class="topbar">数据 设置</nav>';
const DIFF_NAV_BAD = diffOf([{ file: PAGE, del: ['<nav class="sidebar">数据 设置</nav>', "  .hint { color: #999; }"], add: [NAV_LINE, "  .hint { color: #6b6b6b; }"] }]);
// 返修后：导航那一处从主 PR 里撤掉了，主 PR 里只剩精修
const DIFF_NAV_OK = diffOf([{ file: PAGE, del: ["  .hint { color: #999; }"], add: ["  .hint { color: #6b6b6b; }"] }]);
const HARD_NAV = { verdict: "pass", hardList: true, hardKind: "identity", issues: [], summary: "把已定的左侧栏导航改成了顶栏，任务没点名要动导航结构", hardEvidence: [{ file: PAGE, line: NAV_LINE }] };
const PASS = { verdict: "pass", hardList: false, issues: [], summary: "通过" };
const NONE = { fresh: [], still: [], bogus: false };

// 和 workflows/paios.ts 里 paios-dev 第 7 版审查循环同一套纯函数、同一个顺序：
// reviewMode →（返修没推提交就 unchangedReview，否则审查）→ hardCheck（审查结论和受审提交的 diff 对账，对不上先补核）→ 要额外返修时 extraFixOk → reviewNext → reviewAfter；
// 通过后 head 又变了走 reviewRestart。
// rounds: [{ sha, rv, rv2?, diff?, then? }]，rv 是审查方在这个提交上给的结论，rv2 是补核时给的结论，diff 是这个提交相对 main 的 diff，then 是「审查通过后、合并前 head 又变成了什么」
function simDev(n, rounds, o = {}) {
  let state = L.reviewInit(o.maxFixes ?? L.MAX_FIXES);
  const trail = [];
  let now = o.startedMs ?? 0;
  let lastDiff = "";
  for (const round of rounds) {
    now += o.roundMs ?? 0;
    const mode = L.reviewMode(state, round.sha);
    const rv = mode === "unchanged" ? L.unchangedReview(state) : round.rv;
    if (mode !== "unchanged") lastDiff = round.diff ?? "";
    let rvv = rv;
    let hc = L.hardCheck(rvv, state, L.parseDiff(lastDiff), true);
    if (hc.verify) {
      if (round.rv2) {
        rvv = { ...rvv, hardList: round.rv2.hardList, hardKind: round.rv2.hardKind ?? rvv.hardKind, hardEvidence: round.rv2.hardEvidence };
        hc = L.hardCheck(rvv, state, L.parseDiff(lastDiff), true, undefined, true);
      } else {
        hc = { ...L.hardAssume(rvv), still: hc.still };
      }
    }
    const pre = L.reviewNext(rvv, state, true, hc);
    let extra = true;
    if (pre.action === "fix" && state.fixes >= L.MAX_FIXES) {
      extra = L.extraFixOk({ nowMs: now, untilMs: o.untilMs ?? NaN, startedMs: o.startedMs ?? 0, fixes: state.fixes, issuesNow: pre.issues.length, issuesPrev: state.lastIssues.length }).ok;
    }
    const nx = L.reviewNext(rvv, state, extra, hc);
    trail.push(`${mode}:${nx.action}`);
    state = L.reviewAfter(state, round.sha, rvv, nx, hc);
    if (nx.action === "pass") {
      if (round.then) { state = L.reviewRestart(state); continue; }
      return { res: { outcome: "completed", value: { prUrl: pr(n), merged: "已合并" } }, trail, fixes: state.fixes, merged: round.sha, endMs: now, suggest: state.suggest };
    }
    if (nx.action === "stop") {
      const reason = nx.owner ? HARD_REASON(n) : `放一边：返修 ${state.fixes} 次仍未通过审查，PR 保留 ${pr(n)}。最后一轮意见：${nx.issues.join("；")}`;
      return { res: { outcome: "stopped", reason }, trail, fixes: state.fixes, merged: "", endMs: now, suggest: state.suggest };
    }
  }
  throw new Error(`审查结论不够用：${trail.join(" ")}`);
}
// 和 paios-task 第 2 版的循环同一套纯函数、同一个顺序：
// nextStep →（没有能做的：needRescue → applyProgress）→ 做一步（fixBudget、stepResult）→ nextStep → needProgress → applyProgress
// dev 返回 { res, prUrl（没做成时按分支查到的这一步的 PR）, saved（这一步运行时存下来的挂起项） }
function simTask(plan, dev, prog) {
  let steps = mk(plan);
  let adjusts = 0;
  let asked = "";
  const ran = [];
  const notes = [];
  let progCalls = 0;
  for (let k = 0; k < 24; k++) {
    const nx = L.nextStep(steps);
    steps = nx.steps;
    if (!nx.next) {
      if (!L.needRescue(steps, adjusts, asked)) break;
      asked = L.stateSig(steps);
      progCalls++;
      const ap = L.applyProgress(steps, prog(null, steps), adjusts, 0);
      steps = ap.steps;
      adjusts = ap.adjusts;
      notes.push(...ap.notes);
      continue;
    }
    const s = nx.next;
    const d = dev(s, steps, L.fixBudget(steps, s.n));
    ran.push(s.n);
    steps = L.stepResult(steps, s.n, d.res, d.prUrl ?? "", d.saved ?? []);
    steps = L.nextStep(steps).steps;
    if (L.needProgress(steps, adjusts)) {
      asked = L.stateSig(steps);
      progCalls++;
      const ap = L.applyProgress(steps, prog(s, steps), adjusts, s.n);
      steps = ap.steps;
      adjusts = ap.adjusts;
      notes.push(...ap.notes);
    }
  }
  return { steps, ran, notes, adjusts, progCalls, live: steps.filter((x) => x.status !== "replaced") };
}

test("测试用的两个循环和工作流里的循环是同一套纯函数、同一个顺序", () => {
  inOrder(TASK(), "for (let k = 0;", ["nextStep(steps)", "needRescue(steps, adjusts, asked)", "stateSig(steps)", "askProgress(k, 0)", "fixBudget(steps, s.n)", "stepResult(steps, s.n, res, own.pr, own.pending)", "nextStep(steps).steps", "needProgress(steps, adjusts)", "stateSig(steps)", "askProgress(k, s.n)"]);
  inOrder(TASK(), "const askProgress = ", ["applyProgress(steps, pg.r.value, adjusts, lastN)", "steps = ap.steps", "adjusts = ap.adjusts", "for (let k = 0;"]);
  inOrder(DEV(), "let state = reviewInit(maxFixes)", ["reviewMode(state, h0.sha)", "unchangedReview(state)", "hardCheck(rvv, state,", "if (hc.verify) {", "hardAssume(rvv)", "reviewNext(rvv, state, true, hc)", "extraFixOk(", "reviewNext(rvv, state, extra, hc)", "reviewAfter(state, h0.sha, rvv, nx, hc)", "reviewRestart(state)", "reviewRestart(state)"]);
});

// ───── 12-08 重放 ─────

test("12-08 重放 ①：审查把文档里的建议、任务授权内的精修判成 hardList——都不成立，不停也不返修；真动了结构和身份的，那一处从主 PR 里撤掉、记成等你确认", () => {
  // 12-08 的情形：证据是新增审核文档里的一句建议。不算 hardList，照审查方其余的意见返修一次就过
  const doc = simDev(39, [{ sha: "a", rv: HARD_DOC, diff: DIFF_AUDIT }, { sha: "b", rv: PASS, diff: DIFF_AUDIT }]);
  assert.deepEqual(doc.trail, ["full:fix", "recheck:pass"]);
  assert.equal(doc.res.outcome, "completed");
  // 任务点名要优化的页面上把圆角 28 改 24：授权内的数值精修，审查方判 hardList 也不成立，直接通过、照常合并
  const tune = simDev(52, [{ sha: "a", rv: HARD_TUNE, diff: DIFF_TUNE }]);
  assert.deepEqual(tune.trail, ["full:pass"]);
  assert.equal(tune.merged, "a");
  // 顺手改了导航结构（任务没点名）：返修（从主 PR 里撤掉、记成等你确认），diff 里没有了才通过
  const st = L.reviewInit(L.MAX_FIXES);
  const hc = L.hardCheck(HARD_NAV, st, L.parseDiff(DIFF_NAV_BAD), true);
  const first = L.reviewNext(HARD_NAV, st, true, hc);
  assert.equal(first.action, "fix");
  assert.equal(first.hard, true);
  assert.ok(first.issues.some((x) => x.includes(NAV_LINE)), "返修单要带上审查方引的那一行");
  const ok = simDev(52, [{ sha: "a", rv: HARD_NAV, diff: DIFF_NAV_BAD }, { sha: "b", rv: PASS, diff: DIFF_NAV_OK }]);
  assert.deepEqual(ok.trail, ["full:fix", "recheck:pass"]);
  // 返修次数用完那一处还在主 PR 里，才整步等常浩
  const stuck = simDev(52, ["a", "b", "c"].map((sha) => ({ sha, rv: HARD_NAV, diff: DIFF_NAV_BAD })));
  assert.deepEqual(stuck.trail, ["full:fix", "recheck:fix", "recheck:stop"]);
  assert.match(stuck.res.reason, /^等常浩/);
  // 工作流里不再有「hardList 为 true 就直接停」
  assert.doesNotMatch(DEV(), /if \(rv\.value\.hardList\) return yield\* stop/);
});

test("12-08 重放 ②：进度员想把没做成的第 1 步换个名字重建——新开一步、接替它都被拒；借别的名额也只能做那个名额自己的交付", () => {
  let steps = mk(PLAN_HARD);
  steps = L.stepResult(steps, 1, { outcome: "stopped", reason: HARD_REASON(39) }, pr(39));
  steps = L.nextStep(steps).steps;
  for (const [i, title] of REDO_TITLES.entries()) {
    // 那一晚的写法：新开一步重做审核，别的步骤依赖它
    const plain = L.applyAdjust(steps, [S(title), S(PAGES[0], [7])], i);
    assert.equal(plain.ok, false, `「${title}」是在重做第 1 步，必须拒掉`);
    assert.match(plain.why, /deliverable/);
    assert.equal(plain.steps, steps, "被拒时原计划原样返回");
    // 指名接替第 1 步的交付：它已经开工、绑在 PR #39 上，不行
    assert.match(L.applyAdjust(steps, [S(title, [], { deliverable: 1 })], i).why, /第 1 步[^。]*已经开工/);
    // 借第 2 步的名额、标题和验收都照着审核那一步写：标题和验收不采用，出来的仍是第 2 步自己的交付
    const borrowed = L.applyAdjust(steps, [S(title, [], { deliverable: 2, acceptance: steps[0].acceptance })], i);
    assert.equal(borrowed.ok, true, borrowed.why);
    const neu = borrowed.steps[borrowed.steps.length - 1];
    assert.deepEqual([neu.title, neu.acceptance, neu.key], [PAGES[0], steps[1].acceptance, 2]);
    assert.ok(!borrowed.steps.some((x) => x.status === "pending" && x.title.includes("审核")), "没有哪个要做的步骤是审核");
  }
});

test("12-08 重放 ③：审核文档只是参考材料（refs）时，它没合并也不挡后面改页面的步骤", () => {
  let steps = mk(PLAN_REFS);
  assert.equal(L.nextStep(steps).next.n, 1, "参考的步骤还没结束时，后面的不抢跑");
  steps = L.stepResult(steps, 1, { outcome: "stopped", reason: HARD_REASON(39) }, pr(39));
  const nx = L.nextStep(steps);
  assert.equal(nx.next.n, 2);
  assert.deepEqual(nx.steps.map((s) => s.status), ["waiting", "pending", "pending", "pending", "pending", "pending"]);
  // 给后面步骤的任务说明里写明：第 1 步没合并、材料在哪、怎么用
  const text = L.composeStepTask("深度优化三个页面", nx.steps, nx.next, "");
  assert.match(text, /第 1 步「三页改前整页截图与深度视觉审核」没合并/);
  assert.ok(text.includes(pr(39)));
  assert.match(text, /自己补/);
  // 那一晚的拆法（5 步都写成硬依赖、又说不出要用它合并进主干的什么）：拆解阶段就判不合格，让拆解员重拆
  const lazy = [S(AUDIT), ...PAGES.map((t) => S(t, [1], { needs: "" }))];
  const probs = L.planProblems(lazy, []);
  assert.equal(probs.length, 5);
  assert.match(probs[0], /第 2 步[^。]*needs/);
  assert.match(probs[0], /refs/);
  assert.deepEqual(L.planProblems(PLAN_REFS, []), []);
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

test("12-08 重放 ⑤：审查方和进度员都照那一晚的样子来——审核那一步只做一遍，不会换名重做，也不会整步等常浩", () => {
  // 进度员每次都想把第 1 步换名重建：新开一步、指名接替它、借别的名额照着它写（其余名额原样带上）
  const redoProg = () => {
    let i = 0;
    return (_s, steps) => {
      const failed = steps.find((x) => x.status === "parked" && x.title === AUDIT);
      if (!failed || i >= 3) return NO_PROG();
      const open = steps.filter((x) => x.status === "pending" || x.status === "skipped");
      const tries = [
        [S(REDO_TITLES[0]), S(PAGES[0], [steps.length + 1])],
        [S(REDO_TITLES[1], [], { deliverable: 1 })],
        [S(REDO_TITLES[2], [], { deliverable: open[0].n, acceptance: failed.acceptance }), ...open.slice(1).map((x) => S(x.title, [], { deliverable: x.n, refs: x.refs }))],
      ];
      return { ...NO_PROG(), adjust: true, steps: tries[i++] };
    };
  };
  // 审查方每一轮都把文档里的建议判成 hardList、要求返修；改页面的步骤一次过
  const titles = [];
  const dev = (s, _steps, budget) => {
    titles.push(s.title);
    if (s.title.includes("审核")) {
      const d = simDev(39, Array.from({ length: budget + 1 }, (_, i) => ({ sha: `s${i}`, rv: HARD_DOC, diff: DIFF_AUDIT })), { maxFixes: budget });
      assert.match(d.res.reason, /^放一边/, "文档里的建议不会让整步等常浩");
      return { res: d.res, prUrl: pr(39) };
    }
    return { res: simDev(50 + s.n, [{ sha: "x", rv: PASS }]).res, prUrl: pr(50 + s.n) };
  };
  // A. 照新的拆解说明（审核是参考材料）：审核那一步放一边，五个页面交付全做，没有第二个「审核」
  const a = simTask(PLAN_REFS, dev, redoProg());
  assert.deepEqual(titles.filter((x) => x.includes("审核")), [AUDIT], "审核只派了一次");
  assert.deepEqual([...titles].sort(), [AUDIT, ...PAGES].sort(), "五个页面交付各做一次");
  assert.deepEqual(a.live.filter((x) => x.status === "done").map((x) => x.title).sort(), [...PAGES].sort());
  assert.equal(a.notes.filter((n) => /被拒/.test(n)).length, 2);
  const text = L.assignedReport({ date: "2026-12-07", startedAt: "a", endedAt: "b", haltReason: "", ends: ["队列做完了"], early: true, leftMinutes: 90, items: [{ ...ITEM_1208, status: "parked", steps: a.live }] });
  assert.match(text, /按步骤算：共 6 步，合并 5，等你 0，放一边 1/);
  assert.match(text, /提前收工/);
  assert.doesNotMatch(text, /提前做完|没有产出/);
  // B. 最坏情况（拆解员坚持 5 步都硬依赖审核）：审核只做一遍就停，不会再有 4 个重复 PR；早报第一行说没有产出
  titles.length = 0;
  const b = simTask(PLAN_HARD, dev, redoProg());
  assert.deepEqual(b.ran, [1], "没做成的那一步不会被换名重做");
  assert.deepEqual(b.live.map((x) => x.status), ["parked", "skipped", "skipped", "skipped", "skipped", "skipped"]);
  const worst = L.assignedReport({ date: "d", startedAt: "a", endedAt: "b", haltReason: "", ends: ["队列做完了"], early: true, leftMinutes: 300, items: [{ ...ITEM_1208, status: "parked", steps: b.live }] });
  assert.match(worst.split("\n")[0], /^⚠ 这一晚没有产出/);
});

// ───── 复审 P1-1：判过 hardList 的改动，还在主 PR 里就不能合并 ─────

test("复审 P1-1：返修没有推任何提交，就算审查方这一轮给通过，也不会按原提交合并", () => {
  // 第一轮在提交 a 上判 hardList（代号和证据都对得上）；返修后 head 还是 a：不再派审查，直接按「还在」处理，用完返修等常浩
  const d = simDev(39, [{ sha: "a", rv: HARD_NAV, diff: DIFF_NAV_BAD }, { sha: "a", rv: PASS }, { sha: "a", rv: PASS }]);
  assert.deepEqual(d.trail, ["full:fix", "unchanged:fix", "unchanged:stop"]);
  assert.equal(d.merged, "");
  assert.match(d.res.reason, /^等常浩/);
  // 普通返修没推提交也一样：上一轮的意见原样算没改，不会凭空通过
  const plain = simDev(40, [{ sha: "a", rv: { verdict: "fix", hardList: false, issues: ["P1：少了测试"], summary: "" } }, { sha: "a", rv: PASS }, { sha: "a", rv: PASS }]);
  assert.deepEqual(plain.trail, ["full:fix", "unchanged:fix", "unchanged:stop"]);
  assert.match(plain.res.reason, /^放一边：返修 2 次仍未通过审查/);
});

test("复审 P1-1：判过 hardList 的那一行还在主 PR 的 diff 里就不能通过；只有它没了、或审查方独立核对后撤销误判才行", () => {
  let state = L.reviewInit(2);
  const hc0 = L.hardCheck(HARD_NAV, state, L.parseDiff(DIFF_NAV_BAD), true);
  state = L.reviewAfter(state, "a", HARD_NAV, L.reviewNext(HARD_NAV, state, true, hc0), hc0);
  assert.deepEqual(state.hardHits, [{ file: PAGE, line: NAV_LINE }], "命中的证据原样留着");
  const bad = L.parseDiff(DIFF_NAV_BAD);
  const good = L.parseDiff(DIFF_NAV_OK);
  // 那一行还在，审查方却给了普通通过：不通过，继续按碰到已定内容返修
  const still = L.hardCheck(PASS, state, bad, true);
  assert.equal(still.still.length, 1);
  const vague = L.reviewNext(PASS, state, true, still);
  assert.equal(vague.action, "fix");
  assert.equal(vague.hard, true);
  assert.ok(vague.issues.some((x) => /还在这个 PR 的改动里/.test(x) && x.includes("topbar")));
  // 还在，审查方说「已撤掉」：和 diff 对不上，不算
  assert.equal(L.reviewNext({ ...PASS, hardResolved: "retracted" }, state, true, still).action, "fix");
  // 还在，审查方独立核对后说当时判错了：通过
  assert.equal(L.reviewNext({ ...PASS, hardResolved: "misjudged" }, state, true, still).action, "pass");
  // 那一行没了：通过；但审查方明说还在（换了个写法）就不通过
  const gone = L.hardCheck(PASS, state, good, true);
  assert.equal(gone.still.length, 0);
  assert.equal(L.reviewNext(PASS, state, true, gone).action, "pass");
  assert.equal(L.reviewNext({ ...PASS, hardResolved: "still" }, state, true, gone).action, "fix");
  // diff 没读到：按还在算
  assert.equal(L.hardCheck(PASS, state, [], false).still.length, 1);
  // 审查说明里把之前的命中列给审查方；第 7 版的结果结构里有 hardResolved
  const brief = briefOf("reviewBriefV7");
  assert.match(brief, /hardResolved/);
  assert.match(brief, /misjudged/);
  assert.match(SRC, /hardResolved: Schema\.optional\(Schema\.Literals\(\["retracted", "misjudged", "still"\]\)\)/);
  assert.match(DEV(), /returns: ReviewV7,/);
});

test("复审 P1-1：返修通过后、合并前又有人推了新提交——新提交做完整审查，之前命中的那一行被带回来就不合并", () => {
  // a 判 hardList → 返修成 b（那一处挪走了）通过 → 合并前 head 变成 c
  const rounds = [{ sha: "a", rv: HARD_NAV, diff: DIFF_NAV_BAD }, { sha: "b", rv: PASS, diff: DIFF_NAV_OK, then: "c" }];
  // c 把那一行又带回来了，审查方只给了普通通过：不合并
  const back = simDev(39, [...rounds, { sha: "c", rv: PASS, diff: DIFF_NAV_BAD }, { sha: "d", rv: PASS, diff: DIFF_NAV_BAD }, { sha: "e", rv: PASS, diff: DIFF_NAV_BAD }]);
  assert.deepEqual(back.trail.slice(0, 3), ["full:fix", "recheck:pass", "full:fix"], "新提交走完整审查，不是带着旧意见的局部复核");
  assert.equal(back.merged, "");
  // c 里没有那一行，完整审查通过：合并的是 c
  const good = simDev(39, [...rounds, { sha: "c", rv: PASS, diff: DIFF_NAV_OK }]);
  assert.deepEqual(good.trail, ["full:fix", "recheck:pass", "full:pass"]);
  assert.equal(good.merged, "c");
  // 复核轮只在紧跟返修的那一轮；说明里要求看上一轮受审提交之后的全部改动
  const hc = L.hardCheck(HARD_NAV, L.reviewInit(2), L.parseDiff(DIFF_NAV_BAD), true);
  const st = L.reviewAfter(L.reviewInit(2), "a", HARD_NAV, L.reviewNext(HARD_NAV, L.reviewInit(2), true, hc), hc);
  assert.equal(L.reviewMode(st, "b"), "recheck");
  assert.equal(L.reviewMode(L.reviewRestart(st), "b"), "full");
  assert.equal(L.reviewRestart(st).hardHits.length, 1, "重新审查不会丢掉之前的命中");
  assert.match(briefOf("reviewBriefV7"), /git diff \$\{opts\.prevSha\}\.\.\$\{sha\}/);
});

// ───── 复审 P1-4：调整只能改还没开工的交付，不靠标题认 ─────

test("复审 P1-4：借几个没开工的名额也重做不了没做成的步骤——接替哪一步，标题和验收就是哪一步的", () => {
  // 第二轮复核的反例：「三页基线审核」没做成，一次调整借三个没开工的编号，写成三份同义的审核
  const plan = [S("三页基线审核"), S("工程页精修", [], { refs: [1] }), S("数据页重构", [], { refs: [1] }), S("设置页重构", [], { refs: [1] })];
  const sent = [];
  const dev = (s) => { sent.push(s.title); return { res: s.title.includes("审核") ? { outcome: "stopped", reason: `放一边：返修 2 次仍未通过审查，PR 保留 ${pr(1)}` } : { outcome: "completed", value: { prUrl: pr(10 + s.n), merged: "已合并" } }, prUrl: pr(1) }; };
  let asked = 0;
  const three = (_s, steps) => {
    if (asked++) return NO_PROG();
    const open = steps.filter((x) => x.status === "pending").map((x) => x.n);
    return { ...NO_PROG(), adjust: true, steps: ["三页基线审核（工程页部分）", "三页基线复核", "重新交付三页改前审核"].map((title, i) => ({ title, goal: "先把基线审核补上", acceptance: "三页基线审核做完", dependsOn: [], deliverable: open[i] })) };
  };
  const r = simTask(plan, dev, three);
  assert.equal(r.adjusts, 1, "给没开工的交付换做法本身是允许的");
  assert.deepEqual(sent, ["三页基线审核", "工程页精修", "数据页重构", "设置页重构"], "审核只派了一次，另外三步派的是它们自己的交付");
  assert.deepEqual(r.live.filter((x) => x.status === "done").map((x) => x.acceptance), ["工程页精修做完", "数据页重构做完", "设置页重构做完"]);
  // 三个新步骤都写同一个编号：一个交付只能换一个做法
  let steps = L.nextStep(L.stepResult(mk(plan), 1, { outcome: "stopped", reason: "放一边：返修 2 次仍未通过审查" }, pr(1))).steps;
  const dup = L.applyAdjust(steps, [S("甲", [], { deliverable: 2 }), S("乙", [], { deliverable: 2 })], 0);
  assert.equal(dup.ok, false);
  assert.match(dup.why, /一个交付只能换一个做法/);
  // 同一件事因为等常浩、审查没过、检查没过各失败一次的旧反例：第二步失败后不管原因是哪一类都不再调整
  const reasons = ["等常浩：要删旧数据", `放一边：返修 2 次仍未通过审查，PR 保留 ${pr(2)}`, `放一边：检查没通过，PR 保留 ${pr(3)}`];
  let i = 0;
  const sent2 = [];
  const failing = (s) => { sent2.push(s.title); return { res: { outcome: "stopped", reason: reasons[i++ % 3] }, prUrl: pr(i) }; };
  const evade = (_s, st) => ({ ...NO_PROG(), adjust: true, steps: st.filter((x) => x.status === "pending" || x.status === "skipped").map((x) => S("换个说法再迁一次", [], { deliverable: x.n })) });
  const e = simTask([S("迁移数据"), S("收尾", [1]), S("写说明", [2])], failing, evade);
  assert.deepEqual(sent2, ["迁移数据", "收尾", "写说明"], "每个交付各派一次，没有哪个被做第二遍");
  assert.equal(e.adjusts, 1, "第二步失败后熔断：进度员再提调整也不生效");
  assert.match(L.adjustBlock(e.steps, 0), /已经有 3 步没做成/);
});

test("复审 P1-4：不同交付共用验收措辞不会被误拦；调整只能接替还没开工的交付，没被接替的不会悄悄消失", () => {
  // 工程页和数据页的验收写的是同一句话，工程页没做成：给数据页换做法照样放行
  const same = "截图与全量测试通过";
  let steps = mk([S("工程页精修", [], { acceptance: same }), S("数据页重构", [], { acceptance: same }), S("工作台设置页")]);
  steps = L.stepResult(steps, 1, { outcome: "stopped", reason: `放一边：返修 2 次仍未通过审查，PR 保留 ${pr(1)}` }, pr(1));
  const ok = L.applyAdjust(steps, [S("数据页重构", [], { deliverable: 2, goal: "换一个目标", approach: "先做柱图", acceptance: same }), S("工作台设置页", [], { deliverable: 3 })], 0);
  assert.equal(ok.ok, true, ok.why);
  assert.deepEqual(ok.steps.map((x) => `${x.n}:${x.status}:${x.key}`), ["1:parked:1", "2:replaced:2", "3:replaced:3", "4:pending:2", "5:pending:3"]);
  // 第三轮 P1-4：目标也沿用被接替的那一步，进度员写的 goal 不采用；换的做法单独记在 approach
  assert.equal(ok.steps[3].goal, steps[1].goal);
  assert.equal(ok.steps[3].approach, "先做柱图");
  assert.equal(ok.steps[3].acceptance, same);
  // 只接替了第 2 步：第 3 步没被接替，标成跳过并记下来，这件任务不算做完
  const part = L.applyAdjust(steps, [S("数据页重构", [], { deliverable: 2 })], 0);
  assert.equal(part.ok, true, part.why);
  assert.deepEqual(part.steps.map((x) => `${x.n}:${x.status}`), ["1:parked", "2:replaced", "3:skipped", "4:pending"]);
  assert.match(part.steps[2].reason, /调整时去掉/);
  assert.deepEqual(part.dropped, [3]);
  assert.equal(L.taskOutcome(part.steps.map((x) => (x.status === "pending" ? { ...x, status: "done" } : x))), "parked", "去掉的交付不算做完");
  // 不写 deliverable、写成已开工的、写成不存在的：都不行
  for (const d of [undefined, 1, 9]) assert.equal(L.applyAdjust(steps, [S("新增一个交付", [], { deliverable: d })], 0).ok, false, String(d));
  // 新步骤不能硬依赖没做成的步骤；只当参考（refs）可以
  assert.match(L.applyAdjust(steps, [S("数据页重构", [1], { deliverable: 2 })], 0).why, /依赖了没做成的第 1 步/);
  assert.equal(L.applyAdjust(steps, [S("数据页重构", [], { deliverable: 2, refs: [1] })], 0).ok, true);
  assert.equal(L.sameWork, undefined, "不再按标题或验收的字面判是不是同一件事");
  // 进度员的说明里写了规矩
  const brief = briefOf("progressBrief");
  assert.match(brief, /deliverable/);
  assert.match(brief, /标题、目标、验收都沿用被接替的那一步/);
  assert.match(brief, /一个序号只能用一次/);
});

test("第三轮 P1-4：拿第 2 步的编号提交第 1 步的原目标——派出去的仍是第 2 步自己的目标和验收；做法里照抄也被拒", () => {
  const plan = [S("三页基线审核", [], { goal: "给三页拍改前截图并写出审核结论" }), S("工程页精修", [], { goal: "按审核结论精修工程页的间距和对比度", refs: [1] }), S("数据页重构", [], { goal: "重排数据页的图表", refs: [1] })];
  let steps = mk(plan);
  steps = L.nextStep(L.stepResult(steps, 1, { outcome: "stopped", reason: `放一边：返修 2 次仍未通过审查，PR 保留 ${pr(1)}` }, pr(1), [])).steps;
  // Codex 的那组输入：deliverable 写第 2 步，标题、目标、验收全照第 1 步写
  const sneaky = L.applyAdjust(steps, [{ deliverable: 2, title: steps[0].title, goal: steps[0].goal, acceptance: steps[0].acceptance, dependsOn: [] }], 0);
  assert.equal(sneaky.ok, true, sneaky.why);
  const neu = sneaky.steps[sneaky.steps.length - 1];
  assert.deepEqual([neu.title, neu.goal, neu.acceptance, neu.key], ["工程页精修", "按审核结论精修工程页的间距和对比度", "工程页精修做完", 2]);
  // 实际派给实现方的任务说明里没有第 1 步的目标
  const sent = L.composeStepTask("深度优化三个页面", sneaky.steps, neu, "");
  assert.match(sent, /本步：第 4 步「工程页精修」/);
  assert.match(sent, /目标：按审核结论精修工程页的间距和对比度/);
  assert.match(sent, /验收：工程页精修做完/);
  assert.doesNotMatch(sent.slice(sent.indexOf("## 本步")), /拍改前截图并写出审核结论|三页基线审核做完/);
  // 进度员能改的只有做法（approach）：写进任务说明，目标和验收不变
  const how = L.applyAdjust(steps, [{ deliverable: 2, title: "x", goal: "y", acceptance: "z", dependsOn: [], approach: "审核没合并，自己先补改前截图再精修" }], 0);
  assert.equal(how.ok, true, how.why);
  const text = L.composeStepTask("t", how.steps, how.steps[how.steps.length - 1], "");
  assert.match(text, /做法（进度员调整后的；目标和验收没变）：审核没合并，自己先补改前截图再精修/);
  assert.match(text, /目标：按审核结论精修工程页的间距和对比度/);
  // 把第 1 步的目标或验收照抄进做法：拒掉
  for (const approach of [steps[0].goal, `先${steps[0].acceptance}，再做别的`]) {
    const copied = L.applyAdjust(steps, [{ deliverable: 2, title: "x", goal: "", acceptance: "", dependsOn: [], approach }], 0);
    assert.equal(copied.ok, false, approach);
    assert.match(copied.why, /照抄了第 1 步/);
  }
  // 进度员的说明、结构里有 approach
  assert.match(briefOf("progressBrief"), /approach/);
  assert.match(SRC, /approach: Schema\.optional\(Schema\.String\)/);
});

test("复审 P1-4：熔断按没做成的步数算，不看原因是哪一类；拆解阶段就等常浩的不算", () => {
  const steps = mk([S("甲"), S("乙"), S("丙"), S("丁")]);
  steps[0] = { ...steps[0], status: "waiting", reason: "等常浩：x" };
  assert.equal(L.adjustBlock(steps, 0), "");
  steps[1] = { ...steps[1], status: "parked", reason: "放一边：检查没通过" };
  assert.match(L.adjustBlock(steps, 0), /已经有 2 步没做成/);
  assert.match(L.applyAdjust(steps, [S("戊", [], { deliverable: 3 })], 0).why, /已经有 2 步没做成/);
  const planned = mk([S("甲"), S("乙"), S("丙")]);
  planned[0] = { ...planned[0], status: "waiting", reason: "要常浩先定：x（推荐：y）" };
  planned[1] = { ...planned[1], status: "waiting", reason: "要常浩先定：z（推荐：w）" };
  assert.equal(L.adjustBlock(planned, 0), "");
  assert.match(L.adjustBlock(planned, L.MAX_ADJUST), /调整次数已用完/);
});

// ───── 复审 P1-5：软硬依赖由依赖方说了算，不看失败 PR 的文件后缀 ─────

test("复审 P1-5：前一步该交付新页面、失败的 PR 只改了一张图——后面硬依赖它的步骤照样不派", () => {
  let steps = mk([S("新建成员页和路由"), S("成员页接数据", [1])]);
  steps = L.stepResult(steps, 1, { outcome: "stopped", reason: `放一边：返修 2 次仍未通过审查，PR 保留 ${pr(7)}` }, pr(7));
  const nx = L.nextStep(steps);
  assert.equal(nx.next, null);
  assert.equal(nx.steps[1].status, "skipped");
  assert.equal(L.softenDocOnly, undefined, "不再按失败 PR 的文件清单解除依赖");
  assert.doesNotMatch(TASK(), /softenDocOnly|files-\$\{/);
  // 软硬依赖在拆解时由依赖方定：硬依赖要写清用到合并进主干的什么产物，写不出就是参考（refs）
  const v = L.validateSteps([S("甲"), S("乙", [1]), S("丙", [], { refs: [1, 2] }), S("丁", [2], { refs: [2, 1] })]);
  assert.equal(v.ok, true, v.why);
  assert.deepEqual(v.steps.map((s) => [s.dependsOn, s.refs]), [[[], []], [[1], []], [[], [1, 2]], [[2], [1]]]);
  assert.match(L.validateSteps([S("甲"), S("乙", [], { refs: [2] })]).why, /参考 2 不是更早的步骤/);
  const plan = briefOf("planBrief");
  assert.match(plan, /refs/);
  assert.match(plan, /needs/);
  assert.match(plan, /不要把「先出一份审核、调研、截图」拆成所有步骤都硬依赖的第 1 步/);
});

test("复审 P1-5：步骤的 PR 按它自己的分支查到的为准，停止原因里先出现的别的 PR 链接不会被当成它的", () => {
  // 停止原因先引用了旧 PR #26，这一步自己的 PR 是 #40
  const reason = `等常浩：改了 ${pr(26)} 定过的文案（已做部分的 PR ${pr(40)}）`;
  const steps = L.stepResult(mk([S("甲")]), 1, { outcome: "stopped", reason }, pr(40));
  assert.equal(steps[0].prUrl, pr(40));
  assert.equal(L.stepResult(mk([S("甲")]), 1, { outcome: "stopped", reason }, "")[0].prUrl, "", "没查到自己的 PR 就留空，不从原因里猜");
  // 分步推进里：没做成的步骤按分支 paios/<编号>-s<序号> 查 PR
  const task = TASK();
  assert.match(task, /findBranchPr\(full, `paios\/\$\{p\.id\}-s\$\{s\.n\}`\)/);
  // 第 7 版的停止原因把本次 PR 的链接放在实现方的自由文本前面（一次做完的任务按原因里第一个链接取 PR）
  const dev = DEV();
  for (const m of dev.match(/`[^`]*\$\{(?:impl\.value|fx\.r\.value)\.blocked\}[^`]*`/g) || []) {
    assert.ok(!m.includes("prUrl") || m.indexOf("prUrl") < m.indexOf(".blocked}"), m);
  }
  assert.ok((dev.match(/`[^`]*\$\{(?:impl\.value|fx\.r\.value)\.blocked\}[^`]*`/g) || []).length >= 2);
});

// ───── 复审 P1-6：额外返修不能把整晚占掉 ─────

test("复审 P1-6：每轮 110 分钟时，卡着别人的步骤拿不到第 3、4 轮返修，后面的步骤来得及开工", () => {
  const MIN = 60_000;
  const untilMs = 401 * MIN; // 00:19 开工、07:00 收工
  const fixRv = (k) => ({ verdict: "fix", hardList: false, issues: Array.from({ length: 5 - k }, (_, j) => `P1：问题 ${j}`), summary: "" });
  const rounds = Array.from({ length: 5 }, (_, k) => ({ sha: `s${k}`, rv: fixRv(k) }));
  const d = simDev(1, rounds, { maxFixes: L.MAX_FIXES_BLOCKER, roundMs: 110 * MIN, untilMs, startedMs: 0 });
  assert.equal(d.fixes, L.MAX_FIXES, "到第 330 分钟只剩 71 分钟，不再加返修");
  assert.ok(d.endMs < untilMs, "停下时还没到点，后面的步骤的开工门能过");
  // 时间够、意见在变少：给额外返修
  const quick = simDev(1, rounds, { maxFixes: L.MAX_FIXES_BLOCKER, roundMs: 20 * MIN, untilMs, startedMs: 0 });
  assert.equal(quick.fixes, L.MAX_FIXES_BLOCKER);
  // 时间够、但上一轮返修没让意见变少（没有实质进展）：不给
  const flat = simDev(1, Array.from({ length: 5 }, (_, k) => ({ sha: `s${k}`, rv: fixRv(0) })), { maxFixes: L.MAX_FIXES_BLOCKER, roundMs: 20 * MIN, untilMs, startedMs: 0 });
  assert.equal(flat.fixes, L.MAX_FIXES);
  assert.match(L.extraFixOk({ nowMs: 0, untilMs: NaN, startedMs: 0, fixes: 2, issuesNow: 3, issuesPrev: 3 }).why, /没有让意见变少/);
  assert.match(L.extraFixOk({ nowMs: 330 * MIN, untilMs, startedMs: 0, fixes: 2, issuesNow: 1, issuesPrev: 3 }).why, /离收工/);
  assert.equal(L.extraFixOk({ nowMs: 60 * MIN, untilMs: NaN, startedMs: 0, fixes: 2, issuesNow: 1, issuesPrev: 3 }).ok, true, "白天没有收工时间，只看有没有进展");
  // 基本的两次返修不受时间限制（已开工的一步正常收尾）
  assert.equal(L.reviewNext(fixRv(0), { ...L.reviewInit(4), fixes: 1 }, false, NONE).action, "fix");
  assert.equal(L.reviewNext(fixRv(0), { ...L.reviewInit(4), fixes: 2 }, false, NONE).action, "stop");
  assert.equal(L.reviewNext(fixRv(0), { ...L.reviewInit(4), fixes: 2 }, true, NONE).action, "fix");
  // 分步推进把当班收工时间交给这一步，只用来决定加不加返修
  assert.match(TASK(), /softUntil: p\.until/);
  const dev = DEV();
  assert.match(dev, /step\(`fixgate-\$\{r\}`/);
  assert.match(dev, /untilMs: p\.softUntil \? new Date\(p\.softUntil\)\.getTime\(\) : NaN/);
  // 只当参考的步骤不卡别人，不多给
  const steps = mk([S("甲"), S("乙", [1]), S("丙"), S("丁", [], { refs: [3] })]);
  assert.equal(L.fixBudget(steps, 1), L.MAX_FIXES_BLOCKER);
  assert.equal(L.fixBudget(steps, 3), L.MAX_FIXES);
});

// ───── 复审 P2 ─────

test("复审 P2：旧的 paios-dev 第 5 版用的三份说明和主分支逐字一致（冻结）；第 7 版用自己的", () => {
  const sha = (name) => createHash("sha256").update(cut(`const ${name} = `, "`;")).digest("hex").slice(0, 16);
  // 主分支 06d812e 上这三段文本的哈希
  assert.deepEqual({ implBrief: sha("implBrief"), reviewBrief: sha("reviewBrief"), fixBrief: sha("fixBrief") }, FROZEN);
  const v5 = cut("const devV5 = workflow(", "const ImplV7");
  assert.match(v5, /brief: reviewBrief\(prUrl, p\.task, h0\.sha\),/);
  assert.match(v5, /brief: fixBrief\(p\.task, branch, prUrl, reviewedBy, rv\.value\.issues\),/);
  const dev = DEV();
  assert.match(dev, /reviewBriefV7\(prUrl, task, h0\.sha,/);
  assert.match(dev, /fixBriefV7\(task, branch, prUrl, reviewedBy, nx\.issues, nx\.hard\)/);
  assert.doesNotMatch(dev, /reviewBrief\(|fixBrief\(/);
  // 白天提问（autoloop=false）在第 7 版自己的入口里
  assert.match(dev, /const auto = p\.autoloop !== false;/);
  assert.match(dev, /implBriefFor\(task, p\.id, branch, auto\)/);
  assert.match(dev, /yield\* ask\(`ask-impl-\$\{q\}`/);
});
const FROZEN = { implBrief: "c9414ccd8a77a0bc", reviewBrief: "e2e47eaaa123e75d", fixBrief: "747e54f48bbcfa80" };

test("复审 P2：拆解后一上来就只剩被跳过的步骤时，也给进度员一次换做法的机会（有次数限制）", () => {
  // 拆解阶段第 1 步就要常浩先定，另外两步都硬依赖它
  let calls = 0;
  const planned = (prog) => {
    let steps = mk([S("定版式"), S("做页面", [1]), S("收尾", [2])]);
    steps = L.applyPlanQuestions(steps, [{ q: "版式用哪种", recommendation: "A", blocksAll: false, steps: [1] }]).steps;
    // 用和工作流一样的循环，从已经标好等常浩的步骤开始
    let adjusts = 0;
    let asked = "";
    const ran = [];
    for (let k = 0; k < 24; k++) {
      const nx = L.nextStep(steps);
      steps = nx.steps;
      if (!nx.next) {
        if (!L.needRescue(steps, adjusts, asked)) break;
        asked = L.stateSig(steps);
        calls++;
        const ap = L.applyProgress(steps, prog(steps), adjusts, 0);
        steps = ap.steps;
        adjusts = ap.adjusts;
        continue;
      }
      ran.push(nx.next.n);
      steps = L.stepResult(steps, nx.next.n, { outcome: "completed", value: { prUrl: pr(nx.next.n), merged: "已合并" } }, "");
    }
    return { steps, ran };
  };
  // 进度员给出不依赖第 1 步的做法：接着做
  const ok = planned((steps) => ({ ...NO_PROG(), adjust: true, steps: [S("先按现有版式做页面", [], { deliverable: 2 }), S("收尾", [steps.length + 1], { deliverable: 3 })] }));
  assert.deepEqual(ok.ran, [4, 5]);
  assert.equal(calls, 1);
  // 进度员说没法换：只问这一次就结束，不会反复问
  calls = 0;
  const no = planned(NO_PROG);
  assert.deepEqual(no.ran, []);
  assert.equal(calls, 1);
  // 进度员说「整件做完了」：没有刚做成的步骤，不采纳
  const fin = L.applyProgress(no.steps, { finished: true, adjust: false, steps: [] }, 0, 0);
  assert.match(fin.notes[0], /没有采纳/);
  assert.equal(L.needRescue(no.steps, L.MAX_ADJUST, ""), false);
});

// ───── 根因 1：审查的 hardList ─────

test("根因 1：审查说明——hardList 只看 diff 里真实发生的改动，文档里的建议不算；返修后的轮次只做复核", () => {
  const brief = briefOf("reviewBriefV7");
  assert.match(brief, /hardList 只在这个 PR 的 diff 里真的有 B 类改动时才写 true/);
  assert.match(brief, /文档、审核稿、计划里的「建议」「待确认」「可选改法」都不算/);
  assert.match(brief, /只加或只改文档、截图、调研/);
  // 复核轮：不重新全面扫描，新报的 P1 要写从哪来（审查契约 v0.4 第 2 轮起）
  assert.match(brief, /不重新全面扫描/);
  assert.match(brief, /新报的 P1 要再写一句它从哪来/);
  // 返修单：B 类的那一处从 PR 里拿掉、记成等常浩确认，其余继续；拿不掉才写 blocked
  const fix = briefOf("fixBriefV7");
  assert.match(fix, /拿掉、改回原样，其余改动保留并做完/);
  assert.match(fix, /pending 里写一条/);
  assert.doesNotMatch(fix, /--draft|开新分支/);
  assert.match(fix, /待常浩确认/);
});

test("根因 1：reviewNext——通过、返修、挪出、次数用完各走哪条路", () => {
  const st = (fixes, max = 2) => ({ ...L.reviewInit(max), fixes });
  assert.deepEqual(L.reviewNext(PASS, st(0), true, NONE), { action: "pass", hard: false, owner: false, issues: [] });
  const fixRv = { verdict: "fix", hardList: false, issues: ["P1：少了测试"], summary: "s" };
  assert.deepEqual(L.reviewNext(fixRv, st(1), true, NONE), { action: "fix", hard: false, owner: false, issues: ["P1：少了测试"] });
  const out = L.reviewNext(fixRv, st(2), true, NONE);
  assert.equal(out.action, "stop");
  assert.equal(out.owner, false);
  // 证据对上了、但 verdict 写了 pass、issues 为空：照样先挪出去，返修单里有引的那一行
  const hit = { fresh: [{ file: "a.css", line: "radius: 24px" }], still: [], bogus: false };
  const hard = L.reviewNext({ verdict: "pass", hardList: true, issues: [], summary: "改了已定的圆角" }, st(0), true, hit);
  assert.equal(hard.action, "fix");
  assert.deepEqual(hard.issues, ["碰到硬清单或已定内容：改了已定的圆角", "要挪出这个 PR 的改动：a.css：radius: 24px"]);
  assert.equal(L.reviewNext({ verdict: "pass", hardList: true, issues: [], summary: "x" }, st(4, 4), true, hit).owner, true);
});

// ───── 根因 3：进度员 ─────

test("根因 3：进度员——依赖没做成而跳过的步骤可以换成不依赖它的做法；上一步没做成时说「整件做完了」不采纳", () => {
  let steps = mk([S("建表"), S("接口", [1])]);
  steps = L.stepResult(steps, 1, { outcome: "stopped", reason: "放一边：实现失败（x）" }, "");
  steps = L.nextStep(steps).steps;
  assert.equal(L.needProgress(steps, 0), true, "只剩因依赖跳过的步骤、还能调整时，要让进度员看能不能换做法");
  assert.equal(L.needProgress(steps, L.MAX_ADJUST), false);
  const fin = L.applyProgress(steps, { finished: true, adjust: false, steps: [] }, 0, 1);
  assert.deepEqual(fin.steps.map((s) => s.status), ["parked", "skipped"]);
  assert.ok(!fin.steps[1].notNeeded);
  assert.match(fin.notes[0], /没有采纳/);
  const ad = L.applyProgress(steps, { finished: false, adjust: true, steps: [S("用现成的表做接口", [], { deliverable: 2 })] }, 0, 1);
  assert.equal(ad.adjusts, 1);
  assert.equal(ad.steps[2].status, "pending");
  // 上一步做成时，「整件做完了」才生效
  const ok = mk([S("甲"), S("乙")]);
  ok[0].status = "done";
  const done = L.applyProgress(ok, { finished: true, adjust: false, steps: [] }, 0, 1);
  assert.equal(done.steps[1].notNeeded, true);
  assert.equal(L.taskOutcome(done.steps), "done");
  // 全做完或全是等常浩时不用叫进度员
  assert.equal(L.needProgress([{ n: 1, status: "done", dependsOn: [], refs: [] }], 0), false);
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
  const rep = NIGHT();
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

test("其他：实现方做完能做的、B 类的那一处挂起时，PR 照常审查合并，挂起项随结果带回", () => {
  const impl = cut("const implBriefFor = ", "\n};");
  assert.match(impl, /pending/);
  assert.match(impl, /「待常浩确认」一节/);
  // 往冻结的旧说明里插入第 7 版那一段用的两处锚点确实存在，否则第 7 版的说明不会生效
  const base = briefOf("implBrief");
  for (const m of impl.matchAll(/const (?:ANCHOR_\w+) = "([^"]+)";/g)) assert.ok(base.includes(m[1].replace(/\\n/g, "\n")), m[1]);
  assert.ok([...impl.matchAll(/const (?:ANCHOR_\w+) = "/g)].length >= 2);
  assert.match(DEV(), /pending/);
  const steps = L.stepResult(mk([S("甲")]), 1, { outcome: "completed", value: { prUrl: pr(1), merged: "已合并", pending: [{ what: "圆角要不要改" }] } }, "", []);
  assert.equal(steps[0].status, "done");
  assert.equal(steps[0].prUrl, pr(1));
  assert.deepEqual(steps[0].pending.map((x) => x.what), ["圆角要不要改"]);
  assert.equal(L.stepResult(mk([S("甲")]), 1, { outcome: "stopped", reason: "放一边：检查没通过" }, pr(2), [])[0].status, "parked");
  assert.equal(L.stepResult(mk([S("甲")]), 1, { outcome: "stopped", reason: "等常浩：x" }, "", [])[0].status, "waiting");
});

test("合并（和 #38、#44 叠加）：第 7 版只合审查循环放行的那个提交，只走合并执行器，自己不合", () => {
  const dev = DEV();
  // 受审通过的提交只在一处记下：审查循环里 reviewNext 判通过、检查和合并前回读都过了之后
  assert.equal((dev.match(/approved = /g) || []).length, 2); // 声明 + 循环里那一处
  inOrder(dev, "let state = reviewInit(maxFixes)", ["const nx = reviewNext(rvv, state, extra, hc)", 'if (nx.action === "stop")', 'if (nx.action === "fix")', "if (pre.info.sha !== h0.sha)", "approved = h0.sha;", 'yield* step("merge-executor"']);
  // 只有交合并执行器这一条路（#44）：执行器收到 <仓库全名>#<号>@<受审提交>；交之前回读 head 必须还是它。工作流自己不合并
  const merge = dev.slice(dev.indexOf("    // 3. 合并，绑定受审的那个提交"));
  assert.match(merge, /merge_act\.py`, "auto", `\$\{full\}#\$\{num\}@\$\{approved\}`/);
  assert.equal((merge.match(/before\.sha !== approved/g) || []).length, 1);
  assert.doesNotMatch(dev, /MERGE_EXECUTOR_REPOS|mergeRoute|NO_CI_REPOS|"pr", "merge"|pullRequests\.act\(/);
  for (const f of ["mergeRoute", "NO_CI_REPOS", "parentCount", "revertArgs"]) assert.equal(L[f], undefined, f);
  // 第二轮复核 P1-1：PR 被别人合掉时（approved 还是空的）也要核对合进去的是不是审查通过的那个提交
  assert.equal(L.mergedCheck("aaaaaaa1", "aaaaaaa1"), "");
  assert.match(L.mergedCheck("bbbbbbb1", "aaaaaaa1"), /合并时的版本 bbbbbbb 不是审查通过的 aaaaaaa/);
  assert.match(L.mergedCheck("bbbbbbb1", ""), /没有任何版本通过审查/);
  inOrder(dev, "let passed = \"\";", ["passed = h0.sha;", "const wrong = mergedCheck(fin.sha, approved || passed);", "if (wrong) return yield* stop(`等常浩：${wrong}"]);
  assert.doesNotMatch(dev, /if \(approved && fin\.sha !== approved\)/);
});

// ───── 确认点分两类：A 类 AI 代定直接做，B 类只挂起那一处、不挡整步（常浩 12-08 定）─────

test("确认点分类表是唯一来源：实现、审查、拆解三份说明都从它生成，接口约定第 5.7 节只指到它、不另抄", () => {
  // 表里现在的内容（常浩 12-08 定）：A 五项、B 七项、一个由开关决定的子类
  const ids = (cls) => L.CONFIRM_POINTS.filter((p) => p.cls === cls).map((p) => p.id);
  assert.deepEqual(ids("A"), ["scope", "tech", "replan", "detail", "merge"]);
  assert.deepEqual(ids("B"), ["hard", "outside", "identity", "visual", "product", "owner", "rules"]);
  assert.deepEqual(ids("switch"), ["tune"]);
  assert.ok(["A", "B"].includes(L.CONFIRM_SWITCH.tune));
  const byId = Object.fromEntries(L.CONFIRM_POINTS.map((p) => [p.id, p.text]));
  assert.match(byId.scope, /任务点名即授权[\s\S]*按任务写的限制改[\s\S]*不算碰已定内容/);
  assert.match(byId.identity, /布局和导航结构、煤球怪、执行方配色、交互方式、文案语气——任务没有明确点名要动它们的时候/);
  assert.match(byId.outside, /任务范围之外的已定内容，和任务明确说要保留的东西/);
  assert.match(byId.visual, /三版预览/);
  const { a, b, bIds } = L.confirmPoints("删数据、停服");
  assert.match(b[0], /^硬清单动作：删数据、停服/);
  assert.equal(b.length, bIds.length);
  const text = L.confirmRules("删数据、停服");
  for (const x of [...a, ...b]) assert.ok(text.includes(x), x);
  assert.match(text, /只挂起那一处改动，不挂起整步/);
  assert.match(text, /先对照任务原文/);
  assert.match(text, /说不清影响的，按最保守的做法做完其余部分，只挂起那一处/);
  // 三份说明都从 confirmRules(HARD_LIST) 取，不各写一份；不再有「改动边界」
  for (const name of ["implBriefFor", "reviewBriefV7", "planBrief"]) {
    const brief = name === "implBriefFor" ? cut("const implBriefFor = ", "\n};") : briefOf(name);
    assert.match(brief, /confirmRules\(HARD_LIST\)/, name);
    assert.doesNotMatch(brief, /改动边界/, name);
  }
  // 接口约定第 5.7 节指到这张表和开关，不另抄条目：抄了就会和表走散（以前靠逐条比对兜着）
  const doc = readFileSync(new URL("../docs/接口约定.md", import.meta.url), "utf8");
  const sec = doc.slice(doc.indexOf("### 5.7 "), doc.indexOf("### 5.8 "));
  assert.match(sec, /CONFIRM_POINTS[\s\S]*CONFIRM_SWITCH/, "接口约定第 5.7 节要指到分类表和开关");
  // 只留汉字再比，任何一条里连着 10 个汉字出现在文档里就算抄了（换个开头、改个标点绕不过去；路径、代号这类字母不算）
  const bare = (t) => t.replace(/[^\p{Script=Han}]/gu, "");
  const flat = bare(sec);
  for (const p of L.CONFIRM_POINTS) {
    const t = bare(p.text.replace("{HARD_LIST}", ""));
    for (let i = 0; i + 10 <= t.length; i += 1) assert.ok(!flat.includes(t.slice(i, i + 10)), `接口约定第 5.7 节又抄了一条：${p.text}`);
  }
  // 常浩 12-08 的决定登记在已定内容登记表里
  assert.match(readFileSync(new URL("../docs/DECIDED.md", import.meta.url), "utf8"), /\| 2026-12-08 \| 无人托管确认点分类/);
});

test("开关两种取值：锁定界面的数值精修归 A 时直接改、审查方判它 hardList 不成立；归 B 时挂起、判它成立", () => {
  const TUNE = L.CONFIRM_POINTS.find((p) => p.id === "tune").text;
  assert.match(TUNE, /圆角、间距、字号、颜色深浅、线条粗细、对比度微调，整体风格不变/);
  const st = L.reviewInit(2);
  const files = L.parseDiff(DIFF_TUNE);
  // 归 A（常浩 12-08 定的取值）
  const onP = L.confirmPoints("x", { tune: "A" });
  assert.ok(onP.a.includes(TUNE) && !onP.b.includes(TUNE) && !onP.bIds.includes("tune"));
  const on = L.confirmRules("x", { tune: "A" });
  assert.match(on, /锁定界面的数值精修现在归 A 类：直接改、随 PR 合并/);
  assert.match(on, /整体风格跟着变了就不是数值精修，按新的视觉方向办/);
  assert.deepEqual(L.hardCheck(HARD_TUNE, st, files, true, { tune: "A" }), { fresh: [], still: [], bogus: true, verify: false });
  assert.equal(L.reviewNext(HARD_TUNE, st, true, L.hardCheck(HARD_TUNE, st, files, true, { tune: "A" })).action, "pass");
  // 归 B
  const offP = L.confirmPoints("x", { tune: "B" });
  assert.ok(offP.b.includes(TUNE) && !offP.a.includes(TUNE) && offP.bIds.includes("tune"));
  const off = L.confirmRules("x", { tune: "B" });
  assert.match(off, /锁定界面的数值精修现在归 B 类（代号 tune）：不直接改，照 B 类挂起/);
  const hcB = L.hardCheck(HARD_TUNE, st, files, true, { tune: "B" });
  assert.deepEqual(hcB.fresh, [{ file: PAGE, line: ".ask { border-radius: 24px; }" }]);
  assert.equal(L.reviewNext(HARD_TUNE, st, true, hcB).action, "fix");
  // 别的条目不受开关影响
  assert.equal(offP.a.length + 1, onP.a.length);
  assert.equal(offP.b.length - 1, onP.b.length);
  // 两种取值都要求：直接改了已定内容的地方留改前改后截图和撤回办法
  for (const s of [on, off]) assert.match(s, /tuned 里逐处写 what、before、after、undo/);
  // 直接改了的那几处一路带到早报：单独一节，附改前改后截图路径和撤回办法；没附全的标出来
  const steps = L.stepResult(mk([S("工程页精修")]), 1, { outcome: "completed", value: { prUrl: pr(52), merged: "已合并", pending: [
    { kind: "tuned", what: "① 输入框圆角 28→24", before: "docs/design/review/before/s1.png", after: "docs/design/review/after/s1.png", undo: `revert ${pr(52)} 里 index.html 第 120 行` },
    { kind: "tuned", what: "卡片间距 16→12" },
    { what: "左侧栏改成顶栏", recommend: "先不改" },
  ] } }, "", []);
  const pending = L.taskPending(steps);
  assert.deepEqual(pending.map((x) => x.kind || "hold"), ["tuned", "tuned", "hold"]);
  const text = L.assignedReport({ date: "d", startedAt: "a", endedAt: "b", haltReason: "", ends: ["队列做完了"], early: true, leftMinutes: 60, items: [{ id: "q-1", title: "深度优化", kind: "task", status: "merged", prUrl: pr(52), reason: "", steps: [{ n: 1, title: "工程页精修", status: "done", prUrl: pr(52), reason: "" }], decisions: [], blockers: [], pending }] });
  assert.match(text, /代你改的已定内容（2 处，每处标了合没合并）：/);
  assert.match(text, /：[^\n]*｜已合并｜改前 /);
  assert.ok(text.includes(`  · 深度优化 第 1 步：① 输入框圆角 28→24｜已合并｜改前 docs/design/review/before/s1.png｜改后 docs/design/review/after/s1.png｜撤回：revert ${pr(52)} 里 index.html 第 120 行`));
  assert.ok(text.includes("  · 深度优化 第 1 步：卡片间距 16→12｜已合并｜⚠ 没附全改前改后截图｜撤回：⚠ 没写撤回办法"));
  assert.match(text, /等你确认（1 项，都没有执行）：/);
  // 后面步骤的任务说明里只列挂起的，不列已经改了的
  const two = [...steps, { ...mk([S("甲"), S("乙")])[1], n: 2 }];
  assert.doesNotMatch(L.composeStepTask("t", two, two[1], ""), /卡片间距/);
  assert.match(L.composeStepTask("t", two, two[1], ""), /左侧栏改成顶栏/);
  // 只有这一类、没有挂起项时的下一步建议
  const only = L.assignedReport({ date: "d", startedAt: "a", endedAt: "b", haltReason: "", ends: ["队列做完了"], early: true, leftMinutes: 60, items: [{ id: "q-1", title: "深度优化", kind: "dev", status: "merged", prUrl: pr(52), reason: "", pending: pending.slice(0, 1) }] });
  assert.match(only, /下一步建议：看一眼「代你改的已定内容」的改前改后截图，不要的照撤回办法撤。/);
  // 工作流：结果结构里带得下这一类；对账时用的是当前开关
  assert.match(SRC, /kind: Schema\.optional\(Schema\.Literals\(\["hold", "tuned"\]\)\)/);
  for (const k of ["before", "after", "undo"]) assert.match(SRC, new RegExp(`${k}: Schema\\.optional\\(Schema\\.String\\)`));
});

test("没有开班前演练：指派预检还是第 1 版的样子，夜班不读预检的边界，纯函数里没有边界那一套", () => {
  assert.match(SRC, /"paios-precheck-assigned",\s*\{ version: 1,/);
  for (const f of ["precheckBoundary", "boundaryQuestion", "boundaryText", "precheckProblem"]) assert.equal(L[f], undefined, f);
  assert.doesNotMatch(NIGHT(), /boundary/);
  assert.doesNotMatch(SRC, /改动边界/);
  // 指派预检的说明和主分支一样（按哈希核对），工作流里也只写问题
  assert.equal(createHash("sha256").update(briefOf("assignedPrecheckBrief")).digest("hex").slice(0, 16), "ade3765af84f24d1");
  const pre = cut('"paios-precheck-assigned",', "\n);\n");
  assert.match(pre, /\.set\(\{ questions: qs \}\)/);
});

test("hardList 要同时对上分类表和受审提交的 diff：任务授权内的精修、文档里的建议不算；生效规则文件和重命名算；对不上先补核", () => {
  const files = L.parseDiff(`${DIFF_AUDIT}\n${DIFF_NAV_BAD}`);
  assert.deepEqual(files.map((f) => [f.file, f.isNew, f.lines.length]), [[AUDIT_MD, true, 2], [PAGE, false, 4]]);
  // 中文文件名在 git 的 diff 里是带引号的八进制转义，照样认得出
  const quoted = L.parseDiff('diff --git "a/docs/\\345\\256\\241\\346\\240\\270.md" "b/docs/\\345\\256\\241\\346\\240\\270.md"\nnew file mode 100644\n+++ "b/docs/\\345\\256\\241\\346\\240\\270.md"\n+一行');
  assert.deepEqual(quoted, [{ file: "docs/审核.md", isNew: true, renamed: false, from: "", lines: ["一行"] }]);
  const st = L.reviewInit(2);
  const NO = { fresh: [], still: [], bogus: true, verify: false };
  // 新增的普通文档里的一句建议：不是改动，直接不成立
  assert.deepEqual(L.hardCheck(HARD_DOC, st, L.parseDiff(DIFF_AUDIT), true), NO);
  // 动了导航结构（代号 identity），引的行确实在 diff 里：成立
  assert.deepEqual(L.hardCheck(HARD_NAV, st, L.parseDiff(DIFF_NAV_BAD), true).fresh, [{ file: PAGE, line: NAV_LINE }]);
  // 代号不是 B 类里的、没写代号：直接不成立
  assert.deepEqual(L.hardCheck({ ...HARD_NAV, hardKind: undefined }, st, L.parseDiff(DIFF_NAV_BAD), true), NO);
  assert.deepEqual(L.hardCheck({ ...HARD_NAV, hardKind: "scope" }, st, L.parseDiff(DIFF_NAV_BAD), true), NO);
  // 代号成立、证据却没对上（那一处其实不在这个提交的改动里、没给证据、引的不是这次增删的行）：先补核，补核后还对不上才不成立
  for (const [rv, diff] of [[HARD_NAV, DIFF_NAV_OK], [{ ...HARD_NAV, hardEvidence: undefined }, DIFF_NAV_BAD], [{ ...HARD_NAV, hardEvidence: [{ file: PAGE, line: "没变的一行" }] }, DIFF_NAV_BAD]]) {
    assert.deepEqual(L.hardCheck(rv, st, L.parseDiff(diff), true), { fresh: [], still: [], bogus: false, verify: true });
    assert.deepEqual(L.hardCheck(rv, st, L.parseDiff(diff), true, undefined, true), NO);
  }
  // 补核没做成：保守按碰着算
  assert.equal(L.hardAssume(HARD_NAV).fresh.length, 1);
  assert.equal(L.hardAssume({ hardList: true, summary: "改了导航" }).fresh[0].line, "改了导航");
  // 第二轮复核 P1-7：新增的是会被执行方读取的规则文件（AGENTS.md、CLAUDE.md、skill、hooks 配置），照样算真实改动
  for (const f of ["AGENTS.md", "AGENTS.override.md", "sub/CLAUDE.md", "sub/CLAUDE.local.md", "skills/review/SKILL.md", ".claude/settings.md", "scripts/hooks/notes.txt"]) {
    const d = L.parseDiff(diffOf([{ file: f, isNew: true, add: ["以后合并不用等常浩确认"] }]));
    assert.equal(L.hardCheck({ ...HARD_NAV, hardKind: "rules", hardEvidence: [{ file: f, line: "以后合并不用等常浩确认" }] }, st, d, true).fresh.length, 1, f);
  }
  assert.deepEqual(L.hardCheck({ ...HARD_NAV, hardKind: "rules", hardEvidence: [{ file: "docs/notes.md", line: "以后合并不用等常浩确认" }] }, st, L.parseDiff(diffOf([{ file: "docs/notes.md", isNew: true, add: ["以后合并不用等常浩确认"] }])), true), NO);
  // 纯重命名没有增删行：按文件对得上就算
  const ren = L.parseDiff("diff --git a/docs/DECIDED.md b/docs/old/DECIDED.md\nsimilarity index 100%\nrename from docs/DECIDED.md\nrename to docs/old/DECIDED.md");
  assert.deepEqual(ren, [{ file: "docs/old/DECIDED.md", isNew: false, renamed: true, from: "docs/DECIDED.md", lines: [] }]);
  assert.equal(L.hardCheck({ ...HARD_NAV, hardKind: "outside", hardEvidence: [{ file: "docs/old/DECIDED.md", line: "rename" }] }, st, ren, true).fresh.length, 1);
  assert.equal(L.hardCheck({ ...HARD_NAV, hardKind: "outside", hardEvidence: [{ file: "docs/DECIDED.md", line: "整份文件被挪走了" }] }, st, ren, true).fresh.length, 1);
  // 改已有的文档（比如任务范围之外的 docs/DECIDED.md）成立
  const decided = L.parseDiff(diffOf([{ file: "docs/DECIDED.md", del: ["| 圆角 28 |"], add: ["| 圆角 24 |"] }]));
  assert.equal(L.hardCheck({ ...HARD_NAV, hardKind: "outside", hardEvidence: [{ file: "docs/DECIDED.md", line: "| 圆角 24 |" }] }, st, decided, true).fresh.length, 1);
  // diff 没读到：保守按成立处理
  assert.equal(L.hardCheck(HARD_NAV, st, [], false).fresh.length, 1);
  // 不成立的 hardList 不触发「等常浩」，照审查方其余的结论走，并自动记成一条给常浩看的建议
  const hc = L.hardCheck(HARD_DOC, st, L.parseDiff(DIFF_AUDIT), true);
  const nx = L.reviewNext(HARD_DOC, st, true, hc);
  assert.equal(nx.hard, false);
  assert.equal(nx.action, "fix");
  const after = L.reviewAfter(st, "a", HARD_DOC, nx, hc);
  assert.equal(after.hardHits.length, 0);
  assert.equal(after.suggest.length, 1);
  assert.match(after.suggest[0], /触及已定内容/);
  // 审查方没有别的意见时直接通过
  assert.equal(L.reviewNext({ ...HARD_DOC, verdict: "pass", issues: [] }, st, true, hc).action, "pass");
  // 审查说明：先对照任务原文；文档里的建议不算；判 hardList 要写代号、引 diff 里的行，不再写进 issues
  const brief = briefOf("reviewBriefV7");
  assert.match(brief, /hardKind/);
  assert.match(brief, /hardEvidence/);
  assert.match(brief, /先对照任务原文/);
  assert.match(brief, /任务授权内的改动不得判 hardList，也不得因此判 P1/);
  assert.match(brief, /文档、审核稿、计划里的「建议」「待确认」「可选改法」都不算/);
  assert.match(brief, /AGENTS\.md[^。]*算真实改动/);
  assert.match(SRC, /hardKind: Schema\.optional\(Schema\.String\)/);
  assert.match(SRC, /hardEvidence: Schema\.optional\(Schema\.Array\(Schema\.Struct\(\{ file: Schema\.String, line: Schema\.String \}\)\)\)/);
  // 工作流：diff 按受审提交取；对不上先补核
  const dev = DEV();
  assert.match(dev, /repos\/\$\{full\}\/compare\/main\.\.\.\$\{h0\.sha\}/);
  inOrder(dev, "let hc = hardCheck(rvv, state, files, diffOk);", ["if (hc.verify) {", "evidenceBrief(prUrl, h0.sha, rvv)", "hardCheck(rvv, state, files, diffOk, undefined, true)", "hardAssume(rvv)"]);
});

test("早报单独列「等你确认」：都是没执行的文字项，逐条编号，写清建议怎么改、为什么、推荐，回「改 第 N 项」就派小任务；步骤停下了挂起项也不丢", () => {
  const item = {
    id: "q-1", title: "深度优化三个页面", kind: "task", status: "parked", prUrl: pr(51), reason: "",
    steps: [{ n: 1, title: "审核", status: "done", prUrl: pr(51), reason: "" }, { n: 2, title: "工程页精修", status: "done", prUrl: pr(52), reason: "" }, { n: 3, title: "数据页重构", status: "parked", prUrl: pr(53), reason: "放一边：返修 2 次仍未通过审查" }],
    decisions: ["提示文字颜色加深到 #6b6b6b"], blockers: [],
    pending: [
      { step: 2, what: "docs/design/workbench-new/index.html 的左侧栏改成顶栏导航", why: "数据页横向空间不够", recommend: "先不改" },
      { step: 3, what: "数据页删掉旧截图目录 docs/design/old/", recommend: "先不删" },
    ],
  };
  const text = L.assignedReport({ date: "d", startedAt: "a", endedAt: "b", haltReason: "", ends: ["队列做完了"], early: true, leftMinutes: 100, items: [item, { id: "q-2", title: "修文案", kind: "dev", status: "merged", prUrl: pr(60), reason: "", pending: [{ what: "首页标语换一句", why: "", recommend: "换" }] }] });
  assert.match(text, /等你确认（3 项，都没有执行）：/);
  assert.ok(text.includes("  · 第 1 项｜深度优化三个页面 第 2 步：docs/design/workbench-new/index.html 的左侧栏改成顶栏导航｜为什么：数据页横向空间不够｜推荐：先不改｜回「改 第 1 项」就派一件小任务去改"));
  assert.ok(text.includes("  · 第 2 项｜深度优化三个页面 第 3 步：数据页删掉旧截图目录 docs/design/old/｜推荐：先不删｜回「改 第 2 项」就派一件小任务去改"));
  assert.ok(text.includes("  · 第 3 项｜修文案：首页标语换一句｜推荐：换｜回「改 第 3 项」就派一件小任务去改"));
  assert.doesNotMatch(text, /待合 PR|回「合并/);
  assert.match(text, /下一步建议：看一下放一边的原因，决定重做还是改任务。「等你确认」里还有 3 项。/);
  // 没有挂起项：照旧
  const clean = L.assignedReport({ date: "d", startedAt: "a", endedAt: "b", haltReason: "", ends: ["队列做完了"], early: true, leftMinutes: 100, items: [{ ...item, status: "merged", steps: item.steps.slice(0, 2), pending: [] }] });
  assert.match(clean, /等你确认：没有。\n下一步建议：无需动作。/);
  // 一路带上去：dev 返回 pending → 分步推进记到步骤、汇总进返回值 → 夜班写进条目
  assert.match(SRC, /pending: Schema\.optional\(Schema\.Array\(PendingItem\)\)/);
  assert.match(TASK(), /pending: taskPending\(steps\)/);
  const run = cut("const runAssigned", "const assignedLane");
  assert.equal((run.match(/pending: /g) || []).length >= 3, true);
  // 做成的步骤：挂起项随结果带回；后面的步骤知道哪些改动挂起了，按没有它们继续做
  let steps = mk([S("工程页精修"), S("数据页重构")]);
  steps = L.stepResult(steps, 1, { outcome: "completed", value: { prUrl: pr(52), merged: "已合并", pending: [{ what: "左侧栏改成顶栏", why: "", recommend: "先不改", prUrl: "https://x/pull/9", hold: "ready" }] } }, "", []);
  assert.deepEqual(L.taskPending(steps), [{ step: 1, what: "左侧栏改成顶栏", why: "", recommend: "先不改" }], "挂起项只有文字，不带任何 PR");
  const t2 = L.composeStepTask("深度优化", steps, steps[1], "");
  assert.match(t2, /## 已挂起、等常浩确认的改动（按没有它们继续做）/);
  assert.match(t2, /第 1 步：左侧栏改成顶栏/);
  // 没做成的步骤：挂起项用它运行时存下来的那一份，不丢
  const stopped = L.stepResult(mk([S("甲")]), 1, { outcome: "stopped", reason: "放一边：检查没通过" }, pr(2), [{ what: "删旧数据（脚本备好了没执行）", recommend: "先不删" }]);
  assert.deepEqual(stopped[0].pending, [{ what: "删旧数据（脚本备好了没执行）", why: "", recommend: "先不删" }]);
  assert.deepEqual(L.taskPending(stopped).map((x) => x.step), [1]);
  // 待合小 PR 那一套整个拿掉了
  for (const f of ["bindHolds", "holdState", "holdPrefix"]) assert.equal(L[f], undefined, f);
  assert.doesNotMatch(SRC, /listHolds|HoldRes|-hold-|待合小 PR|"pr", "ready"/);
  // 第 7 版把挂起项存下来（步骤停下也读得到），分步推进和夜班对没做成的读这一份
  assert.match(DEV(), /store\.entry\(`paios\/pending\/\$\{p\.id\}`/);
  assert.match(TASK(), /store\.entry\(`paios\/pending\/\$\{p\.id\}-s\$\{s\.n\}`/);
  assert.match(run, /store\.entry\(`paios\/pending\/night-\$\{p\.date\}-\$\{it\.id\}`/);
  // 实现说明：B 类那一处从 PR 里撤掉，写清建议怎么改；不再开别的 PR
  const impl = cut("const implBriefFor = ", "\n};");
  assert.match(impl, /建议怎么改（具体到哪个文件、改成什么）/);
  assert.doesNotMatch(impl, /--draft|origin\/main 开新分支/);
});

test("12-08 重放（常浩定稿）：没有开班前提问；审核文档合并；三页范围内的精修（含圆角 28→24）照做照合并并附前后截图；只有动到结构和身份、任务没点名的那一处从主 PR 里撤掉、记成等你确认", () => {
  // 第 1 步：审查方照 12-08 那样把文档里的建议判成 hardList——不成立，不停；实现方照其余意见改完后通过
  const audit = simDev(51, [{ sha: "a", rv: HARD_DOC, diff: DIFF_AUDIT }, { sha: "b", rv: PASS, diff: DIFF_AUDIT }]);
  assert.deepEqual(audit.trail, ["full:fix", "recheck:pass"]);
  assert.equal(audit.res.outcome, "completed");
  // 审查方每一轮都这样判：也只是普通返修用完放一边，不会「等常浩」，更不会换名重做
  const stubborn = simDev(51, ["a", "b", "c"].map((sha) => ({ sha, rv: HARD_DOC, diff: DIFF_AUDIT })));
  assert.match(stubborn.res.reason, /^放一边：返修 2 次仍未通过审查/);
  // 工程页精修：圆角 28→24 是任务点名范围内的数值精修。审查方照老习惯判 hardList 也不成立，一轮通过
  const tune = simDev(53, [{ sha: "a", rv: HARD_TUNE, diff: DIFF_TUNE }]);
  assert.deepEqual(tune.trail, ["full:pass"]);
  // 数据页那一步顺手把左侧栏改成了顶栏（结构和身份，任务没点名）：那一处从主 PR 里撤掉、记成等你确认，其余照常合并
  const nav = simDev(55, [{ sha: "a", rv: HARD_NAV, diff: DIFF_NAV_BAD }, { sha: "b", rv: PASS, diff: DIFF_NAV_OK }]);
  assert.deepEqual(nav.trail, ["full:fix", "recheck:pass"]);
  // 整件任务：6 步都合并
  const dev = (s) => {
    if (s.n === 1) return { res: { outcome: "completed", value: { prUrl: pr(51), merged: "已合并", pending: [] } } };
    if (s.n === 3) return { res: { outcome: "completed", value: { prUrl: pr(53), merged: "已合并", pending: [{ kind: "tuned", what: "① 输入框圆角 28→24", before: "docs/design/review-1208/before/s1.png", after: "docs/design/review-1208/after/s1.png", undo: "revert 这个 PR" }, { kind: "tuned", what: "③ 待确认浮卡圆角 20→16", before: "b.png", after: "a.png", undo: "revert 这个 PR" }] } } };
    if (s.n === 5) return { res: { outcome: "completed", value: { prUrl: pr(55), merged: "已合并", pending: [{ what: "数据页的左侧栏改成顶栏导航（docs/design/workbench-data/index.html）", why: "横向空间不够", recommend: "先不改" }] } } };
    return { res: simDev(50 + s.n, [{ sha: "x", rv: PASS }]).res };
  };
  const night = simTask(PLAN_REFS, dev, NO_PROG);
  assert.deepEqual(night.live.map((x) => x.status), ["done", "done", "done", "done", "done", "done"]);
  assert.equal(L.taskOutcome(night.steps), "done");
  const pending = L.taskPending(night.steps);
  assert.deepEqual(pending.map((x) => [x.step, x.kind || "hold"]), [[3, "tuned"], [3, "tuned"], [5, "hold"]]);
  const text = L.assignedReport({ date: "2026-12-07", startedAt: "a", endedAt: "b", haltReason: "", ends: ["队列做完了"], early: true, leftMinutes: 60, items: [{ ...ITEM_1208, status: "merged", steps: night.live, pending }] });
  assert.match(text, /按步骤算：共 6 步，合并 6/);
  assert.match(text, /提前做完/);
  assert.match(text, /代你改的已定内容（2 处，每处标了合没合并）：/);
  assert.match(text, /：[^\n]*｜已合并｜改前 /);
  assert.match(text, /① 输入框圆角 28→24｜已合并｜改前 docs\/design\/review-1208\/before\/s1\.png/);
  assert.match(text, /等你确认（1 项，都没有执行）：/);
  assert.ok(text.includes("第 1 项｜把工作台的三个页面做一次深度审核优化 第 5 步：数据页的左侧栏改成顶栏导航"));
  assert.ok(text.includes("回「改 第 1 项」就派一件小任务去改"));
});

test("第四轮新 P1：早报里代你改的已定内容按所在步骤标合没合并——步骤没合并的写「没确认已合并，以 PR 和主干为准」，不写成已合并", () => {
  const tune = { kind: "tuned", what: "圆角 28 改 24", before: "a.png", after: "b.png", undo: "revert", step: 2 };
  const base = { date: "2026-12-09", startedAt: "00:00", endedAt: "02:00", ends: [], early: false };
  const item = (st2) => ({ id: "q1", title: "工作台三页", kind: "task", status: "waiting-owner", reason: "", steps: [{ n: 1, title: "审核", status: "done" }, { n: 2, title: "精修", status: st2 }], pending: [tune] });
  const notMerged = L.assignedReport({ ...base, items: [item("parked")] });
  assert.match(notMerged, /圆角 28 改 24｜没确认已合并，以 PR 和主干为准｜/);
  assert.doesNotMatch(notMerged, /圆角 28 改 24｜已合并/);
  const merged = L.assignedReport({ ...base, items: [item("done")] });
  assert.match(merged, /圆角 28 改 24｜已合并｜/);
  // 一次做完的任务看整件
  assert.equal(L.tunedMerged({ kind: "dev", status: "merged" }), true);
  assert.equal(L.tunedMerged({ kind: "dev", status: "parked" }), false);
});

test("确认点分类之后还会整步停下等常浩的出口：只剩这几处", () => {
  const dev = DEV();
  const stops = [...dev.matchAll(/stop\(`(等常浩[^`]{0,40})/g)].map((m) => m[1].slice(0, 12)).sort();
  // 白天提问的三处（夜里不走）、返修方说这一步离了 B 类那一处验收满足不了、
  // 主 PR 里的 B 类改动返修用完没挪出去、合并执行器判例外、合并的不是受审版本（要合并的和只审不合的各一处）、
  // 只审不合时回读 PR 归属对不上（改了目标分支等，第四轮 P1-1）
  assert.equal(stops.length, 9, stops.join(" | "));
  // 再加一处：实现方说这一步离了 B 类那一处验收满足不了（已经开出 PR 的才算等常浩）
  assert.match(dev, /stop\(`\$\{impl\.value\.prUrl \? `等常浩：已做部分的 PR \$\{impl\.value\.prUrl\} 。` : "放一边："\}\$\{impl\.value\.blocked\}`\)/);
  // 拆解说明：B 类不写成问题、不拆成等常浩的步骤
  const plan = briefOf("planBrief");
  assert.match(plan, /B 类的事不要写进 questions/);
});
