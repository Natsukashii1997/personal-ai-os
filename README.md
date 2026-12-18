# Personal AI OS（个人 AI 底座）
常浩的个人 AI 底座：用 T3 Code 工作流做多 AI 分工和夜班。
- `workflows/`：T3 Code 工作流脚本，编排多 AI 开发审查合并、夜班流水线与睡前预检。
- `workbench/`：本地工作台网页与服务端，分任务、模版、流程、报告四页：派活、选方式、看进度、收报告。
- `verify/`：只读独立核对脚本，从原始记录核对产出并与夜班报告逐项对照。
- `docs/`：施工方案、接口约定、已定内容登记、踩坑记录。

## 怎么用
- 启动本地工作台：运行 `node workbench/server.mjs`（默认端口 `4317`，可通过 `WORKBENCH_PORT` 修改）。
- 本地应用「NXT AIOS」：运行 `bash scripts/build-mac-app.sh` 编译原生窗口壳并装到 `~/Applications/NXT AIOS.app`，图标用 `docs/design/app-icon/` 的定稿。打开时先连 `127.0.0.1:4317`；不通时 launchd 装着就 kickstart 常驻任务，没装才由应用自己拉起 `workbench/server.mjs`（日志 `~/Library/Logs/NXT AIOS/workbench.log`），退出应用不关服务。
- 打开工作台页面：浏览器访问 `http://127.0.0.1:4317`（仅监听本机回环地址）。
- 夜班有两种模式：测试模式从待办取活，指派模式只做睡前在工作台指派的任务，详见 [docs/接口约定.md](docs/接口约定.md) 第 5 节。
- 不认识的词见 [GLOSSARY.md](GLOSSARY.md)。

协作入口见 [AGENTS.md](AGENTS.md)，需求与设计以 [docs/最终施工方案.md](docs/最终施工方案.md) 为准。
