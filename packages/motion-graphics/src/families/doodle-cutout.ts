import { ellipsePath, type Frames, mixColour, type PathCmd, type Piece, roundedRectPath, type ShapePiece, sparklePath, starPath, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import { restBox } from "../kit/budget";
import { type PartTiming, timePart } from "../kit/doodle-object";
import {
  type OutlinePt,
  type Pt,
  ribbonPath,
  rotatePoints,
  roundedPolygonPath,
  smoothClosedPath,
  smoothOpenPath,
  smoothPolyline,
  transformPath,
  windPolygon,
} from "../kit/doodle-shape";
import { decorativePhases, withHoldMotion } from "../kit/hold-motion";
import { introAt, outroAt } from "../kit/phases";
import { stickerPieces } from "../kit/sticker";

/**
 * doodle-cutout: die-cut sticker objects (doodles catalogue §3). Each object is authored once as an outer outline plus its
 * parts, in design units about its pivot (1 u = 1 px on a 1080 canvas at scale 1, y down), and assembled by `kit/sticker.ts`
 * back to front: the paper border (the outline filled and stroked wide in `paper`, so it follows the object's outside at one
 * even margin), an ink backplate (the outline filled and stroked in `ink`: the object's outer contour without seams where
 * its shapes overlap), the body in `fill`, then each part (flat colour, inner parts with their own ink contour). Every piece
 * is opaque and shares the sticker's one track and pivot.
 *
 * Motion (recipe S): a rigid slap about the pivot, scale 0.65 → 1.06 → 1 and rotation −6° → 1° → 0° (some objects turn
 * from a different angle), while small parts snap on, settle or pop in the second half of the intro (`kit/doodle-object.ts`).
 * Rows that declare decorative hold motion rock ±1.5° about the shared pivot for at most three cycles; the others hold
 * still. The outro shrinks the whole sticker to 0.7 and takes it off at once: overlapping layers never fade.
 */

type Role = "fill" | "accent" | "ink" | "paper" | "light" | "shade" | "accentShade" | "accentLight" | "crust" | "lens" | "leaf" | "patty" | "gem";

interface Part extends PartTiming {
  readonly path: readonly PathCmd[];
  readonly fill?: Role;
  /** A stroke centred on the path: width, units, and colour. */
  readonly stroke?: readonly [number, Role];
}

interface Design {
  /** The object's outside, units: the paper border and the ink contour follow it. */
  readonly outline: readonly PathCmd[];
  /** The colour of the whole outline under the parts; null leaves the ink backplate showing. */
  readonly body: Role | null;
  readonly parts: readonly Part[];
  /** Rocks during the hold (its catalogue row declares decorative hold motion). */
  readonly rock: boolean;
  /** Entrance rotation, degrees (−6 by default). */
  readonly tilt?: number;
  /** The pivot, units from the drawing's origin (the slap and the rock turn about it). */
  readonly pivot?: Pt;
}

/** The ink contour outside the outline, units. */
const CONTOUR = 7;
/** The paper margin outside the ink contour, units. */
const PAPER = 13;
/** Inner parts' contour stroke, units (centred on the part's edge). */
const LINE = 7;
/** The rock's swing either side of rest (catalogue: ±1.5°). */
const ROCK_DEGREES = 1.5;

// Shorthands, all in units.
const E = ellipsePath;
const RR = roundedRectPath;
const S = (points: readonly OutlinePt[]) => smoothClosedPath(points);
const O = (points: readonly OutlinePt[]) => smoothOpenPath(points);
const join = (...paths: (readonly PathCmd[])[]): PathCmd[] => paths.flat();
const scaled = (path: readonly PathCmd[], scale: number): PathCmd[] => transformPath(path, { scale });
/** A stadium from `a` to `b` (centres of its round ends), one outline. */
const capsule = (a: Pt, b: Pt, width: number): PathCmd[] => {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const deg = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
  return transformPath(RR(-width / 2, -width / 2, length + width, width, width / 2), { deg, dx: a[0], dy: a[1] });
};
const polar = (radius: number, deg: number, cx = 0, cy = 0): Pt => [cx + radius * Math.cos((deg * Math.PI) / 180), cy + radius * Math.sin((deg * Math.PI) / 180)];

function pocketHeart(): Design {
  const k = 0.84;
  const tilt = (path: readonly PathCmd[]) => transformPath(path, { deg: -10, scale: k });
  const heart: OutlinePt[] = [[0, -50, true], [22, -80], [58, -92], [92, -70], [100, -30], [80, 12], [42, 52], [0, 92, true], [-42, 52], [-80, 12], [-100, -30], [-92, -70], [-58, -92], [-22, -80]];
  // The patch: a rounded square sewn over the right lobe, its stitches a dashed square just inside its edge.
  const patchAt = { deg: 14, cx: 48, cy: -44 };
  const patch = transformPath(RR(16, -76, 64, 64, 14), patchAt);
  const dashes: PathCmd[] = [];
  const [x1, y1, x2, y2] = [26, -66, 70, -22];
  for (const [ax, ay, bx, by] of [[x1, y1, x2, y1], [x2, y1, x2, y2], [x2, y2, x1, y2], [x1, y2, x1, y1]] as const) {
    for (let i = 0; i < 3; i++) {
      const t1 = (i + 0.2) / 3;
      const t2 = (i + 0.7) / 3;
      dashes.push(["M", ax + (bx - ax) * t1, ay + (by - ay) * t1], ["L", ax + (bx - ax) * t2, ay + (by - ay) * t2]);
    }
  }
  return {
    outline: tilt(S(heart)),
    body: "fill",
    rock: true,
    parts: [
      { path: tilt(O([[-76, -56], [-80, -34], [-72, -14]])), stroke: [10, "paper"] },
      { path: tilt(patch), fill: "accent", stroke: [LINE, "ink"], appear: 0.42, settle: [12, -12] },
      { path: tilt(transformPath(dashes, patchAt)), stroke: [5, "ink"], appear: 0.42, settle: [12, -12] },
    ],
  };
}

function sparkFlame(): Design {
  const k = 0.85;
  const flame: OutlinePt[] = [[0, 108], [-48, 100], [-78, 66], [-82, 22], [-66, -24], [-58, -70, true], [-30, -42], [-18, -78], [4, -120, true], [28, -80], [38, -44], [60, -62, true], [78, -18], [82, 30], [70, 74], [40, 102]];
  const inner: OutlinePt[] = [[0, 92], [-34, 80], [-44, 46], [-30, 12], [-8, -24, true], [4, 4], [22, -6, true], [38, 30], [36, 70], [20, 88]];
  const spark = (cx: number, cy: number, r: number, appear: number): Part[] => [
    { path: sparklePath(r, cx, cy, 0.3), fill: "paper", stroke: [2 * (PAPER + 1), "paper"], appear },
    { path: sparklePath(r, cx, cy, 0.3), fill: "accent", stroke: [LINE, "ink"], appear },
  ];
  return {
    outline: scaled(S(flame), k),
    body: "fill",
    rock: true,
    parts: [
      { path: scaled(S(inner), k), fill: "accent", stroke: [LINE, "ink"] },
      { path: scaled(O([[-58, 44], [-62, 14], [-52, -12]]), k), stroke: [10, "paper"] },
      ...spark(-82, -82, 19, 0.5),
      ...spark(80, -94, 15, 0.7),
    ],
  };
}

function controller(): Design {
  const k = 0.82;
  const body: OutlinePt[] = [[0, -58], [50, -62], [96, -58], [124, -36], [136, 4], [140, 46], [128, 76], [100, 84], [76, 62], [50, 40], [0, 36], [-50, 40], [-76, 62], [-100, 84], [-128, 76], [-140, 46], [-136, 4], [-124, -36], [-96, -58], [-50, -62]];
  const cross = join(RR(-111, -16, 54, 20, 5), RR(-94, -33, 20, 54, 5));
  return {
    outline: scaled(S(body), k),
    body: "fill",
    rock: true,
    parts: [
      { path: scaled(O([[-122, -12], [-110, -40], [-84, -50]]), k), stroke: [9, "paper"] },
      { path: scaled(join(cross, E(-40, 26, 21), E(42, 26, 21)), k), fill: "ink" },
      { path: scaled(join(E(-40, 26, 11), E(42, 26, 11)), k), fill: "light" },
      { path: scaled(RR(-14, -36, 28, 10, 5), k), fill: "paper" },
      { path: scaled(E(90, -26, 14), k), fill: "accent", stroke: [LINE, "ink"], appear: 0.5 },
      { path: scaled(E(116, 0, 14), k), fill: "accent", stroke: [LINE, "ink"], appear: 0.68 },
    ],
  };
}

function joystick(): Design {
  const k = 0.9;
  const shaft = ribbonPath([[0, 8], [36, -64]], 18);
  return {
    outline: scaled(join(RR(-100, 12, 200, 72, [0, 0, 28, 28]), E(0, 12, 100, 32), shaft, E(40, -78, 32)), k),
    body: null,
    rock: true,
    parts: [
      { path: scaled(RR(-100, 12, 200, 72, [0, 0, 28, 28]), k), fill: "fill" },
      { path: scaled(E(0, 12, 100, 32), k), fill: "light", stroke: [LINE, "ink"] },
      { path: scaled(join(E(0, 12, 24, 10), shaft), k), fill: "ink" },
      { path: scaled(E(40, -78, 32), k), fill: "accent", stroke: [LINE, "ink"] },
      { path: scaled(O([[22, -86], [30, -98], [44, -102]]), k), stroke: [8, "paper"] },
      { path: scaled(E(-52, 56, 16, 10), k), fill: "accent", stroke: [6, "ink"] },
      { path: scaled(E(-12, 62, 16, 10), k), fill: "paper", stroke: [6, "ink"] },
    ],
  };
}

function handheld(): Design {
  const k = 0.92;
  const speaker: PathCmd[] = [["M", 28, 98], ["L", 44, 82], ["M", 40, 104], ["L", 56, 88], ["M", 54, 106], ["L", 66, 94]];
  return {
    outline: scaled(join(RR(-82, -118, 164, 236, [22, 22, 40, 22]), RR(-92, -46, 16, 32, 6)), k),
    body: "fill",
    rock: false,
    parts: [
      { path: scaled(RR(-62, -98, 124, 92, 12), k), fill: "ink" },
      { path: scaled(O([[-48, -84], [-30, -86]]), k), stroke: [6, "paper"] },
      { path: scaled(join(RR(-64, 38, 44, 16, 4), RR(-50, 24, 16, 44, 4), speaker), k), fill: "ink", stroke: [6, "ink"] },
      { path: scaled(join(E(34, 52, 12), E(58, 30, 12)), k), fill: "accent", stroke: [LINE, "ink"] },
      { path: scaled(starPath(5, 26, 12, 0, -52), k), fill: "accent", appear: 0.45, pop: [0, -52 * k] },
    ],
  };
}

function skateboard(): Design {
  const k = 0.82;
  const deck: OutlinePt[] = [[-136, -12], [-128, -34], [-100, -42], [0, -40], [100, -46], [128, -40], [140, -14], [132, 12], [104, 22], [0, 20], [-100, 18], [-126, 10]];
  const wheels = join(E(-80, 34, 22), E(82, 34, 22));
  const bolts = [-90, -72, 72, 90].flatMap((x) => E(x, -11, 4));
  return {
    outline: scaled(join(S(deck), wheels), k),
    body: null,
    rock: true,
    tilt: -18,
    parts: [
      { path: scaled(wheels, k), fill: "accent", stroke: [LINE, "ink"] },
      { path: scaled(join(E(-80, 40, 7), E(82, 40, 7)), k), fill: "ink" },
      { path: scaled(S(deck), k), fill: "fill", stroke: [LINE, "ink"] },
      { path: scaled(RR(-104, -24, 212, 26, 13), k), fill: "ink" },
      { path: scaled(bolts, k), fill: "paper" },
    ],
  };
}

function peace(): Design {
  const k = 0.85;
  const palm = RR(-52, -6, 104, 92, [30, 30, 34, 34]);
  const index = capsule([-22, 4], [-46, -100], 36);
  const middle = capsule([16, 2], [36, -104], 36);
  const cuff = RR(-46, 80, 92, 40, 12);
  return {
    outline: scaled(join(palm, index, middle, cuff), k),
    body: "fill",
    rock: false,
    tilt: -10,
    pivot: [0, 120 * k],
    parts: [
      { path: scaled(O([[-30, -70], [-34, -86]]), k), stroke: [8, "paper"] },
      { path: scaled(join(O([[24, 18], [36, 30], [50, 30]]), O([[22, 44], [36, 56], [50, 56]])), k), stroke: [6, "ink"] },
      { path: scaled(capsule([-38, 46], [8, 24], 28), k), fill: "fill", stroke: [6, "ink"] },
      { path: scaled(cuff, k), fill: "accent", stroke: [LINE, "ink"] },
      { path: scaled(O([[-30, 98], [30, 98]]), k), stroke: [5, "ink"] },
    ],
  };
}

function football(): Design {
  const R = 86;
  const swoosh = ribbonPath(Array.from({ length: 13 }, (_, i) => polar(R + 26, 118 + i * 8)), (t) => 16 - 11 * t);
  const patches: PathCmd[] = [];
  const seams: PathCmd[] = [];
  const pentagon: Pt[] = [];
  for (let i = 0; i < 5; i++) {
    const theta = -90 + 72 * i + 8;
    pentagon.push(polar(27, theta));
    const rim = Array.from({ length: 5 }, (_, j) => polar(R - 2, theta + 24 - 12 * j));
    patches.push(...windPolygon([polar(58, theta), polar(70, theta - 17), ...rim.reverse(), polar(70, theta + 17)]));
    seams.push(["M", ...polar(27, theta)], ["L", ...polar(58, theta)], ["M", ...polar(70, theta + 17)], ["L", ...polar(R - 2, theta + 36)]);
  }
  return {
    outline: join(E(0, 0, R), swoosh),
    body: "fill",
    rock: false,
    tilt: 8,
    parts: [
      { path: swoosh, fill: "accent" },
      { path: join(windPolygon(pentagon), patches, seams), fill: "ink", stroke: [5, "ink"] },
    ],
  };
}

function whistle(): Design {
  const k = 0.86;
  const chamber = E(28, 18, 62);
  const mouth = RR(-104, -40, 130, 42, [14, 0, 0, 14]);
  // The lanyard loop threads through the back of the chamber, behind it, with its own paper border.
  const loop = E(100, 72, 26, 32);
  const strap = 12;
  const tick = (a: Pt, b: Pt, appear: number): Part[] => [
    { path: scaled(O([a, b]), k), stroke: [6 + 2 * 11, "paper"], appear },
    { path: scaled(O([a, b]), k), stroke: [7, "ink"], appear },
  ];
  return {
    outline: scaled(join(chamber, mouth), k),
    body: null,
    rock: false,
    parts: [
      { path: scaled(loop, k), stroke: [strap + 2 * (CONTOUR + PAPER), "paper"] },
      { path: scaled(loop, k), stroke: [strap + 2 * CONTOUR, "ink"] },
      { path: scaled(loop, k), stroke: [strap, "accent"] },
      { path: scaled(mouth, k), fill: "fill", stroke: [LINE, "ink"] },
      { path: scaled(RR(-104, -40, 18, 42, [14, 0, 0, 14]), k), fill: "light", stroke: [LINE, "ink"] },
      { path: scaled(chamber, k), fill: "fill", stroke: [LINE, "ink"] },
      { path: scaled(windPolygon([[-6, -40], [24, -40], [16, -24], [0, -24]]), k), fill: "ink", stroke: [4, "ink"] },
      { path: scaled(O([polar(44, 160, 28, 18), polar(44, 190, 28, 18), polar(44, 220, 28, 18)]), k), stroke: [9, "paper"] },
      ...tick([-18, -60], [-30, -80], 0.5),
      ...tick([12, -62], [16, -86], 0.66),
    ],
  };
}

function finishFlag(): Design {
  const k = 0.95;
  const x1 = -88;
  const x2 = 104;
  const height = 114;
  const top = (x: number) => -96 + 9 * Math.sin(((x - x1) / (x2 - x1)) * Math.PI * 2);
  const edge = (from: number, to: number, offset: number, steps = 6): Pt[] => Array.from({ length: steps + 1 }, (_, i) => {
    const x = from + ((to - from) * i) / steps;
    return [x, top(x) + offset];
  });
  const flag = windPolygon([...edge(x1, x2, 0, 16), ...edge(x2, x1, height, 16)]);
  const columns = 4;
  const rows = 3;
  const checks: PathCmd[] = [];
  for (let c = 0; c < columns; c++) {
    for (let r = 0; r < rows; r++) {
      if ((c + r) % 2 === 1) continue;
      const a = x1 + ((x2 - x1) * c) / columns;
      const b = x1 + ((x2 - x1) * (c + 1)) / columns;
      checks.push(...windPolygon([...edge(a, b, (height * r) / rows, 4), ...edge(b, a, (height * (r + 1)) / rows, 4)]));
    }
  }
  const tab = windPolygon([[x2 - 34, top(x2 - 34)], [x2, top(x2)], [x2, top(x2) + 34]]);
  const pole = RR(-106, -100, 16, 210, 8);
  return {
    outline: scaled(join(pole, flag, E(-98, -108, 14)), k),
    body: null,
    rock: false,
    parts: [
      { path: scaled(flag, k), fill: "fill" },
      { path: scaled(checks, k), fill: "ink" },
      { path: scaled(tab, k), fill: "accent", stroke: [6, "ink"] },
      { path: scaled(O([[-101, -80], [-101, -20]]), k), stroke: [5, "paper"] },
      { path: scaled(E(-98, -108, 14), k), fill: "accent", stroke: [6, "ink"] },
    ],
  };
}

function robot(): Design {
  const k = 0.8;
  const head = roundedPolygonPath([[-80, -60], [80, -60], [98, 72], [-98, 72]], 30);
  const ears = join(RR(-120, -4, 28, 40, 6), E(108, 14, 20, 24));
  const stalk = ribbonPath([[0, -58], [8, -94]], 9);
  const eyes = (appear: number, until?: number): Part => ({ path: scaled(join(E(-30, 2, 13, 15), E(30, 2, 13, 15)), k), fill: "accent", appear, ...(until !== undefined ? { until } : {}) });
  return {
    outline: scaled(join(head, ears, stalk, E(10, -104, 17)), k),
    body: "fill",
    rock: true,
    parts: [
      { path: scaled(O([[-72, 40], [-78, 10], [-76, -20]]), k), stroke: [9, "paper"] },
      { path: scaled(RR(-70, -34, 140, 74, 26), k), fill: "ink" },
      eyes(0.3, 0.7),
      { path: scaled(join(O([[-42, 4], [-18, 4]]), O([[18, 4], [42, 4]])), k), stroke: [7, "accent"], appear: 0.7, until: 0.84 },
      eyes(0.84),
      { path: scaled(O([[-12, 24], [0, 30], [12, 24]]), k), stroke: [6, "accent"], appear: 0.3 },
      { path: scaled(E(10, -104, 17), k), fill: "accent", stroke: [LINE, "ink"] },
    ],
  };
}

function ideaBulb(): Design {
  const k = 0.92;
  const glass: OutlinePt[] = [[0, -112], [50, -104], [80, -70], [84, -28], [66, 8], [44, 34], [40, 58, true], [-40, 58, true], [-44, 34], [-66, 8], [-84, -28], [-80, -70], [-50, -104]];
  const cap = RR(-42, 54, 84, 46, [6, 6, 16, 16]);
  const ray = (deg: number, appear: number): Part[] => {
    const a = polar(104, deg, 0, -30);
    const b = polar(124, deg, 0, -30);
    const centre: Pt = [((a[0] + b[0]) / 2) * k, ((a[1] + b[1]) / 2) * k];
    return [
      { path: scaled(capsule(a, b, 20), k), fill: "paper", stroke: [2 * (PAPER + 4), "paper"], appear, pop: centre },
      { path: scaled(capsule(a, b, 20), k), fill: "accent", stroke: [6, "ink"], appear, pop: centre },
    ];
  };
  return {
    outline: scaled(join(S(glass), cap, E(0, 104, 16, 9)), k),
    body: "fill",
    rock: false,
    parts: [
      { path: scaled(O([[-62, -30], [-60, -62], [-36, -86]]), k), stroke: [10, "paper"] },
      { path: scaled(O([[-16, 56], [-16, 10], [-26, -14], [-12, -30], [0, -12], [12, -30], [26, -14], [16, 10], [16, 56]]), k), stroke: [8, "ink"] },
      { path: scaled(cap, k), fill: "accent", stroke: [LINE, "ink"] },
      { path: scaled(join(O([[-38, 70], [38, 70]]), O([[-38, 84], [38, 84]])), k), stroke: [5, "ink"] },
      ...ray(-145, 0.5),
      ...ray(-35, 0.62),
    ],
  };
}

function microphone(): Design {
  const head = RR(-50, -122, 100, 118, 50);
  const stem = RR(-11, 0, 22, 66, 4);
  const collar = RR(-54, -16, 108, 22, 9);
  const base = RR(-64, 62, 128, 30, 15);
  // The grille: a mesh inside an inset capsule set slightly off centre.
  const [gx, gy, gr, gTop, gBottom] = [-4, -64, 34, -102, -28];
  const half = (y: number) => {
    const dy = Math.max(0, Math.abs(y - gy) - (gBottom - gTop) / 2 + gr);
    return Math.sqrt(Math.max(0, gr * gr - dy * dy));
  };
  const grille: PathCmd[] = [];
  for (let y = gTop + 10; y <= gBottom - 8; y += 15) grille.push(["M", gx - half(y), y], ["L", gx + half(y), y]);
  for (const x of [gx - 16, gx, gx + 16]) grille.push(["M", x, gTop + 4], ["L", x, gBottom - 4]);
  return {
    outline: join(head, collar, stem, base),
    body: "fill",
    rock: true,
    parts: [
      { path: grille, stroke: [5, "ink"] },
      { path: O([[-38, -60], [-36, -86], [-24, -104]]), stroke: [9, "paper"] },
      { path: join(collar, stem), fill: "ink" },
      { path: base, fill: "accent", stroke: [LINE, "ink"] },
    ],
  };
}

function thinking(): Design {
  const k = 0.85;
  const bean = rotatePoints<OutlinePt>([[-10, -104], [42, -98], [74, -62], [80, -8], [70, 48], [40, 88], [-8, 100], [-56, 86], [-82, 40], [-86, -16], [-70, -70], [-44, -98]], -6);
  const palm: OutlinePt[] = [[22, 32], [38, 22], [58, 26], [72, 40], [66, 60], [44, 66], [26, 54]];
  const finger = capsule([44, 34], [20, 12], 16);
  const hook = ribbonPath(smoothPolyline([[78, -126], [92, -142], [112, -140], [122, -122], [110, -104], [96, -94], [94, -78]], 6), 13);
  const dot = E(94, -60, 8);
  const hookCentre: Pt = [100 * k, -100 * k];
  return {
    outline: scaled(S(bean), k),
    body: "fill",
    rock: false,
    parts: [
      { path: scaled(E(-44, -8, 14, 8), k), fill: "accent" },
      { path: scaled(join(E(-22, -46, 9, 12), E(22, -50, 9, 12)), k), fill: "ink" },
      { path: scaled(join(E(-19, -52, 3), E(25, -56, 3)), k), fill: "paper" },
      { path: scaled(O([[-20, 8], [-8, 3], [4, 8]]), k), stroke: [6, "ink"] },
      { path: scaled(finger, k), fill: "accent", stroke: [LINE, "ink"], appear: 0.4, settle: [12, 18] },
      { path: scaled(S(palm), k), fill: "accent", stroke: [LINE, "ink"], appear: 0.4, settle: [12, 18] },
      { path: scaled(join(hook, dot), k), fill: "paper", stroke: [2 * 12, "paper"], appear: 0.55, pop: hookCentre },
      { path: scaled(join(hook, dot), k), fill: "ink", appear: 0.55, pop: hookCentre },
    ],
  };
}

// ─── Set 2 (doodles catalogue-2 §3) ───────────────────────────────────────

/** Points on an arc of radius `r` about (cx, cy) from `from`° to `to`°, `steps` sections. */
const arc = (r: number, from: number, to: number, cx = 0, cy = 0, steps = 10): Pt[] => Array.from({ length: steps + 1 }, (_, i) => polar(r, from + ((to - from) * i) / steps, cx, cy));
/** A wobbly round outline: `radii` spread evenly round the circle, scaled by `rx`/`ry`. */
const blob = (rx: number, ry: number, radii: readonly number[], start = -90): OutlinePt[] => radii.map((k, i) => {
  const [x, y] = polar(1, start + (360 * i) / radii.length);
  return [x * rx * k, y * ry * k];
});
/** A crescent inside a circle of radius `r`: its rim from `from`° to `to`°, its inner edge a circle moved by (dx, dy). */
const crescent = (r: number, from: number, to: number, dx: number, dy: number, cx = 0, cy = 0): PathCmd[] => {
  const outer = arc(r, from, to, cx, cy, 14);
  const inner = arc(r, to, from, cx + dx, cy + dy, 14).filter(([x, y]) => Math.hypot(x - cx, y - cy) <= r);
  return windPolygon([...outer, ...inner]);
};

function eyeball(): Design {
  const R = 96;
  const ball = blob(R, R * 0.97, [1, 1.03, 0.99, 1.02, 0.98, 1.03, 1, 0.97, 1.02, 0.99]);
  const iris: Pt = [16, -8];
  return {
    outline: S(ball),
    body: "fill",
    rock: true,
    tilt: -10,
    parts: [
      { path: crescent(R - 4, -20, 140, -16, -16), fill: "shade" },
      { path: join(O([[-90, 26], [-74, 22], [-66, 30], [-52, 22]]), O([[-74, 22], [-70, 8]]), O([[62, 70], [56, 54], [44, 52], [38, 40]])), stroke: [5, "ink"] },
      { path: E(iris[0], iris[1], 46), fill: "accent", stroke: [LINE, "ink"] },
      { path: crescent(40, 10, 150, -8, -8, iris[0], iris[1]), fill: "accentShade" },
      { path: E(iris[0] + 4, iris[1] - 2, 21), fill: "ink" },
      { path: join(E(iris[0] - 12, iris[1] - 18, 10, 9), E(iris[0] + 22, iris[1] + 16, 4.5)), fill: "paper" },
      { path: O([[-74, -30], [-62, -58], [-38, -76]]), stroke: [10, "paper"] },
    ],
  };
}

function smiley(): Design {
  const face = blob(116, 100, [1, 1.02, 0.99, 1.01, 1, 0.98, 1.02, 0.99, 1.01, 0.98, 1, 1.02]);
  const mouth: OutlinePt[] = [[-46, 10, true], [6, 2], [70, -6, true], [62, 26], [36, 54], [6, 62], [-24, 48]];
  return {
    outline: S(face),
    body: "fill",
    rock: true,
    tilt: 6,
    parts: [
      { path: crescent(108, 10, 120, -12, -14), fill: "shade" },
      { path: O([[-90, -12], [-82, -46], [-58, -72]]), stroke: [11, "paper"] },
      { path: join(E(-26, -34, 11, 17), E(30, -38, 11, 17)), fill: "ink" },
      { path: join(E(-23, -41, 4), E(33, -45, 4)), fill: "paper" },
      { path: S(mouth), fill: "ink", stroke: [5, "ink"] },
      { path: S([[-6, 50], [10, 36], [32, 36], [42, 46], [30, 56], [8, 58]]), fill: "accent" },
      { path: join(E(-64, 4, 17, 10), E(86, -10, 15, 9)), fill: "accent" },
    ],
  };
}

function brokenHeart(): Design {
  const k = 0.9;
  const heart: OutlinePt[] = [[0, -50, true], [22, -80], [58, -92], [92, -70], [100, -30], [80, 12], [42, 52], [0, 92, true], [-42, 52], [-80, 12], [-100, -30], [-92, -70], [-58, -92], [-22, -80]];
  const crack: Pt[] = [[0, -50], [14, -28], [-10, -6], [12, 18], [-8, 42], [8, 66], [0, 92]];
  const right = smoothPolyline(heart.slice(0, 8), 6);
  const left = smoothPolyline([...heart.slice(7), heart[0]!], 6);
  const half = (edge: readonly Pt[], seam: readonly Pt[], deg: number, dx: number, dy: number) => transformPath(windPolygon([...edge, ...seam]), { deg, cx: 0, cy: 92, dx, dy, scale: k });
  const rightHalf = half(right, [...crack].reverse().slice(1, -1), 7, 10, -4);
  const leftHalf = half(left, crack.slice(1, -1), -6, -10, 2);
  const at = { deg: -28, cx: 0, cy: -8 };
  const band = transformPath(RR(-62, -24, 124, 32, 12), at);
  const pad = transformPath(RR(-20, -20, 40, 24, 6), at);
  const holes = transformPath(join(E(-44, -13, 3), E(-44, -1, 3), E(-34, -7, 3), E(44, -13, 3), E(44, -1, 3), E(34, -7, 3)), at);
  return {
    outline: join(leftHalf, rightHalf),
    body: "fill",
    rock: false,
    parts: [
      { path: scaled(transformPath(O([[-78, -46], [-72, -70], [-52, -80]]), { deg: -6, cx: 0, cy: 92, dx: -10, dy: 2 }), k), stroke: [10, "paper"] },
      { path: scaled(band, k), fill: "accent", stroke: [LINE, "ink"], appear: 0.45, settle: [-14, -10] },
      { path: scaled(join(pad, holes), k), fill: "light", stroke: [4, "ink"], appear: 0.45, settle: [-14, -10] },
    ],
  };
}

function monitor(): Design {
  const k = 0.95;
  const box = RR(-112, -104, 224, 164, [30, 30, 24, 24]);
  const neck = RR(-24, 56, 48, 22, 4);
  const foot = RR(-74, 74, 148, 24, 12);
  // The pixel smile on an 11u grid, as merged runs (column, row, columns wide, rows tall), so no seams show between cells.
  const cell = 11;
  const runs: [number, number, number, number][] = [[-3, -4, 2, 2], [2, -4, 2, 2], [-4, 0, 1, 1], [4, 0, 1, 1], [-3, 1, 7, 1]];
  const smile = runs.flatMap(([cx, cy, w, h]) => RR(cx * cell - cell / 2, -26 + cy * cell - cell / 2, w * cell, h * cell, 1.5));
  return {
    outline: scaled(join(box, neck, foot), k),
    body: "fill",
    rock: true,
    tilt: -8,
    parts: [
      { path: scaled(join(neck, foot), k), fill: "shade", stroke: [LINE, "ink"] },
      { path: scaled(box, k), fill: "fill", stroke: [LINE, "ink"] },
      { path: scaled(RR(-90, -84, 154, 120, 34), k), fill: "ink" },
      { path: scaled(smile, k), fill: "accent", appear: 0.5 },
      { path: scaled(O([[-74, -46], [-70, -66], [-54, -72]]), k), stroke: [7, "paper"] },
      { path: scaled(join(E(88, -50, 10), E(88, -18, 10)), k), fill: "accent", stroke: [5, "ink"] },
      { path: scaled(join(O([[80, 14], [96, 14]]), O([[80, 28], [96, 28]]), O([[80, 42], [96, 42]])), k), stroke: [5, "ink"] },
    ],
  };
}

function keycap(): Design {
  const k = 0.95;
  const T: Pt = [0, -118];
  const Rt: Pt = [86, -76];
  const B: Pt = [0, -34];
  const L: Pt = [-86, -76];
  const L2: Pt = [-104, 30];
  const B2: Pt = [0, 86];
  const R2: Pt = [104, 30];
  // The top face's dish: the rhombus pulled in towards its centre.
  const centre: Pt = [0, -76];
  const inset = (p: Pt, s: number): Pt => [centre[0] + (p[0] - centre[0]) * s, centre[1] + (p[1] - centre[1]) * s];
  const arrow: Pt[] = [[0, -56], [34, -14], [12, -14], [12, 46], [-12, 46], [-12, -14], [-34, -14]].map(([x, y]) => [x! * 0.86, centre[1] + y! * 0.46] as Pt);
  return {
    outline: scaled(roundedPolygonPath([L, T, Rt, R2, B2, L2], 16), k),
    body: null,
    rock: false,
    parts: [
      { path: scaled(roundedPolygonPath([L, B, B2, L2], 8), k), fill: "fill", stroke: [LINE, "ink"] },
      { path: scaled(roundedPolygonPath([B, Rt, R2, B2], 8), k), fill: "shade", stroke: [LINE, "ink"] },
      { path: scaled(roundedPolygonPath([L, T, Rt, B], 14), k), fill: "accent", stroke: [LINE, "ink"] },
      { path: scaled(roundedPolygonPath([inset(L, 0.78), inset(T, 0.78), inset(Rt, 0.78), inset(B, 0.78)], 12), k), fill: "accentLight" },
      { path: scaled(windPolygon(arrow), k), fill: "ink", stroke: [4, "ink"], appear: 0.5 },
      { path: scaled(O([[-84, -40], [-82, 4]]), k), stroke: [9, "paper"] },
    ],
  };
}

function jersey(): Design {
  const k = 0.8;
  const shirt: OutlinePt[] = [[-42, -106, true], [0, -80], [42, -106, true], [96, -92], [146, -42, true], [114, -2, true], [82, -26, true], [84, 40], [82, 110, true], [0, 116], [-82, 110, true], [-84, 40], [-82, -26, true], [-114, -2, true], [-146, -42, true], [-96, -92]];
  const collar = ribbonPath(smoothPolyline([[-44, -104], [-22, -84], [0, -78], [22, -84], [44, -104]], 6), 16);
  // A broad band round each cuff: the sleeve's end edge and a parallel edge 28u up the sleeve.
  const band = (side: number): PathCmd[] => {
    const a: Pt = [146 * side, -42];
    const b: Pt = [114 * side, -2];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n: Pt = [((b[1] - a[1]) / length) * side * -1, ((a[0] - b[0]) / length) * side * -1];
    const m = 30;
    return windPolygon([a, b, [b[0] + n[0] * m * 0.9, b[1] + n[1] * m * 0.9], [a[0] + n[0] * m, a[1] + n[1] * m]]);
  };
  return {
    outline: scaled(S(shirt), k),
    body: "fill",
    rock: false,
    parts: [
      { path: scaled(join(band(-1), band(1)), k), fill: "accent", stroke: [LINE, "ink"] },
      { path: scaled(collar, k), fill: "accent", stroke: [LINE, "ink"] },
      { path: scaled(join(O([[-82, -24], [-80, 40]]), O([[82, -24], [80, 40]])), k), stroke: [5, "ink"] },
      { path: scaled(S([[24, -50], [56, -50], [56, -26], [40, -12], [24, -26]]), k), fill: "light", stroke: [5, "ink"] },
      { path: scaled(O([[-64, 20], [-62, -14], [-54, -40]]), k), stroke: [10, "paper"] },
    ],
  };
}

function trophy(): Design {
  const k = 0.95;
  const bowl: OutlinePt[] = [[-72, -90, true], [72, -90, true], [68, -42], [46, -6], [14, 12], [-14, 12], [-46, -6], [-68, -42]];
  const rim = RR(-84, -106, 168, 24, 11);
  const handle = (side: number) => ribbonPath(smoothPolyline([[64 * side, -80], [100 * side, -78], [108 * side, -50], [90 * side, -26], [52 * side, -18]], 6), 15);
  const stem = RR(-13, 8, 26, 28, 4);
  const step1 = RR(-46, 32, 92, 20, 6);
  const step2 = RR(-66, 50, 132, 26, 9);
  const handles = join(handle(-1), handle(1));
  return {
    outline: scaled(join(S(bowl), rim, handles, stem, step1, step2), k),
    body: null,
    rock: true,
    parts: [
      { path: scaled(handles, k), fill: "fill", stroke: [LINE, "ink"] },
      { path: scaled(join(stem, step1), k), fill: "fill", stroke: [LINE, "ink"] },
      { path: scaled(step2, k), fill: "shade", stroke: [LINE, "ink"] },
      { path: scaled(O([[-44, 63], [44, 63]]), k), stroke: [4, "light"] },
      { path: scaled(S(bowl), k), fill: "fill", stroke: [LINE, "ink"] },
      { path: scaled(crescent(80, 10, 100, -30, -40, 0, -84), k), fill: "shade" },
      { path: scaled(rim, k), fill: "fill", stroke: [LINE, "ink"] },
      { path: scaled(starPath(5, 28, 13, 0, -46), k), fill: "accent", stroke: [6, "ink"], appear: 0.5 },
      { path: scaled(O([[-54, -76], [-50, -46], [-36, -22]]), k), stroke: [10, "paper"] },
    ],
  };
}

function rocket(): Design {
  const k = 0.92;
  const turn = (path: readonly PathCmd[]) => transformPath(path, { deg: 28, scale: k });
  const body: OutlinePt[] = [[0, -128], [28, -104], [44, -62], [48, -14], [42, 38], [32, 64, true], [-32, 64, true], [-42, 38], [-48, -14], [-44, -62], [-28, -104]];
  const fin = (side: number) => S([[-40 * side, 0], [-76 * side, 34], [-84 * side, 86, true], [-30 * side, 58]]);
  const nozzle = RR(-26, 58, 52, 18, 5);
  const flame = (s: number) => transformPath(S([[0, 160], [-22, 120], [-28, 92], [-16, 74], [16, 74], [28, 92], [22, 120]]), { scale: s, cx: 0, cy: 74 });
  const core = (s: number) => transformPath(S([[0, 136], [-12, 108], [-10, 86], [10, 86], [12, 108]]), { scale: s, cx: 0, cy: 74 });
  // The flame: its own paper border, then accent with an ink contour and a paper core; it flares large once, then settles.
  const flameParts = (s: number, timing: PartTiming): Part[] => [
    { path: turn(flame(s)), fill: "paper", stroke: [2 * (CONTOUR + PAPER), "paper"], ...timing },
    { path: turn(flame(s)), fill: "accent", stroke: [2 * CONTOUR, "ink"], ...timing },
    { path: turn(core(s)), fill: "paper", ...timing },
  ];
  return {
    outline: turn(join(S(body), fin(-1), fin(1), nozzle)),
    body: null,
    rock: true,
    parts: [
      ...flameParts(1.3, { appear: 0.4, until: 0.68 }),
      ...flameParts(1, { appear: 0.68 }),
      { path: turn(join(fin(-1), fin(1), nozzle)), fill: "accent", stroke: [LINE, "ink"] },
      { path: turn(S(body)), fill: "fill", stroke: [LINE, "ink"] },
      { path: turn(S([[0, -128], [28, -104], [38, -80], [0, -72], [-38, -80], [-28, -104]])), fill: "shade", stroke: [5, "ink"] },
      { path: turn(E(0, -24, 22 + 5.5 + 3)), fill: "accent", stroke: [5, "ink"] },
      { path: turn(E(0, -24, 20)), fill: "light", stroke: [5, "ink"] },
      { path: turn(O([[-12, -22], [-10, -32], [-2, -36]])), stroke: [5, "paper"] },
      { path: turn(O([[-32, 30], [-36, 0], [-32, -36]])), stroke: [9, "paper"] },
    ],
  };
}

function camera(): Design {
  const k = 0.92;
  const box = RR(-122, -58, 244, 150, 28);
  const hump = RR(-52, -88, 88, 44, 12);
  const button = RR(60, -80, 38, 30, 7);
  return {
    outline: scaled(join(box, hump, button), k),
    body: null,
    rock: false,
    parts: [
      { path: scaled(button, k), fill: "shade", stroke: [LINE, "ink"] },
      { path: scaled(hump, k), fill: "fill", stroke: [LINE, "ink"] },
      { path: scaled(RR(-30, -76, 40, 16, 5), k), fill: "ink" },
      { path: scaled(box, k), fill: "fill", stroke: [LINE, "ink"] },
      { path: scaled(RR(-118, -4, 236, 58, 0), k), fill: "shade" },
      { path: scaled(join(O([[-118, -4], [118, -4]]), O([[-118, 54], [118, 54]])), k), stroke: [5, "ink"] },
      { path: scaled(E(6, 22, 62), k), fill: "light", stroke: [LINE, "ink"] },
      { path: scaled(E(6, 22, 42), k), fill: "ink" },
      { path: scaled(E(6, 22, 26), k), fill: "lens" },
      { path: scaled(join(E(-6, 8, 9), E(18, 34, 4)), k), fill: "paper" },
      { path: scaled(RR(-106, -44, 42, 26, 7), k), fill: "accent", stroke: [6, "ink"], appear: 0.55 },
      { path: scaled(O([[-98, 76], [-108, 40], [-104, 14]]), k), stroke: [8, "paper"] },
    ],
  };
}

function headphones(): Design {
  const k = 0.88;
  const band = ribbonPath(arc(98, 182, 358, 0, 0, 16), 26);
  const cup = (side: number) => RR(side < 0 ? -134 : 80, -14, 54, 100, 24);
  const cushion = (side: number) => RR(side < 0 ? -90 : 60, -4, 30, 80, 12);
  const slider = (side: number) => RR(side < 0 ? -114 : 92, -30, 22, 24, 5);
  const both = (part: (side: number) => PathCmd[]) => join(part(-1), part(1));
  return {
    outline: scaled(join(band, both(slider), both(cup), both(cushion)), k),
    body: null,
    rock: true,
    parts: [
      { path: scaled(band, k), fill: "fill", stroke: [LINE, "ink"] },
      { path: scaled(ribbonPath(arc(98, 236, 304, 0, 0, 8), 34), k), fill: "shade", stroke: [LINE, "ink"] },
      { path: scaled(O(arc(98, 196, 228, 0, 0, 4)), k), stroke: [7, "paper"] },
      { path: scaled(both(slider), k), fill: "shade", stroke: [LINE, "ink"] },
      { path: scaled(both(cushion), k), fill: "accent", stroke: [LINE, "ink"] },
      { path: scaled(both(cup), k), fill: "fill", stroke: [LINE, "ink"] },
      { path: scaled(join(E(-107, 36, 13), E(107, 36, 13)), k), fill: "shade", stroke: [5, "ink"] },
      { path: scaled(O([[-124, 60], [-124, 20], [-118, 2]]), k), stroke: [7, "paper"] },
    ],
  };
}

function pizza(): Design {
  const k = 0.9;
  const cheese: OutlinePt[] = [[-112, -80, true], [112, -80, true], [70, 6], [62, 30], [68, 62], [64, 84], [50, 86], [44, 62], [30, 78], [4, 124, true], [-40, 38], [-80, -24]];
  // The crust: a band along the top edge with four rounded bumps.
  const bumps = [-96, -48, 0, 48, 96];
  const top: Pt[] = bumps.flatMap((x, i) => (i === 0 ? [] : arc(26, 180, 360, (bumps[i - 1]! + x) / 2, -104 + (i % 2) * 3, 6)));
  const crust = windPolygon([[-124, -98], ...top, [124, -98], [118, -72], [0, -66], [-118, -72]]);
  const pepperoni = join(E(-48, -44, 20), E(30, -36, 18), E(-4, 22, 16));
  return {
    outline: scaled(join(S(cheese), crust), k),
    body: null,
    rock: true,
    tilt: 10,
    parts: [
      { path: scaled(S(cheese), k), fill: "fill", stroke: [LINE, "ink"] },
      { path: scaled(crust, k), fill: "crust", stroke: [LINE, "ink"] },
      { path: scaled(join(O([[-90, -96], [-78, -104]]), O([[-14, -96], [0, -104]]), O([[62, -96], [76, -104]])), k), stroke: [6, "light"] },
      { path: scaled(pepperoni, k), fill: "accent", stroke: [5, "ink"] },
      { path: scaled(join(E(-54, -48, 4), E(-40, -38, 3), E(26, -40, 3.5), E(-6, 18, 3.5)), k), fill: "shade" },
      { path: scaled(join(E(36, 0, 4), E(-24, -10, 4), E(10, 56, 4)), k), fill: "ink" },
      { path: scaled(O([[-82, -56], [-60, -14]]), k), stroke: [8, "paper"] },
    ],
  };
}

function thumbsUp(): Design {
  const k = 0.9;
  // A mitten fist seen from the side: the thumb stands up from its top, four curled fingers stack across its front
  // (their rounded ends make the knuckle bumps on the right), and the cuff sits under the wrist.
  const palm = RR(-58, -20, 96, 98, [26, 20, 20, 30]);
  const thumb = capsule([-30, -4], [-20, -80], 50);
  const fingers = [-16, 8, 32, 56].map((y, i) => RR(-30, y - 12, 96 - 6 * i, 25, 12.5));
  const cuff = RR(-58, 74, 96, 38, 11);
  return {
    outline: scaled(join(palm, thumb, ...fingers, cuff), k),
    body: null,
    rock: false,
    tilt: -10,
    pivot: [-10, 110 * k],
    parts: [
      { path: scaled(join(palm, thumb), k), fill: "fill", stroke: [LINE, "ink"] },
      { path: scaled(O([[-36, -64], [-38, -42]]), k), stroke: [8, "paper"] },
      { path: scaled(join(...fingers), k), fill: "fill", stroke: [6, "ink"] },
      { path: scaled(join(...fingers.map((_, i) => E(52 - 6 * i, -16 + 24 * i, 5, 4))), k), fill: "light" },
      { path: scaled(cuff, k), fill: "accent", stroke: [LINE, "ink"] },
      { path: scaled(join(O([[-46, 86], [26, 86]]), O([[-46, 98], [26, 98]])), k), stroke: [4, "ink"] },
    ],
  };
}

function sneaker(): Design {
  const k = 0.92;
  const upper: OutlinePt[] = [[-120, 26, true], [-124, -14], [-116, -48], [-96, -60], [-70, -50], [-48, -60], [-40, -90], [-18, -92], [-6, -74], [40, -44], [88, -26], [118, -8], [128, 14], [126, 26, true]];
  const sole = RR(-128, 20, 260, 38, [8, 10, 19, 19]);
  const tongue = S([[-48, -60], [-40, -90], [-18, -92], [-6, -74], [-22, -56]]);
  const toe = S([[64, 26, true], [70, -2], [96, -20], [120, -6], [128, 14], [126, 26, true]]);
  const heel = S([[-120, 26, true], [-124, -14], [-114, -42], [-94, -14], [-98, 26, true]]);
  const opening = S([[-104, -56], [-82, -48], [-56, -54], [-66, -42], [-94, -42]]);
  // Three laces crossing the lace line, each from its edge straight into the shoe.
  const ticks: PathCmd[] = [];
  const along: Pt = [46 / 61, 30 / 61];
  const into: Pt = [-along[1], along[0]];
  for (let i = 0; i < 3; i++) {
    const [x, y] = [-2 + along[0] * 18 * (i + 0.6), -71 + along[1] * 18 * (i + 0.6)];
    ticks.push(["M", x - into[0] * 2, y - into[1] * 2], ["L", x + into[0] * 22, y + into[1] * 22]);
  }
  return {
    outline: scaled(join(S(upper), sole), k),
    body: null,
    rock: false,
    tilt: -12,
    parts: [
      { path: scaled(S(upper), k), fill: "fill", stroke: [LINE, "ink"] },
      { path: scaled(join(toe, heel, tongue), k), fill: "shade", stroke: [5, "ink"] },
      { path: scaled(opening, k), fill: "ink" },
      { path: scaled(ticks, k), stroke: [8, "paper"] },
      { path: scaled(sole, k), fill: "paper", stroke: [LINE, "ink"] },
      { path: scaled(RR(-118, 32, 240, 11, 5.5), k), fill: "accent", stroke: [4, "ink"] },
      { path: scaled(O([[-80, 4], [-30, -14], [20, -10]]), k), stroke: [9, "light"] },
    ],
  };
}

function basketball(): Design {
  const R = 80;
  // The swoosh and the tick stand far enough off the ball for paper to show between them, not a merged ink contour.
  const swoosh = ribbonPath(arc(R + 32, 138, 234, 0, 0, 12), (t) => 7 + 11 * Math.sin(Math.PI * t));
  const tick = ribbonPath(arc(R + 68, 168, 202, 0, 0, 5), 14);
  return {
    outline: join(E(0, 0, R), swoosh, tick),
    body: null,
    rock: false,
    tilt: 10,
    parts: [
      { path: join(swoosh, tick), fill: "accent", stroke: [4, "ink"] },
      { path: E(0, 0, R), fill: "fill", stroke: [LINE, "ink"] },
      { path: crescent(R - 4, -30, 110, -16, -18), fill: "shade" },
      { path: join(O([[4, -R], [-8, 0], [4, R]]), O([[-R, 6], [0, -6], [R, 6]]), O([[-58, -62], [-30, -4], [-56, 62]]), O([[56, -62], [32, 4], [60, 60]])), stroke: [6, "ink"] },
      { path: O([[-64, -22], [-52, -50], [-30, -66]]), stroke: [9, "paper"] },
    ],
  };
}

// ─── Set 3 (doodles catalogue-3 §3) ───────────────────────────────────────

/** A point moved like `transformPath` moves a path. */
const movePoint = (point: Pt, options: Parameters<typeof transformPath>[1]): Pt => {
  const [command] = transformPath([["M", point[0], point[1]]], options);
  return [command![1] as number, command![2] as number];
};

function cassette(): Design {
  const k = 0.92;
  const shell = roundedPolygonPath([[-130, -84], [132, -87], [134, 82], [-128, 85]], 20);
  // A toothed hub: six square teeth round a ring, one closed outline.
  const hub = (cx: number, turn: number): PathCmd[] => {
    const points: Pt[] = [];
    for (let i = 0; i < 6; i++) {
      const a = turn + i * 60;
      points.push(polar(8, a - 22, cx, -2), polar(13, a - 12, cx, -2), polar(13, a + 12, cx, -2), polar(8, a + 22, cx, -2));
    }
    return windPolygon(points);
  };
  const notch = roundedPolygonPath([[-74, 86], [-56, 50], [58, 50], [76, 86]], 6);
  return {
    outline: scaled(shell, k),
    body: "fill",
    rock: false,
    parts: [
      { path: scaled(O([[-116, 58], [-118, 10], [-112, -34]]), k), stroke: [9, "paper"] },
      { path: scaled(roundedPolygonPath([[-108, -72], [110, -74], [110, -34], [-108, -32]], 9), k), fill: "accent", stroke: [LINE, "ink"] },
      { path: scaled(join(O([[-88, -56], [-62, -60], [-40, -53], [-12, -58], [8, -54]]), O([[30, -56], [52, -57]])), k), stroke: [5, "ink"] },
      { path: scaled(RR(-92, -26, 184, 50, 25), k), fill: "light", stroke: [LINE, "ink"] },
      { path: scaled(RR(-28, -12, 56, 20, 5), k), fill: "shade" },
      { path: scaled(join(E(-50, -2, 21), E(50, -2, 21)), k), fill: "ink" },
      { path: scaled(join(hub(-50, 8), hub(50, -14)), k), fill: "paper" },
      { path: scaled(join(E(-50, -2, 3.5), E(50, -2, 3.5)), k), fill: "ink" },
      { path: scaled(notch, k), fill: "shade", stroke: [LINE, "ink"] },
      { path: scaled(join(E(-30, 70, 5), E(30, 70, 5), E(-116, 70, 4), E(118, 68, 4)), k), fill: "ink" },
    ],
  };
}

function burger(): Design {
  const k = 0.95;
  const top = S([[-112, -30, true], [-110, -58], [-88, -86], [-48, -104], [2, -110], [52, -103], [90, -84], [110, -56], [114, -30, true], [0, -26]]);
  // The lettuce: a frill whose lower edge waves in five soft uneven ruffles.
  const frill: OutlinePt[] = [[-120, -42, true], [120, -44, true], [122, -26]];
  for (let i = 0; i <= 10; i++) {
    const x = 116 - (232 * i) / 10 + (i % 3) * 2;
    frill.push([x, i % 2 === 0 ? -16 + (i % 4 === 0 ? 2 : -1) : -1 + (i % 3) * 2]);
  }
  frill.push([-122, -26]);
  const lettuce = S(frill);
  const cheese = S([[-110, -30, true], [108, -30, true], [106, 0], [94, 18, true], [62, 10], [52, 16], [52, 32], [44, 42], [35, 35], [34, 14], [0, 10], [-68, 12], [-94, 24, true], [-108, 2]]);
  const patty = RR(-114, 4, 228, 40, 20);
  const bottom = S([[-108, 36, true], [110, 36, true], [106, 60], [82, 72], [0, 76], [-80, 72], [-104, 60]]);
  const seeds = join(...([[-62, -76, -30], [-20, -90, 10], [24, -84, -20], [64, -70, 28], [-30, -60, 60], [36, -54, -60]] as const).map(([x, y, deg]) => transformPath(RR(-7, -3.5, 14, 7, 3.5), { deg, dx: x, dy: y })));
  return {
    outline: scaled(join(top, lettuce, cheese, patty, bottom), k),
    body: null,
    rock: true,
    parts: [
      { path: scaled(bottom, k), fill: "fill", stroke: [LINE, "ink"] },
      { path: scaled(patty, k), fill: "patty", stroke: [LINE, "ink"] },
      { path: scaled(join(O([[-88, 24], [-64, 22]]), O([[-24, 32], [4, 30]]), O([[64, 30], [86, 26]])), k), stroke: [5, "light"] },
      { path: scaled(cheese, k), fill: "accent", stroke: [LINE, "ink"] },
      { path: scaled(lettuce, k), fill: "leaf", stroke: [LINE, "ink"] },
      { path: scaled(top, k), fill: "fill", stroke: [LINE, "ink"] },
      { path: scaled(seeds, k), fill: "paper" },
      { path: scaled(O([[-92, -48], [-80, -72], [-56, -88]]), k), stroke: [9, "paper"] },
      { path: scaled(O([[-84, 52], [-60, 62]]), k), stroke: [7, "light"] },
    ],
  };
}

function ghost(): Design {
  const k = 0.95;
  const body = rotatePoints<OutlinePt>([
    [0, -112], [48, -104], [80, -74], [92, -30], [94, 20], [98, 64],
    [86, 96], [64, 108], [44, 100], [32, 84, true], [18, 100], [-2, 110], [-22, 100], [-34, 84, true], [-46, 100], [-66, 108], [-86, 96],
    [-98, 64], [-94, 20], [-92, -30], [-80, -74], [-48, -104],
  ], -5);
  const shade = rotatePoints<OutlinePt>([[64, -86], [84, -48], [90, 6], [94, 60], [84, 90], [72, 56], [72, 0], [66, -50]], -5);
  return {
    outline: scaled(S(body), k),
    body: "fill",
    rock: true,
    tilt: 8,
    parts: [
      { path: scaled(S(shade), k), fill: "shade" },
      { path: scaled(O([[-76, -26], [-72, -60], [-50, -86]]), k), stroke: [10, "paper"] },
      { path: scaled(join(E(-30, -36, 12, 17), E(28, -40, 12, 17)), k), fill: "ink" },
      { path: scaled(join(E(-26, -43, 4.5), E(32, -47, 4.5)), k), fill: "paper" },
      { path: scaled(join(E(-58, -6, 15, 9), E(56, -10, 15, 9)), k), fill: "accent" },
      { path: scaled(S([[-2, -14], [8, -12], [10, 0], [2, 8], [-6, 2], [-8, -8]]), k), fill: "ink", stroke: [4, "ink"] },
    ],
  };
}

function crown(): Design {
  const k = 0.95;
  const turn = (path: readonly PathCmd[]) => transformPath(path, { deg: -8, scale: k });
  const tips: Pt[] = [[-118, -60], [2, -92], [114, -64]];
  const body = roundedPolygonPath([[-108, 62], tips[0]!, [-56, -12], tips[1]!, [60, -16], tips[2]!, [110, 60], [0, 66]], 9);
  const balls = join(...tips.map(([x, y]) => E(x, y - 12, 16)));
  const band = roundedPolygonPath([[-112, 14], [112, 12], [110, 58], [0, 64], [-108, 62]], 6);
  return {
    outline: turn(join(body, balls)),
    body: null,
    rock: false,
    parts: [
      { path: turn(balls), fill: "fill", stroke: [LINE, "ink"] },
      { path: turn(body), fill: "fill", stroke: [LINE, "ink"] },
      { path: turn(windPolygon([[60, -16], [114, -64], [111, 12], [76, 12]])), fill: "shade" },
      { path: turn(band), fill: "accent", stroke: [LINE, "ink"] },
      { path: turn(join(E(-62, 37, 12), E(0, 38, 16), E(62, 36, 12))), fill: "gem", stroke: [5, "ink"] },
      { path: turn(join(E(-66, 33, 4), E(-5, 32, 5), E(58, 32, 4))), fill: "paper" },
      { path: turn(join(...tips.map(([x, y]) => E(x - 5, y - 17, 4.5)))), fill: "paper" },
      { path: turn(O([[-106, -34], [-103, -2]])), stroke: [9, "paper"] },
    ],
  };
}

function planet(): Design {
  const k = 0.9;
  const R = 70;
  const ring = { deg: -18 };
  const ellipse = (rx: number, ry: number, from: number, to: number, steps = 24): Pt[] => Array.from({ length: steps + 1 }, (_, i) => {
    const a = ((from + ((to - from) * i) / steps) * Math.PI) / 180;
    return movePoint([rx * Math.cos(a), ry * Math.sin(a)], ring);
  });
  const [outerX, outerY, innerX, innerY] = [134, 36, 104, 21];
  const fullRing = windPolygon(ellipse(outerX, outerY, 0, 360, 48));
  // The ring's front half (below the planet's middle), filled without a contour so it joins the back ring seamlessly,
  // then its two edges stroked over the planet.
  const front = windPolygon([...ellipse(outerX, outerY, -4, 184), ...ellipse(innerX, innerY, 184, -4)]);
  const edges = join(O(ellipse(outerX, outerY, -2, 182, 18)), O(ellipse(innerX, innerY, 4, 176, 18)));
  const star = sparklePath(18, 94, -98, 0.34);
  return {
    outline: scaled(join(E(0, 0, R), fullRing), k),
    body: null,
    rock: true,
    tilt: -10,
    parts: [
      { path: scaled(transformPath(ellipsePath(0, 0, outerX, outerY), ring), k), fill: "accent", stroke: [LINE, "ink"] },
      { path: scaled(transformPath(ellipsePath(0, 0, innerX, innerY), ring), k), fill: "paper", stroke: [LINE, "ink"] },
      { path: scaled(E(0, 0, R), k), fill: "fill", stroke: [LINE, "ink"] },
      { path: scaled(crescent(R - 4, 10, 120, -12, -14), k), fill: "shade" },
      { path: scaled(join(E(-24, -32, 14, 11), E(30, -18, 9, 7)), k), fill: "shade", stroke: [5, "ink"] },
      { path: scaled(O(arc(54, 196, 238, 0, 0, 4)), k), stroke: [9, "paper"] },
      { path: scaled(front, k), fill: "accent" },
      { path: scaled(edges, k), stroke: [LINE, "ink"] },
      { path: scaled(star, k), fill: "paper", stroke: [2 * (PAPER + 1), "paper"], appear: 0.5 },
      { path: scaled(star, k), fill: "accent", stroke: [LINE, "ink"], appear: 0.5 },
    ],
  };
}

function phone(): Design {
  const k = 0.95;
  const lean = { deg: -8, scale: k };
  const turn = (path: readonly PathCmd[]) => transformPath(path, lean);
  const shell = roundedPolygonPath([[-70, -116], [70, -120], [73, 118], [-68, 121]], 26);
  // The notification bubble: an accent disc with a short tail towards the phone's corner and a paper heart.
  const centre: Pt = [70, -110];
  const rim: OutlinePt[] = [];
  for (let deg = 150; deg < 460; deg += 30) rim.push(polar(34, deg, centre[0], centre[1]));
  const bubble = S([[centre[0] - 40, centre[1] + 36, true], ...rim]);
  const heart = S(([[0, -5, true], [5, -11], [12, -12], [17, -7], [17, 0], [10, 8], [0, 16, true], [-10, 8], [-17, 0], [-17, -7], [-12, -12], [-5, -11]] as OutlinePt[]).map((p): OutlinePt => (p.length === 3 ? [p[0] * 1.15 + centre[0], p[1] * 1.15 + centre[1] - 1, true] : [p[0] * 1.15 + centre[0], p[1] * 1.15 + centre[1] - 1])));
  const pop = movePoint(centre, lean);
  return {
    outline: turn(shell),
    body: "fill",
    rock: false,
    tilt: -14,
    parts: [
      { path: turn(RR(-56, -98, 112, 190, 14)), fill: "ink" },
      { path: turn(join(RR(-44, -60, 62, 20, 10), RR(-12, -30, 56, 20, 10))), fill: "light" },
      { path: turn(RR(-44, 0, 40, 20, 10)), fill: "accent" },
      { path: turn(join(RR(-18, -112, 36, 8, 4), RR(-20, 104, 40, 7, 3.5))), fill: "ink" },
      { path: turn(O([[-62, 60], [-63, 10]])), stroke: [5, "paper"] },
      { path: turn(bubble), fill: "paper", stroke: [2 * (PAPER + 2), "paper"], appear: 0.45, pop },
      { path: turn(bubble), fill: "accent", stroke: [LINE, "ink"], appear: 0.45, pop },
      { path: turn(heart), fill: "paper", appear: 0.45, pop },
      { path: turn(O([[44, -122], [50, -132], [62, -138]])), stroke: [5, "paper"], appear: 0.45, pop },
    ],
  };
}

const DESIGNS: Readonly<Record<string, () => Design>> = {
  "doodle-cutout-pocket-heart": pocketHeart,
  "doodle-cutout-spark-flame": sparkFlame,
  "doodle-cutout-controller": controller,
  "doodle-cutout-joystick": joystick,
  "doodle-cutout-handheld": handheld,
  "doodle-cutout-skateboard": skateboard,
  "doodle-cutout-peace": peace,
  "doodle-cutout-football": football,
  "doodle-cutout-whistle": whistle,
  "doodle-cutout-finish-flag": finishFlag,
  "doodle-cutout-robot": robot,
  "doodle-cutout-idea-bulb": ideaBulb,
  "doodle-cutout-microphone": microphone,
  "doodle-cutout-thinking": thinking,
  "doodle-cutout-eyeball": eyeball,
  "doodle-cutout-smiley": smiley,
  "doodle-cutout-broken-heart": brokenHeart,
  "doodle-cutout-monitor": monitor,
  "doodle-cutout-keycap": keycap,
  "doodle-cutout-jersey": jersey,
  "doodle-cutout-trophy": trophy,
  "doodle-cutout-rocket": rocket,
  "doodle-cutout-camera": camera,
  "doodle-cutout-headphones": headphones,
  "doodle-cutout-pizza": pizza,
  "doodle-cutout-thumbs-up": thumbsUp,
  "doodle-cutout-sneaker": sneaker,
  "doodle-cutout-basketball": basketball,
  "doodle-cutout-cassette": cassette,
  "doodle-cutout-burger": burger,
  "doodle-cutout-ghost": ghost,
  "doodle-cutout-crown": crown,
  "doodle-cutout-planet": planet,
  "doodle-cutout-phone": phone,
};

const designs = new Map<string, Design>();
/** The design of `variant` (built once). */
export function cutoutDesign(variant: string): Design {
  const key = DESIGNS[variant] ? variant : "doodle-cutout-pocket-heart";
  let design = designs.get(key);
  if (!design) {
    design = DESIGNS[key]!();
    if (design.rock && design.parts.some((part) => part.pop)) throw new Error(`${key}: a rocking sticker turns about one pivot, so no part pops about its own`);
    designs.set(key, design);
  }
  return design;
}

function build(input: GraphicBuildInput): GraphicBuildResult {
  const design = cutoutDesign(input.variant);
  const ph = decorativePhases(input.fromMs, input.toMs);
  const u = input.u;
  const fill = input.colours.fill!;
  const paper = input.colours.paper!;
  const accent = input.colours.accent!;
  const ink = input.colours.ink!;
  // Derived tints: a lit `light`, and shaded `shade`/`accentShade` faces and a `lens` glass, all opaque.
  const colours: Readonly<Record<Role, string>> = { fill, accent, ink, paper, light: mixColour(fill, paper, 0.55), shade: mixColour(fill, ink, 0.2), accentShade: mixColour(accent, ink, 0.16), accentLight: mixColour(accent, paper, 0.45), crust: mixColour(mixColour(fill, accent, 0.45), ink, 0.08), lens: mixColour(accent, ink, 0.55), leaf: mixColour(accent, ink, 0.24), patty: mixColour(fill, ink, 0.5), gem: mixColour(accent, ink, 0.38) };
  const [pivotX, pivotY] = design.pivot ?? [0, 0];
  const local = (path: readonly PathCmd[]) => transformPath(path, { dx: -pivotX, dy: -pivotY, scale: u });

  // The slap: the sticker appears small and turned, overshoots and settles; the outro shrinks it to 0.7 and takes it off.
  const startMs = introAt(ph, 0.04);
  const endMs = outroAt(ph, 0.86);
  const tilt = design.tilt ?? -6;
  const scale: Frames = [[startMs, 0.65], [introAt(ph, 0.6), 1.06, "out"], [ph.introEnd, 1, "inOut"], [ph.outroStart, 1], [endMs, 0.7, "in"]];
  const track: Track = {
    x: [[startMs, input.centerPx.x + pivotX * u]],
    y: [[startMs, input.centerPx.y + pivotY * u]],
    sx: scale,
    sy: scale,
    rz: [[startMs, tilt], [introAt(ph, 0.6), -tilt / 6, "out"], [ph.introEnd, 0, "inOut"]],
  };
  const outline = local(design.outline);
  const lead = design.body ? 2 : 1;
  const layers = [
    { path: outline, fill: colours.ink, stroke: { widthPx: 2 * CONTOUR * u, colour: colours.ink } },
    ...(design.body ? [{ path: outline, fill: colours[design.body] }] : []),
    ...design.parts.map((part) => ({
      path: local(part.path),
      ...(part.fill ? { fill: colours[part.fill] } : {}),
      ...(part.stroke ? { stroke: { widthPx: part.stroke[0] * u, colour: colours[part.stroke[1]] } } : {}),
    })),
  ];
  const pieces: ShapePiece[] = stickerPieces({ id: "st", z: 0, fromMs: startMs, toMs: endMs, track, silhouette: outline, paper, layers }).map((piece) => {
    // The paper's even border: the outline stroked as wide as the contour and the paper margin on both sides.
    if (piece.id === "st:paper") return { ...piece, stroke: { widthPx: 2 * (CONTOUR + PAPER) * u, colour: paper } };
    const part = design.parts[Number(piece.id.slice(3)) - lead];
    return part ? timePart(piece, part.pop ? { ...part, pop: [part.pop[0] - pivotX, part.pop[1] - pivotY] } : part, ph, u) : piece;
  });
  const box = restBox(pieces, input.measure, ph, input.centerPx);
  if (!design.rock) return { pieces, box };
  const holding = pieces.filter((piece) => piece.toMs > ph.introEnd);
  const rocked = new Map(withHoldMotion(holding, { kind: "rock", degrees: ROCK_DEGREES }, ph).map((piece) => [piece.id, piece]));
  const out: Piece[] = pieces.map((piece) => rocked.get(piece.id) ?? piece);
  return { pieces: out, box };
}

export const doodleCutoutProgram: GraphicProgram = { family: "doodle-cutout", build };
