import { describe, expect, test } from "bun:test";
import { evaluatePiece, type ImagePiece, imagePieceProblem, imageSourceKey, type Measure, pieceBounds } from "./scene";

const measure: Measure = () => ({ advance: 0, inkTop: 0, inkBottom: 0, ascent: 0, descent: 0 });
const image: ImagePiece = {
  id: "img",
  kind: "image",
  z: 0,
  fromMs: 0,
  toMs: 1000,
  slot: "avatar",
  source: { id: "asset", fingerprint: "ff" },
  width: 100,
  height: 60,
  mask: { radius: 8 },
  origin: { dx: 0, dy: 30 },
  track: { x: [[0, 200]], y: [[0, 300]], sx: [[0, 0.5], [500, 1]], o: [[0, 0], [500, 1]] },
};

describe("image pieces", () => {
  test("scale uniformly: the one scale is sx", () => {
    const pose = evaluatePiece(image, 250);
    expect(pose.sy).toBe(pose.sx);
    expect(pose.sx).toBeCloseTo(0.75);
    expect(pose.o).toBeCloseTo(0.5);
  });

  test("bounds: the window centred on the anchor, scaled about the pivot", () => {
    // At scale 1 the anchor sits 30 px above the pivot (origin dy 30): the window spans y 240..300.
    expect(pieceBounds(image, 600, measure)).toEqual({ x1: 150, y1: 240, x2: 250, y2: 300 });
    expect(pieceBounds(image, 0, measure)).toBeNull();
  });

  test("only x, y, sx and o may animate", () => {
    expect(imagePieceProblem(image)).toBeNull();
    expect(imagePieceProblem({ ...image, track: { ...image.track, rz: [[0, 5]] } })).toContain("animates rz");
    expect(imagePieceProblem({ ...image, track: { ...image.track, colour: [[0, "#FFFFFF"]] } })).toContain("animates colour");
    expect(imagePieceProblem({ ...image, width: 0 })).toContain("empty window");
    expect(imageSourceKey(image.source)).toBe("asset:ff");
  });
});
