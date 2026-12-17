// Run against a real, already-open local Dora. Output and screenshots are kept
// in a fresh temporary folder for inspection; the user's projects are untouched.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import entries from "../entries.mjs";
import { storageId } from "../native/project-files.mjs";

const byName = new Map(entries.map((entry) => [entry.name, entry]));
const executable = process.env.DORA_TEST_EXECUTABLE;
const port = Number(process.env.DORA_PORT ?? 8866);
assert.ok(executable, "Set DORA_TEST_EXECUTABLE to a current official Dora executable and open that Dora first.");

function callEntry(name, given, host) {
  const entry = byName.get(name);
  const input = { ...(given ?? {}) };
  for (const [key, prop] of Object.entries(entry.input?.properties ?? {})) {
    if (input[key] === undefined && "default" in prop) input[key] = structuredClone(prop.default);
  }
  return entry.run(input, host);
}

function makeHost(project, data, signal = new AbortController().signal) {
  return {
    project,
    data,
    signal,
    progress: (msg) => console.log(msg),
    fetch: (url, init) => fetch(url, init),
    which: async (_program, opts) => (opts?.all ? [executable] : executable),
    run: async (_program, args, options = {}) => {
      if (options.background) {
        const child = spawn(executable, args, { cwd: project, detached: true, stdio: "ignore" });
        child.unref();
        return { started: true, pid: child.pid };
      }
      return new Promise((resolve, reject) => {
        const child = spawn(executable, args, {
          cwd: project,
          env: { ...process.env, ...(options.env ?? {}) },
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        });
        let output = "";
        child.stdout.on("data", (d) => { output += d.toString("utf8"); });
        child.stderr.on("data", (d) => { output += d.toString("utf8"); });
        child.once("error", reject);
        child.once("close", (exitCode) => resolve({ exitCode, output }));
      });
    },
  };
}

const artifacts = await mkdtemp(path.join(os.tmpdir(), "dora-official-export-live-"));
console.log(`Artifacts: ${artifacts}`);
const folder = path.join(artifacts, "中文 game");
const dataDir = path.join(artifacts, "plugin-data");
await mkdir(folder, { recursive: true });
await mkdir(dataDir, { recursive: true });
await writeFile(path.join(folder, "init.lua"), `local _ENV = Dora
local root = Node()
root:addTo(Director.entry)
local input = Node()
input.size = Size(10000, 10000)
input:addTo(Director.entry)
local background = DrawNode()
background:addTo(root)
background:drawDot(Vec2.zero, 4000, Color(24, 32, 48, 255))
local label = Label("sarasa-mono-sc-regular", 32)
label:addTo(root)
root:schedule(function()
  local scale = math.min(View.size.width / 1280, View.size.height / 720)
  root.scaleX = scale
  root.scaleY = scale
  return false
end)
local taps = tonumber(Content:load("/user/taps.txt")) or 0
local keys = 0
local function report()
  label.text = "Official export - taps: " .. taps .. " keys: " .. keys
  Content:save("/user/taps.txt", tostring(taps))
  Content:save("/user/keys.txt", tostring(keys))
end
input:onTapped(function() taps = taps + 1; report() end)
input:onKeyDown(function() keys = keys + 1; report() end)
report()
`);
await writeFile(path.join(folder, "init.ts"), "must never be published");
await writeFile(path.join(folder, "ohmygame.json"), '{"private":"not for export"}');
await mkdir(path.join(folder, ".ohmygame", "canvas"), { recursive: true });
await writeFile(path.join(folder, ".ohmygame", "canvas", "private.txt"), "not for export");

const host = makeHost(folder, dataDir);
const status = (await callEntry("status", { port }, host)).data;
assert.equal(status.service.reachable, true);
assert.equal(status.webBuild.present, false);
console.log(`Service: ${status.service.version}`);
const exported = (await callEntry("export", { port }, host)).data;
assert.equal(exported.entry, "index.html");
const afterStatus = (await callEntry("status", { port }, host)).data;
assert.equal(afterStatus.webBuild.present, true);
assert.equal(afterStatus.webBuild.engineVersion, exported.engineVersion);
const web = path.join(folder, exported.folder);
const manifest = JSON.parse(await readFile(path.join(web, "dora-web-manifest.json"), "utf8"));
assert.deepEqual(manifest.files.map((file) => file.path), ["init.lua"]);
assert.ok((await readFile(path.join(web, "index.html"), "utf8")).includes(storageId(await realpath(folder))));

const server = createServer(async (req, res) => {
  if (req.url === "/favicon.ico") { res.writeHead(204).end(); return; }
  if (req.url === "/") {
    res.setHeader("Content-Type", "text/html");
    res.end('<style>html,body,iframe{margin:0;width:100%;height:100%;border:0;overflow:hidden}</style><iframe src="/game/index.html"></iframe>');
    return;
  }
  const relative = decodeURIComponent(new URL(req.url, "http://localhost").pathname).slice(6);
  const target = path.resolve(web, relative);
  if (!target.startsWith(`${web}${path.sep}`)) { res.writeHead(403).end(); return; }
  try {
    const data = await readFile(target);
    const mime = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm", ".json": "application/json" }[path.extname(target)] ?? "application/octet-stream";
    res.setHeader("Content-Type", mime);
    res.end(data);
  } catch { res.writeHead(404).end(); }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({ headless: true, args: ["--enable-unsafe-swiftshader"] });
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, hasTouch: true });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => { if (message.type() === "error") errors.push(`${message.text()} ${message.location().url}`); });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const frame = page.frames().find((f) => f.url().includes("/game/index.html"));
  assert.ok(frame);
  await frame.waitForFunction(() => document.documentElement.dataset.doraState === "running", null, { timeout: 120000 });
  const waitValue = async (name, expected) => {
    await frame.waitForFunction(([n, e]) => Number(Module.FS.readFile(`/user/${n}.txt`, { encoding: "utf8" })) === e, [name, expected]);
  };
  const canvas = frame.locator("canvas");
  await canvas.click({ position: { x: 640, y: 360 } });
  await waitValue("taps", 1);
  await page.keyboard.press("a");
  await waitValue("keys", 1);
  await frame.evaluate(() => Module.doraSyncUserStorage());
  await callEntry("export", { port }, host);
  await page.reload();
  const reloaded = page.frames().find((f) => f.url().includes("/game/index.html"));
  await reloaded.waitForFunction(() => document.documentElement.dataset.doraState === "running", null, { timeout: 120000 });
  assert.equal(await reloaded.evaluate(() => Number(Module.FS.readFile("/user/taps.txt", { encoding: "utf8" }))), 1);
  assert.deepEqual(errors, []);
  await assert.rejects(callEntry("export", { port }, makeHost(folder, dataDir, AbortSignal.abort())));
  const afterCancel = (await callEntry("status", { port }, host)).data;
  assert.equal(afterCancel.webBuild.present, true);
  console.log(`PASS: official export, runtime, input, and persistence. Evidence: ${artifacts}`);

  const tsFolder = path.join(artifacts, "typescript");
  await mkdir(tsFolder);
  await writeFile(path.join(tsFolder, "init.ts"), 'import { Node, Director } from "Dora";\nNode().addTo(Director.entry);\n');
  const tsHost = makeHost(tsFolder, path.join(artifacts, "ts-plugin-data"));
  await callEntry("ts_install", { port }, tsHost);
  await callEntry("build", { port }, tsHost);
  assert.ok((await readFile(path.join(tsFolder, "init.lua"), "utf8")).length > 0);
  const tsExport = (await callEntry("export", { port }, tsHost)).data;
  const tsManifest = JSON.parse(await readFile(path.join(tsFolder, tsExport.folder, "dora-web-manifest.json"), "utf8"));
  assert.deepEqual(tsManifest.files.map((file) => file.path), ["init.lua"]);
  console.log("PASS: real Dora TypeScript install, compilation and official export.");
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
