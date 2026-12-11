# Personal AI OS（个人 AI 底座） 协作约定（Codex / Claude 必读）

常浩的个人 AI 底座：用 T3 Code 自带工作流做多 AI 分工（ADE），加上他不在场时持续推进的夜班（Autoloop）、本地工作台和独立核对脚本。进入顺序：本文件 → [CURRENT.md](CURRENT.md)（当前状态与唯一下一步）。需求以 [docs/最终施工方案.md](docs/最终施工方案.md) 为准。所有面向用户的文字用简体中文。

本文件只留机器查不了的东西。能机检的规矩都在测试和 `check-rules` 里，以它们的报错为准；2026-12-11 做过一次文字消融实验，删掉的内容和依据见 [docs/history/文字审计-2026-12-11.md](docs/history/文字审计-2026-12-11.md)。

## 做什么事之前读哪份

| 要做的事 | 先读 |
|---|---|
| 改需求、加功能 | [docs/最终施工方案.md](docs/最终施工方案.md) |
| 改夜班、工作台、核对脚本之间共用的数据 | [docs/接口约定.md](docs/接口约定.md) |
| 排障、改脚本、装 launchd 或定时任务 | 先 `grep -n 关键词 docs/LESSONS.md`，再搜全局坑 `/Users/nat/Documents/ChatGPT/个人/work/agent-kit/LESSONS.md` |
| 改界面、交互、文案、数据格式，或判断某处算不算已定 | [docs/DECIDED.md](docs/DECIDED.md) 已定内容登记表 |
| 给工作台页面加动态文字（总结、审查意见、停止原因） | 先用 `workbench/say.mjs`，它把执行方的长原文收成页面上的一句话 |
| 开需求、拆任务（Matt Pocock 技能，点名才加载） | `docs/agents/` 下三份约定 |

## 运行

```sh
node --test tests/*.test.mjs              # 全量测试，推送前和 CI 都跑（四页的真实点击要本机有 Chrome）
git config core.hooksPath scripts/hooks   # 每个克隆装一次提交、推送前检查（转发到 agent-kit 共用实现；不用 --no-verify 绕过）
```

改动怎么走、分支怎么起名、怎么合并：见 `/Users/nat/Documents/ChatGPT/个人/work/agent-kit/工程流程.md`。每轮做完在 CURRENT.md 顶部加一节交接，骨架照抄 [docs/templates/handoff.md](docs/templates/handoff.md)（缺行、超篇幅，`tests/handoff-format.test.mjs` 会红；加没加这一节机器不查，靠这句话）。验证用的备份、日志等证据放 `~/Library/Application Support/personal-ai-os/evidence/`，私人数据与完整日志不进仓库。

## T3 工作流（本项目的编排底座）

- 工作流脚本放 `workflows/*.ts`，`~/.t3/workflows/` 里用软链指向这里（见「运行」）。官方写法：`gh api repos/pingdotgg/t3code/contents/skills/t3-workflows/SKILL.md -H "Accept: application/vnd.github.raw"`。
- 执行方标识：`claudeAgent`（Claude，默认 `claude-opus-5-5`，effort high，实现与协调）、`codex`（Codex，默认 `gpt-6.2-sol`，推理档 high（12-02 常浩回「都按推荐」从 max 降下来，见 docs/DECIDED.md），审查）、`antigravity`（Antigravity，默认 `gemini-4-neon`，并行方案、量大的活、夜班主力）。常浩 12-01 定，Codex 档位 12-02 改。
- T3 把「这一轮结束」记成 completed，不等于任务做完：完成与否只看 `returns` 和机械检查（PR 是否存在、检查是否通过、是否已合并）。
- 夜里的线程一律 `runtimeMode: "full-access"`，且必须 `workspace: {type: "worktree"}`（Antigravity 的审批卡看不到命令）。
- 每个步骤都可能被重复执行：对外动作（开 PR、评论、合并、发飞书）一步一件，并先查是否已做过。
- 同一时间只让一个会话改 T3 设置。开 worktree 前 T3 会 `git fetch`，网络断续时重试即可。
- 工作流版本：paios-dev 8（7 和它共用主体，5 保留给夜班测试模式）、paios-task 3（分步推进，白天拆解后停一次等常浩看；2 和它共用主体）、paios-night 5（`paios/autoloop.mode` 为 `assigned` 时只按队列 `order` 一件一件做，其余行为同第 3 版）、paios-precheck-assigned 1（指派任务的睡前预检，可选，工作台手动触发，不是开班的前提）。接口细节见 [docs/接口约定.md](docs/接口约定.md) 第 5 节；纯函数（拆解校验、依赖跳步、调整和熔断、预检边界、队列排序、早报文本）在 `workflows/paios.ts` 的 `@paios-lib` 段，`scripts/paios-lib.mjs` 同一份供测试。
- 无人托管的确认点（常浩 12-08 定，接口约定第 5.7 节）：夜里要他确认的事按 `workflows/paios.ts` 的确认点分类表办——A 类（任务点名要优化的范围、技术选择、未登记的设计细节、锁定界面的数值精修等）AI 直接做并合并；B 类（硬清单、任务范围之外的已定内容、结构和身份、新视觉方向、产品方向、本人操作、扩大权限）只挂起那一处（不执行、不开 PR，写清建议怎么改），其余照做，早报「等你确认」逐条编号，常浩回「改 第 N 项」再派小任务去改。要调整分类只改那张表和开关。
- 防空转（12-08 这一批版本，来由见 docs/LESSONS.md L-07，细节见接口约定第 5.6 节）：审查判的 hardList 要对上分类表和主 PR 的 diff 才成立，成立也先让实现方把那一处挪出去；开过工的步骤不能换个名字重做；只当参考（refs）的步骤没合并不挡后面；早报按步骤计数，一个 PR 都没合并时第一行就写明。改这几处先跑 `tests/night-idle.test.mjs`（12-08 那一晚的重放）。
- 合并：所有项目默认交合并执行器 `~/.hermes/scripts/merge_act.py auto`（agent-kit《工程流程》第 5 节；常浩 2026-12-07 定，digital-twin#489），执行器返回 3（例外、不在覆盖范围、名册不一致、策略没生效）的停下等常浩，说明照录执行器原话（名册不一致先拉齐名册，例外才要常浩回「合并」，digital-twin#498），返回 1（如名册里根本没有这个仓库）的放一边、附执行器原话；执行器撤回只认它自己账本里按策略合的 PR，外部手动合并的 PR 主干变红时自动退回会失败并写停班状态，交人处理；退回也只用执行器的 `merge_act.py revert`。工作流自己不再 `gh pr merge`（12-08 驿窗开 CI 并入执行器后，没有自己合的仓库了，#44）；检查一直为「没有」的 PR 不合并、放一边。第 4 版的原样副本仍按旧的 7 个仓库名单（`MERGE_EXECUTOR_REPOS_V4`）重放，不要改。改合并、退回这类会改变步骤名的上线：等夜班窗口自然结束、`t3 workflow list` 里没有未结束的 paios-night、paios-dev、paios-task 运行，再合并、拉齐主目录，拉齐前当场再查一次（#38 审查 PAIOS38-P1-01）。审查结果绑定受审的完整提交，合并前 head 变了就重新审查；PR 必须属于当前项目仓库、目标 main、来源 `paios/<编号>`。合并后主干检查分通过 / 失败 / 取消 / 待定 / 读取失败，失败才退回，结果不明不退回但写停班状态。

## AI 接入

页面的定稿在 `docs/DECIDED.md` 和 `docs/design/workbench-home-b/`，真页面在 `workbench/public/`。本项目自己就是 AI 编排：执行方和默认模型见上面「T3 工作流」一节，全部经 T3 Code 调用，不直接调各家接口。工作台做出设置页后，按 agent-kit `docs/AI接入规范.md` 把这一节补全。

