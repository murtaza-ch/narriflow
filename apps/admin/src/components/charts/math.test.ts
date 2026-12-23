import { describe, expect, test } from "bun:test";
import {
  bucketDays,
  closingOf,
  dateTicks,
  isFlat,
  labelsByMonth,
  rangeLabel,
  runningTotal,
  share,
  splitRange,
  sumOf,
  valueTicks,
} from "./math";

/** `count` days that end on 2026-12-22, each with one signup. */
function days(count: number) {
  const end = Date.UTC(2026, 11, 22);
  return Array.from({ length: count }, (_, index) => ({
    date: new Date(end - (count - 1 - index) * 86_400_000).toISOString().slice(0, 10),
    signups: 1,
    mrr: index,
  }));
}

describe("bucketDays", () => {
  test("keeps one point per day up to a quarter", () => {
    const buckets = bucketDays(days(90));
    expect(buckets).toHaveLength(90);
    expect(buckets.map((bucket) => bucket.partial).filter(Boolean)).toHaveLength(1);
    expect(buckets.at(-1)).toMatchObject({ from: "2026-12-22", to: "2026-12-22", partial: true });
  });

  test("groups a year into weeks that end today, losing no day", () => {
    const year = days(365);
    const buckets = bucketDays(year);
    expect(buckets).toHaveLength(53);
    expect(sumOf(buckets, (bucket) => bucket.days.length)).toBe(365);
    // The one day over is a bucket of its own, never an eight day week.
    expect(buckets[0]).toMatchObject({ from: "2025-12-23", to: "2025-12-23", short: true });
    expect(buckets.filter((bucket) => bucket.short)).toHaveLength(1);
    expect(buckets.at(-1)).toMatchObject({ from: "2026-12-16", to: "2026-12-22", partial: true });
    expect(sumOf(buckets, (bucket) => sumOf(bucket.days, (day) => day.signups))).toBe(365);
    // A balance takes the week's closing value, never a sum.
    expect(closingOf(buckets.at(-1)!.days, (day) => day.mrr)).toBe(364);
  });
});

describe("splitRange", () => {
  test("cuts the previous equal range from a longer series", () => {
    const { current, previous } = splitRange(days(90), 30);
    expect(current[0]?.date).toBe("2026-11-23");
    expect(previous?.[0]?.date).toBe("2026-10-24");
    expect(previous?.at(-1)?.date).toBe("2026-11-22");
  });

  test("has no previous range when the series is not long enough", () => {
    expect(splitRange(days(365), 365).previous).toBeNull();
    expect(splitRange(days(59), 30).previous).toBeNull();
    expect(splitRange(days(60), 30).previous).toHaveLength(30);
  });
});

describe("valueTicks", () => {
  test("never cuts a count into fractions", () => {
    expect(valueTicks([0, 1], true)).toEqual([0, 1]);
    expect(valueTicks([2, 1], true)).toEqual([0, 1, 2]);
    expect(valueTicks([3], true)).toEqual([0, 1, 2, 3]);
    expect(valueTicks([9], true)).toEqual([0, 5, 10]);
    expect(valueTicks([23], true)).toEqual([0, 10, 20, 30]);
  });

  test("keeps zero under a flat line and above falling bars", () => {
    expect(valueTicks([127, 127], false)).toEqual([0, 50, 100, 150]);
    expect(valueTicks([3, -2], true)).toEqual([-2, 0, 2, 4]);
    expect(valueTicks([], false)).toEqual([0, 1]);
  });

  test("steps money evenly without floating point noise", () => {
    expect(valueTicks([0.33], false)).toEqual([0, 0.1, 0.2, 0.3, 0.4]);
  });
});

describe("dateTicks", () => {
  const dates = (length: number, narrow = false) => dateTicks(bucketDays(days(length)), narrow);

  test("labels Mondays for a month, fewer on a phone", () => {
    expect(dates(30)).toEqual(["2026-11-23", "2026-11-30", "2026-12-07", "2026-12-14", "2026-12-21"]);
    expect(dates(30, true)).toEqual(["2026-11-23", "2026-12-07", "2026-12-21"]);
  });

  test("labels the 1st and 15th for a quarter", () => {
    expect(dates(90)).toEqual(["2026-10-01", "2026-10-15", "2026-11-01", "2026-11-15", "2026-12-01", "2026-12-15"]);
    expect(dates(90, true)).toEqual(["2026-10-01", "2026-11-01", "2026-12-01"]);
  });

  test("labels every other month start for a year", () => {
    const ticks = dates(365);
    expect(ticks).toHaveLength(6);
    for (const key of ticks) expect(Number(key.slice(8))).toBeGreaterThanOrEqual(1);
    expect(dates(365, true).length).toBeLessThanOrEqual(3);
  });

  test("labels month starts when a quarter is drawn by week", () => {
    const weeks = bucketDays(days(90), 31);
    expect(weeks).toHaveLength(13);
    // The weeks that hold Oct 1, Nov 1 and Dec 1.
    expect(dateTicks(weeks, false)).toEqual(["2026-09-30", "2026-10-28", "2026-11-25"]);
  });

  test("labels each of a few weeks by its first day", () => {
    const weeks = bucketDays(days(30), 0);
    expect(labelsByMonth(weeks)).toBe(false);
    expect(dateTicks(weeks, true)).toEqual(weeks.map((bucket) => bucket.key));
    expect(labelsByMonth(bucketDays(days(90), 31))).toBe(true);
  });

  test("labels every day of a week", () => {
    expect(dates(7)).toHaveLength(7);
  });
});

test("rangeLabel adds the year only when it is not this one", () => {
  const now = new Date("2026-12-22T10:00:00.000Z");
  expect(rangeLabel({ from: "2026-01-05", to: "2026-01-05" }, now)).toBe("Jan 5");
  expect(rangeLabel({ from: "2025-12-31", to: "2025-12-31" }, now)).toBe("Dec 31, 2025");
  expect(rangeLabel({ from: "2026-12-16", to: "2026-12-22" }, now)).toBe("Dec 16 – Dec 22");
});

test("share stays between 0 and 1", () => {
  expect(share(1, 4)).toBe(0.25);
  expect(share(1, 0)).toBe(0);
  expect(share(9, 4)).toBe(1);
  expect(share(-1, 4)).toBe(0);
});

test("isFlat is about a line that never moves off a value above zero", () => {
  expect(isFlat([127, 127, 127])).toBe(true);
  expect(isFlat([0, 0, 0])).toBe(false);
  expect(isFlat([1, 2])).toBe(false);
});

test("runningTotal accumulates", () => {
  expect(runningTotal([1, -1, 2, 0])).toEqual([1, 0, 2, 2]);
});
