import { describe, expect, test } from "bun:test";
import { audioUploadContentTypeSchema } from "./audio-asset";
import { brandFontContentTypeSchema } from "./brand-profile";
import { nativeValidationEvidenceSchema, nativeValidationInputSchema, nativeValidationVisualContentTypeSchema, storedContentTypesFor } from "./native-validation";

const sha = "a".repeat(64);
const thumbnail = { sha256: "b".repeat(64), byteLength: 4096, width: 480, height: 270 };

describe("storedContentTypesFor", () => {
  test("names the stored types for every accepted input type", () => {
    const expected: Record<string, readonly string[]> = {
      "image/png": ["image/png"], "image/jpeg": ["image/jpeg"], "image/webp": ["image/webp"],
      "image/svg+xml": ["image/png"], "image/gif": ["image/gif", "image/png"],
      "video/mp4": ["video/mp4"], "video/quicktime": ["video/quicktime"],
      "audio/mpeg": ["audio/mpeg"], "audio/wav": ["audio/wav"], "audio/x-wav": ["audio/x-wav"],
      "audio/mp4": ["audio/mp4"], "audio/x-m4a": ["audio/x-m4a"],
      "font/ttf": ["font/ttf"], "font/otf": ["font/otf"], "font/woff2": ["font/woff2"],
    };
    const accepted = [...nativeValidationVisualContentTypeSchema.options, ...audioUploadContentTypeSchema.options, ...brandFontContentTypeSchema.options];
    for (const type of accepted) expect(storedContentTypesFor(type)).toEqual(expected[type] ?? [type]);
    expect(Object.keys(expected).filter(type => !accepted.includes(type as never))).toEqual([]);
  });
});

describe("native validation input", () => {
  const visual = { kind: "visual", key: "k", sizeBytes: 10, fingerprint: sha, title: "Logo" };
  test("visual jobs accept SVG and GIF uploads", () => {
    for (const contentType of ["image/svg+xml", "image/gif", "image/png", "video/mp4"]) expect(nativeValidationInputSchema.safeParse({ ...visual, contentType }).success).toBe(true);
    expect(nativeValidationInputSchema.safeParse({ ...visual, contentType: "image/heic" }).success).toBe(false);
  });
  test("audio jobs carry their library kind and stay inside 2 GiB", () => {
    const audio = { kind: "audio", key: "k", contentType: "audio/mpeg", sizeBytes: 10, fingerprint: sha, title: "Intro", audioKind: "music" };
    expect(nativeValidationInputSchema.parse(audio)).toEqual(audio as never);
    expect(nativeValidationInputSchema.safeParse({ ...audio, contentType: "audio/ogg" }).success).toBe(false);
    expect(nativeValidationInputSchema.safeParse({ ...audio, sizeBytes: 2 * 1024 ** 3 + 1 }).success).toBe(false);
    expect(nativeValidationInputSchema.safeParse({ ...audio, audioKind: "voice" }).success).toBe(false);
    expect(nativeValidationInputSchema.safeParse({ ...audio, extra: 1 }).success).toBe(false);
  });
});

describe("native validation evidence", () => {
  const still = { kind: "visual", sha256: sha, byteLength: 10, contentType: "image/png", mediaKind: "image", width: 640, height: 360, durationSec: null, converted: false, thumbnail };
  test("a still image or video states whether the bytes were converted and carries its thumbnail", () => {
    expect(nativeValidationEvidenceSchema.safeParse(still).success).toBe(true);
    expect(nativeValidationEvidenceSchema.safeParse({ ...still, converted: true }).success).toBe(true);
    expect(nativeValidationEvidenceSchema.safeParse({ ...still, converted: undefined }).success).toBe(false);
    expect(nativeValidationEvidenceSchema.safeParse({ ...still, contentType: "video/mp4", mediaKind: "video", durationSec: 3 }).success).toBe(true);
    expect(nativeValidationEvidenceSchema.safeParse({ ...still, thumbnail: { ...thumbnail, width: 481 } }).success).toBe(false);
    expect(nativeValidationEvidenceSchema.safeParse({ ...still, thumbnail: { ...thumbnail, byteLength: 262_145 } }).success).toBe(false);
  });
  test("an animated GIF is an image with one loop's duration and its frame count", () => {
    const gif = { ...still, contentType: "image/gif", durationSec: 2.5, frameCount: 25 };
    expect(nativeValidationEvidenceSchema.safeParse(gif).success).toBe(true);
    expect(nativeValidationEvidenceSchema.safeParse({ ...gif, durationSec: null }).success).toBe(false);
    expect(nativeValidationEvidenceSchema.safeParse({ ...gif, durationSec: 0.05 }).success).toBe(false);
    expect(nativeValidationEvidenceSchema.safeParse({ ...gif, durationSec: 61 }).success).toBe(false);
    expect(nativeValidationEvidenceSchema.safeParse({ ...gif, frameCount: undefined }).success).toBe(false);
    expect(nativeValidationEvidenceSchema.safeParse({ ...gif, frameCount: 1 }).success).toBe(false);
    expect(nativeValidationEvidenceSchema.safeParse({ ...gif, frameCount: 1001 }).success).toBe(false);
    expect(nativeValidationEvidenceSchema.safeParse({ ...gif, mediaKind: "video" }).success).toBe(false);
    expect(nativeValidationEvidenceSchema.safeParse({ ...still, frameCount: 2 }).success).toBe(false);
  });
  test("audio evidence has a finite positive duration", () => {
    const audio = { kind: "audio", sha256: sha, byteLength: 10, contentType: "audio/wav", durationSec: 2 };
    expect(nativeValidationEvidenceSchema.safeParse(audio).success).toBe(true);
    for (const durationSec of [0, -1, 86401, Number.POSITIVE_INFINITY]) expect(nativeValidationEvidenceSchema.safeParse({ ...audio, durationSec }).success).toBe(false);
    expect(nativeValidationEvidenceSchema.safeParse({ ...audio, contentType: "video/mp4" }).success).toBe(false);
  });
});
