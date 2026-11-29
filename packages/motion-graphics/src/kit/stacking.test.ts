import { describe, expect, test } from "bun:test";
import { type Measure, type PathCmd, type Piece, rectPath, roundedRectPath, type ShapePiece, type TextPiece } from "@narriflow/caption-scene";
import { parityBreachAt, translucentStackAt } from "./stacking";

/**
 * Every counterexample from Sol's three reviews of ticket 02: each false pass must now fail, each
 * false failure must now pass.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.5 * sizePx, inkTop: -0.7 * sizePx, inkBottom: 0.2 * sizePx, ascent: sizePx, descent: 0.3 * sizePx });

/** A `w` × `h` white rectangle with its top-left (its anchor) at (x, y), opacity 0.5 unless overridden. */
const rect = (id: string, x: number, y: number, extra: Partial<ShapePiece> = {}, w = 100, h = 100): ShapePiece => ({
  id,
  kind: "shape",
  z: 0,
  fromMs: 0,
  toMs: 1000,
  track: { x: [[0, x]], y: [[0, y]], o: [[0, 0.5]] },
  path: rectPath(0, 0, w, h),
  fill: { colour: "#FFFFFF" },
  ...extra,
});
const track = (x: number, y: number, more: Record<string, number> = {}): ShapePiece["track"] => ({
  x: [[0, x]],
  y: [[0, y]],
  ...Object.fromEntries(Object.entries(more).map(([key, value]) => [key, [[0, value]]])),
});
const at = (pieces: Piece[], m: Measure = measure) => translucentStackAt(pieces, 500, m);
const fails = (pieces: Piece[], m?: Measure) => expect(at(pieces, m)).not.toBeNull();
const passes = (pieces: Piece[], m?: Measure) => expect(at(pieces, m)).toBeNull();
const shadow = (dx: number, dy: number, blur: number, alpha: number) => ({ dx, dy, blur, alpha, colour: "#000000" });

describe("translucentStackAt: review 02b (cd900ec37)", () => {
  test("a shadow's offset counts", () => fails([rect("a", 20, 20, { shadows: [shadow(40, 0, 0, 0.7)] }), rect("b", 140, 20)]));
  test("a 30 px shadow blur across a 10 px gap counts", () => fails([rect("a", 20, 20, { shadows: [shadow(0, 0, 30, 0.7)] }), rect("b", 130, 20)]));
  test("a 30 px track blur across a 10 px gap counts", () => fails([rect("a", 20, 20, { track: track(20, 20, { o: 0.5, blur: 30 }) }), rect("b", 130, 20)]));
  test("half-alpha fills at full track opacity count", () => {
    const half = (id: string, x: number) => rect(id, x, 20, { track: track(x, 20), fill: { colour: "#FFFFFF", alpha: 0.5 } });
    fails([half("a", 20), half("b", 60)]);
  });
  test("edges that only touch pass; a 1 px overlap over 100 px fails", () => {
    passes([rect("a", 20, 20), rect("b", 120, 20)]);
    fails([rect("a", 20, 20), rect("b", 119, 20)]);
  });
});

describe("translucentStackAt: review 02c (84e9981b2), false passes", () => {
  test("a shape's stroke paints over its own fill, so the fill cannot cover it", () => {
    const framed = rect("square", 20, 20, { track: track(20, 20), stroke: { widthPx: 20, colour: "#000000", alpha: 0.5 } });
    fails([framed, rect("red", 20, 30, {}, 10, 80)]);
  });

  test("the worker multiplies a shape's shadow by its fill alpha", () => {
    const half = rect("a", 20, 20, { track: track(20, 20), fill: { colour: "#FFFFFF", alpha: 0.5 }, shadows: [shadow(40, 0, 0, 1)] });
    fails([half, rect("b", 140, 20)]);
  });

  test("a scaled piece's shadow offset scales with it", () => {
    fails([rect("a", 20, 20, { track: track(20, 20, { o: 0.5, sx: 2, sy: 2 }), shadows: [shadow(40, 0, 0, 0.7)] }), rect("b", 270, 20)]);
  });

  test("a rotated piece's shadow offset turns with it", () => {
    fails([rect("a", 200, 100, { track: track(200, 100, { o: 0.5, rz: 90 }), shadows: [shadow(40, 0, 0, 0.7)] }), rect("b", 120, 220)]);
  });

  test("a shadow that enters the clip counts even when the body is clipped away", () => {
    const clipped = rect("a", 20, 20, { shadows: [shadow(60, 0, 0, 0.7)], clip: { x1: [[0, 140]], y1: [[0, 20]], x2: [[0, 160]], y2: [[0, 120]] } });
    fails([clipped, rect("b", 140, 20, {}, 20, 100)]);
  });

  test("italic overhang past the advance and a mark with no advance count", () => {
    const serif: Measure = (text, _face, sizePx) => ({ advance: text === "f" ? 0.273 * sizePx : 0, inkTop: -0.75 * sizePx, inkBottom: 0.2 * sizePx, ascent: sizePx, descent: 0.3 * sizePx });
    const glyph = (text: string): TextPiece => ({
      id: text, kind: "text", z: 0, fromMs: 0, toMs: 1000, track: { x: [[0, 100]], y: [[0, 150]], o: [[0, 0.5]] },
      text, face: "Instrument Serif", sizePx: 100, letterSpacingEm: 0, fill: "#FFFFFF", anchor: "baseline-left",
    });
    fails([glyph("f"), rect("bar", 128, 65, {}, 16, 85)], serif);
    fails([glyph("́"), rect("bar", 104, 65, {}, 16, 85)], serif);
  });

  test("a cover with a hole does not cover what shows through the hole", () => {
    // Outer rectangle clockwise on screen, a full-height hole at x = 24..30 the other way round.
    const holed: PathCmd[] = [...rectPath(0, 0, 100, 100), ["M", 24, 0], ["L", 24, 100], ["L", 30, 100], ["L", 30, 0], ["Z"]];
    fails([rect("low", 20, 20), rect("cover", 20, 20, { z: 1, track: track(20, 20), path: holed }), rect("high", 20, 20, { z: 2 })]);
    // The same cover without the hole covers.
    passes([rect("low", 20, 20), rect("cover", 20, 20, { z: 1, track: track(20, 20) }), rect("high", 20, 20, { z: 2 })]);
  });
});

describe("translucentStackAt: review 02c (84e9981b2), false failures", () => {
  test("a hollow frame is its stroke band, not its enclosed area", () => {
    const frame = rect("frame", 20, 20, { track: track(20, 20), fill: undefined, stroke: { widthPx: 8, colour: "#000000", alpha: 0.5 } });
    passes([frame, rect("inner", 60, 60, {}, 20, 20)]);
    // ... and a square across the band still fails.
    fails([frame, rect("across", 10, 60, {}, 20, 20)]);
  });

  test("rotated strips with a clear gap pass", () => {
    const strip = (id: string, y: number) => rect(id, 100, y, { track: track(100, y, { o: 0.5, rz: 45 }) }, 200, 10);
    passes([strip("a", 100), strip("b", 130)]);
  });

  test("blur cut away by an axis-aligned clip does not reach past it", () => {
    const blurred = rect("a", 20, 20, { track: track(20, 20, { o: 0.5, blur: 10 }), clip: { x1: [[0, 100]], y1: [[0, 0]], x2: [[0, 120]], y2: [[0, 200]] } });
    passes([blurred, rect("b", 130, 20)]);
  });
});

describe("translucentStackAt: designs that must pass, and covers", () => {
  const card: ShapePiece = {
    id: "card", kind: "shape", z: 0, fromMs: 0, toMs: 1000, track: track(100, 100),
    path: roundedRectPath(0, 0, 600, 300, 30), fill: { colour: "#FFFFFF" }, shadows: [shadow(0, 14, 26, 0.22)],
  };
  const text: TextPiece = {
    id: "text", kind: "text", z: 1, fromMs: 0, toMs: 1000, track: { x: [[0, 160]], y: [[0, 220]], o: [[0, 0.5]] },
    text: "Hello world", face: "Inter", sizePx: 40, letterSpacingEm: 0, fill: "#111111", anchor: "baseline-left",
  };

  test("opaque overlaps and a piece's own shadow pass", () => {
    passes([rect("a", 20, 20, { track: track(20, 20) }), rect("b", 60, 20, { track: track(60, 20) })]);
    passes([rect("a", 20, 20, { shadows: [shadow(0, 14, 26, 0.22)] })]);
  });

  test("a translucent glass plate with opaque text and a soft shadow passes", () => {
    passes([{ ...card, track: track(100, 100, { o: 0.6 }) }, { ...text, track: { x: [[0, 160]], y: [[0, 220]] } }]);
  });

  test("text fading on an opaque card passes; off its edge, or on a fading card, it fails", () => {
    passes([card, text]);
    fails([card, { ...text, track: { ...text.track, x: [[0, 600]] } }]);
    fails([{ ...card, track: track(100, 100, { o: 0.5 }) }, text]);
  });

  test("the cover must lie between the two layers in both paint orders", () => {
    // Equal z: the Studio paints the card's shadow, the card, then the text; the worker puts every shadow first.
    const sameZ: TextPiece = { ...text, z: 0, shadows: [shadow(0, 0, 0, 0.5)] };
    // The text's shadow and the card's shadow: in the worker both go under the card's fill, so nothing covers between them.
    expect(at([card, sameZ])).toContain("(worker order)");
    // At a higher z than the card, the card's fill lies between in both orders.
    passes([card, { ...sameZ, z: 1 }]);
  });
});

describe("parityBreachAt", () => {
  const opaque = (id: string, x: number, extra: Partial<ShapePiece> = {}) => rect(id, x, 20, { track: track(x, 20), ...extra });
  const parity = (pieces: Piece[]) => parityBreachAt(pieces, 500, measure);

  test("equal-z pieces that overlap while one casts a shadow breach; distinct z, no shadow or no overlap pass", () => {
    const shadowed = opaque("a", 20, { shadows: [shadow(0, 10, 8, 0.3)] });
    expect(parity([shadowed, opaque("b", 60)])).toContain("share z 0");
    expect(parity([shadowed, opaque("b", 60, { z: 1 })])).toBeNull();
    expect(parity([opaque("a", 20), opaque("b", 60)])).toBeNull();
    // The shadow's own reach counts: 10 px apart, but a 30 px offset shadow lands on the neighbour.
    expect(parity([opaque("a", 20, { shadows: [shadow(30, 0, 0, 0.3)] }), opaque("b", 130)])).toContain("share z 0");
    expect(parity([opaque("a", 20, { shadows: [shadow(0, 0, 0, 0.3)] }), opaque("b", 130)])).toBeNull();
  });

  test("a shadowed shape needs fill alpha 1, or stroke alpha 1 without a fill", () => {
    expect(parity([opaque("a", 20, { fill: { colour: "#FFFFFF", alpha: 0.8 }, shadows: [shadow(0, 10, 8, 0.3)] })])).toContain("fill alpha 0.8");
    expect(parity([opaque("a", 20, { fill: undefined, stroke: { widthPx: 4, colour: "#000000", alpha: 0.5 }, shadows: [shadow(0, 10, 8, 0.3)] })])).toContain("stroke alpha 0.5");
    expect(parity([opaque("a", 20, { fill: { colour: "#FFFFFF", alpha: 0.8 } })])).toBeNull();
    expect(parity([opaque("a", 20, { shadows: [shadow(0, 10, 8, 0.3)] })])).toBeNull();
  });
});
