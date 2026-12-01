import { describe, expect, test } from "bun:test";
import { evaluatePiece, type Measure, type Piece } from "@narriflow/caption-scene";
import { type GraphicTemplateSpec, motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { decorativePhases } from "../kit/hold-motion";
import { pixelGridSize } from "../kit/pixel";
import { DOODLE_PIXEL_DESIGNS } from "./doodle-pixel";

const measure: Measure = (text, _face, sizePx) => ({ advance: text.length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const TEMPLATES = motionGraphicTemplates.filter((template) => template.family === "doodle-pixel");

const build = (template: GraphicTemplateSpec, toMs: number) =>
  buildMotionGraphic(
    { id: "g", templateId: template.id, centerX: template.defaults.centerX, centerY: template.defaults.centerY, scale: 1, fields: {}, images: {}, fonts: {}, colours: {} },
    { canvas: { width: 1080, height: 1920 }, measure, fromMs: 0, toMs, zBase: 0 },
  )!.pieces;

const keyTimes = (piece: Piece) => Object.values(piece.track).flatMap((frames) => (frames ?? []).map((frame) => frame[0]));

describe("doodle-pixel", () => {
  test("eight text-free icons; only the pixel sparkle declares hold motion", () => {
    expect(TEMPLATES).toHaveLength(8);
    expect(TEMPLATES.filter((template) => template.holdMotion === "decorative").map((template) => template.id)).toEqual(["doodle-pixel-sparkle"]);
    expect(Object.keys(DOODLE_PIXEL_DESIGNS).sort()).toEqual(TEMPLATES.map((template) => template.id).sort());
  });

  test.each(Object.entries(DOODLE_PIXEL_DESIGNS))("%s: a rectangular grid of at most 24 x 24 cells", (_id, design) => {
    const { columns, rows } = pixelGridSize(design.grid);
    expect(columns).toBeLessThanOrEqual(24);
    expect(rows).toBeLessThanOrEqual(24);
    expect(design.grid.every((line) => line.length === columns && /^[.123]+$/.test(line))).toBe(true);
  });

  test.each(TEMPLATES.map((template) => [template.id, template] as const))("%s: two or three regions switch on in steps by the intro's end, off in reverse, nothing keyed in the hold", (_id, template) => {
    for (const toMs of [1000, 4000]) {
      const ph = decorativePhases(0, toMs);
      const pieces = build(template, toMs);
      const ons = [...new Set(pieces.map((piece) => piece.fromMs))].sort((a, b) => a - b);
      expect(ons.length >= 2 && ons.length <= 3).toBe(true);
      expect(ons.at(-1)!).toBeLessThanOrEqual(ph.introEnd);
      // A region that arrives later leaves earlier.
      for (const a of pieces) for (const b of pieces) if (a.fromMs < b.fromMs) expect(a.toMs).toBeGreaterThan(b.toMs);
      for (const piece of pieces) {
        expect(piece.toMs).toBeGreaterThanOrEqual(ph.outroStart);
        // No interpolated entrance: every piece is whole at its first instant.
        expect(evaluatePiece(piece, piece.fromMs).sx).toBe(1);
        if (template.holdMotion !== "decorative") expect(keyTimes(piece).filter((t) => t > ph.introEnd && t < ph.outroStart)).toEqual([]);
      }
      expect(pieces.length).toBeLessThanOrEqual(12);
    }
  });

  test("the pixel sparkle twinkles only its two glints, within 0.92..1", () => {
    const ph = decorativePhases(0, 4000);
    const pieces = build(TEMPLATES.find((template) => template.id === "doodle-pixel-sparkle")!, 4000);
    const scales = (piece: Piece) => Array.from({ length: 160 }, (_, k) => evaluatePiece(piece, ph.introEnd + k * 20).sx);
    const twinkling = pieces.filter((piece) => scales(piece).some((sx) => sx < 0.999)).map((piece) => piece.id);
    expect(twinkling).toEqual(["mg:g:r2:accent", "mg:g:r3:accent"]);
    for (const piece of pieces) for (const sx of scales(piece)) expect(sx >= 0.92 - 1e-9 && sx <= 1 + 1e-9).toBe(true);
  });
});
