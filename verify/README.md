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
