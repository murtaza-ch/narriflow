import { describe, expect, test } from "bun:test";

import type { ClipWindow } from "./edit-ranges";
import { isHesitationToken } from "./speech-cleanup-rules";
import { buildCoverageSpans, punctuationAfterRemovedWords, removableWords, wordCutRanges, type WordCutOptions } from "./speech-cleanup-word-cuts";
import type { TranscriptUtterance, TranscriptWord } from "./transcript";

function word(startSec: number, endSec: number, text = "w"): TranscriptWord {
  return { word: text, startSec, endSec, confidence: null };
}

function utterance(index: number, words: TranscriptWord[], span?: { startSec: number; endSec: number }): TranscriptUtterance {
  return {
    index,
    speaker: index,
    speakerLabel: `Speaker ${index + 1}`,
    startSec: span?.startSec ?? words[0]?.startSec ?? 0,
    endSec: span?.endSec ?? words.at(-1)?.endSec ?? 0,
    text: words.map((w) => w.word).join(" ") || "x",
    confidence: null,
    words,
  };
}

const window: ClipWindow = { startSec: 0, endSec: 20 };
/** Light padding and threshold, so the numbers below read easily. */
const LIGHT: WordCutOptions = { padAfterSec: 0.15, padBeforeSec: 0.25, minPauseSec: 1 };

function hesitationCuts(utterances: TranscriptUtterance[], clip: ClipWindow = window) {
  const removable = removableWords(utterances, clip, (w) => isHesitationToken(w.word, "en"));
  return wordCutRanges(utterances, clip, removable, LIGHT);
}

describe("buildCoverageSpans", () => {
  test("a single-instant word protects its instant, not its whole utterance", () => {
    // Scribe emits a few words timed as one instant ("I"@974.524-974.524).
    const spans = buildCoverageSpans([utterance(0, [word(2, 3), word(6, 6), word(11, 12)])], window);
    expect(spans).toEqual([{ startSec: 2, endSec: 3 }, { startSec: 6, endSec: 6.01 }, { startSec: 11, endSec: 12 }]);
  });

  test("an utterance with untimed words is protected whole", () => {
    const spans = buildCoverageSpans([utterance(0, [word(6, Number.NaN)], { startSec: 5, endSec: 8 })], window);
    expect(spans).toEqual([{ startSec: 5, endSec: 8 }]);
  });
});

describe("wordCutRanges", () => {
  test("removes a word and closes up the gaps around it", () => {
    // "I was, um, like": tight gaps, so the cut is the word's own timing.
    expect(hesitationCuts([utterance(0, [word(10.0, 10.26, "was,"), word(10.4, 10.6, "um,"), word(10.7, 10.9, "like")])]))
      .toEqual([{ startSec: 10.4, endSec: 10.6 }]);
  });

  test("closes up hesitation gaps but keeps padding beside speech", () => {
    expect(hesitationCuts([utterance(0, [word(1, 1.5, "So"), word(2.2, 2.5, "uh"), word(3.3, 3.6, "we")])]))
      .toEqual([{ startSec: 1.65, endSec: 3.05 }]);
  });

  test("leaves a pause-length gap beside a word to pause removal", () => {
    expect(hesitationCuts([utterance(0, [word(1, 1.5, "So"), word(1.9, 2.2, "uh"), word(3.7, 4, "we")])]))
      .toEqual([{ startSec: 1.65, endSec: 2.2 }]);
  });

  test("a run of removed words is one cut, across utterances", () => {
    expect(hesitationCuts([
      utterance(0, [word(1, 1.5, "Well"), word(1.6, 1.8, "um,")]),
      utterance(0, [word(1.9, 2.1, "uh,"), word(2.2, 2.6, "yes")]),
    ])).toEqual([{ startSec: 1.6, endSec: 2.1 }]);
  });

  test("a word at the clip start removes the lead-in too", () => {
    expect(hesitationCuts([utterance(0, [word(0.5, 0.8, "Um,"), word(1.3, 2, "today")])], { startSec: 0, endSec: 5 }))
      .toEqual([{ startSec: 0, endSec: 1.05 }]);
  });

  test("a word another speaker talks over is kept without keeping its neighbours", () => {
    const cuts = hesitationCuts([
      utterance(0, [word(11.187, 11.791, "people")]),
      utterance(1, [word(11.697, 12.025, "uh"), word(12.306, 12.77, "erm."), word(12.805, 13.398, "a")]),
    ]);
    expect(cuts.some((c) => c.startSec <= 12.306 && c.endSec >= 12.77)).toBe(true);
    expect(cuts.some((c) => c.startSec < 12.025 && c.endSec > 11.697)).toBe(false);
  });

  test("a word overlapping a kept picked word is kept too", () => {
    // "erm" is talked over by "build", so it stays; "Um" overlaps "erm" and must stay with it.
    expect(hesitationCuts([
      utterance(0, [word(14.6, 14.79, "so"), word(15.517, 15.992, "erm.")]),
      utterance(1, [word(15.429, 15.558, "Um,"), word(15.777, 16.112, "build")]),
      utterance(2, [word(16.179, 16.753, "we")]),
    ])).toEqual([]);
  });

  test("words far apart are separate cuts, never one cut over the pause", () => {
    expect(hesitationCuts([utterance(0, [word(0, 1, "So"), word(1.2, 1.4, "um"), word(8.5, 8.7, "uh"), word(9, 10, "go")])]))
      .toEqual([{ startSec: 1.15, endSec: 1.4 }, { startSec: 8.5, endSec: 8.75 }]);
  });

  test("leaves a word timed as a single instant", () => {
    expect(hesitationCuts([utterance(0, [word(1, 1.5, "So"), word(2, 2, "um"), word(3, 3.5, "yes")])])).toEqual([]);
  });

  test("a filler between commas takes its trailing comma, so captions show one comma", () => {
    // Scribe's Japanese: "ロミと、まあ、温" with each "、" a single-instant token.
    const filler = [word(3.98, 4.04, "ま"), word(4.04, 4.1, "あ")];
    const marks = { lead: word(3.6, 3.6, "、"), trail: word(4.1, 4.1, "、") };
    const all = [utterance(0, [word(3.3, 3.6, "と"), marks.lead, ...filler, marks.trail, word(4.14, 4.3, "温")])];
    // Cuts see only audible words, as the proposal passes them.
    const audible = [utterance(0, all[0]!.words.filter((w) => w.endSec > w.startSec))];
    const removable = removableWords(audible, window, (w) => filler.includes(w));
    expect(punctuationAfterRemovedWords(all, window, removable)).toEqual([marks.trail]);
    removable.add(marks.trail);
    const [cut] = wordCutRanges(audible, window, removable, LIGHT);
    // The cut ends past the comma's instant, and stops at the next word.
    expect(cut!.endSec).toBeGreaterThan(4.1);
    expect(cut!.endSec).toBeLessThanOrEqual(4.14);
  });

  test("a filler after a kept word leaves its trailing comma", () => {
    // "させているとですね、AI" becomes "させていると、AI".
    const filler = word(5.3, 5.6, "ですね");
    const utterances = [utterance(0, [word(5, 5.3, "させていると"), filler, word(5.6, 5.6, "、"), word(5.7, 6, "AI")])];
    expect(punctuationAfterRemovedWords(utterances, window, new Set([filler]))).toEqual([]);
  });

  test("a comma at the next word's instant stays rather than cut into the word", () => {
    const filler = word(1, 1.2, "えー");
    const mark = word(1.2, 1.2, "、");
    const utterances = [utterance(0, [filler, word(1.2, 1.5, "事例")])];
    expect(wordCutRanges(utterances, window, new Set([filler, mark]), LIGHT)).toEqual([{ startSec: 1, endSec: 1.2 }]);
  });
});
