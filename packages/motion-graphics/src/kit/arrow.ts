import { type PathCmd, polygonPath, polylinePath, type ShapePiece } from "@narriflow/caption-scene";
import type { Beat } from "./motion";

/**
 * Drawn arrows: a path flattened from cubic sections, cut into at most 24 chunks of equal length that
 * appear one after another (the path draws itself) and disappear from the tail (it retracts), every
 * chunk opaque, so neighbours may overlap at any time (stacking.ts). A dashed path is the same chunks
 * with a gap cut from each. The head is a separate piece the caller places at `pathEnd` and turns by
 * its angle. No path morphing and no animated dash offset: every chunk is a fixed stroke.
 */

export type PathPoint = readonly [number, number];

/** Most chunks one drawn path is cut into (families.md §38). */
export const DRAWN_PATH_MAX_CHUNKS = 24;

/** A cubic section: two handles and its end point; it starts where the previous one ended. */
export type CubicSection = readonly [PathPoint, PathPoint, PathPoint];

/** `start` and its cubic sections as a polyline, `steps` points per section. */
export function flattenCubics(start: PathPoint, sections: readonly CubicSection[], steps = 16): [number, number][] {
  const points: [number, number][] = [[start[0], start[1]]];
  let from = start;
  for (const [a, b, to] of sections) {
    for (let step = 1; step <= steps; step++) {
      const t = step / steps;
      const s = 1 - t;
      points.push([
        s * s * s * from[0] + 3 * s * s * t * a[0] + 3 * s * t * t * b[0] + t * t * t * to[0],
        s * s * s * from[1] + 3 * s * s * t * a[1] + 3 * s * t * t * b[1] + t * t * t * to[1],
      ]);
    }
    from = to;
  }
  return points;
}

/** The length of a polyline. */
export function polylineLength(points: readonly PathPoint[]): number {
  let length = 0;
  for (let index = 1; index < points.length; index++) length += Math.hypot(points[index]![0] - points[index - 1]![0], points[index]![1] - points[index - 1]![1]);
  return length;
}

/** The point `distance` along a polyline (clamped to its ends). */
export function pointAlong(points: readonly PathPoint[], distance: number): [number, number] {
  let walked = 0;
  for (let index = 1; index < points.length; index++) {
    const a = points[index - 1]!;
    const b = points[index]!;
    const step = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (walked + step >= distance && step > 0) {
      const t = Math.max(0, (distance - walked) / step);
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
    walked += step;
  }
  const last = points[points.length - 1] ?? [0, 0];
  return [last[0], last[1]];
}

/** The part of a polyline from `from` to `to` along it (distances), with its corners. */
export function polylineSlice(points: readonly PathPoint[], from: number, to: number): [number, number][] {
  const out: [number, number][] = [pointAlong(points, from)];
  let walked = 0;
  for (let index = 1; index < points.length; index++) {
    walked += Math.hypot(points[index]![0] - points[index - 1]![0], points[index]![1] - points[index - 1]![1]);
    if (walked > from && walked < to) out.push([points[index]![0], points[index]![1]]);
  }
  out.push(pointAlong(points, to));
  return out;
}

/** The end of a polyline and the direction it arrives in, degrees clockwise on screen from +x (a track's `rz`). */
export function pathEnd(points: readonly PathPoint[], lookBack: number): { x: number; y: number; angleDeg: number } {
  const length = polylineLength(points);
  const end = pointAlong(points, length);
  const before = pointAlong(points, Math.max(0, length - lookBack));
  return { x: end[0], y: end[1], angleDeg: (Math.atan2(end[1] - before[1], end[0] - before[0]) * 180) / Math.PI };
}

/**
 * A solid arrowhead pointing along +x with its tip at (0, 0): `length` long and `width` across its
 * back, the back notched by `notch` of its length (0: a plain triangle).
 */
export function arrowheadPath(length: number, width: number, notch = 0.22): PathCmd[] {
  return polygonPath([[0, 0], [-length, -width / 2], [-length * (1 - notch), 0], [-length, width / 2]]);
}

/** An open (chevron) arrowhead pointing along +x with its tip at (0, 0), as an open polyline to stroke. */
export function openArrowheadPath(length: number, width: number): PathCmd[] {
  return polylinePath([[-length, -width / 2], [0, 0], [-length, width / 2]]);
}

export interface DrawnPathOptions {
  readonly id: string;
  readonly z: number;
  /** Canvas px, tail first. */
  readonly points: readonly PathPoint[];
  /** Chunks, capped at `DRAWN_PATH_MAX_CHUNKS`. */
  readonly chunks: number;
  readonly width: number;
  readonly colour: string;
  /** Chunk i appears at `(i + 1) / n` of `reveal` (none at its very start, so the path starts hidden). */
  readonly reveal: Beat;
  /** Chunk i disappears at `(i + 1) / n` of `conceal`: the tail goes first. */
  readonly conceal: Beat;
  /** Share of each chunk left out as a gap (a dashed path), 0..0.8. */
  readonly gapShare?: number;
}

/** The chunks of a drawn path, tail first. */
export function drawnPath(options: DrawnPathOptions): ShapePiece[] {
  const count = Math.max(1, Math.min(DRAWN_PATH_MAX_CHUNKS, Math.round(options.chunks)));
  const length = polylineLength(options.points);
  const gap = Math.max(0, Math.min(0.8, options.gapShare ?? 0));
  const pieces: ShapePiece[] = [];
  for (let index = 0; index < count; index++) {
    const from = (length * index) / count;
    const to = (length * (index + 1 - gap)) / count;
    const fromMs = options.reveal.startMs + (options.reveal.durMs * (index + 1)) / count;
    const toMs = options.conceal.startMs + (options.conceal.durMs * (index + 1)) / count;
    pieces.push({
      id: `${options.id}:${index}`,
      kind: "shape",
      z: options.z,
      fromMs,
      toMs: Math.max(toMs, fromMs + 1),
      track: { x: [[fromMs, 0]], y: [[fromMs, 0]] },
      path: polylinePath(polylineSlice(options.points, from, to)),
      stroke: { widthPx: options.width, colour: options.colour },
    });
  }
  return pieces;
}
