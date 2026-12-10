Dora Web builds now use the engine's official HTTP export. Dora supplies the runtime, resource hashes, manifest and player; the plugin preserves project exclusions, safe extraction and existing storage IDs.

- Fix folder recognition for Lua and compiled TypeScript projects.
- Add export verification and version consistency diagnostics; enforce documentation search limits locally.
- Improve screen adaptation, input verification and gameplay-first guidance.
- Bundle the ZIP reader so installing the plugin needs no npm dependencies.

Validation: unit tests, host recognition and package checks passed. Real Dora 1.10.3.2 tests covered official export, Chinese paths, TypeScript compilation, mouse/touch/keyboard, saves and resizing. OhMyGame beta.5.11 completed real horse-racing selection, bets, win/loss settlement and replay through game_use.

Requirements and limits: keep a current official Dora open, including for Lua preview. Older 1.10.2 packages may lack external-project export support. OhMyGame beta.5 can default Dora Web preview to disabled; enable it in Project settings. This release uses plugin API 2.x; beta.5.14 desktop compatibility was not retested, and beta.6's new plugin interface is not yet supported.

See [the validation report](https://github.com/Xiaoyu-hub/ohmygame-plugin-dora/blob/v0.1.5/docs/validation-1.10.3.md) for evidence and coverage limits.
