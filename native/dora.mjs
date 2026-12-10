// Finds the Dora SSR installation and talks to the Dora the person already
// opened. Nothing here starts or owns the engine: the local service is on a
// loopback port, and every request carries the header Dora requires.

import { spawn } from "node:child_process";
import { readFile, realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// Match the engine CLI's existing DORA_PORT override (useful for isolated tests).
const port = Number(process.env.DORA_PORT ?? 8866);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("DORA_PORT must be an integer from 1 to 65535.");
const DORA_PORT = port;
export const DORA_URL = `http://127.0.0.1:${DORA_PORT}`;
const OUTPUT_MAX_CHARS = 40_000;
export const MAX_RESPONSE_BYTES = 1024 * 1024;
const STATUS_CACHE_MS = 2_000;

/** An error whose stable code the tools and documentation agree on. */
export function coded(code, message) {
  return Object.assign(new Error(`${code}: ${message}`), { code });
}

/** The stable DORA_* code on an error, from `.code` or its `CODE: message`. */
export function errorCode(cause) {
  if (typeof cause?.code === "string" && /^DORA_[A-Z_]+$/.test(cause.code)) return cause.code;
  const match = cause instanceof Error ? /^(DORA_[A-Z_]+):/.exec(cause.message) : null;
  return match ? match[1] : undefined;
}

/** The message without the `DORA_*: ` prefix callers add when they throw. */
export function errorMessage(cause) {
  return (cause instanceof Error ? cause.message : String(cause)).replace(/^DORA_[A-Z_]+:\s*/, "");
}

function variable(env, name) {
  const key = Object.keys(env).find((candidate) => candidate.toUpperCase() === name.toUpperCase());
  return key ? env[key] : undefined;
}

/** The platform's Dora file names. */
function executableNames(platform) {
  return platform === "win32" ? ["Dora.exe", "dora.exe"] : ["Dora", "dora"];
}

/** Executable candidates inside an install directory (or a macOS .app bundle). */
function executableCandidates(folder, platform) {
  const candidates = platform === "darwin"
    ? [path.join(folder, "Dora.app", "Contents", "MacOS", "Dora"), path.join(folder, "Contents", "MacOS", "Dora")]
    : executableNames(platform).map((name) => path.join(folder, name));
  return candidates;
}

/** A typed or pasted path: surrounding spaces and one pair of quotes are noise. */
export function cleanPath(value) {
  return typeof value === "string" ? value.trim().replace(/^"|"$/g, "") : "";
}

function configuredCandidates(setting, platform) {
  if (typeof setting !== "string" || !setting.trim()) return undefined;
  const value = cleanPath(setting);
  const candidates = platform === "darwin" && value.toLowerCase().endsWith(".app")
    ? [path.join(value, "Contents", "MacOS", "Dora")]
    : [value, ...executableCandidates(value, platform)];
  return [...new Set(candidates)];
}

/** A path on this computer. Network (UNC) and device paths are never touched. */
export function isLocalPath(value, platform = process.platform) {
  if (typeof value !== "string" || value === "") return false;
  // UNC shares, device paths and drive-relative names ("D:Dora.exe") are not files we can trust.
  return platform === "win32" ? !/^[\\/]{2}|^[A-Za-z]:(?![\\/])/.test(value) : !value.startsWith("//");
}

/**
 * Where Dora may be. `install` folders are where official packages put it and
 * are used automatically; `nearby` ones only feed `dora_locate`, so a copy
 * someone dropped on the Desktop is never run without being chosen first.
 */
function usualFolders(env, home, platform) {
  if (platform === "darwin") return {
    install: [path.join(home, "Applications"), "/Applications"],
    nearby: [path.join(home, "Downloads"), path.join(home, "Desktop")],
  };
  if (platform !== "win32") return {
    install: [path.join(home, "Applications"), "/opt/Dora", "/usr/local/Dora"],
    nearby: [path.join(home, "Downloads"), path.join(home, "Desktop")],
  };
  const local = variable(env, "LOCALAPPDATA");
  const programs = variable(env, "PROGRAMFILES");
  const programsX86 = variable(env, "PROGRAMFILES(X86)");
  const profile = variable(env, "USERPROFILE");
  // Not %PROGRAMDATA%: every local user can write there, so a copy planted by
  // one account would run as another.
  return {
    install: [
      ...(local ? [path.join(local, "Programs", "Dora"), path.join(local, "Programs", "Dora SSR"), path.join(local, "Dora")] : []),
      ...(programs ? [path.join(programs, "Dora"), path.join(programs, "Dora SSR")] : []),
      ...(programsX86 ? [path.join(programsX86, "Dora")] : []),
    ],
    nearby: [
      ...(profile ? [path.join(profile, "Dora")] : []),
      ...(home ? [path.join(home, "Desktop", "Dora"), path.join(home, "Downloads", "Dora")] : []),
    ],
  };
}

/**
 * Candidate executables in priority order, tagged with origin and whether to
 * run it unasked. `discover` keeps listing after DORA_PATH, which `findDora`
 * treats as final, so a stale DORA_PATH cannot hide every other copy.
 */
function candidates(setting, { platform, env, home, saved }, { discover = false } = {}) {
  const configured = configuredCandidates(setting, platform);
  // A configured path (including DORA_PATH) is authoritative. Falling through
  // to another installed copy would hide a typo in the setting.
  if (configured) return configured.map((value) => ({ value, source: "setting", authoritative: true, trusted: true }));
  const doraPath = variable(env, "DORA_PATH");
  const fromDoraPath = typeof doraPath === "string" && doraPath.trim() ? configuredCandidates(doraPath, platform) : [];
  if (fromDoraPath.length && !discover) {
    return fromDoraPath.map((value) => ({ value, source: "DORA_PATH", authoritative: true, trusted: true }));
  }

  const found = [];
  const add = (values, source, trusted) => {
    for (const value of values) found.push({ value, source, trusted });
  };
  add(fromDoraPath, "DORA_PATH", true);
  if (typeof saved === "string" && saved.trim()) add([saved.trim()], "saved", true);
  const folders = usualFolders(env, home, platform);
  const pathFolders = (variable(env, "PATH") ?? "").split(path.delimiter)
    .map(cleanPath)
    .filter((folder) => folder && isLocalPath(folder, platform));
  add(pathFolders.flatMap((folder) => executableCandidates(folder, platform)), "PATH", true);
  add(folders.install.flatMap((folder) => executableCandidates(folder, platform)), "install", true);
  add(folders.nearby.flatMap((folder) => executableCandidates(folder, platform)), "nearby", false);
  const seen = new Set();
  return found.filter(({ value }) => {
    const key = platform === "win32" ? value.toLowerCase() : value;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Runs a fixed helper and returns bounded output. Never pass user input here. */
function capture(file, args, timeoutMs) {
  return new Promise((resolve) => {
    let output = "";
    let child;
    try {
      child = spawn(file, args, { cwd: os.tmpdir(), windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      resolve("");
      return;
    }
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on("data", (chunk) => {
      if (output.length < 64 * 1024) output += chunk.toString("utf8");
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolve("");
    });
    child.on("close", () => {
      clearTimeout(timer);
      resolve(output);
    });
  });
}

const WINDOWS_LOCATOR = String.raw`
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$ErrorActionPreference='SilentlyContinue'
$shell=New-Object -ComObject WScript.Shell
$roots=@("$env:APPDATA\Microsoft\Windows\Start Menu\Programs","$env:ProgramData\Microsoft\Windows\Start Menu\Programs")
Get-ChildItem -LiteralPath $roots -Recurse -Filter *.lnk -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -match 'Dora' } |
  ForEach-Object { $shell.CreateShortcut($_.FullName).TargetPath }
foreach($key in @('HKCU:\Software\Microsoft\Windows\CurrentVersion\App Paths\Dora.exe','HKLM:\Software\Microsoft\Windows\CurrentVersion\App Paths\Dora.exe','HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths\Dora.exe')){
  $item=Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue
  if($item.'(default)'){$item.'(default)'}
}
Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue |
  Where-Object { $_.DisplayName -match 'Dora SSR' } |
  ForEach-Object { if($_.InstallLocation){Join-Path $_.InstallLocation 'Dora.exe'}; if($_.DisplayIcon){$_.DisplayIcon -replace ',\d+$',''} }
`;

let systemCache;
const SYSTEM_CACHE_MS = 60_000;

/** Only real Dora executables survive: an uninstaller icon must never match. */
export function parseLocatorOutput(output) {
  const values = output.split(/\r?\n/)
    .map((line) => line.trim().replace(/^"|"$/g, ""))
    .filter((line) => /(^|[\\/])dora(\.exe)?$/i.test(line));
  return [...new Set(values)];
}

/**
 * Installed copies that need a shortcut or registry lookup; cached for a
 * minute. Only the real Windows PowerShell is spawned, and only from an
 * absolute local SystemRoot, so a planted `powershell.exe` cannot be used.
 */
export function powershellPath(env) {
  const root = variable(env, "SystemRoot") ?? variable(env, "windir");
  return typeof root === "string" && /^[a-z]:[\\/]/i.test(root)
    ? path.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    : undefined;
}

async function systemCandidates({ platform, env, home }) {
  if (platform !== "win32") return [];
  const file = powershellPath(env);
  if (!file) return [];
  if (!(await isFile(file))) return [];
  const key = [platform, variable(env, "APPDATA"), variable(env, "PROGRAMDATA"), home].join("|");
  if (systemCache?.key === key && Date.now() - systemCache.at < SYSTEM_CACHE_MS) return systemCache.values;
  const values = parseLocatorOutput(await capture(file, ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_LOCATOR], 6_000));
  systemCache = { key, at: Date.now(), values };
  return values;
}

/** Where Dora's Web runtime may live for this executable. */
export function webPlayerCandidates(executable) {
  const root = path.dirname(executable);
  return path.basename(root) === "MacOS"
    ? [path.join(root, "..", "Resources", "www", "web-player"), path.join(root, "www", "web-player")]
    : [path.join(root, "www", "web-player")];
}

const isFolder = (folder) => stat(folder).then((value) => value.isDirectory()).catch(() => false);
const isFile = (file) => stat(file).then((value) => value.isFile()).catch(() => false);

/** One existing file with its distribution metadata, or null. */
async function inspectExecutable({ value: candidate, source }, platform) {
  if (!isLocalPath(candidate, platform)) return null;
  try {
    if (!(await stat(candidate)).isFile()) return null;
  } catch {
    return null;
  }
  const executable = await realpath(candidate).catch(() => candidate);
  // A link inside a local folder can still point at a share or a device.
  if (!isLocalPath(executable, platform)) return null;
  const distribution = await readDistribution(executable);
  return {
    executable,
    source,
    version: distribution.version,
    backend: distribution.backend,
    architecture: distribution.architecture,
    webRuntime: (await Promise.all(webPlayerCandidates(executable).map(isFolder))).includes(true),
    problems: distribution.problem ? [{ code: distribution.problem, message: "DoraDistribution.json is missing or unreadable; use an official Dora package to show its version and backend." }] : [],
  };
}

async function inspectAll(entries, resolved, { system = false } = {}) {
  const values = [];
  for (const entry of entries) {
    const found = await inspectExecutable(entry, resolved.platform);
    if (found) values.push(found);
  }
  if (system) {
    for (const candidate of await systemCandidates(resolved)) {
      const found = await inspectExecutable({ value: candidate, source: "system", trusted: true }, resolved.platform);
      if (found) values.push(found);
    }
  }
  const seen = new Set();
  return values.filter((found) => {
    const key = resolved.platform === "win32" ? found.executable.toLowerCase() : found.executable;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Reads the version and backend from DoraDistribution.json; absence is not fatal. */
export async function readDistribution(executable) {
  const missing = { version: null, backend: null, architecture: null, problem: "DORA_VERSION_UNKNOWN" };
  if (typeof executable !== "string" || !executable) return missing;
  const folders = [path.dirname(executable)];
  if (executable.endsWith(`Contents${path.sep}MacOS${path.sep}Dora`)) {
    folders.push(path.join(path.dirname(path.dirname(path.dirname(executable))), "Contents", "Resources"));
  }
  for (const folder of folders) {
    try {
      const file = path.join(folder, "DoraDistribution.json");
      const info = await stat(file).catch(() => null);
      if (!info || info.size === 0 || info.size > 64 * 1024) continue;
      const value = JSON.parse(await readFile(file, "utf8"));
      return {
        version: typeof value.version === "string" ? value.version : null,
        backend: typeof value.backend === "string" ? value.backend : null,
        architecture: typeof value.architecture === "string" ? value.architecture : null,
      };
    } catch {
      // Try the next folder.
    }
  }
  return missing;
}

function resolvedOptions(options) {
  return {
    platform: options.platform ?? process.platform,
    env: options.env ?? process.env,
    home: options.home ?? os.homedir(),
    saved: options.saved,
    system: options.system !== false,
  };
}

/**
 * The first Dora that exists, from the setting, DORA_PATH, a path a previous
 * locate saved, PATH, the usual install folders, then Windows shortcut and
 * registry entries. A version beats a bare executable, and `nearby` folders
 * are left to `dora_locate`. `options` replaces the platform, environment and
 * home so tests need no installation. Never trust `/status.assetPath`: any
 * local process can answer on the loopback port.
 */
const best = (values) => values.find((found) => found.version) ?? values[0] ?? null;

export async function findDora(setting, options = {}) {
  const resolved = resolvedOptions(options);
  const entries = candidates(setting, resolved);
  // A configured path fails closed: a typo must not silently run another copy.
  if (entries.some((entry) => entry.authoritative)) return best(await inspectAll(entries, resolved));
  const trusted = entries.filter((entry) => entry.trusted);
  const found = await inspectAll(trusted, resolved);
  if (!resolved.system || found.some((item) => item.version)) return best(found);
  return best(await inspectAll(trusted, resolved, { system: true }));
}

/** Every Dora this search can see, for `dora_locate`. */
export async function discoverDora(options = {}) {
  const resolved = resolvedOptions(options);
  return inspectAll(candidates("", resolved, { discover: true }), resolved, { system: resolved.system });
}

export function normalizeProjectPath(folder, platform = process.platform) {
  if (typeof folder !== "string" || !folder) return "";
  const api = platform === "win32" ? path.win32 : path.posix;
  let value = folder;
  if (platform === "win32") {
    if (/^\\\\\?\\UNC\\/i.test(value)) value = `\\\\${value.slice(8)}`;
    else if (/^\\\\\?\\/i.test(value)) value = value.slice(4);
    value = api.resolve(value).replaceAll("\\", "/").toLowerCase();
  } else {
    value = api.resolve(value);
  }
  if (value.length > 1 && value.endsWith("/")) value = value.slice(0, -1);
  return value;
}

/** Whether `/status.running` is this project. Never stats `fileName`. */
export function sameProject(running, folder, platform = process.platform) {
  if (!running || typeof folder !== "string" || !folder) return false;
  const project = normalizeProjectPath(folder, platform);
  if (typeof running.projectRoot === "string" && running.projectRoot) {
    return normalizeProjectPath(running.projectRoot, platform) === project;
  }
  if (typeof running.fileName === "string" && running.fileName) {
    const entry = platform === "win32" ? running.fileName.replaceAll("\\", "/").toLowerCase() : running.fileName;
    // Only this project's own entry. A prefix test would claim a nested
    // project (C:/work/game/b) as its parent (C:/work/game).
    return entry === `${project}/init`;
  }
  return false;
}

let statusCache;

/** Clears the short-lived status cache; used when the host disposes the plugin. */
export function clearServiceCache() {
  statusCache = undefined;
}

/**
 * POSTs JSON to Dora's local service. The `Sec-Fetch-Site` header is not
 * optional: Dora answers 401 without it.
 */
export async function postJson(route, body, { timeoutMs = 5_000, fetchImpl = fetch, signal } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const stop = () => controller.abort();
  signal?.addEventListener("abort", stop, { once: true });
  const unavailable = (cause) => {
    const code = errorCode(cause);
    if (code) return coded(code, errorMessage(cause));
    return coded(
      "DORA_SERVICE_UNAVAILABLE",
      `Dora's local service at ${DORA_URL} did not answer. Open Dora, then try again. (${cause instanceof Error ? cause.message : String(cause)})`,
    );
  };
  try {
    let response;
    try {
      response = await fetchImpl(`${DORA_URL}${route}`, {
        method: "POST",
        headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
        body: JSON.stringify(body ?? {}),
        redirect: "error",
        signal: controller.signal,
      });
    } catch (cause) {
      if (signal?.aborted) throw new Error("Stopped");
      throw unavailable(cause);
    }
    if (response.status === 401) {
      throw coded("DORA_SERVICE_UNAUTHORIZED", "Internal: the Dora service rejected the request (401). Please report this.");
    }
    // The timeout must cover the body too: a listener can send headers and stall.
    let text;
    try {
      const declared = Number(response.headers.get("content-length"));
      if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
        throw coded("DORA_RESPONSE_TOO_LARGE", `Dora's local service returned more than ${MAX_RESPONSE_BYTES} bytes for ${route}.`);
      }
      text = await readBounded(response);
    } catch (cause) {
      if (signal?.aborted) throw new Error("Stopped");
      if (controller.signal.aborted) throw coded("DORA_SERVICE_UNAVAILABLE", `Dora's local service at ${DORA_URL} did not finish ${route} within ${timeoutMs} ms. Open Dora, then try again.`);
      throw unavailable(cause);
    }
    let value;
    try {
      value = JSON.parse(text);
    } catch {
      throw coded("DORA_PORT_IN_USE", `Something other than Dora answered ${DORA_URL}${route}. Close the program using port ${DORA_PORT}, or run netstat -ano | findstr :${DORA_PORT}.`);
    }
    if (!response.ok) {
      throw coded("DORA_SERVICE_UNAVAILABLE", `Dora's local service answered ${response.status}: ${String(value?.message ?? value?.error ?? text).slice(0, 500)}`);
    }
    return value;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

async function readBounded(response) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {});
        throw coded("DORA_RESPONSE_TOO_LARGE", `Dora's local service returned more than ${MAX_RESPONSE_BYTES} bytes.`);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Reads `/status`, caching a good answer for two seconds. Service failures
 * are returned as `{ok:false, code, message}` so read-only tools do not throw.
 */
export async function readServiceStatus({ fresh = false, fetchImpl = fetch, signal } = {}) {
  if (!fresh && statusCache && Date.now() - statusCache.at < STATUS_CACHE_MS) return statusCache.value;
  let value;
  try {
    const status = await postJson("/status", {}, { fetchImpl, timeoutMs: 1_500, signal });
    if (!status || typeof status !== "object" || typeof status.version !== "string" || !/^\d+\.\d+/.test(status.version)) {
      throw coded("DORA_SERVICE_UNTRUSTED", `Something answered at ${DORA_URL}, but it does not identify itself as Dora.`);
    }
    value = { ok: true, status };
    if (!fresh) statusCache = { at: Date.now(), value };
  } catch (cause) {
    value = { ok: false, code: errorCode(cause) ?? "DORA_SERVICE_UNAVAILABLE", message: errorMessage(cause) };
  }
  return value;
}

/** `/status.version` is four parts (`1.10.2.12`); Distribution is three. */
export function serviceVersionDiffers(distributionVersion, serviceVersion) {
  if (!distributionVersion || !serviceVersion) return false;
  return serviceVersion !== distributionVersion && !serviceVersion.startsWith(`${distributionVersion}.`);
}

function outputLines(output) {
  return output.split(/\r?\n/).filter((line) => line.trim());
}

/** Error-ish lines from Dora or its TypeScript compiler, newest kept last. */
export function errorLines(output) {
  return outputLines(output)
    .filter((line) => /(?:^|\s)\[error\]|\berror\b|TS\d{4}|Stack Traceback|Request failed|failed:/i.test(line))
    .slice(0, 50)
    .map((line) => line.trim());
}

/**
 * Runs Dora's CLI and waits for the real exit event. Dora.exe is a GUI
 * subsystem program on Windows, so a shell returns before it finishes.
 */
export async function runCli(executable, args, { cwd, timeoutMs = 120_000, signal, onOutput } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Stopped"));
      return;
    }
    let child;
    try {
      child = spawn(executable, ["cli", ...args], { cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (cause) {
      reject(coded("DORA_NOT_FOUND", `Could not start ${executable}: ${cause instanceof Error ? cause.message : String(cause)}`));
      return;
    }
    let output = "";
    let timedOut = false;
    const append = (chunk) => {
      const text = chunk.toString("utf8");
      output = (output + text).slice(-OUTPUT_MAX_CHARS);
      const line = text.trim().split(/\r?\n/).pop();
      if (line) onOutput?.(line);
    };
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    let exited = false;
    let closed = false;
    let exitCode;
    let settled = false;
    let drainTimer;
    const finish = (force = false) => {
      if (settled || !exited || (!closed && !force)) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(drainTimer);
      signal?.removeEventListener("abort", stop);
      if (signal?.aborted) {
        reject(new Error("Stopped"));
        return;
      }
      if (timedOut) {
        reject(coded("DORA_CLI_TIMEOUT", `Dora's CLI did not finish within ${Math.round(timeoutMs / 1000)} seconds.`));
        return;
      }
      resolve({ exitCode, output, errors: errorLines(output) });
    };
    const stop = () => {
      if (child.exitCode === null) child.kill();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    signal?.addEventListener("abort", stop, { once: true });
    child.once("error", (cause) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      reject(coded("DORA_NOT_FOUND", `Could not start ${executable}: ${cause.message}`));
    });
    // Dora.exe is a Windows GUI-subsystem program. Wait for its real exit code,
    // then let stdout/stderr drain until close before returning the output.
    child.once("exit", (code) => {
      exited = true;
      exitCode = code;
      // A grandchild can inherit the pipes and keep a normal close from
      // arriving. A short drain keeps the output, then settles anyway.
      if (!timedOut && !signal?.aborted) {
        drainTimer = setTimeout(() => {
          closed = true;
          finish();
        }, 1_000);
        drainTimer.unref?.();
      }
      finish(timedOut || signal?.aborted);
    });
    child.once("close", (code) => {
      closed = true;
      if (exitCode === undefined) exitCode = code;
      finish();
    });
  });
}

export function tail(text, limit) {
  return text.length > limit ? text.slice(-limit) : text;
}

/** Keep at most `limit` UTF-8 bytes without splitting a character. */
export function tailBytes(text, limit) {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= limit) return text;
  let start = bytes.length - limit;
  while (start < bytes.length && (bytes[start] & 0xc0) === 0x80) start += 1;
  return bytes.subarray(start).toString("utf8");
}

export function posixPath(folder) {
  const value = path.resolve(folder);
  return process.platform === "win32" ? value.replaceAll("\\", "/") : value;
}
