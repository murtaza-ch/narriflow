import { describe, expect, test } from "bun:test";
import { clipLengthsLabel, clipLimitLabel, clipLimitPhrase, offeredClipLengths, processedSeconds, toggleClipLength } from "./clip-limit-and-lengths";

describe("clip lengths", () => {
  test("a length turns Auto off, lengths combine shortest first, and clearing the last one turns Auto back on", () => {
    expect(toggleClipLength(["auto"], "60_to_89s")).toEqual(["60_to_89s"]);
    expect(toggleClipLength(["60_to_89s"], "under_30s")).toEqual(["under_30s", "60_to_89s"]);
    expect(toggleClipLength(["under_30s", "60_to_89s"], "under_30s")).toEqual(["60_to_89s"]);
    expect(toggleClipLength(["60_to_89s"], "60_to_89s")).toEqual(["auto"]);
    expect(toggleClipLength(["under_30s", "60_to_89s"], "auto")).toEqual(["auto"]);
    expect(toggleClipLength(["auto"], "auto")).toEqual(["auto"]);
  });

  test("a known video length leaves out the lengths it has no room for, but never a chosen one", () => {
    const all = ["under_30s", "30_to_59s", "60_to_89s", "90s_to_3m"] as const;
    expect(offeredClipLengths(["auto"], null)).toEqual([...all]);
    expect(offeredClipLengths(["auto"], 90)).toEqual([...all]);
    expect(offeredClipLengths(["auto"], 89)).toEqual(["under_30s", "30_to_59s", "60_to_89s"]);
    expect(offeredClipLengths(["auto"], 29)).toEqual(["under_30s"]);
    expect(offeredClipLengths(["90s_to_3m"], 45)).toEqual(["under_30s", "30_to_59s", "90s_to_3m"]);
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
  });
});
