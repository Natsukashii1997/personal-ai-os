// 第一条工作流：实现 → 审查 → 合并（施工方案第 3 节第 1 条）。
// 一件事一个分支一个 PR；审查方和实现方不是同一家；最多返修 2 次；检查通过后合并。
// 手动启动：t3 workflow start paios-dev --input '{"project":"<仓库目录>","task":"<任务说明>","id":"<唯一编号>"}' --key dev/<唯一编号>/
// 夜班和工作台都用它派活。
import { execFile } from "node:child_process";
import { homedir } from "node:os";

const { workflow, agent, step, stop, title, tags, pullRequests } = T3;

// 各家默认（常浩 2026-12-01 定）
const MODELS = {
  claude: { instanceId: "claudeAgent", model: "claude-opus-5-5", options: [{ id: "effort", value: "high" }] },
  codex: { instanceId: "codex", model: "gpt-6.2-sol", options: [{ id: "reasoningEffort", value: "max" }] },
  antigravity: { instanceId: "antigravity", model: "gemini-4-neon" },
};
type Who = "claude" | "codex" | "antigravity";
const WHO = Schema.Literals(["claude", "codex", "antigravity"]);
// 换家顺序：实现失败时换谁；审查方从这里挑第一个不是实现方的
const IMPL_FALLBACK: Record<Who, Who> = { claude: "antigravity", antigravity: "claude", codex: "claude" };
const REVIEW_ORDER: Who[] = ["codex", "claude", "antigravity"];
// 旧体系合并执行器覆盖的仓库（digital-twin hermes/scripts/merge_rules.json 的 act.repos）
const MERGE_EXECUTOR_REPOS = ["digital-twin", "agent-kit", "my-skills", "github-tidings", "trainee-hub", "niuma-home", "digiworld"];

// 硬清单（常浩 2026-12-02 放开例外后只保留按动作的这几项）
const HARD_LIST = "删数据、停服、花钱、对外发消息（常浩之外有人会收到的都算）、新建或轮换密钥、把不公开的改成公开、写真实业务数据";

const Impl = Schema.Struct({
  prUrl: Schema.String, // 没开 PR 时写空字符串
  summary: Schema.String,
  blocked: Schema.String, // 碰到硬清单或做不了时写原因，否则空字符串
});
const Review = Schema.Struct({
  verdict: Schema.Literals(["pass", "fix"]),
  issues: Schema.Array(Schema.String),
  summary: Schema.String,
});

const sh = (cmd: string, args: string[]) =>
  Effect.tryPromise(() => new Promise<{ code: number; out: string }>((resolve) => {
    execFile(cmd, args, { timeout: 300_000, maxBuffer: 8 << 20 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as any).code === "number" ? (err as any).code : 1) : 0;
      resolve({ code, out: `${stdout}${stderr}`.slice(-4000) });
    });
  }));

const implBrief = (task: string, id: string, branch: string) => `你在一个独立的 git worktree 里，基于 origin/main。完成下面的任务，开一个 PR，交回结果。

## 任务
${task}

## 做法
1. 先读仓库根目录的 AGENTS.md（有的话），按它的约定做；改动前搜一遍同类写法，一并处理。
2. 新建分支 ${branch}（已存在就切过去，接着做）。
3. 做完跑项目的全量测试（AGENTS.md 或 package.json 里写的那条），不通过就修到通过。
4. 提交（提交说明用中文，正文最后写一行「同类：……」说明搜同类的结果），git push -u origin ${branch}。
5. 先 gh pr list --head ${branch} --state all --json url,state 查有没有 PR；有开着的就沿用，没有就 gh pr create --base main。PR 正文用中文，分「你要求的」「我顺手改的」两栏列全改动，写明测试结果；任务来自 issue 的，第一行写 Closes #号。
6. 不要合并 PR，不要装机、不要发布。

## 必须停下的情况
任务要做下面任何一件事，就不要做这一步，把原因写进 blocked 交回：${HARD_LIST}。
任务说明不清、做不了的，也写进 blocked。

## 交回
prUrl：PR 地址（没开就空字符串）；summary：一两句中文，说做了什么、测试结果；blocked：停下的原因，没有就空字符串。
编号：${id}`;

const reviewBrief = (prUrl: string, task: string) => `你是独立审查方，只读：不要改文件、不要提交、不要推送、不要评论、不要合并。

审查这个 PR：${prUrl}
用 gh pr view ${prUrl} 和 gh pr diff ${prUrl} 读改动，需要时读仓库里的相关文件。

原任务：
${task}

只看会出错的地方：做没做到任务、逻辑错误、会把已有功能改坏、测试缺了关键情况、碰到这些动作（${HARD_LIST}）。风格问题不算。
交回 verdict：没有必须改的问题写 pass，有就写 fix；issues：每条一句中文，写清在哪、错在哪、怎么改（pass 时为空数组）；summary：一句中文结论。`;

export default workflow(
  "paios-dev",
  {
    version: 1,
    payload: Schema.Struct({
      project: Schema.String,
      task: Schema.String,
      id: Schema.String,
      implementer: Schema.optional(WHO),
      merge: Schema.optional(Schema.Boolean),
    }),
    concurrency: 4,
  },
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
    if (impl.value.blocked) return yield* stop(`放一边：${impl.value.blocked}`);
    if (!impl.value.prUrl) return yield* stop(`放一边：没有开出 PR（${impl.value.summary}）`);
    const prUrl = impl.value.prUrl;
    let implThread = impl.thread;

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
        thread: implThread,
        brief: `审查方（${reviewedBy}）要求修改下面几处。改完跑全量测试，提交并推到同一个分支 ${branch}（同一个 PR），再交回同样格式的结果。\n- ${rv.value.issues.join("\n- ")}`,
        returns: Impl, timeout: "2 hours",
      });
      if (fix.outcome === "failed") return yield* stop(`放一边：返修失败（${fix.reason}），PR 保留 ${prUrl}`);
      if (fix.value.blocked) return yield* stop(`放一边：${fix.value.blocked}`);
    }

    if (p.merge === false) return { prUrl, verdict, merged: "按要求不合并", implementer: who, reviewer: reviewedBy };

    // 3. 等检查，合并
    const pr = { project: p.project, url: prUrl };
    const at = yield* pullRequests.wait("checks", pr, { until: "checks", timeout: "1 hour" });
    if (Option.isNone(at)) return yield* stop(`放一边：等检查超时，PR 保留 ${prUrl}`);
    if (at.value.state === "merged") return { prUrl, verdict, merged: "已被合并", implementer: who, reviewer: reviewedBy };
    if (at.value.state !== "open") return yield* stop(`放一边：PR 已是 ${at.value.state}`);
    if (at.value.checks === "failing") return yield* stop(`放一边：检查没通过，PR 保留 ${prUrl}`);

    const m = prUrl.match(/github\.com\/[^/]+\/([^/]+)\/pull\/(\d+)/);
    const repo = m ? m[1] : "";
    if (MERGE_EXECUTOR_REPOS.includes(repo)) {
      // 旧体系 7 个仓库照旧交合并执行器（agent-kit《工程流程》第 5 节）
      const res = yield* step("merge-executor", { returns: Schema.Struct({ code: Schema.Number, out: Schema.String }) },
        Effect.gen(function* () {
          const head = yield* sh("gh", ["pr", "view", prUrl, "--json", "headRefOid", "-q", ".headRefOid"]);
          return yield* sh("/usr/bin/python3", [`${homedir()}/.hermes/scripts/merge_act.py`, "auto", `${repo}#${m![2]}@${head.out.trim()}`, "--by", `paios-dev ${run.id}`]);
        }));
      if (res.code === 3) return yield* stop(`等常浩：合并执行器判为例外，要常浩回「合并」。PR ${prUrl}。${res.out.slice(-300)}`);
      if (res.code !== 0 && res.code !== 2) return yield* stop(`放一边：合并执行器返回 ${res.code}（${res.out.slice(-300)}），PR 保留 ${prUrl}`);
      if (res.code === 2) {
        const done = yield* pullRequests.wait("merged", pr, { until: "merged", timeout: "3 hours" });
        if (Option.isNone(done) || done.value.state !== "merged") return yield* stop(`放一边：合并执行器 3 小时内没合上，PR 保留 ${prUrl}`);
      }
    } else {
      yield* step("merge", { returns: Schema.Void }, pullRequests.act(pr, "merge", { mergeMethod: "squash" }));
    }
    return { prUrl, verdict, merged: "已合并", implementer: who, reviewer: reviewedBy };
  }),
);
