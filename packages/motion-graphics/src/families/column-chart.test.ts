import { describe, expect, test } from "bun:test";
import { type Box, evaluatePiece, type Measure, type Piece, pieceBounds } from "@narriflow/caption-scene";
import { motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { phases } from "../kit";

/**
 * column-chart rules the conformance suite cannot express: every track holds still through the
 * reading hold (also for sparse fields and at one second), every entered comparison and third-series
 * value is drawn and printed in every layout, clamped geometry prints its clamped value, the stacked
 * total is the sum of the entered segments, the staircase total is the entered value, and a row
 * collapses only when its label and all three values are blank. The growth arrow clears every
 * readout at every 60 fps frame, and the shared title keeps a word whole when it fits at a smaller size.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const TEMPLATES = motionGraphicTemplates.filter((template) => template.family === "column-chart");
const id = (variant: string) => `column-chart-${variant}`;
/** The Comparison colour, pinned on every build so the rules do not depend on a template's palette. */
const SECONDARY = "#F59E0B";
const BLANK_ROW = (n: number) => ({ [`bar${n}Label`]: "", [`bar${n}Value`]: "", [`bar${n}Compare`]: "", [`bar${n}Extra`]: "" });
const ALL_BLANK = { title: "", unit: "", ...BLANK_ROW(1), ...BLANK_ROW(2), ...BLANK_ROW(3), ...BLANK_ROW(4) };

function pieces(templateId: string, fields: Record<string, string> = {}, toMs = 4000): Piece[] {
  const result = buildMotionGraphic(
    { id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: { secondary: SECONDARY } },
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
      expect(colours(list)).toContain(SECONDARY);
    }
  });

  test("the Comparison colour marks the highlight only while no comparison is drawn", () => {
    for (const variant of ["soft-column-chart", "funnel-steps", "capsule-score-rows", "growth-sweep", "contribution-staircase"]) {
      expect(colours(pieces(id(variant)))).toContain(SECONDARY);
      const withCompare = pieces(id(variant), { bar1Compare: "5" });
      const amber = withCompare.filter((piece) => piece.kind === "shape" && piece.fill?.colour === SECONDARY).map((piece) => piece.id.replace(/^mg:g:/, ""));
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

  test("the growth arrow's stroke and head clear every readout at every 60 fps frame", () => {
    const shapes: Record<string, string>[] = [
      { bar1Value: "80", bar2Value: "60", bar3Value: "40", bar4Value: "20" },
      { bar1Value: "20", bar2Value: "40", bar3Value: "60", bar4Value: "80" },
      { bar1Value: "30", bar2Value: "90", bar3Value: "10", bar4Value: "70" },
      { unit: "views", bar1Value: "999999999999", bar2Value: "123456789012", bar3Value: "7", bar4Value: "400000" },
      { unit: "$", bar1Value: "1200", bar2Value: "3400", bar3Value: "900", bar4Value: "5600" },
      { ...BLANK_ROW(2), ...BLANK_ROW(3), bar1Value: "90", bar4Value: "10" },
      { bar1Value: "-20", bar2Value: "0", bar3Value: "60", bar4Value: "1", bar1Compare: "12", bar3Extra: "-8", bar4Extra: "70" },
      { bar1Value: "20", bar2Value: "30", bar3Value: "40", bar4Value: "50", bar1Extra: "90", bar2Extra: "95", bar3Extra: "99", bar4Extra: "90" },
      { unit: "km/h", bar1Value: "123456", bar2Value: "7", bar3Value: "98765", bar4Value: "12" },
    ];
    const canvases = [
      { width: 1080, height: 1920 },
      { width: 1080, height: 1080 },
      { width: 1920, height: 1080 },
    ];
    const near = (x: number, y: number, box: Box) => Math.hypot(Math.max(box.x1 - x, 0, x - box.x2), Math.max(box.y1 - y, 0, y - box.y2));
    const crossings: string[] = [];
    for (const canvas of canvases) {
      for (const toMs of [1000, 4000]) {
        for (const fields of shapes) {
          const result = buildMotionGraphic(
            { id: "g", templateId: id("growth-sweep"), centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: {} },
            { canvas, measure, fromMs: 0, toMs, zBase: 0 },
          )!;
          const list = result.pieces;
          const readouts = list.filter((piece) => piece.kind === "text" && /^mg:g:value:/.test(piece.id));
          const chunks = list.filter((piece) => piece.kind === "shape" && /^mg:g:arrow:\d+$/.test(piece.id));
          const head = list.find((piece) => piece.id === "mg:g:arrow:head");
          expect(chunks.length > 0).toBe(true);
          // Every point of each chunk's stroke centre line, 1 px apart.
          const strokes = chunks.map((piece) => {
            const points = piece.kind === "shape" ? piece.path.flatMap((command) => (command[0] === "M" || command[0] === "L" ? [[command[1], command[2]] as const] : [])) : [];
            const dense: (readonly [number, number])[] = [];
            points.forEach((point, k) => {
              const previous = points[k - 1];
              if (!previous) {
                dense.push(point);
                return;
              }
              const steps = Math.max(1, Math.ceil(Math.hypot(point[0] - previous[0], point[1] - previous[1])));
              for (let step = 1; step <= steps; step++) dense.push([previous[0] + ((point[0] - previous[0]) * step) / steps, previous[1] + ((point[1] - previous[1]) * step) / steps]);
            });
            return { piece, dense, half: piece.kind === "shape" ? (piece.stroke?.widthPx ?? 0) / 2 : 0 };
          });
          const shown = (piece: Piece, t: number) => t >= piece.fromMs && t < piece.toMs && evaluatePiece(piece, t).visible && evaluatePiece(piece, t).o > 0.002;
          for (let t = 0; t < toMs; t += 1000 / 60) {
            for (const text of readouts) {
              if (!shown(text, t)) continue;
              const box = pieceBounds(text, t, measure);
              if (!box) continue;
              for (const stroke of strokes) {
                if (!shown(stroke.piece, t)) continue;
                if (stroke.dense.some(([x, y]) => near(x, y, box) < stroke.half)) crossings.push(`${canvas.width}x${canvas.height} ${toMs}ms ${JSON.stringify(fields)} @${Math.round(t)} ${stroke.piece.id} × ${text.id}`);
              }
              const headBox = head && shown(head, t) ? pieceBounds(head, t, measure) : null;
              if (headBox && headBox.x1 < box.x2 && box.x1 < headBox.x2 && headBox.y1 < box.y2 && box.y1 < headBox.y2) crossings.push(`${canvas.width}x${canvas.height} ${toMs}ms ${JSON.stringify(fields)} @${Math.round(t)} head × ${text.id}`);
            }
          }
        }
      }
    }
    expect([...new Set(crossings)].slice(0, 20)).toEqual([]);
  });

  describe("the shared title keeps whole words", () => {
    /** "M" at 0.896 em (25 fit 716.8 px at the 32 px floor, not at 44 px), "W" at 1.2 em, others 0.55 em. */
    const wide: Measure = (text, _face, sizePx) => ({
      advance: [...text].reduce((sum, char) => sum + (char === "M" ? 0.896 : char === "W" ? 1.2 : /\p{Script=Han}/u.test(char) ? 1 : 0.55), 0) * sizePx,
      inkTop: -0.72 * sizePx,
      inkBottom: 0.2 * sizePx,
      ascent: 1.1 * sizePx,
      descent: 0.3 * sizePx,
    });
    const title = (variant: string, text: string) => {
      const result = buildMotionGraphic(
        { id: "g", templateId: id(variant), centerX: 50, centerY: 50, scale: 1, fields: { title: text }, images: {}, fonts: {}, colours: {} },
        { canvas: { width: 1080, height: 1920 }, measure: wide, fromMs: 0, toMs: 4000, zBase: 0 },
      )!;
      return result.pieces.flatMap((piece) => (piece.kind === "text" && /^mg:g:title:/.test(piece.id) ? [piece] : []));
    };

    test("a word that fits at a smaller allowed size shrinks instead of splitting, in every layout", () => {
      for (const template of TEMPLATES) {
        const lines = title(template.id.replace("column-chart-", ""), "M".repeat(25));
        expect(lines.map((line) => line.text)).toEqual(["M".repeat(25)]);
        expect(lines[0]!.sizePx).toBeCloseTo(32, 5);
      }
    });

    test("a word too long even at the floor still breaks and truncates; Han text still wraps by character", () => {
      const lines = title("soft-column-chart", "W".repeat(40));
      expect(lines).toHaveLength(2);
      expect(lines[1]!.text.endsWith("…")).toBe(true);
      const han = title("soft-column-chart", "这是一个关于剪辑的非常好的问题吗这是一个关于剪辑的非常好的问题吗");
      expect(han).toHaveLength(2);
      expect(han[0]!.sizePx).toBeCloseTo(44, 5);
    });
  });
});
