// 验证 T3 工作流里 12-01 没验的四样（施工方案第 8 节第一天上午）：
// 1. Codex 当步骤执行方   2. 一条工作流里并行两家
// 3. 失败换另一家         4. pullRequests.wait 等检查通过后再合并
// 手动启动：t3 workflow start paios-verify --input '{"project":"<仓库目录>","label":"v1"}' --key verify/v1/
const { workflow, agent, step, stop, title, pullRequests } = T3;

const CLAUDE = { instanceId: "claudeAgent", model: "claude-opus-5-5", options: [{ id: "effort", value: "high" }] };
const CODEX = { instanceId: "codex", model: "gpt-6.2-sol", options: [{ id: "reasoningEffort", value: "high" }] };
const AGY = { instanceId: "antigravity", model: "gemini-4-neon" };

const Pr = Schema.Struct({ prUrl: Schema.String, summary: Schema.String });
const Ok = Schema.Struct({ ok: Schema.Boolean, summary: Schema.String });

const prBrief = (who: string, label: string) => `你在一个独立的 git worktree 里，基于 origin/main。按顺序做，做完只交回结果：
1. 新建分支 verify/${label}-${who}（已存在就切过去）。
2. 新建文件 docs/verify/${label}-${who}.md，内容只有一行：${who} 执行方写入，用于验证 T3 工作流。
3. git add 这个文件并提交，提交说明写「验证：${who} 执行方写入」，正文最后一行写「同类：无。」。
4. git push -u origin verify/${label}-${who}。
5. 先用 gh pr list --head verify/${label}-${who} --state all --json url 查这个分支有没有 PR，有就直接用它；没有就 gh pr create --base main --title "验证：${who} 执行方写入（${label}）" --body "T3 工作流验证用，可直接合并。"。
不要改别的文件，不要合并 PR。交回 prUrl（PR 地址）和 summary（一句中文说明你做了什么）。`;

export default workflow(
  "paios-verify",
  { version: 1, payload: Schema.Struct({ project: Schema.String, label: Schema.String }) },
  Effect.fn(function* (p) {
    yield* title(`PAIOS 验证四样 ${p.label}`);
    const ws = { type: "worktree" as const, baseRef: "origin/main" };

    // 1 + 2：Codex 和 Antigravity 并行，各开一个 PR
    const [cx, ag] = yield* Effect.all(
      [
        agent.try("codex-pr", { project: p.project, brief: prBrief("codex", p.label), returns: Pr, model: CODEX, workspace: ws, runtimeMode: "full-access", timeout: "25 minutes" }),
        agent.try("agy-pr", { project: p.project, brief: prBrief("antigravity", p.label), returns: Pr, model: AGY, workspace: ws, runtimeMode: "full-access", timeout: "25 minutes" }),
      ],
      { concurrency: 2 },
    );

    // 3：故意让 Claude 这一步超时，失败后换 Antigravity
    let slow = yield* agent.try("slow-claude", {
      project: p.project,
      brief: "先在终端执行 sleep 240，等它结束后再交回 ok=true 和 summary。不要改任何文件。",
      returns: Ok, model: CLAUDE, workspace: ws, runtimeMode: "full-access", timeout: "1 minute",
    });
    const firstFailed = slow.outcome === "failed" ? slow.reason : "没有失败";
    if (slow.outcome === "failed") {
      slow = yield* agent.try("slow-fallback-agy", {
        project: p.project,
        brief: "不要执行任何命令，不要改任何文件，直接交回 ok=true 和 summary（一句中文：换家重试已接手）。",
        returns: Ok, model: AGY, workspace: ws, runtimeMode: "full-access", timeout: "10 minutes",
      });
    }

    // 4：等检查通过再合并（两个 PR 各走一遍）
    const merged: Record<string, string> = {};
    for (const [name, r] of [["codex", cx], ["agy", ag]] as const) {
      if (r.outcome === "failed") { merged[name] = `开 PR 失败：${r.reason}`; continue; }
      const pr = { project: p.project, url: r.value.prUrl };
      const at = yield* pullRequests.wait(`checks-${name}`, pr, { until: "checks", timeout: "30 minutes" });
      if (Option.isNone(at)) { merged[name] = "等检查超时"; continue; }
      if (at.value.state !== "open") { merged[name] = `PR 已是 ${at.value.state}`; continue; }
      if (at.value.checks !== "passing") { merged[name] = `检查 ${at.value.checks}，不合并`; continue; }
      yield* step(`merge-${name}`, { returns: Schema.Void }, pullRequests.act(pr, "merge", { mergeMethod: "squash" }));
      merged[name] = `已合并 ${r.value.prUrl}`;
    }

    return {
      codex: cx.outcome === "done" ? cx.value : { failed: cx.reason },
      antigravity: ag.outcome === "done" ? ag.value : { failed: ag.reason },
      fallback: { firstFailed, final: slow.outcome === "done" ? slow.value : { failed: slow.reason } },
      merged,
    };
  }),
);
