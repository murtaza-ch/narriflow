import { describe, expect, test } from "bun:test";
import { CLIP_LENGTH_INTERVALS, EXPLICIT_CLIP_LENGTH_RANGES, clipDurationWithinBounds, clipLengthInInterval, clipLengthOffered, clipLengthsExceedSource, millisecondInside, offeredClipLengthRanges, type ClipLengthRange } from ".";

describe("a clip length in an interval", () => {
  const ranges = (ms: number) => Object.entries(CLIP_LENGTH_INTERVALS).filter(([, interval]) => clipLengthInInterval(ms, interval)).map(([range]) => range);

  test("every short boundary belongs to exactly one of two neighbouring ranges", () => {
    expect([9_999, 10_000, 29_999, 30_000, 59_999, 60_000, 89_999, 90_000, 179_999].map(ranges)).toEqual([[], ["under_30s"], ["under_30s"], ["30_to_59s"], ["30_to_59s"],
      ["60_to_89s"], ["60_to_89s"], ["90s_to_3m"], ["90s_to_3m"]]);
  });

  test("exactly three minutes fits two families, every other long boundary one range, and fifteen minutes is the last length", () => {
    expect([180_000, 180_001, 299_999, 300_000, 300_001, 599_999, 600_000, 600_001, 899_999, 900_000, 900_001].map(ranges)).toEqual([["90s_to_3m", "3_to_5m"], ["3_to_5m"], ["3_to_5m"],
      ["5_to_10m"], ["5_to_10m"], ["5_to_10m"], ["10_to_15m"], ["10_to_15m"], ["10_to_15m"], ["10_to_15m"], []]);
  });

  test("the window policy allows fifteen minutes for a detected clip and three for a whole-source one", () => {
    expect([900, 900.002].map((sec) => clipDurationWithinBounds(sec, false))).toEqual([true, false]);
    expect([180.499, 180.5].map((sec) => clipDurationWithinBounds(sec, true))).toEqual([true, false]);
  });
});

test("the millisecond beside a hard edge is never outside it", () => {
  expect([millisecondInside(10.0004, "start"), millisecondInside(10.0006, "start"), millisecondInside(10, "start")]).toEqual([10_001, 10_001, 10_000]);
  expect([millisecondInside(10.0004, "end"), millisecondInside(10.0006, "end"), millisecondInside(10, "end")]).toEqual([10_000, 10_000, 10_000]);
});

describe("lengths a source is too short for", () => {
  const exceeds = (clipLengthRanges: ClipLengthRange[], durationSec: number, over: { processingStartSec?: number; processingEndSec?: number; probeDurationSec?: number } = {}) =>
    clipLengthsExceedSource({ clipLengthRanges, processingStartSec: over.processingStartSec ?? null, processingEndSec: over.processingEndSec ?? null }, { durationSec, probeDurationSec: over.probeDurationSec ?? null });

  test("the shortest chosen length decides, and Auto is never too long", () => {
    expect(exceeds(["auto"], 5)).toBe(false);
    expect([exceeds(["under_30s"], 9.999), exceeds(["under_30s"], 10)]).toEqual([true, false]);
    expect([exceeds(["30_to_59s", "90s_to_3m"], 30), exceeds(["60_to_89s", "90s_to_3m"], 30)]).toEqual([false, true]);
  });

  test("a short length is offered from its minimum, a longer one from twice its minimum", () => {
    const offered = (ms: number) => EXPLICIT_CLIP_LENGTH_RANGES.filter((range) => clipLengthOffered(range, ms));
    const short: ClipLengthRange[] = ["under_30s", "30_to_59s", "60_to_89s", "90s_to_3m"];
    expect([9_999, 10_000, 89_999, 90_000].map((ms) => offered(ms).length)).toEqual([0, 1, 3, 4]);
    expect([359_999, 360_000, 599_999, 600_000, 1_199_999, 1_200_000].map(offered)).toEqual([[...short], [...short, "3_to_5m"], [...short, "3_to_5m"], [...short, "3_to_5m", "5_to_10m"],
      [...short, "3_to_5m", "5_to_10m"], [...EXPLICIT_CLIP_LENGTH_RANGES]]);
    expect(clipLengthOffered("auto", 1)).toBe(true);
  });

  test("keeps the chosen lengths that are offered, and exceeds the source only when none is left", () => {
    const offered = (clipLengthRanges: ClipLengthRange[], processingEndSec: number) =>
      offeredClipLengthRanges({ clipLengthRanges, processingStartSec: 60, processingEndSec }, { durationSec: 3600, probeDurationSec: null });
    expect(offered(["90s_to_3m", "3_to_5m", "10_to_15m"], 660)).toEqual(["90s_to_3m", "3_to_5m"]);
    expect(offered(["5_to_10m", "10_to_15m"], 659.999)).toEqual([]);
    expect([exceeds(["3_to_5m"], 359.999), exceeds(["3_to_5m"], 360), exceeds(["under_30s", "10_to_15m"], 30)]).toEqual([true, false, false]);
    expect([exceeds(["5_to_10m", "10_to_15m"], 599.999), exceeds(["5_to_10m", "10_to_15m"], 600)]).toEqual([true, false]);
  });

  test("measures the processed part, inside the source's exact end", () => {
    expect(exceeds(["30_to_59s"], 600, { processingStartSec: 100, processingEndSec: 129 })).toBe(true);
    expect(exceeds(["30_to_59s"], 600, { processingStartSec: 100, processingEndSec: 130 })).toBe(false);
    // The rounded duration says 30 s; the file ends a millisecond earlier.
    expect(exceeds(["30_to_59s"], 30, { probeDurationSec: 29.9994 })).toBe(true);
    expect(exceeds(["30_to_59s"], 125, { processingStartSec: 100, processingEndSec: 200 })).toBe(true);
  });
});
