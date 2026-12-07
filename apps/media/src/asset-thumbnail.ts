import { VALIDATION_THUMBNAIL_MAX_BYTES, VALIDATION_THUMBNAIL_MAX_SIDE } from "@narriflow/validators/native-validation";
import { createWorkerProcessModule, type WorkerProcessModule } from "./worker-process";

export type ThumbnailSource =
  /** A still image file; EXIF orientation is applied. */
  | { kind: "image"; path: string }
  /** Decoded RGBA pixels (a GIF frame drawn by the shared decoder). */
  | { kind: "rgba"; data: Uint8Array; width: number; height: number }
  /** The frame at `timeSec`, autorotated and at its displayed (square-pixel) shape. */
  | { kind: "video"; path: string; timeSec: number; signal: AbortSignal; process?: WorkerProcessModule };

export interface Thumbnail { data: Buffer; width: number; height: number }

/** Lower the quality in steps until the tile fits; 480 px WebP fits long before the last step. */
const QUALITY_STEPS = [80, 65, 50, 35, 20, 5] as const;
const MAX_FRAME_PNG_BYTES = 8 * 1024 * 1024;

async function videoFrame(source: Extract<ThumbnailSource, { kind: "video" }>) {
  const process = source.process ?? createWorkerProcessModule();
  const side = VALIDATION_THUMBNAIL_MAX_SIDE;
  let frame: Buffer;
  try {
    // FFmpeg autorotates by default. The first scale applies the sample aspect
    // ratio (an unknown ratio counts as 1), the second fits the tile without upscaling.
    frame = (await process.execute({ command: "ffmpeg", signal: source.signal, deadlineMs: 30_000, captureStdout: true, maxStdoutBytes: MAX_FRAME_PNG_BYTES,
      args: ["-hide_banner", "-loglevel", "error", "-nostdin", "-max_alloc", "268435456", "-protocol_whitelist", "file,pipe",
        "-ss", source.timeSec.toFixed(3), "-f", "mov", "-i", source.path, "-map", "0:v:0", "-frames:v", "1", "-threads", "2",
        "-vf", `scale=trunc(iw*sar):ih,setsar=1,scale='min(${side},iw)':'min(${side},ih)':force_original_aspect_ratio=decrease`,
        "-f", "image2pipe", "-c:v", "png", "pipe:1"] })).stdout;
  } catch (error) {
    // Only FFmpeg refusing the file means the frame cannot be decoded; a deadline or a missing binary stays itself.
    if (source.signal.aborted || (error instanceof Error && "code" in error && !["worker_command_failed", "worker_command_input_invalid"].includes(String(error.code)))) throw error;
    throw new Error("visual_asset_probe_failed");
  }
  if (frame.length === 0) throw new Error("visual_asset_probe_failed");
  return frame;
}

/** A WebP tile, alpha kept, upright, at most 480 px on its long side and 262144 bytes. */
export async function makeThumbnail(source: ThumbnailSource): Promise<Thumbnail> {
  const { default: sharp } = await import("sharp");
  const input = source.kind === "rgba"
    ? sharp(source.data, { raw: { width: source.width, height: source.height, channels: 4 }, limitInputPixels: 40_000_000 })
    : sharp(source.kind === "image" ? source.path : await videoFrame(source), { failOn: "warning", limitInputPixels: 40_000_000, autoOrient: true });
  let pixels: { data: Buffer; info: { width: number; height: number; channels: number } };
  try {
    pixels = await input.resize(VALIDATION_THUMBNAIL_MAX_SIDE, VALIDATION_THUMBNAIL_MAX_SIDE, { fit: "inside", withoutEnlargement: true })
      .raw().toBuffer({ resolveWithObject: true });
  } catch { throw new Error("visual_asset_probe_failed"); }
  const { width, height, channels } = pixels.info;
  for (const quality of QUALITY_STEPS) {
    const data = await sharp(pixels.data, { raw: { width, height, channels: channels as 1 | 2 | 3 | 4 } })
      .webp({ quality, alphaQuality: quality, effort: 4 }).toBuffer();
    if (data.length <= VALIDATION_THUMBNAIL_MAX_BYTES) return { data, width, height };
  }
  throw new Error("visual_asset_probe_failed");
}
