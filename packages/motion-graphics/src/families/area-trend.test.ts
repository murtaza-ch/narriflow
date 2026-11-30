import { describe, expect, test } from "bun:test";
import type { Measure, Piece } from "@narriflow/caption-scene";
import { motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { phases } from "../kit";

/**
 * area-trend rules the conformance suite cannot express: a comparison is a second thin line in
 * every layout, a row collapses only when all three of its slots are blank, the summary marker takes
 * the Comparison colour only while no comparison is drawn, peaks stand on a zero baseline, and every
 * track holds still through the reading hold.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const TEMPLATES = motionGraphicTemplates.filter((template) => template.family === "area-trend");
const COMPARE = { point1Compare: "30", point2Compare: "14", point3Compare: "26", point4Compare: "36", point5Compare: "40" };
const SECONDARY = "#F59E0B";
const ACCENT = "#3B82F6";

function pieces(templateId: string, fields: Record<string, string> = {}, toMs = 4000): Piece[] {
  const result = buildMotionGraphic(
    { id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: {} },
    { canvas: { width: 1080, height: 1920 }, measure, fromMs: 0, toMs, zBase: 0 },
  );
  if (!result) throw new Error(`no build for ${templateId}`);
  return result.pieces;
}

const byId = (list: readonly Piece[], id: string) => list.find((piece) => piece.id === `mg:g:${id}`);
const ids = (list: readonly Piece[]) => list.map((piece) => piece.id.replace(/^mg:g:/, ""));
const fillOf = (piece: Piece | undefined) => (piece?.kind === "shape" ? piece.fill?.colour : undefined);
const texts = (list: readonly Piece[]) => list.flatMap((piece) => (piece.kind === "text" ? [piece.text] : []));

describe("area-trend", () => {
  test("every layout draws entered comparison values as a second thin line with dots", () => {
    for (const template of TEMPLATES) {
      const list = pieces(template.id, COMPARE);
      const compare = byId(list, "compare");
      const line = byId(list, "line");
      expect(compare?.kind === "shape" && compare.stroke?.colour).toBe(SECONDARY);
      expect(ids(list).filter((id) => id.startsWith("compare:dot:"))).toHaveLength(5);
      // Thinner than the primary line where there is one (peaks have no primary line).
      if (line?.kind === "shape" && compare?.kind === "shape") expect(compare.stroke!.widthPx).toBeLessThan(line.stroke!.widthPx);
    }
  });

  test("blank comparison values draw no comparison; one value is a lone dot", () => {
    const blank = { point1Compare: "", point2Compare: "", point3Compare: "", point4Compare: "", point5Compare: "" };
    for (const template of TEMPLATES) {
      expect(ids(pieces(template.id, blank)).some((id) => id.startsWith("compare"))).toBe(false);
      const one = ids(pieces(template.id, { ...blank, point3Compare: "20" }));
      // A lone dot, no line (crossing trends still tags its value at the end).
      expect(one.filter((id) => id === "compare" || id.startsWith("compare:dot:"))).toEqual(["compare:dot:2"]);
    }
  });

  test("the summary marker takes the Comparison colour only while no comparison is drawn", () => {
    const marker = (list: readonly Piece[]) => fillOf(byId(list, "summary:mark") ?? byId(list, "summary"));
    for (const template of TEMPLATES) {
      const withCompare = { ...COMPARE };
      const withoutCompare = { point1Compare: "", point2Compare: "", point3Compare: "", point4Compare: "", point5Compare: "" };
      expect(marker(pieces(template.id, withoutCompare))).toBe(SECONDARY);
      expect(marker(pieces(template.id, withCompare))).toBe(ACCENT);
    }
  });

  test("a row collapses only when its label and both values are blank", () => {
    const area = "area-trend-area-under-the-story";
    // Label and value blank, comparison entered: the row stays, captioned #3.
    expect(texts(pieces(area, { point3Label: "", point3Value: "", point3Compare: "9" }))).toContain("#3");
    const gone = pieces(area, { point3Label: "", point3Value: "", point3Compare: "" });
    expect(texts(gone)).not.toContain("#3");
    expect(ids(gone).filter((id) => id.startsWith("label:"))).toHaveLength(4);
  });

  test("peaks stand on a zero baseline: heights stay proportional and a negative value is a valley", () => {
    const peak = "area-trend-peak-sequence";
    const height = (piece: Piece | undefined) => (piece?.kind === "shape" ? Math.min(...piece.path.flatMap((command) => (command[0] === "L" || command[0] === "M" ? [command[2]] : []))) : 0);
    const list = pieces(peak, { point1Value: "10", point2Value: "20", point3Value: "40", point4Value: "", point5Value: "" });
    expect(height(byId(list, "peak:1")) / height(byId(list, "peak:2"))).toBeCloseTo(0.5, 5);
    const valley = byId(pieces(peak, { point2Value: "-6" }), "peak:1");
    const apex = valley?.kind === "shape" ? valley.path.find((command) => command[0] === "L" && command[1] === 0) : undefined;
    expect(apex && apex[0] === "L" ? apex[2] : 0).toBeGreaterThan(0);
    // The tallest peak carries its value with the unit.
    expect(texts(pieces(peak, {}))).toContain("48K");
  });

  test("every track and clip holds still from the intro's end to the outro, also compressed to one second", () => {
    for (const toMs of [1000, 4000]) {
      const ph = phases(0, toMs, { introMs: 800, outroMs: 320 });
      for (const template of TEMPLATES) {
        for (const fields of [{}, COMPARE, { point2Value: "-6" }]) {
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
