import { describe, expect, test } from "bun:test";
import {
  buildTranscriptSliceForWindow,
  expandClipToCompleteSpeech,
  expandClipToMarketWindow,
  getEffectiveClipTiming,
  mergeCorrectedWordsIntoWindow,
  normalizeTranscriptSliceForClip,
  padSentenceWindow,
  resolveClipRenderTiming,
} from "./clip-timing";
import type { TranscriptUtterance, TranscriptWord } from "./transcript";
import { splitUtterancesIntoSentences } from "./utterance-split";

const POLICY = {
  minDurationSec: 15,
  preferredMinDurationSec: 30,
  preferredMaxDurationSec: 60,
  maxDurationSec: 90,
};

/** Continuous speech: sentences of `wordsPerSentence` words, terminal
 *  punctuation on the last word, `interSentenceGapSec` of silence between
 *  sentences and `interWordGapSec` inside them. */
function makeSpeech(options: {
  sentenceCount: number;
  wordsPerSentence?: number;
  wordSec?: number;
  interWordGapSec?: number;
  interSentenceGapSec?: number;
  startSec?: number;
}): TranscriptUtterance[] {
  const wordsPerSentence = options.wordsPerSentence ?? 8;
  const wordSec = options.wordSec ?? 0.3;
  const interWordGapSec = options.interWordGapSec ?? 0.06;
  const interSentenceGapSec = options.interSentenceGapSec ?? 0.4;
  let cursor = options.startSec ?? 0;
  const utterances: TranscriptUtterance[] = [];

  for (let s = 0; s < options.sentenceCount; s++) {
    const words: TranscriptWord[] = [];
    for (let w = 0; w < wordsPerSentence; w++) {
      const last = w === wordsPerSentence - 1;
      words.push({
        word: `s${s}w${w}${last ? "." : ""}`,
        startSec: Math.round(cursor * 1000) / 1000,
        endSec: Math.round((cursor + wordSec) * 1000) / 1000,
        confidence: 0.95,
      });
      cursor += wordSec + (last ? interSentenceGapSec : interWordGapSec);
    }
    utterances.push({
      index: s,
      speaker: 0,
      speakerLabel: "Speaker 1",
      startSec: words[0]!.startSec,
      endSec: words.at(-1)!.endSec,
      text: words.map((w) => w.word).join(" "),
      confidence: 0.95,
      words,
    });
  }

  return utterances;
}

function allWords(utterances: TranscriptUtterance[]): TranscriptWord[] {
  return utterances.flatMap((u) => u.words);
}

/** True when `sec` falls strictly inside some word's span — i.e. the cut
 *  would land mid-word. */
function cutsInsideAWord(utterances: TranscriptUtterance[], sec: number) {
  return allWords(utterances).some(
    (word) => word.startSec < sec && word.endSec > sec,
  );
}

describe("market-window end selection (LLM rawEnd)", () => {
  test("snaps to the sentence end nearest the requested end, not the first one after preferredMin", () => {
    // Sentences ~3.28s + 0.4s gap apart; terminals roughly every 3.7s.
    const utterances = makeSpeech({ sentenceCount: 20 });
    const rawEnd = 45;

    const effective = getEffectiveClipTiming({
      utterances,
      startSec: 0.05,
      endSec: rawEnd,
      sourceDurationSec: 120,
      ...POLICY,
    });

    // Old behavior collapsed to the first terminal >= 30s. The requested end
    // must survive to within one sentence.
    expect(effective.endSec).toBeGreaterThan(42);
    expect(effective.endSec).toBeLessThan(49);
    expect(cutsInsideAWord(utterances, effective.endSec)).toBe(false);
  });

  test("degenerate raw span falls back to the preferred window", () => {
    const utterances = makeSpeech({ sentenceCount: 20 });

    const effective = getEffectiveClipTiming({
      utterances,
      startSec: 8.2,
      endSec: 9.4, // 1.2s — far below minDurationSec
      sourceDurationSec: 120,
      ...POLICY,
    });

    expect(effective.durationSec).toBeGreaterThanOrEqual(
      POLICY.preferredMinDurationSec - 1,
    );
    expect(effective.durationSec).toBeLessThanOrEqual(
      POLICY.preferredMaxDurationSec,
    );
  });
});

describe("collision-safe tail pad", () => {
  test("never pads into the next word when speech continues immediately", () => {
    // Tiny inter-sentence gap (0.11s): the 0.25s pad would land inside the
    // next sentence's first word — the production "There's"/"Okay?" bug.
    const utterances = makeSpeech({
      sentenceCount: 20,
      interSentenceGapSec: 0.11,
    });
    const words = allWords(utterances);

    const effective = getEffectiveClipTiming({
      utterances,
      startSec: 0.05,
      endSec: 32,
      sourceDurationSec: 120,
      ...POLICY,
    });

    expect(cutsInsideAWord(utterances, effective.endSec)).toBe(false);
    // The end must sit strictly before the next word begins.
    const nextWord = words.find((w) => w.startSec >= effective.endSec - 0.001);
    if (nextWord) {
      expect(effective.endSec).toBeLessThanOrEqual(nextWord.startSec);
    }
    // And the transcript slice must not include a dangling fragment of the
    // next sentence.
    const lastSliceWord = effective.transcriptSlice.at(-1)!.words.at(-1)!;
    expect(lastSliceWord.word.endsWith(".")).toBe(true);
  });

  test("keeps the full pad when real silence follows the sentence end", () => {
    const utterances = makeSpeech({
      sentenceCount: 12,
      interSentenceGapSec: 1.2,
    });

    const effective = getEffectiveClipTiming({
      utterances,
      startSec: 0.05,
      endSec: 33,
      sourceDurationSec: 120,
      ...POLICY,
    });

    const terminalWord = allWords(utterances)
      .filter((w) => w.endSec <= effective.endSec)
      .at(-1)!;
    expect(effective.endSec - terminalWord.endSec).toBeCloseTo(0.25, 2);
  });

  test("studio path (expandClipToCompleteSpeech) also clamps the pad to the next word", () => {
    const utterances = makeSpeech({
      sentenceCount: 4,
      interSentenceGapSec: 0.1,
    });
    const firstSentenceEnd = utterances[0]!.words.at(-1)!;
    const secondSentenceStart = utterances[1]!.words[0]!;

    const timing = expandClipToCompleteSpeech({
      utterances,
      startSec: 0,
      endSec: firstSentenceEnd.endSec - 0.2, // mid final word
      sourceDurationSec: 60,
    });

    expect(timing.endSec).toBeGreaterThanOrEqual(firstSentenceEnd.endSec);
    expect(timing.endSec).toBeLessThanOrEqual(secondSentenceStart.startSec);
  });

  test("tailPadSec 0 makes slice-only re-derivation keep the stored end", () => {
    const utterances = makeSpeech({ sentenceCount: 10 });
    const detected = getEffectiveClipTiming({
      utterances,
      startSec: 0.05,
      endSec: 33,
      sourceDurationSec: 120,
      ...POLICY,
    });

    // Re-derive from the clip's own slice only (what render/preview/snapshot
    // do) — with pad 0 the stored end must come back unchanged.
    const rederived = getEffectiveClipTiming({
      utterances: detected.transcriptSlice,
      startSec: detected.startSec,
      endSec: detected.endSec,
      sourceDurationSec: 120,
      tailPadSec: 0,
    });

    expect(rederived.startSec).toBe(detected.startSec);
    expect(rederived.endSec).toBe(detected.endSec);
  });
});

describe("a number that closes a sentence", () => {
  test("ends the speech expansion, like any other sentence end", () => {
    const words = ["He", "scored", "21.", "Then", "he", "left."].map((word, i) => ({
      word,
      startSec: i,
      endSec: i + 0.5,
      confidence: 0.9,
    }));
    const turn = {
      index: 0,
      speaker: 0,
      speakerLabel: "Speaker 1",
      startSec: 0,
      endSec: 5.5,
      text: "He scored 21. Then he left.",
      confidence: 0.9,
      words,
    };

    const timing = expandClipToCompleteSpeech({
      utterances: [turn],
      startSec: 0,
      endSec: 1.2,
      tailPadSec: 0,
    });

    expect(timing.endSec).toBe(2.5);
  });
});

describe("a list marker judged in timestamp order", () => {
  // "1." opens the sentence, so the sentence ends at "step." (4.5 s). The marker
  // must be judged after sorting and dropping invalid timings, as the splitter does.
  const words = ["1.", "First", "step.", "Then", "left."].map((word, i) => ({
    word,
    startSec: i * 2,
    endSec: i * 2 + 0.5,
    confidence: 0.9,
  }));
  const turn = (turnWords: TranscriptWord[]): TranscriptUtterance => ({
    index: 0,
    speaker: 0,
    speakerLabel: "Speaker 1",
    startSec: 0,
    endSec: 8.5,
    text: "1. First step. Then left.",
    confidence: 0.9,
    words: turnWords,
  });
  const inputs = {
    chronological: words,
    reordered: [words[1]!, words[0]!, ...words.slice(2)],
    "after an invalid-timing word": [{ word: "x", startSec: 9, endSec: 8, confidence: 0.9 }, ...words],
  };

  for (const [name, turnWords] of Object.entries(inputs)) {
    test(`ends at the sentence end for ${name} input`, () => {
      const input = { utterances: [turn(turnWords)], startSec: 0, endSec: 0.4, tailPadSec: 0 };
      expect(expandClipToCompleteSpeech(input).endSec).toBe(4.5);
      expect(
        expandClipToMarketWindow({
          ...input,
          sourceDurationSec: 8.5,
          minDurationSec: 1,
          preferredMinDurationSec: 1,
          preferredMaxDurationSec: 8,
        }).endSec,
      ).toBe(4.5);
    });
  }
});

describe("start pre-roll", () => {
  test("backs off the first word by up to 0.15s into silence", () => {
    const utterances = makeSpeech({
      sentenceCount: 20,
      interSentenceGapSec: 1.0,
      startSec: 5,
    });
    // Ask for a start mid-way through sentence 3: it snaps back to the
    // sentence's first word, minus pre-roll.
    const sentence3Start = utterances[3]!.words[0]!.startSec;

    const effective = getEffectiveClipTiming({
      utterances,
      startSec: sentence3Start + 1,
      endSec: sentence3Start + 35,
      sourceDurationSec: 120,
      ...POLICY,
    });

    expect(sentence3Start - effective.startSec).toBeCloseTo(0.15, 2);
  });

  test("never reaches back into the previous word under contiguous speech", () => {
    const utterances = makeSpeech({
      sentenceCount: 20,
      interSentenceGapSec: 0.05,
      startSec: 5,
    });
    const sentence3Start = utterances[3]!.words[0]!.startSec;
    const prevWordEnd = utterances[2]!.words.at(-1)!.endSec;

    const effective = getEffectiveClipTiming({
      utterances,
      startSec: sentence3Start + 1,
      endSec: sentence3Start + 35,
      sourceDurationSec: 120,
      ...POLICY,
    });

    expect(effective.startSec).toBeGreaterThanOrEqual(prevWordEnd);
    expect(effective.startSec).toBeLessThanOrEqual(sentence3Start);
  });
});

describe("buildTranscriptSliceForWindow (vizard-parity.md Phase B step 13, in-studio trim)", () => {
  test("matches the server boundary path (getEffectiveClipTiming) when the window already sits on sentence edges", () => {
    // A window that's already sentence-aligned makes expandClipToMarketWindow
    // a no-op, so getEffectiveClipTiming's own transcriptSlice reduces to
    // exactly the same normalizeTranscriptSliceForClip pass this helper
    // runs — the two client/server paths must agree byte-for-byte here.
    const raw = makeSpeech({ sentenceCount: 6, startSec: 5 });
    const window = {
      startSec: raw[1]!.words[0]!.startSec,
      endSec: raw[4]!.words.at(-1)!.endSec,
    };

    const clientSlice = buildTranscriptSliceForWindow(raw, window);
    const serverSlice = getEffectiveClipTiming({
      utterances: splitUtterancesIntoSentences(raw),
      startSec: window.startSec,
      endSec: window.endSec,
      tailPadSec: 0,
    }).transcriptSlice;

    expect(clientSlice).toEqual(serverSlice);
  });

  test("intersects the window and snaps/clamps words at its edges", () => {
    const raw = makeSpeech({ sentenceCount: 4, startSec: 0 });
    const midWord = raw[1]!.words[2]!;
    // A window ending mid-word clamps that word's endSec to the window
    // instead of dropping it — matches normalizeTranscriptSliceForClip.
    const window = { startSec: raw[0]!.words[0]!.startSec, endSec: midWord.startSec + 0.05 };

    const slice = buildTranscriptSliceForWindow(raw, window);
    const lastUtterance = slice.at(-1)!;
    const lastWord = lastUtterance.words.at(-1)!;
    expect(lastWord.word).toBe(midWord.word);
    expect(lastWord.endSec).toBeCloseTo(window.endSec, 2);
    // Nothing past the window survives (small epsilon for the same
    // millisecond rounding normalizeTranscriptSliceForClip applies).
    expect(slice.every((u) => u.endSec <= window.endSec + 0.001)).toBe(true);
  });

  test("extending the window pulls in words that were previously outside it", () => {
    const raw = makeSpeech({ sentenceCount: 5, startSec: 0 });
    const narrowSlice = buildTranscriptSliceForWindow(raw, {
      startSec: raw[2]!.words[0]!.startSec,
      endSec: raw[2]!.words.at(-1)!.endSec,
    });
    expect(narrowSlice).toHaveLength(1);

    const extendedSlice = buildTranscriptSliceForWindow(raw, {
      startSec: raw[0]!.words[0]!.startSec,
      endSec: raw[4]!.words.at(-1)!.endSec,
    });
    expect(extendedSlice).toHaveLength(5);
    expect(extendedSlice[0]!.text).toBe(raw[0]!.text);
    expect(extendedSlice.at(-1)!.text).toBe(raw[4]!.text);
  });

  test("an empty window (no overlapping speech) returns an empty slice", () => {
    const raw = makeSpeech({ sentenceCount: 2, startSec: 0 });
    const lastWordEnd = raw.at(-1)!.words.at(-1)!.endSec;
    const slice = buildTranscriptSliceForWindow(raw, {
      startSec: lastWordEnd + 5,
      endSec: lastWordEnd + 10,
    });
    expect(slice).toEqual([]);
  });
});

describe("mergeCorrectedWordsIntoWindow (Phase B closing review finding 1: commitTrim discards word corrections)", () => {
  test("a correction inside the kept window survives a shrink then an extend", () => {
    const raw = makeSpeech({ sentenceCount: 5, startSec: 0 });
    const fullWindow = {
      startSec: raw[0]!.words[0]!.startSec,
      endSec: raw[4]!.words.at(-1)!.endSec,
    };
    const initialSlice = buildTranscriptSliceForWindow(raw, fullWindow);
    const correctedWord = initialSlice[2]!.words[1]!;

    // Correct one word inside sentence 2.
    const correctedSlice = initialSlice.map((u, i) => {
      if (i !== 2) return u;
      const words = u.words.map((w, wi) => (wi === 1 ? { ...w, word: "CORRECTED" } : w));
      return { ...u, words, text: words.map((w) => w.word).join(" ") };
    });

    // Shrink: new window drops sentences 0 and 4 but keeps the corrected word.
    const shrinkWindow = {
      startSec: raw[1]!.words[0]!.startSec,
      endSec: raw[3]!.words.at(-1)!.endSec,
    };
    const shrinkRaw = buildTranscriptSliceForWindow(raw, shrinkWindow);
    const shrinkMerged = mergeCorrectedWordsIntoWindow(shrinkRaw, correctedSlice);
    const shrinkWord = shrinkMerged
      .flatMap((u) => u.words)
      .find((w) => Math.abs(w.startSec - correctedWord.startSec) < 0.001);
    expect(shrinkWord?.word).toBe("CORRECTED");

    // Extend back out to the full window — the correction now lives in
    // `shrinkMerged` (the current doc slice at this point) and must still
    // survive being merged into a freshly rebuilt, wider raw slice.
    const extendRaw = buildTranscriptSliceForWindow(raw, fullWindow);
    const extendMerged = mergeCorrectedWordsIntoWindow(extendRaw, shrinkMerged);
    const extendWord = extendMerged
      .flatMap((u) => u.words)
      .find((w) => Math.abs(w.startSec - correctedWord.startSec) < 0.001);
    expect(extendWord?.word).toBe("CORRECTED");
    const owningUtterance = extendMerged.find((u) => u.words.some((w) => w.word === "CORRECTED"));
    expect(owningUtterance?.text).toContain("CORRECTED");
    // Sentences that re-entered the window on the extend (0 and 4) never
    // appeared in `shrinkMerged` — they must come back with raw text.
    expect(extendMerged[0]!.text).toBe(raw[0]!.text);
    expect(extendMerged.at(-1)!.text).toBe(raw[4]!.text);
  });

  test("words newly entering the window on an extend keep their raw text", () => {
    const raw = makeSpeech({ sentenceCount: 5, startSec: 0 });
    const narrowWindow = {
      startSec: raw[2]!.words[0]!.startSec,
      endSec: raw[2]!.words.at(-1)!.endSec,
    };
    const currentSlice = buildTranscriptSliceForWindow(raw, narrowWindow);
    expect(currentSlice).toHaveLength(1);

    const widerWindow = {
      startSec: raw[0]!.words[0]!.startSec,
      endSec: raw[4]!.words.at(-1)!.endSec,
    };
    const widerRaw = buildTranscriptSliceForWindow(raw, widerWindow);
    const merged = mergeCorrectedWordsIntoWindow(widerRaw, currentSlice);

    // Sentence 0 never appeared in `currentSlice` (the pre-extend doc slice)
    // — it must come through byte-for-byte from the raw transcript.
    expect(merged[0]!.text).toBe(raw[0]!.text);
    expect(merged[0]!.words.map((w) => w.word)).toEqual(raw[0]!.words.map((w) => w.word));
  });

  test("preserves corrections spread across multiple utterances", () => {
    const raw = makeSpeech({ sentenceCount: 4, startSec: 0 });
    const window = {
      startSec: raw[0]!.words[0]!.startSec,
      endSec: raw[3]!.words.at(-1)!.endSec,
    };
    const rawSlice = buildTranscriptSliceForWindow(raw, window);

    const corrected = rawSlice.map((u, i) => {
      if (i !== 0 && i !== 3) return u;
      const words = u.words.map((w, wi) => (wi === 0 ? { ...w, word: `FIXED${i}` } : w));
      return { ...u, words, text: words.map((w) => w.word).join(" ") };
    });

    const merged = mergeCorrectedWordsIntoWindow(rawSlice, corrected);
    expect(merged[0]!.words[0]!.word).toBe("FIXED0");
    expect(merged[3]!.words[0]!.word).toBe("FIXED3");
    // Untouched utterances keep their original raw text.
    expect(merged[1]!.text).toBe(rawSlice[1]!.text);
    expect(merged[2]!.text).toBe(rawSlice[2]!.text);
  });
});

function spoken(...words: [number, number][]): TranscriptUtterance[] {
  return [
    {
      index: 0,
      speaker: 0,
      speakerLabel: "Speaker 1",
      startSec: words[0]![0],
      endSec: words.at(-1)![1],
      text: "words",
      confidence: null,
      words: words.map(([startSec, endSec], i) => ({ word: `w${i}`, startSec, endSec, confidence: null })),
    },
  ];
}

describe("padSentenceWindow", () => {
  const open = { minStartSec: 0, maxEndSec: 1000, maxDurationSec: 180 };
  const pad = (utterances: TranscriptUtterance[], startSec: number, endSec: number, bounds: Partial<typeof open> = {}) =>
    padSentenceWindow({ utterances, closingIndex: -1, startSec, endSec, ...open, ...bounds });

  test("adds the pre-roll and tail pad when both sides are free", () => {
    expect(pad(spoken([10, 20]), 10, 20)).toEqual({ startSec: 9.85, endSec: 20.25 });
  });

  test("stops short of the words on either side", () => {
    expect(pad(spoken([9, 9.95], [10, 20], [20.1, 21]), 10, 20)).toEqual({ startSec: 9.97, endSec: 20.06 });
    expect(pad(spoken([9, 10], [10, 20], [20, 21]), 10, 20)).toEqual({ startSec: 10, endSec: 20 });
  });

  test("stays inside the given bounds", () => {
    expect(pad(spoken([10, 20]), 10, 20, { minStartSec: 9.9, maxEndSec: 20.1 })).toEqual({ startSec: 9.9, endSec: 20.1 });
  });

  test("a neighbour outside a processing range still limits the pad", () => {
    expect(pad(spoken([10, 20], [20.12, 21]), 10, 20, { maxEndSec: 20.12 })).toEqual({ startSec: 9.85, endSec: 20.08 });
  });

  test("gives up the tail pad first, then the pre-roll, at the duration cap", () => {
    expect(pad(spoken([10, 189.9]), 10, 189.9)).toEqual({ startSec: 9.9, endSec: 189.9 });
    expect(pad(spoken([10, 189.8]), 10, 189.8)).toEqual({ startSec: 9.85, endSec: 189.85 });
    expect(pad(spoken([10, 190]), 10, 190)).toEqual({ startSec: 10, endSec: 190 });
    const fractional = pad(spoken([10.0005, 190.0005]), 10.0005, 190.0005);
    expect(fractional.endSec - fractional.startSec).toBeLessThanOrEqual(180);
  });

  test("stops before a zero-duration word at the exclusive end", () => {
    const utterances = spoken([10, 40], [40, 40], [41, 42]);
    const padded = pad(utterances, 10, 40);
    expect(padded).toEqual({ startSec: 9.85, endSec: 40 });
    expect(normalizeTranscriptSliceForClip(utterances, padded.startSec, padded.endSec)[0]!.words.map((w) => w.word)).toEqual(["w0"]);
  });

  test("keeps the closing sentence's own words of no duration", () => {
    const said = (closing: [number, number][], next: [number, number][]) => {
      const utterances = [spoken(...closing)[0]!, { ...spoken(...next)[0]!, index: 1 }];
      const padded = padSentenceWindow({ utterances, closingIndex: 0, startSec: 10, endSec: 40, ...open });
      const slice = normalizeTranscriptSliceForClip(utterances, padded.startSec, padded.endSec);
      expect(normalizeTranscriptSliceForClip(slice, padded.startSec, padded.endSec)).toEqual(slice);
      expect(resolveClipRenderTiming({ llmModel: "gpt", ...padded, utterances: slice }).transcriptSlice).toEqual(slice);
      return { endSec: padded.endSec, words: slice.map((line) => line.words.length) };
    };
    const closing: [number, number][] = [[10, 40], [40, 40], [40, 40]];
    // A normal tail when the next sentence leaves room, a millisecond when it leaves almost none.
    expect(said(closing, [[41, 42]])).toEqual({ endSec: 40.25, words: [3] });
    expect(said(closing, [[40.02, 42]])).toEqual({ endSec: 40.001, words: [3] });
    expect(said(closing, [[40.001, 42]])).toEqual({ endSec: 40.001, words: [3] });
    // The next sentence starts at the same instant: nothing tells the two apart by time.
    expect(said(closing, [[40, 42]])).toEqual({ endSec: 40, words: [1] });
    expect(said(closing, [[40, 40], [40.5, 42]])).toEqual({ endSec: 40, words: [1] });
  });

  test("never cuts speech to meet the cap", () => {
    expect(pad(spoken([10, 60]), 10, 60, { maxDurationSec: 40 })).toEqual({ startSec: 10, endSec: 60 });
  });

  test("rounds inward at a bound", () => {
    expect(pad(spoken([50, 100.3]), 50, 100.0006, { maxEndSec: 100.0006 }).endSec).toBe(100);
    expect(pad(spoken([12.4, 40]), 12.4, 40, { minStartSec: 12.3454 }).startSec).toBe(12.346);
  });
});

describe("normalizeTranscriptSliceForClip at the exclusive end", () => {
  test("drops a word whose rounded start reaches the end, so slicing again changes nothing", () => {
    const slice = normalizeTranscriptSliceForClip(spoken([1, 49], [49.9996, 49.9996]), 0, 50);
    expect(slice[0]!.words.map((word) => word.word)).toEqual(["w0"]);
    expect(slice[0]!.text).toBe("w0");
    expect(normalizeTranscriptSliceForClip(slice, 0, 50)).toEqual(slice);
  });
});

describe("stored windows up to the 180 s cap are not re-cut", () => {
  /** A sentence cut whose padded window is `durationSec` long, with a word on
   *  either side of it in the source. */
  function paddedCut(durationSec: number, lastWord: string) {
    const lastEndSec = durationSec + 9.6;
    const utterances = spoken([9, 9.5], [10, 12], [12.5, lastEndSec], [lastEndSec + 1, lastEndSec + 2]);
    utterances[0]!.words[2]!.word = lastWord;
    const window = padSentenceWindow({ utterances, closingIndex: 0, startSec: 10, endSec: lastEndSec, minStartSec: 0, maxEndSec: 1000, maxDurationSec: 180 });
    return { window, slice: normalizeTranscriptSliceForClip(utterances, window.startSec, window.endSec) };
  }

  for (const durationSec of [30, 150, 180]) {
    for (const [ending, lastWord] of [["a terminal mark", "done."], ["no terminal mark", "done"]] as const) {
      test(`render timing keeps a ${durationSec} s window whose last sentence has ${ending}`, () => {
        const { window, slice } = paddedCut(durationSec, lastWord);
        expect(window.endSec - window.startSec).toBeCloseTo(durationSec, 3);

        const timing = resolveClipRenderTiming({ llmModel: "gpt", ...window, utterances: slice });

        expect(Math.abs(timing.startSec - window.startSec)).toBeLessThanOrEqual(0.001);
        expect(Math.abs(timing.endSec - window.endSec)).toBeLessThanOrEqual(0.001);
        expect(timing.transcriptSlice).toEqual(slice);
      });
    }
  }

  // The call `toClipSnapshot` and the Studio bootstrap make.
  for (const durationSec of [150, 180]) {
    test(`a snapshot read reports a stored ${durationSec} s window unchanged`, () => {
      const { window, slice } = paddedCut(durationSec, "done.");

      const timing = getEffectiveClipTiming({ utterances: slice, ...window, sourceDurationSec: 600, tailPadSec: 0 });

      expect(timing).toMatchObject(window);
      expect(timing.durationSec).toBeCloseTo(durationSec, 3);
    });
  }
});

describe("the ceiling of a window that names none", () => {
  /** One sentence from 10 s to 220 s, then another. */
  const long = spoken([10, 40], [41, 184], [184.5, 220]);
  long[0]!.words[2]!.word = "done.";

  // Written by the build whose longest clip was 180 s.
  test("a window of three minutes or less still grows to the end of its sentence, and never past 180 s", () => {
    expect(getEffectiveClipTiming({ utterances: long, startSec: 10, endSec: 100 })).toMatchObject({ startSec: 10, endSec: 190, durationSec: 180 });
    expect(getEffectiveClipTiming({ utterances: long, startSec: 10, endSec: 185 })).toMatchObject({ startSec: 10, endSec: 190, durationSec: 180 });
    // Auto may store a millisecond more than its limit.
    expect(getEffectiveClipTiming({ utterances: long, startSec: 10, endSec: 190.001 })).toMatchObject({ startSec: 10, endSec: 190, durationSec: 180 });
    expect(getEffectiveClipTiming({ utterances: long, startSec: 10.1, endSec: 190.1 })).toMatchObject({ startSec: 10, endSec: 190, durationSec: 180 });
    expect(resolveClipRenderTiming({ llmModel: "gpt", utterances: long, startSec: 10, endSec: 185 })).toMatchObject({ startSec: 10, endSec: 190, durationSec: 180 });
    expect(getEffectiveClipTiming({ utterances: long, startSec: 41, endSec: 185 })).toMatchObject({ startSec: 41, endSec: 220.25 });
  });

  test("a longer window may grow to fifteen minutes, and no further", () => {
    const talk = spoken([10, 400], [401, 905], [905.5, 1200]);
    talk[0]!.words[2]!.word = "done.";
    expect(getEffectiveClipTiming({ utterances: long, startSec: 10, endSec: 190.002 })).toMatchObject({ startSec: 10, endSec: 220.25 });
    expect(resolveClipRenderTiming({ llmModel: "gpt", utterances: long, startSec: 10, endSec: 200 })).toMatchObject({ startSec: 10, endSec: 220 });
    expect(getEffectiveClipTiming({ utterances: talk, startSec: 10, endSec: 850 })).toMatchObject({ startSec: 10, endSec: 910, durationSec: 900 });
  });
});
