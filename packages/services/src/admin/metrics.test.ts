import { describe, expect, test } from "bun:test";
import { PLAN_CATALOG } from "@narriflow/validators";
import { modalUsdPerSecond, TRANSCRIPTION_USD_PER_HOUR } from "../operating-cost-rates";
import { attentionItems, buildSeriesDays, type SeriesRows, utcDays, workspaceCost } from "./metrics";

const rows = (input: Partial<SeriesRows> = {}): SeriesRows => ({
  signups: [],
  workspaces: [],
  changes: [],
  mrr: [],
  credits: [],
  usage: [],
  scales: [],
  ...input,
});

describe("utcDays", () => {
  test("ends with today and crosses months in UTC", () => {
    expect(utcDays(new Date("2026-03-01T23:59:59.000Z"), 3)).toEqual(["2026-02-27", "2026-02-28", "2026-03-01"]);
  });
});

describe("buildSeriesDays", () => {
  const dates = ["2026-12-20", "2026-12-21", "2026-12-22"];

  test("zero-fills every day and ignores rows outside the range", () => {
    const days = buildSeriesDays(dates, rows({ signups: [{ day: "2026-12-21", amount: 4 }, { day: "2026-12-01", amount: 9 }] }));
    expect(days.map((day) => [day.date, day.signups, day.mrrUsd, day.computeUsd])).toEqual([
      ["2026-12-20", 0, 0, 0],
      ["2026-12-21", 4, 0, 0],
      ["2026-12-22", 0, 0, 0],
    ]);
  });

  test("names plan changes, prices each day's paying Workspaces and floors credits", () => {
    const [, middle, today] = buildSeriesDays(
      dates,
      rows({
        changes: [
          { day: "2026-12-21", previousTier: "free", nextTier: "pro", count: 2 },
          { day: "2026-12-21", previousTier: "pro", nextTier: "free", count: 1 },
          { day: "2026-12-21", previousTier: "creator", nextTier: "pro", count: 3 },
        ],
        mrr: [
          { point: 1, tier: "pro", interval: "monthly", workspaces: 2, seats: 0 },
          { point: 2, tier: "pro", interval: "annual", workspaces: 1, seats: 0 },
        ],
        credits: [{ day: "2026-12-22", amount: 179 }],
        usage: [
          { day: "2026-12-22", item: "render_group", amount: 10_000 },
          { day: "2026-12-22", item: "transcription", amount: 36_000 },
        ],
      }),
    );
    expect(middle).toMatchObject({ newSubscribers: 2, lostSubscribers: 1, upgraded: 3, downgraded: 0 });
    expect(middle!.mrrUsd).toBe((2 * PLAN_CATALOG.pro.monthlyPriceCents) / 100);
    expect(today!.mrrUsd).toBeCloseTo(PLAN_CATALOG.pro.annualPriceCents / 1200, 2);
    expect(today!.creditsUsed).toBe(2);
    expect(today!.computeUsd).toBeCloseTo(10_000 * modalUsdPerSecond("render_group"), 2);
    expect(today!.transcriptionUsd).toBeCloseTo(10 * TRANSCRIPTION_USD_PER_HOUR, 2);
  });
});

describe("workspaceCost", () => {
  const plan = { tier: "pro", status: "active", interval: "monthly", providerStatus: "active", seats: 0 };
  const usage = [
    { item: "render_group", amount: 100_000 },
    { item: "transcription", amount: 3600 },
    { item: "clip", amount: 5 },
  ];

  test("sets 30 days of list price against metered use, and a rendered clip is not use", () => {
    const cost = workspaceCost(plan, usage);
    expect(cost.computeUsd).toBeCloseTo(100_000 * modalUsdPerSecond("render_group"), 2);
    expect(cost.transcriptionUsd).toBeCloseTo(TRANSCRIPTION_USD_PER_HOUR, 2);
    expect(cost.revenueUsd).toBeCloseTo(((PLAN_CATALOG.pro.monthlyPriceCents / 100) * 30) / 30.4375, 2);
    expect(cost.marginUsd).toBeCloseTo(cost.revenueUsd - cost.costUsd, 1);
  });

  test("a complimentary, restricted or free Workspace earns nothing", () => {
    for (const facts of [{ providerStatus: "trialing" }, { status: "restricted" }, { tier: "free" }]) {
      const cost = workspaceCost({ ...plan, ...facts }, usage);
      expect(cost.revenueUsd).toBe(0);
      expect(cost.marginUsd).toBe(-cost.costUsd);
    }
  });
});

describe("attentionItems", () => {
  const none = { billingAccounts: 0, posts: 0, sourceRefunds: 0, mediaJobs: 0 };

  test("lists only what has something to show, critical first", () => {
    expect(attentionItems([], none)).toEqual([]);
    const items = attentionItems([{ key: "render_queue_stuck", severity: "critical", summary: "A render has waited" }], {
      ...none,
      billingAccounts: 1,
      posts: 2,
    });
    expect(items.map((item) => [item.key, item.summary])).toEqual([
      ["render_queue_stuck", "A render has waited"],
      ["billing_attention", "1 workspace needs billing attention"],
      ["posts_need_attention", "2 posts need attention"],
    ]);
  });
});
