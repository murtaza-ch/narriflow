import { describe, expect, test } from "bun:test";
import { sourceSupports4k } from "./export-source";
import type { SourceProbe } from "./source-probe";

const probe = (width: number, height: number): SourceProbe => ({
  durationSec: 60,
  video: { width, height, frameRate: { numerator: 30, denominator: 1 }, startTimecode: null },
  audio: null,
});

describe("sourceSupports4k", () => {
  test.each([
    [3840, 2160], [2160, 3840], [4096, 2160], [2880, 2880],
    // Real 4K footage that a pixel-count rule refuses.
    [3840, 2158], [3840, 1920], [3840, 1600],
  ])("accepts %dx%d", (width, height) => expect(sourceSupports4k(probe(width, height))).toBe(true));

  test.each([[1920, 1080], [2560, 1440], [1440, 2560], [3440, 1440], [3600, 2024], [2704, 2028]])(
    "refuses %dx%d",
    (width, height) => expect(sourceSupports4k(probe(width, height))).toBe(false),
  );

  test("refuses audio-only and unmeasured sources", () => {
    expect(sourceSupports4k({ ...probe(3840, 2160), video: null })).toBe(false);
    expect(sourceSupports4k(null)).toBe(false);
  });
});
