# Personal AI OS（个人 AI 底座） 协作约定（Codex / Claude 必读）

常浩的个人 AI 底座：用 T3 Code 自带工作流做多 AI 分工（ADE），加上他不在场时持续推进的夜班（Autoloop）、本地工作台和独立核对脚本。进入顺序：本文件 → [CURRENT.md](CURRENT.md)（当前状态与唯一下一步）。需求以 [docs/最终施工方案.md](docs/最终施工方案.md) 为准。所有面向用户的文字用简体中文。

本文件只留机器查不了的东西。能机检的规矩都在测试和 `check-rules` 里，以它们的报错为准；2026-12-11 做过两轮文字消融实验，删掉的内容和依据见 [第一轮](docs/history/文字审计-2026-12-11.md)、[第二轮](docs/history/文字审计-2026-12-11-第二轮.md)。

## 做什么事之前读哪份

| 要做的事 | 先读 |
|---|---|
| 改需求、加功能 | [docs/最终施工方案.md](docs/最终施工方案.md) |
| 改夜班、工作台、核对脚本之间共用的数据 | [docs/接口约定.md](docs/接口约定.md) |
| 排障、改脚本、装 launchd 或定时任务 | 先 `grep -n 关键词 docs/LESSONS.md`，再搜全局坑 `/Users/nat/Documents/ChatGPT/个人/work/agent-kit/LESSONS.md` |
| 改界面、交互、文案、数据格式，或判断某处算不算已定 | [docs/DECIDED.md](docs/DECIDED.md) 已定内容登记表 |
| 给工作台页面加动态文字（总结、审查意见、停止原因） | 先用 `workbench/say.mjs`，它把执行方的长原文收成页面上的一句话 |
| 开需求、拆任务（Matt Pocock 技能，点名才加载） | `docs/agents/` 下三份约定 |
| 一个 AI 施工、另一个 AI 审查同一张工单，要互传审查报告或返修说明 | [docs/协作对.md](docs/协作对.md)：工单登记了协作对、常浩在双方会话各确认过，才经驿窗直接互发；缺一样交回常浩转 |

## 运行

```sh
node --test tests/*.test.mjs              # 全量测试，推送前和 CI 都跑（四页的真实点击要本机有 Chrome）
git config core.hooksPath scripts/hooks   # 每个克隆装一次提交、推送前检查（转发到 agent-kit 共用实现；不用 --no-verify 绕过）
```

改动怎么走、分支怎么起名、怎么合并：见 `/Users/nat/Documents/ChatGPT/个人/work/agent-kit/工程流程.md`。每轮做完在 CURRENT.md 顶部加一节交接，骨架照抄 [docs/templates/handoff.md](docs/templates/handoff.md)（缺行、超篇幅，`tests/handoff-format.test.mjs` 会红；加没加这一节机器不查，靠这句话）。验证用的备份、日志等证据放 `~/Library/Application Support/personal-ai-os/evidence/`，私人数据与完整日志不进仓库。

## T3 工作流（本项目的编排底座）

版本号、各家默认模型、线程权限、合并只走执行器、第 4 版副本不许改、PR 归属、主干检查归类都有测试守着（`tests/paios-lib.test.mjs`、`tests/workflow-load.test.mjs`、`tests/night-idle.test.mjs`）；夜班、工作台、核对脚本之间的数据格式由 `tests/contract.test.mjs` 让三处真代码走一圈对账，格式以代码为准。这里只留测试查不了的：

- 工作流脚本放 `workflows/*.ts`，`~/.t3/workflows/` 里用软链指向这里，改完要重建软链才生效（docs/LESSONS.md L-01）。官方写法：`gh api repos/pingdotgg/t3code/contents/skills/t3-workflows/SKILL.md -H "Accept: application/vnd.github.raw"`。
- T3 把「这一轮结束」记成 completed，不等于任务做完：完成与否只看 `returns` 和机械检查（PR 是否存在、检查是否通过、是否已合并）。
- 每个步骤都可能被重复执行：对外动作（开 PR、评论、合并、发飞书）一步一件，并先查是否已做过。
- 同一时间只让一个会话改 T3 设置。开 worktree 前 T3 会 `git fetch`，网络断续时重试即可。
- 夜里要常浩确认的事分 A、B 两类（常浩 12-08 定，接口约定第 5.7 节）：唯一来源是 `workflows/paios.ts` 的 `CONFIRM_POINTS` 表和开关，要调整只改那里。
- 改合并、退回这类会改变步骤名的上线：等夜班窗口自然结束、`t3 workflow list` 里没有未结束的 paios-night、paios-dev、paios-task 运行，再合并、拉齐主目录，拉齐前当场再查一次（#38 审查 PAIOS38-P1-01）。

## AI 接入

页面的定稿在 `docs/DECIDED.md` 和 `docs/design/workbench-home-b/`，真页面在 `workbench/public/`。本项目自己就是 AI 编排：执行方和默认模型是 `workflows/paios.ts` 顶部的 `MODELS`（谁定的见 docs/DECIDED.md），全部经 T3 Code 调用，不直接调各家接口（`tests/entry-points.test.mjs`）。工作台做出设置页后，按 agent-kit `docs/AI接入规范.md` 把这一节补全。

