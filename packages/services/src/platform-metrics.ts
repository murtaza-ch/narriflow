import { Prisma, type PrismaClient } from "@prisma/client";
import { BUSINESS_ADDITIONAL_SEAT_PRICE_CENTS, PLAN_CATALOG, PRICING_TIER_ORDER, type PricingTier } from "@narriflow/validators";
import { MODAL_FUNCTION_SIZES, modalUsdPerSecond, PROVIDER_INVOICES, TRANSCRIPTION_USD_PER_HOUR, type CostProvider, type ProviderInvoice } from "./operating-cost-rates";

/** Platform metrics: read-only aggregates over one time window, each compared with
 * the window of the same length before it. The daily Discord summary, the
 * `metrics:report` script and the hourly alerts all read these definitions, so they
 * never disagree. No rollup table: every source is read where it lives.
 *
 * Retention bounds what a window can see. Workspace Events and Execution Dispatches
 * are kept 30 days and Execution Attempts 90, so a window that starts earlier than
 * that lists the affected sections in `incomplete`. */

type Database = Pick<PrismaClient, "$queryRaw">;

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
export const METRIC_WINDOWS = { "1h": HOUR_MS, "24h": DAY_MS, "7d": 7 * DAY_MS, "30d": 30 * DAY_MS } as const;
export type MetricWindowName = keyof typeof METRIC_WINDOWS;
export interface TimeWindow { from: Date; to: Date; }

const WORKSPACE_EVENT_RETENTION_DAYS = 30;
const DISPATCH_RETENTION_DAYS = 30;
const ATTEMPT_RETENTION_DAYS = 90;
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

/** SQL bounds, so the alerts can pass the database clock and reports pass a fixed window. */
export interface SqlBounds { from: Prisma.Sql; to: Prisma.Sql; }
export const sqlBounds = (window: TimeWindow): SqlBounds => ({ from: Prisma.sql`(${window.from}::timestamp)`, to: Prisma.sql`(${window.to}::timestamp)` });
const within = (column: Prisma.Sql, bounds: SqlBounds) => Prisma.sql`${column} >= ${bounds.from} AND ${column} < ${bounds.to}`;
/** A guarded cast: a malformed id reads as no row instead of failing the whole report. */
const uuidOrNull = (text: Prisma.Sql) => Prisma.sql`(CASE WHEN ${text} ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (${text})::uuid END)`;

/** Operation outcomes. A cancel is neither a success nor a failure. */
export const FINISHED_STATES = ["completed", "partial", "failed"] as const;
/** The `generation_failures` alert reads intake and generation outcomes together. */
export const GENERATION_ALERT_KINDS = ["intake", "generation"] as const;
const sqlList = (values: readonly string[]) => Prisma.join(values.map(value => Prisma.sql`${value}`));

export const sharedMetricSql = {
  deadLettered: (bounds: SqlBounds) => Prisma.sql`(SELECT COUNT(*)::int FROM "ExecutionDispatch" WHERE ${within(Prisma.sql`"deadLetteredAt"`, bounds)})`,
  expiredAttempts: (bounds: SqlBounds) => Prisma.sql`(SELECT COUNT(*)::int FROM "ExecutionAttempt" WHERE status = 'expired' AND ${within(Prisma.sql`"finishedAt"`, bounds)})`,
  failedRenders: (bounds: SqlBounds) => Prisma.sql`(SELECT COUNT(*)::int FROM "ClipRender" WHERE status = 'failed' AND ${within(Prisma.sql`"completedAt"`, bounds)})`,
  finishedRenders: (bounds: SqlBounds) => Prisma.sql`(SELECT COUNT(*)::int FROM "ClipRender" WHERE status IN ('completed', 'failed') AND ${within(Prisma.sql`"completedAt"`, bounds)})`,
  generationOutcomes: (bounds: SqlBounds, states: readonly string[]) => Prisma.sql`(SELECT COUNT(*)::int FROM "WorkspaceEvent"
    WHERE type = 'operation.finished' AND subject -> 'operation' ->> 'kind' IN (${sqlList(GENERATION_ALERT_KINDS)})
      AND subject ->> 'state' IN (${sqlList(states)}) AND ${within(Prisma.sql`"createdAt"`, bounds)})`,
  publishFailures: (bounds: SqlBounds) => Prisma.sql`(SELECT COUNT(*)::int FROM "PublicationAnalyticsIntent" WHERE kind = 'social_failed' AND ${within(Prisma.sql`"createdAt"`, bounds)})`,
  /** Posted minus scheduled, for posts published in the window. */
  publishDelayP95Seconds: (bounds: SqlBounds) => Prisma.sql`(SELECT (percentile_cont(0.95) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM post."postedAt" - post."scheduledFor")))::double precision
    FROM "ProjectAnalyticsEvent" event JOIN "SocialPost" post ON post.id = ${uuidOrNull(Prisma.sql`event.metadata ->> 'socialPostId'`)}
    WHERE event.type = 'social_posted' AND ${within(Prisma.sql`event."createdAt"`, bounds)} AND post."scheduledFor" IS NOT NULL AND post."postedAt" IS NOT NULL)`,
};

// ---------------------------------------------------------------------------
// Result shapes: plain JSON, so an admin route can return them unchanged.

export type Tally = Record<string, number>;
export interface Breakdown { total: number; byTier: Tally; bySourceType: Tally; }
export type OutcomeState = "completed" | "partial" | "failed" | "cancelled";
export type Outcomes = Record<OutcomeState, number>;
export interface OutcomeBreakdown extends Outcomes { byTier: Record<string, Outcomes>; bySourceType: Record<string, Outcomes>; }
export interface Percentiles { count: number; p50: number | null; p90: number | null; }
export interface SocialCounts { scheduled: number; published: number; failed: number; }
export interface FailureReason { kind: string; code: string; count: number; }
export interface SubscriptionChanges { new: number; upgraded: number; downgraded: number; cancelled: number; }
export interface PlanMargin { workspaces: number; revenueUsd: number; costUsd: number; marginUsd: number; }
export interface WorkspaceMargin { workspaceId: string; tier: string; revenueUsd: number; costUsd: number; marginUsd: number; }
export interface InvoiceScale { provider: CostProvider; month: string; invoiceUsd: number; estimateUsd: number; factor: number; }

export interface CostMetrics {
  modalUsd: number; transcriptionUsd: number; sharedUsd: number; totalUsd: number;
  /** Cost that no Workspace could be named for: maintenance work, or a pruned dispatch. */
  unattributedUsd: number;
  clipsRendered: number;
  costPerClipUsd: { modal: number | null; transcription: number | null; shared: number | null; total: number | null };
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
  timeToClipsSeconds: Percentiles;
  queueWaitSeconds: Record<string, Percentiles>;
  lostJobs: { deadLettered: number; expiredAttempts: number };
  subscriptions: SubscriptionChanges & { byTier: Record<string, SubscriptionChanges> };
  cost: CostMetrics;
}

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
const emptySocial = (): SocialCounts => ({ scheduled: 0, published: 0, failed: 0 });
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
export interface RenderTimingRow { count: number; p50: number | null; p90: number | null; deadLettered: number; publishDelayP95Seconds: number | null; }
export interface LedgerRow { type: string; platform: string; count: number; }
export interface AttemptRow { functionName: string; count: number; waitP50: number | null; waitP90: number | null; expired: number; }
export interface SubscriptionRow { previousTier: string; nextTier: string; count: number; }
export interface CostRow { workspaceId: string | null; tier: string | null; status: string | null; interval: string | null; seats: number; item: string; amount: number; }
export interface MrrRow { tier: string; interval: string | null; workspaces: number; seats: number; }
export interface UsageRow { item: string; amount: number; }

export interface WindowRows {
  operations: OperationRow[]; creations: CreationRow[]; people: PeopleRow; renders: RenderRow[]; timing: RenderTimingRow;
  timeToClips: Percentiles; ledger: LedgerRow[]; failures: FailureReason[]; attempts: AttemptRow[]; subscriptions: SubscriptionRow[]; cost: CostRow[];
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
  const [operations, creations, people, renders, timing, timeToClips, ledger, failures, attempts, subscriptions, cost] = [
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
      WHERE render.status IN ('completed', 'failed') AND ${at(`render."completedAt"`)} GROUP BY 1`),
    (await query<RenderTimingRow>(database, Prisma.sql`/* metric:timing */
      SELECT COUNT(*)::int AS count,
        (percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM "completedAt" - "startedAt")))::double precision AS p50,
        (percentile_cont(0.9) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM "completedAt" - "startedAt")))::double precision AS p90,
        ${sharedMetricSql.deadLettered(bounds)} AS "deadLettered", ${sharedMetricSql.publishDelayP95Seconds(bounds)} AS "publishDelayP95Seconds"
      FROM "ClipRender" WHERE status = 'completed' AND "startedAt" IS NOT NULL AND ${at(`"completedAt"`)}`))[0] ?? { count: 0, p50: null, p90: null, deadLettered: 0, publishDelayP95Seconds: null },
    // Project created to its first finished generation. Projects from the day before
    // the window count, so a long job that finishes just inside it is not dropped.
    (await query<Percentiles>(database, Prisma.sql`/* metric:time_to_clips */
      SELECT COUNT(*)::int AS count, (percentile_cont(0.5) WITHIN GROUP (ORDER BY seconds))::double precision AS p50, (percentile_cont(0.9) WITHIN GROUP (ORDER BY seconds))::double precision AS p90
      FROM (SELECT DISTINCT ON (project.id) EXTRACT(EPOCH FROM event."occurredAt" - project."createdAt") AS seconds
        FROM "WorkspaceEvent" event JOIN "Project" project ON project.id = ${uuidOrNull(Prisma.sql`event.subject ->> 'projectId'`)}
        WHERE event.type = 'operation.finished' AND event.subject -> 'operation' ->> 'kind' = 'generation' AND event.subject ->> 'state' IN ('completed', 'partial')
          AND ${at(`event."createdAt"`)} AND project."createdAt" >= ${bounds.from} - interval '1 day'
        ORDER BY project.id, event."occurredAt") first_generation`))[0] ?? { count: 0, p50: null, p90: null },
    await query<LedgerRow>(database, Prisma.sql`/* metric:ledger */
      SELECT type::text AS type, COALESCE(platform::text, '') AS platform, COUNT(*)::int AS count FROM "ProjectAnalyticsEvent"
        WHERE type IN ('download_opened', 'social_scheduled', 'social_posted') AND ${at(`"createdAt"`)} GROUP BY 1, 2
      UNION ALL SELECT 'social_failed', post.platform::text, COUNT(*)::int FROM "PublicationAnalyticsIntent" intent JOIN "SocialPost" post ON post.id = intent."socialPostId"
        WHERE intent.kind = 'social_failed' AND ${at(`intent."createdAt"`)} GROUP BY 2
      UNION ALL SELECT 'dub_' || status::text, '', COUNT(*)::int FROM "ClipDub" WHERE status IN ('completed', 'failed') AND ${at(`"updatedAt"`)} GROUP BY 1
      UNION ALL SELECT 'image_' || COALESCE(metadata ->> 'outcome', 'unknown'), '', COUNT(*)::int FROM "ProgramAnalyticsEvent"
        WHERE type = 'generated_asset_settled' AND ${at(`"createdAt"`)} GROUP BY 1`),
    await query<FailureReason>(database, Prisma.sql`/* metric:failures */
      SELECT kind, code, count FROM (SELECT kind, code, count, ROW_NUMBER() OVER (PARTITION BY kind ORDER BY count DESC, code) AS rank FROM (
        SELECT 'workflow:' || stage AS kind, COALESCE("errorCode", 'unknown') AS code, COUNT(*)::int AS count FROM "WorkflowRun" WHERE status = 'failed' AND ${at(`"updatedAt"`)} GROUP BY 1, 2
        UNION ALL SELECT 'execution:' || "functionName", COALESCE("failureCode", status), COUNT(*)::int FROM "ExecutionAttempt" WHERE status IN ('failed', 'expired') AND ${at(`"finishedAt"`)} GROUP BY 1, 2
        UNION ALL SELECT 'render', COALESCE("errorCode", 'unknown'), COUNT(*)::int FROM "ClipRender" WHERE status = 'failed' AND ${at(`"completedAt"`)} GROUP BY 1, 2
        UNION ALL SELECT 'publish', COALESCE(payload ->> 'code', 'unknown'), COUNT(*)::int FROM "PublicationAnalyticsIntent" WHERE kind = 'social_failed' AND ${at(`"createdAt"`)} GROUP BY 1, 2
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
      SELECT "previousTier"::text AS "previousTier", "nextTier"::text AS "nextTier", COUNT(*)::int AS count FROM "WorkspaceBillingTransition"
      WHERE "previousTier" <> "nextTier" AND ${at(`"effectiveAt"`)} GROUP BY 1, 2`),
    await readCostRows(database, bounds),
  ];
  return { operations, creations, people, renders, timing, timeToClips, ledger, failures, attempts, subscriptions, cost };
}

/** Modal seconds, transcribed audio seconds and rendered clips per Workspace. An attempt
 * finds its Workspace through its dispatch's subject. */
function readCostRows(database: Database, bounds: SqlBounds): Promise<CostRow[]> {
  const subject = (kind: string) => Prisma.sql`attempt."subjectKind" = ${kind} AND`;
  return query<CostRow>(database, Prisma.sql`/* metric:cost */
    WITH attempt AS (
      SELECT run."functionName", EXTRACT(EPOCH FROM run."finishedAt" - run."processStartedAt")::double precision AS seconds, dispatch."subjectKind", ${uuidOrNull(Prisma.sql`dispatch."subjectId"`)} AS subject
      FROM "ExecutionAttempt" run LEFT JOIN "ExecutionDispatch" dispatch ON dispatch.id = run."dispatchId"
      WHERE ${within(Prisma.sql`run."finishedAt"`, bounds)} AND run."processStartedAt" IS NOT NULL AND run."functionName" IN (${sqlList(MODAL_FUNCTIONS)})
    ), located AS (
      SELECT attempt."functionName" AS item, attempt.seconds AS amount,
        COALESCE(group_run."projectId", preparation."projectId", job."projectId", workflow."projectId", post."projectId", media."projectId") AS "projectId"
      FROM attempt
        LEFT JOIN "RenderGroup" render_group ON ${subject("render_group")} render_group.id = attempt.subject
        LEFT JOIN "WorkflowRun" group_run ON group_run.id = render_group."workflowRunId"
        LEFT JOIN "ClipPreparation" preparation ON ${subject("clip_preparation")} preparation.id = attempt.subject
        LEFT JOIN "IngestJob" job ON ${subject("ingest_job")} job.id = attempt.subject
        LEFT JOIN "WorkflowRun" workflow ON ${subject("workflow_run")} workflow.id = attempt.subject
        LEFT JOIN "SocialPost" post ON ${subject("social_publication")} post.id = attempt.subject
        LEFT JOIN "GeneratedMediaJob" media ON ${subject("generated_media")} media.id = attempt.subject
      UNION ALL SELECT 'transcription', "durationSeconds"::double precision, "projectId" FROM "Transcript"
        WHERE status = 'completed' AND provider = 'elevenlabs' AND "durationSeconds" IS NOT NULL AND ${within(Prisma.sql`"completedAt"`, bounds)}
      UNION ALL SELECT 'clip', 1, clip."projectId" FROM "ClipRender" render JOIN "Clip" clip ON clip.id = render."clipId"
        WHERE render.status = 'completed' AND ${within(Prisma.sql`render."completedAt"`, bounds)}
    )
    SELECT workspace.id::text AS "workspaceId", workspace."pricingTier"::text AS tier, workspace.status::text AS status, account."billingInterval" AS interval,
      COALESCE(account."synchronizedAdditionalSeats", 0)::int AS seats, located.item, SUM(located.amount)::double precision AS amount
    FROM located LEFT JOIN "Project" project ON project.id = located."projectId" LEFT JOIN "Workspace" workspace ON workspace.id = project."workspaceId"
      LEFT JOIN "WorkspaceBillingAccount" account ON account."workspaceId" = workspace.id
    GROUP BY 1, 2, 3, 4, 5, 6`);
}

/** Active paid Workspaces now. Pending and restricted Workspaces are not counted as revenue. */
export function readMrrRows(database: Database): Promise<MrrRow[]> {
  return query<MrrRow>(database, Prisma.sql`/* metric:mrr */
    SELECT workspace."pricingTier"::text AS tier, account."billingInterval" AS interval, COUNT(*)::int AS workspaces, COALESCE(SUM(COALESCE(account."synchronizedAdditionalSeats", 0)), 0)::int AS seats
    FROM "Workspace" workspace LEFT JOIN "WorkspaceBillingAccount" account ON account."workspaceId" = workspace.id
    WHERE workspace.status = 'active' AND workspace."pricingTier" <> 'free' GROUP BY 1, 2`);
}

/** What the rates estimate for an invoice's month, to scale against the invoice. */
export function readMonthUsage(database: Database, month: TimeWindow): Promise<UsageRow[]> {
  const bounds = sqlBounds(month);
  return query<UsageRow>(database, Prisma.sql`/* metric:invoice_month */
    SELECT "functionName" AS item, COALESCE(SUM(EXTRACT(EPOCH FROM "finishedAt" - "processStartedAt")), 0)::double precision AS amount FROM "ExecutionAttempt"
      WHERE ${within(Prisma.sql`"finishedAt"`, bounds)} AND "processStartedAt" IS NOT NULL AND "functionName" IN (${sqlList(MODAL_FUNCTIONS)}) GROUP BY 1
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
 * month and split by rendered clip. */
export function buildCost(input: { window: TimeWindow; rows: CostRow[]; mrr: MrrRow[]; invoices: Map<CostProvider, ProviderInvoice>; scales: InvoiceScale[] }): CostMetrics {
  const windowMs = input.window.to.getTime() - input.window.from.getTime();
  const share = windowMs / AVERAGE_MONTH_MS;
  const factor = (provider: CostProvider) => input.scales.find(scale => scale.provider === provider)?.factor ?? 1;
  const shared = [...input.invoices.values()].filter(invoice => invoice.provider !== "modal" && invoice.provider !== "transcription").reduce((sum, invoice) => {
    const month = monthWindow(invoice.month);
    return month ? sum + invoice.usd * windowMs / (month.to.getTime() - month.from.getTime()) : sum;
  }, 0);
  interface Spend { tier: string; revenueUsd: number; modal: number; transcription: number; clips: number; }
  const workspaces = new Map<string, Spend>();
  let modalUsd = 0, transcriptionUsd = 0, unattributedUsd = 0, clipsRendered = 0;
  for (const row of input.rows) {
    const usd = row.item === "clip" ? 0 : row.item === "transcription" ? row.amount / 3600 * TRANSCRIPTION_USD_PER_HOUR * factor("transcription") : row.amount * modalUsdPerSecond(row.item) * factor("modal");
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
  for (const row of input.mrr) {
    const plan = entry(byPlan, row.tier, emptyPlan);
    plan.workspaces += row.workspaces;
    plan.revenueUsd += monthlyRevenueUsd(row) * share;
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
    modalUsd: cents(modalUsd), transcriptionUsd: cents(transcriptionUsd), sharedUsd: cents(shared), totalUsd: cents(totalUsd), unattributedUsd: cents(unattributedUsd), clipsRendered,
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

/** Sections whose sources a window reaches past retention for. */
export function incompleteSections(window: TimeWindow, asOf: Date): string[] {
  const before = (days: number) => window.from.getTime() < asOf.getTime() - days * DAY_MS;
  return [
    ...(before(WORKSPACE_EVENT_RETENTION_DAYS) ? ["imports", "generations", "exports", "activeWorkspaces", "timeToClips"] : []),
    ...(before(DISPATCH_RETENTION_DAYS) ? ["lostJobs", "costAttribution"] : []),
    ...(before(ATTEMPT_RETENTION_DAYS) ? ["queueWait", "failures", "cost"] : []),
  ];
}

export function buildWindowMetrics(input: { window: TimeWindow; asOf: Date; rows: WindowRows; mrr: MrrRow[]; invoices: Map<CostProvider, ProviderInvoice>; scales: InvoiceScale[] }): WindowMetrics {
  const { rows } = input;
  const imports = outcomeBreakdown(rows.operations, "intake"), generations = outcomeBreakdown(rows.operations, "generation"), exports = outcomeBreakdown(rows.operations, "export");
  const renderByTier: WindowMetrics["renders"]["byTier"] = {};
  let rendersCompleted = 0, rendersFailed = 0;
  for (const row of rows.renders) { renderByTier[row.tier] = { completed: row.completed, failed: row.failed }; rendersCompleted += row.completed; rendersFailed += row.failed; }
  const social = { total: emptySocial(), byPlatform: {} as Record<string, SocialCounts>, publishDelayP95Seconds: rows.timing.publishDelayP95Seconds };
  let downloads = 0;
  const dubs = { completed: 0, failed: 0 }, generatedImages = { completed: 0, failed: 0 };
  for (const row of rows.ledger) {
    const field = row.type === "social_scheduled" ? "scheduled" : row.type === "social_posted" ? "published" : row.type === "social_failed" ? "failed" : null;
    if (field) { social.total[field] += row.count; entry(social.byPlatform, row.platform || "unknown", emptySocial)[field] += row.count; }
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
  return {
    from: input.window.from.toISOString(), to: input.window.to.toISOString(), incomplete: incompleteSections(input.window, input.asOf),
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
    failures: rows.failures, timeToClipsSeconds: rows.timeToClips, queueWaitSeconds,
    lostJobs: { deadLettered: rows.timing.deadLettered, expiredAttempts },
    subscriptions,
    cost: buildCost({ window: input.window, rows: rows.cost, mrr: input.mrr, invoices: input.invoices, scales: input.scales }),
  };
}

/** One window and the one before it. Reads only; safe against the shared database. */
export async function readPlatformMetrics(database: Database, input: { window: MetricWindowName; end: Date; asOf?: Date; invoices?: readonly ProviderInvoice[] }): Promise<PlatformMetrics> {
  const asOf = input.asOf ?? input.end;
  const windows = metricWindows(input.window, input.end);
  const invoices = latestInvoices(input.invoices ?? PROVIDER_INVOICES);
  const usage = new Map<string, UsageRow[]>();
  for (const provider of ["modal", "transcription"] as const) {
    const invoice = invoices.get(provider), month = invoice && monthWindow(invoice.month);
    // A month past attempt retention cannot be estimated, so it does not scale anything.
    if (!invoice || !month || usage.has(invoice.month) || month.from.getTime() < asOf.getTime() - ATTEMPT_RETENTION_DAYS * DAY_MS) continue;
    usage.set(invoice.month, await readMonthUsage(database, month));
  }
  const scales = costScales(usage, invoices);
  const mrr = await readMrrRows(database);
  const build = async (window: TimeWindow) => buildWindowMetrics({ window, asOf, rows: await readWindowRows(database, window), mrr, invoices, scales });
  return { window: input.window, generatedAt: asOf.toISOString(), mrr: buildMrr(mrr), current: await build(windows.current), previous: await build(windows.previous) };
}
