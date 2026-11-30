import { describe, expect, test } from "bun:test";
import { evaluatePiece, type Measure, type Piece } from "@narriflow/caption-scene";
import { avatar } from "./avatar";
import { slotImagePiece } from "./image";
import { moveTrack, pop } from "./motion";
import { imageOverdrawAt } from "./stacking";
import { graphicFace } from "./text";

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.5 * sizePx, inkTop: -0.7 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1 * sizePx, descent: 0.3 * sizePx });
const upload = { kind: "visual_asset" as const, id: "00000000-0000-4000-8000-000000000001", fingerprint: "ab".repeat(32) };
const window = { key: "avatar", mask: "circle" as const, x: 300, y: 400, width: 80, height: 80, source: upload };

describe("image slots", () => {
  const track = moveTrack({ x: 300, y: 400 }, { move: pop(0.4), beat: { startMs: 0, durMs: 400 } });

  test("an upload draws one image piece on the placeholder's track and z; nothing uploaded draws the placeholder", () => {
    const options = { id: "avatar", z: 4, fromMs: 0, toMs: 3000, x: 300, y: 400, diameter: 80, name: "Alex Rivera", slot: "avatar", fill: "#3366FF", ink: "#FFFFFF", font: graphicFace("Inter", "bold"), track };
    const placeholder = avatar({ ...options, image: null }, measure).pieces;
    expect(placeholder.map((piece) => piece.kind)).toEqual(["shape", "text"]);
    const uploaded = avatar({ ...options, image: upload }, measure).pieces;
    expect(uploaded).toHaveLength(1);
    const image = uploaded[0]!;
    if (image.kind !== "image") throw new Error("not an image");
    expect({ z: image.z, slot: image.slot, source: image.source, mask: image.mask, width: image.width }).toEqual({ z: 4, slot: "avatar", source: { id: upload.id, fingerprint: upload.fingerprint }, mask: "circle", width: 80 });
    // It moves exactly as the disc it replaces.
    for (const t of [0, 120, 250, 400, 2000]) {
      const disc = evaluatePiece(placeholder[0]!, t);
      const pose = evaluatePiece(image, t);
      expect([pose.x, pose.y, pose.sx, pose.sy, pose.o]).toEqual([disc.x, disc.y, disc.sx, disc.sy, disc.o]);
    }
  });

  test("no upload: no image piece", () => {
    expect(slotImagePiece({ ...window, source: null }, { id: "a", z: 0, fromMs: 0, toMs: 1000, track })).toBeNull();
  });

  test("an image only moves, scales uniformly and fades", () => {
    const base = { id: "a", z: 0, fromMs: 0, toMs: 1000 };
    expect(() => slotImagePiece(window, { ...base, track: { ...track, rz: [[0, 15]] } })).toThrow("cannot animate rz");
    expect(() => slotImagePiece(window, { ...base, track: { ...track, sy: [[0, 2]] } })).toThrow("scales uniformly");
    expect(() => slotImagePiece(window, { ...base, track: { x: [[0, 1]], blur: [[0, 3]] } })).toThrow("cannot animate blur");
  });
});

describe("images topmost (imageOverdrawAt)", () => {
  const image = slotImagePiece(window, { id: "img", z: 2, fromMs: 0, toMs: 1000, track: { x: [[0, 300]], y: [[0, 400]] } })!;
  const square = (id: string, z: number, x: number): Piece => ({ id, kind: "shape", z, fromMs: 0, toMs: 1000, track: { x: [[0, x]], y: [[0, 400]] }, path: [["M", -30, -30], ["L", 30, -30], ["L", 30, 30], ["L", -30, 30], ["Z"]], fill: { colour: "#000000" } });

  test("a piece under the image, or beside it above, complies", () => {
    expect(imageOverdrawAt([square("card", 0, 300), image, square("text", 3, 500)], 500, measure)).toBeNull();
  });

  test("a later piece over the image is refused (the export composites the image over it)", () => {
    expect(imageOverdrawAt([image, square("badge", 3, 320)], 500, measure)).toContain("badge fill paints over the image");
    // Equal z: the paint plan puts an image on sub-layer 7, over that z's fills (5) and strokes (6), whatever the array
    // order, and the export composites it over every vector layer: both paint the image on top, so this complies.
    expect(imageOverdrawAt([image, square("badge", 2, 320)], 500, measure)).toBeNull();
    expect(imageOverdrawAt([square("under", 2, 320), image], 500, measure)).toBeNull();
  });

  test("real paint-layer keys decide: an equal-z stroke stays under the image, a higher-z stroke over it is refused", () => {
    const ring = (z: number): Piece => ({
      id: `ring-${z}`, kind: "shape", z, fromMs: 0, toMs: 1000, track: { x: [[0, 300]], y: [[0, 400]] },
      // Its stroke band runs along the image's edge (the image window is 80 x 80 on the same centre).
      path: [["M", -40, -40], ["L", 40, -40], ["L", 40, 40], ["L", -40, 40], ["Z"]], stroke: { widthPx: 24, colour: "#FFFFFF" },
    });
    // Same z, later in the array: its stroke (sub 6) is still under the image (sub 7).
    expect(imageOverdrawAt([image, ring(2)], 500, measure)).toBeNull();
    // A higher z paints over the image in the Studio, while the export composites the image over it.
    expect(imageOverdrawAt([image, ring(3)], 500, measure)).toContain("ring-3 stroke paints over the image");
  });
});

describe("mirrored image slots", () => {
  test("a right-to-left layout moves an upload to the mirrored place without drawing it backwards, and keeps its slot", async () => {
    const { mirrorPieces } = await import("./mirror");
    const { imageSlotOf, markImageSlot } = await import("./avatar");
    const image = slotImagePiece(window, { id: "img", z: 2, fromMs: 0, toMs: 1000, track: { x: [[0, 300], [400, 320, "out"]], y: [[0, 400]], o: [[0, 0], [300, 1]] } })!;
    const [mirrored] = mirrorPieces(markImageSlot([{ ...image, origin: { dx: 10, dy: 4 } }], "avatar"), 540, measure);
    if (mirrored?.kind !== "image") throw new Error("not an image");
    expect(mirrored.track.x).toEqual([[0, 780], [400, 760, "out"]]);
    expect(mirrored.origin).toEqual({ dx: -10, dy: 4 });
    expect([mirrored.source, mirrored.mask, mirrored.width, mirrored.track.o]).toEqual([image.source, image.mask, image.width, image.track.o]);
    expect(imageSlotOf(mirrored)).toBe("avatar");
  });
});
