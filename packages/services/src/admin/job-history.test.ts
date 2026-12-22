import { describe, expect, test } from "bun:test";
import { buildJobHistory } from "./job-history";

const NOW = new Date("2026-12-22T12:30:00.000Z");
const empty = { completed: 0, failed: 0, other: 0 };

describe("buildJobHistory", () => {
  test("24h is 24 whole hours that end with the current one, across midnight", () => {
    const { buckets } = buildJobHistory("imports", "24h", NOW, [
      { bucket: "2026-12-21T12", status: "failed", count: 9 },
      { bucket: "2026-12-21T13", status: "failed", count: 1 },
      { bucket: "2026-12-22T00", status: "completed", count: 2 },
      { bucket: "2026-12-22T12", status: "running", count: 3 },
    ]);
    expect(buckets).toHaveLength(24);
    expect(buckets[0]).toEqual({ ...empty, at: "2026-12-21T13:00:00.000Z", failed: 1 });
    expect(buckets[11]).toEqual({ ...empty, at: "2026-12-22T00:00:00.000Z", completed: 2 });
    expect(buckets[23]).toEqual({ ...empty, at: "2026-12-22T12:00:00.000Z", other: 3 });
    expect(buckets.reduce((total, bucket) => total + bucket.failed, 0)).toBe(1);
  });

  test("days are UTC, end with today and are all present", () => {
    const { buckets } = buildJobHistory("renders", "7d", NOW, []);
    expect(buckets.map((bucket) => bucket.at)).toEqual(
      [16, 17, 18, 19, 20, 21, 22].map((day) => `2026-12-${day}T00:00:00.000Z`),
    );
    expect(buckets.every((bucket) => bucket.completed + bucket.failed + bucket.other === 0)).toBe(true);
    const month = buildJobHistory("renders", "30d", NOW, []).buckets;
    expect([month.length, month[0]!.at]).toEqual([30, "2026-11-23T00:00:00.000Z"]);
  });

  test("groups statuses as the list does: a post needing attention failed, a cancel is neither", () => {
    const bucket = "2026-12-22";
    const rows = ["failed", "needs_attention", "posted", "inbox_delivered", "scheduled", "cancelled"].map((status) => ({
      bucket,
      status,
      count: 1,
    }));
    expect(buildJobHistory("posts", "7d", NOW, rows).buckets[6]).toMatchObject({ completed: 2, failed: 2, other: 2 });
    const exports = buildJobHistory("exports", "7d", NOW, [
      { bucket, status: "ready", count: 2 },
      { bucket, status: "partial_ready", count: 1 },
      { bucket, status: "rendering", count: 4 },
    ]);
    expect(exports.buckets[6]).toMatchObject({ completed: 3, failed: 0, other: 4 });
  });
});
