import { describe, expect, test } from "bun:test";
import {
  fromUtcField,
  describeChange,
  describePointChange,
  formatAge,
  formatDay,
  formatInstant,
  formatMoney,
  formatRelative,
  formatUtc,
  formatWhen,
} from "./format";

describe("money", () => {
  test("reads the smallest unit of each currency", () => {
    expect(formatMoney(2950)).toBe("$29.50");
    expect(formatMoney(-5, "usd")).toBe("-$0.05");
    expect(formatMoney(2900, "jpy")).toBe("¥2,900");
  });

  test("drops the cents of a round amount, except in a billing record", () => {
    expect(formatMoney(12700)).toBe("$127");
    expect(formatMoney(0)).toBe("$0");
    expect(formatMoney(12700, "usd", { exact: true })).toBe("$127.00");
    expect(formatMoney(123456700)).toBe("$1,234,567");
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
    expect(describeChange(100_001, 100_000)).toEqual({ direction: "flat", label: "No change" });
  });

  test("keeps the direction right when the baseline is negative", () => {
    expect(describeChange(-50, -100)).toEqual({ direction: "up", label: "+50%" });
  });
});

describe("change of a rate", () => {
  test("is in percentage points, and flat when it rounds to zero", () => {
    expect(describePointChange(0.95, 0.9)).toEqual({ direction: "up", label: "+5.0 pts" });
    expect(describePointChange(0.9, 0.95)).toEqual({ direction: "down", label: "-5.0 pts" });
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

describe("dates", () => {
  const now = new Date("2026-12-22T12:00:00Z");

  test("name the year only when it is not this one", () => {
    expect(formatDay(new Date("2026-12-02T23:30:00Z"), now)).toBe("Dec 2");
    expect(formatDay(new Date("2027-01-01T00:00:00Z"), now)).toBe("Jan 1, 2027");
    expect(formatUtc(new Date("2026-12-02T00:05:00Z"), now)).toBe("Dec 2, 00:05 UTC");
    expect(formatUtc(new Date("2025-03-01T14:05:00Z"), now)).toBe("Mar 1, 2025, 14:05 UTC");
    expect(formatInstant(new Date("2026-12-02T14:05:09Z"))).toBe("Dec 2, 2026, 14:05:09 UTC");
  });

  test("are relative only within a day", () => {
    expect(formatWhen(new Date("2026-12-22T09:00:00Z"), { now })).toBe("3 hours ago");
    expect(formatWhen(new Date("2026-12-23T11:00:00Z"), { now })).toBe("in 23 hours");
    expect(formatWhen(new Date("2026-12-21T12:00:00Z"), { now })).toBe("Dec 21");
    expect(formatWhen(new Date("2026-12-21T12:00:00Z"), { now, withTime: true })).toBe("Dec 21, 12:00 UTC");
    expect(formatWhen(new Date("2026-12-22T11:59:00Z"), { now, absolute: true, withTime: true })).toBe("Dec 22, 11:59 UTC");
  });

  test("measure an age in the unit that reads at a glance", () => {
    const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
    expect(formatAge(ago(0), now)).toBe("now");
    expect(formatAge(ago(119), now)).toBe("119 min");
    expect(formatAge(ago(120), now)).toBe("2 h");
    expect(formatAge(ago(48 * 60), now)).toBe("2 d");
    expect(formatAge(ago(-5), now)).toBe("now");
  });
});

test("a datetime field is read as UTC, with or without seconds", () => {
  expect(fromUtcField("2026-12-30T14:00")).toBe("2026-12-30T14:00:00.000Z");
  expect(fromUtcField("2026-12-30T14:00:05")).toBe("2026-12-30T14:00:05.000Z");
  expect(fromUtcField("122026-12-30T14:00")).toBeNull();
  expect(fromUtcField("")).toBeNull();
});
