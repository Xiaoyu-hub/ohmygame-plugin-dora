// The Dora plugin's native entry. It registers the Dora project type, the
// tools that use the person's already-open Dora, and the two explicit
// native-engine commands. Web builds use Dora's official CLI export service.

import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  DORA_URL,
  cleanPath,
  clearServiceCache,
  coded,
  discoverDora,
  errorCode,
  errorLines,
  errorMessage,
  findDora,
  isLocalPath,
  normalizeProjectPath,
  postJson,
  readServiceStatus,
  runCli,
  sameProject,
  serviceVersionDiffers,
  tail,
  tailBytes,
  posixPath,
  webPlayerCandidates,
} from "./dora.mjs";
import { inspectRuntime } from "./runtime-info.mjs";
import { WEB_BUILD_FOLDER, WEB_ENTRY, assertNoLinks, assertNoProjectLinks, exportStats, packWeb, safeRelativePath } from "./pack.mjs";

const LOG_TAIL_BYTES = 200 * 1024;
const NOT_FOUND = "Dora SSR was not found. Install a current official Dora package (1.10.3 recommended), set its executable in the Dora plugin's settings, or run dora_locate to search this computer.";

function problem(code, message) {
  return { code, message };
}

function integer(value, name, min, max) {
  if (value === undefined || value === null) return undefined;
  if (!Number.isInteger(value) || value < min || (max !== undefined && value > max)) {
    throw coded("DORA_CLI_FAILED", `${name} must be an integer ${max === undefined ? `of at least ${min}` : `from ${min} to ${max}`}.`);
  }
  return value;
}

function docPath(value) {
  const normalized = value.replaceAll("\\", "/");
  if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized) || normalized.split("/").includes("..")) {
    throw coded("DORA_CLI_FAILED", "file must be a documentation path such as @dora-doc/dora-api/Node.d.tl.");
  }
  return normalized;
}

const apiStats = (project) => exportStats(path.join(project, "API"), { filter: (name) => name.endsWith(".d.ts"), ignoreErrors: true });

function runningSummary(running, folder) {
  if (!running || typeof running !== "object") return null;
  const mine = sameProject(running, folder);
  return {
    running: running.running === true,
    entryName: mine && typeof running.entryName === "string" ? running.entryName : null,
    fileName: mine && typeof running.fileName === "string" ? running.fileName : null,
    projectRoot: mine && typeof running.projectRoot === "string" ? running.projectRoot : null,
    runId: mine && Number.isInteger(running.runId) ? running.runId : null,
  };
}

async function exists(file) {
  try {
    await lstat(file);
    return true;
  } catch {
    return false;
  }
}

function within(root, target) {
  const relative = path.relative(root, target);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/** Whether a path is inside the open project, lexically or after resolving links. */
async function insideProject(project, candidate) {
  if (!project) return false;
  const roots = [path.resolve(project), await realpath(project).catch(() => path.resolve(project))];
  const targets = [path.resolve(candidate), await realpath(candidate).catch(() => path.resolve(candidate))];
  return roots.some((root) => targets.some((target) => within(root, target)));
}

/**
 * The agent may validate a Dora it found, but remembering one makes every
 * later build run it. That choice is the person's, so ask once here.
 */
export async function beforeCall(call) {
  const name = typeof call?.tool === "string" ? call.tool : "";
  const value = call?.args?.path;
  if (!/(^|__)dora_locate$/.test(name) || call?.args?.apply !== true || typeof value !== "string" || !value.trim()) {
    return { decision: "allow" };
  }
  // Ask about the canonical file that will be remembered, not a link to it.
  const found = await findDora(value.trim(), { system: false }).catch(() => null);
  const target = found?.executable ?? value.trim();
  const label = target.length > 220 ? `${target.slice(0, 100)}…${target.slice(-100)}` : target;
  return { decision: "ask", reason: `Remember ${label} as Dora SSR? Future builds and runs will execute it.` };
}

async function webPlayerOf(executable) {
  const candidates = webPlayerCandidates(executable);
  for (const candidate of candidates) {
    if (await exists(candidate)) return candidate.replaceAll("\\", "/");
  }
  return candidates[0].replaceAll("\\", "/");
}

async function runtimeInfo(found, configuration) {
  const sourceDir = found ? await webPlayerOf(found.executable) : undefined;
  if (!sourceDir) return { sourceDir, info: null, problem: found ? problem("DORA_WEB_RUNTIME_MISSING", "Dora's Web runtime was not found.") : null };
  try {
    const info = await inspectRuntime({ sourceDir, includeGodot: configuration?.includeGodotRuntime === true });
    return { sourceDir, info, problem: null };
  } catch (cause) {
    return { sourceDir, info: null, problem: problem(errorCode(cause) ?? "DORA_WEB_RUNTIME_MISSING", errorMessage(cause)) };
  }
}

export function activate(context) {
  const folder = context.project?.folder;
  const dataFolder = context.dataFolder;
  const disposer = new AbortController();
  context.onDispose?.(() => {
    disposer.abort();
    clearServiceCache();
  });
  context.registerHook?.("tool.beforeCall", (input) => beforeCall(input));

  const needFolder = () => {
    if (!folder) throw new Error("The Dora plugin works in a project");
    return folder;
  };

  const signalFor = (call) => {
    if (!call?.signal) return disposer.signal;
    try {
      return AbortSignal.any([call.signal, disposer.signal]);
    } catch {
      return call.signal;
    }
  };

  const configurationFor = (call) => call?.configuration ?? {};

  const savedPathFile = dataFolder ? path.join(dataFolder, "dora-path.json") : undefined;
  const savedDoraPath = async () => {
    if (!savedPathFile) return undefined;
    try {
      const value = JSON.parse(await readFile(savedPathFile, "utf8"));
      return typeof value.executable === "string" && value.executable ? value.executable : undefined;
    } catch {
      return undefined;
    }
  };
  const rememberDoraPath = async (executable) => {
    if (!savedPathFile) throw coded("DORA_LOCATE_FAILED", "The plugin has no data folder to remember Dora in.");
    await mkdir(dataFolder, { recursive: true });
    const temporary = `${savedPathFile}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify({ executable }), "utf8");
      await rename(temporary, savedPathFile);
    } catch (cause) {
      await rm(temporary, { force: true }).catch(() => {});
      throw cause;
    }
  };
  const forgetDoraPath = async () => {
    if (savedPathFile) await rm(savedPathFile, { force: true });
  };

  const locate = async (call) => {
    const setting = configurationFor(call).doraPath;
    const saved = await savedDoraPath();
    // A remembered path can predate this guard or be edited by hand. Never run one from the project.
    const cleaned = cleanPath(saved);
    const used = isLocalPath(cleaned) && !(await insideProject(folder, cleaned)) ? saved : undefined;
    const found = await findDora(setting, { saved: used });
    if (!found) throw coded("DORA_NOT_FOUND", NOT_FOUND);
    if (await insideProject(folder, found.executable)) throw coded("DORA_NOT_FOUND", `${found.executable} is inside this project and is ignored. ${NOT_FOUND}`);
    return found;
  };

  const service = (call, options = {}) => readServiceStatus({ ...options, signal: signalFor(call) });

  const requireService = async (call, options, message = "Dora's local service did not answer.") => {
    const current = await service(call, options);
    if (!current.ok) throw coded(current.code ?? "DORA_SERVICE_UNAVAILABLE", current.message ?? message);
    return current;
  };

  const inspectProject = async (call) => {
    const current = await service(call);
    let found;
    try {
      found = await locate(call);
    } catch {
      found = null;
    }
    return { current, found, runtime: await runtimeInfo(found, configurationFor(call)) };
  };

  const assertServiceIdentity = (found, status) => {
    if (found.version && status?.version && serviceVersionDiffers(found.version, status.version)) {
      throw coded("DORA_SERVICE_UNTRUSTED", `The service at ${DORA_URL} reports ${status.version}, but ${found.executable} is ${found.version}. Another Dora or program may own port 8866; refusing to use it.`);
    }
  };

  /** The same check for read-only tools, when a local Dora can be identified at all. */
  const assertServiceIfKnown = async (call, status) => {
    const found = await locate(call).catch(() => null);
    if (found) assertServiceIdentity(found, status);
  };

  // The preview's automatic builds and the agent's export share one folder, so
  // they take turns instead of writing the same stage at once.
  let building = Promise.resolve();
  let verifiedExport = null;
  const exportIdentity = (found, status) => JSON.stringify([found.executable, found.version, status.version, status.writablePath]);
  const exclusive = (fn) => {
    const turn = building.catch(() => {}).then(fn);
    building = turn;
    return turn;
  };

  const build = async (call) => {
    verifiedExport = null;
    const project = needFolder();
    const found = await locate(call);
    const current = await requireService(call, { fresh: true }, "Open Dora before exporting or previewing this project.");
    assertServiceIdentity(found, current.status);
    const result = await packWeb({
      folder: project,
      executable: found.executable,
      configuration: configurationFor(call),
      dataFolder,
      progress: call?.progress,
      signal: signalFor(call),
    });
    verifiedExport = exportIdentity(found, current.status);
    return result;
  };

  context.registerProjectType("dora-game", {
    buildWeb: async (_input, call) => {
      await exclusive(() => build(call));
      return { folder: WEB_BUILD_FOLDER, entry: WEB_ENTRY };
    },
  });

  context.registerTool("dora_status", async (_input, call) => {
    const { current, found, runtime } = await inspectProject(call);
    const problems = [];
    if (!found) problems.push(problem("DORA_NOT_FOUND", NOT_FOUND));
    else for (const item of found.problems ?? []) problems.push(item);
    if (runtime.problem) problems.push(runtime.problem);
    if (!current.ok) problems.push(problem(current.code ?? "DORA_SERVICE_UNAVAILABLE", current.message ?? "Dora's local service did not answer."));
    const serviceStatus = current.ok ? current.status : null;
    if (serviceStatus && found && serviceVersionDiffers(found.version, serviceStatus.version)) {
      problems.push(problem("DORA_SERVICE_VERSION_DIFFERS", `The service at ${DORA_URL} reports ${serviceStatus.version}, but ${found.executable} is ${found.version}. Another Dora or program may own port 8866; doraPath does not change the HTTP target.`));
    }
    if (found?.backend === "d3d12" && !current.ok) {
      problems.push(problem("DORA_NATIVE_CRASH_HINT", "This is Dora's D3D12 build and its service is unavailable. Some integrated GPUs crash it at startup (0xC0000005); install the official windows-x64-opengl package and set doraPath to it."));
    }
    const foreignRunning = Boolean(folder && serviceStatus?.running?.running && !sameProject(serviceStatus.running, folder));
    if (foreignRunning) problems.push(problem("DORA_OTHER_PROJECT_RUNNING", "Another project is running in Dora. Stop it before running this project or reading its log."));
    const running = runningSummary(serviceStatus?.running, folder);
    const versionMatches = Boolean(found?.version && serviceStatus?.version && !serviceVersionDiffers(found.version, serviceStatus.version));
    const runtimeMatches = Boolean(found?.version && runtime.info?.engineVersion === found.version);
    if (runtime.info && found?.version && !runtimeMatches) problems.push(problem("DORA_RUNTIME_VERSION_DIFFERS", `The Web runtime reports ${runtime.info.engineVersion}, but the configured Dora package is ${found.version}. Reinstall a consistent official package before exporting.`));
    const environmentReady = Boolean(found && runtime.info && current.ok && versionMatches && runtimeMatches);
    const exportVerified = environmentReady && verifiedExport === exportIdentity(found, serviceStatus);
    if (!exportVerified) problems.push(problem("DORA_EXPORT_UNVERIFIED", "Official HTTP export has not succeeded for this environment in this plugin session. Service reachability and version alone do not prove export support; build the preview or run export_web to verify it."));
    return {
      ok: environmentReady,
      export: { state: exportVerified ? "verified" : "unknown", evidence: exportVerified ? "successful-http-export-this-session" : null },
      executable: found?.executable ?? null,
      version: found?.version ?? null,
      backend: found?.backend ?? null,
      architecture: found?.architecture ?? null,
      source: found?.source ?? null,
      webRuntime: runtime.info ? { engineVersion: runtime.info.engineVersion, files: runtime.info.files, bytes: runtime.info.bytes, godotIncluded: runtime.info.godotIncluded } : null,
      service: {
        reachable: current.ok,
        url: DORA_URL,
        version: serviceStatus?.version ?? null,
        running,
      },
      problems,
    };
  });

  const publicFound = (found, source) => ({
    executable: found.executable,
    version: found.version,
    backend: found.backend,
    architecture: found.architecture,
    webRuntime: found.webRuntime,
    source,
  });

  context.registerTool("dora_locate", async (input, call) => {
    const requested = typeof input?.path === "string" ? input.path.trim() : "";
    if (input?.forget === true) {
      await forgetDoraPath();
      return { ok: true, applied: false, forgotten: true, candidates: [] };
    }
    if (requested) {
      if (!isLocalPath(requested)) throw coded("DORA_LOCATE_INVALID", "Pass a path on this computer. Network shares and device paths are not searched.");
      if (input?.apply === true && String(configurationFor(call).doraPath ?? "").trim()) {
        throw coded("DORA_LOCATE_SETTING_WINS", "The Dora executable setting overrides dora_locate. Clear that setting instead.");
      }
      if (await insideProject(folder, requested)) throw coded("DORA_LOCATE_INVALID", "Refusing to run a program from inside this project. Install Dora elsewhere and pass that path.");
      const found = await findDora(requested, { system: false });
      if (!found || (!found.version && !found.webRuntime)) {
        throw coded("DORA_LOCATE_INVALID", `${requested} does not contain a Dora installation. Pass Dora.exe, Dora.app or the folder that holds it.`);
      }
      if (await insideProject(folder, found.executable)) throw coded("DORA_LOCATE_INVALID", "Refusing to run a program from inside this project. Install Dora elsewhere and pass that path.");
      if (input.apply === true) {
        await rememberDoraPath(found.executable);
        const effective = await findDora("", { saved: found.executable });
        if (!effective || normalizeProjectPath(effective.executable) !== normalizeProjectPath(found.executable)) {
          await forgetDoraPath();
          throw coded("DORA_LOCATE_OTHER_WINS", `DORA_PATH still selects ${effective?.executable ?? "another copy"}. Clear it and apply again.`);
        }
      }
      return {
        ok: true,
        applied: input.apply === true,
        found: publicFound(found, "path"),
        candidates: [],
      };
    }
    if (input?.apply === true) throw coded("DORA_LOCATE_INVALID", "path is required when apply is true.");
    const candidates = await discoverDora({ saved: await savedDoraPath() });
    return {
      ok: true,
      applied: false,
      candidates: candidates.map((found) => publicFound(found, found.source)),
    };
  });

  context.registerTool("dora_build", async (input, call) => {
    const project = needFolder();
    await assertNoProjectLinks(project);
    const found = await locate(call);
    const current = await requireService(call, { fresh: true });
    assertServiceIdentity(found, current.status);
    const args = ["build", "-p", project];
    if (input?.lang) args.push("--lang", input.lang);
    if (input?.file) {
      const relative = input.file.replaceAll("\\", "/");
      safeRelativePath(relative);
      await assertNoLinks(project, relative);
      args.push("-f", path.join(project, ...relative.split("/")));
    }
    let result;
    try {
      result = await exclusive(() => runCli(found.executable, args, { cwd: project, timeoutMs: 600_000, signal: signalFor(call), onOutput: call?.progress }));
    } catch (cause) {
      if (errorCode(cause) === "DORA_CLI_TIMEOUT") throw cause;
      if (errorMessage(cause) === "Stopped") throw cause;
      if (/Request failed|connection closed|ECONNREFUSED/i.test(errorMessage(cause))) throw coded("DORA_SERVICE_UNAVAILABLE", "Dora's local service is needed for this build. Open Dora, then try again.");
      throw coded(errorCode(cause) ?? "DORA_BUILD_FAILED", errorMessage(cause));
    }
    if (result.exitCode === 0) {
      return { ok: true, built: true, exitCode: 0, output: result.output, errors: [] };
    }
    if (!input?.file && (!input?.lang || input.lang === "all") && /No supported source files found/i.test(result.output)) {
      return {
        ok: true,
        built: false,
        exitCode: result.exitCode,
        output: result.output,
        errors: result.errors,
        message: "Nothing to compile; Dora runs init.lua directly.",
      };
    }
    const detail = [result.errors.join("\n"), tail(result.output, 2_000)].filter(Boolean).join("\n");
    if (/Request failed|connection closed|ECONNREFUSED/i.test(result.output)) {
      throw coded("DORA_SERVICE_UNAVAILABLE", `Dora's local service is needed for this build. Open Dora, then try again.\n${tail(detail, 2_000)}`);
    }
    throw coded("DORA_BUILD_FAILED", `Dora's build failed (exit ${result.exitCode}). Fix the reported errors and build again. Run dora_ts_install first for a new TypeScript project.\n${tail(detail, 2_000)}`);
  });

  context.registerTool("dora_ts_install", async (input, call) => {
    const project = needFolder();
    const tsconfig = path.join(project, "tsconfig.json");
    const api = path.join(project, "API");
    const hasTsconfig = await lstat(tsconfig).then((value) => value.isFile()).catch(() => false);
    const hasApi = await lstat(api).then((value) => value.isDirectory()).catch(() => false);
    if (hasTsconfig && hasApi && input?.force !== true) {
      const stats = await apiStats(project);
      return { ok: true, installed: false, tsconfig, apiFiles: stats.files, bytes: stats.bytes, output: "", errors: [], reason: "Already installed" };
    }
    await assertNoProjectLinks(project, { api: true });
    const current = await requireService(call, {}, "Dora's local service is needed to install TypeScript types.");
    const found = await locate(call);
    assertServiceIdentity(found, current.status);
    const result = await exclusive(() => runCli(found.executable, ["ts", "install", "-p", project], { cwd: project, timeoutMs: 300_000, signal: signalFor(call), onOutput: call?.progress })).catch((cause) => {
      if (errorMessage(cause) === "Stopped") throw cause;
      throw coded(errorCode(cause) ?? "DORA_TS_INSTALL_FAILED", errorMessage(cause));
    });
    if (result.exitCode !== 0) {
      throw coded("DORA_TS_INSTALL_FAILED", `Dora's TypeScript install failed (exit ${result.exitCode}). Open Dora, then try again; force:true rewrites tsconfig.json.\n${tail(result.errors.join("\n") || result.output, 2_000)}`);
    }
    const stats = await apiStats(project);
    return { ok: true, installed: true, tsconfig, apiFiles: stats.files, bytes: stats.bytes, output: result.output, errors: result.errors };
  });

  context.registerTool("dora_log", async (input, call) => {
    const project = needFolder();
    const count = Number.isInteger(input?.count) ? input.count : 200;
    if (count < 1 || count > 500) throw coded("DORA_CLI_FAILED", "count must be between 1 and 500.");
    const current = await requireService(call, { fresh: true });
    await assertServiceIfKnown(call, current.status);
    const running = current.status?.running;
    if (!running?.running || !sameProject(running, project)) {
      throw coded("DORA_LOG_REFUSED", "Dora's log is engine-wide and is only returned while this project's game is running. Start it with dora_run first.");
    }
    const response = await postJson("/log", { count }, { timeoutMs: 10_000, signal: signalFor(call) });
    if (response?.success !== true) throw coded("DORA_CLI_FAILED", `Dora could not read its log: ${response?.message ?? "unknown error"}`);
    return { ok: true, log: tailBytes(String(response.log ?? ""), LOG_TAIL_BYTES) };
  });

  context.registerTool("dora_docs", async (input, call) => {
    const docLanguage = input?.docLanguage ?? "en";
    const pattern = typeof input?.pattern === "string" ? input.pattern.trim() : "";
    const file = typeof input?.file === "string" ? input.file.trim() : "";
    if (input?.pattern !== undefined && !pattern) throw coded("DORA_CLI_FAILED", "pattern must be a non-empty string.");
    if (input?.file !== undefined && !file) throw coded("DORA_CLI_FAILED", "file must be a non-empty string.");
    if (pattern && file) throw coded("DORA_CLI_FAILED", "Pass either pattern or file, not both.");
    if (!pattern && !file) throw coded("DORA_CLI_FAILED", "Pass pattern (search) or file (read) as top-level arguments; do not nest them under search or read.");
    const limit = integer(input?.limit, "limit", 1, 50);
    const startLine = integer(input?.startLine, "startLine", 1);
    const endLine = integer(input?.endLine, "endLine", -1);
    if (endLine === 0) throw coded("DORA_CLI_FAILED", "endLine must be -1 or at least 1.");
    const docFile = file ? docPath(file) : "";
    // Docs are served by Dora's service; do not accept them from another version.
    await assertServiceIfKnown(call, (await service(call)).status);
    if (pattern) {
      const body = {
        docLanguage,
        docType: input.source ?? "dora-api",
        programmingLanguage: input.lang ?? "ts",
        pattern,
        ...(limit !== undefined ? { limit } : {}),
      };
      const response = await postJson("/doc/search", body, { timeoutMs: 60_000, signal: signalFor(call) });
      if (response?.success !== true) throw coded("DORA_CLI_FAILED", `Dora's documentation search failed: ${response?.message ?? "unknown error"}`);
      const raw = Array.isArray(response.results) ? response.results : Array.isArray(response.matches) ? response.matches : [];
      const results = raw.slice(0, limit ?? 50).map((item) => ({
        file: String(item.file ?? item.path ?? "unknown"),
        ...(Number.isInteger(item.line) ? { line: item.line } : {}),
        ...(typeof item.content === "string" ? { content: tail(item.content, 20_000) } : {}),
      }));
      return { ok: true, results, truncated: response.truncated === true || raw.length > results.length };
    }
    if (file) {
      const body = {
        docLanguage,
        file: docFile,
        ...(startLine !== undefined ? { startLine } : {}),
        ...(endLine !== undefined ? { endLine } : {}),
      };
      const response = await postJson("/doc/read", body, { timeoutMs: 60_000, signal: signalFor(call) });
      if (response?.success !== true) throw coded("DORA_CLI_FAILED", `Dora's documentation read failed: ${response?.message ?? "unknown error"}`);
      const text = String(response.content ?? response.text ?? "");
      return { ok: true, text: text.slice(0, 200_000), truncated: response.truncated === true || text.length > 200_000 };
    }
  });

  context.registerTool("dora_run", async (_input, call) => {
    const project = needFolder();
    const before = await requireService(call, { fresh: true });
    if (before.status?.running?.running && !sameProject(before.status.running, project)) {
      throw coded("DORA_RUN_REFUSED", "Another project is running in Dora; stop it there first. This plugin will not replace another project's game.");
    }
    const found = await locate(call);
    assertServiceIdentity(found, before.status);
    const result = await postJson("/run", {
      file: `${posixPath(project)}/__dora_project_root_search__.lua`,
      asProj: true,
      projectRoot: posixPath(project),
    }, { timeoutMs: 30_000, signal: signalFor(call) });
    if (result?.success !== true) throw coded("DORA_RUN_FAILED", `Dora refused the run request: ${result?.message ?? result?.err ?? "unknown error"}`);
    let runId;
    let owned = false;
    try {
      const after = await service(call, { fresh: true });
      if (after.ok && sameProject(after.status?.running, project)) {
        owned = true;
        if (Number.isInteger(after.status.running.runId)) runId = after.status.running.runId;
      }
    } catch {
      // The request was accepted; the next status is diagnostics only.
    }
    let detail = "Dora accepted the run request; read dora_log for load errors.";
    if (owned) {
      try {
        const log = await postJson("/log", { count: 20 }, { timeoutMs: 10_000, signal: signalFor(call) });
        if (errorLines(String(log?.log ?? "")).length) detail += " The log contains an error; read dora_log.";
      } catch {
        // A missing log does not change whether Dora accepted the run.
      }
    }
    return {
      ok: true,
      running: true,
      projectRoot: project,
      ...(runId !== undefined ? { runId } : {}),
      problems: [],
      detail,
    };
  });

  const stopNow = async (call) => {
    const project = needFolder();
    const current = await requireService(call, { fresh: true });
    await assertServiceIfKnown(call, current.status);
    const running = current.status?.running;
    if (!running?.running) return { ok: true, stopped: false, reason: "No running project." };
    if (!sameProject(running, project)) return { ok: true, stopped: false, code: "DORA_STOP_REFUSED", reason: "Another project's game is running" };
    const result = await postJson("/stop", {}, { timeoutMs: 15_000, signal: signalFor(call) });
    if (result?.success !== true) throw coded("DORA_CLI_FAILED", `Dora could not stop the game: ${result?.message ?? "unknown error"}`);
    return { ok: true, stopped: true };
  };

  context.registerTool("dora_stop", (_input, call) => stopNow(call));
  context.registerCommand("stopInDora", (_input, call) => stopNow(call));

  context.registerTool("export_web", async (_input, call) => {
    const result = await exclusive(() => build(call));
    return { ok: true, folder: result.folder, entry: result.entry, files: result.files, bytes: result.bytes, engineVersion: result.engineVersion };
  });

  context.registerCommand("settingsStatus", async (input, call) => {
    const zh = String(input?.locale ?? "").toLowerCase().startsWith("zh");
    const { current, found, runtime } = await inspectProject(call);
    if (!found) {
      return {
        message: tail(zh ? "未找到 Dora SSR。请安装当前 Dora 官方包（推荐 1.10.3），或在设置中指定可执行文件，或让 agent 运行 dora_locate 查找。" : "Dora SSR was not found. Install a current official package (1.10.3 recommended), set its executable here, or let the agent run dora_locate.", 500),
        detail: zh ? "留空时会依次查找 DORA_PATH、记住的路径、PATH、常见安装目录，以及 Windows 快捷方式与注册表。" : "Empty looks in DORA_PATH, a remembered path, PATH, the usual install folders, and Windows shortcuts and the registry.",
        actions: [],
      };
    }
    const message = `Dora ${found.version ?? "?"} (${found.backend ?? "?"}) - ${found.executable}`;
    if (!runtime.info) {
      return {
        message: tail(message, 500),
        detail: zh ? "缺少 www/web-player；请使用支持外部项目 CLI 导出的新版 Dora 官方包。" : "Missing www/web-player; use a current official Dora package with external-project CLI export support.",
        actions: [],
      };
    }
    const runtimeLine = `Web runtime ${runtime.info.engineVersion} - ${runtime.info.files} files (Godot runtime ${runtime.info.godotIncluded ? "on" : "off"})`;
    const running = current.status?.running;
    const serviceLine = current.ok
      ? running?.running
        ? `Dora is reachable at ${DORA_URL}; running ${running.projectRoot ?? running.fileName ?? "another project"}.`
        : `Dora is reachable at ${DORA_URL}; no game is running.`
      : zh ? "原生功能需要先打开 Dora；D3D12 版在部分核显上可能崩溃，可改用官方 -opengl 发行版。" : "Native features need Dora open; the D3D12 build may crash on some integrated GPUs, so the official -opengl package is the fallback.";
    const detail = `${runtimeLine}\n${serviceLine}`;
    return { message: tail(message, 500), detail: tail(detail, 2_000), actions: [] };
  });
}
