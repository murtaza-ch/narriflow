import { Prisma, type PrismaClient } from "@prisma/client";
import { BUSINESS_ADDITIONAL_SEAT_PRICE_CENTS, PLAN_CATALOG, PRICING_TIER_ORDER, type PricingTier } from "@narriflow/validators";
import { MODAL_FUNCTION_SIZES, modalUsdPerSecond, PROVIDER_INVOICES, TRANSCRIPTION_USD_PER_HOUR, type CostProvider, type ProviderInvoice } from "./operating-cost-rates";

/** Platform metrics: read-only aggregates over one time window, each compared with
 * the window of the same length before it. The daily Discord summary, the
 * `metrics:report` script and the hourly alerts all read these definitions, so they
 * never disagree. No rollup table: every source is read where it lives.
 *
 * Retention bounds what a window can see. Workspace Events and Execution Dispatches
 * are kept 30 days and Execution Attempts 90, and a Free Project is deleted with
 * its Clips, Transcripts, Ingest Jobs and analytics rows after 72 hours. A window
 * that starts earlier than one of those lists the sections it affects in `incomplete`.
 *
 * A `trialing` subscription is a complimentary plan staff gave: it has the plan and
 * pays nothing, so no revenue or paid count includes it. Suspending a Workspace
 * does not stop its billing, so a suspended one counts as an active one does. */

type Database = Pick<PrismaClient, "$queryRaw">;

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
export const METRIC_WINDOWS = { "1h": HOUR_MS, "24h": DAY_MS, "7d": 7 * DAY_MS, "30d": 30 * DAY_MS } as const;
export type MetricWindowName = keyof typeof METRIC_WINDOWS;
export interface TimeWindow { from: Date; to: Date; }

const WORKSPACE_EVENT_RETENTION_DAYS = 30;
const DISPATCH_RETENTION_DAYS = 30;
const ATTEMPT_RETENTION_DAYS = 90;
/** The shortest Project retention: a Free Project and the rows it owns go after this. */
const PROJECT_PURGE_HOURS = Math.min(...Object.values(PLAN_CATALOG).flatMap(plan => plan.limits.projectRetentionHours ?? []));
/** Prices are monthly; a window's share of one is its length over the average month. */
const AVERAGE_MONTH_MS = 30.4375 * DAY_MS;
const TOP_FAILURES = 5;
const WORST_WORKSPACES = 10;

export function isMetricWindowName(value: string): value is MetricWindowName {
  return Object.hasOwn(METRIC_WINDOWS, value);
}

/** The window ending at `end` and the one of the same length before it. */
export function metricWindows(name: MetricWindowName, end: Date): { current: TimeWindow; previous: TimeWindow } {
  const length = METRIC_WINDOWS[name];
  const from = new Date(end.getTime() - length);
  return { current: { from, to: end }, previous: { from: new Date(from.getTime() - length), to: from } };
}

// ---------------------------------------------------------------------------
// Definitions shared with the hourly alerts (`operational-health.ts`).

/** A window as SQL timestamps: from inclusive, to exclusive. */
export interface SqlBounds { from: Prisma.Sql; to: Prisma.Sql; }
export const sqlBounds = (window: TimeWindow): SqlBounds => ({ from: Prisma.sql`(${window.from}::timestamp)`, to: Prisma.sql`(${window.to}::timestamp)` });
const within = (column: Prisma.Sql, bounds: SqlBounds) => Prisma.sql`${column} >= ${bounds.from} AND ${column} < ${bounds.to}`;
/** A guarded cast: a malformed id reads as no row instead of failing the whole report. */
const uuidOrNull = (text: Prisma.Sql) => Prisma.sql`(CASE WHEN ${text} ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (${text})::uuid END)`;

/** Operation outcomes. A cancel is neither a success nor a failure. */
export const FINISHED_STATES = ["completed", "partial", "failed"] as const;
const sqlList = (values: readonly string[]) => Prisma.join(values.map(value => Prisma.sql`${value}`));

/** A cancelled render or run is stored as failed with one of these codes;
 * `operation-status.ts` reports it as a cancel. Neither predicate below counts it as a failure. */
export const CANCELLATION_CODES = ["MCP_CANCELLED"] as const;
export const isCancellationCode = (code: string | null | undefined) => code != null && (CANCELLATION_CODES as readonly string[]).includes(code);
export const notCancelled = (code: Prisma.Sql) => Prisma.sql`(${code} IS NULL OR ${code} NOT IN (${sqlList(CANCELLATION_CODES)}))`;

/** One finished render outcome group: status, error code, count. */
export interface RenderOutcome { status: string; code: string | null; count: number; }
export function countRenders(outcomes: readonly RenderOutcome[] | null): { failed: number; finished: number } {
  let failed = 0, finished = 0;
  for (const outcome of outcomes ?? []) {
    if (outcome.status === "failed" && isCancellationCode(outcome.code)) continue;
    finished += outcome.count;
    if (outcome.status === "failed") failed += outcome.count;
  }
  return { failed, finished };
}

/** One post that went live or reached an inbox: how late it was, whether the
 * publisher put it live by itself, and whether a person confirmed it by hand. */
export interface PublishDelay { seconds: number; direct: boolean; manual: boolean; }
function percentile(sorted: readonly number[], fraction: number): number | null {
  if (!sorted.length) return null;
  const index = (sorted.length - 1) * fraction, low = Math.floor(index), high = Math.ceil(index);
  return sorted[low]! + (sorted[high]! - sorted[low]!) * (index - low);
}
/** p95 of posted minus scheduled, over automated direct posts only. A TikTok inbox
 * delivery or a post a person confirmed ends when that person acts, so it stays in the
 * published totals but not here. Same interpolation as `percentile_cont`. */
export function publishDelayP95Seconds(delays: readonly PublishDelay[] | null): number | null {
  return percentile((delays ?? []).filter(delay => delay.direct && !delay.manual).map(delay => delay.seconds).sort((a, b) => a - b), 0.95);
}

/** An event in the 24 hours after a person signed up. */
const withinFirstDay = (person: string, event: string) => Prisma.sql`${Prisma.raw(event)}."createdAt" >= ${Prisma.raw(person)}."createdAt"
  AND ${Prisma.raw(event)}."createdAt" < ${Prisma.raw(person)}."createdAt" + interval '24 hours'`;
const succeededGeneration = (event: string) => Prisma.sql`${Prisma.raw(event)}.type = 'operation.finished' AND ${Prisma.raw(event)}.subject -> 'operation' ->> 'kind' = 'generation'
  AND ${Prisma.raw(event)}.subject ->> 'state' IN ('completed', 'partial')`;
/** The id an `operation.finished` dedupe key ends with (`operation-finished.ts`). */
const operationKeyId = (event: string) => uuidOrNull(Prisma.sql`split_part(${Prisma.raw(event)}."dedupeKey", ':', 3)`);

/** Leaves out the render of an Editor Package: it makes a ZIP of layers, not a video. */
const videoRender = (exportVariantId: Prisma.Sql) => Prisma.sql`NOT EXISTS (SELECT 1 FROM "ClipExportVariant" variant JOIN "ClipExport" exported ON exported.id = variant."exportId"
  WHERE variant.id = ${exportVariantId} AND exported."kind" = 'editor_package')`;

export const sharedMetricSql = {
  deadLettered: (bounds: SqlBounds) => Prisma.sql`(SELECT COUNT(*)::int FROM "ExecutionDispatch" WHERE ${within(Prisma.sql`"deadLetteredAt"`, bounds)})`,
  expiredAttempts: (bounds: SqlBounds) => Prisma.sql`(SELECT COUNT(*)::int FROM "ExecutionAttempt" WHERE status = 'expired' AND ${within(Prisma.sql`"finishedAt"`, bounds)})`,
  /** Finished renders by status and code, for `countRenders`. */
  renderOutcomes: (bounds: SqlBounds) => Prisma.sql`(SELECT COALESCE(json_agg(json_build_object('status', status, 'code', code, 'count', count)), '[]'::json)
    FROM (SELECT status::text AS status, "errorCode" AS code, COUNT(*)::int AS count FROM "ClipRender"
      WHERE status IN ('completed', 'failed') AND ${videoRender(Prisma.sql`"ClipRender"."exportVariantId"`)} AND ${within(Prisma.sql`"completedAt"`, bounds)} GROUP BY 1, 2) outcome)`,
  /** Intake and generation outcomes, one vote each: an intake that handed off to a
   * generation finishes with it, so only the generation counts. An intake that ended
   * before handing off, an upload that never became a Project included, counts as itself. */
  generationOutcomes: (bounds: SqlBounds, states: readonly string[]) => Prisma.sql`(SELECT COUNT(*)::int FROM "WorkspaceEvent" event
    WHERE event.type = 'operation.finished' AND event.subject ->> 'state' IN (${sqlList(states)}) AND ${within(Prisma.sql`event."createdAt"`, bounds)}
      AND (event.subject -> 'operation' ->> 'kind' = 'generation' OR (event.subject -> 'operation' ->> 'kind' = 'intake' AND NOT EXISTS (
        SELECT 1 FROM "IngestJob" job WHERE job."generationRunId" IS NOT NULL AND (job.id = ${operationKeyId("event")} OR job."uploadSessionId" = ${operationKeyId("event")})))))`,
  failedSelectionCalls: (bounds: SqlBounds) => Prisma.sql`(SELECT COUNT(*)::int FROM "ClipSelectionWindow" WHERE status = 'failed' AND ${within(Prisma.sql`"completedAt"`, bounds)})`,
  failedExports: (bounds: SqlBounds) => Prisma.sql`(SELECT COUNT(*)::int FROM "WorkspaceEvent"
    WHERE type = 'operation.finished' AND subject -> 'operation' ->> 'kind' = 'export' AND subject ->> 'state' = 'failed' AND ${within(Prisma.sql`"createdAt"`, bounds)})`,
  /** Every path that fails a Social Post ends with this event, with or without an attempt. */
  publishFailures: (bounds: SqlBounds) => Prisma.sql`(SELECT COUNT(*)::int FROM "WorkspaceEvent"
    WHERE type = 'social_post.finished' AND subject ->> 'state' = 'failed' AND ${within(Prisma.sql`"createdAt"`, bounds)})`,
  /** Posts that went live or reached an inbox in the window, for `publishDelayP95Seconds`. */
  publishDelays: (bounds: SqlBounds) => Prisma.sql`(SELECT COALESCE(json_agg(json_build_object(
      'seconds', EXTRACT(EPOCH FROM post."postedAt" - post."scheduledFor")::double precision,
      'direct', event.subject ->> 'state' = 'posted' AND post."deliveryMode" = 'direct',
      'manual', EXISTS (SELECT 1 FROM "PublicationManualDecision" decision WHERE decision."socialPostId" = post.id AND decision.kind = 'confirmed_published'))), '[]'::json)
    FROM "WorkspaceEvent" event JOIN "SocialPost" post ON post.id = ${uuidOrNull(Prisma.sql`event.subject ->> 'socialPostId'`)}
    WHERE event.type = 'social_post.finished' AND event.subject ->> 'state' IN ('posted', 'sent_to_inbox') AND ${within(Prisma.sql`event."createdAt"`, bounds)}
      AND post."scheduledFor" IS NOT NULL AND post."postedAt" IS NOT NULL)`,
};

// ---------------------------------------------------------------------------
// Result shapes: plain JSON, so an admin route can return them unchanged.

export type Tally = Record<string, number>;
export interface Breakdown { total: number; byTier: Tally; bySourceType: Tally; }
export type OutcomeState = "completed" | "partial" | "failed" | "cancelled";
export type Outcomes = Record<OutcomeState, number>;
export interface OutcomeBreakdown extends Outcomes { byTier: Record<string, Outcomes>; bySourceType: Record<string, Outcomes>; }
export interface Percentiles { count: number; p50: number | null; p90: number | null; }
/** Published counts each post once, in the window of its first success: an inbox delivery,
 * a direct post or one a person confirmed. Sent to inbox counts posts delivered to an inbox. */
export interface SocialCounts { scheduled: number; published: number; sentToInbox: number; failed: number; needsAttention: number; }
export interface FailureReason { kind: string; code: string; count: number; }
export interface SubscriptionChanges { new: number; upgraded: number; downgraded: number; cancelled: number; }
export interface PlanMargin { workspaces: number; revenueUsd: number; costUsd: number; marginUsd: number; }
export interface WorkspaceMargin { workspaceId: string; tier: string; revenueUsd: number; costUsd: number; marginUsd: number; }
export interface InvoiceScale { provider: CostProvider; month: string; invoiceUsd: number; estimateUsd: number; factor: number; }

export interface CostMetrics {
  modalUsd: number; transcriptionUsd: number; sharedUsd: number; totalUsd: number;
  /** All revenue less all cost, unattributed cost included. */
  revenueUsd: number; marginUsd: number;
  /** Cost that no Workspace could be named for: maintenance work, or a pruned dispatch. */
  unattributedUsd: number;
  clipsRendered: number;
  costPerClipUsd: { modal: number | null; transcription: number | null; shared: number | null; total: number | null };
  /** By each Workspace's plan at the window's start. */
  byPlan: Record<string, PlanMargin>;
  worstWorkspaces: WorkspaceMargin[];
  scaling: InvoiceScale[];
}

export interface WindowMetrics {
  from: string; to: string;
  /** Sections whose source rows are partly past retention for this window. */
  incomplete: string[];
  signups: number; activeWorkspaces: number; activeUsers: number;
  projectsCreated: Breakdown; importsSubmitted: Breakdown; clipsSelected: Breakdown;
  imports: OutcomeBreakdown; generations: OutcomeBreakdown; exports: OutcomeBreakdown;
  renders: { completed: number; failed: number; byTier: Record<string, { completed: number; failed: number }>; durationSeconds: Percentiles };
  downloads: number;
  social: { total: SocialCounts; byPlatform: Record<string, SocialCounts>; publishDelayP95Seconds: number | null };
  dubs: { completed: number; failed: number };
  generatedImages: { completed: number; failed: number };
  /** Successes over successes plus failures, per job kind. Null with neither. */
  successRate: Record<string, number | null>;
  failures: FailureReason[];
  /** Project created to its first successful generation, for first results in the window. */
  timeToClipsSeconds: Percentiles;
  /** People whose first 24 hours after signup ended in the window, and how many of them reached
   * first clips, or a first export, in a Workspace they own within those 24 hours. */
  activation: { signups: number; firstClips: number; firstExport: number; firstClipsShare: number | null; firstExportShare: number | null };
  /** Workspaces paid at the window's start that were not paid at its end, by their plan at the start. */
  churn: ChurnCounts & { byTier: Record<string, ChurnCounts> };
  queueWaitSeconds: Record<string, Percentiles>;
  lostJobs: { deadLettered: number; expiredAttempts: number };
  subscriptions: SubscriptionChanges & { byTier: Record<string, SubscriptionChanges> };
  cost: CostMetrics;
}

export interface ChurnCounts { paidAtStart: number; leftPaid: number; rate: number | null; }
export interface MrrMetrics { totalUsd: number; byTier: Record<string, { workspaces: number; mrrUsd: number }>; }
export interface PlatformMetrics { window: MetricWindowName; generatedAt: string; mrr: MrrMetrics; current: WindowMetrics; previous: WindowMetrics; }

// ---------------------------------------------------------------------------
// Pure helpers.

const add = (tally: Tally, key: string, count: number) => { tally[key] = (tally[key] ?? 0) + count; };
/** The record's entry for `key`, created on first use. */
function entry<Value>(record: Record<string, Value>, key: string, create: () => Value): Value {
  const existing = record[key];
  if (existing !== undefined) return existing;
  const created = create();
  record[key] = created;
  return created;
}
const emptyPlan = (): PlanMargin => ({ workspaces: 0, revenueUsd: 0, costUsd: 0, marginUsd: 0 });
const emptyOutcomes = (): Outcomes => ({ completed: 0, partial: 0, failed: 0, cancelled: 0 });
const emptyOutcomeBreakdown = (): OutcomeBreakdown => ({ ...emptyOutcomes(), byTier: {}, bySourceType: {} });
const emptySocial = (): SocialCounts => ({ scheduled: 0, published: 0, sentToInbox: 0, failed: 0, needsAttention: 0 });
const emptyChurn = (): ChurnCounts => ({ paidAtStart: 0, leftPaid: 0, rate: null });
/** Paid means a paid tier on an active Workspace, as MRR counts it. A plan row
 * reads `trialing` as its status, so a complimentary plan is never paid. */
const isPaid = (tier: string, status: string) => tier !== "free" && status === "active";
const emptyChanges = (): SubscriptionChanges => ({ new: 0, upgraded: 0, downgraded: 0, cancelled: 0 });
const rate = (good: number, bad: number) => good + bad > 0 ? good / (good + bad) : null;
const cents = (usd: number) => Math.round(usd * 100) / 100;
const isOutcome = (state: string): state is OutcomeState => state === "completed" || state === "partial" || state === "failed" || state === "cancelled";

/** Monthly list prices. Informational, as in the plan catalog: Stripe stays the source of truth. */
function planMonthlyUsd(tier: string, interval: string | null): { base: number; seat: number } {
  const plan = PLAN_CATALOG[tier as PricingTier];
  if (!plan || plan.tier === "free") return { base: 0, seat: 0 };
  const annual = interval === "annual";
  const seat = plan.tier === "business" ? (annual ? BUSINESS_ADDITIONAL_SEAT_PRICE_CENTS.annual / 12 : BUSINESS_ADDITIONAL_SEAT_PRICE_CENTS.monthly) : 0;
  return { base: (annual ? plan.annualPriceCents / 12 : plan.monthlyPriceCents) / 100, seat: seat / 100 };
}

/** Monthly list price of `workspaces` Workspaces holding `seats` additional seats between them. */
export function monthlyRevenueUsd(input: { tier: string; interval: string | null; workspaces: number; seats: number }): number {
  const price = planMonthlyUsd(input.tier, input.interval);
  return price.base * input.workspaces + price.seat * Math.max(0, input.seats);
}

/** The share of one monthly price that a span of time stands for. */
export const monthlyShare = (ms: number) => ms / AVERAGE_MONTH_MS;

/** What one metered item cost: `amount` is Modal seconds, or seconds of
 * transcribed audio. A rendered clip is counted, not metered. */
export function usageUsd(item: string, amount: number, scales: readonly InvoiceScale[] = []): number {
  if (item === "clip") return 0;
  const provider: CostProvider = item === "transcription" ? "transcription" : "modal";
  const rate = item === "transcription" ? TRANSCRIPTION_USD_PER_HOUR / 3600 : modalUsdPerSecond(item);
  return amount * rate * (scales.find(scale => scale.provider === provider)?.factor ?? 1);
}

/** A tier change, named as the tracking plan names it. */
export function classifyTierChange(previous: string, next: string): keyof SubscriptionChanges | null {
  const from = PRICING_TIER_ORDER.indexOf(previous as PricingTier), to = PRICING_TIER_ORDER.indexOf(next as PricingTier);
  if (from < 0 || to < 0 || from === to) return null;
  if (from === 0) return "new";
  if (to === 0) return "cancelled";
  return to > from ? "upgraded" : "downgraded";
}

/** The latest invoice per provider. */
export function latestInvoices(invoices: readonly ProviderInvoice[]): Map<CostProvider, ProviderInvoice> {
  const latest = new Map<CostProvider, ProviderInvoice>();
  for (const invoice of invoices) if ((latest.get(invoice.provider)?.month ?? "") < invoice.month) latest.set(invoice.provider, invoice);
  return latest;
}

export function monthWindow(month: string): TimeWindow | null {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return null;
  const year = Number(match[1]), index = Number(match[2]) - 1;
  if (index < 0 || index > 11) return null;
  return { from: new Date(Date.UTC(year, index, 1)), to: new Date(Date.UTC(year, index + 1, 1)) };
}

// ---------------------------------------------------------------------------
// Raw rows, one shape per query. Each query starts with a `metric:` marker.

export interface OperationRow { kind: string; state: string; tier: string | null; sourceType: string | null; count: number; }
export interface CreationRow { source: "project" | "import" | "clip"; sourceType: string; tier: string; count: number; }
export interface PeopleRow { signups: number; activeWorkspaces: number; activeUsers: number; }
export interface RenderRow { tier: string; completed: number; failed: number; }
export interface RenderTimingRow { count: number; p50: number | null; p90: number | null; deadLettered: number; publishDelays: PublishDelay[] | null; }
export interface TimeToClipsRow extends Percentiles { uncertain: number; }
/** A post that reached an inbox or went live in the window. */
export interface SocialSuccessRow { post: string; platform: string; inbox: boolean; earlier: boolean; }
export interface ActivationRow { signups: number; firstClips: number; firstExport: number; }
/** Workspaces grouped by plan at the window's start and end. Interval and seats are today's. */
export interface PlanRow { startTier: string; startStatus: string; endTier: string; endStatus: string; interval: string | null; workspaces: number; seats: number; unknownSeats: number; }
export interface LedgerRow { type: string; platform: string; count: number; }
export interface AttemptRow { functionName: string; count: number; waitP50: number | null; waitP90: number | null; expired: number; }
export interface SubscriptionRow { previousTier: string; nextTier: string; count: number; }
export interface MrrHistoryRow extends MrrRow { point: number; }
export interface DailyUsageRow extends UsageRow { day: string; }
export interface CostRow { workspaceId: string | null; tier: string | null; status: string | null; interval: string | null; seats: number; item: string; amount: number; }
export interface MrrRow { tier: string; interval: string | null; workspaces: number; seats: number; }
export interface UsageRow { item: string; amount: number; }

export interface WindowRows {
  operations: OperationRow[]; creations: CreationRow[]; people: PeopleRow; renders: RenderRow[]; timing: RenderTimingRow;
  timeToClips: TimeToClipsRow; activation: ActivationRow; ledger: LedgerRow[]; socialSuccesses: SocialSuccessRow[]; failures: FailureReason[]; attempts: AttemptRow[]; subscriptions: SubscriptionRow[];
  plans: PlanRow[]; cost: CostRow[];
}

// ---------------------------------------------------------------------------
// Queries. Each reads one window through an index on its time column.

const MODAL_FUNCTIONS = Object.keys(MODAL_FUNCTION_SIZES);

async function query<Row>(database: Database, sql: Prisma.Sql): Promise<Row[]> {
  return database.$queryRaw<Row[]>(sql);
}

export async function readWindowRows(database: Database, window: TimeWindow): Promise<WindowRows> {
  const bounds = sqlBounds(window);
  const at = (column: string) => within(Prisma.raw(column), bounds);
  const [operations, creations, people, renders, timing, timeToClips, activation, ledger, socialSuccesses, failures, attempts, subscriptions, plans, cost] = [
    await query<OperationRow>(database, Prisma.sql`/* metric:operations */
      SELECT event.subject -> 'operation' ->> 'kind' AS kind, event.subject ->> 'state' AS state, workspace."pricingTier"::text AS tier, project."sourceType"::text AS "sourceType", COUNT(*)::int AS count
      FROM "WorkspaceEvent" event JOIN "Workspace" workspace ON workspace.id = event."workspaceId"
        LEFT JOIN "Project" project ON project.id = ${uuidOrNull(Prisma.sql`event.subject ->> 'projectId'`)}
      WHERE event.type = 'operation.finished' AND ${at(`event."createdAt"`)} GROUP BY 1, 2, 3, 4`),
    await query<CreationRow>(database, Prisma.sql`/* metric:creations */
      SELECT 'project' AS source, project."sourceType"::text AS "sourceType", workspace."pricingTier"::text AS tier, COUNT(*)::int AS count
        FROM "Project" project JOIN "Workspace" workspace ON workspace.id = project."workspaceId" WHERE ${at(`project."createdAt"`)} GROUP BY 1, 2, 3
      UNION ALL SELECT 'import', project."sourceType"::text, workspace."pricingTier"::text, COUNT(*)::int
        FROM "IngestJob" job JOIN "Project" project ON project.id = job."projectId" JOIN "Workspace" workspace ON workspace.id = project."workspaceId"
        WHERE job.status IN ('queued', 'running', 'completed', 'failed', 'cancelled') AND ${at(`job."createdAt"`)} GROUP BY 1, 2, 3
      UNION ALL SELECT 'clip', project."sourceType"::text, workspace."pricingTier"::text, COUNT(*)::int
        FROM "Clip" clip JOIN "Project" project ON project.id = clip."projectId" JOIN "Workspace" workspace ON workspace.id = project."workspaceId"
        WHERE ${at(`clip."createdAt"`)} GROUP BY 1, 2, 3`),
    (await query<PeopleRow>(database, Prisma.sql`/* metric:people */
      SELECT (SELECT COUNT(*)::int FROM "User" WHERE "deletedAt" IS NULL AND ${at(`"createdAt"`)}) AS signups,
        (SELECT COUNT(DISTINCT "workspaceId")::int FROM "WorkspaceEvent" WHERE ${at(`"createdAt"`)}) AS "activeWorkspaces",
        (SELECT COUNT(*)::int FROM (SELECT "createdByUserId" AS id FROM "Project" WHERE "createdByUserId" IS NOT NULL AND ${at(`"createdAt"`)}
          UNION SELECT "actorUserId" FROM "ProgramAnalyticsEvent" WHERE ${at(`"createdAt"`)}) actors) AS "activeUsers"`))[0] ?? { signups: 0, activeWorkspaces: 0, activeUsers: 0 },
    await query<RenderRow>(database, Prisma.sql`/* metric:renders */
      SELECT workspace."pricingTier"::text AS tier, COUNT(*) FILTER (WHERE render.status = 'completed')::int AS completed, COUNT(*) FILTER (WHERE render.status = 'failed')::int AS failed
      FROM "ClipRender" render JOIN "Clip" clip ON clip.id = render."clipId" JOIN "Project" project ON project.id = clip."projectId" JOIN "Workspace" workspace ON workspace.id = project."workspaceId"
      WHERE render.status IN ('completed', 'failed') AND ${videoRender(Prisma.sql`render."exportVariantId"`)} AND ${notCancelled(Prisma.sql`render."errorCode"`)} AND ${at(`render."completedAt"`)} GROUP BY 1`),
    (await query<RenderTimingRow>(database, Prisma.sql`/* metric:timing */
      SELECT COUNT(*)::int AS count,
        (percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM "completedAt" - "startedAt")))::double precision AS p50,
        (percentile_cont(0.9) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM "completedAt" - "startedAt")))::double precision AS p90,
        ${sharedMetricSql.deadLettered(bounds)} AS "deadLettered", ${sharedMetricSql.publishDelays(bounds)} AS "publishDelays"
      FROM "ClipRender" WHERE status = 'completed' AND ${videoRender(Prisma.sql`"ClipRender"."exportVariantId"`)} AND "startedAt" IS NOT NULL AND ${at(`"completedAt"`)}`))[0] ?? { count: 0, p50: null, p90: null, deadLettered: 0, publishDelays: [] },
    // A Project's first successful generation over its whole retained history, counted
    // when that first result falls in the window, so a rerun never counts again. Dedupe
    // keys outlive their events: a key whose event is gone is an older outcome that
    // retention hides, so that Project's first result is uncertain and is not counted.
    // Candidates are read a little either side of the window, because the bounds
    // apply to when the generation finished, not to when its event was written.
    (await query<TimeToClipsRow>(database, Prisma.sql`/* metric:time_to_clips */
      WITH candidate AS (
        SELECT DISTINCT ${uuidOrNull(Prisma.sql`event.subject ->> 'projectId'`)} AS id FROM "WorkspaceEvent" event
        WHERE ${succeededGeneration("event")} AND event."createdAt" >= ${bounds.from} - interval '1 hour' AND event."createdAt" < ${bounds.to} + interval '1 hour'
      ), history AS (
        SELECT candidate.id, MIN(event."occurredAt") FILTER (WHERE ${succeededGeneration("event")}) AS "firstAt", MIN(key."createdAt") FILTER (WHERE event.id IS NULL) AS "hiddenSince"
        FROM candidate JOIN "WorkspaceEventKey" key ON key."projectId" = candidate.id AND key."dedupeKey" LIKE 'operation.finished:generation:%'
          LEFT JOIN "WorkspaceEvent" event ON event."dedupeKey" = key."dedupeKey"
        GROUP BY 1
      ), first_result AS (
        SELECT EXTRACT(EPOCH FROM history."firstAt" - project."createdAt") AS seconds, COALESCE(history."hiddenSince" <= history."firstAt", false) AS hidden
        FROM history JOIN "Project" project ON project.id = history.id
        WHERE history."firstAt" >= ${bounds.from} AND history."firstAt" < ${bounds.to}
      )
      SELECT COUNT(*) FILTER (WHERE NOT hidden)::int AS count,
        (percentile_cont(0.5) WITHIN GROUP (ORDER BY seconds) FILTER (WHERE NOT hidden))::double precision AS p50,
        (percentile_cont(0.9) WITHIN GROUP (ORDER BY seconds) FILTER (WHERE NOT hidden))::double precision AS p90,
        COUNT(*) FILTER (WHERE hidden)::int AS uncertain
      FROM first_result`))[0] ?? { count: 0, p50: null, p90: null, uncertain: 0 },
    // Each signup gets the same 24 hours: the cohort is people whose 24 hours ended in the
    // window, and only Workspaces they own count. Workspace Events outlive a Project purge.
    (await query<ActivationRow>(database, Prisma.sql`/* metric:activation */
      SELECT COUNT(*)::int AS signups,
        COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM "Workspace" workspace JOIN "WorkspaceEvent" event ON event."workspaceId" = workspace.id
          WHERE workspace."ownerUserId" = person.id AND ${succeededGeneration("event")} AND ${withinFirstDay("person", "event")}))::int AS "firstClips",
        COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM "Workspace" workspace JOIN "WorkspaceEvent" event ON event."workspaceId" = workspace.id
          WHERE workspace."ownerUserId" = person.id AND event.type = 'operation.finished' AND event.subject -> 'operation' ->> 'kind' = 'export'
            AND event.subject ->> 'state' IN ('completed', 'partial') AND ${withinFirstDay("person", "event")}))::int AS "firstExport"
      FROM "User" person WHERE person."deletedAt" IS NULL
        AND person."createdAt" >= ${bounds.from} - interval '24 hours' AND person."createdAt" < ${bounds.to} - interval '24 hours'`))[0] ?? { signups: 0, firstClips: 0, firstExport: 0 },
    await query<LedgerRow>(database, Prisma.sql`/* metric:ledger */
      SELECT type::text AS type, COALESCE(platform::text, '') AS platform, COUNT(*)::int AS count FROM "ProjectAnalyticsEvent"
        WHERE type IN ('download_opened', 'social_scheduled') AND ${at(`"createdAt"`)} GROUP BY 1, 2
      UNION ALL SELECT 'social_' || (subject ->> 'state'), COALESCE(subject ->> 'platform', ''), COUNT(*)::int FROM "WorkspaceEvent"
        WHERE type = 'social_post.finished' AND subject ->> 'state' IN ('failed', 'needs_attention') AND ${at(`"createdAt"`)} GROUP BY 1, 2
      UNION ALL SELECT 'dub_' || status::text, '', COUNT(*)::int FROM "ClipDub" WHERE status IN ('completed', 'failed') AND ${at(`"updatedAt"`)} GROUP BY 1
      UNION ALL SELECT 'image_' || COALESCE(metadata ->> 'outcome', 'unknown'), '', COUNT(*)::int FROM "ProgramAnalyticsEvent"
        WHERE type = 'generated_asset_settled' AND ${at(`"createdAt"`)} GROUP BY 1`),
    // One row per post with a success in the window; `earlier` when it already succeeded before.
    await query<SocialSuccessRow>(database, Prisma.sql`/* metric:social_successes */
      SELECT success.post, success.platform, bool_or(success.state = 'sent_to_inbox') AS inbox,
        EXISTS (SELECT 1 FROM "WorkspaceEvent" earlier WHERE earlier.type = 'social_post.finished' AND earlier.subject ->> 'state' IN ('posted', 'sent_to_inbox')
          AND earlier.subject ->> 'socialPostId' = success.post AND earlier."createdAt" < ${bounds.from}) AS earlier
      FROM (SELECT subject ->> 'socialPostId' AS post, COALESCE(subject ->> 'platform', '') AS platform, subject ->> 'state' AS state FROM "WorkspaceEvent"
        WHERE type = 'social_post.finished' AND subject ->> 'state' IN ('posted', 'sent_to_inbox') AND ${at(`"createdAt"`)}) success
      GROUP BY 1, 2`),
    await query<FailureReason>(database, Prisma.sql`/* metric:failures */
      SELECT kind, code, count FROM (SELECT kind, code, count, ROW_NUMBER() OVER (PARTITION BY kind ORDER BY count DESC, code) AS rank FROM (
        SELECT 'workflow:' || stage AS kind, COALESCE("errorCode", 'unknown') AS code, COUNT(*)::int AS count FROM "WorkflowRun"
          WHERE status = 'failed' AND ${notCancelled(Prisma.sql`"errorCode"`)} AND ${at(`"updatedAt"`)} GROUP BY 1, 2
        UNION ALL SELECT 'execution:' || "functionName", COALESCE("failureCode", status), COUNT(*)::int FROM "ExecutionAttempt" WHERE status IN ('failed', 'expired') AND ${at(`"finishedAt"`)} GROUP BY 1, 2
        UNION ALL SELECT 'render', COALESCE("errorCode", 'unknown'), COUNT(*)::int FROM "ClipRender"
          WHERE status = 'failed' AND ${videoRender(Prisma.sql`"ClipRender"."exportVariantId"`)} AND ${notCancelled(Prisma.sql`"errorCode"`)} AND ${at(`"completedAt"`)} GROUP BY 1, 2
        UNION ALL SELECT 'publish', COALESCE(post."errorCode", 'unknown'), COUNT(*)::int FROM "WorkspaceEvent" event
          LEFT JOIN "SocialPost" post ON post.id = ${uuidOrNull(Prisma.sql`event.subject ->> 'socialPostId'`)}
          WHERE event.type = 'social_post.finished' AND event.subject ->> 'state' = 'failed' AND ${at(`event."createdAt"`)} GROUP BY 1, 2
        UNION ALL SELECT 'dub', COALESCE("errorCode", 'unknown'), COUNT(*)::int FROM "ClipDub" WHERE status = 'failed' AND ${at(`"updatedAt"`)} GROUP BY 1, 2
      ) reasons) ranked WHERE rank <= ${TOP_FAILURES} ORDER BY kind, count DESC, code`),
    // Queue wait is admission to the process starting: Modal's queue and cold start.
    await query<AttemptRow>(database, Prisma.sql`/* metric:attempts */
      SELECT "functionName", COUNT(*)::int AS count,
        (percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM "processStartedAt" - "createdAt")))::double precision AS "waitP50",
        (percentile_cont(0.9) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM "processStartedAt" - "createdAt")))::double precision AS "waitP90",
        COUNT(*) FILTER (WHERE status = 'expired')::int AS expired
      FROM "ExecutionAttempt" WHERE ${at(`"finishedAt"`)} GROUP BY 1`),
    await query<SubscriptionRow>(database, Prisma.sql`/* metric:subscriptions */
      SELECT "previousTier", "nextTier", COUNT(*)::int AS count FROM (${paidPlanChanges(bounds)}) moved
      WHERE "previousTier" <> "nextTier" GROUP BY 1, 2`),
    await query<PlanRow>(database, Prisma.sql`/* metric:plans */
      WITH plan_start AS (${planSince(bounds.from)}), plan_end AS (${planSince(bounds.to)}),
        provider_start AS (${providerBefore(bounds.from)}), provider_end AS (${providerBefore(bounds.to)})
      SELECT ${planTierAt("plan_start", bounds.from)} AS "startTier", ${planStatusAt("plan_start", "provider_start", bounds.from)} AS "startStatus",
        ${planTierAt("plan_end", bounds.to)} AS "endTier", ${planStatusAt("plan_end", "provider_end", bounds.to)} AS "endStatus",
        account."billingInterval" AS interval, COUNT(*)::int AS workspaces, COALESCE(SUM(COALESCE(account."synchronizedAdditionalSeats", 0)), 0)::int AS seats,
        COUNT(*) FILTER (WHERE account."synchronizedAdditionalSeats" IS NULL)::int AS "unknownSeats"
      FROM "Workspace" workspace LEFT JOIN "WorkspaceBillingAccount" account ON account."workspaceId" = workspace.id
        LEFT JOIN plan_start ON plan_start."billingAccountId" = account.id LEFT JOIN plan_end ON plan_end."billingAccountId" = account.id
        LEFT JOIN provider_start ON provider_start."billingAccountId" = account.id LEFT JOIN provider_end ON provider_end."billingAccountId" = account.id
      WHERE workspace."createdAt" < ${bounds.to} AND (workspace."pricingTier" <> 'free' OR plan_start."billingAccountId" IS NOT NULL)
      GROUP BY 1, 2, 3, 4, 5`),
    await readCostRows(database, bounds),
  ];
  return { operations, creations, people, renders, timing, timeToClips, activation, ledger, socialSuccesses, failures, attempts, subscriptions, plans, cost };
}

/** Each billing account's plan just before its first transition at or after `at`.
 * An account with no such transition is on the plan it has now. */
const planSince = (at: Prisma.Sql) => Prisma.sql`SELECT DISTINCT ON ("billingAccountId") "billingAccountId", "previousTier"::text AS tier, "previousStatus"::text AS status
  FROM "WorkspaceBillingTransition" WHERE "effectiveAt" >= ${at} ORDER BY "billingAccountId", "effectiveAt", "createdAt", id`;
/** The provider status each account's last transition before `at` left it with. */
const providerBefore = (at: Prisma.Sql) => Prisma.sql`SELECT DISTINCT ON ("billingAccountId") "billingAccountId", "providerStatus"
  FROM "WorkspaceBillingTransition" WHERE "effectiveAt" < ${at} ORDER BY "billingAccountId", "effectiveAt" DESC, "createdAt" DESC, id DESC`;
/** A Workspace's tier at `at`: free before it existed. */
const planTierAt = (plan: string, at: Prisma.Sql) =>
  Prisma.sql`(CASE WHEN workspace."createdAt" >= ${at} THEN 'free' ELSE COALESCE(${Prisma.raw(plan)}.tier, workspace."pricingTier"::text) END)`;
/** A Workspace's status at `at` as billing sees it: closed from its `closedAt`, and
 * `trialing` while its plan was complimentary. A suspended one reads as active: it
 * is still billed. Closing and suspending write no billing transition, so either
 * status read for an earlier time is the later change showing through. */
const planStatusAt = (plan: string, provider: string, at: Prisma.Sql) => Prisma.sql`(CASE WHEN workspace."createdAt" >= ${at} THEN 'active'
  WHEN workspace."closedAt" <= ${at} THEN 'closed'
  WHEN (CASE WHEN ${Prisma.raw(plan)}."billingAccountId" IS NULL THEN account."providerStatus" ELSE ${Prisma.raw(provider)}."providerStatus" END) = 'trialing' THEN 'trialing'
  ELSE COALESCE(NULLIF(NULLIF(COALESCE(${Prisma.raw(plan)}.status, workspace.status::text), 'closed'), 'suspended'), 'active') END)`;

/** Each plan change in a window as revenue sees it: a complimentary plan counts as
 * Free. Giving one and its end are then neither a new nor a lost subscriber, and
 * paying after one is a new one. */
export const paidPlanChanges = (bounds: SqlBounds) => Prisma.sql`SELECT moved."effectiveAt",
    CASE WHEN past."providerStatus" = 'trialing' THEN 'free' ELSE moved."previousTier"::text END AS "previousTier",
    CASE WHEN moved."providerStatus" = 'trialing' THEN 'free' ELSE moved."nextTier"::text END AS "nextTier"
  FROM "WorkspaceBillingTransition" moved
    LEFT JOIN LATERAL (SELECT earlier."providerStatus" FROM "WorkspaceBillingTransition" earlier
      WHERE earlier."billingAccountId" = moved."billingAccountId" AND (earlier."effectiveAt", earlier."createdAt", earlier.id) < (moved."effectiveAt", moved."createdAt", moved.id)
      ORDER BY earlier."effectiveAt" DESC, earlier."createdAt" DESC, earlier.id DESC LIMIT 1) past ON true
  WHERE ${within(Prisma.sql`moved."effectiveAt"`, bounds)}`;

/** What the Projects in `own` had executed, as a dispatch names it. */
const ownSubjects = Prisma.sql`SELECT 'ingest_job' AS kind, id::text AS id FROM "IngestJob" WHERE "projectId" IN (SELECT id FROM own)
  UNION ALL SELECT 'workflow_run', id::text FROM "WorkflowRun" WHERE "projectId" IN (SELECT id FROM own)
  UNION ALL SELECT 'render_group', render_group.id::text FROM "RenderGroup" render_group JOIN "WorkflowRun" run ON run.id = render_group."workflowRunId" WHERE run."projectId" IN (SELECT id FROM own)
  UNION ALL SELECT 'clip_preparation', id::text FROM "ClipPreparation" WHERE "projectId" IN (SELECT id FROM own)
  UNION ALL SELECT 'social_publication', id::text FROM "SocialPost" WHERE "projectId" IN (SELECT id FROM own)
  UNION ALL SELECT 'generated_media', id::text FROM "GeneratedMediaJob" WHERE "projectId" IN (SELECT id FROM own)
  UNION ALL SELECT 'thumbnail_frame', id::text FROM "ThumbnailFrameOperation" WHERE "projectId" IN (SELECT id FROM own)`;

/** Modal seconds, transcribed audio seconds and rendered clips per Workspace, with the
 * Workspace's plan at the window's start. Only attempts that ran on Modal are billed
 * as Modal: a laptop fetch shares `fetch_source` but runs under a `local_fetch` dispatch.
 * An attempt finds its Workspace through its dispatch's subject. For one Workspace
 * the read starts from its Projects, so its cost does not grow with the platform. */
function readCostRows(database: Database, bounds: SqlBounds, workspaceId?: string): Promise<CostRow[]> {
  const own = workspaceId ? Prisma.sql`own AS MATERIALIZED (SELECT id FROM "Project" WHERE "workspaceId" = ${workspaceId}::uuid), own_subject AS MATERIALIZED (${ownSubjects}),` : Prisma.empty;
  const ownAttempt = workspaceId ? Prisma.sql`JOIN own_subject ON own_subject.kind = dispatch."subjectKind" AND own_subject.id = dispatch."subjectId"` : Prisma.empty;
  const ownProject = (column: Prisma.Sql) => (workspaceId ? Prisma.sql`AND ${column} IN (SELECT id FROM own)` : Prisma.empty);
  const subject = (kind: string) => Prisma.sql`attempt."subjectKind" = ${kind} AND`;
  return query<CostRow>(database, Prisma.sql`/* metric:cost */
    WITH ${own} plan_start AS (${planSince(bounds.from)}), provider_start AS (${providerBefore(bounds.from)}), attempt AS (
      SELECT run."functionName", EXTRACT(EPOCH FROM run."finishedAt" - run."processStartedAt")::double precision AS seconds, dispatch."subjectKind", ${uuidOrNull(Prisma.sql`dispatch."subjectId"`)} AS subject
      FROM "ExecutionAttempt" run JOIN "ExecutionDispatch" dispatch ON dispatch.id = run."dispatchId" ${ownAttempt}
      WHERE ${within(Prisma.sql`run."finishedAt"`, bounds)} AND ${modalAttempt("run", "dispatch")}
    ), located AS (
      SELECT attempt."functionName" AS item, attempt.seconds AS amount,
        COALESCE(group_run."projectId", preparation."projectId", job."projectId", workflow."projectId", post."projectId", media."projectId", thumbnail."projectId") AS "projectId"
      FROM attempt
        LEFT JOIN "RenderGroup" render_group ON ${subject("render_group")} render_group.id = attempt.subject
        LEFT JOIN "WorkflowRun" group_run ON group_run.id = render_group."workflowRunId"
        LEFT JOIN "ClipPreparation" preparation ON ${subject("clip_preparation")} preparation.id = attempt.subject
        LEFT JOIN "IngestJob" job ON ${subject("ingest_job")} job.id = attempt.subject
        LEFT JOIN "WorkflowRun" workflow ON ${subject("workflow_run")} workflow.id = attempt.subject
        LEFT JOIN "SocialPost" post ON ${subject("social_publication")} post.id = attempt.subject
        LEFT JOIN "GeneratedMediaJob" media ON ${subject("generated_media")} media.id = attempt.subject
        LEFT JOIN "ThumbnailFrameOperation" thumbnail ON ${subject("thumbnail_frame")} thumbnail.id = attempt.subject
      UNION ALL SELECT 'transcription', "durationSeconds"::double precision, "projectId" FROM "Transcript"
        WHERE status = 'completed' AND provider = 'elevenlabs' AND "durationSeconds" IS NOT NULL AND ${within(Prisma.sql`"completedAt"`, bounds)} ${ownProject(Prisma.sql`"projectId"`)}
      UNION ALL SELECT 'clip', 1, clip."projectId" FROM "ClipRender" render JOIN "Clip" clip ON clip.id = render."clipId"
        WHERE render.status = 'completed' AND ${videoRender(Prisma.sql`render."exportVariantId"`)} AND ${within(Prisma.sql`render."completedAt"`, bounds)} ${ownProject(Prisma.sql`clip."projectId"`)}
    )
    SELECT workspace.id::text AS "workspaceId", ${planTierAt("plan_start", bounds.from)} AS tier, ${planStatusAt("plan_start", "provider_start", bounds.from)} AS status, account."billingInterval" AS interval,
      COALESCE(account."synchronizedAdditionalSeats", 0)::int AS seats, located.item, SUM(located.amount)::double precision AS amount
    FROM located LEFT JOIN "Project" project ON project.id = located."projectId" LEFT JOIN "Workspace" workspace ON workspace.id = project."workspaceId"
      LEFT JOIN "WorkspaceBillingAccount" account ON account."workspaceId" = workspace.id
      LEFT JOIN plan_start ON plan_start."billingAccountId" = account.id
      LEFT JOIN provider_start ON provider_start."billingAccountId" = account.id
    GROUP BY 1, 2, 3, 4, 5, 6`);
}

/** One Workspace's metered use in a window: Modal seconds by function, audio and clips. */
export async function readWorkspaceUsage(database: Database, workspaceId: string, window: TimeWindow): Promise<UsageRow[]> {
  const rows = await readCostRows(database, sqlBounds(window), workspaceId);
  return rows.map(({ item, amount }) => ({ item, amount }));
}

/** An attempt Modal ran and bills for. */
const modalAttempt = (run: string, dispatch: string) => Prisma.sql`${Prisma.raw(dispatch)}.kind = 'modal_execution' AND ${Prisma.raw(run)}."processStartedAt" IS NOT NULL
  AND ${Prisma.raw(run)}."functionName" IN (${sqlList(MODAL_FUNCTIONS)})`;

/** Paid Workspaces billed now. Pending, restricted and complimentary Workspaces are not revenue. */
export function readMrrRows(database: Database): Promise<MrrRow[]> {
  return query<MrrRow>(database, Prisma.sql`/* metric:mrr */
    SELECT workspace."pricingTier"::text AS tier, account."billingInterval" AS interval, COUNT(*)::int AS workspaces, COALESCE(SUM(COALESCE(account."synchronizedAdditionalSeats", 0)), 0)::int AS seats
    FROM "Workspace" workspace LEFT JOIN "WorkspaceBillingAccount" account ON account."workspaceId" = workspace.id
    WHERE workspace.status IN ('active', 'suspended') AND workspace."pricingTier" <> 'free' AND account."providerStatus" IS DISTINCT FROM 'trialing' GROUP BY 1, 2`);
}

/** The same Workspaces at earlier instants, rebuilt from billing transitions.
 * `point` indexes `instants`. Each transition ends one state of its account and the
 * Workspace's row is the state since the last one, so a state covers `(since, until]`,
 * as `planStatusAt` reads it. Transitions record tier and status only: interval and
 * seats are today's.
 *
 * `instants` must ascend. A state then covers one run of points, so the query returns
 * only where Workspaces join and leave each plan, and the counts are added up here:
 * its cost does not grow with the number of instants. */
export async function readMrrHistory(database: Database, instants: readonly Date[]): Promise<MrrHistoryRow[]> {
  if (!instants.length) return [];
  const moments = Prisma.sql`ARRAY[${Prisma.join(instants.map((instant) => Prisma.sql`${instant}::timestamp`))}]`;
  const changes = await query<MrrHistoryRow>(database, Prisma.sql`/* metric:mrr_history */
    WITH moment AS (SELECT ${moments} AS instants),
    history AS (
      SELECT "billingAccountId", "effectiveAt" AS until, LAG("effectiveAt") OVER step AS since,
        "previousTier"::text AS tier, "previousStatus"::text AS status, LAG("providerStatus") OVER step AS provider
      FROM "WorkspaceBillingTransition" WINDOW step AS (PARTITION BY "billingAccountId" ORDER BY "effectiveAt", "createdAt", id)
    ), latest AS (
      SELECT "billingAccountId", MAX("effectiveAt") AS since FROM "WorkspaceBillingTransition" GROUP BY 1
    ), state AS (
      SELECT account."workspaceId", history.tier, history.status, history.provider, history.since, history.until
      FROM history JOIN "WorkspaceBillingAccount" account ON account.id = history."billingAccountId"
      UNION ALL
      SELECT workspace.id, workspace."pricingTier"::text, workspace.status::text, account."providerStatus", latest.since, NULL::timestamp
      FROM "Workspace" workspace LEFT JOIN "WorkspaceBillingAccount" account ON account."workspaceId" = workspace.id
        LEFT JOIN latest ON latest."billingAccountId" = account.id
    ), span AS (
      -- width_bucket counts the instants at or before a time. A Workspace counts from the
      -- first instant after it exists, and no longer at the instant it closes.
      SELECT state.tier, account."billingInterval" AS interval, COALESCE(account."synchronizedAdditionalSeats", 0) AS seats,
        width_bucket(GREATEST(state.since, workspace."createdAt"), moment.instants) AS first,
        LEAST(width_bucket(state.until, moment.instants), width_bucket(workspace."closedAt" - interval '1 microsecond', moment.instants), ${instants.length}::int) AS past
      FROM state CROSS JOIN moment
        JOIN "Workspace" workspace ON workspace.id = state."workspaceId"
        LEFT JOIN "WorkspaceBillingAccount" account ON account."workspaceId" = workspace.id
      WHERE state.tier <> 'free' AND state.status IN ('active', 'closed', 'suspended') AND state.provider IS DISTINCT FROM 'trialing'
    )
    SELECT change.point, span.tier, span.interval, SUM(change.sign)::int AS workspaces, SUM(change.sign * span.seats)::int AS seats
    FROM span CROSS JOIN LATERAL (VALUES (span.first, 1), (span.past, -1)) change(point, sign)
    WHERE span.first < span.past GROUP BY 1, 2, 3`);
  return runningCounts(changes, instants.length);
}

/** Adds up what joined and left each plan before or at every point. */
export function runningCounts(changes: readonly MrrHistoryRow[], points: number): MrrHistoryRow[] {
  const totals: Record<string, MrrHistoryRow> = {}, rows: MrrHistoryRow[] = [];
  const ordered = [...changes].sort((a, b) => a.point - b.point);
  for (let point = 0, next = 0; point < points; point++) {
    for (let change = ordered[next]; change && change.point <= point; change = ordered[++next]) {
      const total = entry(totals, `${change.tier}:${change.interval}`, () => ({ ...change, workspaces: 0, seats: 0 }));
      total.workspaces += change.workspaces;
      total.seats += change.seats;
    }
    for (const total of Object.values(totals)) if (total.workspaces > 0) rows.push({ ...total, point });
  }
  return rows;
}

/** `readMonthUsage` split by UTC day, for any window. */
export function readDailyUsage(database: Database, window: TimeWindow): Promise<DailyUsageRow[]> {
  const bounds = sqlBounds(window);
  return query<DailyUsageRow>(database, Prisma.sql`/* metric:daily_usage */
    SELECT to_char(run."finishedAt", 'YYYY-MM-DD') AS day, run."functionName" AS item, COALESCE(SUM(EXTRACT(EPOCH FROM run."finishedAt" - run."processStartedAt")), 0)::double precision AS amount
      FROM "ExecutionAttempt" run JOIN "ExecutionDispatch" dispatch ON dispatch.id = run."dispatchId"
      WHERE ${within(Prisma.sql`run."finishedAt"`, bounds)} AND ${modalAttempt("run", "dispatch")} GROUP BY 1, 2
    UNION ALL SELECT to_char("completedAt", 'YYYY-MM-DD'), 'transcription', COALESCE(SUM("durationSeconds"), 0)::double precision FROM "Transcript"
      WHERE status = 'completed' AND provider = 'elevenlabs' AND ${within(Prisma.sql`"completedAt"`, bounds)} GROUP BY 1`);
}

/** What the rates estimate for an invoice's month, to scale against the invoice. */
export function readMonthUsage(database: Database, month: TimeWindow): Promise<UsageRow[]> {
  const bounds = sqlBounds(month);
  return query<UsageRow>(database, Prisma.sql`/* metric:invoice_month */
    SELECT run."functionName" AS item, COALESCE(SUM(EXTRACT(EPOCH FROM run."finishedAt" - run."processStartedAt")), 0)::double precision AS amount
      FROM "ExecutionAttempt" run JOIN "ExecutionDispatch" dispatch ON dispatch.id = run."dispatchId"
      WHERE ${within(Prisma.sql`run."finishedAt"`, bounds)} AND ${modalAttempt("run", "dispatch")} GROUP BY 1
    UNION ALL SELECT 'transcription', COALESCE(SUM("durationSeconds"), 0)::double precision FROM "Transcript"
      WHERE status = 'completed' AND provider = 'elevenlabs' AND ${within(Prisma.sql`"completedAt"`, bounds)}`);
}

// ---------------------------------------------------------------------------
// Building results from rows.

function outcomeBreakdown(rows: OperationRow[], kind: string): OutcomeBreakdown {
  const result = emptyOutcomeBreakdown();
  for (const row of rows) {
    if (row.kind !== kind || !isOutcome(row.state)) continue;
    result[row.state] += row.count;
    entry(result.byTier, row.tier ?? "unknown", emptyOutcomes)[row.state] += row.count;
    entry(result.bySourceType, row.sourceType ?? "none", emptyOutcomes)[row.state] += row.count;
  }
  return result;
}

function creationBreakdown(rows: CreationRow[], source: CreationRow["source"]): Breakdown {
  const result: Breakdown = { total: 0, byTier: {}, bySourceType: {} };
  for (const row of rows) {
    if (row.source !== source) continue;
    result.total += row.count;
    add(result.byTier, row.tier, row.count);
    add(result.bySourceType, row.sourceType, row.count);
  }
  return result;
}

export function costScales(usage: Map<string, UsageRow[]>, invoices: Map<CostProvider, ProviderInvoice>): InvoiceScale[] {
  const scales: InvoiceScale[] = [];
  for (const provider of ["modal", "transcription"] as const) {
    const invoice = invoices.get(provider), rows = invoice && usage.get(invoice.month);
    if (!invoice || !rows) continue;
    const estimateUsd = provider === "modal"
      ? rows.filter(row => row.item !== "transcription").reduce((sum, row) => sum + row.amount * modalUsdPerSecond(row.item), 0)
      : rows.filter(row => row.item === "transcription").reduce((sum, row) => sum + row.amount / 3600 * TRANSCRIPTION_USD_PER_HOUR, 0);
    if (estimateUsd > 0) scales.push({ provider, month: invoice.month, invoiceUsd: invoice.usd, estimateUsd: cents(estimateUsd), factor: invoice.usd / estimateUsd });
  }
  return scales;
}

/** Cost and margin for one window. Modal and transcription are estimated from use and
 * scaled to the latest invoice when one is entered. Shared invoices are spread over the
 * month and split by rendered clip. Revenue is each Workspace's plan at the window's
 * start, at today's billing interval and seats. */
export function buildCost(input: { window: TimeWindow; rows: CostRow[]; plans: PlanRow[]; invoices: Map<CostProvider, ProviderInvoice>; scales: InvoiceScale[] }): CostMetrics {
  const windowMs = input.window.to.getTime() - input.window.from.getTime();
  const share = windowMs / AVERAGE_MONTH_MS;
  const shared = [...input.invoices.values()].filter(invoice => invoice.provider !== "modal" && invoice.provider !== "transcription").reduce((sum, invoice) => {
    const month = monthWindow(invoice.month);
    return month ? sum + invoice.usd * windowMs / (month.to.getTime() - month.from.getTime()) : sum;
  }, 0);
  interface Spend { tier: string; revenueUsd: number; modal: number; transcription: number; clips: number; }
  const workspaces = new Map<string, Spend>();
  let modalUsd = 0, transcriptionUsd = 0, unattributedUsd = 0, clipsRendered = 0;
  for (const row of input.rows) {
    const usd = usageUsd(row.item, row.amount, input.scales);
    if (row.item === "transcription") transcriptionUsd += usd; else if (row.item === "clip") clipsRendered += row.amount; else modalUsd += usd;
    if (!row.workspaceId) { unattributedUsd += usd; continue; }
    const spend = workspaces.get(row.workspaceId) ?? { tier: row.tier ?? "unknown", modal: 0, transcription: 0, clips: 0,
      revenueUsd: row.status === "active" ? monthlyRevenueUsd({ tier: row.tier ?? "free", interval: row.interval, workspaces: 1, seats: row.seats }) * share : 0 };
    if (row.item === "transcription") spend.transcription += usd; else if (row.item === "clip") spend.clips += row.amount; else spend.modal += usd;
    workspaces.set(row.workspaceId, spend);
  }
  const sharedPerClip = clipsRendered > 0 ? shared / clipsRendered : 0;
  if (clipsRendered === 0) unattributedUsd += shared;
  const byPlan: Record<string, PlanMargin> = {};
  for (const tier of PRICING_TIER_ORDER) byPlan[tier] = emptyPlan();
  let revenueUsd = 0;
  for (const row of input.plans) {
    if (!isPaid(row.startTier, row.startStatus)) continue;
    const plan = entry(byPlan, row.startTier, emptyPlan), usd = monthlyRevenueUsd({ tier: row.startTier, interval: row.interval, workspaces: row.workspaces, seats: row.seats }) * share;
    plan.workspaces += row.workspaces;
    plan.revenueUsd += usd;
    revenueUsd += usd;
  }
  const margins: WorkspaceMargin[] = [];
  for (const [workspaceId, spend] of workspaces) {
    const costUsd = spend.modal + spend.transcription + spend.clips * sharedPerClip;
    const plan = entry(byPlan, spend.tier, emptyPlan);
    plan.costUsd += costUsd;
    if (costUsd > 0) margins.push({ workspaceId, tier: spend.tier, revenueUsd: cents(spend.revenueUsd), costUsd: cents(costUsd), marginUsd: cents(spend.revenueUsd - costUsd) });
  }
  for (const plan of Object.values(byPlan)) {
    plan.marginUsd = cents(plan.revenueUsd - plan.costUsd);
    plan.revenueUsd = cents(plan.revenueUsd);
    plan.costUsd = cents(plan.costUsd);
  }
  const totalUsd = modalUsd + transcriptionUsd + shared;
  const perClip = (usd: number) => clipsRendered > 0 ? Math.round(usd / clipsRendered * 10_000) / 10_000 : null;
  return {
    modalUsd: cents(modalUsd), transcriptionUsd: cents(transcriptionUsd), sharedUsd: cents(shared), totalUsd: cents(totalUsd),
    revenueUsd: cents(revenueUsd), marginUsd: cents(revenueUsd - totalUsd), unattributedUsd: cents(unattributedUsd), clipsRendered,
    costPerClipUsd: { modal: perClip(modalUsd), transcription: perClip(transcriptionUsd), shared: perClip(shared), total: perClip(totalUsd) },
    byPlan,
    worstWorkspaces: margins.sort((a, b) => a.marginUsd - b.marginUsd || a.workspaceId.localeCompare(b.workspaceId)).slice(0, WORST_WORKSPACES),
    scaling: input.scales,
  };
}

export function buildMrr(rows: MrrRow[]): MrrMetrics {
  const byTier: MrrMetrics["byTier"] = {};
  let totalUsd = 0;
  for (const row of rows) {
    const usd = monthlyRevenueUsd(row);
    const tier = entry(byTier, row.tier, () => ({ workspaces: 0, mrrUsd: 0 }));
    tier.workspaces += row.workspaces;
    tier.mrrUsd = cents(tier.mrrUsd + usd);
    totalUsd += usd;
  }
  return { totalUsd: cents(totalUsd), byTier };
}

/** Sections that read rows a Free Project's deletion takes with it. Social outcomes,
 * operations and generated images read events that outlive the Project instead. */
export const PURGEABLE_SECTIONS = ["projectsCreated", "importsSubmitted", "clipsSelected", "renders", "downloads", "socialScheduled", "publishDelay",
  "dubs", "failures", "timeToClips", "activeUsers", "sourceTypes", "cost"] as const;

/** Sections whose sources a window reaches past retention for. */
export function incompleteSections(window: TimeWindow, asOf: Date): string[] {
  const before = (ms: number) => window.from.getTime() < asOf.getTime() - ms;
  const sections = new Set([
    ...(before(PROJECT_PURGE_HOURS * HOUR_MS) ? PURGEABLE_SECTIONS : []),
    ...(before(WORKSPACE_EVENT_RETENTION_DAYS * DAY_MS) ? ["imports", "generations", "exports", "activeWorkspaces", "social", "timeToClips", "activation"] : []),
    ...(before(DISPATCH_RETENTION_DAYS * DAY_MS) ? ["lostJobs", "costAttribution"] : []),
    ...(before(ATTEMPT_RETENTION_DAYS * DAY_MS) ? ["queueWait", "failures", "cost"] : []),
  ]);
  return [...sections];
}

/** True when a Workspace paid at the window's start has no billing interval, or a
 * Business one no seat count: pricing it would be a guess, so margin is incomplete. */
export function missingPriceInputs(plans: readonly PlanRow[]): boolean {
  return plans.some(row => isPaid(row.startTier, row.startStatus) && (row.interval === null || (row.startTier === "business" && row.unknownSeats > 0)));
}

function buildChurn(plans: readonly PlanRow[]): WindowMetrics["churn"] {
  const churn = { ...emptyChurn(), byTier: {} as Record<string, ChurnCounts> };
  for (const row of plans) {
    if (!isPaid(row.startTier, row.startStatus)) continue;
    const tier = entry(churn.byTier, row.startTier, emptyChurn), left = isPaid(row.endTier, row.endStatus) ? 0 : row.workspaces;
    tier.paidAtStart += row.workspaces; tier.leftPaid += left;
    churn.paidAtStart += row.workspaces; churn.leftPaid += left;
  }
  for (const counts of [churn, ...Object.values(churn.byTier)]) counts.rate = counts.paidAtStart > 0 ? counts.leftPaid / counts.paidAtStart : null;
  return churn;
}

export function buildWindowMetrics(input: { window: TimeWindow; asOf: Date; rows: WindowRows; invoices: Map<CostProvider, ProviderInvoice>; scales: InvoiceScale[] }): WindowMetrics {
  const { rows } = input;
  const imports = outcomeBreakdown(rows.operations, "intake"), generations = outcomeBreakdown(rows.operations, "generation"), exports = outcomeBreakdown(rows.operations, "export");
  const renderByTier: WindowMetrics["renders"]["byTier"] = {};
  let rendersCompleted = 0, rendersFailed = 0;
  for (const row of rows.renders) { renderByTier[row.tier] = { completed: row.completed, failed: row.failed }; rendersCompleted += row.completed; rendersFailed += row.failed; }
  const social = { total: emptySocial(), byPlatform: {} as Record<string, SocialCounts>, publishDelayP95Seconds: publishDelayP95Seconds(rows.timing.publishDelays) };
  const socialFields: Record<string, Array<keyof SocialCounts>> = {
    social_scheduled: ["scheduled"], social_failed: ["failed"], social_needs_attention: ["needsAttention"],
  };
  const countPost = (platform: string, field: keyof SocialCounts) => { social.total[field] += 1; entry(social.byPlatform, platform || "unknown", emptySocial)[field] += 1; };
  for (const success of rows.socialSuccesses) {
    if (!success.earlier) countPost(success.platform, "published");
    if (success.inbox) countPost(success.platform, "sentToInbox");
  }
  let downloads = 0;
  const dubs = { completed: 0, failed: 0 }, generatedImages = { completed: 0, failed: 0 };
  for (const row of rows.ledger) {
    const fields = socialFields[row.type];
    if (fields) for (const field of fields) { social.total[field] += row.count; entry(social.byPlatform, row.platform || "unknown", emptySocial)[field] += row.count; }
    else if (row.type === "download_opened") downloads += row.count;
    else if (row.type === "dub_completed") dubs.completed += row.count;
    else if (row.type === "dub_failed") dubs.failed += row.count;
    else if (row.type === "image_succeeded") generatedImages.completed += row.count;
    else if (row.type === "image_failed") generatedImages.failed += row.count;
  }
  const queueWaitSeconds: Record<string, Percentiles> = {};
  let expiredAttempts = 0;
  for (const row of rows.attempts) { queueWaitSeconds[row.functionName] = { count: row.count, p50: row.waitP50, p90: row.waitP90 }; expiredAttempts += row.expired; }
  const subscriptions = { ...emptyChanges(), byTier: {} as Record<string, SubscriptionChanges> };
  for (const row of rows.subscriptions) {
    const change = classifyTierChange(row.previousTier, row.nextTier);
    if (!change) continue;
    subscriptions[change] += row.count;
    entry(subscriptions.byTier, change === "cancelled" || change === "downgraded" ? row.previousTier : row.nextTier, emptyChanges)[change] += row.count;
  }
  const succeeded = (outcomes: Outcomes) => outcomes.completed + outcomes.partial;
  const incomplete = incompleteSections(input.window, input.asOf);
  if (rows.timeToClips.uncertain > 0 && !incomplete.includes("timeToClips")) incomplete.push("timeToClips");
  if (missingPriceInputs(rows.plans)) incomplete.push("margin");
  const share = (count: number) => rows.activation.signups > 0 ? count / rows.activation.signups : null;
  return {
    from: input.window.from.toISOString(), to: input.window.to.toISOString(), incomplete,
    signups: rows.people.signups, activeWorkspaces: rows.people.activeWorkspaces, activeUsers: rows.people.activeUsers,
    projectsCreated: creationBreakdown(rows.creations, "project"), importsSubmitted: creationBreakdown(rows.creations, "import"), clipsSelected: creationBreakdown(rows.creations, "clip"),
    imports, generations, exports,
    renders: { completed: rendersCompleted, failed: rendersFailed, byTier: renderByTier, durationSeconds: { count: rows.timing.count, p50: rows.timing.p50, p90: rows.timing.p90 } },
    downloads, social, dubs, generatedImages,
    successRate: {
      import: rate(succeeded(imports), imports.failed), generation: rate(succeeded(generations), generations.failed), export: rate(succeeded(exports), exports.failed),
      render: rate(rendersCompleted, rendersFailed), publish: rate(social.total.published, social.total.failed),
      dub: rate(dubs.completed, dubs.failed), generatedImage: rate(generatedImages.completed, generatedImages.failed),
    },
    failures: rows.failures, timeToClipsSeconds: { count: rows.timeToClips.count, p50: rows.timeToClips.p50, p90: rows.timeToClips.p90 },
    activation: { ...rows.activation, firstClipsShare: share(rows.activation.firstClips), firstExportShare: share(rows.activation.firstExport) },
    churn: buildChurn(rows.plans),
    queueWaitSeconds,
    lostJobs: { deadLettered: rows.timing.deadLettered, expiredAttempts },
    subscriptions,
    cost: buildCost({ window: input.window, rows: rows.cost, plans: rows.plans, invoices: input.invoices, scales: input.scales }),
  };
}

/** What each invoiced provider's estimate is multiplied by. */
export async function readCostScales(database: Database, asOf: Date, invoices: Map<CostProvider, ProviderInvoice> = latestInvoices(PROVIDER_INVOICES)): Promise<InvoiceScale[]> {
  const usage = new Map<string, UsageRow[]>();
  for (const provider of ["modal", "transcription"] as const) {
    const invoice = invoices.get(provider), month = invoice && monthWindow(invoice.month);
    // A month past attempt retention cannot be estimated, so it does not scale anything.
    if (!invoice || !month || usage.has(invoice.month) || month.from.getTime() < asOf.getTime() - ATTEMPT_RETENTION_DAYS * DAY_MS) continue;
    usage.set(invoice.month, await readMonthUsage(database, month));
  }
  return costScales(usage, invoices);
}

/** One window and the one before it. Reads only; safe against the shared database. */
export async function readPlatformMetrics(database: Database, input: { window: MetricWindowName; end: Date; asOf?: Date; invoices?: readonly ProviderInvoice[] }): Promise<PlatformMetrics> {
  const asOf = input.asOf ?? input.end;
  const windows = metricWindows(input.window, input.end);
  const invoices = latestInvoices(input.invoices ?? PROVIDER_INVOICES);
  const scales = await readCostScales(database, asOf, invoices);
  const mrr = buildMrr(await readMrrRows(database));
  const build = async (window: TimeWindow) => buildWindowMetrics({ window, asOf, rows: await readWindowRows(database, window), invoices, scales });
  const [current, previous] = await Promise.all([build(windows.current), build(windows.previous)]);
  return { window: input.window, generatedAt: asOf.toISOString(), mrr, current, previous };
}
