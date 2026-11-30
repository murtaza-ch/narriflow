import { describe, expect, test } from "bun:test";
import type { Measure, Piece } from "@narriflow/caption-scene";
import { motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { phases } from "../kit";

/**
 * radial-score rules the conformance suite cannot state: both scores clamp to 0..100 in their
 * geometry and their printed readouts alike, a comparison label shows without its value, both
 * comparison slots blank collapse the reference, the mood layout picks the face by score, and every
 * track holds still through the reading hold.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });

function pieces(templateId: string, fields: Record<string, string> = {}, toMs = 4000): Piece[] {
  const result = buildMotionGraphic(
    { id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: {} },
    { canvas: { width: 1080, height: 1920 }, measure, fromMs: 0, toMs, zBase: 0 },
  );
  if (!result) throw new Error(`no build for ${templateId}`);
  return result.pieces;
}

const ids = (list: readonly Piece[]) => list.map((piece) => piece.id.replace(/^mg:g:/, ""));
const texts = (list: readonly Piece[]) => list.flatMap((piece) => (piece.kind === "text" ? [piece.text] : []));
describe("radial-score", () => {
  test("a score above 100 draws and prints the same as 100; below 0 the same as 0", () => {
    const halo = "radial-score-halo-percentage";
    expect(pieces(halo, { value: "250" })).toEqual(pieces(halo, { value: "100" }));
    expect(pieces(halo, { value: "-20" })).toEqual(pieces(halo, { value: "0" }));
    expect(ids(pieces(halo, { value: "0" })).some((id) => id.startsWith("arc:"))).toBe(false);
    expect(texts(pieces(halo, { value: "250" }))).not.toContain("250");
    // The bound keeps the score's own affixes and decimals.
    expect(texts(pieces(halo, { value: "250.5%" }))).toContain("100.0%");
    expect(texts(pieces(halo, { value: "-3%" }))).toContain("0%");
  });

  test("every variant clamps the primary and comparison readouts with their geometry", () => {
    for (const template of motionGraphicTemplates.filter((candidate) => candidate.family === "radial-score")) {
      const fields = { comparisonLabel: "Last week" };
      expect(pieces(template.id, { ...fields, value: "250", comparisonValue: "-20" })).toEqual(pieces(template.id, { ...fields, value: "100", comparisonValue: "0" }));
      expect(pieces(template.id, { ...fields, value: "-7", comparisonValue: "640" })).toEqual(pieces(template.id, { ...fields, value: "0", comparisonValue: "100" }));
      const printed = texts(pieces(template.id, { ...fields, value: "250", comparisonValue: "-20" }));
      expect(printed.some((text) => text.includes("250") || text.includes("-20"))).toBe(false);
    }
  });

  test("a comparison label shows without its value; a value alone gets a neutral caption; both blank collapse", () => {
    const labelOnly = pieces("radial-score-twelve-dot-score", { comparisonLabel: "Last week" });
    expect(texts(labelOnly)).toContain("Last week");
    expect(ids(labelOnly)).not.toContain("ref:ring");
    const valueOnly = pieces("radial-score-twelve-dot-score", { comparisonValue: "40" });
    expect(texts(valueOnly)).toEqual(expect.arrayContaining(["Comparison", "40"]));
    expect(ids(valueOnly)).toContain("ref:ring");
    expect(ids(pieces("radial-score-twelve-dot-score")).some((id) => id.startsWith("ref:"))).toBe(false);
    expect(ids(pieces("radial-score-nested-targets", { comparisonValue: "", comparisonLabel: "" })).some((id) => id.startsWith("track:inner") || id.startsWith("comparison:"))).toBe(false);
    expect(ids(pieces("radial-score-twin-arc-comparison", { comparisonValue: "", comparisonLabel: "" })).some((id) => id.startsWith("b:"))).toBe(false);
  });

  test("the mood layout lights the face the score falls in", () => {
    const lit = (value: string) => pieces("radial-score-mood-checkpoint", { value }).filter((piece) => /^mg:g:face:\d$/.test(piece.id) && piece.track.colour).map((piece) => piece.id);
    expect(lit("10")).toEqual(["mg:g:face:0"]);
    expect(lit("50")).toEqual(["mg:g:face:1"]);
    expect(lit("90")).toEqual(["mg:g:face:2"]);
    expect(lit("")).toEqual([]);
  });

  test("every track holds still from the intro's end to the outro, also compressed to one second", () => {
    for (const toMs of [1000, 4000]) {
      const ph = phases(0, toMs, { introMs: 800, outroMs: 300 });
      for (const template of motionGraphicTemplates.filter((candidate) => candidate.family === "radial-score")) {
        for (const value of ["72", "100", "3"]) {
          for (const piece of pieces(template.id, { value, comparisonValue: "48", comparisonLabel: "Last week" }, toMs)) {
            for (const [channel, frames] of Object.entries(piece.track)) {
              const moving = (frames as readonly (readonly [number, unknown])[]).filter(([t]) => t > ph.introEnd + 1e-6 && t < ph.outroStart - 1e-6);
              expect(moving.map(([t]) => `${template.id} ${value} ${toMs}ms ${piece.id} ${channel} @${t}`)).toEqual([]);
            }
          }
        }
      }
    }
  });
});
