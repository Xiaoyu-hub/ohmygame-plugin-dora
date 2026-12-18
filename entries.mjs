// The sandboxed catalog delegates local-installation access to a declared helper.
// OhMyGame owns process cancellation and terminates the helper's process tree.
import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import specs from "./native/catalog.json" with { type: "json" };

const worker = fileURLToPath(new URL("./native/worker.mjs", import.meta.url));
let queue = Promise.resolve();

async function invoke(spec, input, host) {
  const resultFile = path.join(host.data, `result-${randomUUID()}.json`);
  try {
    const executable = await host.which("dora");
    const result = await host.run("runtime", [worker, JSON.stringify({
      tool: spec.legacy, input, project: host.project, data: host.data,
      executable, resultFile,
    })], { timeoutMs: spec.timeoutMs, progress: true });
    if (result.exitCode !== 0) throw new Error(`Dora helper failed: ${result.output.slice(-2000)}`);
    const response = JSON.parse(await readFile(resultFile, "utf8"));
    if (response.error) throw new Error(response.error);
    return { text: JSON.stringify(response.data), data: response.data };
  } finally {
    await rm(resultFile, { force: true });
  }
}

export default specs.map(({ legacy, timeoutMs, ...spec }) => ({
  ...spec,
  async run(input, host) {
    // Preview builds and agent exports share the same project output.
    const turn = queue.catch(() => {}).then(() => invoke({ legacy, timeoutMs }, input, host));
    queue = turn;
    return turn;
  },
}));
