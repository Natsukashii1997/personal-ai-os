# 独立核对脚本（`verify/check.mjs`）

核对夜班或任意时段里真实做成了什么。不信任任何 AI 的自述，只从三处原始记录只读计算：

1. GitHub：本机 `gh` 只读查询。
2. T3 数据库：`~/.t3/userdata/statev2.sqlite`，只读打开。
3. 本机 Claude 会话记录：复用 my-skills 里 session-retro 的扫描脚本。

自己算完，才和夜班报告逐项对照。

用法：`node verify/check.mjs --help`。结果写到 `~/Library/Application Support/personal-ai-os/verify/<日期>.json`，终端打印给不懂技术的人看的中文摘要。

几条取舍（实现和边界以代码和 `tests/verify.test.mjs` 为准）：

- 算不出来就写「未知」或「没算」，不当成 0，也不估算。
- 夜班报告只认这一晚自己的父运行，报告里自称是哪一班不算数。
- 写结果的目录只能在上面那个目录里，碰到符号链接、和报告或输入文件重合的路径都不写。
- 和夜班报告的格式靠 `tests/contract.test.mjs` 对账：真实夜班工作流代码在假 T3 里完整执行一晚、写出报告，这个脚本拿同一份记录核对，必须逐项一致。

## 按真实交付核对投入（#115，A1）

在本机仓库根目录执行 `node verify/delivery-cost.mjs`。它按需读取一次 T3 的 SQLite 快照，把 JSON 打到标准输出，遇到打不开库、表结构缺失、结果损坏或身份副本冲突时返回非零且不出半张表。无需启动 T3、工作台或打开 GitHub。输出含本地运行编号和仓库地址，留在本机。停止使用只需不再执行命令。它不建文件、不改结果页、原报告、工作流和调度。

先看 `total` 和 `buckets`，再按 `pulls` 里的完整仓库和 PR 编号找到 `runs`，对照 `rows` 的运行编号。每一行保留原状态 `status`、核对结果 `outcome`、父运行和等待点。首发、试跑、续办分别记为 `first`、`trial`、`resume`。`resumedFrom` 指向原开发运行，`root` 只表示可核实的原运行候选。一个 PR 完成不能推导整件目标已完成。

- `assigned` 有可核对的归属。父级协调只记在父运行，子运行按派出、等待及原项目认领。保留夜班派出关系。仓库和分支取当时工作流成功回读的 `repo-full`、`head-0` 或 `resume-pr`，续办须有唯一同项目来源及同一 PR。不会补查远端当前状态。
- 每个子运行单独核对派发、等待、身份、版本和先后顺序。个别记录缺失时，父级协调标为待核对，其他证据完整的子运行仍保留自己的 PR 小计。父任务身份、拆解确认或交接凭据冲突时，不能借父任务认领。核实为试跑的子运行即使没有 PR，仍记为 `trial`，成本留在 `unassigned`。
- `shared` 有多个根运行引用同一 PR。只看该 PR 合计，不能向各目标分摊。`unassigned` 保存无 PR、旧版缺证据、身份冲突或在途等情况，逐行看 `reason`。有单一地址线索但不能归属的运行不进 PR 小计，相关 PR 的 `unresolved` 列出其编号。正文相同、时间接近都不用于合并。
- 各成本字段按三组相加应与全库相等。`pulls[].resumed` 已包含在该 PR 的 `cost` 内。`agents` 按运行编号与步骤名计一次，等于实现 `impl`、审查 `reviews`、返修 `fixes` 和其他 `other` 之和。`returned` 是审查要求修改的次数。`failed`、多次尝试 `retried`、尝试数不明 `attemptsUnknown` 都是交叉计数。
- `knownMs` 累加有有效起止记录的 Agent 步骤，含失败，排除等待。缺失或矛盾的区间在 `unknownTime` 单列。重试只有一个区间时仍只加一次，尝试明细不完整。并行步骤可能重叠，不能据此推断墙钟时间、本人投入、模型调用数、费用或节约幅度。
- `answers` 只数已回答的原始提问。`requests` 单列本人验证与登记，`changes` 只列派发凭据核实的交出、接回、调整截止和到期。仅登记后收工的接回不算生效。

用 `node --test tests/delivery-cost.test.mjs` 复跑合成样本与临时数据库。真实对照另外从只读库按运行分组复算步骤数和毫秒，再以同一时刻比较原报告及 7 天、30 天复盘。

## 按目标核对交付（A2）

已运行的工作台上只读访问 `http://127.0.0.1:4317/api/goals`。先看 `goals` 的范围、`engineering` 和 `paused`，再从 `units` 按成员编号查必交项和历次尝试。最后查 `rows` 的原结论与成本，保留无 PR、失败和续办。旧的 `node verify/delivery-cost.mjs` 仍按 PR 统计。两种视角的投入不能相加。独立审查和思维评审单列。修订契约见[接口约定 5.14](../docs/接口约定.md#514-目标关联和修订核准)。

用 `node --test tests/goal*.test.mjs tests/delivery-cost.test.mjs tests/dispatch-evidence.test.mjs` 复跑合成任务、回执丢失、冲突、撤回和冻结核准。真实记录核验时只读正式 T3 库，修订另用隔离的工作台数据目录。不要把演练修订写到正式目标记录。
