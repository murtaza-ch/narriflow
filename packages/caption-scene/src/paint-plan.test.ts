import { describe, expect, test } from "bun:test";
import { paintDrawn, paintLayerAlphas, paintLayerBlur, paintLayers, paintOrder } from "./paint-plan";
import { evaluatePiece, type Piece, type ShapePiece } from "./scene";
import { rectPath } from "./shapes";

const shape = (id: string, z: number, extra: Partial<ShapePiece> = {}): ShapePiece => ({
  id, kind: "shape", z, fromMs: 0, toMs: 1000, track: { x: [[0, 0]], y: [[0, 0]] }, path: rectPath(0, 0, 10, 10), fill: { colour: "#FFFFFF" }, ...extra,
});
const shadow = { dx: 2, dy: 2, blur: 3, colour: "#000000", alpha: 0.5 };

describe("paint plan (libass's paint, which the Studio mirrors)", () => {
  test("at equal z every shadow paints under every fill, and every stroke over them; z still wins", () => {
    const pieces: Piece[] = [
      shape("a", 1, { shadows: [shadow], stroke: { widthPx: 2, colour: "#000000" } }),
      shape("b", 1, { shadows: [shadow] }),
      shape("c", 0, { shadows: [shadow] }),
    ];
    const order = paintOrder(pieces, [0, 1, 2]).map(({ pieceIndex, layer }) => `${pieces[pieceIndex]!.id}:${layer.kind}`);
    expect(order).toEqual(["c:shadow", "c:fill", "a:shadow", "b:shadow", "a:fill", "b:fill", "a:stroke"]);
  });

  test("shadows past the fifth share the last shadow sub-layer and keep their own order", () => {
    const layers = paintLayers(shape("a", 0, { shadows: Array.from({ length: 7 }, () => shadow) }));
    expect(layers.map((layer) => layer.sub)).toEqual([0, 1, 2, 3, 4, 4, 4, 5]);
  });

  test("a shape's shadow carries its fill's alpha, or its stroke's without a fill; text keeps glyph and outline apart", () => {
    const half = shape("a", 0, { fill: { colour: "#FFFFFF", alpha: 0.5 }, shadows: [shadow] });
    expect(paintLayerAlphas(half, paintLayers(half)[0]!)).toEqual({ fill: 0.25, outline: null });
    const outline = shape("b", 0, { fill: undefined, stroke: { widthPx: 2, colour: "#000000", alpha: 0.4 }, shadows: [shadow] });
    expect(paintLayerAlphas(outline, paintLayers(outline)[0]!)).toEqual({ fill: null, outline: 0.2 });
    const text: Piece = { id: "t", kind: "text", z: 0, fromMs: 0, toMs: 1000, track: {}, text: "x", face: "Inter", sizePx: 10, letterSpacingEm: 0, fill: "#FFFFFF", fillAlpha: 0.5, stroke: { widthPx: 1, colour: "#000000", alpha: 0.8 }, shadows: [shadow], anchor: "baseline-left" };
    expect(paintLayers(text).map((layer) => paintLayerAlphas(text, layer))).toEqual([{ fill: 0.25, outline: 0.5 }, { fill: 0.5, outline: 0.8 }]);
  });

  test("blur is the track's and the shadow's in quadrature, whatever the scale", () => {
    const piece = shape("a", 0, { shadows: [{ ...shadow, blur: 4 }], track: { x: [[0, 0]], y: [[0, 0]], sx: [[0, 3]], sy: [[0, 3]], blur: [[0, 3]] } });
    const pose = evaluatePiece(piece, 0);
    expect(paintLayers(piece).map((layer) => paintLayerBlur(piece, layer, pose))).toEqual([5, 3]);
  });

  test("a reversed or empty rectangular clip, a near-zero opacity or a flattened piece draws nothing", () => {
    const drawn = (extra: Partial<ShapePiece>) => paintDrawn(evaluatePiece(shape("a", 0, extra), 0));
    expect(drawn({})).toBe(true);
    expect(drawn({ clip: { x1: [[0, 10]], y1: [[0, 0]], x2: [[0, 0]], y2: [[0, 10]] } })).toBe(false);
    expect(drawn({ clip: { x1: [[0, 10]], y1: [[0, 0]], x2: [[0, 0]], y2: [[0, 10]], inverse: true } })).toBe(true);
    expect(drawn({ track: { o: [[0, 0.002]] } })).toBe(false);
    expect(drawn({ track: { sx: [[0, 0]] } })).toBe(false);
  });
});

describe("an image in the paint plan", () => {
  test("one layer on sub-layer 7, alpha 1, no blur: over every vector layer of its z", () => {
    const image: Piece = { id: "img", kind: "image", z: 0, fromMs: 0, toMs: 1000, track: {}, slot: "avatar", source: { id: "a", fingerprint: "f" }, width: 80, height: 80, mask: "circle" };
    const layers = paintLayers(image);
    expect(layers).toEqual([{ kind: "fill", sub: 7 }]);
    expect(paintLayerAlphas(image, layers[0]!)).toEqual({ fill: 1, outline: null });
    expect(paintLayerBlur(image, layers[0]!, evaluatePiece(image, 0))).toBe(0);
    const ring = shape("ring", 0, { stroke: { widthPx: 2, colour: "#000000" } });
    expect(paintOrder([image, ring], [0, 1]).map(({ pieceIndex, layer }) => `${[image, ring][pieceIndex]!.id}:${layer.kind}`)).toEqual(["ring:fill", "ring:stroke", "img:fill"]);
  });
});

