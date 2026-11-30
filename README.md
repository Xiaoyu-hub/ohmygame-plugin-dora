# Dora SSR

Make Dora SSR games in OhMyGame. A `dora-game` project plays in the game panel
as a Web build, and the native Dora engine can run it through Dora's own local
service.

An OhMyGame plugin, `xiaoyu-hub/dora`. This community plugin is not part of the official `WhiteTowerAI/ohmygame-plugins` repository.

## Install

Add the plugin from this GitHub repository in OhMyGame (**Plugins > Add plugin > GitHub**), or install it from the plugin market once the repository is indexed under the `ohmygame-plugin` topic.

## Requirements

- Dora SSR 1.10.2 or later, installed on this computer. The plugin reads the
  Web runtime from the installation's `www/web-player`; it does not ship the
  runtime or the engine.
- Set **Dora executable** in the plugin's settings if Dora is not found
  automatically. Leaving it empty looks in `DORA_PATH`, a path a previous
  `dora_locate` remembered, `PATH`, the usual install folders and, on Windows,
  Dora's Start Menu shortcut, `App Paths` and uninstall entry. When that misses
  a portable copy, ask the agent to run `dora_locate`; it also lists copies in
  `~/Downloads` or the Desktop, and applying one asks first and survives
  restarts.
- TypeScript, Yue, Teal and XML builds need the local Dora service at
  `127.0.0.1:8866`; open Dora first. A Lua-only project needs no build.

## What it adds

- The **Dora Game** project type, with a Lua template and a `.gitignore` that
  leaves the rest of `.ohmygame/` alone.
- The official Dora Web runtime in `.ohmygame/build/web`, verified against the
  installation's `runtime.json` and served by the game panel. By default the
  pack skips Dora's 46 MB `godot/` runtime: it needs cross-origin isolation,
  which the game panel's static server does not provide. Turn on **Include
  Godot runtime** only for a self-hosted build that has those headers.
- `dora_status`, `dora_locate`, `dora_build`, `dora_ts_install`, `dora_run`,
  `dora_stop`, `dora_log`, `dora_docs` and `export_web`, plus **Play in Dora**
  and **Stop Dora Game**.
- A Dora Skill that tells the agent to use Dora's real APIs and documentation.

## Graphics and the native engine

The Web build does not use the GPU and works on integrated graphics. Some
integrated GPUs or drivers crash Dora's default D3D12 Windows build at startup
with `0xC0000005`; install the official `windows-x64-opengl` package and point
**Dora executable** at it. Do not change the project's source to work around a
driver crash.

The plugin does not start or own the Dora engine window. **Play in Dora** asks
you to open Dora. The plugin runs the installed Dora CLI for builds and
TypeScript setup, and uses Dora's local service for runs, logs and
documentation.

## Limits

- The Web build is static and relative-path: copy `.ohmygame/build/web` to any
  static host to publish it. OhMyGame's Export/Publish pipeline does not call a
  plugin's Web build yet.
- Dora's Web player has no inbound HTTP/WebSocket, no dynamic WebAssembly and
  no threads. Saves live in IndexedDB under `/user`.
- `dora_run` returns when Dora accepts the run request; it does not prove that
  the script loaded. Read `dora_log` while this project is still running; it
  refuses an idle or foreign run because Dora's log is engine-wide.
- Dora's local service has no authentication. The plugin refuses a service
  whose version differs from the configured Dora and never reads a foreign
  run's log, but a same-user process can still impersonate port 8866.
- The packer excludes TypeScript/Yue/Teal/XML/Wa sources, dotfiles, `node_modules`
  at any depth, and root `package.json`, `tsconfig.json`, `ohmygame.json`,
  lockfiles, `build`, `dist`, `target`, `vendor`, `API` and `canvas`;
  everything else, including `.lua`, is published. Treat the published folder
  as public; keep secrets outside the project or in an excluded path.
- macOS and Linux are written from Dora's documented layout but are not
  verified; Windows 11 x64 is the tested platform.

## License

Apache-2.0. Dora SSR and its runtime are not part of this package; see
[`assets/NOTICE.md`](assets/NOTICE.md).

## Releasing

The plugin market reads GitHub releases from this repository, tagged
`v<version>`. Raise `version` in both `package.json` and
`.ohmygame-plugin/plugin.json`, commit, then create a GitHub release for that
tag. A release without a `.zip` asset uses the tag's source as the package;
attach one only if you prefer a packed archive.
