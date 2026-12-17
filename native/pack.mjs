// Dora owns the HTTP package; the editor owns project boundaries and publication.
// Temporary snapshots and export archives live inside `host.data/tmp` so the
// plugin never reads or writes outside `host.project` and `host.data`.
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { DEFAULT_PORT, normalizeProjectPath } from "./dora.mjs";
import { extractExport } from "./archive.mjs";
import { WEB_BUILD_FOLDER, WEB_ENTRY, assertNoLinks, collectProjectFiles, copyProjectFile, exportStats, publish, storageId } from "./project-files.mjs";

export async function packWeb({ folder, dataFolder, includeGodotRuntime = false, port = DEFAULT_PORT, progress, signal, cli } = {}) {
  if (!folder || !dataFolder || typeof cli !== "function") {
    throw new Error("A Dora project folder, plugin data folder, and CLI runner are required.");
  }
  const files = await collectProjectFiles(folder);
  await assertNoLinks(folder, WEB_BUILD_FOLDER);
  const tmpRoot = path.join(dataFolder, "tmp");
  await mkdir(tmpRoot, { recursive: true });
  const work = await mkdtemp(path.join(tmpRoot, "dora-export-"));
  let stage;
  try {
    const snapshot = path.join(work, "project");
    await mkdir(snapshot);
    progress?.("Preparing the project's publishable files for Dora");
    for (const file of files) {
      if (signal?.aborted) throw new Error("Stopped");
      const copied = await copyProjectFile(file, path.join(snapshot, file.path));
      if (copied.size !== file.size) throw new Error(`DORA_EXPORT_FAILED: ${file.path} changed while preparing the export.`);
    }
    const archive = path.join(work, "web.zip");
    progress?.("Dora: exporting the official HTTP package");
    const result = await cli(
      ["export", "http", "-p", snapshot, "-o", archive, "--json", "--host", "127.0.0.1", "--port", String(port)],
      { timeoutMs: 600_000, port },
    );
    let response;
    try { response = JSON.parse(result.output.trim()); } catch { /* Older CLI builds do not support JSON export. */ }
    if (result.exitCode !== 0 || response?.success !== true || response?.command !== "export") {
      throw new Error(
        `DORA_EXPORT_FAILED: Dora's official Web export failed. Use a current official Dora package with external-project CLI export support (#203), and keep Dora open. ${String(response?.message ?? result.output).slice(-2000)}`,
      );
    }
    if (response.result?.format !== "http" || typeof response.result?.output !== "string" || normalizeProjectPath(response.result.output) !== normalizeProjectPath(archive)) {
      throw new Error("DORA_EXPORT_INVALID: Dora returned an unexpected export path or format.");
    }
    const archiveStat = await lstat(archive);
    if (!archiveStat.isFile() || archiveStat.isSymbolicLink() || archiveStat.size > 512 * 1024 * 1024) {
      throw new Error("DORA_EXPORT_INVALID: Dora's export archive is invalid or too large.");
    }
    const parent = path.join(folder, ".ohmygame/build");
    await mkdir(parent, { recursive: true });
    stage = await mkdtemp(path.join(parent, ".web-tmp-"));
    progress?.("Extracting Dora's official player");
    await extractExport(archive, stage, signal);
    const manifest = JSON.parse(await readFile(path.join(stage, "dora-web-manifest.json"), "utf8"));
    if (manifest.format !== "dora-web-game" || manifest.version !== 1 || manifest.entry !== "init.lua" || typeof manifest.engineVersion !== "string" || !Array.isArray(manifest.files)) {
      throw new Error("DORA_EXPORT_INVALID: Dora returned an unsupported Web manifest.");
    }
    const usesGodot = await lstat(path.join(stage, "godot")).then(() => true, () => false);
    if (usesGodot && !includeGodotRuntime) {
      throw new Error(
        "DORA_GODOT_ISOLATION_REQUIRED: Dora detected Godot dependencies. OhMyGame's preview does not provide COOP/COEP headers. Pass --include-godot-runtime only for deployment to a host with cross-origin isolation.",
      );
    }
    // Preserve existing saves despite the random snapshot path.
    const player = path.join(stage, WEB_ENTRY);
    const html = await readFile(player, "utf8");
    const loader = '<script src="dora-player-runtime.js"></script>';
    if (!html.includes(loader)) throw new Error("DORA_EXPORT_INVALID: Dora's official player loader has changed; update the plugin.");
    const id = storageId(await realpath(folder));
    await writeFile(player, html.replace(loader, `<script>Module.doraStorageId=${JSON.stringify(id)};</script>\n${loader}`));
    if (signal?.aborted) throw new Error("Stopped");
    await assertNoLinks(folder, WEB_BUILD_FOLDER);
    await publish(stage, path.join(folder, WEB_BUILD_FOLDER));
    stage = undefined;
    const stats = await exportStats(path.join(folder, WEB_BUILD_FOLDER));
    return { folder: WEB_BUILD_FOLDER, entry: WEB_ENTRY, ...stats, engineVersion: manifest.engineVersion };
  } finally {
    if (stage) await rm(stage, { recursive: true, force: true });
    await rm(work, { recursive: true, force: true });
  }
}
