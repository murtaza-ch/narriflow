import { describe, expect, test } from "bun:test";
import { avatarTile } from "./avatar-tile";
import { cornerFlagPath, receiptPath } from "./receipt";
import { graphicFace } from "./text";

const measure = (text: string, _face: string, sizePx: number) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const points = (path: ReturnType<typeof receiptPath>) => path.flatMap((command) => (command[0] === "Z" ? [] : command[0] === "C" ? [[command[5], command[6]]] : [[command[1], command[2]]]));

describe("receipt edges", () => {
  test("a receipt is one closed outline inside its box, its teeth touching the bottom edge", () => {
    const path = receiptPath(400, 200, 20, 40, 10);
    expect(path.filter((command) => command[0] === "M")).toHaveLength(1);
    expect(path.at(-1)).toEqual(["Z"]);
    for (const [x, y] of points(path)) {
      expect(Math.abs(x!)).toBeLessThanOrEqual(200 + 1e-9);
      expect(Math.abs(y!)).toBeLessThanOrEqual(100 + 1e-9);
    }
    const tips = points(path).filter(([, y]) => Math.abs(y! - 100) < 1e-9);
    expect(tips).toHaveLength(10);
  });

  test("a corner flag stays inside the card's top-right corner", () => {
    for (const [x, y] of points(cornerFlagPath(400, 200, 20, 80))) {
      expect(x!).toBeGreaterThanOrEqual(200 - 80 - 1e-9);
      expect(x!).toBeLessThanOrEqual(200 + 1e-9);
      expect(y!).toBeLessThanOrEqual(-100 + 80 + 1e-9);
      expect(y!).toBeGreaterThanOrEqual(-100 - 1e-9);
    }
  });
});

describe("avatar tiles", () => {
  const base = { id: "a", z: 4, fromMs: 0, toMs: 1000, x: 50, y: 60, size: 80, radius: 18, slot: "avatar", fill: "#3B82F6", ink: "#FFFFFF", font: graphicFace("Inter", "bold"), track: { x: [[0, 50]], y: [[0, 60]] } } as const;

  test("no upload: a rounded tile with the name's initials, or a person glyph", () => {
    const named = avatarTile({ ...base, name: "Jordan Lee", image: null }, measure);
    expect(named.pieces.map((piece) => piece.kind)).toEqual(["shape", "text"]);
    expect(named.pieces[1]!.kind === "text" && named.pieces[1]!.text).toBe("JL");
    expect(named.slot.mask).toEqual({ radius: 18 });
    expect(avatarTile({ ...base, name: "", image: null }, measure).pieces.map((piece) => piece.id)).toEqual(["a", "a:glyph"]);
  });

  test("an upload draws one image in the rounded window", () => {
    const { pieces } = avatarTile({ ...base, name: "Jordan Lee", image: { kind: "visual_asset", id: "00000000-0000-4000-8000-000000000001", fingerprint: "ab".repeat(32) } }, measure);
    expect(pieces).toHaveLength(1);
    expect(pieces[0]!.kind === "image" && pieces[0]!.mask).toEqual({ radius: 18 });
  });
});
