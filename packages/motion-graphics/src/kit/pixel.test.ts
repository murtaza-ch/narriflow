import { describe, expect, test } from "bun:test";
import type { PathCmd } from "@narriflow/caption-scene";
import { pixelGridSize, pixelPaths } from "./pixel";

/** The rectangles of a compound path of `M L L L Z` subpaths, in cells. */
function rects(path: readonly PathCmd[], cell: number): [number, number, number, number][] {
  const out: [number, number, number, number][] = [];
  for (let at = 0; at < path.length; at += 5) {
    const [m, , l2] = [path[at]!, path[at + 1]!, path[at + 2]!];
    expect(path[at + 4]).toEqual(["Z"]);
    if (m[0] !== "M" || l2[0] !== "L") throw new Error("not a rectangle");
    out.push([m[1] / cell, m[2] / cell, l2[1] / cell, l2[2] / cell]);
  }
  return out;
}

/** Each colour's cells, from the rectangles. */
function cells(layers: ReturnType<typeof pixelPaths>, cell: number): Record<number, string[]> {
  return Object.fromEntries(
    layers.map((layer) => [
      layer.colour,
      rects(layer.path, cell)
        .flatMap(([x1, y1, x2, y2]) => Array.from({ length: (x2 - x1) * (y2 - y1) }, (_, index) => `${x1 + (index % (x2 - x1))},${y1 + Math.floor(index / (x2 - x1))}`))
        .sort(),
    ]),
  );
}

describe("pixelPaths", () => {
  const heart = [
    ".11.11.",
    "1221221",
    "1222221",
    ".12221.",
    "..121..",
    "...1...",
  ];

  test("one compound path per colour, ascending, covering exactly that colour's cells", () => {
    const layers = pixelPaths(heart, 10);
    expect(layers.map((layer) => layer.colour)).toEqual([1, 2]);
    const expected: Record<number, string[]> = { 1: [], 2: [] };
    for (const [y, row] of heart.entries()) for (const [x, char] of [...row].entries()) if (char !== ".") expected[Number(char)]!.push(`${x},${y}`);
    expect(cells(layers, 10)).toEqual({ 1: expected[1]!.sort(), 2: expected[2]!.sort() });
  });

  test("same-colour cells merge into runs and identical runs below into one rectangle; nothing overlaps", () => {
    const block = pixelPaths(["333", "333", "3.3"], 4);
    expect(rects(block[0]!.path, 4)).toEqual([[0, 0, 3, 2], [0, 2, 1, 3], [2, 2, 3, 3]]);
    for (const layer of pixelPaths(heart, 1)) {
      const list = rects(layer.path, 1);
      for (const [i, a] of list.entries()) for (const b of list.slice(i + 1)) expect(a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]).toBe(false);
    }
  });

  test("every vertex is a whole number of cells from the top-left corner", () => {
    for (const layer of pixelPaths(heart, 7.5)) for (const command of layer.path) if (command[0] !== "Z") expect(Number.isInteger(command[1] / 7.5) && Number.isInteger(command[2] / 7.5)).toBe(true);
    expect(pixelGridSize(heart)).toEqual({ columns: 7, rows: 6 });
  });

  test("spaces are empty; anything but a digit or an empty mark is refused, as is a cell that is not positive", () => {
    expect(pixelPaths(["1 1"], 1).map((layer) => rects(layer.path, 1))).toEqual([[[0, 0, 1, 1], [2, 0, 3, 1]]]);
    expect(() => pixelPaths(["1x"], 1)).toThrow(/column 1/);
    expect(() => pixelPaths(["1"], 0)).toThrow(RangeError);
    expect(pixelPaths(["...", ""], 3)).toEqual([]);
  });
});
