import { describe, expect, test } from "bun:test";
import { contrastRatio } from "./color-contrast";

describe("contrast ratio", () => {
  test("matches the WCAG reference values in either order", () => {
    expect(contrastRatio("#FFFFFF", "#000000")).toBeCloseTo(21);
    expect(contrastRatio("#000000", "#FFFFFF")).toBeCloseTo(21);
    expect(contrastRatio("#777777", "#FFFFFF")).toBeCloseTo(4.48, 2);
    expect(contrastRatio("#00FF88", "#FFFFFF")).toBeLessThan(3);
  });
});
