import { describe, expect, test } from "bun:test";
import { z } from "zod";

import {
  analyzeSpeechCleanupRequestSchema,
  analyzeSpeechCleanupResponseSchema,
  defaultAiSpeechCleanup,
  defaultRuleSpeechCleanup,
  resolveAiCleanupItems,
  ruleFallbackForAi,
  speechCleanupAsksModel,
  speechCleanupDebitSeconds,
  speechCleanupSettingsSchema,
  speechCleanupWords,
} from "./speech-cleanup";
import type { AiCleanupItem } from "./speech-cleanup";
import type { TranscriptUtterance } from "./transcript";

describe("speechCleanupSettingsSchema", () => {
  const holder = z.object({ speechCleanup: speechCleanupSettingsSchema });

  test("omitted or undefined parses to off", () => {
    expect(holder.parse({}).speechCleanup).toEqual({ mode: "off" });
    expect(speechCleanupSettingsSchema.parse(undefined)).toEqual({ mode: "off" });
  });

  test("parses each mode", () => {
    expect(speechCleanupSettingsSchema.parse(defaultAiSpeechCleanup())).toEqual({ mode: "ai", pauses: "balanced", fillers: "balanced", badTakes: true });
    expect(speechCleanupSettingsSchema.parse(defaultRuleSpeechCleanup())).toEqual({ mode: "rule", pauses: "balanced", fillers: ["hesitation", "stutter"] });
    expect(speechCleanupSettingsSchema.parse({ mode: "rule", pauses: { minPauseSec: 0.8 }, fillers: ["like", "yeah"] })).toEqual({
      mode: "rule",
      pauses: { minPauseSec: 0.8 },
      fillers: ["like", "yeah"],
    });
  });

  test("strict: unknown keys and values are refused", () => {
    for (const bad of [
      { mode: "off", pauses: "light" },
      { mode: "ai", pauses: "balanced", fillers: "balanced", badTakes: true, extra: 1 },
      { mode: "ai", pauses: "balanced", fillers: "aggressive", badTakes: true },
      { mode: "ai", pauses: "balanced", fillers: "balanced" },
      { mode: "rule", pauses: { minPauseSec: 0.8, padSec: 0.1 }, fillers: [] },
      { mode: "rule", pauses: { minPauseSec: 0.2 }, fillers: [] },
      { mode: "rule", pauses: { minPauseSec: 3.1 }, fillers: [] },
      { mode: "rule", pauses: "balanced", fillers: ["hesitation", "hesitation"] },
      { mode: "rule", pauses: "balanced", fillers: ["basically"] },
      { mode: "auto" },
      { pauses: "balanced" },
    ]) {
      expect(speechCleanupSettingsSchema.safeParse(bad).success).toBe(false);
    }
  });

  test("only AI fillers or bad takes ask the model", () => {
    expect(speechCleanupAsksModel(defaultAiSpeechCleanup())).toBe(true);
    expect(speechCleanupAsksModel({ mode: "ai", pauses: "balanced", fillers: "off", badTakes: true })).toBe(true);
    expect(speechCleanupAsksModel({ mode: "ai", pauses: "balanced", fillers: "off", badTakes: false })).toBe(false);
    expect(speechCleanupAsksModel(defaultRuleSpeechCleanup())).toBe(false);
    expect(speechCleanupAsksModel({ mode: "off" })).toBe(false);
  });

  test("AI fallback keeps pauses and uses the default word categories", () => {
    expect(ruleFallbackForAi({ pauses: "light", fillers: "balanced" })).toEqual({ mode: "rule", pauses: "light", fillers: ["hesitation", "stutter"] });
    expect(ruleFallbackForAi({ pauses: "off", fillers: "off" })).toEqual({ mode: "rule", pauses: "off", fillers: [] });
  });
});

describe("speechCleanupDebitSeconds", () => {
  test("whole started minutes from integer milliseconds", () => {
    expect(speechCleanupDebitSeconds(0)).toBe(0);
    expect(speechCleanupDebitSeconds(1)).toBe(60);
    expect(speechCleanupDebitSeconds(59_999)).toBe(60);
    expect(speechCleanupDebitSeconds(60_000)).toBe(60);
    expect(speechCleanupDebitSeconds(60_001)).toBe(120);
    expect(speechCleanupDebitSeconds(180_000)).toBe(180);
  });

  test("refuses non-integer or negative input", () => {
    expect(() => speechCleanupDebitSeconds(60.5)).toThrow();
    expect(() => speechCleanupDebitSeconds(-1)).toThrow();
  });
});

describe("analyze route schemas", () => {
  test("request is strict", () => {
    const settings = { pauses: "balanced", fillers: "light", badTakes: false };
    expect(analyzeSpeechCleanupRequestSchema.parse({ editorRevision: 3, settings })).toEqual({ editorRevision: 3, settings: { pauses: "balanced", fillers: "light", badTakes: false } });
    expect(analyzeSpeechCleanupRequestSchema.safeParse({ editorRevision: 3, settings, clipId: "x" }).success).toBe(false);
    expect(analyzeSpeechCleanupRequestSchema.safeParse({ editorRevision: 1.5, settings }).success).toBe(false);
  });

  test("response carries items, charge and fallback reason", () => {
    const response = {
      analysisId: "a1",
      status: "fallback",
      fallbackReason: "timeout",
      charge: { credits: 0, cached: false },
      items: [{ id: "ai:1-2", kind: "false_start", fromWordId: 1, toWordId: 2, startSec: 1, endSec: 1.6, text: "I was" }],
    };
    expect(analyzeSpeechCleanupResponseSchema.parse(response)).toEqual(response as never);
    expect(analyzeSpeechCleanupResponseSchema.safeParse({ ...response, fallbackReason: "busy" }).success).toBe(false);
    expect(analyzeSpeechCleanupResponseSchema.safeParse({ ...response, items: [{ ...response.items[0], kind: "pause" }] }).success).toBe(false);
  });
});

describe("speechCleanupWords", () => {
  const utterance = (index: number, speaker: number | null, words: [string, number, number][]): TranscriptUtterance => ({
    index,
    speaker,
    speakerLabel: "S",
    startSec: words[0]![1],
    endSec: words.at(-1)![2],
    text: words.map((w) => w[0]).join(" "),
    confidence: null,
    words: words.map(([word, startSec, endSec]) => ({ word, startSec, endSec, confidence: null })),
  });

  test("ids are ordinals inside the window; turns are same-speaker runs across utterances", () => {
    const words = speechCleanupWords(
      [
        utterance(0, 0, [["before", 0, 0.5], ["Hello.", 1, 1.4]]),
        utterance(1, 0, [["Again.", 1.5, 1.9]]),
        utterance(2, 1, [["Hi.", 2, 2.3]]),
        utterance(3, null, [["Null", 2.4, 2.6], ["after", 9, 9.5]]),
      ],
      { startSec: 0.98, endSec: 3 },
    );
    expect(words.map((w) => [w.id, w.text, w.speaker, w.turn])).toEqual([
      [0, "Hello.", 0, 0],
      [1, "Again.", 0, 0],
      [2, "Hi.", 1, 1],
      [3, "Null", 0, 2],
    ]);
  });
});

describe("resolveAiCleanupItems (V7)", () => {
  const utterance = (index: number, words: [string, number, number][]): TranscriptUtterance => ({
    index, speaker: 0, speakerLabel: "S", startSec: words[0]![1], endSec: words.at(-1)![2], text: "", confidence: null,
    words: words.map(([word, startSec, endSec]) => ({ word, startSec, endSec, confidence: null })),
  });
  const source = [utterance(0, [["well", 9.8, 10.2], ["um", 10.3, 10.5], ["we", 10.6, 10.8], ["um", 11.0, 11.2], ["go.", 11.3, 11.6]])];
  const server = speechCleanupWords(source, { startSec: 10, endSec: 12 });
  const item = (from: number, to: number): AiCleanupItem => {
    const span = server.slice(from, to + 1);
    return { id: `ai:${from}-${to}`, kind: "hesitation", fromWordId: from, toWordId: to, startSec: span[0]!.startSec, endSec: span.at(-1)!.endSec, text: span.map((w) => w.text).join(" ") };
  };

  test("the canonical list leaves out a word that starts before the window", () => {
    expect(server.map((w) => w.text)).toEqual(["um", "we", "um", "go."]);
  });

  test("an item resolves by time, so a list with one more word at the front still cuts the same word", () => {
    // Sol 7: Studio's list kept "well" (9.8-10.2), so ordinal 0 there is "well", not "um".
    const studio = speechCleanupWords(source, { startSec: 9.8, endSec: 12 });
    const { resolved, rejected } = resolveAiCleanupItems(studio, [item(0, 0), item(2, 2)]);
    expect(rejected).toEqual([]);
    expect(resolved.map((r) => [r.item.id, r.wordIds, studio[r.wordIds[0]!]!.startSec])).toEqual([["ai:0-0", [1], 10.3], ["ai:2-2", [3], 11]]);
  });

  test("an ordinal that now names another occurrence is not cut", () => {
    // Astra 6: the first "um" is gone from this list; ordinal 0 lands on the second "um" (same text, other time).
    const shifted = speechCleanupWords([utterance(0, [["um", 11.0, 11.2], ["go.", 11.3, 11.6]])], { startSec: 10, endSec: 12 });
    const { resolved, rejected } = resolveAiCleanupItems(shifted, [item(0, 0)]);
    expect(resolved).toEqual([]);
    expect(rejected.map((r) => [r.item.id, r.reason])).toEqual([["ai:0-0", "timing_mismatch"]]);
  });

  test("an edited word at the same time is a text mismatch", () => {
    const edited = speechCleanupWords([utterance(0, [["uh", 10.3, 10.5], ["we", 10.6, 10.8]])], { startSec: 10, endSec: 12 });
    expect(resolveAiCleanupItems(edited, [item(0, 0)]).rejected.map((r) => r.reason)).toEqual(["text_mismatch"]);
  });
});
