/**
 * The Overview and Revenue pages. Definitions come from `platform-metrics.ts`
 * and `operational-health.ts`, so the dashboard, the Discord summary and the
 * alerts never disagree; this module only adds the daily series and shapes.
 */
import { PRICING_TIER_ORDER } from "@narriflow/validators";
import {
  ADMIN_SERIES_RANGE_DAYS,
  ADMIN_WORKSPACE_COST_DAYS,
  type AdminAttention,
  type AdminAttentionItem,
  type AdminMetricsDay,
  type AdminMetricsOverview,
  type AdminMetricsPeriod,
  type AdminMetricsSeries,
  type AdminMetricWindow,
  type AdminSeriesRange,
  type AdminWorkspaceCost,
} from "@narriflow/validators/admin/metrics";
import { Prisma } from "@prisma/client";
import { evaluateOperationalHealth, type OperationalAlert, readOperationalSnapshot } from "../operational-health";
import {
  buildMrr,
  classifyTierChange,
  type DailyUsageRow,
  type InvoiceScale,
  type MrrHistoryRow,
  type MrrMetrics,
  metricWindows,
  monthlyRevenueUsd,
  monthlyShare,
  type PlatformMetrics,
  paidPlanChanges,
  readCostScales,
  readDailyUsage,
  readMrrHistory,
  readPlatformMetrics,
  readWorkspaceUsage,
  sqlBounds,
  type UsageRow,
  usageUsd,
  type WindowMetrics,
} from "../platform-metrics";
import { database } from "./database";

const DAY_MS = 86_400_000;
const TOP_FAILURES = 10;

const cents = (usd: number) => Math.round(usd * 100) / 100;
const paying = (mrr: MrrMetrics) => Object.values(mrr.byTier).reduce((total, tier) => total + tier.workspaces, 0);

// ---------------------------------------------------------------------------
// One window against the one before it.

function period(metrics: WindowMetrics): AdminMetricsPeriod {
  const { new: added, upgraded, downgraded, cancelled } = metrics.subscriptions;
  const { cost } = metrics;
  return {
    incomplete: metrics.incomplete,
    signups: metrics.signups,
    activeWorkspaces: metrics.activeWorkspaces,
    generationSuccessRate: metrics.successRate.generation ?? null,
    renderSuccessRate: metrics.successRate.render ?? null,
    subscriptions: { new: added, upgraded, downgraded, cancelled },
    churnRate: metrics.churn.rate,
    cost: {
      modalUsd: cost.modalUsd,
      transcriptionUsd: cost.transcriptionUsd,
      sharedUsd: cost.sharedUsd,
      totalUsd: cost.totalUsd,
      revenueUsd: cost.revenueUsd,
      marginUsd: cost.marginUsd,
      unattributedUsd: cost.unattributedUsd,
      clipsRendered: cost.clipsRendered,
      perClipUsd: cost.costPerClipUsd.total,
    },
  };
}

export function overviewFrom(
  metrics: PlatformMetrics,
  atStart: MrrMetrics,
  names: ReadonlyMap<string, string>,
): AdminMetricsOverview {
  const { current, mrr } = metrics;
  return {
    window: metrics.window,
    generatedAt: metrics.generatedAt,
    from: current.from,
    to: current.to,
    mrr: { totalUsd: mrr.totalUsd, atStartUsd: atStart.totalUsd, paying: paying(mrr), payingAtStart: paying(atStart) },
    current: period(current),
    previous: period(metrics.previous),
    failures: [...current.failures]
      .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind) || a.code.localeCompare(b.code))
      .slice(0, TOP_FAILURES),
    costScaledToInvoices: current.cost.scaling.length > 0,
    plans: PRICING_TIER_ORDER.map((tier) => {
      const margin = current.cost.byPlan[tier];
      const changes = current.subscriptions.byTier[tier];
      return {
        tier,
        paying: mrr.byTier[tier]?.workspaces ?? 0,
        mrrUsd: mrr.byTier[tier]?.mrrUsd ?? 0,
        revenueUsd: margin?.revenueUsd ?? 0,
        costUsd: margin?.costUsd ?? 0,
        marginUsd: margin?.marginUsd ?? 0,
        churnRate: current.churn.byTier[tier]?.rate ?? null,
        subscriptions: {
          new: changes?.new ?? 0,
          upgraded: changes?.upgraded ?? 0,
          downgraded: changes?.downgraded ?? 0,
          cancelled: changes?.cancelled ?? 0,
        },
      };
    }),
    worstWorkspaces: current.cost.worstWorkspaces.map((row) => ({ ...row, name: names.get(row.workspaceId) ?? null })),
  };
}

export async function readAdminMetricsOverview(
  window: AdminMetricWindow,
  now: Date = new Date(),
): Promise<AdminMetricsOverview> {
  const prisma = database();
  const [metrics, atStart] = await Promise.all([
    readPlatformMetrics(prisma, { window, end: now }),
    readMrrHistory(prisma, [metricWindows(window, now).current.from]),
  ]);
  const workspaces = await prisma.workspace.findMany({
    where: { id: { in: metrics.current.cost.worstWorkspaces.map((row) => row.workspaceId) } },
    select: { id: true, name: true },
  });
  return overviewFrom(metrics, buildMrr(atStart), new Map(workspaces.map((row) => [row.id, row.name])));
}

// ---------------------------------------------------------------------------
// Daily series.

/** The UTC days that end with today, oldest first, as `YYYY-MM-DD`. */
export function utcDays(now: Date, count: number): string[] {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Array.from({ length: count }, (_, index) =>
    new Date(today - (count - 1 - index) * DAY_MS).toISOString().slice(0, 10),
  );
}

interface DayCount {
  day: string;
  amount: number;
}
interface DayChange {
  day: string;
  previousTier: string;
  nextTier: string;
  count: number;
}
export interface SeriesRows {
  signups: DayCount[];
  workspaces: DayCount[];
  changes: DayChange[];
  /** `point` is the day's index. */
  mrr: MrrHistoryRow[];
  /** Settled processing seconds. */
  credits: DayCount[];
  usage: DailyUsageRow[];
  scales: InvoiceScale[];
}

/** Every day appears, with zeros where its queries returned no row. */
export function buildSeriesDays(dates: readonly string[], rows: SeriesRows): AdminMetricsDay[] {
  const days = dates.map(
    (date): AdminMetricsDay => ({
      date,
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
    }),
  );
  const byDate = new Map(days.map((day) => [day.date, day]));
  const fill = (entries: DayCount[], write: (day: AdminMetricsDay, amount: number) => void) => {
    for (const entry of entries) {
      const day = byDate.get(entry.day);
      if (day) write(day, entry.amount);
    }
  };
  fill(rows.signups, (day, amount) => {
    day.signups = amount;
  });
  fill(rows.workspaces, (day, amount) => {
    day.workspaces = amount;
  });
  fill(rows.credits, (day, seconds) => {
    day.creditsUsed = Math.floor(seconds / 60);
  });
  const fields = { new: "newSubscribers", upgraded: "upgraded", downgraded: "downgraded", cancelled: "lostSubscribers" } as const;
  for (const row of rows.changes) {
    const day = byDate.get(row.day);
    const change = classifyTierChange(row.previousTier, row.nextTier);
    if (day && change) day[fields[change]] += row.count;
  }
  days.forEach((day, index) => {
    day.mrrUsd = buildMrr(rows.mrr.filter((row) => row.point === index)).totalUsd;
  });
  for (const row of rows.usage) {
    const day = byDate.get(row.day);
    if (!day) continue;
    const key = row.item === "transcription" ? "transcriptionUsd" : "computeUsd";
    day[key] += usageUsd(row.item, row.amount, rows.scales);
  }
  for (const day of days) {
    day.computeUsd = cents(day.computeUsd);
    day.transcriptionUsd = cents(day.transcriptionUsd);
  }
  return days;
}

/**
 * Settled credit debits of a window, as `settledAt` and `seconds`: imported videos, AI speech cleanups, dubs
 * and Repurpose requests, the same four ledgers `ProcessingUsage` sums. `updatedAt` is never before `settledAt`, a
 * cleanup or a Repurpose request only settles before its `expiresAt`, and a dub within 45 minutes of `createdAt`;
 * those are the indexed columns.
 */
export function settledDebits(bounds: ReturnType<typeof sqlBounds>, workspaceId?: string): Prisma.Sql {
  const owned = workspaceId ? Prisma.sql`"workspaceId" = ${workspaceId}::uuid AND` : Prisma.empty;
  const settled = Prisma.sql`"settledAt" >= ${bounds.from} AND "settledAt" < ${bounds.to}`;
  return Prisma.sql`SELECT "settledAt", "settledSeconds" AS seconds FROM "ProcessingUsageReservation"
      WHERE ${owned} state = 'settled' AND "updatedAt" >= ${bounds.from} AND ${settled}
    UNION ALL
    SELECT "settledAt", "debitSeconds" AS seconds FROM "SpeechCleanupAnalysis"
      WHERE ${owned} state = 'settled' AND "expiresAt" >= ${bounds.from} AND ${settled}
    UNION ALL
    SELECT "settledAt", "debitSeconds" AS seconds FROM "DubCreditDebit"
      WHERE ${owned} state = 'settled' AND "createdAt" >= ${bounds.from} - interval '1 day' AND ${settled}
    UNION ALL
    SELECT "settledAt", "debitSeconds" AS seconds FROM "ContentCreditDebit"
      WHERE ${owned} state = 'settled' AND "expiresAt" >= ${bounds.from} AND ${settled}`;
}

export async function readAdminMetricsSeries(
  range: AdminSeriesRange,
  now: Date = new Date(),
): Promise<AdminMetricsSeries> {
  const prisma = database();
  const dates = utcDays(now, ADMIN_SERIES_RANGE_DAYS[range]);
  const starts = dates.map((date) => Date.parse(`${date}T00:00:00.000Z`));
  const window = { from: new Date(starts[0] ?? now.getTime()), to: now };
  const bounds = sqlBounds(window);
  const inWindow = (column: string) =>
    Prisma.sql`${Prisma.raw(column)} >= ${bounds.from} AND ${Prisma.raw(column)} < ${bounds.to}`;
  const day = (column: string) => Prisma.sql`to_char(${Prisma.raw(column)}, 'YYYY-MM-DD')`;

  const [signups, workspaces, changes, mrr, credits, usage, scales] = await Promise.all([
    prisma.$queryRaw<DayCount[]>`SELECT ${day(`"createdAt"`)} AS day, COUNT(*)::int AS amount FROM "User"
      WHERE "deletedAt" IS NULL AND ${inWindow(`"createdAt"`)} GROUP BY 1`,
    prisma.$queryRaw<DayCount[]>`SELECT ${day(`"createdAt"`)} AS day, COUNT(*)::int AS amount FROM "Workspace"
      WHERE ${inWindow(`"createdAt"`)} GROUP BY 1`,
    prisma.$queryRaw<DayChange[]>`SELECT ${day(`"effectiveAt"`)} AS day, "previousTier", "nextTier", COUNT(*)::int AS count
      FROM (${paidPlanChanges(bounds)}) moved WHERE "previousTier" <> "nextTier" GROUP BY 1, 2, 3`,
    // The end of each day, and now for today.
    readMrrHistory(prisma, starts.map((start) => new Date(Math.min(start + DAY_MS, now.getTime())))),
    prisma.$queryRaw<DayCount[]>`SELECT ${day(`"settledAt"`)} AS day, COALESCE(SUM(seconds), 0)::double precision AS amount
      FROM (${settledDebits(bounds)}) debit GROUP BY 1`,
    readDailyUsage(prisma, window),
    readCostScales(prisma, now),
  ]);
  return { range, days: buildSeriesDays(dates, { signups, workspaces, changes, mrr, credits, usage, scales }) };
}

// ---------------------------------------------------------------------------
// Needs attention.

export interface AttentionCounts {
  billingAccounts: number;
  posts: number;
  sourceRefunds: number;
  mediaJobs: number;
}

const counted = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export function attentionItems(alerts: readonly OperationalAlert[], counts: AttentionCounts): AdminAttentionItem[] {
  const items: AdminAttentionItem[] = alerts.map(({ key, severity, summary }) => ({ key, severity, summary, area: "operations" }));
  const add = (count: number, key: string, area: AdminAttentionItem["area"], summary: string) => {
    if (count > 0) items.push({ key, area, severity: "warning", summary });
  };
  add(
    counts.billingAccounts,
    "billing_attention",
    "billing",
    counted(counts.billingAccounts, "workspace needs billing attention", "workspaces need billing attention"),
  );
  add(counts.posts, "posts_need_attention", "operations", counted(counts.posts, "post needs attention", "posts need attention"));
  add(counts.sourceRefunds, "source_refunds_open", "refunds", counted(counts.sourceRefunds, "source refund is open", "source refunds are open"));
  add(
    counts.mediaJobs,
    "media_outcome_unknown",
    "operations",
    counted(counts.mediaJobs, "image job has an unknown outcome", "image jobs have an unknown outcome"),
  );
  return items.sort((a, b) => Number(b.severity === "critical") - Number(a.severity === "critical"));
}

export async function readAdminAttention(now: Date = new Date()): Promise<AdminAttention> {
  const prisma = database();
  const [snapshot, billingAccounts, posts, sourceRefunds, mediaJobs] = await Promise.all([
    readOperationalSnapshot(prisma, now),
    prisma.workspaceBillingAccount.count({ where: { health: { in: ["payment_action_required", "attention_required"] } } }),
    prisma.socialPost.count({ where: { status: "needs_attention" } }),
    prisma.sourceRefundNeed.count({ where: { resolvedAt: null } }),
    prisma.generatedMediaJob.count({ where: { outcomeUnknown: true } }),
  ]);
  return {
    items: attentionItems(evaluateOperationalHealth(snapshot), { billingAccounts, posts, sourceRefunds, mediaJobs }),
  };
}

// ---------------------------------------------------------------------------
// One Workspace.

export interface WorkspacePlanFacts {
  tier: string;
  status: string;
  interval: string | null;
  providerStatus: string | null;
  seats: number;
}

/** Cost of the metered use against the same span of the list price it pays today. */
export function workspaceCost(
  plan: WorkspacePlanFacts,
  usage: readonly UsageRow[],
  scales: readonly InvoiceScale[] = [],
): AdminWorkspaceCost {
  let compute = 0;
  let transcription = 0;
  for (const row of usage) {
    const usd = usageUsd(row.item, row.amount, scales);
    if (row.item === "transcription") transcription += usd;
    else compute += usd;
  }
  const pays = plan.tier !== "free" && (plan.status === "active" || plan.status === "suspended") && plan.providerStatus !== "trialing";
  const revenue = pays
    ? monthlyRevenueUsd({ tier: plan.tier, interval: plan.interval, workspaces: 1, seats: plan.seats }) *
      monthlyShare(ADMIN_WORKSPACE_COST_DAYS * DAY_MS)
    : 0;
  return {
    computeUsd: cents(compute),
    transcriptionUsd: cents(transcription),
    costUsd: cents(compute + transcription),
    revenueUsd: cents(revenue),
    marginUsd: cents(revenue - compute - transcription),
  };
}

export async function readAdminWorkspaceCost(
  workspaceId: string,
  now: Date = new Date(),
): Promise<AdminWorkspaceCost | null> {
  const prisma = database();
  const row = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: {
      pricingTier: true,
      status: true,
      billingAccount: { select: { billingInterval: true, providerStatus: true, synchronizedAdditionalSeats: true } },
    },
  });
  if (!row) return null;
  const from = new Date(now.getTime() - ADMIN_WORKSPACE_COST_DAYS * DAY_MS);
  const [usage, scales] = await Promise.all([
    readWorkspaceUsage(prisma, workspaceId, { from, to: now }),
    readCostScales(prisma, now),
  ]);
  return workspaceCost(
    {
      tier: row.pricingTier,
      status: row.status,
      interval: row.billingAccount?.billingInterval ?? null,
      providerStatus: row.billingAccount?.providerStatus ?? null,
      seats: row.billingAccount?.synchronizedAdditionalSeats ?? 0,
    },
    usage,
    scales,
  );
}

export const adminMetrics = {
  overview: readAdminMetricsOverview,
  series: readAdminMetricsSeries,
  attention: readAdminAttention,
  workspaceCost: readAdminWorkspaceCost,
};
