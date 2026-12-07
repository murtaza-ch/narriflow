import { describe, expect, test } from "bun:test";
import {
  ASSET_UPLOAD_ENABLED_TYPES,
  ASSET_UPLOAD_TYPES,
  assetUploadOfferSchema,
  assetUploadReservedBytes,
  classifyAssetUpload,
} from "./asset-library";

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const fingerprint = "A".repeat(64);

describe("classifyAssetUpload", () => {
  test("enabled types keep their declared type, kind and cap", () => {
    expect(classifyAssetUpload({ filename: "a.png", contentType: "image/png" })).toEqual({ ok: true, contentType: "image/png", kind: "image", maxBytes: 2 * GIB, converted: false });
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

  test("SVG, GIF and audio are accepted: SVG and GIF as converted images, audio as audio", () => {
    for (const [filename, contentType, kind, converted] of [["a.svg", "image/svg+xml", "image", true], ["a.gif", "image/gif", "image", true], ["a.mp3", "audio/mpeg", "audio", false], ["a.wav", "audio/wav", "audio", false], ["a.m4a", "audio/x-m4a", "audio", false]] as const) {
      expect(ASSET_UPLOAD_ENABLED_TYPES).toContain(contentType);
      expect(classifyAssetUpload({ filename, contentType })).toMatchObject({ ok: true, contentType, kind, converted });
    }
    expect(classifyAssetUpload({ filename: "a.m4a", contentType: "" })).toMatchObject({ ok: true, contentType: "audio/mp4", kind: "audio" });
  });

  test("every type in the table is enabled", () => {
    expect([...ASSET_UPLOAD_ENABLED_TYPES].sort()).toEqual(Object.keys(ASSET_UPLOAD_TYPES).sort());
  });
});

test("SVG and GIF reserve at least the largest stored PNG; everything else its size", () => {
  expect(assetUploadReservedBytes(ASSET_UPLOAD_TYPES["image/svg+xml"], 1000)).toBe(32 * MIB);
  expect(assetUploadReservedBytes(ASSET_UPLOAD_TYPES["image/gif"], 40 * MIB)).toBe(40 * MIB);
  expect(assetUploadReservedBytes(ASSET_UPLOAD_TYPES["image/png"], 1000)).toBe(1000);
});

describe("assetUploadOfferSchema", () => {
  const offer = { filename: "  Hero.png ", contentType: "image/png", sizeBytes: 10, fingerprint };

  test("trims the name and lowercases the fingerprint", () => {
    expect(assetUploadOfferSchema.parse(offer)).toMatchObject({ filename: "Hero.png", fingerprint: "a".repeat(64) });
  });

  test("a font needs the licence confirmation; other kinds do not", () => {
    const font = { ...offer, filename: "a.ttf", contentType: "font/ttf" };
    expect(assetUploadOfferSchema.safeParse(font).success).toBe(false);
    expect(assetUploadOfferSchema.safeParse({ ...font, licenseConfirmed: false }).success).toBe(false);
    expect(assetUploadOfferSchema.safeParse({ ...font, licenseConfirmed: true }).success).toBe(true);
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
