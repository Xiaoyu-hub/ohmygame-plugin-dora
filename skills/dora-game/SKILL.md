---
name: dora-game
description: 'Create, edit and debug Dora SSR games in OhMyGame: Lua and TypeScript, official Web builds for preview and Share, and the native engine through Dora CLI and local service.'
---

# Dora Game

Read `init.lua` (or `init.ts` / `init.tsx`) and the project layout first. A Dora
project's entry point is `init.*` at the project root; assets live in Dora's
folders such as `Image/`, `Audio/`, `Font/`, `Shader/` and `Script/`.

## Commands

All Dora commands run under `omg dora` (or the corresponding `dora_*` catalog entries):

- `omg dora status` — works globally or inside a project; reports the discovered Dora executable, CLI version (when supported), whether Dora's local HTTP service answers at `127.0.0.1:8866`, what is running, and—inside a project—whether an exported Web build exists in `.ohmygame/build/web/dora-web-manifest.json` (`webBuild.present` and `webBuild.engineVersion`).
- `omg dora open` — launches the configured Dora SSR executable in the background (works globally or inside a project).
- `omg dora build [--lang all|ts|yue|tl|xml] [--file <path>]` — compiles TypeScript, Yue, Teal, or XML sources to Lua via `Dora cli build`. Requires the local Dora service; a Lua-only project needs no build.
- `omg dora ts-install [--force]` — installs `tsconfig.json` and `API/*.d.ts` type declarations via `Dora cli ts install`. Skips when both already exist unless `--force` is set.
- `omg dora run` — runs this project inside the already-open Dora engine through its local service. Refuses to replace another project's running game (`DORA_RUN_REFUSED`).
- `omg dora stop` — stops this project's game in Dora (refuses with `DORA_STOP_REFUSED` if another project's game is running).
- `omg dora log [--count 200]` — tails Dora's engine log while this project's game is running (refuses idle or foreign runs with `DORA_LOG_REFUSED`).
- `omg dora docs --pattern <text> [--source dora-api|dora-tutorial|love-api|tic80-api] [--lang ts|tsx|lua|yue|tl|wa] [--limit 50]` or `omg dora docs --file <doc-path> [--start-line 1] [--end-line -1]` — searches or reads Dora's official API and tutorial docs from the local service (works globally or inside a project).
- `omg dora export [--include-godot-runtime]` — exports the official Dora HTTP Web build into `.ohmygame/build/web` (also run automatically by preview, `omg play`, and `omg share publish` whenever `init.lua` exists and project files change).

If `omg dora status` reports `DORA_NOT_FOUND`, ask the person to install an official Dora SSR package (1.10.3+ recommended from `https://dora-ssr.net`) or point OhMyGame at an existing installation via:

```bash
omg plugin program dora dora <path-to-Dora-executable>
```

(or in **Settings › Plugins › Dora SSR**). Never point it at a binary inside the game project folder.

Use `omg dora docs` before guessing a Dora API. Pass either `--pattern` (search) or `--file` (read), never both.

## Lua

Start Lua files with `local _ENV = Dora`. Use Dora's own classes
(`Node`, `Label`, `Sprite`, `DrawNode`, `Director`, `Vec2`, `Color`, ...). There
is no DOM, Canvas, Node.js or npm React in a Dora game.

## TypeScript

A TypeScript project needs Dora's generated types:

1. Add `init.ts` at the project root.
2. Run `omg dora ts-install` (needs Dora open). It writes `tsconfig.json` and `API/*.d.ts`.
3. Run `omg dora build`. It compiles to `init.lua` at the project root.

The compiler is strict and the types are real:

- `import { Director, Label, Node } from "Dora";`
- Use factory calls, not `new`: `Node()`, `Label(...)`; `new Node()` is TS7009.
- A factory can return `undefined`; use `!` or check before using it.
- Do not hand-write `tsconfig.json` or point `types` elsewhere. Do not pack `API/`; the Web build excludes it.

OhMyGame's `web.when` rule detects `init.lua`, including the output of `omg dora build`. For an uncompiled TypeScript/TSX, Yue, Teal, or XML project, run `omg dora build` first so `init.lua` exists before previewing or sharing. Do not create fake stub files to bypass compilation.

## Screen adaptation

Before changing resolution, camera scale, HUD layout, safe areas or touch
coordinates, read `references/screen-adaptation.md`. Preserve the existing
design size and use one uniform adaptation policy. Check the Web preview
at multiple aspect ratios, and the native window when native play is requested;
a build alone does not verify layout or input alignment.

## Web build and playtest

Implement the smallest playable loop before running diagnostics. Do not repeatedly
replace the game's entry point with diagnostic scripts or write screenshot
converters as a substitute for gameplay and preview verification.

A Dora project plays in OhMyGame's Web preview, `omg play`, and `omg share publish`
through Dora's official HTTP export. Keep Dora open (or run `omg dora open`),
even for a Lua-only project. Use a current official package supporting
external-project CLI export (#203); an old `1.10.2` installation may not support
it. Compile non-Lua sources with `omg dora build` before previewing.

Preview, `omg play`, and `omg share publish` automatically run `omg dora export`
into `.ohmygame/build/web` when the project changes. You can also run
`omg dora export` on demand.

The returned entry is `index.html`. Runtime validation, dependency selection,
resource hashing and the player belong to Dora; do not recreate them or patch
the generated output. The plugin preserves its existing storage ID and project
exclusions while staging the input to Dora.

Verify gameplay with `omg play` or the preview panel (screenshots, clicks,
keyboard input). A successful export alone is not a playtest. Read
`references/web-limits.md` for Web runtime limits.

Do not edit `.ohmygame/` or add a development server. Do not run `npm install`
for a Dora game.

## Native engine

Only when the person asks for the native window:

1. Run `omg dora status`; if the service is unavailable, launch Dora with `omg dora open` (or ask the person to open it).
2. For TypeScript/Yue/Teal/XML, run `omg dora build` first.
3. Run `omg dora run`. If another project is already running, it fails with `DORA_RUN_REFUSED`; do not stop that project and do not bypass the check.
4. `omg dora run` succeeding only means Dora accepted the request. Read `omg dora log` while this project is still running; it refuses an idle or foreign run because the engine log is shared.
5. Stop with `omg dora stop`.

If Dora's default D3D12 build crashes at startup on Windows with `0xC0000005`,
tell the person to install the official `windows-x64-opengl` package and configure
it via `omg plugin program dora dora <path>`. Do not edit the project's source
to work around a driver crash. The Web build is unaffected.

## Gameplay conventions

- Keep the project's Dora version, entry point, folder layout and assets.
- Use `init.lua` for Lua; for TypeScript, edit `init.ts` and rebuild with `omg dora build`; do not hand-edit generated `.lua` files.
- Saves live in Dora's IndexedDB `/user` storage in the Web build. Audio may need a user gesture before it plays.
- Report unrelated errors you notice, but do not fix unrelated code.
