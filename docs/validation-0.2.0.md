# 0.2.0 发布验证

日期：2026-12-18，Windows x64。

## 环境与边界

- 宿主：官方标签 `v0.0.0-beta.6.1`，提交 `5ed34d598ddb95bf22ec8a2ad0d6545a94a16b46`，独立源码宿主进程与临时 OMG home；未替换用户的桌面应用、插件或游戏。
- 本地 Dora：`D:/Tools/Dora.exe`，发行元数据 1.10.3，D3D12；已运行服务 1.10.3.2，Web runtime 1.10.3。
- Node 24.16.0。宿主依赖安装时本地 Bun 1.3.14 无法读取上游 lockfileVersion 2；使用 `bun install` 解析依赖。未修改上游发布源码，依赖解析不等于严格复现官方锁文件。
- 原生窗口运行/停止、macOS/Linux、Godot 跨源隔离部署未在本轮实测。

## 已通过

- `npm test`：5 项，包括宿主程序代理、大结果传输/清理、导出串行与失败恢复、环境与文档限制、项目过滤、存档标识、失败/取消保留旧输出，以及 ZIP 路径/链接/重复/损坏校验。
- 最终包解压后运行 `npm run test:host`：宿主 `plugin_check` 校验 9 entries、1 template、1 Skill、22 files、150 KB；通过 `plugin_add` 真实安装，无 node_modules。
- `project_new` 使用 `dora/dora-game` 创建中文及空格路径项目，并自动 star Dora。真实 `webBuildOf` 仅在存在 init.lua 时选择 `dora_export_web`；只有 init.ts 时不选择。
- 实际沙箱进程通过 `host.which` 和声明的 `host.run("runtime")` 执行状态与文档命令；拒绝 locate 的旧 apply 参数和越界文档 limit。
- 官方 export 产出 15 文件、33,133,321 字节。移除产物后运行宿主 `play`，宿主自动调用构建；点击后截图为 `taps: 1`，页面错误与失败请求均为空。只有官方播放器 ScriptProcessorNode 弃用警告。
- 宿主 `project_export --web` 打包 15 文件、约 23.8 MB 的可部署 ZIP。没有向公网发布验收游戏；分享构建接入由同一 Web-build 接口及上游实现确认。
- 最终安装包通过宿主 `dora_ts_install`、`dora_build` 和 `dora_export_web`，真实生成 API 声明、init.lua 和官方 Web 构建。
- `npm run test:live` 对复用的导出核心验证 iframe 玩家、鼠标/键盘/触摸、重新导出与刷新后存档、竖屏与宽屏、真实 TypeScript 声明安装/编译/导出。该测试直接调用内部核心；新版目录/沙箱链路另由上述宿主测试覆盖。

一次把两组真实导出测试并行启动时，Dora 服务返回“正在导出游戏”。串行重跑后全部通过；未将该次服务忙碌记为通过。插件在同一项目的目录进程内串行执行，跨项目仍可能收到 Dora 的忙碌错误。

## 证据

- 最终包宿主测试目录：`C:/Users/10235/AppData/Local/Temp/dora-beta6-host-WwzaZC`。
- 播放器回归目录：`C:/Users/10235/AppData/Local/Temp/dora-official-export-live-P136ZQ`。
- 仓库保留 `validation-0.2.0/host-play.json`、`host-play.png`、`player-result.json`、`typescript-result.json`。
- 发布附件 `dora-0.2.0.tar.gz`：48,824 字节，SHA-256 `fd551037245f177c1db253fe45d6aec435ba9d89bb854400850fb20371ccba92`。由 npm pack 打包，改为宿主识别的 .tar.gz 后缀，内容未变。

## 迁移决定

旧清单与本地化文件移除；新清单使用宿主语言映射。旧原生入口保留为内部核心，不再暴露 beta.5 插件注册接口。beta.5 留在 v0.1.5。引擎路径使用宿主本地程序配置，不允许旧 locate apply 参数绕过用户选择。

每个命令使用独立 Node 助手，状态不持久化导出证据；`export.state` 保守返回 unknown，以实际成功导出返回值为准。该行为已写入 README、Skill 和状态说明。助手运行于宿主声明的 @node 程序中，以访问项目以外的本地 Dora 安装与临时归档；不声称这些文件操作仍受插件子进程沙箱约束。
