import { describe, expect, test } from "bun:test";
import { evaluatePiece, type Measure, type Piece } from "@narriflow/caption-scene";
import { motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { phases } from "../kit";
import { QUOTE_FRAME_TIMING } from "./quote-frame";

/**
 * quote-frame rules the conformance suite cannot state: every track and clip holds still through the
 * reading hold for sparse field sets too (each later fade lands inside the intro), every variant draws
 * the quote, the author and the role, the quote wraps balanced, drawn outlines never fade, and a
 * right-to-left quote mirrors the asymmetric parts.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const templates = motionGraphicTemplates.filter((template) => template.family === "quote-frame");
const CANVAS = { width: 1080, height: 1920 };

function pieces(templateId: string, fields: Record<string, string> = {}, toMs = 4000): Piece[] {
  const result = buildMotionGraphic({ id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: {} }, { canvas: CANVAS, measure, fromMs: 0, toMs, zBase: 0 });
  if (!result) throw new Error(`no build for ${templateId}`);
  return result.pieces;
}
const local = (piece: Piece) => piece.id.replace(/^mg:g:/u, "");
const texts = (list: readonly Piece[], prefix: string) => list.flatMap((piece) => (piece.kind === "text" && local(piece).startsWith(prefix) ? [piece.text] : []));

const BLANK = { quote: "", author: "", role: "" };
const SPARSE: Record<string, string>[] = [
  {},
  BLANK,
  { ...BLANK, quote: "Make it." },
  { ...BLANK, author: "Maya Chen" },
  { ...BLANK, role: "Creator notes" },
  { author: "", quote: "Start small.", role: "Creator notes" },
  { quote: "Extraordinary editing tips for every creator who wants to finish faster and keep only the moments that matter most", author: "Alexandria Montgomery-Whitfield", role: "Head of Editorial Strategy" },
  { quote: "اصنع النسخة الأولى ثم اجعلها أفضل", author: "ليلى حسن", role: "ملاحظات المبدع" },
];

describe("quote-frame programs", () => {
  test("every track and clip holds still from the intro's end to the outro, for sparse fields, also compressed to one second", () => {
    for (const toMs of [1000, 4000]) {
      const ph = phases(0, toMs, QUOTE_FRAME_TIMING);
      const inHold = (t: number) => t > ph.introEnd + 1e-6 && t < ph.outroStart - 1e-6;
      for (const template of templates) {
        for (const fields of SPARSE) {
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

  test("every variant draws the quote, the author and the role, fully opaque in the hold", () => {
    for (const template of templates) {
      const list = pieces(template.id);
      const shown = (prefix: string) => list.filter((piece) => piece.kind === "text" && local(piece).startsWith(prefix) && evaluatePiece(piece, 2000).o > 0.99).length;
      expect([template.id, shown("quote:") >= 1, shown("author"), shown("role")]).toEqual([template.id, true, 1, 1]);
    }
  });

  test("the quote wraps balanced: no lone last word", () => {
    for (const template of templates) {
      for (const quote of ["Make the first version. Then make it better.", "Every great edit starts with one honest first cut that you are willing to throw away"]) {
        const lines = texts(pieces(template.id, { quote }), "quote:");
        const widths = lines.map((line) => [...line].length);
        // Several lines, the last of more than one word and at least half as long as the longest.
        expect([template.id, lines.length > 1, lines.at(-1)!.includes(" "), widths.at(-1)! >= Math.max(...widths) / 2]).toEqual([template.id, true, true, true]);
      }
    }
  });

  test("drawn outlines, brackets and frames never fade: they draw and undraw by clip", () => {
    for (const template of templates) {
      const drawn = pieces(template.id).filter((piece) => /^(outline|frame|bracket)/u.test(local(piece)));
      if (["quote-frame-wavy-margin-quote", "quote-frame-open-line-thought", "quote-frame-double-quote-frame", "quote-frame-margin-thought"].includes(template.id)) expect([template.id, drawn.length > 0]).toEqual([template.id, true]);
      for (const piece of drawn) expect([template.id, piece.id, piece.track.o, piece.clip !== undefined]).toEqual([template.id, piece.id, undefined, true]);
    }
  });

  test("a blank attribution draws no pill, strip, tag, rule or gap", () => {
    for (const template of templates) {
      const ids = pieces(template.id, { author: "", role: "" }).map(local);
      expect([template.id, ids.filter((id) => /^(pill|strip|tag|rule|author|role)$/u.test(id))]).toEqual([template.id, []]);
    }
  });

  test("a right-to-left quote mirrors the asymmetric parts about the centre line", () => {
    const rtl = { quote: "اصنع النسخة الأولى ثم اجعلها أفضل", author: "ليلى حسن", role: "ملاحظات المبدع" };
    const x = (list: readonly Piece[], id: string) => evaluatePiece(list.find((piece) => local(piece) === id)!, 2000).x;
    expect(x(pieces("quote-frame-quote-punctuation"), "mark-open")).toBeLessThan(CANVAS.width / 2);
    expect(x(pieces("quote-frame-quote-punctuation", rtl), "mark-open")).toBeGreaterThan(CANVAS.width / 2);
    expect(x(pieces("quote-frame-offset-reply-paper"), "rear")).toBeLessThan(x(pieces("quote-frame-offset-reply-paper"), "card"));
    expect(x(pieces("quote-frame-offset-reply-paper", rtl), "rear")).toBeGreaterThan(x(pieces("quote-frame-offset-reply-paper", rtl), "card"));
  });
});
