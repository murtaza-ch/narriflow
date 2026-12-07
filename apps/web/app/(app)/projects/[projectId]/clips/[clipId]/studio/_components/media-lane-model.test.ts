import { describe, expect, test } from "bun:test";
import { type StudioEdits, type StudioMediaOverlay, studioEditsSchema } from "@narriflow/validators";
import { dragMediaOverlay, formatLaneTime, mediaGripWidthPx, mediaOverlayRows, mediaSnapTargets, type MediaDragContext } from "./media-lane-model";
import { overlayCompositeSpan } from "./media-overlay-clock";
import { retimeMediaOverlay } from "./media-overlay-commands";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const FINGERPRINT = "a".repeat(64);

const overlay = (n: number, startSec: number, endSec: number, sourceStartSec = 0): StudioMediaOverlay => ({
  id: uuid(n),
  asset: { kind: "visual_asset", id: uuid(900), fingerprint: FINGERPRINT },
  startSec,
  endSec,
  sourceStartSec,
  centerXPct: 50,
  centerYPct: 50,
  scale: 1,
  rotationDeg: 0,
  crop: { x: 0, y: 0, width: 1, height: 1 },
});
const editsWith = (...overlays: StudioMediaOverlay[]): StudioEdits => studioEditsSchema.parse({ mediaOverlays: overlays });
const IMAGE = { mediaKind: "image", durationSec: null } as const;
const GIF = { mediaKind: "animated-image", durationSec: 1.2 } as const;
const VIDEO = { mediaKind: "video", durationSec: 10 } as const;
const context = (edits: StudioEdits, asset: MediaDragContext["asset"] = IMAGE, clipBaseDurationSec = 30): MediaDragContext => ({ edits, asset, clipBaseDurationSec });
const snapAt = (targetsSec: number[], thresholdSec = 0.5) => ({ targetsSec, thresholdSec });

/** What the command writes for the result the lane hands it on release: it must be exactly what was painted. */
function committed(edits: StudioEdits, id: string, result: ReturnType<typeof dragMediaOverlay>, ctx: MediaDragContext) {
  const written = retimeMediaOverlay(edits, id, result.range, { edge: result.edge, asset: ctx.asset, clipBaseDurationSec: ctx.clipBaseDurationSec });
  if ("refused" in written) throw new Error("refused");
  return written.edits.mediaOverlays.find((candidate) => candidate.id === id)!;
}

describe("mediaOverlayRows", () => {
  test("disjoint overlays share a row; overlapping ones stack and later ones reuse the first free row", () => {
    const { rows, count } = mediaOverlayRows([overlay(1, 0, 6), overlay(2, 2, 8), overlay(3, 3, 9), overlay(4, 9, 10)], 30);
    expect(count).toBe(3);
    expect([rows.get(uuid(1)), rows.get(uuid(2)), rows.get(uuid(3)), rows.get(uuid(4))]).toEqual([0, 1, 2, 0]);
  });

  test("twenty overlapping overlays get twenty rows, none sharing a row with an overlapping block", () => {
    const many = Array.from({ length: 20 }, (_, i) => overlay(i + 1, i * 0.5, i * 0.5 + 12));
    const { rows, count } = mediaOverlayRows(many, 30);
    expect(count).toBe(20);
    for (const a of many) {
      for (const b of many) {
        if (a.id !== b.id && a.startSec < b.endSec && b.startSec < a.endSec) expect(rows.get(a.id)).not.toBe(rows.get(b.id));
      }
    }
  });

  test("an empty lane still has one row", () => {
    expect(mediaOverlayRows([], 30).count).toBe(1);
  });
});

describe("mediaSnapTargets", () => {
  test("0, the clip end, the playhead and the other overlays' edges", () => {
    expect(mediaSnapTargets([overlay(1, 1, 3), overlay(2, 5, 7)], uuid(1), 4.2, 30)).toEqual([0, 30, 4.2, 5, 7]);
  });

  test("no playhead target while the playhead is inside an inserted scene", () => {
    expect(mediaSnapTargets([overlay(1, 1, 3)], uuid(1), null, 30)).toEqual([0, 30]);
  });
});

describe("dragMediaOverlay", () => {
  test("a move keeps the length and the media time, inside the clip; the edge passed is move", () => {
    const grab = overlay(1, 4, 8, 0.7);
    const edits = editsWith(grab);
    const ctx = context(edits, GIF);
    const result = dragMediaOverlay(grab, "move", 10, ctx, null);
    expect(result).toMatchObject({ edge: "move", range: { startSec: 10, endSec: 14 }, sourceStartSec: 0.7, stopped: false, guideSec: null });
    expect(dragMediaOverlay(grab, "move", -3, ctx, null).range).toEqual({ startSec: 0, endSec: 4 });
    expect(dragMediaOverlay(grab, "move", 28, ctx, null).range).toEqual({ startSec: 26, endSec: 30 });
    // A moved animated image starts on the same frame it started on before.
    expect(committed(edits, grab.id, result, ctx).sourceStartSec).toBe(0.7);
  });

  test("a move snaps whichever edge is nearer, and drops the guide when a clamp pulls it off", () => {
    const grab = overlay(1, 4, 8);
    const ctx = context(editsWith(grab));
    expect(dragMediaOverlay(grab, "move", 9.8, ctx, snapAt([10, 14]))).toMatchObject({ range: { startSec: 10, endSec: 14 }, guideSec: 10 });
    expect(dragMediaOverlay(grab, "move", 8.1, ctx, snapAt([12]))).toMatchObject({ range: { startSec: 8, endSec: 12 }, guideSec: 12 });
    expect(dragMediaOverlay(grab, "move", 26.8, ctx, snapAt([31]))).toMatchObject({ range: { startSec: 26, endSec: 30 }, guideSec: null });
  });

  test("the end grip passes end, keeps the start, stops at 0.5 s and at the clip end", () => {
    const grab = overlay(1, 4, 8);
    const ctx = context(editsWith(grab));
    expect(dragMediaOverlay(grab, "end", 12, ctx, null)).toMatchObject({ edge: "end", range: { startSec: 4, endSec: 12 } });
    // Dragged left past the start grip: it stops half a second after the start.
    expect(dragMediaOverlay(grab, "end", 1, ctx, null).range).toEqual({ startSec: 4, endSec: 4.5 });
    expect(dragMediaOverlay(grab, "end", 40, ctx, null).range.endSec).toBe(30);
    expect(dragMediaOverlay(grab, "end", 11.6, ctx, snapAt([12]))).toMatchObject({ range: { endSec: 12 }, guideSec: 12 });
  });

  test("a video's end stops where its source runs out from its in-point", () => {
    const grab = overlay(1, 4, 8, 3);
    const ctx = context(editsWith(grab), VIDEO);
    // 10 s source from media time 3: at most 7 s long.
    expect(dragMediaOverlay(grab, "end", 20, ctx, null).range).toEqual({ startSec: 4, endSec: 11 });
  });

  test("the start grip passes start, keeps the end and stops at 0 and 0.5 s", () => {
    const grab = overlay(1, 4, 8);
    const ctx = context(editsWith(grab));
    expect(dragMediaOverlay(grab, "start", 2, ctx, null)).toMatchObject({ edge: "start", range: { startSec: 2, endSec: 8 }, sourceStartSec: 0 });
    expect(dragMediaOverlay(grab, "start", -1, ctx, null).range).toEqual({ startSec: 0, endSec: 8 });
    expect(dragMediaOverlay(grab, "start", 9, ctx, null).range).toEqual({ startSec: 7.5, endSec: 8 });
    expect(dragMediaOverlay(grab, "start", 2.7, ctx, snapAt([3]))).toMatchObject({ range: { startSec: 3 }, guideSec: 3 });
  });

  test("a video's start edge moves its in-point with it and stops at the first frame", () => {
    const grab = overlay(1, 4, 8, 1.5);
    const edits = editsWith(grab);
    const ctx = context(edits, VIDEO);
    const later = dragMediaOverlay(grab, "start", 5, ctx, null);
    expect(later).toMatchObject({ range: { startSec: 5, endSec: 8 }, sourceStartSec: 2.5 });
    // Left past media time 0: it stops 1.5 s earlier, where the file starts.
    const earlier = dragMediaOverlay(grab, "start", 0, ctx, null);
    expect(earlier).toMatchObject({ range: { startSec: 2.5, endSec: 8 }, sourceStartSec: 0 });
    expect(committed(edits, grab.id, earlier, ctx)).toMatchObject({ startSec: 2.5, sourceStartSec: 0 });
  });

  test("an animated image's start edge keeps its phase (wraps its loop); a still just appears later", () => {
    const gif = overlay(1, 4, 8, 0.2);
    expect(dragMediaOverlay(gif, "start", 3.5, context(editsWith(gif), GIF), null).sourceStartSec).toBeCloseTo(0.9, 6);
    const still = overlay(2, 4, 8);
    expect(dragMediaOverlay(still, "start", 6, context(editsWith(still)), null).sourceStartSec).toBe(0);
  });

  test("a drag that would put five overlays at one instant stops at the last allowed position", () => {
    // Four overlays already cover 10–14; the dragged one sits at 2–4.
    const crowd = [overlay(2, 10, 14), overlay(3, 10, 14), overlay(4, 10, 14), overlay(5, 10, 14)];
    const grab = overlay(1, 2, 4);
    const edits = editsWith(grab, ...crowd);
    const ctx = context(edits);
    const moved = dragMediaOverlay(grab, "move", 11, ctx, snapAt([10]));
    expect(moved.stopped).toBe(true);
    expect(moved.guideSec).toBeNull();
    expect(moved.range.endSec).toBeCloseTo(10, 5);
    expect(moved.range.endSec).toBeLessThanOrEqual(10);
    // The command accepts exactly the painted range.
    expect(committed(edits, grab.id, moved, ctx)).toMatchObject(moved.range);
    const trimmed = dragMediaOverlay(grab, "end", 13, ctx, null);
    expect(trimmed).toMatchObject({ edge: "end", stopped: true });
    expect(trimmed.range.endSec).toBeCloseTo(10, 5);
  });

  // Two separate crowds of four: 10–14 and 20–24. Refusal is not monotonic in a moved block's start.
  const twoCrowds = () => [
    overlay(2, 10, 14), overlay(3, 10, 14), overlay(4, 10, 14), overlay(5, 10, 14),
    overlay(6, 20, 24), overlay(7, 20, 24), overlay(8, 20, 24), overlay(9, 20, 24),
  ];

  test("a move past one crowd stops before the next, never back before the first", () => {
    const grab = overlay(1, 2, 4);
    const edits = editsWith(grab, ...twoCrowds());
    const ctx = context(edits);
    const between = dragMediaOverlay(grab, "move", 16, ctx, null);
    expect(between).toMatchObject({ stopped: false, range: { startSec: 16, endSec: 18 } });
    for (const desired of [19, 21, 22.5]) {
      const held = dragMediaOverlay(grab, "move", desired, ctx, null);
      expect(held.stopped).toBe(true);
      expect(held.range.startSec).toBeCloseTo(18, 5);
      expect(held.range.endSec).toBeCloseTo(20, 5);
      expect(held.range.endSec).toBeLessThanOrEqual(20);
      expect(committed(edits, grab.id, held, ctx)).toMatchObject(held.range);
    }
    // Past the second crowd it is free again.
    expect(dragMediaOverlay(grab, "move", 25, ctx, null)).toMatchObject({ stopped: false, range: { startSec: 25, endSec: 27 } });
  });

  test("the reverse direction: a move left past one crowd stops after the next, never back after the first", () => {
    const grab = overlay(1, 26, 28);
    const edits = editsWith(grab, ...twoCrowds());
    const ctx = context(edits);
    expect(dragMediaOverlay(grab, "move", 16, ctx, null)).toMatchObject({ stopped: false, range: { startSec: 16, endSec: 18 } });
    for (const desired of [13, 11, 9]) {
      const held = dragMediaOverlay(grab, "move", desired, ctx, null);
      expect(held.stopped).toBe(true);
      expect(held.range.startSec).toBeCloseTo(14, 5);
      expect(held.range.startSec).toBeGreaterThanOrEqual(14);
      expect(committed(edits, grab.id, held, ctx)).toMatchObject(held.range);
    }
    expect(dragMediaOverlay(grab, "move", 6, ctx, null)).toMatchObject({ stopped: false, range: { startSec: 6, endSec: 8 } });
  });

  // An exact-fit gap (14–16 s) between crowds at 10–14 and 16–20: a pointer a microsecond past the gap's
  // boundary must still stop in the gap, never jump back before the first crowd.
  const exactFitCrowds = () => [
    overlay(2, 10, 14), overlay(3, 10, 14), overlay(4, 10, 14), overlay(5, 10, 14),
    overlay(6, 16, 20), overlay(7, 16, 20), overlay(8, 16, 20), overlay(9, 16, 20),
  ];

  test("an exact-fit gap holds a pointer within a microsecond of its boundary, in both directions", () => {
    const right = overlay(1, 2, 4);
    const rightEdits = editsWith(right, ...exactFitCrowds());
    const rightCtx = context(rightEdits);
    const left = overlay(1, 26, 28);
    const leftEdits = editsWith(left, ...exactFitCrowds());
    const leftCtx = context(leftEdits);
    for (const offset of [0, 0.49e-6, 0.6e-6, 1e-6, 1.1e-6]) {
      const held = dragMediaOverlay(right, "move", 14 + offset, rightCtx, null);
      expect(held.range.startSec).toBeCloseTo(14, 5);
      expect(held.range.endSec).toBeCloseTo(16, 5);
      expect(committed(rightEdits, right.id, held, rightCtx)).toMatchObject(held.range);
      const back = dragMediaOverlay(left, "move", 14 - offset, leftCtx, null);
      expect(back.range.startSec).toBeCloseTo(14, 5);
      expect(back.range.endSec).toBeCloseTo(16, 5);
      expect(committed(leftEdits, left.id, back, leftCtx)).toMatchObject(back.range);
    }
  });

  test("trim grips stop at the first crowd they meet, in either direction", () => {
    const left = overlay(1, 26, 28);
    const leftCtx = context(editsWith(left, ...twoCrowds()));
    const startHeld = dragMediaOverlay(left, "start", 12, leftCtx, null);
    expect(startHeld).toMatchObject({ edge: "start", stopped: true });
    expect(startHeld.range.startSec).toBeCloseTo(24, 5);
    expect(committed(leftCtx.edits, left.id, startHeld, leftCtx)).toMatchObject(startHeld.range);
    const right = overlay(1, 2, 4);
    const rightCtx = context(editsWith(right, ...twoCrowds()));
    const endHeld = dragMediaOverlay(right, "end", 22, rightCtx, null);
    expect(endHeld).toMatchObject({ edge: "end", stopped: true });
    expect(endHeld.range.endSec).toBeCloseTo(10, 5);
  });

  test("the drag stays free while it does not crowd", () => {
    const crowd = [overlay(2, 10, 14), overlay(3, 10, 14), overlay(4, 10, 14)];
    const grab = overlay(1, 2, 4);
    expect(dragMediaOverlay(grab, "move", 11, context(editsWith(grab, ...crowd)), null)).toMatchObject({ stopped: false, range: { startSec: 11, endSec: 13 } });
  });
});

describe("the display span across a Scene Block", () => {
  test("an overlay with an inserted scene inside its span is drawn across the scene", () => {
    // A 3 s scene anchored at base 5 (composite 5): base 4–8 shows 4–5, then 8–11 on the composite clock.
    const scenes = { sceneBlocks: [{ id: "s", anchorSec: 5, durationSec: 3 }] } as never;
    const span = overlayCompositeSpan(scenes, { startSec: 4, endSec: 8 });
    expect(span).toMatchObject({ startSec: 4, endSec: 11 });
    expect(span?.slices).toHaveLength(2);
  });
});

describe("mediaGripWidthPx and formatLaneTime", () => {
  test("grips take at most a quarter of the block each; narrow blocks have none", () => {
    expect(mediaGripWidthPx(100)).toBe(7);
    expect(mediaGripWidthPx(20)).toBe(5);
    expect(mediaGripWidthPx(15)).toBe(0);
    expect(mediaGripWidthPx(Number.NaN)).toBe(0);
  });

  test("times read as m:ss.s", () => {
    expect(formatLaneTime(4.5)).toBe("0:04.5");
    expect(formatLaneTime(65.04)).toBe("1:05.0");
    expect(formatLaneTime(-1)).toBe("0:00.0");
  });
});
