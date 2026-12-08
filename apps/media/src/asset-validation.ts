import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { constants, copyFile, lstat, open, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import { z } from "zod";
import { nativeValidationEvidenceSchema, type NativeValidationEvidence } from "@narriflow/validators/native-validation";
import { createWorkerProcessModule } from "./worker-process";

const filePath = z.string().min(1).max(2048).refine(value => isAbsolute(value) && !value.includes("\0"));
/**
 * `visual`: a generated image, stored as the provider returned it. `thumbnail`: one frame of a project video at
 * `sourceTimeMs`, written as JPEG. Asset Library uploads never come here: the browser reads them and the API checks
 * them at `complete`.
 */
export const assetValidationCommandSchema = z.strictObject({
  kind: z.enum(["visual", "thumbnail"]), sourcePath: filePath, outputPath: filePath,
  expected: z.strictObject({
    contentType: z.string().min(1).max(128), byteLength: z.number().int().positive().max(10 * 1024 ** 3), sha256: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  sourceTimeMs: z.number().int().nonnegative().max(86_400_000).optional(),
}).refine(value => (value.kind === "thumbnail") === (value.sourceTimeMs !== undefined) && (value.kind === "thumbnail" || value.expected.byteLength <= 2 * 1024 ** 3));

async function digest(path: string, signal: AbortSignal) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk);
  return hash.digest("hex");
}

/** The image type the leading bytes name, before any decoder reads the file. */
async function sniffImageType(path: string) {
  const handle = await open(path, "r");
  const head = Buffer.alloc(12);
  try { await handle.read(head, 0, head.length, 0); } finally { await handle.close(); }
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
  if (head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

async function inspectImage(path: string) {
  const { default: sharp } = await import("sharp");
  const image = sharp(path, { failOn: "warning", limitInputPixels: 40_000_000, sequentialRead: true });
  const metadata = await image.metadata();
  // metadata() alone can accept truncated pixel payloads. Decode every pixel
  // before admitting the original bytes, within the fixed image pixel ceiling.
  await image.stats();
  const contentType = metadata.format === "png" ? "image/png" : metadata.format === "jpeg" ? "image/jpeg" : metadata.format === "webp" ? "image/webp" : null;
  // The upright size: sharp swaps the sides for EXIF orientations 5 to 8.
  const { width, height } = metadata.autoOrient ?? metadata;
  if (!contentType || !width || !height || width < 2 || height < 2 || (metadata.pages ?? 1) !== 1) throw new Error("visual_asset_probe_failed");
  return { contentType, mediaKind: "image" as const, width, height, durationSec: null };
}

async function resolveOutput(path: string) { return `${await realpath(dirname(path))}/${path.split("/").at(-1)}`; }

/** Local immutable inputs only. The wrapper owns transfer, execution authority,
 * process-start charging, container limits and the absolute process deadline. */
export async function validateNativeAsset(raw: unknown, signal: AbortSignal): Promise<NativeValidationEvidence> {
  const input = assetValidationCommandSchema.parse(raw);
  signal.throwIfAborted();
  const sourcePath = await realpath(input.sourcePath);
  const outputPath = await resolveOutput(input.outputPath);
  if ((await lstat(input.sourcePath)).isSymbolicLink() || sourcePath === outputPath) throw new Error("asset_validation_path_invalid");
  const source = await stat(sourcePath);
  if (!source.isFile() || source.size !== input.expected.byteLength) throw new Error("asset_validation_size_mismatch");
  const sha256 = await digest(sourcePath, signal);
  if (sha256 !== input.expected.sha256) throw new Error("asset_validation_fingerprint_mismatch");
  if (input.kind === "thumbnail") {
    await createWorkerProcessModule().execute({ command: "ffmpeg", signal, deadlineMs: 60_000, maxStdoutBytes: 1024,
      args: ["-hide_banner", "-loglevel", "error", "-nostdin", "-max_alloc", "268435456", "-protocol_whitelist", "file,pipe", "-ss", (input.sourceTimeMs! / 1000).toFixed(3), "-f", "mov", "-i", sourcePath, "-frames:v", "1", "-threads", "2", "-f", "image2", "-vcodec", "mjpeg", "-n", input.outputPath] });
    const inspected = await inspectImage(input.outputPath);
    const output = await stat(input.outputPath);
    return nativeValidationEvidenceSchema.parse({ kind: "thumbnail", sha256: await digest(input.outputPath, signal), byteLength: output.size, ...inspected });
  }
  // A generated image must carry its declared signature before any decoder sees it, and is stored unchanged.
  const sniffed = await sniffImageType(sourcePath);
  if (sniffed === null) throw new Error("visual_asset_probe_failed");
  if (sniffed !== input.expected.contentType) throw new Error("visual_asset_mime_mismatch");
  const inspected = await inspectImage(sourcePath);
  if (inspected.contentType !== sniffed) throw new Error("visual_asset_mime_mismatch");
  const evidence = nativeValidationEvidenceSchema.parse({ kind: "visual", sha256, byteLength: source.size, ...inspected, converted: false });
  signal.throwIfAborted();
  await copyFile(sourcePath, input.outputPath, constants.COPYFILE_EXCL);
  if (await digest(input.outputPath, signal) !== sha256) throw new Error("asset_validation_fingerprint_mismatch");
  return evidence;
}
