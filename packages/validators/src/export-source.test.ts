import { describe, expect, test } from "bun:test";
import { clip4kRefusal, MAX_4K_CLIP_SECONDS, sourceSupports4k } from "./export-source";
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

describe("clip4kRefusal", () => {
  const refusal = (durationSec: number) => clip4kRefusal({ sourceSupports4k: true, durationSec });

  test("judges the length a person is shown, in tenths of a second", () => {
    // Shown as the limit itself: an exact comparison would offer 4K on the card and refuse the export.
    expect(refusal(MAX_4K_CLIP_SECONDS + 0.04)).toBeNull();
    expect(refusal(MAX_4K_CLIP_SECONDS + 0.06)).toBe("clip_length");
    expect(refusal(MAX_4K_CLIP_SECONDS + 0.1)).toBe("clip_length");
  });

  test("the card's rounded length and the exact one get the same answer", () => {
    for (let ms = -200; ms <= 200; ms += 1) {
      const exact = MAX_4K_CLIP_SECONDS + ms / 1000;
      expect(refusal(exact)).toBe(refusal(Math.round(exact * 10) / 10));
    }
  });
});
