import { CLIP_MAX_DURATION_SEC } from "./clip";
import { isShortClipMs, SHORT_CLIP_MAX_MS } from "./content-pack";
import type { TranscriptUtterance, TranscriptWord } from "./transcript";
import { joinTranscriptWords } from "./text-script";
import { isTerminalWordText, splitUtterancesIntoSentences } from "./utterance-split";

export interface ClipTimingInput {
  utterances: TranscriptUtterance[];
  startSec: number;
  endSec: number;
  sourceDurationSec?: number | null;
  tailPadSec?: number;
  minDurationSec?: number;
  preferredMinDurationSec?: number;
  preferredMaxDurationSec?: number;
  maxDurationSec?: number;
}

export interface EffectiveClipTiming {
  startSec: number;
  endSec: number;
  durationSec: number;
}

const DEFAULT_TAIL_PAD_SEC = 0.25;
const MIN_WORD_DURATION_SEC = 0.01;
// The tail pad must never swallow the start of the next word: when speech
// continues immediately after the chosen sentence end, the clip has to end
// just before the next word rather than a fixed pad past the last one —
// production clips were hard-cutting 0.1-0.3s INTO the next sentence.
const SPEECH_COLLISION_GAP_SEC = 0.04;
// Small pre-roll before the first word so its opening phoneme is never
// clipped, bounded so it can never reach back into the previous word.
const START_PRE_ROLL_SEC = 0.15;
const PRE_ROLL_MIN_GAP_SEC = 0.02;

interface SpeechToken {
  startSec: number;
  endSec: number;
  terminal: boolean;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function normalizeTime(value: number) {
  return Math.max(0, Math.round(value * 1000) / 1000);
}

/** How far a window with no ceiling of its own may grow to finish its sentence. One of three minutes or less stops at
 *  three minutes, so a short clip's timing never depends on how long the longest clip may be. */
function defaultMaxDurationSec({ startSec, endSec }: Pick<ClipTimingInput, "startSec" | "endSec">) {
  return isShortClipMs(Math.round((endSec - startSec) * 1000)) ? SHORT_CLIP_MAX_MS / 1000 : CLIP_MAX_DURATION_SEC;
}

function rebuildText(words: TranscriptWord[]) {
  return joinTranscriptWords(words);
}

/** Every word with whether it ends a sentence, judged in context as the
 *  sentence splitter judges it: reversed spans dropped and each utterance's
 *  words in timestamp order before the previous word is read. */
function getTimedWords(utterances: TranscriptUtterance[]) {
  return utterances.flatMap((utterance) => {
    let previousWord: string | null = null;
    const words = utterance.words
      .filter((word) => word.endSec >= word.startSec)
      .sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
    return words.map((word) => {
      const terminal = isTerminalWordText(word.word, { previousWord });
      previousWord = terminal ? null : word.word;
      return { utterance, word, terminal };
    });
  });
}

function getSpeechTokens(utterances: TranscriptUtterance[]): SpeechToken[] {
  const words = getTimedWords(utterances).map(({ word, terminal }) => ({
    startSec: word.startSec,
    endSec: word.endSec,
    terminal,
  }));

  // Input with words, even only invalid ones, never falls back to utterance spans.
  if (utterances.some((utterance) => utterance.words.length > 0)) {
    return words.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
  }

  return utterances
    .map((utterance) => ({
      startSec: utterance.startSec,
      endSec: utterance.endSec,
      terminal: true,
    }))
    .filter((utterance) => utterance.endSec >= utterance.startSec)
    .sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
}

function findTokenIndexForRange(
  tokens: SpeechToken[],
  startSec: number,
  endSec: number,
) {
  const overlapping = tokens.findIndex(
    (token) => token.endSec > startSec && token.startSec < endSec,
  );

  if (overlapping >= 0) {
    return overlapping;
  }

  const next = tokens.findIndex((token) => token.startSec >= startSec);

  if (next >= 0) {
    return next;
  }

  return tokens.length - 1;
}

// How far back the sentence-start walk may reach from its anchor token. On a
// transcript with sparse/no terminal punctuation an unbounded walk collapses
// every clip start to token 0, which (combined with the containment guard)
// used to fail entire detection runs. Sentence-split utterances are capped at
// ~30s, so a healthy transcript never hits this bound.
const MAX_SENTENCE_LOOKBACK_SEC = 30;

function findSentenceStartTokenIndex(tokens: SpeechToken[], tokenIndex: number) {
  let index = clamp(tokenIndex, 0, tokens.length - 1);
  const floorSec = tokens[index]!.startSec - MAX_SENTENCE_LOOKBACK_SEC;

  while (
    index > 0 &&
    !tokens[index - 1]!.terminal &&
    tokens[index - 1]!.startSec >= floorSec
  ) {
    index -= 1;
  }

  return index;
}

/** Pads a token's end without ever crossing into the next token: when the
 *  speaker keeps talking, the clip ends just before the next word starts
 *  instead of a fixed pad past the last one. */
function collisionSafePaddedEnd(
  tokens: SpeechToken[],
  index: number,
  sourceDurationSec: number,
  tailPadSec: number,
) {
  const token = tokens[index]!;
  const next = tokens[index + 1];
  let paddedEnd = Math.min(sourceDurationSec, token.endSec + tailPadSec);

  if (next) {
    paddedEnd = Math.min(
      paddedEnd,
      Math.max(token.endSec, next.startSec - SPEECH_COLLISION_GAP_SEC),
    );
  }

  return paddedEnd;
}

function chooseMarketWindowEnd(input: {
  tokens: SpeechToken[];
  startIndex: number;
  startSec: number;
  rawEndSec: number;
  sourceDurationSec: number;
  minDurationSec: number;
  preferredMinDurationSec: number;
  preferredMaxDurationSec: number;
  maxDurationSec: number;
  tailPadSec: number;
}) {
  const minEnd = Math.min(
    input.sourceDurationSec,
    input.startSec + input.minDurationSec,
  );
  // The preferred 30-60s band is deliberately NOT enforced here: the LLM is
  // already prompted toward it and durationOptimality penalizes departures at
  // ranking time. Hard-gating the end to the band is what used to drag every
  // clip back to ~preferredMin and cut payoffs.
  const maxEnd = Math.min(
    input.sourceDurationSec,
    input.startSec + input.maxDurationSec,
  );
  const terminalEnds: Array<{ endSec: number; paddedEnd: number }> = [];
  let lastTokenEnd: number | null = null;

  for (let index = input.startIndex; index < input.tokens.length; index++) {
    const token = input.tokens[index]!;

    if (token.startSec > maxEnd) {
      break;
    }

    // A token whose own end crosses the hard maximum can't be a candidate —
    // the final clamp to maxEnd would slice it mid-word.
    if (token.endSec > maxEnd) {
      continue;
    }

    const paddedEnd = collisionSafePaddedEnd(
      input.tokens,
      index,
      input.sourceDurationSec,
      input.tailPadSec,
    );

    if (paddedEnd <= input.startSec) {
      continue;
    }

    lastTokenEnd = paddedEnd;

    if (token.terminal) {
      terminalEnds.push({ endSec: token.endSec, paddedEnd });
    }
  }

  // The LLM chose its end for a reason — the payoff sits just before it — so
  // complete the sentence CONTAINING the requested end instead of taking the
  // first sentence end past the preferred minimum (the old first-fit rule
  // collapsed every clip to ~preferredMin seconds and amputated payoffs).
  // The raw target is clamped into the allowed window first so an
  // out-of-policy request still lands on the nearest compliant sentence end.
  // Proximity is judged on UNPADDED word ends so the tail pad can't skew it.
  // A raw span shorter than the policy minimum is a degenerate request (the
  // repair will inflate it regardless), so its end carries no payoff signal —
  // target the market-preferred window instead of the raw end.
  const degenerateRawSpan =
    input.rawEndSec - input.startSec < input.minDurationSec;
  const rawTarget = clamp(
    degenerateRawSpan
      ? input.startSec + input.preferredMinDurationSec
      : input.rawEndSec,
    minEnd,
    maxEnd,
  );
  // A raw end that lands shortly after a sentence's final word (the LLM's
  // ends usually include the pause after it) still counts as "inside" that
  // sentence rather than forcing a jump to the next one.
  const completionToleranceSec = 1.0;

  const validCandidates = terminalEnds.filter(
    (candidate) =>
      candidate.paddedEnd >= minEnd && candidate.paddedEnd <= maxEnd,
  );

  if (degenerateRawSpan) {
    const preferredMinEnd = Math.min(
      input.sourceDurationSec,
      input.startSec + input.preferredMinDurationSec,
    );
    const preferredMaxEnd = Math.min(
      input.sourceDurationSec,
      input.startSec + input.preferredMaxDurationSec,
    );
    const preferred = validCandidates.find(
      (candidate) =>
        candidate.paddedEnd >= preferredMinEnd &&
        candidate.paddedEnd <= preferredMaxEnd,
    );

    if (preferred !== undefined) {
      return preferred.paddedEnd;
    }
  }

  const completing = validCandidates.find(
    (candidate) => candidate.endSec >= rawTarget - completionToleranceSec,
  );

  if (completing !== undefined) {
    return completing.paddedEnd;
  }

  // No sentence end at/after the target fits the window — fall back to the
  // valid sentence end nearest the target (ties go to the later one: a
  // slightly longer clip beats a truncated one).
  if (validCandidates.length > 0) {
    return validCandidates.reduce((best, candidate) => {
      const bestDelta = Math.abs(best.endSec - rawTarget);
      const delta = Math.abs(candidate.endSec - rawTarget);
      if (delta < bestDelta) return candidate;
      if (delta === bestDelta && candidate.endSec > best.endSec) {
        return candidate;
      }
      return best;
    }).paddedEnd;
  }

  const lastTerminal = terminalEnds.at(-1);

  if (lastTerminal !== undefined) {
    return lastTerminal.paddedEnd;
  }

  return lastTokenEnd ?? maxEnd;
}

export function expandClipToMarketWindow(
  input: ClipTimingInput,
): EffectiveClipTiming {
  const completeSpeechTiming = expandClipToCompleteSpeech(input);
  const minDurationSec = input.minDurationSec;
  const preferredMinDurationSec = input.preferredMinDurationSec;
  const preferredMaxDurationSec = input.preferredMaxDurationSec;

  if (
    typeof minDurationSec !== "number" ||
    typeof preferredMinDurationSec !== "number" ||
    typeof preferredMaxDurationSec !== "number"
  ) {
    return completeSpeechTiming;
  }

  const sourceDurationSec =
    typeof input.sourceDurationSec === "number" && input.sourceDurationSec > 0
      ? input.sourceDurationSec
      : Number.POSITIVE_INFINITY;
  const maxDurationSec = input.maxDurationSec ?? defaultMaxDurationSec(input);
  const tailPadSec = input.tailPadSec ?? DEFAULT_TAIL_PAD_SEC;
  const tokens = getSpeechTokens(input.utterances);

  if (tokens.length === 0) {
    return completeSpeechTiming;
  }

  const rawStart = Math.min(sourceDurationSec, Math.max(0, input.startSec));
  const rawEnd = Math.min(
    sourceDurationSec,
    Math.max(rawStart + MIN_WORD_DURATION_SEC, input.endSec),
  );
  const hookIndex = findTokenIndexForRange(tokens, rawStart, rawEnd);
  let startIndex = findSentenceStartTokenIndex(tokens, hookIndex);
  let effectiveStart = tokens[startIndex]!.startSec;
  let effectiveEnd = chooseMarketWindowEnd({
    tokens,
    startIndex,
    startSec: effectiveStart,
    rawEndSec: rawEnd,
    sourceDurationSec,
    minDurationSec,
    preferredMinDurationSec,
    preferredMaxDurationSec,
    maxDurationSec,
    tailPadSec,
  });

  while (
    effectiveEnd - effectiveStart < minDurationSec &&
    startIndex > 0
  ) {
    startIndex = findSentenceStartTokenIndex(tokens, startIndex - 1);
    effectiveStart = tokens[startIndex]!.startSec;
  }

  // Fix the max-duration ceiling to the FIRST WORD's start before applying
  // pre-roll: the pre-roll adds up to 0.15s of leading silence, and letting
  // it lower the ceiling could shave the chosen (word-aligned) end mid-word.
  const endCeilingSec = Math.min(
    sourceDurationSec,
    effectiveStart + maxDurationSec,
  );

  // Pre-roll: back the start off the first word slightly so its opening
  // phoneme isn't clipped, but never into the previous word (contiguous
  // speech keeps the exact word start).
  const prevToken = startIndex > 0 ? tokens[startIndex - 1] : null;
  const preRollStart = Math.max(
    prevToken ? prevToken.endSec + PRE_ROLL_MIN_GAP_SEC : 0,
    effectiveStart - START_PRE_ROLL_SEC,
  );
  effectiveStart = Math.min(effectiveStart, preRollStart);

  effectiveStart = normalizeTime(clamp(effectiveStart, 0, sourceDurationSec));
  effectiveEnd = normalizeTime(
    clamp(effectiveEnd, effectiveStart, endCeilingSec),
  );

  if (effectiveEnd <= effectiveStart) {
    effectiveEnd = normalizeTime(
      Math.min(sourceDurationSec, effectiveStart + MIN_WORD_DURATION_SEC),
    );
  }

  return {
    startSec: effectiveStart,
    endSec: effectiveEnd,
    durationSec: normalizeTime(effectiveEnd - effectiveStart),
  };
}

function findLastOverlappingWord(
  utterances: TranscriptUtterance[],
  startSec: number,
  endSec: number,
) {
  const words = getTimedWords(utterances);
  let last:
    | {
        utterance: TranscriptUtterance;
        word: TranscriptWord;
        index: number;
      }
    | null = null;

  for (const [index, entry] of words.entries()) {
    if (entry.word.endSec > startSec && entry.word.startSec < endSec) {
      last = { ...entry, index };
    }
  }

  return { words, last };
}

function findLastOverlappingUtterance(
  utterances: TranscriptUtterance[],
  startSec: number,
  endSec: number,
) {
  let last: TranscriptUtterance | null = null;

  for (const utterance of utterances) {
    if (utterance.endSec > startSec && utterance.startSec < endSec) {
      last = utterance;
    }
  }

  return last;
}

export function expandClipToCompleteSpeech(
  input: ClipTimingInput,
): EffectiveClipTiming {
  const sourceDurationSec =
    typeof input.sourceDurationSec === "number" && input.sourceDurationSec > 0
      ? input.sourceDurationSec
      : Number.POSITIVE_INFINITY;
  const maxDurationSec = input.maxDurationSec ?? defaultMaxDurationSec(input);
  const tailPadSec = input.tailPadSec ?? DEFAULT_TAIL_PAD_SEC;
  const startLimit = Math.min(sourceDurationSec, Math.max(0, input.startSec));
  const endLimit = Math.min(sourceDurationSec, Math.max(startLimit, input.endSec));

  let effectiveStart = startLimit;
  let effectiveEnd = endLimit;

  const { words, last } = findLastOverlappingWord(
    input.utterances,
    startLimit,
    endLimit,
  );

  if (last) {
    const firstOverlap = words.find(
      (entry) =>
        entry.word.endSec > startLimit && entry.word.startSec < endLimit,
    );

    if (firstOverlap && firstOverlap.word.startSec < startLimit) {
      effectiveStart = firstOverlap.word.startSec;
    }

    let sentenceEnd = last.word.endSec;
    let sentenceEndIndex = last.index;
    const remainingWords = words.slice(last.index);
    const terminalOffset = remainingWords.findIndex((entry) => entry.terminal);

    if (terminalOffset >= 0) {
      sentenceEnd = remainingWords[terminalOffset]!.word.endSec;
      sentenceEndIndex = last.index + terminalOffset;
    } else {
      sentenceEnd = last.utterance.endSec;
    }

    // Same collision rule as the market-window path: the pad must not cross
    // into the word that follows the sentence end. In the no-terminal branch
    // sentenceEnd is the UTTERANCE end, so the relevant neighbor is the first
    // word starting after it — not the word adjacent to `last`.
    const nextEntry =
      terminalOffset >= 0
        ? words[sentenceEndIndex + 1]
        : words.find((entry) => entry.word.startSec >= sentenceEnd);
    let paddedSentenceEnd = sentenceEnd + tailPadSec;
    if (nextEntry) {
      paddedSentenceEnd = Math.min(
        paddedSentenceEnd,
        Math.max(
          sentenceEnd,
          nextEntry.word.startSec - SPEECH_COLLISION_GAP_SEC,
        ),
      );
    }

    effectiveEnd = Math.max(effectiveEnd, paddedSentenceEnd);
  } else {
    const lastUtterance = findLastOverlappingUtterance(
      input.utterances,
      startLimit,
      endLimit,
    );

    if (lastUtterance) {
      if (lastUtterance.startSec < startLimit) {
        effectiveStart = lastUtterance.startSec;
      }
      effectiveEnd = Math.max(effectiveEnd, lastUtterance.endSec + tailPadSec);
    }
  }

  effectiveStart = normalizeTime(clamp(effectiveStart, 0, sourceDurationSec));
  effectiveEnd = normalizeTime(
    clamp(effectiveEnd, effectiveStart, Math.min(sourceDurationSec, effectiveStart + maxDurationSec)),
  );

  if (effectiveEnd <= effectiveStart) {
    effectiveEnd = normalizeTime(Math.min(sourceDurationSec, effectiveStart + MIN_WORD_DURATION_SEC));
  }

  return {
    startSec: effectiveStart,
    endSec: effectiveEnd,
    durationSec: normalizeTime(effectiveEnd - effectiveStart),
  };
}

/** How many of a line's last spoken words the provider gave no time of their own, and when the last one is said. Marks
 * alone are never heard, so they never count. */
export function untimedClosingWords(line: TranscriptUtterance): { count: number; atSec: number } {
  const spoken = line.words.filter((word) => /[\p{L}\p{N}]/u.test(word.word));
  let count = 0;
  while (count < spoken.length && spoken.at(-1 - count)!.endSec <= spoken.at(-1 - count)!.startSec) count += 1;
  return { count, atSec: spoken.at(-1)?.startSec ?? line.endSec };
}

/**
 * Pads a window whose edges are already final speech boundaries: the pre-roll
 * and tail pad of the market-window path, without ever moving an edge to
 * another word. `utterances` is the full transcript, so a neighbour outside a
 * processing range still limits its pad. The result is in milliseconds and
 * stays inside [minStartSec, maxEndSec] when the given window does. Past
 * `maxDurationSec` the tail pad gives way first, then the pre-roll; the other way round for a closing word with no time of its own.
 * `closingIndex` names the window's last sentence. Providers give a closing mark or word no duration, and at the
 * window's end it would read as the next sentence's first word.
 */
export function padSentenceWindow(input: {
  utterances: TranscriptUtterance[];
  closingIndex: number;
  startSec: number;
  endSec: number;
  minStartSec: number;
  maxEndSec: number;
  maxDurationSec: number;
}): { startSec: number; endSec: number } {
  let previousEndSec = Number.NEGATIVE_INFINITY;
  let nextStartSec = Number.POSITIVE_INFINITY;

  let closesOnEmptyWord = false, closesOnUntimedSpeech = false;

  for (const utterance of input.utterances) {
    const closing = utterance.index === input.closingIndex;
    if (closing) closesOnUntimedSpeech = untimedClosingWords(utterance).count > 0;
    for (const token of utterance.words.length > 0 ? utterance.words : [utterance]) {
      if (token.endSec < token.startSec) continue;
      if (token.startSec < input.startSec) {
        previousEndSec = Math.max(previousEndSec, token.endSec);
      }
      // A token starting at the exclusive end, zero-duration ones included, belongs to the next
      // sentence: the slicer leaves it out, so the pad must stop before it.
      if (token.endSec > input.endSec || token.startSec >= input.endSec) {
        if (closing && token.endSec <= input.endSec) closesOnEmptyWord = true;
        else nextStartSec = Math.min(nextStartSec, token.startSec);
      }
    }
  }

  let startSec = Math.min(
    input.startSec,
    Math.max(
      input.startSec - START_PRE_ROLL_SEC,
      previousEndSec + PRE_ROLL_MIN_GAP_SEC,
      input.minStartSec,
    ),
  );
  // The slicer keeps a word of no duration only when the window ends after it.
  const speechEndSec = closesOnEmptyWord && nextStartSec - input.endSec >= 0.001 - 1e-9 ? input.endSec + 0.001 : input.endSec;
  let endSec = Math.min(
    input.maxEndSec,
    Math.max(
      speechEndSec,
      Math.min(input.endSec + DEFAULT_TAIL_PAD_SEC, nextStartSec - SPEECH_COLLISION_GAP_SEC),
    ),
  );

  // A closing word with no time of its own is heard only in the tail, so the pre-roll makes room for it.
  if (closesOnUntimedSpeech && endSec - startSec > input.maxDurationSec) {
    startSec = Math.min(input.startSec, endSec - input.maxDurationSec);
  }
  if (endSec - startSec > input.maxDurationSec) {
    endSec = Math.max(input.endSec, startSec + input.maxDurationSec);
  }
  if (endSec - startSec > input.maxDurationSec) {
    startSec = Math.min(input.startSec, endSec - input.maxDurationSec);
  }

  // Round inward at a bound: nearest-millisecond rounding can step past an
  // exact probe edge by half a millisecond.
  let roundedStart = normalizeTime(startSec);
  if (roundedStart < input.minStartSec) roundedStart = Math.ceil(startSec * 1000) / 1000;
  let roundedEnd = normalizeTime(endSec);
  if (roundedEnd > input.maxEndSec) roundedEnd = Math.floor(endSec * 1000) / 1000;
  // Rounding the two edges apart must not push a window over a cap its speech fits.
  if (input.endSec - input.startSec <= input.maxDurationSec && roundedEnd - roundedStart > input.maxDurationSec + 1e-9) {
    roundedEnd = Math.floor((roundedStart + input.maxDurationSec) * 1000) / 1000;
  }

  return { startSec: roundedStart, endSec: roundedEnd };
}

export function normalizeTranscriptSliceForClip(
  utterances: TranscriptUtterance[],
  startSec: number,
  endSec: number,
): TranscriptUtterance[] {
  const normalized: TranscriptUtterance[] = [];

  for (const utterance of utterances) {
    if (utterance.words.length > 0) {
      // Half-open window [startSec, endSec): a word belongs to the slice when
      // it overlaps the window, and a zero-duration word when
      // startSec <= t < endSec. Words that fit inside the window keep their
      // timing even when it is zero or tiny (providers emit those for
      // punctuation and per-character scripts); only edge slivers created by
      // clamping are dropped.
      const words = utterance.words
        .filter((word) =>
          word.endSec > word.startSec
            ? word.endSec > startSec && word.startSec < endSec
            : word.startSec >= startSec && word.startSec < endSec,
        )
        .flatMap((word) => {
          const clampedWordStart = normalizeTime(Math.max(word.startSec, startSec));
          const clampedWordEnd = normalizeTime(Math.min(word.endSec, endSec));
          // Rounding can move a start onto the exclusive end. Slicing the
          // result again would drop that word, so drop it now: persistence
          // re-slices, and the stored transcript must not change when it does.
          if (clampedWordStart >= endSec) return [];
          const clamped =
            word.startSec < startSec || word.endSec > endSec;
          if (clamped && clampedWordEnd - clampedWordStart < MIN_WORD_DURATION_SEC) {
            return [];
          }
          return [{ ...word, startSec: clampedWordStart, endSec: clampedWordEnd }];
        });

      const text = rebuildText(words);

      if (!text) {
        continue;
      }

      normalized.push({
        ...utterance,
        index: normalized.length,
        startSec: words[0]!.startSec,
        endSec: words[words.length - 1]!.endSec,
        text,
        words,
      });
      continue;
    }

    if (utterance.endSec <= startSec || utterance.startSec >= endSec) {
      continue;
    }

    const clampedStart = normalizeTime(Math.max(utterance.startSec, startSec));
    const clampedEnd = normalizeTime(Math.min(utterance.endSec, endSec));

    if (clampedEnd <= clampedStart) {
      continue;
    }

    normalized.push({
      ...utterance,
      index: normalized.length,
      startSec: clampedStart,
      endSec: clampedEnd,
      words: [],
    });
  }

  return normalized;
}

export function getEffectiveClipTiming(input: ClipTimingInput) {
  const timing = expandClipToMarketWindow(input);
  const transcriptSlice = normalizeTranscriptSliceForClip(
    input.utterances,
    timing.startSec,
    timing.endSec,
  );

  return {
    ...timing,
    transcriptSlice,
  };
}

/**
 * In-studio trim (vizard-parity.md Phase B step 13): builds the exact
 * `transcriptSlice` a trim commit should save for an arbitrary [startSec,
 * endSec) window the user chose by dragging a word-snapped handle —
 * deliberately NOT `getEffectiveClipTiming`, which would re-expand the
 * window to the nearest sentence boundary via `expandClipToMarketWindow`
 * and silently override the user's precise drag. This reuses the exact two
 * primitives the server's own boundary paths use for the parts that DO
 * still apply — `splitUtterancesIntoSentences` (the same defensive re-split
 * `updateClipBoundaries` runs over a stored transcript before doing anything
 * else with it) and `normalizeTranscriptSliceForClip` (the same word-
 * boundary clamp/split `getEffectiveClipTiming` itself finishes with) — so a
 * client-built slice and the server's own boundary-changing paths can never
 * disagree about how a given window is sliced.
 *
 * `rawUtterances` should be the FULL project transcript (e.g. from
 * `GET /projects/:id/transcript/utterances`), not just the clip's current
 * slice — extending a trim needs words currently outside the clip.
 */
export function buildTranscriptSliceForWindow(
  rawUtterances: TranscriptUtterance[],
  window: { startSec: number; endSec: number },
): TranscriptUtterance[] {
  const sentenceUtterances = splitUtterancesIntoSentences(rawUtterances);
  return normalizeTranscriptSliceForClip(
    sentenceUtterances,
    window.startSec,
    window.endSec,
  );
}

/** Two words match iff both endpoints agree within this tolerance — generous
 *  enough to absorb the millisecond rounding `normalizeTime`/`roundMs`-style
 *  helpers already apply throughout this file, tight enough that two
 *  genuinely distinct words (even adjacent ones) can never collide. */
const WORD_MATCH_EPSILON_SEC = 0.001;

/**
 * In-studio trim (Phase B closing review finding 1): `buildTranscriptSliceForWindow`
 * rebuilds a trim's transcriptSlice from the RAW project transcript, which
 * carries none of the corrections a user made through the editor's
 * word-level Correct action (`updateWordText` — see unified-editor-history.ts
 * / the reducer's `updateWordText` case). Left alone, every correction is
 * silently discarded the moment the user drags a trim handle. This merges
 * them back in: for every word in `rawSliceForWindow` (the freshly-built
 * window slice) whose (startSec, endSec) matches — within
 * `WORD_MATCH_EPSILON_SEC` — a word in `currentCorrectedSlice` (the editor's
 * OWN current, possibly-corrected transcriptSlice), the CURRENT word's text
 * wins over the raw one. Words newly entering the window (the trim extended
 * past the old bounds, so they have no counterpart in the current slice)
 * keep their raw text — there is no correction to preserve for text the user
 * has never seen. Each utterance's `text` is rebuilt from the final words the
 * same way `normalizeTranscriptSliceForClip` does, so the two never disagree
 * about the utterance/word text invariant.
 *
 * Matching is by TIME, not by utterance/word index — a trim can shift/merge/
 * split utterance boundaries relative to the current slice (sentence
 * re-segmentation, a shrink-then-extend round trip), so index correspondence
 * isn't reliable, but a word's own timing is stable regardless of which
 * utterance it currently belongs to.
 */
export function mergeCorrectedWordsIntoWindow(
  rawSliceForWindow: TranscriptUtterance[],
  currentCorrectedSlice: TranscriptUtterance[],
): TranscriptUtterance[] {
  const correctedTextByStartSec = new Map<number, { endSec: number; text: string }[]>();
  for (const utterance of currentCorrectedSlice) {
    for (const word of utterance.words) {
      const bucket = Math.round(word.startSec / WORD_MATCH_EPSILON_SEC);
      const entries = correctedTextByStartSec.get(bucket);
      const entry = { endSec: word.endSec, text: word.word };
      if (entries) {
        entries.push(entry);
      } else {
        correctedTextByStartSec.set(bucket, [entry]);
      }
    }
  }

  function findCorrectedText(word: TranscriptWord): string | null {
    const bucket = Math.round(word.startSec / WORD_MATCH_EPSILON_SEC);
    // The current word's own bucket, plus its immediate neighbors — a
    // startSec sitting exactly on a bucket boundary can round either way.
    for (const candidateBucket of [bucket - 1, bucket, bucket + 1]) {
      const entries = correctedTextByStartSec.get(candidateBucket);
      if (!entries) continue;
      for (const entry of entries) {
        if (
          Math.abs(entry.endSec - word.endSec) <= WORD_MATCH_EPSILON_SEC
        ) {
          return entry.text;
        }
      }
    }
    return null;
  }

  return rawSliceForWindow.map((utterance, index) => {
    let changed = false;
    const words = utterance.words.map((word) => {
      const correctedText = findCorrectedText(word);
      if (correctedText === null || correctedText === word.word) {
        return word;
      }
      changed = true;
      return { ...word, word: correctedText };
    });

    if (!changed) {
      return utterance.index === index ? utterance : { ...utterance, index };
    }

    return {
      ...utterance,
      index,
      words,
      text: rebuildText(words),
    };
  });
}

/** Timing an export render uses for one frozen clip. Burn-in and subtitle
 * files both read it, so their cues cannot drift apart. */
export function resolveClipRenderTiming(input: {
  llmModel: string | null;
  startSec: number;
  endSec: number;
  utterances: TranscriptUtterance[];
}) {
  if (input.llmModel === "caption-only") {
    const startSec = Math.max(0, input.startSec);
    const endSec = Math.max(startSec + 0.01, input.endSec);
    return {
      startSec,
      endSec,
      durationSec: endSec - startSec,
      transcriptSlice: normalizeTranscriptSliceForClip(input.utterances, startSec, endSec),
    };
  }

  // tailPadSec 0: the clip's stored bounds were already pad- and collision-
  // normalized against the full transcript at detection/edit time, and the
  // slice passed here can't see the word that follows the clip — re-padding
  // from slice-only data used to push the rendered end ~0.25s past the
  // stored end, straight into the next sentence.
  return getEffectiveClipTiming({
    utterances: input.utterances,
    startSec: input.startSec,
    endSec: input.endSec,
    tailPadSec: 0,
  });
}
