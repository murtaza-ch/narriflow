import { describe, expect, test } from "bun:test";
import { pathBounds, type PathCmd } from "@narriflow/caption-scene";
import { outsetOutline, ribbonPath, roundedPolygonPath, signedArea2, smoothClosedPath, smoothPolyline, transformPath, windPolygon, wobble } from "./doodle-shape";

/** The end points of a path's commands (a rough polygon of it). */
const corners = (path: readonly PathCmd[]): [number, number][] => path.flatMap((command): [number, number][] => (command[0] === "Z" ? [] : command[0] === "C" ? [[command[5], command[6]]] : [[command[1], command[2]]]));

describe("doodle shapes", () => {
  test("every closed helper winds the same positive way, whichever way its points run", () => {
    const square = [[0, 0], [10, 0], [10, 10], [0, 10]] as const;
    const reversed = [...square].reverse();
    for (const path of [smoothClosedPath(square), smoothClosedPath(reversed), windPolygon(reversed), roundedPolygonPath(reversed, 3), ribbonPath([[0, 0], [20, 5]], 6), ribbonPath([[20, 5], [0, 0]], 6)]) {
      expect(signedArea2(corners(path))).toBeGreaterThan(0);
    }
  });

  test("a smooth outline passes through its points; a corner keeps its point sharp", () => {
    const path = smoothClosedPath([[0, -10, true], [10, 0], [0, 10], [-10, 0]]);
    expect(corners(path).map(([x, y]) => [Math.round(x), Math.round(y)])).toContainEqual([10, 0]);
    // The section leaving the corner starts its tangent on the corner itself.
    const first = path[1] as readonly ["C", number, number, number, number, number, number];
    expect([first[1], first[2]]).toEqual([0, -10]);
  });

  test("an outset grows the outline by its widths, the same for the same points", () => {
    const circle = Array.from({ length: 12 }, (_, i) => [50 * Math.cos((i * Math.PI) / 6), 50 * Math.sin((i * Math.PI) / 6)] as const);
    const grown = outsetOutline(circle, () => 6);
    for (const [x, y] of grown) expect(Math.hypot(x, y)).toBeCloseTo(56, 0);
    const widths = Array.from({ length: 12 }, (_, i) => wobble(4, 9, 3)(i));
    expect(widths.every((w) => w >= 4 && w <= 9)).toBe(true);
    expect(widths).toEqual(Array.from({ length: 12 }, (_, i) => wobble(4, 9, 3)(i)));
  });

  test("a ribbon is as wide as asked around its centreline; transforms rotate, move and scale", () => {
    const bounds = pathBounds(ribbonPath(smoothPolyline([[0, 0], [50, 0], [100, 0]]), 20));
    expect([bounds.x1, bounds.y1, bounds.x2, bounds.y2].map((v) => Math.round(v))).toEqual([0, -10, 100, 10]);
    expect(transformPath([["M", 10, 0]], { deg: 90, dx: 1, scale: 2 })[0]!.map((v) => (typeof v === "number" ? Math.round(v * 1e6) / 1e6 : v))).toEqual(["M", 2, 20]);
  });
});
