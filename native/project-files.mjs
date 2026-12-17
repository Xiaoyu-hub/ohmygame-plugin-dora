// Project boundaries and publication belong to the editor integration.
// Dora owns Web runtime validation, hashing, manifest generation and its player.
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { lstat, mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { normalizeProjectPath } from "./dora.mjs";

export const WEB_BUILD_FOLDER = ".ohmygame/build/web";
export const WEB_ENTRY = "index.html";

const LIMIT_FILES = 4096;
const LIMIT_DEPTH = 128;
const LIMIT_FILE_BYTES = 64 * 1024 * 1024;
const LIMIT_TOTAL_BYTES = 256 * 1024 * 1024;
const RESERVED_DEVICE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

const EXCLUDED_ROOT_DIRS = new Set(["build", "dist", "target", "vendor", "api"]);
const EXCLUDED_FILES = new Set(["tsconfig.json", "package.json", "package-lock.json", "pnpm-lock.yaml", "bun.lock", "bun.lockb", "yarn.lock", "ohmygame.json"]);
const EXCLUDED_EXTS = new Set([".ts", ".tsx", ".yue", ".tl", ".xml", ".wa", ".yarn", ".map", ".log", ".pid", ".tmp", ".swp"]);
const SOURCE_ENTRIES = ["init.ts", "init.tsx", "init.yue", "init.tl", "init.xml"];
const CLI_SKIP_DIRS = [
  ".agent", ".git", ".godot", ".cache", ".build", ".www", ".upload", ".download", ".native-export",
  "node_modules", "CMakeFiles", "API", "build", "dist", "target", "vendor",
];

const MB = (bytes) => `${(bytes / 1048576).toFixed(1)} MiB`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function lstatOrNull(target) {
  try { return await lstat(target); } catch (cause) {
    if (cause.code === "ENOENT" || cause.code === "ENOTDIR") return null;
    throw cause;
  }
}

/** Refuses a path whose existing parts include a link, so nothing leaves the project. */
export async function assertNoLinks(folder, relative) {
  let current = folder;
  for (const part of relative.split("/")) {
    if (!part) continue;
    current = path.join(current, part);
    const stats = await lstatOrNull(current);
    if (!stats) return;
    if (stats.isSymbolicLink()) throw new Error(`DORA_LINK_REFUSED: ${path.relative(folder, current)} is a link; the Dora build writes only inside the project.`);
  }
}

/** Rejects links before Dora's CLI writes into the project (skip set mirrors `/build/plan` mode "cli"). */
export async function assertNoProjectLinks(folder, { api = false } = {}) {
  const skip = new Set(CLI_SKIP_DIRS);
  if (api) skip.delete("API");
  const walk = async (directory, depth) => {
    if (depth > LIMIT_DEPTH) throw new Error(`DORA_LINK_REFUSED: ${path.relative(folder, directory)} nests too deep; Dora's CLI is not run on it.`);
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      const stats = await lstat(absolute);
      if (stats.isSymbolicLink() && entry.name !== "node_modules") {
        throw new Error(`DORA_LINK_REFUSED: ${path.relative(folder, absolute)} is a link; Dora writes only inside the project.`);
      }
      if (stats.isDirectory() && !skip.has(entry.name)) await walk(absolute, depth + 1);
    }
  };
  await walk(folder, 0);
}

/** A relative POSIX path that the Web runtime and the static server accept. */
export function safeRelativePath(relative) {
  if (relative.includes("\\")) throw new Error(`DORA_INVALID_PATH: ${relative}: backslashes are not allowed in a Web build path`);
  if (relative.startsWith("/") || /^[A-Za-z]:/.test(relative)) throw new Error(`DORA_INVALID_PATH: ${relative}: paths must be relative to the project`);
  if (/[\u0000-\u001f\u007f]/.test(relative)) throw new Error(`DORA_INVALID_PATH: ${relative}: control characters are not allowed`);
  if (relative.length > 1024) throw new Error(`DORA_INVALID_PATH: ${relative}: the path is longer than 1024 characters`);
  const parts = relative.split("/");
  if (parts.length > 128) throw new Error(`DORA_INVALID_PATH: ${relative}: the path has more than 128 segments`);
  for (const part of parts) {
    if (!part || part === ".") throw new Error(`DORA_INVALID_PATH: ${relative}: empty or dot path segment`);
    if (part === "..") throw new Error(`DORA_INVALID_PATH: ${relative}: parent path segment`);
    if (part.length > 200) throw new Error(`DORA_INVALID_PATH: ${relative}: a path segment is longer than 200 characters`);
    // The Web build is copied between Windows and static hosts, so refuse non-portable names early.
    if (/[<>:"|?*]/.test(part) || /[. ]$/.test(part) || RESERVED_DEVICE.test(part)) {
      throw new Error(`DORA_INVALID_PATH: ${relative}: ${part} is not a portable file name`);
    }
  }
  return parts;
}

function excluded(name, depth) {
  const lower = name.toLowerCase();
  if (name.startsWith(".") || lower === "node_modules") return true;
  if (depth === 0 && (EXCLUDED_ROOT_DIRS.has(lower) || EXCLUDED_FILES.has(lower))) return true;
  return EXCLUDED_EXTS.has(lower.slice(lower.lastIndexOf(".")));
}

async function checkEntry(folder) {
  const entry = await lstatOrNull(path.join(folder, "init.lua"));
  if (entry) {
    if (entry.isSymbolicLink()) throw new Error("DORA_LINK_REFUSED: init.lua is a link; the Dora build reads only project files.");
    if (!entry.isFile()) throw new Error("DORA_ENTRY_MISSING: init.lua is not a regular file.");
    return;
  }
  for (const source of SOURCE_ENTRIES) {
    const stats = await lstatOrNull(path.join(folder, source));
    if (!stats) continue;
    if (stats.isSymbolicLink()) throw new Error(`DORA_LINK_REFUSED: ${source} is a link; the Dora build reads only project files.`);
    if (stats.isFile()) throw new Error(`DORA_BUILD_REQUIRED: This project has ${source} but no init.lua. Open Dora, run omg dora build (or Dora cli build), then try the preview again.`);
  }
  throw new Error("DORA_ENTRY_MISSING: A Dora project needs init.lua at its root. Add the entry file or create a Dora Game project.");
}

/** Walks the project without following links and applies the Web build's exclusion list. */
export async function collectProjectFiles(folder) {
  await checkEntry(folder);
  const files = [];

  const walk = async (directory, prefix, depth) => {
    if (depth > LIMIT_DEPTH) throw new Error(`DORA_WEB_TOO_LARGE: The project nests folders more than ${LIMIT_DEPTH} deep; the Web runtime does not.`);
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const names = new Set();
    for (const entry of entries) {
      if (excluded(entry.name, depth)) continue;
      const absolute = path.join(directory, entry.name);
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const lowerName = entry.name.toLowerCase();
      if (names.has(lowerName)) throw new Error(`DORA_INVALID_PATH: ${relative} and a sibling differ only by case; the Web build is case-sensitive.`);
      names.add(lowerName);
      const stats = await lstat(absolute);
      if (stats.isSymbolicLink()) throw new Error(`DORA_LINK_REFUSED: ${relative} is a link; the Dora build reads only files inside the project.`);
      if (stats.isDirectory()) { await walk(absolute, relative, depth + 1); continue; }
      if (!stats.isFile()) throw new Error(`DORA_INVALID_PATH: ${relative} is not a regular file.`);
      safeRelativePath(relative);
      files.push({ path: relative, absolute, size: stats.size, dev: stats.dev, ino: stats.ino, mtimeMs: stats.mtimeMs });
      if (files.length > LIMIT_FILES) throw new Error(`DORA_WEB_TOO_LARGE: The project has more than ${LIMIT_FILES} files; the Web runtime accepts ${LIMIT_FILES}.`);
    }
  };

  await walk(folder, "", 0);
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  if (files.length === 0) throw new Error("DORA_ENTRY_MISSING: The Dora build would contain no files. Add init.lua and game assets.");
  const total = files.reduce((sum, file) => sum + file.size, 0);
  const largest = [...files].sort((a, b) => b.size - a.size).slice(0, 5).map((file) => `${file.path} (${MB(file.size)})`);
  const tooLarge = files.find((file) => file.size > LIMIT_FILE_BYTES);
  if (tooLarge) throw new Error(`DORA_WEB_TOO_LARGE: ${tooLarge.path} is ${MB(tooLarge.size)}; the Web runtime accepts at most 64 MiB per file. Largest files: ${largest.join(", ")}`);
  if (total > LIMIT_TOTAL_BYTES) throw new Error(`DORA_WEB_TOO_LARGE: The project is ${MB(total)}; the Web runtime accepts at most 256 MiB. Largest files: ${largest.join(", ")}`);
  return files;
}

export const storageId = (realFolder) =>
  `ohmygame-dora-${createHash("sha256").update(normalizeProjectPath(realFolder)).digest("hex").slice(0, 12)}`;

export async function copyProjectFile(file, target) {
  await mkdir(path.dirname(target), { recursive: true });
  const handle = await open(file.absolute, "r");
  try {
    const stats = await handle.stat();
    if (!stats.isFile() || stats.dev !== file.dev || stats.ino !== file.ino || stats.size !== file.size || stats.mtimeMs !== file.mtimeMs) {
      throw new Error(`DORA_WEB_SELF_CHECK_FAILED: ${file.path} changed while the build read it.`);
    }
    const out = createWriteStream(target);
    await pipeline(handle.createReadStream({ autoClose: false }), out);
    return { size: out.bytesWritten };
  } finally {
    await handle.close().catch(() => {});
  }
}

export async function exportStats(directory, { filter, ignoreErrors = false } = {}) {
  let files = 0;
  let bytes = 0;
  const walk = async (dir, prefix) => {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch (cause) {
      if (ignoreErrors) return;
      throw cause;
    }
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(absolute, relative);
      else if (entry.isFile() && (!filter || filter(relative))) { files += 1; bytes += (await stat(absolute)).size; }
    }
  };
  await walk(directory, "");
  return { files, bytes };
}

async function retryRename(from, to) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try { await rename(from, to); return; } catch (cause) {
      if (attempt === 4) throw cause;
      await sleep(100);
    }
  }
}

export async function publish(stage, target) {
  let existing;
  try { existing = await lstatOrNull(target); } catch (cause) {
    throw new Error(`DORA_WEB_PUBLISH_FAILED: Could not inspect ${target}: ${cause.message}.`);
  }
  if (existing?.isSymbolicLink()) throw new Error(`DORA_LINK_REFUSED: ${target} is a link; the Dora build never replaces it.`);
  const exists = Boolean(existing);
  // Move the old directory aside instead of deleting it first so the unavailable window is just two renames.
  const previous = `${target}.previous`;
  await rm(previous, { recursive: true, force: true }).catch((cause) => {
    throw new Error(`DORA_WEB_PUBLISH_FAILED: Could not clear ${previous}: ${cause.message}. Close anything using it and build again.`);
  });
  if (exists) {
    try { await retryRename(target, previous); } catch (cause) {
      throw new Error(`DORA_WEB_PUBLISH_FAILED: Could not move ${target} aside: ${cause.message}. Close anything using it (including a static server started from that folder) and build again.`);
    }
  }
  try {
    await retryRename(stage, target);
    if (exists) await rm(previous, { recursive: true, force: true }).catch(() => {});
  } catch (cause) {
    if (exists) await rename(previous, target).catch(() => {});
    throw new Error(`DORA_WEB_PUBLISH_FAILED: Could not move the new Web build into ${target}: ${cause.message}. The build folder may be briefly unavailable; build again.`);
  }
}
