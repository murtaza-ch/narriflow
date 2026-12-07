import { createHash, randomUUID } from "node:crypto";
import { AnimatedImageError, assertAnimatedImageLimits, openAnimatedImage } from "@narriflow/composition-plan/animated-image";
import {
  VALIDATION_THUMBNAIL_MAX_BYTES,
  VALIDATION_THUMBNAIL_MAX_SIDE,
  nativeValidationEvidenceSchema,
  storedContentTypesFor,
  type NativeValidationEvidence,
  type NativeValidationInput,
} from "@narriflow/validators/native-validation";
import { BrandFontIntegrityError } from "./brand-font-contract";
import { parseWorkerBrandFont } from "./worker-font-parser";
import {
  MediaInspectionError,
  inspectMp3Audio,
  inspectMp4Audio,
  inspectMp4Video,
  inspectStillImageHeader,
  inspectWavAudio,
  memoryByteSource,
  sniffImageType,
  type ByteRangeSource,
} from "./worker-media-inspector";

/**
 * Synchronous Cloudflare Worker validation for Asset Library uploads.
 * Validates fonts, raster images, GIFs, audio (MP3/WAV/M4A), and MP4/MOV videos
 * directly inside the Worker using R2 bindings and Cloudflare Images — eliminating
 * Cloudflare Workflow + Modal cold starts for ~99% of uploads.
 *
 * Returns one of three explicit outcomes:
 * - `validated`: bytes verified, immutable published object (and thumbnail) written to R2.
 * - `rejected`: deterministic domain failure (`errorCode`), no Modal fallback needed.
 * - `fallback`: unsupported for Worker path (e.g. SVG, oversized file, missing video poster,
 *   or Images binding unavailable) — caller falls back to the async Modal validation job.
 */

const MIB = 1024 * 1024;
const MAX_WORKER_IMAGE_BYTES = 32 * MIB;
const MAX_WORKER_GIF_BYTES = 24 * MIB;
const MAX_WORKER_INLINE_AUDIO_BYTES = 32 * MIB;
const MAX_WORKER_STREAM_BYTES = 256 * MIB;
const MAX_CONVERTED_PNG_BYTES = 32 * MIB;
const MAX_FONT_BYTES = 20 * MIB;
const MAX_POSTER_INPUT_BYTES = 512 * 1024;
const THUMBNAIL_QUALITY_STEPS = [80, 65, 50, 35, 20, 5] as const;

export interface UploadPosterInput {
  readonly contentType: "image/jpeg" | "image/webp" | "image/png";
  readonly bytes: Uint8Array;
}

export interface WorkerAssetStorage {
  getBytes(key: string, options?: { etag?: string }): Promise<Uint8Array | null>;
  getStream(key: string, options?: { etag?: string }): Promise<ReadableStream<Uint8Array> | null>;
  rangeSource(key: string, size: number, options?: { etag?: string }): ByteRangeSource;
  putBytes(key: string, bytes: Uint8Array, options: { contentType: string; sha256: string }): Promise<void>;
  copyObject(input: { sourceKey: string; destinationKey: string; sourceIfMatch?: string }): Promise<void>;
  deleteObject?(key: string): Promise<void>;
}

/** Thrown by `WorkerImageProcessor` when the input image itself is corrupt or undecodable (vs service outage). */
export class WorkerImageInvalidError extends Error {
  constructor(message = "visual_asset_probe_failed") {
    super(message);
    this.name = "WorkerImageInvalidError";
  }
}

export interface WorkerImageProcessor {
  toWebpThumbnail(bytes: Uint8Array, options: { maxSide: number; quality: number; anim?: boolean }): Promise<Uint8Array>;
  gifToPng(bytes: Uint8Array): Promise<Uint8Array>;
}

export type WorkerAssetValidationOutcome =
  | {
      readonly mode: "validated";
      readonly evidence: NativeValidationEvidence;
      readonly publishedKey: string;
      readonly thumbnailKey: string | null;
    }
  | {
      readonly mode: "rejected";
      readonly errorCode: string;
    }
  | {
      readonly mode: "fallback";
    };

export interface WorkerAssetValidationRequest {
  readonly uploadId: string;
  readonly input: NativeValidationInput;
  readonly etag: string;
  readonly poster?: UploadPosterInput | null;
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function digestStreamSha256(stream: ReadableStream<Uint8Array>): Promise<{ sha256: string; byteLength: number }> {
  const hash = createHash("sha256");
  const reader = stream.getReader();
  let byteLength = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      hash.update(value);
      byteLength += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  return { sha256: hash.digest("hex"), byteLength };
}

/**
 * Derives unique immutable published and thumbnail keys under the upload's existing owner closure prefix.
 * Uses a fresh UUID per attempt so two concurrent `complete()` calls never write to — or clean up — each other's keys.
 */
export function publishedKeysFor(
  uploadKey: string,
  storedExtension: string,
  attemptId: string = randomUUID(),
): { publishedKey: string; thumbnailKey: string } {
  const marker = "/uploads/";
  const idx = uploadKey.lastIndexOf(marker);
  const prefix = idx >= 0 ? uploadKey.slice(0, idx + 1) : "";
  return {
    publishedKey: `${prefix}validated/${attemptId}.${storedExtension}`,
    thumbnailKey: `${prefix}thumbnails/${attemptId}.webp`,
  };
}

const STORED_EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "font/ttf": "ttf",
  "font/otf": "otf",
  "font/woff2": "woff2",
  "application/font-sfnt": "ttf",
};

interface BuiltThumbnail {
  bytes: Uint8Array;
  sha256: string;
  byteLength: number;
  width: number;
  height: number;
}

async function buildWebpThumbnail(
  images: WorkerImageProcessor,
  sourceBytes: Uint8Array,
  anim?: boolean,
): Promise<BuiltThumbnail> {
  for (const quality of THUMBNAIL_QUALITY_STEPS) {
    const webp = await images.toWebpThumbnail(sourceBytes, {
      maxSide: VALIDATION_THUMBNAIL_MAX_SIDE,
      quality,
      ...(anim !== undefined ? { anim } : {}),
    });
    if (webp.byteLength > 0 && webp.byteLength <= VALIDATION_THUMBNAIL_MAX_BYTES) {
      const info = inspectStillImageHeader(webp, "image/webp");
      if (info.width <= VALIDATION_THUMBNAIL_MAX_SIDE && info.height <= VALIDATION_THUMBNAIL_MAX_SIDE) {
        return {
          bytes: webp,
          sha256: sha256Hex(webp),
          byteLength: webp.byteLength,
          width: info.width,
          height: info.height,
        };
      }
    }
  }
  throw new MediaInspectionError("visual_asset_probe_failed");
}

function rejectCode(error: unknown): string | null {
  if (error instanceof BrandFontIntegrityError) return error.code;
  if (error instanceof MediaInspectionError) return error.code;
  if (error instanceof WorkerImageInvalidError) return "visual_asset_probe_failed";
  return null;
}

/**
 * Refusals the fast path may make on its own. Each is either an integrity fact about the stored bytes or a limit
 * the media worker applies with the same shared rule. Every other refusal comes from this file's own parsers, which
 * are stricter than ffprobe, sharp and fontkit on unusual but valid files, so those files go to the media worker,
 * which stays the authority: the fast path may only accept a file or hand it on.
 */
const FAST_PATH_REFUSALS: ReadonlySet<string> = new Set([
  "asset_validation_size_mismatch",
  "asset_validation_fingerprint_mismatch",
  "brand_font_format_mismatch",
  "visual_asset_gif_unsupported",
  "visual_asset_codec_unsupported",
]);

export async function validateAssetInWorker(
  request: WorkerAssetValidationRequest,
  deps: { storage: WorkerAssetStorage; images?: WorkerImageProcessor | null },
): Promise<WorkerAssetValidationOutcome> {
  const outcome = await inspectInWorker(request, deps);
  if (outcome.mode !== "rejected" || FAST_PATH_REFUSALS.has(outcome.errorCode)) return outcome;
  console.warn(JSON.stringify({ level: "info", message: "worker_asset_validation_deferred", kind: request.input.kind, errorCode: outcome.errorCode }));
  return { mode: "fallback" };
}

async function inspectInWorker(
  request: WorkerAssetValidationRequest,
  deps: { storage: WorkerAssetStorage; images?: WorkerImageProcessor | null },
): Promise<WorkerAssetValidationOutcome> {
  const { input, etag, poster } = request;
  const { storage, images } = deps;
  const attemptId = randomUUID();

  try {
    if (input.kind === "font") {
      if (input.sizeBytes > MAX_FONT_BYTES) return { mode: "rejected", errorCode: "asset_validation_size_mismatch" };
      const bytes = await storage.getBytes(input.key, { etag });
      if (!bytes) return { mode: "fallback" };
      if (bytes.byteLength !== input.sizeBytes) return { mode: "rejected", errorCode: "asset_validation_size_mismatch" };
      const sha256 = sha256Hex(bytes);
      if (sha256 !== input.fingerprint) return { mode: "rejected", errorCode: "asset_validation_fingerprint_mismatch" };
      const parsed = parseWorkerBrandFont(bytes);
      const expectedFormat =
        input.contentType === "font/woff2"
          ? "woff2"
          : input.contentType === "font/otf"
            ? "otf"
            : ["font/ttf", "application/font-sfnt"].includes(input.contentType)
              ? "ttf"
              : null;
      if (parsed.format !== expectedFormat) return { mode: "rejected", errorCode: "brand_font_format_mismatch" };
      const evidence = nativeValidationEvidenceSchema.parse({
        kind: "font",
        sha256,
        byteLength: bytes.byteLength,
        ...parsed,
      });
      const { publishedKey } = publishedKeysFor(input.key, parsed.format, attemptId);
      await storage.putBytes(publishedKey, bytes, { contentType: input.contentType, sha256 });
      return { mode: "validated", evidence, publishedKey, thumbnailKey: null };
    }

    if (input.kind === "audio") {
      if (input.sizeBytes > MAX_WORKER_STREAM_BYTES) return { mode: "fallback" };
      const inline = input.sizeBytes <= MAX_WORKER_INLINE_AUDIO_BYTES;
      let inlineBytes: Uint8Array | null = null;
      let sha256: string;
      let source: ByteRangeSource;

      if (inline) {
        inlineBytes = await storage.getBytes(input.key, { etag });
        if (!inlineBytes) return { mode: "fallback" };
        if (inlineBytes.byteLength !== input.sizeBytes) return { mode: "rejected", errorCode: "asset_validation_size_mismatch" };
        sha256 = sha256Hex(inlineBytes);
        if (sha256 !== input.fingerprint) return { mode: "rejected", errorCode: "asset_validation_fingerprint_mismatch" };
        source = memoryByteSource(inlineBytes);
      } else {
        source = storage.rangeSource(input.key, input.sizeBytes, { etag });
        const stream = await storage.getStream(input.key, { etag });
        if (!stream) return { mode: "fallback" };
        const digested = await digestStreamSha256(stream);
        if (digested.byteLength !== input.sizeBytes) return { mode: "rejected", errorCode: "asset_validation_size_mismatch" };
        if (digested.sha256 !== input.fingerprint) return { mode: "rejected", errorCode: "asset_validation_fingerprint_mismatch" };
        sha256 = digested.sha256;
      }

      let durationSec: number;
      if (input.contentType === "audio/mpeg") {
        ({ durationSec } = await inspectMp3Audio(source));
      } else if (input.contentType === "audio/wav" || input.contentType === "audio/x-wav") {
        ({ durationSec } = await inspectWavAudio(source));
      } else if (input.contentType === "audio/mp4" || input.contentType === "audio/x-m4a") {
        const result = await inspectMp4Audio(source);
        if (result === "fallback") return { mode: "fallback" };
        durationSec = result.durationSec;
      } else {
        return { mode: "rejected", errorCode: "audio_asset_probe_failed" };
      }

      const evidence = nativeValidationEvidenceSchema.parse({
        kind: "audio",
        sha256,
        byteLength: input.sizeBytes,
        contentType: input.contentType,
        durationSec,
      });
      const ext = STORED_EXTENSIONS[input.contentType] ?? "bin";
      const { publishedKey } = publishedKeysFor(input.key, ext, attemptId);
      if (inlineBytes) {
        await storage.putBytes(publishedKey, inlineBytes, { contentType: input.contentType, sha256 });
      } else {
        await storage.copyObject({ sourceKey: input.key, destinationKey: publishedKey, sourceIfMatch: etag });
      }
      return { mode: "validated", evidence, publishedKey, thumbnailKey: null };
    }

    // Visual: SVG stays on Modal for librsvg + SVG policy rendering.
    if (input.contentType === "image/svg+xml") return { mode: "fallback" };

    // Visual: Video (MP4 / MOV) — requires Cloudflare Images for poster verification & client poster.
    if (input.contentType === "video/mp4" || input.contentType === "video/quicktime") {
      if (!images || !poster || input.sizeBytes > MAX_WORKER_STREAM_BYTES) return { mode: "fallback" };
      if (poster.bytes.byteLength < 1 || poster.bytes.byteLength > MAX_POSTER_INPUT_BYTES) return { mode: "fallback" };
      // Verify the poster is a real image before touching the video stream.
      try {
        inspectStillImageHeader(poster.bytes, poster.contentType);
      } catch {
        return { mode: "fallback" };
      }

      const source = storage.rangeSource(input.key, input.sizeBytes, { etag });
      const inspected = await inspectMp4Video(source, input.contentType);
      if (inspected === "fallback") return { mode: "fallback" };

      // Stream-hash the video to verify the uploaded bytes match the declared fingerprint.
      const stream = await storage.getStream(input.key, { etag });
      if (!stream) return { mode: "fallback" };
      const digested = await digestStreamSha256(stream);
      if (digested.byteLength !== input.sizeBytes) return { mode: "rejected", errorCode: "asset_validation_size_mismatch" };
      if (digested.sha256 !== input.fingerprint) return { mode: "rejected", errorCode: "asset_validation_fingerprint_mismatch" };

      let thumbnail: BuiltThumbnail;
      try {
        thumbnail = await buildWebpThumbnail(images, poster.bytes);
      } catch {
        // If poster transcoding fails for any reason, let Modal extract a frame directly from the video.
        return { mode: "fallback" };
      }

      const evidence = nativeValidationEvidenceSchema.parse({
        kind: "visual",
        sha256: digested.sha256,
        byteLength: input.sizeBytes,
        contentType: inspected.contentType,
        mediaKind: "video",
        width: inspected.width,
        height: inspected.height,
        durationSec: inspected.durationSec,
        converted: false,
        thumbnail: {
          sha256: thumbnail.sha256,
          byteLength: thumbnail.byteLength,
          width: thumbnail.width,
          height: thumbnail.height,
        },
      });
      const ext = STORED_EXTENSIONS[inspected.contentType] ?? "mp4";
      const { publishedKey, thumbnailKey } = publishedKeysFor(input.key, ext, attemptId);
      await Promise.all([
        storage.copyObject({ sourceKey: input.key, destinationKey: publishedKey, sourceIfMatch: etag }),
        storage.putBytes(thumbnailKey, thumbnail.bytes, { contentType: "image/webp", sha256: thumbnail.sha256 }),
      ]);
      return { mode: "validated", evidence, publishedKey, thumbnailKey };
    }

    // Visual: GIF (animated or still)
    if (input.contentType === "image/gif") {
      if (!images || input.sizeBytes > MAX_WORKER_GIF_BYTES) return { mode: "fallback" };
      const bytes = await storage.getBytes(input.key, { etag });
      if (!bytes) return { mode: "fallback" };
      if (bytes.byteLength !== input.sizeBytes) return { mode: "rejected", errorCode: "asset_validation_size_mismatch" };
      const sha256 = sha256Hex(bytes);
      if (sha256 !== input.fingerprint) return { mode: "rejected", errorCode: "asset_validation_fingerprint_mismatch" };
      const sniffed = sniffImageType(bytes);
      if (sniffed === null) return { mode: "rejected", errorCode: "visual_asset_probe_failed" };
      if (sniffed !== "image/gif") return { mode: "rejected", errorCode: "visual_asset_mime_mismatch" };

      let gif: ReturnType<typeof openAnimatedImage>;
      try {
        gif = openAnimatedImage(bytes);
      } catch (error) {
        if (error instanceof AnimatedImageError) return { mode: "rejected", errorCode: "visual_asset_probe_failed" };
        throw error;
      }
      if (gif.info.width < 2 || gif.info.height < 2) return { mode: "rejected", errorCode: "visual_asset_probe_failed" };

      if (gif.info.frameCount > 1) {
        try {
          assertAnimatedImageLimits(gif.info);
        } catch (error) {
          if (error instanceof AnimatedImageError) return { mode: "rejected", errorCode: "visual_asset_gif_unsupported" };
          throw error;
        }
        // Decode every frame to prove structural/pixel decodability (exact parity with Modal).
        try {
          for (let i = 0; i < gif.info.frameCount; i += 1) gif.frame(i);
        } catch {
          return { mode: "rejected", errorCode: "visual_asset_probe_failed" };
        }
        const thumbnail = await buildWebpThumbnail(images, bytes, false);
        const evidence = nativeValidationEvidenceSchema.parse({
          kind: "visual",
          sha256,
          byteLength: bytes.byteLength,
          contentType: "image/gif",
          mediaKind: "image",
          width: gif.info.width,
          height: gif.info.height,
          durationSec: gif.info.durationMs / 1000,
          frameCount: gif.info.frameCount,
          converted: false,
          thumbnail: {
            sha256: thumbnail.sha256,
            byteLength: thumbnail.byteLength,
            width: thumbnail.width,
            height: thumbnail.height,
          },
        });
        const { publishedKey, thumbnailKey } = publishedKeysFor(input.key, "gif", attemptId);
        await Promise.all([
          storage.putBytes(publishedKey, bytes, { contentType: "image/gif", sha256 }),
          storage.putBytes(thumbnailKey, thumbnail.bytes, { contentType: "image/webp", sha256: thumbnail.sha256 }),
        ]);
        return { mode: "validated", evidence, publishedKey, thumbnailKey };
      }

      // 1-frame still GIF -> convert to PNG and create WebP thumbnail.
      if (gif.info.width * gif.info.height > 40_000_000 || gif.info.width > 16_384 || gif.info.height > 16_384) {
        return { mode: "rejected", errorCode: "visual_asset_gif_unsupported" };
      }
      try {
        gif.frame(0);
      } catch {
        return { mode: "rejected", errorCode: "visual_asset_probe_failed" };
      }
      const pngBytes = await images.gifToPng(bytes);
      if (pngBytes.byteLength === 0 || pngBytes.byteLength > MAX_CONVERTED_PNG_BYTES) {
        return { mode: "rejected", errorCode: "visual_asset_gif_unsupported" };
      }
      const pngInfo = inspectStillImageHeader(pngBytes, "image/png");
      const pngSha = sha256Hex(pngBytes);
      const thumbnail = await buildWebpThumbnail(images, pngBytes);
      const evidence = nativeValidationEvidenceSchema.parse({
        kind: "visual",
        sha256: pngSha,
        byteLength: pngBytes.byteLength,
        contentType: "image/png",
        mediaKind: "image",
        width: pngInfo.width,
        height: pngInfo.height,
        durationSec: null,
        converted: true,
        thumbnail: {
          sha256: thumbnail.sha256,
          byteLength: thumbnail.byteLength,
          width: thumbnail.width,
          height: thumbnail.height,
        },
      });
      if (evidence.kind !== "visual" || !storedContentTypesFor(input.contentType).includes(evidence.contentType)) {
        return { mode: "rejected", errorCode: "asset_validation_stored_type_invalid" };
      }
      const { publishedKey, thumbnailKey } = publishedKeysFor(input.key, "png", attemptId);
      await Promise.all([
        storage.putBytes(publishedKey, pngBytes, { contentType: "image/png", sha256: pngSha }),
        storage.putBytes(thumbnailKey, thumbnail.bytes, { contentType: "image/webp", sha256: thumbnail.sha256 }),
      ]);
      return { mode: "validated", evidence, publishedKey, thumbnailKey };
    }

    // Visual: Raster still images (PNG, JPEG, WebP)
    if (input.contentType === "image/png" || input.contentType === "image/jpeg" || input.contentType === "image/webp") {
      if (!images || input.sizeBytes > MAX_WORKER_IMAGE_BYTES) return { mode: "fallback" };
      const bytes = await storage.getBytes(input.key, { etag });
      if (!bytes) return { mode: "fallback" };
      if (bytes.byteLength !== input.sizeBytes) return { mode: "rejected", errorCode: "asset_validation_size_mismatch" };
      const sha256 = sha256Hex(bytes);
      if (sha256 !== input.fingerprint) return { mode: "rejected", errorCode: "asset_validation_fingerprint_mismatch" };
      const header = inspectStillImageHeader(bytes, input.contentType);
      // Generating the WebP thumbnail via Cloudflare Images both proves full pixel decodability
      // (rejects truncated/corrupt payloads) and builds the 480px auto-oriented library tile.
      const thumbnail = await buildWebpThumbnail(images, bytes);
      const evidence = nativeValidationEvidenceSchema.parse({
        kind: "visual",
        sha256,
        byteLength: bytes.byteLength,
        contentType: header.contentType,
        mediaKind: "image",
        width: header.width,
        height: header.height,
        durationSec: null,
        converted: false,
        thumbnail: {
          sha256: thumbnail.sha256,
          byteLength: thumbnail.byteLength,
          width: thumbnail.width,
          height: thumbnail.height,
        },
      });
      const ext = STORED_EXTENSIONS[header.contentType] ?? "png";
      const { publishedKey, thumbnailKey } = publishedKeysFor(input.key, ext, attemptId);
      await Promise.all([
        storage.putBytes(publishedKey, bytes, { contentType: header.contentType, sha256 }),
        storage.putBytes(thumbnailKey, thumbnail.bytes, { contentType: "image/webp", sha256: thumbnail.sha256 }),
      ]);
      return { mode: "validated", evidence, publishedKey, thumbnailKey };
    }

    return { mode: "fallback" };
  } catch (error) {
    const code = rejectCode(error);
    if (code) return { mode: "rejected", errorCode: code };
    // Unexpected storage or Images binding outage -> gracefully fall back to Modal instead of rejecting a valid file.
    console.warn(JSON.stringify({ level: "warn", message: "worker_asset_validation_fallback", kind: input.kind }));
    return { mode: "fallback" };
  }
}
