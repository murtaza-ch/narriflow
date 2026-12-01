import { describe, expect, test } from "bun:test";
import { kf, type Measure, type Piece } from "@narriflow/caption-scene";
import { motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { decorativePhases, holdCycles } from "../kit/hold-motion";
import { cutoutDesign } from "./doodle-cutout";

const measure: Measure = (text, _face, sizePx) => ({ advance: text.length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const TEMPLATES = motionGraphicTemplates.filter((template) => template.family === "doodle-cutout");
const CANVAS = { width: 1080, height: 1920 };

function pieces(id: string, toMs: number, colours: Record<string, string> = {}): Piece[] {
  const template = TEMPLATES.find((candidate) => candidate.id === id)!;
  return buildMotionGraphic(
    { id: "g", templateId: id, centerX: template.defaults.centerX, centerY: template.defaults.centerY, scale: 1, fields: {}, images: {}, fonts: {}, colours },
    { canvas: CANVAS, measure, fromMs: 0, toMs, zBase: 0 },
  )!.pieces;
}

/** Every key time of `piece`, with its channel. */
const keys = (piece: Piece): [string, number][] =>
  Object.entries({ ...piece.track, ...(piece.clip ? { clipX1: piece.clip.x1, clipY1: piece.clip.y1, clipX2: piece.clip.x2, clipY2: piece.clip.y2 } : {}) }).flatMap(([channel, frames]) =>
    channel === "colour" ? [] : (frames as readonly (readonly [number, number])[]).map((frame): [string, number] => [channel, frame[0]]),
  );

describe("doodle-cutout", () => {
  test("twenty-eight stickers; the rows that rock declare decorative hold motion, and only they", () => {
    expect(TEMPLATES).toHaveLength(28);
    for (const template of TEMPLATES) expect([template.id, template.holdMotion === "decorative"]).toEqual([template.id, cutoutDesign(template.variant).rock]);
  });

  test.each(TEMPLATES.map((template) => [template.id] as const))("%s: settles by the intro's end and keys nothing else until the outro, at 1 s and 4 s", (id) => {
    for (const toMs of [1000, 4000]) {
      const ph = decorativePhases(0, toMs);
      const cycles = holdCycles(ph);
      for (const piece of pieces(id, toMs)) {
        for (const [channel, t] of keys(piece)) {
          const inHold = t > ph.introEnd + 1e-6 && t < ph.outroStart - 1e-6;
          // The rock keys only rotation, only inside its complete cycles.
          const rocking = channel === "rz" && cycles.count > 0 && t <= cycles.endMs + 1e-6;
          if (inHold && !rocking) throw new Error(`${id} ${toMs} ms: ${piece.id} keys ${channel} at ${t}`);
        }
        expect(piece.fromMs < ph.introEnd).toBe(true);
      }
    }
  });

  test.each(TEMPLATES.map((template) => [template.id] as const))("%s: one opaque sticker on one pivot, a paper border, a gentle rock", (id) => {
    const toMs = 4000;
    const ph = decorativePhases(0, toMs);
    const all = pieces(id, toMs, { paper: "#ABCDEF" });
    expect(all.length).toBeLessThanOrEqual(64);
    const paper = all.find((piece) => piece.id.endsWith("st:paper"))!;
    expect(paper.kind === "shape" && paper.fill?.colour === "#ABCDEF" && paper.stroke?.colour === "#ABCDEF").toBe(true);
    for (const piece of all) {
      expect(piece.track.o === undefined && piece.kind === "shape" && piece.fill?.alpha === undefined && piece.stroke?.alpha === undefined && !piece.shadows && !piece.track.blur).toBe(true);
    }
    const design = cutoutDesign(id);
    const holding = all.filter((piece) => piece.toMs > ph.introEnd);
    if (design.rock) {
      const pivots = new Set(holding.map((piece) => `${kf(ph.introEnd, piece.track.x!).toFixed(3)},${kf(ph.introEnd, piece.track.y!).toFixed(3)}`));
      expect(pivots.size).toBe(1);
      const swing = Math.max(...holding.flatMap((piece) => piece.track.rz!.filter((frame) => frame[0] > ph.introEnd).map((frame) => Math.abs(frame[1]))));
      expect(swing).toBeCloseTo(1.5, 6);
    }
  });
});
