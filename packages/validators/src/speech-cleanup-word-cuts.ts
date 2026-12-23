import { FLOAT_SLACK, normalizeDeletedRanges, type ClipWindow, type SourceRange } from "./edit-ranges";
import type { TranscriptUtterance, TranscriptWord } from "./transcript";

// Kept speech and word cuts for speech cleanup: the words a cut must never
// touch, and the cuts that remove chosen words (hesitations, stutters, AI
// items) and close up the short pauses beside them.

/** Width given to a word whose transcript timing is a single instant, so it
 *  still splits the gap it sits in and gets padded like any other word. */
const ZERO_DURATION_WORD_SEC = 0.01;

/** Decides whether one transcript word is removed. The utterance carries
 *  the word's speaker. */
export type WordClassifier = (word: TranscriptWord, utterance: TranscriptUtterance) => boolean;

function isTimed(word: { startSec: number; endSec: number }): boolean {
  return Number.isFinite(word.startSec) && Number.isFinite(word.endSec) && word.endSec >= word.startSec;
}

/**
 * Merged speech intervals a cut must never touch. Per utterance: word-level
 * spans when every word has finite timing, which is what lets an inter-word
 * pause become a gap. A word timed as a single instant (Scribe emits a few)
 * protects a ZERO_DURATION_WORD_SEC span at that instant rather than the
 * whole utterance. An utterance with no words or untimed words is protected
 * whole, so a cut is never carved out of speech of unknown timing.
 * `skipWord` leaves words out (words being removed).
 */
export function buildCoverageSpans(
  utterances: readonly TranscriptUtterance[],
  window: ClipWindow,
  skipWord: WordClassifier = () => false,
): SourceRange[] {
  const raw: SourceRange[] = [];
  for (const utterance of utterances) {
    const words = utterance.words;
    if (words.length > 0 && words.every(isTimed)) {
      for (const word of words) {
        if (skipWord(word, utterance)) continue;
        raw.push({ startSec: word.startSec, endSec: word.endSec > word.startSec ? word.endSec : word.startSec + ZERO_DURATION_WORD_SEC });
      }
    } else {
      raw.push({ startSec: utterance.startSec, endSec: utterance.endSec });
    }
  }

  const clamped = raw
    .map((span) => ({ startSec: Math.max(window.startSec, span.startSec), endSec: Math.min(window.endSec, span.endSec) }))
    .filter((span) => span.endSec - span.startSec > FLOAT_SLACK)
    .sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);

  const merged: SourceRange[] = [];
  for (const span of clamped) {
    const last = merged[merged.length - 1];
    if (last && span.startSec <= last.endSec + FLOAT_SLACK) last.endSec = Math.max(last.endSec, span.endSec);
    else merged.push({ ...span });
  }
  return merged;
}

/** A transcript token that is only punctuation and timed as a single
 *  instant: Scribe writes Japanese "、" and "。" as tokens like this. */
function isPunctuationMark(word: TranscriptWord): boolean {
  return word.endSec <= word.startSec && /^[\p{P}\s]+$/u.test(word.word) && word.word.trim() !== "";
}

/** The words in `window` a cut can remove: timed words `isRemoved` picks
 *  that no kept word overlaps. A word someone talks over, or one timed as a
 *  single instant, stays and counts as speech, and so does any picked word
 *  that overlaps a kept one. */
export function removableWords(
  utterances: readonly TranscriptUtterance[],
  window: ClipWindow,
  isRemoved: WordClassifier,
): Set<TranscriptWord> {
  const overlaps = (spans: SourceRange[], word: TranscriptWord) =>
    spans.some((s) => s.startSec < word.endSec - FLOAT_SLACK && s.endSec > word.startSec + FLOAT_SLACK);
  let removable = new Set(utterances.flatMap((utterance) => utterance.words.filter((word) =>
    isRemoved(word, utterance) && word.endSec > word.startSec && word.startSec < window.endSec && word.endSec > window.startSec)));
  // Keeping a word can make an overlapping picked word unsafe to cut; repeat
  // until no removable word overlaps anything kept.
  for (;;) {
    const kept = buildCoverageSpans(utterances, window, (word) => removable.has(word));
    const next = new Set([...removable].filter((word) => !overlaps(kept, word)));
    if (next.size === removable.size) return removable;
    removable = next;
  }
}

/** Punctuation marks (see `isPunctuationMark`) that go with the removed
 *  words before them. `utterances` is the full transcript, marks included.
 *  A mark right after removed words goes when punctuation or the utterance
 *  start comes before those words, so "ロミと、まあ、温" becomes "ロミと、温",
 *  not "ロミと、、温". After a kept word it stays: "させているとですね、AI"
 *  becomes "させていると、AI". */
export function punctuationAfterRemovedWords(
  utterances: readonly TranscriptUtterance[],
  window: ClipWindow,
  removed: ReadonlySet<TranscriptWord>,
): TranscriptWord[] {
  const marks: TranscriptWord[] = [];
  for (const { words } of utterances) {
    for (let i = 1; i < words.length; i++) {
      const mark = words[i]!;
      if (!isPunctuationMark(mark) || !removed.has(words[i - 1]!) || mark.startSec >= window.endSec) continue;
      let before = i - 1;
      while (before >= 0 && removed.has(words[before]!)) before--;
      if (before < 0 || isPunctuationMark(words[before]!)) marks.push(mark);
    }
  }
  return marks;
}

/** The source time each removed word takes. A word timed as a single
 *  instant takes ZERO_DURATION_WORD_SEC, so a cut ending there drops it
 *  (a point at a cut's end is kept), but never reaches into kept speech.
 *  `kept` is `buildCoverageSpans` without the removed words. */
export function removedWordSpans(removable: ReadonlySet<TranscriptWord>, kept: readonly SourceRange[], window: ClipWindow): SourceRange[] {
  return [...removable]
    .sort((a, b) => a.startSec - b.startSec)
    .map((word) => {
      if (word.endSec > word.startSec) return { startSec: word.startSec, endSec: word.endSec };
      const nextKept = kept.find((s) => s.startSec >= word.startSec - FLOAT_SLACK)?.startSec ?? window.endSec;
      return { startSec: word.startSec, endSec: Math.max(word.startSec, Math.min(word.startSec + ZERO_DURATION_WORD_SEC, nextKept)) };
    });
}

export interface WordCutOptions {
  /** Kept after the previous kept speech. */
  padAfterSec: number;
  /** Kept before the next kept speech. */
  padBeforeSec: number;
  /** A gap this long or longer beside a removed word is a pause, not part of
   *  the word: the cut stops at the word, and pause removal judges the gap. */
  minPauseSec: number;
}

/**
 * Cuts that remove each run of consecutive `removable` words (see
 * `removableWords`) inside `window`. A run's cut always covers the words'
 * own timing, so captions drop them, and extends into a gap shorter than
 * `minPauseSec` on either side down to the padding, so "so, um, we" closes
 * up instead of leaving two pauses. Every word not removed bounds the cuts.
 */
export function wordCutRanges(
  utterances: readonly TranscriptUtterance[],
  window: ClipWindow,
  removable: ReadonlySet<TranscriptWord>,
  { padAfterSec, padBeforeSec, minPauseSec }: WordCutOptions,
): SourceRange[] {
  if (removable.size === 0) return [];
  const bounds = buildCoverageSpans(utterances, window, (word) => removable.has(word));
  const removed = removedWordSpans(removable, bounds, window);

  // Group words that nothing kept separates, and no pause-length gap
  // separates, into runs. A long gap between them is pause removal's to
  // judge against Pause Ranges, never cut here.
  const runs: SourceRange[] = [];
  for (const word of removed) {
    const last = runs[runs.length - 1];
    if (last && word.startSec - last.endSec < minPauseSec - FLOAT_SLACK &&
      !bounds.some((s) => s.startSec < word.startSec && s.endSec > last.endSec)) {
      last.endSec = Math.max(last.endSec, word.endSec);
    } else {
      runs.push({ startSec: word.startSec, endSec: word.endSec });
    }
  }

  const cuts: SourceRange[] = [];
  for (const run of runs) {
    // Never reached after removableWords; a backstop against cutting kept speech.
    if (bounds.some((s) => s.startSec < run.endSec - FLOAT_SLACK && s.endSec > run.startSec + FLOAT_SLACK)) continue;
    const previous = bounds.filter((s) => s.endSec <= run.startSec + FLOAT_SLACK).at(-1);
    const next = bounds.find((s) => s.startSec >= run.endSec - FLOAT_SLACK);
    const before = previous ? run.startSec - previous.endSec : run.startSec - window.startSec;
    const after = next ? next.startSec - run.endSec : window.endSec - run.endSec;
    const startSec = before >= minPauseSec ? run.startSec : previous ? Math.min(run.startSec, previous.endSec + padAfterSec) : window.startSec;
    const endSec = after >= minPauseSec ? run.endSec : next ? Math.max(run.endSec, next.startSec - padBeforeSec) : window.endSec;
    cuts.push({ startSec: Math.max(window.startSec, startSec), endSec: Math.min(window.endSec, endSec) });
  }
  return normalizeDeletedRanges(cuts, window);
}
