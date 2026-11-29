import type { StudioMotionGraphic } from "@narriflow/validators";
import { type MotionGraphicRetime, retimeMotionGraphic } from "./motion-graphic-commands";
import { type SnapConfig, nearestSnap } from "./music-blocks";
import { textChipRows } from "./text-layer-commands";

/**
 * The timeline's Graphics lane as pure functions (motion-graphics spec 2.9): which row each block
 * sits on, and where a drag puts it. Times are edited-timeline seconds.
 */

export type GraphicsLaneGesture = "move" | "start" | "end";

type Timed = Pick<StudioMotionGraphic, "id" | "startSec" | "endSec">;

const EPSILON = 1e-6;

/**
 * Rows of the lane: each graphic takes the first row where it overlaps no other, in start order
 * (the text lane's packer; a graphic always has an end). `count` is at least 1.
 */
export function motionGraphicRows(graphics: readonly Timed[], clipDurationSec: number): { rows: Map<string, number>; count: number } {
  return textChipRows(graphics, clipDurationSec);
}

/** Times a dragged edge snaps to: 0, the clip end, the playhead and every other graphic's edges. */
export function graphicSnapTargets(graphics: readonly Timed[], excludeId: string, playheadSec: number, clipDurationSec: number): number[] {
  const targets = [0, clipDurationSec, playheadSec];
  for (const graphic of graphics) {
    if (graphic.id !== excludeId) targets.push(graphic.startSec, graphic.endSec);
  }
  return targets.filter((target) => Number.isFinite(target));
}

export interface GraphicDragResult {
  /** What to hand `retime`; it clamps exactly as `startSec`/`endSec` below show. */
  change: MotionGraphicRetime;
  startSec: number;
  endSec: number;
  /** The target an edge snapped to and still sits on after clamping, for the guide line. */
  guideSec: number | null;
}

/**
 * Where a drag puts the graphic grabbed at `grab`: `desiredSec` is the new start for a move, else
 * the dragged end. A move snaps whichever edge is nearer a target; a trim snaps its end. Then
 * `retimeMotionGraphic` keeps it inside the clip and at least 1 s long.
 */
export function dragMotionGraphic(
  grab: Pick<StudioMotionGraphic, "startSec" | "endSec">,
  gesture: GraphicsLaneGesture,
  desiredSec: number,
  clipDurationSec: number,
  snap: SnapConfig | null,
): GraphicDragResult {
  if (gesture === "move") {
    const length = grab.endSec - grab.startSec;
    const startSnap = nearestSnap(desiredSec, snap);
    const endSnap = nearestSnap(desiredSec + length, snap);
    const startDistance = startSnap === null ? Infinity : Math.abs(startSnap - desiredSec);
    const endDistance = endSnap === null ? Infinity : Math.abs(endSnap - (desiredSec + length));
    const snapStart = startSnap !== null && startDistance <= endDistance;
    const snapEnd = !snapStart && endSnap !== null;
    const startSec = snapStart ? startSnap : snapEnd ? endSnap - length : desiredSec;
    const change: MotionGraphicRetime = { kind: "move", startSec };
    const times = retimeMotionGraphic(grab, change, clipDurationSec);
    const target = snapStart ? startSnap : snapEnd ? endSnap : null;
    const edge = snapEnd ? times.endSec : times.startSec;
    return { change, ...times, guideSec: target !== null && Math.abs(edge - target) <= EPSILON ? target : null };
  }
  const snapped = nearestSnap(desiredSec, snap);
  const change: MotionGraphicRetime = { kind: gesture, sec: snapped ?? desiredSec };
  const times = retimeMotionGraphic(grab, change, clipDurationSec);
  const edge = gesture === "start" ? times.startSec : times.endSec;
  return { change, ...times, guideSec: snapped !== null && Math.abs(edge - snapped) <= EPSILON ? snapped : null };
}
