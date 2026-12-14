# 当前状态

更新：2026-12-14 00:33。前三阶段常浩已验收。第四阶段 #104、PR #105 首轮返修，唯一下一步是按本次提交复审核准。未合并、未发布。旧交接见 docs/history/CURRENT-2026-12.md。

## #107 模版页截图接入图片就绪与截帧核对（2026-12-14，Antigravity，常浩两次答复确认；已提交、未合并、无需发布）

- 时间：开工 `2026-12-14 18:19`。接通 #109、#111 到模版页十二组定稿对照，慢图等到解码、真缺图明确指出，保留全部原断言。
- 改了哪些文件：`tests/decided-ui.test.mjs` 让 `shot` 接受可选单帧截屏回调（首页默认行为不变），模版页定稿与真页面切换六条工作流 × 两种模式后，以固定选择器 `#wfViz img` 调用 `imagesReady(..., { showPath, capture: () => p.shot() })` 完成每次连续帧稳定截图；`templateIconPath` 仅放行已锁指纹的本项目四枚图标路径（定稿本地文件与真页面本地服务分侧核实），未知地址和查询串保留隐藏；失败时附带哪边（定稿/真页面）、哪条流程、哪种模式及原始 `ImageNotReady` 的第几张图与原因；补 1 条图标路径核实单测，原有全部断言、容差和差异图不变。CURRENT.md 超篇幅上限，最旧一节原样挪到 `docs/history/CURRENT-2026-12.md`。
- 测试：改前对照证据见 `~/Library/Application Support/personal-ai-os/evidence/107-live-before-164541/`（`ICON_CASE=delay` 误报 2 组像素差 223px，`ICON_CASE=missing` 仅报 4 组像素差）。改后：`node --test tests/decided-ui.test.mjs` 原样结果 `ℹ tests 11` / `ℹ pass 11` / `ℹ fail 0`；`ICON_CASE=delay`（`/icons/gpt.svg` 延迟 1601ms）`ℹ tests 1` / `ℹ pass 1` / `ℹ fail 0`；`ICON_CASE=missing` 立即报 `真页面 模版页 分步推进-在场：图片缺失：选择器 #wfViz img 第 2 张，src http://127.0.0.1:<port>/icons/gpt.svg；HTTP 404`（`ℹ fail 1`）；`node --test tests/*.test.mjs` 原样结果 `ℹ tests 559` / `ℹ pass 559` / `ℹ fail 0` / `ℹ skipped 0`。原始日志在 `~/Library/Application Support/personal-ai-os/evidence/107-live-after-20261214/`。
- 验证环境：替身（本机 chrome-headless-shell 加 fakeWorkbench，以及仅本地测试进程生效的 `controlled-icon.mjs` 拦截 `/icons/gpt.svg`）。未在真实环境验证：没在 CI 的 Ubuntu 上跑。
- 外部前提与实测：依赖已合入的 `imagesReady` 与 `capture` 截帧核对及本地 Chrome；改后在真实 Chrome 上分别实测正常、1.6 秒延迟、ENOENT 缺失三种条件，日志见 `~/Library/Application Support/personal-ai-os/evidence/107-live-after-20261214/`（`decided-ui.log`、`delay.log`、`missing.log`、`full.log`）。
- 遗留：无新增。
- 本轮新坑：无。

## #110 截帧第三轮返修（2026-12-14，Claude，按 PR #111 第三次审查意见返修；已提交、未合并、无需发布）

- 时间：开工 `2026-12-14 17:42`（写交接时记，开工时没记）。审查指出一条：截帧路径上就绪探针在截止后才送回「加载失败」时仍去取证，后面的取证核对不回应，要再等一次页面调用的余量才报超时（审查方替身实测期限 100 毫秒、探针 171 毫秒返回，393 毫秒才报）。
- 改了哪些文件：`tests/helpers/image-ready.mjs` 截帧路径上，加载失败那张的取证里每次等待（就绪探针、请求记录、取证核对）返回后先看截止时间，到点就不再取证或核对，直接报「超时」，写明第几张、脱敏地址；丢过帧的照旧补上丢帧原因。不截帧的路径未改。`tests/image-ready-capture.test.mjs` 新增 2 条（无丢帧、丢帧后两种情况下探针迟到加取证核对不回应，测实际耗时上界），共 21 条；原 19 条和 `tests/image-ready.test.mjs` 83 条未改。CURRENT.md 篇幅超上限，最旧一节原样挪到 docs/history/CURRENT-2026-12.md。
- 测试：新 2 条配改前辅助模块（`a4a207a`）`ℹ pass 0` / `ℹ fail 2`（报的是「页面没有回应就绪检查」，多等了核对余量）；改后 `ℹ pass 2` / `ℹ fail 0`；`node --test tests/image-ready-capture.test.mjs tests/image-ready.test.mjs` 连跑 5 次均 `ℹ pass 104` / `ℹ fail 0`；`node --test tests/*.test.mjs` 原样结果 `ℹ tests 558` / `ℹ pass 558` / `ℹ fail 0` / `ℹ skipped 0`。原始输出在 `~/Library/Application Support/personal-ai-os/evidence/20261214-110-s1-review-fix3/`（before.txt、after.txt、repeat-1..5.txt、full.txt）。
- 验证环境：替身（chrome-headless-shell 加本机夹具；探针迟到、核对不回应用测试里包一层的页面对象演）。未在真实环境验证：没在 CI 的 Ubuntu 上跑；没接定稿页和真页面，留给 #107。
- 外部前提与实测：无新增外部前提；耗时在本机实测：探针约 170 毫秒送回，改后断言 160～320 毫秒内报出并通过；丢帧那条探针约 870 毫秒送回，断言 1020 毫秒内报出并通过。
- 审查：受审 `67908bf`。`change-review.mjs review` 交 Codex 审 3 项（`tests/helpers/image-ready.mjs:70` 原有测试内容被删改，`:187`、`:192` 观察器里两句提前返回被识别成缩小测试范围），结论均「通过」，原文在 `~/Library/Application Support/agent-kit/change-guard/reviews/20261214T095759-9205-Natsukashii1997_personal-ai-os.md`；`change-review.mjs pr` 已刷新 PR 正文的改动清单，结论「可以合并」（本地分支名和远端不同，用临时包装给 `gh pr view` 补上 PR 号才定位到）。
- 遗留：不截帧的路径有同样的余量（探针迟到时取证核对最多再等约 200 毫秒），按本步约束未改。
- 本轮新坑：无。

## #110 截帧第二轮返修（2026-12-14，Claude，按 PR #111 第二次审查意见返修；已提交、未合并、无需发布）

- 时间：开工 `2026-12-14 17:38`（写交接时记，开工时没记）。审查指出两条：截图时临时加进一张匹配的图、截完又移走，前后两次查到的节点一样，含未核验图的帧被采用；丢帧后核验的失败结论越过截止时间才得出，仍报「缺失」。
- 改了哪些文件：`tests/helpers/image-ready.mjs` 就绪那一刻（和指纹同一次页面调用）开一个观察器，每次文档里节点或属性变化后按选择器重查，匹配节点或次序和就绪时有一次不同就记下，截完核对时一并看、记过就丢这一帧，观察器在核对里断开、同时最多留 8 个；截帧路径上缺失、解码失败的结论在截止时间之后才得出的，不采用，按「超时」报。不截帧的路径未改。`tests/image-ready-capture.test.mjs` 新增 3 条（临时加图又移走、无关图进出不丢帧、迟到的缺失结论），共 19 条；原 16 条和 `tests/image-ready.test.mjs` 83 条未改。CURRENT.md 篇幅超上限，最旧一节原样挪到 docs/history/CURRENT-2026-12.md。
- 测试：新 3 条配改前辅助模块（`804fec4`）`ℹ pass 1` / `ℹ fail 2`（过的那条是「无关图不丢帧」，改前本来就该过）；改后 `ℹ pass 3` / `ℹ fail 0`；`node --test tests/image-ready-capture.test.mjs tests/image-ready.test.mjs` 连跑 5 次均 `ℹ pass 102` / `ℹ fail 0`；`node --test tests/*.test.mjs` 原样结果 `ℹ tests 556` / `ℹ pass 556` / `ℹ fail 0` / `ℹ skipped 0`。原始输出在 `~/Library/Application Support/personal-ai-os/evidence/20261214-110-s1-review-fix2/`（before.txt、after.txt、repeat-1..5.txt、full.txt）。
- 验证环境：替身（chrome-headless-shell 加本机夹具；迟到那条用测试里包一层延时的页面对象演）。未在真实环境验证：没在 CI 的 Ubuntu 上跑；没接定稿页和真页面，留给 #107。
- 外部前提与实测：依赖浏览器在一个任务结束、画下一帧之前先跑完变化观察器的回调（HTML 事件循环规定的次序），同一任务里加了又删的不会画出来，也就不记；本轮「临时加图」那条在真实 Chrome 里实测记到了。
- 审查：受审 `6865e15`。`change-review.mjs review` 交 Codex 审 3 项（`tests/helpers/image-ready.mjs:70` 原有测试内容被删改，`:186`、`:191` 观察器里两句提前返回被识别成缩小测试范围），结论均「通过」，原文在 `~/Library/Application Support/agent-kit/change-guard/reviews/20261214T094041-37210-Natsukashii1997_personal-ai-os.md`；`change-review.mjs pr` 已刷新 PR 正文的改动清单。
- 遗留：观察器看整个文档的节点和属性变化，页面在截图期间别处频繁改动时每次都要按选择器重查一遍，只在截图窗口里开着。
- 本轮新坑：无。

## #110 截帧首轮返修（2026-12-14，Claude，按 PR #111 审查意见返修；已提交、未合并、无需发布）

- 时间：开工 `2026-12-14 17:40`。审查指出三条：核验结果在截止后才送回仍去截图并采用；等别的图解码期间某张图同址重载，沿用上一次加载的解码结果；交接缺推送后改动清单两项结果。
- 改了哪些文件：`tests/helpers/image-ready.mjs` 截帧路径在启动截图前、采用帧前都核对同一截止时间，过了报「超时」并写明卡在哪一步；截帧时解码前后各记一次指纹，不一样就作废这一轮、重新解码。不截帧的路径未改。`tests/image-ready-capture.test.mjs` 新增 3 条（就绪迟到、核对迟到、解码期间同址重载），共 16 条；原 13 条和 `tests/image-ready.test.mjs` 83 条未改。
- 测试：新 3 条配改前辅助模块（`ecd2e42`）`ℹ pass 0` / `ℹ fail 3`；改后 `ℹ pass 3` / `ℹ fail 0`；`node --test tests/image-ready-capture.test.mjs tests/image-ready.test.mjs` 连跑 5 次均 `ℹ pass 99` / `ℹ fail 0`；全量结果见下一行。原始输出在 `~/Library/Application Support/personal-ai-os/evidence/20261214-110-s1-review-fix/`。
- 全量：`node --test tests/*.test.mjs` 原样结果 `ℹ tests 553` / `ℹ pass 553` / `ℹ fail 0` / `ℹ skipped 0`（输出在同一证据目录 full-t3-67c8db3a.txt）。
- 验证环境：替身（chrome-headless-shell 加本机夹具；迟到两条用测试里包一层延时的页面对象演）。未在真实环境验证：没在 CI 的 Ubuntu 上跑；没接定稿页和真页面，留给 #107。
- 外部前提与实测：同一节点把 src 设成同一个值，Chrome 不发请求但会再派发一次 load（本轮第 3 条新测试实测，load 计数从 0 变 1）。
- 审查：受审 `f14b483`。`change-review.mjs review` 交 Codex 审 1 项（`tests/helpers/image-ready.mjs:70` 原有测试内容被删改），结论「通过」，原文在 `~/Library/Application Support/agent-kit/change-guard/reviews/20261214T092051-3994-Natsukashii1997_personal-ai-os.md`；`change-review.mjs pr` 已刷新 PR 正文的改动清单。
- 遗留：无新增。
- 本轮新坑：无。

## 图片就绪检查加可选截帧（2026-12-14，Claude，常浩批准 #107 续篇分两步推进，本节是第 1 步 #110；已提交、未合并、无需发布）

- 时间：开工 `2026-12-14 16:46`。就绪之后到截图之间，图标可能被同址新节点替换、换成 404 或同一节点重新加载，截下的画面不一定对应已核验的图。
- 改了哪些文件：`tests/helpers/image-ready.mjs` 加可选 `capture`：就绪那一刻记指纹（文档标记，按次序每个节点的编号、加载次数、重载变化次数、移出次数、地址、加载状态），截完再比，变了只丢这一帧，在原截止时间内重新核验再截；返回 `{ images, frame }`，截图函数抛错原样上报，不回应或截止前没拿到有效帧报「超时」。页面加载记录多记一项移出次数（移出又插回时指纹也要变）。不传 `capture` 时调用和返回值不变。新增 `tests/image-ready-capture.test.mjs` 13 条；`tests/image-ready.test.mjs` 原 83 条一条未改。未改 `chrome.mjs`、模版页测试，留给 #107。
- 测试：新测试配改前辅助模块（`87c60e0`）`ℹ pass 0` / `ℹ fail 13`；改后 `node --test tests/image-ready-capture.test.mjs tests/image-ready.test.mjs` 连跑 3 次均 `ℹ pass 96` / `ℹ fail 0`；`node --test tests/*.test.mjs` `ℹ pass 550` / `ℹ fail 0`。临时去掉移出次数那行，「移出又插回」那条变红（`ℹ fail 1`），已还原。原始输出在 `~/Library/Application Support/personal-ai-os/evidence/image-ready-capture-20261214-s1/`（before.log、after-1..3.log、full.log）。
- 验证环境：替身（chrome-headless-shell 加本机夹具）。未在真实环境验证：没在 CI 的 Ubuntu 上跑；没接定稿页和真页面，留给 #107。
- 外部前提与实测：Chrome 同一文档里已加载完的地址，响应带 no-store 也照样复用：同址插入新节点、同一节点把 src 设成同一个值都不再发请求、立刻 complete；加 crossorigin 换加载方式才重新取图（本轮调试脚本实测），所以「新节点要等加载」「同节点同址重载」用加 crossorigin 演。
- 审查：PR #111。`change-review.mjs review` 交 Codex 审 1 项（`tests/helpers/image-ready.mjs:70` 原有测试内容被删改），结论「通过」，原文在 `~/Library/Application Support/agent-kit/change-guard/reviews/20261214T090304-44445-Natsukashii1997_personal-ai-os.md`；`change-review.mjs pr` 已写进 PR 正文，结论「可以合并」。
- 遗留：#107 接入时传 `capture: () => page.shot()`，取返回值的 `frame`；模版页重绘同址图标多半立刻完成，丢帧后通常一次重截就过。只核对选中的图，不管容器自己被隐藏之类的别的画面变化。
- 本轮新坑：无。

## 主线

多步任务的主线清单写在这里，状态一变就改（全局规则第 12 节「主线清单」，完整写法见 agent-kit `docs/主线清单.md`）。

标记：✅ 完成（附证据）　▶ 在做　⏳ 等前一项　❓ 等常浩决定　⏸ 常浩说先不做（写明哪天）　📌 挂起、还没定做不做　✖ 常浩说不做了

主线：个人多 AI 工作流工作台（12-13 常浩认可定位和五阶段顺序，当前授权到第四阶段）

1. ✅ 核准旧记录和分步推进报告（#91、#92，已发布，12-13 常浩验收）
2. ✅ #95、#96 两条工作流均已真实试跑、核准、选用、回退（#99、#100、#101），12-13 常浩验收
3. ✅ #102、#103 思维评审已发布，原会话收到回信、工作台重开核对通过，12-13 常浩验收
4. ▶ #104 支持白天和夜间接力，同一任务可交给托管再接回，完成的动作不重做
5. ⏳ 后台分别评估工作流与托管，按真实结果给出可验证、可撤回的建议

主线：Personal AI OS 三天上线（施工依据 [docs/最终施工方案.md](docs/最终施工方案.md)）

1. ✅ 项目骨架、私有仓库（Natsukashii1997/personal-ai-os，私有）；名册登记 PR digital-twin#466 属于例外，等常浩回「合并」
2. ✅ 验 T3 未验的四样（12-02 01:26，运行 ab526a40）：并行两家 ✅；等检查再合并 ✅（PR #5 自动合并）；Codex 当执行方 ✅ 能干活、能交回结果，但开 PR 失败 → 流程补开 PR；失败换家：失败当数据接住 ✅，Claude 没按预期超时、换家那一步没触发（夜里额度换家改用 tryAgents 实际在跑）
3. ✅ 第一条工作流 `paios-dev`（第 4 版）在真实待办上跑到合并、常浩没点：personal-ai-os#1 → PR #3（03:2x 合并）、trainee-hub#21 → PR #89（04:1x 合并）、personal-ai-os#2 → PR #4（08:00 合并）。第 4 版加了：额度换家与等待、补开 PR、返修开新线程、合并后主干变红自动退回（退回路径未实测）
4. ✅ 改规则：agent-kit#203、my-skills#184 三轮审查后 04:14 经合并执行器合并，全局规则 04:15 装机（新会话生效）
5. ✅ 放开合并、装机的例外：digital-twin#467、postpane#639、#466 于 12-02 08:0x 合并，合并规则 v4 装进 ~/.hermes（备份在证据目录 hermes-backup-*；合并官技能安装副本被 Hermes 改过，未覆盖）；常浩 08:12 重签策略（范围 057d187c7094）；名册 PR digital-twin#468 随即按策略自动合并，证明例外已放开
6. ✅ 第一次夜班（12-02 00:35–02:55，5 件，报告 02:55 已私发飞书）：合并 0、等常浩 3（#44 要登录核对挑版页、#48 要定版式、#49 改了 PRD 被判例外）、放一边 2（额度打断，续做后 #21 已合并、#17 改了 PRD 被判例外）。核对脚本与报告逐项一致
7. ✅ 核对脚本（verify/check.mjs）、工作台（workbench/，127.0.0.1:4317，真实环境验收通过）都已合并；工作台开机自启是第三天的活
8. ▶ 第二天（12-02）：
   - ✅ 夜班改成两条流水线、额度恢复即接着取活（常浩指出 02:55–07:00 空转）
   - ✅ 睡前预检 paios-precheck（每晚 21:30，剔出要常浩定的活并发飞书；白天试跑剔出 5/7 件）
   - ✅ 合并后主干变红自动退回、退回失败或结果不明整晚停班
   - ✅ Codex 审查两处关键逻辑（原第三天）：两轮意见修完合并为 PR #8（paios-dev v5、night v3），用真实小活实测：#11 全路径合并通过，#10 按设计返修 2 次后放一边
   - ✅ 今晚第二班已预设 23:00–07:00、4 个仓库、上限 10 件；工作台开机自启写成 #7 交给今晚夜班
   - 📌 第二条工作流（两家各出一版选优）：按施工方案第 8 节「来不及时砍」的第一项，额度是瓶颈（两家并行实现翻倍消耗），暂缓
   第三天：~~装工作台开机自启~~（12-05 完成）、~~两次故意测试~~（12-05 完成）、#9（Codex 列的极端情况）、#10 续做
   - ✅ 指派模式（常浩 12-02 定的真实用法，接口约定第 5 节）：#13、#14 于 12-02 下午提前合并上线（调度会话按常浩「继续」安排），真实 T3 + 工作台全流程测通（夜班 ea8fa6a3 → #19 自动合并 → 早报），实测发现的开班问题由 #18 修好合并；核对脚本 PR #10 认出指派模式，暂不合并，用分支核对；指派模式下「连续 3 件失败整晚停」保留（调度会话定）
   - ✅ 12-02 测试班独立核对（与早报一致）、关开关、工作台开机自启（#23 合并并装机，12-05）
   - ✅ 两次故意测试（12-05）：审查拦住故意放宽来源校验的 PR #21；删数据任务夜里放一边并私发飞书
   - ⏳ 总验收：原定 12-03 晚，T3 Code 12-03 10:16 起关着没跑，顺延到常浩下一次睡前指派真实任务
   - ✅ 钩子和规则检查换成转发 agent-kit 共用实现（PR #15，12-02 合并）
9. ✅ 「检查通过后自动合并」：trainee-hub、personal-ai-os（12-02 转公开后）已开，回读确认
10. ✅ 删 `~/.t3/workflows/paios-spike.ts`（12-02 00:13）

主线：登记表界面守护与真实环境核对（2026-12-12 常浩「这几件事一个一个做，先做真页面对比」）

1. ✅ 登记表锁定的界面拿真页面和定稿比：PR #88 合并为 2368864，主干 CI 通过
2. ✅ #86 在真实 T3 上验证事务原子性、并发认领、崩溃后重放：实测 11/11，审查通过，PR #90 已于 12-12 16:29 合并为 4e5b8d5（常浩账号合并），主目录已拉齐
3. ✅ 全局规则消融实验：18 次隔离运行跑完，干活质量三档打平，收尾三项只靠第 12 节，全量规则在「先问」和「别碰真实环境」上帮了倒忙；报告 [docs/history/全局规则消融-2026-12-12.md](docs/history/全局规则消融-2026-12-12.md)。全局规则常浩定了都不改，漏出来的 Artifact 已删除
