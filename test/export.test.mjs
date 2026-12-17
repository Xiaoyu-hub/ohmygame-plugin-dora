import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { crc32 } from "node:zlib";
import entries from "../entries.mjs";
import { extractExport } from "../native/archive.mjs";
import { MAX_RESPONSE_BYTES, postJson } from "../native/dora.mjs";
import { packWeb } from "../native/pack.mjs";
import { storageId } from "../native/project-files.mjs";

const byName = new Map(entries.map((entry) => [entry.name, entry]));

/** Applies JSON Schema defaults just like OhMyGame's engine does before calling `entry.run`. */
function callEntry(name, given, host) {
  const entry = byName.get(name);
  assert.ok(entry, `missing entry ${name}`);
  const input = { ...(given ?? {}) };
  for (const [key, prop] of Object.entries(entry.input?.properties ?? {})) {
    if (input[key] === undefined && "default" in prop) input[key] = structuredClone(prop.default);
  }
  return entry.run(input, host);
}

// Minimal stored ZIP fixture writer; extraction uses the shipped ZIP reader.
function zip(files) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, value, mode = 0o100644] of files) {
    const data = Buffer.from(value);
    const filename = Buffer.from(name);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(filename.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(0x0314, 4);
    record.writeUInt16LE(20, 6);
    header.copy(record, 8, 6, 28);
    record.writeUInt32LE((mode << 16) >>> 0, 38);
    record.writeUInt32LE(offset, 42);
    local.push(header, filename, data);
    central.push(record, filename);
    offset += header.length + filename.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

const manifest = { format: "dora-web-game", version: 1, engineVersion: "1.10.3", entry: "init.lua", files: [] };
const player = '<canvas></canvas><script>var Module={};</script><script src="dora-player-runtime.js"></script>';

test("status reports global/project state, on-disk web build, version mismatch, and memoizes CLI version probe", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "dora-v3-status-test-"));
  const project = path.join(root, "project");
  const data = path.join(root, "plugin-data");
  await mkdir(project, { recursive: true });
  await mkdir(data, { recursive: true });
  await writeFile(path.join(project, "init.lua"), "return true\n");
  try {
    const executable = "/opt/Dora-status-test/Dora";
    let serviceVersion = "1.10.3.2";
    let offline = false;
    let versionProbes = 0;

    const makeHost = (proj) => ({
      ...(proj ? { project: proj } : {}),
      data,
      signal: new AbortController().signal,
      progress() {},
      async which(program, opts) {
        assert.equal(program, "dora");
        return opts?.all ? [executable] : executable;
      },
      async run(program, args) {
        assert.equal(program, "dora");
        if (args[0] === "cli" && args[1] === "--version") {
          versionProbes += 1;
          return { exitCode: 0, output: "Dora SSR 1.10.3\n" };
        }
        if (args[0] === "cli" && args[1] === "export") {
          const archivePath = args[args.indexOf("-o") + 1];
          await writeFile(archivePath, zip([["index.html", player], ["dora-web-manifest.json", JSON.stringify(manifest)]]));
          return { exitCode: 0, output: JSON.stringify({ success: true, command: "export", result: { format: "http", output: archivePath } }) };
        }
        return { exitCode: 0, output: "" };
      },
      async fetch(url) {
        if (offline) throw new Error("ECONNREFUSED");
        const pathname = new URL(url).pathname;
        if (pathname === "/status") return new Response(JSON.stringify({ success: true, version: serviceVersion, writablePath: "/tmp/dora" }));
        if (pathname === "/doc/search") return new Response(JSON.stringify({ success: true, results: Array.from({ length: 30 }, (_, i) => ({ file: `doc${i}` })) }));
        return new Response(JSON.stringify({ success: true }));
      },
    });

    // Global status and docs work without host.project; docs does not spawn CLI.
    const globalHost = makeHost(undefined);
    const docs = await callEntry("docs", { pattern: "Node", limit: 15 }, globalHost);
    assert.equal(docs.data.results.length, 15);
    assert.equal(docs.data.truncated, true);
    assert.equal(versionProbes, 0, "pure HTTP docs must not spawn Dora cli --version");

    const globalStatus = await callEntry("status", {}, globalHost);
    assert.equal(globalStatus.data.ready, true);
    assert.equal(globalStatus.data.cliVersion, "1.10.3");
    assert.equal("webBuild" in globalStatus.data, false);
    assert.equal(globalStatus.data.problems.length, 0);
    assert.equal(versionProbes, 1);

    // Project status before export shows webBuild.present === false with zero spurious problems.
    const projectHost = makeHost(project);
    const before = await callEntry("status", {}, projectHost);
    assert.equal(before.data.ready, true);
    assert.deepEqual(before.data.webBuild, { present: false, folder: ".ohmygame/build/web", engineVersion: null });
    assert.equal(before.data.problems.length, 0);
    assert.equal(versionProbes, 1, "CLI version probe must be memoized per executable path");

    // Export writes on-disk manifest; status reads it from disk (even after service goes offline).
    const exported = await callEntry("export", {}, projectHost);
    assert.equal(exported.data.entry, "index.html");
    assert.equal(exported.data.engineVersion, "1.10.3");
    assert.equal(versionProbes, 1, "export reuses memoized CLI version");

    const after = await callEntry("status", {}, projectHost);
    assert.equal(after.data.ready, true);
    assert.deepEqual(after.data.webBuild, { present: true, folder: ".ohmygame/build/web", engineVersion: "1.10.3" });
    assert.equal(after.data.problems.length, 0);

    serviceVersion = "1.10.2.7";
    const mismatch = await callEntry("status", {}, projectHost);
    assert.equal(mismatch.data.ready, false);
    assert.ok(mismatch.data.problems.some((p) => p.code === "DORA_SERVICE_VERSION_DIFFERS"));
    await assert.rejects(callEntry("export", {}, projectHost), /DORA_SERVICE_UNTRUSTED/);

    offline = true;
    const down = await callEntry("status", {}, projectHost);
    assert.equal(down.data.ready, false);
    assert.equal(down.data.service.reachable, false);
    assert.deepEqual(down.data.webBuild, { present: true, folder: ".ohmygame/build/web", engineVersion: "1.10.3" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("official export uses host.data staging, v3 exclusions, storage identity, Godot guard, and last good output", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "dora-export-test-"));
  const folder = path.join(root, "project");
  const dataFolder = path.join(root, "plugin-data");
  await mkdir(folder, { recursive: true });
  await mkdir(dataFolder, { recursive: true });
  try {
    await writeFile(path.join(folder, "init.lua"), "return true");
    await writeFile(path.join(folder, "init.ts"), "source must not ship");
    await writeFile(path.join(folder, "ohmygame.json"), "private editor config");
    await mkdir(path.join(folder, ".ohmygame", "canvas"), { recursive: true });
    await writeFile(path.join(folder, ".ohmygame", "canvas", "private.txt"), "not published");
    await mkdir(path.join(folder, "API"), { recursive: true });
    await writeFile(path.join(folder, "API", "Dora.d.ts"), "not published");
    await mkdir(path.join(folder, "canvas"), { recursive: true });
    await writeFile(path.join(folder, "canvas", "art.lua"), "return {}");

    const cli = async (args) => {
      assert.deepEqual(args.slice(0, 3), ["export", "http", "-p"]);
      assert.ok(args[3].startsWith(path.join(dataFolder, "tmp")), "snapshot must live inside host.data/tmp");
      assert.ok(args[5].startsWith(path.join(dataFolder, "tmp")), "archive must live inside host.data/tmp");
      assert.equal(args[args.indexOf("--host") + 1], "127.0.0.1");
      assert.equal(args[args.indexOf("--port") + 1], "8866");
      assert.deepEqual((await readdir(args[3])).sort(), ["canvas", "init.lua"]);
      await writeFile(args[5], zip([["index.html", player], ["dora-web-manifest.json", JSON.stringify(manifest)]]));
      return { exitCode: 0, output: JSON.stringify({ success: true, command: "export", result: { format: "http", output: args[5] } }) };
    };
    const options = { folder, dataFolder, cli };
    const result = await packWeb(options);
    assert.equal(result.entry, "index.html");
    assert.deepEqual(await readdir(path.join(dataFolder, "tmp")), [], "temporary export workspace must be cleaned up");
    const before = await readFile(path.join(folder, result.folder, result.entry), "utf8");
    assert.ok(before.includes(storageId(await realpath(folder))));

    // Godot runtime guard surfaces v3 CLI flag name.
    const godotCli = async (args) => {
      await writeFile(args[5], zip([["index.html", player], ["dora-web-manifest.json", JSON.stringify(manifest)], ["godot/runtime.wasm", "wasm"]]));
      return { exitCode: 0, output: JSON.stringify({ success: true, command: "export", result: { format: "http", output: args[5] } }) };
    };
    await assert.rejects(packWeb({ ...options, cli: godotCli }), /DORA_GODOT_ISOLATION_REQUIRED.*--include-godot-runtime/);

    // Failed or cancelled export preserves last good output.
    await assert.rejects(
      packWeb({ ...options, cli: async () => ({ exitCode: 1, output: '{"success":false,"message":"compiler diagnostic"}' }) }),
      /compiler diagnostic/,
    );
    assert.equal(await readFile(path.join(folder, result.folder, result.entry), "utf8"), before);
    await assert.rejects(packWeb({ ...options, signal: AbortSignal.abort() }), /Stopped/);
    assert.equal(await readFile(path.join(folder, result.folder, result.entry), "utf8"), before);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("open is global, pure HTTP calls never spawn CLI, and run/log/stop enforce project boundaries consistently", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "dora-v3-ops-test-"));
  const project = path.join(root, "project");
  const data = path.join(root, "plugin-data");
  await mkdir(project, { recursive: true });
  await mkdir(data, { recursive: true });
  await writeFile(path.join(project, "init.lua"), "return true\n");
  try {
    let runningState = { running: false };
    let cliSpawns = 0;
    const fetchPaths = [];
    const makeHost = (proj) => ({
      ...(proj ? { project: proj } : {}),
      data,
      signal: new AbortController().signal,
      progress() {},
      async which(_program, opts) {
        return opts?.all ? ["/opt/Dora-ops-test/Dora"] : "/opt/Dora-ops-test/Dora";
      },
      async run(_program, args, options) {
        if (options?.background) return { started: true, pid: 4242 };
        cliSpawns += 1;
        if (args[1] === "--version") return { exitCode: 0, output: "1.10.3" };
        if (args[1] === "build") return { exitCode: 1, output: "No supported source files found" };
        if (args[1] === "ts" && args[2] === "install") {
          await writeFile(path.join(project, "tsconfig.json"), "{}");
          await mkdir(path.join(project, "API"), { recursive: true });
          await writeFile(path.join(project, "API", "Dora.d.ts"), "export {};");
          return { exitCode: 0, output: "ok" };
        }
        return { exitCode: 0, output: "" };
      },
      async fetch(url) {
        const pathname = new URL(url).pathname;
        fetchPaths.push(pathname);
        if (pathname === "/status") return new Response(JSON.stringify({ success: true, version: "1.10.3.2", running: runningState }));
        if (pathname === "/run") {
          runningState = { running: true, projectRoot: project, runId: 7 };
          return new Response(JSON.stringify({ success: true }));
        }
        if (pathname === "/log") return new Response(JSON.stringify({ success: true, log: "hello dora\n" }));
        if (pathname === "/stop") {
          runningState = { running: false };
          return new Response(JSON.stringify({ success: true }));
        }
        return new Response(JSON.stringify({ success: true }));
      },
    });

    // Global open works without host.project.
    const opened = await callEntry("open", {}, makeHost(undefined));
    assert.equal(opened.data.started, true);
    assert.equal(opened.data.pid, 4242);

    const host = makeHost(project);
    // Idle log must be refused; idle stop is a clean no-op; neither spawns CLI.
    await assert.rejects(callEntry("log", { count: 50 }, host), /DORA_LOG_REFUSED/);
    const idleStop = await callEntry("stop", {}, host);
    assert.equal(idleStop.data.stopped, false);

    // Foreign running project refuses run, stop, and log consistently (throws).
    runningState = { running: true, projectRoot: path.join(root, "other-game"), runId: 99 };
    await assert.rejects(callEntry("run", {}, host), /DORA_RUN_REFUSED/);
    await assert.rejects(callEntry("stop", {}, host), /DORA_STOP_REFUSED/);
    await assert.rejects(callEntry("log", {}, host), /DORA_LOG_REFUSED/);

    // Own project run -> log -> stop succeeds with zero CLI spawns and no extra /status+/log roundtrips on run.
    runningState = { running: false };
    fetchPaths.length = 0;
    const ran = await callEntry("run", {}, host);
    assert.equal(ran.data.running, true);
    assert.deepEqual(fetchPaths, ["/status", "/run"]);
    const logs = await callEntry("log", { count: 50 }, host);
    assert.equal(logs.data.log, "hello dora\n");
    const stopped = await callEntry("stop", {}, host);
    assert.equal(stopped.data.stopped, true);
    assert.equal(cliSpawns, 0, "pure HTTP entries (run/log/stop) must never spawn Dora CLI");

    // CLI-invoking entries build and ts_install probe CLI version once (memoized).
    const built = await callEntry("build", {}, host);
    assert.equal(built.data.built, false);
    const installed = await callEntry("ts_install", {}, host);
    assert.equal(installed.data.installed, true);
    assert.equal(installed.data.apiFiles, 1);
    const skipped = await callEntry("ts_install", {}, host);
    assert.equal(skipped.data.installed, false);
    // 1 probe (--version) + 1 build + 1 ts install = 3 total spawns.
    assert.equal(cliSpawns, 3);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("postJson enforces MAX_RESPONSE_BYTES limit", async () => {
  const host = {
    signal: new AbortController().signal,
    async fetch() {
      return new Response(new Uint8Array(MAX_RESPONSE_BYTES + 1));
    },
  };
  await assert.rejects(postJson("/status", {}, { host }), /DORA_RESPONSE_TOO_LARGE/);
});

test("ZIP extraction rejects traversal, links, duplicate paths and corrupt data", async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), "dora-zip-test-"));
  try {
    for (const [index, files] of [
      [["../outside", "bad"]],
      [["link", "target", 0o120777]],
      [["A", "one"], ["a", "two"]],
    ].entries()) {
      const archive = path.join(folder, `${index}.zip`);
      const out = path.join(folder, String(index));
      await mkdir(out);
      await writeFile(archive, zip(files));
      await assert.rejects(extractExport(archive, out));
    }
    const corrupt = zip([["data", "payload"]]);
    corrupt[34] ^= 1;
    const archive = path.join(folder, "corrupt.zip");
    await writeFile(archive, corrupt);
    await assert.rejects(extractExport(archive, path.join(folder, "corrupt")), /CRC/);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
