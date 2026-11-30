import { ellipsePath, type PathCmd, roundedRectPath } from "@narriflow/caption-scene";
import { reversedPath } from "./marks";

/**
 * Signs and rank marks drawn as filled outlines (no strokes, so both renderers draw them alike): a
 * pen stroke with round caps, a rounded caution triangle ring, an exclamation mark and a ribbon tail.
 * All are local paths; the caller places them with a track.
 */

/** Cubic handle length for a quarter circle. */
const K = 0.5522847498307936;

/**
 * A straight pen stroke from (ax, ay) to (bx, by), `width` thick with round caps: one closed outline,
 * so a clip can draw it on along its direction.
 */
export function capsulePath(ax: number, ay: number, bx: number, by: number, width: number): PathCmd[] {
  const length = Math.hypot(bx - ax, by - ay) || 1;
  const r = width / 2;
  // Unit direction and its left normal, scaled to the radius.
  const dx = ((bx - ax) / length) * r;
  const dy = ((by - ay) / length) * r;
  const nx = -dy;
  const ny = dx;
  const cap = (cx: number, cy: number, fromX: number, fromY: number, aheadX: number, aheadY: number, toX: number, toY: number): PathCmd[] => [
    // Two quarter arcs: from one side, round the tip (centre + ahead), to the other side.
    ["C", cx + fromX + aheadX * K, cy + fromY + aheadY * K, cx + aheadX + fromX * K, cy + aheadY + fromY * K, cx + aheadX, cy + aheadY],
    ["C", cx + aheadX + toX * K, cy + aheadY + toY * K, cx + toX + aheadX * K, cy + toY + aheadY * K, cx + toX, cy + toY],
  ];
  return [
    ["M", ax + nx, ay + ny],
    ["L", bx + nx, by + ny],
    ...cap(bx, by, nx, ny, dx, dy, -nx, -ny),
    ["L", ax - nx, ay - ny],
    ...cap(ax, ay, -nx, -ny, -dx, -dy, nx, ny),
    ["Z"],
  ];
}

/** The corners of an upright equilateral triangle of side `side` whose centroid is (0, 0). */
export function triangleCorners(side: number): [number, number][] {
  const h = (side * Math.sqrt(3)) / 2;
  return [[0, (-2 * h) / 3], [side / 2, h / 3], [-side / 2, h / 3]];
}

/** A convex polygon with each corner rounded by `radius` (a cubic through the corner), clockwise on screen. */
export function roundedPolygonPath(points: readonly (readonly [number, number])[], radius: number): PathCmd[] {
  const n = points.length;
  const path: PathCmd[] = [];
  for (let at = 0; at < n; at++) {
    const prev = points[(at + n - 1) % n]!;
    const corner = points[at]!;
    const next = points[(at + 1) % n]!;
    const toPrev = Math.hypot(prev[0] - corner[0], prev[1] - corner[1]) || 1;
    const toNext = Math.hypot(next[0] - corner[0], next[1] - corner[1]) || 1;
    const r = Math.min(radius, toPrev / 2, toNext / 2);
    const inX = corner[0] + ((prev[0] - corner[0]) / toPrev) * r;
    const inY = corner[1] + ((prev[1] - corner[1]) / toPrev) * r;
    const outX = corner[0] + ((next[0] - corner[0]) / toNext) * r;
    const outY = corner[1] + ((next[1] - corner[1]) / toNext) * r;
    path.push(at === 0 ? ["M", inX, inY] : ["L", inX, inY]);
    // Control points pulled towards the corner: a soft round, inside the polygon's hull.
    path.push(["C", inX + (corner[0] - inX) * K, inY + (corner[1] - inY) * K, outX + (corner[0] - outX) * K, outY + (corner[1] - outY) * K, outX, outY]);
  }
  path.push(["Z"]);
  return path;
}

/**
 * A caution triangle's outline band: an upright rounded equilateral triangle of side `side` (centroid
 * at 0, 0) with the inner triangle, `thickness` in from every edge, cut out (wound the other way).
 */
export function triangleRingPath(side: number, thickness: number, radius: number): PathCmd[] {
  const inradius = side / (2 * Math.sqrt(3));
  const inner = Math.max(0.05, (inradius - thickness) / inradius);
  return [
    ...roundedPolygonPath(triangleCorners(side), radius),
    ...reversedPath(roundedPolygonPath(triangleCorners(side * inner), radius * inner)),
  ];
}

/** An exclamation mark `height` tall centred on (0, 0): a rounded bar over a dot, one path. */
export function exclamationPath(height: number, width: number): PathCmd[] {
  const dot = width * 0.62;
  const gap = width * 0.5;
  const bar = height - 2 * dot - gap;
  const top = -height / 2;
  return [...roundedRectPath(-width / 2, top, width, bar, width / 2), ...ellipsePath(0, height / 2 - dot, dot, dot)];
}

/**
 * A ribbon tail hanging from (0, 0): a band `width` wide and `length` long whose end is cut with a
 * V notch `notch` deep. Turn it with the track's `rz` and grow it from its top with `sy`.
 */
export function ribbonTailPath(width: number, length: number, notch: number): PathCmd[] {
  const h = width / 2;
  return [["M", -h, 0], ["L", h, 0], ["L", h, length], ["L", 0, length - notch], ["L", -h, length], ["Z"]];
}
