import { describe, expect, test } from "bun:test";
import type { Measure, Piece } from "@narriflow/caption-scene";
import { buildMotionGraphic } from "../build";

/**
 * radial-score rules the conformance suite cannot state: the score clamps to 0..100, a comparison
 * label shows without its value, both comparison slots blank collapse the reference, and the mood
 * layout picks the face by score.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });

function pieces(templateId: string, fields: Record<string, string> = {}): Piece[] {
  const result = buildMotionGraphic(
    { id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: {} },
    { canvas: { width: 1080, height: 1920 }, measure, fromMs: 0, toMs: 4000, zBase: 0 },
  );
  if (!result) throw new Error(`no build for ${templateId}`);
  return result.pieces;
}

const ids = (list: readonly Piece[]) => list.map((piece) => piece.id.replace(/^mg:g:/, ""));
const texts = (list: readonly Piece[]) => list.flatMap((piece) => (piece.kind === "text" ? [piece.text] : []));
/** The path of the last (settled) arc state of `arc`. */
const settledArc = (list: readonly Piece[], arc: string) => {
  const states = list.filter((piece) => piece.id.startsWith(`mg:g:${arc}:`));
  const last = states.at(-1);
  return last?.kind === "shape" ? last.path : null;
};

describe("radial-score", () => {
  test("a score above 100 draws the same full ring as 100; zero draws no arc", () => {
    expect(settledArc(pieces("radial-score-halo-percentage", { value: "250" }), "arc")).toEqual(settledArc(pieces("radial-score-halo-percentage", { value: "100" }), "arc"));
    expect(ids(pieces("radial-score-halo-percentage", { value: "0" })).some((id) => id.startsWith("arc:"))).toBe(false);
    // The readout still shows what was typed.
    expect(texts(pieces("radial-score-halo-percentage", { value: "250" }))).toContain("250");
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
});
