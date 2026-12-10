// Project boundaries and publication belong to the editor integration.
// Dora owns Web runtime validation, hashing, manifest generation and its player.
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { lstat, mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { coded as fail, normalizeProjectPath } from "./dora.mjs";
export const WEB_BUILD_FOLDER = ".ohmygame/build/web";
export const WEB_ENTRY = "index.html";
const GAME_ENTRY = "init.lua";

const LIMIT_FILES = 4096;
const LIMIT_DEPTH = 128;
const LIMIT_FILE_BYTES = 64 * 1024 * 1024;
const LIMIT_TOTAL_BYTES = 256 * 1024 * 1024;
const LIMIT_SEGMENT = 200;
const LIMIT_PATH = 1024;
const RESERVED_DEVICE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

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

export function storageId(realFolder) {
  const normalized = normalizeProjectPath(realFolder);
  const digest = createHash("sha256").update(normalized).digest("hex").slice(0, 12);
  return `ohmygame-dora-${digest}`;
}

export async function copyProjectFile(file, target) {
  let size = 0;
  const tee = new Transform({
    transform(chunk, _encoding, callback) {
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
  return { size };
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

