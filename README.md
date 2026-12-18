# Dora SSR

Make Dora SSR games in OhMyGame. A Dora project plays in the game panel
as a Web build, and the native Dora engine can run it through Dora's own local
service.

An OhMyGame plugin, `xiaoyu-hub/dora`. This community plugin is not part of the official `WhiteTowerAI/ohmygame-plugins` repository.

Version 0.2.0 targets OhMyGame **0.0.0-beta.6 and later** (validated against
beta.6.1). Beta.5 users should keep v0.1.5; the plugin API was replaced.

## Install

In **Plugins > Add > GitHub**, enter `Xiaoyu-hub/ohmygame-plugin-dora`, or run:

```sh
omg plugin add Xiaoyu-hub/ohmygame-plugin-dora --yes
omg new my-dora-game --template dora/dora-game
```

For an existing project, run `omg plugin star dora` to enable the Dora Skill.
Automatic Web preview recognizes `init.lua`. For uncompiled TypeScript, TSX,
Yue, Teal or XML, run `omg dora build` first to produce it.

## Requirements

- A current official Dora SSR package (1.10.3 recommended) with external-project CLI export support
  (#203, verified upstream on 1.10.2.13). The `1.10.2` label alone is not enough:
  older packages under that label may lack this feature. The plugin does not
  ship the engine or runtime.
- Set the **dora** program in **Plugins > Dora SSR > Programs**, or run
  `omg plugin program dora dora "D:/path/to/Dora.exe"`. Standard install
  paths are detected by the host. `omg dora locate` searches additional places
  (including Windows shortcuts and the registry) and validates `--path`;
  it does not change program settings. `DORA_PATH` remains a fallback when
  the host has not selected an executable. Legacy beta.5 settings are not migrated.
- Preview, Web export and source compilation need the local Dora service at
  `127.0.0.1:8866`; open Dora first. Lua needs no compilation, but its official
  Web export also needs the service. The plugin does not start Dora itself.

## What it adds

- The **Dora Game** Lua template (`dora/dora-game`). The host supplies its
  standard `.gitignore`, retaining canvas and media while excluding local state.
- Dora's official HTTP export in `.ohmygame/build/web`, served from
  `index.html`. Dora validates the runtime, hashes the resources, creates the
  manifest and supplies the player. The plugin gives it a filtered temporary
  project and safely extracts the resulting ZIP. Projects needing Godot are
  refused by default because OhMyGame's preview lacks cross-origin isolation.
  `omg dora export --include-godot-runtime` permits their export for a host with COOP/COEP headers;
  Dora decides which dependencies are needed.
- `dora_status`, `dora_locate`, `dora_build`, `dora_ts_install`, `dora_run`,
  `dora_stop`, `dora_log`, `dora_docs` and `dora_export_web`, exposed through
  `omg dora status|locate|build|ts install|run|stop|log|docs|export`.
- A Dora Skill that tells the agent to use Dora's real APIs and documentation,
  with screen adaptation and input verification guidance.

`dora_status.ok` reports environment availability, including version agreement.
Each command uses a fresh helper process, so status reports `export.state` as
`unknown`; a successful `dora_export_web` result is the evidence of an actual
export. No success state is inferred from a release label or retained after restart.

OhMyGame's plugin sandbox cannot read the Dora installation or spawn its CLI.
The declared `runtime` program uses the host's Node executable to run the bundled
helper, which discovers Dora, reads runtime metadata, executes Dora's CLI and
stages temporary exports. The host manages its timeout and process-tree cancellation.
No npm install is required for the released plugin.

The Web runtime comes from the running Dora service on each build. Dora can
refresh release assets while keeping the same version label; reinstall
the current official package to receive its keyboard and touch-focus fixes,
then rebuild the game's Web output.

## Graphics and the native engine

The Web build does not use the GPU and works on integrated graphics. Some
integrated GPUs or drivers crash Dora's default D3D12 Windows build at startup
with `0xC0000005`; install the official `windows-x64-opengl` package and point
the Dora program setting at it. Do not change the project's source to work around a
driver crash.

The plugin does not start or own the Dora engine window. `omg dora run` requires
you to open Dora first. The plugin runs the installed Dora CLI for builds and
TypeScript setup, and uses Dora's local service for runs, logs and
documentation.

## Limits

- The Web build is static and relative-path: copy `.ohmygame/build/web` to any
  static host to publish it. Preview, `omg play`, Web export and `omg share publish` build and use this folder.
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

Run `npm test`. Set `OHMYGAME_SOURCE` to an installed beta.6.1 source
checkout and run `npm run test:host` to check the real host's plugin validation,
installation, template creation, sandboxed commands, and Web-build selection.
Set `DORA_TEST_EXECUTABLE` to also exercise real export through the host.

`npm run test:live` uses a running Dora installation selected by
`DORA_TEST_EXECUTABLE` and Microsoft Edge to verify the official player, input,
saves, responsive sizes and TypeScript compilation. `DORA_TEST_WEB_IDE=1` can
provide Dora's compiler through its Web IDE. `DORA_PORT` selects an isolated service.

`npm run build:zip` rebuilds the vendored ZIP reader. Raise `version` in
`package.json`, `package-lock.json` and `omg-plugin.json`, commit, and publish a
GitHub release tagged `v<version>`. Beta.6 GitHub installs consume a `.tar.gz`
asset, or the tag's source tarball when no asset is attached. `npm pack` provides
an independently installable package for validation.
