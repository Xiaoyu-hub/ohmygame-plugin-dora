// Set OHMYGAME_SOURCE to an OhMyGame checkout with its dependencies installed.
// Exercise the host's actual recognition code: manifest validation alone does
// not catch an accidental AND of alternative entry files.
import assert from "node:assert/strict";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

assert.ok(process.env.OHMYGAME_SOURCE, "Set OHMYGAME_SOURCE to an installed OhMyGame source checkout.");
const host = path.resolve(process.env.OHMYGAME_SOURCE);
const { recognizeProjectTypes } = await import(pathToFileURL(path.join(host, "src/daemon/project-types.ts")));
const root = fileURLToPath(new URL("../", import.meta.url));
const manifest = JSON.parse(await readFile(path.join(root, ".ohmygame-plugin/plugin.json"), "utf8"));
const entry = { id: manifest.id, version: manifest.version, manifest, strings: {}, skills: [], digest: "recognition-test" };
// Only the installed plugin and its grants are fixtures. The host performs
// project-type selection and checks real files on disk.
const services = {
  ready: async () => {},
  index: { entries: () => [entry], get: () => entry },
  grants: { plugin: () => ({ allowed: [] }) },
};
const folder = await mkdtemp(path.join(os.tmpdir(), "dora-recognition-"));
const recognize = async () => (await recognizeProjectTypes(folder, services)).map((type) => type.id);
try {
  assert.deepEqual(await recognize(), [], "an empty folder is not a Dora project");
  await writeFile(path.join(folder, "init.ts"), "// uncompiled source\n");
  assert.deepEqual(await recognize(), [], "uncompiled source requires explicit project-type selection");
  await copyFile(path.join(root, "templates/dora-game/init.lua"), path.join(folder, "init.lua"));
  assert.deepEqual(await recognize(), [`${manifest.id}:dora-game`], "compiled TypeScript is recognized");
  await rm(path.join(folder, "init.ts"));
  assert.deepEqual(await recognize(), [`${manifest.id}:dora-game`], "the shipped Lua template is recognized by itself");
  console.log("Project recognition: empty, source-only, compiled TypeScript and Lua template passed.");
} finally {
  await rm(folder, { recursive: true, force: true });
}
