import { describe, expect, test } from "bun:test";
import { captionFontFilePath, shapeCaptionRun } from "@narriflow/caption-fonts";
import { evaluatePiece, type Measure, type Piece, pieceBounds } from "@narriflow/caption-scene";
import { captionFontFace, motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { phases } from "../kit";
import { CURSOR_ACTION_TIMING } from "./cursor-action";

/**
 * cursor-action rules the conformance suite cannot state: every pointer demonstration (glide, press,
 * ripple, drag, hover, selection, ring states) finishes inside the intro and every track, clip and
 * window holds still through the reading hold, also for sparse fields and a one-second graphic; the
 * pointer rests on its target through the hold and never covers painted copy, on its approach included
 * (every 60 fps frame of the intro and hold, real HarfBuzz measurement); a blank text removes only its
 * own plate or rows.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
/** HarfBuzz shaping of the requested face: the worker's ink boxes (as the conformance suite's real pass). */
const shaped = new Map<string, ReturnType<Measure>>();
const harfBuzz: Measure = (text, face, sizePx, letterSpacingEm) => {
  const key = `${face}|${sizePx}|${letterSpacingEm}|${text}`;
  const hit = shaped.get(key);
  if (hit) return hit;
  const font = captionFontFace(face);
  const run = shapeCaptionRun(captionFontFilePath(font.file), text);
  const metrics = { advance: run.advanceEm * sizePx + letterSpacingEm * sizePx * Math.max(0, run.clusters.length - 1), inkTop: -run.inkTopEm * sizePx, inkBottom: run.inkBottomEm * sizePx, ascent: font.ascent * sizePx, descent: font.descent * sizePx };
  shaped.set(key, metrics);
  return metrics;
};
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

function pieces(templateId: string, fields: Record<string, string> = {}, toMs = 4000, using: Measure = measure, canvas: { width: number; height: number } = CANVAS): Piece[] {
  const result = buildMotionGraphic({ id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: {} }, { canvas, measure: using, fromMs: 0, toMs, zBase: 0 });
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

  test("the pointer never covers painted copy at any frame of the intro or hold, over a matrix of uneven copy shapes", () => {
    // Action shapes under real measurement (Click ripple pointer's pill): one short or long line; two lines
    // with the first much wider ("Click to see what / happens", the review's fixture), the second wider,
    // or both alike; wide glyphs; and copy that would need three lines (shrunk and cut to two).
    const actions = ["Try this", "I am a tiny line ok", "Click to see what happens", "Learn how in one step", "Swipe up to read more", "Tap here for extraordinary", "A tap reveals everything", "WWWWW WWWW MMMM WWW", "Extraordinary editing tips f"];
    const details = ["", "A short instruction", "Extraordinary editing tips for every creator wh"];
    const matrix: Record<string, string>[] = [
      ...actions.flatMap((action) => details.map((detail) => ({ action, detail }))),
      ...details.filter((detail) => detail !== "").map((detail) => ({ action: "", detail })),
      { action: "جرّب هذا الآن", detail: "اختر خطوتك التالية بسرعة" },
      { action: "تعلم كيف في خطوة واحدة فقط", detail: "" },
    ];
    const aspects = [{ width: 1080, height: 1920 }, { width: 1080, height: 1080 }, { width: 1920, height: 1080 }];
    // The matrix really holds the uneven shapes it names.
    const pillLines = (action: string) => pieces("cursor-action-click-ripple-pointer", { action }, 4000, harfBuzz).filter((piece) => piece.kind === "text" && local(piece).startsWith("pill:text")).map((piece) => harfBuzz((piece as { text: string }).text, (piece as { face: never }).face, (piece as { sizePx: number }).sizePx, 0).advance);
    const shapes = actions.map(pillLines);
    expect(shapes.some((widths) => widths.length === 1)).toBe(true);
    expect(shapes.some((widths) => widths.length === 2 && widths[0]! > widths[1]! + 150)).toBe(true);
    expect(shapes.some((widths) => widths.length === 2 && widths[1]! > widths[0]! + 30)).toBe(true);
    for (const canvas of aspects) {
      for (const toMs of [1000, 4000]) {
        const ph = phases(0, toMs, CURSOR_ACTION_TIMING);
        for (const template of templates) {
          for (const fields of matrix) {
            const all = pieces(template.id, fields, toMs, harfBuzz, canvas);
            const pointer = all.find(isPointer);
            if (!pointer) continue;
            const texts = all.filter((piece) => piece.kind === "text");
            const hits: string[] = [];
            for (let t = 0; t < ph.outroStart && hits.length === 0; t += 1000 / 60) {
              const box = pieceBounds(pointer, t, harfBuzz);
              if (!box || evaluatePiece(pointer, t).o < 0.02) continue;
              for (const text of texts) {
                const pose = evaluatePiece(text, t);
                // Painted: drawn at a visible opacity (a clip that cuts it away leaves no bounds).
                const ink = pose.visible && pose.o >= 0.02 ? pieceBounds(text, t, harfBuzz) : null;
                if (ink && Math.min(box.x2, ink.x2) > Math.max(box.x1, ink.x1) && Math.min(box.y2, ink.y2) > Math.max(box.y1, ink.y1)) hits.push(`${template.id} ${canvas.width}x${canvas.height} ${toMs}ms ${JSON.stringify(fields)} ${text.id} @${Math.round(t)}`);
              }
            }
            expect(hits).toEqual([]);
          }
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
