// Packs a Dora project and the installation's verified Web runtime into the
// folder the game panel serves. It reads project files only: it never runs a
// project script, npm, or any other project tool.

import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { normalizeProjectPath } from "./dora.mjs";
import { copyRuntime, fail, materializeRuntime, sha256 } from "./runtime.mjs";

export const WEB_BUILD_FOLDER = ".ohmygame/build/web";
export const WEB_ENTRY = "player.html";
const GAME_ENTRY = "init.lua";

const LIMIT_FILES = 4096;
const LIMIT_DEPTH = 128;
const LIMIT_FILE_BYTES = 64 * 1024 * 1024;
const LIMIT_TOTAL_BYTES = 256 * 1024 * 1024;
const LIMIT_MANIFEST_BYTES = 1024 * 1024;
const LIMIT_SEGMENT = 200;
const LIMIT_PATH = 1024;
const RESERVED_DEVICE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

const TEMPLATE = fileURLToPath(new URL("../templates/player.html", import.meta.url));
const EXCLUDED_ANY_DIRS = new Set(["node_modules"]);
const EXCLUDED_ROOT_DIRS = new Set(["build", "dist", "target", "vendor", "api", "canvas"]);
const EXCLUDED_FILES = new Set(["tsconfig.json", "package.json", "package-lock.json", "pnpm-lock.yaml", "bun.lock", "bun.lockb", "yarn.lock", "ohmygame.json"]);
const EXCLUDED_EXTS = new Set([".ts", ".tsx", ".yue", ".tl", ".xml", ".wa", ".yarn", ".map", ".log", ".pid", ".tmp", ".swp"]);
const SOURCE_ENTRIES = ["init.ts", "init.tsx", "init.yue", "init.tl", "init.xml"];

const MB = (bytes) => `${(bytes / 1048576).toFixed(1)} MiB`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Refuses a path whose existing parts include a link, so nothing leaves the project. */
export async function assertNoLinks(folder, relative) {
  let current = folder;
  for (const part of relative.split("/")) {
    if (!part) continue;
    current = path.join(current, part);
    let stats;
    try {
      stats = await lstat(current);
    } catch (cause) {
      if (cause.code === "ENOENT" || cause.code === "ENOTDIR") return;
      throw cause;
    }
    if (stats.isSymbolicLink()) throw fail("DORA_LINK_REFUSED", `${path.relative(folder, current)} is a link; the Dora build writes only inside the project.`);
  }
}

/**
 * Rejects links before Dora's CLI writes into it. The skip set mirrors
 * `/build/plan` mode "cli"; user folders such as `canvas` and dot-directories
 * Dora still scans must be walked.
 */
export async function assertNoProjectLinks(folder, { api = false } = {}) {
  const CLI_SKIP = new Set([
    ".agent", ".git", ".godot", ".cache", ".build", ".www", ".upload", ".download", ".native-export",
    "node_modules", "CMakeFiles", "API", "build", "dist", "target", "vendor",
  ]);
  if (api) CLI_SKIP.delete("API");
  const walk = async (directory, depth) => {
    if (depth > LIMIT_DEPTH) throw fail("DORA_LINK_REFUSED", `${path.relative(folder, directory)} nests too deep; Dora's CLI is not run on it.`);
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      const stats = await lstat(absolute);
      if (stats.isSymbolicLink() && entry.name !== "node_modules") throw fail("DORA_LINK_REFUSED", `${path.relative(folder, absolute)} is a link; Dora writes only inside the project.`);
      if (!stats.isDirectory() || CLI_SKIP.has(entry.name)) continue;
      await walk(absolute, depth + 1);
    }
  };
  await walk(folder, 0);
}

/** A relative POSIX path that the Web runtime and the static server accept. */
export function safeRelativePath(relative) {
  if (relative.includes("\\")) throw fail("DORA_INVALID_PATH", `${relative}: backslashes are not allowed in a Web build path`);
  if (relative.startsWith("/") || /^[A-Za-z]:/.test(relative)) throw fail("DORA_INVALID_PATH", `${relative}: paths must be relative to the project`);
  if (/[\u0000-\u001f\u007f]/.test(relative)) throw fail("DORA_INVALID_PATH", `${relative}: control characters are not allowed`);
  if (relative.length > LIMIT_PATH) throw fail("DORA_INVALID_PATH", `${relative}: the path is longer than ${LIMIT_PATH} characters`);
  const parts = relative.split("/");
  if (parts.length > 128) throw fail("DORA_INVALID_PATH", `${relative}: the path has more than 128 segments`);
  for (const part of parts) {
    if (!part || part === ".") throw fail("DORA_INVALID_PATH", `${relative}: empty or dot path segment`);
    if (part === "..") throw fail("DORA_INVALID_PATH", `${relative}: parent path segment`);
    if (part.length > LIMIT_SEGMENT) throw fail("DORA_INVALID_PATH", `${relative}: a path segment is longer than ${LIMIT_SEGMENT} characters`);
    // The Web build is copied between Windows and static hosts, so a name
    // Windows cannot store is refused here instead of failing mid-write.
    if (/[<>:"|?*]/.test(part) || /[. ]$/.test(part) || RESERVED_DEVICE.test(part)) {
      throw fail("DORA_INVALID_PATH", `${relative}: ${part} is not a portable file name`);
    }
  }
  return parts;
}

function excluded(name, depth) {
  const lower = name.toLowerCase();
  if (name.startsWith(".")) return true;
  if (EXCLUDED_ANY_DIRS.has(lower)) return true;
  if (depth === 0 && EXCLUDED_ROOT_DIRS.has(lower)) return true;
  if (depth === 0 && EXCLUDED_FILES.has(lower)) return true;
  if (EXCLUDED_EXTS.has(lower.slice(lower.lastIndexOf(".")))) return true;
  return false;
}

async function checkEntry(folder) {
  const entry = path.join(folder, GAME_ENTRY);
  try {
    const stats = await lstat(entry);
    if (stats.isSymbolicLink()) throw fail("DORA_LINK_REFUSED", "init.lua is a link; the Dora build reads only project files.");
    if (!stats.isFile()) throw fail("DORA_ENTRY_MISSING", "init.lua is not a regular file.");
    return;
  } catch (cause) {
    if (cause.message?.startsWith("DORA_")) throw cause;
    if (cause.code !== "ENOENT") throw cause;
  }
  for (const source of SOURCE_ENTRIES) {
    try {
      const stats = await lstat(path.join(folder, source));
      if (stats.isSymbolicLink()) throw fail("DORA_LINK_REFUSED", `${source} is a link; the Dora build reads only project files.`);
      if (stats.isFile()) {
        throw fail("DORA_BUILD_REQUIRED", `This project has ${source} but no init.lua. Open Dora, run dora_build (or Dora cli build), then try the preview again.`);
      }
    } catch (cause) {
      if (cause.message?.startsWith("DORA_")) throw cause;
      if (cause.code !== "ENOENT") throw cause;
    }
  }
  throw fail("DORA_ENTRY_MISSING", "A Dora project needs init.lua at its root. Add the entry file or create a Dora Game project.");
}

/**
 * Walks the project without following links and applies the Web build's
 * exclusion list. Any path that would not survive the static server is refused.
 */
export async function collectProjectFiles(folder) {
  await checkEntry(folder);
  const files = [];
  const seen = new Map();

  const walk = async (directory, prefix, depth) => {
    if (depth > LIMIT_DEPTH) throw fail("DORA_WEB_TOO_LARGE", `The project nests folders more than ${LIMIT_DEPTH} deep; the Web runtime does not.`);
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const names = new Set();
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (excluded(entry.name, depth)) continue;
      const lowerName = entry.name.toLowerCase();
      if (names.has(lowerName)) throw fail("DORA_INVALID_PATH", `${relative} and a sibling differ only by case; the Web build is case-sensitive.`);
      names.add(lowerName);
      const stats = await lstat(absolute);
      if (stats.isSymbolicLink()) throw fail("DORA_LINK_REFUSED", `${relative} is a link; the Dora build reads only files inside the project.`);
      if (stats.isDirectory()) {
        await walk(absolute, relative, depth + 1);
        continue;
      }
      if (!stats.isFile()) throw fail("DORA_INVALID_PATH", `${relative} is not a regular file.`);
      safeRelativePath(relative);
      const lower = relative.toLowerCase();
      if (seen.has(lower)) throw fail("DORA_INVALID_PATH", `${relative} and ${seen.get(lower)} differ only by case; the Web build is case-sensitive.`);
      seen.set(lower, relative);
      files.push({ path: relative, absolute, size: stats.size, dev: stats.dev, ino: stats.ino, mtimeMs: stats.mtimeMs });
      if (files.length > LIMIT_FILES) throw fail("DORA_WEB_TOO_LARGE", `The project has more than ${LIMIT_FILES} files; the Web runtime accepts ${LIMIT_FILES}.`);
    }
  };

  await walk(folder, "", 0);
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  if (files.length === 0) throw fail("DORA_ENTRY_MISSING", "The Dora build would contain no files. Add init.lua and game assets.");
  if (files.length > LIMIT_FILES) throw fail("DORA_WEB_TOO_LARGE", `The project has ${files.length} files; the Web runtime accepts ${LIMIT_FILES}.`);
  const total = files.reduce((sum, file) => sum + file.size, 0);
  const largest = [...files].sort((a, b) => b.size - a.size).slice(0, 5).map((file) => `${file.path} (${MB(file.size)})`);
  const tooLarge = files.find((file) => file.size > LIMIT_FILE_BYTES);
  if (tooLarge) throw fail("DORA_WEB_TOO_LARGE", `${tooLarge.path} is ${MB(tooLarge.size)}; the Web runtime accepts at most 64 MiB per file. Largest files: ${largest.join(", ")}`);
  if (total > LIMIT_TOTAL_BYTES) throw fail("DORA_WEB_TOO_LARGE", `The project is ${MB(total)}; the Web runtime accepts at most 256 MiB. Largest files: ${largest.join(", ")}`);
  return files;
}

export function assetUrl(sha, relative) {
  return `assets/${sha}/${relative.split("/").map(encodeURIComponent).join("/")}`;
}

export function buildManifest(files, engineVersion, profile = "dora-preset") {
  const value = {
    format: "dora-web-game",
    version: 1,
    engineVersion,
    profile,
    entry: GAME_ENTRY,
    files: files
      .map((file) => ({ path: file.path, url: file.url, size: file.size, sha256: file.sha256, startup: true }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
  };
  const text = `${JSON.stringify(value, null, 2)}\n`;
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > LIMIT_MANIFEST_BYTES) {
    throw fail("DORA_WEB_MANIFEST_TOO_LARGE", `dora-web-manifest.json would be ${bytes} bytes (${files.length} files); the Web runtime accepts at most ${LIMIT_MANIFEST_BYTES}. Shorten paths or remove files.`);
  }
  return { value, text, bytes };
}

export function storageId(realFolder) {
  const normalized = normalizeProjectPath(realFolder);
  const digest = createHash("sha256").update(normalized).digest("hex").slice(0, 12);
  return `ohmygame-dora-${digest}`;
}

function htmlEscape(text) {
  return String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

export function renderPlayer(template, { title, storageId: id }) {
  const values = { __DORA_TITLE__: htmlEscape(title), __DORA_STORAGE_ID__: id };
  // One pass, so a folder named __DORA_STORAGE_ID__ is not substituted twice.
  return template.replace(/__(?:DORA_TITLE|DORA_STORAGE_ID)__/g, (token) => values[token]);
}

async function copyAndHash(file, target) {
  const hash = createHash("sha256");
  let size = 0;
  const tee = new Transform({
    transform(chunk, _encoding, callback) {
      hash.update(chunk);
      size += chunk.length;
      callback(null, chunk);
    },
  });
  await mkdir(path.dirname(target), { recursive: true });
  const handle = await open(file.absolute, "r");
  try {
    const stats = await handle.stat();
    if (!stats.isFile() || stats.dev !== file.dev || stats.ino !== file.ino || stats.size !== file.size || stats.mtimeMs !== file.mtimeMs) {
      throw fail("DORA_WEB_SELF_CHECK_FAILED", `${file.path} changed while the build read it.`);
    }
    await pipeline(handle.createReadStream({ autoClose: false }), tee, createWriteStream(target));
  } finally {
    await handle.close().catch(() => {});
  }
  return { sha256: hash.digest("hex"), size };
}

async function walkAll(directory, prefix = "", ignoreErrors = false) {
  const result = [];
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (cause) {
    if (ignoreErrors) return result;
    throw cause;
  }
  for (const entry of entries) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) result.push(...(await walkAll(absolute, relative, ignoreErrors)));
    else if (entry.isFile()) result.push({ path: relative, absolute });
  }
  return result;
}

export async function exportStats(directory, { filter, ignoreErrors = false } = {}) {
  const files = (await walkAll(directory, "", ignoreErrors)).filter((file) => !filter || filter(file.path));
  let bytes = 0;
  for (const file of files) bytes += (await stat(file.absolute)).size;
  return { files: files.length, bytes };
}

function assetTarget(stage, file) {
  if (typeof file.url !== "string" || !file.url.startsWith("assets/")) return { problem: "url is not under assets/" };
  const parts = file.url.split("/");
  if (parts.length < 3 || !/^[0-9a-f]{64}$/.test(parts[1])) return { problem: "url has no content hash" };
  if (parts[1] !== file.sha256) return { problem: "url hash differs from sha256" };
  let decoded;
  try {
    decoded = parts.slice(2).map((part) => decodeURIComponent(part));
  } catch {
    return { problem: "url has invalid percent encoding" };
  }
  if (decoded.some((part) => !part || part === "." || part === ".." || part.includes("/") || part.includes("\\"))) {
    return { problem: "url contains an unsafe path segment" };
  }
  const decodedPath = decoded.join("/");
  if (decodedPath !== file.path) return { problem: "url does not decode to its path" };
  try {
    safeRelativePath(file.path);
  } catch {
    return { problem: "path is unsafe" };
  }
  const root = path.resolve(stage, "assets");
  const target = path.resolve(root, parts[1], ...decoded);
  const relative = path.relative(root, target);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return { problem: "url escapes assets/" };
  return { target };
}

export async function selfCheck({ stage, runtime, records, manifest, profile = "dora-preset" }) {
  const problems = [];
  const add = (message) => {
    if (problems.length < 5) problems.push(message);
  };
  const player = path.join(stage, WEB_ENTRY);
  const manifestFile = path.join(stage, "dora-web-manifest.json");
  try {
    if (!(await stat(player)).isFile()) add("player.html is missing");
  } catch {
    add("player.html is missing");
  }
  try {
    if (!(await stat(manifestFile)).isFile()) add("dora-web-manifest.json is missing");
  } catch {
    add("dora-web-manifest.json is missing");
  }

  let written;
  try {
    written = JSON.parse(await readFile(manifestFile, "utf8"));
  } catch {
    written = undefined;
    add("dora-web-manifest.json is not readable JSON");
  }
  if (written) {
    if (written.format !== "dora-web-game" || written.version !== 1) add("manifest format or version is wrong");
    if (written.engineVersion !== runtime.runtime.engineVersion) add("manifest engineVersion does not match the runtime");
    if (written.profile !== profile) add(`manifest profile is not ${profile}`);
    const entries = Array.isArray(written.files) ? written.files : [];
    if (entries.length < 1 || entries.length > LIMIT_FILES) add("manifest file count is out of range");
    const entry = entries.find((file) => file.path === GAME_ENTRY);
    if (!entry || entry.startup !== true || written.entry !== GAME_ENTRY) add("manifest entry is not a startup file");
    const paths = new Set();
    let total = 0;
    for (const file of entries) {
      if (typeof file.path !== "string" || !file.path || paths.has(file.path)) add(`manifest path is duplicate or empty: ${file.path}`);
      paths.add(file.path);
      if (!Number.isInteger(file.size) || file.size < 0 || file.size > LIMIT_FILE_BYTES) add(`manifest size is invalid: ${file.path}`);
      if (typeof file.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(file.sha256)) add(`manifest sha256 is invalid: ${file.path}`);
      total += file.size ?? 0;
      const resolved = assetTarget(stage, file);
      if (resolved.problem) {
        add(`manifest url ${resolved.problem}: ${file.path}`);
        continue;
      }
      try {
        const stats = await stat(resolved.target);
        if (!stats.isFile() || stats.size !== file.size) add(`packed file size differs: ${file.path}`);
        else if (sha256(await readFile(resolved.target)) !== file.sha256) add(`packed file sha256 differs: ${file.path}`);
      } catch {
        add(`packed file is missing: ${file.path}`);
      }
    }
    if (total > LIMIT_TOTAL_BYTES) add("manifest total size exceeds 256 MiB");
    try {
      if ((await readFile(manifestFile)).length > LIMIT_MANIFEST_BYTES) throw fail("DORA_WEB_MANIFEST_TOO_LARGE", "dora-web-manifest.json exceeds 1 MiB.");
    } catch (cause) {
      if (cause?.message?.startsWith("DORA_WEB_MANIFEST_TOO_LARGE")) throw cause;
      add("manifest could not be read for its size check");
    }
  }

  for (const file of records) {
    const target = path.join(stage, "assets", file.sha256, ...file.path.split("/"));
    try {
      const stats = await stat(target);
      if (stats.size !== file.size) add(`project file size differs after copying: ${file.path}`);
    } catch {
      add(`project file was not copied: ${file.path}`);
    }
  }

  let filteredRuntime;
  try {
    filteredRuntime = JSON.parse(await readFile(path.join(stage, "runtime.json"), "utf8"));
  } catch {
    add("runtime.json is missing from the Web build");
  }
  for (const [name, meta] of Object.entries(filteredRuntime?.files ?? {})) {
    const target = path.join(stage, ...name.split("/"));
    try {
      const stats = await stat(target);
      if (stats.size !== meta.size) add(`runtime file size differs: ${name}`);
      else if (sha256(await readFile(target)) !== meta.sha256) add(`runtime file sha256 differs: ${name}`);
    } catch {
      add(`runtime file is missing: ${name}`);
    }
  }
  const outputFiles = await walkAll(stage);
  for (const file of outputFiles) {
    if (file.path.startsWith("assets/")) continue;
    if (file.path.endsWith(".gz")) add(`unexpected compressed runtime file: ${file.path}`);
    if (file.path.endsWith(".dora-download")) add(`temporary download file: ${file.path}`);
  }
  try {
    const playerText = await readFile(path.join(stage, WEB_ENTRY), "utf8");
    if (!playerText.includes("dora-player-runtime.js")) add("player.html does not load dora-player-runtime.js");
    if (!playerText.includes("doraSetState")) add("player.html does not expose doraSetState");
  } catch {
    // Already reported above.
  }
  if (problems.length > 0) throw fail("DORA_WEB_SELF_CHECK_FAILED", `The Web build did not pass its self-check: ${problems.join("; ")}`);
}

async function runtimeProfile(directory) {
  try {
    const value = JSON.parse(await readFile(path.join(directory, "dora-web-features.json"), "utf8"));
    return typeof value.activeProfile === "string" && value.activeProfile ? value.activeProfile : "dora-preset";
  } catch {
    return "dora-preset";
  }
}

export async function publish(stage, target) {
  let exists = false;
  try {
    const stats = await lstat(target);
    if (stats.isSymbolicLink()) throw fail("DORA_LINK_REFUSED", `${target} is a link; the Dora build never replaces it.`);
    exists = true;
  } catch (cause) {
    if (cause?.message?.startsWith("DORA_")) throw cause;
    if (cause.code !== "ENOENT") throw fail("DORA_WEB_PUBLISH_FAILED", `Could not inspect ${target}: ${cause.message}.`);
  }
  // Move the old directory aside instead of deleting it first: a browser can
  // be reading the runtime while the watcher builds. This leaves only the
  // two renames as the unavailable window instead of a recursive delete.
  const previous = `${target}.previous`;
  await rm(previous, { recursive: true, force: true }).catch((cause) => {
    throw fail("DORA_WEB_PUBLISH_FAILED", `Could not clear ${previous}: ${cause.message}. Close anything using it and build again.`);
  });
  if (exists) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await rename(target, previous);
        break;
      } catch (cause) {
        if (attempt === 4) throw fail("DORA_WEB_PUBLISH_FAILED", `Could not move ${target} aside: ${cause.message}. Close anything using it (including a static server started from that folder) and build again.`);
        await sleep(100);
      }
    }
  }
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await rename(stage, target);
      if (exists) await rm(previous, { recursive: true, force: true }).catch(() => {});
      return;
    } catch (cause) {
      if (attempt === 4) {
        if (exists) await rename(previous, target).catch(() => {});
        throw fail("DORA_WEB_PUBLISH_FAILED", `Could not move the new Web build into ${target}: ${cause.message}. The build folder may be briefly unavailable; build again.`);
      }
      await sleep(100);
    }
  }
}

const buildQueues = new Map();

function serialized(key, run) {
  const previous = buildQueues.get(key) ?? Promise.resolve();
  const turn = previous.catch(() => {}).then(run);
  buildQueues.set(key, turn);
  const cleanup = () => { if (buildQueues.get(key) === turn) buildQueues.delete(key); };
  turn.then(cleanup, cleanup);
  return turn;
}

/**
 * The one build path: `buildWeb` and `export_web` both use it.
 * `webPlayerDir` points at `<Dora installation>/www/web-player`.
 */
export function packWeb(options = {}) {
  if (!options.folder) return Promise.reject(new Error("The Dora plugin works in a project"));
  const key = path.resolve(options.folder);
  return serialized(key, () => packWebUnlocked(options));
}

async function packWebUnlocked({ folder, webPlayerDir, configuration = {}, dataFolder, progress, signal } = {}) {
  if (!webPlayerDir) throw fail("DORA_WEB_RUNTIME_MISSING", "Dora's www/web-player folder was not found. Set Dora executable to a complete Dora 1.10.2+ package.");
  const target = path.join(folder, WEB_BUILD_FOLDER);
  const buildDirectory = path.dirname(target);
  const includeGodot = configuration.includeGodotRuntime === true;

  await assertNoLinks(folder, ".ohmygame");
  await assertNoLinks(folder, ".ohmygame/build");
  await assertNoLinks(folder, WEB_BUILD_FOLDER);
  const files = await collectProjectFiles(folder);
  const total = files.reduce((sum, file) => sum + file.size, 0);

  let published = false;
  let runtime;
  let stage;
  try {
    await mkdir(buildDirectory, { recursive: true });
    stage = await mkdtemp(path.join(buildDirectory, ".web-tmp-"));
    progress?.("Verifying the Dora Web runtime");
    runtime = await materializeRuntime({
      sourceDir: webPlayerDir,
      includeGodot,
      cacheDir: dataFolder,
      stageDir: stage,
      signal,
    });
    const profile = await runtimeProfile(runtime.dir);
    await copyRuntime(runtime, stage, signal);
    if (runtime.temporary) await rm(runtime.dir, { recursive: true, force: true }).catch(() => {});

    progress?.(`Packing ${files.length} files (${MB(total)})`);
    const records = [];
    for (const file of files) {
      if (signal?.aborted) throw new Error("Stopped");
      const copy = await copyAndHash(file, path.join(stage, "assets", "pending", ...file.path.split("/")));
      if (copy.size !== file.size) throw fail("DORA_WEB_SELF_CHECK_FAILED", `${file.path} changed while the build read it.`);
      const record = { path: file.path, size: copy.size, sha256: copy.sha256, url: assetUrl(copy.sha256, file.path) };
      const destination = path.join(stage, "assets", record.sha256, ...record.path.split("/"));
      await mkdir(path.dirname(destination), { recursive: true });
      await rename(path.join(stage, "assets", "pending", ...file.path.split("/")), destination);
      records.push(record);
    }
    await rm(path.join(stage, "assets", "pending"), { recursive: true, force: true }).catch(() => {});

    const manifest = buildManifest(records, runtime.runtime.engineVersion, profile);
    await writeFile(path.join(stage, "dora-web-manifest.json"), manifest.text);
    const template = await readFile(TEMPLATE, "utf8");
    const realFolder = await realpath(folder);
    await writeFile(path.join(stage, WEB_ENTRY), renderPlayer(template, { title: path.basename(realFolder), storageId: storageId(realFolder) }));

    progress?.("Checking the web build");
    await selfCheck({ stage, runtime, records, manifest, profile });
    const stats = await exportStats(stage);
    await publish(stage, target);
    published = true;
    progress?.(`Published ${MB(stats.bytes)} to ${WEB_BUILD_FOLDER}`);
    return { folder: WEB_BUILD_FOLDER, entry: WEB_ENTRY, files: stats.files, bytes: stats.bytes, engineVersion: runtime.runtime.engineVersion };
  } catch (cause) {
    if (cause?.message === "Stopped" || /^DORA_[A-Z_]+:/.test(cause?.message ?? "")) throw cause;
    throw fail("DORA_WEB_WRITE_FAILED", `Could not write the Dora Web build. Check that ${buildDirectory} is writable and has free space. (${cause?.message ?? String(cause)})`);
  } finally {
    if (stage && !published) await rm(stage, { recursive: true, force: true }).catch(() => {});
  }
}
