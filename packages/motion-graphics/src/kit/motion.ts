import type { Clip, Ease, Frames, Piece, Track } from "@narriflow/caption-scene";

/**
 * Entrance and exit presets. A preset is an off-stage pose (offset, scale, opacity) about the piece's
 * pivot: an entrance goes from it to rest over its beat, an exit from rest to it. Tracks are absolute
 * keyframes in clip ms, so preview, scrubbing and export evaluate the same numbers.
 *
 * A group moves together when its pieces share the pivot (`originFor`): a card and its text scaled
 * about the card's centre pop as one.
 */

/** A stretch of the timeline, ms. */
export interface Beat {
  readonly startMs: number;
  readonly durMs: number;
}

/** Where a piece is off stage, relative to rest. */
export interface OffPose {
  readonly dx?: number;
  readonly dy?: number;
  /** Uniform scale (1 = rest). */
  readonly scale?: number;
  /** Opacity off stage (default 0). */
  readonly opacity?: number;
}

export interface Move {
  readonly pose: OffPose;
  /** Ease of the geometry. */
  readonly ease: Ease;
  /** Share of the beat the opacity takes (from its start on entry, to its end on exit). */
  readonly fadeShare: number;
}

export interface Step {
  readonly move: Move;
  readonly beat: Beat;
}

/** Comes up from `distance` px below. */
export const rise = (distance: number): Move => ({ pose: { dy: distance }, ease: "outQuint", fadeShare: 0.6 });
/** Grows from `from` with one overshoot. */
export const pop = (from = 0.5): Move => ({ pose: { scale: from }, ease: "outBack", fadeShare: 0.4 });
/** Moves in from an offset. */
export const slide = (dx: number, dy: number): Move => ({ pose: { dx, dy }, ease: "outQuint", fadeShare: 0.5 });
/** Settles from a slightly smaller size while fading. */
export const fadeScale = (from = 0.92): Move => ({ pose: { scale: from }, ease: "out", fadeShare: 0.7 });
/** Fades only. */
export const fade = (): Move => ({ pose: {}, ease: "linear", fadeShare: 1 });

/** Grows from `from` (default nothing) with one overshoot, fully opaque throughout: for a piece that must not fade (`stacking.ts`). */
export const popOpaque = (from = 0): Move => ({ pose: { scale: from, opacity: 1 }, ease: "outBack", fadeShare: 1 });
/** Shrinks to nothing, fully opaque throughout. */
export const shrinkOpaque = (): Move => ({ pose: { scale: 0, opacity: 1 }, ease: "in", fadeShare: 1 });

/** Exit versions: accelerating eases, the opacity spread over the whole beat. */
export const sink = (distance: number): Move => ({ pose: { dy: distance }, ease: "in", fadeShare: 1 });
export const shrink = (to = 0.9): Move => ({ pose: { scale: to }, ease: "in", fadeShare: 1 });

/** Combine moves: offsets add, scales multiply; the first move's ease and fade share win. */
export const combine = (first: Move, ...rest: readonly Move[]): Move => ({
  ...first,
  pose: rest.reduce<OffPose>((pose, move) => ({
    dx: (pose.dx ?? 0) + (move.pose.dx ?? 0),
    dy: (pose.dy ?? 0) + (move.pose.dy ?? 0),
    scale: (pose.scale ?? 1) * (move.pose.scale ?? 1),
    ...(pose.opacity !== undefined ? { opacity: pose.opacity } : {}),
  }), first.pose),
});

function channel(rest: number, off: (pose: OffPose) => number | undefined, enter: Step | null, exit: Step | null, startMs: number): Frames {
  const frames: [number, number, Ease?][] = [];
  const enterValue = enter ? off(enter.move.pose) : undefined;
  const exitValue = exit ? off(exit.move.pose) : undefined;
  if (enter && enterValue !== undefined && enterValue !== rest) {
    frames.push([enter.beat.startMs, enterValue], [enter.beat.startMs + enter.beat.durMs, rest, enter.move.ease]);
  }
  if (exit && exitValue !== undefined && exitValue !== rest) {
    frames.push([exit.beat.startMs, rest], [exit.beat.startMs + exit.beat.durMs, exitValue, exit.move.ease]);
  }
  return frames.length > 0 ? frames : [[startMs, rest]];
}

/**
 * The track of a piece whose pivot rests at `rest`, entering with `enter` and leaving with `exit`
 * (either may be null: present from the start, or until the end). The exit beat must start at or
 * after the entrance ends. `opacity` is the rest opacity.
 */
export function moveTrack(rest: { readonly x: number; readonly y: number }, enter: Step | null, exit: Step | null, opacity = 1): Track {
  const startMs = enter?.beat.startMs ?? exit?.beat.startMs ?? 0;
  const track: Track = {
    x: channel(rest.x, (pose) => (pose.dx === undefined ? undefined : rest.x + pose.dx), enter, exit, startMs),
    y: channel(rest.y, (pose) => (pose.dy === undefined ? undefined : rest.y + pose.dy), enter, exit, startMs),
  };
  const scale = channel(1, (pose) => pose.scale, enter, exit, startMs);
  if (scale.length > 1) {
    track.sx = scale;
    track.sy = scale;
  }
  const o: [number, number, Ease?][] = [];
  if (enter) {
    const from = (enter.move.pose.opacity ?? 0) * opacity;
    if (from !== opacity) o.push([enter.beat.startMs, from], [enter.beat.startMs + enter.beat.durMs * enter.move.fadeShare, opacity]);
  }
  if (exit) {
    const to = (exit.move.pose.opacity ?? 0) * opacity;
    if (to !== opacity) {
      const fadeMs = exit.beat.durMs * exit.move.fadeShare;
      const end = exit.beat.startMs + exit.beat.durMs;
      o.push([end - fadeMs, opacity], [end, to]);
    }
  }
  if (o.length > 0) track.o = o;
  else if (opacity !== 1) track.o = [[startMs, opacity]];
  return track;
}

/** A piece's `origin` so that its pivot is `pivot` while its drawing is anchored at `anchor`. */
export const originFor = (pivot: { readonly x: number; readonly y: number }, anchor: { readonly x: number; readonly y: number }): { dx: number; dy: number } => ({
  dx: pivot.x - anchor.x,
  dy: pivot.y - anchor.y,
});

/**
 * A clip that wipes `box` (canvas px) in from `side` over `enter` and, when `exit` is given, wipes it
 * out towards the opposite side. For pieces that do not move while they wipe.
 */
export function wipeClip(
  box: { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number },
  side: "left" | "right" | "top" | "bottom",
  enter: Beat,
  exit: Beat | null = null,
  ease: Ease = "inOut",
): Clip {
  const still = (value: number): Frames => [[enter.startMs, value]];
  const reveal = (from: number, to: number, out: number): Frames => [
    [enter.startMs, from],
    [enter.startMs + enter.durMs, to, ease],
    ...(exit ? ([[exit.startMs, to], [exit.startMs + exit.durMs, out, "in"]] as const) : []),
  ];
  // Collapsed edges sit on the side the wipe starts from; the exit pulls the other edge after it.
  switch (side) {
    case "left":
      return { x1: exit ? reveal(box.x1, box.x1, box.x2) : still(box.x1), y1: still(box.y1), x2: reveal(box.x1, box.x2, box.x2), y2: still(box.y2) };
    case "right":
      return { x1: reveal(box.x2, box.x1, box.x1), y1: still(box.y1), x2: exit ? reveal(box.x2, box.x2, box.x1) : still(box.x2), y2: still(box.y2) };
    case "top":
      return { x1: still(box.x1), y1: exit ? reveal(box.y1, box.y1, box.y2) : still(box.y1), x2: still(box.x2), y2: reveal(box.y1, box.y2, box.y2) };
    case "bottom":
      return { x1: still(box.x1), y1: reveal(box.y2, box.y1, box.y1), x2: still(box.x2), y2: exit ? reveal(box.y2, box.y2, box.y1) : still(box.y2) };
  }
}

/** Opacity 0 → 1 over `fadeIn` and 1 → 0 over `fadeOut`. */
export function fadeFrames(fadeIn: Beat, fadeOut: Beat): Frames {
  return [
    [fadeIn.startMs, 0],
    [fadeIn.startMs + fadeIn.durMs, 1],
    [fadeOut.startMs, 1],
    [fadeOut.startMs + fadeOut.durMs, 0],
  ];
}

/**
 * A backing (a plate, a disc) and the foreground drawn on it, sharing one geometry track. The engine
 * has no group opacity, so the two never fade together: the backing fades in over the first half of
 * `fadeIn` and the foreground over the second; on the way out the foreground leaves over the first
 * half of `fadeOut` and the backing over the second. `geometry`'s own opacity is replaced.
 */
export function layeredTracks(geometry: Track, fadeIn: Beat, fadeOut: Beat): { backing: Track; foreground: Track } {
  const half = (beat: Beat, second: boolean): Beat => ({ startMs: beat.startMs + (second ? beat.durMs / 2 : 0), durMs: beat.durMs / 2 });
  return {
    backing: { ...geometry, o: fadeFrames(half(fadeIn, false), half(fadeOut, true)) },
    foreground: { ...geometry, o: fadeFrames(half(fadeIn, true), half(fadeOut, false)) },
  };
}

/**
 * Opacity windows for the lines of one text block, whose ink boxes can overlap their neighbours'
 * (`stacking.ts`): line i fades in over the i-th share of `fadeIn` and out over the matching share of
 * `fadeOut` in reverse order (the last line leaves first), so no two lines are partly transparent at
 * once.
 */
export function sequentialFades(fadeIn: Beat, fadeOut: Beat, count: number): { fadeIn: Beat; fadeOut: Beat }[] {
  const share = (beat: Beat, at: number): Beat => ({ startMs: beat.startMs + (beat.durMs * at) / count, durMs: beat.durMs / count });
  return Array.from({ length: count }, (_, index) => ({ fadeIn: share(fadeIn, index), fadeOut: share(fadeOut, count - 1 - index) }));
}

/**
 * `pieces`, in reading order, fading in one after another over `fadeIn` and out in reverse over
 * `fadeOut` (`sequentialFades`), their geometry unchanged: for neighbours whose extents can meet (the
 * lines of stacked blocks, a name beside its comment), which may never be partly transparent at once.
 */
export function inTurn<T extends Piece>(pieces: readonly T[], fadeIn: Beat, fadeOut: Beat): T[] {
  const turns = sequentialFades(fadeIn, fadeOut, pieces.length);
  return pieces.map((piece, index) => ({ ...piece, track: { ...piece.track, o: fadeFrames(turns[index]!.fadeIn, turns[index]!.fadeOut) } }));
}
