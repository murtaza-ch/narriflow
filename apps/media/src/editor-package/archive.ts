import { createReadStream, createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import archiver from "archiver";
import { tooLarge } from "./limits";

/**
 * Packs `files` under one folder. Media is already compressed, so it is only stored. Each file is deleted once it is
 * in the ZIP, so the package never needs its size twice on disk.
 */
export async function writePackageArchive(input: {
  readonly directory: string;
  readonly folder: string;
  readonly files: readonly string[];
  readonly outputPath: string;
  readonly maxBytes: number;
  readonly signal?: AbortSignal;
  readonly onFile?: (packed: number) => void;
}): Promise<void> {
  const archive = archiver("zip", { store: true });
  let bytes = 0;
  const limit = new Transform({
    transform(chunk, _encoding, done) {
      bytes += chunk.length;
      done(bytes > input.maxBytes ? tooLarge() : null, chunk);
    },
  });
  const written = pipeline(archive, limit, createWriteStream(input.outputPath, { flags: "wx" }), { signal: input.signal });
  // It is awaited below; until then a failure must not count as unhandled.
  written.catch(() => {});
  try {
    for (const [index, name] of input.files.entries()) {
      const path = join(input.directory, name);
      const packed = new Promise<void>((resolve, reject) => {
        archive.once("entry", () => resolve());
        archive.append(createReadStream(path).once("error", reject), { name: `${input.folder}/${name}` });
      });
      await Promise.race([packed, written.then(() => { throw new Error("editor_package_archive_closed"); })]);
      await rm(path);
      input.onFile?.(index + 1);
    }
    await archive.finalize();
    await written;
  } catch (error) {
    archive.abort();
    // An aborted archive does not always end its stream, and the pipeline would wait for it.
    limit.destroy();
    await written.catch(() => {});
    throw error;
  }
}
