import { describe, expect, test } from "bun:test";
import { evaluatePiece, type Measure, type Piece } from "@narriflow/caption-scene";
import { parseGraphicNumber } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { activeStage } from "./milestone-path";
import { litMarks } from "./progress-track";

describe("progress-track marks light by threshold", () => {
  test("a mark lights once the percent reaches its share", () => {
    expect(litMarks(0.7, 10)).toBe(7);
    expect(litMarks(0.69, 10)).toBe(6);
    expect(litMarks(0.7, 12)).toBe(8);
    expect(litMarks(0.7, 6)).toBe(4);
    expect(litMarks(1, 12)).toBe(12);
    expect(litMarks(0, 6)).toBe(0);
  });
});

describe("milestone-path current stage", () => {
  const stage = (text: string) => activeStage({ fields: { activeStep: { kind: "number", text, number: parseGraphicNumber(text) } } });
  test("rounds and clamps to 1..4; blank is no current stage", () => {
    expect(stage("3")).toBe(3);
    expect(stage("2.6")).toBe(3);
    expect(stage("0")).toBe(1);
    expect(stage("99")).toBe(4);
    expect(stage("-2")).toBe(1);
    expect(stage("")).toBe(0);
  });
});

describe("progress-track continuous fills keep their true length", () => {
  const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
  const HOLD_MS = 2000;
  const build = (templateId: string, value: string): Piece[] =>
    buildMotionGraphic(
      { id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields: { value }, images: {}, fonts: {}, colours: {} },
      { canvas: { width: 1080, height: 1920 }, measure, fromMs: 0, toMs: 4000, zBase: 0 },
    )!.pieces;
  /** The fill's drawn span at rest: from its clip's start edge to its endpoint, canvas px (null: no fill). */
  const span = (pieces: Piece[], id = "mg:g:fill") => {
    const fill = pieces.find((piece) => piece.id === id);
    if (!fill) return null;
    const clip = evaluatePiece(fill, HOLD_MS).clip!;
    return { from: clip.x1, to: clip.x2 };
  };

  test.each(["progress-track-label-inside-the-fill", "progress-track-percent-above-the-rail"])("%s: 0 draws none, tiny/2%/100% scale exactly", (templateId) => {
    expect(span(build(templateId, "0"))).toBeNull();
    const full = span(build(templateId, "100"))!;
    const length = full.to - full.from;
    expect(length).toBeGreaterThan(500);
    for (const value of [0.1, 2, 37.5]) {
      const drawn = span(build(templateId, String(value)))!;
      expect(drawn.from).toBeCloseTo(full.from, 6);
      expect(drawn.to - drawn.from).toBeCloseTo((length * value) / 100, 6);
    }
  });

  test("the capsule's paired status clips follow the fill's exact endpoint", () => {
    for (const value of ["2", "70"]) {
      const pieces = build("progress-track-label-inside-the-fill", value);
      const fill = span(pieces)!;
      const cover = evaluatePiece(pieces.find((piece) => piece.id === "mg:g:status:fill")!, HOLD_MS).clip!;
      const rest = evaluatePiece(pieces.find((piece) => piece.id === "mg:g:status")!, HOLD_MS).clip!;
      expect(cover.x2).toBeCloseTo(fill.to, 6);
      expect(rest.x2).toBeCloseTo(fill.to, 6);
      expect(rest.inverse).toBe(true);
    }
  });
});
