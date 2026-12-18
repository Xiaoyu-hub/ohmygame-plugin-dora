import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import entries from "../entries.mjs";

test("catalog uses host programs, transports large results and cleans failures", async () => {
  const data = await mkdtemp(path.join(os.tmpdir(), "dora-entries-"));
  const executable = "D:/Dora with spaces/Dora.exe";
  let fail = false;
  let seen;
  const host = {
    data, project: path.join(data, "中文 game"),
    which: async (program) => { assert.equal(program, "dora"); return executable; },
    run: async (program, args, options) => {
      assert.equal(program, "runtime");
      assert.ok(args[0].endsWith("worker.mjs"));
      assert.equal(options.timeoutMs, 60_000);
      seen = JSON.parse(args[1]);
      await writeFile(seen.resultFile, JSON.stringify(fail
        ? { error: "DORA_SERVICE_UNAVAILABLE: Open Dora" }
        : { data: { log: "x".repeat(200_000) } }));
      return { exitCode: 0, output: "" };
    },
  };
  try {
    const log = entries.find((entry) => entry.name === "log");
    const result = await log.run({ count: 200 }, host);
    assert.equal(result.data.log.length, 200_000);
    assert.equal(seen.executable, executable);
    assert.equal(seen.project, host.project);
    assert.equal(seen.tool, "dora_log");
    await assert.rejects(readFile(seen.resultFile), { code: "ENOENT" });
    fail = true;
    await assert.rejects(log.run({}, host), /DORA_SERVICE_UNAVAILABLE/);
    await assert.rejects(readFile(seen.resultFile), { code: "ENOENT" });
  } finally {
    await rm(data, { recursive: true, force: true });
  }
});

test("preview and agent export calls take turns, including after a failure", async () => {
  const data = await mkdtemp(path.join(os.tmpdir(), "dora-queue-"));
  let active = 0;
  let calls = 0;
  const host = {
    data, project: data, which: async () => null,
    run: async (_program, args) => {
      assert.equal(++active, 1);
      const request = JSON.parse(args[1]);
      await new Promise((resolve) => setTimeout(resolve, 20));
      await writeFile(request.resultFile, JSON.stringify(++calls === 1
        ? { error: "Failed export" } : { data: { ok: true } }));
      active--;
      return { exitCode: 0 };
    },
  };
  try {
    const build = entries.find((entry) => entry.name === "export_web");
    const results = await Promise.allSettled([build.run({}, host), build.run({}, host)]);
    assert.equal(results[0].status, "rejected");
    assert.equal(results[1].value.data.ok, true);
    assert.equal(calls, 2);
  } finally {
    await rm(data, { recursive: true, force: true });
  }
});
