import { describe, expect, test } from "bun:test";
import { evaluatePiece, type Measure, type Piece, pieceBounds } from "@narriflow/caption-scene";
import { motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { decorativePhases } from "../kit/hold-motion";

const measure: Measure = (text, _face, sizePx, letterSpacingEm) => ({
  advance: [...text].length * (0.55 + letterSpacingEm) * sizePx - letterSpacingEm * sizePx,
  inkTop: -0.72 * sizePx,
  inkBottom: 0.2 * sizePx,
  ascent: 1.1 * sizePx,
  descent: 0.3 * sizePx,
});

const FROM = 500;
const TEMPLATES = motionGraphicTemplates.filter((template) => template.family === "doodle-word");
/** The badge pieces the word sits on (its opaque backing). */
const BACKING = /:(panel|badge|strip|pennant|tag)$/;
const WORDS = ["", "Nice!", "W", "Extraordinar", "مرحبا بكم", "这是一个关于剪辑", "这是一个关于剪辑的好问题吗", "Big 🔥🚀 win"];

function build(id: string, word: string, seconds: number) {
  const template = TEMPLATES.find((candidate) => candidate.id === id)!;
  return buildMotionGraphic(
    { id: "g", templateId: id, centerX: template.defaults.centerX, centerY: template.defaults.centerY, scale: 1, fields: { word }, images: {}, fonts: {}, colours: {} },
    { canvas: { width: 1080, height: 1920 }, measure, fromMs: FROM, toMs: FROM + seconds * 1000, zBase: 0 },
  )!;
}

function frames(from: number, to: number): number[] {
  const out: number[] = [];
  for (let t = from; t < to; t += 1000 / 60) out.push(t);
  return out;
}

const atRest = (piece: Piece, t: number, rest: number) => {
  const a = evaluatePiece(piece, t);
  const b = evaluatePiece(piece, rest);
  const clip = (pose: typeof a) => (pose.clip ? [pose.clip.x1, pose.clip.y1, pose.clip.x2, pose.clip.y2] : []);
  return a.visible && (["x", "y", "sx", "sy", "rz", "o"] as const).every((key) => Math.abs(a[key] - b[key]) < 1e-6) && clip(a).every((value, index) => Math.abs(value - clip(b)[index]!) < 1e-6);
};

describe("doodle-word", () => {
  test("sixteen templates, one per badge", () => {
    expect(TEMPLATES.map((template) => template.id)).toHaveLength(16);
  });

  for (const template of TEMPLATES) {
    for (const seconds of [1, 4]) {
      test(`${template.id} ${seconds}s: the word shows only on a settled backing, by the intro's end, and leaves first`, () => {
        for (const word of WORDS) {
          const { pieces } = build(template.id, word, seconds);
          const ph = decorativePhases(FROM, FROM + seconds * 1000);
          const texts = pieces.filter((piece) => piece.kind === "text");
          const backing = pieces.filter((piece) => BACKING.test(piece.id));
          expect([template.id, word, backing.length]).toEqual([template.id, word, 1]);
          if (word === "") expect(texts).toEqual([]);
          else expect(texts.length).toBeGreaterThanOrEqual(1);
          const panel = backing[0]!;
          const hold = (ph.introEnd + ph.outroStart) / 2;
          for (const text of texts) {
            for (const t of frames(FROM, FROM + seconds * 1000)) {
              if (evaluatePiece(text, t).visible && evaluatePiece(text, t).o > 0) expect([word, Math.round(t - FROM), atRest(panel, t, hold)]).toEqual([word, Math.round(t - FROM), true]);
            }
            expect(evaluatePiece(text, ph.introEnd).o).toBe(1);
            // Inside its backing at rest.
            const inner = pieceBounds(text, hold, measure)!;
            const outer = pieceBounds(panel, hold, measure)!;
            expect([word, inner.x1 >= outer.x1, inner.x2 <= outer.x2, inner.y1 >= outer.y1, inner.y2 <= outer.y2]).toEqual([word, true, true, true, true]);
          }
        }
      });
    }
  }
});
