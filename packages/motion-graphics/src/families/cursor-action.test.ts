import { describe, expect, test } from "bun:test";
import { evaluatePiece, type Measure, type Piece, pieceBounds } from "@narriflow/caption-scene";
import { motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { phases } from "../kit";
import { CURSOR_ACTION_TIMING } from "./cursor-action";

/**
 * cursor-action rules the conformance suite cannot state: every pointer demonstration (glide, press,
 * ripple, drag, hover, selection, ring states) finishes inside the intro and every track, clip and
 * window holds still through the reading hold, also for sparse fields and a one-second graphic; the
 * pointer rests on its target through the hold and never covers the copy; a blank text removes only
 * its own plate or rows.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const templates = motionGraphicTemplates.filter((template) => template.family === "cursor-action");
const CANVAS = { width: 1080, height: 1920 };
const BLANK = { action: "", detail: "" };
const SETS: Record<string, string>[] = [
  {},
  BLANK,
  { ...BLANK, action: "Try this" },
  { ...BLANK, detail: "Choose your next step" },
  { action: "Extraordinary editing tips f", detail: "Extraordinary editing tips for every creator wh" },
  { action: "جرّب هذا الآن", detail: "اختر خطوتك التالية بسرعة" },
];

function pieces(templateId: string, fields: Record<string, string> = {}, toMs = 4000): Piece[] {
  const result = buildMotionGraphic({ id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: {} }, { canvas: CANVAS, measure, fromMs: 0, toMs, zBase: 0 });
  if (!result) throw new Error(`no build for ${templateId}`);
  return result.pieces;
}

const local = (piece: Piece) => piece.id.slice("mg:g:".length);
const isPointer = (piece: Piece) => local(piece) === "cursor" || local(piece) === "hand";

describe("cursor-action programs", () => {
  test("six templates, one per families.md row", () => {
    expect(templates.map((template) => template.id)).toEqual([
      "cursor-action-click-ripple-pointer",
      "cursor-action-drag-to-reveal-handle",
      "cursor-action-hand-tap-target",
      "cursor-action-double-click-label",
      "cursor-action-hover-reveal-action",
      "cursor-action-next-step-icon",
    ]);
  });

  test("every track, clip and window holds still from the intro's end to the outro, also sparse and at one second", () => {
    for (const toMs of [1000, 4000]) {
      const ph = phases(0, toMs, CURSOR_ACTION_TIMING);
      const inHold = (t: number) => t > ph.introEnd + 1e-6 && t < ph.outroStart - 1e-6;
      for (const template of templates) {
        for (const fields of SETS) {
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

  test("the pointer rests through the hold and never covers the copy", () => {
    for (const template of templates) {
      for (const fields of SETS) {
        const all = pieces(template.id, fields);
        const ph = phases(0, 4000, CURSOR_ACTION_TIMING);
        const mid = (ph.introEnd + ph.outroStart) / 2;
        const pointers = all.filter(isPointer);
        if (template.id === "cursor-action-next-step-icon") {
          expect(pointers).toEqual([]);
          continue;
        }
        expect([template.id, pointers.length]).toEqual([template.id, 1]);
        const pointer = pointers[0]!;
        expect([template.id, evaluatePiece(pointer, ph.introEnd + 1).visible, evaluatePiece(pointer, ph.outroStart - 1).visible]).toEqual([template.id, true, true]);
        const box = pieceBounds(pointer, mid, measure)!;
        for (const text of all.filter((piece) => piece.kind === "text" && evaluatePiece(piece, mid).visible)) {
          const ink = pieceBounds(text, mid, measure);
          // A label copy cut away by its clip (the hover's idle copy) draws nothing.
          if (!ink) continue;
          // The text box is padded by the measure's ascent; compare against its cap band.
          const overlap = Math.min(box.x2, ink.x2) > Math.max(box.x1, ink.x1) && Math.min(box.y2, ink.y2 - 0.3 * (text as { sizePx: number }).sizePx) > Math.max(box.y1, ink.y1 + 0.3 * (text as { sizePx: number }).sizePx);
          expect([template.id, JSON.stringify(fields), text.id, overlap]).toEqual([template.id, JSON.stringify(fields), text.id, false]);
        }
      }
    }
  });

  test("a blank text removes only its own plate or rows", () => {
    for (const template of templates) {
      const ids = (fields: Record<string, string>) => pieces(template.id, fields).map(local);
      const noAction = ids({ action: "" });
      expect([template.id, noAction.some((id) => id.startsWith("action") || id === "pill" || id.startsWith("selection") || id.startsWith("caret"))]).toEqual([template.id, false]);
      expect([template.id, noAction.some((id) => id.startsWith("detail") || id.startsWith("strip:text"))]).toEqual([template.id, true]);
      const noDetail = ids({ detail: "" });
      expect([template.id, noDetail.some((id) => id.startsWith("detail") || id.startsWith("strip"))]).toEqual([template.id, false]);
      expect([template.id, noDetail.some((id) => id.startsWith("action") || id.startsWith("pill:text"))]).toEqual([template.id, true]);
    }
  });
});
