# 0.1.5 官方 export 迁移验证

验证日期：2026-12-04。代码位于 `codex/fix-recognition-and-adaptation`，尚未发布。

## 迁移范围

Web 构建改用 Dora 官方 `cli export http`，由引擎负责运行时校验、资源哈希、清单、依赖选择和 `index.html` 播放器。删除插件自制运行时装配及播放器。相比原 pack/runtime/player，手写实现净减少约 500 行；项目边界过滤、安全解压、取消、失败回滚及旧存档 ID 仍由插件处理。ZIP 读取器随包提供，最终用户无需安装 npm 依赖。

Lua 预览也需要打开支持外部项目 export 的新版 Dora。旧 `1.10.2.7` 实测不支持所需调用；不能仅凭发行标签 `1.10.2` 判断支持情况。

## 真实运行环境

- Windows 11 x64，Microsoft Edge headless，真实 WebAssembly 游戏运行于 iframe，静态服务器不提供 COOP/COEP。
- 官方 Windows OpenGL 便携包，服务报告 `1.10.2.20`，Web manifest 报告 `1.10.2`。
- 下载包 SHA-256 经官方 SHA256SUMS 校验：`33a777d26e9035a3a0f07d9b98f959826938a9ad94d2fe9b74dbc67150488c9d`。
- 隔离副本仅调整服务端口为 18866/18868，并写入独立 game ID，二进制未修改。用户已有 Dora 保持运行。

## 通过的验证

- 实际插件 `activate` 注册的 `buildWeb` 和 `export_web`，真实官方 CLI 导出。
- 发布清单仅包含 `init.lua`；源码、编辑器配置和 canvas 私有文件未进入产物。
- 用 0.1.4 播放器产生存档，再重新官方导出并打开 `index.html`，原 taps=2 保留。
- 在官方播放器上直接验证鼠标点击、触摸和键盘输入：taps 从 2 增至 4，keys 从 0 增至 2。
- 检查 1280×720、390×844、1600×600 的画布比例，人工查看实际渲染截图。
- 真实 `dora_ts_install`、`dora_build` 编译 TypeScript，再官方导出生成的 Lua；未替代或模拟编译器。隔离端口下通过真实官方 Web IDE 提供编译服务。
- 上述浏览器运行没有记录到页面或控制台错误。
- `npm test`：2 项测试通过，覆盖导出参数、过滤、存档 ID、失败/取消时保留旧输出，以及 ZIP 路径、链接、重复项和 CRC 校验。
- 最新 OhMyGame 源码 `e54f85466d4c14d123234ca3808caba3367f09a3`（API 2.39）的真实识别实现：4 项用例通过；官方插件检查器无问题。
- `npm pack` 产物为 48,779 字节、36 个文件；解包后可独立导入 native 入口，无需开发依赖。
- 最终代码审查无剩余阻塞项；审查发现的服务地址覆盖问题及官方播放器输入覆盖缺口均已修复。

完整最终运行证据位于本机临时目录 `C:/Users/10235/AppData/Local/Temp/dora-official-export-live-Q2yANF`，含 `result.json`、`typescript-result.json` 和截图。本目录下 `validation-0.1.5/` 留存主要证据副本。

## 复现

先启动支持外部项目导出的 Dora；默认服务端口为 8866。隔离运行时需先配置其监听端口，再设置匹配的 `DORA_PORT`。

```powershell
$env:DORA_PORT='18866'
$env:DORA_TEST_EXECUTABLE='C:/path/to/isolated/Dora.exe'
$env:DORA_LEGACY_PLUGIN='C:/path/to/unpacked/0.1.4'
$env:DORA_TEST_WEB_IDE='1'
npm run test:live
```

## 验证边界

以上通过真实插件入口和浏览器 iframe 执行，未操作完整 OhMyGame 桌面 UI。macOS/Linux 未实测。Godot 的 COOP/COEP 部署路径未实测，默认仍拒绝此类预览导出，需明确启用。截图中的尺寸适配由测试游戏使用 Dora View API 实现，不代表插件替任意游戏自动适配。
