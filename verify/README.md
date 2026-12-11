# 独立核对脚本（`verify/check.mjs`）

`verify/check.mjs` 用于独立核对夜班或任意时间段内的真实产出，不信任任何 AI 的自述，只从三处原始记录只读计算：

1. **GitHub**（通过本机 `gh` 只读查询：`gh api`、`gh pr list`、`gh pr view`、`gh run list`）
2. **T3 数据库**（`~/.t3/userdata/statev2.sqlite`，强制以 `node:sqlite` 的 `{ readOnly: true }` 只读打开）
3. **本机 Claude 会话记录**（复用 `~/Documents/ChatGPT/个人/work/my-skills/skills/session-retro/scripts/session_retro.py scan --source claude`）

最后再把独立算出的结果与夜班报告 `~/Library/Application Support/personal-ai-os/reports/<日期>.json`（若存在）逐项对照。

## 用法

```sh
# 统计夜班（2026-12-02 23:00 ～ 2026-12-03 07:00 北京时间）
node verify/check.mjs --night 2026-12-02

# 统计任意左闭右开时段 [from, to)
node verify/check.mjs --from 2026-12-01T00:00:00+08:00 --to 2026-12-02T00:00:00+08:00
```

运行后会：
- 原子写入 `~/Library/Application Support/personal-ai-os/verify/<日期>.json`（`--night` 取夜班开始日期，`--from/--to` 默认取 `from` 所在北京时间日期，可用 `--date YYYY-MM-DD` 指定，加 `--no-write` 可跳过写盘）；
- 命令行 `--out-dir` 限定位于 `~/Library/Application Support/personal-ai-os/verify` 内。这个允许目录的边界独立确定（取其上级目录的真实路径再接上 `verify`），默认核对目录本身或 `--out-dir` 路径上任何一段是符号链接、被重定向到外部时一律拒绝写入；写入前还校验解析后的目标路径不得与夜班报告目录或任一输入文件重合；
- 在终端打印面向非技术读者的中文纯文字摘要（其中状态为 `skipped` 的 `paios-night-tick` 巡视运行不逐条展开，只在 T3 运行清单末尾汇总为一行展示次数与北京时间范围；JSON 输出仍保留完整 `t3.runs` 明细）。

## 输出 JSON 字段说明与来源

所有面向人的日期时间字段均按**北京时间（`Asia/Shanghai`，UTC+08:00）**格式化。

### 顶层字段

| 字段 | 类型 | 含义 | 来源 |
|---|---|---|---|
| `schemaVersion` | `number` | 输出格式版本号，当前为 `1` | 脚本常量 |
| `generatedAt` | `string` | 本次核对生成时间（北京时间 ISO `+08:00`） | 本机时钟 |
| `date` | `string` | 核对归属日期（`YYYY-MM-DD`，北京时间），同时作为输出文件名 | CLI 参数（`--night` / `--date` / `--from` 的北京日期） |
| `mode` | `"night" \| "range"` | 运行模式：`night`（夜班 23:00–07:00）或 `range`（自定义时段） | CLI 参数 |
| `window.from` / `window.to` | `string` | 核对时段起止（左闭右开 `[from, to)`，北京时间 ISO） | CLI 参数 |
| `window.fromUtc` / `window.toUtc` | `string` | 核对时段起止（UTC ISO，用于 GitHub API 查询） | 由 `from`/`to` 转换 |
| `window.timezone` | `string` | 固定为 `"Asia/Shanghai"` | 脚本常量 |

### `github`（GitHub 产出分布）

仓库范围：`~/Documents/ChatGPT/个人/work/digital-twin/projects.json` 中 `projects[].github` 非空的全部仓库，去重后加上 `Natsukashii1997/personal-ai-os`。

| 字段 | 类型 | 含义 | 来源 |
|---|---|---|---|
| `github.status` | `"ok" \| "partial" \| "error"` | 数据采集完整性。项目清单读失败、单仓报错、或 PR 查询拆分后仍触及上限时降级为 `partial`/`error`，绝不静默标 `ok` | 脚本汇总 |
| `github.repos` | `string[]` | 纳入核对的 `owner/repo` 列表 | `projects.json` + `personal-ai-os` |
| `github.projectsLoadError` | `string \| null` | 读取 `projects.json` 失败时的原因，正常为 `null` | 本地文件读取 |
| `github.totals.commits` | `number` | 时段内提交总数：覆盖默认分支、仓库全部分支（含未合并/放一边任务分支）以及候选 PR 源分支的完整提交历史，按提交 SHA 去重。候选 PR = 时段内创建、时段内合并、或 `[from, 现在]` 内有更新且创建早于 `to` 的 PR（时段后又被评论的历史 PR 也算）；源分支（含分叉仓库）用 `commits?sha=<headRefOid>` 查完整历史，源分支不可达才回退 `pulls/{n}/commits`，回退结果触及 250 条接口上限时标 `partial` 并告警 | `gh api --paginate --slurp`（`commits`、`branches`、`repos/<源仓库>/commits?sha=`、`pulls/{n}/commits`） |
| `github.totals.openedPrs` | `number` | 时段内新创建的 PR 总数（按 `createdAt` 落入 `[from, to)`）；触及 1000 条上限时自动二分时间窗口补齐 | `gh pr list --state all --search "created:..."` |
| `github.totals.mergedPrs` | `number` | 时段内已合并的 PR 总数（按 `mergedAt` 落入 `[from, to)`）；触及上限自动二分补齐 | `gh pr list --state merged --search "merged:..."` |
| `github.hourly[]` | `Array` | 按北京时间整点聚合：`{ hour, commits, openedPrs, mergedPrs }`，`hour` 形如 `2026-12-01 23:00` | 对以上三项按北京时间小时分桶 |
| `github.byRepo[]` | `Array` | 分仓库计数：`{ repo, commits, openedPrs, mergedPrs, errors }` | 同上 |
| `github.mergedPrList[]` | `Array` | 时段内已合并 PR 明细：`{ repo, number, title, url, mergedAt, mergedAtBeijing }` | `gh pr list --state merged` |
| `github.warnings` | `string[]` | 告警（如二分拆窗到最小粒度后仍触及查询上限、PR 提交回退接口触及 250 条上限导致部分覆盖） | 脚本校验 |
| `github.errors` | `string[]` | 单仓查询失败的具体错误 | `gh` 错误输出 |

### `t3`（T3 工作流运行）

| 字段 | 类型 | 含义 | 来源 |
|---|---|---|---|
| `t3.status` | `"ok" \| "error"` | 只读打开并查询 `workflow_runs` 是否成功 | `node:sqlite` (`readOnly: true`) |
| `t3.dbPath` | `string` | 读取的 SQLite 文件路径 | CLI / 默认 `~/.t3/userdata/statev2.sqlite` |
| `t3.error` | `string \| null` | 数据库缺失、损坏或缺表时的错误原因 | SQLite 异常捕获 |
| `t3.totalRuns` | `number` | 与 `[from, to)` 有实际执行重叠、起止落入该时段或跨越该时段的工作流 run 数（缺步骤明细的 run 也保留在清单里） | `workflow_runs` + `workflow_steps` 表 |
| `t3.activeTimeStatus` | `"ok" \| "未知"` | 活跃时长能否全部核实：时段内任一 run 缺少 `workflow_steps` 步骤明细即为 `"未知"` | 脚本汇总 |
| `t3.totalActiveMinutes` | `number \| null` | 时段内「至少有一个 run 在实际执行」的累计分钟数：只按 `workflow_steps` 实际执行步骤计时（排除 `queue`/`wait`/`ask`/`sleep`/`timer`/`signal` 排队等待区间），并发 run 重叠区间取并集不重复计。`activeTimeStatus` 为 `"未知"` 时为 `null`，绝不把运行起止整段当成执行时间 | 区间并集后求和 |
| `t3.knownActiveMinutes` | `number` | 有步骤明细、已核实部分的执行分钟数（不含缺明细的 run） | 同上 |
| `t3.unknownActiveRuns` | `string[]` | 缺步骤明细、执行时长无法核实的 runId | `workflow_steps` 中无该 run 的记录 |
| `t3.runs[]` | `Array` | 每个时段内 run 明细：`{ runId, workflow, version, title, status, detail, result, input, startedAt, startedAtBeijing, endedAt, endedAtBeijing, durationMinutes, activeTimeKnown, activeMinutesInWindow, parentRunId, parentWait, idempotencyKey }`；`activeTimeKnown=false` 时 `activeMinutesInWindow` 为 `null` | `workflow_runs` + `workflow_steps` 表 |
| `t3.hourly[]` | `Array` | 按北京时间整点统计：`{ hour, activeMinutes, activeTimeKnown, runCount }`。`activeMinutes` 为该小时实际执行并集分钟数（≤ 60）；该小时与缺明细的 run 重叠时 `activeMinutes=null`、`activeTimeKnown=false`；`runCount` 为该小时有已核实执行的 run 个数 | 区间裁剪到北京时间整点 |

### `mainChecks`（主干检查通过率前后对比）

| 字段 | 类型 | 含义 | 来源 |
|---|---|---|---|
| `mainChecks.status` | `"ok" \| "partial" \| "error"` | 查询完整性；项目清单读取失败（仓库范围缺失）时降为 `partial` | 脚本汇总 |
| `mainChecks.projectsLoadError` | `string \| null` | 项目清单读取失败原因（此时只查了兜底仓库） | 本地文件读取 |
| `mainChecks.summary.reposWithActions` | `number` | 存在 GitHub Actions 运行记录的仓库数 | `gh run list --branch <该项目的主分支，缺省 main> --limit 40` |
| `mainChecks.summary.reposWithoutActions` | `number` | 无 Actions 运行记录、标记为「无检查」的仓库数 | `gh run list` 返回空数组 |
| `mainChecks.summary.reposErrored` | `number` | 查询失败的仓库数 | `gh` 异常捕获 |
| `mainChecks.summary.before` | `object` | 时段前（`createdAt < from`）汇总统计：`{ total, decisive, passed, failed, other, passRate }` | 同上 |
| `mainChecks.summary.during` | `object` | 时段内（`from <= createdAt < to`）汇总统计，单列不混入班后 | 同上 |
| `mainChecks.summary.after` | `object` | 时段后（`createdAt >= to`，严格以时段结束为班后起点）汇总统计 | 同上 |
| `mainChecks.summary.pairedRepos` | `string[]` | 时段前与时段后**都有**有效成败结论的同一批仓库，趋势只用这批仓库算 | 计算值 |
| `mainChecks.summary.pairedBefore` / `pairedAfter` | `object` | 配对仓库在时段前 / 时段后的汇总统计（结构同 `before`） | 同上 |
| `mainChecks.summary.delta` | `number \| null` | `pairedAfter.passRate - pairedBefore.passRate`；没有配对仓库时为 `null`（前后是不同仓库的样本不能比） | 计算值 |
| `mainChecks.summary.degraded` | `boolean \| null` | 主干通过率是否变差（`delta < 0`），无配对数据为 `null` | 计算值 |
| `mainChecks.summary.trendStatus` | `"变好" \| "变差" \| "持平" \| "无数据"` | 趋势结论，终端摘要直接用它 | 计算值 |
| `mainChecks.byRepo[]` | `Array` | 分仓库详情：`{ repo, branch, status ("无检查" \| "ok" \| "error"), hasActions, sampleCount, before, during, after, error }` | `gh run list` |

> **通过率口径**：仅以已结束且有明确成败结论的运行为分母（`decisive = passed + failed`）。`conclusion === "success"` 计入 `passed`；`failure` / `timed_out` / `startup_failure` / `action_required` 计入 `failed`；`cancelled` / `skipped` / `neutral` / `stale` 或进行中的运行单列在 `other`，不拉低通过率。

### `reverts`（合并后退回 PR）

| 字段 | 类型 | 含义 | 来源 |
|---|---|---|---|
| `reverts.status` | `"ok" \| "partial" \| "error"` | 查询完整性；24 小时观察窗尚未走完、出现截断、单仓报错或项目清单读取失败时为 `partial`/`error` | 脚本汇总 |
| `reverts.projectsLoadError` | `string \| null` | 项目清单读取失败原因（此时只查了兜底仓库） | 本地文件读取 |
| `reverts.windowFrom` / `reverts.windowTo` | `string` | 计划观察窗口：`[from, to + 24h)`（北京时间 ISO） | 核对时段向后延 24 小时 |
| `reverts.observedUntil` | `string` | 实际统计截止时间：`min(now, to + 24h)`（北京时间 ISO） | 本机时钟与计划窗口取较小值 |
| `reverts.observationComplete` | `boolean` | 24 小时观察窗是否已走完（`now >= to + 24h`） | 计算值 |
| `reverts.count` | `number` | 命中的退回类 PR 数量 | `gh pr list --state all` + `--state merged` 去重（触顶自动二分） |
| `reverts.prs[]` | `Array` | 命中明细：`{ repo, number, title, url, state, createdAt, createdAtBeijing, mergedAt, mergedAtBeijing, matchedBy ("body" \| "title") }` | 同上 |
| `reverts.warnings` / `reverts.errors` | `string[]` | 观察窗未走完、上限截断告警或查询失败原因（同步显示在终端摘要） | 脚本校验 |

> **退回判定规则**：正文含 `This reverts commit` 且同一行内跟着提交号（裸 SHA、反引号包住的 SHA、Markdown 链接、提交网址都算），或标题以 `Revert` 开头（不区分大小写，如 `Revert "..."`、`revert: ...`）。标题里碰巧出现「撤回」「回滚」等中文字样不计入；正文只在说明文字里提到这串字、后面没有提交号的也不计入（12-01 真跑时 PR #3 正文介绍规则就属于这种，曾被误判）。

### `buttonClicks`（常浩点推荐按钮次数）

| 字段 | 类型 | 含义 | 来源 |
|---|---|---|---|
| `buttonClicks.status` | `"ok" \| "部分覆盖" \| "没算"` | 汇总状态；任一天报错、字段缺失或 `coverage.roots_missing` 非空（会话目录缺失）即标 `"没算"`，绝不估算或报成 0 | `session_retro.py scan` |
| `buttonClicks.reason` | `string \| null` | 标为 `"没算"` 时的具体原因 | 脚本错误信息或缺失目录列表 |
| `buttonClicks.source` | `"claude"` | 当前固定只扫 Claude 会话记录 | `session_retro.py --source claude` |
| `buttonClicks.days[]` | `Array` | 按北京时间自然日逐天统计：`{ date, status ("ok" \| "部分覆盖" \| "没算"), reason, coverageStatus, shortMessagesTotal, equalButton, equalRecommended }` | 每日 `signals.json` 中的 `coverage.roots_missing` 与 `signals.repeats.short_equal_button_total`、`short_equal_recommended_total`、`short_messages_total` |
| `buttonClicks.totalEqualButton` | `number \| null` | 全部日期都成功时的合计值（真实 0 点击为 `0`）；只要有任意一天 `"没算"` 即为 `null` | 每日 `equalButton` 求和 |
| `buttonClicks.totalEqualRecommended` | `number \| null` | 同上，对应命中 AI 首个推荐按钮的次数 | 每日 `equalRecommended` 求和 |

### `reportComparison`（与夜班报告逐项对照）

对照目标：`~/Library/Application Support/personal-ai-os/reports/<日期>.json`（兼容生产 `workflows/paios.ts` 输出的顶层 `runId` + `skipped` 格式，以及 `docs/接口约定.md` 第 3 节条目带 `runId` 格式）。

| 字段 | 类型 | 含义 | 来源 |
|---|---|---|---|
| `reportComparison.exists` | `boolean` | 对应日期的夜班报告文件是否存在 | 本地文件检查 |
| `reportComparison.reportPath` | `string` | 尝试读取的报告绝对路径 | 配置目录 + `<日期>.json` |
| `reportComparison.status` | `"无报告" \| "一致" \| "不一致"` | 整体对照结论 | 所有 `checks` 均为「一致」才为 `"一致"` |
| `reportComparison.error` | `string \| null` | 报告 JSON 无法解析或格式畸形时的错误说明 | JSON 解析 |
| `reportComparison.mismatchCount` | `number` | 结论为「不一致」的核对项数量 | 统计 `checks` |
| `reportComparison.checks[]` | `Array` | 逐项核对明细：`{ category ("pr" \| "run" \| "count" \| "report" \| "night"), target, status ("一致" \| "不一致"), detail }` | 见下 |
| `reportComparison.night` | `object \| null` | 独立从 T3 步骤与 `workflow_store` 算出的夜班结构化状态：`{ mode ("plan" \| "pipeline" \| "unknown"), workflowVersion, attributionStatus ("unique" \| "missing" \| "ambiguous" \| "report-mismatch"), attributionNote, parentMatchCount, dateStoreAttributed, dateStoreNote, hasTakeEvidence, takeNote, takeComplete, takeIncompleteNote, assigned, workflowMode, takenScope ("run" \| "store-unattributed" \| "unknown"), takenIds, takenBySource, precheckExcluded, precheckOverwrites, precheckOverwritesOtherRun, storeCount, storeFails, hasHaltEvidence, haltStatus ("halted" \| "not-halted" \| "unknown"), haltNote, halted (boolean \| null), haltReason, haltSource, waitSteps, laneEndReasons, incompletePickSteps }` | `workflow_steps` + `workflow_store` |

逐项核对规则：
- **按请求日期独立定位父运行与单班隔离**：只按本次核对日期在 T3 找 `paios-night` 父运行（`idempotency_key = "night/<日期>/"` 或 `input.date = <日期>`），不采信报告自报的另一晚 `runId`。报告 `runId` 与定位结果不同记「疑似错班报告」；报告 `date` 与核对日期不同也记不一致；找不到（或找到多个且报告未唯一指向其中之一）父运行时，所有条目和计数都判不一致，停止给出一致结论。同日存在多个父运行且报告选中其中之一时，只按该父运行的步骤、子运行和运行级事务键 `pick/<runId>/<线>-<轮>` 核对单班，日期级 `claimed/`、`count`、`halt`、`fails`、`settled/` 仅在能唯一归属单班时参与单班核验，避免跨班误报漏报或串扰停班。在缺报告且找不到唯一父运行时，若当日 `workflow_store` 已有 `claimed/` 或 `pick/` 记录，`reportComparison.night` 与摘要会如实展示可确认的当日认领（`takenScope="store-unattributed"`）并标明无法归属单次运行的范围；仅有 `count`/预检剔出而无夜班认领清单时明确标为「取活未知」，不误显示「取活 0 件」。
- **新旧两版夜班统一提取与独立取活/停班证据核实**：
  - **旧版（`paios-night` 第 1 版）**：从父运行的已完成 `plan` 步骤取计划清单，结合 `gate-<编号>`、`item-<编号>`、`after-<编号>` 步骤和全部子运行（`parent_run_id`）独立核对。第 1 版（或无流水线特征的旧库运行）缺少有效 `plan` 步骤时绝不因存在 `item`/`after` 误切到流水线模式，也绝不凭单独的 `gate` 核准 `skipped`。
  - **新版流水线（`paios-night` 第 2、3 版）**：识别已完成且结果有效的 `pick-<线>-<轮>`、`wait-<线>-<轮>`、`gate-<编号>`、`item-<编号>`（含 `item-<编号>/start`）、`after-<编号>` 步骤，并只读解析 `workflow_store` 中的运行级事务取活键 `paios/night/<日期>/pick/<runId>/<线>-<轮>` 以及日期级 `claimed/`、`count`、`halt`、`fails`、`settled/` 键。失败/未完成的 `pick`、仅初始化步骤（如 `caffeinate`/`mark-current`）或仅等待步骤不构成有效取活或未停班证据：证据缺失时取活与停班分别标为「未知」（`hasTakeEvidence=false`、`haltStatus="unknown"`、`halted=null`），并拒绝给空报告或显式 `halted` 声明判为一致。
  - **预检剔出与晚到覆写冲突**：`claimed/<编号>` 以 `预检剔出` 开头且无 `plan`/`pick`/`store:pick`（第 3 版 `pick/<runId>/<线>-<轮>`）/`item`/`after`/子运行/可归属 `settled` 证据的，单列为睡前预检剔出清单（`precheckExcluded`），不计入夜班取活（`takenIds`）与 `count`；若已有上述取活/执行证据（包括 `pick` 步骤落库前在认领事务内已写入的 `pick/<runId>/<线>-<轮>`），则记为覆写冲突（`precheckOverwrites`），仍算夜班已取条目且计入可归属单班时的 `night.count` 核对，不重复算作预检剔出。
  - **同日他班已取的晚到覆写**：核对某一班（或缺报告、定位不到单班）时，晚到预检覆写的 `claimed/<编号>`，要拿同日所有 `paios-night` 父运行的取活（`plan`/`pick`/`apick`）、执行（`item`/`after`）、子运行证据和日期级 `settled/` 一并核对。证据在别班：定位到单班时记入 `precheckOverwritesOtherRun`（不算预检剔出，也不并入本班 `takenIds` 和计数）；定位不到单班时记入 `precheckOverwrites`。
  - **全班取活完成与已确认条目分开（`takeComplete`）**：流水线只有每条取活线都有已完成的结束取活步骤（第 3 版 `pick-0-*`、`pick-1-*` 两条线，第 4 版指派模式 `apick-*` 一条线），或本班 `report` 步骤已完成（它在所有取活线结束后才跑），才算全班取活完成。否则已取的条目照常逐条核对，但整份报告追加一条不一致的 `night.take`，停班状态标「未知」。
  - **停班优先读本班报告步骤**：本班已完成的 `report` 步骤文字里的「⚠ 这一班中途停班：<原因>。」判已停班（`haltSource="step:report"`），优先于取活线结束原因（「到点了」「开关已关」排在停班判断之前，看不出有没有停班）。同日多班、日期级 store 有停班记录又无法归属单班时，只有本班报告步骤已完成且没有告警，或每条取活线的结束原因都不是「到点了」「开关已关」，才判「未停班」，否则标「未知」。
  - **指派班的核对窗口**：`--night` 遇到 `mode` 步骤为 `assigned` 的父运行时，窗口改取父运行实际开班到实际收工（还在跑到当前时间），GitHub 产出、分时统计、按钮点击和报告对照共用这同一个窗口（输出 `window.source="assigned-parent-run"`）；选班和报告对照一致：早报有 `runId` 就只认同日父运行里 `runId` 相同的那一班（选中测试班时保留固定窗口）；没有早报时同日只有一班就用它，多班取最近开班的一班并在 `window.runId`、`window.note`、终端摘要里写明，取活和停班也按这同一班核验（选中测试班同样如此，只是时段保留固定窗口）；测试模式（第 3 版及以前）仍是固定 23:00～07:00。早报整次核对只读一次，窗口选班和报告对照用同一份内容，核对途中同日另一班覆盖早报文件也不会串班。停班依据只有日期级共享记录、又没归属到单班时，终端摘要写明「依据是当日共享停班记录，未归属单班」。合并归属仍由子运行、孙运行和 PR 地址确认。
  - **本班报告步骤为准**：第 3、4 版本班已完成的 `report` 步骤带完整文字时，停班只看其中的告警；没有告警就判未停班，不被同日别的运行（如独立 `paios-dev`）写入的日期级停班键盖过。缺报告步骤才回退到可归属本班的停班键或步骤。
  - **夜班第 4 版起的指派模式**（第 5 版步骤名和报告里被核对的字段不变，多出的 `stepCounts`、`headline`、条目的 `pending`、夜班的 `pend-<条目>` 步骤、分步任务里的 `repo-full`、`pr-<序号>` 步骤不核对）：`mode` 步骤记 `assigned`（或存在 `apick-<轮>` 步骤）时，单线取活 `apick-<轮>`（结果 `{ item | null, why }`，事务键 `pick/<runId>/a-<轮>`），开工门 `gate-q-<编号>`，子运行 `item-q-<编号>` 是 `paios-dev`（幂等键 `dev/night-<日期>-<编号>/`）或 `paios-task`（`task/night-<日期>-<编号>/`），结算 `after-q-<编号>`，认领键与第 3 版共用。核对：报告 `mode`、`early` 与 T3 一致（`early` = 指派线结束原因为「队列做完了」且报告步骤开始时间早于父运行 `input.until`）；条目 `kind`（`dev`/`task`）与子运行工作流一致；`paios-task` 条目的状态按任务返回值 `outcome`（`done`→merged、`waiting-owner`、`parked`）归类，报告的 `steps`（每步的 `status`、`prUrl`、`merged`、`title`、`reason`）、必带的 `decisions`、`blockers` 要和任务返回值一致，缺字段或内容不同都判不一致，每个做过的步骤要有孙运行（`paios-dev`，`parent_wait = step-<序号>`，键 `dev/night-<日期>-<编号>-s<序号>/`）对上状态和 PR，`done` 步骤的 PR 还要在 GitHub 时段内已合并，T3 有而报告没写的步骤记「漏报第 N 步」。拆解阶段要常浩先定的 `waiting` 步骤没有孙运行，属正常。
  - **停班判定**：分别核实停班证据，优先读本班报告步骤里的停班文案，其次可归属的 `store:halt`、父运行自身 `pick`/`gate` 停班文案、子运行停班结果/步骤（`main-halt-*`/`revert-halt`）及可归属的 `fails >= 3`；无有效停班或正常收尾依据时标为 `unknown`（`halted=null`），绝不默示为未停班。
  - 反向检查**漏报子运行**、**漏报 skipped** 以及**漏报已取/已执行步骤条目**。
- **关联、身份与唯一性核对（`category: "run"`）**：
  - 生产格式不含条目 `item.runId` 时，按 `parent_wait = "item-" + item.id`、`idempotency_key = "dev/night-<日期>-<id>/"` 或 `item-<id>/start` 记录的子运行 ID 关联子运行；条目带显式 `runId` 时，还要逐项核对条目 `id` 与该子运行的 `parent_wait`、`idempotency_key`、`input.id` 一致，对不上或子运行缺身份字段都判不一致。校验子运行归属本晚父运行，禁止重复引用同一子运行或重复条目 `id`。
  - `skipped` 条目必须同时满足：在 T3 有效取活清单里（旧版 `plan` 或新版 `pick`/`store:pick`/可归属 `claimed`，单独的 `gate` 不计入取活清单）、`gate-<id>` 记录 `go=false`、报告的 `reason` 与 `gate.why` 一致、且 T3 没有对应子运行与 `item`/`after` 步骤；缺取活证据、仅被预检剔出、缺 `gate` 记录或跳过原因不符都判不一致。
  - 状态严格按 `workflows/paios.ts` 的终态规则，结合子运行与关联 `item-<编号>` 步骤返回值统一核对：`merged` ↔ `completed`（且非「按要求不合并」开头）；`waiting-owner` ↔ 非 `completed` 终态（`stopped`/`failed`/`cancelled`）且原因以 `等常浩` 开头；`parked` ↔ 非 `completed` 终态（`stopped`/`failed`/`cancelled`）且原因不以 `等常浩` 开头（进行中的 `waiting`/`running` 状态不计入终态，子运行与 `item` 步骤终态冲突亦判不一致）。
- **PR 对应与唯一性核对（`category: "pr"`）**：每条 `merged` 记录校验 `prUrl` 合法且未重复列出；必须在 T3 找到该子运行的 PR 地址证据（`result_json.prUrl`、其步骤的 `result_json.prUrl` 或 `workflow_run_references`）且与报告一致，缺证据明确标「缺少 PR 地址证据」判不一致，不能只凭 GitHub 已合并放行；同时 GitHub 上真实已合并且 `mergedAt` 落入 `[from, to)`，子运行身份与状态也已通过核验。
- **唯一计数与停班核对（`category: "count" | "night"`）**：以 T3 独立提取的子运行、`plan`/流水线+`gate` 核实的跳过条目、双向核验过的 PR 验核 `counts.merged`、`counts.parked`、`counts.waitingOwner`、`counts.skipped`；存在 `paios/night/<日期>/count` 时同步核对 `night.count`（不含预检剔出）；若报告显式声明了 `halted`/`halt`/`haltReason`，同时核对 `night.halt`。
