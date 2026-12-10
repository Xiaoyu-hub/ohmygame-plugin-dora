---
name: dora-game
description: 'Create, edit and debug Dora SSR games: Lua and TypeScript, the official Web build in the game panel, and the native engine through its local CLI.'
---

# Dora Game

Read `init.lua` (or `init.ts` / `init.tsx`) and the project layout first. A Dora
project's entry point is `init.*` at the project root; assets live in Dora's
folders such as `Image/`, `Audio/`, `Font/`, `Shader/` and `Script/`.

## Tools

Start with `dora_status`. It reports the Dora executable, its version and
backend, the Web runtime, and whether the local service answers. `ok` means
the environment is available; check `export.state` separately. `unknown` means
official export has not succeeded in this plugin session; preview or
`export_web` verifies it. If Dora is
missing, run `dora_locate`. It checks a remembered path, PATH, common install
folders, Windows Start Menu shortcuts, `App Paths` and the uninstall registry, and
lists copies in `~/Downloads` or the Desktop. Pick a candidate with `version`
and `webRuntime`, then call it again with `{ "path": "...", "apply": true }`.
Applying asks the person first; it fails with `DORA_LOCATE_SETTING_WINS` while
the **Dora executable** setting is set, because that setting wins. Pass
`{ "forget": true }` to drop a remembered path. If it finds nothing, search the
computer yourself for `Dora.exe` or `Dora.app` and pass that path to
`dora_locate`; ask the person to install a current official Dora SSR package
(1.10.3 recommended) only when neither
works. Never pass a program from inside the project, and never a network share.

Use `dora_docs` before guessing an API. It searches or reads the documentation
of the installed Dora through the local service. Pass flat arguments, for
example `{ "pattern": "Sprite", "lang": "lua" }` or
`{ "file": "@dora-doc/dora-api/Node.d.tl" }`; do not wrap them in `search` or `read`.

## Lua

Start Lua files with `local _ENV = Dora`. Use Dora's own classes
(`Node`, `Label`, `Sprite`, `DrawNode`, `Director`, `Vec2`, `Color`, ...). There
is no DOM, Canvas, Node.js or npm React in a Dora game.

## TypeScript

A TypeScript project needs Dora's generated types:

1. Add `init.ts` at the project root.
2. Run `dora_ts_install` (it wraps `Dora cli ts install` and needs Dora open).
   It writes `tsconfig.json` and `API/*.d.ts`.
3. Run `dora_build`. It compiles to `init.lua` at the project root.

The compiler is strict and the types are real:

- `import { Director, Label, Node } from "Dora";`
- Use factory calls, not `new`: `Node()`, `Label(...)`; `new Node()` is
  TS7009.
- A factory can return `undefined`; use `!` or check before using it.
- Do not hand-write `tsconfig.json` or point `types` elsewhere. Do not pack
  `API/`; the Web build excludes it.

Import recognizes `init.lua`, including the output of a TypeScript build. For
an uncompiled TypeScript/TSX, Yue, Teal or XML folder, choose the Dora project
type explicitly, then build. Do not create fake alternative entry files to
trigger recognition.

## Screen adaptation

Before changing resolution, camera scale, HUD layout, safe areas or touch
coordinates, read `references/screen-adaptation.md`. Preserve the existing
design size and use one uniform adaptation policy. Check the Web game panel
at multiple aspect ratios, and the native window when native play is requested;
a build alone does not verify layout or input alignment.

## Web build and playtest

Implement the smallest playable loop before running diagnostics. If Web
preview is disabled, report the setting that blocks it and ask for it to be
enabled; do not switch to native screenshot experiments. Do not repeatedly
replace the game's entry point with diagnostic scripts or write screenshot
converters as a substitute for gameplay and game-panel verification.

A Dora project plays in the game panel through Dora's official HTTP export.
Open Dora first, even for a Lua-only project. Use a current official package
supporting external-project CLI export (#203); an old `1.10.2` installation
may not support it. Compile non-Lua sources before previewing.

The panel rebuilds
`.ohmygame/build/web` when the project changes. `export_web` builds the same
output on demand; copy that folder to any static host to publish it. Do not
look for OhMyGame's Export/Publish to zip it: that pipeline does not call a
plugin's Web build yet.

The returned entry is `index.html`. Runtime validation, dependency selection,
resource hashing and the player belong to Dora; do not recreate them or patch
the generated output. The plugin preserves its existing storage ID and
project exclusions while staging the input to Dora.

Verify with the game panel or `game_use`: `capture` a screenshot, click,
type or send keys. A successful build alone is not a playtest. The Web runtime
has no `captureFrame`; do not call it. Read `references/web-limits.md` for the
Web limits.

Do not edit `.ohmygame/` or add a development server. Do not run `npm
install` for a Dora game.

## Native engine

Only when the person asks for the native window:

1. `dora_status`; if the service is unavailable, ask the person to open Dora
   rather than starting it yourself.
2. For TypeScript, run `dora_build` first.
3. `dora_run`. If another project is already running, it returns
   `DORA_RUN_REFUSED`; do not stop that project and do not bypass the check.
4. `dora_run` succeeding only means Dora accepted the request. Read
   `dora_log` while this project is still running; it refuses an idle or
   foreign run because the engine log is shared.
5. Stop with `dora_stop`. Never wait for `cli run` to exit; it returns in about
   a second while the game runs in Dora.

If Dora's default D3D12 build crashes at startup with `0xC0000005`, tell the
person to install the official `windows-x64-opengl` package and point **Dora
executable** at it. Do not edit the project's source to work around a driver
crash. The Web build is unaffected.

## Gameplay conventions

- Keep the project's Dora version, entry point, folder layout and assets.
- Use `init.lua` for Lua; for TypeScript, edit `init.ts` and rebuild; do not
  hand-edit generated `.lua` files.
- Saves live in Dora's IndexedDB `/user` storage in the Web build. Audio may
  need a user gesture before it plays.
- Report unrelated errors you notice, but do not fix unrelated code.
