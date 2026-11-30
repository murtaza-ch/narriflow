import { describe, expect, test } from "bun:test";
import { studioEditsSchema, studioMotionGraphicSchema } from "@narriflow/validators";
import { setMotionGraphicImage } from "./motion-graphic-commands";
import { motionGraphicImageAvailability, motionGraphicImageUrls } from "./motion-graphic-images";
import type { StudioVisualAsset } from "./studio-shell";

const upload = { kind: "visual_asset" as const, id: "00000000-0000-4000-8000-000000000001", fingerprint: "ab".repeat(32) };
const asset = (overrides: Partial<StudioVisualAsset> = {}): StudioVisualAsset => ({
  id: upload.id, title: "Me", kind: "image", fingerprint: upload.fingerprint, durationSec: null, accessUrl: "https://signed.test/me.jpg", missing: false, insertable: true, ...overrides,
});
const graphic = (images = {}) => studioMotionGraphicSchema.parse({ id: "g", templateId: "reply-to-comment-classic", startSec: 0, endSec: 4, centerX: 50, centerY: 40, images });

describe("Motion Graphic image uploads in the Studio", () => {
  test("an upload is available to the plan only when the Studio has its picture", () => {
    const graphics = [graphic({ avatar: upload })];
    expect(motionGraphicImageAvailability(graphics, [asset()])).toEqual({ [`${upload.id}:${upload.fingerprint}`]: { state: "available", ref: expect.stringMatching(/^visual_asset:/) } });
    for (const assets of [[], [asset({ accessUrl: null })], [asset({ fingerprint: "cd".repeat(32) })], [asset({ kind: "video" })]]) {
      expect(motionGraphicImageAvailability(graphics, assets)).toEqual({ [`${upload.id}:${upload.fingerprint}`]: { state: "failed" } });
    }
    expect(motionGraphicImageAvailability([graphic()], [asset()])).toBeUndefined();
    expect(motionGraphicImageUrls([asset()]).get(`${upload.id}:${upload.fingerprint}`)).toBe("https://signed.test/me.jpg");
  });

  test("setting, replacing and removing a slot's upload keeps a valid document", () => {
    const set = setMotionGraphicImage([graphic()], "g", "avatar", upload);
    expect(set[0]!.images).toEqual({ avatar: upload });
    const other = { ...upload, id: "00000000-0000-4000-8000-000000000002" };
    expect(setMotionGraphicImage(set, "g", "avatar", other)[0]!.images).toEqual({ avatar: other });
    const removed = setMotionGraphicImage(set, "g", "avatar", null);
    expect(removed[0]!.images).toEqual({});
    expect(studioEditsSchema.safeParse({ framing: { mode: "center" }, motionGraphics: set }).success).toBe(true);
    // Another graphic is untouched (same object).
    const two = [graphic(), { ...graphic(), id: "h" }];
    expect(setMotionGraphicImage(two, "g", "avatar", upload)[1]).toBe(two[1]!);
  });
});
