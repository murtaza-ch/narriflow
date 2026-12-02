import { describe, expect, test } from "bun:test";
import { type Box, type Piece, type ShapePiece, pieceBounds } from "./scene";
import { rectPath } from "./shapes";
import { fakeMeasure } from "./test-support";

/**
 * `pieceBounds` against what the renderers draw. The numbers are the model's; each case notes the ink box real libass burned for
 * the same piece through the real ASS writer (`apps/media/src/caption-scene-bounds.test.ts` renders them), and the Studio
 * painter's CSS gives the model's numbers exactly (Chrome `getBoundingClientRect` of `sceneTransform`).
 */

const shape = (track: Record<string, number>, extra: Partial<ShapePiece> = {}): ShapePiece => ({
  id: "probe",
  kind: "shape",
  z: 1,
  fromMs: 0,
  toMs: 1000,
  path: rectPath(-200, -50, 400, 100),
  fill: { colour: "#FFFFFF" },
  track: Object.fromEntries(Object.entries(track).map(([key, value]) => [key, [[0, value]]])),
  ...extra,
});

const boxOf = (piece: Piece): Box => pieceBounds(piece, 500, fakeMeasure)!;
const expectBox = (box: Box, [x1, y1, x2, y2]: readonly [number, number, number, number]) => {
  expect(box.x1).toBeCloseTo(x1, 1);
  expect(box.y1).toBeCloseTo(y1, 1);
  expect(box.x2).toBeCloseTo(x2, 1);
  expect(box.y2).toBeCloseTo(y2, 1);
};

describe("a shape's stroke in its bounds", () => {
  test("reaches half its width past the path, as both renderers centre it on the line", () => {
    // libass: 530, 950, 650, 1070 (the old box reached 520..660).
    const stroked = shape({ x: 540, y: 960 }, { path: rectPath(0, 0, 100, 100), fill: undefined, stroke: { widthPx: 20, colour: "#FFFFFF" } });
    expectBox(boxOf(stroked), [530, 950, 650, 1070]);
    expectBox(boxOf({ ...stroked, fill: { colour: "#FFFFFF" } }), [530, 950, 650, 1070]);
  });

  test("scales and turns with the piece", () => {
    // libass: 443, 893, 637, 1027.
    const stroked = shape({ x: 540, y: 960, sx: 1.5, sy: 0.7, rz: 20 }, { path: rectPath(-50, -50, 100, 100), fill: undefined, stroke: { widthPx: 20, colour: "#FFFFFF" } });
    expectBox(boxOf(stroked), [441.06, 889.75, 638.94, 1030.25]);
  });
});
