import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { crc32 } from "node:zlib";
import { extractExport } from "../native/archive.mjs";
import { packWeb } from "../native/pack.mjs";
import { storageId } from "../native/project-files.mjs";
import { activate } from "../native/index.mjs";
import { clearServiceCache } from "../native/dora.mjs";

test("status distinguishes availability from export evidence and docs enforce the requested limit", async () => {
  const install = await mkdtemp(path.join(os.tmpdir(), "dora-status-test-"));
  const originalFetch = globalThis.fetch;
  try {
    const executable = path.join(install, process.platform === "win32" ? "Dora.exe" : "Dora");
    await writeFile(executable, "not executed");
    await writeFile(path.join(install, "DoraDistribution.json"), JSON.stringify({ version: "1.10.3", backend: "opengl" }));
    const runtime = path.join(install, "www/web-player");
    await mkdir(runtime, { recursive: true });
    await writeFile(path.join(runtime, "runtime.json"), JSON.stringify({ engineVersion: "1.10.3", files: {} }));
    let serviceVersion = "1.10.3.2";
    globalThis.fetch = async (url) => new Response(JSON.stringify(String(url).endsWith("/status")
      ? { success: true, version: serviceVersion, writablePath: install }
      : { success: true, results: Array.from({ length: 30 }, (_, i) => ({ file: `doc${i}` })) }));
    const handlers = new Map();
    activate({ registerTool: (name, handler) => handlers.set(name, handler), registerProjectType() {}, registerCommand() {} });
    const call = { configuration: { doraPath: executable } };
    clearServiceCache();
    const status = await handlers.get("dora_status")({}, call);
    assert.equal(status.ok, true);
    assert.equal(status.export.state, "unknown");
    assert.ok(status.problems.some((p) => p.code === "DORA_EXPORT_UNVERIFIED"));
    const docs = await handlers.get("dora_docs")({ pattern: "Node", limit: 15 }, call);
    assert.equal(docs.results.length, 15);
    assert.equal(docs.truncated, true);
    serviceVersion = "1.10.2.7";
    clearServiceCache();
    const mismatch = await handlers.get("dora_status")({}, call);
    assert.equal(mismatch.ok, false);
    assert.ok(mismatch.problems.some((p) => p.code === "DORA_SERVICE_VERSION_DIFFERS"));
    serviceVersion = "1.10.3.2";
    await writeFile(path.join(runtime, "runtime.json"), JSON.stringify({ engineVersion: "1.10.2", files: {} }));
    clearServiceCache();
    const mixedRuntime = await handlers.get("dora_status")({}, call);
    assert.equal(mixedRuntime.ok, false);
    assert.ok(mixedRuntime.problems.some((p) => p.code === "DORA_RUNTIME_VERSION_DIFFERS"));
    globalThis.fetch = async () => { throw new Error("offline"); };
    clearServiceCache();
    const offline = await handlers.get("dora_status")({}, call);
    assert.equal(offline.ok, false);
    assert.equal(offline.service.reachable, false);
    assert.equal(offline.export.state, "unknown");
  } finally {
    globalThis.fetch = originalFetch;
    clearServiceCache();
    await rm(install, { recursive: true, force: true });
  }
});

// Minimal stored ZIP fixture writer; extraction uses the shipped ZIP reader.
function zip(files) {
  const local = [], central = [];
  let offset = 0;
  for (const [name, value, mode = 0o100644] of files) {
    const data = Buffer.from(value), filename = Buffer.from(name);
    const header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4);
    header.writeUInt32LE(crc32(data), 14); header.writeUInt32LE(data.length, 18); header.writeUInt32LE(data.length, 22); header.writeUInt16LE(filename.length, 26);
    const record = Buffer.alloc(46); record.writeUInt32LE(0x02014b50); record.writeUInt16LE(0x0314, 4); record.writeUInt16LE(20, 6);
    header.copy(record, 8, 6, 28); record.writeUInt32LE((mode << 16) >>> 0, 38); record.writeUInt32LE(offset, 42);
    local.push(header, filename, data); central.push(record, filename); offset += header.length + filename.length + data.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}
const manifest = { format: "dora-web-game", version: 1, engineVersion: "1.10.2", entry: "init.lua", files: [] };
const player = '<canvas></canvas><script>var Module={};</script><script src="dora-player-runtime.js"></script>';

test("official export preserves file exclusions, storage identity and last good output", async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), "dora-export-test-"));
  try {
    await writeFile(path.join(folder, "init.lua"), "return true");
    await writeFile(path.join(folder, "init.ts"), "source must not ship");
    await writeFile(path.join(folder, "ohmygame.json"), "private editor config");
    await mkdir(path.join(folder, "canvas"));
    await writeFile(path.join(folder, "canvas", "private.txt"), "not published");
    const cli = async (_, args) => {
      assert.deepEqual(args.slice(0, 3), ["export", "http", "-p"]);
      assert.equal(args[args.indexOf("--host") + 1], "127.0.0.1");
      assert.ok(Number(args[args.indexOf("--port") + 1]) > 0);
      const { readdir } = await import("node:fs/promises");
      assert.deepEqual(await readdir(args[3]), ["init.lua"]);
      await writeFile(args[5], zip([["index.html", player], ["dora-web-manifest.json", JSON.stringify(manifest)]]));
      return { exitCode: 0, output: JSON.stringify({ success: true, command: "export", result: { format: "http", output: args[5] } }) };
    };
    const options = { folder, executable: "fixture", cli };
    const result = await packWeb(options);
    assert.equal(result.entry, "index.html");
    const before = await readFile(path.join(folder, result.folder, result.entry), "utf8");
    assert.ok(before.includes(storageId(folder)));
    await assert.rejects(packWeb({ ...options, cli: async () => ({ exitCode: 1, output: '{"success":false,"message":"compiler diagnostic"}' }) }), /compiler diagnostic/);
    assert.equal(await readFile(path.join(folder, result.folder, result.entry), "utf8"), before);
    await assert.rejects(packWeb({ ...options, signal: AbortSignal.abort() }), /Stopped/);
    assert.equal(await readFile(path.join(folder, result.folder, result.entry), "utf8"), before);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test("ZIP extraction rejects traversal, links, duplicate paths and corrupt data", async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), "dora-zip-test-"));
  try {
    for (const [index, files] of [[["../outside", "bad"]], [["link", "target", 0o120777]], [["A", "one"], ["a", "two"]]].entries()) {
      const archive = path.join(folder, `${index}.zip`), out = path.join(folder, String(index));
      await mkdir(out); await writeFile(archive, zip(files));
      await assert.rejects(extractExport(archive, out));
    }
    const corrupt = zip([["data", "payload"]]); corrupt[34] ^= 1;
    const archive = path.join(folder, "corrupt.zip");
    await writeFile(archive, corrupt);
    await assert.rejects(extractExport(archive, path.join(folder, "corrupt")), /CRC/);
  } finally { await rm(folder, { recursive: true, force: true }); }
});
