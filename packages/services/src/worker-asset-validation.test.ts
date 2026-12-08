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

const ATTEMPT = "6f1c2b9e-3d4a-4f5b-8c7d-9e0f1a2b3c4d";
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

/** A 2 s 64×36 H.264 MP4 written by ffmpeg. */
const realMp4 = () => new Uint8Array(readFileSync(resolve(import.meta.dir, "test-fixtures/media/h264-faststart.mp4")));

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
};

describe("validateAssetInWorker", () => {
  test("validates a real TTF font synchronously and writes an immutable copy", async () => {
    const fontBytes = new Uint8Array(readFileSync(resolve(import.meta.dir, "../../caption-fonts/fonts/InterTight-SemiBold.ttf")));
    const key = "brand-fonts/owner/uploads/up-1.ttf";
    const storage = fakeStorage({ [key]: fontBytes });
    const outcome = await validateAssetInWorker(
      {
        uploadId: "up-1", attemptId: ATTEMPT, writeDeadline: Date.now() + 60_000,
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
        uploadId: "up-2", attemptId: ATTEMPT, writeDeadline: Date.now() + 60_000,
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
        uploadId: "up-3", attemptId: ATTEMPT, writeDeadline: Date.now() + 60_000,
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

    // Two attempts for the same upload (each with its own attempt id) never collide on published/thumbnail keys.
    const second = await validateAssetInWorker(
      {
        uploadId: "up-3", attemptId: "0d9e8f7a-6b5c-4d3e-9f2a-1b0c9d8e7f6a", writeDeadline: Date.now() + 60_000,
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

  test("hands a corrupt image and a binding outage to the media worker", async () => {
    const png = makeValidPng(100, 100);
    const key = "visual-assets/owner/uploads/up-4.png";
    const req = {
      uploadId: "up-4", attemptId: ATTEMPT, writeDeadline: Date.now() + 60_000,
      etag: "\"e4\"",
      input: { kind: "visual" as const, key, contentType: "image/png" as const, sizeBytes: png.byteLength, fingerprint: sha256(png), title: "Bad", provenance: "uploaded" as const },
    };

    const undecodable = await validateAssetInWorker(req, {
      storage: fakeStorage({ [key]: png }),
      images: { ...fakeImages, async toWebpThumbnail() { throw new WorkerImageInvalidError(); } },
    });
    expect(undecodable).toEqual({ mode: "fallback" });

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
        uploadId: "up-5", attemptId: ATTEMPT, writeDeadline: Date.now() + 60_000,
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
    const mp4 = realMp4();
    const poster = makeValidPng(320, 180);
    const key = "visual-assets/owner/uploads/up-6.mp4";
    const storage = fakeStorage({ [key]: mp4 });
    const input = { kind: "visual" as const, key, contentType: "video/mp4" as const, sizeBytes: mp4.byteLength, fingerprint: sha256(mp4), title: "Intro", provenance: "uploaded" as const };

    const withoutPoster = await validateAssetInWorker({ uploadId: "up-6", attemptId: ATTEMPT, writeDeadline: Date.now() + 60_000, etag: "\"e6\"", input }, { storage, images: fakeImages });
    expect(withoutPoster).toEqual({ mode: "fallback" });

    const withPoster = await validateAssetInWorker(
      { uploadId: "up-6", attemptId: ATTEMPT, writeDeadline: Date.now() + 60_000, etag: "\"e6\"", input, poster: { contentType: "image/png", bytes: poster } },
      { storage, images: fakeImages },
    );
    expect(withPoster.mode).toBe("validated");
    if (withPoster.mode === "validated") {
      expect(withPoster.evidence).toMatchObject({ kind: "visual", mediaKind: "video", width: 64, height: 36, durationSec: 2 });
      expect(storage.copied).toEqual([{ sourceKey: key, destinationKey: withPoster.publishedKey, sourceIfMatch: "\"e6\"" }]);
      expect(withPoster.publishedKey).toMatch(/^visual-assets\/owner\/validated\/[0-9a-f-]{36}\.mp4$/);
      expect(withPoster.thumbnailKey).toMatch(/^visual-assets\/owner\/thumbnails\/[0-9a-f-]{36}\.webp$/);
      expect(storage.written.has(withPoster.thumbnailKey!)).toBe(true);
    }
  });

  test("validates a small animated GIF, and hands still and oversized-canvas GIFs to the media worker", async () => {
    const gifFixture = (name: string) => new Uint8Array(readFileSync(resolve(import.meta.dir, "test-fixtures/media", name)));
    const run = (bytes: Uint8Array, upload: string) => {
      const key = `visual-assets/owner/uploads/${upload}.gif`;
      return validateAssetInWorker(
        {
          uploadId: upload, attemptId: ATTEMPT, writeDeadline: Date.now() + 60_000, etag: "\"g\"",
          input: { kind: "visual", key, contentType: "image/gif", sizeBytes: bytes.byteLength, fingerprint: sha256(bytes), title: "Loop", provenance: "uploaded" },
        },
        { storage: fakeStorage({ [key]: bytes }), images: fakeImages },
      );
    };
    const animated = gifFixture("animated.gif");
    const ok = await run(animated, "g1");
    expect(ok.mode).toBe("validated");
    if (ok.mode === "validated") expect(ok.evidence).toMatchObject({ kind: "visual", contentType: "image/gif", width: 16, height: 16, frameCount: 4 });

    // A still GIF becomes a PNG, which only the media worker makes.
    expect(await run(gifFixture("still.gif"), "g2")).toEqual({ mode: "fallback" });

    // The same file declaring a 1500 × 1500 canvas would decode past the Worker's memory: handed on before any decode.
    const wide = animated.slice();
    new DataView(wide.buffer).setUint16(6, 1500, true);
    new DataView(wide.buffer).setUint16(8, 1500, true);
    expect(await run(wide, "g3")).toEqual({ mode: "fallback" });
  });

  test("writes nothing once the write deadline has passed", async () => {
    const png = makeValidPng(100, 100);
    const key = "visual-assets/owner/uploads/up-9.png";
    const storage = fakeStorage({ [key]: png });
    const outcome = await validateAssetInWorker(
      {
        uploadId: "up-9", attemptId: ATTEMPT, writeDeadline: Date.now() - 1, etag: "\"e9\"",
        input: { kind: "visual", key, contentType: "image/png", sizeBytes: png.byteLength, fingerprint: sha256(png), title: "Late", provenance: "uploaded" },
      },
      { storage, images: fakeImages },
    );
    expect(outcome).toEqual({ mode: "fallback" });
    expect(storage.written.size).toBe(0);
  });

  test("falls back to Modal for SVG uploads", async () => {
    const svg = str("<svg xmlns='http://www.w3.org/2000/svg' width='100' height='100'></svg>");
    const key = "visual-assets/owner/uploads/up-7.svg";
    const outcome = await validateAssetInWorker(
      {
        uploadId: "up-7", attemptId: ATTEMPT, writeDeadline: Date.now() + 60_000,
        etag: "\"e7\"",
        input: { kind: "visual", key, contentType: "image/svg+xml", sizeBytes: svg.byteLength, fingerprint: sha256(svg), title: "Icon", provenance: "uploaded" },
      },
      { storage: fakeStorage({ [key]: svg }), images: fakeImages },
    );
    expect(outcome).toEqual({ mode: "fallback" });
  });
});
