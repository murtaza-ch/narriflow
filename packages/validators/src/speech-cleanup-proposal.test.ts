import { describe, expect, test } from "bun:test";

import { buildClipCutPlan, buildEditedTimeMap, normalizeDeletedRanges, sourceWordToEdited, type ClipWindow, type SourceRange } from "./edit-ranges";
import type { AiCleanupItem, SpeechCleanupSettings } from "./speech-cleanup";
import { subtractRanges } from "./speech-cleanup-pauses";
import { buildSpeechCleanupProposal, finalizeSpeechCleanup, type SpeechCleanupInput } from "./speech-cleanup-proposal";
import type { TranscriptUtterance, TranscriptWord } from "./transcript";

function utterance(index: number, speaker: number, words: [string, number, number][]): TranscriptUtterance {
  return {
    index,
    speaker,
    speakerLabel: `Speaker ${speaker + 1}`,
    startSec: words[0]![1],
    endSec: words.at(-1)![2],
    text: words.map((w) => w[0]).join(" "),
    confidence: null,
    words: words.map(([word, startSec, endSec]) => ({ word, startSec, endSec, confidence: null })),
  };
}

const window: ClipWindow = { startSec: 0, endSec: 10 };
const rule: SpeechCleanupSettings = { mode: "rule", pauses: "balanced", fillers: ["hesitation", "stutter"] };
const input = (over: Partial<SpeechCleanupInput>): SpeechCleanupInput => ({
  utterances: [], window, languageCode: "en", existingDeleted: [], pauseRanges: [], audioEvents: [], settings: rule, ...over,
});
const ranges = (cuts: SourceRange[]) => cuts.map((c) => [c.startSec, c.endSec]);

// "So, [0.3] um [0.3] we went there. [1.5 s pause] I, I think like, yes."
const speech = [
  utterance(0, 0, [["So,", 0, 0.4], ["um", 0.7, 1.0], ["we", 1.3, 1.5], ["went", 1.5, 1.8], ["there.", 1.8, 2.2]]),
  utterance(1, 0, [["I,", 3.7, 3.8], ["I", 3.85, 3.95], ["think", 3.95, 4.3], ["like,", 4.4, 4.6], ["yes.", 4.7, 5.0]]),
];
const quiet = [{ startSec: 0.4, endSec: 0.7 }, { startSec: 1.0, endSec: 1.3 }, { startSec: 2.2, endSec: 3.7 }, { startSec: 5.0, endSec: 10 }];

describe("buildSpeechCleanupProposal", () => {
  test("off proposes nothing", () => {
    const proposal = buildSpeechCleanupProposal(input({ utterances: speech, pauseRanges: quiet, settings: { mode: "off" } }));
    expect([proposal.status, proposal.items, proposal.cuts]).toEqual(["off", [], []]);
  });

  test("Rule mode: items by category, selected by settings, with finalized cuts", () => {
    const proposal = buildSpeechCleanupProposal(input({ utterances: speech, pauseRanges: quiet }));
    expect(proposal.items.map((i) => [i.category, i.text, i.selected])).toEqual([
      ["hesitation", "um", true],
      ["pause", "", true],
      ["stutter", "I,", true],
      ["pause", "", true],
    ]);
    // um: from 0.1 s after "So," to 0.2 s before "we". The pause keeps 0.1 s after "there."; its lead-in belonged to
    // "I,", which goes, so the pause joins the stutter cut (which stops at "I,": the next gap is under 0.2 s).
    expect(ranges(proposal.cuts)).toEqual([[0.5, 1.1], [2.3, 3.8], [5.1, 10]]);
    expect(proposal.removedSec).toBe(7);
  });

  test("finalize follows the person's selection", () => {
    const proposal = buildSpeechCleanupProposal(input({ utterances: speech, pauseRanges: quiet }));
    const byCategory = (category: string) => proposal.items.filter((i) => i.category === category).map((i) => i.id);
    expect(ranges(finalizeSpeechCleanup(proposal, byCategory("hesitation")).cuts)).toEqual([[0.5, 1.1]]);
    expect(finalizeSpeechCleanup(proposal, []).cuts).toEqual([]);
  });

  test("unmeasured pauses still allow word cleanup", () => {
    const proposal = buildSpeechCleanupProposal(input({ utterances: speech, pauseRanges: null }));
    expect(proposal.pauseStatus).toBe("unmeasured");
    expect(proposal.items.map((i) => i.category)).toEqual(["hesitation", "stutter"]);
  });

  test("a short kept word between two cuts stays renderable", () => {
    const words = [utterance(0, 0, [["so", 0, 0.3], ["um", 0.3, 0.5], ["I", 0.5, 0.55], ["um", 0.55, 0.8], ["go", 0.8, 1.1]])];
    const proposal = buildSpeechCleanupProposal(input({ utterances: words, pauseRanges: [], settings: { mode: "rule", pauses: "off", fillers: ["hesitation"] } }));
    expect(ranges(proposal.cuts)).toEqual([[0.3, 0.5], [0.6, 0.8]]);
    const plan = buildClipCutPlan(proposal.cuts, window);
    expect(plan.segments.some((s) => s.sourceStartSec <= 0.5 && s.sourceEndSec >= 0.55)).toBe(true);
  });

  test("a word another speaker talks over is not offered", () => {
    const overlap = [...speech, utterance(2, 1, [["mm", 0.75, 0.95]])];
    const proposal = buildSpeechCleanupProposal(input({ utterances: overlap, pauseRanges: quiet }));
    expect(proposal.items.some((i) => i.text === "um")).toBe(false);
    expect(proposal.cuts.some((c) => c.startSec < 0.95 && c.endSec > 0.75)).toBe(false);
  });

  test("a manual cut next to a proposed cut stays as it is", () => {
    const existingDeleted = [{ startSec: 2.6, endSec: 2.8 }, { startSec: 1.0, endSec: 1.3 }];
    const proposal = buildSpeechCleanupProposal(input({ utterances: speech, pauseRanges: quiet, existingDeleted }));
    const union = normalizeDeletedRanges([...existingDeleted, ...proposal.cuts], window);
    for (const cut of existingDeleted) expect(union.some((u) => u.startSec <= cut.startSec && u.endSec >= cut.endSec)).toBe(true);
    expect(proposal.cuts.some((c) => c.startSec < 2.8 && c.endSec > 2.6)).toBe(false);
    expect(ranges(union)).toEqual([[0.5, 1.3], [2.3, 3.8], [5.1, 10]]);
  });

  test("499 existing cuts: the union fits 500, shortest pause cuts dropped first", () => {
    const words: [string, number, number][] = [];
    const pauseRanges: SourceRange[] = [];
    const existingDeleted: SourceRange[] = [];
    for (let i = 0; i < 520; i++) {
      words.push([`w${i}`, i * 2, i * 2 + 1]);
      const gap = 1 + (i % 5) * 0.1;
      pauseRanges.push({ startSec: i * 2 + 1, endSec: i * 2 + 1 + gap - 0.01 });
      if (i < 499) existingDeleted.push({ startSec: i * 2 + 0.4, endSec: i * 2 + 0.5 });
    }
    const w = { startSec: 0, endSec: 1_040 };
    const proposal = buildSpeechCleanupProposal(input({ utterances: [utterance(0, 0, words)], window: w, pauseRanges, existingDeleted }));
    const union = normalizeDeletedRanges([...existingDeleted, ...proposal.cuts], w);
    expect(proposal.truncated).toBe(true);
    expect(union).toHaveLength(500);
    expect(proposal.items.filter((i) => i.category === "pause")).toHaveLength(520);
    expect(proposal.cuts).toHaveLength(1);
    expect(ranges(proposal.cuts)).toEqual([[1039.1, 1040]]);
    for (const cut of existingDeleted) expect(union.some((u) => u.startSec <= cut.startSec && u.endSec >= cut.endSec)).toBe(true);
  });

  test("AI mode: guarded items filtered by level; stale items dropped; false starts start 40 ms early", () => {
    const words = [utterance(0, 0, [["we", 0, 0.2], ["went--", 0.27, 0.6], ["we", 0.62, 0.8], ["drove", 0.8, 1.2], ["um", 1.3, 1.5], ["home.", 1.6, 2.0]])];
    const ai: AiCleanupItem[] = [
      { id: "ai:0-1", kind: "false_start", fromWordId: 0, toWordId: 1, startSec: 0, endSec: 0.6, text: "we went--" },
      { id: "ai:4-4", kind: "hesitation", fromWordId: 4, toWordId: 4, startSec: 1.3, endSec: 1.5, text: "um" },
      { id: "ai:5-5", kind: "discourse_filler", fromWordId: 5, toWordId: 5, startSec: 1.6, endSec: 2, text: "house." },
    ];
    const light = buildSpeechCleanupProposal(input({ utterances: words, pauseRanges: [], aiItems: ai, settings: { mode: "ai", pauses: "off", fillers: "light", badTakes: false } }));
    expect(light.items.map((i) => [i.id, i.selected])).toEqual([["ai:0-1", false], ["ai:4-4", true]]);
    expect(ranges(light.cuts)).toEqual([[1.3, 1.5]]);
    const words2 = [utterance(0, 0, [["so", 0, 0.2], ["we", 0.5, 0.7], ["went--", 0.7, 0.9], ["we", 0.95, 1.1], ["drove", 1.1, 1.4], ["home.", 1.5, 2.0]])];
    const ai2: AiCleanupItem[] = [{ id: "ai:1-2", kind: "false_start", fromWordId: 1, toWordId: 2, startSec: 0.5, endSec: 0.9, text: "we went--" }];
    const balanced = buildSpeechCleanupProposal(input({ utterances: words2, pauseRanges: [], aiItems: ai2, settings: { mode: "ai", pauses: "off", fillers: "balanced", badTakes: false } }));
    // A 0.3 s gap before "we": the cut starts 0.1 s after "so", already earlier than 40 ms. With a tight gap it starts
    // 40 ms before the word, never inside "so". It stops at "went--": the restart follows within 0.2 s.
    expect(ranges(balanced.cuts)).toEqual([[0.3, 0.9]]);
    // A gap of 0.5 s or more is pause removal's: unmeasured, only the 40 ms lead (the word's late-timed onset) goes.
    const wide = [utterance(0, 0, [["so", 0, 0.2], ["we", 0.8, 1.0], ["went--", 1.0, 1.2], ["we", 1.25, 1.4], ["drove", 1.4, 1.7], ["home.", 1.8, 2.3]])];
    const ai3: AiCleanupItem[] = [{ id: "ai:1-2", kind: "false_start", fromWordId: 1, toWordId: 2, startSec: 0.8, endSec: 1.2, text: "we went--" }];
    const w = buildSpeechCleanupProposal(input({ utterances: wide, pauseRanges: [], aiItems: ai3, settings: { mode: "ai", pauses: "off", fillers: "balanced", badTakes: false } }));
    expect(ranges(w.cuts)).toEqual([[0.76, 1.2]]);
    const tight = [utterance(0, 0, [["so", 0, 0.48], ["we", 0.5, 0.7], ["went--", 0.7, 0.9], ["we", 0.95, 1.1], ["drove", 1.1, 1.4], ["home.", 1.5, 2.0]])];
    const t = buildSpeechCleanupProposal(input({ utterances: tight, pauseRanges: [], aiItems: ai2, settings: { mode: "ai", pauses: "off", fillers: "balanced", badTakes: false } }));
    expect(ranges(t.cuts)).toEqual([[0.48, 0.9]]);
  });
});

describe("word cuts reach only into measured pauses (V1)", () => {
  const hesitationOnly = (pauses: SpeechCleanupSettings extends infer S ? S extends { mode: "rule"; pauses: infer P } ? P : never : never): SpeechCleanupSettings =>
    ({ mode: "rule", pauses, fillers: ["hesitation"] });

  test("Astra 5: a 3 s threshold never lets a filler take the 2.3 s gap before it", () => {
    // Was 0.5-3.1 (2.4 s). The 0.4 s gap after "um" closes up to Balanced padding; the 2.3 s gap stays.
    const words = [utterance(0, 0, [["well", 0, 0.4], ["um", 2.7, 2.9], ["yes", 3.3, 3.6]])];
    for (const pauseRanges of [null, []]) {
      const proposal = buildSpeechCleanupProposal(input({ utterances: words, pauseRanges, settings: hesitationOnly({ minPauseSec: 3 }) }));
      expect(ranges(proposal.cuts)).toEqual([[2.7, 3.1]]);
    }
  });

  test("Opus 3: keeping more pauses never removes more audio", () => {
    const words = [utterance(0, 0, [["so", 0, 0.4], ["um,", 2.9, 3.2], ["we", 5.2, 5.5]])];
    const w = { startSec: 0, endSec: 5.6 };
    for (const pauseRanges of [null, [], [{ startSec: 0.4, endSec: 2.9 }, { startSec: 3.2, endSec: 5.2 }]]) {
      for (const pauses of ["off", "balanced", { minPauseSec: 3 }] as const) {
        const proposal = buildSpeechCleanupProposal(input({ utterances: words, window: w, pauseRanges, settings: hesitationOnly(pauses) }));
        // The 2.5 s and 2.0 s gaps are pause removal's to judge; the hesitation's cut stops at the word. Only
        // Balanced pause removal, with the gaps measured, takes them (and joins across the removed "um,").
        const expected = pauses === "balanced" && pauseRanges?.length ? [[0.5, 5]] : [[2.9, 3.2]];
        expect(ranges(proposal.cuts), JSON.stringify({ pauseRanges, pauses })).toEqual(expected);
      }
    }
    // At Light, an "um" with 0.95 s and 0.9 s measured gaps loses only itself.
    const light = [utterance(0, 0, [["so", 0, 0.4], ["um", 1.35, 1.65], ["we", 2.55, 2.8]])];
    const proposal = buildSpeechCleanupProposal(input({ utterances: light, pauseRanges: [{ startSec: 0.4, endSec: 1.35 }, { startSec: 1.65, endSec: 2.55 }], settings: hesitationOnly("light") }));
    expect(ranges(proposal.cuts)).toEqual([[1.35, 1.65]]);
  });
});

describe("a bad take needs its later take (V4)", () => {
  // "okay" at 0; "we built this product" at 5.0-6.8 and again at 7.0-8.9; "and" at 9.
  const words = [utterance(0, 0, [["okay", 0, 0.4], ["we", 5, 5.4], ["built", 5.5, 5.9], ["this", 6, 6.3], ["product", 6.4, 6.8],
    ["we", 7, 7.4], ["built", 7.5, 7.9], ["this", 8, 8.3], ["product.", 8.4, 8.9], ["and", 9, 9.3]])];
  const badTake: AiCleanupItem = { id: "ai:1-4", kind: "bad_take", fromWordId: 1, toWordId: 4, startSec: 5, endSec: 6.8, text: "we built this product" };
  const ai = { mode: "ai", pauses: "off", fillers: "balanced", badTakes: true } as const;

  test("cut while the later take stays", () => {
    const proposal = buildSpeechCleanupProposal(input({ utterances: words, pauseRanges: [], aiItems: [badTake], settings: ai }));
    expect(ranges(proposal.cuts)).toEqual([[5, 6.8]]);
  });

  test("Astra 7: not offered when the person already removed the later take", () => {
    const proposal = buildSpeechCleanupProposal(input({ utterances: words, pauseRanges: [], aiItems: [badTake], settings: ai, existingDeleted: [{ startSec: 7, endSec: 8.9 }] }));
    expect(proposal.items).toEqual([]);
    expect(proposal.cuts).toEqual([]);
    expect(proposal.droppedAiItems).toEqual([{ id: "ai:1-4", reason: "missing_retake" }]);
  });

  test("finalize skips it when another chosen item removes the later take (a replayed result)", () => {
    const other: AiCleanupItem = { id: "ai:5-8", kind: "discourse_filler", fromWordId: 5, toWordId: 8, startSec: 7, endSec: 8.9, text: "we built this product." };
    const proposal = buildSpeechCleanupProposal(input({ utterances: words, pauseRanges: [], aiItems: [badTake, other], settings: ai }));
    const both = finalizeSpeechCleanup(proposal, ["ai:1-4", "ai:5-8"]);
    expect(both.skippedItemIds).toEqual(["ai:1-4"]);
    // Only the other item is cut; its 0.2 s gap to "product" closes up to 0.1 s.
    expect(ranges(both.cuts)).toEqual([[6.9, 8.9]]);
    expect(ranges(finalizeSpeechCleanup(proposal, ["ai:1-4"]).cuts)).toEqual([[5, 6.8]]);
  });
});

describe("the 30% cap applies to the finalized AI cuts (V5)", () => {
  // Sol 6: a 2.9 s "uhhh" in a 10 s clip passes the word-span cap; its measured short gaps grow the cut to 3.4 s.
  const words = [utterance(0, 0, [["so", 0, 1], ["uhhh", 1.4, 4.3], ["we", 4.7, 5], ["go.", 5.1, 5.5]])];
  const item: AiCleanupItem = { id: "ai:1-1", kind: "hesitation", fromWordId: 1, toWordId: 1, startSec: 1.4, endSec: 4.3, text: "uhhh" };
  const gaps = [{ startSec: 1, endSec: 1.4 }, { startSec: 4.3, endSec: 4.7 }];

  test("over the cap after extension: the AI cuts go, pause cuts stay", () => {
    const off = buildSpeechCleanupProposal(input({ utterances: words, pauseRanges: gaps, aiItems: [item], settings: { mode: "ai", pauses: "off", fillers: "light", badTakes: false } }));
    expect([off.aiOverLimit, off.cuts]).toEqual([true, []]);
    const withPauses = buildSpeechCleanupProposal(input({ utterances: words, pauseRanges: [...gaps, { startSec: 5.5, endSec: 10 }], aiItems: [item], settings: { mode: "ai", pauses: "balanced", fillers: "light", badTakes: false } }));
    expect(withPauses.aiOverLimit).toBe(true);
    expect(ranges(withPauses.cuts)).toEqual([[5.6, 10]]);
  });

  test("under the cap: cut", () => {
    // 0.6 s gaps are not absorbed, so the cut stays the word's 2.9 s.
    const apart = [utterance(0, 0, [["so", 0, 0.8], ["uhhh", 1.4, 4.3], ["we", 4.9, 5.2], ["go.", 5.3, 5.7]])];
    const proposal = buildSpeechCleanupProposal(input({ utterances: apart, pauseRanges: null, aiItems: [item], settings: { mode: "ai", pauses: "off", fillers: "light", badTakes: false } }));
    expect([proposal.aiOverLimit, ranges(proposal.cuts)]).toEqual([false, [[1.4, 4.3]]]);
  });
});

describe("AI items resolve against the canonical word list (V7)", () => {
  const words = [utterance(0, 0, [["so", 0, 0.3], ["um", 0.5, 0.7], ["we", 0.9, 1.1], ["um", 1.4, 1.6], ["go.", 1.8, 2.1]])];
  const ai = { mode: "ai", pauses: "off", fillers: "light", badTakes: false } as const;

  test("an item whose ordinal is off but whose time and text match cuts the word at that time", () => {
    const shifted: AiCleanupItem = { id: "ai:0-0", kind: "hesitation", fromWordId: 0, toWordId: 0, startSec: 1.4, endSec: 1.6, text: "um" };
    const proposal = buildSpeechCleanupProposal(input({ utterances: words, pauseRanges: null, aiItems: [shifted], settings: ai }));
    expect(proposal.items.map((i) => i.wordIds)).toEqual([[3]]);
    // The second "um" (1.4-1.6), with its 0.3 s gap to "we" closed up to 0.1 s.
    expect(ranges(proposal.cuts)).toEqual([[1.2, 1.6]]);
  });

  test("an item that matches no words is reported, never cut", () => {
    const stale: AiCleanupItem = { id: "ai:1-1", kind: "hesitation", fromWordId: 1, toWordId: 1, startSec: 3, endSec: 3.3, text: "um" };
    const edited: AiCleanupItem = { id: "ai:3-3", kind: "hesitation", fromWordId: 3, toWordId: 3, startSec: 1.4, endSec: 1.6, text: "uh" };
    const proposal = buildSpeechCleanupProposal(input({ utterances: words, pauseRanges: null, aiItems: [stale, edited], settings: ai }));
    expect([proposal.status, proposal.cuts]).toEqual(["nothing", []]);
    expect(proposal.droppedAiItems).toEqual([{ id: "ai:1-1", reason: "timing_mismatch" }, { id: "ai:3-3", reason: "text_mismatch" }]);
  });
});

// ---------- seeded properties ----------

function rng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const VOCAB = ["so", "we", "the", "Um,", "uh", "I,", "I", "like,", "you", "know,", "very,", "very", "kind", "of", "yeah,", "ER", "think", "the-"];

function randomCase(seed: number) {
  const r = rng(seed);
  const utterances: TranscriptUtterance[] = [];
  const speakers = 1 + Math.floor(r() * 3);
  for (let s = 0; s < speakers; s++) {
    let t = r() * 2;
    for (let u = 0; u < 3; u++) {
      const words: TranscriptWord[] = [];
      const count = 1 + Math.floor(r() * 15);
      for (let i = 0; i < count; i++) {
        t += r() < 0.25 ? 0.3 + r() * 2.5 : r() < 0.3 ? 0 : r() * 0.3;
        const length = r() < 0.04 ? 0 : r() < 0.2 ? 0.02 + r() * 0.06 : 0.03 + r() * 0.5;
        words.push({ word: VOCAB[Math.floor(r() * VOCAB.length)]!, startSec: +t.toFixed(3), endSec: +(t + length).toFixed(3), confidence: null });
        t += length;
      }
      utterances.push({ index: utterances.length, speaker: s, speakerLabel: `S${s}`, startSec: words[0]!.startSec, endSec: words.at(-1)!.endSec, text: "x", confidence: null, words });
    }
  }
  const all = utterances.flatMap((u) => u.words);
  const end = Math.max(...all.map((w) => w.endSec)) + r() * 2;
  const start = r() < 0.5 ? 0 : r() * 3;
  const w: ClipWindow = { startSec: +start.toFixed(3), endSec: +Math.max(start + 1, end * (0.5 + r() * 0.6)).toFixed(3) };
  // Pause Ranges: non-speech runs of a pretend VAD (word gaps, sometimes eaten by noise), centiseconds.
  const pauseRanges: SourceRange[] = [];
  const speechSpans = all.map((x) => ({ startSec: x.startSec - r() * 0.1, endSec: x.endSec + r() * 0.1 })).sort((a, b) => a.startSec - b.startSec);
  let cursor = 0;
  for (const span of [...speechSpans, { startSec: end + 5, endSec: end + 5 }]) {
    const a = Math.ceil(cursor * 100) / 100;
    const b = Math.floor(span.startSec * 100) / 100;
    if (b - a >= 0.2 && r() < 0.85) pauseRanges.push({ startSec: a, endSec: b });
    cursor = Math.max(cursor, span.endSec);
  }
  const audioEvents = r() < 0.4 ? [{ startSec: w.startSec + r() * 4, endSec: w.startSec + 4 + r(), label: "laughter" }] : [];
  const existingDeleted = r() < 0.4 ? [{ startSec: w.startSec + r() * 2, endSec: w.startSec + 2 + r() * 2 }] : [];
  return { utterances, window: w, pauseRanges: r() < 0.1 ? null : pauseRanges, audioEvents, existingDeleted, r };
}

describe("speech cleanup properties (seeded)", () => {
  test("every word not selected for removal stays renderable; existing deletions never change; the union fits", () => {
    for (let seed = 1; seed <= 1_500; seed++) {
      const c = randomCase(seed);
      const settings: SpeechCleanupSettings = { mode: "rule", pauses: (["light", "balanced", "aggressive"] as const)[seed % 3]!, fillers: ["hesitation", "stutter", "stutter_content", "you_know", "like", "kind_of_sort_of", "yeah"] };
      const proposal = buildSpeechCleanupProposal({ ...c, languageCode: "en", settings });
      const chosen = proposal.items.filter(() => c.r() < 0.7);
      const { cuts } = finalizeSpeechCleanup(proposal, chosen.map((i) => i.id));
      const ctx = `seed ${seed}`;

      for (let i = 0; i < cuts.length; i++) {
        expect(cuts[i]!.endSec > cuts[i]!.startSec, ctx).toBe(true);
        expect(cuts[i]!.startSec >= c.window.startSec - 1e-9 && cuts[i]!.endSec <= c.window.endSec + 1e-9, ctx).toBe(true);
        if (i > 0) expect(cuts[i]!.startSec > cuts[i - 1]!.endSec, ctx).toBe(true);
      }
      const union = normalizeDeletedRanges([...c.existingDeleted, ...cuts], c.window);
      expect(union.length <= 500, ctx).toBe(true);
      for (const e of normalizeDeletedRanges(c.existingDeleted, c.window)) expect(union.some((u) => u.startSec <= e.startSec + 1e-9 && u.endSec >= e.endSec - 1e-9), ctx).toBe(true);

      const before = buildClipCutPlan(c.existingDeleted, c.window);
      const after = buildClipCutPlan([...c.existingDeleted, ...cuts], c.window);
      if (cuts.length > 0) expect(after.isEmpty, ctx).toBe(false);
      const selected = new Set(chosen.flatMap((i) => i.wordIds.map((id) => proposal.context.words[id]!.source)));
      const keptBy = (plan: typeof before, word: TranscriptWord) => plan.segments.some((s) => s.sourceStartSec <= word.startSec + 1e-6 && s.sourceEndSec >= word.endSec - 1e-6);
      for (const word of c.utterances.flatMap((u) => u.words)) {
        if (selected.has(word) || !(word.endSec > word.startSec) || word.startSec < c.window.startSec || word.endSec > c.window.endSec) continue;
        if (!keptBy(before, word)) continue;
        if (!keptBy(after, word)) throw new Error(`${ctx}: lost "${word.word}" ${word.startSec}-${word.endSec}; cuts ${JSON.stringify(cuts)}`);
      }
      // V1: outside measured Pause Ranges a cut takes only selected words and transcript gaps under 0.5 s that touch one.
      const inWindow = c.utterances.flatMap((u) => u.words).filter((x) => x.endSec > c.window.startSec && x.startSec < c.window.endSec);
      const wordSpans = [...selected].map((w) => ({ startSec: w.startSec, endSec: w.endSec }));
      const shortGaps = [...selected].flatMap((s) => {
        const others = inWindow.filter((x) => x !== s);
        const prevEnd = Math.max(c.window.startSec, ...others.filter((x) => x.endSec <= s.startSec + 1e-6).map((x) => Math.max(x.endSec, x.startSec + 0.01)));
        const nextStart = Math.min(c.window.endSec, ...others.filter((x) => x.startSec >= s.endSec - 1e-6).map((x) => x.startSec));
        return [{ startSec: prevEnd, endSec: s.startSec }, { startSec: s.endSec, endSec: nextStart }].filter((g) => g.endSec - g.startSec < 0.5);
      });
      const unmeasured = subtractRanges(subtractRanges(subtractRanges(cuts, c.pauseRanges ?? []), wordSpans), shortGaps).filter((piece) => piece.endSec - piece.startSec > 1e-6);
      if (unmeasured.length > 0) throw new Error(`${ctx}: cut ${JSON.stringify(unmeasured)} is outside Pause Ranges, words and short gaps`);
      // No pause cut lands on a padded event or on a kept word of any speaker.
      for (const event of c.audioEvents) {
        const padded = { startSec: event.startSec - 0.25, endSec: event.endSec + 0.25 };
        const hits = cuts.filter((cut) => cut.startSec < padded.endSec - 1e-6 && padded.startSec < cut.endSec - 1e-6);
        for (const hit of hits) {
          const inside = { startSec: Math.max(hit.startSec, padded.startSec), endSec: Math.min(hit.endSec, padded.endSec) };
          const left = subtractRanges([inside], [...selected].map((w) => ({ startSec: w.startSec, endSec: w.endSec })));
          if (left.some((piece) => piece.endSec - piece.startSec > 1e-6)) throw new Error(`${ctx}: cut ${JSON.stringify(hit)} enters event ${JSON.stringify(padded)}`);
        }
      }
    }
    // About 0.3 s on an idle machine; generous for a loaded one.
  }, 60_000);
});

describe("a repeat or stutter needs its copy (review R1)", () => {
  // "So we never we never lost money at all here."
  const words = [utterance(0, 0, [["So", 0, 0.3], ["we", 0.4, 0.6], ["never", 0.6, 0.9], ["we", 1, 1.2], ["never", 1.2, 1.5],
    ["lost", 1.6, 1.9], ["money", 1.9, 2.3], ["at", 2.4, 2.5], ["all", 2.5, 2.7], ["here.", 2.7, 3]])];
  const repeat: AiCleanupItem = { id: "ai:1-2", kind: "repeat", fromWordId: 1, toWordId: 2, startSec: 0.4, endSec: 0.9, text: "we never" };
  const light = { mode: "ai", pauses: "off", fillers: "light", badTakes: false } as const;

  test("AI repeat: not offered when the person already removed its copy", () => {
    const kept = buildSpeechCleanupProposal(input({ utterances: words, pauseRanges: null, aiItems: [repeat], settings: light }));
    expect(kept.items.map((i) => i.id)).toEqual(["ai:1-2"]);
    const proposal = buildSpeechCleanupProposal(input({ utterances: words, pauseRanges: null, aiItems: [repeat], settings: light, existingDeleted: [{ startSec: 1, endSec: 1.5 }] }));
    expect(proposal.items).toEqual([]);
    expect(proposal.cuts).toEqual([]);
    expect(proposal.droppedAiItems).toEqual([{ id: "ai:1-2", reason: "missing_retake" }]);
  });

  test("finalize skips a repeat whose copy another chosen item removes", () => {
    const other: AiCleanupItem = { id: "ai:3-4", kind: "discourse_filler", fromWordId: 3, toWordId: 4, startSec: 1, endSec: 1.5, text: "we never" };
    const proposal = buildSpeechCleanupProposal(input({ utterances: words, pauseRanges: null, aiItems: [repeat, other], settings: { ...light, fillers: "balanced" } }));
    const both = finalizeSpeechCleanup(proposal, ["ai:1-2", "ai:3-4"]);
    expect(both.skippedItemIds).toEqual(["ai:1-2"]);
    expect(ranges(both.cuts)).toEqual([[1, 1.5]]);
  });

  test("repeats chosen together stay valid; a removed last copy drops only its own repeat", () => {
    const iii = [utterance(0, 0, [["I", 0, 0.1], ["I", 0.15, 0.25], ["I", 0.3, 0.4], ["think", 0.45, 0.8], ["so.", 0.85, 1.1]])];
    const items: AiCleanupItem[] = [
      { id: "ai:0-0", kind: "repeat", fromWordId: 0, toWordId: 0, startSec: 0, endSec: 0.1, text: "I" },
      { id: "ai:1-1", kind: "repeat", fromWordId: 1, toWordId: 1, startSec: 0.15, endSec: 0.25, text: "I" },
    ];
    const all = buildSpeechCleanupProposal(input({ utterances: iii, pauseRanges: null, aiItems: items, settings: light }));
    expect([all.skippedItemIds, ranges(all.cuts)]).toEqual([[], [[0, 0.25]]]);
    const lastGone = buildSpeechCleanupProposal(input({ utterances: iii, pauseRanges: null, aiItems: items, settings: light, existingDeleted: [{ startSec: 0.3, endSec: 0.4 }] }));
    expect(lastGone.items.map((i) => i.id)).toEqual(["ai:0-0"]);
    expect(lastGone.skippedItemIds).toEqual([]);
  });

  test("Rule stutter: \"I, I think\" with the second \"I\" removed keeps the first", () => {
    const proposal = buildSpeechCleanupProposal(input({ utterances: speech, pauseRanges: null, settings: { ...rule, pauses: "off" }, existingDeleted: [{ startSec: 3.85, endSec: 3.95 }] }));
    expect(proposal.items.filter((i) => i.category === "stutter")).toEqual([]);
    expect(proposal.cuts.some((c) => c.startSec < 3.8 && c.endSec > 3.7)).toBe(false);
  });
});

describe("Japanese punctuation tokens beside a cut filler", () => {
  // Clip 27cc's transcript: "ロミと、まあ、そう" with each "、" a single-instant token.
  const words = [utterance(0, 0, [["と", 3.3, 3.6], ["、", 3.6, 3.6], ["ま", 3.98, 4.04], ["あ", 4.04, 4.1], ["、", 4.1, 4.1], ["そ", 4.14, 4.3], ["う", 4.3, 4.5]])];
  const ai: AiCleanupItem[] = [{ id: "ai:2-3", kind: "hesitation", fromWordId: 2, toWordId: 3, startSec: 3.98, endSec: 4.1, text: "まあ" }];

  test("the caption keeps one comma, not two", () => {
    const proposal = buildSpeechCleanupProposal(input({ utterances: words, languageCode: "ja", aiItems: ai, settings: { mode: "ai", pauses: "off", fillers: "balanced", badTakes: false } }));
    const map = buildEditedTimeMap(proposal.cuts, window);
    const caption = words[0]!.words.filter((w) => sourceWordToEdited(map, w) !== null).map((w) => w.word).join("");
    expect(caption).toBe("と、そう");
  });
});
