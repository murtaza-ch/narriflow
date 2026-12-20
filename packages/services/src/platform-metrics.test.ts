import { describe, expect, test } from "bun:test";
import type { Prisma } from "@prisma/client";
import { BUSINESS_ADDITIONAL_SEAT_PRICE_CENTS, PLAN_CATALOG } from "@narriflow/validators";
import { modalUsdPerSecond, TRANSCRIPTION_USD_PER_HOUR } from "./operating-cost-rates";
import {
  buildCost, classifyTierChange, costScales, incompleteSections, latestInvoices, metricWindows, monthlyRevenueUsd, monthWindow, readPlatformMetrics,
  type CostRow, type MrrRow,
} from "./platform-metrics";

const DAY = 24 * 60 * 60_000;
const end = new Date("2026-12-20T00:00:00.000Z");

/** Answers each query by its `metric:` marker, and records which ran. */
function fakeMetricsDatabase(rows: Record<string, unknown[]>) {
  const markers: string[] = [];
  const database = { $queryRaw: async (sql: Prisma.Sql) => {
    const marker = /metric:([a-z_]+)/.exec(sql.text)?.[1] ?? "unknown";
    markers.push(marker);
    return rows[marker] ?? [];
  } } as never;
  return { database, markers };
}

describe("windows", () => {
  test("each window is compared with the one of the same length before it", () => {
    const { current, previous } = metricWindows("7d", end);
    expect(current).toEqual({ from: new Date(end.getTime() - 7 * DAY), to: end });
    expect(previous).toEqual({ from: new Date(end.getTime() - 14 * DAY), to: current.from });
  });
  test("a window that starts past retention names the sections it cannot fully see", () => {
    const { current, previous } = metricWindows("30d", end);
    expect(incompleteSections(current, end)).toEqual([]);
    expect(incompleteSections(previous, end)).toEqual(["imports", "generations", "exports", "activeWorkspaces", "timeToClips", "lostJobs", "costAttribution"]);
  });
});

describe("plans", () => {
  test("tier changes are named as the tracking plan names them", () => {
    expect(classifyTierChange("free", "pro")).toBe("new");
    expect(classifyTierChange("creator", "business")).toBe("upgraded");
    expect(classifyTierChange("business", "creator")).toBe("downgraded");
    expect(classifyTierChange("pro", "free")).toBe("cancelled");
    expect(classifyTierChange("pro", "pro")).toBeNull();
    expect(classifyTierChange("legacy", "pro")).toBeNull();
  });
  test("revenue uses list prices: monthly, annual over twelve, and Business seats", () => {
    expect(monthlyRevenueUsd({ tier: "creator", interval: "monthly", workspaces: 2, seats: 0 })).toBe(30);
    expect(monthlyRevenueUsd({ tier: "free", interval: null, workspaces: 9, seats: 3 })).toBe(0);
    expect(monthlyRevenueUsd({ tier: "business", interval: "monthly", workspaces: 1, seats: 2 })).toBe(59);
    expect(monthlyRevenueUsd({ tier: "business", interval: "annual", workspaces: 1, seats: 1 })).toBeCloseTo((PLAN_CATALOG.business.annualPriceCents + BUSINESS_ADDITIONAL_SEAT_PRICE_CENTS.annual) / 1200);
  });
});

describe("invoices", () => {
  test("the latest month per provider wins, and a month is a whole UTC calendar month", () => {
    const latest = latestInvoices([{ provider: "modal", month: "2026-10", usd: 5 }, { provider: "modal", month: "2026-11", usd: 7 }, { provider: "neon", month: "2026-11", usd: 19 }]);
    expect(latest.get("modal")?.usd).toBe(7);
    expect(monthWindow("2026-12")).toEqual({ from: new Date("2026-12-01T00:00:00.000Z"), to: new Date("2027-01-01T00:00:00.000Z") });
    expect(monthWindow("2026-13")).toBeNull();
  });
  test("an invoice scales the estimate for its own month", () => {
    const seconds = 10_000;
    const usage = new Map([["2026-11", [{ item: "render_group", amount: seconds }, { item: "transcription", amount: 36_000 }]]]);
    const [modal, transcription] = costScales(usage, latestInvoices([{ provider: "modal", month: "2026-11", usd: 2 }, { provider: "transcription", month: "2026-11", usd: 4 }]));
    expect(modal?.factor).toBeCloseTo(2 / (seconds * modalUsdPerSecond("render_group")));
    expect(transcription?.factor).toBeCloseTo(4 / (10 * TRANSCRIPTION_USD_PER_HOUR));
  });
});

describe("buildCost", () => {
  const window = metricWindows("7d", end).current;
  const row = (input: Partial<CostRow> & Pick<CostRow, "item" | "amount">): CostRow => ({ workspaceId: "w-pro", tier: "pro", status: "active", interval: "monthly", seats: 0, ...input });
  const mrr: MrrRow[] = [{ tier: "pro", interval: "monthly", workspaces: 1, seats: 0 }];

  test("compute and audio cost by Workspace, shared invoices split per clip, and the worst margin first", () => {
    const cost = buildCost({ window, mrr, scales: [], invoices: latestInvoices([{ provider: "neon", month: "2026-11", usd: 30 }]), rows: [
      row({ item: "render_group", amount: 1000 }), row({ item: "transcription", amount: 3600 }), row({ item: "clip", amount: 3 }),
      row({ workspaceId: "w-free", tier: "free", item: "render_group", amount: 50_000 }), row({ workspaceId: "w-free", tier: "free", item: "clip", amount: 1 }),
      row({ workspaceId: null, tier: null, status: null, interval: null, item: "fetch_source", amount: 100 }),
    ] });
    const shared = 30 * 7 / 30;
    expect(cost.sharedUsd).toBeCloseTo(shared, 2);
    expect(cost.clipsRendered).toBe(4);
    expect(cost.transcriptionUsd).toBeCloseTo(TRANSCRIPTION_USD_PER_HOUR, 2);
    expect(cost.unattributedUsd).toBeCloseTo(100 * modalUsdPerSecond("fetch_source"), 2);
    expect(cost.worstWorkspaces.map(workspace => workspace.workspaceId)).toEqual(["w-free", "w-pro"]);
    const pro = cost.byPlan.pro!;
    expect(pro.revenueUsd).toBeCloseTo(29 * 7 / 30.4375, 2);
    expect(pro.costUsd).toBeCloseTo(1000 * modalUsdPerSecond("render_group") + TRANSCRIPTION_USD_PER_HOUR + shared * 3 / 4, 2);
    expect(cost.costPerClipUsd.total).toBeCloseTo(cost.totalUsd / 4, 2);
  });

  test("a scale multiplies its provider's estimate, and no clips leaves shared cost unattributed", () => {
    const base = buildCost({ window, mrr, scales: [], invoices: new Map(), rows: [row({ item: "render_group", amount: 100_000 })] });
    const scaled = buildCost({ window, mrr, invoices: latestInvoices([{ provider: "r2", month: "2026-11", usd: 3 }]),
      scales: [{ provider: "modal", month: "2026-11", invoiceUsd: 1, estimateUsd: 0.5, factor: 2 }], rows: [row({ item: "render_group", amount: 100_000 })] });
    expect(scaled.modalUsd).toBeCloseTo(base.modalUsd * 2, 1);
    expect(scaled.unattributedUsd).toBeCloseTo(scaled.sharedUsd, 2);
    expect(scaled.costPerClipUsd.total).toBeNull();
  });
});

describe("readPlatformMetrics", () => {
  const rows = {
    operations: [
      { kind: "generation", state: "completed", tier: "pro", sourceType: "youtube", count: 8 },
      { kind: "generation", state: "partial", tier: "free", sourceType: "upload", count: 1 },
      { kind: "generation", state: "failed", tier: "free", sourceType: "upload", count: 1 },
      { kind: "intake", state: "cancelled", tier: null, sourceType: null, count: 2 },
    ],
    creations: [{ source: "project", sourceType: "youtube", tier: "pro", count: 4 }, { source: "clip", sourceType: "youtube", tier: "pro", count: 40 }],
    people: [{ signups: 3, activeWorkspaces: 5, activeUsers: 6 }],
    renders: [{ tier: "pro", completed: 30, failed: 2 }],
    timing: [{ count: 30, p50: 20, p90: 60, deadLettered: 1, publishDelayP95Seconds: 42 }],
    time_to_clips: [{ count: 9, p50: 300, p90: 900 }],
    ledger: [
      { type: "social_posted", platform: "youtube", count: 4 }, { type: "social_failed", platform: "youtube", count: 1 }, { type: "social_scheduled", platform: "tiktok", count: 2 },
      { type: "download_opened", platform: "", count: 7 }, { type: "dub_failed", platform: "", count: 1 }, { type: "image_succeeded", platform: "", count: 2 },
    ],
    failures: [{ kind: "render", code: "render_timeout", count: 2 }],
    attempts: [{ functionName: "render_group", count: 30, waitP50: 2, waitP90: 9, expired: 1 }],
    subscriptions: [{ previousTier: "free", nextTier: "creator", count: 2 }, { previousTier: "pro", nextTier: "free", count: 1 }],
    mrr: [{ tier: "creator", interval: "monthly", workspaces: 2, seats: 0 }],
  };

  test("assembles every section from its rows", async () => {
    const { database } = fakeMetricsDatabase(rows);
    const metrics = await readPlatformMetrics(database, { window: "24h", end, invoices: [] });
    const current = metrics.current;
    expect(current.generations).toMatchObject({ completed: 8, partial: 1, failed: 1, cancelled: 0 });
    expect(current.generations.bySourceType.upload).toEqual({ completed: 0, partial: 1, failed: 1, cancelled: 0 });
    expect(current.imports.bySourceType.none?.cancelled).toBe(2);
    expect(current.successRate.generation).toBeCloseTo(0.9);
    expect(current.successRate.import).toBeNull();
    expect(current.successRate.publish).toBeCloseTo(0.8);
    expect(current.social.byPlatform).toEqual({ youtube: { scheduled: 0, published: 4, failed: 1 }, tiktok: { scheduled: 2, published: 0, failed: 0 } });
    expect(current.social.publishDelayP95Seconds).toBe(42);
    expect(current.downloads).toBe(7);
    expect(current.dubs).toEqual({ completed: 0, failed: 1 });
    expect(current.generatedImages).toEqual({ completed: 2, failed: 0 });
    expect(current.lostJobs).toEqual({ deadLettered: 1, expiredAttempts: 1 });
    expect(current.queueWaitSeconds.render_group).toEqual({ count: 30, p50: 2, p90: 9 });
    expect(current.subscriptions).toMatchObject({ new: 2, cancelled: 1, byTier: { creator: { new: 2, upgraded: 0, downgraded: 0, cancelled: 0 }, pro: { new: 0, upgraded: 0, downgraded: 0, cancelled: 1 } } });
    expect(current.clipsSelected).toEqual({ total: 40, byTier: { pro: 40 }, bySourceType: { youtube: 40 } });
    expect(metrics.mrr).toEqual({ totalUsd: 30, byTier: { creator: { workspaces: 2, mrrUsd: 30 } } });
    expect(JSON.parse(JSON.stringify(metrics))).toEqual(metrics);
  });

  test("an invoice month is read once, and only while its attempts are retained", async () => {
    const recent = fakeMetricsDatabase(rows);
    await readPlatformMetrics(recent.database, { window: "1h", end, invoices: [{ provider: "modal", month: "2026-11", usd: 9 }, { provider: "transcription", month: "2026-11", usd: 2 }] });
    expect(recent.markers.filter(marker => marker === "invoice_month")).toHaveLength(1);
    const old = fakeMetricsDatabase(rows);
    await readPlatformMetrics(old.database, { window: "1h", end, invoices: [{ provider: "modal", month: "2026-01", usd: 9 }] });
    expect(old.markers).not.toContain("invoice_month");
  });
});
