# Dora Web limits

The game panel plays the official Dora Web player. The build is static and
relative-path; copy `.ohmygame/build/web` to any static host to publish it.

## Runtime

- No inbound HTTP or WebSocket server. Use client-side code and Dora APIs.
- No dynamic WebAssembly and no threads.
- The page loads `dora-player-runtime.js`, the wasm and data files, and the
  game manifest from the same directory. Keep all of them together.
- The game manifest lists files under `assets/<sha256>/...`; every game file is
  `startup: true` because the first frame may load any script or asset.
- Do not rename `index.html` or `dora-web-manifest.json`; the player reads the
  manifest beside itself.

## Size and paths

- 1 to 4096 files, at most 64 MiB each and 256 MiB total.
- The manifest itself is at most 1 MiB of UTF-8.
- Paths must be relative and safe: no `..`, absolute paths, backslashes or
  control characters. Paths are case-sensitive after packing, so two names
  that differ only by case are rejected.
- Any path segment starting with `.`, any `node_modules` folder, TypeScript,
  Yue, Teal, XML and Wa sources (`.lua` is packed), maps and logs are excluded.
  Root `package.json`, `tsconfig.json`, `ohmygame.json`, lockfiles, `build`,
  `dist`, `target`, `vendor`, `API` and `canvas` are not packed.
- Dora selects runtime dependencies automatically. Projects needing Godot are
  refused by default: they need cross-origin isolation (COOP/COEP), which the
  game panel's static server does not send. Allow their export only for a
  self-hosted site that provides those headers.

## Storage and input

- Saves use Dora's IndexedDB filesystem mounted at `/user`; the storage id is
  derived from the project path, so projects do not share saves.
- Click, touch, keyboard and text input go through the real page. Audio may
  need a user gesture before it is audible.
- There is no `captureFrame` in the Web game runtime. Use `capture` after
  opening a game session.
