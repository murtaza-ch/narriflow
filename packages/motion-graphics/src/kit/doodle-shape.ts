import type { PathCmd } from "@narriflow/caption-scene";

/**
 * Authoring helpers for filled doodle silhouettes (die-cut objects and cozy icons): a smooth outline through a few hand-placed
 * points, a ribbon around a centreline, a wobbly outset for an uneven ink contour, and path transforms. Everything is
 * deterministic plain geometry: no randomness, no polygon union or general offsetting. Every closed subpath these helpers
 * return winds the same way (positive area, y down), so subpaths of one compound path overlap as a union under the nonzero
 * fill both renderers use.
 */

export type Pt = readonly [number, number];
/** An outline point; a third element `true` makes it a sharp corner (no tangent through it). */
export type OutlinePt = readonly [number, number] | readonly [number, number, true];

const isCorner = (point: OutlinePt): boolean => point.length === 3;

/** Twice the signed area of a closed polygon, positive when it winds like `ellipsePath` (y down). */
export function signedArea2(points: readonly OutlinePt[]): number {
  let sum = 0;
  for (let index = 0; index < points.length; index++) {
    const [x1, y1] = points[index]!;
    const [x2, y2] = points[(index + 1) % points.length]!;
    sum += x1 * y2 - x2 * y1;
  }
  return sum;
}

function oriented<T extends OutlinePt>(points: readonly T[]): T[] {
  return signedArea2(points) < 0 ? [...points].reverse() : [...points];
}

/** The two cubic control points of the Catmull-Rom section p1 → p2 (a corner keeps its control on itself). */
function controls(p0: OutlinePt, p1: OutlinePt, p2: OutlinePt, p3: OutlinePt, tension: number): [number, number, number, number] {
  const k = tension / 6;
  const c1 = isCorner(p1) ? [p1[0], p1[1]] : [p1[0] + (p2[0] - p0[0]) * k, p1[1] + (p2[1] - p0[1]) * k];
  const c2 = isCorner(p2) ? [p2[0], p2[1]] : [p2[0] - (p3[0] - p1[0]) * k, p2[1] - (p3[1] - p1[1]) * k];
  return [c1[0]!, c1[1]!, c2[0]!, c2[1]!];
}

/** A closed smooth curve through `points` (Catmull-Rom as cubics; `tension` 1 is the standard curve, lower is tighter). */
export function smoothClosedPath(points: readonly OutlinePt[], tension = 1): PathCmd[] {
  const pts = oriented(points);
  const n = pts.length;
  const out: PathCmd[] = [["M", pts[0]![0], pts[0]![1]]];
  for (let index = 0; index < n; index++) {
    const p1 = pts[index]!;
    const p2 = pts[(index + 1) % n]!;
    out.push(["C", ...controls(pts[(index - 1 + n) % n]!, p1, p2, pts[(index + 2) % n]!, tension), p2[0], p2[1]]);
  }
  out.push(["Z"]);
  return out;
}

/** An open smooth curve through `points`, for a stroke. */
export function smoothOpenPath(points: readonly OutlinePt[], tension = 1): PathCmd[] {
  const n = points.length;
  const out: PathCmd[] = [["M", points[0]![0], points[0]![1]]];
  for (let index = 0; index < n - 1; index++) {
    const p1 = points[index]!;
    const p2 = points[index + 1]!;
    out.push(["C", ...controls(points[Math.max(0, index - 1)]!, p1, p2, points[Math.min(n - 1, index + 2)]!, tension), p2[0], p2[1]]);
  }
  return out;
}

/** The unit outward normal of a closed positive-area outline at point `index`, from its neighbours. */
function outwardNormal(points: readonly OutlinePt[], index: number): [number, number] {
  const n = points.length;
  const [ax, ay] = points[(index - 1 + n) % n]!;
  const [bx, by] = points[(index + 1) % n]!;
  const dx = bx - ax;
  const dy = by - ay;
  const length = Math.hypot(dx, dy) || 1;
  // Positive area winds clockwise on screen (y down), so the outside is to the left of travel: (dy, −dx).
  return [dy / length, -dx / length];
}

/**
 * `points` (a closed outline) each moved outwards by `width(index)` units along the outline's normal there: the outline of
 * an ink contour of uneven width behind the shape. Corners stay corners. Meant for the small, gently curved outsets of a
 * hand-drawn contour, not as a general polygon offset.
 */
export function outsetOutline(points: readonly OutlinePt[], width: (index: number) => number): OutlinePt[] {
  const pts = oriented(points);
  return pts.map((point, index): OutlinePt => {
    const [nx, ny] = outwardNormal(pts, index);
    const w = width(index);
    const x = point[0] + nx * w;
    const y = point[1] + ny * w;
    return isCorner(point) ? [x, y, true] : [x, y];
  });
}

/** A fixed, even spread of contour widths in `[low, high]` units: the `index`th of an uneven hand-drawn line. */
export const wobble = (low: number, high: number, seed = 0) => (index: number): number => {
  const hash = Math.sin((index + 1) * 12.9898 + seed * 78.233) * 43758.5453;
  return low + (high - low) * (hash - Math.floor(hash));
};

/**
 * A closed band of `width` (or `width(t)`, t 0..1 along it) units around the centreline `points` (a polyline), with flat
 * ends: a strap, a stem, a curl. The centreline should be gently curved (flatten curves first, see `flattenCubics`).
 */
export function ribbonPath(points: readonly Pt[], width: number | ((t: number) => number)): PathCmd[] {
  const lengths = [0];
  for (let index = 1; index < points.length; index++) lengths.push(lengths[index - 1]! + Math.hypot(points[index]![0] - points[index - 1]![0], points[index]![1] - points[index - 1]![1]));
  const total = lengths.at(-1) || 1;
  const left: Pt[] = [];
  const right: Pt[] = [];
  points.forEach((point, index) => {
    const a = points[Math.max(0, index - 1)]!;
    const b = points[Math.min(points.length - 1, index + 1)]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const length = Math.hypot(dx, dy) || 1;
    const half = (typeof width === "number" ? width : width(lengths[index]! / total)) / 2;
    left.push([point[0] + (dy / length) * half, point[1] - (dx / length) * half]);
    right.push([point[0] - (dy / length) * half, point[1] + (dx / length) * half]);
  });
  const ring = oriented([...left, ...right.reverse()]);
  return [["M", ring[0]![0], ring[0]![1]], ...ring.slice(1).map((point): PathCmd => ["L", point[0], point[1]]), ["Z"]];
}

/** A closed polygon wound like every other helper here. */
export function windPolygon(points: readonly Pt[]): PathCmd[] {
  const ring = oriented(points);
  return [["M", ring[0]![0], ring[0]![1]], ...ring.slice(1).map((point): PathCmd => ["L", point[0], point[1]]), ["Z"]];
}

/** `path` rotated by `deg` about (cx, cy), then moved by (dx, dy) and scaled by `scale` about the origin. */
export function transformPath(path: readonly PathCmd[], options: { readonly deg?: number; readonly cx?: number; readonly cy?: number; readonly dx?: number; readonly dy?: number; readonly scale?: number }): PathCmd[] {
  const { deg = 0, cx = 0, cy = 0, dx = 0, dy = 0, scale = 1 } = options;
  const cos = Math.cos((deg * Math.PI) / 180);
  const sin = Math.sin((deg * Math.PI) / 180);
  const at = (x: number, y: number): [number, number] => [((x - cx) * cos - (y - cy) * sin + cx + dx) * scale, ((x - cx) * sin + (y - cy) * cos + cy + dy) * scale];
  return path.map((command): PathCmd => {
    switch (command[0]) {
      case "Z":
        return command;
      case "C":
        return ["C", ...at(command[1], command[2]), ...at(command[3], command[4]), ...at(command[5], command[6])];
      default:
        return [command[0], ...at(command[1], command[2])];
    }
  });
}

/** The points of `points` rotated by `deg` about (cx, cy). */
export function rotatePoints<T extends OutlinePt>(points: readonly T[], deg: number, cx = 0, cy = 0): T[] {
  const cos = Math.cos((deg * Math.PI) / 180);
  const sin = Math.sin((deg * Math.PI) / 180);
  return points.map((point) => {
    const x = (point[0] - cx) * cos - (point[1] - cy) * sin + cx;
    const y = (point[0] - cx) * sin + (point[1] - cy) * cos + cy;
    return (isCorner(point) ? [x, y, true] : [x, y]) as unknown as T;
  });
}

/** A closed polygon with every corner rounded by `radius` units (clamped to half of each adjacent edge). */
export function roundedPolygonPath(points: readonly Pt[], radius: number): PathCmd[] {
  const ring = oriented(points);
  const n = ring.length;
  const K = 0.5522847498307936;
  const cut = (from: Pt, to: Pt, distance: number): [number, number] => {
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
    const d = Math.min(distance, length / 2);
    return [from[0] + ((to[0] - from[0]) / length) * d, from[1] + ((to[1] - from[1]) / length) * d];
  };
  const out: PathCmd[] = [];
  for (let index = 0; index < n; index++) {
    const corner = ring[index]!;
    const before = cut(corner, ring[(index - 1 + n) % n]!, radius);
    const after = cut(corner, ring[(index + 1) % n]!, radius);
    out.push(index === 0 ? ["M", before[0], before[1]] : ["L", before[0], before[1]]);
    out.push(["C", before[0] + (corner[0] - before[0]) * K, before[1] + (corner[1] - before[1]) * K, after[0] + (corner[0] - after[0]) * K, after[1] + (corner[1] - after[1]) * K, after[0], after[1]]);
  }
  out.push(["Z"]);
  return out;
}

/** The open smooth curve through `points` sampled as a polyline, `steps` points per section: a centreline for `ribbonPath`. */
export function smoothPolyline(points: readonly OutlinePt[], steps = 8): Pt[] {
  const path = smoothOpenPath(points);
  const out: Pt[] = [[points[0]![0], points[0]![1]]];
  let current: Pt = out[0]!;
  for (const command of path) {
    if (command[0] !== "C") continue;
    const [, x1, y1, x2, y2, x3, y3] = command;
    for (let step = 1; step <= steps; step++) {
      const t = step / steps;
      const a = (1 - t) ** 3;
      const b = 3 * (1 - t) ** 2 * t;
      const c = 3 * (1 - t) * t ** 2;
      const d = t ** 3;
      out.push([a * current[0] + b * x1 + c * x2 + d * x3, a * current[1] + b * y1 + c * y2 + d * y3]);
    }
    current = [x3, y3];
  }
  return out;
}
