# 当前状态

更新：2026-12-02 01:50。三天施工第一天（12-02）。唯一下一步：02:50 Antigravity 额度恢复后，看复审结论和夜班进展。

## 项目起步：骨架、私有仓库（2026-12-02，Claude，常浩 12-02「开工并放开例外」；已提交、无需发布）

- 时间：开工 `2026-12-02 00:08`。来由：交接简报第 ③ 节第 1 步，用 project-starter 骨架起项目。
- 改了哪些文件：新建 `AGENTS.md`（入口，加了「T3 工作流」一节）、`CURRENT.md`、`docs/LESSONS.md`、`docs/OPERATIONS.md`、`docs/DECIDED.md`、`docs/templates/handoff.md`、`docs/agents/*`、`scripts/check-rules.mjs`、`scripts/ui-baseline*.mjs`、`scripts/hooks/`、`tests/*.test.mjs`；`docs/` 下原有施工文档未改。
- 测试：`node --test tests/*.test.mjs` 与 `node scripts/check-rules.mjs` 结果见本轮提交说明。
- 验证环境：无需（只铺文档与测试）。
- 外部前提与实测：无。
- 截图：无。
- 发布与回读：无需发布。
- 与授权不一致之处：项目名册写「新仓库默认公开」，简报要求先建私有；照简报建私有，转公开等常浩定。
- 本轮新坑：无。

## 主线

多步任务的主线清单写在这里，状态一变就改（全局规则第 12 节「主线清单」，完整写法见 agent-kit `docs/主线清单.md`）。

标记：✅ 完成（附证据）　▶ 在做　⏳ 等前一项　❓ 等常浩决定　⏸ 常浩说先不做（写明哪天）　📌 挂起、还没定做不做　✖ 常浩说不做了

主线：Personal AI OS 三天上线（施工依据 [docs/最终施工方案.md](docs/最终施工方案.md)）

1. ✅ 项目骨架、私有仓库（Natsukashii1997/personal-ai-os，私有）；名册登记 PR digital-twin#466 属于例外，等常浩回「合并」
2. ✅ 验 T3 未验的四样（12-02 01:26，运行 ab526a40）：并行两家 ✅；等检查再合并 ✅（PR #5 自动合并）；Codex 当执行方 ✅ 能干活、能交回结果，但开 PR 失败 → 流程补开 PR；失败换家：失败当数据接住 ✅，Claude 没按预期超时、换家那一步没触发（夜里额度换家改用 tryAgents 实际在跑）
3. ▶ 第一条工作流 `paios-dev`（workflows/paios.ts，第 3 版）：额度用完自动换家并等待、补开 PR、返修开新线程。personal-ai-os#1、#2 第一轮被 Antigravity 额度打断，01:45 续做（等 02:50 额度恢复）
4. ▶ 改规则（方案第 4 节四类）：agent-kit#203、my-skills#184 两轮返修后等复审（02:50 Antigravity 恢复后自动开始）
5. ▶ 放开合并、装机的例外：digital-twin#467（合并规则 v4，合并后要常浩在飞书重签合并策略，否则自动合并全停——不能在夜班进行时合）、postpane#639
6. ▶ 第一次夜班：12-02 00:35 意外开班（L-02），按方案第一晚范围跑：trainee-hub 5 件以内、到 07:00、只合并不装机。01:45 开关补成明确的「开，到 07:00」
7. ▶ Antigravity 做核对脚本（#1 → PR #3）和工作台（#2 → PR #4）
8. ⏳ 第二、三天（方案第 8 节）；额度等待、换家重试已提前做
9. ⏳ 给新项目和头几晚用到的仓库开「检查通过后自动合并」（personal-ai-os 是私有仓库，免费账号私有仓库不能用，见待常浩定）
10. ✅ 删 `~/.t3/workflows/paios-spike.ts`（12-02 00:13）
