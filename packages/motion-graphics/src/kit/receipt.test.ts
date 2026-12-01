import { describe, expect, test } from "bun:test";
import { receiptPath } from "./receipt";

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
});
