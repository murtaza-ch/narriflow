import { describe, expect, test } from "bun:test";
import type { Measure, Piece } from "@narriflow/caption-scene";
import { motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";

/**
 * Rules of the stat-counter program that the conformance suite cannot express: counts of four or more
 * integer digits read with thousands separators, the count settles on the typed value, a second or
 * third metric with a value and no label gets a neutral `#n` caption, empty metrics collapse, and the
 * Three metrics rail turns each metric into a peer cell.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const canvas = { width: 1080, height: 1920 };
const TEMPLATES = motionGraphicTemplates.filter((template) => template.family === "stat-counter").map((template) => template.id);

function build(templateId: string, fields: Record<string, string> = {}): Piece[] {
  const graphic = { id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: {} };
  return buildMotionGraphic(graphic, { canvas, measure, fromMs: 0, toMs: 4000, zBase: 0 })!.pieces;
}

const local = (piece: Piece) => piece.id.replace("mg:g:", "");
const texts = (pieces: readonly Piece[], prefix: string) => pieces.filter((piece) => local(piece).startsWith(prefix)).map((piece) => (piece.kind === "text" ? piece.text : ""));
/** The value's last count state: the text on screen through the hold. */
const finalValue = (pieces: readonly Piece[]) => texts(pieces, "value:").at(-1);

describe("stat-counter", () => {
  test("there are twelve templates", () => {
    expect(TEMPLATES).toHaveLength(12);
  });

  test.each(TEMPLATES.filter((id) => id !== "stat-counter-three-metrics-rail"))("%s groups thousands and settles on the typed value with its affixes", (id) => {
    expect(finalValue(build(id, { value: "120000", prefix: "+", suffix: "" }))).toBe("+120,000");
    expect(finalValue(build(id, { value: "999", prefix: "", suffix: "K" }))).toBe("999K");
    expect(finalValue(build(id, { value: "1,234.5", prefix: "", suffix: "" }))).toBe("1,234.5");
    // A count-up: at most 24 states, rising to the final value.
    const states = texts(build(id, { value: "5000" }), "value:");
    expect(states.length).toBeGreaterThan(2);
    expect(states.length).toBeLessThanOrEqual(24);
  });

  test.each(TEMPLATES.filter((id) => id !== "stat-counter-three-metrics-rail"))("%s shows secondary metrics in a footer that collapses when empty", (id) => {
    const empty = build(id);
    expect(empty.some((piece) => local(piece).startsWith("footer:"))).toBe(false);
    const valueOnly = build(id, { metric2Value: "48" });
    expect(texts(valueOnly, "footer:value:")).toEqual(["48"]);
    expect(texts(valueOnly, "footer:label:")).toEqual(["#2"]);
    const labelOnly = build(id, { metric3Label: "Saves" });
    expect(texts(labelOnly, "footer:value:")).toEqual([]);
    expect(texts(labelOnly, "footer:label:")).toEqual(["Saves"]);
    const both = build(id, { metric2Label: "Likes", metric2Value: "1200", metric3Label: "Shares", metric3Value: "320" });
    expect(texts(both, "footer:value:")).toEqual(["1,200", "320"]);
    expect(texts(both, "footer:label:")).toEqual(["Likes", "Shares"]);
  });

  test("the Three metrics rail makes each filled metric a peer cell", () => {
    const id = "stat-counter-three-metrics-rail";
    const cells = (pieces: readonly Piece[]) => new Set(pieces.flatMap((piece) => /^cell:(\d+):/.exec(local(piece))?.[1] ?? []));
    expect(cells(build(id)).size).toBe(3);
    expect(cells(build(id, { metric2Label: "", metric2Value: "", metric3Label: "", metric3Value: "" })).size).toBe(1);
    const two = build(id, { metric2Label: "", metric2Value: "7", metric3Label: "", metric3Value: "" });
    expect(cells(two).size).toBe(2);
    expect(texts(two, "cell:1:label")).toEqual(["#2"]);
    expect(texts(build(id), "cell:0:value:").at(-1)).toBe("24,000");
  });
});
