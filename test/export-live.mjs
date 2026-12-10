// Run against a real, already-open local Dora. Output and screenshots are kept
// in a fresh temporary folder for inspection; the user's projects are untouched.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { activate } from "../native/index.mjs";
import { storageId } from "../native/project-files.mjs";

const executable = process.env.DORA_TEST_EXECUTABLE;
assert.ok(executable, "Set DORA_TEST_EXECUTABLE to a current official Dora executable and open that Dora first.");
const artifacts = await mkdtemp(path.join(os.tmpdir(), "dora-official-export-live-"));
console.log(`Artifacts: ${artifacts}`);
const folder = path.join(artifacts, "中文 game");
await mkdir(folder);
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
await mkdir(path.join(folder, "canvas"));
await writeFile(path.join(folder, "canvas/private.txt"), "not for export");
const tools = new Map(), projectTypes = new Map();
activate({ project: { folder }, dataFolder: path.join(artifacts, "plugin-data"), registerTool: (name, handler) => tools.set(name, handler), registerProjectType: (name, handler) => projectTypes.set(name, handler), registerCommand() {} });
const call = { configuration: { doraPath: executable }, progress: console.log };
const status = await tools.get("dora_status")({}, call);
assert.equal(status.service.reachable, true);
assert.equal(status.export.state, "unknown");
console.log(`Service: ${status.service.version}`);
const built = await projectTypes.get("dora-game").buildWeb({}, call);
assert.equal(built.entry, "index.html");
const exported = await tools.get("export_web")({}, call);
assert.equal(exported.ok, true);
const verifiedStatus = await tools.get("dora_status")({}, call);
assert.equal(verifiedStatus.export.state, "verified");
const web = path.join(folder, exported.folder);
const manifest = JSON.parse(await readFile(path.join(web, "dora-web-manifest.json"), "utf8"));
assert.deepEqual(manifest.files.map((file) => file.path), ["init.lua"]);
assert.ok((await readFile(path.join(web, "index.html"), "utf8")).includes(storageId(folder)));
let entry = "index.html";
if (process.env.DORA_LEGACY_PLUGIN) {
  const legacy = await import(pathToFileURL(path.resolve(process.env.DORA_LEGACY_PLUGIN, "native/pack.mjs")));
  await legacy.packWeb({ folder, webPlayerDir: path.join(path.dirname(executable), "www/web-player") });
  entry = "player.html";
}

const server = createServer(async (req, res) => {
  if (req.url === "/favicon.ico") { res.writeHead(204).end(); return; }
  if (req.url === "/") { res.setHeader("Content-Type", "text/html"); res.end(`<style>html,body,iframe{margin:0;width:100%;height:100%;border:0;overflow:hidden}</style><iframe src="/game/${entry}"></iframe>`); return; }
  const relative = decodeURIComponent(new URL(req.url, "http://localhost").pathname).slice(6);
  const target = path.resolve(web, relative);
  if (!target.startsWith(`${web}${path.sep}`)) { res.writeHead(403).end(); return; }
  try {
    const data = await readFile(target);
    const mime = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm", ".json": "application/json" }[path.extname(target)] ?? "application/octet-stream";
    res.setHeader("Content-Type", mime); res.end(data);
  } catch { res.writeHead(404).end(); }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({ channel: "msedge", headless: true, args: ["--enable-unsafe-swiftshader"] });
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, hasTouch: true });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => { if (message.type() === "error") errors.push(`${message.text()} ${message.location().url}`); });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const frame = page.frames().find((f) => f.url().includes(`/game/${entry}`));
  assert.ok(frame);
  const ready = () => frame.waitForFunction(() => document.documentElement.dataset.doraState === "running", null, { timeout: 120000 });
  await ready();
  const waitValue = async (name, expected) => { await frame.waitForFunction(([name, expected]) => Number(Module.FS.readFile(`/user/${name}.txt`, { encoding: "utf8" })) === expected, [name, expected]); };
  const canvas = frame.locator("canvas");
  await canvas.click({ position: { x: 640, y: 360 } });
  await waitValue("taps", 1);
  await page.keyboard.press("a");
  await waitValue("keys", 1);
  await page.screenshot({ path: path.join(artifacts, "landscape.png") });
  await canvas.tap({ position: { x: 500, y: 300 } });
  await waitValue("taps", 2);
  await page.keyboard.press("b");
  await waitValue("keys", 2);
  await frame.evaluate(() => Module.doraSyncUserStorage());
  await tools.get("export_web")({}, call);
  entry = "index.html";
  await page.reload();
  const reloaded = page.frames().find((f) => f.url().includes("/game/index.html"));
  await reloaded.waitForFunction(() => document.documentElement.dataset.doraState === "running", null, { timeout: 120000 });
  assert.equal(await reloaded.evaluate(() => Number(Module.FS.readFile("/user/taps.txt", { encoding: "utf8" }))), 2);
  const waitOfficialValue = (name, expected) => reloaded.waitForFunction(([name, expected]) => Number(Module.FS.readFile(`/user/${name}.txt`, { encoding: "utf8" })) === expected, [name, expected]);
  const officialCanvas = reloaded.locator("canvas");
  await officialCanvas.click({ position: { x: 640, y: 360 } });
  await waitOfficialValue("taps", 3);
  await page.keyboard.press("c");
  await waitOfficialValue("keys", 1);
  await officialCanvas.tap({ position: { x: 500, y: 300 } });
  await waitOfficialValue("taps", 4);
  await page.keyboard.press("d");
  await waitOfficialValue("keys", 2);
  await page.screenshot({ path: path.join(artifacts, "official-after-reload.png") });
  for (const [name, width, height] of [["portrait", 390, 844], ["wide", 1600, 600]]) {
    await page.setViewportSize({ width, height });
    await reloaded.waitForFunction(([width, height]) => Math.abs(Module.canvas.width / Module.canvas.height - width / height) < 0.03, [width, height]);
    await page.screenshot({ path: path.join(artifacts, `${name}.png`) });
  }
  assert.deepEqual(errors, []);
  await assert.rejects(tools.get("export_web")({}, { ...call, signal: AbortSignal.abort() }));
  const cancelledStatus = await tools.get("dora_status")({}, call);
  assert.equal(cancelledStatus.export.state, "unknown");
  await writeFile(path.join(artifacts, "result.json"), JSON.stringify({ status, verifiedStatus, cancelledStatus, exported, manifest, legacySaveMigration: Boolean(process.env.DORA_LEGACY_PLUGIN), checks: ["project buildWeb", "export_web", "Chinese and space project path", "export verification after success and cancellation", "file exclusions", "official player mouse", "official player keyboard", "official player touch and focus", "saved data after re-export and reload", "portrait resize", "wide resize"], errors }, null, 2));
  console.log(`PASS: official export, runtime, input, persistence and resizing. Evidence: ${artifacts}`);
  if (process.env.DORA_TEST_WEB_IDE) {
    const ide = await browser.newPage();
    const port = Number(process.env.DORA_PORT ?? 8866);
    await ide.addInitScript((port) => {
      const WebSocketClass = window.WebSocket;
      window.WebSocket = class extends WebSocketClass {
        constructor(url, protocols) { super(String(url).replace(":8868", `:${port + 2}`), protocols); }
      };
    }, port);
    await ide.goto(`http://127.0.0.1:${port}/`, { waitUntil: "domcontentloaded" });
    await ide.waitForFunction(async () => {
      const status = await (await fetch("/status", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).json();
      return status.typescriptCompiler?.webIDEReady === true;
    }, null, { timeout: 120000 });
  }
  // Compile a real TypeScript project with the same service, then export its Lua.

  const tsFolder = path.join(artifacts, "typescript");
  await mkdir(tsFolder);
  await writeFile(path.join(tsFolder, "init.ts"), 'import { Node, Director } from "Dora";\nNode().addTo(Director.entry);\n');
  const tsTools = new Map();
  activate({ project: { folder: tsFolder }, dataFolder: path.join(artifacts, "ts-plugin-data"), registerTool: (name, handler) => tsTools.set(name, handler), registerProjectType() {}, registerCommand() {} });
  await tsTools.get("dora_ts_install")({}, call);
  await tsTools.get("dora_build")({}, call);
  assert.ok((await readFile(path.join(tsFolder, "init.lua"), "utf8")).length > 0);
  const tsExport = await tsTools.get("export_web")({}, call);
  const tsManifest = JSON.parse(await readFile(path.join(tsFolder, tsExport.folder, "dora-web-manifest.json"), "utf8"));
  assert.deepEqual(tsManifest.files.map((file) => file.path), ["init.lua"]);
  await writeFile(path.join(artifacts, "typescript-result.json"), JSON.stringify(tsExport, null, 2));
  console.log("PASS: real Dora TypeScript install, compilation and official export.");
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}

