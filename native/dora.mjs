// Talks to Dora's local loopback HTTP service and CLI via OhMyGame's sandboxed
// `host` APIs (`host.fetch` and `host.run`). Zero child_process imports and
// zero filesystem reads outside host.project / host.data.

import path from "node:path";

export const DEFAULT_PORT = 8866;
export const MAX_RESPONSE_BYTES = 1024 * 1024;
export const doraUrl = (port = DEFAULT_PORT) => `http://127.0.0.1:${port}`;

export function normalizeProjectPath(folder, platform = process.platform) {
  if (typeof folder !== "string" || !folder) return "";
  let value = folder;
  if (platform === "win32") {
    if (/^\\\\\?\\UNC\\/i.test(value)) value = `\\\\${value.slice(8)}`;
    else if (/^\\\\\?\\/i.test(value)) value = value.slice(4);
    value = path.win32.resolve(value).replaceAll("\\", "/").toLowerCase();
  } else {
    value = path.posix.resolve(value);
  }
  return value.length > 1 && value.endsWith("/") ? value.slice(0, -1) : value;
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
    // Exact entry match only: a prefix check would claim a nested project as its parent.
    return entry === `${project}/init`;
  }
  return false;
}

/** Races a promise against a timeout and optional AbortSignal without leaking timers. */
function withTimeout(work, timeoutMs, signal, onTimeout) {
  if (signal?.aborted) return Promise.reject(new Error("Stopped"));
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      fn(value);
    };
    const onAbort = () => finish(reject, new Error("Stopped"));
    const timer = setTimeout(() => finish(reject, onTimeout()), timeoutMs);
    timer.unref?.();
    signal?.addEventListener("abort", onAbort, { once: true });
    Promise.resolve(work).then((v) => finish(resolve, v), (e) => finish(reject, e));
  });
}

/** POSTs JSON to Dora's local service via `host.fetch` (`Sec-Fetch-Site: same-origin` is required). */
export async function postJson(route, body, { host, port = DEFAULT_PORT, timeoutMs = 5_000 } = {}) {
  const baseUrl = doraUrl(port);
  const signal = host?.signal;
  const tooLarge = () => new Error(`DORA_RESPONSE_TOO_LARGE: Dora's local service returned more than ${MAX_RESPONSE_BYTES} bytes for ${route}.`);
  let response;
  let bytes;
  try {
    ({ response, bytes } = await withTimeout(
      (async () => {
        const res = await host.fetch(`${baseUrl}${route}`, {
          method: "POST",
          headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
          body: JSON.stringify(body ?? {}),
        });
        if (res.status === 401) throw new Error("DORA_SERVICE_UNAUTHORIZED: Internal: the Dora service rejected the request (401). Please report this.");
        const declared = Number(res.headers.get("content-length"));
        if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) throw tooLarge();
        const buf = new Uint8Array(await res.arrayBuffer());
        if (buf.byteLength > MAX_RESPONSE_BYTES) throw tooLarge();
        return { response: res, bytes: buf };
      })(),
      timeoutMs,
      signal,
      () => new Error(`DORA_SERVICE_UNAVAILABLE: Dora's local service at ${baseUrl} did not finish ${route} within ${timeoutMs} ms. Open Dora, then try again.`),
    ));
  } catch (cause) {
    if (signal?.aborted || cause?.message === "Stopped") throw new Error("Stopped");
    if (cause instanceof Error && /^DORA_[A-Z_]+:/.test(cause.message)) throw cause;
    throw new Error(`DORA_SERVICE_UNAVAILABLE: Dora's local service at ${baseUrl} did not answer. Open Dora, then try again. (${cause instanceof Error ? cause.message : String(cause)})`);
  }
  const text = new TextDecoder().decode(bytes);
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`DORA_PORT_IN_USE: Something other than Dora answered ${baseUrl}${route}. Close the program using port ${port}, or choose another port.`);
  }
  if (!response.ok) {
    throw new Error(`DORA_SERVICE_UNAVAILABLE: Dora's local service answered ${response.status}: ${String(value?.message ?? value?.error ?? text).slice(0, 500)}`);
  }
  return value;
}

/** Reads `/status`; returns `{ ok: false, code, message }` on service failures instead of throwing. */
export async function readServiceStatus(host, port = DEFAULT_PORT) {
  try {
    const status = await postJson("/status", {}, { host, port, timeoutMs: 1_500 });
    if (!status || typeof status !== "object" || typeof status.version !== "string" || !/^\d+\.\d+/.test(status.version)) {
      return { ok: false, code: "DORA_SERVICE_UNTRUSTED", message: `Something answered at ${doraUrl(port)}, but it does not identify itself as Dora.` };
    }
    return { ok: true, status };
  } catch (cause) {
    const text = cause instanceof Error ? cause.message : String(cause);
    if (host?.signal?.aborted || text === "Stopped") throw new Error("Stopped");
    const match = /^(DORA_[A-Z_]+):\s*(.*)$/s.exec(text);
    return { ok: false, code: match?.[1] ?? "DORA_SERVICE_UNAVAILABLE", message: match?.[2] ?? text };
  }
}

/** `/status.version` is four parts (`1.10.3.2`); CLI/distribution version may be three (`1.10.3`). */
export function serviceVersionDiffers(cliVersion, serviceVersion) {
  return Boolean(cliVersion && serviceVersion && serviceVersion !== cliVersion && !serviceVersion.startsWith(`${cliVersion}.`) && !cliVersion.startsWith(`${serviceVersion}.`));
}

/** Extracts a Dora version like `1.10.3` or `1.10.3.2` from CLI output, or null. */
export const parseCliVersion = (output) => /\b(\d+\.\d+(?:\.\d+){0,2})\b/.exec(String(output ?? "").trim())?.[1] ?? null;

/** Error-ish lines from Dora or its TypeScript compiler. */
export function errorLines(output) {
  return String(output ?? "")
    .split(/\r?\n/)
    .filter((line) => /(?:^|\s)\[error\]|\berror\b|TS\d{4}|Stack Traceback|Request failed|failed:/i.test(line))
    .slice(0, 50)
    .map((line) => line.trim());
}

/** Runs Dora's CLI through OhMyGame's `host.run("dora", ["cli", ...args])`. */
export async function runDoraCli(host, args, { at, timeoutMs = 120_000, port = DEFAULT_PORT, progress } = {}) {
  if (host?.signal?.aborted) throw new Error("Stopped");
  let result;
  try {
    result = await host.run("dora", ["cli", ...args], {
      timeoutMs,
      ...(at ? { at } : {}),
      ...(port !== DEFAULT_PORT ? { env: { DORA_PORT: String(port) } } : {}),
      ...(progress === false ? { progress: false } : {}),
    });
  } catch (cause) {
    if (host?.signal?.aborted) throw new Error("Stopped");
    throw cause;
  }
  const output = String(result?.output ?? "");
  if (/\(stopped after \d+ s\)\s*$/.test(output)) {
    throw new Error(`DORA_CLI_TIMEOUT: Dora's CLI did not finish within ${Math.round(timeoutMs / 1000)} seconds.`);
  }
  return { exitCode: result?.exitCode ?? null, output, errors: errorLines(output) };
}

export const tail = (text, limit) => (text.length > limit ? text.slice(-limit) : text);

/** Keep at most `limit` UTF-8 bytes without splitting a character. */
export function tailBytes(text, limit) {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= limit) return text;
  let start = bytes.length - limit;
  while (start < bytes.length && (bytes[start] & 0xc0) === 0x80) start += 1;
  return bytes.subarray(start).toString("utf8");
}

export const posixPath = (folder) => (process.platform === "win32" ? path.resolve(folder).replaceAll("\\", "/") : path.resolve(folder));
