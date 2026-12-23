import { expect, test } from "bun:test";
import type { AdminMetricsDay } from "@narriflow/validators/admin/metrics";
import { chartPoints, describeDifference, flatCaption, GROWTH, growthFigures, isAllZero, plotBuckets } from "./growth";
import { formatUsd } from "./format";

/** `count` days that end on 2026-12-22, built by index. */
function series(count: number, write: (index: number) => Partial<AdminMetricsDay>): AdminMetricsDay[] {
  const end = Date.UTC(2026, 11, 22);
  return Array.from({ length: count }, (_, index) => ({
    date: new Date(end - (count - 1 - index) * 86_400_000).toISOString().slice(0, 10),
    signups: 0,
    workspaces: 0,
    newSubscribers: 0,
    upgraded: 0,
    downgraded: 0,
    lostSubscribers: 0,
    mrrUsd: 0,
    creditsUsed: 0,
    computeUsd: 0,
    transcriptionUsd: 0,
    ...write(index),
  }));
}

const figure = (days: AdminMetricsDay[], range: "30d" | "90d" | "365d", id: string) =>
  growthFigures(days, range).metrics.find((metric) => metric.id === id);

test("totals a flow and compares it with the range before", () => {
  // Two signups a day lately, one a day before that.
  const days = series(90, (index) => ({ signups: index >= 60 ? 2 : 1 }));
  expect(figure(days, "30d", "users")).toMatchObject({ total: 60, change: { direction: "up", label: "+100%" } });
});

test("takes a balance's closing value, and compares closing with closing", () => {
  const days = series(90, (index) => ({ mrrUsd: index >= 60 ? 150 : 100 }));
  expect(figure(days, "30d", "mrr")).toMatchObject({ total: 150, change: { direction: "up", label: "+50%" } });
});

test("nets lost subscribers against new ones, and compares by difference", () => {
  const days = series(90, (index) => (index === 89 ? { lostSubscribers: 2 } : index === 70 ? { newSubscribers: 1 } : index === 40 ? { newSubscribers: 3 } : {}));
  expect(figure(days, "30d", "subscribers")).toMatchObject({ total: -1, change: { direction: "down", label: "-4" } });
  expect(describeDifference(2, 2)).toEqual({ direction: "flat", label: "No change" });
});

test("has no change for a year, which has no year before it", () => {
  const days = series(365, () => ({ signups: 1 }));
  const { metrics, days: current } = growthFigures(days, "365d");
  const { unit, buckets } = plotBuckets("users", current);
  expect(metrics.every((metric) => metric.change === undefined)).toBe(true);
  expect(unit).toBe("week");
  expect(buckets).toHaveLength(53);
  expect(metrics.find((metric) => metric.id === "users")?.total).toBe(365);
});

test("draws subscriber movement by week past a month, or when days hold a change or two", () => {
  const busy = series(90, () => ({ newSubscribers: 3 }));
  expect(plotBuckets("subscribers", busy.slice(-30)).unit).toBe("day");
  expect(plotBuckets("subscribers", busy).unit).toBe("week");
  const quiet = series(30, () => ({ newSubscribers: 2, lostSubscribers: 1 }));
  expect(plotBuckets("subscribers", quiet).unit).toBe("week");
  expect(plotBuckets("users", quiet).unit).toBe("day");
});

test("says when a line is flat, and when there is nothing at all", () => {
  const flat = chartPoints(plotBuckets("mrr", series(30, () => ({ mrrUsd: 127 }))).buckets, GROWTH.mrr);
  expect(flatCaption(flat, formatUsd)).toBe("$127 throughout");
  expect(isAllZero(flat)).toBe(false);
  const none = chartPoints(plotBuckets("users", series(30, () => ({}))).buckets, GROWTH.users);
  expect(isAllZero(none)).toBe(true);
});
