# Dora 1.10.3 兼容回归与宿主验收

日期：2026-12-10（北京时间）。本报告记录 0.1.5 官方 export 迁移及 Dora 1.10.3 的发布前验证。

## 实际环境

- Windows x64；本地 Dora：`D:/Tools/Dora.exe`，发行元数据 `1.10.3`、D3D12，运行服务 `1.10.3.2`，Web runtime `1.10.3`。
- Dora.exe SHA-256：`5D1752554D1257F05CD48844D7CBBBD28B010DD597358109BAA4F42D983D56FC`。这是本机文件指纹，未声称与发布包校验表比对。
- 官方 v1.10.3 标签检查时指向 `afbee0475`（1.10.3-4）。本轮二进制实测仅覆盖 1.10.3.2；不能视为对 .4 的实测。
- OhMyGame 桌面：`0.0.0-beta.5.11`，插件 API 2.37。宿主检查使用公开 main 源码 `12f7e671c7db48ec2e55f2d1d1e81435d21e82ed`，API 2.39。
- 独立验收项目：`385d7298-4c5f-4b3a-b554-df17693f0b09`（Dora 1.10.3 验收）。通过宿主“复制到项目”创建 Dora 插件副本，再将本工作区的发布文件复制到该副本。未覆盖全局安装的 Dora 插件或旧游戏。

## 本轮插件修复

- `dora_status.ok` 代表找到引擎、服务可达、发行与服务版本一致、Web runtime 元数据版本一致。
- 新增 `export.state`：默认 `unknown`，当前插件实例在对应可执行路径、发行版本、服务修订和 writablePath 上成功完成官方 HTTP 导出后变为 `verified`。后续构建开始时清除证据，因此失败、取消不会留下旧的成功状态。
- `verified` 是本会话已成功构建的证据，不是服务身份认证或未来构建成功保证；同修订服务重启、同版本替换文件不能据此识别。重载插件后重新验证。
- `/status` 没有提供足以确认外部项目 HTTP export 的显式能力标志。因此未猜测最小补丁号，也未把导出错误一律解释成“不支持”。
- 服务或 runtime 版本混用时 `ok:false`，保留具体问题；导出未验证时添加 `DORA_EXPORT_UNVERIFIED`，环境可用仍可 `ok:true`。
- `dora_docs` 在返回层执行请求的 `limit`，并在本地裁剪时设置 `truncated:true`。
- 更新安装建议；Skill 强调先完成玩法，预览禁用时报告设置阻塞，避免反复替换入口进行原生截图诊断。

## 已通过

- `npm test`：3 个测试通过，含环境可用但导出未知、服务版本不符、runtime 版本不符、服务离线、旧服务忽略文档 limit 的兜底，以及原有导出失败/取消保留旧输出、文件过滤、ZIP 校验。
- `npm run test:live`：真实官方 HTTP 导出；中文及空格项目路径；iframe 加载；鼠标、触摸、键盘；重新导出及刷新后的存档；390×844 与 1600×600；真实 TypeScript 声明安装、编译及导出。成功后状态为 verified，取消后回到 unknown。
- 主体运行证据：`C:/Users/10235/AppData/Local/Temp/dora-official-export-live-gdrsbw`。截图人工查看，显示 `taps: 4 keys: 2`，没有页面或控制台错误。未重新验证 0.1.4 存档迁移；此前证据在 `validation-0.1.5.md`。
- 独立真实诊断调用验证 `unknown → export_web → verified`；文档 `limit:2` 实际返回 2 条，保存在 `validation-1.10.3/diagnostics.json`。
- 使用公开 main 源码执行 `npm run test:host`，空目录、未编译 TS、已编译 TS、Lua 模板四项识别通过；宿主 `scripts/plugin-check.ts` 输出 `No problems found`。

## 宿主情况

新建 Dora 项目再次出现 `.ohmygame/settings.json` 的 `webPreviewEnabled:false`。beta.5.11 仍有该问题；公开 main 的 `src/daemon/projects.ts` 在项目创建及 `refreshPluginType` 两处仍仅接受 `preview === "web"`。正确的默认规则应同时接受 `web-build`，并保留已有显式设置。

本轮通过正常项目设置为独立验收项目启用 Web 预览，保存后确认 `webPreviewEnabled:true`。未修改已安装宿主二进制，不能声称修复了所有新建项目的默认行为。

真实会话 `01a25eb2-64b2-731c-9489-335e85933dc8` 读取了项目副本中的新版 Skill，调用新版 dora_status、官方 export_web 和宿主 game_use。首张截图发现游戏根节点的 size/anchor 导致画面偏移，Agent 随后修正内容原点及输入映射，重新导出和开启试玩；该问题属于生成的游戏布局，不能称为插件导出故障。

初版通过 game_use 实际点击并人工复核截图（后续样例调整了赔率与随机比赛策略）：

1. 1280×721 视口：选中赤焰、下注 100，开赛后余额 500 → 400；冠军闪电，结算显示未押中、损失 100（`host-capture-06.jpg`）。
2. 点击“再玩一局”，进入第 2 场，余额仍为 400（`host-capture-07.jpg`）。
3. 选中闪电、下注 250 并开赛；闪电夺冠，按 2.2 倍返还 550，余额 `400 - 250 + 550 = 700`（`host-capture-08.jpg`）。
4. 调整到 720×1000，完整设计等比缩入竖屏；点击“再玩一局”进入第 3 场，余额 700 保留（`host-capture-10.jpg`）。1600×700 下画面同样完整包含在视口中（`host-capture-11.jpg`）。两种画幅均人工查看截图。

最终样例补测：下注闪电 50、按 3.3 倍返还 165，余额 `500 - 50 + 165 = 615`；下一局下注青雷 25，疾风夺冠，余额 590；再下一局下注赤焰 25，闪电夺冠，余额 565（`host-capture-19.jpg`）。重新检查 720×1000 与 1600×700（`host-capture-20.jpg`、`host-capture-21.jpg`），人工查看均完整包含游戏，竖屏点击再玩成功，余额 565 保留到第 4 场。

会话最终 dora_status 为 `ok:true`、`export.state:verified`、`problems:[]`，测试使用的 game_use 会话已关闭。完整工具调用与观察摘要在 `validation-1.10.3/host-e2e.json`，21 张截图按时间编号。最终游戏源码快照为 `host-game.lua`，SHA-256：`FD058085E112E1E5B20FFBD134834C8A0F42DFB8DA9BADB76E3B0F741A5E4BEA`。这是验收样例，不随插件包发布。

最终宿主观察中没有失败的网络请求或脚本运行错误；存在引擎播放器的 ScriptProcessorNode 弃用警告。过程中的游戏布局、随机策略和赔率字段访问曾经修正。Agent 也曾传入同时含 pattern/file 的文档参数、超过单次上限的 game_use wait；工具拒绝后自行修正。这些恢复过程留在原始会话中，不应描述为全程零错误。

该会话是带有明确验收流程提示的测试，证明流程可完成，不代表任意自然语言提示都能一次生成成功。

## 后续协议边界

OhMyGame `dev` 的 `36ffbc8af9bcefa3be4decaaa051921e64f25d00` 已改为 beta.6 的 engine-first 架构，插件根清单为 `omg-plugin.json`，通过目录条目和 `host` 接口接入。当前 `.ohmygame-plugin/plugin.json`、`activate/registerTool/registerProjectType` 属于 beta.5 接口。

本轮保留官方 Dora export 核心，未把 beta.6 迁移混入 beta.5 验收。下一阶段需单独迁移清单、命令注册、程序发现/执行、项目模板、Web 预览及 Skill 接入；`pack.mjs`、项目过滤和归档校验可作为复用候选，需按新 host 接口审查。参考上游 `docs/plugins.zh-CN.md`、`docs/compatibility.zh-CN.md` 和 `plugins/godot/`，不能只调整版本范围就宣称兼容。

macOS/Linux、Godot 跨源隔离部署及完整旧版存档迁移不在本轮实测覆盖内。

## 交付状态

插件源码、Schema、Skill 与本报告作为 0.1.5 更新交付。`artifacts/xiaoyu-hub-dora-0.1.5.tgz` 为本轮可安装检查包（36 个文件，49,803 字节），解包后的 native 入口可独立导入，无需安装开发依赖。项目内复制的插件不会自动跟随本仓库后续编辑。

用户随后选择将本机 OhMyGame 更新至 beta.5.14，安装程序退出码 0，并从已安装 app.asar 的 package.json 确认版本为 `0.0.0-beta.5.14`。按用户要求，本轮不继续做 5.14 的插件适配和宿主兼容验收，发布范围保持为上述已验证内容；5.14 的临时预览诊断改动已撤回。beta.6 的新协议迁移留到其发布后的下一轮。
