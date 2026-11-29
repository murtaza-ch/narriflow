import { z } from "zod";

// Foundation for text-based ripple editing (docs/plans/vizard-parity.md §5):
// deleted ranges live in ABSOLUTE SOURCE seconds, and every consumer of clip
// time (captions, text layers, transitions, music, preview clock, burn-in)
// converts through one shared source↔edited mapping so cuts can never drift
// between the preview and the render.

export const sourceRangeSchema = z.object({
  startSec: z.number().min(0),
  endSec: z.number().min(0),
});

export const deletedRangesSchema = z.array(sourceRangeSchema).max(500).default([]);

export type SourceRange = z.infer<typeof sourceRangeSchema>;

export interface ClipWindow {
  startSec: number;
  endSec: number;
}

export interface EditedSegment {
  sourceStartSec: number;
  sourceEndSec: number;
  editedStartSec: number;
}

export interface EditedTimeMap {
  clipStartSec: number;
  clipEndSec: number;
  /** Kept source segments in source order; contiguous on the edited timeline. */
  segments: EditedSegment[];
  editedDurationSec: number;
}

// Two cuts closer than this merge into one; degenerate ranges are dropped.
// 1ms matches the timing precision used across clip-timing.
export const EDIT_RANGE_EPSILON_SEC = 0.001;

// Slack for float comparisons at exactly the epsilon boundary (0.001 is not
// representable in binary, so 20.001 - 20 > 0.001 without it). Exported so
// every other exact-threshold comparison against a rounded-to-ms seconds
// value (MIN_KEPT_SEGMENT_SEC below, the worker's cut-plan sliver check)
// can use the same slack instead of re-deriving it — 0.1 has the identical
// representability problem (10.1 - 10 < 0.1 in IEEE 754 double).
export const FLOAT_SLACK = 1e-9;

function roundMs(value: number) {
  return Math.round(value * 1000) / 1000;
}

/**
 * Clamp to the clip window, drop degenerate/inverted ranges, sort, and merge
 * overlapping or near-adjacent ranges. Output is the canonical persisted form.
 */
export function normalizeDeletedRanges(
  ranges: SourceRange[],
  window: ClipWindow,
): SourceRange[] {
  const clamped = ranges
    .map((range) => ({
      startSec: roundMs(Math.max(range.startSec, window.startSec)),
      endSec: roundMs(Math.min(range.endSec, window.endSec)),
    }))
    .filter(
      (range) =>
        range.endSec - range.startSec >= EDIT_RANGE_EPSILON_SEC - FLOAT_SLACK,
    )
    .sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);

  const merged: SourceRange[] = [];
  for (const range of clamped) {
    const last = merged[merged.length - 1];
    if (last && range.startSec - last.endSec <= EDIT_RANGE_EPSILON_SEC + FLOAT_SLACK) {
      last.endSec = Math.max(last.endSec, range.endSec);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

/**
 * Build the kept-segment map for a clip window minus its deleted ranges.
 * Deleting everything yields zero segments and zero duration — callers must
 * guard against persisting that state.
 */
export function buildEditedTimeMap(
  deletedRanges: SourceRange[],
  window: ClipWindow,
): EditedTimeMap {
  const deleted = normalizeDeletedRanges(deletedRanges, window);
  const segments: EditedSegment[] = [];
  let cursor = window.startSec;
  let editedCursor = 0;

  const pushKept = (sourceStartSec: number, sourceEndSec: number) => {
    if (sourceEndSec - sourceStartSec < EDIT_RANGE_EPSILON_SEC) return;
    segments.push({
      sourceStartSec: roundMs(sourceStartSec),
      sourceEndSec: roundMs(sourceEndSec),
      editedStartSec: roundMs(editedCursor),
    });
    editedCursor += sourceEndSec - sourceStartSec;
  };

  for (const range of deleted) {
    pushKept(cursor, range.startSec);
    cursor = Math.max(cursor, range.endSec);
  }
  pushKept(cursor, window.endSec);

  return {
    clipStartSec: window.startSec,
    clipEndSec: window.endSec,
    segments,
    editedDurationSec: roundMs(editedCursor),
  };
}

// Below this, a "kept" segment between two cuts (or at a clip edge) isn't
// worth its own trim+concat stage: ffmpeg's `concat` filter needs every
// segment to actually decode at least one full frame, and a segment this
// short can contain ZERO video frames at low frame rates (a 50ms segment can
// fall entirely between frame boundaries below 20fps). 0.1s guarantees at
// least 2 frames at 20fps (1 frame at 10fps) — a safe floor across realistic
// source frame rates. Shared by the worker's render-time cut plan
// (packages/composition-plan/src/clip-composition-plan.ts) and the studio's live-preview timeline
// so preview and export can never disagree about what counts as "nothing
// kept."
export const MIN_KEPT_SEGMENT_SEC = 0.1;

/**
 * True when at least one kept segment left after normalizing `ranges`
 * against `window` clears `MIN_KEPT_SEGMENT_SEC` — the same render-time
 * policy `buildClipCutPlan` enforces, exposed here as a pure check so a
 * document can be rejected at save time instead of only failing at render
 * time. A window with no ranges (nothing deleted) always has renderable
 * content as long as it has non-zero duration.
 */
export function hasRenderableContent(
  window: ClipWindow,
  ranges: SourceRange[],
): boolean {
  const map = buildEditedTimeMap(ranges, window);
  return map.segments.some(
    (segment) =>
      segment.sourceEndSec - segment.sourceStartSec >=
      MIN_KEPT_SEGMENT_SEC - FLOAT_SLACK,
  );
}

export function isSourceTimeDeleted(map: EditedTimeMap, sourceSec: number): boolean {
  if (sourceSec < map.clipStartSec || sourceSec > map.clipEndSec) return true;
  return !map.segments.some(
    (segment) =>
      sourceSec >= segment.sourceStartSec && sourceSec <= segment.sourceEndSec,
  );
}

/**
 * Source → edited seconds. Instants inside a cut collapse forward onto the
 * edited time of the cut point (the same instant the next kept frame plays),
 * which is what timed overlays and cues need.
 */
export function sourceToEdited(map: EditedTimeMap, sourceSec: number): number {
  if (map.segments.length === 0) return 0;
  for (const segment of map.segments) {
    if (sourceSec < segment.sourceStartSec) return segment.editedStartSec;
    if (sourceSec <= segment.sourceEndSec) {
      return roundMs(segment.editedStartSec + (sourceSec - segment.sourceStartSec));
    }
  }
  return map.editedDurationSec;
}

/**
 * Edited → source seconds. Input clamps into [0, editedDurationSec].
 * Segment intervals are half-open on the edited timeline: an edited instant
 * that lands exactly on a cut maps to the source frame that actually plays
 * next (the start of the following kept segment), matching playback/seeking.
 */
/** Tolerance for comparing an edited instant with a segment boundary (well below a millisecond). */
const BOUNDARY_EPSILON_SEC = 1e-9;

export function editedToSource(map: EditedTimeMap, editedSec: number): number {
  const first = map.segments[0];
  if (!first) return map.clipStartSec;
  if (editedSec <= 0) return first.sourceStartSec;

  for (let i = 0; i < map.segments.length; i += 1) {
    const segment = map.segments[i]!;
    const isLast = i === map.segments.length - 1;
    const length = segment.sourceEndSec - segment.sourceStartSec;
    const offset = editedSec - segment.editedStartSec;
    // Boundaries compare with a tolerance: a segment length like 11.003 - 10 carries float error, and
    // an instant exactly on a cut must still belong to the following kept segment.
    if (offset < length - BOUNDARY_EPSILON_SEC || (isLast && offset <= length + BOUNDARY_EPSILON_SEC)) {
      return roundMs(segment.sourceStartSec + Math.max(0, Math.min(offset, length)));
    }
  }
  const last = map.segments[map.segments.length - 1]!;
  return last.sourceEndSec;
}

/**
 * Edited → source seconds for the EXCLUSIVE end of a half-open edited range. Same as
 * `editedToSource`, except an instant exactly on a cut maps to the end of the kept segment before
 * it (left affinity), so a range ending at a cut never claims footage after the cut.
 */
export function editedEndToSource(map: EditedTimeMap, editedSec: number): number {
  for (let i = 0; i < map.segments.length - 1; i += 1) {
    const segment = map.segments[i]!;
    const length = segment.sourceEndSec - segment.sourceStartSec;
    if (Math.abs(editedSec - (segment.editedStartSec + length)) < BOUNDARY_EPSILON_SEC) return segment.sourceEndSec;
  }
  return editedToSource(map, editedSec);
}

/**
 * Remove `restored` from a deleted-range set (the Revert action): overlapping
 * deletions shrink or split; everything else passes through. Output is
 * normalized against the same window.
 */
export function subtractDeletedRange(
  ranges: SourceRange[],
  restored: SourceRange,
  window: ClipWindow,
): SourceRange[] {
  const pieces: SourceRange[] = [];
  for (const range of normalizeDeletedRanges(ranges, window)) {
    if (restored.endSec <= range.startSec || restored.startSec >= range.endSec) {
      pieces.push(range);
      continue;
    }
    if (restored.startSec > range.startSec) {
      pieces.push({ startSec: range.startSec, endSec: restored.startSec });
    }
    if (restored.endSec < range.endSec) {
      pieces.push({ startSec: restored.endSec, endSec: range.endSec });
    }
  }
  return normalizeDeletedRanges(pieces, window);
}

/**
 * Map a source range onto the edited timeline. Returns null when the range is
 * entirely inside cuts (the overlay/cue should not render at all).
 */
export function sourceRangeToEdited(
  map: EditedTimeMap,
  range: SourceRange,
): SourceRange | null {
  const startSec = sourceToEdited(map, range.startSec);
  const endSec = sourceToEdited(map, range.endSec);
  // A range of exactly 1 ms is kept: 3.995 - 3.994 is just under 0.001 in doubles.
  if (endSec - startSec < EDIT_RANGE_EPSILON_SEC - FLOAT_SLACK) return null;
  return { startSec, endSec };
}

/**
 * Map an instant (a zero-duration provider token such as `。`) onto the edited
 * timeline. Kept segments are half-open, `startSec <= t < endSec`, the same
 * rule `normalizeTranscriptSliceForClip` applies to the clip window: a point
 * exactly where a cut begins is cut, one exactly where a cut ends is kept.
 * Returns null when the point is inside a cut.
 */
export function sourcePointToEdited(map: EditedTimeMap, sourceSec: number): number | null {
  for (const segment of map.segments) {
    if (sourceSec >= segment.sourceStartSec && sourceSec < segment.sourceEndSec) {
      return roundMs(segment.editedStartSec + (sourceSec - segment.sourceStartSec));
    }
  }
  return null;
}

/**
 * Map a timed word onto the edited timeline. A word with duration follows
 * `sourceRangeToEdited`; a zero-duration word keeps its point (start === end)
 * through `sourcePointToEdited`, so punctuation and zero-length tokens are
 * retained exactly when their instant is kept.
 */
export function sourceWordToEdited(
  map: EditedTimeMap,
  word: SourceRange,
): SourceRange | null {
  if (word.endSec > word.startSec) return sourceRangeToEdited(map, word);
  const point = sourcePointToEdited(map, word.startSec);
  return point === null ? null : { startSec: point, endSec: point };
}

export interface ClipCutPlan {
  /** Kept source segments, source-order, each >= MIN_KEPT_SEGMENT_SEC, with
   *  edited-timeline offsets recomputed after any sliver was dropped. Empty
   *  when nothing is left to render — see `isEmpty`. */
  segments: EditedSegment[];
  /** Total duration of the concatenated edited timeline. 0 when `isEmpty`. */
  editedDurationSec: number;
  /** The same shape `sourceToEdited` / `sourceRangeToEdited` /
   *  `isSourceTimeDeleted` expect, built from the FINAL (post sliver-drop)
   *  segment list — pass this, not a hand-rolled map, to retime anything
   *  through the shared source↔edited helpers so a dropped sliver can't
   *  disagree between the cut-concat filter graph and caption/overlay
   *  retiming. */
  map: EditedTimeMap;
  /** True when there is nothing renderable left: either every source second
   *  in the clip window was deleted, or every kept segment was a sub-50ms
   *  sliver. Callers must never attempt an encode in this state — there is
   *  no valid non-zero-duration output. */
  isEmpty: boolean;
  /** True when `deletedRanges` produced no actual cut (normalizes to zero
   *  ranges within the clip window): exactly one segment spanning the whole
   *  window. Callers MUST take the existing single-segment ffmpeg path
   *  unchanged in this case — no filter-graph changes, byte-identical to
   *  pre-cut-concat renders. */
  isUncut: boolean;
  /** Count of kept segments dropped for being under MIN_KEPT_SEGMENT_SEC,
   *  for structured logging. */
  droppedSliverCount: number;
}

/**
 * Builds the render-time cut plan for a clip: the ordered kept source
 * segments and edited-timeline duration implied by `deletedRanges` within
 * the clip's own `[startSec, endSec)` window, after dropping any segment
 * under `MIN_KEPT_SEGMENT_SEC`. The worker renders from it and timeline
 * exports for editors cut from it, so both keep exactly the same footage.
 */
export function buildClipCutPlan(
  deletedRanges: SourceRange[],
  window: ClipWindow,
): ClipCutPlan {
  const isUncut = normalizeDeletedRanges(deletedRanges, window).length === 0;

  if (isUncut) {
    const map = buildEditedTimeMap([], window);
    return {
      segments: map.segments,
      editedDurationSec: map.editedDurationSec,
      map,
      isEmpty: map.segments.length === 0,
      isUncut: true,
      droppedSliverCount: 0,
    };
  }

  const rawMap = buildEditedTimeMap(deletedRanges, window);
  const kept = rawMap.segments.filter(
    (segment) =>
      segment.sourceEndSec - segment.sourceStartSec >=
      MIN_KEPT_SEGMENT_SEC - FLOAT_SLACK,
  );
  const droppedSliverCount = rawMap.segments.length - kept.length;

  let cursor = 0;
  const segments: EditedSegment[] = kept.map((segment) => {
    const rebuilt: EditedSegment = {
      sourceStartSec: segment.sourceStartSec,
      sourceEndSec: segment.sourceEndSec,
      editedStartSec: roundMs(cursor),
    };
    cursor += segment.sourceEndSec - segment.sourceStartSec;
    return rebuilt;
  });
  const editedDurationSec = roundMs(cursor);

  const map: EditedTimeMap = {
    clipStartSec: window.startSec,
    clipEndSec: window.endSec,
    segments,
    editedDurationSec,
  };

  return {
    segments,
    editedDurationSec,
    map,
    isEmpty: segments.length === 0,
    isUncut: false,
    droppedSliverCount,
  };
}
