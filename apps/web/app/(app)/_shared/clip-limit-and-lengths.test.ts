import { describe, expect, test } from "bun:test";
import { buildGenerationContentPack } from "@narriflow/validators";
import {
  clipLengthsLabel,
  clipLengthsThatFit,
  clipLengthsTooLong,
  clipLimitLabel,
  clipLimitPhrase,
  generationLabel,
  offeredClipLengths,
  processedSeconds,
  toggleClipLength,
} from "./clip-limit-and-lengths";

describe("clip lengths", () => {
  test("a length turns Auto off, lengths combine shortest first, and clearing the last one turns Auto back on", () => {
    expect(toggleClipLength(["auto"], "60_to_89s")).toEqual(["60_to_89s"]);
    expect(toggleClipLength(["60_to_89s"], "under_30s")).toEqual(["under_30s", "60_to_89s"]);
    expect(toggleClipLength(["under_30s", "60_to_89s"], "under_30s")).toEqual(["60_to_89s"]);
    expect(toggleClipLength(["60_to_89s"], "60_to_89s")).toEqual(["auto"]);
    expect(toggleClipLength(["under_30s", "60_to_89s"], "auto")).toEqual(["auto"]);
    expect(toggleClipLength(["auto"], "auto")).toEqual(["auto"]);
  });

  test("clearing the last length on show turns Auto on, even when one the video has no room for was chosen too", () => {
    expect(toggleClipLength(["5_to_10m", "10_to_15m"], "5_to_10m", 900)).toEqual(["auto"]);
    expect(toggleClipLength(["5_to_10m", "10_to_15m"], "5_to_10m", 1200)).toEqual(["10_to_15m"]);
    expect(toggleClipLength(["10_to_15m"], "5_to_10m", 900)).toEqual(["5_to_10m", "10_to_15m"]);
  });

  test("a known video length leaves out the lengths it has no room for", () => {
    const short = ["under_30s", "30_to_59s", "60_to_89s", "90s_to_3m"] as const;
    expect(offeredClipLengths(null)).toEqual([...short, "3_to_5m", "5_to_10m", "10_to_15m"]);
    expect(offeredClipLengths(90)).toEqual([...short]);
    // A long length needs a video twice its shortest clip.
    expect([359, 360, 600, 1199, 1200].map((sec) => offeredClipLengths(sec).slice(short.length))).toEqual([[], ["3_to_5m"], ["3_to_5m", "5_to_10m"], ["3_to_5m", "5_to_10m"], ["3_to_5m", "5_to_10m", "10_to_15m"]]);
    expect(offeredClipLengths(89)).toEqual(["under_30s", "30_to_59s", "60_to_89s"]);
    expect(offeredClipLengths(29)).toEqual(["under_30s"]);
    expect(offeredClipLengths(45)).toEqual(["under_30s", "30_to_59s"]);
  });

  test("the exact end of the video decides, so one that only rounds up to a length has no room for it", () => {
    expect(offeredClipLengths(29.999)).toEqual(["under_30s"]);
    expect(offeredClipLengths(30)).toEqual(["under_30s", "30_to_59s"]);
    expect(offeredClipLengths(processedSeconds(89.9, { processingStartSec: 30, processingEndSec: null }))).toEqual(["under_30s", "30_to_59s"]);
    expect(offeredClipLengths(processedSeconds(90, { processingStartSec: 30, processingEndSec: null }))).toEqual(["under_30s", "30_to_59s", "60_to_89s"]);
  });

  test("the choice is too long only when no chosen length fits", () => {
    expect(clipLengthsTooLong(["60_to_89s", "90s_to_3m"], 45)).toBe(true);
    expect(clipLengthsTooLong(["30_to_59s", "90s_to_3m"], 45)).toBe(false);
    expect(clipLengthsTooLong(["90s_to_3m"], null)).toBe(false);
    expect(clipLengthsTooLong(["auto"], 5)).toBe(false);
    // A source that reports 0 has not been measured.
    expect(processedSeconds(0, { processingStartSec: null, processingEndSec: null })).toBeNull();
  });

  test("the summary names the lengths the run searches", () => {
    expect(clipLengthsThatFit(["30_to_59s", "3_to_5m"], 359)).toEqual(["30_to_59s"]);
    expect(clipLengthsThatFit(["30_to_59s", "3_to_5m"], 360)).toEqual(["30_to_59s", "3_to_5m"]);
    expect(clipLengthsThatFit(["3_to_5m"], 359)).toEqual(["3_to_5m"]);
    expect(clipLengthsThatFit(["auto"], 5)).toEqual(["auto"]);
  });

  test("the video's length is the part that is processed, when only part of it is", () => {
    const whole = { processingStartSec: null, processingEndSec: null };
    expect(processedSeconds(null, whole)).toBeNull();
    expect(processedSeconds(600, whole)).toBe(600);
    expect(processedSeconds(null, { processingStartSec: 20, processingEndSec: 65 })).toBe(45);
    expect(processedSeconds(50, { processingStartSec: 20, processingEndSec: 65 })).toBe(30);
  });

  test("labels say what will be made", () => {
    expect([clipLimitLabel(null), clipLimitLabel(1), clipLimitLabel(10)]).toEqual(["All good clips", "Up to 1 clip", "Up to 10 clips"]);
    expect(clipLimitPhrase(null)).toBe("all good clips");
    expect(clipLengthsLabel(["auto"])).toBeNull();
    expect(clipLengthsLabel(["under_30s", "90s_to_3m"])).toBe("<30s, 90s–3m");
    expect(generationLabel(buildGenerationContentPack({ maxClips: 10, clipLengthRanges: ["30_to_59s"] }))).toBe("Up to 10 clips · 30–59s");
    expect(generationLabel(buildGenerationContentPack())).toBe("All good clips");
    expect(generationLabel(buildGenerationContentPack({ mode: "caption_only", maxClips: 10 }))).toBe("Captions only");
  });
});
