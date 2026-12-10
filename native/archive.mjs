// Stream a local engine export into a fresh directory, without trusting ZIP paths.
import { createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { crc32 } from "node:zlib";
import zip from "./vendor/zip.cjs";
import { coded } from "./dora.mjs";
import { safeRelativePath } from "./project-files.mjs";

export async function extractExport(archive, destination, signal) {
  const reader = await new Promise((resolve, reject) => zip.open(archive, { lazyEntries: true, strictFileNames: true, validateEntrySizes: true }, (error, value) => error ? reject(error) : resolve(value)));
  const names = new Set();
  let total = 0;
  let count = 0;
  try {
    // Read one entry at a time so large runtimes do not accumulate in memory.
    for (;;) {
      if (signal?.aborted) throw new Error("Stopped");
      const entry = await new Promise((resolve, reject) => {
        const cleanup = () => { reader.off("entry", found); reader.off("end", end); reader.off("error", rejectEntry); };
        const found = (value) => { cleanup(); resolve(value); };
        const end = () => { cleanup(); resolve(null); };
        const rejectEntry = (error) => { cleanup(); reject(error); };
        reader.once("entry", found); reader.once("end", end); reader.once("error", rejectEntry);
        reader.readEntry();
      });
      if (!entry) break;
      const directory = entry.fileName.endsWith("/");
      const relative = directory ? entry.fileName.slice(0, -1) : entry.fileName;
      safeRelativePath(relative);
      const kind = (entry.externalFileAttributes >>> 16) & 0xf000;
      if (kind && kind !== (directory ? 0x4000 : 0x8000)) throw coded("DORA_EXPORT_INVALID", "Export ZIP contains a link or special file.");
      const key = relative.toLowerCase();
      if (names.has(key)) throw coded("DORA_EXPORT_INVALID", `Duplicate export path: ${relative}`);
      names.add(key);
      total += entry.uncompressedSize;
      if (++count > 8192 || entry.uncompressedSize > 256 * 1024 * 1024 || total > 1024 * 1024 * 1024) throw coded("DORA_EXPORT_INVALID", "Export ZIP exceeds the extraction limits.");
      const target = path.join(destination, relative);
      if (directory) { await mkdir(target, { recursive: true }); continue; }
      await mkdir(path.dirname(target), { recursive: true });
      const stream = await new Promise((resolve, reject) => reader.openReadStream(entry, (error, value) => error ? reject(error) : resolve(value)));
      let checksum = 0;
      const check = new Transform({ transform(chunk, encoding, done) { checksum = crc32(chunk, checksum); done(null, chunk); } });
      await pipeline(stream, check, createWriteStream(target, { flags: "wx" }), { signal });
      if (checksum !== entry.crc32) throw coded("DORA_EXPORT_INVALID", `Export CRC mismatch: ${relative}`);
    }
  } finally {
    reader.close();
  }
}
