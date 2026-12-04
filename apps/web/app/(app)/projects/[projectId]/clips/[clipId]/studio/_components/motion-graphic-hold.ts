/**
 * Where a selected Motion Graphic is shown while the Studio is paused (motion-graphics spec 2.9). A graphic starts
 * hidden: its intro begins at its first frame, so a playhead at the block's start shows an empty selection. Selecting
 * it from the Graphics panel or the timeline therefore moves a paused playhead into the graphic's settled hold, the
 * still pose between its intro and its outro, unless the playhead is already there.
 *
 * The hold is read from the graphic's built pieces with the rule the Graphics panel's tile previews use for their
 * poster (`motionGraphicPreviewTimes`): the graphic settles at the first drawn frame that stays unchanged for
 * `stillForMs`, and the poster is `posterTailMs` into the hold. Frames inside an inserted scene draw nothing (the
 * graphic is cut there), so neither the hold nor the poster ever lands in one.
 */

import { evaluatePiece, type Piece } from "@narriflow/caption-scene";
import { MOTION_GRAPHIC_PREVIEW_FRAME, motionGraphicPreviewTimes } from "@/app/(app)/_shared/motion-graphic-preview-frame";

export interface TimeRange {
  readonly startSec: number;
  readonly endSec: number;
}

export interface MotionGraphicHold {
  /** Where a paused playhead is moved to show the graphic settled (composition seconds). */
  readonly posterSec: number;
  /** The settled moments on screen (composition seconds, end exclusive): a playhead inside one stays where it is. */
  readonly held: readonly TimeRange[];
}

const round = (_key: string, value: unknown) => (typeof value === "number" ? Math.round(value * 100) / 100 : value);

/** What is drawn at `ms`, as a string: every visible piece's pose (empty when nothing is). The tile preview's signature. */
export function frameSignature(pieces: readonly Piece[], ms: number): string {
  const drawn: string[] = [];
  for (const piece of pieces) {
    if (ms < piece.fromMs || ms >= piece.toMs) continue;
    const pose = evaluatePiece(piece, ms);
    if (pose.visible && pose.o > 0.002) drawn.push(JSON.stringify([piece.id, pose], round));
  }
  return drawn.join("|");
}

const inside = (ranges: readonly TimeRange[], sec: number) => ranges.some((range) => sec >= range.startSec && sec < range.endSec);

/**
 * The hold of a graphic built over `span` (its plan window on the composition clock) from `pieces`, shown only during
 * `visible` (the span minus its inserted scenes). The hold runs from the settle frame to the last frame that still shows
 * the settled pose (the outro's start). A graphic that never settles (it moves throughout) counts every drawn frame as
 * held and is shown at the drawn frame nearest its midpoint, as its tile is. Null when nothing is ever drawn.
 */
export function motionGraphicHold(pieces: readonly Piece[], span: TimeRange, visible: readonly TimeRange[], fps: number = MOTION_GRAPHIC_PREVIEW_FRAME.fps): MotionGraphicHold | null {
  const step = 1 / fps;
  const count = Math.floor((span.endSec - span.startSec) * fps + 1e-6);
  const timeOf = (frame: number) => span.startSec + frame * step;
  const frames = Array.from({ length: count }, (_, frame) => (inside(visible, timeOf(frame)) ? frameSignature(pieces, timeOf(frame) * 1000) : ""));
  const drawn = frames.flatMap((signature, frame) => (signature === "" ? [] : [frame]));
  if (drawn.length === 0) return null;
  const { settleMs, posterMs } = motionGraphicPreviewTimes(frames, fps);
  const posterFrame = Math.round((posterMs / 1000) * fps);

  let first: number;
  let last: number;
  let shows: (frame: number) => boolean;
  if (settleMs === null) {
    first = drawn[0]!;
    last = drawn.at(-1)!;
    shows = (frame) => frames[frame] !== "";
  } else {
    first = Math.round((settleMs / 1000) * fps);
    const settled = frames[first]!;
    last = frames.lastIndexOf(settled);
    shows = (frame) => frames[frame] === settled;
  }
  // The poster, kept inside the hold; in an inserted scene, the next settled frame (else the hold's first).
  let poster = Math.min(last, Math.max(first, posterFrame));
  while (poster <= last && !shows(poster)) poster += 1;
  if (poster > last) poster = first;
  const held = visible.flatMap((range) => {
    const startSec = Math.max(range.startSec, timeOf(first));
    const endSec = Math.min(range.endSec, timeOf(last) + step);
    return startSec < endSec ? [{ startSec, endSec }] : [];
  });
  return { posterSec: timeOf(poster), held };
}

/** Where to move a paused playhead to show `hold`: null when it already shows it. */
export function motionGraphicHoldSeek(hold: MotionGraphicHold, playheadSec: number): number | null {
  return inside(hold.held, playheadSec) ? null : hold.posterSec;
}

/** What a deferred settle loads first: the family programs (`MotionGraphicProgramsLoader`). */
export interface MotionGraphicHoldPrograms<P> {
  peek(): P | null;
  load(): Promise<P>;
}

export interface MotionGraphicSettleRequest<P> {
  /** The selected graphic. */
  readonly id: string;
  readonly programs: MotionGraphicHoldPrograms<P>;
  /** The Studio's playback clock (composition seconds) and its seek. */
  readonly clock: { getSnapshot(): number };
  readonly seekTo: (sec: number) => void;
  /** Where to move the playhead with the programs in hand (null when they failed to load); null leaves it. */
  readonly target: (programs: P | null) => number | null;
}

/** How far the playhead may drift (a media round trip) and still count as unmoved. */
const UNMOVED_SEC = 0.001;

/**
 * The paused seek of a selection, made once the hold can be computed. With the programs loaded it seeks at once. Before
 * that (the first graphic of a session) it waits for the one load in flight and seeks then, rather than first jumping
 * to the block's first frame (the canvas paints nothing until the programs load either way). A newer request, `cancel`,
 * or `keep` finding the graphic no longer selected, playback started or the graphic gone drops the pending seek, and so
 * does a playhead moved since the request.
 */
export function createMotionGraphicSettle() {
  let pending: object | null = null;
  let pendingId: string | null = null;
  const cancel = () => {
    pending = null;
    pendingId = null;
  };
  return {
    request<P>(request: MotionGraphicSettleRequest<P>): void {
      cancel();
      const ready = request.programs.peek();
      if (ready) {
        const target = request.target(ready);
        if (target !== null) request.seekTo(target);
        return;
      }
      const token = {};
      const playheadSec = request.clock.getSnapshot();
      pending = token;
      pendingId = request.id;
      const finish = (programs: P | null) => {
        if (pending !== token) return;
        cancel();
        if (Math.abs(request.clock.getSnapshot() - playheadSec) > UNMOVED_SEC) return;
        const target = request.target(programs);
        if (target !== null) request.seekTo(target);
      };
      request.programs.load().then(finish, () => finish(null));
    },
    /** Drops the pending seek unless its graphic is still `selectedId`, playback is paused and `graphics` holds it. */
    keep(selectedId: string | null, playing: boolean, graphics: readonly { readonly id: string }[]): void {
      if (pendingId !== null && (playing || selectedId !== pendingId || !graphics.some((graphic) => graphic.id === pendingId))) cancel();
    },
    cancel,
  };
}

export type MotionGraphicSettle = ReturnType<typeof createMotionGraphicSettle>;
