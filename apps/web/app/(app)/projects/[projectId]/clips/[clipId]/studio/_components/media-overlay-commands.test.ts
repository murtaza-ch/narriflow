import { describe, expect, test } from "bun:test";
import { type StudioEdits, type StudioMediaOverlay, studioEditsSchema } from "@narriflow/validators";
import {
  type AssetFacts,
  addMediaOverlay,
  clampMediaOverlayCrop,
  cropMediaOverlay,
  mediaOverlayRefusalToast,
  moveMediaOverlay,
  normalizeRotationDeg,
  nudgeMediaOverlay,
  removeMediaOverlay,
  removeMediaOverlays,
  retimeMediaOverlay,
  rotateMediaOverlay,
  scaleMediaOverlay,
} from "./media-overlay-commands";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const FINGERPRINT = "a".repeat(64);

const asset = (mediaKind: AssetFacts["mediaKind"], durationSec: number | null, id = uuid(900)): AssetFacts => ({
  id,
  title: "file",
  fingerprint: FINGERPRINT,
  mediaKind,
  contentType: mediaKind === "video" ? "video/mp4" : mediaKind === "animated-image" ? "image/gif" : "image/png",
  width: 1920,
  height: 1080,
  durationSec,
  thumbnailUrl: null,
});
const IMAGE = asset("image", null);
const GIF = asset("animated-image", 1.2);
const VIDEO = asset("video", 10);

const empty = (): StudioEdits => studioEditsSchema.parse({});
/** Parses like a save would, so every result is a document the server accepts. */
const valid = (edits: StudioEdits) => studioEditsSchema.parse(edits);

const overlay = (n: number, startSec: number, endSec: number, extra: Partial<StudioMediaOverlay> = {}): StudioMediaOverlay => ({
  id: uuid(n),
  asset: { kind: "visual_asset", id: uuid(900), fingerprint: FINGERPRINT },
  startSec,
  endSec,
  sourceStartSec: 0,
  centerXPct: 50,
  centerYPct: 50,
  scale: 1,
  rotationDeg: 0,
  crop: { x: 0, y: 0, width: 1, height: 1 },
  ...extra,
});
const withOverlays = (...overlays: StudioMediaOverlay[]): StudioEdits => valid({ ...empty(), mediaOverlays: overlays });

const add = (edits: StudioEdits, file: AssetFacts, atBaseSec: number, clipBaseDurationSec = 30) =>
  addMediaOverlay(edits, { asset: file, atBaseSec, clipBaseDurationSec, newId: uuid(1) });

function added(result: ReturnType<typeof add>) {
  if ("refused" in result) throw new Error(`refused: ${result.refused}`);
  valid(result.edits);
  return result.edits.mediaOverlays.find((candidate) => candidate.id === result.overlayId)!;
}

describe("adding an overlay", () => {
  test("defaults per kind: image 2 s, animation at least 2 s or one loop, video its length", () => {
    expect(added(add(empty(), IMAGE, 3))).toMatchObject({ startSec: 3, endSec: 5 });
    expect(added(add(empty(), GIF, 3))).toMatchObject({ startSec: 3, endSec: 5 });
    expect(added(add(empty(), asset("animated-image", 3.5), 3))).toMatchObject({ startSec: 3, endSec: 6.5 });
    expect(added(add(empty(), VIDEO, 3))).toMatchObject({ startSec: 3, endSec: 13 });
  });

  test("centred, scale 1, unrotated, uncropped, from media time 0, naming the file", () => {
    expect(added(add(empty(), VIDEO, 0))).toEqual({
      id: uuid(1),
      asset: { kind: "visual_asset", id: VIDEO.id, fingerprint: FINGERPRINT },
      startSec: 0,
      endSec: 10,
      sourceStartSec: 0,
      centerXPct: 50,
      centerYPct: 50,
      scale: 1,
      rotationDeg: 0,
      crop: { x: 0, y: 0, width: 1, height: 1 },
    });
  });

  test("cut at the clip's end, and moved back to fit half a second near it", () => {
    expect(added(add(empty(), VIDEO, 25))).toMatchObject({ startSec: 25, endSec: 30 });
    expect(added(add(empty(), IMAGE, 29.8))).toMatchObject({ startSec: 29.5, endSec: 30 });
    expect(added(add(empty(), IMAGE, 40))).toMatchObject({ startSec: 29.5, endSec: 30 });
    expect(added(add(empty(), IMAGE, -4))).toMatchObject({ startSec: 0, endSec: 2 });
  });

  test("the 21st overlay is refused and nothing changes", () => {
    const twenty = withOverlays(...Array.from({ length: 20 }, (_, i) => overlay(100 + i, i, i + 0.5)));
    expect(add(twenty, IMAGE, 25)).toEqual({ refused: "limit" });
  });

  test("a fifth overlay at one instant is refused; one that only touches is not", () => {
    const four = withOverlays(overlay(10, 0, 4), overlay(11, 1, 4), overlay(12, 2, 4), overlay(13, 3, 6));
    expect(add(four, IMAGE, 3.5)).toEqual({ refused: "simultaneous" });
    expect(add(four, IMAGE, 4)).not.toHaveProperty("refused");
  });

  test("a video under half a second, or without a length, is refused", () => {
    expect(add(empty(), asset("video", 0.3), 0)).toEqual({ refused: "too_short" });
    expect(add(empty(), asset("video", null), 0)).toEqual({ refused: "too_short" });
    expect(added(add(empty(), asset("video", 0.5), 0))).toMatchObject({ endSec: 0.5 });
  });
});

describe("placing an overlay", () => {
  const one = () => withOverlays(overlay(1, 0, 2));
  const placed = (edits: StudioEdits) => valid(edits).mediaOverlays[0]!;

  test("move and nudge keep the centre on the frame", () => {
    expect(placed(moveMediaOverlay(one(), uuid(1), { centerXPct: -5, centerYPct: 140 }))).toMatchObject({ centerXPct: 0, centerYPct: 100 });
    expect(placed(nudgeMediaOverlay(one(), uuid(1), 1, -5))).toMatchObject({ centerXPct: 51, centerYPct: 45 });
    const atEdge = moveMediaOverlay(one(), uuid(1), { centerXPct: 99.5, centerYPct: 0.5 });
    expect(placed(nudgeMediaOverlay(atEdge, uuid(1), 5, -5))).toMatchObject({ centerXPct: 100, centerYPct: 0 });
  });

  test("scale stays between 0.05 and 2", () => {
    expect(placed(scaleMediaOverlay(one(), uuid(1), 0.01)).scale).toBe(0.05);
    expect(placed(scaleMediaOverlay(one(), uuid(1), 3)).scale).toBe(2);
    expect(placed(scaleMediaOverlay(one(), uuid(1), 1.25)).scale).toBe(1.25);
  });

  test("rotation is stored in (-180, 180] to 0.1°", () => {
    expect(placed(rotateMediaOverlay(one(), uuid(1), 190)).rotationDeg).toBe(-170);
    expect(placed(rotateMediaOverlay(one(), uuid(1), -180)).rotationDeg).toBe(180);
    expect(normalizeRotationDeg(180)).toBe(180);
    expect(normalizeRotationDeg(360)).toBe(0);
    expect(normalizeRotationDeg(-190)).toBe(170);
    expect(normalizeRotationDeg(45.04)).toBe(45);
    expect(normalizeRotationDeg(-179.96)).toBe(180);
    expect(normalizeRotationDeg(725.55)).toBe(5.6);
  });

  test("an unknown id changes nothing", () => {
    const edits = one();
    expect(moveMediaOverlay(edits, uuid(2), { centerXPct: 1, centerYPct: 1 })).toBe(edits);
    expect(removeMediaOverlay(edits, uuid(2))).toBe(edits);
  });

  test("remove one or several", () => {
    const three = withOverlays(overlay(1, 0, 2), overlay(2, 0, 2), overlay(3, 0, 2));
    expect(valid(removeMediaOverlay(three, uuid(2))).mediaOverlays.map((o) => o.id)).toEqual([uuid(1), uuid(3)]);
    expect(valid(removeMediaOverlays(three, [uuid(1), uuid(3), uuid(9)])).mediaOverlays.map((o) => o.id)).toEqual([uuid(2)]);
  });
});

describe("cropping an overlay", () => {
  const sizes = { canvas: { width: 1080, height: 1920 }, source: { width: 1920, height: 1080 } };

  test("the crop is clamped to the schema's bounds", () => {
    const corner = clampMediaOverlayCrop({ x: 0.99, y: -1, width: 0.5, height: 0.01 });
    expect(corner).toMatchObject({ x: 0.95, y: 0, height: 0.05 });
    expect(corner.width).toBeCloseTo(0.05, 9);
    expect(valid({ ...empty(), mediaOverlays: [overlay(1, 0, 2, { crop: corner })] }).mediaOverlays[0]!.crop).toEqual(corner);
    expect(clampMediaOverlayCrop({ x: 0.3, y: 0.3, width: 1, height: 1 })).toEqual({ x: 0.3, y: 0.3, width: 0.7, height: 0.7 });
  });

  test("what remains stays put, and cropping back restores the centre", () => {
    const start = withOverlays(overlay(1, 0, 2, { centerXPct: 40, centerYPct: 60, scale: 0.5, rotationDeg: 30 }));
    const cropped = valid(cropMediaOverlay(start, uuid(1), { x: 0.1, y: 0.2, width: 0.5, height: 0.6 }, sizes));
    const moved = cropped.mediaOverlays[0]!;
    expect(moved.crop).toEqual({ x: 0.1, y: 0.2, width: 0.5, height: 0.6 });
    expect(moved.scale).toBe(0.5);
    expect(moved.centerXPct).not.toBe(40);
    const back = valid(cropMediaOverlay(cropped, uuid(1), { x: 0, y: 0, width: 1, height: 1 }, sizes)).mediaOverlays[0]!;
    expect(Math.abs(back.centerXPct - 40)).toBeLessThan(0.01);
    expect(Math.abs(back.centerYPct - 60)).toBeLessThan(0.01);
  });

  test("a centre pushed off the frame is clamped, and cropping back does not return", () => {
    const start = withOverlays(overlay(1, 0, 2, { centerXPct: 98 }));
    // The right fifth's centre is 40% of the picture right of the old one: 432 px on a 1080 px canvas.
    const cropped = valid(cropMediaOverlay(start, uuid(1), { x: 0.8, y: 0, width: 0.2, height: 1 }, sizes)).mediaOverlays[0]!;
    expect(cropped.centerXPct).toBe(100);
    const back = valid(cropMediaOverlay(withOverlays(cropped), uuid(1), { x: 0, y: 0, width: 1, height: 1 }, sizes)).mediaOverlays[0]!;
    expect(back.centerXPct).toBeCloseTo(60, 6);
  });
});

describe("retiming an overlay", () => {
  const retimed = (result: ReturnType<typeof retimeMediaOverlay>) => {
    if ("refused" in result) throw new Error("refused");
    return valid(result.edits).mediaOverlays.find((candidate) => candidate.id === uuid(1))!;
  };
  const kinds = { image: { mediaKind: "image" as const, durationSec: null }, gif: { mediaKind: "animated-image" as const, durationSec: 1.2 }, video: { mediaKind: "video" as const, durationSec: 10 } };

  test("move keeps the length and media time, inside the clip", () => {
    for (const asset of Object.values(kinds)) {
      const edits = withOverlays(overlay(1, 2, 5, { sourceStartSec: asset.mediaKind === "image" ? 0 : 0.4 }));
      expect(retimed(retimeMediaOverlay(edits, uuid(1), { startSec: 28, endSec: 0 }, { edge: "move", asset, clipBaseDurationSec: 30 }))).toMatchObject({ startSec: 27, endSec: 30 });
      expect(retimed(retimeMediaOverlay(edits, uuid(1), { startSec: -2, endSec: 0 }, { edge: "move", asset, clipBaseDurationSec: 30 }))).toMatchObject({
        startSec: 0,
        endSec: 3,
        sourceStartSec: asset.mediaKind === "image" ? 0 : 0.4,
      });
    }
  });

  test("end: a video stops at its source length; images may run to the clip end; at least half a second", () => {
    const at = (asset: typeof kinds.video, endSec: number, sourceStartSec = 0) =>
      retimed(retimeMediaOverlay(withOverlays(overlay(1, 2, 5, { sourceStartSec })), uuid(1), { startSec: 99, endSec }, { edge: "end", asset, clipBaseDurationSec: 30 }));
    expect(at(kinds.video, 20)).toMatchObject({ startSec: 2, endSec: 12 });
    expect(at(kinds.video, 20, 4)).toMatchObject({ endSec: 8, sourceStartSec: 4 });
    expect(at(kinds.image as never, 40)).toMatchObject({ endSec: 30 });
    expect(at(kinds.gif as never, 25)).toMatchObject({ endSec: 25 });
    expect(at(kinds.image as never, 1)).toMatchObject({ endSec: 2.5 });
  });

  test("left edge of a video by +1 s: start and media time rise by 1, the end stays", () => {
    const edits = withOverlays(overlay(1, 2, 6, { sourceStartSec: 0.5 }));
    expect(retimed(retimeMediaOverlay(edits, uuid(1), { startSec: 3, endSec: 0 }, { edge: "start", asset: kinds.video, clipBaseDurationSec: 30 }))).toMatchObject({
      startSec: 3,
      endSec: 6,
      sourceStartSec: 1.5,
    });
  });

  test("left edge of a video dragged left stops where the media time reaches 0", () => {
    const edits = withOverlays(overlay(1, 2, 6, { sourceStartSec: 0.5 }));
    expect(retimed(retimeMediaOverlay(edits, uuid(1), { startSec: 0, endSec: 0 }, { edge: "start", asset: kinds.video, clipBaseDurationSec: 30 }))).toMatchObject({
      startSec: 1.5,
      endSec: 6,
      sourceStartSec: 0,
    });
  });

  test("left edge of an animation wraps its loop either way", () => {
    const at = (sourceStartSec: number, deltaSec: number) =>
      retimed(retimeMediaOverlay(withOverlays(overlay(1, 2, 6, { sourceStartSec })), uuid(1), { startSec: 2 + deltaSec, endSec: 0 }, { edge: "start", asset: kinds.gif, clipBaseDurationSec: 30 }));
    expect(at(1.0, 0.5).sourceStartSec).toBe(0.3);
    expect(at(0.2, -0.5).sourceStartSec).toBe(0.9);
    expect(at(0.2, -0.5)).toMatchObject({ startSec: 1.5, endSec: 6 });
  });

  test("left edge of a still keeps media time 0 and at least half a second", () => {
    const edits = withOverlays(overlay(1, 2, 6));
    expect(retimed(retimeMediaOverlay(edits, uuid(1), { startSec: 0, endSec: 0 }, { edge: "start", asset: kinds.image as never, clipBaseDurationSec: 30 }))).toMatchObject({ startSec: 0, sourceStartSec: 0 });
    expect(retimed(retimeMediaOverlay(edits, uuid(1), { startSec: 9, endSec: 0 }, { edge: "start", asset: kinds.image as never, clipBaseDurationSec: 30 }))).toMatchObject({ startSec: 5.5, endSec: 6 });
  });

  test("a range that makes five show at once is refused", () => {
    const edits = withOverlays(overlay(1, 10, 12), overlay(10, 0, 4), overlay(11, 0, 4), overlay(12, 0, 4), overlay(13, 0, 4));
    expect(retimeMediaOverlay(edits, uuid(1), { startSec: 3, endSec: 0 }, { edge: "move", asset: kinds.image as never, clipBaseDurationSec: 30 })).toEqual({ refused: "simultaneous" });
    expect(retimeMediaOverlay(edits, uuid(1), { startSec: 4, endSec: 0 }, { edge: "move", asset: kinds.image as never, clipBaseDurationSec: 30 })).not.toHaveProperty("refused");
  });
});

test("each refusal has its toast", () => {
  expect(mediaOverlayRefusalToast("limit").title).toBe("This clip has 20 overlays");
  expect(mediaOverlayRefusalToast("simultaneous").description).toContain("Up to 4");
  expect(mediaOverlayRefusalToast("too_short").title).toBe("This video is too short");
});
