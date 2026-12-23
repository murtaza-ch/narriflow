import { buildClipCutPlan, FLOAT_SLACK, MIN_KEPT_SEGMENT_SEC, normalizeDeletedRanges, type ClipWindow, type SourceRange } from "./edit-ranges";
import { EDITOR_MAX_CUTS } from "./clip-cleanup";
import { buildCoverageSpans } from "./speech-cleanup-word-cuts";
import type { RuleSpeechCleanupPauses, SpeechCleanupPauseLevel } from "./speech-cleanup";
import type { AudioEvent, TranscriptUtterance } from "./transcript";

// Pause removal and the one cut finalizer every cleanup cut goes through
// (plan B0/B1, measured in `.scratch/cleanup-vs-opus/spike0`). Pause cuts
// come from transcript gaps, padded to keep a breath, and survive only where
// ingest measured non-speech audio that is not loud (Pause Ranges) and no
// tagged audio event sits. The finalizer protects kept words, padded events
// and any audio outside Pause Ranges through every join, and through the
// renderer's rule that drops kept pieces under MIN_KEPT_SEGMENT_SEC.

export interface PauseLevelConfig {
  /** Shortest transcript gap that is a pause. */
  minGapSec: number;
  /** Kept after the previous speech. */
  padAfterSec: number;
  /** Kept before the next speech. */
  padBeforeSec: number;
}

/** Spike 0 S0.2 decision (2026-12-22): Balanced is the default; Aggressive
 *  leaves no breath at about a third of joins and is labelled "Tight". */
export const SPEECH_CLEANUP_PAUSE_LEVEL_CONFIG: Readonly<Record<SpeechCleanupPauseLevel, PauseLevelConfig>> = {
  light: { minGapSec: 1.0, padAfterSec: 0.15, padBeforeSec: 0.25 },
  balanced: { minGapSec: 0.5, padAfterSec: 0.1, padBeforeSec: 0.2 },
  aggressive: { minGapSec: 0.35, padAfterSec: 0.06, padBeforeSec: 0.14 },
};

/** Shortest pause cut, after padding and guarding. */
export const PAUSE_CUT_FLOOR_SEC = 0.15;
/** Two cuts join across a kept piece shorter than this when the piece holds
 *  nothing protected. */
export const PAUSE_SLIVER_JOIN_SEC = 0.3;
/** Audio kept on each side of a tagged audio event (laugh, applause, music). */
export const AUDIO_EVENT_PAD_SEC = 0.25;
/** Ingest stores non-speech runs at least this long as Pause Ranges. */
export const PAUSE_RANGE_MIN_SEC = 0.2;
/** Transcript gap pieces this short or shorter are not pause candidates. */
const MIN_GAP_PIECE_SEC = 0.05;
const EPS = 1e-6;

/** The pause level a setting asks for, or null when pauses are off. A custom
 *  Rule-based threshold keeps Balanced's padding. */
export function pauseLevelConfig(pauses: RuleSpeechCleanupPauses): PauseLevelConfig | null {
  if (pauses === "off") return null;
  if (typeof pauses === "string") return SPEECH_CLEANUP_PAUSE_LEVEL_CONFIG[pauses];
  return { ...SPEECH_CLEANUP_PAUSE_LEVEL_CONFIG.balanced, minGapSec: pauses.minPauseSec };
}


export function paddedAudioEvents(events: readonly AudioEvent[] | null): SourceRange[] {
  return mergeRanges((events ?? []).map((event) => ({ startSec: Math.max(0, event.startSec - AUDIO_EVENT_PAD_SEC), endSec: event.endSec + AUDIO_EVENT_PAD_SEC })));
}

// ---------- range algebra (sorted, merged inputs not required) ----------

export function mergeRanges(ranges: readonly SourceRange[]): SourceRange[] {
  const out: SourceRange[] = [];
  for (const range of [...ranges].filter((r) => r.endSec > r.startSec).sort((a, b) => a.startSec - b.startSec)) {
    const last = out.at(-1);
    if (last && range.startSec <= last.endSec) last.endSec = Math.max(last.endSec, range.endSec);
    else out.push({ startSec: range.startSec, endSec: range.endSec });
  }
  return out;
}

export function subtractRanges(ranges: readonly SourceRange[], holes: readonly SourceRange[]): SourceRange[] {
  const merged = mergeRanges(holes);
  return ranges.flatMap((range) => {
    const out: SourceRange[] = [];
    let cursor = range.startSec;
    for (const hole of merged) {
      if (hole.endSec <= cursor || hole.startSec >= range.endSec) continue;
      if (hole.startSec > cursor) out.push({ startSec: cursor, endSec: hole.startSec });
      cursor = Math.max(cursor, hole.endSec);
    }
    if (range.endSec > cursor) out.push({ startSec: cursor, endSec: range.endSec });
    return out;
  });
}

export function intersectRanges(a: readonly SourceRange[], b: readonly SourceRange[]): SourceRange[] {
  const out: SourceRange[] = [];
  const merged = mergeRanges(b);
  for (const range of a) {
    for (const other of merged) {
      if (other.startSec >= range.endSec) break;
      const startSec = Math.max(range.startSec, other.startSec);
      const endSec = Math.min(range.endSec, other.endSec);
      if (endSec > startSec) out.push({ startSec, endSec });
    }
  }
  return out;
}

const overlapsAny = (spans: readonly SourceRange[], range: SourceRange) =>
  spans.some((span) => span.startSec < range.endSec && range.startSec < span.endSec);
const r3 = (value: number) => Math.round(value * 1000) / 1000;
/** Shrinks a cut onto the millisecond grid, so rounding never grows it into kept audio. */
const shrinkToMs = (range: SourceRange): SourceRange => ({
  startSec: Math.ceil(range.startSec * 1000 - EPS) / 1000,
  endSec: Math.floor(range.endSec * 1000 + EPS) / 1000,
});

// ---------- pause candidates ----------

/** Padded transcript gaps: interior gaps lose a pad on both sides, the clip's
 *  edge gaps only on the speech side. */
function gapCandidates(cover: readonly SourceRange[], window: ClipWindow, level: PauseLevelConfig): SourceRange[] {
  const out: SourceRange[] = [];
  let cursor = window.startSec;
  let leftIsSpeech = false;
  const edges: { startSec: number; endSec: number; isEnd: boolean }[] = [
    ...cover.map((span) => ({ ...span, isEnd: false })),
    { startSec: window.endSec, endSec: window.endSec, isEnd: true },
  ];
  for (const edge of edges) {
    if (edge.startSec - cursor >= level.minGapSec - 1e-9) {
      const a = leftIsSpeech ? cursor + level.padAfterSec : cursor;
      const b = edge.isEnd ? edge.startSec : edge.startSec - level.padBeforeSec;
      if (b - a > MIN_GAP_PIECE_SEC) out.push({ startSec: r3(a), endSec: r3(b) });
    }
    cursor = Math.max(cursor, edge.endSec);
    leftIsSpeech = true;
  }
  return out;
}

export interface PauseCut extends SourceRange {
  /** The transcript gap (between kept words, or a clip edge) the cut sits in. */
  gapSec: number;
}

export interface DetectPauseCutsInput {
  utterances: readonly TranscriptUtterance[];
  window: ClipWindow;
  level: PauseLevelConfig;
  /** Non-speech audio that is not loud, as stored at ingest; null when it was
   *  not measured. */
  pauseRanges: readonly SourceRange[] | null;
  paddedEvents: readonly SourceRange[];
  existingDeleted: readonly SourceRange[];
}

/** Finalized pause cuts for one clip window, each one reviewable item. Without
 *  measured Pause Ranges nothing is cut: transcript gaps alone would cut
 *  music and laughter. */
export function detectPauseCuts(input: DetectPauseCutsInput): { status: "ok" | "unmeasured"; cuts: PauseCut[] } {
  if (input.pauseRanges === null) return { status: "unmeasured", cuts: [] };
  const { window } = input;
  if (window.endSec - window.startSec <= FLOAT_SLACK) return { status: "ok", cuts: [] };
  const cover = buildCoverageSpans([...input.utterances], window);
  const existing = normalizeDeletedRanges([...input.existingDeleted], window);
  const allowed = subtractRanges(intersectRanges(input.pauseRanges, [window]), input.paddedEvents);
  const floor = (pieces: SourceRange[]) => pieces.filter((piece) => piece.endSec - piece.startSec >= PAUSE_CUT_FLOOR_SEC - 1e-9);
  const pieces = floor(subtractRanges(floor(mergeRanges(intersectRanges(gapCandidates(cover, window, input.level), allowed))), existing));
  const { cuts } = finalizeCleanupCuts(
    { wordCuts: [], removedWords: [], pauseCuts: pieces },
    { window, existingDeleted: existing, keptSpeech: cover, pauseRanges: input.pauseRanges, paddedEvents: input.paddedEvents },
    // Every pause stays reviewable; the limit applies to the cuts chosen.
    { fitEditorLimit: false },
  );
  return {
    status: "ok",
    cuts: cuts.map((cut) => {
      const before = cover.filter((span) => span.endSec <= cut.startSec + EPS).at(-1)?.endSec ?? window.startSec;
      const after = cover.find((span) => span.startSec >= cut.endSec - EPS)?.startSec ?? window.endSec;
      return { ...cut, gapSec: r3(after - before) };
    }),
  };
}

// ---------- the cut finalizer (B0) ----------

export interface CleanupCutCandidates {
  /** Cuts for words selected for removal, with their extensions into pauses. */
  wordCuts: readonly SourceRange[];
  /** The selected words' own spans, exempt from the event veto. Outside
   *  measured Pause Ranges a word cut takes only these, their leads and the
   *  short transcript gaps beside them (`WORD_CUT_MAX_GAP_SEC`). */
  removedWords: readonly SourceRange[];
  /** Short lead-ins before removed words whose timing runs late: cut like the
   *  word outside Pause Ranges, but not exempt from the event veto. */
  wordLeads?: readonly SourceRange[];
  pauseCuts: readonly SourceRange[];
}

export interface CleanupCutEvidence {
  window: ClipWindow;
  existingDeleted: readonly SourceRange[];
  /** Every word that stays, of every speaker (`buildCoverageSpans`). */
  keptSpeech: readonly SourceRange[];
  pauseRanges: readonly SourceRange[] | null;
  paddedEvents: readonly SourceRange[];
}

/** A word cut absorbs a transcript gap touching a removed word only when
 *  the gap is shorter than this, whatever the pause setting: the measured
 *  extent of the closing-up beside a filler (Spike 0). Longer gaps are
 *  reached only through measured Pause Ranges. */
export const WORD_CUT_MAX_GAP_SEC = 0.5;

/** Transcript gaps shorter than WORD_CUT_MAX_GAP_SEC with a removed word on
 *  at least one side (kept speech, another removed word or a clip edge on
 *  the other). VAD hears the removed word as speech, so pause removal would
 *  never close these gaps up. */
function absorbableGaps(removedWords: readonly SourceRange[], keptSpeech: readonly SourceRange[], window: ClipWindow): SourceRange[] {
  const marks = [
    { startSec: window.startSec, endSec: window.startSec, removed: false },
    ...keptSpeech.map((span) => ({ ...span, removed: false })),
    ...removedWords.map((span) => ({ ...span, removed: true })),
    { startSec: window.endSec, endSec: window.endSec, removed: false },
  ].sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
  const out: SourceRange[] = [];
  let previous = marks[0]!;
  for (const mark of marks.slice(1)) {
    const gap = mark.startSec - previous.endSec;
    if (gap > EPS && gap < WORD_CUT_MAX_GAP_SEC - EPS && (previous.removed || mark.removed)) out.push({ startSec: previous.endSec, endSec: mark.startSec });
    if (mark.endSec >= previous.endSec) previous = mark;
  }
  return out;
}

/** A kept piece may be cut away only when it lies inside measured Pause
 *  Ranges and touches no kept word and no padded event. */
function isUnprotected(piece: SourceRange, evidence: CleanupCutEvidence): boolean {
  return evidence.pauseRanges !== null &&
    evidence.pauseRanges.some((range) => range.startSec <= piece.startSec + EPS && range.endSec >= piece.endSec - EPS) &&
    !overlapsAny(evidence.keptSpeech, piece) && !overlapsAny(evidence.paddedEvents, piece);
}

function keptPieces(cuts: readonly SourceRange[], window: ClipWindow): (SourceRange & { edge: boolean })[] {
  const out: (SourceRange & { edge: boolean })[] = [];
  let cursor = window.startSec;
  for (const cut of cuts) {
    if (cut.startSec > cursor + EPS) out.push({ startSec: cursor, endSec: cut.startSec, edge: cursor === window.startSec });
    cursor = Math.max(cursor, cut.endSec);
  }
  if (window.endSec > cursor + EPS) out.push({ startSec: cursor, endSec: window.endSec, edge: true });
  return out;
}

/**
 * The additional cuts for one clip window: selected word cuts and pause cuts,
 * with kept words of every speaker and padded events protected through every
 * merge. Existing deletions are never changed; the union with them fits the
 * editor's EDITOR_MAX_CUTS (the shortest pause cuts go first, `truncated`),
 * and no kept piece holding protected audio is left under the renderer's
 * MIN_KEPT_SEGMENT_SEC. Returns no cuts when the union would leave nothing
 * to play.
 */
export function finalizeCleanupCuts(
  candidates: CleanupCutCandidates,
  input: CleanupCutEvidence,
  options: { fitEditorLimit?: boolean } = {},
): { cuts: SourceRange[]; truncated: boolean } {
  const window = input.window;
  // Only Pause Ranges near the window matter (a source stores thousands).
  const evidence: CleanupCutEvidence = {
    ...input,
    pauseRanges: input.pauseRanges?.filter((range) => range.endSec > window.startSec - 1 && range.startSec < window.endSec + 1) ?? null,
  };
  const existing = normalizeDeletedRanges([...evidence.existingDeleted], window);
  const removedWords = mergeRanges(candidates.removedWords);
  const clipToWindow = (ranges: SourceRange[]) => intersectRanges(ranges, [window]);
  const eventsVeto = subtractRanges(evidence.paddedEvents, removedWords);
  // A word cut reaches past its words into a short transcript gap beside
  // them, or into measured Pause Ranges, and only where that audio touches
  // the words (final review V1). Padded events still veto all but the words.
  const core = mergeRanges([...removedWords, ...(candidates.wordLeads ?? []), ...absorbableGaps(removedWords, evidence.keptSpeech, window)]);
  const reach = mergeRanges(intersectRanges(clipToWindow(mergeRanges(candidates.wordCuts)), [...core, ...(evidence.pauseRanges ?? [])]))
    .filter((piece) => overlapsAny(core, piece));
  const words = subtractRanges(subtractRanges(reach, eventsVeto), evidence.keptSpeech);
  const pauses = subtractRanges(clipToWindow(mergeRanges(candidates.pauseCuts)), [...evidence.keptSpeech, ...evidence.paddedEvents]);
  const tidy = (ranges: SourceRange[]) => mergeRanges(subtractRanges(mergeRanges(ranges).map(shrinkToMs), existing).filter((r) => r.endSec - r.startSec > EPS));
  let pieces = tidy([...words, ...pauses]);
  const isPauseOnly = (piece: SourceRange) => !overlapsAny(removedWords, piece);
  const all = () => mergeRanges([...existing, ...pieces]);

  // Join two cuts across a short kept piece only when it holds nothing protected.
  // Only beside a new cut: slivers between the person's own deletions are theirs.
  const bordersNew = (piece: SourceRange) => pieces.some((p) => Math.abs(p.endSec - piece.startSec) < EPS || Math.abs(p.startSec - piece.endSec) < EPS);
  const joins = keptPieces(all(), window).filter((piece) =>
    !piece.edge && piece.endSec - piece.startSec < PAUSE_SLIVER_JOIN_SEC && bordersNew(piece) && isUnprotected(piece, evidence));
  pieces = tidy([...pieces, ...joins]);

  // The renderer drops kept pieces under MIN_KEPT_SEGMENT_SEC. A protected one
  // grows by shrinking a neighbouring new cut (the next one first), or both
  // together when it is wedged between deletions; a pause cut that falls under
  // the floor goes.
  // Every step strictly shrinks the cuts, so this ends; the bound is a backstop.
  // Neither side alone has room: take what the missing length needs from the
  // new cut on the right, the rest from the new cut on the left.
  const bothSides = (piece: SourceRange): SourceRange[] => {
    const need = MIN_KEPT_SEGMENT_SEC - (piece.endSec - piece.startSec);
    const rightCut = pieces.find((p) => Math.abs(p.startSec - piece.endSec) < EPS);
    const leftCut = pieces.find((p) => Math.abs(p.endSec - piece.startSec) < EPS);
    const r = rightCut ? Math.min(need, rightCut.endSec - rightCut.startSec) : 0;
    const l = leftCut ? Math.min(need - r, leftCut.endSec - leftCut.startSec) : 0;
    return [
      { startSec: piece.endSec, endSec: r3(piece.endSec + r) },
      { startSec: r3(piece.startSec - l), endSec: piece.startSec },
    ].filter((z) => z.endSec - z.startSec > EPS);
  };
  for (let step = 0; step < 10_000; step += 1) {
    let changed = false;
    for (const piece of keptPieces(all(), window)) {
      if (piece.endSec - piece.startSec >= MIN_KEPT_SEGMENT_SEC - FLOAT_SLACK) continue;
      if (isUnprotected(piece, evidence)) continue; // silence: the renderer may drop it
      const right = { startSec: piece.endSec, endSec: r3(piece.startSec + MIN_KEPT_SEGMENT_SEC) };
      const left = { startSec: r3(piece.endSec - MIN_KEPT_SEGMENT_SEC), endSec: piece.startSec };
      const canTake = (zone: SourceRange) => zone.startSec >= window.startSec - EPS && zone.endSec <= window.endSec + EPS && !overlapsAny(existing, zone) &&
        pieces.some((p) => p.startSec < zone.endSec && zone.startSec < p.endSec);
      const zone = piece.endSec < window.endSec - EPS && canTake(right) ? right : piece.startSec > window.startSec + EPS && canTake(left) ? left : null;
      const zones = zone ? [zone] : bothSides(piece);
      if (zones.length === 0) continue;
      const before = pieces;
      pieces = tidy(subtractRanges(pieces, zones));
      // A pause cut shrunk under the floor goes (the prototype's rule).
      pieces = pieces.filter((p) => {
        const shrunk = !before.some((b) => b.startSec === p.startSec && b.endSec === p.endSec);
        return !(shrunk && isPauseOnly(p) && p.endSec - p.startSec < PAUSE_CUT_FLOOR_SEC - 1e-9);
      });
      changed = true;
      break; // kept pieces moved; recompute
    }
    if (!changed) break;
  }

  // Fit the editor's cut limit, dropping the shortest pause cuts first. A cut
  // that touches an existing deletion adds nothing to the count.
  let truncated = false;
  const countWith = (ranges: SourceRange[]) => normalizeDeletedRanges([...existing, ...ranges], window).length;
  let excess = options.fitEditorLimit === false ? 0 : countWith(pieces) - EDITOR_MAX_CUTS;
  if (excess > 0) {
    const pool = pieces
      .filter((p) => !existing.some((e) => e.startSec <= p.endSec + 0.001 && p.startSec <= e.endSec + 0.001))
      .sort((a, b) => Number(isPauseOnly(b)) - Number(isPauseOnly(a)) || a.endSec - a.startSec - (b.endSec - b.startSec));
    while (excess > 0 && pool.length > 0) {
      const dropping = new Set(pool.splice(0, excess));
      pieces = pieces.filter((p) => !dropping.has(p));
      truncated = true;
      excess = countWith(pieces) - EDITOR_MAX_CUTS;
    }
  }

  const cuts = normalizeDeletedRanges(pieces, window);
  if (cuts.length === 0 || buildClipCutPlan([...existing, ...cuts], window).isEmpty) return { cuts: [], truncated };
  return { cuts, truncated };
}
