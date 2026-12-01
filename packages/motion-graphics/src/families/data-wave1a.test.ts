import { describe, expect, test } from "bun:test";
import { kf, type Measure, type Piece } from "@narriflow/caption-scene";
import { buildMotionGraphic } from "../build";
import { arcBandPath, clampRatio, outlineRingPath } from "../kit";

/**
 * Rules of the metric-card, score-gauge, single-progress and duo-columns programs that the
 * conformance suite cannot express: clamped ratios, derived values, collapsing columns and the
 * rolling ticket's piece cap.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const canvas = { width: 1080, height: 1920 };

function build(templateId: string, fields: Record<string, string> = {}): Piece[] {
  const graphic = { id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: {} };
  return buildMotionGraphic(graphic, { canvas, measure, fromMs: 0, toMs: 4000, zBase: 0 })!.pieces;
}

const piece = (pieces: readonly Piece[], id: string) => pieces.find((candidate) => candidate.id === `mg:g:${id}`);
const finalText = (pieces: readonly Piece[], prefix: string) =>
  pieces.filter((candidate) => candidate.id.startsWith(`mg:g:${prefix}`) && candidate.toMs === 4000 && candidate.kind === "text").map((candidate) => (candidate.kind === "text" ? candidate.text : ""));

describe("dial kit", () => {
  test("clampRatio clamps to 0..1 and treats a missing or non-positive maximum as empty", () => {
    expect(clampRatio(86, 100)).toBeCloseTo(0.86);
    expect(clampRatio(150, 100)).toBe(1);
    expect(clampRatio(-5, 100)).toBe(0);
    expect(clampRatio(5, 0)).toBe(0);
    expect(clampRatio(5, -10)).toBe(0);
    expect(clampRatio(null, 100)).toBe(0);
    expect(clampRatio(5, Number.POSITIVE_INFINITY)).toBe(0);
  });

  test("a band is one closed contour; an outline ring is two (the hole wound the other way)", () => {
    expect(arcBandPath(0, 0, 100, 80, 180, 360).filter((command) => command[0] === "M")).toHaveLength(1);
    expect(outlineRingPath(200, 100, 50, 5).filter((command) => command[0] === "M")).toHaveLength(2);
  });
});

describe("score-gauge", () => {
  test("the needle settles on the clamped score: over the maximum points full right, a zero maximum leaves it at the start", () => {
    const needleAt = (fields: Record<string, string>) => kf(3000, piece(build("gauge-needle", fields), "needle")!.track.rz!);
    expect(needleAt({ value: "50", maximum: "100" })).toBeCloseTo(270);
    expect(needleAt({ value: "999", maximum: "100" })).toBeCloseTo(360);
    expect(needleAt({ value: "50", maximum: "0" })).toBe(180);
    expect(piece(build("gauge-needle", { maximum: "0" }), "fill")).toBeUndefined();
  });
});

describe("single-progress", () => {
  test("percent-bar-vertical clamps the readout to 0..100 and keeps typed decimals", () => {
    const templateId = "percent-bar-vertical";
    const readoutPrefix = "readout:";
    expect(finalText(build(templateId, { value: "150" }), readoutPrefix)).toEqual(["100%"]);
    expect(finalText(build(templateId, { value: "-3" }), readoutPrefix)).toEqual(["0%"]);
    expect(finalText(build(templateId, { value: "42.5" }), readoutPrefix)).toEqual(["42.5%"]);
    expect(piece(build(templateId, { value: "0" }), "fill")).toBeUndefined();
  });
});

describe("duo-columns", () => {

  test("an empty column collapses and the other centres; a value without a label is captioned", () => {
    const pieces = build("duo-bar-chart-classic", { bar1Label: "", bar1Value: "" });
    expect(piece(pieces, "track:1")).toBeUndefined();
    expect(kf(3000, piece(pieces, "track:2")!.track.x!) + 60).toBeCloseTo(540);
    const captioned = build("duo-bar-chart-classic", { bar1Label: "" });
    const label = piece(captioned, "label:1:0");
    expect(label?.kind === "text" ? label.text : null).toBe("Bar 1");
  });

  test("tracks show the whole percent scale", () => {
    const fillHeight = (templateId: string, id: string) => {
      const found = piece(build(templateId, { bar1Value: "25", bar2Value: "50" }), id)!;
      const ys = found.kind === "shape" ? found.path.flatMap((command) => (command[0] === "Z" ? [] : [command[command.length - 1] as number])) : [];
      return Math.max(...ys) - Math.min(...ys);
    };
    expect(fillHeight("duo-bar-chart-classic", "fill:2") / fillHeight("duo-bar-chart-classic", "track:2")).toBeCloseTo(0.5);
  });
});

const pathHeight = (found: Piece | undefined) => {
  const ys = found?.kind === "shape" ? found.path.flatMap((command) => (command[0] === "Z" ? [] : [command[command.length - 1] as number])) : [];
  return ys.length === 0 ? 0 : Math.max(...ys) - Math.min(...ys);
};

describe("duo-columns geometry", () => {
  test("a small value beside the maximum keeps its proportional height, its value clear above it", () => {
    const pieces = build("duo-bar-chart-classic", { bar1Value: "1", bar2Value: "100" });
    const [small, large] = ["fill:1", "fill:2"];
    expect(pathHeight(piece(pieces, small)) / pathHeight(piece(pieces, large))).toBeCloseTo(0.01, 4);
    // At rest the value's ink sits above the column's top.
    const column = piece(pieces, small)!;
    const top = kf(3000, column.track.y!);
    // Every count-up state of the value shares one track.
    const value = piece(pieces, "value:1:0")!;
    expect(value.kind).toBe("text");
    const valueY = kf(3000, value.track.y!);
    expect(valueY + 0.2 * (value.kind === "text" ? value.sizePx : 0)).toBeLessThanOrEqual(top);
  });

  test("a negative value draws no column but shows its typed readout", () => {
    const pieces = build("duo-bar-chart-classic", { bar1Value: "-50", bar2Value: "100" });
    const [negative, positive] = ["fill:1", "fill:2"];
    expect(piece(pieces, negative)).toBeUndefined();
    expect(pathHeight(piece(pieces, positive))).toBeGreaterThan(300);
    expect(finalText(pieces, "value:1:")).toEqual(["-50%"]);
  });
});

describe("metric-card rolling ticket", () => {
  test("a sixteen-digit value draws at most 72 numeral pieces and every digit settles on its typed value", () => {
    const pieces = build("metric-card-rolling-digit-ticket", { value: "1234567890123456", prefix: "$", suffix: "k" });
    const numerals = pieces.filter((candidate) => candidate.id.startsWith("mg:g:digit:") || candidate.id.startsWith("mg:g:plain:"));
    expect(numerals.length).toBeLessThanOrEqual(72);
    const settled = finalText(pieces, "digit:");
    expect(settled.join("")).toBe("123456");
    expect(pieces.length).toBeLessThanOrEqual(150);
  });
});
