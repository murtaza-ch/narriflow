import type { Piece } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import { type Beat, type CubicSection, drawnPath, flattenCubics, introSpan, outroSpan, type PathPoint, pathEnd, polylineLength, restBox } from "../kit";
import { decorativePhases } from "../kit/hold-motion";

/**
 * doodle-line: one hand-drawn line mark in one editable ink (doodles catalogue §1). Every variant is a short
 * list of authored strokes (fixed points, no runtime jitter) fitted into the row's rest size. In the intro the
 * strokes draw on one after another in opaque chunks (`drawnPath`, ≤ 24 per stroke, ≤ 48 in all); arrowheads
 * are the last stroke. The hold is still: these are annotation marks, never decorative hold motion. In the
 * outro the strokes leave in the row's order, each from its tail, its head (rewinding) or both ends. Interiors
 * stay open so the mark can circle, underline or point at footage beneath it.
 *
 * Authored coordinates are design units around the mark's centre; `fit` scales them to the row's box.
 */

type Pt = readonly [number, number];

type Retract = "tail" | "head" | "ends";

interface Stroke {
  readonly points: readonly Pt[];
  /** How its chunks leave in the outro (default from the tail). */
  readonly retract?: Retract;
}

interface Design {
  /** Rest width and height, u, stroke included; the strokes are scaled uniformly to fit inside. */
  readonly width: number;
  readonly height: number;
  /** Marker width, u. */
  readonly line: number;
  /** Drawn in this order. */
  readonly strokes: readonly Stroke[];
  /** Outro: groups leave one after another, strokes inside a group together (default: drawing order). */
  readonly outro?: readonly (readonly number[])[];
}

/** Most chunks one mark may use (catalogue: ≤ 48 drawn chunks per element). */
const TOTAL_CHUNKS = 40;
const MIN_CHUNKS = 3;
const MAX_CHUNKS = 24;
/** No stroke gets less than this share of the intro or outro, so a short head still visibly draws. */
const MIN_SHARE = 0.14;

// ─── Authoring helpers ────────────────────────────────────────────────────

const cubic = (start: Pt, sections: readonly CubicSection[], steps = 16): Pt[] => flattenCubics(start, sections, steps);

/** Samples of `f` on `[0, 1]`. */
function sample(f: (t: number) => Pt, steps: number): Pt[] {
  return Array.from({ length: steps + 1 }, (_, index) => f(index / steps));
}

/** An open chevron at the end of `shaft`, `length` long, arms `spreadDeg` either side, as one stroke: arm, tip, arm. */
function chevron(shaft: readonly Pt[], length: number, spreadDeg: number): Pt[] {
  const end = pathEnd(shaft as PathPoint[], length * 0.5);
  const back = ((end.angleDeg + 180) * Math.PI) / 180;
  const spread = (spreadDeg * Math.PI) / 180;
  const arm = (side: number): Pt => [end.x + Math.cos(back + side * spread) * length, end.y + Math.sin(back + side * spread) * length];
  return [arm(1), [end.x, end.y], arm(-1)];
}

/** A polyline through `corners` with each interior corner rounded by a cubic of radius `radius`. */
function rounded(corners: readonly Pt[], radius: number): Pt[] {
  const out: Pt[] = [corners[0]!];
  for (let index = 1; index < corners.length - 1; index++) {
    const [a, b, c] = [corners[index - 1]!, corners[index]!, corners[index + 1]!];
    const toward = (from: Pt, to: Pt, distance: number): Pt => {
      const length = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
      return [from[0] + ((to[0] - from[0]) * distance) / length, from[1] + ((to[1] - from[1]) * distance) / length];
    };
    const p = toward(b, a, radius);
    const q = toward(b, c, radius);
    out.push(p, ...flattenCubics(p, [[toward(p, b, radius * 0.55), toward(q, b, radius * 0.55), q]], 6).slice(1));
  }
  out.push(corners[corners.length - 1]!);
  return out;
}

// ─── The twelve marks ──────────────────────────────────────────────────────

function loopPointer(): Design {
  // A tail rising from the left, one sideways teardrop loop, then a short neck up and to the right.
  const shaft = cubic([-150, 70], [
    [[-100, 64], [-40, 46], [2, 4]],
    [[26, -22], [54, -58], [34, -84]],
    [[14, -110], [-42, -92], [-36, -56]],
    [[-30, -20], [22, -6], [62, -26]],
    [[92, -42], [116, -66], [150, -96]],
  ]);
  return { width: 320, height: 320, line: 14, strokes: [{ points: shaft }, { points: chevron(shaft, 54, 34) }] };
}

function focusOval(): Design {
  // Clockwise from the lower left, once round and a little past the seam, drifting inward so the ends do not meet.
  const start = 0.7 * Math.PI;
  const sweep = 2 * Math.PI + 0.36;
  const tilt = (-5 * Math.PI) / 180;
  const points = sample((t) => {
    const theta = start + sweep * t;
    const shrink = 1 - 0.12 * t * t;
    const x = 240 * shrink * (1 + 0.035 * Math.sin(3 * theta + 1));
    const y = 120 * shrink * (1 + 0.05 * Math.sin(2 * theta + 2.2));
    const px = x * Math.cos(theta);
    const py = y * Math.sin(theta);
    return [px * Math.cos(tilt) - py * Math.sin(tilt), px * Math.sin(tilt) + py * Math.cos(tilt)];
  }, 96);
  return { width: 480, height: 240, line: 13, strokes: [{ points }] };
}

function doubleUnder(): Design {
  const long = cubic([-210, 12], [[[-90, 22], [80, 4], [205, -22]]]);
  const back = cubic([186, 22], [[[120, 40], [30, 48], [-70, 58]]]);
  // Out in reverse: the return stroke rewinds, then the long one.
  return { width: 420, height: 80, line: 14, strokes: [{ points: long, retract: "head" }, { points: back, retract: "head" }], outro: [[1], [0]] };
}

function swoopArrow(): Design {
  const shaft = cubic([-150, 70], [[[-110, -30], [10, -96], [150, -44]]], 24);
  return { width: 320, height: 320, line: 14, strokes: [{ points: shaft }, { points: chevron(shaft, 58, 36) }] };
}

function bracketPair(): Design {
  const left = cubic([-140, -150], [
    [[-180, -151], [-226, -153], [-227, -118]],
    [[-229, -40], [-219, 60], [-222, 118]],
    [[-223, 147], [-190, 150], [-148, 148]],
  ]);
  const right = cubic([150, -146], [
    [[190, -150], [229, -150], [229, -114]],
    [[231, -30], [226, 70], [230, 120]],
    [[231, 150], [200, 153], [160, 152]],
  ]);
  // Both brackets leave together, from their outside ends inward.
  return { width: 460, height: 300, line: 13, strokes: [{ points: left, retract: "ends" }, { points: right, retract: "ends" }], outro: [[0, 1]] };
}

function spiral(): Design {
  // Two turns out from the centre with uneven spacing, then a loose outer tail; it leaves from the outside in.
  const turns = 4 * Math.PI;
  const end = turns + 0.95;
  const points = sample((t) => {
    const theta = end * t;
    const tail = theta > turns ? 46 * (theta - turns) ** 1.5 : 0;
    const r = 8 + 15 * theta * (1 + 0.09 * Math.sin(1.3 * theta + 0.4)) + tail;
    return [r * Math.cos(theta), r * Math.sin(theta)];
  }, 110);
  return { width: 210, height: 210, line: 11, strokes: [{ points, retract: "head" }] };
}

function zigzag(): Design {
  const points: Pt[] = [[-120, 8], [-100, -38], [-78, 32], [-52, -46], [-28, 28], [0, -40], [26, 34], [52, -44], [80, 26], [98, -30], [112, 40], [134, 26]];
  return { width: 240, height: 100, line: 11, strokes: [{ points, retract: "head" }] };
}

function squiggle(): Design {
  // Three rounded S bends left to right, each wave a different height, leaning forward like a quick pen.
  const points = sample((t) => {
    const wave = 2 * Math.PI * 3 * t;
    const height = 38 * (0.75 + 0.3 * Math.sin(Math.PI * (0.2 + 2.1 * t)));
    return [-130 + 260 * t + 9 * Math.sin(wave), -height * Math.sin(wave)];
  }, 108);
  return { width: 260, height: 120, line: 12, strokes: [{ points }] };
}

function loopKnot(): Design {
  // Two cursive loops climbing to the right, each crossing its own upstroke, then the tail rises on.
  const points = cubic([-100, 90], [
    [[-60, 86], [-12, 44], [-10, -2]],
    [[-9, -36], [-52, -42], [-52, -10]],
    [[-52, 22], [-20, 50], [20, 30]],
    [[60, 10], [82, -40], [72, -72]],
    [[62, -104], [18, -98], [24, -62]],
    [[30, -30], [70, -30], [96, -56]],
    [[114, -76], [121, -102], [116, -132]],
  ], 14);
  return { width: 210, height: 210, line: 11, strokes: [{ points }] };
}

function openBox(): Design {
  // Down the right edge, along the bottom, up the left and along the top, stopping short of the top-right corner.
  const corners: Pt[] = [[193, -96], [201, 124], [-190, 131], [-196, -118], [190, -133]];
  const path = rounded(corners, 30);
  // Stop the top edge short of the corner.
  const total = polylineLength(path as PathPoint[]);
  const keep = total - 62;
  const out: Pt[] = [path[0]!];
  let walked = 0;
  for (let index = 1; index < path.length; index++) {
    const [a, b] = [path[index - 1]!, path[index]!];
    const step = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (walked + step >= keep) {
      const t = (keep - walked) / step;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      break;
    }
    out.push(b);
    walked += step;
  }
  return { width: 400, height: 260, line: 13, strokes: [{ points: out, retract: "head" }] };
}

function scribbleBar(): Design {
  // Seven passes back and forth, each falling a little as it crosses, turning in tight loops at uneven ends.
  const lefts = [-196, -184, -200, -188, -194, -178, -190];
  const rights = [198, 186, 194, 180, 200, 190, 186];
  const rows = 7;
  const top = -25;
  const pitch = 50 / (rows - 1);
  const points: Pt[] = [];
  for (let pass = 0; pass < rows; pass++) {
    const y = top + pass * pitch;
    const rightward = pass % 2 === 0;
    const from: Pt = rightward ? [lefts[pass]!, y - 5] : [rights[pass]!, y - 5];
    const to: Pt = rightward ? [rights[pass]!, y + 5] : [lefts[pass]!, y + 5];
    if (pass === 0) points.push(from);
    points.push(to);
    if (pass < rows - 1) {
      const nextY = top + (pass + 1) * pitch;
      const next: Pt = rightward ? [rights[pass + 1]!, nextY - 5] : [lefts[pass + 1]!, nextY - 5];
      const bulge = rightward ? 12 : -12;
      points.push(...flattenCubics(to, [[[to[0] + bulge, to[1]], [next[0] + bulge, next[1]], next]], 6).slice(1));
    }
  }
  return { width: 400, height: 64, line: 11, strokes: [{ points }] };
}

function halfMoon(): Design {
  // A tall C opening right, then a short echo outside its lower tip; the echo leaves first.
  const arc = sample((t) => {
    const theta = -Math.PI / 3 - (4 * Math.PI * t) / 3;
    const wobble = 1 + 0.04 * Math.sin(3 * theta);
    return [80 * wobble * Math.cos(theta), 110 * wobble * Math.sin(theta)];
  }, 72);
  const echo = sample((t) => {
    const theta = (140 - 58 * t) * (Math.PI / 180);
    return [80 * 1.55 * Math.cos(theta), 110 * 1.38 * Math.sin(theta)];
  }, 20);
  return { width: 180, height: 220, line: 12, strokes: [{ points: arc }, { points: echo }], outro: [[1], [0]] };
}

const DESIGNS: Readonly<Record<string, () => Design>> = {
  "doodle-line-loop-pointer": loopPointer,
  "doodle-line-focus-oval": focusOval,
  "doodle-line-double-under": doubleUnder,
  "doodle-line-swoop-arrow": swoopArrow,
  "doodle-line-bracket-pair": bracketPair,
  "doodle-line-spiral": spiral,
  "doodle-line-zigzag": zigzag,
  "doodle-line-squiggle": squiggle,
  "doodle-line-loop-knot": loopKnot,
  "doodle-line-open-box": openBox,
  "doodle-line-scribble-bar": scribbleBar,
  "doodle-line-half-moon": halfMoon,
};

// ─── Build ────────────────────────────────────────────────────────────────

/** Shares of a span for strokes of these lengths: proportional, none under `MIN_SHARE` of an equal split's scale. */
function shares(lengths: readonly number[]): number[] {
  const total = lengths.reduce((sum, length) => sum + length, 0) || 1;
  const raw = lengths.map((length) => Math.max(MIN_SHARE, length / total));
  const sum = raw.reduce((acc, share) => acc + share, 0);
  return raw.map((share) => share / sum);
}

/** Chunks per stroke: proportional to length within `TOTAL_CHUNKS`, each `MIN_CHUNKS..MAX_CHUNKS`. */
export function chunkCounts(lengths: readonly number[]): number[] {
  const total = lengths.reduce((sum, length) => sum + length, 0) || 1;
  return lengths.map((length) => Math.max(MIN_CHUNKS, Math.min(MAX_CHUNKS, Math.round((TOTAL_CHUNKS * length) / total))));
}

/** The leaving time of chunk `index` of `count` over `beat`, by `retract`. */
function leaveAt(beat: Beat, index: number, count: number, retract: Retract): number {
  if (retract === "head") return beat.startMs + (beat.durMs * (count - index)) / count;
  if (retract === "ends") {
    const half = Math.ceil(count / 2);
    return beat.startMs + (beat.durMs * (Math.min(index, count - 1 - index) + 1)) / half;
  }
  return beat.startMs + (beat.durMs * (index + 1)) / count;
}

function build(input: GraphicBuildInput): GraphicBuildResult {
  const design = (DESIGNS[input.variant] ?? loopPointer)();
  const { u, centerPx } = input;
  const ph = decorativePhases(input.fromMs, input.toMs);
  const ink = input.colours.ink!;

  // Fit: the strokes' points scaled uniformly into the rest box less the marker width, centred on the placement.
  const all = design.strokes.flatMap((stroke) => stroke.points);
  const xs = all.map((point) => point[0]);
  const ys = all.map((point) => point[1]);
  const [x1, x2, y1, y2] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const scale = Math.min((design.width - design.line) / Math.max(x2 - x1, 1e-6), (design.height - design.line) / Math.max(y2 - y1, 1e-6));
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const strokes = design.strokes.map((stroke) => ({
    ...stroke,
    canvas: stroke.points.map(([x, y]): PathPoint => [centerPx.x + (x - mx) * scale * u, centerPx.y + (y - my) * scale * u]),
  }));
  const lengths = strokes.map((stroke) => polylineLength(stroke.canvas));
  const counts = chunkCounts(lengths);

  // Intro: one stroke after another over the whole intro, by length.
  const introShares = shares(lengths);
  const reveals: Beat[] = [];
  let at = 0;
  for (const share of introShares) {
    reveals.push(introSpan(ph, at, at + share));
    at += share;
  }
  // Outro: groups in turn over 90% of it (the last chunk is gone before the window ends).
  const groups = design.outro ?? design.strokes.map((_, index) => [index]);
  const groupShares = shares(groups.map((group) => Math.max(...group.map((index) => lengths[index]!))));
  const conceals: Beat[] = new Array(strokes.length);
  at = 0;
  groups.forEach((group, groupIndex) => {
    const span = groupShares[groupIndex]! * 0.9;
    for (const index of group) conceals[index] = outroSpan(ph, at, at + span);
    at += span;
  });

  const pieces: Piece[] = strokes.flatMap((stroke, index) => {
    const count = counts[index]!;
    const conceal = conceals[index]!;
    return drawnPath({ id: `s${index}`, z: 0, points: stroke.canvas, chunks: count, width: design.line * u, colour: ink, reveal: reveals[index]!, conceal }).map((piece, chunk) => ({
      ...piece,
      toMs: Math.max(piece.fromMs + 1, leaveAt(conceal, chunk, count, stroke.retract ?? "tail")),
    }));
  });
  return { pieces, box: restBox(pieces, input.measure, ph, centerPx) };
}

export const doodleLineProgram: GraphicProgram = { family: "doodle-line", build };
