# 开发实录与坑

踩过的坑记在这里，Claude 和 Codex 都读。排障、发布、改脚本之前，先搜一遍：`grep -n 关键词 docs/LESSONS.md`；换个项目也成立的坑在全局 `/Users/nat/Documents/ChatGPT/个人/work/agent-kit/LESSONS.md`（G-xx），也搜一遍。

## 怎么写

- 每轮交接时自问「本轮踩到新坑了吗」：有就在下面追加一条，并在 CURRENT.md 的交接里写「本轮新坑：L-xx」；没有就写「无」。
- 一条一个坑，编号只增不改。写现象、根因、正确做法、证据。证据写到能查的程度（提交号、文件与章节、证据目录）；查不到就写「未核实」，不编。
- 结论被推翻时改条目并注明日期，不删。

## 怎么升级

- 同类坑第 2 次出现：把正确做法写进 AGENTS.md 或 docs/OPERATIONS.md（一句话硬约束进 AGENTS.md，操作细节进 OPERATIONS.md），条目的「升级」改成写到了哪里。
- 能用机器判定的：写成测试或脚本（如 agent-kit 共用的 `git-hooks/check-rules.mjs`，推送前和 CI 都跑），条目注明。
- 换个项目也成立的（不依赖本项目的业务、页面、发布脚本）：提议提升到全局坑 `/Users/nat/Documents/ChatGPT/个人/work/agent-kit/LESSONS.md`，写成 G-xx；原条目保留，末尾加一行「提升：已提升为全局 G-xx（日期）」。只出提案，用户批准才写。
- 条目超过约 30 条时整理一次：已升级、且之后没再犯的，归档到 `docs/history/`。
- 「升级」一行每条都要有，开头写层级词〔结构〕〔机检〕〔体检〕〔文字〕〔提醒〕之一，再写状态（未升级 / 不升级 / 部分升级 / 已升级 / 关闭）、日期、编号和去处；还没升级的写「〔提醒〕未升级。」。坑本身已被代码消除、不再需要升级的写「〔层级〕关闭（日期，依据）：证据」，层级写现在靠什么守住（回归测试没接进必经检查的写〔提醒〕），原来的记录保留。层级的含义和怎么选，以全局 LESSONS「怎么升级」为准。共用的 `check-rules` 会查。

---

还没有条目，第一条从 L-01 起，格式：

```markdown
## L-01 <一句话现象>（<YYYY-MM-DD>）

- 现象：
- 根因：
- 正确做法：
- 证据：
- 升级：〔提醒〕未升级。
```

## L-01 改了软链指向的工作流文件，T3 不重新加载（2026-12-02）

- 现象：`~/.t3/workflows/paios.ts` 是指向本仓库 `workflows/paios.ts` 的软链；改了仓库里的文件，T3 仍跑旧版本（新加的 `paios-review@2` 没出现）。
- 根因：T3 只监听 `~/.t3/workflows/` 文件夹本身的变化，软链目标文件变了不会触发事件。
- 正确做法：改完工作流文件，执行 `rm ~/.t3/workflows/paios.ts && ln -s <仓库>/workflows/paios.ts ~/.t3/workflows/paios.ts` 重建软链；再在 `~/.t3/userdata/logs/server.trace.ndjson` 里查最新一条「Workflows registered」或「not taken」，确认版本号对。
- 证据：12-02 01:37 两次 `touch` 后 `paios-review` 仍是 @1；01:39 重建软链后变成 @2。
- 升级：〔提醒〕未升级。

## L-02 执行方做验收时拿真实 T3 开关试，夜班被意外开起来（2026-12-02）

- 现象：12-02 00:35 夜班 `paios-night` 自己开了班，没人拨开关；`paios/autoloop` 键事后已不存在。
- 根因：工作台那一单（personal-ai-os#2）的验收标准写着「开关打开后 store 里是 on: true」，Antigravity 在真实 T3 上写了开关又删掉；夜班巡视每 5 分钟看一次，正好赶上。
- 正确做法：给执行方的简报里，凡是要写 T3 store、启动工作流的验收，一律要求用假的 `t3`（注入）测；真实环境的开关只由调度会话或常浩拨。夜班每件开工前的门：开关键不存在也按「关」处理（12-02 01:46 已改）。
- 证据：`t3 workflow list` 里 `paios-night-tick` 16:35:53Z 那一轮 completed、`paios-night` 58b54f21 同时开始；12-02 01:20 `t3 workflow store list paios/` 没有 `paios/autoloop`。
- 升级：〔提醒〕未升级。

## L-03 Codex 用最高推理档审查，不到 1 小时用完 5 小时额度（2026-12-02）

- 现象：12-02 00:41 Codex 额度刚重置，到 01:31 已经 100%（5 小时窗口），每周额度从 50% 涨到 65%。期间它跑了：1 个验证步骤、4 次 PR 审查（推理档 max）。
- 根因：Plus 档额度小，max 档每次审查消耗大。
- 正确做法：夜班审查不能只靠 Codex；工作流按额度自动换家（`tryAgents` + `paios/quota/<家>`），Codex 恢复后再接回。要不要把 Codex 审查档位从 max 降下来，由常浩定（12-01 他定的是「极高」）。
- 证据：`node agent-kit/tools/probe-agents.mjs` 00:41 与 01:31 两次输出。
- 升级：〔提醒〕未升级。

## L-04 工作流改了步骤名，工作台按旧名推断「谁在做」，不报错只显示错人（2026-12-02）

- 现象：`paios-dev` 第 3 版把步骤改成 `impl-0`、`review-0-0`、`fix-0-1`，并按额度跳过某家；工作台仍按旧名（`impl`、`impl-fallback`）和派单时选的执行方推断，issue-2 实际是 Claude 在做，页面写 Antigravity；「当前步骤」也直接露出 `review-0-quota-wait-0` 这种原始名字。
- 根因：工作台从 `t3 workflow show` 的步骤名反推执行方，和 `workflows/paios.ts` 的 `tryAgents` 命名是隐式约定，改一边另一边不会报错。
- 正确做法：改 `workflows/paios.ts` 的步骤名或换家逻辑时，同时搜 `workbench/server.mjs` 的 `agentForStep` / `inferCurrentActor` 和 `workbench/public/app.js` 的 `translateStepName`，在 `tests/workbench.test.mjs` 补对应步骤名的用例。执行方以 `<棒>-avail-<n>` 步骤记下的可用名单为准，不以派单时选的为准。
- 证据：12-02 01:54 只读打开真实工作台，issue-2 一行「impl-0 | Antigravity」；修后同一行「实现中 | Claude」（证据目录 `issue-2-workbench/workbench-v3-real-readonly.png`）。
- 升级：〔提醒〕未升级。

## L-05 T3 里的执行方中途读不了「文稿」下的主仓库 git 数据，提交和推送全失败（2026-12-02）

- 现象：12-02 约 11:58 起，paios-dev 运行 07bee198 里 Claude 执行方在 T3 worktree（`~/.t3/worktrees/...`）跑 `git status`、`commit`、`push` 都报 `.../personal-ai-os/.git/packed-refs: Operation not permitted`；开头还能用，等了约 10 分钟仍不可读，工作流以「放一边」结束，做好的改动留在 worktree 里没提交。12:45 起新的审查运行又能正常建 worktree、读写 git。
- 根因：未查实。worktree 的 `.git` 指向 `~/Documents/.../.git`，受 macOS「文稿」隐私权限保护；执行方当时没开沙盒（`sandbox_enabled:false`），所以是系统隐私权限拦的，可能是某个子程序的文稿权限弹窗在等人点，或权限一度被收回。同类见全局 G 条目里 launchd 读 `~/Documents` 被拦那条。
- 正确做法：执行方报 `Operation not permitted` 且路径在 `~/Documents` 下时，不重试、不改代码；调度会话（有文稿权限）去那个 worktree 代为提交、变基、跑测试、推送开 PR，在 PR 正文写明代提交。夜班前看一眼最近的工作流日志有没有这个报错（`grep -l "Operation not permitted" ~/.t3/userdata/logs/provider/*.log`）。
- 证据：`~/.t3/userdata/logs/provider/events.workflow-ac0876798db17b47a3f2d71c7a0a4aa9a20b36612be2837670e2d7c57789304f.log`；代提交后的 PR #14。
- 升级：〔提醒〕未升级。再出现一次就把仓库或 worktree 的 git 数据挪出「文稿」，或给夜班开班前加一次读 `.git` 的自检。

## L-06 launchd 起的工作台机器一忙就调 t3 超时，终端里跑同样的命令却不超时（2026-12-05）

- 现象：12-05 工作台装成开机自启后，整机负载平均 100 多（别的应用占满 CPU）时，总览和放进队列全部报「调用 t3 超时（15000ms）」；同一时刻终端里 `t3 workflow store list` 只要 6～9 秒。
- 根因：plist 没写 `ProcessType`，launchd 对这类任务施加轻度限流（CPU 和磁盘带宽，等同 `Standard`），机器一忙它起的子进程（t3）就被压得更慢，并行几条就超过 15 秒。
- 正确做法：本项目工作台写 `<key>ProcessType</key><string>Interactive</string>`。适用条件：服务的活都由页面引起（常浩点按钮；页面可见、停止和派单两个弹窗都关着时每 15 秒自动刷新一次总览；开班预检弹窗开着、预检没结束时每 3 秒查一次预检进度，页面切到后台也照查。见 `workbench/public/app.js` 的 pollMs、precheckPollMs），响应快慢直接决定页面能不能用（每次刷新都要并行调 t3，超时就整页报错）。没用 `Adaptive`：它按 XPC 连接的活跃程度在后台档和交互档之间切换，工作台是普通 HTTP 服务、不走 XPC，用了等于一直在后台档。代价：工作台干活时不再让着别的应用，可能和它们抢 CPU 和磁盘；页面一直开着且在前台时，每 15 秒都会有一阵这样的抢占（每次几秒）；预检进行中切到后台也还在查。页面关掉，或切到后台且没有在跑的预检，才不再占资源。权衡下来接受：页面开着本来就是常浩在用，慢到超时更糟；嫌抢占时可以关掉页面。纯后台定时任务（夜班检查、备份）不照搬，留默认或写 `Background`。
- 证据：本会话 12-05 09:50 的对照实验（同一负载下，已装 plist 加这一项前后各测 `/api/overview`：15.7 秒且全部超时 → 约 5 秒、无报错）；`man launchd.plist` 的 ProcessType 一节。
- 升级：〔机检〕已升级（2026-12-05）：`tests/workbench-service.test.mjs` 断言安装写出的 plist 顶层字典里有 `ProcessType Interactive`（注释掉或写进嵌套字典都会变红）。别的项目里同样「平时空闲、点一下要马上出结果」的 launchd 服务也没写，建议按上面的适用条件提升为全局坑。
