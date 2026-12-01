import { type PathCmd, type Piece, polygonPath, type ShapePiece } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import { type CubicSection, flattenCubics, moveTrack, type PathPoint, polylineLength, polylineSlice, popOpaque, restBox, shrinkOpaque } from "../kit";
import { decorativePhases, withHoldMotion } from "../kit/hold-motion";
import { introAt, outroAt, type Phases } from "../kit/phases";

/**
 * doodle-chalk: small chalk-style marks and accents (doodles catalogue §2). Every mark is a few authored strokes plus one
 * small accent, ink and accent colours, no text.
 *
 * The chalk look is authored geometry, never texture: each stroke is a filled ribbon around its centreline whose width
 * wanders (two slow sines), thins towards its ends, ends in a slanted broken cut, and may carry a few opaque gaps (holes) and
 * a lengthwise split where the chalk skipped. No blur, no particles, no runtime randomness (a fixed integer hash).
 *
 * Motion (recipe K): the steps arrive one after another 40–70 ms apart, the tiny accent last. A drawn stroke appears in a few
 * opaque chunks in drawing order (`chunks` per leg, at most 24 per stroke); a glint or a dot pops by scale about its own centre.
 * The hold is still, except the two templates that declare decorative hold motion: the sparkle trio twinkles its glints and
 * dots, the thought cloud bobs (`kit/hold-motion.ts`). The outro takes the steps off in reverse, each stroke un-drawing from its
 * last chunk. Every piece is opaque, so overlapping strokes never stack translucency.
 *
 * Geometry is in design units about the mark's centre (1 u = 1 px on a 1080-wide canvas at scale 1), y down.
 */

type Role = "ink" | "accent";

/** One drawn leg: a centreline in units. Legs that meet end to start join; others start a new run. */
interface Leg {
  readonly pts: readonly PathPoint[];
  /** Opaque chunks this leg appears in (default 1). */
  readonly chunks?: number;
  /** Opaque gaps, as fractions of the leg's length. */
  readonly gaps?: readonly number[];
  /** A lengthwise split between these fractions of the leg. */
  readonly split?: readonly [number, number];
}

interface Stroke {
  readonly kind: "stroke";
  readonly role: Role;
  /** Base width, units. */
  readonly width: number;
  readonly legs: readonly Leg[];
  readonly seed: number;
  /** Pops whole by scale about its own centre (a glint) instead of drawing on. */
  readonly pop?: boolean;
  /** Twinkles during the hold, its dip starting this many ms into each cycle (pops only). */
  readonly twinkle?: number;
}

interface Dot {
  readonly kind: "dot";
  readonly role: Role;
  readonly at: PathPoint;
  readonly r: number;
  readonly seed: number;
  readonly twinkle?: number;
}

type Mark = Stroke | Dot;

interface Design {
  /** In arrival order; each step's marks arrive together. */
  readonly steps: readonly (readonly Mark[])[];
  readonly hold: "still" | "twinkle" | "bob";
}

// ─── Authoring helpers (units) ───────────────────────────────────────────────

const seg = (a: PathPoint, b: PathPoint, extra: Omit<Leg, "pts"> = {}): Leg => ({ pts: [a, b], ...extra });
const curve = (start: PathPoint, sections: readonly CubicSection[], extra: Omit<Leg, "pts"> = {}): Leg => ({ pts: flattenCubics(start, sections, 14), ...extra });
const rad = (deg: number) => (deg * Math.PI) / 180;
const polar = (cx: number, cy: number, r: number, deg: number): PathPoint => [cx + Math.cos(rad(deg)) * r, cy + Math.sin(rad(deg)) * r];

/** An arc from `a0` to `a1` degrees (clockwise on screen), radius `r(angle)`. */
function arc(cx: number, cy: number, r: (deg: number) => number, a0: number, a1: number, extra: Omit<Leg, "pts"> = {}): Leg {
  const steps = Math.max(8, Math.round(Math.abs(a1 - a0) / 8));
  return { pts: Array.from({ length: steps + 1 }, (_, index) => polar(cx, cy, r(a0 + ((a1 - a0) * index) / steps), a0 + ((a1 - a0) * index) / steps)), ...extra };
}

/** A bump from `a` to `b` bulging `bulge` units outward of a clockwise outline. */
function bump(a: PathPoint, b: PathPoint, bulge: number): Leg {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const out: PathPoint = [(b[1] - a[1]) / length, -(b[0] - a[0]) / length];
  const control: PathPoint = [(a[0] + b[0]) / 2 + out[0] * 2 * bulge, (a[1] + b[1]) / 2 + out[1] * 2 * bulge];
  const pts = Array.from({ length: 15 }, (_, index): PathPoint => {
    const t = index / 14;
    const s = 1 - t;
    return [s * s * a[0] + 2 * s * t * control[0] + t * t * b[0], s * s * a[1] + 2 * s * t * control[1] + t * t * b[1]];
  });
  return { pts };
}

/** A hollow four-point glint: concave sides from tip to tip, crossing at the tips. */
function glint(cx: number, cy: number, w: number, h: number, width: number, seed: number, twinkle: number, role: Role = "ink"): Stroke {
  const tips: PathPoint[] = [[cx, cy - h / 2], [cx + w / 2, cy], [cx, cy + h / 2], [cx - w / 2, cy]];
  const pull = (p: PathPoint): PathPoint => [p[0] + (cx - p[0]) * 0.5, p[1] + (cy - p[1]) * 0.5];
  const legs = tips.map((tip, index) => {
    const next = tips[(index + 1) % 4]!;
    return curve(tip, [[pull(tip), pull(next), next]]);
  });
  return { kind: "stroke", role, width, legs, seed, pop: true, twinkle };
}

// ─── The ten marks ──────────────────────────────────────────────────────────

const STAR_RADII = [88, 38, 80, 36, 92, 40, 78, 37, 86, 39];
const starVertex = (index: number): PathPoint => polar(-10, 6, STAR_RADII[index % 10]!, -90 - 12 + index * 36);
const BURST_RAYS = [
  { deg: -88, inner: 68, outer: 114 },
  { deg: -40, inner: 66, outer: 100 },
  { deg: 4, inner: 70, outer: 118 },
  { deg: 47, inner: 66, outer: 104 },
  { deg: 92, inner: 68, outer: 112 },
  { deg: 138, inner: 66, outer: 98 },
  { deg: 182, inner: 70, outer: 116 },
  { deg: 226, inner: 66, outer: 102 },
];
const ray = (index: number, role: Role): Stroke => {
  const { deg, inner, outer } = BURST_RAYS[index]!;
  return { kind: "stroke", role, width: role === "accent" ? 11 : 12, legs: [seg(polar(0, 0, inner, deg), polar(0, 0, outer, deg))], seed: 60 + index };
};
const IMPACT_RAYS = [
  { deg: -162, inner: 46, outer: 118 },
  { deg: -126, inner: 40, outer: 128 },
  { deg: -90, inner: 38, outer: 140 },
  { deg: -54, inner: 42, outer: 122 },
  { deg: -18, inner: 46, outer: 112 },
];
const impactRay = (index: number): Stroke => {
  const { deg, inner, outer } = IMPACT_RAYS[index]!;
  return { kind: "stroke", role: "ink", width: index === 2 ? 14 : 12, legs: [seg(polar(0, 52, inner, deg), polar(0, 52, outer, deg), index === 2 ? { chunks: 2, split: [0.45, 0.7] } : {})], seed: 30 + index };
};
const CLOUD: readonly PathPoint[] = [[-60, 32], [-102, 0], [-74, -50], [-8, -72], [60, -58], [102, -12], [70, 32], [-36, 38]];
const CLOUD_BULGE = [18, 18, 20, 20, 18, 16, 9];

const DESIGNS: Readonly<Record<string, Design>> = {
  "doodle-chalk-tiny-crown": {
    hold: "still",
    steps: [
      [
        {
          kind: "stroke",
          role: "ink",
          width: 13,
          seed: 1,
          legs: [
            seg([-104, 40], [-80, -38], { split: [0.3, 0.62] }),
            seg([-80, -38], [-44, 10]),
            seg([-44, 10], [-2, -62]),
            seg([-2, -62], [40, 8], { gaps: [0.55] }),
            seg([40, 8], [82, -46]),
            seg([82, -46], [104, 38]),
          ],
        },
      ],
      [{ kind: "stroke", role: "ink", width: 14, seed: 2, legs: [curve([-114, 50], [[[-50, 58], [50, 56], [112, 44]]], { chunks: 2, gaps: [0.7] })] }],
      [{ kind: "stroke", role: "accent", width: 8, seed: 3, pop: true, legs: [seg([108, -92], [108, -56]), seg([90, -74], [126, -74])] }],
    ],
  },
  "doodle-chalk-sparkle-trio": {
    hold: "twinkle",
    steps: [
      [glint(-28, 12, 104, 132, 11, 4, 40)],
      [glint(58, -58, 62, 78, 9, 5, 120)],
      [glint(72, 62, 40, 50, 8, 6, 200)],
      [
        { kind: "dot", role: "accent", at: [-92, -62], r: 8, seed: 7, twinkle: 80 },
        { kind: "dot", role: "accent", at: [6, 94], r: 6, seed: 8, twinkle: 160 },
      ],
    ],
  },
  "doodle-chalk-bolt": {
    hold: "still",
    steps: [
      [
        {
          kind: "stroke",
          role: "ink",
          width: 12,
          seed: 10,
          legs: [seg([-22, -104], [44, -104]), seg([44, -104], [8, -22]), seg([8, -22], [50, -22]), seg([50, -22], [-34, 108], { chunks: 2, gaps: [0.42] })],
        },
      ],
      [{ kind: "stroke", role: "ink", width: 12, seed: 11, legs: [seg([-22, -104], [-46, 8], { split: [0.35, 0.65] }), seg([-46, 8], [-6, 8]), seg([-6, 8], [-34, 108])] }],
      [
        { kind: "stroke", role: "accent", width: 9, seed: 12, legs: [seg([64, -66], [86, -82])] },
        { kind: "stroke", role: "accent", width: 9, seed: 13, legs: [seg([-58, 52], [-80, 64])] },
      ],
    ],
  },
  "doodle-chalk-impact-rays": {
    hold: "still",
    steps: [[impactRay(2)], [impactRay(1), impactRay(3)], [impactRay(0), impactRay(4)], [{ kind: "dot", role: "accent", at: [0, 52], r: 8, seed: 36 }]],
  },
  "doodle-chalk-cloud": {
    hold: "bob",
    steps: [
      [{ kind: "stroke", role: "ink", width: 11, seed: 40, legs: CLOUD.slice(0, -1).map((point, index) => ({ ...bump(point, CLOUD[index + 1]!, CLOUD_BULGE[index]!), ...(index === 3 ? { gaps: [0.5] } : {}) })) }],
      [{ kind: "stroke", role: "ink", width: 9, seed: 41, legs: [arc(-86, 64, () => 13, 170, 470)] }],
      [{ kind: "stroke", role: "ink", width: 8, seed: 42, legs: [arc(-112, 88, () => 7, 60, 380)] }],
      [{ kind: "stroke", role: "accent", width: 9, seed: 43, legs: [curve([-34, -18], [[[-12, -28], [14, -10], [36, -20]]])] }],
    ],
  },
  "doodle-chalk-heart": {
    hold: "still",
    steps: [
      [{ kind: "stroke", role: "ink", width: 13, seed: 50, legs: [curve([-4, -38], [[[-28, -82], [-96, -66], [-86, -14]], [[-78, 26], [-34, 52], [10, 80]]], { chunks: 3, gaps: [0.36] })] }],
      [{ kind: "stroke", role: "ink", width: 13, seed: 51, legs: [curve([-4, -38], [[[18, -80], [84, -74], [80, -22]], [[76, 18], [44, 46], [2, 84]]], { chunks: 3, split: [0.5, 0.74] })] }],
      [{ kind: "stroke", role: "accent", width: 8, seed: 52, legs: [seg([84, -76], [100, -52])] }],
    ],
  },
  "doodle-chalk-check": {
    hold: "still",
    steps: [
      [{ kind: "stroke", role: "ink", width: 15, seed: 55, legs: [seg([-82, -2], [-34, 56]), seg([-34, 56], [86, -74], { chunks: 3, gaps: [0.62], split: [0.18, 0.4] })] }],
      [{ kind: "stroke", role: "accent", width: 9, seed: 56, legs: [seg([30, -66], [60, -98])] }],
    ],
  },
  "doodle-chalk-cross": {
    hold: "still",
    steps: [
      [{ kind: "stroke", role: "ink", width: 15, seed: 57, legs: [seg([-64, -70], [62, 64], { chunks: 2, split: [0.25, 0.55] })] }],
      [{ kind: "stroke", role: "ink", width: 14, seed: 58, legs: [seg([58, -60], [-60, 58], { chunks: 2, gaps: [0.62] })] }],
      [{ kind: "stroke", role: "accent", width: 8, seed: 59, legs: [seg([-22, 94], [14, 84])] }],
    ],
  },
  "doodle-chalk-star": {
    hold: "still",
    steps: [
      [
        {
          kind: "stroke",
          role: "ink",
          width: 11,
          seed: 45,
          legs: Array.from({ length: 10 }, (_, index) => {
            const from = starVertex(index);
            const to = starVertex(index + 1);
            // Open: the last side stops short of the first point.
            const end: PathPoint = index === 9 ? [from[0] + (to[0] - from[0]) * 0.78, from[1] + (to[1] - from[1]) * 0.78] : to;
            return seg(from, end, index === 4 ? { gaps: [0.5] } : {});
          }),
        },
      ],
      [{ kind: "stroke", role: "accent", width: 8, seed: 46, legs: [arc(-10, 6, () => 108, -30, 20)] }],
    ],
  },
  "doodle-chalk-burst-ring": {
    hold: "still",
    steps: [
      [{ kind: "stroke", role: "ink", width: 12, seed: 47, legs: [arc(0, 0, (deg) => 46 + 4 * Math.sin(rad(2 * deg) + 1), -70, 262, { chunks: 4, gaps: [0.58] })] }],
      [ray(0, "ink"), ray(4, "ink")],
      [ray(2, "ink"), ray(6, "ink")],
      [ray(3, "ink"), ray(7, "ink")],
      [ray(1, "accent"), ray(5, "accent")],
    ],
  },
};

// ─── Chalk ribbons ──────────────────────────────────────────────────────────

/** A fixed integer hash in [0, 1). */
function hash(seed: number, index: number): number {
  let h = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(index + 1, 0xc2b2ae35);
  h ^= h >>> 13;
  h = Math.imul(h, 0x27d4eb2f);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Edge grain: each edge's offset varies by this share (±half). */
const ROUGH = 0.3;

const smooth = (x: number) => x * x * (3 - 2 * x);
const near = (a: PathPoint, b: PathPoint) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.5;

/** `points` with extra points so no step is longer than `step`. */
function densify(points: readonly PathPoint[], step: number): PathPoint[] {
  const out: PathPoint[] = [points[0]!];
  for (let index = 1; index < points.length; index++) {
    const a = points[index - 1]!;
    const b = points[index]!;
    const count = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let k = 1; k <= count; k++) out.push([a[0] + ((b[0] - a[0]) * k) / count, a[1] + ((b[1] - a[1]) * k) / count]);
  }
  return out;
}

interface RibbonEnd {
  /** Straight extension past this end along its tangent, px (a joint's overlap). */
  readonly extend: number;
  /** A slanted broken cut: the edges' offsets along the tangent, as shares of the width; null for a square end. */
  readonly slant: number | null;
}

/**
 * The filled outline of a ribbon around `pts` (px), `widths[i]` across at each point, between offsets `inner`..`outer` shares
 * of the width from the centreline (−0.5..0.5 for the whole ribbon, a band for one side of a split).
 */
function ribbonPolygon(
  pts: readonly PathPoint[],
  widths: readonly number[],
  rough: readonly (readonly [number, number])[],
  start: RibbonEnd,
  end: RibbonEnd,
  inner: number,
  outer: number,
): PathCmd[] {
  const count = pts.length;
  if (count < 2) return [];
  const tangent = (index: number): PathPoint => {
    const a = pts[Math.max(0, index - 1)]!;
    const b = pts[Math.min(count - 1, index + 1)]!;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
  };
  const left: PathPoint[] = [];
  const right: PathPoint[] = [];
  const edge = (p: PathPoint, t: PathPoint, index: number, alongLeft: number, alongRight: number) => {
    const n: PathPoint = [-t[1], t[0]];
    const w = widths[index]!;
    const [roughOuter, roughInner] = rough[index]!;
    left.push([p[0] + n[0] * w * outer * roughOuter + t[0] * alongLeft * w, p[1] + n[1] * w * outer * roughOuter + t[1] * alongLeft * w]);
    right.push([p[0] + n[0] * w * inner * roughInner + t[0] * alongRight * w, p[1] + n[1] * w * inner * roughInner + t[1] * alongRight * w]);
  };
  const t0 = tangent(0);
  const tn = tangent(count - 1);
  const s0 = start.slant ?? 0;
  const sn = end.slant ?? 0;
  edge([pts[0]![0] - t0[0] * start.extend, pts[0]![1] - t0[1] * start.extend], t0, 0, s0, -s0);
  for (let index = 1; index < count - 1; index++) edge(pts[index]!, tangent(index), index, 0, 0);
  edge([pts[count - 1]![0] + tn[0] * end.extend, pts[count - 1]![1] + tn[1] * end.extend], tn, count - 1, sn, -sn);
  return polygonPath([...left, ...right.reverse()]);
}

/**
 * A stroke's chunks as compound paths in px about `origin` (units), drawing order. A run of joined legs thins towards its two
 * ends and towards each gap; its width wanders along it. Joints overlap by a straight extension; abutting chunks overlap
 * by a pixel, so no seam shows between opaque pieces.
 */
function strokeChunks(stroke: Stroke, u: number, origin: PathPoint): PathCmd[][] {
  const W = stroke.width * u;
  const legs = stroke.legs.map((leg) => {
    const pts = densify(leg.pts.map(([x, y]): PathPoint => [(x - origin[0]) * u, (y - origin[1]) * u]), 3 * u);
    return { leg, pts, length: polylineLength(pts) };
  });
  // Runs: consecutive joined legs. A closed run's last leg joins its first.
  const joinsPrevious = legs.map((_, index) => index > 0 && near(stroke.legs[index - 1]!.pts.at(-1)!, stroke.legs[index]!.pts[0]!));
  const runStart: number[] = [];
  const runOf: number[] = [];
  legs.forEach((_, index) => {
    if (!joinsPrevious[index]) runStart.push(index);
    runOf.push(runStart.length - 1);
  });
  const runLegs = (run: number) => legs.map((_, index) => index).filter((index) => runOf[index] === run);
  const closed = (run: number) => {
    const members = runLegs(run);
    return members.length > 1 && near(stroke.legs[members.at(-1)!]!.pts.at(-1)!, stroke.legs[members[0]!]!.pts[0]!);
  };
  // Each leg's offset along its run, and each run's length.
  const offset: number[] = [];
  const runLength: number[] = [];
  legs.forEach((leg, index) => {
    const run = runOf[index]!;
    offset.push(runLength[run] ?? 0);
    runLength[run] = (runLength[run] ?? 0) + leg.length;
  });
  const gapHalf = 0.32 * W;
  const gapsOf = (index: number) => (legs[index]!.leg.gaps ?? []).map((fraction) => fraction * legs[index]!.length);
  // Gap edges along the run, for the thinning near them.
  const runGaps = (run: number) => runLegs(run).flatMap((index) => gapsOf(index).map((at) => offset[index]! + at));
  const widthAt = (index: number, along: number) => {
    const run = runOf[index]!;
    const s = offset[index]! + along;
    const ends = closed(run) ? Number.POSITIVE_INFINITY : Math.min(s, runLength[run]! - s);
    let factor = 0.55 + 0.45 * smooth(Math.min(1, Math.max(0, ends) / (1.6 * W)));
    for (const gap of runGaps(run)) factor *= 0.78 + 0.22 * smooth(Math.min(1, Math.max(0, Math.abs(s - gap) - gapHalf) / (1.2 * W)));
    const wobble = 1 + 0.13 * Math.sin(s / (2.1 * W) + stroke.seed) + 0.07 * Math.sin(s / (0.83 * W) + stroke.seed * 1.7);
    return W * factor * wobble;
  };
  let cut = 0;
  const slant = () => (hash(stroke.seed, cut++) - 0.5) * 0.7;
  const chunks: PathCmd[][] = [];
  legs.forEach(({ leg, pts, length }, index) => {
    const run = runOf[index]!;
    const members = runLegs(run);
    const first = members[0] === index;
    const last = members.at(-1) === index;
    const joinStart = !first || closed(run);
    const joinEnd = !last || closed(run);
    const count = Math.max(1, Math.round(leg.chunks ?? 1));
    const gaps = gapsOf(index).map((at) => [at - gapHalf, at + gapHalf] as const);
    const split = leg.split ? ([leg.split[0] * length, leg.split[1] * length] as const) : null;
    for (let chunk = 0; chunk < count; chunk++) {
      const from = (length * chunk) / count;
      const to = (length * (chunk + 1)) / count;
      // The chunk's spans between gaps.
      let spans: { a: number; b: number; capA: boolean; capB: boolean }[] = [{ a: from, b: to, capA: chunk === 0 && !joinStart, capB: chunk === count - 1 && !joinEnd }];
      for (const [g0, g1] of gaps) {
        spans = spans.flatMap((span) => {
          if (g1 <= span.a || g0 >= span.b) return [span];
          const out: typeof spans = [];
          if (g0 > span.a) out.push({ a: span.a, b: g0, capA: span.capA, capB: true });
          if (g1 < span.b) out.push({ a: g1, b: span.b, capA: true, capB: span.capB });
          return out;
        });
      }
      const path: PathCmd[] = [];
      for (const span of spans) {
        const atStart = span.a <= 1e-6;
        const atEnd = span.b >= length - 1e-6;
        const startEnd: RibbonEnd = { extend: atStart && joinStart ? 0.4 * W : 0, slant: span.capA ? slant() : null };
        // A chunk boundary inside the leg overlaps the next chunk by a pixel.
        const endEnd: RibbonEnd = { extend: atEnd && joinEnd ? 0.4 * W : !atEnd && !span.capB ? 1 : 0, slant: span.capB ? slant() : null };
        const sections = split && split[1] > span.a && split[0] < span.b
          ? [
              ...(split[0] > span.a ? [{ a: span.a, b: split[0], split: false }] : []),
              { a: Math.max(span.a, split[0]), b: Math.min(span.b, split[1]), split: true },
              ...(split[1] < span.b ? [{ a: split[1], b: span.b, split: false }] : []),
            ]
          : [{ a: span.a, b: span.b, split: false }];
        sections.forEach((section, at) => {
          const slice = polylineSlice(pts, section.a, section.b);
          let walked = section.a;
          const along = slice.map((point, k) => {
            if (k > 0) walked += Math.hypot(point[0] - slice[k - 1]![0], point[1] - slice[k - 1]![1]);
            return walked;
          });
          const widths = along.map((s) => widthAt(index, s));
          // Chalk grain: each edge steps in or out a little every ~2 u, from the fixed hash.
          const rough = along.map((s): [number, number] => {
            const k = Math.round((offset[index]! + s) / (2.2 * u)) * 2;
            return [1 + ROUGH * (hash(stroke.seed + 101, k) - 0.5), 1 + ROUGH * (hash(stroke.seed + 101, k + 1) - 0.5)];
          });
          const a = at === 0 ? startEnd : { extend: 0, slant: null };
          const b = at === sections.length - 1 ? endEnd : { extend: 0, slant: null };
          // The dry split runs off-centre, as a dragged stick of chalk leaves it.
          if (section.split) path.push(...ribbonPolygon(slice, widths, rough, a, b, 0.2, 0.5), ...ribbonPolygon(slice, widths, rough, a, b, -0.5, 0.07));
          else path.push(...ribbonPolygon(slice, widths, rough, a, b, -0.5, 0.5));
        });
      }
      chunks.push(path);
    }
  });
  return chunks.filter((path) => path.length > 0);
}

/** An irregular filled chalk dot about (0, 0), px. */
function dotPath(dot: Dot, u: number): PathCmd[] {
  const count = 11;
  return polygonPath(
    Array.from({ length: count }, (_, index): PathPoint => {
      const angle = ((index + (hash(dot.seed, index + 40) - 0.5) * 0.5) / count) * Math.PI * 2;
      const r = dot.r * u * (0.84 + 0.3 * hash(dot.seed, index));
      return [Math.cos(angle) * r, Math.sin(angle) * r];
    }),
  );
}

/** The centre of a mark's centreline bounds, units. */
function markCentre(mark: Mark): PathPoint {
  if (mark.kind === "dot") return mark.at;
  const points = mark.legs.flatMap((leg) => leg.pts);
  const xs = points.map((point) => point[0]);
  const ys = points.map((point) => point[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
}

// ─── Program ────────────────────────────────────────────────────────────────

const Z: Readonly<Record<Role, number>> = { ink: 0, accent: 1 };
/** Longest one drawn chunk may take, as a share of the intro or outro (about 36 ms of a 400 ms intro). */
const CHUNK_SHARE = 0.09;

/** Step timing as intro/outro fractions: steps 40–70 ms apart, the outro done by 95% of its span. */
function stepTiming(count: number) {
  const step = count > 1 ? Math.min(0.175, Math.max(0.1, 0.55 / (count - 1))) : 0;
  return { step, draw: Math.min(0.6, 1 - step * (count - 1)), undraw: Math.min(0.5, 0.95 - step * (count - 1)) };
}

function build(input: GraphicBuildInput): GraphicBuildResult {
  const design = DESIGNS[input.variant] ?? DESIGNS["doodle-chalk-tiny-crown"]!;
  const ph: Phases = decorativePhases(input.fromMs, input.toMs);
  const { u } = input;
  const centre = input.centerPx;
  const timing = stepTiming(design.steps.length);
  const pieces: ShapePiece[] = [];
  const twinkles: { piece: ShapePiece; delayMs: number }[] = [];
  design.steps.forEach((marks, stepIndex) => {
    const arrive = stepIndex * timing.step;
    const leave = (design.steps.length - 1 - stepIndex) * timing.step;
    marks.forEach((mark, markIndex) => {
      const colour = input.colours[mark.role]!;
      const id = `s${stepIndex}m${markIndex}`;
      if (mark.kind === "dot" || mark.pop) {
        const at = markCentre(mark);
        const rest = { x: centre.x + at[0] * u, y: centre.y + at[1] * u };
        const popEnd = arrive + Math.min(timing.draw, 0.45);
        const track = moveTrack(
          rest,
          { move: popOpaque(0), beat: { startMs: introAt(ph, arrive), durMs: introAt(ph, popEnd) - introAt(ph, arrive) } },
          { move: shrinkOpaque(), beat: { startMs: outroAt(ph, leave), durMs: outroAt(ph, leave + timing.undraw) - outroAt(ph, leave) } },
        );
        const path = mark.kind === "dot" ? dotPath(mark, u) : strokeChunks(mark, u, at).flat();
        const piece: ShapePiece = { kind: "shape", id, z: Z[mark.role], fromMs: introAt(ph, arrive), toMs: outroAt(ph, leave + timing.undraw), track, path, fill: { colour } };
        pieces.push(piece);
        if (mark.twinkle !== undefined) twinkles.push({ piece, delayMs: mark.twinkle });
        return;
      }
      const chunks = strokeChunks(mark, u, [0, 0]);
      chunks.forEach((path, chunk) => {
        // Each chunk takes its share of the step's span, at most CHUNK_SHARE, so a short stroke lands promptly; the last step
        // (the tiny accent) spreads over its whole span, so it finishes arriving last.
        const share = stepIndex === design.steps.length - 1 ? timing.draw / chunks.length : Math.min(timing.draw / chunks.length, CHUNK_SHARE);
        const fromMs = introAt(ph, arrive + share * (chunk + 1));
        const toMs = outroAt(ph, leave + Math.min(timing.undraw / chunks.length, CHUNK_SHARE) * (chunks.length - chunk));
        pieces.push({ kind: "shape", id: `${id}c${chunk}`, z: Z[mark.role], fromMs, toMs, track: { x: [[fromMs, centre.x]], y: [[fromMs, centre.y]] }, path, fill: { colour } });
      });
    });
  });
  const box = restBox(pieces, input.measure, ph, centre);
  let out: Piece[] = pieces;
  if (design.hold === "twinkle") {
    const moved = new Map(twinkles.map(({ piece, delayMs }) => [piece.id, withHoldMotion([piece], { kind: "twinkle", delayMs }, ph)[0]!]));
    out = pieces.map((piece) => moved.get(piece.id) ?? piece);
  } else if (design.hold === "bob") {
    out = withHoldMotion(pieces, { kind: "bob", restHeight: box.y2 - box.y1 }, ph);
  }
  return { pieces: out, box };
}

export const doodleChalkProgram: GraphicProgram = { family: "doodle-chalk", build };

/** The designs, for the family test. */
export const DOODLE_CHALK_DESIGNS = DESIGNS;
