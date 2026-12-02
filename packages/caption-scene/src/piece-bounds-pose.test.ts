import { describe, expect, test } from "bun:test";
import { type Box, type Piece, type ShapePiece, pieceBounds, pieceBoundsSampler } from "./scene";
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

describe("a sheared or turned piece's bounds", () => {
  test("shear X leans the box by its scaled height", () => {
    // libass: 311, 910, 769, 1010 either way (the old box kept 340..740).
    expectBox(boxOf(shape({ x: 540, y: 960, skx: 30 })), [311.13, 910, 768.87, 1010]);
    expectBox(boxOf(shape({ x: 540, y: 960, skx: -30 })), [311.13, 910, 768.87, 1010]);
    // At the left safe edge (Prism's review repro): libass 25..483, the old box 54..454.
    expectBox(boxOf(shape({ x: 254, y: 1290, skx: 30 })), [25.13, 1240, 482.87, 1340]);
  });

  test("shear follows the scale and comes before the Z turn", () => {
    // libass: 365, 867, 715, 1053.
    expectBox(boxOf(shape({ x: 540, y: 960, skx: 30, sx: 0.6, sy: 1.4, rz: -20 })), [365.32, 867, 714.68, 1053]);
  });

  test("a Y turn brings one side toward the camera and sends the other away", () => {
    expectBox(boxOf(shape({ x: 540, y: 960, ry: 35 })), [287.22, 882.85, 661.19, 1037.15]);
    expectBox(boxOf(shape({ x: 540, y: 960, ry: -35 })), [418.81, 882.85, 792.78, 1037.15]);
    // At the left safe edge: the near side reaches the canvas edge (libass inks from x 0; the old box began at 54).
    expectBox(boxOf(shape({ x: 254, y: 1290, ry: 35 })), [1.22, 1212.85, 375.19, 1367.15]);
  });

  test("an X turn foreshortens the height and widens the near edge", () => {
    // libass: 320, 922, 760, 1005 and 308, 931, 772, 982.
    expectBox(boxOf(shape({ x: 540, y: 960, rx: 35 })), [320.71, 922.35, 759.29, 1004.91]);
    expectBox(boxOf(shape({ x: 540, y: 960, rx: -60 })), [309.37, 931.17, 770.63, 982.07]);
  });

  test("turns combine with scale, Z turn, shear, an origin and a stroke", () => {
    expectBox(boxOf(shape({ x: 540, y: 960, ry: 35, sx: 1.3, sy: 0.8, rz: 15 })), [143.27, 776.21, 686.71, 1034.41]);
    expectBox(boxOf(shape({ x: 540, y: 960, skx: -30, ry: 25 }, { origin: { dx: -150, dy: 30 } })), [479.38, 879.6, 777.23, 981.73]);
    expectBox(boxOf(shape({ x: 540, y: 960, ry: -35 }, { stroke: { widthPx: 12, colour: "#FFFFFF" } })), [416.15, 872.16, 804.68, 1047.84]);
  });

  test("the sampler reads the turn and shear tracks as pieceBounds does", () => {
    const piece: ShapePiece = {
      ...shape({ x: 400 }),
      track: { x: [[0, 400]], y: [[0, 900], [600, 1000]], ry: [[0, 0], [300, 40], [700, -20]], skx: [[100, 0], [500, 25]], rx: [[400, 0], [900, 30]] },
    };
    const sampler = pieceBoundsSampler(piece, fakeMeasure);
    for (let t = 0; t < 1000; t += 7) {
      const box = sampler.at(t);
      expect(box).toEqual(pieceBounds(piece, t, fakeMeasure));
      // A turning piece's box is not steady while its turn moves.
      if (t > 0 && t < 900) expect(sampler.steadyUntil).toBeLessThanOrEqual(t);
    }
  });
});
