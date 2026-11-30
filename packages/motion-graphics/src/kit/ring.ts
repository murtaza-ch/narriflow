import { arcPath, type Ease, ease, type PathCmd } from "@narriflow/caption-scene";
import { polar } from "./dial";

/**
 * Ring states: a full annulus, a round-capped arc band, and the bounded run of arc states that draws
 * a ring on (precomputed paths, never a path morph). Angles are degrees, clockwise on screen, 0 =
 * right (as `dial.ts`), so a ring that starts at the top runs from 270. Every contour winds clockwise
 * on screen except a ring's hole.
 */

/** Most states one arc draw-on uses. */
export const ARC_MAX_STATES = 24;
/** Shortest a state lasts, ms: about one frame at 40 fps. A renderer that skips one only skips a step of the sweep. */
const MIN_ARC_STATE_MS = 25;

/** A full annulus centred on (cx, cy): the outer circle clockwise and the inner one the other way round (a hole). */
export function ringPath(cx: number, cy: number, outer: number, inner: number): PathCmd[] {
  return [...arcPath(cx, cy, outer, 0, 360), ["Z"], ...arcPath(cx, cy, inner, 360, 0), ["Z"]];
}

/**
 * An arc band between `inner` and `outer` from `startDeg` to `endDeg` (end ≥ start) with round caps,
 * as one closed clockwise contour: outer arc, the end cap bulging forward, inner arc back, the start
 * cap bulging back. A zero span is a disc as wide as the band; a span of 360 or more is a full ring.
 */
export function capsuleArcPath(cx: number, cy: number, outer: number, inner: number, startDeg: number, endDeg: number): PathCmd[] {
  const end = Math.max(startDeg, endDeg);
  const mid = (outer + inner) / 2;
  const half = (outer - inner) / 2;
  const endCap = polar(cx, cy, mid, end);
  const startCap = polar(cx, cy, mid, startDeg);
  const cap = (centre: { x: number; y: number }, from: number) => arcPath(centre.x, centre.y, half, from, from + 180).slice(1);
  const outerArc = end > startDeg ? arcPath(cx, cy, outer, startDeg, end) : [["M", polar(cx, cy, outer, startDeg).x, polar(cx, cy, outer, startDeg).y] as PathCmd];
  const innerArc = end > startDeg ? arcPath(cx, cy, inner, end, startDeg).slice(1) : [];
  return [...outerArc, ...cap(endCap, end), ...innerArc, ...cap(startCap, startDeg + 180), ["Z"]];
}

export interface ArcState {
  /** Share of the arc drawn, 0..1 (eased). */
  readonly progress: number;
  readonly fromMs: number;
  readonly toMs: number;
}

/**
 * The states of an arc drawn on over `durMs` from `startMs`: at most `maxStates` (≤ 24) consecutive
 * windows, the last lasting to `endMs` with progress 1. State `i` shows the eased progress of the end
 * of its window, so the arc leads its count-up by a fraction of a step rather than lagging it.
 */
export function arcStates(options: { readonly startMs: number; readonly durMs: number; readonly endMs: number; readonly ease?: Ease; readonly maxStates?: number }): ArcState[] {
  const limit = Math.max(1, Math.min(options.maxStates ?? ARC_MAX_STATES, ARC_MAX_STATES));
  const count = options.durMs <= 0 ? 1 : Math.max(1, Math.min(limit, Math.floor(options.durMs / MIN_ARC_STATE_MS)));
  return Array.from({ length: count }, (_, index) => ({
    progress: index === count - 1 ? 1 : ease(options.ease ?? "out", (index + 1) / count),
    fromMs: options.startMs + (options.durMs * index) / count,
    toMs: index === count - 1 ? options.endMs : options.startMs + (options.durMs * (index + 1)) / count,
  }));
}

/** When an eased run from `startMs` over `durMs` reaches `share` (0..1) of its way: the ease inverted by bisection. */
export function easedTimeAt(share: number, startMs: number, durMs: number, curve: Ease = "out"): number {
  const target = Math.min(1, Math.max(0, share));
  if (target === 0 || target === 1) return startMs + durMs * target;
  let lo = 0;
  let hi = 1;
  for (let step = 0; step < 30; step++) {
    const midpoint = (lo + hi) / 2;
    if (ease(curve, midpoint) < target) lo = midpoint;
    else hi = midpoint;
  }
  return startMs + durMs * hi;
}
