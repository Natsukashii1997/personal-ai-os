// 防空转：12-08 夜里「整晚空转、0 合并」的重放和每个根因的回归测试（docs/LESSONS.md L-07）。
// 12-08 的序列：第 1 步（改前截图 + 审核文档）被审查判成 hardList 直接停 → 进度员把同一步换名重建 3 次 → 真正改页面的步骤全跳过 → 早报写「提前做完」。
// 证据：~/Library/Application Support/personal-ai-os/reports/2026-12-07.json、evidence/2026-12-08-night-acceptance.md、PR #39～#42。
// 「复审」开头的用例是 PR #43 第一轮独立复审（Codex，受审 362c52a）指出的 6 条 P1、3 条 P2 的回归测试。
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
const DEV = () => cut('const dev = workflow(\n  "paios-dev",', "// ───────────────────────── paios-night ─────────────────────────");
const TASK = () => cut('const taskWf = workflow(', "// ───────────────────────── paios-precheck-assigned");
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
// 12-08 审查方的结论：页面代码没改，只是审核文档里写了「建议把 28px 圆角改 24px」，却判了 hardList
const HARD = { verdict: "fix", hardList: true, issues: ["P1：审核.md:92 把已定 28px 圆角改 24px 列入可执行改法"], summary: "触及已定内容：页面代码未改" };
const PASS = { verdict: "pass", hardList: false, issues: [], summary: "通过" };
const PASS_RETRACTED = { ...PASS, hardResolved: "retracted" };

// 和 workflows/paios.ts 里 paios-dev 第 7 版审查循环同一套纯函数、同一个顺序：
// reviewMode →（返修没推提交就 unchangedReview，否则审查）→ 要额外返修时 extraFixOk → reviewNext → reviewAfter；通过后 head 又变了走 reviewRestart
// rounds: [{ sha, rv, then? }]，rv 是审查方在这个提交上给的结论，then 是「审查通过后、合并前 head 又变成了什么」
function simDev(n, rounds, o = {}) {
  let state = L.reviewInit(o.maxFixes ?? L.MAX_FIXES);
  const trail = [];
  let now = o.startedMs ?? 0;
  for (const round of rounds) {
    now += o.roundMs ?? 0;
    const mode = L.reviewMode(state, round.sha);
    const rv = mode === "unchanged" ? L.unchangedReview(state) : round.rv;
    const pre = L.reviewNext(rv, state, true);
    let extra = true;
    if (pre.action === "fix" && state.fixes >= L.MAX_FIXES) {
      extra = L.extraFixOk({ nowMs: now, untilMs: o.untilMs ?? NaN, startedMs: o.startedMs ?? 0, fixes: state.fixes, issuesNow: pre.issues.length, issuesPrev: state.lastIssues.length }).ok;
    }
    const nx = L.reviewNext(rv, state, extra);
    trail.push(`${mode}:${nx.action}`);
    if (nx.action === "pass") {
      if (round.then) { state = L.reviewRestart(state); continue; }
      return { res: { outcome: "completed", value: { prUrl: pr(n), merged: "已合并" } }, trail, fixes: state.fixes, merged: round.sha, endMs: now };
    }
    if (nx.action === "stop") {
      const reason = nx.owner ? HARD_REASON(n) : `放一边：返修 ${state.fixes} 次仍未通过审查，PR 保留 ${pr(n)}。最后一轮意见：${nx.issues.join("；")}`;
      return { res: { outcome: "stopped", reason }, trail, fixes: state.fixes, merged: "", endMs: now };
    }
    state = L.reviewAfter(state, round.sha, rv, nx);
  }
  throw new Error(`审查结论不够用：${trail.join(" ")}`);
}
// 和 paios-task 第 2 版的循环同一套纯函数、同一个顺序：
// nextStep →（没有能做的：needRescue → applyProgress）→ 做一步（fixBudget、stepResult）→ nextStep → needProgress → applyProgress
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
    steps = L.stepResult(steps, s.n, d.res, d.prUrl ?? "");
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
  inOrder(TASK(), "for (let k = 0;", ["nextStep(steps)", "needRescue(steps, adjusts, asked)", "stateSig(steps)", "askProgress(k, 0)", "fixBudget(steps, s.n)", "stepResult(steps, s.n, res, own)", "nextStep(steps).steps", "needProgress(steps, adjusts)", "stateSig(steps)", "askProgress(k, s.n)"]);
  inOrder(TASK(), "const askProgress = ", ["applyProgress(steps, pg.r.value, adjusts, lastN)", "steps = ap.steps", "adjusts = ap.adjusts", "for (let k = 0;"]);
  inOrder(DEV(), "let state = reviewInit(maxFixes)", ["reviewMode(state, h0.sha)", "unchangedReview(state)", "reviewNext(rvv, state, true)", "extraFixOk(", "reviewNext(rvv, state, extra)", "reviewAfter(state, h0.sha, rvv, nx)", "reviewRestart(state)", "reviewRestart(state)"]);
});

// ───── 12-08 重放 ─────

test("12-08 重放 ①：审查把文档里的建议判成 hardList——先让实现方在原 PR 上撤掉那部分，不再直接停", () => {
  const st = L.reviewInit(L.MAX_FIXES);
  const first = L.reviewNext(HARD, st, true);
  assert.equal(first.action, "fix");
  assert.equal(first.hard, true);
  assert.ok(first.issues.some((x) => x.includes("28px")), "撤回的返修单要带上审查方指出的那一处");
  // 撤掉后审查方确认已撤 → 这一步合并
  const ok = simDev(39, [{ sha: "a", rv: HARD }, { sha: "b", rv: PASS_RETRACTED }]);
  assert.deepEqual(ok.trail, ["full:fix", "recheck:pass"]);
  assert.equal(ok.res.outcome, "completed");
  // 返修次数用完审查方仍判 hardList，才等常浩
  const stuck = simDev(39, [{ sha: "a", rv: HARD }, { sha: "b", rv: HARD }, { sha: "c", rv: HARD }]);
  assert.deepEqual(stuck.trail, ["full:fix", "recheck:fix", "recheck:stop"]);
  assert.match(stuck.res.reason, /^等常浩/);
  // 工作流里不再有「hardList 为 true 就直接停」
  assert.doesNotMatch(DEV(), /if \(rv\.value\.hardList\) return yield\* stop/);
});

test("12-08 重放 ②：进度员把没做成的第 1 步换个名字重建——三次都被拒，原计划不动", () => {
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
    // 占用第 2 步的名额、实际重做第 1 步（验收和第 1 步一样）：不行
    assert.match(L.applyAdjust(steps, [S(title, [], { deliverable: 2, acceptance: steps[0].acceptance })], i).why, /重做[^。]*第 1 步/);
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

test("12-08 重放 ⑤：同样的任务从头走一遍——审核那一步最多做一遍，不再换名重做", () => {
  // 进度员每次都想把第 1 步换名重建（那一晚的做法，外加两种变着法子的写法）
  const redoProg = () => {
    let i = 0;
    return (_s, steps) => {
      const failed = steps.find((x) => x.status === "waiting" && x.title === AUDIT);
      if (!failed || i >= 3) return NO_PROG();
      const open = steps.filter((x) => x.status === "pending" || x.status === "skipped").map((x) => x.n);
      const tries = [
        [S(REDO_TITLES[0]), S(PAGES[0], [steps.length + 1])],
        [S(REDO_TITLES[1], [], { deliverable: 1 })],
        [S(REDO_TITLES[2], [], { deliverable: open[0], acceptance: failed.acceptance })],
      ];
      return { ...NO_PROG(), adjust: true, steps: tries[i++] };
    };
  };
  // 审查方每一轮都把文档里的建议判成 hardList；改页面的步骤一次过
  const dev = (s, _steps, budget) => {
    if (s.title.startsWith(AUDIT)) {
      const d = simDev(39, Array.from({ length: budget + 1 }, (_, i) => ({ sha: `s${i}`, rv: HARD })), { maxFixes: budget });
      return { res: d.res, prUrl: pr(39) };
    }
    return { res: simDev(50 + s.n, [{ sha: "x", rv: PASS }]).res, prUrl: pr(50 + s.n) };
  };
  // A. 照新的拆解说明（审核是参考材料）：审核那一步等常浩，后面 5 步全做
  const a = simTask(PLAN_REFS, dev, redoProg());
  assert.deepEqual(a.ran, [1, 2, 3, 4, 5, 6], "审核那一步只做一遍，后面五步都做了");
  assert.deepEqual(a.live.map((x) => x.status), ["waiting", "done", "done", "done", "done", "done"]);
  assert.equal(a.adjusts, 0, "重做同一步的调整一次都没生效");
  assert.equal(a.notes.filter((n) => /被拒/.test(n)).length, 3);
  const text = L.assignedReport({ date: "2026-12-07", startedAt: "a", endedAt: "b", haltReason: "", ends: ["队列做完了"], early: true, leftMinutes: 90, items: [{ ...ITEM_1208, steps: a.live }] });
  assert.match(text, /按步骤算：共 6 步，合并 5，等你 1/);
  assert.match(text, /提前收工/);
  assert.doesNotMatch(text, /提前做完|没有产出/);
  // B. 最坏情况（拆解员坚持 5 步都硬依赖审核）：审核只做一遍就停，不会再有 4 个重复 PR；早报第一行说没有产出
  const b = simTask(PLAN_HARD, dev, redoProg());
  assert.deepEqual(b.ran, [1], "没做成的那一步不会被换名重做");
  assert.deepEqual(b.live.map((x) => x.status), ["waiting", "skipped", "skipped", "skipped", "skipped", "skipped"]);
  const worst = L.assignedReport({ date: "d", startedAt: "a", endedAt: "b", haltReason: "", ends: ["队列做完了"], early: true, leftMinutes: 300, items: [{ ...ITEM_1208, steps: b.live }] });
  assert.match(worst.split("\n")[0], /^⚠ 这一晚没有产出/);
  // C. 一般情况：审查方只在第一轮误判，实现方撤掉、审查方确认已撤——一路做完
  const c = simTask(PLAN_HARD, (s) => ({ res: simDev(60 + s.n, s.n === 1 ? [{ sha: "a", rv: HARD }, { sha: "b", rv: PASS_RETRACTED }] : [{ sha: "a", rv: PASS }]).res, prUrl: pr(60 + s.n) }), NO_PROG);
  assert.deepEqual(c.live.map((x) => x.status), ["done", "done", "done", "done", "done", "done"]);
  assert.equal(L.taskOutcome(c.steps), "done");
});

// ───── 复审 P1-1：判过 hardList 的改动，没被确认撤掉就不能合并 ─────

test("复审 P1-1：返修没有推任何提交，就算审查方这一轮给通过，也不会按原提交合并", () => {
  // 第一轮在提交 a 上判 hardList；返修后 head 还是 a：不再派审查，直接按「还在」处理，用完返修等常浩
  const d = simDev(39, [{ sha: "a", rv: HARD }, { sha: "a", rv: PASS }, { sha: "a", rv: PASS }]);
  assert.deepEqual(d.trail, ["full:fix", "unchanged:fix", "unchanged:stop"]);
  assert.equal(d.merged, "");
  assert.match(d.res.reason, /^等常浩/);
  // 普通返修没推提交也一样：上一轮的意见原样算没改，不会凭空通过
  const plain = simDev(40, [{ sha: "a", rv: { verdict: "fix", hardList: false, issues: ["P1：少了测试"], summary: "" } }, { sha: "a", rv: PASS }, { sha: "a", rv: PASS }]);
  assert.deepEqual(plain.trail, ["full:fix", "unchanged:fix", "unchanged:stop"]);
  assert.match(plain.res.reason, /^放一边：返修 2 次仍未通过审查/);
});

test("复审 P1-1：判过 hardList 之后，审查方不明确写「已撤掉」或「当时判错了」就不算通过", () => {
  let state = L.reviewInit(2);
  state = L.reviewAfter(state, "a", HARD, L.reviewNext(HARD, state, true));
  assert.equal(state.hardHits.length, 1);
  assert.ok(state.hardHits[0].includes("28px"), "命中的证据原样留着");
  // 普通的 pass（没回答 hardResolved）：不通过，继续按碰到已定内容返修
  const vague = L.reviewNext(PASS, state, true);
  assert.equal(vague.action, "fix");
  assert.equal(vague.hard, true);
  assert.ok(vague.issues.some((x) => /没有明确确认/.test(x) && x.includes("28px")));
  assert.equal(L.reviewNext({ ...PASS, hardResolved: "still" }, state, true).action, "fix");
  // 明确确认已撤掉，或独立核对后撤销误判：通过
  assert.equal(L.reviewNext({ ...PASS, hardResolved: "retracted" }, state, true).action, "pass");
  assert.equal(L.reviewNext({ ...PASS, hardResolved: "misjudged" }, state, true).action, "pass");
  // 说撤掉了却同时又判 hardList：按还在算
  assert.equal(L.reviewNext({ ...HARD, hardResolved: "retracted" }, state, true).hard, true);
  // 审查说明里有这一节；第 7 版的结果结构里有 hardResolved
  const brief = briefOf("reviewBriefV7");
  assert.match(brief, /hardResolved/);
  assert.match(brief, /retracted/);
  assert.match(brief, /misjudged/);
  assert.match(SRC, /const ReviewV7 = Schema\.Struct\(\{[^\n]*hardResolved: Schema\.optional\(Schema\.Literals\(\["retracted", "misjudged", "still"\]\)\)/);
  assert.match(DEV(), /returns: ReviewV7,/);
});

test("复审 P1-1：返修通过后、合并前又有人推了新提交——新提交做完整审查，之前的 hardList 命中还要再确认一遍", () => {
  // a 判 hardList → 返修成 b，确认已撤、通过 → 合并前 head 变成 c
  const rounds = [{ sha: "a", rv: HARD }, { sha: "b", rv: PASS_RETRACTED, then: "c" }];
  // c 上审查方只给了普通通过（没回答之前的命中）：不合并
  const lazy = simDev(39, [...rounds, { sha: "c", rv: PASS }, { sha: "d", rv: PASS }, { sha: "e", rv: PASS }]);
  assert.deepEqual(lazy.trail.slice(0, 3), ["full:fix", "recheck:pass", "full:fix"], "新提交走完整审查，不是带着旧意见的局部复核");
  assert.equal(lazy.merged, "");
  // c 上完整审查并确认之前的命中没被带回来：合并的是 c
  const good = simDev(39, [...rounds, { sha: "c", rv: PASS_RETRACTED }]);
  assert.deepEqual(good.trail, ["full:fix", "recheck:pass", "full:pass"]);
  assert.equal(good.merged, "c");
  // 复核轮只在紧跟返修的那一轮；说明里要求看上一轮受审提交之后的全部改动
  const st = L.reviewAfter(L.reviewInit(2), "a", HARD, L.reviewNext(HARD, L.reviewInit(2), true));
  assert.equal(L.reviewMode(st, "b"), "recheck");
  assert.equal(L.reviewMode(L.reviewRestart(st), "b"), "full");
  assert.equal(L.reviewRestart(st).hardHits.length, 1, "重新审查不会丢掉之前的命中");
  assert.match(briefOf("reviewBriefV7"), /git diff \$\{opts\.prevSha\}\.\.\$\{sha\}/);
});

// ───── 复审 P1-2：常浩确认的边界和夜班执行的边界是同一份 ─────

test("复审 P1-2：预检判的「可以直接做」只作参考，已定内容的例外只认常浩对具体改动的答复", () => {
  // 预检员自相矛盾：一边列了「不动 28px 圆角」，一边把「圆角改成 24px」判成可以直接做
  const b = L.precheckBoundary({
    actions: [{ what: "把 ① 输入框圆角改成 24px", verdict: "free", ref: "" }, { what: "重排 ④ 报告", verdict: "free", ref: "" }],
    locked: ["① 输入框圆角 28px（DECIDED 12-06 首页）"],
  });
  const text = L.boundaryText(b);
  assert.match(text, /预检判断不碰已定内容的动作（只作参考[^）]*以「不动」为准/);
  assert.ok(text.indexOf("不动") < text.indexOf("只作参考"));
  assert.doesNotMatch(text, /可以直接做：/);
  // 三方的说明都不把「预检说可以做」当成放开已定内容的依据
  for (const name of ["reviewBriefV7", "implBriefFor", "planBrief"]) {
    const brief = name === "implBriefFor" ? cut("const implBriefFor = ", "\n};") : briefOf(name);
    assert.doesNotMatch(brief, /可以直接做的不算/, name);
    assert.match(brief, /改动边界/, name);
  }
  assert.match(briefOf("reviewBriefV7"), /只有「常浩睡前答复」里对具体改动写了可以改的才算放开/);
  // 合成给常浩看的那条问题把不动的每一项都写全（不截断、不省略），他确认的就是夜班守的
  const many = L.precheckBoundary({ actions: [{ what: "精修", verdict: "free", ref: "" }], locked: Array.from({ length: 12 }, (_, i) => `已定内容第 ${i + 1} 条，${"很长的说明".repeat(15)}`) });
  const q = L.boundaryQuestion(many);
  for (const item of many.locked) assert.ok(q.q.includes(item));
  // 夜班读的是开班时写进队列项的那一份，不读预检键（预检重跑会改写它）
  const run = cut("const runAssigned", "const assignedLane");
  assert.doesNotMatch(run, /paios\/precheck\//);
  assert.match(NIGHT(), /boundary: boundaryText\(value\.boundary\)/);
  assert.match(run, /it\.boundary/);
});

// ───── 复审 P1-3：预检没产出、或常浩同意今晚不做，都不派发 ─────

test("复审 P1-3：预检员一个主要动作都没列，算预检没做成；「今晚不做」是结构化的决定", () => {
  assert.match(L.precheckProblem({ actions: [], locked: [], questions: [] }), /没有列出任何主要动作/);
  assert.match(L.precheckProblem({ actions: [{ what: "  ", verdict: "free" }], locked: [] }), /没有列出任何主要动作/);
  assert.equal(L.precheckProblem({ actions: [{ what: "修错字", verdict: "free" }], locked: [] }), "");
  const pre = cut('"paios-precheck-assigned",', "\n);\n");
  inOrder(pre, "tryAgents(`pc-${i}`", ["precheckProblem(r.r.value)", "return yield* stop(`预检没做成", "precheckBoundary(r.r.value)"]);
  // 三个动作都做不了：推荐是从今晚队列移除，问题带 drop 标记，工作台按推荐答就真的移除
  const none = L.precheckBoundary({ actions: ["改输入框", "改侧栏", "换主视觉"].map((what, i) => ({ what, verdict: i < 2 ? "locked" : "owner", ref: "" })), locked: [] });
  const q = L.boundaryQuestion(none);
  assert.equal(q.drop, true);
  assert.match(q.recommendation, /从今晚队列移除/);
  // 还有能做的：不是「不做」
  const some = L.precheckBoundary({ actions: [{ what: "改输入框", verdict: "locked", ref: "" }, { what: "修错字", verdict: "free", ref: "" }], locked: [] });
  assert.ok(!L.boundaryQuestion(some).drop);
});

// ───── 复审 P1-4：调整只能改还没开工的交付，不靠标题认 ─────

test("复审 P1-4：目标和验收一样、只改标题的重做，换三种失败原因也派不出第二遍", () => {
  // 复审给的反例：同一件事因为等常浩、审查没过、检查没过各失败一次，旧规则下派了 1、3、5、7 四步
  const reasons = ["等常浩：要删旧数据", `放一边：返修 2 次仍未通过审查，PR 保留 ${pr(2)}`, `放一边：检查没通过，PR 保留 ${pr(3)}`];
  let i = 0;
  const dev = () => ({ res: { outcome: "stopped", reason: reasons[i++ % 3] }, prUrl: pr(i) });
  const clone = (_s, steps) => {
    const first = steps[0];
    const open = steps.filter((x) => x.status === "pending" || x.status === "skipped").map((x) => x.n);
    return { ...NO_PROG(), adjust: true, steps: [{ title: `迁移数据（第 ${steps.length} 版）`, goal: first.goal, acceptance: first.acceptance, dependsOn: [], deliverable: open[0] }] };
  };
  const exact = simTask([S("迁移数据", [], { goal: "把旧表迁到新表" }), S("收尾", [1])], dev, clone);
  assert.deepEqual(exact.ran, [1], "验收一样的重做一遍都派不出去");
  // 变着法子改了验收的写法：最多多做一步，第二步失败后不管原因是哪一类都不再调整
  const evade = (_s, steps) => {
    const open = steps.filter((x) => x.status === "pending" || x.status === "skipped").map((x) => x.n);
    return { ...NO_PROG(), adjust: true, steps: [S(`换个说法再迁一次 ${steps.length}`, [], { deliverable: open[0] }), S(`收尾 ${steps.length}`, [steps.length + 1], { deliverable: open[open.length - 1] })] };
  };
  i = 0;
  const e = simTask([S("迁移数据"), S("收尾", [1]), S("写说明", [2])], dev, evade);
  assert.ok(e.ran.length <= 2, `最多派两步，实际派了 ${e.ran.join("、")}`);
  assert.match(L.adjustBlock(e.steps, 0), /已经有 2 步没做成/);
});

test("复审 P1-4：标题只差括号里的字的两个不同交付不会被当成同一件事；调整只能接替还没开工的交付", () => {
  let steps = mk([S("工作台数据页（筛选条）"), S("工作台数据页（图表）"), S("工作台设置页")]);
  steps = L.stepResult(steps, 1, { outcome: "stopped", reason: `放一边：返修 2 次仍未通过审查，PR 保留 ${pr(1)}` }, pr(1));
  // 改第 2 步的做法（标题仍是「工作台数据页（图表）」），第 3 步原样带上
  const ok = L.applyAdjust(steps, [S("工作台数据页（图表）", [], { deliverable: 2, goal: "先做柱图" }), S("工作台设置页", [], { deliverable: 3 })], 0);
  assert.equal(ok.ok, true, ok.why);
  assert.deepEqual(ok.steps.map((x) => `${x.n}:${x.status}:${x.key}`), ["1:parked:1", "2:replaced:2", "3:replaced:3", "4:pending:2", "5:pending:3"]);
  // 一个交付可以拆成两步；没被接替的交付不会悄悄消失，标成跳过并记下来
  const split = L.applyAdjust(steps, [S("图表：柱图", [], { deliverable: 2 }), S("图表：折线", [], { deliverable: 2 })], 0);
  assert.equal(split.ok, true, split.why);
  assert.deepEqual(split.steps.map((x) => `${x.n}:${x.status}`), ["1:parked", "2:replaced", "3:skipped", "4:pending", "5:pending"]);
  assert.match(split.steps[2].reason, /调整时去掉/);
  assert.deepEqual(split.dropped, [3]);
  assert.equal(L.taskOutcome(split.steps.map((x) => (x.status === "pending" ? { ...x, status: "done" } : x))), "parked", "去掉的交付不算做完");
  // 不写 deliverable、写成已开工的、写成不存在的：都不行
  for (const d of [undefined, 1, 9]) assert.equal(L.applyAdjust(steps, [S("新增一个交付", [], { deliverable: d })], 0).ok, false, String(d));
  // 新步骤不能硬依赖没做成的步骤；只当参考（refs）可以
  assert.match(L.applyAdjust(steps, [S("图表二", [1], { deliverable: 2 })], 0).why, /依赖了没做成的第 1 步/);
  assert.equal(L.applyAdjust(steps, [S("图表二", [], { deliverable: 2, refs: [1] })], 0).ok, true);
  assert.equal(L.sameWork, undefined, "不再按标题字面判是不是同一件事");
  // 进度员的说明里写了规矩
  const brief = briefOf("progressBrief");
  assert.match(brief, /deliverable/);
  assert.match(brief, /不能换个名字重做/);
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
  assert.equal(L.reviewNext(fixRv(0), { ...L.reviewInit(4), fixes: 1 }, false).action, "fix");
  assert.equal(L.reviewNext(fixRv(0), { ...L.reviewInit(4), fixes: 2 }, false).action, "stop");
  assert.equal(L.reviewNext(fixRv(0), { ...L.reviewInit(4), fixes: 2 }, true).action, "fix");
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

test("复审 P2：一次做完的任务合并了、但有留给常浩定的事——早报的「卡在哪」和下一步建议都提到它", () => {
  const item = { id: "q-1", title: "精修设置页", kind: "dev", status: "merged", prUrl: pr(9), reason: "", deferred: "圆角要不要从 28 改 24" };
  const text = L.assignedReport({ date: "d", startedAt: "a", endedAt: "b", haltReason: "", ends: ["队列做完了"], early: true, leftMinutes: 100, items: [item] });
  assert.match(text, /卡在哪：\n {2}· 精修设置页：已合并，留给你定：圆角要不要从 28 改 24/);
  assert.match(text, /下一步建议：看一下「卡在哪」里留给你定的事。/);
  assert.doesNotMatch(text, /无需动作/);
  // 没有留下的事时照旧
  assert.match(L.assignedReport({ date: "d", startedAt: "a", endedAt: "b", haltReason: "", ends: ["队列做完了"], early: true, leftMinutes: 100, items: [{ ...item, deferred: "" }] }), /卡在哪：没有。\n下一步建议：无需动作。/);
  // 夜班把它单独放在条目的 deferred 里，不混进 reason
  assert.match(cut("const runAssigned", "const assignedLane"), /deferred: v\.deferred \?\? ""/);
});

// ───── 根因 1：审查的 hardList ─────

test("根因 1：审查说明——hardList 只看 diff 里真实发生的改动，文档里的建议不算；返修后的轮次只做复核", () => {
  const brief = briefOf("reviewBriefV7");
  assert.match(brief, /hardList：只有 diff 里真的发生了才写 true/);
  assert.match(brief, /文档、审核稿、计划里的「建议」「待确认」「可选改法」都不算/);
  assert.match(brief, /只加或只改文档、截图、调研/);
  // 复核轮：不重新全面扫描，新报的 P1 要写从哪来（审查契约 v0.4 第 2 轮起）
  assert.match(brief, /不重新全面扫描/);
  assert.match(brief, /新报的 P1 要再写一句它从哪来/);
  // 返修单：碰到已定内容的先撤掉，其余继续；撤不掉才写 blocked
  const fix = briefOf("fixBriefV7");
  assert.match(fix, /撤掉、改回原样，其余改动保留并做完/);
  assert.match(fix, /待常浩确认/);
});

test("根因 1：reviewNext——通过、返修、撤回、次数用完各走哪条路", () => {
  const st = (fixes, max = 2) => ({ ...L.reviewInit(max), fixes });
  assert.deepEqual(L.reviewNext(PASS, st(0), true), { action: "pass", hard: false, owner: false, issues: [] });
  const fixRv = { verdict: "fix", hardList: false, issues: ["P1：少了测试"], summary: "s" };
  assert.deepEqual(L.reviewNext(fixRv, st(1), true), { action: "fix", hard: false, owner: false, issues: ["P1：少了测试"] });
  const out = L.reviewNext(fixRv, st(2), true);
  assert.equal(out.action, "stop");
  assert.equal(out.owner, false);
  // hardList 为 true 但 verdict 写了 pass、issues 为空：照样先撤回，理由取 summary
  const hard = L.reviewNext({ verdict: "pass", hardList: true, issues: [], summary: "改了已定的圆角" }, st(0), true);
  assert.equal(hard.action, "fix");
  assert.deepEqual(hard.issues, ["碰到硬清单或已定内容：改了已定的圆角"]);
  assert.equal(L.reviewNext({ verdict: "pass", hardList: true, issues: [], summary: "x" }, st(4, 4), true).owner, true);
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

// ───── 根因 4：开班前的演练 ─────

test("根因 4：预检把任务对照已定内容分成参考可做、不动、要你定；大半做不了时开班前就说", () => {
  const some = L.precheckBoundary({
    actions: [
      { what: "精修工程页间距和对比度", verdict: "free", ref: "" },
      { what: "重排 ④ 报告", verdict: "free" },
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
  // 大半做不了：问题以 ⚠ 开头，写明几项里有几项做不了
  const most = L.precheckBoundary({ actions: [{ what: "重做首页输入框", verdict: "locked", ref: "" }, { what: "换主视觉", verdict: "owner", ref: "" }, { what: "修错字", verdict: "free", ref: "" }], locked: [] });
  assert.equal(most.conflict, true);
  assert.match(L.boundaryQuestion(most).q, /^⚠ 这件任务照现在的规则夜里大半做不了：3 项主要动作里有 2 项/);
  // 没碰到已定内容：不出问题，也不往任务里加边界
  const free = L.precheckBoundary({ actions: [{ what: "修错字", verdict: "free", ref: "" }], locked: [] });
  assert.equal(L.boundaryQuestion(free), null);
  assert.equal(L.boundaryText(free), "");
  assert.equal(L.boundaryText(null), "");
  // 预检工作流：边界写进预检键，合成的问题排最前
  const pre = cut('"paios-precheck-assigned",', "\n);\n");
  assert.match(pre, /const bq = boundaryQuestion\(b\)/);
  assert.match(pre, /questions: bq \? \[bq, \.\.\.r\.r\.value\.questions\] : r\.r\.value\.questions, boundary: b/);
  assert.match(briefOf("assignedPrecheckBrief"), /演练/);
  assert.match(briefOf("assignedPrecheckBrief"), /逐条写到具体对象和数值/);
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

test("其他：实现方做完能做的、只剩一件要常浩定的事时，PR 照常审查合并，那件事写进报告", () => {
  const impl = cut("const implBriefFor = ", "\n};");
  assert.match(impl, /deferred/);
  assert.match(impl, /待常浩确认/);
  // 往冻结的旧说明里插入第 7 版那一段用的两处锚点确实存在，否则第 7 版的说明不会生效
  const base = briefOf("implBrief");
  for (const m of impl.matchAll(/const (?:ANCHOR_\w+) = "([^"]+)";/g)) assert.ok(base.includes(m[1].replace(/\\n/g, "\n")), m[1]);
  assert.ok([...impl.matchAll(/const (?:ANCHOR_\w+) = "/g)].length >= 2);
  assert.match(DEV(), /deferred/);
  const steps = L.stepResult(mk([S("甲")]), 1, { outcome: "completed", value: { prUrl: pr(1), merged: "已合并", deferred: "圆角要不要改" } }, "");
  assert.equal(steps[0].status, "done");
  assert.equal(steps[0].prUrl, pr(1));
  assert.equal(steps[0].deferred, "圆角要不要改");
  assert.equal(L.stepResult(mk([S("甲")]), 1, { outcome: "stopped", reason: "放一边：检查没通过" }, pr(2))[0].status, "parked");
  assert.equal(L.stepResult(mk([S("甲")]), 1, { outcome: "stopped", reason: "等常浩：x" }, "")[0].status, "waiting");
});

test("合并（和 #38 叠加）：第 7 版只合审查循环放行的那个提交，走合并执行器（没有 CI 的仓库自己合）时都绑定它", () => {
  const dev = DEV();
  // 受审通过的提交只在一处记下：审查循环里 reviewNext 判通过、检查和合并前回读都过了之后
  assert.equal((dev.match(/approved = /g) || []).length, 2); // 声明 + 循环里那一处
  inOrder(dev, "let state = reviewInit(maxFixes)", ["const nx = reviewNext(rvv, state, extra)", 'if (nx.action === "stop")', 'if (nx.action === "fix")', "if (pre.info.sha !== h0.sha)", "approved = h0.sha;", 'if (mergeRoute(full) === "executor")']);
  // 两条合并路都按这个提交合：执行器收到 <仓库全名>#<号>@<受审提交>，自己合的用 --match-head-commit；合之前回读 head 必须还是它
  const merge = dev.slice(dev.indexOf("    // 3. 合并，绑定受审的那个提交"));
  assert.match(merge, /merge_act\.py`, "auto", `\$\{full\}#\$\{num\}@\$\{approved\}`/);
  assert.match(merge, /"pr", "merge", prUrl, "--squash", "--match-head-commit", approved\]/);
  assert.equal((merge.match(/before\.sha !== approved/g) || []).length, 2);
  assert.doesNotMatch(dev, /MERGE_EXECUTOR_REPOS/);
  assert.equal(L.mergeRoute("Natsukashii1997/personal-ai-os"), "executor");
});
