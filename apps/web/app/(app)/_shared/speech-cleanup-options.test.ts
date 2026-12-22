import { describe, expect, test } from "bun:test";
import { defaultAiSpeechCleanup, defaultRuleSpeechCleanup, type SpeechCleanupSettings } from "@narriflow/validators";
import {
  rulePausesAt,
  rulePauseSeconds,
  speechCleanupCreditEstimate,
  speechCleanupCreditLine,
  speechCleanupForMode,
  speechCleanupRemovals,
  speechCleanupSummary,
} from "./speech-cleanup-options";

const ai = defaultAiSpeechCleanup();
const pausesOnly: SpeechCleanupSettings = { mode: "ai", pauses: "balanced", fillers: "off", badTakes: false };

describe("the AI cleanup estimate", () => {
  test("a clip limit times the longest allowed clip, in started minutes", () => {
    expect(speechCleanupCreditEstimate(ai, { maxClips: 6, clipLengthRanges: ["30_to_59s"] }, null)).toEqual({ credits: 6, estimate: false });
    // 60–89 s clips can run to 89.999 s: two started minutes each.
    expect(speechCleanupCreditEstimate(ai, { maxClips: 5, clipLengthRanges: ["under_30s", "60_to_89s"] }, null)).toEqual({ credits: 10, estimate: false });
    // Auto's clips run to 3 minutes; the 90 s to 3 m range includes its end.
    expect(speechCleanupCreditEstimate(ai, { maxClips: 2, clipLengthRanges: ["auto"] }, null)).toEqual({ credits: 6, estimate: false });
    expect(speechCleanupCreditEstimate(ai, { maxClips: 2, clipLengthRanges: ["90s_to_3m"] }, null)).toEqual({ credits: 6, estimate: false });
  });

  test("a clip is never longer than the video", () => {
    expect(speechCleanupCreditEstimate(ai, { maxClips: 3, clipLengthRanges: ["auto"] }, 50)).toEqual({ credits: 3, estimate: false });
  });

  test("Auto counts guess from the video's length and say so; with no length there is no number", () => {
    expect(speechCleanupCreditEstimate(ai, { maxClips: null, clipLengthRanges: ["auto"] }, 3600)).toEqual({ credits: 60, estimate: true });
    expect(speechCleanupCreditEstimate(ai, { maxClips: null, clipLengthRanges: ["auto"] }, null)).toBeNull();
    expect(speechCleanupCreditLine(null, ai)).toBe("AI cleanup: 1 credit per clip minute");
    expect(speechCleanupCreditLine({ credits: 60, estimate: true }, ai)).toBe("AI cleanup: about 60 credits");
    expect(speechCleanupCreditLine({ credits: 1, estimate: false }, ai)).toBe("AI cleanup: up to 1 credit");
  });

  test("an Auto count's guess is not called a maximum: shorter clips can cost more", () => {
    // 60 minutes in 3 to 5 minute clips is 12 clips of 5 credits, yet 100 clips under 30 s cost 100.
    const estimate = speechCleanupCreditEstimate(ai, { maxClips: null, clipLengthRanges: ["under_30s", "3_to_5m"] }, 3600);
    expect(estimate).toEqual({ credits: 60, estimate: true });
    expect(speechCleanupCreditLine(estimate, ai)).toBe("AI cleanup: about 60 credits");
  });

  test("free settings have no estimate and no line", () => {
    for (const settings of [{ mode: "off" } as const, defaultRuleSpeechCleanup(), pausesOnly]) {
      expect(speechCleanupCreditEstimate(settings, { maxClips: 4, clipLengthRanges: ["auto"] }, 600)).toBeNull();
      expect(speechCleanupCreditLine(null, settings)).toBeNull();
    }
  });
});

describe("speech cleanup in words", () => {
  test("summaries name the mode and what it removes", () => {
    expect(speechCleanupSummary({ mode: "off" })).toBe("Keeps the audio as recorded");
    expect(speechCleanupSummary(ai)).toBe("AI cleanup · Balanced pauses, Balanced fillers, bad takes");
    expect(speechCleanupSummary({ mode: "ai", pauses: "aggressive", fillers: "off", badTakes: false })).toBe("AI cleanup · Tight pauses");
    expect(speechCleanupSummary(defaultRuleSpeechCleanup())).toBe("Rule-based · pauses over 0.5 s, hesitation, stutter");
    expect(speechCleanupSummary({ mode: "rule", pauses: "off", fillers: [] })).toBe("Rule-based · nothing selected");
  });

  test("removals list pauses, filler words and bad takes", () => {
    expect(speechCleanupRemovals(ai)).toEqual(["pauses", "filler words", "bad takes"]);
    expect(speechCleanupRemovals({ mode: "rule", pauses: { minPauseSec: 2 }, fillers: [] })).toEqual(["pauses"]);
    expect(speechCleanupRemovals({ mode: "off" })).toEqual([]);
  });

  test("picking a mode starts from its defaults", () => {
    expect(speechCleanupForMode("ai")).toEqual(ai);
    expect(speechCleanupForMode("rule")).toEqual(defaultRuleSpeechCleanup());
    expect(speechCleanupForMode("off")).toEqual({ mode: "off" });
  });

  test("the pause slider rests on Balanced and rounds to a tenth", () => {
    expect(rulePauseSeconds("off")).toBe(0.5);
    expect(rulePauseSeconds({ minPauseSec: 1.3 })).toBe(1.3);
    expect(rulePausesAt(0.5)).toBe("balanced");
    expect(rulePausesAt(1.26)).toEqual({ minPauseSec: 1.3 });
  });
});
