import { z } from "zod";
import { pricingTierSchema } from "../pricing";

/** The platform metrics windows (`platform-metrics.ts`). */
export const ADMIN_METRIC_WINDOWS = ["1h", "24h", "7d", "30d"] as const;
export type AdminMetricWindow = (typeof ADMIN_METRIC_WINDOWS)[number];

/** How far back the daily charts go, in UTC days that end today. */
export const ADMIN_SERIES_RANGES = ["30d", "90d", "365d"] as const;
export type AdminSeriesRange = (typeof ADMIN_SERIES_RANGES)[number];
export const ADMIN_SERIES_RANGE_DAYS: Readonly<Record<AdminSeriesRange, number>> = { "30d": 30, "90d": 90, "365d": 365 };

export const ADMIN_WORKSPACE_COST_DAYS = 30;

const metricWindow = z.enum(ADMIN_METRIC_WINDOWS);
const range = z.enum(ADMIN_SERIES_RANGES);

export const adminMetricsOverviewQuery = z.strictObject({ window: metricWindow.default("7d") });
export const adminMetricsSeriesQuery = z.strictObject({ range: range.default("30d") });

/** The URL state of the two dashboard pages. */
export const adminOverviewSearch = z.object({ window: metricWindow.default("7d"), range: range.default("30d") });
export const ADMIN_REVENUE_WINDOWS = ["24h", "7d", "30d"] as const;
export const adminRevenueSearch = z.object({ window: z.enum(ADMIN_REVENUE_WINDOWS).default("30d"), range: range.default("30d") });

const subscriptionChanges = z.object({ new: z.number(), upgraded: z.number(), downgraded: z.number(), cancelled: z.number() });

/** Estimates: revenue is list price, cost is metered use at list rates. */
const period = z.object({
  /** Sections whose source rows are partly past retention, as `platform-metrics.ts` names them. */
  incomplete: z.array(z.string()),
  signups: z.number(),
  activeWorkspaces: z.number(),
  generationSuccessRate: z.number().nullable(),
  renderSuccessRate: z.number().nullable(),
  subscriptions: subscriptionChanges,
  churnRate: z.number().nullable(),
  cost: z.object({
    modalUsd: z.number(),
    transcriptionUsd: z.number(),
    sharedUsd: z.number(),
    totalUsd: z.number(),
    revenueUsd: z.number(),
    marginUsd: z.number(),
    unattributedUsd: z.number(),
    clipsRendered: z.number(),
    perClipUsd: z.number().nullable(),
  }),
});
export type AdminMetricsPeriod = z.infer<typeof period>;

export const adminMetricsOverviewSchema = z.object({
  window: metricWindow,
  generatedAt: z.string(),
  from: z.string(),
  to: z.string(),
  /** Estimated list-price MRR now, and at the window's start. */
  mrr: z.object({ totalUsd: z.number(), atStartUsd: z.number(), paying: z.number(), payingAtStart: z.number() }),
  current: period,
  previous: period,
  /** Most frequent first. */
  failures: z.array(z.object({ kind: z.string(), code: z.string(), count: z.number() })),
  /** True when a provider invoice scales the cost estimate. */
  costScaledToInvoices: z.boolean(),
  plans: z.array(
    z.object({
      tier: pricingTierSchema,
      paying: z.number(),
      mrrUsd: z.number(),
      revenueUsd: z.number(),
      costUsd: z.number(),
      marginUsd: z.number(),
      churnRate: z.number().nullable(),
      subscriptions: subscriptionChanges,
    }),
  ),
  worstWorkspaces: z.array(
    z.object({
      workspaceId: z.string(),
      name: z.string().nullable(),
      tier: z.string(),
      revenueUsd: z.number(),
      costUsd: z.number(),
      marginUsd: z.number(),
    }),
  ),
});
export type AdminMetricsOverview = z.infer<typeof adminMetricsOverviewSchema>;

export const adminMetricsDaySchema = z.object({
  /** UTC, `YYYY-MM-DD`. The last one is today so far. */
  date: z.string(),
  signups: z.number(),
  workspaces: z.number(),
  newSubscribers: z.number(),
  upgraded: z.number(),
  downgraded: z.number(),
  lostSubscribers: z.number(),
  /** At the end of the day, or now for today. */
  mrrUsd: z.number(),
  creditsUsed: z.number(),
  computeUsd: z.number(),
  transcriptionUsd: z.number(),
});
export type AdminMetricsDay = z.infer<typeof adminMetricsDaySchema>;

export const adminMetricsSeriesSchema = z.object({ range, days: z.array(adminMetricsDaySchema) });
export type AdminMetricsSeries = z.infer<typeof adminMetricsSeriesSchema>;

export const adminAttentionItemSchema = z.object({
  /** An operational alert key, or one of the account checks. The browser maps it to a list. */
  key: z.string(),
  severity: z.enum(["critical", "warning"]),
  area: z.enum(["operations", "billing", "refunds"]),
  summary: z.string(),
});
export type AdminAttentionItem = z.infer<typeof adminAttentionItemSchema>;

export const adminAttentionSchema = z.object({ items: z.array(adminAttentionItemSchema) });
export type AdminAttention = z.infer<typeof adminAttentionSchema>;

export const adminWorkspaceCostSchema = z.object({
  /** Compute and transcription only: shared invoices and AI model use are not split by Workspace. */
  computeUsd: z.number(),
  transcriptionUsd: z.number(),
  costUsd: z.number(),
  /** The Workspace's list price today, for the same number of days. Zero unless it pays. */
  revenueUsd: z.number(),
  marginUsd: z.number(),
});
export type AdminWorkspaceCost = z.infer<typeof adminWorkspaceCostSchema>;
