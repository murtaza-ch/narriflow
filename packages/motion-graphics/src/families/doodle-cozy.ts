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

type Role = "fill" | "accent" | "ink" | "light" | "shade" | "cream" | "stem";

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
  const colours: Readonly<Record<Role, string>> = { fill, accent, ink, light: mixColour(fill, "#FFFFFF", 0.5), shade: mixColour(fill, ink, 0.22), cream: mixColour(fill, "#FFFFFF", 0.78), stem: mixColour(accent, ink, 0.3) };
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
