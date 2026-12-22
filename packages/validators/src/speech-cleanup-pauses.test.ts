import { describe, expect, test } from "bun:test";

import { buildClipCutPlan, type ClipWindow, type SourceRange } from "./edit-ranges";
import type { SpeechCleanupPauses } from "./speech-cleanup";
import { detectPauseCuts, finalizeCleanupCuts, paddedAudioEvents, pauseLevelConfig } from "./speech-cleanup-pauses";
import { buildSpeechCleanupProposal } from "./speech-cleanup-proposal";
import type { AudioEvent, TranscriptUtterance } from "./transcript";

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

const window: ClipWindow = { startSec: 0, endSec: 3 };
/** "a" 0-0.5, a pause, "b" from `bStart` for 0.5 s. */
const twoWords = (bStart: number) => [utterance(0, 0, [["a", 0, 0.5], ["b", bStart, bStart + 0.5]])];

function pauses(utterances: TranscriptUtterance[], level: SpeechCleanupPauses, pauseRanges: SourceRange[] | null, events: AudioEvent[] = [], w = window) {
  return detectPauseCuts({ utterances, window: w, level: pauseLevelConfig(level)!, pauseRanges, paddedEvents: paddedAudioEvents(events), existingDeleted: [] });
}
const ranges = (cuts: SourceRange[]) => cuts.map((c) => [c.startSec, c.endSec]);

describe("pause levels", () => {
  test("Light, Balanced and Aggressive keep their measured pads", () => {
    const pr = [{ startSec: 0.5, endSec: 1.5 }];
    expect(ranges(pauses(twoWords(1.5), "light", pr).cuts)).toEqual([[0.65, 1.25]]);
    expect(ranges(pauses(twoWords(1.5), "balanced", pr).cuts)).toEqual([[0.6, 1.3]]);
    expect(ranges(pauses(twoWords(1.5), "aggressive", pr).cuts)).toEqual([[0.56, 1.36]]);
  });

  test("thresholds apply to the transcript gap", () => {
    const pr = [{ startSec: 0.5, endSec: 0.95 }];
    expect(pauses(twoWords(0.95), "balanced", pr).cuts).toEqual([]);
    expect(ranges(pauses(twoWords(0.95), "aggressive", pr).cuts)).toEqual([[0.56, 0.81]]);
    expect(pauses(twoWords(1.4), "light", [{ startSec: 0.5, endSec: 1.4 }]).cuts).toEqual([]);
  });

  test("a custom Rule threshold keeps Balanced padding", () => {
    expect(pauseLevelConfig({ minPauseSec: 0.8 })).toEqual({ minGapSec: 0.8, padAfterSec: 0.1, padBeforeSec: 0.2 });
    expect(pauseLevelConfig("off")).toBeNull();
  });

  test("the 0.15 s floor applies after padding and guarding", () => {
    // Balanced candidate 0.6-0.8; Pause Ranges leave 0.6-0.72 (0.12 s).
    expect(pauses(twoWords(1.0), "balanced", [{ startSec: 0.5, endSec: 0.72 }]).cuts).toEqual([]);
    expect(ranges(pauses(twoWords(1.0), "balanced", [{ startSec: 0.5, endSec: 0.75 }]).cuts)).toEqual([[0.6, 0.75]]);
  });

  test("clip edges are cut without padding on the edge side", () => {
    const cuts = pauses([utterance(0, 0, [["a", 1, 1.5]])], "balanced", [{ startSec: 0, endSec: 1 }, { startSec: 1.5, endSec: 3 }]).cuts;
    expect(ranges(cuts)).toEqual([[0, 0.8], [1.6, 3]]);
    expect(cuts.map((c) => c.gapSec)).toEqual([1, 1.5]);
  });

  test("no Pause Ranges: nothing is cut and the status says so", () => {
    expect(pauses(twoWords(2), "balanced", null)).toEqual({ status: "unmeasured", cuts: [] });
    const proposal = buildSpeechCleanupProposal({
      utterances: twoWords(2), window, languageCode: "en", existingDeleted: [], pauseRanges: null, audioEvents: null,
      settings: { mode: "rule", pauses: "balanced", fillers: [] },
    });
    expect(proposal.pauseStatus).toBe("unmeasured");
    expect(proposal.cuts).toEqual([]);
  });
});

describe("audio protection", () => {
  test("a laugh under 100 ms between two cuts survives", () => {
    // VAD heard 50 ms of something at 1.5 s inside a 2.5 s gap; nothing tagged it.
    const pr = [{ startSec: 0.5, endSec: 1.5 }, { startSec: 1.55, endSec: 3 }];
    const cuts = pauses(twoWords(3), "balanced", pr, [], { startSec: 0, endSec: 4 }).cuts;
    expect(ranges(cuts)).toEqual([[0.6, 1.5], [1.6, 2.8]]);
    const plan = buildClipCutPlan(cuts, { startSec: 0, endSec: 4 });
    expect(plan.segments.some((s) => s.sourceStartSec <= 1.5 && s.sourceEndSec >= 1.55)).toBe(true);
  });

  test("a tagged event keeps 0.25 s on each side", () => {
    const cuts = pauses(twoWords(3), "balanced", [{ startSec: 0.5, endSec: 3 }], [{ startSec: 1.1, endSec: 1.2, label: "laughter" }], { startSec: 0, endSec: 4 }).cuts;
    expect(ranges(cuts)).toEqual([[0.6, 0.85], [1.45, 2.8]]);
  });

  const evidence = (over: Partial<Parameters<typeof finalizeCleanupCuts>[1]> = {}) => ({
    window: { startSec: 0, endSec: 5 },
    existingDeleted: [],
    keptSpeech: [{ startSec: 0, endSec: 0.5 }, { startSec: 4, endSec: 5 }],
    pauseRanges: [{ startSec: 0.5, endSec: 3 }],
    paddedEvents: [],
    ...over,
  });
  const pauseCuts = [{ startSec: 0.6, endSec: 1 }, { startSec: 1.2, endSec: 2 }];

  test("two cuts join across a short piece inside Pause Ranges", () => {
    expect(ranges(finalizeCleanupCuts({ wordCuts: [], removedWords: [], pauseCuts }, evidence()).cuts)).toEqual([[0.6, 2]]);
  });

  test("a protected sliver is never joined", () => {
    const keep = (over: Partial<Parameters<typeof finalizeCleanupCuts>[1]>) => ranges(finalizeCleanupCuts({ wordCuts: [], removedWords: [], pauseCuts }, evidence(over)).cuts);
    expect(keep({ pauseRanges: [{ startSec: 0.5, endSec: 1.05 }, { startSec: 1.1, endSec: 3 }] })).toEqual([[0.6, 1], [1.2, 2]]);
    expect(keep({ keptSpeech: [{ startSec: 0, endSec: 0.5 }, { startSec: 1.05, endSec: 1.1 }] })).toEqual([[0.6, 1], [1.2, 2]]);
    expect(keep({ paddedEvents: [{ startSec: 1.05, endSec: 1.15 }] })).toEqual([[0.6, 1], [1.2, 2]]);
    expect(keep({ pauseRanges: null })).toEqual([[0.6, 1], [1.2, 2]]);
  });

  test("renderer rule: a protected piece under 0.1 s shrinks the next cut, which goes under the floor", () => {
    const pr = { pauseRanges: [{ startSec: 0.5, endSec: 1 }, { startSec: 1.05, endSec: 3 }] };
    const shrink = finalizeCleanupCuts({ wordCuts: [], removedWords: [], pauseCuts: [{ startSec: 0.6, endSec: 1 }, { startSec: 1.05, endSec: 1.5 }] }, evidence(pr));
    expect(ranges(shrink.cuts)).toEqual([[0.6, 1], [1.1, 1.5]]);
    const drop = finalizeCleanupCuts({ wordCuts: [], removedWords: [], pauseCuts: [{ startSec: 0.6, endSec: 1 }, { startSec: 1.05, endSec: 1.18 }] }, evidence(pr));
    expect(ranges(drop.cuts)).toEqual([[0.6, 1]]);
  });

  test("renderer rule never moves an existing deletion: the new cut before it shrinks", () => {
    const out = finalizeCleanupCuts(
      { wordCuts: [], removedWords: [], pauseCuts: [{ startSec: 0.6, endSec: 1 }] },
      evidence({ existingDeleted: [{ startSec: 1.05, endSec: 1.5 }], pauseRanges: [{ startSec: 0.5, endSec: 1 }, { startSec: 1.05, endSec: 3 }] }),
    );
    expect(ranges(out.cuts)).toEqual([[0.6, 0.95]]);
  });

  test("an unprotected piece under 0.1 s next to an existing deletion joins it", () => {
    const out = finalizeCleanupCuts({ wordCuts: [], removedWords: [], pauseCuts: [{ startSec: 0.6, endSec: 1 }] }, evidence({ existingDeleted: [{ startSec: 1.05, endSec: 1.5 }] }));
    expect(ranges(out.cuts)).toEqual([[0.6, 1.05]]);
  });

  test("a sliver between two of the person's own deletions is left alone", () => {
    const out = finalizeCleanupCuts({ wordCuts: [], removedWords: [], pauseCuts: [] }, evidence({ existingDeleted: [{ startSec: 0.6, endSec: 1 }, { startSec: 1.1, endSec: 2 }] }));
    expect(out.cuts).toEqual([]);
  });

  test("word cuts keep out of padded events, except the removed word itself", () => {
    const out = finalizeCleanupCuts(
      { wordCuts: [{ startSec: 0.6, endSec: 1.4 }], removedWords: [{ startSec: 1, endSec: 1.2 }], pauseCuts: [] },
      evidence({ paddedEvents: [{ startSec: 0.8, endSec: 1.3 }] }),
    );
    expect(ranges(out.cuts)).toEqual([[0.6, 0.8], [1, 1.2], [1.3, 1.4]]);
  });

  test("V1 deliberate decision: a word cut absorbs transcript gaps under 0.5 s without Pause Ranges (Spike 0: zero events cut, one \"the\" sliver in the hand-reviewed flags)", () => {
    // Sol 3: filler 1.00-1.10, candidate 0.85-1.20, gaps of 0.15 s and 0.10 s to the kept words. VAD hears the
    // filler as speech, so pause removal could never close up the 0.25 s left behind.
    const short = evidence({ keptSpeech: [{ startSec: 0, endSec: 0.85 }, { startSec: 1.2, endSec: 5 }] });
    const cut = (over: Partial<Parameters<typeof finalizeCleanupCuts>[1]>) =>
      ranges(finalizeCleanupCuts({ wordCuts: [{ startSec: 0.85, endSec: 1.2 }], removedWords: [{ startSec: 1, endSec: 1.1 }], pauseCuts: [] }, { ...short, ...over }).cuts);
    expect(cut({ pauseRanges: [] })).toEqual([[0.85, 1.2]]);
    expect(cut({ pauseRanges: null })).toEqual([[0.85, 1.2]]);
    // A padded event still vetoes the absorbed gap, never the word.
    expect(cut({ pauseRanges: [], paddedEvents: [{ startSec: 0.8, endSec: 0.95 }] })).toEqual([[0.95, 1.2]]);
  });

  test("V1: past a gap of 0.5 s or more a word cut reaches only into measured Pause Ranges that touch the word", () => {
    // Kept speech ends at 0.5 and starts at 4: both gaps beside the filler are 0.5 s or longer.
    const cut = (pauseRanges: SourceRange[] | null) =>
      ranges(finalizeCleanupCuts({ wordCuts: [{ startSec: 0.6, endSec: 1.4 }], removedWords: [{ startSec: 1, endSec: 1.1 }], pauseCuts: [] }, evidence({ pauseRanges })).cuts);
    expect(cut([])).toEqual([[1, 1.1]]);
    expect(cut(null)).toEqual([[1, 1.1]]);
    expect(cut([{ startSec: 0.8, endSec: 1 }])).toEqual([[0.8, 1.1]]);
    // A measured island that does not touch the word is not cut by the word.
    expect(cut([{ startSec: 0.6, endSec: 0.9 }, { startSec: 1.1, endSec: 1.4 }])).toEqual([[1, 1.4]]);
  });

  test("V1: between two removed words a gap under 0.5 s is bridged; a longer one needs Pause Ranges", () => {
    const cut = (removedWords: SourceRange[]) =>
      ranges(finalizeCleanupCuts({ wordCuts: [{ startSec: removedWords[0]!.startSec, endSec: removedWords[1]!.endSec }], removedWords, pauseCuts: [] }, evidence({ pauseRanges: [] })).cuts);
    expect(cut([{ startSec: 1, endSec: 1.1 }, { startSec: 1.13, endSec: 1.3 }])).toEqual([[1, 1.3]]);
    expect(cut([{ startSec: 1, endSec: 1.1 }, { startSec: 1.4, endSec: 1.5 }])).toEqual([[1, 1.5]]);
    expect(cut([{ startSec: 1, endSec: 1.1 }, { startSec: 1.7, endSec: 1.8 }])).toEqual([[1, 1.1], [1.7, 1.8]]);
  });

  test("V6: a kept word wedged between deletions survives by shrinking both new cuts", () => {
    // Sol 2: manual cuts 0.20-1.00 and 1.12-1.40; new cuts 1.00-1.05 and 1.07-1.12; kept word 1.05-1.07.
    const w = { startSec: 0, endSec: 5 };
    const existingDeleted = [{ startSec: 0.2, endSec: 1 }, { startSec: 1.12, endSec: 1.4 }];
    const removed = [{ startSec: 1, endSec: 1.05 }, { startSec: 1.07, endSec: 1.12 }];
    const out = finalizeCleanupCuts({ wordCuts: removed, removedWords: removed, pauseCuts: [] },
      evidence({ window: w, existingDeleted, keptSpeech: [{ startSec: 0, endSec: 0.2 }, { startSec: 1.05, endSec: 1.07 }, { startSec: 1.4, endSec: 2 }], pauseRanges: [] }));
    expect(ranges(out.cuts)).toEqual([[1, 1.02]]);
    const plan = buildClipCutPlan([...existingDeleted, ...out.cuts], w);
    expect(plan.segments.some((s) => s.sourceStartSec <= 1.05 && s.sourceEndSec >= 1.07)).toBe(true);
  });

  test("nothing left to play: no cuts", () => {
    const out = finalizeCleanupCuts({ wordCuts: [], removedWords: [], pauseCuts: [{ startSec: 0, endSec: 5 }] }, evidence({ keptSpeech: [], pauseRanges: [{ startSec: 0, endSec: 5 }] }));
    expect(out.cuts).toEqual([]);
  });
});
