import { describe, expect, test } from "bun:test";
import type { Measure, Piece } from "@narriflow/caption-scene";
import { motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { phases } from "../kit";

/**
 * column-chart rules the conformance suite cannot express: every track holds still through the
 * reading hold (also for sparse fields and at one second), every entered comparison and third-series
 * value is drawn and printed in every layout, clamped geometry prints its clamped value, the stacked
 * total is the sum of the entered segments, the staircase total is the entered value, and a row
 * collapses only when its label and all three values are blank.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const TEMPLATES = motionGraphicTemplates.filter((template) => template.family === "column-chart");
const id = (variant: string) => `column-chart-${variant}`;
const BLANK_ROW = (n: number) => ({ [`bar${n}Label`]: "", [`bar${n}Value`]: "", [`bar${n}Compare`]: "", [`bar${n}Extra`]: "" });
const ALL_BLANK = { title: "", unit: "", ...BLANK_ROW(1), ...BLANK_ROW(2), ...BLANK_ROW(3), ...BLANK_ROW(4) };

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
const colours = (list: readonly Piece[]) => list.flatMap((piece) => (piece.kind === "shape" ? [piece.fill?.colour, piece.stroke?.colour] : [])).filter(Boolean);

/** Sparse field sets: all blank, each single optional slot of row 2, a gap (rows 1 and 3), and companions only. */
const SPARSE: readonly Record<string, string>[] = [
  {},
  ALL_BLANK,
  { ...ALL_BLANK, bar2Label: "Only" },
  { ...ALL_BLANK, bar2Value: "40" },
  { ...ALL_BLANK, bar2Compare: "40" },
  { ...ALL_BLANK, bar2Extra: "40" },
  { ...BLANK_ROW(2), ...BLANK_ROW(4) },
  { bar1Compare: "30", bar3Extra: "-12", bar4Value: "-5", bar2Value: "0" },
];

describe("column-chart", () => {
  test("every track, clip and window holds still from the intro's end to the outro, sparse and at one second", () => {
    for (const toMs of [1000, 4000]) {
      const ph = phases(0, toMs, { introMs: 800, outroMs: 320 });
      const inHold = (t: number) => t > ph.introEnd + 1e-6 && t < ph.outroStart - 1e-6;
      const moving: string[] = [];
      for (const template of TEMPLATES) {
        for (const fields of SPARSE) {
          for (const piece of pieces(template.id, fields, toMs)) {
            const channels = { ...piece.track, ...Object.fromEntries(Object.entries(piece.clip ?? {}).filter(([key]) => key !== "radius" && key !== "inverse").map(([key, frames]) => [`clip.${key}`, frames])) };
            moving.push(...Object.entries(channels).flatMap(([channel, frames]) => (frames as readonly (readonly [number, unknown])[]).filter(([t]) => inHold(t)).map(([t]) => `${template.id} ${toMs}ms ${JSON.stringify(fields)} ${piece.id} ${channel} @${t}`)));
            if (inHold(piece.fromMs) || inHold(piece.toMs)) moving.push(`${template.id} ${toMs}ms ${piece.id} window`);
          }
        }
      }
      expect([...new Set(moving.map((line) => line.replace(/ \{.*\} /, " ")))]).toEqual([]);
    }
  });

  test("every layout draws and prints entered comparison and third-series values", () => {
    const fields = { bar1Compare: "33", bar2Compare: "44", bar3Compare: "52", bar4Compare: "61", bar1Extra: "17", bar2Extra: "27", bar3Extra: "37", bar4Extra: "47" };
    for (const template of TEMPLATES) {
      const list = pieces(template.id, fields);
      const printed = texts(list).join(" ");
      for (const value of ["17", "27", "37", "47"]) expect(`${template.id}: ${printed}`).toContain(value);
      // The comparison is printed wherever no geometry carries a readout of its own (stacked, funnel, soft …) or rides its column.
      for (const value of ["33", "44", "52", "61"]) expect(`${template.id}: ${printed}`).toContain(value);
      expect(colours(list)).toContain("#F59E0B");
    }
  });

  test("the Comparison colour marks the highlight only while no comparison is drawn", () => {
    for (const variant of ["soft-column-chart", "funnel-steps", "capsule-score-rows", "distribution-skyline", "growth-sweep", "contribution-staircase"]) {
      expect(colours(pieces(id(variant)))).toContain("#F59E0B");
      const withCompare = pieces(id(variant), { bar1Compare: "5" });
      const amber = withCompare.filter((piece) => piece.kind === "shape" && piece.fill?.colour === "#F59E0B").map((piece) => piece.id.replace(/^mg:g:/, ""));
      // Only comparison marks (and their swatches) are amber now.
      expect(amber.every((name) => name.includes("compare") || name.includes("swatch") || name.startsWith("level:"))).toBe(true);
    }
  });

  test("funnel widths and mirrored bars clamp at zero and print the clamped value", () => {
    for (const variant of ["funnel-steps", "left-versus-right"]) {
      const list = pieces(id(variant), { bar1Value: "-20", bar3Extra: "-8" });
      expect(texts(list)).toContain("0%");
      expect(texts(list)).not.toContain("-20%");
      expect(texts(list)).not.toContain("-8%");
    }
    // Columns keep the honest signed value.
    expect(texts(pieces(id("soft-column-chart"), { bar1Value: "-20" }))).toContain("-20%");
  });

  test("stacked totals are the sum of the entered segments; the staircase total is the entered value", () => {
    expect(texts(pieces(id("stacked-totals")))).toEqual(expect.arrayContaining(["50%", "77%", "100%", "128%"]));
    expect(texts(pieces(id("stacked-totals"), { bar1Value: "2.5", bar1Compare: "-1", bar1Extra: "" }))).toContain("1.5%");
    const stairs = texts(pieces(id("contribution-staircase"), { bar4Value: "999" }));
    expect(stairs).toEqual(expect.arrayContaining(["$100", "+$25", "-$15", "$999"]));
  });

  test("a row collapses only when its label and all three values are blank", () => {
    const soft = id("soft-column-chart");
    expect(texts(pieces(soft, { ...BLANK_ROW(3), bar3Extra: "9" }))).toContain("#3");
    const gone = pieces(soft, BLANK_ROW(3));
    expect(texts(gone)).not.toContain("#3");
    expect(ids(gone).filter((name) => name.startsWith("bar:"))).toHaveLength(3);
  });
});
