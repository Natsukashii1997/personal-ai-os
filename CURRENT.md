# 当前状态

更新：2026-12-02 00:25。三天施工第一天（12-02）。唯一下一步：验证 T3 工作流未验的四样能力（Codex 当执行方、并行两家、等检查再合并、失败换家）。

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

1. ✅ 项目骨架、私有仓库（Natsukashii1997/personal-ai-os，私有）；名册登记 PR digital-twin#466 等合并
2. ⏳ 验 T3 未验的四样
3. ▶ 第一条工作流 `paios-dev` 已写（workflows/paios.ts v2），正在 personal-ai-os#1、#2 上跑（Antigravity 实现）
4. ▶ 改规则（方案第 4 节四类）：后台助手在各仓库开 PR
5. ▶ 放开合并、装机的例外（改规则的 PR 攒成一次问常浩「合并」）
6. ▶ 夜班最小版本已写（paios-night、paios-night-tick），验完四样后开第一班
7. ▶ Antigravity 做工作台（#2）和核对脚本（#1）
8. ⏳ 第二、三天（方案第 8 节）
9. ⏳ 给新项目和头几晚用到的仓库开「检查通过后自动合并」
10. ✅ 删 `~/.t3/workflows/paios-spike.ts`（12-02 00:13）
