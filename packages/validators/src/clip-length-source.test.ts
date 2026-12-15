import { describe, expect, test } from "bun:test";
import { CLIP_LENGTH_INTERVALS, clipLengthInInterval, clipLengthsExceedSource, millisecondInside, type ClipLengthRange } from ".";

describe("a clip length in an interval", () => {
  test("every boundary belongs to exactly one of two neighbouring ranges, and three minutes is the last length", () => {
    const ranges = (ms: number) => Object.entries(CLIP_LENGTH_INTERVALS).filter(([, interval]) => clipLengthInInterval(ms, interval)).map(([range]) => range);
    expect([9_999, 10_000, 29_999, 30_000, 59_999, 60_000, 89_999, 90_000, 180_000, 180_001].map(ranges)).toEqual([[], ["under_30s"], ["under_30s"], ["30_to_59s"], ["30_to_59s"],
      ["60_to_89s"], ["60_to_89s"], ["90s_to_3m"], ["90s_to_3m"], []]);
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

  test("measures the processed part, inside the source's exact end", () => {
    expect(exceeds(["30_to_59s"], 600, { processingStartSec: 100, processingEndSec: 129 })).toBe(true);
    expect(exceeds(["30_to_59s"], 600, { processingStartSec: 100, processingEndSec: 130 })).toBe(false);
    // The rounded duration says 30 s; the file ends a millisecond earlier.
    expect(exceeds(["30_to_59s"], 30, { probeDurationSec: 29.9994 })).toBe(true);
    expect(exceeds(["30_to_59s"], 125, { processingStartSec: 100, processingEndSec: 200 })).toBe(true);
  });
});
