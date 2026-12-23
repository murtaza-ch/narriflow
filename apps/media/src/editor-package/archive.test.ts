import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writePackageArchive } from "./archive";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "package-archive-"));
  await mkdir(join(root, "in/media"), { recursive: true });
  await writeFile(join(root, "in/a.txt"), "first");
  await writeFile(join(root, "in/media/b.mov"), "x".repeat(200_000));
});
afterEach(() => rm(root, { recursive: true, force: true }));
const pack = (options: Partial<Parameters<typeof writePackageArchive>[0]> = {}) => writePackageArchive({ directory: join(root, "in"), folder: "कैसे 🚀", files: ["a.txt", "media/b.mov"], outputPath: join(root, "out.zip"), maxBytes: 1_000_000, ...options });

test("the ZIP stores every file under one folder and frees each one", async () => {
  const packed: number[] = [];
  await pack({ onFile: (count) => packed.push(count) });
  expect(packed).toEqual([1, 2]);
  expect(await readdir(join(root, "in/media"))).toEqual([]);
  const unzipped = spawnSync("python3", ["-c", "import sys,zipfile,json; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(json.dumps([[i.filename,i.file_size,i.compress_type] for i in z.infolist()]))", join(root, "out.zip")]);
  expect(JSON.parse(unzipped.stdout.toString())).toEqual([["कैसे 🚀/a.txt", 5, 0], ["कैसे 🚀/media/b.mov", 200_000, 0]]);
  expect((await readFile(join(root, "out.zip"))).length).toBeGreaterThan(200_000);
});

test("a package over the limit fails for good", async () => {
  expect(await pack({ maxBytes: 1000 }).then(() => null, (error: unknown) => error)).toMatchObject({ code: "editor_package_too_large", disposition: "permanent" });
});

test("a missing file or a stopped render fails instead of leaving a gap", async () => {
  expect(await pack({ files: ["a.txt", "gone.mov"] }).then(() => null, (error: unknown) => error)).toMatchObject({ code: "ENOENT" });
  const stopped = AbortSignal.abort(new Error("stopped"));
  expect(await pack({ files: ["media/b.mov"], outputPath: join(root, "second.zip"), signal: stopped }).then(() => "finished", () => "failed")).toBe("failed");
});
