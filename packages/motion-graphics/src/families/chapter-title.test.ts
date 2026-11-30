import { describe, expect, test } from "bun:test";
import { evaluatePiece, type Measure, type Piece } from "@narriflow/caption-scene";
import { motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { phases } from "../kit";
import { CHAPTER_TITLE_TIMING } from "./chapter-title";

/**
 * chapter-title rules the conformance suite cannot state: every track and clip holds still through
 * the reading hold, headlines wrap balanced (no lone last word), right-to-left titles sit against
 * the right edge of mirrored layouts, and a blank number draws no number plate.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const templates = motionGraphicTemplates.filter((template) => template.family === "chapter-title");
const CANVAS = { width: 1080, height: 1920 };

function pieces(templateId: string, fields: Record<string, string> = {}, toMs = 4000): Piece[] {
  const result = buildMotionGraphic({ id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: {} }, { canvas: CANVAS, measure, fromMs: 0, toMs, zBase: 0 });
  if (!result) throw new Error(`no build for ${templateId}`);
  return result.pieces;
}
const texts = (list: readonly Piece[], prefix: string) => list.flatMap((piece) => (piece.kind === "text" && piece.id.startsWith(`mg:g:${prefix}`) ? [piece.text] : []));

describe("chapter-title programs", () => {
  test("every track and clip holds still from the intro's end to the outro, also compressed to one second", () => {
    const sets: Record<string, string>[] = [{}, { number: "", footer: "" }, { title: "Seven editing habits that turn long interviews\nshort ones viewers finish" }, { title: "اصنع أول مقطع لك اليوم" }];
    for (const toMs of [1000, 4000]) {
      const ph = phases(0, toMs, CHAPTER_TITLE_TIMING);
      const inHold = (t: number) => t > ph.introEnd + 1e-6 && t < ph.outroStart - 1e-6;
      for (const template of templates) {
        for (const fields of sets) {
          for (const piece of pieces(template.id, fields, toMs)) {
            const channels = [...Object.entries(piece.track), ...Object.entries(piece.clip ?? {}).filter(([key]) => key !== "radius" && key !== "inverse")];
            for (const [channel, frames] of channels) {
              expect((frames as readonly (readonly [number, unknown])[]).filter(([t]) => inHold(t)).map(([t]) => `${template.id} ${toMs}ms ${piece.id} ${channel} @${t}`)).toEqual([]);
            }
            expect([template.id, piece.id, inHold(piece.fromMs) || inHold(piece.toMs)]).toEqual([template.id, piece.id, false]);
          }
        }
      }
    }
  });

  test("a headline wraps balanced: no lone last word", () => {
    expect(texts(pieces("chapter-title-underline-thesis"), "title")).toEqual(["Make the", "first cut"]);
    expect(texts(pieces("chapter-title-ribbon-headline"), "title")).toEqual(["Make the", "first cut"]);
    expect(texts(pieces("chapter-title-episode-pass"), "title")).toEqual(["Make the", "first cut"]);
  });

  test("a right-to-left title ends against the right edge of a mirrored layout", () => {
    for (const id of ["chapter-title-chapter-tabs", "chapter-title-folder-chapter", "chapter-title-step-slash-divider"]) {
      // Two one-word titles of the same length (so the same width, one line): the right-to-left line is the left-to-right one reflected.
      const title = pieces(id, { title: "مقطعمقطع" }).find((piece) => piece.kind === "text" && piece.id === "mg:g:title")!;
      const latin = pieces(id, { title: "Makeacut" }).find((piece) => piece.kind === "text" && piece.id === "mg:g:title")!;
      const x = (piece: Piece) => evaluatePiece(piece, 2000).x;
      const width = title.kind === "text" ? 8 * 0.55 * title.sizePx : 0;
      // The line's left end is its pivot less its origin (the mirror moves the anchor through the origin).
      const leftEnd = x(title) - (title.origin?.dx ?? 0);
      expect([id, Math.round(leftEnd + width)]).toEqual([id, Math.round(CANVAS.width - x(latin))]);
    }
  });

  test("a blank number draws no number plate or chip", () => {
    for (const template of templates) {
      const ids = pieces(template.id, { number: "" }).map((piece) => piece.id);
      expect([template.id, ids.filter((id) => /number|lozenge/u.test(id))]).toEqual([template.id, []]);
    }
  });
});
