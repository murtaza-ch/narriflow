import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  validateAssetInWorker,
  WorkerImageInvalidError,
  type WorkerAssetStorage,
  type WorkerImageProcessor,
} from "./worker-asset-validation";
import { memoryByteSource } from "./worker-media-inspector";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function u32be(n: number) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, false);
  return b;
}
function u32le(n: number) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
}
function concat(...parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.byteLength, 0));
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.byteLength; }
  return out;
}
const str = (s: string) => new TextEncoder().encode(s);

function makeValidPng(width = 200, height = 100): Uint8Array {
  const chunk = (type: string, data: Uint8Array) => concat(u32be(data.byteLength), str(type), data, u32be(0));
  const ihdr = concat(u32be(width), u32be(height), new Uint8Array([8, 6, 0, 0, 0]));
  return concat(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IEND", new Uint8Array(0)));
}

function makeValidWebp(width = 200, height = 100): Uint8Array {
  const w = width - 1;
  const h = height - 1;
  const vp8x = new Uint8Array([0, 0, 0, 0, w & 0xff, (w >> 8) & 0xff, (w >> 16) & 0xff, h & 0xff, (h >> 8) & 0xff, (h >> 16) & 0xff]);
  const body = concat(str("WEBP"), str("VP8X"), u32le(vp8x.byteLength), vp8x);
  return concat(str("RIFF"), u32le(body.byteLength), body);
}

function makeWav(): Uint8Array {
  const fmt = new Uint8Array(16);
  const v = new DataView(fmt.buffer);
  v.setUint16(0, 1, true);
  v.setUint16(2, 1, true);
  v.setUint32(4, 44100, true);
  v.setUint32(8, 88200, true);
  v.setUint16(12, 2, true);
  v.setUint16(14, 16, true);
  const data = new Uint8Array(88200); // 1.0 sec
  const riffSize = 4 + 24 + 8 + data.byteLength;
  return concat(str("RIFF"), u32le(riffSize), str("WAVE"), str("fmt "), u32le(16), fmt, str("data"), u32le(data.byteLength), data);
}

function makeMinimalMp4(): Uint8Array {
  const box = (t: string, body: Uint8Array) => concat(u32be(8 + body.byteLength), str(t), body);
  const ftyp = box("ftyp", concat(str("isom"), u32be(0), str("isom")));
  const mdhd = new Uint8Array(24);
  new DataView(mdhd.buffer).setUint32(12, 1000, false);
  new DataView(mdhd.buffer).setUint32(16, 5000, false);
  const hdlr = box("hdlr", concat(new Uint8Array(8), str("vide"), new Uint8Array(12)));
  const entry = new Uint8Array(78);
  new DataView(entry.buffer).setUint16(24, 1280, false);
  new DataView(entry.buffer).setUint16(26, 720, false);
  const stsd = box("stsd", concat(new Uint8Array(4), u32be(1), box("avc1", entry)));
  const mdat = box("mdat", new Uint8Array(64));
  const stco = box("stco", concat(new Uint8Array(4), u32be(1), u32be(ftyp.byteLength + 8)));
  const stsz = box("stsz", concat(new Uint8Array(4), u32be(16), u32be(1)));
  const moov = box("moov", box("trak", box("mdia", concat(box("mdhd", mdhd), hdlr, box("minf", box("stbl", concat(stsd, stco, stsz)))))));
  return concat(ftyp, mdat, moov);
}

function fakeStorage(objects: Record<string, Uint8Array>): WorkerAssetStorage & {
  written: Map<string, { bytes: Uint8Array; contentType: string }>;
  copied: Array<{ sourceKey: string; destinationKey: string; sourceIfMatch?: string }>;
} {
  const store = new Map(Object.entries(objects));
  const written = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const copied: Array<{ sourceKey: string; destinationKey: string; sourceIfMatch?: string }> = [];
  return {
    written,
    copied,
    async getBytes(key) {
      return store.get(key) ?? null;
    },
    async getStream(key) {
      const bytes = store.get(key);
      if (!bytes) return null;
      return new ReadableStream({ start(c) { c.enqueue(bytes); c.close(); } });
    },
    rangeSource(key) {
      const bytes = store.get(key) ?? new Uint8Array(0);
      return memoryByteSource(bytes);
    },
    async putBytes(key, bytes, { contentType }) {
      written.set(key, { bytes, contentType });
    },
    async copyObject(input) {
      copied.push(input);
    },
  };
}

const fakeImages: WorkerImageProcessor = {
  async toWebpThumbnail() {
    return makeValidWebp(200, 100);
  },
  async gifToPng() {
    return makeValidPng(200, 100);
  },
};

describe("validateAssetInWorker", () => {
  test("validates a real TTF font synchronously and writes an immutable copy", async () => {
    const fontBytes = new Uint8Array(readFileSync(resolve(import.meta.dir, "../../caption-fonts/fonts/InterTight-SemiBold.ttf")));
    const key = "brand-fonts/owner/uploads/up-1.ttf";
    const storage = fakeStorage({ [key]: fontBytes });
    const outcome = await validateAssetInWorker(
      {
        uploadId: "up-1",
        etag: "\"e1\"",
        input: { kind: "font", key, contentType: "font/ttf", sizeBytes: fontBytes.byteLength, fingerprint: sha256(fontBytes) },
      },
      { storage },
    );
    expect(outcome.mode).toBe("validated");
    if (outcome.mode === "validated") {
      expect(outcome.publishedKey).toMatch(/^brand-fonts\/owner\/validated\/[0-9a-f-]{36}\.ttf$/);
      expect(outcome.thumbnailKey).toBeNull();
      expect(outcome.evidence.kind).toBe("font");
      expect(storage.written.has(outcome.publishedKey)).toBe(true);
    }
  });

  test("rejects font format mismatch without calling Modal", async () => {
    const fontBytes = new Uint8Array(readFileSync(resolve(import.meta.dir, "../../caption-fonts/fonts/InterTight-SemiBold.ttf")));
    const key = "brand-fonts/owner/uploads/up-2.otf";
    const outcome = await validateAssetInWorker(
      {
        uploadId: "up-2",
        etag: "\"e2\"",
        input: { kind: "font", key, contentType: "font/otf", sizeBytes: fontBytes.byteLength, fingerprint: sha256(fontBytes) },
      },
      { storage: fakeStorage({ [key]: fontBytes }) },
    );
    expect(outcome).toEqual({ mode: "rejected", errorCode: "brand_font_format_mismatch" });
  });

  test("validates PNG image with Cloudflare Images thumbnail and writes both objects", async () => {
    const png = makeValidPng(800, 400);
    const key = "visual-assets/owner/uploads/up-3.png";
    const storage = fakeStorage({ [key]: png });
    const outcome = await validateAssetInWorker(
      {
        uploadId: "up-3",
        etag: "\"e3\"",
        input: { kind: "visual", key, contentType: "image/png", sizeBytes: png.byteLength, fingerprint: sha256(png), title: "Logo", provenance: "uploaded" },
      },
      { storage, images: fakeImages },
    );
    expect(outcome.mode).toBe("validated");
    if (outcome.mode === "validated") {
      expect(outcome.publishedKey).toMatch(/^visual-assets\/owner\/validated\/[0-9a-f-]{36}\.png$/);
      expect(outcome.thumbnailKey).toMatch(/^visual-assets\/owner\/thumbnails\/[0-9a-f-]{36}\.webp$/);
      expect(outcome.evidence).toMatchObject({ kind: "visual", mediaKind: "image", width: 800, height: 400, converted: false });
      expect(storage.written.has(outcome.publishedKey)).toBe(true);
      expect(storage.written.has(outcome.thumbnailKey!)).toBe(true);
    }

    // Two concurrent attempts for the same uploadId never collide on published/thumbnail keys.
    const second = await validateAssetInWorker(
      {
        uploadId: "up-3",
        etag: "\"e3\"",
        input: { kind: "visual", key, contentType: "image/png", sizeBytes: png.byteLength, fingerprint: sha256(png), title: "Logo", provenance: "uploaded" },
      },
      { storage, images: fakeImages },
    );
    expect(second.mode).toBe("validated");
    if (outcome.mode === "validated" && second.mode === "validated") {
      expect(second.publishedKey).not.toBe(outcome.publishedKey);
      expect(second.thumbnailKey).not.toBe(outcome.thumbnailKey);
    }
  });

  test("rejects corrupt image on WorkerImageInvalidError but falls back gracefully on binding outage", async () => {
    const png = makeValidPng(100, 100);
    const key = "visual-assets/owner/uploads/up-4.png";
    const req = {
      uploadId: "up-4",
      etag: "\"e4\"",
      input: { kind: "visual" as const, key, contentType: "image/png" as const, sizeBytes: png.byteLength, fingerprint: sha256(png), title: "Bad", provenance: "uploaded" as const },
    };

    const rejected = await validateAssetInWorker(req, {
      storage: fakeStorage({ [key]: png }),
      images: { ...fakeImages, async toWebpThumbnail() { throw new WorkerImageInvalidError(); } },
    });
    expect(rejected).toEqual({ mode: "rejected", errorCode: "visual_asset_probe_failed" });

    const fallback = await validateAssetInWorker(req, {
      storage: fakeStorage({ [key]: png }),
      images: { ...fakeImages, async toWebpThumbnail() { throw new Error("images binding unavailable"); } },
    });
    expect(fallback).toEqual({ mode: "fallback" });
  });

  test("validates WAV audio synchronously", async () => {
    const wav = makeWav();
    const key = "workspaces/ws/audio-assets/uploads/up-5.wav";
    const storage = fakeStorage({ [key]: wav });
    const outcome = await validateAssetInWorker(
      {
        uploadId: "up-5",
        etag: "\"e5\"",
        input: { kind: "audio", key, contentType: "audio/wav", sizeBytes: wav.byteLength, fingerprint: sha256(wav), title: "Beat", audioKind: "music" },
      },
      { storage },
    );
    expect(outcome.mode).toBe("validated");
    if (outcome.mode === "validated") {
      expect(outcome.evidence).toMatchObject({ kind: "audio", contentType: "audio/wav", durationSec: 1 });
      expect(outcome.publishedKey).toMatch(/^workspaces\/ws\/audio-assets\/validated\/[0-9a-f-]{36}\.wav$/);
    }
  });

  test("validates MP4 video with browser poster via server-side R2 copy, or falls back without poster", async () => {
    const mp4 = makeMinimalMp4();
    const poster = makeValidPng(320, 180);
    const key = "visual-assets/owner/uploads/up-6.mp4";
    const storage = fakeStorage({ [key]: mp4 });
    const input = { kind: "visual" as const, key, contentType: "video/mp4" as const, sizeBytes: mp4.byteLength, fingerprint: sha256(mp4), title: "Intro", provenance: "uploaded" as const };

    const withoutPoster = await validateAssetInWorker({ uploadId: "up-6", etag: "\"e6\"", input }, { storage, images: fakeImages });
    expect(withoutPoster).toEqual({ mode: "fallback" });

    const withPoster = await validateAssetInWorker(
      { uploadId: "up-6", etag: "\"e6\"", input, poster: { contentType: "image/png", bytes: poster } },
      { storage, images: fakeImages },
    );
    expect(withPoster.mode).toBe("validated");
    if (withPoster.mode === "validated") {
      expect(withPoster.evidence).toMatchObject({ kind: "visual", mediaKind: "video", width: 1280, height: 720, durationSec: 5 });
      expect(storage.copied).toEqual([{ sourceKey: key, destinationKey: withPoster.publishedKey, sourceIfMatch: "\"e6\"" }]);
      expect(withPoster.publishedKey).toMatch(/^visual-assets\/owner\/validated\/[0-9a-f-]{36}\.mp4$/);
      expect(withPoster.thumbnailKey).toMatch(/^visual-assets\/owner\/thumbnails\/[0-9a-f-]{36}\.webp$/);
      expect(storage.written.has(withPoster.thumbnailKey!)).toBe(true);
    }
  });

  test("falls back to Modal for SVG uploads", async () => {
    const svg = str("<svg xmlns='http://www.w3.org/2000/svg' width='100' height='100'></svg>");
    const key = "visual-assets/owner/uploads/up-7.svg";
    const outcome = await validateAssetInWorker(
      {
        uploadId: "up-7",
        etag: "\"e7\"",
        input: { kind: "visual", key, contentType: "image/svg+xml", sizeBytes: svg.byteLength, fingerprint: sha256(svg), title: "Icon", provenance: "uploaded" },
      },
      { storage: fakeStorage({ [key]: svg }), images: fakeImages },
    );
    expect(outcome).toEqual({ mode: "fallback" });
  });
});
