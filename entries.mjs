// OhMyGame v3 entries for Dora SSR.
// Binary discovery and CLI invocations go through `host.which` / `host.run`
// (program "dora" in omg-plugin.json); local service calls use `host.fetch`;
// temporary export staging lives under `host.data/tmp`.

import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { DEFAULT_PORT, doraUrl, normalizeProjectPath, parseCliVersion, posixPath, postJson, readServiceStatus, runDoraCli, sameProject, serviceVersionDiffers, tail, tailBytes } from "./native/dora.mjs";
import { packWeb } from "./native/pack.mjs";
import { WEB_BUILD_FOLDER, WEB_ENTRY, assertNoLinks, assertNoProjectLinks, exportStats, safeRelativePath } from "./native/project-files.mjs";

const LOG_TAIL_BYTES = 200 * 1024;
const NOT_FOUND =
  "Dora SSR was not found. Install a current official Dora package (1.10.3+ recommended from https://dora-ssr.net), or configure its path with `omg plugin program dora dora <path>` (or in Settings › Plugins).";
const portProperty = { type: "integer", minimum: 1, maximum: 65535, default: DEFAULT_PORT, description: "Local Dora HTTP service port (default 8866)" };

const cliVersionCache = new Map();
const queues = new Map();

function exclusive(project, fn) {
  const key = normalizeProjectPath(project);
  const turn = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(fn);
  queues.set(key, turn);
  const clear = () => { if (queues.get(key) === turn) queues.delete(key); };
  turn.then(clear, clear);
  return turn;
}

function docPath(value) {
  const normalized = value.replaceAll("\\", "/");
  if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized) || normalized.split("/").includes("..")) {
    throw new Error("DORA_CLI_FAILED: file must be a documentation path such as @dora-doc/dora-api/Node.d.tl.");
  }
  return normalized;
}

const apiStats = (project) => exportStats(path.join(project, "API"), { filter: (name) => name.endsWith(".d.ts"), ignoreErrors: true });
const formatBytes = (bytes) => (bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1048576).toFixed(1)} MiB`);

/** Finds usable Dora executable(s) via `host.which`, ignoring any binary inside the active project (never stats external paths). */
async function findExecutables(host) {
  const raw = await host.which("dora", { all: true });
  const list = Array.isArray(raw) ? raw.filter(Boolean) : raw ? [raw] : [];
  if (!host.project) return { executable: list[0] ?? null, executables: list, rejected: [] };
  const realProject = await realpath(host.project).catch(() => path.resolve(host.project));
  const roots = [normalizeProjectPath(host.project), normalizeProjectPath(realProject)];
  const usable = [];
  const rejected = [];
  for (const candidate of list) {
    const target = normalizeProjectPath(candidate);
    if (roots.some((root) => target === root || target.startsWith(`${root}/`))) rejected.push(candidate);
    else usable.push(candidate);
  }
  return { executable: usable[0] ?? null, executables: usable, rejected };
}

async function locateDora(host) {
  const found = await findExecutables(host);
  if (!found.executable) {
    const prefix = found.rejected.length ? `${found.rejected[0]} is inside this project and is ignored. ` : "";
    throw new Error(`DORA_NOT_FOUND: ${prefix}${NOT_FOUND}`);
  }
  return found;
}

/** Memoized per-process probe of `Dora cli --version` (safe: `cli` never opens a GUI window). */
async function probeCliVersion(host, executable) {
  if (!executable) return null;
  if (cliVersionCache.has(executable)) return cliVersionCache.get(executable);
  let version = null;
  try {
    const result = await host.run("dora", ["cli", "--version"], { at: executable, timeoutMs: 15_000, progress: false });
    if (result?.exitCode === 0) version = parseCliVersion(result.output);
  } catch {
    return null;
  }
  cliVersionCache.set(executable, version);
  return version;
}

/**
 * Verifies Dora's local HTTP service is reachable. Only locates the binary and
 * checks CLI/service version consistency when `needCli` is true (never spawns
 * `Dora` on pure HTTP calls like `run`, `stop`, `log`, or `docs`).
 */
async function connectService(host, port = DEFAULT_PORT, { needCli = false } = {}) {
  const executable = needCli ? (await locateDora(host)).executable : null;
  const current = await readServiceStatus(host, port);
  if (!current.ok) throw new Error(`${current.code}: ${current.message}`);
  if (executable) {
    const cliVersion = await probeCliVersion(host, executable);
    if (serviceVersionDiffers(cliVersion, current.status.version)) {
      throw new Error(
        `DORA_SERVICE_UNTRUSTED: The service at ${doraUrl(port)} reports ${current.status.version}, but ${executable} reports ${cliVersion}. Another Dora or program may own port ${port}; refusing to use it.`,
      );
    }
  }
  return { executable, status: current.status };
}

/** Inspects on-disk `.ohmygame/build/web/dora-web-manifest.json` when inside a project. */
async function readWebBuild(project) {
  try {
    await assertNoLinks(project, `${WEB_BUILD_FOLDER}/dora-web-manifest.json`);
    const manifest = JSON.parse(await readFile(path.join(project, WEB_BUILD_FOLDER, "dora-web-manifest.json"), "utf8"));
    if (manifest?.format === "dora-web-game" && typeof manifest.engineVersion === "string") {
      return { present: true, folder: WEB_BUILD_FOLDER, engineVersion: manifest.engineVersion };
    }
  } catch { /* Missing or invalid manifest simply means no usable web build on disk. */ }
  return { present: false, folder: WEB_BUILD_FOLDER, engineVersion: null };
}

function runningSummary(running, folder) {
  if (!running || typeof running !== "object") return null;
  const mine = Boolean(folder && sameProject(running, folder));
  return {
    running: running.running === true,
    ...(mine && typeof running.entryName === "string" ? { entryName: running.entryName } : {}),
    ...(mine && typeof running.fileName === "string" ? { fileName: running.fileName } : {}),
    ...(mine && typeof running.projectRoot === "string" ? { projectRoot: running.projectRoot } : {}),
    ...(mine && Number.isInteger(running.runId) ? { runId: running.runId } : {}),
  };
}

export default [
  {
    name: "status",
    summary: "Report the Dora SSR executable, CLI version, local service status, and on-disk Web build",
    description:
      "Reports which Dora SSR binary OhMyGame finds, its CLI version (when supported), whether Dora's local HTTP service answers on 127.0.0.1:<port>, what is running, and—inside a project—whether an exported Web build is present in .ohmygame/build/web. Reads only.",
    risk: "read",
    input: { type: "object", properties: { port: portProperty } },
    async run(input, host) {
      const port = input.port ?? DEFAULT_PORT;
      const url = doraUrl(port);
      const [found, current, webBuild] = await Promise.all([
        findExecutables(host),
        readServiceStatus(host, port),
        host.project ? readWebBuild(host.project) : null,
      ]);
      const cliVersion = found.executable ? await probeCliVersion(host, found.executable) : null;
      const problems = [];
      if (!found.executable) {
        const prefix = found.rejected.length ? `${found.rejected[0]} is inside this project and is ignored. ` : "";
        problems.push({ code: "DORA_NOT_FOUND", message: `${prefix}${NOT_FOUND}` });
      }
      if (!current.ok) problems.push({ code: current.code, message: current.message });
      const serviceStatus = current.ok ? current.status : null;
      const versionMismatch = Boolean(serviceStatus && serviceVersionDiffers(cliVersion, serviceStatus.version));
      if (versionMismatch) {
        problems.push({
          code: "DORA_SERVICE_VERSION_DIFFERS",
          message: `The service at ${url} reports ${serviceStatus.version}, but ${found.executable} reports ${cliVersion}. Another Dora or program may own port ${port}.`,
        });
      }
      const foreignRunning = Boolean(host.project && serviceStatus?.running?.running && !sameProject(serviceStatus.running, host.project));
      if (foreignRunning) {
        problems.push({ code: "DORA_OTHER_PROJECT_RUNNING", message: "Another project is running in Dora. Stop it before running this project or reading its log." });
      }
      const running = runningSummary(serviceStatus?.running, host.project);
      const ready = Boolean(found.executable && current.ok && !versionMismatch);
      const lines = [
        found.executable
          ? `Dora executable: ${found.executable}${cliVersion ? ` (CLI ${cliVersion})` : ""}`
          : "Dora executable: not found (configure via `omg plugin program dora dora <path>`)",
        current.ok ? `Local service: reachable at ${url} (version ${serviceStatus.version})` : `Local service: unavailable at ${url} (${current.message})`,
        !running?.running
          ? "Running game: none."
          : !host.project
            ? "Running game: active in Dora."
            : foreignRunning
              ? "Running game: another project is currently running in Dora."
              : `Running game: this project (${running.entryName ?? running.fileName ?? "active"}${running.runId !== undefined ? `, runId ${running.runId}` : ""}).`,
      ];
      if (webBuild) lines.push(webBuild.present ? `Web build: ${webBuild.folder}/ (Dora ${webBuild.engineVersion}).` : "Web build: not exported yet.");
      if (problems.length) lines.push("Notes:", ...problems.map((p) => `- [${p.code}] ${p.message}`));
      return {
        text: lines.join("\n"),
        data: {
          ready,
          executable: found.executable,
          executables: found.executables,
          cliVersion,
          service: { reachable: current.ok, url, version: serviceStatus?.version ?? null, running },
          ...(webBuild ? { webBuild } : {}),
          problems,
        },
      };
    },
  },
  {
    name: "open",
    summary: "Launch the native Dora SSR engine in the background",
    description: "Starts the configured Dora SSR executable detached in the background so its native window and local HTTP service (127.0.0.1:8866) are available.",
    risk: "write",
    examples: [{ input: {}, about: "Open the native Dora SSR engine" }],
    async run(_input, host) {
      const { executable } = await locateDora(host);
      const started = await host.run("dora", [], { at: executable, background: true });
      return {
        text: `Launched Dora SSR (${executable}${started?.pid ? `, pid ${started.pid}` : ""}).`,
        data: { executable, started: started?.started === true, pid: started?.pid ?? null },
      };
    },
  },
  {
    name: "build",
    summary: "Compile TypeScript, Yue, Teal, or XML sources with Dora's CLI",
    description: "Compiles the project's TypeScript, YueScript, Teal, or XML sources to Lua via `Dora cli build`. Requires the local Dora service; a Lua-only project needs no build.",
    risk: "write",
    scope: "project",
    input: {
      type: "object",
      properties: {
        lang: { type: "string", enum: ["all", "ts", "yue", "tl", "xml"], description: "Source language to compile (defaults to all supported languages)" },
        file: { type: "string", minLength: 1, description: "Optional project-relative source file to compile" },
        port: portProperty,
      },
    },
    examples: [{ input: { lang: "ts" }, about: "Compile TypeScript sources in the project" }],
    async run(input, host) {
      await assertNoProjectLinks(host.project);
      const { executable } = await connectService(host, input.port, { needCli: true });
      const args = ["build", "-p", host.project];
      if (input.lang) args.push("--lang", input.lang);
      if (input.file) {
        const relative = input.file.replaceAll("\\", "/");
        safeRelativePath(relative);
        await assertNoLinks(host.project, relative);
        args.push("-f", path.join(host.project, ...relative.split("/")));
      }
      const result = await exclusive(host.project, () => runDoraCli(host, args, { at: executable, timeoutMs: 600_000, port: input.port }));
      if (result.exitCode === 0) {
        const out = tail(result.output.trim(), 2_000);
        return { text: out ? `Dora build succeeded.\n${out}` : "Dora build succeeded.", data: { built: true, exitCode: 0, output: result.output, errors: [] } };
      }
      if (!input.file && (!input.lang || input.lang === "all") && /No supported source files found/i.test(result.output)) {
        return { text: "Nothing to compile; Dora runs init.lua directly.", data: { built: false, exitCode: result.exitCode, output: result.output, errors: result.errors } };
      }
      const detail = tail([result.errors.join("\n"), tail(result.output, 2_000)].filter(Boolean).join("\n"), 2_000);
      if (/Request failed|connection closed|ECONNREFUSED/i.test(result.output)) {
        throw new Error(`DORA_SERVICE_UNAVAILABLE: Dora's local service is needed for this build. Open Dora, then try again.\n${detail}`);
      }
      throw new Error(`DORA_BUILD_FAILED: Dora's build failed (exit ${result.exitCode}). Fix the reported errors and build again. Run \`omg dora ts-install\` first for a new TypeScript project.\n${detail}`);
    },
  },
  {
    name: "ts_install",
    command: ["ts-install"],
    summary: "Write tsconfig.json and Dora TypeScript API declarations into the project",
    description: "Prepares a TypeScript Dora project via `Dora cli ts install`: writes tsconfig.json and API/*.d.ts declarations. Requires the local Dora service. Skips when both tsconfig.json and API/ already exist unless --force is set.",
    risk: "write",
    scope: "project",
    input: {
      type: "object",
      properties: {
        force: { type: "boolean", default: false, description: "Reinstall even when tsconfig.json and API/ already exist" },
        port: portProperty,
      },
    },
    examples: [{ input: { force: false }, about: "Set up TypeScript declarations for a Dora project" }],
    async run(input, host) {
      const tsconfig = path.join(host.project, "tsconfig.json");
      const api = path.join(host.project, "API");
      const hasTsconfig = await lstat(tsconfig).then((s) => s.isFile()).catch(() => false);
      const hasApi = await lstat(api).then((s) => s.isDirectory()).catch(() => false);
      if (hasTsconfig && hasApi && !input.force) {
        const stats = await apiStats(host.project);
        return {
          text: `Dora TypeScript types are already installed (${stats.files} declaration files). Pass --force to reinstall.`,
          data: { installed: false, tsconfig, apiFiles: stats.files, bytes: stats.bytes },
        };
      }
      await assertNoProjectLinks(host.project, { api: true });
      const { executable } = await connectService(host, input.port, { needCli: true });
      const result = await exclusive(host.project, () => runDoraCli(host, ["ts", "install", "-p", host.project], { at: executable, timeoutMs: 300_000, port: input.port }));
      if (result.exitCode !== 0) {
        throw new Error(`DORA_TS_INSTALL_FAILED: Dora's TypeScript install failed (exit ${result.exitCode}). Open Dora, then try again; pass --force to rewrite tsconfig.json.\n${tail(result.errors.join("\n") || result.output, 2_000)}`);
      }
      const stats = await apiStats(host.project);
      return {
        text: `Installed Dora TypeScript declarations (${stats.files} files, ${formatBytes(stats.bytes)}) and tsconfig.json.`,
        data: { installed: true, tsconfig, apiFiles: stats.files, bytes: stats.bytes, output: result.output, errors: result.errors },
      };
    },
  },
  {
    name: "run",
    summary: "Run this project inside the already-open Dora SSR engine",
    description: "Runs this project in the open native Dora engine through its local HTTP service. Refuses to replace another project's running game; use `omg dora open` if Dora is not open yet and `omg dora log` afterwards to inspect startup output.",
    risk: "write",
    scope: "project",
    input: { type: "object", properties: { port: portProperty } },
    examples: [{ input: {}, about: "Run this project in the open Dora SSR engine" }],
    async run(input, host) {
      const { status } = await connectService(host, input.port);
      if (status.running?.running && !sameProject(status.running, host.project)) {
        throw new Error("DORA_RUN_REFUSED: Another project is running in Dora; stop it there first. This plugin will not replace another project's game.");
      }
      const root = posixPath(host.project);
      const result = await postJson("/run", { file: `${root}/__dora_project_root_search__.lua`, asProj: true, projectRoot: root }, { host, port: input.port, timeoutMs: 30_000 });
      if (result?.success !== true) throw new Error(`DORA_RUN_FAILED: Dora refused the run request: ${result?.message ?? result?.err ?? "unknown error"}`);
      return { text: "Dora accepted the run request; run `omg dora log` to check for load or runtime errors.", data: { running: true, projectRoot: host.project } };
    },
  },
  {
    name: "stop",
    summary: "Stop this project's game running in Dora SSR",
    description: "Stops the game currently running in Dora SSR through its local service. Refuses to stop a game belonging to another project.",
    risk: "write",
    scope: "project",
    input: { type: "object", properties: { port: portProperty } },
    examples: [{ input: {}, about: "Stop the running Dora game for this project" }],
    async run(input, host) {
      const { status } = await connectService(host, input.port);
      if (!status.running?.running) return { text: "No game is currently running in Dora.", data: { stopped: false } };
      if (!sameProject(status.running, host.project)) throw new Error("DORA_STOP_REFUSED: Another project's game is running in Dora; stop it there instead.");
      const result = await postJson("/stop", {}, { host, port: input.port, timeoutMs: 15_000 });
      if (result?.success !== true) throw new Error(`DORA_CLI_FAILED: Dora could not stop the game: ${result?.message ?? "unknown error"}`);
      return { text: "Stopped the running Dora game.", data: { stopped: true } };
    },
  },
  {
    name: "log",
    summary: "Tail Dora's engine log while this project's game is running",
    description: "Reads the last lines of Dora's engine-wide log through the local service while this project's game is running. Refuses an idle or foreign run so logs from other projects are never exposed.",
    risk: "read",
    scope: "project",
    input: {
      type: "object",
      properties: {
        count: { type: "integer", minimum: 1, maximum: 500, default: 200, description: "Number of recent log lines to read (1-500)" },
        port: portProperty,
      },
    },
    async run(input, host) {
      const { status } = await connectService(host, input.port);
      if (!status.running?.running || !sameProject(status.running, host.project)) {
        throw new Error("DORA_LOG_REFUSED: Dora's log is engine-wide and is only returned while this project's game is running. Start it with `omg dora run` first.");
      }
      const response = await postJson("/log", { count: input.count }, { host, port: input.port, timeoutMs: 10_000 });
      if (response?.success !== true) throw new Error(`DORA_CLI_FAILED: Dora could not read its log: ${response?.message ?? "unknown error"}`);
      const log = tailBytes(String(response.log ?? ""), LOG_TAIL_BYTES);
      return { text: log || "(Dora log is empty)", data: { log } };
    },
  },
  {
    name: "docs",
    summary: "Search or read Dora SSR API and tutorial documentation from the local service",
    description: "Searches or reads Dora SSR's built-in API and tutorial docs via the local Dora service. Pass either `pattern` (search) or `file` (read a path returned by search, e.g. `@dora-doc/dora-api/Node.d.tl`).",
    risk: "read",
    input: {
      type: "object",
      properties: {
        docLanguage: { type: "string", enum: ["en", "zh-Hans"], default: "en", description: "Documentation language" },
        pattern: { type: "string", minLength: 1, maxLength: 512, description: "Search text, for example Sprite" },
        source: { type: "string", enum: ["dora-api", "dora-tutorial", "love-api", "tic80-api"], default: "dora-api", description: "Documentation collection to search" },
        lang: { type: "string", enum: ["ts", "tsx", "lua", "yue", "tl", "wa"], default: "ts", description: "Target programming language for API search" },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Maximum number of search results (1-50)" },
        file: { type: "string", minLength: 1, maxLength: 512, description: "Documentation path from a search result, for example @dora-doc/dora-api/Node.d.tl" },
        startLine: { type: "integer", minimum: 1, description: "First line to read" },
        endLine: { type: "integer", minimum: -1, description: "Last line to read (-1 means end of file)" },
        port: portProperty,
      },
    },
    async run(input, host) {
      const pattern = typeof input.pattern === "string" ? input.pattern.trim() : "";
      const file = typeof input.file === "string" ? input.file.trim() : "";
      if ((input.pattern !== undefined && !pattern) || (input.file !== undefined && !file)) throw new Error("DORA_CLI_FAILED: pattern and file must be non-empty strings.");
      if (pattern && file) throw new Error("DORA_CLI_FAILED: Pass either pattern or file, not both.");
      if (!pattern && !file) throw new Error("DORA_CLI_FAILED: Pass pattern (search) or file (read) as top-level arguments.");
      if (input.endLine === 0) throw new Error("DORA_CLI_FAILED: endLine must be -1 or at least 1.");
      const docFile = file ? docPath(file) : "";
      await connectService(host, input.port);
      if (pattern) {
        const response = await postJson(
          "/doc/search",
          { docLanguage: input.docLanguage, docType: input.source, programmingLanguage: input.lang, pattern, ...(input.limit !== undefined ? { limit: input.limit } : {}) },
          { host, port: input.port, timeoutMs: 60_000 },
        );
        if (response?.success !== true) throw new Error(`DORA_CLI_FAILED: Dora's documentation search failed: ${response?.message ?? "unknown error"}`);
        const raw = Array.isArray(response.results) ? response.results : Array.isArray(response.matches) ? response.matches : [];
        const results = raw.slice(0, input.limit ?? 50).map((item) => ({
          file: String(item.file ?? item.path ?? "unknown"),
          ...(Number.isInteger(item.line) ? { line: item.line } : {}),
          ...(typeof item.content === "string" ? { content: tail(item.content, 20_000) } : {}),
        }));
        const truncated = response.truncated === true || raw.length > results.length;
        const summary = results.length
          ? results.map((i) => `${i.file}${i.line !== undefined ? `:${i.line}` : ""}${i.content ? ` — ${i.content.split(/\r?\n/)[0].slice(0, 140)}` : ""}`).join("\n")
          : `No documentation matches for "${pattern}".`;
        return { text: truncated ? `${summary}\n(results truncated)` : summary, data: { results, truncated } };
      }
      const response = await postJson(
        "/doc/read",
        { docLanguage: input.docLanguage, file: docFile, ...(input.startLine !== undefined ? { startLine: input.startLine } : {}), ...(input.endLine !== undefined ? { endLine: input.endLine } : {}) },
        { host, port: input.port, timeoutMs: 60_000 },
      );
      if (response?.success !== true) throw new Error(`DORA_CLI_FAILED: Dora's documentation read failed: ${response?.message ?? "unknown error"}`);
      const content = String(response.content ?? response.text ?? "");
      const text = content.slice(0, 200_000);
      return { text: text || `(empty document: ${docFile})`, data: { text, truncated: response.truncated === true || content.length > 200_000 } };
    },
  },
  {
    name: "export",
    summary: "Export the Dora Web build into .ohmygame/build/web for preview and Share",
    description: `Exports the project through Dora's official HTTP export into ${WEB_BUILD_FOLDER}/ (${WEB_ENTRY}). Requires Dora's local service, even for Lua. Compile TypeScript/Yue/Teal/XML sources with \`omg dora build\` first. Wired to OhMyGame's built-in preview, \`omg play\`, and \`omg share publish\`.`,
    risk: "write",
    scope: "project",
    input: {
      type: "object",
      properties: {
        includeGodotRuntime: {
          type: "boolean",
          default: false,
          description: "Allow Dora's automatically detected Godot dependencies in the Web export (requires COOP/COEP headers on the host; OhMyGame preview does not send them)",
        },
        port: portProperty,
      },
    },
    examples: [{ input: { includeGodotRuntime: false }, about: "Export the official Dora Web build" }],
    async run(input, host) {
      const result = await exclusive(host.project, async () => {
        const { executable } = await connectService(host, input.port, { needCli: true });
        return packWeb({
          folder: host.project,
          dataFolder: host.data,
          includeGodotRuntime: input.includeGodotRuntime,
          port: input.port,
          progress: host.progress,
          signal: host.signal,
          cli: (args, opts) => runDoraCli(host, args, { at: executable, ...opts }),
        });
      });
      return {
        text: `Exported Dora ${result.engineVersion} Web build into ${result.folder}/ (${result.files} files, ${formatBytes(result.bytes)}, entry ${result.entry}).`,
        data: result,
      };
    },
  },
];
