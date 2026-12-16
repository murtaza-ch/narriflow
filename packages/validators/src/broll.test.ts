import { describe, expect, test } from "bun:test";
import {
  brollQueryForClip,
  pexelsOrientationForAspectRatio,
  planBrollWindow,
} from "./broll";

describe("brollQueryForClip", () => {
  test("strips stopwords and keeps the top meaningful words", () => {
    expect(brollQueryForClip("How to scale a SaaS startup")).toBe(
      "scale saas startup",
    );
  });

  test("returns null when nothing meaningful remains", () => {
    expect(brollQueryForClip("the a to of")).toBeNull();
    expect(brollQueryForClip("")).toBeNull();
  });

  test("strips hook-framing words that previously matched unsafe stock footage", () => {
    // Regression: "5 Mistakes That Are Killing Your Ads" naively reduced to
    // "mistakes killing ads" (matches literal violence footage on Pexels).
    expect(
      brollQueryForClip("5 Mistakes That Are Killing Your Ads"),
    ).toBe("ads");
    // "crushing" is stripped; the remaining concrete noun still survives.
    expect(brollQueryForClip("Crushing your competition")).toBe(
      "competition",
    );
  });

  test("strips purely numeric tokens", () => {
    expect(brollQueryForClip("Top 100 growth tactics")).toBe(
      "top growth tactics",
    );
  });

  test("keeps up to 4 words instead of 3", () => {
    expect(
      brollQueryForClip("Building modern distributed cloud systems fast"),
    ).toBe("building modern distributed cloud");
  });
});

describe("pexelsOrientationForAspectRatio", () => {
  test("maps every aspect ratio, including the 1:1 -> square fix", () => {
    expect(pexelsOrientationForAspectRatio("9:16")).toBe("portrait");
    expect(pexelsOrientationForAspectRatio("4:5")).toBe("portrait");
    expect(pexelsOrientationForAspectRatio("16:9")).toBe("landscape");
    expect(pexelsOrientationForAspectRatio("1:1")).toBe("square");
  });
});

describe("planBrollWindow (single-cutaway manual pick)", () => {
  test("returns null for clips that are too short", () => {
    expect(planBrollWindow(8, 10)).toBeNull();
  });

  test("places a bounded cutaway after the hook", () => {
    const w = planBrollWindow(40, 10);
    expect(w).not.toBeNull();
    expect(w!.startSec).toBeGreaterThanOrEqual(4);
    expect(w!.endSec).toBeGreaterThan(w!.startSec);
    expect(w!.endSec - w!.startSec).toBeLessThanOrEqual(3.5 + 0.01);
  });

  test("never exceeds the available b-roll duration", () => {
    const w = planBrollWindow(40, 2);
    expect(w).not.toBeNull();
    expect(w!.endSec - w!.startSec).toBeLessThanOrEqual(2);
  });
});
