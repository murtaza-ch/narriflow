import { describe, expect, test } from "bun:test";
import { ellipsePath, evaluatePiece, type Measure, pieceBounds } from "@narriflow/caption-scene";
import { decorativePhases, withHoldMotion } from "./hold-motion";
import { moveTrack, popOpaque, shrinkOpaque } from "./motion";
import { introSpan, outroSpan } from "./phases";
import { translucentStackAt } from "./stacking";
import { stickerPieces, translatePath } from "./sticker";

const measure: Measure = () => ({ advance: 0, inkTop: 0, inkBottom: 0, ascent: 0, descent: 0 });
const ph = decorativePhases(0, 4000);
const track = moveTrack({ x: 300, y: 400 }, { move: popOpaque(0.65), beat: introSpan(ph, 0, 1) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0, 1) });

function heart(offset = true) {
  return stickerPieces({
    id: "heart",
    z: 3,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track,
    silhouette: ellipsePath(0, 0, 110, 100),
    paper: "#FFFFFF",
    ...(offset ? { offset: { dx: 6, dy: 8, colour: "#25213A" } } : {}),
    layers: [
      { path: ellipsePath(0, 0, 90, 80), fill: "#BFA9FF" },
      { path: ellipsePath(-30, -20, 20, 16), fill: "#C8F45A", stroke: { widthPx: 6, colour: "#25213A" } },
    ],
  });
}

describe("stickerPieces", () => {
  test("offset, paper, then each layer, back to front, each on its own z, ids from the prefix", () => {
    const pieces = heart();
    expect(pieces.map((piece) => [piece.id, piece.z, piece.fill?.colour])).toEqual([
      ["heart:offset", 3, "#25213A"],
      ["heart:paper", 4, "#FFFFFF"],
      ["heart:0", 5, "#BFA9FF"],
      ["heart:1", 6, "#C8F45A"],
    ]);
    expect(pieces[3]!.stroke).toEqual({ widthPx: 6, colour: "#25213A" });
    expect(pieces[0]!.path).toEqual(translatePath(ellipsePath(0, 0, 110, 100), 6, 8));
    expect(heart(false).map((piece) => piece.id)).toEqual(["heart:paper", "heart:0", "heart:1"]);
  });

  test("one shared track: the drawing pops, rocks and shrinks as one, and never stacks translucency", () => {
    const pieces = withHoldMotion(heart(), { kind: "rock" }, ph);
    for (const t of [50, 200, ph.introEnd, ph.introEnd + 400, 3000, ph.outroStart + 100]) {
      const poses = pieces.map((piece) => ({ ...evaluatePiece(piece, t), colour: "" }));
      for (const pose of poses) expect(pose).toEqual(poses[0]!);
      // The paper always covers the art: the art's bounds sit inside the paper's.
      const paper = pieceBounds(pieces[1]!, t, measure)!;
      const art = pieceBounds(pieces[2]!, t, measure)!;
      expect(art.x1 >= paper.x1 && art.y1 >= paper.y1 && art.x2 <= paper.x2 && art.y2 <= paper.y2).toBe(true);
    }
    for (let t = 0; t < 4000; t += 1000 / 60) expect(translucentStackAt(pieces, t, measure)).toBeNull();
  });

  test("a track that fades is refused: overlapping layers may not fade together", () => {
    expect(() => stickerPieces({ id: "s", z: 0, fromMs: 0, toMs: 1000, track: { o: [[0, 0], [200, 1]] }, silhouette: ellipsePath(0, 0, 10), paper: "#FFFFFF", layers: [] })).toThrow(/never fades/);
  });
});
