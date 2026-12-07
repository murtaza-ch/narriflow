import type { StudioEdits, StudioMediaOverlay } from "@narriflow/validators";
import { type AssetFacts, type MediaOverlayEdge, retimeMediaOverlay } from "./media-overlay-commands";
import { type SnapConfig, nearestSnap } from "./music-blocks";
import { textChipRows } from "./text-layer-commands";

/**
 * The timeline's Media lane as pure functions (plan §5.4 "On the timeline"): which row each overlay
 * sits on, what a drag snaps to, and where a drag leaves the block. Times are base edited seconds.
 * Every clamp is `retimeMediaOverlay`'s (ticket 18): the lane proposes a range and an edge, and paints
 * what that command would write, so the block never jumps on release.
 */

type Timed = Pick<StudioMediaOverlay, "id" | "startSec" | "endSec">;
type Range = { startSec: number; endSec: number };

const EPSILON = 1e-6;
/** Bisection steps inside one allowed/refused interval at the four-at-once limit: 2^-24 of it, far under a pixel. */
const STOP_STEPS = 24;

/** Rows of the lane: each overlay takes the first row where it overlaps no other, in start order. `count` is at least 1. */
export function mediaOverlayRows(overlays: readonly Timed[], clipDurationSec: number): { rows: Map<string, number>; count: number } {
  return textChipRows(overlays, clipDurationSec);
}

/**
 * Times a dragged edge snaps to: 0, the clip end, the playhead and every other overlay's edges.
 * `playheadSec` is null while the playhead sits inside an inserted scene, where no base time shows.
 */
export function mediaSnapTargets(overlays: readonly Timed[], excludeId: string, playheadSec: number | null, clipDurationSec: number): number[] {
  const targets = [0, clipDurationSec];
  if (playheadSec !== null) targets.push(playheadSec);
  for (const overlay of overlays) {
    if (overlay.id !== excludeId) targets.push(overlay.startSec, overlay.endSec);
  }
  return targets.filter((target) => Number.isFinite(target));
}

/** What a drag needs to know besides the pointer: the edits as they were at grab time, the file's timing facts and the clip. */
export interface MediaDragContext {
  edits: StudioEdits;
  asset: Pick<AssetFacts, "mediaKind" | "durationSec">;
  clipBaseDurationSec: number;
}

export interface MediaDragResult {
  /** The range to hand `commands.retime` with `edge` on release; already clamped, so the command writes exactly it. */
  range: Range;
  edge: MediaOverlayEdge;
  /** The media time at `range.startSec` the command will write (for the fixture's look and the tests). */
  sourceStartSec: number;
  /** The target an edge snapped to and still sits on after clamping, for the guide line. */
  guideSec: number | null;
  /** The proposal would have made five overlays show at once: the block stopped at the last allowed place. */
  stopped: boolean;
}

/** The proposed range for a pointer at `desiredSec`: the new start for a move, else the dragged edge. */
function proposal(grab: Range, edge: MediaOverlayEdge, desiredSec: number): Range {
  if (edge === "move") return { startSec: desiredSec, endSec: desiredSec + (grab.endSec - grab.startSec) };
  if (edge === "start") return { startSec: desiredSec, endSec: grab.endSec };
  return { startSec: grab.startSec, endSec: desiredSec };
}

/** What `retimeMediaOverlay` writes for this proposal, or null when it refuses (a fifth overlay at one instant). */
function settle(overlay: StudioMediaOverlay, edge: MediaOverlayEdge, desiredSec: number, context: MediaDragContext): StudioMediaOverlay | null {
  const result = retimeMediaOverlay(context.edits, overlay.id, proposal(overlay, edge, desiredSec), {
    edge,
    asset: context.asset,
    clipBaseDurationSec: context.clipBaseDurationSec,
  });
  if ("refused" in result) return null;
  return result.edits.mediaOverlays.find((candidate) => candidate.id === overlay.id) ?? overlay;
}

/**
 * The allowed position nearest `desired` between the grab and `desired` (refused), for a drag that would
 * put five overlays at one instant. Refusal is not monotonic: a moved block can pass one crowd into a
 * free gap and then meet another. But it only changes where an edge of the dragged range crosses another
 * overlay's edge, so between those boundary positions it is constant. The search walks those intervals
 * from the pointer back toward the grab and returns the first allowed boundary, or, when only an
 * interval's inside is allowed, bisects to just short of its refused end. Every check is the command's.
 */
function lastAllowed(overlay: StudioMediaOverlay, edge: MediaOverlayEdge, desired: number, context: MediaDragContext): number {
  const grabbed = edge === "end" ? overlay.endSec : overlay.startSec;
  const direction = Math.sign(desired - grabbed);
  const length = overlay.endSec - overlay.startSec;
  // Strictly between, with no tolerance: the command rounds to microseconds, so a boundary a hair short of the
  // pointer may be the only allowed stop. The command decides acceptance.
  const between = (position: number) => (position - grabbed) * direction > 0 && (desired - position) * direction > 0;
  const boundaries = new Set<number>();
  for (const other of context.edits.mediaOverlays) {
    if (other.id === overlay.id) continue;
    for (const otherEdge of [other.startSec, other.endSec]) {
      // A move crosses an edge with its start or its end; a trim only with the dragged edge.
      for (const position of edge === "move" ? [otherEdge, otherEdge - length] : [otherEdge]) {
        if (between(position)) boundaries.add(position);
      }
    }
  }
  // From the pointer back to the grab, which is always allowed (the document holds at most four at once).
  const stops = [...boundaries].sort((a, b) => (b - a) * direction);
  stops.push(grabbed);
  const allowed = (position: number) => settle(overlay, edge, position, context) !== null;
  let refusedEnd = desired;
  for (const stop of stops) {
    let inside = (refusedEnd + stop) / 2;
    if (allowed(inside)) {
      let refused = refusedEnd;
      for (let step = 0; step < STOP_STEPS; step += 1) {
        const middle = (inside + refused) / 2;
        if (allowed(middle)) inside = middle;
        else refused = middle;
      }
      return inside;
    }
    if (allowed(stop)) return stop;
    refusedEnd = stop;
  }
  return grabbed;
}

/**
 * Where a drag leaves `overlay` (as it was at grab time) with the pointer at `desiredSec`. A move snaps
 * whichever edge is nearer a target; a trim snaps its edge. Then the command's clamps apply: inside the
 * clip, at least 0.5 s, a video no longer than its source from its in-point, a video's start edge no
 * earlier than its first frame. A proposal that would put five overlays at one instant stops at the
 * allowed position nearest the pointer on the way back to the grab (`lastAllowed`).
 */
export function dragMediaOverlay(
  overlay: StudioMediaOverlay,
  edge: MediaOverlayEdge,
  desiredSec: number,
  context: MediaDragContext,
  snap: SnapConfig | null,
): MediaDragResult {
  let target: number | null = null;
  let desired = desiredSec;
  let snappedEdge: "start" | "end" = edge === "end" ? "end" : "start";
  if (edge === "move") {
    const length = overlay.endSec - overlay.startSec;
    const startSnap = nearestSnap(desiredSec, snap);
    const endSnap = nearestSnap(desiredSec + length, snap);
    const startDistance = startSnap === null ? Infinity : Math.abs(startSnap - desiredSec);
    const endDistance = endSnap === null ? Infinity : Math.abs(endSnap - (desiredSec + length));
    if (startSnap !== null && startDistance <= endDistance) {
      target = startSnap;
      desired = startSnap;
    } else if (endSnap !== null) {
      target = endSnap;
      desired = endSnap - length;
      snappedEdge = "end";
    }
  } else {
    target = nearestSnap(desiredSec, snap);
    if (target !== null) desired = target;
  }

  let settled = settle(overlay, edge, desired, context);
  let stopped = false;
  if (!settled) {
    stopped = true;
    target = null;
    settled = settle(overlay, edge, lastAllowed(overlay, edge, desired, context), context) ?? overlay;
  }

  const range = { startSec: settled.startSec, endSec: settled.endSec };
  const landed = snappedEdge === "end" ? range.endSec : range.startSec;
  return {
    range,
    edge,
    sourceStartSec: settled.sourceStartSec,
    guideSec: target !== null && Math.abs(landed - target) <= EPSILON ? target : null,
    stopped,
  };
}

/** Below this width a block has no trim grips: the whole block moves (zoom in to trim). */
export const MEDIA_GRIP_MIN_BLOCK_PX = 16;
const GRIP_MAX_PX = 7;

/** The width of each trim grip on a block `widthPx` wide; never more than a quarter of the block, so its middle always moves it. */
export function mediaGripWidthPx(widthPx: number): number {
  if (!(widthPx >= MEDIA_GRIP_MIN_BLOCK_PX)) return 0;
  return Math.min(GRIP_MAX_PX, Math.floor(widthPx / 4));
}

/** "0:04.5": the block's accessible times, on the composition clock the ruler shows. */
export function formatLaneTime(sec: number): string {
  const tenths = Math.max(0, Math.round(sec * 10));
  const minutes = Math.floor(tenths / 600);
  const seconds = (tenths % 600) / 10;
  return `${minutes}:${seconds < 10 ? "0" : ""}${seconds.toFixed(1)}`;
}
