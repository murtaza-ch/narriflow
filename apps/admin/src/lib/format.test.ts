import { describe, expect, test } from "bun:test";
import { describeChange, describePointChange, formatMoney, formatRelative } from "./format";

describe("money", () => {
  test("reads the smallest unit of each currency", () => {
    expect(formatMoney(2900)).toBe("$29.00");
    expect(formatMoney(-5, "usd")).toBe("-$0.05");
    expect(formatMoney(2900, "jpy")).toBe("¥2,900");
  });
});

describe("change against the previous period", () => {
  test("shows a signed percentage", () => {
    expect(describeChange(128, 104)).toEqual({ direction: "up", label: "+23%" });
    expect(describeChange(95, 100)).toEqual({ direction: "down", label: "-5.0%" });
  });

  test("has no percentage without a baseline", () => {
    expect(describeChange(5, 0)).toEqual({ direction: "up", label: "From zero" });
    expect(describeChange(0, 0)).toEqual({ direction: "flat", label: "No change" });
  });

  test("keeps the direction right when the baseline is negative", () => {
    expect(describeChange(-50, -100)).toEqual({ direction: "up", label: "+50%" });
  });
});

describe("change of a rate", () => {
  test("is in percentage points, and flat when it rounds to zero", () => {
    expect(describePointChange(0.95, 0.9)).toEqual({ direction: "up", label: "+5.0 pt" });
    expect(describePointChange(0.9, 0.95)).toEqual({ direction: "down", label: "-5.0 pt" });
    expect(describePointChange(0.9001, 0.9)).toEqual({ direction: "flat", label: "No change" });
  });
});

describe("relative time", () => {
  const now = new Date("2026-06-15T12:00:00Z");
  test("uses the largest unit that fits", () => {
    expect(formatRelative(new Date("2026-06-15T11:59:30Z"), now)).toBe("just now");
    expect(formatRelative(new Date("2026-06-12T12:00:00Z"), now)).toBe("3 days ago");
    expect(formatRelative(new Date("2026-06-15T14:00:00Z"), now)).toBe("in 2 hours");
  });
});
