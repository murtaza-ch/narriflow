import { describe, expect, test } from "bun:test";
import { nativeValidationEvidenceSchema } from "./native-validation";

const sha = "a".repeat(64);

describe("native validation evidence", () => {
  const still = { kind: "visual", sha256: sha, byteLength: 10, contentType: "image/png", mediaKind: "image", width: 640, height: 360, durationSec: null, converted: false };
  test("a generated image is an unconverted still", () => {
    expect(nativeValidationEvidenceSchema.safeParse(still).success).toBe(true);
    expect(nativeValidationEvidenceSchema.safeParse({ ...still, converted: true }).success).toBe(false);
    expect(nativeValidationEvidenceSchema.safeParse({ ...still, contentType: "video/mp4", mediaKind: "video", durationSec: 3 }).success).toBe(false);
    expect(nativeValidationEvidenceSchema.safeParse({ ...still, contentType: "image/gif" }).success).toBe(false);
    expect(nativeValidationEvidenceSchema.safeParse({ ...still, width: 8000, height: 8000 }).success).toBe(false);
  });
  test("an extracted frame is a still with no conversion flag", () => {
    const frame = { kind: "thumbnail", sha256: sha, byteLength: 10, contentType: "image/jpeg", mediaKind: "image", width: 1080, height: 1920, durationSec: null };
    expect(nativeValidationEvidenceSchema.safeParse(frame).success).toBe(true);
    expect(nativeValidationEvidenceSchema.safeParse({ ...frame, converted: false }).success).toBe(false);
  });
});
