import { ellipsePath, type Frames, mixColour, type PathCmd, type Piece, type ShapePiece, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import { restBox } from "../kit/budget";
import { type PartTiming, timePart } from "../kit/doodle-object";
import {
  type OutlinePt,
  outsetOutline,
  type Pt,
  ribbonPath,
  rotatePoints,
  roundedPolygonPath,
  smoothClosedPath,
  smoothOpenPath,
  smoothPolyline,
  transformPath,
  windPolygon,
  wobble,
} from "../kit/doodle-shape";
import { decorativePhases, HOLD_MOTION_LIMITS, withHoldMotion } from "../kit/hold-motion";
import { introAt, outroAt } from "../kit/phases";

/**
 * doodle-cozy: soft, slightly imperfect filled icons (doodles catalogue §5): flat fills, an ink contour of uneven width, no
 * paper rim. Each icon is authored once in design units about its pivot (1 u = 1 px on a 1080 canvas at scale 1, y down) as
 * parts drawn back to front. A shape part is a few smooth outlines through hand-placed points; its contour is a second, ink
 * copy of those outlines pushed out by a fixed uneven 4–9 u (`outsetOutline` with `wobble`) behind it, which reads as a
 * hand-drawn line. Strokes over a body (veins, faces) are round-capped ink lines. A stroke out in the open (steam, a stem or
 * stalk) is a light or fill-coloured line inside a narrow ink edge, so it reads on dark footage by its colour and on bright
 * footage by its edge: an ink-only detail would vanish on dark footage, and cozy has no paper rim to carry it.
 *
 * Motion (recipe C): every piece shares one track and pivot; the icon lands softly from 12 u above, scale 0.88 → 1.03 → 1,
 * while its secondary details snap on, settle or pop by the intro's end (`kit/doodle-object.ts`); the steam of the mug draws
 * upwards behind a rising clip. Rows that declare decorative hold motion rock ±1.5° about the pivot (the drop bobs 3 u) for at
 * most three cycles; the others hold still. The outro shrinks the icon to 0.8 and takes it off at once: every piece is
 * opaque and overlapping layers never fade.
 */

type Role = "fill" | "accent" | "ink" | "light" | "shade" | "cream" | "stem" | "glow";

interface Part extends PartTiming {
  /** Smooth closed outlines (one compound shape), or `path`. */
  readonly outlines?: readonly (readonly OutlinePt[])[];
  readonly path?: readonly PathCmd[];
  readonly fill?: Role;
  readonly stroke?: readonly [number, Role];
  /**
   * An ink contour behind the shape: uneven around `outlines`, an even stroke around a filled `path`, and around a stroke-only
   * part an ink edge either side of its coloured line (so a stem or steam reads on dark footage by its colour and on bright
   * footage by its edge).
   */
  readonly contour?: boolean;
  /** Draws upwards between these units of y (bottom, top) behind a rising clip. */
  readonly wipe?: readonly [number, number];
}

interface Design {
  readonly parts: readonly Part[];
  readonly hold: "rock" | "bob" | "still";
  /** Entrance rotation, degrees (none by default). */
  readonly tilt?: number;
}

/** Uneven contour widths, units. */
const CONTOUR = [4, 9] as const;
/** An even contour around a path part (a ribbon), units outside its edge. */
const PATH_CONTOUR = 6;
/** The ink edge either side of an edged stroke, units. */
const STROKE_EDGE = 3.5;
const ROCK_DEGREES = 1.5;
/** The drop's bob, units either side of rest (catalogue ±3 u). */
const BOB_UNITS = 3;
const LINE = 5;

const O = (points: readonly OutlinePt[]) => smoothOpenPath(points);
const join = (...paths: (readonly PathCmd[])[]): PathCmd[] => paths.flat();
const polar = (radius: number, deg: number, cx = 0, cy = 0): Pt => [cx + radius * Math.cos((deg * Math.PI) / 180), cy + radius * Math.sin((deg * Math.PI) / 180)];
/** A slightly irregular ellipse outline (fixed per `seed`). */
const blob = (cx: number, cy: number, rx: number, ry: number, seed: number, count = 12, wander = 0.04): OutlinePt[] =>
  Array.from({ length: count }, (_, i) => {
    const deg = (360 * i) / count;
    const k = 1 + wander * (wobble(-1, 1, seed)(i));
    return [cx + rx * k * Math.cos((deg * Math.PI) / 180), cy + ry * k * Math.sin((deg * Math.PI) / 180)];
  });
const shifted = (points: readonly OutlinePt[], dx: number, dy: number): OutlinePt[] => points.map((p): OutlinePt => (p.length === 3 ? [p[0] + dx, p[1] + dy, true] : [p[0] + dx, p[1] + dy]));

function warmMug(): Design {
  const body: OutlinePt[] = [[-84, -44, true], [40, -44, true], [36, 40], [28, 64], [8, 74], [-52, 74], [-72, 64], [-80, 40]];
  const handle = ribbonPath(smoothPolyline([[30, -24], [70, -28], [84, 4], [70, 36], [30, 42]], 8), 20);
  return {
    hold: "rock",
    parts: [
      { path: handle, fill: "fill", contour: true },
      { outlines: [body], fill: "fill", contour: true },
      { path: O([[-66, -22], [-66, 38]]), stroke: [8, "light"] },
      { path: join(O([[-44, -26], [-42, 62]]), O([[0, -26], [-2, 62]])), stroke: [LINE, "ink"] },
      { path: ellipsePath(-22, -44, 58, 13), fill: "accent", stroke: [6, "ink"] },
      { path: join(O([[-40, -64], [-50, -84], [-34, -102], [-44, -124]]), O([[-6, -62], [-16, -82], [0, -100], [-10, -120]])), stroke: [6, "light"], contour: true, appear: 0.35, wipe: [-56, -132] },
    ],
  };
}

function sun(): Design {
  const disc = blob(0, 0, 60, 60, 3, 12, 0.035);
  const ray = (index: number): OutlinePt[] => {
    const a = -90 + (360 / 7) * index;
    return [polar(70, a - 10), polar(104, a - 3.5), polar(104, a + 3.5), polar(70, a + 10)];
  };
  return {
    hold: "still",
    parts: [
      { outlines: [0, 2, 4, 6].map(ray), fill: "fill", contour: true, appear: 0.3 },
      { outlines: [1, 3, 5].map(ray), fill: "fill", contour: true, appear: 0.5 },
      { outlines: [disc], fill: "fill", contour: true },
      { path: join(O([[-28, -10], [-19, -18], [-10, -10]]), O([[10, -10], [19, -18], [28, -10]]), O([[-14, 12], [0, 21], [14, 12]])), stroke: [6, "ink"] },
      { path: join(O([[-42, 8], [-34, 2]]), O([[-34, 12], [-26, 6]]), O([[26, 6], [34, 12]]), O([[34, 2], [42, 8]])), stroke: [6, "accent"] },
    ],
  };
}

function sprout(): Design {
  const pot: OutlinePt[] = [[-58, 30, true], [58, 30, true], [48, 98], [38, 106], [-38, 106], [-48, 98]];
  const rim = roundedPolygonPath([[-70, 14], [70, 14], [72, 40], [-72, 40]], 8);
  const left: OutlinePt[] = [[2, -50, true], [-30, -84], [-72, -88], [-90, -68], [-64, -46], [-28, -40]];
  const right: OutlinePt[] = [[4, -60, true], [30, -104], [66, -118], [86, -100], [72, -72], [36, -58]];
  const grow = { appear: 0.35, settle: [0, 16] as Pt };
  return {
    hold: "rock",
    parts: [
      { outlines: [pot], fill: "accent", contour: true },
      { path: O([[0, 16], [-4, -12], [6, -40], [2, -58]]), stroke: [9, "fill"], contour: true, ...grow },
      { outlines: [left, right], fill: "fill", contour: true, ...grow },
      { path: join(O([[0, -52], [-38, -66], [-70, -70]]), O([[6, -62], [40, -90], [68, -104]])), stroke: [LINE, "ink"], ...grow },
      { path: rim, fill: "accent", contour: true },
      { path: O([[-50, 22], [-28, 18], [0, 21], [28, 17], [50, 22]]), stroke: [6, "ink"] },
    ],
  };
}

function raindrop(): Design {
  const drop = rotatePoints<OutlinePt>([[0, -104, true], [24, -66], [52, -26], [68, 14], [64, 52], [40, 80], [4, 90], [-32, 80], [-56, 54], [-62, 16], [-48, -24], [-24, -64]], 12);
  const small = shifted(rotatePoints<OutlinePt>([[0, -30, true], [10, -14], [16, 2], [12, 16], [0, 22], [-12, 16], [-16, 2], [-10, -14]], 12), 74, 62);
  return {
    hold: "bob",
    parts: [
      { outlines: [shifted(drop, -12, 0)], fill: "fill", contour: true },
      { path: join(ellipsePath(-26, 18, 6, 8), ellipsePath(6, 16, 6, 8)), fill: "ink" },
      { path: O([[-52, 26], [-54, -4], [-40, -34]]), stroke: [9, "accent"] },
      { outlines: [small], fill: "fill", contour: true, appear: 0.5 },
    ],
  };
}

function mushroom(): Design {
  const cap: OutlinePt[] = [[-96, -14], [-92, -48], [-70, -82], [-34, -102], [6, -106], [46, -96], [78, -70], [96, -36], [98, -12], [70, -2], [0, 4], [-70, 0]];
  const stem: OutlinePt[] = [[-26, -6], [26, -6], [30, 40], [40, 84], [24, 100], [-24, 100], [-40, 84], [-32, 40]];
  return {
    hold: "still",
    parts: [
      { outlines: [stem], fill: "cream", contour: true },
      { path: O([[-14, 30], [-12, 70]]), stroke: [LINE, "shade"] },
      { outlines: [cap], fill: "fill", contour: true },
      { path: join(ellipsePath(-56, -42, 12, 9), ellipsePath(-20, -78, 9, 8), ellipsePath(22, -54, 14, 10), ellipsePath(58, -66, 9, 8), ellipsePath(70, -28, 8, 7)), fill: "accent" },
    ],
  };
}

function pie(): Design {
  // A slice seen from above and in front: the top face, the cut face (crust, filling band, crust), the puffy back crust.
  const T: Pt = [-112, 0];
  const B1: Pt = [46, -80];
  const B2: Pt = [104, -8];
  const h = 46;
  const front = roundedPolygonPath([T, B2, [B2[0], B2[1] + h], [T[0], T[1] + h]], 6);
  const band = windPolygon([[T[0] + 10, T[1] + 13], [B2[0], B2[1] + 13], [B2[0], B2[1] + 29], [T[0] + 10, T[1] + 27]]);
  const top = roundedPolygonPath([T, B1, B2], 6);
  const [dx, dy] = [B2[0] - B1[0], B2[1] - B1[1]];
  const length = Math.hypot(dx, dy);
  const n: Pt = [dy / length, -dx / length];
  const along = (t: number, out: number): OutlinePt => [B1[0] + dx * t + n[0] * out, B1[1] + dy * t + n[1] * out];
  const crust: OutlinePt[] = [along(-0.12, 0), along(0.08, 20), along(0.3, 12), along(0.5, 24), along(0.7, 13), along(0.92, 22), [B2[0] + 20, B2[1] + 18], [B2[0] + 14, B2[1] + h + 2], [B2[0] - 6, B2[1] + h + 4], [B2[0] - 10, B2[1] + 16], along(0.6, -14), along(0.1, -14)];
  return {
    hold: "still",
    parts: [
      { path: front, fill: "fill", contour: true },
      { path: band, fill: "accent" },
      { path: top, fill: "light", contour: true },
      { outlines: [crust], fill: "fill", contour: true },
      { path: join(O([[-40, -8], [-28, -12]]), O([[10, -24], [22, -28]]), O([[-6, -2], [4, -5]])), stroke: [LINE, "shade"] },
      { outlines: [blob(-64, 78, 11, 9, 5, 8)], fill: "fill", contour: true, appear: 0.55, pop: [-64, 78] },
    ],
  };
}

function leaf(): Design {
  const outline: OutlinePt[] = [[0, -108, true], [26, -86], [34, -58], [22, -40], [54, -50], [84, -26, true], [72, 6], [46, 34], [18, 64], [2, 84, true], [-16, 64], [-46, 34], [-74, 6], [-84, -20, true], [-56, -46], [-24, -40], [-34, -60], [-26, -88]];
  return {
    hold: "rock",
    tilt: -10,
    parts: [
      { path: O([[2, 80], [0, 98], [-10, 112]]), stroke: [8, "fill"], contour: true },
      { outlines: [outline], fill: "fill", contour: true },
      { outlines: [[[84, -26, true], [62, -42], [48, -28], [54, -8], [70, -6]]], fill: "accent", stroke: [LINE, "ink"] },
      { path: join(O([[2, 80], [4, 20], [0, -40], [2, -92]]), O([[3, 22], [36, -6], [62, -20]]), O([[3, 30], [-34, 4], [-64, -12]])), stroke: [LINE, "ink"] },
    ],
  };
}

function acorn(): Design {
  const nut: OutlinePt[] = [[-70, -4], [70, -4], [74, 30], [58, 66], [30, 90], [4, 106, true], [-24, 92], [-56, 68], [-74, 32]];
  const tilt = (points: readonly OutlinePt[]) => rotatePoints(points, -8, 0, -30);
  const cap = tilt([[-88, -6], [-86, -36], [-60, -64], [-14, -80], [30, -78], [70, -60], [90, -32], [88, -6], [40, 2], [-40, 2]]);
  const stripe = tilt([[-86, -22], [-40, -16], [40, -16], [88, -22], [88, -6], [40, 2], [-40, 2], [-86, -6]]);
  // Crosshatch inside an ellipse over the cap's dome.
  const [cx, cy, rx, ry] = [0, -46, 62, 22];
  const hatch: PathCmd[] = [];
  for (const slope of [1, -1]) {
    for (let c = -90; c <= 90; c += 20) {
      // y − cy = slope (x − cx) + c, intersected with the ellipse.
      const a = 1 / (rx * rx) + (slope * slope) / (ry * ry);
      const b = (2 * slope * c) / (ry * ry);
      const d = (c * c) / (ry * ry) - 1;
      const disc = b * b - 4 * a * d;
      if (disc <= 0) continue;
      const x1 = (-b - Math.sqrt(disc)) / (2 * a);
      const x2 = (-b + Math.sqrt(disc)) / (2 * a);
      if (x2 - x1 < 14) continue;
      hatch.push(...transformPath([["M", cx + x1, cy + slope * x1 + c], ["L", cx + x2, cy + slope * x2 + c]], { deg: -8, cx: 0, cy: -30 }));
    }
  }
  const settle = { appear: 0.3, settle: [0, -16] as Pt };
  return {
    hold: "rock",
    parts: [
      { outlines: [nut], fill: "fill", contour: true },
      { path: O([[-50, 22], [-48, 50], [-32, 72]]), stroke: [9, "light"] },
      { path: O(tilt([[0, -78], [4, -96], [16, -106]])), stroke: [10, "shade"], contour: true, ...settle },
      { outlines: [cap], fill: "shade", contour: true, ...settle },
      { path: hatch, stroke: [4, "ink"], ...settle },
      { outlines: [stripe], fill: "accent", stroke: [LINE, "ink"], ...settle },
    ],
  };
}

function pumpkin(): Design {
  const outer = [blob(-70, 14, 46, 70, 1, 12, 0.03), blob(70, 14, 46, 70, 2, 12, 0.03)];
  const mid = [blob(-36, 12, 46, 80, 3, 12, 0.03), blob(36, 12, 46, 80, 4, 12, 0.03)];
  const centre = [blob(0, 10, 38, 84, 5, 12, 0.03)];
  const leafShape: OutlinePt[] = [[10, -80, true], [30, -104], [60, -110], [74, -98], [56, -80], [26, -74]];
  return {
    hold: "rock",
    parts: [
      { outlines: outer, fill: "shade", contour: true },
      { outlines: mid, fill: "fill", contour: true },
      { outlines: centre, fill: "fill", contour: true },
      { path: O([[8, -88], [-14, -98], [-24, -88], [-16, -78]]), stroke: [LINE, "stem"], contour: true },
      { path: O([[-2, -64], [0, -86], [12, -100]]), stroke: [13, "stem"], contour: true },
      { outlines: [leafShape], fill: "accent", contour: true, appear: 0.5, settle: [8, -10] },
    ],
  };
}

function scarf(): Design {
  // Wrapped once around an unseen neck: the back of the loop, its front, then two tails hanging with stripes and fringe.
  const arc = (from: number, to: number): Pt[] => Array.from({ length: 13 }, (_, i) => polar(1, from + ((to - from) * i) / 12)).map(([x, y]): Pt => [x * 86, -52 + y * 30]);
  const back = arc(190, 350);
  const front = arc(-6, 186);
  const tail1 = smoothPolyline([[-26, -26], [-34, 20], [-52, 70]], 8);
  const tail2 = smoothPolyline([[-4, -24], [10, 18], [30, 66]], 8);
  const width = 38;
  const across = (line: readonly Pt[], t: number, band = width): [Pt, Pt] => {
    const i = Math.min(line.length - 2, Math.round(t * (line.length - 1)));
    const [a, b] = [line[i]!, line[i + 1]!];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const nx = -(b[1] - a[1]) / length;
    const ny = (b[0] - a[0]) / length;
    return [[a[0] + nx * (band / 2), a[1] + ny * (band / 2)], [a[0] - nx * (band / 2), a[1] - ny * (band / 2)]];
  };
  const stripe = (line: readonly Pt[], t1: number, t2: number, band = width) => {
    const [a1, b1] = across(line, t1, band);
    const [a2, b2] = across(line, t2, band);
    return windPolygon([a1, a2, b2, b1]);
  };
  const fringe = (line: readonly Pt[]): PathCmd[] => {
    const end = line.at(-1)!;
    const before = line.at(-3)!;
    const length = Math.hypot(end[0] - before[0], end[1] - before[1]) || 1;
    const d: Pt = [(end[0] - before[0]) / length, (end[1] - before[1]) / length];
    return [-1, 1].flatMap((side) => {
      const base: Pt = [end[0] - d[1] * side * 10 - d[0] * 4, end[1] + d[0] * side * 10 - d[1] * 4];
      return ribbonPath([base, [base[0] + d[0] * 26, base[1] + d[1] * 26]], 13);
    });
  };
  const ends = { appear: 0.25, settle: [0, -14] as Pt };
  return {
    hold: "rock",
    parts: [
      { path: ribbonPath(back, 30), fill: "shade", contour: true },
      { path: join(fringe(tail1), fringe(tail2)), fill: "fill", contour: true, ...ends },
      { path: ribbonPath(tail1, width), fill: "fill", contour: true, ...ends },
      { path: ribbonPath(tail2, width), fill: "fill", contour: true, ...ends },
      { path: join(stripe(tail1, 0.55, 0.75), stripe(tail2, 0.55, 0.75)), fill: "accent", ...ends },
      { path: ribbonPath(front, 40), fill: "fill", contour: true },
      { path: join(stripe(front, 0.22, 0.34, 40), stripe(front, 0.66, 0.78, 40)), fill: "accent" },
    ],
  };
}

/** An ellipse wound against `ellipsePath`: inside a filled path it cuts a hole (nonzero fill). */
const hole = (cx: number, cy: number, rx: number, ry: number): PathCmd[] => {
  const K = 0.5522847498307936;
  return [
    ["M", cx + rx, cy],
    ["C", cx + rx, cy - ry * K, cx + rx * K, cy - ry, cx, cy - ry],
    ["C", cx - rx * K, cy - ry, cx - rx, cy - ry * K, cx - rx, cy],
    ["C", cx - rx, cy + ry * K, cx - rx * K, cy + ry, cx, cy + ry],
    ["C", cx + rx * K, cy + ry, cx + rx, cy + ry * K, cx + rx, cy],
    ["Z"],
  ];
};

/** The part of the line a → b inside the convex polygon `poly` (any winding), or null. */
function clipToConvex(a: Pt, b: Pt, poly: readonly Pt[]): [Pt, Pt] | null {
  const sign = Math.sign(poly.reduce((sum, p, i) => { const q = poly[(i + 1) % poly.length]!; return sum + p[0] * q[1] - q[0] * p[1]; }, 0));
  let t0 = 0;
  let t1 = 1;
  const d: Pt = [b[0] - a[0], b[1] - a[1]];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!;
    const q = poly[(i + 1) % poly.length]!;
    // Inside is where cross(q − p, x − p) has the polygon's sign.
    const num = sign * ((q[0] - p[0]) * (a[1] - p[1]) - (q[1] - p[1]) * (a[0] - p[0]));
    const den = sign * ((q[0] - p[0]) * d[1] - (q[1] - p[1]) * d[0]);
    if (Math.abs(den) < 1e-9) {
      if (num < 0) return null;
      continue;
    }
    const t = -num / den;
    if (den > 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
  }
  return t1 - t0 > 1e-6 ? [[a[0] + d[0] * t0, a[1] + d[1] * t0], [a[0] + d[0] * t1, a[1] + d[1] * t1]] : null;
}

/** A soft five-point star outline about (cx, cy): sharp tips, rounded valleys. */
const starOutline = (cx: number, cy: number, r: number, deg = 0): OutlinePt[] =>
  Array.from({ length: 10 }, (_, i): OutlinePt => {
    const [x, y] = polar(i % 2 === 0 ? r : r * 0.5, -90 + deg + 36 * i, cx, cy);
    return i % 2 === 0 ? [x, y, true] : [x, y];
  });

function cloud(): Design {
  const puffs = [blob(0, 24, 108, 42, 11, 14, 0.03), blob(-56, -4, 46, 42, 12), blob(6, -30, 56, 54, 13), blob(62, 0, 42, 40, 14)];
  return {
    hold: "bob",
    parts: [
      { outlines: puffs, fill: "fill", contour: true },
      { path: O([[-82, 46], [-30, 56], [30, 56], [82, 46]]), stroke: [8, "shade"] },
      { path: join(O([[-38, 8], [-28, 16], [-18, 8]]), O([[18, 8], [28, 16], [38, 8]])), stroke: [6, "ink"] },
      { path: O([[-8, 26], [0, 32], [8, 26]]), stroke: [5, "ink"] },
      { path: join(ellipsePath(-48, 28, 12, 7), ellipsePath(48, 28, 12, 7)), fill: "accent", appear: 0.45 },
    ],
  };
}

function rainbow(): Design {
  const arc = (radius: number): Pt[] => Array.from({ length: 25 }, (_, i) => polar(radius, 180 + (180 * i) / 24, 0, 30));
  const left = [blob(-96, 40, 26, 20, 31, 10), blob(-72, 26, 28, 26, 32, 10), blob(-46, 42, 26, 19, 33, 10)];
  const right = [blob(48, 44, 24, 18, 34, 10), blob(72, 28, 28, 27, 35, 10), blob(98, 42, 25, 20, 36, 10)];
  return {
    hold: "rock",
    parts: [
      { path: ribbonPath(arc(90), 26), fill: "fill", contour: true },
      { path: ribbonPath(arc(64), 26), fill: "accent", contour: true, appear: 0.2 },
      { path: ribbonPath(arc(38), 26), fill: "light", contour: true, appear: 0.35 },
      { outlines: [...left, ...right], fill: "cream", contour: true },
      { path: join(O([[-90, 30], [-74, 18], [-60, 20]]), O([[58, 22], [72, 16], [86, 22]])), stroke: [6, "light"] },
    ],
  };
}

function donut(): Design {
  const body = join(smoothClosedPath(blob(0, 0, 100, 92, 21, 14, 0.025)), hole(0, -4, 28, 24));
  const icing: OutlinePt[] = Array.from({ length: 18 }, (_, i) => {
    const deg = (360 * i) / 18;
    const below = Math.sin((deg * Math.PI) / 180) > 0.15;
    const k = below ? (i % 2 === 0 ? 1.04 : 0.86) : 1 + 0.02 * wobble(-1, 1, 22)(i);
    const [x, y] = polar(1, deg);
    return [x * 84 * k, y * 76 * k - 8];
  });
  const sprinkle = (deg: number, radius: number, turn: number): PathCmd[] => {
    const [x, y] = polar(radius, deg, 0, -8);
    const [dx, dy] = polar(8, turn);
    return [["M", x - dx, y - dy], ["L", x + dx, y + dy]];
  };
  return {
    hold: "rock",
    parts: [
      { path: body, fill: "fill", contour: true },
      { path: O([[-84, 34], [-66, 62], [-38, 80]]), stroke: [8, "light"] },
      { path: join(smoothClosedPath(icing), hole(0, -4, 38, 34)), fill: "accent", stroke: [LINE, "ink"] },
      { path: join(sprinkle(-150, 58, 30), sprinkle(-40, 60, 110), sprinkle(60, 56, 20)), stroke: [8, "cream"], appear: 0.45 },
      { path: join(sprinkle(-95, 58, -20), sprinkle(10, 60, 70), sprinkle(130, 56, -40)), stroke: [8, "ink"], appear: 0.55 },
    ],
  };
}

function iceCream(): Design {
  const cone: Pt[] = [[-60, 14], [60, 14], [4, 128]];
  const inner: Pt[] = [[-50, 20], [50, 20], [4, 112]];
  const hatch: PathCmd[] = [];
  for (const slope of [1.2, -1.2]) {
    for (let c = -140; c <= 160; c += 24) {
      const segment = clipToConvex([-100, c - slope * -100], [100, c - slope * 100], inner);
      if (segment && Math.hypot(segment[1][0] - segment[0][0], segment[1][1] - segment[0][1]) > 10) hatch.push(["M", ...segment[0]], ["L", ...segment[1]]);
    }
  }
  const lower: OutlinePt[] = [[-72, 6], [-74, -22], [-50, -46], [0, -54], [50, -46], [74, -22], [72, 6], [56, 22], [38, 14], [20, 26], [0, 16], [-20, 26], [-40, 14], [-58, 22]];
  const drip: OutlinePt[] = [[24, 16], [40, 14], [42, 46], [34, 58], [26, 48]];
  const upper = blob(4, -76, 58, 48, 41, 12, 0.04);
  return {
    hold: "rock",
    parts: [
      { path: roundedPolygonPath(cone, 10), fill: "shade", contour: true },
      { path: hatch, stroke: [4, "ink"] },
      { outlines: [lower, drip], fill: "fill", contour: true },
      { outlines: [upper], fill: "accent", contour: true, appear: 0.3, settle: [0, -18] },
      { path: O([[-34, -84], [-26, -104], [-6, -114]]), stroke: [8, "light"], appear: 0.3, settle: [0, -18] },
      { path: O([[-52, -20], [-36, -34]]), stroke: [7, "light"] },
    ],
  };
}

function cookie(): Design {
  const outline: OutlinePt[] = [];
  for (let deg = -180; deg < 180; deg += 20) {
    if (deg > -70 && deg < -10) continue;
    if (deg === 0) {
      // The bite: a concave scallop between -70° and -10°, sharp at both ends.
      const c = polar(100, -40);
      for (const t of [222, 180, 140, 100, 58]) {
        const [x, y] = polar(36, t, c[0], c[1]);
        outline.push(t === 222 || t === 58 ? [x, y, true] : [x, y]);
      }
    }
    outline.push(polar(100 * (1 + 0.035 * wobble(-1, 1, 51)(deg / 20 + 9)), deg));
  }
  const chip = (cx: number, cy: number, deg: number, seed: number) => rotatePoints(blob(cx, cy, 13, 10, seed, 7, 0.12), deg, cx, cy);
  return {
    hold: "still",
    parts: [
      { outlines: [outline], fill: "fill", contour: true },
      { path: O([[-78, 22], [-70, 50], [-50, 70]]), stroke: [8, "light"] },
      { path: join(O([[-14, -70], [-4, -72]]), O([[34, 50], [44, 46]]), O([[-70, -16], [-64, -24]]), O([[0, 6], [10, 8]])), stroke: [LINE, "shade"] },
      { outlines: [chip(-46, -36, 20, 52), chip(12, -50, -30, 53), chip(-22, 32, 60, 54), chip(46, 14, 10, 55), chip(-62, 22, -50, 56)], fill: "accent", contour: true, appear: 0.4 },
      { outlines: [blob(104, -84, 9, 7, 57, 7)], fill: "fill", contour: true, appear: 0.55, pop: [104, -84] },
    ],
  };
}

function cherries(): Design {
  const leaf: OutlinePt[] = [[4, -94, true], [30, -118], [64, -124], [84, -112], [66, -94], [34, -86]];
  const settle = { appear: 0.35, settle: [10, -12] as Pt };
  return {
    hold: "rock",
    tilt: -8,
    parts: [
      { path: join(O([[-44, 14], [-34, -36], [-12, -76], [2, -94]]), O([[40, 26], [34, -30], [18, -72], [4, -94]])), stroke: [8, "cream"], contour: true },
      { outlines: [blob(-46, 54, 46, 44, 61, 12, 0.03), blob(42, 66, 44, 42, 62, 12, 0.03)], fill: "fill", contour: true },
      { path: join(ellipsePath(-64, 38, 9, 12), ellipsePath(24, 50, 8, 11)), fill: "light" },
      { path: join(O([[-56, 16], [-45, 21], [-34, 16]]), O([[32, 28], [41, 33], [50, 28]])), stroke: [LINE, "ink"] },
      { outlines: [leaf], fill: "accent", contour: true, ...settle },
      { path: O([[8, -94], [40, -104], [70, -110]]), stroke: [LINE, "ink"], ...settle },
    ],
  };
}

function book(): Design {
  const cover: OutlinePt[] = [[-118, -56], [-58, -68], [0, -58, true], [58, -68], [118, -56], [122, 62], [58, 54], [0, 68, true], [-58, 54], [-122, 62]];
  const leftPage: OutlinePt[] = [[-106, -64], [-54, -76], [-4, -64, true], [-4, 56, true], [-54, 44], [-108, 52]];
  const rightPage: OutlinePt[] = [[4, -64, true], [54, -76], [106, -64], [108, 52], [54, 44], [4, 56, true]];
  const line = (x1: number, x2: number, y: number, sag: number) => O([[x1, y], [(x1 + x2) / 2, y - sag], [x2, y]]);
  return {
    hold: "still",
    parts: [
      { outlines: [cover], fill: "fill", contour: true },
      { outlines: [leftPage, rightPage], fill: "accent", contour: true },
      { path: O([[0, -60], [0, 58]]), stroke: [LINE, "ink"] },
      { path: join(line(-88, -24, -40, 5), line(-88, -24, -16, 5), line(-88, -40, 8, 5), line(-88, -24, 30, 4)), stroke: [LINE, "ink"], appear: 0.35 },
      { path: join(line(54, 88, -40, 4), line(54, 88, -16, 4), line(54, 80, 8, 4), line(24, 88, 30, 4)), stroke: [LINE, "ink"], appear: 0.45 },
      { outlines: [[[25, -76, true], [39, -76, true], [44, 30], [48, 98, true], [40, 89, true], [32, 100, true], [30, 30]]], fill: "fill", contour: true, appear: 0.3, settle: [0, -14] },
    ],
  };
}

function candle(): Design {
  const flame: OutlinePt[] = [[0, -134, true], [16, -108], [26, -80], [22, -54], [0, -34], [-22, -54], [-26, -80], [-14, -106]];
  const core: OutlinePt[] = [[0, -102, true], [10, -82], [11, -64], [0, -50], [-11, -64], [-10, -82]];
  const drip: OutlinePt[] = [[-42, -28, true], [42, -28, true], [42, -6], [26, -4], [22, 26], [14, 32], [6, 24], [4, -2], [-18, 0], [-24, 14], [-34, 12], [-42, 0]];
  return {
    hold: "still",
    parts: [
      { outlines: [blob(0, 104, 78, 18, 71, 12, 0.02)], fill: "shade", contour: true },
      { path: roundedPolygonPath([[-42, -28], [42, -28], [42, 100], [-42, 100]], 10), fill: "fill", contour: true },
      { path: O([[-28, 30], [-28, 84]]), stroke: [8, "light"] },
      { outlines: [drip], fill: "light", stroke: [LINE, "ink"] },
      { outlines: [flame], fill: "accent", contour: true, appear: 0.3, pop: [0, -80] },
      { outlines: [core], fill: "glow", appear: 0.3, pop: [0, -80] },
      { path: O([[0, -36], [0, -60]]), stroke: [LINE, "ink"], appear: 0.3, pop: [0, -80] },
    ],
  };
}

function moon(): Design {
  // Outer circle r 96 about the origin, cut by a circle of r 84 about (60, 0) through both tips.
  const outer = [-60, -90, -120, -150, 180, 150, 120, 90, 60].map((deg, i, all): OutlinePt => {
    const [x, y] = polar(96, deg);
    return i === 0 || i === all.length - 1 ? [x, y, true] : [x, y];
  });
  const inner = [125, 152, 180, 208, 235].map((deg): OutlinePt => polar(84, deg, 60, 0));
  return {
    hold: "bob",
    parts: [
      { outlines: [[...outer, ...inner]], fill: "fill", contour: true },
      { path: O([polar(80, 200), polar(80, 222), polar(80, 244)]), stroke: [8, "light"] },
      { path: O([[-78, -10], [-63, 0], [-48, -10]]), stroke: [6, "ink"] },
      { path: ellipsePath(-64, 22, 11, 7), fill: "accent", appear: 0.45 },
      { outlines: [starOutline(64, -62, 24, 8), starOutline(86, 34, 16, -12)], fill: "accent", contour: true, appear: 0.45 },
    ],
  };
}

function cactus(): Design {
  const main: OutlinePt[] = [[-30, 40], [-32, -58], [-24, -90], [0, -102], [24, -90], [32, -58], [30, 40]];
  const leftArm: OutlinePt[] = [[-28, 16], [-62, 16], [-80, 2], [-84, -28], [-80, -50], [-66, -58], [-54, -50], [-52, -22], [-28, -20]];
  const rightArm: OutlinePt[] = [[28, -4], [56, -4], [72, -20], [76, -54], [70, -74], [56, -80], [46, -70], [44, -36], [28, -34]];
  const pot: OutlinePt[] = [[-54, 40, true], [54, 40, true], [46, 110], [38, 118], [-38, 118], [-46, 110]];
  const tick = (x: number, y: number, side: number): PathCmd[] => O([[x - 5 * side, y - 5], [x, y], [x - 5 * side, y + 5]]);
  return {
    hold: "rock",
    parts: [
      { outlines: [main, leftArm, rightArm], fill: "fill", contour: true },
      { path: O([[-18, -74], [-20, 20]]), stroke: [7, "light"] },
      { path: join(O([[0, -90], [0, 30]]), O([[-68, -44], [-68, -6]]), O([[60, -66], [60, -28]])), stroke: [4, "shade"] },
      {
        path: join(tick(-18, -50, -1), tick(18, -36, 1), tick(-16, 4, -1), tick(16, 12, 1), tick(-74, -24, -1), tick(64, -50, 1), tick(18, -80, 1)),
        stroke: [LINE, "cream"],
        appear: 0.4,
      },
      { outlines: [pot], fill: "accent", contour: true },
      { path: roundedPolygonPath([[-66, 28], [66, 28], [68, 52], [-68, 52]], 8), fill: "accent", contour: true },
      { path: join(ellipsePath(-18, 80, 5, 6), ellipsePath(18, 80, 5, 6)), fill: "ink" },
      { path: O([[-8, 92], [0, 97], [8, 92]]), stroke: [LINE, "ink"] },
    ],
  };
}

/** A plump heart outline about (cx, cy), `size` units from its centre to its lobes' sides. */
const heartOutline = (cx: number, cy: number, size: number): OutlinePt[] =>
  ([[0, 0.92, true], [-0.62, 0.36], [-0.98, -0.12], [-0.86, -0.62], [-0.44, -0.8], [0, -0.44, true], [0.44, -0.8], [0.86, -0.62], [0.98, -0.12], [0.62, 0.36]] as const).map(
    (p): OutlinePt => (p.length === 3 ? [cx + p[0] * size, cy + p[1] * size, true] : [cx + p[0] * size, cy + p[1] * size]),
  );

function teapot(): Design {
  const body: OutlinePt[] = [[-66, -34], [-32, -44], [4, -46], [38, -42], [70, -30], [86, 0], [84, 40], [64, 70], [30, 84], [-28, 86], [-62, 72], [-84, 42], [-88, 4]];
  const spout = ribbonPath(smoothPolyline([[-64, 40], [-92, 30], [-104, 6], [-110, -20]], 8), (t) => 30 - 12 * t);
  const handle = ribbonPath(smoothPolyline([[62, -18], [94, -22], [110, 8], [100, 42], [68, 52]], 8), 18);
  const lid: OutlinePt[] = [[-44, -40, true], [-38, -58], [-18, -70], [18, -70], [38, -58], [44, -40, true]];
  const rim = roundedPolygonPath([[-58, -48], [56, -50], [60, -34], [-60, -32]], 7);
  return {
    hold: "still",
    parts: [
      { path: handle, fill: "fill", contour: true },
      { path: spout, fill: "fill", contour: true },
      { outlines: [body], fill: "fill", contour: true },
      { path: O([[-60, -8], [-66, 18], [-58, 44]]), stroke: [8, "light"] },
      { outlines: [heartOutline(14, 26, 22)], fill: "accent", contour: true, appear: 0.4 },
      { outlines: [lid], fill: "shade", contour: true },
      { path: rim, fill: "fill", contour: true },
      { outlines: [blob(0, -82, 12, 11, 81, 8)], fill: "accent", contour: true, appear: 0.3, pop: [0, -82] },
      { path: O([[-108, -40], [-98, -58], [-112, -78], [-102, -98]]), stroke: [7, "light"], contour: true, appear: 0.35, wipe: [-32, -106] },
    ],
  };
}

function strawberry(): Design {
  const body: OutlinePt[] = [[-74, -50], [-38, -64], [0, -60], [38, -64], [74, -50], [88, -14], [78, 26], [52, 64], [20, 94], [0, 102], [-20, 94], [-52, 64], [-78, 26], [-88, -14]];
  const crown: OutlinePt[] = [
    [0, -72], [14, -84], [36, -84, true], [30, -70], [58, -70], [72, -52, true], [44, -52], [26, -46], [18, -28, true], [4, -46],
    [-6, -46], [-18, -28, true], [-28, -48], [-46, -52], [-72, -54, true], [-56, -70], [-30, -72], [-38, -86, true], [-14, -84],
  ];
  const seed = (x: number, y: number, deg: number): PathCmd[] => {
    const [dx, dy] = polar(4, deg);
    return [["M", x - dx, y - dy], ["L", x + dx, y + dy]];
  };
  const seeds = join(seed(-46, -22, 70), seed(-6, -26, 100), seed(36, -24, 110), seed(-58, 14, 60), seed(-22, 10, 80), seed(18, 8, 100), seed(56, 10, 120), seed(-36, 46, 70), seed(2, 44, 90), seed(36, 48, 110), seed(-14, 76, 80), seed(16, 76, 100));
  return {
    hold: "rock",
    parts: [
      { outlines: [body], fill: "fill", contour: true },
      { path: O([[-64, -30], [-66, -4], [-58, 20]]), stroke: [9, "light"] },
      { path: seeds, stroke: [6, "ink"], appear: 0.4 },
      { path: O([[0, -74], [2, -94], [14, -106]]), stroke: [9, "accent"], contour: true, appear: 0.25, settle: [0, -12] },
      { outlines: [crown], fill: "accent", contour: true, appear: 0.25, settle: [0, -12] },
    ],
  };
}

function cupcake(): Design {
  const wrapper = roundedPolygonPath([[-64, 22], [64, 22], [50, 98], [-50, 98]], 9);
  const ribs = join(...[-40, -20, 0, 20, 40].map((x) => O([[x, 30], [x * 0.8, 90]])));
  const lower: OutlinePt[] = [[-82, 30], [-90, 6], [-74, -14], [-40, -24], [0, -28], [40, -24], [74, -14], [90, 6], [82, 30], [58, 36], [30, 30], [0, 36], [-30, 30], [-58, 36]];
  const middle: OutlinePt[] = [[-66, -6], [-68, -30], [-44, -48], [0, -54], [44, -48], [68, -30], [66, -6], [30, 0], [-30, 0]];
  const top: OutlinePt[] = [[-42, -44], [-34, -66], [-12, -78], [6, -98, true], [16, -80], [38, -68], [44, -46], [16, -38], [-18, -38]];
  const pop = { appear: 0.45, settle: [0, -14] as Pt };
  return {
    hold: "rock",
    parts: [
      { path: wrapper, fill: "glow", contour: true },
      { path: ribs, stroke: [LINE, "ink"] },
      // The middle ring of the swirl sits behind the bottom ring and the tip, so the three read as one piped swirl.
      { outlines: [middle], fill: "fill", contour: true },
      { outlines: [lower, top], fill: "fill", contour: true },
      { path: join(O([[-64, 4], [-50, -8]]), O([[-28, -50], [-14, -60]])), stroke: [7, "shade"], appear: 0.3 },
      { path: O([[10, -112], [16, -128], [30, -136]]), stroke: [7, "cream"], contour: true, ...pop },
      { outlines: [blob(8, -106, 21, 20, 91, 10)], fill: "accent", contour: true, ...pop },
    ],
  };
}

function envelope(): Design {
  const body: OutlinePt[] = [[-112, -66, true], [110, -70, true], [114, 66, true], [-110, 70, true]];
  const flap: OutlinePt[] = [[-112, -66, true], [110, -70, true], [2, 16, true]];
  return {
    hold: "still",
    parts: [
      { outlines: [body], fill: "fill", contour: true },
      { path: join(O([[-108, 66], [-28, 4]]), O([[110, 62], [30, 2]])), stroke: [LINE, "ink"] },
      { outlines: [flap], fill: "light", stroke: [LINE, "ink"], appear: 0.25 },
      { outlines: [heartOutline(2, 14, 26)], fill: "accent", contour: true, appear: 0.45, pop: [2, 14] },
      { path: O([[-8, 4], [-4, 0]]), stroke: [6, "glow"], appear: 0.45, pop: [2, 14] },
    ],
  };
}

function balloon(): Design {
  const body: OutlinePt[] = [[0, -112], [40, -104], [68, -78], [78, -40], [70, 0], [46, 32], [16, 50], [0, 54, true], [-16, 50], [-46, 32], [-70, 0], [-78, -40], [-68, -78], [-40, -104]];
  const knot: OutlinePt[] = [[0, 48, true], [15, 68, true], [-15, 68, true]];
  return {
    hold: "bob",
    parts: [
      { path: O([[0, 66], [9, 84], [-6, 100], [7, 116], [0, 128]]), stroke: [6, "cream"], contour: true, appear: 0.3 },
      { outlines: [body], fill: "fill", contour: true },
      { path: O([[-46, -74], [-56, -50], [-54, -28]]), stroke: [9, "light"] },
      { path: O([[-34, -94], [-26, -99]]), stroke: [8, "light"] },
      { outlines: [knot], fill: "accent", contour: true },
    ],
  };
}

const DESIGNS: Readonly<Record<string, () => Design>> = {
  "doodle-cozy-warm-mug": warmMug,
  "doodle-cozy-sun": sun,
  "doodle-cozy-sprout": sprout,
  "doodle-cozy-raindrop": raindrop,
  "doodle-cozy-mushroom": mushroom,
  "doodle-cozy-pie": pie,
  "doodle-cozy-leaf": leaf,
  "doodle-cozy-acorn": acorn,
  "doodle-cozy-pumpkin": pumpkin,
  "doodle-cozy-scarf": scarf,
  "doodle-cozy-cloud": cloud,
  "doodle-cozy-rainbow": rainbow,
  "doodle-cozy-donut": donut,
  "doodle-cozy-ice-cream": iceCream,
  "doodle-cozy-cookie": cookie,
  "doodle-cozy-cherries": cherries,
  "doodle-cozy-book": book,
  "doodle-cozy-candle": candle,
  "doodle-cozy-moon": moon,
  "doodle-cozy-cactus": cactus,
  "doodle-cozy-teapot": teapot,
  "doodle-cozy-strawberry": strawberry,
  "doodle-cozy-cupcake": cupcake,
  "doodle-cozy-envelope": envelope,
  "doodle-cozy-balloon": balloon,
};

const designs = new Map<string, Design>();
/** The design of `variant` (built once). */
export function cozyDesign(variant: string): Design {
  const key = DESIGNS[variant] ? variant : "doodle-cozy-warm-mug";
  let design = designs.get(key);
  if (!design) {
    design = DESIGNS[key]!();
    if (design.hold !== "still" && design.parts.some((part) => part.pop)) throw new Error(`${key}: a moving icon keeps one pivot, so no part pops about its own`);
    designs.set(key, design);
  }
  return design;
}

function build(input: GraphicBuildInput): GraphicBuildResult {
  const design = cozyDesign(input.variant);
  const ph = decorativePhases(input.fromMs, input.toMs);
  const u = input.u;
  const { fill, accent, ink } = input.colours as Record<"fill" | "accent" | "ink", string>;
  const colours: Readonly<Record<Role, string>> = { fill, accent, ink, light: mixColour(fill, "#FFFFFF", 0.5), shade: mixColour(fill, ink, 0.22), cream: mixColour(fill, "#FFFFFF", 0.78), stem: mixColour(accent, ink, 0.3), glow: mixColour(accent, "#FFFFFF", 0.6) };
  const px = input.centerPx.x;
  const py = input.centerPx.y;
  const local = (path: readonly PathCmd[]) => transformPath(path, { scale: u });

  // The soft landing: from 12 u above at 0.88, overshooting to 1.03; the outro shrinks it to 0.8 and takes it off.
  const startMs = introAt(ph, 0.04);
  const endMs = outroAt(ph, 0.86);
  const scale: Frames = [[startMs, 0.88], [introAt(ph, 0.6), 1.03, "out"], [ph.introEnd, 1, "inOut"], [ph.outroStart, 1], [endMs, 0.8, "in"]];
  const track: Track = {
    x: [[startMs, px]],
    y: [[startMs, py - 12 * u], [introAt(ph, 0.7), py, "out"]],
    sx: scale,
    sy: scale,
    ...(design.tilt ? { rz: [[startMs, design.tilt], [introAt(ph, 0.7), 0, "out"]] as Frames } : {}),
  };

  const pieces: ShapePiece[] = [];
  design.parts.forEach((part, index) => {
    const shape = (id: string, path: readonly PathCmd[], paint: Pick<ShapePiece, "fill" | "stroke">): void => {
      const piece: ShapePiece = { kind: "shape", id, z: pieces.length, fromMs: startMs, toMs: endMs, track, path: local(path), ...paint };
      let timed = timePart(piece, part, ph, u);
      if (part.wipe) {
        // Rises with the icon's rest position; past the drawing it stays open, so the hold's rock never meets it.
        const appearMs = timed.fromMs;
        const far = 400 * u;
        timed = {
          ...timed,
          clip: { x1: [[appearMs, px - far]], x2: [[appearMs, px + far]], y2: [[appearMs, py + far]], y1: [[appearMs, py + part.wipe[0] * u], [introAt(ph, 0.96), py + part.wipe[1] * u, "inOut"]] },
        };
      }
      pieces.push(timed);
    };
    const path = part.outlines ? join(...part.outlines.map((outline) => smoothClosedPath(outline))) : part.path!;
    if (part.contour) {
      const contour = part.outlines
        ? join(...part.outlines.map((outline, k) => smoothClosedPath(outsetOutline(outline, wobble(CONTOUR[0], CONTOUR[1], index * 7 + k)))))
        : part.path!;
      const edged = !part.outlines && !part.fill && part.stroke;
      shape(
        `p${index}:ink`,
        contour,
        edged
          ? { stroke: { widthPx: (edged[0] + 2 * STROKE_EDGE) * u, colour: ink } }
          : { fill: { colour: ink }, ...(part.outlines ? {} : { stroke: { widthPx: 2 * PATH_CONTOUR * u, colour: ink } }) },
      );
    }
    shape(`p${index}`, path, {
      ...(part.fill ? { fill: { colour: colours[part.fill] } } : {}),
      ...(part.stroke ? { stroke: { widthPx: part.stroke[0] * u, colour: colours[part.stroke[1]] } } : {}),
    });
  });
  const box = restBox(pieces, input.measure, ph, input.centerPx);
  if (design.hold === "still") return { pieces, box };
  const holding = pieces.filter((piece) => piece.toMs > ph.introEnd);
  const motion = design.hold === "rock" ? ({ kind: "rock", degrees: ROCK_DEGREES } as const) : ({ kind: "bob", restHeight: (BOB_UNITS * u) / HOLD_MOTION_LIMITS.bobShare } as const);
  const moved = new Map(withHoldMotion(holding, motion, ph).map((piece) => [piece.id, piece]));
  const out: Piece[] = pieces.map((piece) => moved.get(piece.id) ?? piece);
  return { pieces: out, box };
}

export const doodleCozyProgram: GraphicProgram = { family: "doodle-cozy", build };
