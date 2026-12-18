# Dora SSR 0.2.0 — OhMyGame beta.6

适配 OhMyGame 0.0.0-beta.6 的新插件接口，已在 beta.6.1 宿主与 Dora 1.10.3 / 服务 1.10.3.2 上验证。

- 迁移至根目录 `omg-plugin.json` 与 9 个 `omg dora` 命令。
- 提供 `dora/dora-game` 模板；迁移 Skill、程序设置与命令 Schema。
- 预览、`omg play`、Web 导出和分享构建接入官方 Dora Web 导出。
- 保留项目文件过滤、ZIP 校验、旧输出保护及存档标识。
- 本地安装探测与 CLI 通过声明的 Node 助手运行，由宿主管理超时及进程树取消。

安装或重新安装：

```sh
omg plugin add Xiaoyu-hub/ohmygame-plugin-dora --yes
```

创建项目：`omg new my-game --template dora/dora-game`。已有项目先执行 `omg plugin star dora`。预览前打开 Dora；非 Lua 源码先运行 `omg dora build`。

自定义引擎位置：`omg plugin program dora dora "D:/path/to/Dora.exe"`。旧 beta.5 设置不会自动迁移，`dora_locate` 现在只搜索/验证路径。原 `export_web` 工具改为 `dora_export_web`，CLI 为 `omg dora export`；状态命令使用独立助手，`export.state` 始终为 `unknown`，以实际导出返回值为准。

验证：5 项自动测试；最终 22 文件安装包通过真实宿主校验、安装、模板创建、沙箱命令、自动构建、点击试玩、Web ZIP 导出及 TypeScript 安装/编译/导出；官方播放器回归覆盖鼠标、键盘、触摸、存档和多画幅。macOS/Linux 未实测。

beta.5 用户请继续使用 v0.1.5。附件 `.tar.gz` 为可直接安装的插件，不包含 Dora 引擎，无需 npm install。
