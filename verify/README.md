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
- 在终端打印面向非技术读者的中文纯文字摘要。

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
| `github.status` | `"ok" \| "partial" \| "error"` | 数据采集完整性。项目清单读失败或任一仓库查询报错不会静默当 0 | 脚本根据报错汇总 |
| `github.repos` | `string[]` | 纳入核对的 `owner/repo` 列表 | `projects.json` + `personal-ai-os` |
| `github.projectsLoadError` | `string \| null` | 读取 `projects.json` 失败时的原因，正常为 `null` | 本地文件读取 |
| `github.totals.commits` | `number` | 时段内默认分支上的提交总数（按 `sha` 去重） | `gh api --paginate --slurp repos/{repo}/commits?since=...&until=...` |
| `github.totals.openedPrs` | `number` | 时段内新创建的 PR 总数（按 `createdAt` 落入 `[from, to)`） | `gh pr list --state all --search "created:..."` |
| `github.totals.mergedPrs` | `number` | 时段内已合并的 PR 总数（按 `mergedAt` 落入 `[from, to)`） | `gh pr list --state merged --search "merged:..."` |
| `github.hourly[]` | `Array` | 按北京时间整点聚合：`{ hour, commits, openedPrs, mergedPrs }`，`hour` 形如 `2026-12-01 23:00` | 对以上三项按北京时间小时分桶 |
| `github.byRepo[]` | `Array` | 分仓库计数：`{ repo, commits, openedPrs, mergedPrs, errors }` | 同上 |
| `github.mergedPrList[]` | `Array` | 时段内已合并 PR 明细：`{ repo, number, title, url, mergedAt, mergedAtBeijing }` | `gh pr list --state merged` |
| `github.warnings` | `string[]` | 告警（如 PR 查询触及 1000 条上限可能截断） | 脚本校验 |
| `github.errors` | `string[]` | 单仓查询失败的具体错误 | `gh` 错误输出 |

### `t3`（T3 工作流运行）

| 字段 | 类型 | 含义 | 来源 |
|---|---|---|---|
| `t3.status` | `"ok" \| "error"` | 只读打开并查询 `workflow_runs` 是否成功 | `node:sqlite` (`readOnly: true`) |
| `t3.dbPath` | `string` | 读取的 SQLite 文件路径 | CLI / 默认 `~/.t3/userdata/statev2.sqlite` |
| `t3.error` | `string \| null` | 数据库缺失、损坏或缺表时的错误原因 | SQLite 异常捕获 |
| `t3.totalRuns` | `number` | 运行区间与 `[from, to)` 有重叠的工作流 run 数 | `workflow_runs` 表 |
| `t3.totalActiveMinutes` | `number` | 时段内「至少有一个 run 在跑」的累计分钟数（并发 run 重叠时间合并计算，不重复计） | 对重叠区间做区间并集后求和 |
| `t3.runs[]` | `Array` | 每个重叠 run 明细：`{ runId, workflow, title, status, detail, startedAt, startedAtBeijing, endedAt, endedAtBeijing, durationMinutes, parentRunId, idempotencyKey }` | `workflow_runs` 表 |
| `t3.hourly[]` | `Array` | 按北京时间整点统计：`{ hour, activeMinutes, runCount }`。`activeMinutes` 为该小时内有 run 在跑的并集分钟数（≤ 60），`runCount` 为与该小时重叠的 run 个数 | 区间裁剪到北京时间整点 |

### `mainChecks`（主干检查通过率前后对比）

| 字段 | 类型 | 含义 | 来源 |
|---|---|---|---|
| `mainChecks.status` | `"ok" \| "partial" \| "error"` | 查询完整性 | 脚本汇总 |
| `mainChecks.summary.reposWithActions` | `number` | 存在 GitHub Actions 运行记录的仓库数 | `gh run list --branch main --limit 40` |
| `mainChecks.summary.reposWithoutActions` | `number` | 无 Actions 运行记录、标记为「无检查」的仓库数 | `gh run list` 返回空数组 |
| `mainChecks.summary.reposErrored` | `number` | 查询失败的仓库数 | `gh` 异常捕获 |
| `mainChecks.summary.before` | `object` | 时段前（`createdAt < from`）汇总统计：`{ total, decisive, passed, failed, other, passRate }` | 同上 |
| `mainChecks.summary.after` | `object` | 时段开始后（`createdAt >= from`，含时段内及之后）汇总统计，结构同 `before` | 同上 |
| `mainChecks.summary.during` | `object` | 仅时段内（`from <= createdAt < to`）的统计，供细查 | 同上 |
| `mainChecks.summary.strictlyAfter` | `object` | 严格晚于时段结束（`createdAt >= to`）的统计，供细查 | 同上 |
| `mainChecks.summary.delta` | `number \| null` | `after.passRate - before.passRate`（任一侧无有效结论时为 `null`） | 计算值 |
| `mainChecks.summary.degraded` | `boolean \| null` | 主干通过率是否变差（`delta < 0`） | 计算值 |
| `mainChecks.byRepo[]` | `Array` | 分仓库详情：`{ repo, branch, status ("无检查" \| "ok" \| "error"), hasActions, sampleCount, before, after, during, strictlyAfter, error }` | `gh run list` |

> **通过率口径**：仅以已结束且有明确成败结论的运行为分母（`decisive = passed + failed`）。`conclusion === "success"` 计入 `passed`；`failure` / `timed_out` / `startup_failure` / `action_required` 计入 `failed`；`cancelled` / `skipped` / `neutral` / `stale` 或进行中的运行单列在 `other`，不拉低通过率。

### `reverts`（合并后退回 PR）

| 字段 | 类型 | 含义 | 来源 |
|---|---|---|---|
| `reverts.status` | `"ok" \| "partial" \| "error"` | 查询完整性 | 脚本汇总 |
| `reverts.windowFrom` / `reverts.windowTo` | `string` | 核对窗口：`[from, to + 24h)`（北京时间 ISO） | 由核对时段向后延 24 小时 |
| `reverts.count` | `number` | 命中的退回类 PR 数量 | `gh pr list --state all` + `--state merged` 去重 |
| `reverts.prs[]` | `Array` | 命中明细：`{ repo, number, title, url, state, createdAt, createdAtBeijing, mergedAt, mergedAtBeijing, matchedBy ("body" \| "title") }` | 同上 |
| `reverts.warnings` / `reverts.errors` | `string[]` | 上限截断告警或查询失败原因 | 脚本校验 |

> **退回判定规则**：正文包含 `This reverts commit`，或标题以 `Revert` 开头（不区分大小写，如 `Revert "..."`、`revert: ...`）。标题里碰巧出现「撤回」「回滚」等中文字样不计入。

### `buttonClicks`（常浩点推荐按钮次数）

| 字段 | 类型 | 含义 | 来源 |
|---|---|---|---|
| `buttonClicks.status` | `"ok" \| "部分覆盖" \| "没算"` | 汇总状态；任一天拿不到即标 `"没算"`，绝不估算 | `session_retro.py scan` |
| `buttonClicks.reason` | `string \| null` | 标为 `"没算"` 时的具体原因 | 脚本错误信息 |
| `buttonClicks.source` | `"claude"` | 当前固定只扫 Claude 会话记录 | `session_retro.py --source claude` |
| `buttonClicks.days[]` | `Array` | 按北京时间自然日逐天统计：`{ date, status ("ok" \| "部分覆盖" \| "没算"), reason, coverageStatus, shortMessagesTotal, equalButton, equalRecommended }` | 每日 `signals.json` 中的 `signals.repeats.short_equal_button_total`、`short_equal_recommended_total`、`short_messages_total` |
| `buttonClicks.totalEqualButton` | `number \| null` | 全部日期都成功时的合计值；只要有任意一天 `"没算"` 即为 `null` | 每日 `equalButton` 求和 |
| `buttonClicks.totalEqualRecommended` | `number \| null` | 同上，对应命中 AI 首个推荐按钮的次数 | 每日 `equalRecommended` 求和 |

### `reportComparison`（与夜班报告逐项对照）

对照目标：`~/Library/Application Support/personal-ai-os/reports/<日期>.json`（格式见 `docs/接口约定.md` 第 3 节）。

| 字段 | 类型 | 含义 | 来源 |
|---|---|---|---|
| `reportComparison.exists` | `boolean` | 对应日期的夜班报告文件是否存在 | 本地文件检查 |
| `reportComparison.reportPath` | `string` | 尝试读取的报告绝对路径 | 配置目录 + `<日期>.json` |
| `reportComparison.status` | `"无报告" \| "一致" \| "不一致"` | 整体对照结论 | 所有 `checks` 均为「一致」才为 `"一致"` |
| `reportComparison.error` | `string \| null` | 报告 JSON 无法解析或格式畸形时的错误说明 | JSON 解析 |
| `reportComparison.mismatchCount` | `number` | 结论为「不一致」的核对项数量 | 统计 `checks` |
| `reportComparison.checks[]` | `Array` | 逐项核对明细：`{ category ("pr" \| "run" \| "count" \| "report"), target, status ("一致" \| "不一致"), detail }` | 见下 |

逐项核对规则：
- **`category: "pr"`**：报告里每条 `status === "merged"` 的记录，核对其 `prUrl` 在 GitHub 上是否真的已合并（`MERGED`），且 `mergedAt` 落入本次 `[from, to)` 时段内（若不在项目清单的合并名单里，会额外用只读 `gh pr view` 查证）。
- **`category: "run"`**：报告里每条记录的 `runId` 在 T3 `workflow_runs` 中是否存在，且状态与 `docs/接口约定.md` 约定一致（`merged` ↔ `completed`；`parked` ↔ `stopped` 且 `detail` 不以 `等常浩：` 开头；`waiting-owner` ↔ `stopped` 且 `detail` 以 `等常浩：` 开头，或 `waiting`）。
- **`category: "count"`**：核对报告 `counts.merged`、`counts.parked`（以及存在时的 `counts.waitingOwner`）是否分别与 `items` 计数、T3 对应 run 状态数及 GitHub 时段内已合并 PR 数一致。
