import { describe, expect, test } from "bun:test";
import { overlayBaseTimeAt, overlayCompositeSpan } from "./media-overlay-clock";

/** Scene blocks sit on the composition clock: `anchorSec` is where each starts as played. */
const scenes = (...blocks: { id: string; anchorSec: number; durationSec: number }[]) => ({ sceneBlocks: blocks }) as never;

describe("overlayBaseTimeAt", () => {
  test("with no scenes the clocks agree", () => {
    expect(overlayBaseTimeAt(scenes(), 7.25)).toBe(7.25);
  });

  test("one scene: before, inside (its base anchor) and after", () => {
    const doc = scenes({ id: "a", anchorSec: 5, durationSec: 3 });
    expect(overlayBaseTimeAt(doc, 4)).toBe(4);
    expect(overlayBaseTimeAt(doc, 5)).toBe(5);
    expect(overlayBaseTimeAt(doc, 6.5)).toBe(5);
    expect(overlayBaseTimeAt(doc, 8)).toBe(5);
    expect(overlayBaseTimeAt(doc, 10)).toBe(7);
  });

  test("two scenes: each inside maps to its own anchor, after both loses both", () => {
    // Base anchors: a at 5, b at 10 (composite 13 less a's 3 s).
    const doc = scenes({ id: "a", anchorSec: 5, durationSec: 3 }, { id: "b", anchorSec: 13, durationSec: 2 });
    expect(overlayBaseTimeAt(doc, 2)).toBe(2);
    expect(overlayBaseTimeAt(doc, 7)).toBe(5);
    expect(overlayBaseTimeAt(doc, 12)).toBe(9);
    expect(overlayBaseTimeAt(doc, 14)).toBe(10);
    expect(overlayBaseTimeAt(doc, 20)).toBe(15);
  });
});

describe("overlayCompositeSpan", () => {
  test("an overlay before or after the scenes is one slice", () => {
    const doc = scenes({ id: "a", anchorSec: 5, durationSec: 3 });
    expect(overlayCompositeSpan(doc, { startSec: 1, endSec: 4 })).toEqual({ startSec: 1, endSec: 4, slices: [{ startSec: 1, endSec: 4 }] });
    expect(overlayCompositeSpan(doc, { startSec: 6, endSec: 7 })).toEqual({ startSec: 9, endSec: 10, slices: [{ startSec: 9, endSec: 10 }] });
  });

  test("an overlay across a scene is hidden while it plays", () => {
    const doc = scenes({ id: "a", anchorSec: 5, durationSec: 3 });
    expect(overlayCompositeSpan(doc, { startSec: 4, endSec: 6 })).toEqual({
      startSec: 4,
      endSec: 9,
      slices: [
        { startSec: 4, endSec: 5 },
        { startSec: 8, endSec: 9 },
      ],
    });
  });

  test("across two scenes: three slices", () => {
    const doc = scenes({ id: "a", anchorSec: 5, durationSec: 3 }, { id: "b", anchorSec: 13, durationSec: 2 });
    expect(overlayCompositeSpan(doc, { startSec: 4, endSec: 11 })?.slices).toEqual([
      { startSec: 4, endSec: 5 },
      { startSec: 8, endSec: 13 },
      { startSec: 15, endSec: 16 },
    ]);
  });

  test("an empty range has no span", () => {
    expect(overlayCompositeSpan(scenes(), { startSec: 3, endSec: 3 })).toBeNull();
  });
});
