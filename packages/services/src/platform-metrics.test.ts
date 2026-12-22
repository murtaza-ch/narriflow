import { describe, expect, test } from "bun:test";
import { Prisma } from "@prisma/client";
import { BUSINESS_ADDITIONAL_SEAT_PRICE_CENTS, PLAN_CATALOG } from "@narriflow/validators";
import { modalUsdPerSecond, TRANSCRIPTION_USD_PER_HOUR } from "./operating-cost-rates";
import {
  buildCost, classifyTierChange, missingPriceInputs, costScales, incompleteSections, latestInvoices, metricWindows, monthlyRevenueUsd, monthWindow, PURGEABLE_SECTIONS, readMonthUsage, readMrrHistory, readMrrRows, readPlatformMetrics, runningCounts,
  readWindowRows, type CostRow, type PlanRow,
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
    expect(incompleteSections(current, end)).toEqual([...PURGEABLE_SECTIONS]);
    expect(incompleteSections(previous, end)).toEqual([...PURGEABLE_SECTIONS, "imports", "generations", "exports", "activeWorkspaces", "social", "activation", "lostJobs", "costAttribution"]);
  });
  test("the Free Project purge spares a day against the day before, but not a week", () => {
    const day = metricWindows("24h", end), week = metricWindows("7d", end);
    expect([...incompleteSections(day.current, end), ...incompleteSections(day.previous, end)]).toEqual([]);
    expect(incompleteSections(week.current, end)).toEqual([...PURGEABLE_SECTIONS]);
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
    expect(monthlyRevenueUsd({ tier: "creator", interval: "monthly", workspaces: 2, seats: 0, unknownSeats: 0 })).toBe(30);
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
  const plans: PlanRow[] = [{ startTier: "pro", startStatus: "active", endTier: "pro", endStatus: "active", interval: "monthly", workspaces: 1, seats: 0, unknownSeats: 0 }];

  test("compute and audio cost by Workspace, shared invoices split per clip, and the worst margin first", () => {
    const cost = buildCost({ window, plans, scales: [], invoices: latestInvoices([{ provider: "neon", month: "2026-11", usd: 30 }]), rows: [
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
    expect(cost.revenueUsd).toBeCloseTo(29 * 7 / 30.4375, 2);
    // Unattributed cost counts: the overall margin is all revenue less all cost.
    expect(cost.marginUsd).toBeCloseTo(29 * 7 / 30.4375 - (cost.modalUsd + cost.transcriptionUsd + cost.sharedUsd), 1);
  });

  test("with no renders, shared spend still comes off the overall margin", () => {
    const cost = buildCost({ window, plans, scales: [], invoices: latestInvoices([{ provider: "neon", month: "2026-11", usd: 300 }]), rows: [] });
    expect(cost.clipsRendered).toBe(0);
    expect(cost.byPlan.pro!.costUsd).toBe(0);
    expect(cost.unattributedUsd).toBeCloseTo(70, 2);
    expect(cost.marginUsd).toBeCloseTo(29 * 7 / 30.4375 - 70, 2);
  });

  test("revenue is the plan at the window's start: a Workspace paid then but not now still earns, a new one does not yet", () => {
    const cost = buildCost({ window, scales: [], invoices: new Map(), rows: [], plans: [
      { startTier: "creator", startStatus: "active", endTier: "free", endStatus: "active", interval: "monthly", workspaces: 1, seats: 0, unknownSeats: 0 },
      { startTier: "free", startStatus: "active", endTier: "pro", endStatus: "active", interval: "monthly", workspaces: 1, seats: 0, unknownSeats: 0 },
      { startTier: "pro", startStatus: "restricted", endTier: "pro", endStatus: "active", interval: "monthly", workspaces: 1, seats: 0, unknownSeats: 0 },
    ] });
    expect(cost.byPlan.creator).toMatchObject({ workspaces: 1 });
    expect(cost.byPlan.pro).toMatchObject({ workspaces: 0, revenueUsd: 0 });
    expect(cost.revenueUsd).toBeCloseTo(15 * 7 / 30.4375, 2);
  });

  test("a scale multiplies its provider's estimate, and no clips leaves shared cost unattributed", () => {
    const base = buildCost({ window, plans, scales: [], invoices: new Map(), rows: [row({ item: "render_group", amount: 100_000 })] });
    const scaled = buildCost({ window, plans, invoices: latestInvoices([{ provider: "r2", month: "2026-11", usd: 3 }]),
      scales: [{ provider: "modal", month: "2026-11", invoiceUsd: 1, estimateUsd: 0.5, factor: 2 }], rows: [row({ item: "render_group", amount: 100_000 })] });
    expect(scaled.modalUsd).toBeCloseTo(base.modalUsd * 2, 1);
    expect(scaled.unattributedUsd).toBeCloseTo(scaled.sharedUsd, 2);
    expect(scaled.costPerClipUsd.total).toBeNull();
  });
});

describe("cost reads", () => {
  const sql = async (read: (database: never) => Promise<unknown>) => {
    const texts: string[] = [];
    await read({ $queryRaw: async (query: Prisma.Sql) => { texts.push(query.text); return []; } } as never);
    return texts;
  };
  test("only attempts that ran on Modal are billed as Modal, so a laptop fetch of the same function is not", async () => {
    const window = metricWindows("24h", end).current;
    const cost = (await sql(database => readWindowRows(database, window))).find(text => text.includes("metric:cost"))!;
    const month = (await sql(database => readMonthUsage(database, window)))[0]!;
    for (const text of [cost, month]) {
      expect(text).toContain(`JOIN "ExecutionDispatch" dispatch ON dispatch.id = run."dispatchId"`);
      expect(text).toContain(`dispatch.kind = 'modal_execution'`);
    }
  });
  test("a thumbnail frame's compute is billed to its Workspace", async () => {
    const cost = (await sql(database => readWindowRows(database, metricWindows("24h", end).current))).find(text => text.includes("metric:cost"))!;
    expect(cost).toContain(`LEFT JOIN "ThumbnailFrameOperation" thumbnail ON attempt."subjectKind" = $`);
    expect(cost).toContain(`thumbnail."projectId")`);
  });
});

describe("window reads", () => {
  const texts = async () => {
    const seen: string[] = [];
    await readWindowRows({ $queryRaw: async (query: Prisma.Sql) => { seen.push(query.text); return []; } } as never, metricWindows("24h", end).current);
    return (marker: string) => seen.find(text => text.includes(`metric:${marker}`))!;
  };
  test("activation follows each signup for its first 24 hours, in Workspaces it owns", async () => {
    const activation = (await texts())("activation");
    expect(activation).toContain(`person."createdAt" >= ($1::timestamp) - interval '24 hours' AND person."createdAt" < ($2::timestamp) - interval '24 hours'`);
    expect(activation).toContain(`event."createdAt" < person."createdAt" + interval '24 hours'`);
    expect(activation).toContain(`workspace."ownerUserId" = person.id`);
    expect(activation).not.toContain("WorkspaceMember");
  });
  test("a Workspace closed in the window was active at its start and closed at its end", async () => {
    const plans = (await texts())("plans");
    expect(plans).toContain(`WHEN workspace."closedAt" <= `);
    expect(plans).toContain(`COALESCE(NULLIF(NULLIF(COALESCE(plan_start.status, workspace.status::text), 'closed'), 'suspended'), 'active')`);
  });
  test("a complimentary plan is in no revenue or paid count", async () => {
    const read = await texts();
    for (const marker of ["plans", "cost"]) {
      expect(read(marker)).toContain(`ELSE provider_start."providerStatus" END) = 'trialing' THEN 'trialing'`);
    }
    // Both sides of a change: the plan it leaves and the plan it moves to.
    expect(read("subscriptions")).toContain(`WHEN past."providerStatus" = 'trialing' THEN 'free'`);
    expect(read("subscriptions")).toContain(`WHEN moved."providerStatus" = 'trialing' THEN 'free'`);
    const current: string[] = [];
    const database = { $queryRaw: async (query: Prisma.Sql) => { current.push(query.text); return []; } } as never;
    await readMrrRows(database);
    await readMrrHistory(database, [end]);
    expect(current[0]).toContain(`account."providerStatus" IS DISTINCT FROM 'trialing'`);
    expect(current[1]).toContain(`state.provider IS DISTINCT FROM 'trialing'`);
  });
  test("a suspended Workspace is still billed, so it stays in revenue and paid counts", async () => {
    const read = await texts();
    for (const marker of ["plans", "cost"]) expect(read(marker)).not.toContain(`workspace."suspendedAt"`);
    const current: string[] = [];
    const database = { $queryRaw: async (query: Prisma.Sql) => { current.push(query.text); return []; } } as never;
    await readMrrRows(database);
    await readMrrHistory(database, [end]);
    expect(current[0]).toContain(`workspace.status IN ('active', 'suspended')`);
    expect(current[1]).not.toContain(`workspace."suspendedAt"`);
  });
  test("revenue history adds up who joined and left each plan before every instant", () => {
    const change = (point: number, tier: string, workspaces: number, seats = 0) => ({ point, tier, interval: "month", workspaces, seats });
    expect(runningCounts([change(2, "pro", -1, -3), change(0, "pro", 2, 3), change(1, "creator", 1), change(3, "creator", -1)], 4)).toEqual([
      change(0, "pro", 2, 3),
      change(1, "pro", 2, 3), change(1, "creator", 1),
      change(2, "pro", 1), change(2, "creator", 1),
      change(3, "pro", 1),
    ]);
  });
  test("published posts are grouped one row per post", async () => {
    expect((await texts())("social_successes")).toContain("GROUP BY 1, 2");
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
    timing: [{ count: 30, p50: 20, p90: 60, deadLettered: 1, publishDelays: [{ seconds: 42, direct: true, manual: false }, { seconds: 7200, direct: false, manual: false }] }],
    time_to_clips: [{ count: 9, p50: 300, p90: 900, uncertain: 0 }],
    activation: [{ signups: 4, firstClips: 3, firstExport: 1 }],
    plans: [
      { startTier: "creator", startStatus: "active", endTier: "creator", endStatus: "active", interval: "monthly", workspaces: 3, seats: 0, unknownSeats: 0 },
      { startTier: "creator", startStatus: "active", endTier: "free", endStatus: "active", interval: "monthly", workspaces: 1, seats: 0, unknownSeats: 0 },
      { startTier: "pro", startStatus: "active", endTier: "pro", endStatus: "restricted", interval: "annual", workspaces: 1, seats: 0, unknownSeats: 0 },
      { startTier: "free", startStatus: "active", endTier: "pro", endStatus: "active", interval: "monthly", workspaces: 2, seats: 0, unknownSeats: 0 },
    ],
    social_successes: [
      ...["y1", "y2", "y3"].map(post => ({ post, platform: "youtube", inbox: false, earlier: false })),
      { post: "t1", platform: "tiktok", inbox: true, earlier: false },
    ],
    ledger: [
      { type: "social_failed", platform: "youtube", count: 1 },
      { type: "social_needs_attention", platform: "youtube", count: 1 }, { type: "social_scheduled", platform: "tiktok", count: 2 },
      { type: "download_opened", platform: "", count: 7 }, { type: "dub_failed", platform: "", count: 1 }, { type: "image_succeeded", platform: "", count: 2 },
    ],
    failures: [{ kind: "render", code: "render_timeout", count: 2 }],
    attempts: [{ functionName: "render_group", count: 30, waitP50: 2, waitP90: 9, expired: 1 }],
    subscriptions: [{ previousTier: "free", nextTier: "creator", count: 2 }, { previousTier: "pro", nextTier: "free", count: 1 }],
    mrr: [{ tier: "creator", interval: "monthly", workspaces: 2, seats: 0, unknownSeats: 0 }],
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
    expect(current.social.byPlatform).toEqual({ youtube: { scheduled: 0, published: 3, sentToInbox: 0, failed: 1, needsAttention: 1 }, tiktok: { scheduled: 2, published: 1, sentToInbox: 1, failed: 0, needsAttention: 0 } });
    // The inbox delivery two hours late is published but not late: only the direct post is timed.
    expect(current.social.publishDelayP95Seconds).toBe(42);
    expect(current.activation).toEqual({ signups: 4, firstClips: 3, firstExport: 1, firstClipsShare: 0.75, firstExportShare: 0.25 });
    expect(current.churn).toEqual({ paidAtStart: 5, leftPaid: 2, rate: 0.4, byTier: { creator: { paidAtStart: 4, leftPaid: 1, rate: 0.25 }, pro: { paidAtStart: 1, leftPaid: 1, rate: 1 } } });
    expect(current.downloads).toBe(7);
    expect(current.dubs).toEqual({ completed: 0, failed: 1 });
    expect(current.generatedImages).toEqual({ completed: 2, failed: 0 });
    expect(current.lostJobs).toEqual({ deadLettered: 1, expiredAttempts: 1 });
    expect(current.queueWaitSeconds.render_group).toEqual({ count: 30, p50: 2, p90: 9 });
    expect(current.subscriptions).toMatchObject({ new: 2, cancelled: 1, byTier: { creator: { new: 2, upgraded: 0, downgraded: 0, cancelled: 0 }, pro: { new: 0, upgraded: 0, downgraded: 0, cancelled: 1 } } });
    expect(current.clipsSelected).toEqual({ total: 40, byTier: { pro: 40 }, bySourceType: { youtube: 40 } });
    expect(metrics.mrr).toEqual({ totalUsd: 30, byTier: { creator: { workspaces: 2, mrrUsd: 30 } } });
    expect(current.incomplete).toEqual([]);
    expect(JSON.parse(JSON.stringify(metrics))).toEqual(metrics);
  });

  test("a first result that retention may hide is left out of time to clips and marked incomplete", async () => {
    const { database } = fakeMetricsDatabase({ ...rows, time_to_clips: [{ count: 2, p50: 60, p90: 90, uncertain: 1 }] });
    const metrics = await readPlatformMetrics(database, { window: "24h", end, invoices: [] });
    expect(metrics.current.timeToClipsSeconds).toEqual({ count: 2, p50: 60, p90: 90 });
    expect(metrics.current.incomplete).toEqual(["timeToClips"]);
  });

  test("a post counts as published once, in the window of its first success", async () => {
    const published = async (social_successes: unknown[], failed = 0) => {
      const { database } = fakeMetricsDatabase({ ...rows, social_successes, ledger: failed ? [{ type: "social_failed", platform: "tiktok", count: failed }] : [] });
      const { current } = await readPlatformMetrics(database, { window: "24h", end, invoices: [] });
      return { tiktok: current.social.byPlatform.tiktok, rate: current.successRate.publish };
    };
    // Inbox delivery and going live in the same window: one post, one success, one failure beside it.
    expect(await published([{ post: "t1", platform: "tiktok", inbox: true, earlier: false }], 1)).toEqual({
      tiktok: { scheduled: 0, published: 1, sentToInbox: 1, failed: 1, needsAttention: 0 }, rate: 0.5 });
    // It went live the day after its inbox delivery: that day's success was already counted.
    expect(await published([{ post: "t1", platform: "tiktok", inbox: false, earlier: true }])).toEqual({ tiktok: undefined, rate: null });
  });

  test("a paid Workspace without a billing interval, or a Business one without seats, makes margin incomplete", async () => {
    const paid = { startTier: "creator", startStatus: "active", endTier: "creator", endStatus: "active", interval: "monthly", workspaces: 1, seats: 0, unknownSeats: 0 };
    expect(missingPriceInputs([paid])).toBe(false);
    expect(missingPriceInputs([{ ...paid, interval: null }])).toBe(true);
    expect(missingPriceInputs([{ ...paid, startTier: "business", unknownSeats: 1 }])).toBe(true);
    expect(missingPriceInputs([{ ...paid, startTier: "free", interval: null }])).toBe(false);
    const { database } = fakeMetricsDatabase({ ...rows, plans: [{ ...paid, interval: null }] });
    expect((await readPlatformMetrics(database, { window: "24h", end, invoices: [] })).current.incomplete).toEqual(["margin"]);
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
