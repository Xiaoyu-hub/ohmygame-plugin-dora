// Reads Dora's official Web runtime, verifies every file against runtime.json,
// and keeps a verified decompressed copy under the plugin's data folder. The
// runtime is never shipped in this package and is never written as `.gz` into
// what the game panel serves.

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";

const VERIFIED = ".verified.json";
const CACHE_LOCK = ".runtime-lock";
const CACHE_LOCK_WAIT_MS = 30_000;
const CACHE_LOCK_STALE_MS = 60_000;
const MAX_RUNTIME_JSON = 2 * 1024 * 1024;
const MAX_COMPRESSED_FILE = 64 * 1024 * 1024;
const MAX_RUNTIME_FILE = 256 * 1024 * 1024;
const MAX_RUNTIME_TOTAL = 1024 * 1024 * 1024;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Different projects run in different extension-host processes but share this
 * cache. A directory lock keeps one from deleting a runtime another is copying.
 */
async function acquireCacheLock(root) {
  const lock = path.join(root, CACHE_LOCK);
  const deadline = Date.now() + CACHE_LOCK_WAIT_MS;
  while (true) {
    try {
      await mkdir(lock);
      const heartbeat = setInterval(() => utimes(lock, new Date(), new Date()).catch(() => {}), 10_000);
      heartbeat.unref?.();
      return () => {
        clearInterval(heartbeat);
        return rm(lock, { recursive: true, force: true }).catch(() => {});
      };
    } catch (cause) {
      if (cause.code !== "EEXIST") throw cause;
      const stats = await stat(lock).catch(() => undefined);
      if (stats && Date.now() - stats.mtimeMs > CACHE_LOCK_STALE_MS) {
        await rm(lock, { recursive: true, force: true }).catch(() => {});
        continue;
      }
      if (Date.now() >= deadline) return undefined;
      await sleep(100);
    }
  }
}

export function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function fail(code, message) {
  return Object.assign(new Error(`${code}: ${message}`), { code });
}

function sourceFile(sourceDir, name) {
  const compressed = path.join(sourceDir, `${name}.gz`);
  return existsSync(compressed) ? { path: compressed, compressed: true } : { path: path.join(sourceDir, name), compressed: false };
}

/** Runtime names come from a file on disk; keep every write inside its cache/stage folder. */
function assertRuntimePath(name) {
  if (typeof name !== "string" || !name || name.includes("\\") || name.startsWith("/") || /^[A-Za-z]:/.test(name) || /[\u0000-\u001f\u007f]/.test(name)) {
    throw fail("DORA_WEB_RUNTIME_INVALID", `Dora's runtime.json has an unsafe file name: ${String(name)}. Reinstall Dora.`);
  }
  const parts = name.split("/");
  const reserved = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
  if (parts.some((part) => !part || part === "." || part === ".." || /[<>:"|?*]/.test(part) || /[. ]$/.test(part) || reserved.test(part)) || parts.length > 128 || name.length > 1024) {
    throw fail("DORA_WEB_RUNTIME_INVALID", `Dora's runtime.json has an unsafe file name: ${name}. Reinstall Dora.`);
  }
}

async function readRuntimeFile(sourceDir, name, expected) {
  const source = sourceFile(sourceDir, name);
  try {
    const file = await insideRuntime(sourceDir, source.path);
    const info = await stat(file);
    if (!info.isFile() || info.size > (source.compressed ? MAX_COMPRESSED_FILE : expected)) {
      throw new Error(`it is ${info.size} bytes, which does not match runtime.json`);
    }
    const raw = await readFile(file);
    // runtime.json states the size, so a compressed bomb stops at that bound.
    return source.compressed ? gunzipSync(raw, { maxOutputLength: Math.max(1, expected) }) : raw;
  } catch (cause) {
    throw fail("DORA_WEB_RUNTIME_INVALID", `Dora's ${name} is missing or unreadable (${cause.message}). Reinstall Dora.`);
  }
}

/** A runtime must stay inside its installation, even through a link. */
async function insideRuntime(sourceDir, file) {
  const root = await realpath(sourceDir).catch(() => sourceDir);
  const real = await realpath(file).catch(() => file);
  const relative = path.relative(root, real);
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`${file} resolves outside ${root}`);
  }
  return real;
}

/** Reads runtime.json.gz (or runtime.json for a hand-made fixture) and checks its shape. */
async function readRuntimeJson(sourceDir) {
  const compressed = path.join(sourceDir, "runtime.json.gz");
  const plain = path.join(sourceDir, "runtime.json");
  let raw;
  const compressedRuntime = existsSync(compressed);
  const source = compressedRuntime ? compressed : plain;
  const limit = compressedRuntime ? MAX_COMPRESSED_FILE : MAX_RUNTIME_JSON;
  const target = await insideRuntime(sourceDir, source).catch((cause) => {
    throw fail("DORA_WEB_RUNTIME_INVALID", `Dora's Web runtime file ${source} resolves outside its installation. Reinstall Dora.`);
  });
  if ((await stat(target).then((value) => value.size).catch(() => 0)) > limit) {
    throw fail("DORA_WEB_RUNTIME_INVALID", `Dora's ${source} is unexpectedly large. Reinstall Dora from an official package.`);
  }
  try {
    raw = compressedRuntime ? gunzipSync(await readFile(target), { maxOutputLength: MAX_RUNTIME_JSON }) : await readFile(target);
  } catch (cause) {
    if (cause.code === "ENOENT") {
      throw fail("DORA_WEB_RUNTIME_MISSING", `Dora's Web runtime is incomplete: ${source} was not found. Use a complete official Dora 1.10.2+ package.`);
    }
    throw fail("DORA_WEB_RUNTIME_INVALID", `Dora's Web runtime could not be read from ${source}: ${cause.message}. Reinstall Dora from an official package.`);
  }
  if (!raw?.length) {
    throw fail("DORA_WEB_RUNTIME_INVALID", `Dora's Web runtime file ${source} is empty. Reinstall Dora from an official package.`);
  }
  let runtime;
  try {
    runtime = JSON.parse(raw.toString("utf8"));
  } catch {
    throw fail("DORA_WEB_RUNTIME_INVALID", "Dora's runtime.json is not valid JSON. Reinstall Dora from an official package.");
  }
  if (runtime?.version !== 1 || typeof runtime.engineVersion !== "string" || !/^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/.test(runtime.engineVersion) || !runtime.files || typeof runtime.files !== "object" || Object.keys(runtime.files).length > 2_048) {
    throw fail("DORA_WEB_RUNTIME_INVALID", "Dora's runtime.json has an unsupported shape. Reinstall Dora from an official package.");
  }
  for (const [name, meta] of Object.entries(runtime.files)) {
    assertRuntimePath(name);
    if (!Number.isSafeInteger(meta?.size) || meta.size < 0 || meta.size > MAX_RUNTIME_FILE || typeof meta?.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(meta.sha256)) {
      throw fail("DORA_WEB_RUNTIME_INVALID", `Dora's runtime.json has an invalid entry for ${name}. Reinstall Dora.`);
    }
  }
  return { runtime, raw, runtimeSha256: sha256(raw) };
}

function filteredRuntime(runtime, includeGodot) {
  const kept = {};
  for (const [name, meta] of Object.entries(runtime.files)) {
    if (!includeGodot && name.startsWith("godot/")) continue;
    kept[name] = meta;
  }
  if (Object.keys(kept).length === 0) {
    throw fail("DORA_WEB_RUNTIME_INVALID", "Dora's runtime.json lists no usable Web runtime files.");
  }
  const bytes = Object.values(kept).reduce((sum, meta) => sum + meta.size, 0);
  if (bytes > MAX_RUNTIME_TOTAL) throw fail("DORA_WEB_RUNTIME_INVALID", "Dora's Web runtime is unexpectedly large. Reinstall Dora from an official package.");
  return { files: kept, count: Object.keys(kept).length, bytes, godotIncluded: Object.keys(kept).some((name) => name.startsWith("godot/")) };
}

/** The cheap read `dora_status` uses: runtime.json only, no decompression beyond it. */
export async function inspectRuntime({ sourceDir, includeGodot = false } = {}) {
  const { runtime, runtimeSha256 } = await readRuntimeJson(sourceDir);
  const filtered = filteredRuntime(runtime, includeGodot);
  return {
    engineVersion: runtime.engineVersion,
    files: filtered.count,
    bytes: filtered.bytes,
    godotIncluded: filtered.godotIncluded,
    runtimeSha256,
  };
}

async function validateFeatures(directory) {
  let features;
  try {
    features = JSON.parse(await readFile(path.join(directory, "dora-web-features.json"), "utf8"));
  } catch {
    throw fail("DORA_WEB_RUNTIME_INVALID", "Dora's Web runtime has no readable dora-web-features.json. Reinstall Dora.");
  }
  if (features?.format !== "dora-web-features") {
    throw fail("DORA_WEB_RUNTIME_INVALID", "Dora's dora-web-features.json has an unexpected format. Reinstall Dora.");
  }
  if (features.modules?.threads !== false || features.modules?.crossOriginIsolationRequired !== false) {
    throw fail("DORA_WEB_ISOLATION_REQUIRED", "This Dora Web runtime needs threads or cross-origin isolation (COOP/COEP). The game panel's static server does not send those headers, so this runtime cannot be played here.");
  }
  const profile = features.activeProfile;
  if (typeof profile === "string" && features.profiles && typeof features.profiles === "object" && !(profile in features.profiles)) {
    throw fail("DORA_WEB_RUNTIME_INVALID", `Dora's active Web profile ${profile} is not listed in its profiles. Reinstall Dora.`);
  }
}

async function validateConsistency(directory, engineVersion) {
  let text;
  try {
    text = await readFile(path.join(directory, "dora-player-runtime.js"), "utf8");
  } catch {
    throw fail("DORA_WEB_RUNTIME_INVALID", "Dora's dora-player-runtime.js is missing. Reinstall Dora.");
  }
  const escaped = engineVersion.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const found = new RegExp(`engineVersion\\s*!==?\\s*["']${escaped}["']`).test(text);
  if (!found) {
    throw fail("DORA_RUNTIME_INCONSISTENT", `Dora's runtime.json says engine ${engineVersion}, but dora-player-runtime.js does not. The installation mixes files from two builds; unpack the official package again.`);
  }
}

async function writeRuntime(directory, sourceDir, runtime, kept, signal) {
  await mkdir(directory, { recursive: true });
  for (const [name, meta] of Object.entries(kept)) {
    if (signal?.aborted) throw new Error("Stopped");
    const bytes = await readRuntimeFile(sourceDir, name, meta.size);
    if (bytes.length !== meta.size) {
      throw fail("DORA_WEB_RUNTIME_INVALID", `Dora's ${name} is ${bytes.length} bytes, but runtime.json says ${meta.size}. Reinstall Dora.`);
    }
    if (sha256(bytes) !== meta.sha256) {
      throw fail("DORA_WEB_RUNTIME_INVALID", `Dora's ${name} does not match runtime.json (sha256). Reinstall Dora.`);
    }
    const target = path.join(directory, ...name.split("/"));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
  const filtered = {
    ...runtime,
    files: kept,
    omittedGodot: !Object.keys(kept).some((name) => name.startsWith("godot/")),
  };
  await writeFile(path.join(directory, "runtime.json"), `${JSON.stringify(filtered, null, 2)}\n`);
  await validateFeatures(directory);
  await validateConsistency(directory, runtime.engineVersion);
}

async function verifiedCache(directory, runtimeSha256, engineVersion, kept) {
  let marker;
  try {
    marker = JSON.parse(await readFile(path.join(directory, VERIFIED), "utf8"));
  } catch {
    return false;
  }
  if (marker?.schema !== 1 || marker.runtimeSha256 !== runtimeSha256 || marker.engineVersion !== engineVersion || typeof marker.createdAt !== "string") return false;
  if (marker.files !== Object.keys(kept).length) return false;
  const bytes = Object.values(kept).reduce((sum, meta) => sum + meta.size, 0);
  if (marker.bytes !== bytes) return false;
  for (const [name, meta] of Object.entries(kept)) {
    const file = path.join(directory, ...name.split("/"));
    try {
      const stats = await stat(file);
      if (!stats.isFile() || stats.size !== meta.size) return false;
      if (sha256(await readFile(file)) !== meta.sha256) return false;
    } catch {
      return false;
    }
  }
  try {
    await validateFeatures(directory);
    await validateConsistency(directory, engineVersion);
  } catch {
    return false;
  }
  return true;
}

async function removeTree(directory) {
  await rm(directory, { recursive: true, force: true }).catch(() => {});
}

/**
 * Returns a directory that holds the extracted, verified runtime and a filtered
 * runtime.json. The verified cache is reusable; when it is unavailable or
 * unwritable the runtime is extracted into a temporary folder under `stageDir`.
 */
export async function materializeRuntime({ sourceDir, includeGodot = false, cacheDir, stageDir, signal } = {}) {
  const { runtime, runtimeSha256 } = await readRuntimeJson(sourceDir);
  const filtered = filteredRuntime(runtime, includeGodot);
  const variant = includeGodot ? "full" : "minimal";

  if (cacheDir) {
    const root = path.join(cacheDir, "runtime");
    const target = path.join(root, `${runtime.engineVersion}-${runtimeSha256}-${variant}`);
    try {
      await mkdir(root, { recursive: true });
      if (await verifiedCache(target, runtimeSha256, runtime.engineVersion, filtered.files)) {
        return { dir: target, fromCache: true, temporary: false, runtime, filtered, runtimeSha256, variant };
      }
      const release = await acquireCacheLock(root);
      if (release) {
        try {
          if (await verifiedCache(target, runtimeSha256, runtime.engineVersion, filtered.files)) {
            return { dir: target, fromCache: true, temporary: false, runtime, filtered, runtimeSha256, variant };
          }
          const temporary = await mkdtemp(path.join(root, "runtime-tmp-"));
          try {
            await writeRuntime(temporary, sourceDir, runtime, filtered.files, signal);
            await writeFile(path.join(temporary, VERIFIED), `${JSON.stringify({ schema: 1, runtimeSha256, engineVersion: runtime.engineVersion, files: filtered.count, bytes: filtered.bytes, createdAt: new Date().toISOString() }, null, 2)}\n`);
            await removeTree(target);
            await rename(temporary, target);
            return { dir: target, fromCache: false, temporary: false, runtime, filtered, runtimeSha256, variant };
          } catch (cause) {
            await removeTree(temporary);
            if (signal?.aborted) throw new Error("Stopped");
            // A cache that cannot be written must not block the build; extract below.
            if (!stageDir) throw cause;
          }
        } finally {
          await release();
        }
      }
    } catch (cause) {
      if (signal?.aborted) throw new Error("Stopped");
      if (!stageDir) throw cause;
    }
  }

  const temporary = await mkdtemp(path.join(stageDir ?? os.tmpdir(), ".dora-runtime-"));
  try {
    await writeRuntime(temporary, sourceDir, runtime, filtered.files, signal);
  } catch (cause) {
    await removeTree(temporary);
    throw cause;
  }
  return { dir: temporary, fromCache: false, temporary: true, runtime, filtered, runtimeSha256, variant };
}

/** Copies exactly the verified runtime files (never `.verified.json`) into the stage. */
export async function copyRuntime(runtime, targetDir, signal) {
  for (const name of Object.keys(runtime.filtered.files)) {
    if (signal?.aborted) throw new Error("Stopped");
    const source = path.join(runtime.dir, ...name.split("/"));
    const target = path.join(targetDir, ...name.split("/"));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, await readFile(source));
  }
  await writeFile(path.join(targetDir, "runtime.json"), await readFile(path.join(runtime.dir, "runtime.json")));
}
