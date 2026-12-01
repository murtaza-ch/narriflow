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
  /** Drawn as this many dashes (one chunk each, `DASH_GAP` of each left out) instead of a solid line. */
  readonly dashes?: number;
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
/** Share of each dash's chunk left as the gap after it. */
const DASH_GAP = 0.42;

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

// ─── The marks (set 1) ──────────────────────────────────────────────────────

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

// ─── Set 2 (catalogue-2 §1) ───────────────────────────────────────────────

function heartLoop(): Design {
  // From just right of the point up round the left lobe, into the dip, round the right lobe and back down across the start,
  // so the ends cross instead of closing; the stroke runs on past the crossing as a short tail to the lower left.
  const points = cubic([8, 82], [
    [[-46, 46], [-104, 8], [-98, -38]],
    [[-93, -82], [-30, -96], [-6, -46]],
    [[16, -94], [98, -88], [96, -32]],
    [[94, 14], [44, 50], [6, 88]],
    [[-6, 100], [-18, 110], [-38, 124]],
  ], 14);
  return { width: 220, height: 220, line: 12, strokes: [{ points }] };
}

function bounceArrow(): Design {
  // Three hops left to right, each lower and shorter than the last, then an open head on the landing.
  const hops: { x: number; w: number; h: number }[] = [
    { x: -170, w: 132, h: 118 },
    { x: -38, w: 100, h: 78 },
    { x: 62, w: 76, h: 46 },
  ];
  const ground = 56;
  const sections: CubicSection[] = hops.map(({ x, w, h }, index) => {
    const lift = h * 1.34;
    const end: Pt = [x + w, ground + (index === hops.length - 1 ? 8 : index * 3)];
    return [[x + w * 0.06, ground - lift], [x + w * 0.86, ground - lift * 1.02], end];
  });
  const shaft = cubic([hops[0]!.x, ground + 4], sections, 14);
  return { width: 360, height: 160, line: 12, strokes: [{ points: shaft }, { points: chevron(shaft, 38, 38) }] };
}

function uTurn(): Design {
  // Up the left arm, round a lopsided hairpin and back down a shorter right arm, the head on the way back.
  const shaft = cubic([-80, 104], [
    [[-74, 50], [-82, 0], [-74, -38]],
    [[-64, -104], [56, -112], [68, -44]],
    [[76, -6], [70, 30], [72, 64]],
  ], 16);
  return { width: 260, height: 220, line: 13, strokes: [{ points: shaft }, { points: chevron(shaft, 50, 36) }] };
}

function wavyUnder(): Design {
  // About four and a half waves left to right, each a little longer than the last, dying down toward the right end.
  const points = sample((t) => {
    const phase = 2 * Math.PI * (4.4 * t + 0.35 * t * t);
    const amplitude = 30 * (1 - 0.72 * t) * (1 + 0.12 * Math.sin(5.1 * t + 0.8));
    return [-220 + 440 * t, -amplitude * Math.sin(phase) - 6 * t];
  }, 140);
  return { width: 440, height: 70, line: 12, strokes: [{ points }] };
}

function speedLines(): Design {
  // Three dashes trailing left of something moving right: right ends close together, left ends staggered.
  const dash = (x0: number, x1: number, y: number, sag: number): Pt[] => cubic([x0, y + sag * 0.6], [[[x0 + (x1 - x0) * 0.35, y + sag], [x0 + (x1 - x0) * 0.7, y - sag * 0.2], [x1, y - sag * 0.4]]], 12);
  return {
    width: 260,
    height: 120,
    line: 13,
    strokes: [{ points: dash(-56, 116, -42, 4) }, { points: dash(-128, 124, 2, 5) }, { points: dash(-20, 102, 44, 3) }],
  };
}

function doubleRing(): Design {
  // Twice round clockwise from the left; the second pass drifts wider, lower and turned, so the passes cross and part.
  const sweep = 4 * Math.PI + 0.3;
  const start = Math.PI * 0.95;
  const points = sample((t) => {
    const theta = start + sweep * t;
    const pass = t * (sweep / (2 * Math.PI));
    const rx = 210 * (1 - 0.1 * pass) * (1 + 0.035 * Math.sin(3 * theta + 0.7));
    const ry = 104 * (1 + 0.14 * pass) * (1 + 0.05 * Math.sin(2 * theta + 1.9));
    const tilt = ((-5 + 6 * pass) * Math.PI) / 180;
    const px = rx * Math.cos(theta) + 8 * pass;
    const py = ry * Math.sin(theta) + 4 * pass;
    return [px * Math.cos(tilt) - py * Math.sin(tilt), px * Math.sin(tilt) + py * Math.cos(tilt)];
  }, 160);
  return { width: 460, height: 260, line: 12, strokes: [{ points }] };
}

/** Uneven scallop sizes round the cloud frame, clockwise from its start. */
const CLOUD_FRAME_BUMPS = [1.1, 0.8, 1.2, 0.9, 1.05, 0.75, 1.15, 0.95, 1.2, 0.85, 1.0];

function cloudFrame(): Design {
  // Scallops round an ellipse clockwise from the upper left, stopping short of the start so a gap is left.
  const total = CLOUD_FRAME_BUMPS.reduce((sum, bump) => sum + bump, 0);
  const start = -0.66 * Math.PI;
  const sweep = 2 * Math.PI * 0.93;
  const points: Pt[] = [];
  let at = 0;
  CLOUD_FRAME_BUMPS.forEach((bump, index) => {
    const a0 = start + (sweep * at) / total;
    at += bump;
    const a1 = start + (sweep * at) / total;
    const steps = 10;
    for (let k = index === 0 ? 0 : 1; k <= steps; k++) {
      const s = k / steps;
      const theta = a0 + (a1 - a0) * s;
      const puff = 1 + 0.24 * bump * Math.sin(Math.PI * s) ** 0.8;
      points.push([176 * puff * Math.cos(theta), 100 * puff * Math.sin(theta)]);
    }
  });
  return { width: 440, height: 280, line: 12, strokes: [{ points }] };
}

function arrowPair(): Design {
  // Two short bowed arrows heading into the clear centre, one from the upper left, one from the lower right.
  const upper = cubic([-196, -96], [[[-176, -138], [-118, -128], [-74, -52]]], 18);
  const lower = cubic([194, 104], [[[168, 140], [108, 132], [70, 58]]], 18);
  return {
    width: 420,
    height: 300,
    line: 13,
    strokes: [{ points: upper }, { points: chevron(upper, 42, 38) }, { points: lower }, { points: chevron(lower, 42, 36) }],
  };
}

function soundWaves(): Design {
  // Three arcs opening left, inner to outer, each taller and a little wobblier.
  const wave = (r: number, spreadDeg: number, wobble: number, dx: number): Pt[] =>
    sample((t) => {
      const theta = ((-spreadDeg + 2 * spreadDeg * t) * Math.PI) / 180;
      const rr = r * (1 + wobble * Math.sin(3.1 * t * Math.PI + r));
      return [dx + rr * Math.cos(theta), rr * Math.sin(theta) * 1.06];
    }, 18);
  return {
    width: 160,
    height: 200,
    line: 12,
    strokes: [{ points: wave(34, 44, 0.03, 0) }, { points: wave(70, 47, 0.03, -2) }, { points: wave(108, 50, 0.025, -6) }],
  };
}

function dashedRoute(): Design {
  // A wandering dashed trail from the lower left, then a small X where it ends.
  const trail = cubic([-188, 84], [
    [[-150, 30], [-90, 92], [-40, 52]],
    [[4, 18], [-26, -48], [34, -58]],
    [[78, -66], [96, -26], [118, -40]],
  ], 18);
  const [cx, cy] = [158, -62];
  return {
    width: 400,
    height: 220,
    line: 12,
    strokes: [
      { points: trail, dashes: 11 },
      { points: [[cx - 24, cy - 26], [cx + 2, cy - 2], [cx + 26, cy + 24]] },
      { points: [[cx + 22, cy - 24], [cx - 1, cy + 1], [cx - 23, cy + 25]] },
    ],
  };
}

// ─── Set 3 (catalogue-3 §1) ───────────────────────────────────────────────

function cornerMarks(): Design {
  // Four viewfinder corners drawn clockwise, each from the end of one arm round its corner and along the other arm.
  // Arm lengths, corner radii and lean differ a little from corner to corner, as if marked by hand.
  const topLeft = rounded([[-197, -64], [-201, -131], [-124, -135]], 16);
  const topRight = rounded([[128, -133], [199, -128], [196, -52]], 9);
  const bottomRight = rounded([[203, 66], [199, 134], [118, 131]], 20);
  const bottomLeft = rounded([[-132, 129], [-198, 136], [-201, 72]], 12);
  // All four leave together, from both ends into their corners.
  return {
    width: 420,
    height: 280,
    line: 13,
    strokes: [topLeft, topRight, bottomRight, bottomLeft].map((points) => ({ points, retract: "ends" as const })),
    outro: [[0, 1, 2, 3]],
  };
}

function curlyArrow(): Design {
  // Left to right, the shaft rises into one pigtail loop over its own path midway, then runs on to an open head.
  const shaft = cubic([-172, 48], [
    [[-124, 52], [-72, 40], [-30, 12]],
    [[-2, -6], [22, -34], [10, -60]],
    [[-2, -86], [-50, -80], [-48, -46]],
    [[-46, -14], [-14, 22], [26, 24]],
    [[78, 26], [126, 6], [172, -24]],
  ], 14);
  return { width: 360, height: 180, line: 13, strokes: [{ points: shaft }, { points: chevron(shaft, 46, 36) }] };
}

function asterisk(): Design {
  // Three slightly bowed strokes of unequal length crossing a little off their middles: upright first, then the two slants.
  const stroke = (deg: number, before: number, after: number, bow: number): Pt[] => {
    const a = (deg * Math.PI) / 180;
    const [dx, dy] = [Math.cos(a), Math.sin(a)];
    const from: Pt = [2 - dx * before, 3 - dy * before];
    const to: Pt = [2 + dx * after, 3 + dy * after];
    const mid: Pt = [(from[0] + to[0]) / 2 - dy * bow, (from[1] + to[1]) / 2 + dx * bow];
    return cubic(from, [[[from[0] + (mid[0] - from[0]) * 0.9, from[1] + (mid[1] - from[1]) * 0.9], [to[0] + (mid[0] - to[0]) * 0.9, to[1] + (mid[1] - to[1]) * 0.9], to]], 12);
  };
  return {
    width: 170,
    height: 170,
    line: 12,
    strokes: [{ points: stroke(-96, 66, 76, 4) }, { points: stroke(-27, 86, 70, -5) }, { points: stroke(33, 74, 84, 3) }],
  };
}

function swash(): Design {
  // A long, nearly level underline that lifts at its right end and turns over into one generous curl.
  const points = cubic([-222, 22], [
    [[-150, 26], [-60, 25], [20, 20]],
    [[80, 16], [124, 12], [150, 2]],
    [[178, -8], [206, -16], [204, -32]],
    [[202, -50], [174, -55], [158, -47]],
    [[142, -39], [138, -27], [150, -20]],
    [[160, -15], [170, -18], [174, -25]],
  ], 14);
  return { width: 440, height: 90, line: 13, strokes: [{ points, retract: "head" }] };
}

function circleCallout(): Design {
  // Counter-clockwise from just below the right side, nearly once round an uneven ring that drifts outward so its ends
  // pass without closing, then the line leaves the ring at the lower right and sweeps out into an arrow.
  const [cx, cy] = [-46, 2];
  const start = (10 * Math.PI) / 180;
  const sweep = (-338 * Math.PI) / 180;
  const ring = sample((t) => {
    const theta = start + sweep * t;
    const drift = 1 + 0.07 * t;
    const x = 122 * drift * (1 + 0.03 * Math.sin(3 * theta + 0.5));
    const y = 98 * drift * (1 + 0.04 * Math.sin(2 * theta + 1.4));
    return [cx + x * Math.cos(theta), cy + y * Math.sin(theta)];
  }, 84);
  const exit = ring[ring.length - 1]!;
  const before = ring[ring.length - 2]!;
  const length = Math.hypot(exit[0] - before[0], exit[1] - before[1]) || 1;
  const along: Pt = [(exit[0] - before[0]) / length, (exit[1] - before[1]) / length];
  const tail = cubic(exit, [[[exit[0] + along[0] * 50, exit[1] + along[1] * 50], [136, 6], [190, 22]]], 16);
  const shaft = [...ring, ...tail.slice(1)];
  return { width: 380, height: 260, line: 13, strokes: [{ points: shaft }, { points: chevron(shaft, 44, 36) }] };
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
  "doodle-line-heart-loop": heartLoop,
  "doodle-line-bounce-arrow": bounceArrow,
  "doodle-line-u-turn": uTurn,
  "doodle-line-wavy-under": wavyUnder,
  "doodle-line-speed-lines": speedLines,
  "doodle-line-double-ring": doubleRing,
  "doodle-line-cloud-frame": cloudFrame,
  "doodle-line-arrow-pair": arrowPair,
  "doodle-line-sound-waves": soundWaves,
  "doodle-line-dashed-route": dashedRoute,
  "doodle-line-corner-marks": cornerMarks,
  "doodle-line-curly-arrow": curlyArrow,
  "doodle-line-asterisk": asterisk,
  "doodle-line-swash": swash,
  "doodle-line-circle-callout": circleCallout,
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
  const counts = chunkCounts(lengths).map((count, index) => design.strokes[index]!.dashes ?? count);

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
    return drawnPath({ id: `s${index}`, z: 0, points: stroke.canvas, chunks: count, width: design.line * u, colour: ink, reveal: reveals[index]!, conceal, gapShare: stroke.dashes ? DASH_GAP : 0 }).map((piece, chunk) => ({
      ...piece,
      toMs: Math.max(piece.fromMs + 1, leaveAt(conceal, chunk, count, stroke.retract ?? "tail")),
    }));
  });
  return { pieces, box: restBox(pieces, input.measure, ph, centerPx) };
}

export const doodleLineProgram: GraphicProgram = { family: "doodle-line", build };
