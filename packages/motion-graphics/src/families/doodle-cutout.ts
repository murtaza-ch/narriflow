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

type Role = "fill" | "accent" | "ink" | "paper" | "light";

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
  const colours: Readonly<Record<Role, string>> = { fill, accent: input.colours.accent!, ink: input.colours.ink!, paper, light: mixColour(fill, paper, 0.55) };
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
