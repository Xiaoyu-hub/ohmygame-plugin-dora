// Runs through the manifest's @node program, outside the plugin sandbox:
// Dora's installation and temporary export archives live outside the project.
import { mkdir, writeFile } from "node:fs/promises";
import { activate } from "./index.mjs";
import { errorMessage } from "./dora.mjs";

const request = JSON.parse(process.argv[2]);
const handlers = new Map();
activate({
  project: request.project ? { folder: request.project } : undefined,
  dataFolder: request.data,
  registerTool: (name, handler) => handlers.set(name, handler),
  registerProjectType() {},
  registerCommand() {},
});
let response;
try {
  if (!handlers.has(request.tool)) throw new Error("Unknown Dora command");
  // Applying executable paths belongs to the host's program settings. Never
  // bypass that explicit user choice through a legacy agent tool argument.
  if (request.tool === "dora_locate" && (request.input.apply || request.input.forget)) {
    throw new Error("Use omg plugin program dora dora <path> to configure Dora.");
  }
  const data = await handlers.get(request.tool)(request.input, {
    configuration: {
      doraPath: request.executable ?? "",
      includeGodotRuntime: request.input.includeGodotRuntime === true,
    },
    progress: (message) => process.stdout.write(`${message}\n`),
  });
  if (request.tool === "dora_status") {
    for (const problem of data.problems ?? []) {
      if (problem.code === "DORA_EXPORT_UNVERIFIED") {
        problem.message = "Status uses a fresh helper and has no export evidence. A successful dora_export_web (omg dora export) result verifies an actual build; later status calls still report unknown.";
      }
    }
  }
  response = { data };
} catch (cause) {
  response = { error: `${cause.code ? `${cause.code}: ` : ""}${errorMessage(cause)}` };
}
await mkdir(request.data, { recursive: true });
await writeFile(request.resultFile, JSON.stringify(response));
