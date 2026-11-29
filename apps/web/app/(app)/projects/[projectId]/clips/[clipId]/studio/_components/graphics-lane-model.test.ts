import { describe, expect, test } from "bun:test";
import { dragMotionGraphic, graphicDisplaySpan, graphicGripWidthPx, graphicSnapTargets, motionGraphicRows } from "./graphics-lane-model";

const g = (id: string, startSec: number, endSec: number) => ({ id, startSec, endSec });
const snapAt = (targetsSec: number[], thresholdSec = 0.5) => ({ targetsSec, thresholdSec });

describe("motionGraphicRows", () => {
  test("disjoint graphics share a row; touching ends do not overlap", () => {
    const { rows, count } = motionGraphicRows([g("a", 0, 4), g("b", 4, 8), g("c", 10, 12)], 30);
    expect(count).toBe(1);
    expect([rows.get("a"), rows.get("b"), rows.get("c")]).toEqual([0, 0, 0]);
  });

  test("overlapping graphics stack, and a later one reuses the first free row", () => {
    const { rows, count } = motionGraphicRows([g("a", 0, 6), g("b", 2, 8), g("c", 3, 9), g("d", 7, 10)], 30);
    expect(count).toBe(3);
    expect([rows.get("a"), rows.get("b"), rows.get("c"), rows.get("d")]).toEqual([0, 1, 2, 0]);
  });

  test("rows follow start order, not document order", () => {
    const { rows } = motionGraphicRows([g("late", 5, 9), g("early", 0, 6)], 30);
    expect(rows.get("early")).toBe(0);
    expect(rows.get("late")).toBe(1);
  });

  test("an empty lane still has one row", () => {
    expect(motionGraphicRows([], 30).count).toBe(1);
  });
});

describe("graphicSnapTargets", () => {
  test("0, the clip end, the playhead and the other graphics' edges", () => {
    expect(graphicSnapTargets([g("a", 1, 3), g("b", 5, 7)], "a", 4.2, 30)).toEqual([0, 30, 4.2, 5, 7]);
  });

  test("no playhead target while the playhead is inside an inserted scene", () => {
    expect(graphicSnapTargets([g("a", 1, 3)], "a", null, 30)).toEqual([0, 30]);
  });
});

describe("dragMotionGraphic", () => {
  const grab = { startSec: 4, endSec: 8 };

  test("a move keeps the length and stays inside the clip", () => {
    expect(dragMotionGraphic(grab, "move", 10, 30, null)).toMatchObject({ change: { kind: "move", startSec: 10 }, startSec: 10, endSec: 14, guideSec: null });
    expect(dragMotionGraphic(grab, "move", -3, 30, null)).toMatchObject({ startSec: 0, endSec: 4 });
    expect(dragMotionGraphic(grab, "move", 28, 30, null)).toMatchObject({ startSec: 26, endSec: 30 });
  });

  test("a move snaps whichever edge is nearer a target", () => {
    // Start 9.8 → 10 is 0.2 away; end 13.8 → 14 is 0.2 away too: the start wins ties.
    expect(dragMotionGraphic(grab, "move", 9.8, 30, snapAt([10, 14]))).toMatchObject({ startSec: 10, endSec: 14, guideSec: 10 });
    // The end 12.1 snaps to the playhead at 12.
    expect(dragMotionGraphic(grab, "move", 8.1, 30, snapAt([12, 0]))).toMatchObject({ startSec: 8, endSec: 12, guideSec: 12 });
    expect(dragMotionGraphic(grab, "move", 9, 30, snapAt([12]))).toMatchObject({ startSec: 9, guideSec: null });
  });

  test("the guide hides when clamping pulls the edge off its target", () => {
    // The end edge snaps to 31 (past the clip end), then the clip clamps it back to 30.
    expect(dragMotionGraphic(grab, "move", 26.8, 30, snapAt([31]))).toMatchObject({ startSec: 26, endSec: 30, guideSec: null });
  });

  test("trimming the start keeps the end and at least 1 s", () => {
    expect(dragMotionGraphic(grab, "start", 2, 30, null)).toMatchObject({ change: { kind: "start", sec: 2 }, startSec: 2, endSec: 8 });
    expect(dragMotionGraphic(grab, "start", 7.8, 30, null)).toMatchObject({ startSec: 7, endSec: 8 });
    expect(dragMotionGraphic(grab, "start", -1, 30, null)).toMatchObject({ startSec: 0, endSec: 8 });
    expect(dragMotionGraphic(grab, "start", 2.7, 30, snapAt([3]))).toMatchObject({ startSec: 3, guideSec: 3 });
  });

  test("trimming the end keeps the start, at least 1 s, and never past the clip", () => {
    expect(dragMotionGraphic(grab, "end", 12, 30, null)).toMatchObject({ change: { kind: "end", sec: 12 }, startSec: 4, endSec: 12 });
    expect(dragMotionGraphic(grab, "end", 4.2, 30, null)).toMatchObject({ startSec: 4, endSec: 5 });
    expect(dragMotionGraphic(grab, "end", 40, 30, null)).toMatchObject({ endSec: 30 });
    expect(dragMotionGraphic(grab, "end", 11.6, 30, snapAt([12]))).toMatchObject({ endSec: 12, guideSec: 12 });
    // A snap that would go under the minimum is clamped, so no guide.
    expect(dragMotionGraphic(grab, "end", 4.3, 30, snapAt([4.5]))).toMatchObject({ endSec: 5, guideSec: null });
  });
});

describe("graphicGripWidthPx", () => {
  test("grips take at most half the block, up to 7 px each", () => {
    expect(graphicGripWidthPx(100)).toBe(7);
    expect(graphicGripWidthPx(28)).toBe(7);
    expect(graphicGripWidthPx(20)).toBe(5);
    expect(graphicGripWidthPx(16)).toBe(4);
    for (const width of [16, 17, 20, 27, 28, 40]) expect(graphicGripWidthPx(width) * 2).toBeLessThanOrEqual(width / 2);
  });

  test("a block narrower than 16 px has no grips, so all of it moves", () => {
    expect(graphicGripWidthPx(15.9)).toBe(0);
    expect(graphicGripWidthPx(4)).toBe(0);
    expect(graphicGripWidthPx(Number.NaN)).toBe(0);
  });
});

describe("graphicDisplaySpan", () => {
  test("from the first visible range's start to the last one's exclusive end", () => {
    expect(graphicDisplaySpan([{ startSec: 3, endSec: 5 }, { startSec: 7, endSec: 11 }], { startSec: 0, endSec: 0 })).toEqual({ startSec: 3, endSec: 11 });
  });

  test("falls back when nothing is visible", () => {
    expect(graphicDisplaySpan([], { startSec: 2, endSec: 4 })).toEqual({ startSec: 2, endSec: 4 });
  });
});
