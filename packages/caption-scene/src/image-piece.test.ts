import { describe, expect, test } from "bun:test";
import { evaluatePiece, type ImagePiece, imagePieceProblem, imageSourceKey, type Measure, pieceBounds, pieceBoundsSampler, sceneBoundsOver } from "./scene";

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

  test("the bounds sampler and sceneBoundsOver give pieceBounds' numbers for an image (uniform scale included)", () => {
    const moving: ImagePiece = { ...image, track: { ...image.track, x: [[0, 200], [300, 260, "out"], [700, 260], [1000, 230, "in"]], sx: [[0, 0.5], [500, 1.2, "outBack"], [800, 1]] } };
    const sampler = pieceBoundsSampler(moving, measure);
    const times = Array.from({ length: 121 }, (_, at) => at * (1000 / 120));
    for (const t of times) expect(sampler.at(t)).toEqual(pieceBounds(moving, t, measure));
    // The one scale applies to both axes.
    const box = sampler.at(400)!;
    const scale = evaluatePiece(moving, 400).sx;
    expect([box.x2 - box.x1, box.y2 - box.y1].map((v) => Math.round(v * 1000) / 1000)).toEqual([100 * scale, 60 * scale].map((v) => Math.round(v * 1000) / 1000));
    // Going back in time restarts the searches.
    expect(sampler.at(250)).toEqual(pieceBounds(moving, 250, measure));
    const union = times.map((t) => pieceBounds(moving, t, measure)).filter((box) => box !== null).reduce((a, b) => ({ x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1), x2: Math.max(a.x2, b.x2), y2: Math.max(a.y2, b.y2) }));
    expect(sceneBoundsOver([moving], times, measure)).toEqual(union);
  });
});
