import { describe, expect, test } from "bun:test";
import { assetUploadCompleteSchema, assetUploadOfferSchema, assetUploadSourceType, classifyAssetUpload } from "./asset-library";

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const fingerprint = "A".repeat(64);

describe("classifyAssetUpload", () => {
  test("enabled types keep their declared type, kind and cap", () => {
    expect(classifyAssetUpload({ filename: "a.png", contentType: "image/png" })).toEqual({ ok: true, contentType: "image/png", kind: "image", maxBytes: 2 * GIB });
    expect(classifyAssetUpload({ filename: "a.mov", contentType: "video/quicktime" })).toMatchObject({ ok: true, kind: "video", maxBytes: 2 * GIB });
    expect(classifyAssetUpload({ filename: "a.woff2", contentType: "font/woff2" })).toMatchObject({ ok: true, kind: "font", maxBytes: 20 * MIB });
  });

  test("an empty or generic type falls back to the extension", () => {
    expect(classifyAssetUpload({ filename: "Logo.JPG", contentType: "" })).toMatchObject({ ok: true, contentType: "image/jpeg" });
    expect(classifyAssetUpload({ filename: "font.otf", contentType: "application/octet-stream" })).toMatchObject({ ok: true, contentType: "font/otf" });
    expect(classifyAssetUpload({ filename: "noextension", contentType: "" })).toEqual({ ok: false, reason: "other" });
  });

  test("application/font-sfnt is stored as TrueType or OpenType by extension", () => {
    expect(classifyAssetUpload({ filename: "a.otf", contentType: "application/font-sfnt" })).toMatchObject({ ok: true, contentType: "font/otf" });
    expect(classifyAssetUpload({ filename: "a.ttf", contentType: "application/font-sfnt" })).toMatchObject({ ok: true, contentType: "font/ttf" });
  });

  test.each([
    ["a.heic", "image/heic", "heic"], ["a.heic", "", "heic"], ["a.avif", "image/avif", "avif"], ["a.mkv", "video/x-matroska", "mkv"],
    ["a.webm", "video/webm", "webm"], ["a.ogg", "audio/ogg", "ogg"], ["a.woff", "font/woff", "woff"], ["a.bin", "application/zip", "other"],
  ])("%s (%s) is unsupported because %s", (filename, contentType, reason) => {
    expect(classifyAssetUpload({ filename, contentType })).toEqual({ ok: false, reason });
  });

  test("GIF and audio are accepted; SVG is not (the browser uploads its PNG) but is still recognised by name", () => {
    for (const [filename, contentType, kind] of [["a.gif", "image/gif", "image"], ["a.mp3", "audio/mpeg", "audio"], ["a.wav", "audio/wav", "audio"], ["a.m4a", "audio/x-m4a", "audio"]] as const) {
      expect(classifyAssetUpload({ filename, contentType })).toMatchObject({ ok: true, contentType, kind });
    }
    expect(classifyAssetUpload({ filename: "a.gif", contentType: "image/gif" })).toMatchObject({ maxBytes: 50 * MIB });
    expect(classifyAssetUpload({ filename: "a.m4a", contentType: "" })).toMatchObject({ ok: true, contentType: "audio/mp4", kind: "audio" });
    expect(classifyAssetUpload({ filename: "a.svg", contentType: "image/svg+xml" })).toEqual({ ok: false, reason: "other" });
    expect(assetUploadSourceType({ filename: "logo.svg", contentType: "" })).toBe("image/svg+xml");
    expect(classifyAssetUpload({ filename: "toString", contentType: "toString" })).toEqual({ ok: false, reason: "other" });
  });
});

describe("assetUploadCompleteSchema", () => {
  test("bounds the browser's facts and the tile", () => {
    expect(assetUploadCompleteSchema.safeParse({}).success).toBe(true);
    expect(assetUploadCompleteSchema.safeParse({ width: 1920, height: 1080, durationSec: 12.5, thumbnail: { contentType: "image/webp", base64: "A".repeat(64) } }).success).toBe(true);
    expect(assetUploadCompleteSchema.safeParse({ width: 0, height: 10 }).success).toBe(false);
    expect(assetUploadCompleteSchema.safeParse({ width: 16_385, height: 10 }).success).toBe(false);
    expect(assetUploadCompleteSchema.safeParse({ durationSec: Number.POSITIVE_INFINITY }).success).toBe(false);
    expect(assetUploadCompleteSchema.safeParse({ thumbnail: { contentType: "image/png", base64: "A".repeat(64) } }).success).toBe(false);
    expect(assetUploadCompleteSchema.safeParse({ thumbnail: { contentType: "image/webp", base64: "A".repeat(349_529) } }).success).toBe(false);
    expect(assetUploadCompleteSchema.safeParse({ poster: {} }).success).toBe(false);
  });
});

describe("assetUploadOfferSchema", () => {
  const offer = { filename: "  Hero.png ", contentType: "image/png", sizeBytes: 10, fingerprint };

  test("trims the name and lowercases the fingerprint", () => {
    expect(assetUploadOfferSchema.parse(offer)).toMatchObject({ filename: "Hero.png", fingerprint: "a".repeat(64) });
  });

  test("a font is offered like any file: no licence field", () => {
    const font = { ...offer, filename: "a.ttf", contentType: "font/ttf" };
    expect(assetUploadOfferSchema.safeParse(font).success).toBe(true);
    expect(assetUploadOfferSchema.safeParse({ ...font, licenseConfirmed: true }).success).toBe(false);
  });

  test("size is left to the service so it can answer with its own codes; a bad fingerprint or a long name is refused", () => {
    expect(assetUploadOfferSchema.safeParse({ ...offer, sizeBytes: 0 }).success).toBe(true);
    expect(assetUploadOfferSchema.safeParse({ ...offer, sizeBytes: 1.5 }).success).toBe(false);
    expect(assetUploadOfferSchema.safeParse({ ...offer, fingerprint: "xyz" }).success).toBe(false);
    expect(assetUploadOfferSchema.safeParse({ ...offer, filename: "x".repeat(256) }).success).toBe(false);
    expect(assetUploadOfferSchema.safeParse({ ...offer, filename: "   " }).success).toBe(false);
    expect(assetUploadOfferSchema.safeParse({ ...offer, extra: 1 }).success).toBe(false);
  });
});
