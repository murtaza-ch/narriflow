import {
  buildClipCutPlan,
  captionWordIsNumber,
  normaliseWord,
  PICTURE_EFFECT_LIMITS,
  sourceWordToEdited,
  type AnimationBlock,
  type AutoZoomStyle,
  type EditorDocument,
} from "@narriflow/validators";
import type { ClipCompositionPlan } from "./clip-composition-plan";

/**
 * Auto zoom: where to place `punch-in` / `slow-push` Animation Blocks on a
 * clip (decisions.md D6, fable-plan section 5). A pure, deterministic rule over
 * the transcript, the Clip Emphasis Words and the plan's seams: no server call
 * and no randomness. It returns block ranges only. The Studio stores them with
 * `auto: true`, retypes them when the style changes and removes them when the
 * toggle goes off, so this never edits a document.
 *
 * Every time here is base edited seconds (before inserted Scene Blocks).
 */

/** Why a sentence is a candidate. Each reason is one bit, so a higher reason always outranks any mix of lower ones. */
export const AUTO_ZOOM_SCORE = {
  /** The first sentence of the clip. */
  hook: 16,
  /** Contains a Clip Emphasis Word (a 2-word unit matches as a phrase). */
  emphasis: 8,
  /** Contains a digit, currency sign, percent sign or a listed number word. */
  figure: 4,
  /** Ends in "!" or "?" and a pause of `exclaimPauseSec` or more follows. */
  punctuation: 2,
  /** Starts after a pause of `startPauseSec` or more. */
  pause: 1,
} as const;

export const AUTO_ZOOM_RULES = {
  /** Budget: `clamp(round(editedDuration / budgetPerSec), 1, maxBlocks)`. */
  budgetPerSec: 12,
  maxBlocks: 8,
  /** Silence after a "!" or "?" sentence that makes it a candidate. */
  exclaimPauseSec: 0.35,
  /** Silence before a sentence start that makes it a candidate; also the sentence split for unpunctuated transcripts. */
  startPauseSec: 0.6,
  /** Quiet time kept between two auto blocks. */
  gapSec: 2,
  /** No placed block is shorter, whatever clips it. */
  minBlockSec: 1,
  /**
   * How far past its sentence start a block may begin, when a transition window, a manual block, B-roll or the gap
   * pushes it. A zoom that starts mid-sentence reads as random, so a candidate that would shift further is skipped.
   */
  maxStartShiftSec: 1,
  /**
   * Block length by style: the sentence span clamped to the range. Punch in is a quick snap, so it stays short;
   * Slow push needs time to read as a camera move.
   */
  lengthSec: {
    "punch-in": { min: 1, max: 2 },
    "slow-push": { min: 2, max: 4 },
  },
} as const satisfies {
  budgetPerSec: number;
  maxBlocks: number;
  exclaimPauseSec: number;
  startPauseSec: number;
  gapSec: number;
  minBlockSec: number;
  maxStartShiftSec: number;
  lengthSec: Record<AutoZoomStyle, { min: number; max: number }>;
};

export interface PlanAutoZoomInput {
  /** The current document: words, deleted ranges, Scene Blocks, `emphasisWords` and the manual Animation Blocks. */
  readonly document: EditorDocument;
  /** The composition plan; only its seams are read. */
  readonly plan: Pick<ClipCompositionPlan, "seams">;
  readonly style: AutoZoomStyle;
  /** UUID source, injected so tests stay deterministic. Called once per block, in time order. */
  readonly newId: () => string;
  /**
   * B-roll placements drawn, in base edited seconds (the plan input's `assets.broll.placements`). The plan only
   * exposes them on the composition clock, so the caller passes them.
   */
  readonly brollRanges?: readonly { readonly startSec: number; readonly endSec: number }[];
  /** Transcript language, for number words ("million"). Without it only digits, currency and % count as figures. */
  readonly language?: string | null;
}

interface TimedWord {
  readonly raw: string;
  readonly token: string;
  readonly startSec: number;
  readonly endSec: number;
}

interface Sentence {
  readonly words: readonly TimedWord[];
  readonly startSec: number;
  readonly endSec: number;
  /** Silence before the first word (0 for the first sentence). */
  readonly pauseBeforeSec: number;
  /** Silence after the last word (0 for the last sentence). */
  readonly pauseAfterSec: number;
}

interface Candidate {
  readonly sentence: Sentence;
  readonly score: number;
}

interface Interval {
  readonly startSec: number;
  readonly endSec: number;
}

const SENTENCE_END_RE = /[.!?…۔؟।॥。！？]["'”’)\]»]*$/u;
const EXCLAIM_END_RE = /[!?؟！？]["'”’)\]»]*$/u;
/** Slack for comparing millisecond-grid seconds. */
const EPSILON_SEC = 1e-9;

const roundMs = (sec: number): number => Math.round(sec * 1000) / 1000;
const ceilMs = (sec: number): number => Math.ceil(sec * 1000 - 1e-6) / 1000;
const floorMs = (sec: number): number => Math.floor(sec * 1000 + 1e-6) / 1000;

/** The kept transcript words in edited time, in order. */
function editedWords(document: EditorDocument, map: ReturnType<typeof buildClipCutPlan>["map"]): TimedWord[] {
  const words: TimedWord[] = [];
  for (const utterance of document.transcriptSlice) {
    for (const word of utterance.words) {
      const range = sourceWordToEdited(map, { startSec: word.startSec, endSec: word.endSec });
      if (range) words.push({ raw: word.word, token: normaliseWord(word.word), startSec: range.startSec, endSec: range.endSec });
    }
  }
  return words.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
}

/**
 * Sentences end at sentence punctuation. A transcript with none at all (some providers and languages) splits on
 * pauses of `startPauseSec` or more instead.
 */
function splitSentences(words: readonly TimedWord[]): Sentence[] {
  if (words.length === 0) return [];
  const punctuated = words.some((word) => SENTENCE_END_RE.test(word.raw.trim()));
  const groups: TimedWord[][] = [[]];
  words.forEach((word, index) => {
    const previous = words[index - 1];
    if (!punctuated && previous && word.startSec - previous.endSec >= AUTO_ZOOM_RULES.startPauseSec - EPSILON_SEC) {
      groups.push([]);
    }
    groups[groups.length - 1]!.push(word);
    if (punctuated && SENTENCE_END_RE.test(word.raw.trim()) && index < words.length - 1) groups.push([]);
  });
  const sentences = groups.filter((group) => group.length > 0);
  return sentences.map((group, index): Sentence => {
    const before = sentences[index - 1];
    const after = sentences[index + 1];
    const first = group[0]!;
    const last = group[group.length - 1]!;
    return {
      words: group,
      startSec: first.startSec,
      endSec: Math.max(...group.map((word) => word.endSec)),
      pauseBeforeSec: before ? Math.max(0, first.startSec - before[before.length - 1]!.endSec) : 0,
      pauseAfterSec: after ? Math.max(0, after[0]!.startSec - last.endSec) : 0,
    };
  });
}

/** The Clip Emphasis Words as 1-token and 2-token (adjacent) matchers. */
function emphasisMatchers(emphasisWords: readonly string[] | undefined) {
  const singles = new Set<string>();
  const pairs = new Set<string>();
  for (const text of emphasisWords ?? []) {
    const tokens = text.trim().split(/\s+/u).map(normaliseWord).filter(Boolean);
    if (tokens.length === 1) singles.add(tokens[0]!);
    else if (tokens.length === 2) pairs.add(tokens.join(" "));
  }
  return { singles, pairs };
}

function candidates(sentences: readonly Sentence[], input: PlanAutoZoomInput): Candidate[] {
  const { singles, pairs } = emphasisMatchers(input.document.emphasisWords);
  const language = input.language ?? null;
  const scored: Candidate[] = [];
  sentences.forEach((sentence, index) => {
    const tokens = sentence.words.map((word) => word.token).filter(Boolean);
    const emphasis = tokens.some((current, at) => singles.has(current) || (at > 0 && pairs.has(`${tokens[at - 1]} ${current}`)));
    // "one" is a number word but mostly a pronoun ("no one", "one of"); it does not make a figure.
    const figure = sentence.words.some((word) => word.token !== "one" && captionWordIsNumber(word.raw, language));
    const lastRaw = sentence.words[sentence.words.length - 1]!.raw.trim();
    const punctuation =
      EXCLAIM_END_RE.test(lastRaw) && sentence.pauseAfterSec >= AUTO_ZOOM_RULES.exclaimPauseSec - EPSILON_SEC;
    const pause = index > 0 && sentence.pauseBeforeSec >= AUTO_ZOOM_RULES.startPauseSec - EPSILON_SEC;
    const score =
      (index === 0 ? AUTO_ZOOM_SCORE.hook : 0) +
      (emphasis ? AUTO_ZOOM_SCORE.emphasis : 0) +
      (figure ? AUTO_ZOOM_SCORE.figure : 0) +
      (punctuation ? AUTO_ZOOM_SCORE.punctuation : 0) +
      (pause ? AUTO_ZOOM_SCORE.pause : 0);
    if (score > 0) scored.push({ sentence, score });
  });
  return scored;
}

/** Scene Block anchors in base edited seconds, as the plan derives them. */
function sceneBlockAnchors(document: EditorDocument): number[] {
  let insertedBeforeSec = 0;
  return [...document.sceneBlocks]
    .sort((left, right) => left.anchorSec - right.anchorSec || left.id.localeCompare(right.id))
    .map((block) => {
      const anchor = roundMs(block.anchorSec - insertedBeforeSec);
      insertedBeforeSec += block.durationSec;
      return anchor;
    });
}

interface Insertion {
  /** Composition clock. */
  readonly startSec: number;
  readonly endSec: number;
}

/** Inserted Scene Blocks on the composition clock (`anchorSec` is already on it), in time order. */
function sceneBlockInsertions(document: EditorDocument): Insertion[] {
  return [...document.sceneBlocks]
    .sort((left, right) => left.anchorSec - right.anchorSec || left.id.localeCompare(right.id))
    .map((block) => ({ startSec: block.anchorSec, endSec: block.anchorSec + block.durationSec }));
}

/**
 * The footage parts of a composition-clock range, as base edited ranges: the range minus the inserted Scene Blocks
 * (which show no footage), each remaining part shifted back by the inserted time before it.
 */
function footageEditedRanges(startSec: number, endSec: number, insertions: readonly Insertion[]): Interval[] {
  const ranges: Interval[] = [];
  const push = (from: number, to: number) => {
    if (to - from <= EPSILON_SEC) return;
    const inserted = insertions.reduce(
      (total, insertion) => (insertion.endSec <= from + EPSILON_SEC ? total + (insertion.endSec - insertion.startSec) : total),
      0,
    );
    ranges.push({ startSec: from - inserted, endSec: to - inserted });
  };
  let cursor = startSec;
  for (const insertion of insertions) {
    if (insertion.endSec <= cursor) continue;
    if (insertion.startSec >= endSec) break;
    if (insertion.startSec > cursor) push(cursor, insertion.startSec);
    cursor = Math.max(cursor, insertion.endSec);
  }
  if (cursor < endSec) push(cursor, endSec);
  return ranges;
}

/** `[0, duration]` minus the blocked intervals, split at every cut point. Boundaries move inward to whole ms. */
function freeSegments(durationSec: number, blocked: readonly Interval[], cuts: readonly number[]): Interval[] {
  const edges = [...blocked].sort((a, b) => a.startSec - b.startSec);
  const segments: Interval[] = [];
  let cursor = 0;
  const push = (startSec: number, endSec: number) => {
    const start = ceilMs(startSec);
    const end = floorMs(endSec);
    if (end - start > EPSILON_SEC) segments.push({ startSec: start, endSec: end });
  };
  for (const interval of edges) {
    if (interval.startSec > cursor) push(cursor, Math.min(interval.startSec, durationSec));
    cursor = Math.max(cursor, interval.endSec);
  }
  if (cursor < durationSec) push(cursor, durationSec);
  const points = [...cuts].sort((a, b) => a - b);
  return segments.flatMap((segment) => {
    const parts: Interval[] = [];
    let start = segment.startSec;
    for (const point of points) {
      if (point <= start + EPSILON_SEC || point >= segment.endSec - EPSILON_SEC) continue;
      parts.push({ startSec: start, endSec: floorMs(point) });
      start = ceilMs(point);
    }
    parts.push({ startSec: start, endSec: segment.endSec });
    return parts.filter((part) => part.endSec - part.startSec > EPSILON_SEC);
  });
}

/**
 * The Auto zoom blocks for a clip: sorted by start, never overlapping, each at least `minBlockSec` long, all
 * `auto: true` and of type `style`.
 *
 * - Candidates: the hook, emphasis, figure, "!"/"?" with a pause, and sentences after a long pause
 *   (`AUTO_ZOOM_SCORE`), ranked by score, then earlier time.
 * - Selection, two tiers. Strong candidates (score at least `AUTO_ZOOM_SCORE.figure`: hook, emphasis, figure) are
 *   taken globally by score up to the budget; equal scores go to the candidate whose bucket holds the fewest picks,
 *   then the earlier one. Weak ones (punctuation or pause only) fill the rest by
 *   spreading: the clip is split into `budget` equal time buckets, buckets without a pick go first in time order,
 *   each taking its best weak candidate; once every bucket holds a pick, the remainder is filled globally.
 * - A block starts at its sentence and lasts the sentence span clamped to the style's `lengthSec`; the part a
 *   seam, transition window, B-roll, Scene Block anchor, manual block or the 2 s gap leaves free is all it gets.
 *   A block may start up to `maxStartShiftSec` after its sentence start (past a transition window, say); a
 *   candidate that would shift further is skipped.
 * - At most `min(budget, 40 - manual blocks)` blocks come back, so merged with the caller's manual blocks the list
 *   stays within the stored cap.
 * - It never spans a seam (a Layout Scene boundary or an edit cut) or a Scene Block anchor.
 */
export function planAutoZoomBlocks(input: PlanAutoZoomInput): AnimationBlock[] {
  const { document, plan, style } = input;
  const cutPlan = buildClipCutPlan(document.deletedRanges, {
    startSec: document.clipStartSec,
    endSec: document.clipEndSec,
  });
  const durationSec = cutPlan.map.editedDurationSec;
  if (cutPlan.isEmpty || durationSec < AUTO_ZOOM_RULES.minBlockSec) return [];

  // The duration budget sets how many time buckets the clip splits into. The capacity also leaves room under the
  // stored cap for the manual blocks the caller keeps (auto blocks are replaced, so they do not count).
  const budget = Math.min(
    AUTO_ZOOM_RULES.maxBlocks,
    Math.max(1, Math.round(durationSec / AUTO_ZOOM_RULES.budgetPerSec)),
  );
  const manualBlocks = document.studioEdits.animations.blocks.filter((block) => !block.auto);
  const capacity = Math.min(budget, PICTURE_EFFECT_LIMITS.animationBlocks - manualBlocks.length);
  if (capacity <= 0) return [];
  const ranked = candidates(splitSentences(editedWords(document, cutPlan.map)), input).sort(
    (a, b) => b.score - a.score || a.sentence.startSec - b.sentence.startSec,
  );

  const blocked: Interval[] = [];
  const insertions = sceneBlockInsertions(document);
  for (const seam of plan.seams) {
    if (seam.transition) {
      // The window lives on the composition clock, centred on the seam's `compositionSec`; only the part outside an
      // inserted Scene Block is over footage, so only that part, mapped back to edited time, is off limits.
      const half = seam.transition.durationSec / 2;
      blocked.push(...footageEditedRanges(seam.compositionSec - half, seam.compositionSec + half, insertions));
    }
  }
  for (const range of input.brollRanges ?? []) blocked.push(range);
  for (const block of manualBlocks) blocked.push({ startSec: block.startSec, endSec: block.endSec });
  const cuts = [...plan.seams.map((seam) => seam.editedSec), ...sceneBlockAnchors(document)];

  const { min, max } = AUTO_ZOOM_RULES.lengthSec[style];
  const chosen: Interval[] = [];
  /** The block this sentence would get next to the blocks chosen so far, or null when no constraint leaves room. */
  const place = (sentence: Sentence): Interval | null => {
    const lengthSec = Math.min(max, Math.max(min, sentence.endSec - sentence.startSec));
    const free = freeSegments(
      durationSec,
      [
        ...blocked,
        ...chosen.map((block) => ({
          startSec: block.startSec - AUTO_ZOOM_RULES.gapSec,
          endSec: block.endSec + AUTO_ZOOM_RULES.gapSec,
        })),
      ],
      cuts,
    );
    for (const segment of free) {
      if (segment.endSec <= sentence.startSec + EPSILON_SEC) continue;
      const startSec = Math.max(sentence.startSec, segment.startSec);
      if (startSec > sentence.startSec + AUTO_ZOOM_RULES.maxStartShiftSec + EPSILON_SEC) return null;
      const endSec = floorMs(Math.min(startSec + lengthSec, segment.endSec));
      if (endSec - startSec < AUTO_ZOOM_RULES.minBlockSec - EPSILON_SEC) continue;
      return { startSec: roundMs(startSec), endSec: roundMs(endSec) };
    }
    return null;
  };

  // Tier 1: strong candidates (the hook, emphasis, a figure). They are what the clip is about, so they are never
  // traded for a spread: a higher score always wins. Among equal scores the candidate whose time bucket holds the
  // fewest picks so far goes first, then the earlier one, so ties spread instead of clustering.
  const bucketSec = durationSec / budget;
  const bucketOf = (startSec: number) => Math.min(budget - 1, Math.floor(startSec / bucketSec));
  const picksIn = (bucket: number) => chosen.filter((block) => bucketOf(block.startSec) === bucket).length;
  const used = new Set<Candidate>();
  const take = (candidate: Candidate): boolean => {
    const block = place(candidate.sentence);
    if (!block) return false;
    chosen.push(block);
    used.add(candidate);
    return true;
  };
  const strong = ranked.filter((candidate) => candidate.score >= AUTO_ZOOM_SCORE.figure);
  const weak = ranked.filter((candidate) => candidate.score < AUTO_ZOOM_SCORE.figure);
  let pending = strong;
  while (chosen.length < capacity && pending.length > 0) {
    // Constraints only tighten as blocks are added, so a candidate with no room now never has room again.
    pending = pending.filter((candidate) => place(candidate.sentence) !== null);
    const next = pending
      .map((candidate) => ({ candidate, picks: picksIn(bucketOf(candidate.sentence.startSec)) }))
      .sort(
        (a, b) =>
          b.candidate.score - a.candidate.score ||
          a.picks - b.picks ||
          a.candidate.sentence.startSec - b.candidate.sentence.startSec,
      )[0];
    if (!next) break;
    take(next.candidate);
    pending = pending.filter((candidate) => candidate !== next.candidate);
  }

  // Tier 2: weak candidates ("!"/"?" with a pause, a start after a pause) fill what is left by spreading. The clip is
  // split into `budget` equal buckets; buckets holding no pick yet go first, in time order, each taking its best weak
  // candidate that fits. Once every bucket holds a pick, the rest is filled globally by score then time.
  for (let bucket = 0; bucket < budget && chosen.length < capacity; bucket += 1) {
    if (chosen.some((block) => bucketOf(block.startSec) === bucket)) continue;
    for (const candidate of weak) {
      if (bucketOf(candidate.sentence.startSec) === bucket && take(candidate)) break;
    }
  }
  for (const candidate of weak) {
    if (chosen.length >= capacity) break;
    if (!used.has(candidate)) take(candidate);
  }

  return chosen
    .sort((a, b) => a.startSec - b.startSec)
    .map((block): AnimationBlock => ({
      id: input.newId(),
      type: style,
      startSec: block.startSec,
      endSec: block.endSec,
      auto: true,
    }));
}
