import { describe, expect, test } from "bun:test";
import { buildGenerationContentPack } from "@narriflow/validators";
import {
  clipLengthsLabel,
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

  test("a known video length leaves out the lengths it has no room for, but never a chosen short one", () => {
    const short = ["under_30s", "30_to_59s", "60_to_89s", "90s_to_3m"] as const;
    expect(offeredClipLengths(["auto"], null)).toEqual([...short, "3_to_5m", "5_to_10m", "10_to_15m"]);
    expect(offeredClipLengths(["auto"], 90)).toEqual([...short]);
    // A long length needs a video twice its shortest clip.
    expect([359, 360, 600, 1200].map((sec) => offeredClipLengths(["auto"], sec).slice(short.length))).toEqual([[], ["3_to_5m"], ["3_to_5m", "5_to_10m"], ["3_to_5m", "5_to_10m", "10_to_15m"]]);
    expect(offeredClipLengths(["auto"], 89)).toEqual(["under_30s", "30_to_59s", "60_to_89s"]);
    expect(offeredClipLengths(["auto"], 29)).toEqual(["under_30s"]);
    expect(offeredClipLengths(["90s_to_3m"], 45)).toEqual(["under_30s", "30_to_59s", "90s_to_3m"]);
  });

  test("a chosen long length hides while the video has no room for it, unless no chosen length fits", () => {
    const short = ["under_30s", "30_to_59s", "60_to_89s", "90s_to_3m"] as const;
    expect(offeredClipLengths(["30_to_59s", "5_to_10m"], 599)).toEqual([...short, "3_to_5m"]);
    expect(offeredClipLengths(["30_to_59s", "5_to_10m"], 600)).toEqual([...short, "3_to_5m", "5_to_10m"]);
    // The run would be refused, so the length at fault stays in sight.
    expect(offeredClipLengths(["5_to_10m"], 599)).toEqual([...short, "3_to_5m", "5_to_10m"]);
  });

  test("the exact end of the video decides, so one that only rounds up to a length has no room for it", () => {
    expect(offeredClipLengths(["auto"], 29.999)).toEqual(["under_30s"]);
    expect(offeredClipLengths(["auto"], 30)).toEqual(["under_30s", "30_to_59s"]);
    expect(offeredClipLengths(["auto"], processedSeconds(89.9, { processingStartSec: 30, processingEndSec: null }))).toEqual(["under_30s", "30_to_59s"]);
    expect(offeredClipLengths(["auto"], processedSeconds(90, { processingStartSec: 30, processingEndSec: null }))).toEqual(["under_30s", "30_to_59s", "60_to_89s"]);
  });

  test("the choice is too long only when no chosen length fits", () => {
    expect(clipLengthsTooLong(["60_to_89s", "90s_to_3m"], 45)).toBe(true);
    expect(clipLengthsTooLong(["30_to_59s", "90s_to_3m"], 45)).toBe(false);
    expect(clipLengthsTooLong(["90s_to_3m"], null)).toBe(false);
    expect(clipLengthsTooLong(["auto"], 5)).toBe(false);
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
