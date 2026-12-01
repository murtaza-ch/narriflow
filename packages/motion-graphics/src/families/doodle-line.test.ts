import { describe, expect, test } from "bun:test";
import type { Measure } from "@narriflow/caption-scene";
import { motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { chunkCounts } from "./doodle-line";

const measure: Measure = (text, _face, sizePx) => ({ advance: text.length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const TEMPLATES = motionGraphicTemplates.filter((template) => template.family === "doodle-line");

describe("doodle-line", () => {
  test("twenty-seven marks, no text, no fonts, none with hold motion", () => {
    expect(TEMPLATES).toHaveLength(27);
    expect(TEMPLATES.filter((template) => template.holdMotion !== undefined)).toEqual([]);
  });

  test("chunks: proportional, 3..24 per stroke", () => {
    expect(chunkCounts([100, 100])).toEqual([20, 20]);
    expect(chunkCounts([1000, 10])).toEqual([24, 3]);
  });

  test.each(TEMPLATES.map((template) => [template.id, template] as const))("%s: at most 24 chunks per stroke and 48 in all, all one opaque ink", (_id, template) => {
    const result = buildMotionGraphic(
      { id: "g", templateId: template.id, centerX: template.defaults.centerX, centerY: template.defaults.centerY, scale: 1, fields: {}, images: {}, fonts: {}, colours: { ink: "#123456" } },
      { canvas: { width: 1080, height: 1920 }, measure, fromMs: 0, toMs: 4000, zBase: 0 },
    )!;
    const strokes = new Map<string, number>();
    for (const piece of result.pieces) {
      const stroke = piece.id.split(":").at(-2)!;
      strokes.set(stroke, (strokes.get(stroke) ?? 0) + 1);
      expect(piece.kind === "shape" && piece.stroke?.colour === "#123456" && piece.stroke.alpha === undefined && piece.fill === undefined).toBe(true);
    }
    expect(Math.max(...strokes.values())).toBeLessThanOrEqual(24);
    expect(result.pieces.length).toBeLessThanOrEqual(48);
  });
});
