import { describe, expect, test } from "bun:test";
import { type Measure, rectPath, roundedRectPath, type Piece, type ShapePiece, type TextPiece } from "@narriflow/caption-scene";
import { translucentStackAt } from "./stacking";

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.5 * sizePx, inkTop: -0.7 * sizePx, inkBottom: 0.2 * sizePx, ascent: sizePx, descent: 0.3 * sizePx });

/** A 100 × 100 white square with its top-left at (x, y). */
const square = (id: string, x: number, y: number, extra: Partial<ShapePiece> = {}): ShapePiece => ({
  id,
  kind: "shape",
  z: 0,
  fromMs: 0,
  toMs: 1000,
  track: { x: [[0, x]], y: [[0, y]], o: [[0, 0.5]] },
  path: rectPath(0, 0, 100, 100),
  fill: { colour: "#FFFFFF" },
  ...extra,
});
const at = (pieces: Piece[]) => translucentStackAt(pieces, 500, measure);

describe("translucentStackAt", () => {
  test("translucent bodies that overlap fail; bodies that only touch pass", () => {
    expect(at([square("a", 20, 20), square("b", 119, 20)])).toContain("a fill");
    expect(at([square("a", 20, 20), square("b", 120, 20)])).toBeNull();
  });

  test("a shadow's offset counts: the reviewer's counterexample fails", () => {
    const shadow = { dx: 40, dy: 0, blur: 0, alpha: 0.7, colour: "#000000" };
    expect(at([square("a", 20, 20, { shadows: [shadow] }), square("b", 140, 20)])).toContain("a shadow 0");
  });

  test("blur reach counts: a 30 px blur across a 10 px gap fails, shadow or track blur", () => {
    const shadow = { dx: 0, dy: 0, blur: 30, alpha: 0.7, colour: "#000000" };
    expect(at([square("a", 20, 20, { shadows: [shadow] }), square("b", 130, 20)])).toContain("a shadow 0");
    expect(at([square("a", 20, 20, { track: { x: [[0, 20]], y: [[0, 20]], o: [[0, 0.5]], blur: [[0, 30]] } }), square("b", 130, 20)])).toContain("a fill");
  });

  test("a layer's own alpha counts even at full track opacity", () => {
    const half = (id: string, x: number) => square(id, x, 20, { track: { x: [[0, x]], y: [[0, 20]] }, fill: { colour: "#FFFFFF", alpha: 0.5 } });
    expect(at([half("a", 20), half("b", 60)])).toContain("a fill");
    const stroked = square("s", 20, 20, { track: { x: [[0, 20]], y: [[0, 20]] }, stroke: { widthPx: 8, colour: "#000000", alpha: 0.5 } });
    expect(at([stroked, half("b", 60)])).toContain("s stroke");
  });

  test("opaque pieces, a piece's own layers, and text fading on an opaque card all pass", () => {
    const opaque = (id: string, x: number) => square(id, x, 20, { track: { x: [[0, x]], y: [[0, 20]] } });
    expect(at([opaque("a", 20), opaque("b", 60)])).toBeNull();
    expect(at([square("a", 20, 20, { shadows: [{ dx: 0, dy: 14, blur: 26, alpha: 0.22, colour: "#000000" }] })])).toBeNull();
    const card: ShapePiece = {
      id: "card", kind: "shape", z: 0, fromMs: 0, toMs: 1000, track: { x: [[0, 100]], y: [[0, 100]] },
      path: roundedRectPath(0, 0, 600, 300, 30), fill: { colour: "#FFFFFF" }, shadows: [{ dx: 0, dy: 14, blur: 26, alpha: 0.22, colour: "#000000" }],
    };
    const text: TextPiece = {
      id: "text", kind: "text", z: 1, fromMs: 0, toMs: 1000, track: { x: [[0, 160]], y: [[0, 220]], o: [[0, 0.5]] },
      text: "Hello world", face: "Inter", sizePx: 40, letterSpacingEm: 0, fill: "#111111", anchor: "baseline-left",
    };
    expect(at([card, text])).toBeNull();
    // Off the card's edge, the fading text meets the card's shadow with nothing opaque between.
    expect(at([card, { ...text, track: { ...text.track, x: [[0, 600]] } }])).toContain("card shadow 0");
    // A translucent card does not cover.
    expect(at([{ ...card, track: { ...card.track, o: [[0, 0.5]] } }, text])).toContain("card");
  });
});
