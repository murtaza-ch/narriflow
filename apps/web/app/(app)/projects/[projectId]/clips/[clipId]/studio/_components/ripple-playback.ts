import {
  editedToSource,
  sourceToEdited,
  type EditedTimeMap,
} from "@narriflow/validators";

// Ripple preview playback. The `<video>` decks always decode SOURCE time continuously; they have no concept of
// `deletedRanges`. `stepRipple` maps a presented source second to the edited clock, and `nextRippleCut` names the cut
// the standby deck parks on (decisions.md D18): the browser media adapter hands playback to that deck at the cut, so
// no cut is ever crossed by seeking the playing element. Both are pure so they are unit-testable without media.

/** Matches the pre-ripple end-of-clip slack (`mediaTime >= clipEndSec - 0.02`), so the identity (no-deletions) case
 *  behaves exactly like playback without cuts. */
export const RIPPLE_END_EPSILON_SEC = 0.02;

export interface RippleStep {
  /** Edited-timeline seconds the clock should report right now. Continuous across a cut by construction:
   *  `sourceToEdited` collapses any source instant inside a deleted range forward onto the edited second where the
   *  next kept frame plays, so the scrubber never jumps. */
  editedTime: number;
  /** The kept source second the clock stands on: the input inside a kept segment, otherwise the next kept segment's
   *  first second (the frame the hand-off shows). */
  sourceTimeSec: number;
  /** True when there's nothing left to play: genuine end-of-clip, or a tail cut with no kept segment after it.
   *  Callers must pause/stop playback on this. */
  atEnd: boolean;
}

/** Where the standby deck takes over: the active segment's end and the next kept segment's first source second. */
export interface RippleCut {
  cutAtSourceSec: number;
  resumeAtSourceSec: number;
}

/**
 * Whether `sourceSec` is inside a kept segment for CONTINUOUS PLAYBACK — distinct from the shared
 * `isSourceTimeDeleted`, which treats a kept segment's `sourceEndSec` as still kept (a closed interval). A video
 * element decoding forward through time matches ffmpeg's half-open trim/concat: the source frame at exactly
 * `sourceEndSec` is the first DELETED frame. The raw clip end is handled by `stepRipple`'s epsilon check first.
 */
function isKeptForContinuousPlayback(map: EditedTimeMap, sourceSec: number): boolean {
  return map.segments.some((segment) => sourceSec >= segment.sourceStartSec && sourceSec < segment.sourceEndSec);
}

/** The edited clock for the source second the active deck presents. */
export function stepRipple(map: EditedTimeMap, sourceTimeSec: number): RippleStep {
  if (map.segments.length === 0) {
    return { editedTime: 0, sourceTimeSec: map.clipStartSec, atEnd: true };
  }

  if (sourceTimeSec >= map.clipEndSec - RIPPLE_END_EPSILON_SEC) {
    return { editedTime: map.editedDurationSec, sourceTimeSec, atEnd: true };
  }

  if (isKeptForContinuousPlayback(map, sourceTimeSec)) {
    return { editedTime: sourceToEdited(map, sourceTimeSec), sourceTimeSec, atEnd: false };
  }

  // Inside a cut (or before the clip's first kept frame, or exactly on a segment's half-open trailing edge): the
  // clock already stands on the next kept segment's start, where the hand-off resumes.
  const next = map.segments.find((segment) => segment.sourceStartSec >= sourceTimeSec);
  if (!next) {
    return { editedTime: map.editedDurationSec, sourceTimeSec, atEnd: true };
  }
  return { editedTime: next.editedStartSec, sourceTimeSec: next.sourceStartSec, atEnd: false };
}

/**
 * The next cut ahead of `sourceTimeSec` that playback must jump: the end of the kept segment that owns (or follows)
 * that second and the start of the first later segment beyond a gap. Null when no kept segment follows (the tail
 * runs to the clip end or a tail cut, which `stepRipple` parks on).
 */
export function nextRippleCut(map: EditedTimeMap, sourceTimeSec: number): RippleCut | null {
  const index = map.segments.findIndex((segment) => sourceTimeSec < segment.sourceEndSec);
  if (index < 0) return null;
  for (let at = index; at < map.segments.length - 1; at += 1) {
    const current = map.segments[at]!;
    const next = map.segments[at + 1]!;
    if (next.sourceStartSec > current.sourceEndSec) {
      return { cutAtSourceSec: current.sourceEndSec, resumeAtSourceSec: next.sourceStartSec };
    }
  }
  return null;
}

/**
 * Where an explicit seek (not continuous playback drift) should land in source time. `editedToSource` is already
 * collision-free (it only ever returns seconds inside a kept segment), so this is a purpose-named wrapper.
 */
export function rippleSeekSourceSec(map: EditedTimeMap, editedTimeSec: number): number {
  return editedToSource(map, editedTimeSec);
}
