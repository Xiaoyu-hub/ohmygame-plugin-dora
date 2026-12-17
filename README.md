# Dora SSR

Make Dora SSR games in OhMyGame v3 (`0.0.0-beta.6+`). Projects with `init.lua`
play directly in OhMyGame's Web preview, `omg play`, and `omg share publish` via
Dora's official HTTP export, and can also run in the native Dora engine through
Dora's local service.

An OhMyGame community plugin (`xiaoyu-hub/dora`).

## Install

Install from GitHub or the OhMyGame v3 plugin market:

```bash
omg plugin add Xiaoyu-hub/ohmygame-plugin-dora --yes
```

Create a new Dora SSR project from the bundled template:

```bash
omg new my-dora-game --template dora/dora-game
```

Or star the plugin inside an existing Dora project to activate its bundled Skill:

```bash
omg plugin star dora
```

## Configure Dora Executable

OhMyGame searches `PATH` and standard macOS/Windows/Linux install locations
(`Dora`, `dora`, `/Applications/Dora.app/Contents/MacOS/Dora`,
`~/AppData/Local/Programs/Dora/Dora.exe`, `C:/Program Files/Dora/Dora.exe`,
`/opt/Dora/Dora`, etc.).

If your Dora SSR binary lives in a custom or portable folder, configure it via
CLI or **Settings › Plugins › Dora SSR**:

```bash
omg plugin program dora dora "/path/to/Dora"
```

Pass no path (`omg plugin program dora dora`) to clear the override.

## Requirements

- A current official Dora SSR package (`1.10.3+` recommended, from
  [dora-ssr.net](https://dora-ssr.net)) with external-project CLI export support
  (#203). The plugin does not ship the Dora engine or runtime.
- Preview, Web export, and source compilation require Dora's local HTTP service
  at `127.0.0.1:8866` (or pass `--port <port>`). Open Dora first or run
  `omg dora open`. Lua projects need no compilation, but official Web export
  still uses the running Dora service.

## Commands

| Command | Description |
| --- | --- |
| `omg dora status [--port 8866]` | Inspect Dora executable, CLI version, local service status, running game, and (inside a project) on-disk Web build manifest. Works globally or in a project. |
| `omg dora open` | Launch the configured Dora SSR executable in the background. Works globally or in a project. |
| `omg dora build [--lang all\|ts\|yue\|tl\|xml] [--file <path>] [--port 8866]` | Compile TypeScript, Yue, Teal, or XML sources to Lua via `Dora cli build`. |
| `omg dora ts-install [--force] [--port 8866]` | Write `tsconfig.json` and `API/*.d.ts` declarations via `Dora cli ts install`. |
| `omg dora run [--port 8866]` | Run this project in the already-open Dora engine (refuses with `DORA_RUN_REFUSED` if another project is running). |
| `omg dora stop [--port 8866]` | Stop this project's game in Dora (refuses with `DORA_STOP_REFUSED` if another project's game is running). |
| `omg dora log [--count 200] [--port 8866]` | Tail Dora's engine log while this project's game is running. |
| `omg dora docs --pattern <text> \| --file <doc-path> [...]` | Search or read Dora SSR's API and tutorial docs from the local service. Works globally or in a project. |
| `omg dora export [--include-godot-runtime] [--port 8866]` | Export the official Dora HTTP Web build into `.ohmygame/build/web` (also invoked automatically by Web preview, `omg play`, and `omg share publish`). |

## What It Adds

- **Starter template (`dora/dora-game`)**: ready-to-run Lua template (`init.lua`).
- **Automatic Web build (`manifest.web`)**: whenever `init.lua` exists at the
  project root, preview, `omg play`, and `omg share publish` automatically build
  and serve `.ohmygame/build/web` using Dora's official HTTP export. Projects
  needing Godot runtime files are refused by default because OhMyGame's preview
  does not provide COOP/COEP headers; pass `--include-godot-runtime` only when
  exporting for a cross-origin-isolated host.
- **Bundled Skill (`dora-game`)**: guides agents through Dora's real APIs,
  TypeScript workflow, screen adaptation, and Web runtime limits.

## Graphics & Native Engine Notes

- The Web build does not require native GPU support. On Windows, some integrated
  GPUs or drivers crash Dora's default D3D12 build at startup with `0xC0000005`;
  install the official `windows-x64-opengl` package and configure it with
  `omg plugin program dora dora <path>`.
- `omg dora run` returns as soon as Dora accepts the request; run `omg dora log`
  while the project is running to inspect load or runtime errors.
- Snapshot exports exclude TypeScript/Yue/Teal/XML/Wa sources, dotfiles
  (including `.ohmygame/`), `node_modules` at any depth, and root `package.json`,
  `tsconfig.json`, `ohmygame.json`, lockfiles, `build`, `dist`, `target`,
  `vendor`, and `API`. Everything else (including `.lua`) is packaged into the
  Web build.
- Existing OhMyGame IndexedDB storage IDs (`Module.doraStorageId`) are preserved
  across re-exports.

## Development & Testing

```bash
npm test
omg plugin check .
omg plugin dev . --yes
```

- `npm test` verifies status/version checks, docs limit enforcement, snapshot
  exclusions, storage identity, failure/cancel preservation, and unsafe ZIP
  rejection against the v3 `entries.mjs` module.
- `npm run test:live` runs end-to-end tests against a real open Dora instance
  (requires Playwright and `DORA_TEST_EXECUTABLE` set to a local Dora binary).

## Releasing

Bump `version` in `omg-plugin.json` (and `package.json`), run `omg plugin check .`,
then publish via `omg plugin publish .` or create a GitHub Release tagged
`v<version>` (with a `<name>-<version>.tar.gz` asset or no `.zip` asset) so the
OhMyGame v3 plugin index picks it up automatically.

## License

Apache-2.0. Dora SSR and its runtime are not part of this package; see
[`assets/NOTICE.md`](assets/NOTICE.md).
