import { describe, expect, test } from "bun:test";
import { buildCreditDays } from "./credit-days";

describe("buildCreditDays", () => {
  test("zero-fills every day, floors each day's seconds and ignores rows outside", () => {
    expect(
      buildCreditDays(
        ["2026-12-20", "2026-12-21", "2026-12-22"],
        [
          { day: "2026-12-19", seconds: 600 },
          { day: "2026-12-20", seconds: 59 },
          { day: "2026-12-22", seconds: 179 },
        ],
      ),
    ).toEqual({
      days: [
        { date: "2026-12-20", used: 0 },
        { date: "2026-12-21", used: 0 },
        { date: "2026-12-22", used: 2 },
      ],
    });
  });
});
