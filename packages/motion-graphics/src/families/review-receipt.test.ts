import { describe, expect, test } from "bun:test";
import type { Measure, Piece } from "@narriflow/caption-scene";
import { motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { phases } from "../kit";

/**
 * review-receipt rules the conformance suite cannot express: the stars and the printed readout show
 * one clamped 0..5 rating, a blank rating hides the score row, the avatar is a rounded tile (a
 * rounded-rectangle image mask), a right-to-left review is mirrored, and every track holds still
 * through the reading hold.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const TEMPLATES = motionGraphicTemplates.filter((template) => template.family === "review-receipt");
const UPLOAD = { kind: "visual_asset" as const, id: "00000000-0000-4000-8000-000000000001", fingerprint: "ab".repeat(32) };

function pieces(templateId: string, fields: Record<string, string> = {}, toMs = 6000, images = {}): Piece[] {
  const result = buildMotionGraphic(
    { id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images, fonts: {}, colours: {} },
    { canvas: { width: 1080, height: 1920 }, measure, fromMs: 0, toMs, zBase: 0 },
  );
  if (!result) throw new Error(`no build for ${templateId}`);
  return result.pieces;
}

const ids = (list: readonly Piece[]) => list.map((piece) => piece.id.replace(/^mg:g:/, ""));
const readout = (list: readonly Piece[]) => list.flatMap((piece) => (piece.kind === "text" && piece.id === "mg:g:readout" ? [piece.text] : []));
const fills = (list: readonly Piece[]) => ids(list).filter((id) => /^star:\d+:fill$/.test(id)).length;

describe("review-receipt", () => {
  test("the stars and the readout show the same rating, clamped to 0..5", () => {
    for (const template of TEMPLATES) {
      const over = pieces(template.id, { rating: "987" });
      expect(readout(over)).toEqual(["5.0"]);
      expect(fills(over)).toBe(5);
      const under = pieces(template.id, { rating: "-3" });
      expect(readout(under)).toEqual(["0.0"]);
      expect(fills(under)).toBe(0);
      const partial = pieces(template.id, { rating: "3.5" });
      expect(readout(partial)).toEqual(["3.5"]);
      expect(fills(partial)).toBe(4);
    }
  });

  test("a blank rating hides the score row; the review stays", () => {
    for (const template of TEMPLATES) {
      const list = pieces(template.id, { rating: "" });
      expect(ids(list).some((id) => id.startsWith("star") || id === "readout" || id === "perforation")).toBe(false);
      expect(list.some((piece) => piece.kind === "text" && piece.text.includes("Clear advice"))).toBe(true);
    }
  });

  test("the avatar is a rounded tile: an upload draws in a rounded-rectangle mask", () => {
    for (const template of TEMPLATES) {
      const image = pieces(template.id, {}, 6000, { avatar: UPLOAD }).find((piece) => piece.kind === "image");
      expect(image?.kind === "image" && typeof image.mask === "object" && image.mask.radius > 0).toBe(true);
    }
  });

  test("a right-to-left review is mirrored: the avatar moves to the mirrored place", () => {
    const rtl = { quote: "نصيحة واضحة", heading: "يستحق الوقت", author: "ليلى حسن", meta: "اليوم" };
    for (const template of TEMPLATES) {
      const x = (list: readonly Piece[]) => list.find((piece) => piece.id === "mg:g:avatar")!.track.x!.at(-1)![1];
      // Same-width names (the slab sizes its tile to the name), so the right-to-left one is its reflection.
      expect(x(pieces(template.id, rtl))).toBeCloseTo(1080 - x(pieces(template.id, { ...rtl, quote: "Clear advice", heading: "Worth it", author: "Laila Ha", meta: "Today" })), 0);
    }
  });

  test("every track and clip holds still from the intro's end to the outro, also compressed to one second", () => {
    for (const toMs of [1000, 6000]) {
      const ph = phases(0, toMs, { introMs: 720, outroMs: 340 });
      for (const template of TEMPLATES) {
        for (const fields of [{}, { rating: "3.5" }, { rating: "" }]) {
          for (const piece of pieces(template.id, fields, toMs)) {
            const channels = { ...piece.track, ...Object.fromEntries(Object.entries(piece.clip ?? {}).filter(([key]) => key !== "radius").map(([key, frames]) => [`clip.${key}`, frames])) };
            for (const [channel, frames] of Object.entries(channels)) {
              const moving = (frames as readonly (readonly [number, unknown])[]).filter(([t]) => t > ph.introEnd + 1e-6 && t < ph.outroStart - 1e-6);
              expect(moving.map(([t]) => `${template.id} ${toMs}ms ${piece.id} ${channel} @${t}`)).toEqual([]);
            }
          }
        }
      }
    }
  });
});
