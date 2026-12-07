import { describe, expect, test } from "bun:test";

import { isAnimatedImage, TIMED_EDIT_LIMITS } from "./timed-edits";

describe("isAnimatedImage", () => {
  test("is true only for an image stored as GIF", () => {
    expect(isAnimatedImage({ kind: "image", contentType: "image/gif" })).toBe(true);
    expect(isAnimatedImage({ kind: "image", contentType: "image/png" })).toBe(false);
    expect(isAnimatedImage({ kind: "image", contentType: "image/webp" })).toBe(false);
    expect(isAnimatedImage({ kind: "image", contentType: "image/jpeg" })).toBe(false);
    expect(isAnimatedImage({ kind: "video", contentType: "image/gif" })).toBe(false);
    expect(isAnimatedImage({ kind: "video", contentType: "video/mp4" })).toBe(false);
    expect(isAnimatedImage({ kind: "image", contentType: "IMAGE/GIF" })).toBe(false);
  });
});

describe("TIMED_EDIT_LIMITS", () => {
  test("Scene Blocks add at most two minutes", () => {
    expect(TIMED_EDIT_LIMITS.addedScenesDurationSec).toBe(120);
    expect("totalEditedDurationSec" in TIMED_EDIT_LIMITS).toBe(false);
  });
});
