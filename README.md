# Dora SSR

Make Dora SSR games in OhMyGame. A `dora-game` project plays in the game panel
as a Web build, and the native Dora engine can run it through Dora's own local
service.

An OhMyGame plugin, `xiaoyu-hub/dora`. This community plugin is not part of the official `WhiteTowerAI/ohmygame-plugins` repository.

This package targets OhMyGame's beta.5 plugin API 2.x. The beta.6 development
branch uses a different `omg-plugin.json` command interface; support for that
interface requires a separate migration and is not implied by Dora 1.10.3
compatibility.

## Install

Install **Dora SSR** (`xiaoyu-hub/dora`) from the plugin market, or add this GitHub repository in OhMyGame (**Plugins > Add plugin > GitHub**).

Importing a folder recognizes Dora when it contains `init.lua`. OhMyGame
requires every file in a project's recognition list, so alternative source
extensions cannot be listed together. For an uncompiled TypeScript, TSX, Yue,
Teal or XML project, choose the Dora project type explicitly and run
`dora_build`; compilation produces `init.lua`. New projects made from the
Dora Game template already have their type set.

## Requirements

- A current official Dora SSR package (1.10.3 recommended) with external-project CLI export support
  (#203, verified upstream on 1.10.2.13). The `1.10.2` label alone is not enough:
  older packages under that label may lack this feature. The plugin does not
  ship the engine or runtime.
- Set **Dora executable** in the plugin's settings if Dora is not found
  automatically. Leaving it empty looks in `DORA_PATH`, a path a previous
  `dora_locate` remembered, `PATH`, the usual install folders and, on Windows,
  Dora's Start Menu shortcut, `App Paths` and uninstall entry. When that misses
  a portable copy, ask the agent to run `dora_locate`; it also lists copies in
  `~/Downloads` or the Desktop, and applying one asks first and survives
  restarts.
- Preview, Web export and source compilation need the local Dora service at
  `127.0.0.1:8866`; open Dora first. Lua needs no compilation, but its official
  Web export also needs the service. The plugin does not start Dora itself.

## What it adds

- The **Dora Game** project type, with a Lua template and a `.gitignore` that
  leaves the rest of `.ohmygame/` alone.
- Dora's official HTTP export in `.ohmygame/build/web`, served from
  `index.html`. Dora validates the runtime, hashes the resources, creates the
  manifest and supplies the player. The plugin gives it a filtered temporary
  project and safely extracts the resulting ZIP. Projects needing Godot are
  refused by default because OhMyGame's preview lacks cross-origin isolation.
  **Allow Godot export** permits their export for a host with COOP/COEP headers;
  Dora decides which dependencies are needed.
- `dora_status`, `dora_locate`, `dora_build`, `dora_ts_install`, `dora_run`,
  `dora_stop`, `dora_log`, `dora_docs` and `export_web`, plus **Play in Dora**
  and **Stop Dora Game**.
- A Dora Skill that tells the agent to use Dora's real APIs and documentation,
  with screen adaptation and input verification guidance.

`dora_status.ok` reports environment availability, including version agreement.
Its separate `export.state` is `unknown` until an official HTTP export succeeds
in this plugin session, then `verified`. This is evidence from an actual build,
not a capability inferred from a release label. A failed build clears it;
restarting the plugin requires verification again.

The Web runtime comes from the running Dora service on each build. Dora can
refresh release assets while keeping the same version label; reinstall
the current official package to receive its keyboard and touch-focus fixes,
then rebuild the game's Web output.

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
- The snapshot excludes TypeScript/Yue/Teal/XML/Wa sources, dotfiles, `node_modules`
  at any depth, and root `package.json`, `tsconfig.json`, `ohmygame.json`,
  lockfiles, `build`, `dist`, `target`, `vendor`, `API` and `canvas`;
  everything else, including `.lua`, is published. Treat the published folder
  as public; keep secrets outside the project or in an excluded path.
- Existing OhMyGame storage IDs are preserved when using the official player.
  The preview entry changes from `player.html` to `index.html`; preview URLs
  should come from the plugin's returned entry, rather than be hardcoded.
- macOS and Linux are written from Dora's documented layout but are not
  verified; Windows 11 x64 is the tested platform.

## License

Apache-2.0. Dora SSR and its runtime are not part of this package; see
[`assets/NOTICE.md`](assets/NOTICE.md).

## Releasing

Before releasing, run `npm run test:host` with `OHMYGAME_SOURCE` pointing to an
OhMyGame source checkout with its dependencies installed (Bun required).
This checks folder recognition using the host's implementation. Run that
checkout's `scripts/plugin-check.ts` against this plugin as well.

`npm test` covers snapshot exclusions, failure preservation and unsafe ZIPs.
`DORA_TEST_EXECUTABLE` selects a running local Dora installation for
`npm run test:live` (uses an installed Microsoft Edge). The test uses the real
plugin entrypoints, an iframe preview, input, persistent storage and a real
TypeScript build. Set `DORA_LEGACY_PLUGIN` to an unpacked 0.1.4 source package
to also verify its saves survive the change to the official player. For an
isolated Dora service, `DORA_PORT` overrides the default 8866 consistently in
the plugin and CLI; the test engine must already listen on that port.
`DORA_TEST_WEB_IDE=1` opens Dora's real Web IDE in the test browser to provide
the TypeScript compiler when the native compiler WebView is unavailable.
`npm run build:zip`
rebuilds the shipped ZIP reader from the pinned development dependencies;
installing the released plugin requires no npm install or build step.

The plugin market reads GitHub releases from this repository, tagged
`v<version>`. Raise `version` in both `package.json` and
`.ohmygame-plugin/plugin.json`, commit, then create a GitHub release for that
tag. A release without a `.zip` asset uses the tag's source as the package;
attach one only if you prefer a packed archive.
