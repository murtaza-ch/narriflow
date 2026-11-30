import { describe, expect, test } from "bun:test";
import { evaluatePiece, type Measure, type Piece } from "@narriflow/caption-scene";
import { motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { phases } from "../kit";
import { RATING_DETAIL_TIMING } from "./rating-detail";

/**
 * rating-detail rules the conformance suite cannot state: every track, clip and window holds still
 * through the reading hold (also for sparse fields and a one-second graphic), readouts print the
 * clamped 0..5 rating their stars and tracks draw, an empty criterion collapses while a score
 * without a label gets a numbered caption, the two-score panel adds a zone for an entered third
 * criterion, and a distribution track fills to its true scaled length.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const templates = motionGraphicTemplates.filter((template) => template.family === "rating-detail");
const CANVAS = { width: 1080, height: 1080 };
const BLANK = { title: "", total: "", criterion1Label: "", criterion1Rating: "", criterion2Label: "", criterion2Rating: "", criterion3Label: "", criterion3Rating: "", source: "" };

function pieces(templateId: string, fields: Record<string, string> = {}, toMs = 4000): Piece[] {
  const result = buildMotionGraphic({ id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: {} }, { canvas: CANVAS, measure, fromMs: 0, toMs, zBase: 0 });
  if (!result) throw new Error(`no build for ${templateId}`);
  return result.pieces;
}
/** The text a piece family shows in the hold (the last count-up state for a counting total). */
const heldText = (list: readonly Piece[], id: string) =>
  list.flatMap((piece) => (piece.kind === "text" && (piece.id === `mg:g:${id}` || piece.id.startsWith(`mg:g:${id}:`)) && piece.fromMs <= 2000 && piece.toMs > 2000 ? [piece.text] : []));

describe("rating-detail programs", () => {
  test("every track, clip and window holds still from the intro's end to the outro, also sparse and at one second", () => {
    const sets: Record<string, string>[] = [
      {},
      BLANK,
      { ...BLANK, criterion2Rating: "3" },
      { ...BLANK, criterion3Label: "Ease" },
      { ...BLANK, total: "4.2" },
      { ...BLANK, title: "Only a title", source: "Only a source" },
      { criterion1Label: "", criterion1Rating: "", total: "" },
      { title: "Extraordinary editing tips for every", criterion1Label: "Extraordinary editin", source: "Extraordinary editing tips for e" },
      { title: "آراء المبدعين", criterion1Label: "الوضوح" },
    ];
    for (const toMs of [1000, 4000]) {
      const ph = phases(0, toMs, RATING_DETAIL_TIMING);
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

  test("readouts print the clamped rating", () => {
    for (const template of templates) {
      const over = pieces(template.id, { total: "987", criterion1Label: "Clarity", criterion1Rating: "9", criterion2Label: "Value", criterion2Rating: "0" });
      expect([template.id, heldText(over, "total")]).toEqual([template.id, ["5.0"]]);
    }
    const rows = pieces("rating-detail-rating-distribution", { criterion1Rating: "9", criterion2Rating: "0", criterion3Rating: "4.75" });
    expect([heldText(rows, "row0:score"), heldText(rows, "row1:score"), heldText(rows, "row2:score")]).toEqual([["5.0"], ["0.0"], ["4.75"]]);
  });

  test("an empty criterion collapses; a score without a label gets a numbered caption; a label without a score stays", () => {
    const list = pieces("rating-detail-rating-tile-overlap", { criterion1Label: "", criterion1Rating: "", criterion2Label: "", criterion2Rating: "3.5", criterion3Rating: "" });
    expect(heldText(list, "row0:label")).toEqual(["Criterion 2"]);
    expect(heldText(list, "row0:score")).toEqual(["3.5"]);
    expect(heldText(list, "row1:label")).toEqual(["Ease"]);
    expect(heldText(list, "row1:score")).toEqual([]);
    expect(list.some((piece) => piece.id.startsWith("mg:g:row2"))).toBe(false);
  });

  test("the two-score panel adds a bottom zone only for an entered third criterion", () => {
    const zone = (fields: Record<string, string>) => pieces("rating-detail-two-score-glass-panel", fields).some((piece) => piece.id === "mg:g:zone2");
    expect(zone({})).toBe(false);
    expect(zone({ criterion3Label: "Ease" })).toBe(true);
    expect(zone({ criterion3Rating: "4" })).toBe(true);
  });

  test("a distribution track fills to its true scaled length, never a minimum", () => {
    const reach = (rating: string) => {
      const fill = pieces("rating-detail-rating-distribution", { criterion1Rating: rating }).find((piece) => piece.id === "mg:g:row0:fill")!;
      const clip = evaluatePiece(fill, 2000).clip!;
      return { x1: clip.x1, x2: clip.x2 };
    };
    const full = reach("5");
    const tiny = reach("0.1");
    const pad = 2;
    expect((tiny.x2 - (tiny.x1 + pad)) / (full.x2 - (full.x1 + pad))).toBeCloseTo(0.02, 3);
    expect(pieces("rating-detail-rating-distribution", { criterion1Rating: "0" }).some((piece) => piece.id === "mg:g:row0:fill")).toBe(false);
  });
});
