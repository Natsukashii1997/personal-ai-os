// Personal AI OS 的工作流（施工方案第 3、5 节；数据位置见 docs/接口约定.md）
//   paios-dev        一件事：实现 → 审查 → 合并（额度用完自动换家；执行方没开 PR 由流程补开）
//   paios-night      夜班：按队列和「可以交给 AI」的待办取活，同时 2 件，到点或没活结束，出报告、私发飞书
//   paios-night-tick 每 5 分钟看一次夜班开关，开着且今晚还没开班就开一班
import { execFile, spawn } from "node:child_process";
import { homedir } from "node:os";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const { workflow, agent, step, stop, skip, title, tags, invoke, start, runs, store, every, Tick, pullRequests } = T3;

const HOME = homedir();
const WORK = `${HOME}/Documents/ChatGPT/个人/work`;
const DATA = `${HOME}/Library/Application Support/personal-ai-os`;

// 各家默认（常浩 2026-12-01 定）
const MODELS = {
  claude: { instanceId: "claudeAgent", model: "claude-opus-5-5", options: [{ id: "effort", value: "high" }] },
  codex: { instanceId: "codex", model: "gpt-6.2-sol", options: [{ id: "reasoningEffort", value: "max" }] },
  antigravity: { instanceId: "antigravity", model: "gemini-4-neon" },
};
type Who = "claude" | "codex" | "antigravity";
const WHO = Schema.Literals(["claude", "codex", "antigravity"]);
const IMPL_FALLBACK: Record<Who, Who> = { claude: "antigravity", antigravity: "claude", codex: "claude" };
const REVIEW_ORDER: Who[] = ["codex", "claude", "antigravity"];
// 旧体系合并执行器覆盖的仓库（digital-twin hermes/scripts/merge_rules.json 的 act.repos）
const MERGE_EXECUTOR_REPOS = ["digital-twin", "agent-kit", "my-skills", "github-tidings", "trainee-hub", "niuma-home", "digiworld"];
// 硬清单（常浩 2026-12-02 放开例外后只保留按动作的这几项）
const HARD_LIST = "删数据、停服、花钱、对外发消息（常浩之外有人会收到的都算）、新建或轮换密钥、把不公开的改成公开、写真实业务数据";
// 不在硬清单、但全局规则仍要常浩本人定的：遇到也停
const OWNER_ONLY = "要定新的视觉方向（整体风格或主视觉，需要出三版让常浩挑）、要改常浩定过或验收过的东西（先查仓库的 docs/DECIDED.md）、要改产品方向（目标用户、定位、收费方式、核心业务流程）";

// T3 服务进程的 PATH 不一定有 Homebrew 和 nvm，常用命令写绝对路径
const BIN: Record<string, string> = { gh: "/opt/homebrew/bin/gh", git: "/usr/bin/git", caffeinate: "/usr/bin/caffeinate" };
const DT = `${HOME}/Library/Application Support/DigitalTwin`;
const sh = (cmd: string, args: string[], timeout = 300_000) =>
  Effect.tryPromise(() => new Promise<{ code: number; out: string }>((resolve) => {
    execFile(BIN[cmd] ?? cmd, args, { timeout, maxBuffer: 16 << 20 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as any).code === "number" ? (err as any).code : 1) : 0;
      resolve({ code, out: `${stdout}${err ? stderr : ""}` });
    });
  }));
const ShOut = Schema.Struct({ code: Schema.Number, out: Schema.String });

// 北京时间
const bj = (d: Date) => new Date(d.getTime() + 8 * 3600_000).toISOString().replace("T", " ").slice(0, 16);
// 夜班日期：北京时间往前推 12 小时那天（凌晨开的班算前一晚）
const nightDate = (d: Date) => new Date(d.getTime() + 8 * 3600_000 - 12 * 3600_000).toISOString().slice(0, 10);

// ───────────────────────── paios-dev ─────────────────────────

const Impl = Schema.Struct({ prUrl: Schema.String, summary: Schema.String, blocked: Schema.String });
const Review = Schema.Struct({ verdict: Schema.Literals(["pass", "fix"]), issues: Schema.Array(Schema.String), summary: Schema.String });

const implBrief = (task: string, id: string, branch: string) => `你在一个独立的 git worktree 里，基于 origin/main。完成下面的任务，开一个 PR，交回结果。没有人会回答你的问题：不要提问、不要等确认，按下面的规则自己判断。

## 任务
${task}

## 做法
1. 先读仓库根目录的 AGENTS.md（有的话）和它导航表里与任务相关的文件，按仓库约定做；改动前搜一遍同类写法，一并处理。
2. 新建分支 ${branch}（已存在就切过去，接着做）。
3. 做完跑项目的全量测试（AGENTS.md 或 package.json 里写的那条），不通过就修到通过。
4. 提交（提交说明用中文，正文最后写一行「同类：……」说明搜同类的结果）。推送前 git fetch origin 并 rebase 到最新的 origin/main，有冲突就解决、重跑测试。git push -u origin ${branch}（rebase 后用 --force-with-lease）。
5. 先 gh pr list --head ${branch} --state all --json url,state 查有没有 PR；有开着的就沿用，没有就 gh pr create --base main。PR 正文用中文，分「你要求的」「我顺手改的」两栏列全改动，写明测试结果；任务来自 issue 的，第一行写 Closes #号。
6. 不要合并 PR，不要装机、不要发布、不要改仓库设置。

## 必须停下的情况
任务要做下面任何一件事，就不要做，把原因写进 blocked 交回（能先做完的不依赖它的部分照做并开 PR）：
- ${HARD_LIST}；
- ${OWNER_ONLY}。
任务说明不清、前置条件没满足（依赖的 issue 没做完）、做不了的，也写进 blocked。其他要做选择的地方，按你判断最合理的做，在 PR 正文「代常浩定的」一节写清选了什么、为什么。

## 交回
prUrl：PR 地址（没开就空字符串）；summary：一两句中文，说做了什么、测试结果；blocked：停下的原因，没有就空字符串。
编号：${id}`;

const reviewBrief = (prUrl: string, task: string) => `你是独立审查方，只读：不要改文件、不要提交、不要推送、不要评论、不要合并。没有人会回答你的问题，不要提问。

审查这个 PR：${prUrl}
用 gh pr view ${prUrl} 和 gh pr diff ${prUrl} 读改动，需要时读仓库里的相关文件和 AGENTS.md。

原任务：
${task}

只看会出错的地方：做没做到任务和验收标准、逻辑错误、会把已有功能改坏、测试缺了关键情况、碰到这些动作（${HARD_LIST}）、碰到这些要常浩本人定的事（${OWNER_ONLY}）。风格问题不算。
交回 verdict：没有必须改的问题写 pass，有就写 fix；issues：每条一句中文，写清在哪、错在哪、怎么改（pass 时为空数组）；summary：一句中文结论。`;

const fixBrief = (task: string, branch: string, prUrl: string, reviewer: string, issues: readonly string[]) => `你在一个独立的 git worktree 里。先 git fetch origin 再 git checkout ${branch}（跟踪 origin/${branch}），在这个分支上按审查意见返修 PR ${prUrl}。没有人会回答你的问题，不要提问。

原任务：
${task}

审查方（${reviewer}）要求修改：
- ${issues.join("\n- ")}

改完跑项目全量测试，提交（正文最后一行写「同类：……」），推到同一个分支（同一个 PR；rebase 过就用 --force-with-lease），在 PR 正文补「审查意见处理」逐条写改了什么。
碰到这些不要做、写进 blocked：${HARD_LIST}；${OWNER_ONLY}。
交回 prUrl（${prUrl}）、summary（改了什么、测试结果）、blocked（没有就空字符串）。`;

// 额度：某家报额度用完，记下恢复时间，到点前不再派给它（store 键 paios/quota/<家>）
const quotaEntry = (who: Who) => store.entry(`paios/quota/${who}`, Schema.String);
const QUOTA_RE = /quota|rate.?limit|usage limit|exhaust|额度|upgrade your/i;
const quotaUntil = (reason: string) => {
  const h = Number((reason.match(/(\d+)h/) ?? [0, 0])[1]);
  const m = Number((reason.match(/(\d+)m(?!s)/) ?? [0, 0])[1]);
  const ms = (h * 60 + m) * 60_000 || 60 * 60_000;
  return new Date(Date.now() + ms + 5 * 60_000).toISOString();
};
// 按顺序试，跳过额度没恢复的；最多真跑 2 家。返回 { r, who }
const tryAgents = (name: string, order: Who[], mk: (who: Who) => any) =>
  Effect.gen(function* () {
    const uniq = order.filter((w, i) => order.indexOf(w) === i);
    // 都在等额度恢复时，睡到最早恢复的那家（最多等 3 次）
    let avail: readonly Who[] = [];
    for (let w = 0; w < 4; w++) {
      const st = yield* step(`${name}-avail-${w}`, { returns: Schema.Struct({ avail: Schema.Array(WHO), waitMs: Schema.Number }) }, Effect.gen(function* () {
        const out: Who[] = [];
        let earliest = Infinity;
        for (const x of uniq) {
          const q = yield* quotaEntry(x).get;
          const at = Option.isSome(q) ? new Date(q.value).getTime() : 0;
          if (at > Date.now()) { earliest = Math.min(earliest, at); continue; }
          out.push(x);
        }
        return { avail: out, waitMs: out.length ? 0 : Math.max(60_000, earliest - Date.now()) };
      }));
      avail = st.avail;
      if (avail.length || w === 3) break;
      yield* T3.sleep(`${name}-quota-wait-${w}`, Duration.millis(Math.min(st.waitMs, 6 * 3600_000)));
    }
    let last: any = { outcome: "failed", reason: `三家额度都没恢复（${uniq.join("、")}）` };
    let who: Who = avail[0] ?? uniq[0];
    for (let i = 0; i < Math.min(2, avail.length); i++) {
      const r = yield* agent.try(`${name}-${i}`, { ...mk(avail[i]), model: MODELS[avail[i]] });
      who = avail[i];
      if (r.outcome === "done") return { r, who };
      last = r;
      if (QUOTA_RE.test(String(r.reason))) {
        const until = quotaUntil(String(r.reason));
        yield* step(`${name}-${i}-quota`, { returns: Schema.Void }, quotaEntry(avail[i]).set(until));
      }
    }
    return { r: last, who };
  });

// 分支已推上去但没有 PR：查一遍，没有就开
const openPr = (project: string, branch: string, task: string, id: string) =>
  Effect.gen(function* () {
    const ex = yield* sh("git", ["-C", project, "ls-remote", "--heads", "origin", branch]);
    if (!ex.out.trim()) return "";
    const found = yield* sh("gh", ["pr", "list", "--repo", yield* repoOf(project), "--head", branch, "--state", "open", "--json", "url", "-q", ".[0].url"]);
    if (found.out.trim().startsWith("https://")) return found.out.trim();
    const body = `${task}\n\n（执行方推了分支但没开出 PR，由 paios-dev 补开；编号 ${id}）\n\n🤖 Generated with Personal AI OS`;
    const r = yield* sh("gh", ["pr", "create", "--repo", yield* repoOf(project), "--head", branch, "--base", "main", "--title", `${task.split("\n")[0].slice(0, 60)}（${id}）`, "--body", body]);
    return (r.out.match(/https:\/\/github\.com\/\S+\/pull\/\d+/) ?? [""])[0];
  });
const repoOf = (project: string) =>
  Effect.map(sh("git", ["-C", project, "remote", "get-url", "origin"]), (r) => (r.out.trim().match(/github\.com[:/](.+?)(\.git)?$/) ?? ["", ""])[1]);

const DevPayload = Schema.Struct({
  project: Schema.String,
  task: Schema.String,
  id: Schema.String,
  implementer: Schema.optional(WHO),
  merge: Schema.optional(Schema.Boolean),
});
const DevResult = Schema.Struct({ prUrl: Schema.String, verdict: Schema.String, merged: Schema.String, implementer: Schema.String, reviewer: Schema.String });

const dev = workflow(
  "paios-dev",
  { version: 3, payload: DevPayload, returns: DevResult, concurrency: 4 },
  Effect.fn(function* (p, run) {
    const implementer: Who = p.implementer ?? "claude";
    const branch = `paios/${p.id}`;
    yield* title(`${p.id} ${p.task.split("\n")[0].slice(0, 80)}`);
    yield* tags(["paios-dev", implementer]);
    const ws = { type: "worktree" as const, baseRef: "origin/main" };

    // 1. 实现；额度用完或失败就换下一家
    const im = yield* tryAgents("impl", [implementer, IMPL_FALLBACK[implementer], ...REVIEW_ORDER], (who) => ({
      project: p.project, brief: implBrief(p.task, p.id, branch), returns: Impl, workspace: ws, runtimeMode: "full-access", timeout: "3 hours",
    }));
    const impl = im.r;
    const who: Who = im.who;
    if (impl.outcome === "failed") return yield* stop(`放一边：实现失败（${impl.reason}）`);
    if (impl.value.blocked) return yield* stop(`${impl.value.prUrl ? "等常浩" : "放一边"}：${impl.value.blocked}${impl.value.prUrl ? `（已做部分的 PR ${impl.value.prUrl}）` : ""}`);
    // 执行方推了分支却没开出 PR 时，由流程自己开（12-02 实测 Codex 开 PR 会失败）
    const prUrl = impl.value.prUrl || (yield* step("open-pr", { returns: Schema.String }, openPr(p.project, branch, p.task, p.id)));
    if (!prUrl) return yield* stop(`放一边：没有开出 PR（${impl.value.summary}）`);

    // 2. 审查；不通过返修，最多 2 次。返修开新线程，额度用完可换家
    const reviewers = REVIEW_ORDER.filter((r) => r !== who);
    let verdict = "未审";
    let reviewedBy = "";
    for (let round = 0; round <= 2; round++) {
      const rvx = yield* tryAgents(`review-${round}`, reviewers, () => ({
        project: p.project, brief: reviewBrief(prUrl, p.task), returns: Review, workspace: ws, runtimeMode: "full-access", timeout: "45 minutes",
      }));
      const rv = rvx.r;
      reviewedBy = rvx.who;
      if (rv.outcome === "failed") return yield* stop(`放一边：审查失败（${rv.reason}），PR 保留 ${prUrl}`);
      if (rv.value.verdict === "pass") { verdict = `通过（${reviewedBy}）：${rv.value.summary}`; break; }
      if (round === 2) return yield* stop(`放一边：返修 2 次仍未通过审查，PR 保留 ${prUrl}。最后一轮意见：${rv.value.issues.join("；")}`);
      const fx = yield* tryAgents(`fix-${round}`, [who, ...REVIEW_ORDER.filter((r) => r !== who && r !== reviewedBy), reviewedBy], () => ({
        project: p.project, workspace: ws, runtimeMode: "full-access", timeout: "2 hours", returns: Impl,
        brief: fixBrief(p.task, branch, prUrl, reviewedBy, rv.value.issues),
      }));
      if (fx.r.outcome === "failed") return yield* stop(`放一边：返修失败（${fx.r.reason}），PR 保留 ${prUrl}`);
      if (fx.r.value.blocked) return yield* stop(`等常浩：${fx.r.value.blocked}（PR ${prUrl}）`);
    }

    const result = (merged: string) => ({ prUrl, verdict, merged, implementer: who, reviewer: reviewedBy });
    if (p.merge === false) return result("按要求不合并");

    // 3. 等检查，合并
    const pr = { project: p.project, url: prUrl };
    const at = yield* pullRequests.wait("checks", pr, { until: "checks", timeout: "1 hour" });
    if (Option.isNone(at)) return yield* stop(`放一边：等检查超时，PR 保留 ${prUrl}`);
    if (at.value.state === "merged") return result("已被合并");
    if (at.value.state !== "open") return yield* stop(`放一边：PR 已是 ${at.value.state}`);
    if (at.value.checks === "failing") return yield* stop(`放一边：检查没通过，PR 保留 ${prUrl}`);

    const m = prUrl.match(/github\.com\/[^/]+\/([^/]+)\/pull\/(\d+)/);
    const repo = m ? m[1] : "";
    if (m && MERGE_EXECUTOR_REPOS.includes(repo)) {
      // 旧体系 7 个仓库照旧交合并执行器（agent-kit《工程流程》第 5 节）
      const res = yield* step("merge-executor", { returns: ShOut },
        Effect.gen(function* () {
          const head = yield* sh("gh", ["pr", "view", prUrl, "--json", "headRefOid", "-q", ".headRefOid"]);
          const r = yield* sh("/usr/bin/python3", [`${HOME}/.hermes/scripts/merge_act.py`, "auto", `${repo}#${m[2]}@${head.out.trim()}`, "--by", `paios-dev ${run.id}`]);
          return { code: r.code, out: r.out.slice(-1500) };
        }));
      if (res.code === 3) return yield* stop(`等常浩：合并执行器判为例外，要常浩回「合并」。PR ${prUrl}。${res.out.slice(-300)}`);
      if (res.code !== 0 && res.code !== 2) return yield* stop(`放一边：合并执行器返回 ${res.code}（${res.out.slice(-300)}），PR 保留 ${prUrl}`);
      if (res.code === 2) {
        const done = yield* pullRequests.wait("merged", pr, { until: "merged", timeout: "1 hour" });
        if (Option.isNone(done) || done.value.state !== "merged") return yield* stop(`放一边：合并执行器 1 小时内没合上（已登记，它会继续每 30 分钟试），PR ${prUrl}`);
      }
    } else {
      const mg = yield* step.try("merge", { returns: Schema.Void }, pullRequests.act(pr, "merge", { mergeMethod: "squash" }));
      if (mg.outcome === "failed") return yield* stop(`放一边：合并失败（${mg.reason}），PR 保留 ${prUrl}`);
    }
    return result("已合并");
  }),
);

// 第 2 版：12-02 00:35 开的第一班还有运行在用，结束后删掉这一段
workflow(
  "paios-dev",
  { version: 2, payload: DevPayload, returns: DevResult, concurrency: 4 },
  Effect.fn(function* (p, run) {
    const implementer: Who = p.implementer ?? "claude";
    const branch = `paios/${p.id}`;
    yield* title(`${p.id} ${p.task.split("\n")[0].slice(0, 80)}`);
    yield* tags(["paios-dev", implementer]);
    const ws = { type: "worktree" as const, baseRef: "origin/main" };

    // 1. 实现；失败换另一家重做一次
    let who: Who = implementer;
    let impl = yield* agent.try("impl", {
      project: p.project, brief: implBrief(p.task, p.id, branch), returns: Impl,
      model: MODELS[who], workspace: ws, runtimeMode: "full-access", timeout: "3 hours",
    });
    if (impl.outcome === "failed") {
      who = IMPL_FALLBACK[implementer];
      impl = yield* agent.try("impl-fallback", {
        project: p.project, brief: implBrief(p.task, p.id, branch), returns: Impl,
        model: MODELS[who], workspace: ws, runtimeMode: "full-access", timeout: "3 hours",
      });
    }
    if (impl.outcome === "failed") return yield* stop(`放一边：两家实现都失败（${impl.reason}）`);
    if (impl.value.blocked) return yield* stop(`${impl.value.prUrl ? "等常浩" : "放一边"}：${impl.value.blocked}${impl.value.prUrl ? `（已做部分的 PR ${impl.value.prUrl}）` : ""}`);
    if (!impl.value.prUrl) return yield* stop(`放一边：没有开出 PR（${impl.value.summary}）`);
    const prUrl = impl.value.prUrl;

    // 2. 审查；不通过返修，最多 2 次
    const reviewers = REVIEW_ORDER.filter((r) => r !== who);
    let verdict = "未审";
    let reviewedBy = "";
    for (let round = 0; round <= 2; round++) {
      let rv = yield* agent.try(`review-${round}`, {
        project: p.project, brief: reviewBrief(prUrl, p.task), returns: Review,
        model: MODELS[reviewers[0]], workspace: ws, runtimeMode: "full-access", timeout: "45 minutes",
      });
      reviewedBy = reviewers[0];
      if (rv.outcome === "failed") {
        rv = yield* agent.try(`review-${round}-fallback`, {
          project: p.project, brief: reviewBrief(prUrl, p.task), returns: Review,
          model: MODELS[reviewers[1]], workspace: ws, runtimeMode: "full-access", timeout: "45 minutes",
        });
        reviewedBy = reviewers[1];
      }
      if (rv.outcome === "failed") return yield* stop(`放一边：审查两家都失败（${rv.reason}），PR 保留 ${prUrl}`);
      if (rv.value.verdict === "pass") { verdict = `通过（${reviewedBy}）：${rv.value.summary}`; break; }
      if (round === 2) return yield* stop(`放一边：返修 2 次仍未通过审查，PR 保留 ${prUrl}。最后一轮意见：${rv.value.issues.join("；")}`);
      const fix = yield* agent.try(`fix-${round}`, {
        thread: impl.thread,
        brief: `审查方（${reviewedBy}）要求修改下面几处。改完跑全量测试，提交并推到同一个分支 ${branch}（同一个 PR），再交回同样格式的结果。不要提问。\n- ${rv.value.issues.join("\n- ")}`,
        returns: Impl, timeout: "2 hours",
      });
      if (fix.outcome === "failed") return yield* stop(`放一边：返修失败（${fix.reason}），PR 保留 ${prUrl}`);
      if (fix.value.blocked) return yield* stop(`等常浩：${fix.value.blocked}（PR ${prUrl}）`);
    }

    const result = (merged: string) => ({ prUrl, verdict, merged, implementer: who, reviewer: reviewedBy });
    if (p.merge === false) return result("按要求不合并");

    // 3. 等检查，合并
    const pr = { project: p.project, url: prUrl };
    const at = yield* pullRequests.wait("checks", pr, { until: "checks", timeout: "1 hour" });
    if (Option.isNone(at)) return yield* stop(`放一边：等检查超时，PR 保留 ${prUrl}`);
    if (at.value.state === "merged") return result("已被合并");
    if (at.value.state !== "open") return yield* stop(`放一边：PR 已是 ${at.value.state}`);
    if (at.value.checks === "failing") return yield* stop(`放一边：检查没通过，PR 保留 ${prUrl}`);

    const m = prUrl.match(/github\.com\/[^/]+\/([^/]+)\/pull\/(\d+)/);
    const repo = m ? m[1] : "";
    if (m && MERGE_EXECUTOR_REPOS.includes(repo)) {
      // 旧体系 7 个仓库照旧交合并执行器（agent-kit《工程流程》第 5 节）
      const res = yield* step("merge-executor", { returns: ShOut },
        Effect.gen(function* () {
          const head = yield* sh("gh", ["pr", "view", prUrl, "--json", "headRefOid", "-q", ".headRefOid"]);
          const r = yield* sh("/usr/bin/python3", [`${HOME}/.hermes/scripts/merge_act.py`, "auto", `${repo}#${m[2]}@${head.out.trim()}`, "--by", `paios-dev ${run.id}`]);
          return { code: r.code, out: r.out.slice(-1500) };
        }));
      if (res.code === 3) return yield* stop(`等常浩：合并执行器判为例外，要常浩回「合并」。PR ${prUrl}。${res.out.slice(-300)}`);
      if (res.code !== 0 && res.code !== 2) return yield* stop(`放一边：合并执行器返回 ${res.code}（${res.out.slice(-300)}），PR 保留 ${prUrl}`);
      if (res.code === 2) {
        const done = yield* pullRequests.wait("merged", pr, { until: "merged", timeout: "1 hour" });
        if (Option.isNone(done) || done.value.state !== "merged") return yield* stop(`放一边：合并执行器 1 小时内没合上（已登记，它会继续每 30 分钟试），PR ${prUrl}`);
      }
    } else {
      const mg = yield* step.try("merge", { returns: Schema.Void }, pullRequests.act(pr, "merge", { mergeMethod: "squash" }));
      if (mg.outcome === "failed") return yield* stop(`放一边：合并失败（${mg.reason}），PR 保留 ${prUrl}`);
    }
    return result("已合并");
  }),
);

// ───────────────────────── paios-night ─────────────────────────

const Item = Schema.Struct({
  id: Schema.String, project: Schema.String, task: Schema.String,
  source: Schema.Literals(["queue", "issue"]), issue: Schema.String, implementer: WHO,
});
const NightPayload = Schema.Struct({
  date: Schema.String, until: Schema.String, maxItems: Schema.Number,
  repos: Schema.Array(Schema.String), implementer: WHO,
});
const Autoloop = Schema.Struct({
  on: Schema.Boolean, until: Schema.String, from: Schema.optional(Schema.String), by: Schema.optional(Schema.String),
  maxItems: Schema.optional(Schema.Number), repos: Schema.optional(Schema.Array(Schema.String)),
});
const QueueItem = Schema.Struct({
  id: Schema.String, project: Schema.String, task: Schema.String,
  implementer: Schema.optional(WHO), addedAt: Schema.optional(Schema.String),
});
const autoloop = store.entry("paios/autoloop", Autoloop);

// 仓库名 → 本机目录（projects.json 的 github 字段）
const repoPaths = (): Record<string, string> => {
  const out: Record<string, string> = { "Natsukashii1997/personal-ai-os": `${WORK}/personal-ai-os` };
  try {
    const d = JSON.parse(readFileSync(`${WORK}/digital-twin/projects.json`, "utf8"));
    for (const p of d.projects ?? []) if (p.github && p.path) out[p.github] = String(p.path).replace(/^~/, HOME);
  } catch { /* 读不到就只有本项目 */ }
  return out;
};

// 从「可以交给 AI」的待办里挑：前置 issue 都关了、没有开着的 PR 提到它、没有 needs-info
const pickIssues = (repo: string, path: string, want: number, implementer: Who) =>
  Effect.gen(function* () {
    const items: any[] = [];
    const list = yield* sh("gh", ["issue", "list", "-R", repo, "--label", "ready-for-agent", "--state", "open", "--limit", "100", "--json", "number,title,body,labels,url"]);
    if (list.code !== 0) return items;
    const issues = (JSON.parse(list.out) as any[]).sort((a, b) => a.number - b.number);
    for (const is of issues) {
      if (items.length >= want) break;
      if ((is.labels ?? []).some((l: any) => ["needs-info", "wontfix", "needs-triage"].includes(l.name))) continue;
      const blockedPart = String(is.body ?? "").split(/Blocked by[:：]?/i)[1] ?? "";
      const deps = [...blockedPart.split(/\n##\s/)[0].matchAll(/#(\d+)/g)].map((x) => Number(x[1]));
      let blocked = false;
      for (const n of deps) {
        const st = yield* sh("gh", ["issue", "view", String(n), "-R", repo, "--json", "state", "-q", ".state"]);
        if (st.out.trim() !== "CLOSED") { blocked = true; break; }
      }
      if (blocked) continue;
      const prs = yield* sh("gh", ["pr", "list", "-R", repo, "--state", "open", "--search", `${is.number} in:body`, "--json", "number,body"]);
      const mentioned = prs.code === 0 && (JSON.parse(prs.out) as any[]).some((x) => new RegExp(`#${is.number}(?!\\d)`).test(x.body ?? ""));
      if (mentioned) continue;
      const short = repo.split("/")[1];
      items.push({
        id: `${short}-${is.number}`, project: path, source: "issue", issue: `${short}#${is.number}`, implementer,
        task: `完成 GitHub issue ${repo}#${is.number}「${is.title}」：先用 gh issue view ${is.number} -R ${repo} --comments 读全文和评论，按里面的范围和验收标准做。PR 正文第一行写 Closes #${is.number}。`,
      });
    }
    return items;
  });


const night = workflow(
  "paios-night",
  { version: 1, payload: NightPayload, concurrency: 1 },
  Effect.fn(function* (p, run) {
    yield* title(`夜班 ${p.date}（到 ${bj(new Date(p.until))}）`);
    yield* tags(["paios-night"]);

    // 防睡眠：caffeinate 到结束时间
    yield* step("caffeinate", { returns: Schema.Number }, Effect.sync(() => {
      const secs = Math.max(60, Math.round((new Date(p.until).getTime() - Date.now()) / 1000) + 1800);
      const c = spawn(BIN.caffeinate, ["-dims", "-t", String(secs)], { detached: true, stdio: "ignore" });
      c.unref();
      return secs;
    }));
    yield* step("mark-current", { returns: Schema.Void }, store.entry("paios/night/current", Schema.Struct({ runId: Schema.String, startedAt: Schema.String })).set({ runId: run.id, startedAt: new Date().toISOString() }));

    // 取活：今晚队列 → 「可以交给 AI」的待办
    const items = yield* step("plan", { returns: Schema.Array(Item) }, Effect.gen(function* () {
      const out: any[] = [];
      const q = yield* store.entries("paios/queue/", QueueItem);
      for (const { value } of q) out.push({ id: `q-${value.id}`, project: value.project, task: value.task, source: "queue", issue: "", implementer: value.implementer ?? p.implementer });
      const paths = repoPaths();
      for (const repo of p.repos) {
        if (out.length >= p.maxItems) break;
        if (!paths[repo]) continue;
        out.push(...(yield* pickIssues(repo, paths[repo], p.maxItems - out.length, p.implementer)));
      }
      return out.slice(0, p.maxItems);
    }));
    const fails = store.entry(`paios/night/${p.date}/fails`, Schema.Number);
    const runItem = (it: any) => Effect.gen(function* () {
      const gate = yield* step(`gate-${it.id}`, { returns: Schema.Struct({ go: Schema.Boolean, why: Schema.String, at: Schema.String }) }, Effect.gen(function* () {
        const now = new Date();
        const sw = yield* autoloop.get;
        const f = Option.getOrElse(yield* fails.get, () => 0);
        if (now.getTime() > new Date(p.until).getTime()) return { go: false, why: "到点了", at: now.toISOString() };
        if (Option.isNone(sw) || !sw.value.on) return { go: false, why: "开关已关", at: now.toISOString() };
        if (f >= 3) return { go: false, why: "连续 3 件失败，整晚停下", at: now.toISOString() };
        // 取活后常浩在工作台把这条从今晚队列移除了：计划里还有它，但不再开工（工作台靠 gate-q-<编号> 判断移除是否生效）
        if (it.source === "queue" && Option.isNone(yield* store.entry(`paios/queue/${it.id.slice(2)}`, QueueItem).get)) {
          return { go: false, why: "已从今晚队列移除", at: now.toISOString() };
        }
        return { go: true, why: "", at: now.toISOString() };
      }));
      const base = { id: it.id, project: it.project, source: it.source, issue: it.issue, implementer: it.implementer, reviewer: "", prUrl: "", startedAt: gate.at };
      if (!gate.go) return { ...base, status: "skipped" as const, reason: gate.why, endedAt: gate.at };
      const ended = yield* invoke(`item-${it.id}`, dev, { project: it.project, task: it.task, id: `night-${p.date}-${it.id}`, implementer: it.implementer, merge: true }, { key: `dev/night-${p.date}-${it.id}/` });
      const fin = yield* step(`after-${it.id}`, { returns: Schema.String }, Effect.gen(function* () {
        const ok = ended.outcome === "completed" || (ended.outcome === "stopped" && String(ended.reason).startsWith("等常浩"));
        yield* fails.update((c) => (ok ? 0 : Option.getOrElse(c, () => 0) + 1));
        if (it.source === "queue") yield* store.entry(`paios/queue/${it.id.slice(2)}`, QueueItem).delete;
        return new Date().toISOString();
      }));
      if (ended.outcome === "completed") {
        const v = ended.value as any;
        return { ...base, status: "merged" as const, prUrl: v.prUrl, reason: v.merged === "已合并" || v.merged === "已被合并" ? "" : v.merged, implementer: v.implementer, reviewer: v.reviewer, endedAt: fin };
      }
      const reason = String(ended.reason ?? ended.outcome);
      const pr = (reason.match(/https:\/\/github\.com\/\S+\/pull\/\d+/) ?? [""])[0];
      return { ...base, status: reason.startsWith("等常浩") ? ("waiting-owner" as const) : ("parked" as const), prUrl: pr, reason, endedAt: fin };
    });
    const results = yield* Effect.all(items.map(runItem), { concurrency: 2 });

    // 报告：写文件 + 私发飞书纯文字
    const report = yield* step("report", { returns: Schema.String }, Effect.sync(() => {
      const counts = {
        merged: results.filter((r) => r.status === "merged").length,
        parked: results.filter((r) => r.status === "parked").length,
        waitingOwner: results.filter((r) => r.status === "waiting-owner").length,
        skipped: results.filter((r) => r.status === "skipped").length,
      };
      const rep = { date: p.date, runId: run.id, startedAt: results[0]?.startedAt ?? new Date().toISOString(), endedAt: new Date().toISOString(), items: results, decisions: [], counts };
      mkdirSync(`${DATA}/reports`, { recursive: true });
      writeFileSync(`${DATA}/reports/${p.date}.json`, JSON.stringify(rep, null, 2));
      const lines = [
        `夜班报告 ${p.date}（${bj(new Date(rep.startedAt))} 到 ${bj(new Date(rep.endedAt))}）`,
        `取了 ${results.length} 件：合并 ${counts.merged}，放一边 ${counts.parked}，等你 ${counts.waitingOwner}，没开始 ${counts.skipped}。`,
        "这一班只合并，没有装到正在运行的环境里。",
      ];
      for (const r of results) {
        const tag = { merged: "已合并", parked: "放一边", "waiting-owner": "等你", skipped: "没开始" }[r.status];
        lines.push(`· ${tag}｜${r.issue || r.id}${r.prUrl ? ` ${r.prUrl}` : ""}${r.reason ? `｜${r.reason.slice(0, 160)}` : ""}`);
      }
      if (results.length === 0) lines.push("今晚没有可取的活：队列空，待办里也没有满足条件的。");
      lines.push("核对：node verify/check.mjs --night " + p.date + "（核对脚本上线后自动并排）");
      return lines.join("\n");
    }));
    yield* step("feishu", { returns: ShOut }, Effect.gen(function* () {
      const chat = readFileSync(`${DT}/owner_chat_id`, "utf8").trim();
      const lark = readFileSync(`${DT}/lark_cli`, "utf8").trim();
      return yield* sh(lark, ["--profile", "cli_a96f5f9ac63adcd4", "im", "+messages-send", "--chat-id", chat, "--text", report, "--idempotency-key", `paios-night-${p.date}`.slice(0, 50), "--as", "bot", "--format", "json"], 60_000);
    }));
    yield* step("clear-current", { returns: Schema.Void }, store.entry("paios/night/current", Schema.Struct({ runId: Schema.String, startedAt: Schema.String })).delete);
    return { date: p.date, items: results.length };
  }),
);

// ───────────────────────── paios-night-tick ─────────────────────────

workflow(
  "paios-night-tick",
  { version: 1, payload: Tick, triggers: [every("5 minutes")] },
  Effect.fn(function* () {
    const d = yield* step("check", { returns: Schema.Struct({ act: Schema.Boolean, why: Schema.String }) }, Effect.gen(function* () {
      const sw = yield* autoloop.get;
      if (Option.isNone(sw) || !sw.value.on) return { act: false, why: "开关关着" };
      const now = new Date();
      if (now.getTime() >= new Date(sw.value.until).getTime()) return { act: false, why: "已过结束时间" };
      if (sw.value.from && now.getTime() < new Date(sw.value.from).getTime()) return { act: false, why: `${bj(new Date(sw.value.from))} 才开班` };
      const date = nightDate(now);
      const existing = yield* runs({ workflow: night, keyPrefix: `night/${date}/` });
      if (existing.length > 0) return { act: false, why: `夜班 ${date} 已开过（${existing[0].status}）` };
      const r = yield* start(night, {
        date, until: sw.value.until, maxItems: sw.value.maxItems ?? 5,
        repos: sw.value.repos ?? ["Natsukashii1997/trainee-hub"], implementer: "antigravity",
      }, { key: `night/${date}/` });
      return { act: true, why: `夜班 ${date} 运行 ${r.runId}` };
    }));
    if (!d.act) return yield* skip(d.why);
    return d.why;
  }),
);

// ───────────────────────── paios-review ─────────────────────────
// 单独请另一家做只读审查（改规则这类不走 paios-dev 的 PR 用）

workflow(
  "paios-review",
  { version: 2, payload: Schema.Struct({ project: Schema.String, brief: Schema.String, reviewers: Schema.optional(Schema.Array(WHO)), label: Schema.String }) },
  Effect.fn(function* (p) {
    yield* title(`审查 ${p.label}`);
    yield* tags(["paios-review"]);
    const r = yield* tryAgents("review", [...(p.reviewers ?? ["codex", "antigravity"])], () => ({
      project: p.project, brief: p.brief, returns: Review,
      workspace: { type: "worktree", baseRef: "origin/main" }, runtimeMode: "full-access", timeout: "1 hour",
    }));
    if (r.r.outcome === "failed") return yield* stop(`审查失败：${r.r.reason}`);
    return { ...r.r.value, reviewer: r.who };
  }),
);
