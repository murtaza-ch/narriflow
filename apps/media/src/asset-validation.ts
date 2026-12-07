import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { constants, copyFile, lstat, open, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import { z } from "zod";
import { AnimatedImageError, assertAnimatedImageLimits, openAnimatedImage, type AnimatedImage } from "@narriflow/composition-plan/animated-image";
import { nativeValidationEvidenceSchema, type NativeValidationEvidence } from "@narriflow/validators/native-validation";
import { convertStillGif, convertSvgToPng } from "./asset-conversion";
import { makeThumbnail, type Thumbnail } from "./asset-thumbnail";
import { parseBrandFont } from "./brand-font-parser";
import { SVG_MAX_BYTES } from "./svg-policy";
import { createWorkerProcessModule, type WorkerProcessModule } from "./worker-process";

const filePath = z.string().min(1).max(2048).refine(value => isAbsolute(value) && !value.includes("\0"));
export const assetValidationCommandSchema = z.strictObject({
  kind: z.enum(["font", "visual", "audio", "thumbnail"]), sourcePath: filePath, outputPath: filePath,
  /** Where a visual job writes its library tile. Absent when the caller wants none (generated images). */
  thumbnailPath: filePath.optional(),
  expected: z.strictObject({
    contentType: z.string().min(1).max(128), byteLength: z.number().int().positive().max(10 * 1024 ** 3), sha256: z.string().regex(/^[a-f0-9]{64}$/),
    /** `storedContentTypesFor(contentType)`, carried by the signed command for visual and audio jobs. */
    storedContentTypes: z.array(z.string().min(1).max(128)).min(1).max(4).optional(),
  }),
  sourceTimeMs: z.number().int().nonnegative().max(86_400_000).optional(),
}).refine(value => (value.kind === "thumbnail") === (value.sourceTimeMs !== undefined) && (value.kind === "thumbnail" || value.expected.byteLength <= 2 * 1024 ** 3)
  && (value.thumbnailPath === undefined || value.kind === "visual"));

const PROBE_SAFETY = ["-v", "error", "-max_alloc", "268435456", "-protocol_whitelist", "file", "-probesize", "33554432", "-analyzeduration", "20000000"] as const;

async function digest(path: string, signal: AbortSignal) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk);
  return hash.digest("hex");
}

/** `ASSET_LIBRARY_GIF_MAX_BYTES` in `@narriflow/validators` pricing. */
const GIF_MAX_BYTES = 50 * 1024 ** 2;

/** The image type the leading bytes name, before any decoder reads the file. An SVG has no signature and is never sniffed. */
async function sniffImageType(path: string) {
  const handle = await open(path, "r");
  const head = Buffer.alloc(12);
  try { await handle.read(head, 0, head.length, 0); } finally { await handle.close(); }
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
  if (["GIF87a", "GIF89a"].includes(head.toString("latin1", 0, 6))) return "image/gif";
  if (head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

function thumbnailFacts(thumbnail: Thumbnail | undefined) {
  return thumbnail && { thumbnail: { sha256: createHash("sha256").update(thumbnail.data).digest("hex"), byteLength: thumbnail.data.length, width: thumbnail.width, height: thumbnail.height } };
}

/** A GIF the shared decoder can open, or `visual_asset_probe_failed`; an animated one must also be inside the limits. */
function openGif(bytes: Uint8Array): AnimatedImage | undefined {
  let image: AnimatedImage;
  try { image = openAnimatedImage(bytes); }
  catch (error) { if (error instanceof AnimatedImageError) throw new Error("visual_asset_probe_failed"); throw error; }
  if (image.info.frameCount < 2) return undefined;
  // Images must be at least 2 px a side (plan D3), animated ones too.
  if (image.info.width < 2 || image.info.height < 2) throw new Error("visual_asset_probe_failed");
  try { assertAnimatedImageLimits(image.info); }
  catch (error) { if (error instanceof AnimatedImageError) throw new Error("visual_asset_gif_unsupported"); throw error; }
  return image;
}

/**
 * Decodes every frame once, in order, and keeps only the first. This is the decoder's tolerant decode (damaged
 * LZW data is allowed, plan D3), so it proves the structure and every frame's pixels can be drawn, not that the
 * pixel streams are intact. An exception from any frame is `visual_asset_probe_failed`.
 */
function decodeEveryFrame(image: AnimatedImage) {
  const started = performance.now();
  let firstFrame: Buffer | undefined;
  try {
    for (let index = 0; index < image.info.frameCount; index += 1) {
      const frame = image.frame(index);
      if (index === 0) firstFrame = Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength);
    }
  } catch { throw new Error("visual_asset_probe_failed"); }
  return { firstFrame: firstFrame!, decodeMs: Math.round(performance.now() - started) };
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

/** ffprobe JSON, or `failure` when it cannot read the file. Cancellation and deadlines pass through. */
async function probe(process: WorkerProcessModule, signal: AbortSignal, args: string[], failure: string) {
  try {
    const output = await process.execute({ command: "ffprobe", signal, deadlineMs: 20_000, captureStdout: true, maxStdoutBytes: 64 * 1024, args: [...PROBE_SAFETY, ...args] });
    return JSON.parse(output.stdout.toString("utf8")) as unknown;
  } catch (error) {
    if (signal.aborted || (error instanceof Error && "code" in error && !["worker_command_failed", "worker_command_input_invalid"].includes(String(error.code)))) throw error;
    throw new Error(failure);
  }
}

interface ProbedStream { codec_name?: string; width?: number; height?: number; duration?: string; sample_aspect_ratio?: string; side_data_list?: Array<{ rotation?: number }>; tags?: { rotate?: string } }
interface Probed { streams?: ProbedStream[]; format?: { format_name?: string; duration?: string; tags?: { major_brand?: string } } }

function positiveDuration(stream: ProbedStream | undefined, probed: Probed) {
  const duration = Number(stream?.duration ?? probed.format?.duration);
  return Number.isFinite(duration) && duration > 0 && duration <= 86400 ? duration : null;
}

/** The upright, square-pixel size both painters draw: the coded width times the sample aspect ratio,
 * rounded to an even number, then the sides swapped for a rotation of 90 or 270 degrees. */
export function displayedVideoSize(stream: Pick<ProbedStream, "width" | "height" | "sample_aspect_ratio" | "side_data_list" | "tags">) {
  const [num, den] = (stream.sample_aspect_ratio ?? "").split(":").map(Number);
  const ratio = num && den && Number.isFinite(num / den) ? num / den : 1;
  const width = 2 * Math.round(((stream.width ?? 0) * ratio) / 2), height = stream.height ?? 0;
  const matrix = stream.side_data_list?.find(entry => typeof entry.rotation === "number")?.rotation;
  const rotation = matrix ?? Number(stream.tags?.rotate ?? 0);
  const quarter = Number.isFinite(rotation) ? ((Math.round(rotation) % 360) + 360) % 360 : 0;
  return quarter === 90 || quarter === 270 ? { width: height, height: width } : { width, height };
}

async function inspectVideo(process: WorkerProcessModule, signal: AbortSignal, path: string, expectedType: string) {
  const probed = await probe(process, signal, ["-select_streams", "v:0",
    "-show_entries", "stream=codec_name,width,height,duration,sample_aspect_ratio:stream_side_data=rotation:stream_tags=rotate:format=format_name,duration:format_tags=major_brand",
    "-of", "json", "-f", "mov", path], "visual_asset_probe_failed") as Probed;
  const contentType = probed.format?.format_name?.split(",").some(value => value === "mov" || value === "mp4") ? probed.format.tags?.major_brand?.trim().toLowerCase() === "qt" ? "video/quicktime" : "video/mp4" : null;
  if (!contentType || contentType !== expectedType) throw new Error("visual_asset_mime_mismatch");
  const stream = probed.streams?.[0];
  if (!stream) throw new Error("visual_asset_probe_failed");
  if (stream.codec_name !== "h264" && stream.codec_name !== "hevc") throw new Error("visual_asset_codec_unsupported");
  const durationSec = positiveDuration(stream, probed);
  const size = displayedVideoSize(stream);
  if (durationSec === null || size.width < 2 || size.height < 2) throw new Error("visual_asset_probe_failed");
  return { contentType, mediaKind: "video" as const, ...size, durationSec };
}

const AUDIO_FAMILIES: Record<string, { formats: readonly string[]; codec: (name: string) => boolean }> = {
  "audio/mpeg": { formats: ["mp3"], codec: name => name === "mp3" },
  "audio/wav": { formats: ["wav"], codec: name => name.startsWith("pcm_") },
  "audio/x-wav": { formats: ["wav"], codec: name => name.startsWith("pcm_") },
  "audio/mp4": { formats: ["mov", "mp4", "m4a"], codec: name => name === "aac" || name === "alac" },
  "audio/x-m4a": { formats: ["mov", "mp4", "m4a"], codec: name => name === "aac" || name === "alac" },
};

async function inspectAudio(process: WorkerProcessModule, signal: AbortSignal, path: string, expectedType: string) {
  const family = AUDIO_FAMILIES[expectedType];
  if (!family) throw new Error("audio_asset_probe_failed");
  // No forced demuxer: the container must speak for itself. The whitelist keeps
  // playlist and concat demuxers from opening other files.
  const probed = await probe(process, signal, ["-format_whitelist", "mp3,wav,mov,mp4,m4a", "-select_streams", "a:0",
    "-show_entries", "stream=codec_name,duration:format=format_name,duration", "-of", "json", path], "audio_asset_probe_failed") as Probed;
  const stream = probed.streams?.[0];
  const formats = probed.format?.format_name?.split(",") ?? [];
  const declaredSec = positiveDuration(stream, probed);
  if (!stream?.codec_name || !family.formats.some(format => formats.includes(format)) || !family.codec(stream.codec_name) || declaredSec === null)
    throw new Error("audio_asset_probe_failed");
  // Headers can outlive the payload (a cut-short upload keeps its MP3 Xing frame or MP4 index), so the
  // whole stream is read back and the read-back length is the only duration reported. An MP3's
  // completeness is a physical frame walk; timing is never evidence of it.
  const readBackSec = await demuxedAudioSec(process, signal, path);
  if (expectedType === "audio/mpeg") await assertMp3Complete(path, signal);
  else if (declaredSec - readBackSec > AUDIO_CONTAINER_SLACK_SEC) throw new Error("audio_asset_probe_failed");
  return { contentType: expectedType, durationSec: readBackSec };
}

/** How far a WAV or MP4 container may claim more than its packets deliver (rounding, edit lists). */
const AUDIO_CONTAINER_SLACK_SEC = 0.1;

/** The end of the last audio packet, read with packet copy (no decode). A 2 GiB file demuxes in seconds. */
async function demuxedAudioSec(process: WorkerProcessModule, signal: AbortSignal, path: string) {
  let stdout: string;
  try {
    const output = await process.execute({ command: "ffmpeg", signal, deadlineMs: 45_000, captureStdout: true, maxStdoutBytes: 64 * 1024,
      args: ["-nostdin", "-hide_banner", "-nostats", "-progress", "pipe:1", "-stats_period", "3600", ...PROBE_SAFETY,
        "-format_whitelist", "mp3,wav,mov,mp4,m4a", "-i", path, "-map", "0:a:0", "-c", "copy", "-f", "null", "-"] });
    stdout = output.stdout.toString("utf8");
  } catch (error) {
    if (signal.aborted || (error instanceof Error && "code" in error && !["worker_command_failed", "worker_command_input_invalid"].includes(String(error.code)))) throw error;
    throw new Error("audio_asset_probe_failed");
  }
  const endUs = [...stdout.matchAll(/^out_time_us=(\d+)$/gm)].at(-1)?.[1];
  const endSec = endUs === undefined ? Number.NaN : Number(endUs) / 1_000_000;
  if (!Number.isFinite(endSec) || endSec <= 0) throw new Error("audio_asset_probe_failed");
  return endSec;
}

const MPEG1_L3_KBPS = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320] as const;
const MPEG2_L3_KBPS = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160] as const;
const MPEG_SAMPLE_RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] } as const;

interface Mp3FrameHeader { version: 0 | 2 | 3; rateIndex: number; mono: boolean; sampleRate: number; samplesPerFrame: number; frameBytes: number }

/** The Layer III frame header at `offset`, or null when those four bytes are no valid frame (free-format bitrate included). */
function decodeMp3FrameHeader(view: Uint8Array, offset: number): Mp3FrameHeader | null {
  if (offset + 4 > view.length || view[offset] !== 0xff || (view[offset + 1]! & 0xe0) !== 0xe0) return null;
  const version = (view[offset + 1]! >> 3) & 3, layer = (view[offset + 1]! >> 1) & 3;
  const bitrateIndex = view[offset + 2]! >> 4, rateIndex = (view[offset + 2]! >> 2) & 3;
  if (version === 1 || layer !== 1 || bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return null;
  const mpeg1 = version === 3;
  const sampleRate = MPEG_SAMPLE_RATES[version as 0 | 2 | 3][rateIndex]!;
  const kbps = (mpeg1 ? MPEG1_L3_KBPS : MPEG2_L3_KBPS)[bitrateIndex]!;
  const samplesPerFrame = mpeg1 ? 1152 : 576;
  const frameBytes = Math.floor(((samplesPerFrame / 8) * kbps * 1000) / sampleRate) + ((view[offset + 2]! >> 1) & 1);
  return { version: version as 0 | 2 | 3, rateIndex, mono: (view[offset + 3]! >> 6) === 3, sampleRate, samplesPerFrame, frameBytes };
}

/** What the first MPEG Layer III frame says about the stream. `offset` is relative to the window passed in. */
export interface Mp3Header {
  offset: number;
  frameBytes: number;
  samplesPerFrame: number;
  sampleRate: number;
  /** The frame carries a Xing, Info or VBRI header: it holds no audio and is not an audio frame. */
  metadataFrame: boolean;
  declaredFrames: number | null;
  declaredBytes: number | null;
  /**
   * A Xing or Info header whose LAME extension names an encoder this module has measured: only then is
   * the counting convention known and the declared counts evidence of completeness.
   */
  countsTrusted: boolean;
}

/** Encoder strings whose Xing/Info counts were measured against real output (FFmpeg's libmp3lame and MP3 muxer, standalone LAME). */
const KNOWN_ENCODER_PREFIXES = ["LAME", "Lavc", "Lavf"];

/**
 * Reads the first valid MPEG Layer III frame header in `window` (the bytes after any ID3v2 tag) and
 * the Xing, Info or VBRI counts at their format-defined places: Xing and Info right after the side
 * information (frame start + 4 + 32/17/9 bytes), VBRI at frame start + 36. The same four letters
 * anywhere else are ordinary payload and are ignored.
 */
export function parseMp3Header(window: Uint8Array): Mp3Header | null {
  const view = Buffer.from(window.buffer, window.byteOffset, window.byteLength);
  for (let offset = 0; offset + 4 <= view.length; offset += 1) {
    const frame = decodeMp3FrameHeader(view, offset);
    if (!frame) continue;
    const mpeg1 = frame.version === 3;
    const sideInfo = mpeg1 ? (frame.mono ? 17 : 32) : frame.mono ? 9 : 17;
    const header: Mp3Header = { offset, frameBytes: frame.frameBytes, samplesPerFrame: frame.samplesPerFrame, sampleRate: frame.sampleRate, metadataFrame: false, declaredFrames: null, declaredBytes: null, countsTrusted: false };
    const xing = offset + 4 + sideInfo, vbri = offset + 36;
    const tag = (at: number) => view.length >= at + 4 ? view.toString("latin1", at, at + 4) : "";
    if (tag(xing) === "Xing" || tag(xing) === "Info") {
      header.metadataFrame = true;
      const flags = xing + 7 < view.length ? view[xing + 7]! : 0;
      let cursor = xing + 8;
      if (flags & 1 && cursor + 4 <= view.length) { header.declaredFrames = view.readUInt32BE(cursor); cursor += 4; } else if (flags & 1) cursor = view.length;
      if (flags & 2 && cursor + 4 <= view.length) header.declaredBytes = view.readUInt32BE(cursor);
      // The 9-byte LAME encoder string follows the fields the flags announce: counts, 100-byte TOC, quality.
      const encoder = xing + 8 + (flags & 1 ? 4 : 0) + (flags & 2 ? 4 : 0) + (flags & 4 ? 100 : 0) + (flags & 8 ? 4 : 0);
      header.countsTrusted = encoder + 9 <= view.length && KNOWN_ENCODER_PREFIXES.some(prefix => view.toString("latin1", encoder, encoder + 4) === prefix);
    } else if (tag(vbri) === "VBRI" && vbri + 18 <= view.length) {
      header.metadataFrame = true;
      header.declaredBytes = view.readUInt32BE(vbri + 10);
      header.declaredFrames = view.readUInt32BE(vbri + 14);
    }
    // A flag-present zero is a declaration and is compared like any other; null means the flag is absent.
    return header;
  }
  return null;
}

/** Random-access bytes of an MP3 file: a file handle in production, a buffer in tests. */
export interface Mp3Source { size: number; read(offset: number, length: number): Promise<Uint8Array> }

const MP3_WALK_CHUNK_BYTES = 1024 ** 2;
const MP3_FAILED = "audio_asset_probe_failed";

/**
 * The span of audio frames: after a leading ID3v2 tag (declared size, plus its footer when flagged) up
 * to the end, less trailing ID3v1, APEv2 and Lyrics3v2 blocks in whatever order they sit. A block that
 * does not match its own marker is not stripped, so the frame walk then refuses the file.
 */
async function mp3AudioRegion(source: Mp3Source) {
  const text = async (offset: number, length: number) => Buffer.from(await source.read(offset, length));
  let start = 0, end = source.size;
  const head = await text(0, 10);
  if (head.length === 10 && head.toString("latin1", 0, 3) === "ID3" && head.subarray(6, 10).every(byte => byte < 0x80))
    start = 10 + ((head[6]! << 21) | (head[7]! << 14) | (head[8]! << 7) | head[9]!) + (head[5]! & 0x10 ? 10 : 0);
  if (start > end) throw new Error(MP3_FAILED);
  const stripped = { id3v1: false, ape: false, lyrics: false };
  for (let again = true; again;) {
    again = false;
    if (!stripped.id3v1 && end - start >= 128 && (await text(end - 128, 3)).toString("latin1") === "TAG") { end -= 128; stripped.id3v1 = again = true; continue; }
    if (!stripped.ape && end - start >= 32) {
      const footer = await text(end - 32, 32);
      if (footer.toString("latin1", 0, 8) === "APETAGEX") {
        // The declared size covers the items and this footer; a header (flag bit 31) sits in front of both.
        const total = footer.readUInt32LE(12) + (footer.readUInt32LE(20) & 0x80000000 ? 32 : 0);
        if (total < 32 || total > end - start) throw new Error(MP3_FAILED);
        end -= total; stripped.ape = again = true; continue;
      }
    }
    if (!stripped.lyrics && end - start >= 15) {
      // Lyrics3v2 ends "<6 digits>LYRICS200"; the digits count everything from LYRICSBEGIN up to themselves.
      const tail = await text(end - 15, 15);
      const size = tail.toString("latin1", 0, 6), total = Number(size) + 15;
      if (tail.toString("latin1", 6) === "LYRICS200" && /^\d{6}$/.test(size) && total <= end - start
        && (await text(end - total, 11)).toString("latin1") === "LYRICSBEGIN") { end -= total; stripped.lyrics = again = true; }
    }
  }
  return { start, end };
}

/**
 * Walks an MP3 frame by frame and refuses any file whose payload is not whole: an invalid header, a
 * frame of another version or sample rate, a final frame running past the end of the audio region, or
 * bytes after the last whole frame that are not all 0x00 (a zero-only suffix is padding). Timing never
 * decides completeness, so a missing complete frame at the end is invisible to this walk unless a header
 * says how many frames there should be.
 *
 * Declared counts are evidence only for a Xing or Info header with a LAME-format encoder tag
 * (`LAME`, `Lavc`, `Lavf`), whose convention is measured: the frame count equals the walked audio
 * frames without the metadata frame, the byte count equals the walked MPEG bytes with it, padding
 * excluded from both. A field is checked only when its flag is set; there is no alternative and no
 * slack. A Xing or Info header without such a tag, and a VBRI header, get the boundary walk alone.
 * Only a 4-byte header window is kept, read in 1 MiB chunks.
 */
export async function assertMp3Payload(source: Mp3Source, signal?: AbortSignal) {
  const { start, end } = await mp3AudioRegion(source);
  const first = parseMp3Header(await source.read(start, Math.min(4096, end - start)));
  if (!first) throw new Error(MP3_FAILED);
  const origin = start + first.offset;
  const firstFrame = decodeMp3FrameHeader(await source.read(origin, 4), 0)!;
  let position = origin, frames = 0;
  let chunk: Uint8Array = new Uint8Array(0), chunkStart = 0;
  while (position < end) {
    signal?.throwIfAborted();
    if (position < chunkStart || position + 4 > chunkStart + chunk.length) {
      chunk = await source.read(position, Math.min(MP3_WALK_CHUNK_BYTES, end - position));
      chunkStart = position;
    }
    const frame = decodeMp3FrameHeader(chunk, position - chunkStart);
    if (!frame) {
      // The boundary after the last whole frame: nothing may follow except zero padding.
      if (!await onlyZeros(source, position, end, signal)) throw new Error(MP3_FAILED);
      break;
    }
    if (frame.version !== firstFrame.version || frame.rateIndex !== firstFrame.rateIndex || position + frame.frameBytes > end) throw new Error(MP3_FAILED);
    position += frame.frameBytes;
    frames += 1;
  }
  if (!first.countsTrusted) return;
  const audioFrames = frames - 1, walkedBytes = position - origin;
  if (first.declaredFrames !== null && audioFrames !== first.declaredFrames) throw new Error(MP3_FAILED);
  if (first.declaredBytes !== null && walkedBytes !== first.declaredBytes) throw new Error(MP3_FAILED);
}

/** Whether every byte in [from, to) is 0x00. */
async function onlyZeros(source: Mp3Source, from: number, to: number, signal?: AbortSignal) {
  for (let at = from; at < to; at += MP3_WALK_CHUNK_BYTES) {
    signal?.throwIfAborted();
    const bytes = await source.read(at, Math.min(MP3_WALK_CHUNK_BYTES, to - at));
    if (bytes.length === 0 || bytes.some(byte => byte !== 0)) return false;
  }
  return true;
}

async function assertMp3Complete(path: string, signal: AbortSignal) {
  const handle = await open(path, "r");
  try {
    const { size } = await handle.stat();
    await assertMp3Payload({ size, async read(offset, length) {
      const buffer = Buffer.alloc(Math.max(0, Math.min(length, size - offset)));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
      return buffer.subarray(0, bytesRead);
    } }, signal);
  } finally { await handle.close(); }
}

async function resolveOutput(path: string) { return `${await realpath(dirname(path))}/${path.split("/").at(-1)}`; }

/** Local immutable inputs only. The wrapper owns transfer, execution authority,
 * process-start charging, container limits and the absolute process deadline. */
export async function validateNativeAsset(raw: unknown, signal: AbortSignal): Promise<NativeValidationEvidence> {
  const input = assetValidationCommandSchema.parse(raw);
  signal.throwIfAborted();
  const sourcePath = await realpath(input.sourcePath);
  const outputPath = await resolveOutput(input.outputPath);
  const thumbnailPath = input.thumbnailPath === undefined ? undefined : await resolveOutput(input.thumbnailPath);
  if ((await lstat(input.sourcePath)).isSymbolicLink() || sourcePath === outputPath || thumbnailPath === sourcePath || thumbnailPath === outputPath) throw new Error("asset_validation_path_invalid");
  const source = await stat(sourcePath);
  if (!source.isFile() || source.size !== input.expected.byteLength || (input.kind === "font" && source.size > 20 * 1024 ** 2)) throw new Error("asset_validation_size_mismatch");
  const sha256 = await digest(sourcePath, signal);
  if (sha256 !== input.expected.sha256) throw new Error("asset_validation_fingerprint_mismatch");
  const process = createWorkerProcessModule();
  let evidence: NativeValidationEvidence;
  let thumbnail: Thumbnail | undefined;
  /** The bytes stored in place of the upload: the PNG of an SVG or a still GIF. */
  let stored: Buffer | undefined;
  if (input.kind === "font") {
    const parsed = parseBrandFont(new Uint8Array(await readFile(sourcePath)));
    const expectedFormat = input.expected.contentType === "font/woff2" ? "woff2" : input.expected.contentType === "font/otf" ? "otf" : ["font/ttf", "application/font-sfnt"].includes(input.expected.contentType) ? "ttf" : null;
    if (parsed.format !== expectedFormat) throw new Error("brand_font_format_mismatch");
    evidence = nativeValidationEvidenceSchema.parse({ kind: "font", sha256, byteLength: source.size, ...parsed });
  } else if (input.kind === "audio") {
    evidence = nativeValidationEvidenceSchema.parse({ kind: "audio", sha256, byteLength: source.size, ...await inspectAudio(process, signal, sourcePath, input.expected.contentType) });
  } else if (input.kind === "thumbnail") {
    await process.execute({ command: "ffmpeg", signal, deadlineMs: 60_000, maxStdoutBytes: 1024,
      args: ["-hide_banner", "-loglevel", "error", "-nostdin", "-max_alloc", "268435456", "-protocol_whitelist", "file,pipe", "-ss", (input.sourceTimeMs! / 1000).toFixed(3), "-f", "mov", "-i", sourcePath, "-frames:v", "1", "-threads", "2", "-f", "image2", "-vcodec", "mjpeg", "-n", input.outputPath] });
    const inspected = await inspectImage(input.outputPath);
    const output = await stat(input.outputPath);
    evidence = nativeValidationEvidenceSchema.parse({ kind: "thumbnail", sha256: await digest(input.outputPath, signal), byteLength: output.size, ...inspected });
  } else {
    const declared = input.expected.contentType;
    // A raster image must carry its declared signature before any decoder sees it.
    if (declared.startsWith("image/") && declared !== "image/svg+xml") {
      const sniffed = await sniffImageType(sourcePath);
      if (sniffed === null) throw new Error("visual_asset_probe_failed");
      if (sniffed !== declared) throw new Error("visual_asset_mime_mismatch");
    }
    // The size cap comes before the read, so an oversized upload is never loaded.
    if (declared === "image/gif" && source.size > GIF_MAX_BYTES) throw new Error("visual_asset_gif_unsupported");
    const animated = declared === "image/gif" ? openGif(await readFile(sourcePath)) : undefined;
    if (animated && animated.info.frameCount > 1) {
      // Stored unchanged (plan D3): the shared decoder must open it, it must be inside the limits, and every frame must decode.
      const decoded = decodeEveryFrame(animated);
      if (thumbnailPath !== undefined) thumbnail = await makeThumbnail({ kind: "rgba", data: decoded.firstFrame, width: animated.info.width, height: animated.info.height });
      evidence = nativeValidationEvidenceSchema.parse({ kind: "visual", sha256, byteLength: source.size, contentType: "image/gif", mediaKind: "image",
        width: animated.info.width, height: animated.info.height, durationSec: animated.info.durationMs / 1000, frameCount: animated.info.frameCount,
        converted: false, ...thumbnailFacts(thumbnail) });
      console.warn(JSON.stringify({ level: "info", message: "animated_image_validated", frameCount: animated.info.frameCount,
        width: animated.info.width, height: animated.info.height, pixelsDecoded: animated.info.width * animated.info.height * animated.info.frameCount,
        durationMs: animated.info.durationMs, decodeMs: decoded.decodeMs }));
    } else if (declared === "image/svg+xml" || declared === "image/gif") {
      // Stored as PNG (plan D3). The tile is drawn from the PNG's own pixels.
      const svg = declared === "image/svg+xml";
      if (svg && source.size > SVG_MAX_BYTES) throw new Error("visual_asset_svg_unsupported");
      const bytes = await readFile(sourcePath);
      const converted = svg ? await convertSvgToPng(bytes) : await convertStillGif(bytes);
      if (thumbnailPath !== undefined) thumbnail = await makeThumbnail({ kind: "rgba", data: converted.rgba, width: converted.width, height: converted.height });
      stored = converted.png;
      evidence = nativeValidationEvidenceSchema.parse({ kind: "visual", sha256: createHash("sha256").update(stored).digest("hex"), byteLength: stored.length,
        contentType: "image/png", mediaKind: "image", width: converted.width, height: converted.height, durationSec: null, converted: true, ...thumbnailFacts(thumbnail) });
    } else {
      // Stored unchanged.
      const inspected = declared.startsWith("image/") ? await inspectImage(sourcePath) : await inspectVideo(process, signal, sourcePath, declared);
      if (inspected.contentType !== declared) throw new Error("visual_asset_mime_mismatch");
      if (thumbnailPath !== undefined) thumbnail = await makeThumbnail(inspected.mediaKind === "image" ? { kind: "image", path: sourcePath }
        : { kind: "video", path: sourcePath, timeSec: Math.min(1, inspected.durationSec / 2), signal, process });
      evidence = nativeValidationEvidenceSchema.parse({ kind: "visual", sha256, byteLength: source.size, ...inspected, converted: false, ...thumbnailFacts(thumbnail) });
    }
  }
  if ((evidence.kind === "visual" || evidence.kind === "audio") && input.expected.storedContentTypes && !input.expected.storedContentTypes.includes(evidence.contentType))
    throw new Error("asset_validation_stored_type_invalid");
  signal.throwIfAborted();
  if (thumbnail && thumbnailPath) await writeFile(thumbnailPath, thumbnail.data, { flag: "wx" });
  if (stored) {
    await writeFile(input.outputPath, stored, { flag: "wx" });
    if (await digest(input.outputPath, signal) !== evidence.sha256) throw new Error("asset_validation_fingerprint_mismatch");
  } else if (input.kind !== "thumbnail") {
    await copyFile(sourcePath, input.outputPath, constants.COPYFILE_EXCL);
    if (await digest(input.outputPath, signal) !== sha256) throw new Error("asset_validation_fingerprint_mismatch");
  }
  return evidence;
}
