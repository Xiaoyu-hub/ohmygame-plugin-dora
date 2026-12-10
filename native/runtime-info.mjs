// Status metadata only. The official engine validates runtime bytes at export.
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { coded } from "./dora.mjs";

export async function inspectRuntime({ sourceDir, includeGodot = false }) {
  const root = await realpath(sourceDir);
  const compressed = path.join(root, "runtime.json.gz");
  const file = await lstat(compressed).then(() => compressed, () => path.join(root, "runtime.json"));
  const target = await realpath(file);
  if (path.dirname(target) !== root || (await lstat(target)).size > 2 * 1024 * 1024) throw coded("DORA_WEB_RUNTIME_INVALID", "Invalid runtime metadata path or size.");
  const bytes = await readFile(target);
  const data = JSON.parse((file === compressed ? gunzipSync(bytes, { maxOutputLength: 2 * 1024 * 1024 }) : bytes).toString("utf8"));
  if (typeof data.engineVersion !== "string" || !data.files || typeof data.files !== "object" || Array.isArray(data.files)) throw coded("DORA_WEB_RUNTIME_INVALID", "Invalid runtime metadata.");
  const files = Object.entries(data.files).filter(([name]) => includeGodot || !name.startsWith("godot/"));
  if (files.some(([, meta]) => !Number.isSafeInteger(meta?.size) || meta.size < 0)) throw coded("DORA_WEB_RUNTIME_INVALID", "Invalid runtime file size.");
  return { engineVersion: data.engineVersion, files: files.length, bytes: files.reduce((sum, [, meta]) => sum + meta.size, 0), godotIncluded: files.some(([name]) => name.startsWith("godot/")) };
}
