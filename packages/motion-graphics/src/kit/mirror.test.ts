import { describe, expect, test } from "bun:test";
import { type Measure, type Piece, pieceBounds } from "@narriflow/caption-scene";
import { imageSlotOf, markImageSlot } from "./avatar";
import { mirrorPieces } from "./mirror";

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.5 * sizePx, inkTop: -0.7 * sizePx, inkBottom: 0.2 * sizePx, ascent: sizePx, descent: 0.3 * sizePx });

const text: Piece = {
  id: "line",
  kind: "text",
  z: 1,
  fromMs: 0,
  toMs: 1000,
  track: { x: [[0, 100], [500, 140, "outQuint"]], y: [[0, 300]], sx: [[0, 0.5], [500, 1]], sy: [[0, 0.5], [500, 1]] },
  origin: { dx: 10, dy: -4 },
  text: "Maya",
  face: "Inter",
  sizePx: 40,
  letterSpacingEm: 0,
  fill: "#000000",
  anchor: "baseline-left",
};
const plate: Piece = {
  id: "plate",
  kind: "shape",
  z: 0,
  fromMs: 0,
  toMs: 1000,
  track: { x: [[0, 0]], y: [[0, 0]], rz: [[0, -5], [400, 0]] },
  path: [["M", 80, 250], ["L", 300, 250], ["C", 320, 250, 320, 330, 300, 330], ["L", 80, 330], ["Z"]],
  fill: { colour: "#FFFFFF" },
  clip: { x1: [[0, 80], [400, 320]], y1: [[0, 240]], x2: [[0, 80], [400, 320]], y2: [[0, 340]] },
};

describe("mirrorPieces", () => {
  test("reflects every piece's painted box about the axis at every instant", () => {
    const axis = 540;
    const mirrored = mirrorPieces([text, plate], axis, measure);
    for (const t of [0, 120, 250, 499, 700]) {
      [text, plate].forEach((piece, index) => {
        const box = pieceBounds(piece, t, measure);
        const flipped = pieceBounds(mirrored[index]!, t, measure);
        if (!box || !flipped) {
          expect(flipped).toBe(box);
          return;
        }
        expect(flipped.x1).toBeCloseTo(2 * axis - box.x2, 6);
        expect(flipped.x2).toBeCloseTo(2 * axis - box.x1, 6);
        expect(flipped.y1).toBeCloseTo(box.y1, 6);
        expect(flipped.y2).toBeCloseTo(box.y2, 6);
      });
    }
  });

  test("text keeps its reading order and turns are reversed", () => {
    const [line, shape] = mirrorPieces([text, plate], 540, measure) as [Extract<Piece, { kind: "text" }>, Extract<Piece, { kind: "shape" }>];
    expect(line.text).toBe("Maya");
    expect(line.anchor).toBe("baseline-left");
    expect(shape.track.rz?.map(([t, value]) => [t, value + 0])).toEqual([[0, 5], [400, 0]]);
  });

  test("an image slot's pieces stay drawn through the slot API", () => {
    const [line, disc] = mirrorPieces([text, ...markImageSlot([{ ...plate }], "avatar")], 540, measure);
    expect(imageSlotOf(line!)).toBeNull();
    expect(imageSlotOf(disc!)).toBe("avatar");
  });
});
