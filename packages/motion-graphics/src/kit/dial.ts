import { arcPath, type Clip, type Ease, ellipsePath, type Frames, type PathCmd, roundedRectPath } from "@narriflow/caption-scene";

/**
 * Arc and dial states: ratio clamps, annular bands and wedges, radial ticks, a pivoted needle, a
 * rounded-rectangle outline ring, and the half-dial sweep (a smooth partial arc without path
 * morphing). Angles are degrees, clockwise on screen, 0 = right, so the top half of a dial runs from
 * 180 (left) through 270 (up) to 360 (right). Every closed path winds clockwise on screen (as the
 * kit's panels do), so subpaths of one piece union instead of cutting holes, except where a hole is
 * the point (`outlineRingPath`).
 */

/** `value / maximum` clamped to 0..1; 0 when either is missing or not finite, or the maximum is not positive. */
export function clampRatio(value: number | null | undefined, maximum: number | null | undefined): number {
  if (value == null || maximum == null || !Number.isFinite(value) || !Number.isFinite(maximum) || maximum <= 0) return 0;
  return Math.min(1, Math.max(0, value / maximum));
}

/** A point on a circle. */
export const polar = (cx: number, cy: number, radius: number, deg: number): { x: number; y: number } => ({
  x: cx + radius * Math.cos((deg * Math.PI) / 180),
  y: cy + radius * Math.sin((deg * Math.PI) / 180),
});

/** `arcPath` without its leading move, to continue a contour. */
const arcTail = (cx: number, cy: number, radius: number, startDeg: number, endDeg: number): PathCmd[] => arcPath(cx, cy, radius, startDeg, endDeg).slice(1);

/** An annular band (a ring sector) between `inner` and `outer` from `startDeg` to `endDeg` (end > start), closed. */
export function arcBandPath(cx: number, cy: number, outer: number, inner: number, startDeg: number, endDeg: number): PathCmd[] {
  const start = polar(cx, cy, outer, startDeg);
  const innerEnd = polar(cx, cy, inner, endDeg);
  return [["M", start.x, start.y], ...arcTail(cx, cy, outer, startDeg, endDeg), ["L", innerEnd.x, innerEnd.y], ...arcTail(cx, cy, inner, endDeg, startDeg), ["Z"]];
}

/** `count` equal wedges from `startDeg` to `endDeg` with `gapDeg` between neighbours: each wedge's span. */
export function wedgeSpans(count: number, startDeg: number, endDeg: number, gapDeg: number): { readonly startDeg: number; readonly endDeg: number }[] {
  const n = Math.max(1, Math.floor(count));
  const span = (endDeg - startDeg - gapDeg * (n - 1)) / n;
  return Array.from({ length: n }, (_, index) => ({ startDeg: startDeg + index * (span + gapDeg), endDeg: startDeg + index * (span + gapDeg) + span }));
}

/** `count` thin radial ticks from radius `r1` to `r2`, evenly from `startDeg` to `endDeg` inclusive, as one path. */
export function radialTicksPath(cx: number, cy: number, r1: number, r2: number, startDeg: number, endDeg: number, count: number, width: number): PathCmd[] {
  const n = Math.max(2, Math.floor(count));
  const out: PathCmd[] = [];
  for (let index = 0; index < n; index++) {
    const deg = startDeg + ((endDeg - startDeg) * index) / (n - 1);
    const a = (deg * Math.PI) / 180;
    // The tick's half-width runs perpendicular to its radius.
    const px = (-Math.sin(a) * width) / 2;
    const py = (Math.cos(a) * width) / 2;
    const p1 = polar(cx, cy, r1, deg);
    const p2 = polar(cx, cy, r2, deg);
    // Clockwise on screen whichever way the tick points.
    out.push(["M", p1.x - px, p1.y - py], ["L", p2.x - px, p2.y - py], ["L", p2.x + px, p2.y + py], ["L", p1.x + px, p1.y + py], ["Z"]);
  }
  return out;
}

/**
 * A tapered needle from its pivot (0, 0) pointing right (0°), `length` to the tip, with a short tail
 * and a hub disc; turn it with the piece's `rz` (degrees clockwise).
 */
export function needlePath(length: number, baseWidth: number, hubRadius: number): PathCmd[] {
  const tail = hubRadius * 0.6;
  const base = baseWidth / 2;
  const tip = Math.max(base * 0.18, 0.5);
  return [["M", -tail, -base], ["L", length, -tip], ["L", length, tip], ["L", -tail, base], ["Z"], ...ellipsePath(0, 0, hubRadius)];
}

/** A closed single-contour path drawn the other way round (a hole inside a clockwise contour). */
function reversed(path: readonly PathCmd[]): PathCmd[] {
  const points: [number, number][] = [];
  const segments: (["L"] | ["C", number, number, number, number])[] = [];
  for (const command of path) {
    if (command[0] === "M") points.push([command[1], command[2]]);
    else if (command[0] === "L") {
      segments.push(["L"]);
      points.push([command[1], command[2]]);
    } else if (command[0] === "C") {
      segments.push(["C", command[1], command[2], command[3], command[4]]);
      points.push([command[5], command[6]]);
    }
  }
  const out: PathCmd[] = [["M", points[points.length - 1]![0], points[points.length - 1]![1]]];
  for (let index = segments.length - 1; index >= 0; index--) {
    const segment = segments[index]!;
    const to = points[index]!;
    out.push(segment[0] === "L" ? ["L", to[0], to[1]] : ["C", segment[3], segment[4], segment[1], segment[2], to[0], to[1]]);
  }
  out.push(["Z"]);
  return out;
}

/** The outline of a rounded rectangle centred on (0, 0): a band `thickness` wide inside its edge, one piece with a hole. */
export function outlineRingPath(width: number, height: number, radius: number, thickness: number): PathCmd[] {
  const t = Math.min(thickness, width / 2, height / 2);
  return [
    ...roundedRectPath(-width / 2, -height / 2, width, height, radius),
    ...reversed(roundedRectPath(-width / 2 + t, -height / 2 + t, width - 2 * t, height - 2 * t, Math.max(0, radius - t))),
  ];
}

/**
 * A smooth sweep of the top half of a dial (180° → 360°) to `ratio`, without path states: a lower
 * half-band (0° → 180°) turned about the dial centre and clipped to the upper half, so what shows is
 * exactly the band from 180° to `180 + 180 × ratio`, its leading edge radial. Give the piece this
 * path at anchor (cx, cy), `track.x`/`y` at (cx, cy), `track.rz` = `rz`, and `clip`. The dial must not
 * move while it shows (the clip is in canvas px). `exit`, when given, wipes it away left to right.
 */
export function halfDialSweep(
  centre: { readonly x: number; readonly y: number },
  outer: number,
  inner: number,
  ratio: number,
  sweep: { readonly startMs: number; readonly durMs: number; readonly ease?: Ease },
  exit: { readonly startMs: number; readonly durMs: number } | null = null,
): { path: PathCmd[]; rz: Frames; clip: Clip } {
  const r = Math.min(1, Math.max(0, ratio));
  const left = centre.x - outer - 2;
  const right = centre.x + outer + 2;
  const still = (value: number): Frames => [[sweep.startMs, value]];
  return {
    path: arcBandPath(0, 0, outer, inner, 0, 180),
    rz: [[sweep.startMs, 0], [sweep.startMs + sweep.durMs, 180 * r, sweep.ease ?? "out"]],
    clip: {
      // The exit wipes the dial away left to right, as the kit's `wipeClip(…, "left", …, exit)` does.
      x1: exit ? [[exit.startMs, left], [exit.startMs + exit.durMs, right, "in"]] : still(left),
      y1: still(centre.y - outer - 2),
      x2: still(right),
      y2: still(centre.y),
    },
  };
}
