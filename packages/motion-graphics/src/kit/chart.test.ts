import { describe, expect, test } from "bun:test";
import { evaluatePiece, pieceBounds } from "@narriflow/caption-scene";
import { resolveMotionGraphic } from "@narriflow/validators";
import { barSpan, chartSamples, chartScale, growingBar, linePoints, sampleReadout, spreadLabels } from "./chart";

const ROWS = [1, 2, 3].map((n) => ({ label: `bar${n}Label`, value: `bar${n}Value` }));
const fieldsOf = (templateId: string, fields: Record<string, string>) => resolveMotionGraphic({ templateId, fields, images: {}, fonts: {}, colours: {} })!.fields;
const measure = () => ({ advance: 0, inkTop: 0, inkBottom: 0, ascent: 0, descent: 0 });

describe("chartSamples", () => {
  test("a row with both slots blank collapses; a blank value keeps its label; a lone value gets a numbered caption", () => {
    const samples = chartSamples({ variant: "bar-chart-classic", fields: fieldsOf("bar-chart-classic", { bar1Label: "", bar1Value: "", bar2Value: "", bar3Label: "" }) }, ROWS);
    expect(samples.map(({ index, caption, text, value }) => ({ index, caption, text, value }))).toEqual([
      { index: 1, caption: "Hook B", text: "", value: null },
      { index: 2, caption: "#3", text: "12.4", value: 12.4 },
    ]);
  });

  test("a value holding no number takes the template's default for that slot", () => {
    const [first] = chartSamples({ variant: "bar-chart-classic", fields: fieldsOf("bar-chart-classic", { bar1Value: "lots" }) }, ROWS);
    expect([first!.text, first!.value]).toEqual(["3.1", 3.1]);
  });

  test("a readout puts a word unit after a space and a symbol unit tight", () => {
    const sample = { index: 0, label: "", caption: "#1", text: "12", value: 12 };
    expect([sampleReadout(sample, "s"), sampleReadout(sample, "%"), sampleReadout(sample, "views"), sampleReadout({ ...sample, text: "", value: null }, "s")]).toEqual(["12s", "12%", "12 views", ""]);
  });
});

describe("chartScale", () => {
  test("bars always include zero, so lengths stay proportional and negatives grow the other way", () => {
    const scale = chartScale([-5, 10, null])!;
    expect([scale.min, scale.max, scale.zero]).toEqual([-5, 10, 1 / 3]);
    expect(barSpan(scale, -5)).toEqual({ from: 1 / 3, to: 0 });
    expect(barSpan(scale, 10)).toEqual({ from: 1 / 3, to: 1 });
    expect(chartScale([2, 4])!.at(2)).toBe(0.5);
  });

  test("all-zero or no values draw empty tracks (no scale); a line with one repeated value sits mid-plot", () => {
    expect(chartScale([0, 0, null])).toBeNull();
    expect(chartScale([null])).toBeNull();
    const line = chartScale([7, 7], { zero: false })!;
    expect(line.at(7)).toBe(0.5);
    const points = linePoints([{ index: 0, label: "", caption: "#1", text: "7", value: 7 }], line, { x1: 0, y1: 0, x2: 100, y2: 50 });
    expect(points).toEqual([{ sample: expect.anything(), x: 50, y: 25 }]);
  });
});

describe("growingBar", () => {
  test("grows from the baseline to its value and shrinks back, opaque throughout", () => {
    const bar = growingBar({ id: "b", z: 0, fromMs: 0, toMs: 1000, orientation: "horizontal", base: 100, end: 40, cross: 10, thickness: 20, radius: 10, fill: "#000000", grow: { startMs: 100, durMs: 200 }, shrink: { startMs: 800, durMs: 100 } });
    expect(pieceBounds(bar.piece, 50, measure)).toBeNull();
    expect(pieceBounds(bar.piece, 500, measure)).toEqual({ x1: 40, y1: 0, x2: 100, y2: 20 });
    expect(pieceBounds(bar.piece, 950, measure)).toBeNull();
    expect(evaluatePiece(bar.piece, 500).o).toBe(1);
    expect(bar.endFrames[bar.endFrames.length - 1]![1]).toBe(100);
  });
});

describe("spreadLabels", () => {
  test("keeps order, holds the gap and stays inside the range", () => {
    expect(spreadLabels([{ centre: 50, size: 20 }, { centre: 52, size: 20 }], { min: 0, max: 100, gap: 4 })).toEqual([50, 74]);
    expect(spreadLabels([{ centre: 98, size: 20 }, { centre: 95, size: 20 }], { min: 0, max: 100, gap: 4 })).toEqual([90, 66]);
    expect(spreadLabels([{ centre: 10, size: 60 }, { centre: 20, size: 60 }], { min: 0, max: 100, gap: 4 })).toEqual([30, 94]);
  });
});
