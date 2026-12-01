import { describe, expect, test } from "bun:test";
import { ellipsePath, kf, type Measure, type PathCmd, type Piece, type ShapePiece } from "@narriflow/caption-scene";
import { motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { contrastRatio } from "../kit/colour";
import { decorativePhases, holdCycles } from "../kit/hold-motion";
import { cozyDesign } from "./doodle-cozy";

const measure: Measure = (text, _face, sizePx) => ({ advance: text.length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const TEMPLATES = motionGraphicTemplates.filter((template) => template.family === "doodle-cozy");
/** 9:16 at scale 1: one unit is one px. */
const CANVAS = { width: 1080, height: 1920 };

function pieces(id: string, toMs: number): Piece[] {
  const template = TEMPLATES.find((candidate) => candidate.id === id)!;
  return buildMotionGraphic(
    { id: "g", templateId: id, centerX: template.defaults.centerX, centerY: template.defaults.centerY, scale: 1, fields: {}, images: {}, fonts: {}, colours: {} },
    { canvas: CANVAS, measure, fromMs: 0, toMs, zBase: 0 },
  )!.pieces;
}

const keys = (piece: Piece): [string, number][] =>
  Object.entries({ ...piece.track, ...(piece.clip ? { clipX1: piece.clip.x1, clipY1: piece.clip.y1, clipX2: piece.clip.x2, clipY2: piece.clip.y2 } : {}) }).flatMap(([channel, frames]) =>
    channel === "colour" ? [] : (frames as readonly (readonly [number, number])[]).map((frame): [string, number] => [channel, frame[0]]),
  );

describe("doodle-cozy", () => {
  test("twenty-five icons: set 1's everyday then seasonal ones, then set 2's, then set 3's; the rows that move declare decorative hold motion, and only they", () => {
    expect(TEMPLATES.map((template) => template.id.replace("doodle-cozy-", ""))).toEqual([
      ...["warm-mug", "sun", "sprout", "raindrop", "mushroom", "pie", "leaf", "acorn", "pumpkin", "scarf"],
      ...["cloud", "rainbow", "donut", "ice-cream", "cookie", "cherries", "book", "candle", "moon", "cactus"],
      ...["teapot", "strawberry", "cupcake", "envelope", "balloon"],
    ]);
    for (const template of TEMPLATES) expect([template.id, template.holdMotion === "decorative"]).toEqual([template.id, cozyDesign(template.variant).hold !== "still"]);
  });

  test.each(TEMPLATES.map((template) => [template.id] as const))("%s: settles by the intro's end and keys nothing else until the outro, at 1 s and 4 s", (id) => {
    const hold = cozyDesign(id).hold;
    for (const toMs of [1000, 4000]) {
      const ph = decorativePhases(0, toMs);
      const cycles = holdCycles(ph);
      for (const piece of pieces(id, toMs)) {
        for (const [channel, t] of keys(piece)) {
          const inHold = t > ph.introEnd + 1e-6 && t < ph.outroStart - 1e-6;
          const moving = cycles.count > 0 && t <= cycles.endMs + 1e-6 && channel === (hold === "rock" ? "rz" : hold === "bob" ? "y" : "");
          if (inHold && !moving) throw new Error(`${id} ${toMs} ms: ${piece.id} keys ${channel} at ${t}`);
        }
      }
    }
  });

  test.each(TEMPLATES.map((template) => [template.id] as const))("%s: opaque pieces on one pivot, a gentle rock or a 3 u bob", (id) => {
    const toMs = 4000;
    const ph = decorativePhases(0, toMs);
    const all = pieces(id, toMs);
    expect(all.length).toBeLessThanOrEqual(64);
    for (const piece of all) expect(piece.track.o === undefined && piece.kind === "shape" && piece.fill?.alpha === undefined && piece.stroke?.alpha === undefined && !piece.track.blur).toBe(true);
    const holding = all.filter((piece) => piece.toMs > ph.introEnd);
    // Every part but a popping one (a still icon's crumb) sits on the icon's one pivot.
    const parts = cozyDesign(id).parts;
    const onPivot = holding.filter((piece) => !parts[Number(/:p(\d+)/.exec(piece.id)![1])]!.pop);
    const pivots = new Set(onPivot.map((piece) => `${kf(ph.introEnd, piece.track.x!).toFixed(3)},${kf(ph.introEnd, piece.track.y!).toFixed(3)}`));
    expect(pivots.size).toBe(1);
    const hold = cozyDesign(id).hold;
    const after = (piece: Piece, channel: "rz" | "y") => (piece.track[channel] ?? []).filter((frame) => frame[0] > ph.introEnd && frame[0] < ph.outroStart);
    if (hold === "rock") expect(Math.max(...holding.flatMap((piece) => after(piece, "rz").map((frame) => Math.abs(frame[1]))))).toBeCloseTo(1.5, 6);
    if (hold === "bob") {
      const rest = kf(ph.introEnd, holding[0]!.track.y!);
      expect(Math.max(...holding.flatMap((piece) => after(piece, "y").map((frame) => Math.abs(frame[1] - rest))))).toBeCloseTo(3, 6);
    }
  });
});

/** Backdrops of the exposure check: the Graphics panel's dark tile and bright footage. */
const DARK = "#2A2A2A";
const BRIGHT = "#F2F1EC";
const MIN_CONTRAST = 3;

/** A path's subpaths as polygons (curves flattened), moved by (dx, dy). */
function polygons(path: readonly PathCmd[], dx: number, dy: number): [number, number][][] {
  const out: [number, number][][] = [];
  let current: [number, number][] = [];
  for (const command of path) {
    if (command[0] === "M") {
      if (current.length > 0) out.push(current);
      current = [[command[1] + dx, command[2] + dy]];
    } else if (command[0] === "L") current.push([command[1] + dx, command[2] + dy]);
    else if (command[0] === "C") {
      const [x0, y0] = current.at(-1)!;
      for (let step = 1; step <= 8; step++) {
        const t = step / 8;
        const [a, b, c, d] = [(1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t ** 2, t ** 3];
        current.push([a * x0 + b * (command[1] + dx) + c * (command[3] + dx) + d * (command[5] + dx), a * y0 + b * (command[2] + dy) + c * (command[4] + dy) + d * (command[6] + dy)]);
      }
    }
  }
  if (current.length > 0) out.push(current);
  return out;
}

/** Nonzero winding of (x, y) over `rings`, as both renderers fill. */
function inside(rings: readonly (readonly [number, number])[][], x: number, y: number): boolean {
  let winding = 0;
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const [x1, y1] = ring[i]!;
      const [x2, y2] = ring[(i + 1) % ring.length]!;
      const cross = (x2 - x1) * (y - y1) - (x - x1) * (y2 - y1);
      if (y1 <= y && y2 > y && cross > 0) winding++;
      else if (y1 > y && y2 <= y && cross < 0) winding--;
    }
  }
  return winding !== 0;
}

/**
 * Every exposed detail that would vanish on a backdrop, at rest (`atMs`): a stroke-only line, or an ink fill that is no body's
 * contour, with a sample point over no filled piece below it. It must reach 3:1 on the dark tile by its own colour, and 3:1 on
 * bright footage by its colour or by its ink edge (the `…:ink` stroke under it).
 */
function vanishingDetails(pieces: readonly Piece[], atMs: number, ink: string): string[] {
  const shapes = pieces.filter((piece): piece is ShapePiece => piece.kind === "shape").sort((a, b) => a.z - b.z);
  const placed = (piece: ShapePiece) => polygons(piece.path, kf(atMs, piece.track.x!), kf(atMs, piece.track.y!));
  const out: string[] = [];
  shapes.forEach((piece, index) => {
    const edge = piece.id.endsWith(":ink") && !piece.fill;
    const line = !piece.fill && piece.stroke;
    const inkFill = piece.fill?.colour === ink && !piece.id.endsWith(":ink");
    if (edge || !(line || inkFill)) return;
    const below = shapes.slice(0, index).filter((other) => other.fill && other.fromMs <= atMs && other.toMs > atMs).flatMap(placed);
    if (placed(piece).flat().every(([x, y]) => inside(below, x, y))) return;
    const colour = line ? piece.stroke!.colour : piece.fill!.colour;
    const edgeColour = shapes.find((other) => other.id === `${piece.id}:ink`)?.stroke?.colour;
    if (contrastRatio(colour, DARK) < MIN_CONTRAST) out.push(`${piece.id}: ${colour} on ${DARK} ${contrastRatio(colour, DARK).toFixed(2)}:1`);
    const bright = Math.max(contrastRatio(colour, BRIGHT), edgeColour ? contrastRatio(edgeColour, BRIGHT) : 0);
    if (bright < MIN_CONTRAST) out.push(`${piece.id}: ${colour} (edge ${edgeColour ?? "none"}) on ${BRIGHT} ${bright.toFixed(2)}:1`);
  });
  return out;
}

describe("doodle-cozy exposed details", () => {
  test("the check catches an ink-only stem out in the open, and passes it inside a body or with a light core in an ink edge", () => {
    const track = { x: [[0, 100]], y: [[0, 100]] } as const;
    const base = { kind: "shape", fromMs: 0, toMs: 4000, track } as const;
    const body: ShapePiece = { ...base, id: "body", z: 0, path: ellipsePath(0, 0, 40), fill: { colour: "#FFAE86" } };
    const stem = (colour: string, path: PathCmd[]): ShapePiece => ({ ...base, id: "stem", z: 2, path, stroke: { widthPx: 8, colour } });
    const out: PathCmd[] = [["M", 0, -30], ["L", 0, -70]];
    const over: PathCmd[] = [["M", 0, -10], ["L", 0, 20]];
    expect(vanishingDetails([body, stem("#302821", out)], 400, "#302821")).toHaveLength(1);
    expect(vanishingDetails([body, stem("#302821", over)], 400, "#302821")).toEqual([]);
    const edge: ShapePiece = { ...base, id: "stem:ink", z: 1, path: out, stroke: { widthPx: 15, colour: "#302821" } };
    expect(vanishingDetails([body, edge, stem("#FFAE86", out)], 400, "#302821")).toEqual([]);
  });

  test.each(TEMPLATES.map((template) => [template.id] as const))("%s: every exposed stroke reads on the dark tile and on bright footage", (id) => {
    const template = TEMPLATES.find((candidate) => candidate.id === id)!;
    const ph = decorativePhases(0, 4000);
    expect(vanishingDetails(pieces(id, 4000), ph.introEnd, template.defaults.colours!.ink!)).toEqual([]);
  });
});
