import { build } from "esbuild";
import { readFile, writeFile } from "node:fs/promises";
await build({ stdin: { contents: 'module.exports = require("yauzl");', resolveDir: process.cwd() }, bundle: true, platform: "node", format: "cjs", minify: true, outfile: "native/vendor/zip.cjs" });
await writeFile("native/vendor/LICENSE-zip.txt", (await Promise.all(["yauzl", "pend"].map(async (name) => `${name}\n${await readFile(`node_modules/${name}/LICENSE`, "utf8")}\n`))).join("\n"));
