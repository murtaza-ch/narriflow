/**
 * Pure-TypeScript binary media inspectors for Cloudflare Workers.
 * Zero native dependencies (`sharp`, `ffprobe`, `ffmpeg`, `fs` are never imported).
 *
 * Covers:
 * - Raster images (PNG, JPEG, WebP): magic-byte sniff, EXIF auto-orientation,
 *   APNG / animated-WebP rejection, dimension & pixel ceiling enforcement.
 * - Audio (WAV, MP3, M4A/MP4): container/codec validation, truncation checks,
 *   and read-back duration calculation.
 * - Video (MP4, MOV): byte-range ISO-BMFF `ftyp` + `moov` parsing for container
 *   MIME, H.264/HEVC codec, square-pixel SAR + `tkhd` rotation upright size,
 *   duration, and truncation verification.
 */

export interface ByteRangeSource {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

/** Wraps an in-memory buffer as a `ByteRangeSource`. */
export function memoryByteSource(bytes: Uint8Array): ByteRangeSource {
  return {
    size: bytes.byteLength,
    async read(offset, length) {
      const start = Math.max(0, Math.min(offset, bytes.byteLength));
      const end = Math.max(start, Math.min(start + length, bytes.byteLength));
      return bytes.subarray(start, end);
    },
  };
}

export class MediaInspectionError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "MediaInspectionError";
  }
}

const MAX_IMAGE_SIDE = 16_384;
const MAX_IMAGE_PIXELS = 40_000_000;
const MAX_DURATION_SEC = 86_400;
const MAX_MOOV_BYTES = 16 * 1024 * 1024;
const MP3_WALK_CHUNK_BYTES = 1024 * 1024;

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i += 1) out += String.fromCharCode(bytes[offset + i]!);
  return out;
}

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

// ---------------------------------------------------------------------------
// Raster image header inspection (PNG, JPEG, WebP, GIF magic sniff)
// ---------------------------------------------------------------------------

export type SniffedImageType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";

/** Leading-byte signature sniff, identical to `apps/media/src/asset-validation.ts`. */
export function sniffImageType(head: Uint8Array): SniffedImageType | null {
  if (head.byteLength >= 8 &&
    head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47 &&
    head[4] === 0x0d && head[5] === 0x0a && head[6] === 0x1a && head[7] === 0x0a) {
    return "image/png";
  }
  if (head.byteLength >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
    return "image/jpeg";
  }
  if (head.byteLength >= 6 && (ascii(head, 0, 6) === "GIF87a" || ascii(head, 0, 6) === "GIF89a")) {
    return "image/gif";
  }
  if (head.byteLength >= 12 && ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 4) === "WEBP") {
    return "image/webp";
  }
  return null;
}

/** Reads EXIF Orientation tag (1..8) from a TIFF header buffer, or 1 if absent/invalid. */
function parseTiffOrientation(tiff: Uint8Array): number {
  if (tiff.byteLength < 8) return 1;
  const order = ascii(tiff, 0, 2);
  const le = order === "II";
  if (!le && order !== "MM") return 1;
  const view = viewOf(tiff);
  if (view.getUint16(2, le) !== 42) return 1;
  const ifdOffset = view.getUint32(4, le);
  if (ifdOffset + 2 > tiff.byteLength) return 1;
  const entries = view.getUint16(ifdOffset, le);
  for (let i = 0; i < entries; i += 1) {
    const entry = ifdOffset + 2 + i * 12;
    if (entry + 12 > tiff.byteLength) break;
    if (view.getUint16(entry, le) === 0x0112) {
      const value = view.getUint16(entry + 8, le);
      return value >= 1 && value <= 8 ? value : 1;
    }
  }
  return 1;
}

function orientSize(width: number, height: number, orientation: number): { width: number; height: number } {
  return orientation >= 5 && orientation <= 8 ? { width: height, height: width } : { width, height };
}

function assertValidImageDimensions(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) ||
    width < 2 || height < 2 || width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE ||
    width * height > MAX_IMAGE_PIXELS) {
    throw new MediaInspectionError("visual_asset_probe_failed");
  }
}

function parsePngHeader(bytes: Uint8Array): { width: number; height: number } {
  if (bytes.byteLength < 33) throw new MediaInspectionError("visual_asset_probe_failed");
  const view = viewOf(bytes);
  if (view.getUint32(8, false) !== 13 || ascii(bytes, 12, 4) !== "IHDR") {
    throw new MediaInspectionError("visual_asset_probe_failed");
  }
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  let orientation = 1;
  let sawIend = false;
  let offset = 8;
  while (offset + 12 <= bytes.byteLength) {
    const length = view.getUint32(offset, false);
    const type = ascii(bytes, offset + 4, 4);
    const dataEnd = offset + 8 + length;
    if (dataEnd + 4 > bytes.byteLength) throw new MediaInspectionError("visual_asset_probe_failed");
    // Reject animated PNG (APNG) to match sharp's single-page constraint.
    if (type === "acTL") throw new MediaInspectionError("visual_asset_probe_failed");
    if (type === "eXIf") orientation = parseTiffOrientation(bytes.subarray(offset + 8, dataEnd));
    if (type === "IEND") {
      sawIend = true;
      break;
    }
    offset = dataEnd + 4;
  }
  if (!sawIend) throw new MediaInspectionError("visual_asset_probe_failed");
  const upright = orientSize(width, height, orientation);
  assertValidImageDimensions(upright.width, upright.height);
  return upright;
}

function parseJpegHeader(bytes: Uint8Array): { width: number; height: number } {
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new MediaInspectionError("visual_asset_probe_failed");
  }
  const view = viewOf(bytes);
  let offset = 2;
  let width = 0;
  let height = 0;
  let orientation = 1;
  let sawSos = false;
  while (offset + 1 < bytes.byteLength) {
    if (bytes[offset] !== 0xff) throw new MediaInspectionError("visual_asset_probe_failed");
    while (offset < bytes.byteLength && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.byteLength) break;
    const marker = bytes[offset++]!;
    if (marker === 0xd9) break; // EOI
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue; // Standalone markers
    if (offset + 2 > bytes.byteLength) throw new MediaInspectionError("visual_asset_probe_failed");
    const length = view.getUint16(offset, false);
    if (length < 2 || offset + length > bytes.byteLength) throw new MediaInspectionError("visual_asset_probe_failed");
    if (marker === 0xe1 && length >= 8 && ascii(bytes, offset + 2, 6) === "Exif\0\0") {
      orientation = parseTiffOrientation(bytes.subarray(offset + 8, offset + length));
    } else if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (length < 7) throw new MediaInspectionError("visual_asset_probe_failed");
      height = view.getUint16(offset + 3, false);
      width = view.getUint16(offset + 5, false);
    } else if (marker === 0xda) {
      sawSos = true;
      break;
    }
    offset += length;
  }
  if (!sawSos || width === 0 || height === 0) throw new MediaInspectionError("visual_asset_probe_failed");
  const upright = orientSize(width, height, orientation);
  assertValidImageDimensions(upright.width, upright.height);
  return upright;
}

function parseWebpHeader(bytes: Uint8Array): { width: number; height: number } {
  if (bytes.byteLength < 20 || ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 4) !== "WEBP") {
    throw new MediaInspectionError("visual_asset_probe_failed");
  }
  const view = viewOf(bytes);
  const riffSize = view.getUint32(4, true);
  if (riffSize + 8 > bytes.byteLength) throw new MediaInspectionError("visual_asset_probe_failed");
  let width = 0;
  let height = 0;
  let orientation = 1;
  let offset = 12;
  const limit = Math.min(bytes.byteLength, riffSize + 8);
  while (offset + 8 <= limit) {
    const fourcc = ascii(bytes, offset, 4);
    const size = view.getUint32(offset + 4, true);
    const dataStart = offset + 8;
    const dataEnd = dataStart + size;
    if (dataEnd > limit) throw new MediaInspectionError("visual_asset_probe_failed");
    if (fourcc === "ANIM") throw new MediaInspectionError("visual_asset_probe_failed");
    if (fourcc === "VP8X") {
      if (size < 10) throw new MediaInspectionError("visual_asset_probe_failed");
      const flags = bytes[dataStart]!;
      if (flags & 0x02) throw new MediaInspectionError("visual_asset_probe_failed"); // Animated WebP
      width = 1 + (bytes[dataStart + 4]! | (bytes[dataStart + 5]! << 8) | (bytes[dataStart + 6]! << 16));
      height = 1 + (bytes[dataStart + 7]! | (bytes[dataStart + 8]! << 8) | (bytes[dataStart + 9]! << 16));
    } else if (fourcc === "VP8 " && width === 0) {
      if (size < 10 || bytes[dataStart + 3] !== 0x9d || bytes[dataStart + 4] !== 0x01 || bytes[dataStart + 5] !== 0x2a) {
        throw new MediaInspectionError("visual_asset_probe_failed");
      }
      width = view.getUint16(dataStart + 6, true) & 0x3fff;
      height = view.getUint16(dataStart + 8, true) & 0x3fff;
    } else if (fourcc === "VP8L" && width === 0) {
      if (size < 5 || bytes[dataStart] !== 0x2f) throw new MediaInspectionError("visual_asset_probe_failed");
      const bits = view.getUint32(dataStart + 1, true);
      width = (bits & 0x3fff) + 1;
      height = ((bits >>> 14) & 0x3fff) + 1;
    } else if (fourcc === "EXIF") {
      const slice = bytes.subarray(dataStart, dataEnd);
      const tiff = slice.byteLength >= 6 && ascii(slice, 0, 6) === "Exif\0\0" ? slice.subarray(6) : slice;
      orientation = parseTiffOrientation(tiff);
    }
    offset = dataEnd + (size & 1);
  }
  const upright = orientSize(width, height, orientation);
  assertValidImageDimensions(upright.width, upright.height);
  return upright;
}

export interface InspectedStillImage {
  contentType: "image/png" | "image/jpeg" | "image/webp";
  width: number;
  height: number;
}

/** Validates magic bytes, single-frame structure, and upright EXIF dimensions for PNG, JPEG, or WebP. */
export function inspectStillImageHeader(bytes: Uint8Array, expectedContentType: string): InspectedStillImage {
  const sniffed = sniffImageType(bytes);
  if (sniffed === null) throw new MediaInspectionError("visual_asset_probe_failed");
  if (sniffed !== expectedContentType) throw new MediaInspectionError("visual_asset_mime_mismatch");
  if (sniffed === "image/png") return { contentType: sniffed, ...parsePngHeader(bytes) };
  if (sniffed === "image/jpeg") return { contentType: sniffed, ...parseJpegHeader(bytes) };
  if (sniffed === "image/webp") return { contentType: sniffed, ...parseWebpHeader(bytes) };
  throw new MediaInspectionError("visual_asset_probe_failed");
}

// ---------------------------------------------------------------------------
// Audio inspection: WAV, MP3, M4A/MP4
// ---------------------------------------------------------------------------

/** Validates a PCM/IEEE-float WAV file and computes its exact duration from the `data` chunk. */
export async function inspectWavAudio(source: ByteRangeSource): Promise<{ durationSec: number }> {
  if (source.size < 44) throw new MediaInspectionError("audio_asset_probe_failed");
  const head = await source.read(0, 12);
  if (head.byteLength < 12 || ascii(head, 0, 4) !== "RIFF" || ascii(head, 8, 4) !== "WAVE") {
    throw new MediaInspectionError("audio_asset_probe_failed");
  }
  const riffSize = viewOf(head).getUint32(4, true);
  if (riffSize + 8 > source.size) throw new MediaInspectionError("audio_asset_probe_failed");

  let offset = 12;
  let byteRate = 0;
  let dataBytes: number | null = null;
  let chunksWalked = 0;
  while (offset + 8 <= source.size && chunksWalked < 128) {
    chunksWalked += 1;
    const header = await source.read(offset, 8);
    if (header.byteLength < 8) break;
    const chunkId = ascii(header, 0, 4);
    const chunkSize = viewOf(header).getUint32(4, true);
    const dataStart = offset + 8;
    const dataEnd = dataStart + chunkSize;
    if (dataEnd > source.size) throw new MediaInspectionError("audio_asset_probe_failed");
    if (chunkId === "fmt ") {
      if (chunkSize < 16 || chunkSize > 4096) throw new MediaInspectionError("audio_asset_probe_failed");
      const fmt = await source.read(dataStart, chunkSize);
      const fv = viewOf(fmt);
      const audioFormat = fv.getUint16(0, true);
      const channels = fv.getUint16(2, true);
      const sampleRate = fv.getUint32(4, true);
      const rate = fv.getUint32(8, true);
      const blockAlign = fv.getUint16(12, true);
      const pcm = audioFormat === 1 || audioFormat === 3 ||
        (audioFormat === 0xfffe && chunkSize >= 40 && (fv.getUint16(24, true) === 1 || fv.getUint16(24, true) === 3));
      if (!pcm || channels < 1 || sampleRate === 0 || rate === 0 || blockAlign === 0) {
        throw new MediaInspectionError("audio_asset_probe_failed");
      }
      byteRate = rate;
    } else if (chunkId === "data") {
      dataBytes = chunkSize;
    }
    if (byteRate > 0 && dataBytes !== null) break;
    offset = dataEnd + (chunkSize & 1);
  }
  if (byteRate === 0 || dataBytes === null || dataBytes === 0) {
    throw new MediaInspectionError("audio_asset_probe_failed");
  }
  const durationSec = dataBytes / byteRate;
  if (!Number.isFinite(durationSec) || durationSec <= 0 || durationSec > MAX_DURATION_SEC) {
    throw new MediaInspectionError("audio_asset_probe_failed");
  }
  return { durationSec };
}

// --- MP3 frame walk (exact parity with `apps/media/src/asset-validation.ts`) ---

const MPEG1_L3_KBPS = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320] as const;
const MPEG2_L3_KBPS = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160] as const;
const MPEG_SAMPLE_RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] } as const;
const KNOWN_ENCODER_PREFIXES = ["LAME", "Lavc", "Lavf"] as const;

interface Mp3FrameHeader {
  version: 0 | 2 | 3;
  rateIndex: number;
  mono: boolean;
  sampleRate: number;
  samplesPerFrame: number;
  frameBytes: number;
}

function decodeMp3FrameHeader(view: Uint8Array, offset: number): Mp3FrameHeader | null {
  if (offset + 4 > view.length || view[offset] !== 0xff || (view[offset + 1]! & 0xe0) !== 0xe0) return null;
  const version = (view[offset + 1]! >> 3) & 3;
  const layer = (view[offset + 1]! >> 1) & 3;
  const bitrateIndex = view[offset + 2]! >> 4;
  const rateIndex = (view[offset + 2]! >> 2) & 3;
  if (version === 1 || layer !== 1 || bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return null;
  const mpeg1 = version === 3;
  const sampleRate = MPEG_SAMPLE_RATES[version as 0 | 2 | 3][rateIndex]!;
  const kbps = (mpeg1 ? MPEG1_L3_KBPS : MPEG2_L3_KBPS)[bitrateIndex]!;
  const samplesPerFrame = mpeg1 ? 1152 : 576;
  const frameBytes = Math.floor(((samplesPerFrame / 8) * kbps * 1000) / sampleRate) + ((view[offset + 2]! >> 1) & 1);
  return { version: version as 0 | 2 | 3, rateIndex, mono: (view[offset + 3]! >> 6) === 3, sampleRate, samplesPerFrame, frameBytes };
}

interface ParsedMp3FirstHeader {
  offset: number;
  metadataFrame: boolean;
  declaredFrames: number | null;
  declaredBytes: number | null;
  countsTrusted: boolean;
}

function parseMp3FirstHeader(window: Uint8Array): ParsedMp3FirstHeader | null {
  const dv = viewOf(window);
  for (let offset = 0; offset + 4 <= window.length; offset += 1) {
    const frame = decodeMp3FrameHeader(window, offset);
    if (!frame) continue;
    const mpeg1 = frame.version === 3;
    const sideInfo = mpeg1 ? (frame.mono ? 17 : 32) : frame.mono ? 9 : 17;
    const header: ParsedMp3FirstHeader = { offset, metadataFrame: false, declaredFrames: null, declaredBytes: null, countsTrusted: false };
    const xing = offset + 4 + sideInfo;
    const vbri = offset + 36;
    const tag = (at: number) => (window.length >= at + 4 ? ascii(window, at, 4) : "");
    if (tag(xing) === "Xing" || tag(xing) === "Info") {
      header.metadataFrame = true;
      const flags = xing + 7 < window.length ? window[xing + 7]! : 0;
      let cursor = xing + 8;
      if (flags & 1 && cursor + 4 <= window.length) {
        header.declaredFrames = dv.getUint32(cursor, false);
        cursor += 4;
      } else if (flags & 1) {
        cursor = window.length;
      }
      if (flags & 2 && cursor + 4 <= window.length) header.declaredBytes = dv.getUint32(cursor, false);
      const encoder = xing + 8 + (flags & 1 ? 4 : 0) + (flags & 2 ? 4 : 0) + (flags & 4 ? 100 : 0) + (flags & 8 ? 4 : 0);
      header.countsTrusted = encoder + 9 <= window.length && KNOWN_ENCODER_PREFIXES.some((prefix) => ascii(window, encoder, 4) === prefix);
    } else if (tag(vbri) === "VBRI" && vbri + 18 <= window.length) {
      header.metadataFrame = true;
      header.declaredBytes = dv.getUint32(vbri + 10, false);
      header.declaredFrames = dv.getUint32(vbri + 14, false);
    }
    return header;
  }
  return null;
}

async function mp3AudioRegion(source: ByteRangeSource): Promise<{ start: number; end: number }> {
  let start = 0;
  let end = source.size;
  const head = await source.read(0, 10);
  if (head.length === 10 && ascii(head, 0, 3) === "ID3" && head.subarray(6, 10).every((byte) => byte < 0x80)) {
    start = 10 + ((head[6]! << 21) | (head[7]! << 14) | (head[8]! << 7) | head[9]!) + (head[5]! & 0x10 ? 10 : 0);
  }
  if (start > end) throw new MediaInspectionError("audio_asset_probe_failed");
  const stripped = { id3v1: false, ape: false, lyrics: false };
  for (let again = true; again;) {
    again = false;
    if (!stripped.id3v1 && end - start >= 128 && ascii(await source.read(end - 128, 3), 0, 3) === "TAG") {
      end -= 128;
      stripped.id3v1 = again = true;
      continue;
    }
    if (!stripped.ape && end - start >= 32) {
      const footer = await source.read(end - 32, 32);
      if (ascii(footer, 0, 8) === "APETAGEX") {
        const dv = viewOf(footer);
        const total = dv.getUint32(12, true) + (dv.getUint32(20, true) & 0x80000000 ? 32 : 0);
        if (total < 32 || total > end - start) throw new MediaInspectionError("audio_asset_probe_failed");
        end -= total;
        stripped.ape = again = true;
        continue;
      }
    }
    if (!stripped.lyrics && end - start >= 15) {
      const tail = await source.read(end - 15, 15);
      const sizeStr = ascii(tail, 0, 6);
      const total = Number(sizeStr) + 15;
      if (ascii(tail, 6, 9) === "LYRICS200" && /^\d{6}$/.test(sizeStr) && total <= end - start &&
        ascii(await source.read(end - total, 11), 0, 11) === "LYRICSBEGIN") {
        end -= total;
        stripped.lyrics = again = true;
      }
    }
  }
  return { start, end };
}

async function onlyZeros(source: ByteRangeSource, from: number, to: number, signal?: AbortSignal): Promise<boolean> {
  for (let at = from; at < to; at += MP3_WALK_CHUNK_BYTES) {
    signal?.throwIfAborted();
    const bytes = await source.read(at, Math.min(MP3_WALK_CHUNK_BYTES, to - at));
    if (bytes.length === 0) return false;
    for (let i = 0; i < bytes.length; i += 1) {
      if (bytes[i] !== 0) return false;
    }
  }
  return true;
}

/** Walks every MP3 frame, validates completeness + Xing/LAME counts, and returns the exact read-back duration. */
export async function inspectMp3Audio(source: ByteRangeSource, signal?: AbortSignal): Promise<{ durationSec: number }> {
  const { start, end } = await mp3AudioRegion(source);
  const first = parseMp3FirstHeader(await source.read(start, Math.min(4096, end - start)));
  if (!first) throw new MediaInspectionError("audio_asset_probe_failed");
  const origin = start + first.offset;
  const firstFrame = decodeMp3FrameHeader(await source.read(origin, 4), 0);
  if (!firstFrame) throw new MediaInspectionError("audio_asset_probe_failed");

  let position = origin;
  let frames = 0;
  let audioSamples = 0;
  let chunk: Uint8Array = new Uint8Array(0);
  let chunkStart = 0;

  while (position < end) {
    signal?.throwIfAborted();
    if (position < chunkStart || position + 4 > chunkStart + chunk.length) {
      chunk = await source.read(position, Math.min(MP3_WALK_CHUNK_BYTES, end - position));
      chunkStart = position;
    }
    const frame = decodeMp3FrameHeader(chunk, position - chunkStart);
    if (!frame) {
      if (!(await onlyZeros(source, position, end, signal))) throw new MediaInspectionError("audio_asset_probe_failed");
      break;
    }
    if (frame.version !== firstFrame.version || frame.rateIndex !== firstFrame.rateIndex || position + frame.frameBytes > end) {
      throw new MediaInspectionError("audio_asset_probe_failed");
    }
    if (!(frames === 0 && first.metadataFrame)) {
      audioSamples += frame.samplesPerFrame;
    }
    position += frame.frameBytes;
    frames += 1;
  }

  if (first.countsTrusted) {
    const audioFrames = frames - 1;
    const walkedBytes = position - origin;
    if (first.declaredFrames !== null && audioFrames !== first.declaredFrames) throw new MediaInspectionError("audio_asset_probe_failed");
    if (first.declaredBytes !== null && walkedBytes !== first.declaredBytes) throw new MediaInspectionError("audio_asset_probe_failed");
  }

  const durationSec = audioSamples / firstFrame.sampleRate;
  if (!Number.isFinite(durationSec) || durationSec <= 0 || durationSec > MAX_DURATION_SEC) {
    throw new MediaInspectionError("audio_asset_probe_failed");
  }
  return { durationSec };
}

// ---------------------------------------------------------------------------
// ISO-BMFF (MP4 / MOV / M4A) byte-range box parser
// ---------------------------------------------------------------------------

interface BoxRange {
  readonly type: string;
  readonly start: number;
  readonly headerSize: number;
  readonly size: number;
}

function readUint64(view: DataView, offset: number): number {
  const hi = view.getUint32(offset, false);
  const lo = view.getUint32(offset + 4, false);
  return hi * 2 ** 32 + lo;
}

function walkBoxesInMemory(buf: Uint8Array, start: number, end: number): BoxRange[] {
  const view = viewOf(buf);
  const boxes: BoxRange[] = [];
  let offset = start;
  while (offset + 8 <= end) {
    const size32 = view.getUint32(offset, false);
    const type = ascii(buf, offset + 4, 4);
    let headerSize = 8;
    let size = size32;
    if (size32 === 1) {
      if (offset + 16 > end) break;
      headerSize = 16;
      size = readUint64(view, offset + 8);
    } else if (size32 === 0) {
      size = end - offset;
    }
    if (size < headerSize || offset + size > end) break;
    boxes.push({ type, start: offset, headerSize, size });
    offset += size;
  }
  return boxes;
}

function findBox(buf: Uint8Array, start: number, end: number, type: string): BoxRange | null {
  for (const box of walkBoxesInMemory(buf, start, end)) {
    if (box.type === type) return box;
  }
  return null;
}

function readMdhdOrMvhdDuration(buf: Uint8Array, box: BoxRange): number | null {
  const body = box.start + box.headerSize;
  const end = box.start + box.size;
  if (body + 4 > end) return null;
  const version = buf[body]!;
  const view = viewOf(buf);
  let timescale: number;
  let duration: number;
  if (version === 0) {
    if (body + 20 > end) return null;
    timescale = view.getUint32(body + 12, false);
    duration = view.getUint32(body + 16, false);
    if (duration === 0xffffffff) return null; // Indeterminate duration per ISO/IEC 14496-12
  } else if (version === 1) {
    if (body + 32 > end) return null;
    timescale = view.getUint32(body + 20, false);
    const hi = view.getUint32(body + 24, false);
    const lo = view.getUint32(body + 28, false);
    if (hi === 0xffffffff && lo === 0xffffffff) return null;
    duration = hi * 2 ** 32 + lo;
  } else {
    return null;
  }
  if (!timescale || !Number.isFinite(duration) || duration <= 0) return null;
  const sec = duration / timescale;
  return Number.isFinite(sec) && sec > 0 && sec <= MAX_DURATION_SEC ? sec : null;
}

function readTkhdRotationDegrees(buf: Uint8Array, tkhd: BoxRange): number {
  const body = tkhd.start + tkhd.headerSize;
  const end = tkhd.start + tkhd.size;
  if (body + 4 > end) return 0;
  const version = buf[body]!;
  const matrixOffset = body + (version === 1 ? 52 : 40);
  if (matrixOffset + 36 > end) return 0;
  const view = viewOf(buf);
  const a = view.getInt32(matrixOffset, false) / 65536;
  const b = view.getInt32(matrixOffset + 4, false) / 65536;
  if (a === 0 && b === 0) return 0;
  const deg = Math.round((Math.atan2(b, a) * 180) / Math.PI);
  return ((deg % 360) + 360) % 360;
}

function assertSampleTableWithinFile(buf: Uint8Array, stbl: BoxRange, fileSize: number, failureCode: string): void {
  const body = stbl.start + stbl.headerSize;
  const end = stbl.start + stbl.size;
  const view = viewOf(buf);
  const stco = findBox(buf, body, end, "stco");
  const co64 = findBox(buf, body, end, "co64");
  const stsz = findBox(buf, body, end, "stsz");
  let maxOffset = -1;
  if (stco) {
    const b = stco.start + stco.headerSize;
    if (b + 8 <= stco.start + stco.size) {
      const count = view.getUint32(b + 4, false);
      if (b + 8 + count * 4 > stco.start + stco.size) throw new MediaInspectionError(failureCode);
      for (let i = 0; i < count; i += 1) {
        const off = view.getUint32(b + 8 + i * 4, false);
        if (off > maxOffset) maxOffset = off;
      }
    }
  } else if (co64) {
    const b = co64.start + co64.headerSize;
    if (b + 8 <= co64.start + co64.size) {
      const count = view.getUint32(b + 4, false);
      if (b + 8 + count * 8 > co64.start + co64.size) throw new MediaInspectionError(failureCode);
      for (let i = 0; i < count; i += 1) {
        const off = readUint64(view, b + 8 + i * 8);
        if (off > maxOffset) maxOffset = off;
      }
    }
  }
  if (maxOffset < 0 || maxOffset >= fileSize) throw new MediaInspectionError(failureCode);
  if (!stsz) throw new MediaInspectionError(failureCode);
  {
    const b = stsz.start + stsz.headerSize;
    if (b + 12 > stsz.start + stsz.size) throw new MediaInspectionError(failureCode);
    const uniformSize = view.getUint32(b + 4, false);
    const count = view.getUint32(b + 8, false);
    if (count === 0) throw new MediaInspectionError(failureCode);
    let lastSampleBytes = uniformSize;
    if (uniformSize === 0 && b + 12 + count * 4 <= stsz.start + stsz.size) {
      lastSampleBytes = view.getUint32(b + 12 + (count - 1) * 4, false);
    }
    if (maxOffset + lastSampleBytes > fileSize) throw new MediaInspectionError(failureCode);
  }
}

interface TopLevelIsoBoxes {
  ftyp: Uint8Array;
  moov: Uint8Array;
  /** True when the container has an `mvex` (fragmented MP4); caller may need fallback for duration. */
  fragmented: boolean;
}

/** Walks top-level ISO-BMFF boxes via range reads, loading only `ftyp` and `moov` (capped at 16 MiB). */
async function readIsoTopLevel(source: ByteRangeSource, failureCode: string): Promise<TopLevelIsoBoxes | "moov_too_large"> {
  let offset = 0;
  let ftyp: Uint8Array | null = null;
  let moov: Uint8Array | null = null;
  let boxesSeen = 0;

  while (offset + 8 <= source.size && boxesSeen < 128) {
    boxesSeen += 1;
    const header = await source.read(offset, 16);
    if (header.byteLength < 8) break;
    const hv = viewOf(header);
    const size32 = hv.getUint32(0, false);
    const type = ascii(header, 4, 4);
    let headerSize = 8;
    let size = size32;
    if (size32 === 1) {
      if (header.byteLength < 16) throw new MediaInspectionError(failureCode);
      headerSize = 16;
      size = readUint64(hv, 8);
    } else if (size32 === 0) {
      size = source.size - offset;
    }
    if (size < headerSize || offset + size > source.size) {
      throw new MediaInspectionError(failureCode);
    }
    if (type === "ftyp") {
      if (size > 65536) throw new MediaInspectionError(failureCode);
      ftyp = await source.read(offset + headerSize, size - headerSize);
    } else if (type === "moov") {
      if (size > MAX_MOOV_BYTES) return "moov_too_large";
      moov = await source.read(offset, size);
    }
    if (ftyp && moov) break;
    offset += size;
  }

  if (!ftyp || ftyp.byteLength < 8 || !moov) throw new MediaInspectionError(failureCode);
  const moovBox = walkBoxesInMemory(moov, 0, moov.byteLength)[0];
  if (!moovBox || moovBox.type !== "moov") throw new MediaInspectionError(failureCode);
  const fragmented = findBox(moov, moovBox.headerSize, moovBox.size, "mvex") !== null;
  return { ftyp, moov, fragmented };
}

/** Validates an M4A/MP4 audio file (AAC or ALAC) via range reads. Returns `"fallback"` only if `moov` > 16 MiB or fragmented. */
export async function inspectMp4Audio(source: ByteRangeSource): Promise<{ durationSec: number } | "fallback"> {
  const top = await readIsoTopLevel(source, "audio_asset_probe_failed");
  if (top === "moov_too_large") return "fallback";
  if (top.fragmented) return "fallback";

  const { moov } = top;
  const moovBox = walkBoxesInMemory(moov, 0, moov.byteLength)[0]!;
  const moovStart = moovBox.headerSize;
  const moovEnd = moovBox.size;
  const mvhd = findBox(moov, moovStart, moovEnd, "mvhd");
  const movieDuration = mvhd ? readMdhdOrMvhdDuration(moov, mvhd) : null;

  for (const trak of walkBoxesInMemory(moov, moovStart, moovEnd)) {
    if (trak.type !== "trak") continue;
    const mdia = findBox(moov, trak.start + trak.headerSize, trak.start + trak.size, "mdia");
    if (!mdia) continue;
    const hdlr = findBox(moov, mdia.start + mdia.headerSize, mdia.start + mdia.size, "hdlr");
    if (!hdlr || hdlr.start + hdlr.headerSize + 12 > hdlr.start + hdlr.size) continue;
    const handler = ascii(moov, hdlr.start + hdlr.headerSize + 8, 4);
    if (handler !== "soun") continue;

    const minf = findBox(moov, mdia.start + mdia.headerSize, mdia.start + mdia.size, "minf");
    const stbl = minf ? findBox(moov, minf.start + minf.headerSize, minf.start + minf.size, "stbl") : null;
    const stsd = stbl ? findBox(moov, stbl.start + stbl.headerSize, stbl.start + stbl.size, "stsd") : null;
    if (!stbl || !stsd || stsd.start + stsd.headerSize + 16 > stsd.start + stsd.size) {
      throw new MediaInspectionError("audio_asset_probe_failed");
    }
    const codec = ascii(moov, stsd.start + stsd.headerSize + 12, 4);
    if (codec !== "mp4a" && codec !== "alac") throw new MediaInspectionError("audio_asset_probe_failed");
    assertSampleTableWithinFile(moov, stbl, source.size, "audio_asset_probe_failed");

    const mdhd = findBox(moov, mdia.start + mdia.headerSize, mdia.start + mdia.size, "mdhd");
    const durationSec = (mdhd ? readMdhdOrMvhdDuration(moov, mdhd) : null) ?? movieDuration;
    if (durationSec === null) throw new MediaInspectionError("audio_asset_probe_failed");
    return { durationSec };
  }
  throw new MediaInspectionError("audio_asset_probe_failed");
}

export interface InspectedMp4Video {
  contentType: "video/mp4" | "video/quicktime";
  width: number;
  height: number;
  durationSec: number;
}

/**
 * Validates an MP4 or QuickTime MOV video via range reads (`ftyp` + `moov` only — never downloads `mdat`).
 * Enforces exact parity with `inspectVideo` in `apps/media/src/asset-validation.ts`:
 * - `qt` major brand -> `video/quicktime`, else `video/mp4` (throws `visual_asset_mime_mismatch` if mismatched).
 * - First video track must be H.264 (`avc1`/`avc3`) or HEVC (`hvc1`/`hev1`) (throws `visual_asset_codec_unsupported`).
 * - Upright square-pixel dimensions from `stsd` + `pasp` + `tkhd` rotation matrix.
 */
export async function inspectMp4Video(
  source: ByteRangeSource,
  expectedContentType: string,
): Promise<InspectedMp4Video | "fallback"> {
  const top = await readIsoTopLevel(source, "visual_asset_probe_failed");
  if (top === "moov_too_large") return "fallback";
  if (top.fragmented) return "fallback";

  const { ftyp, moov } = top;
  const majorBrand = ascii(ftyp, 0, 4).trim().toLowerCase();
  const contentType: "video/mp4" | "video/quicktime" = majorBrand === "qt" ? "video/quicktime" : "video/mp4";
  if (contentType !== expectedContentType) throw new MediaInspectionError("visual_asset_mime_mismatch");

  const moovBox = walkBoxesInMemory(moov, 0, moov.byteLength)[0]!;
  const moovStart = moovBox.headerSize;
  const moovEnd = moovBox.size;
  const mvhd = findBox(moov, moovStart, moovEnd, "mvhd");
  const movieDuration = mvhd ? readMdhdOrMvhdDuration(moov, mvhd) : null;
  const view = viewOf(moov);

  for (const trak of walkBoxesInMemory(moov, moovStart, moovEnd)) {
    if (trak.type !== "trak") continue;
    const trakStart = trak.start + trak.headerSize;
    const trakEnd = trak.start + trak.size;
    const mdia = findBox(moov, trakStart, trakEnd, "mdia");
    if (!mdia) continue;
    const hdlr = findBox(moov, mdia.start + mdia.headerSize, mdia.start + mdia.size, "hdlr");
    if (!hdlr || hdlr.start + hdlr.headerSize + 12 > hdlr.start + hdlr.size) continue;
    if (ascii(moov, hdlr.start + hdlr.headerSize + 8, 4) !== "vide") continue;

    const minf = findBox(moov, mdia.start + mdia.headerSize, mdia.start + mdia.size, "minf");
    const stbl = minf ? findBox(moov, minf.start + minf.headerSize, minf.start + minf.size, "stbl") : null;
    const stsd = stbl ? findBox(moov, stbl.start + stbl.headerSize, stbl.start + stbl.size, "stsd") : null;
    if (!stbl || !stsd || stsd.start + stsd.headerSize + 8 > stsd.start + stsd.size) {
      throw new MediaInspectionError("visual_asset_probe_failed");
    }
    const entryStart = stsd.start + stsd.headerSize + 8;
    if (entryStart + 36 > stsd.start + stsd.size) throw new MediaInspectionError("visual_asset_probe_failed");
    const entrySize = view.getUint32(entryStart, false);
    const entryEnd = Math.min(entryStart + entrySize, stsd.start + stsd.size);
    const codec = ascii(moov, entryStart + 4, 4);
    if (!["avc1", "avc3", "hvc1", "hev1"].includes(codec)) {
      throw new MediaInspectionError("visual_asset_codec_unsupported");
    }

    const codedWidth = view.getUint16(entryStart + 32, false);
    const codedHeight = view.getUint16(entryStart + 34, false);
    let sar = 1;
    if (entryStart + 86 <= entryEnd) {
      const pasp = findBox(moov, entryStart + 86, entryEnd, "pasp");
      if (pasp && pasp.start + pasp.headerSize + 8 <= pasp.start + pasp.size) {
        const hSpacing = view.getUint32(pasp.start + pasp.headerSize, false);
        const vSpacing = view.getUint32(pasp.start + pasp.headerSize + 4, false);
        if (hSpacing > 0 && vSpacing > 0 && Number.isFinite(hSpacing / vSpacing)) {
          sar = hSpacing / vSpacing;
        }
      }
    }

    const tkhd = findBox(moov, trakStart, trakEnd, "tkhd");
    const rotation = tkhd ? readTkhdRotationDegrees(moov, tkhd) : 0;
    const scaledWidth = 2 * Math.round((codedWidth * sar) / 2);
    const width = rotation === 90 || rotation === 270 ? codedHeight : scaledWidth;
    const height = rotation === 90 || rotation === 270 ? scaledWidth : codedHeight;
    assertValidImageDimensions(width, height);

    assertSampleTableWithinFile(moov, stbl, source.size, "visual_asset_probe_failed");
    const mdhd = findBox(moov, mdia.start + mdia.headerSize, mdia.start + mdia.size, "mdhd");
    const durationSec = (mdhd ? readMdhdOrMvhdDuration(moov, mdhd) : null) ?? movieDuration;
    if (durationSec === null) throw new MediaInspectionError("visual_asset_probe_failed");
    return { contentType, width, height, durationSec };
  }
  throw new MediaInspectionError("visual_asset_probe_failed");
}
