import { describe, expect, test } from "bun:test";
import { kf, type Measure, type Piece } from "@narriflow/caption-scene";
import { motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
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
  test("ten icons, everyday ones before seasonal ones; the rows that move declare decorative hold motion, and only they", () => {
    expect(TEMPLATES.map((template) => template.id.replace("doodle-cozy-", ""))).toEqual(["warm-mug", "sun", "sprout", "raindrop", "mushroom", "pie", "leaf", "acorn", "pumpkin", "scarf"]);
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
