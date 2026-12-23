import { databaseIsolateId } from "@narriflow/db/client";
import {
  Prisma,
  type PrismaClient,
  type ProcessingIntakeKind,
  type ProcessingUsageReservation,
  type ProcessingUsageState,
} from "@prisma/client";
import {
  creditDebitSeconds,
  creditsForSourceSeconds,
  sourceExceedsLimit,
  lowestTier,
  planDefinition,
  processingPeriodEnd,
  processingPeriodStart,
  resolvePricingTier,
  sourceProbeSchema,
  type PricingTier,
} from "@narriflow/validators";
import {
  ExpectedDomainFailureError,
  type ExpectedDomainFailureCatalog,
} from "./expected-domain-failure";
import { readExecutionAdmission, assertExecutionAdmissionOpen, type ExecutionAdmission } from "./execution-admission";
import type { MaintenancePage, MaintenancePageResult } from "./execution-maintenance";
import { packageRunKeyPattern } from "./render-run-kind";
import { releaseExpiredContentCredits } from "./content-credits";
import { releaseStrandedDubCredits } from "./dub-credits";
import { releaseExpiredSpeechCleanupHolds } from "./speech-cleanup-analysis";
import { readWorkspaceLimits, WORKSPACE_LIMIT_OVERRIDE_SELECT, type WorkspaceLimits, workspaceLimits } from "./workspace-limits";

type Tx = Prisma.TransactionClient;

/** Interactive-transaction bounds for any transaction that admits, settles,
 * or resizes usage. Admissions can queue on the Workspace lock under bursts,
 * so Prisma's 2 s wait and 5 s lifetime defaults are too short. */
export const PROCESSING_USAGE_TRANSACTION = {
  maxWait: 10_000,
  timeout: 20_000,
} as const;
type Db = Tx | PrismaClient;

export const processingUsageFailureCatalog = {
  credits_exhausted: "payment_required",
  upload_too_long: "unprocessable",
  workspace_processing_capacity_reached: "rate_limited",
  /** The intake's reservation was released (for example by the stranded
   * sweep) before settlement; a manual retry re-admits it. */
  credits_reservation_released: "conflict",
} as const satisfies ExpectedDomainFailureCatalog<string>;

export type ProcessingUsageFailureCode =
  keyof typeof processingUsageFailureCatalog;

/** Retry guidance for a capacity refusal; capacity frees as soon as one
 * in-flight video reaches a terminal state. */
const CAPACITY_RETRY_AFTER_SECONDS = 60;
const MAX_REASON_LENGTH = 120;
/** A reservation this quiet can be stranded; younger ones may still be settling. */
const STRANDED_RESERVATION_GRACE_MS = 10 * 60_000;

export type ProcessingUsageFailureDetails =
  | {
      tier: PricingTier;
      limitCredits: number;
      remainingCredits: number;
      /** Settled plus reserved credits this period. Unlike `limit - remaining`,
       * it survives a downgrade that leaves spending above the limit. */
      spentCredits: number;
      requestedCredits: number | null;
      renewsAt: string;
      /** The part of `limitCredits` that staff granted; absent when none. */
      grantedCredits?: number;
    }
  | {
      tier: PricingTier;
      maxSeconds: number;
      seconds: number;
      limitCredits: number;
      /** Settled plus reserved credits this period, so an upgrade offer can
       * require room for this video's credits as well as its length. */
      spentCredits: number;
      requestedCredits: number;
      grantedCredits?: number;
    }
  | { tier: PricingTier; inFlight: number; inFlightLimit: number }
  | { tier: PricingTier };

export class ProcessingUsageError extends ExpectedDomainFailureError<
  ProcessingUsageFailureCode,
  ProcessingUsageFailureDetails
> {
  constructor(input: {
    code: ProcessingUsageFailureCode;
    message: string;
    details: ProcessingUsageFailureDetails;
    retryAfterSeconds?: number;
  }) {
    super({ ...input, kind: processingUsageFailureCatalog[input.code] });
    this.name = "ProcessingUsageError";
  }
}

export function isProcessingUsageFailureCode(
  code: string | null | undefined,
): code is ProcessingUsageFailureCode {
  return Boolean(code && Object.hasOwn(processingUsageFailureCatalog, code));
}

/** How a refusal names whose limit it is: the plan's, or one staff raised for this Workspace. */
function whoseLimit(tier: PricingTier, limit: number, planLimit: number) {
  return limit === planLimit ? `on the ${planDefinition(tier).name} plan` : "for this workspace";
}

function creditsExhausted(input: {
  tier: PricingTier;
  limits: WorkspaceLimits;
  granted: number;
  periodStart: Date;
  remainingSeconds: number;
  requestedSeconds: number | null;
  /** What needs the credits, for the message: a video unless named. */
  subject?: string;
}) {
  const plan = planDefinition(input.tier);
  const allowance = input.limits.monthlyCredits;
  const limitCredits = allowance + input.granted;
  const credits = limitCredits === plan.limits.monthlyCredits ? `${plan.name} credits` : "credits";
  // Ledger debits are whole credits, so remaining seconds are a multiple of 60.
  const remainingCredits = Math.max(0, Math.floor(input.remainingSeconds / 60));
  // `remainingSeconds` is unclamped, so a downgrade below current spending still reports the real total.
  const spentCredits = Math.max(0, limitCredits - Math.floor(input.remainingSeconds / 60));
  const requestedCredits =
    input.requestedSeconds === null
      ? null
      : creditsForSourceSeconds(input.requestedSeconds);
  const renewsAt = processingPeriodEnd(input.periodStart);
  const renewal = renewsAt.toISOString().slice(0, 10);
  // Only promise more credits when a bigger monthly allowance would cover this video.
  const needed = spentCredits + (requestedCredits ?? 1);
  const biggerPlan = lowestTier((candidate) => candidate.limits.monthlyCredits + input.granted >= needed && candidate.limits.monthlyCredits > allowance);
  const upgradeNote = biggerPlan ? ", or upgrade for more" : "";
  return new ProcessingUsageError({
    code: "credits_exhausted",
    message:
      requestedCredits === null || remainingCredits <= 0
        ? `This workspace has used its ${limitCredits} ${credits} for this month. Credits renew on ${renewal} (UTC)${upgradeNote}.`
        : `${input.subject ?? "This video"} needs ${requestedCredits} ${requestedCredits === 1 ? "credit" : "credits"}, but the workspace has ${remainingCredits} of ${limitCredits} ${credits} left this month. Credits renew on ${renewal} (UTC)${upgradeNote}.`,
    details: {
      tier: input.tier,
      limitCredits,
      remainingCredits,
      spentCredits,
      requestedCredits,
      renewsAt: renewsAt.toISOString(),
      ...(input.granted > 0 ? { grantedCredits: input.granted } : {}),
    },
  });
}

function tooLong(input: {
  tier: PricingTier;
  limits: WorkspaceLimits;
  granted: number;
  seconds: number;
  remainingSeconds: number;
}) {
  const { tier, limits, granted, seconds } = input;
  const maxSeconds = limits.maxSourceSeconds;
  const spentCredits = Math.max(0, limits.monthlyCredits + granted - Math.floor(input.remainingSeconds / 60));
  const requestedCredits = creditsForSourceSeconds(seconds);
  // Only promise longer videos when a plan admits both this length and its credits
  // (Pro and Business share a three-hour ceiling).
  const longerPlan = lowestTier(
    (candidate) =>
      candidate.limits.maxSourceSeconds >= seconds &&
      candidate.limits.maxSourceSeconds > maxSeconds &&
      Math.max(candidate.limits.monthlyCredits, limits.monthlyCredits) + granted >= spentCredits + requestedCredits,
  );
  return new ProcessingUsageError({
    code: "upload_too_long",
    message: `This video is ${Math.ceil(seconds / 60)} min, over the ${Math.round(
      maxSeconds / 60,
    )}-min per-video limit ${whoseLimit(tier, maxSeconds, planDefinition(tier).limits.maxSourceSeconds)}. ${longerPlan ? "Upgrade for longer videos." : "Choose a shorter video."}`,
    details: { tier, maxSeconds, seconds, limitCredits: limits.monthlyCredits + granted, spentCredits, requestedCredits, ...(granted > 0 ? { grantedCredits: granted } : {}) },
  });
}

function reservationReleased(tier: PricingTier) {
  return new ProcessingUsageError({
    code: "credits_reservation_released",
    message: "This video's credit reservation was released before processing started. Retry the import to reserve credits again.",
    details: { tier },
  });
}

function capacityReached(tier: PricingTier, inFlight: number, limit: number) {
  return new ProcessingUsageError({
    code: "workspace_processing_capacity_reached",
    message: `This workspace already has ${inFlight} of ${limit} videos processing ${whoseLimit(tier, limit, planDefinition(tier).limits.processingCapacity)}. Try again when one finishes.`,
    details: { tier, inFlight, inFlightLimit: limit },
    retryAfterSeconds: CAPACITY_RETRY_AFTER_SECONDS,
  });
}

function inactiveWorkspace() {
  return new ExpectedDomainFailureError({
    code: "project_access_denied",
    kind: "forbidden",
    message: "This workspace can't start new processing.",
  });
}

function knownSeconds(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;
}

function boundedReason(reason: string) {
  return reason.trim().slice(0, MAX_REASON_LENGTH) || "unspecified";
}

export interface ProcessingUsageReservationView {
  projectId: string;
  workspaceId: string;
  intakeKind: ProcessingIntakeKind;
  state: ProcessingUsageState;
  periodStart: Date;
  reservedSeconds: number;
  settledSeconds: number | null;
}

function view(row: ProcessingUsageReservation): ProcessingUsageReservationView {
  return {
    projectId: row.projectId,
    workspaceId: row.workspaceId,
    intakeKind: row.intakeKind,
    state: row.state,
    periodStart: row.periodStart,
    reservedSeconds: row.reservedSeconds,
    settledSeconds: row.settledSeconds,
  };
}

export type ProcessingUsageSettlement =
  /** The Project's credits are settled. `charged` is false when an earlier
   * speech-to-text admission already settled them. */
  | { outcome: "settled"; charged: boolean; settledSeconds: number }
  /** The reservation was released inside the caller's transaction. The caller
   * records the intake failure in the same transaction and commits. */
  | { outcome: "refused"; failure: ExpectedDomainFailureError }
  /** Ingest has not produced a measured source yet. Nothing changed. */
  | { outcome: "not_ready" };

/** Every limit here is the effective one: the plan, a staff override and, for credits, grants. */
export interface ProcessingUsageSummary {
  tier: PricingTier;
  usedCredits: number;
  reservedCredits: number;
  limitCredits: number;
  /** The plan's own monthly allowance. */
  planCredits: number;
  /** Credits staff granted for this month, already in `limitCredits`. */
  grantedCredits: number;
  remainingCredits: number;
  /** Start of the UTC month these credits belong to. */
  periodStart: Date;
  /** When the next month's credits become available (UTC). */
  renewsAt: Date;
  inFlight: number;
  inFlightLimit: number;
  maxUploadSeconds: number;
  socialDestinations: number;
  libraryStorageBytes: number;
}

export interface ProcessingUsageLogRecord {
  level: "info" | "warn";
  message: string;
  intent:
    | "reserve"
    | "fit"
    | "settle"
    | "release"
    | "refund"
    | "reconcile";
  disposition: string;
  workspaceId: string;
  projectId: string;
  intakeKind?: ProcessingIntakeKind;
  previousState?: ProcessingUsageState | null;
  nextState?: ProcessingUsageState;
  previousReservedSeconds?: number;
  reservedSeconds?: number;
  settledSeconds?: number | null;
  remainingSeconds?: number;
  inFlight?: number;
  reason?: string;
  failureCode?: string;
}

export interface ProcessingUsageDependencies {
  prisma: PrismaClient;
  now?: () => Date;
  log?: (record: ProcessingUsageLogRecord) => void;
}

/**
 * Processing Usage owns credit admission, reservation sizing, settlement from
 * the probed duration, release, operator refunds, the usage read model, and
 * Processing Capacity. Every mutation that can change another admission's
 * answer serializes on one transaction-scoped Workspace lock. Lock order is
 * fixed: this Workspace lock first, then any Project generation lock, then
 * row locks. Release only frees credits, so it is a lock-free compare-and-set.
 *
 * An import costs one credit per started minute of source media. The ledgers
 * store every debit as whole credits in seconds (multiples of 60); per-video
 * duration caps compare the source's real seconds before rounding. AI cleanups
 * and dubs keep their debits in tables of their own and share the balance.
 */
/** A usage-lock wait at least this long is logged. */
export const WORKSPACE_USAGE_LOCK_WAIT_LOG_MS = 500;

/**
 * Takes the transaction-scoped Workspace usage lock. Lock order: this lock,
 * then any Project generation lock, then row locks.
 *
 * Exclusive is for a transaction that reads then writes the ledger, derives
 * capacity for an admission, or changes Workspace access. Every other
 * execution transaction that must not interleave with those takes shared.
 * A transaction that took shared must never later request exclusive on the
 * same key: that is a lock upgrade, and two such transactions deadlock.
 *
 * A wait of 500 ms or more is logged as `workspace_usage_lock_wait`. A waiter
 * killed mid-wait leaves no line.
 */
export async function lockWorkspaceUsage(
  tx: Tx,
  workspaceId: string,
  mode: "exclusive" | "shared" = "exclusive",
  clock: () => number = () => performance.now(),
) {
  // A distinct key namespace from the Project generation lock, which hashes
  // the bare Project ID.
  const key = `processing_usage:${workspaceId}`;
  const startedAt = clock();
  if (mode === "shared") await tx.$queryRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${key}, 0)) IS NULL AS "locked"`;
  else await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0)) IS NULL AS "locked"`;
  const elapsedMs = clock() - startedAt;
  if (elapsedMs >= WORKSPACE_USAGE_LOCK_WAIT_LOG_MS) {
    console.warn(JSON.stringify({ level: "warn", message: "workspace_usage_lock_wait", mode, waitedMs: Math.round(elapsedMs), workspaceId, isolate: databaseIsolateId() }));
  }
}

export class ProcessingUsage {
  private readonly now: () => Date;
  private readonly log: (record: ProcessingUsageLogRecord) => void;

  constructor(private readonly deps: ProcessingUsageDependencies) {
    this.now = deps.now ?? (() => new Date());
    this.log =
      deps.log ??
      ((record) => console.warn(JSON.stringify(record)));
  }

  private lockWorkspace(tx: Tx, workspaceId: string) {
    return lockWorkspaceUsage(tx, workspaceId);
  }

  /** `at` decides which overrides count: now, or when work already under way was accepted. */
  private async workspaceTier(db: Db, workspaceId: string, at: Date = this.now()) {
    const workspace = await db.workspace.findUnique({
      where: { id: workspaceId },
      select: { pricingTier: true, status: true, limitOverrides: { select: WORKSPACE_LIMIT_OVERRIDE_SELECT } },
    });
    if (!workspace) throw new Error("processing_usage_workspace_missing");
    const tier = resolvePricingTier(workspace.pricingTier);
    return {
      tier,
      status: workspace.status,
      limits: workspaceLimits(tier, workspace.limitOverrides, at),
    };
  }

  /** Settled and held seconds of one month, intakes plus Speech Cleanup
   * Analyses, dubs and Repurpose requests, and its unrevoked credit grants, read
   * in one snapshot. A cleanup or Repurpose hold counts only until it expires,
   * so a crashed attempt stops holding credits before the sweep releases it. */
  private async periodUsage(db: Db, workspaceId: string, periodStart: Date) {
    const now = this.now();
    const rows = await db.$queryRaw<
      Array<{ settled: number; reserved: number; granted: number }>
    >`
      SELECT (intake."settled" + cleanup."settled" + dubs."settled" + content."settled")::int AS "settled",
        (intake."reserved" + cleanup."reserved" + dubs."reserved" + content."reserved")::int AS "reserved", grants."granted"
      FROM (
        SELECT COALESCE(SUM("settledSeconds") FILTER (WHERE "state" = 'settled'), 0) AS "settled",
          COALESCE(SUM("reservedSeconds") FILTER (WHERE "state" = 'reserved'), 0) AS "reserved"
        FROM "ProcessingUsageReservation"
        WHERE "workspaceId" = ${workspaceId}::uuid AND "periodStart" = ${periodStart}
      ) intake, (
        SELECT COALESCE(SUM("debitSeconds") FILTER (WHERE "state" = 'settled'), 0) AS "settled",
          COALESCE(SUM("debitSeconds") FILTER (WHERE "state" = 'reserved' AND "expiresAt" > (${now}::timestamp)), 0) AS "reserved"
        FROM "SpeechCleanupAnalysis"
        WHERE "workspaceId" = ${workspaceId}::uuid AND "periodStart" = ${periodStart}
      ) cleanup, (
        SELECT COALESCE(SUM("debitSeconds") FILTER (WHERE "state" = 'settled'), 0) AS "settled",
          COALESCE(SUM("debitSeconds") FILTER (WHERE "state" = 'reserved'), 0) AS "reserved"
        FROM "DubCreditDebit"
        WHERE "workspaceId" = ${workspaceId}::uuid AND "periodStart" = ${periodStart}
      ) dubs, (
        SELECT COALESCE(SUM("debitSeconds") FILTER (WHERE "state" = 'settled'), 0) AS "settled",
          COALESCE(SUM("debitSeconds") FILTER (WHERE "state" = 'reserved' AND "expiresAt" > (${now}::timestamp)), 0) AS "reserved"
        FROM "ContentCreditDebit"
        WHERE "workspaceId" = ${workspaceId}::uuid AND "periodStart" = ${periodStart}
      ) content, (
        SELECT COALESCE(SUM("credits"), 0)::int AS "granted"
        FROM "WorkspaceCreditGrant"
        WHERE "workspaceId" = ${workspaceId}::uuid AND "periodStart" = ${periodStart} AND "revokedAt" IS NULL
      ) grants
    `;
    return { settled: rows[0]?.settled ?? 0, reserved: rows[0]?.reserved ?? 0, granted: rows[0]?.granted ?? 0 };
  }

  /**
   * Admits a feature debit (an AI cleanup, a dub or a Repurpose request)
   * against the same monthly credits, in the caller's transaction. The caller read execution
   * admission and holds the exclusive Workspace usage lock. Refuses a closed
   * admission, an inactive Workspace, and a debit above the remaining
   * credits (`credits_exhausted`); a zero debit is never refused for credits.
   * Feature debits never occupy Processing Capacity.
   */
  async admitFeatureDebit(
    tx: Tx,
    input: { workspaceId: string; debitSeconds: number; subject: string; admission: ExecutionAdmission },
  ): Promise<{ periodStart: Date; remainingSeconds: number }> {
    if (!Number.isSafeInteger(input.debitSeconds) || input.debitSeconds < 0 || input.debitSeconds % 60 !== 0)
      throw new Error("processing_usage_feature_debit_invalid");
    assertExecutionAdmissionOpen(input.admission);
    const { tier, status, limits } = await this.workspaceTier(tx, input.workspaceId);
    if (status !== "active") throw inactiveWorkspace();
    const periodStart = processingPeriodStart(this.now());
    const { remainingSeconds, granted } = await this.remaining(tx, input.workspaceId, limits, periodStart);
    if (input.debitSeconds > 0 && input.debitSeconds > remainingSeconds) {
      const failure = creditsExhausted({ tier, limits, granted, periodStart, remainingSeconds, requestedSeconds: input.debitSeconds, subject: input.subject });
      this.log({
        level: "warn",
        message: "processing_usage_feature_debit_refused",
        intent: "reserve",
        disposition: "refused",
        workspaceId: input.workspaceId,
        projectId: "",
        reservedSeconds: input.debitSeconds,
        remainingSeconds,
        failureCode: failure.code,
      });
      throw failure;
    }
    return { periodStart, remainingSeconds };
  }

  /** What is left of one month's allowance and grants. Negative when spending is above them. */
  private async remaining(db: Db, workspaceId: string, limits: WorkspaceLimits, periodStart: Date) {
    const usage = await this.periodUsage(db, workspaceId, periodStart);
    return {
      granted: usage.granted,
      remainingSeconds: (limits.monthlyCredits + usage.granted) * 60 - usage.settled - usage.reserved,
    };
  }

  /** Videos in flight: unsettled intakes still importing plus Projects with
   * an active Workflow Run or accepted export renders that have no run yet.
   * An ingested intake waiting for its owner to commit setup keeps its
   * credits reserved but no longer occupies capacity; it isn't processing.
   * An Editor Package has its own limit and never keeps a video out. */
  private async inFlight(db: Db, workspaceId: string) {
    const rows = await db.$queryRaw<Array<{ inFlight: number }>>`
      SELECT (
        (SELECT COUNT(*) FROM "ProcessingUsageReservation" usage
          LEFT JOIN "Project" intake ON intake."id" = usage."projectId"
          WHERE usage."workspaceId" = ${workspaceId}::uuid AND usage."state" = 'reserved'
            AND (intake."id" IS NULL OR intake."ingestStatus" <> 'ready'))
        +
        (SELECT COUNT(*) FROM "Project" project
          WHERE project."workspaceId" = ${workspaceId}::uuid AND (
            EXISTS (SELECT 1 FROM "WorkflowRun" run
              WHERE run."projectId" = project."id" AND run."status" IN ('queued', 'running', 'waiting')
                AND run."idempotencyKey" NOT LIKE ${packageRunKeyPattern})
            OR EXISTS (SELECT 1 FROM "ClipRender" render
              JOIN "Clip" clip ON clip."id" = render."clipId"
              WHERE clip."projectId" = project."id" AND render."status" = 'pending'
                AND render."workflowRunId" IS NULL)
          ))
      )::int AS "inFlight"
    `;
    return rows[0]?.inFlight ?? 0;
  }

  /**
   * Admits one intake in the caller's acceptance transaction. A repeated
   * admission for the same Project returns the original reservation. A
   * released reservation (manual retry) is re-admitted into the current
   * period with fresh allowance, per-video, and capacity checks.
   */
  async reserve(
    tx: Tx,
    input: {
      workspaceId: string;
      projectId: string;
      actorUserId: string | null;
      intakeKind: ProcessingIntakeKind;
      declaredSeconds?: number | null;
    },
  ): Promise<ProcessingUsageReservationView & { replayed: boolean }> {
    const admission = await readExecutionAdmission(tx);
    await this.lockWorkspace(tx, input.workspaceId);
    const existing = await tx.processingUsageReservation.findUnique({
      where: { projectId: input.projectId },
    });
    if (existing && existing.workspaceId !== input.workspaceId)
      throw new Error("processing_usage_workspace_mismatch");
    if (existing && existing.state !== "released")
      return { ...view(existing), replayed: true };
    assertExecutionAdmissionOpen(admission);

    const { tier, status, limits } = await this.workspaceTier(tx, input.workspaceId);
    // Billing restrictions commit under this same lock, so an admission
    // authorized before a concurrent restriction cannot slip through.
    if (status !== "active") throw inactiveWorkspace();
    const periodStart = processingPeriodStart(this.now());
    const declared = knownSeconds(input.declaredSeconds);
    const maxSeconds = limits.maxSourceSeconds;
    const refuse = (failure: ProcessingUsageError, context: { remainingSeconds?: number; inFlight?: number }) => {
      this.log({
        level: "warn",
        message: "processing_usage_reserve_refused",
        intent: "reserve",
        disposition: "refused",
        workspaceId: input.workspaceId,
        projectId: input.projectId,
        intakeKind: input.intakeKind,
        previousState: existing?.state ?? null,
        failureCode: failure.code,
        ...context,
      });
      return failure;
    };
    const { remainingSeconds, granted } = await this.remaining(tx, input.workspaceId, limits, periodStart);
    if (declared !== null && sourceExceedsLimit(declared, maxSeconds))
      throw refuse(tooLong({ tier, limits, granted, seconds: declared, remainingSeconds }), {});
    if (
      remainingSeconds <= 0 ||
      (declared !== null && creditDebitSeconds(declared) > remainingSeconds)
    )
      throw refuse(
        creditsExhausted({ tier, limits, granted, periodStart, remainingSeconds, requestedSeconds: declared }),
        { remainingSeconds },
      );
    const inFlight = await this.inFlight(tx, input.workspaceId);
    const inFlightLimit = limits.processingCapacity;
    if (inFlight >= inFlightLimit)
      throw refuse(capacityReached(tier, inFlight, inFlightLimit), {
        remainingSeconds,
        inFlight,
      });

    // An unknown length holds one credit, the least any video costs, so it never
    // blocks the next import. Its real cost is checked once it is measured.
    const reservedSeconds = creditDebitSeconds(declared ?? 1);
    const data = {
      workspaceId: input.workspaceId,
      actorUserId: input.actorUserId,
      intakeKind: input.intakeKind,
      periodStart,
      reservedSeconds,
      settledSeconds: null,
      state: "reserved" as const,
      reason: null,
      releasedAt: null,
    };
    const row = existing
      ? await tx.processingUsageReservation.update({
          where: { projectId: input.projectId },
          data,
        })
      : await tx.processingUsageReservation.create({
          data: { ...data, projectId: input.projectId },
        });
    this.log({
      level: "info",
      message: "processing_usage_reserved",
      intent: "reserve",
      disposition: existing ? "readmitted" : "reserved",
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      intakeKind: input.intakeKind,
      previousState: existing?.state ?? null,
      nextState: "reserved",
      reservedSeconds,
      remainingSeconds: remainingSeconds - reservedSeconds,
      inFlight: inFlight + 1,
    });
    return { ...view(row), replayed: false };
  }

  /**
   * Sets an unsettled reservation to the measured source's cost, so an intake
   * that waits for its settings holds exactly what it will use. A source that
   * costs more than its hold and the remaining credits is left for settlement,
   * which can refuse it. Runs in the transaction that found the intake waiting,
   * under its Workspace lock.
   */
  async fitToSource(tx: Tx, projectId: string): Promise<void> {
    const project = await tx.project.findUnique({
      where: { id: projectId },
      select: { workspaceId: true, createdAt: true },
    });
    if (!project) return;
    await this.lockWorkspace(tx, project.workspaceId);
    const [row, seconds] = await Promise.all([
      tx.processingUsageReservation.findUnique({ where: { projectId } }),
      this.measuredSource(tx, projectId),
    ]);
    if (row?.state !== "reserved" || seconds === null) return;
    const reservedSeconds = creditDebitSeconds(seconds);
    if (reservedSeconds === row.reservedSeconds) return;
    if (reservedSeconds > row.reservedSeconds) {
      const { limits } = await this.workspaceTier(tx, row.workspaceId, project.createdAt);
      const { remainingSeconds } = await this.remaining(tx, row.workspaceId, limits, row.periodStart);
      if (sourceExceedsLimit(seconds, limits.maxSourceSeconds) || reservedSeconds > row.reservedSeconds + remainingSeconds) return;
    }
    const changed = await tx.processingUsageReservation.updateMany({
      where: { projectId, state: "reserved" },
      data: { reservedSeconds },
    });
    if (changed.count !== 1) return;
    this.log({
      level: "info",
      message: "processing_usage_fitted",
      intent: "fit",
      disposition: reservedSeconds < row.reservedSeconds ? "shrunk" : "grown",
      workspaceId: row.workspaceId,
      projectId,
      intakeKind: row.intakeKind,
      previousState: row.state,
      nextState: row.state,
      previousReservedSeconds: row.reservedSeconds,
      reservedSeconds,
    });
  }

  /** The measured length of a Project's current source, or null until ingest
   * has produced one. */
  private async measuredSource(tx: Tx, projectId: string): Promise<number | null> {
    const project = await tx.project.findUniqueOrThrow({
      where: { id: projectId },
      select: { ingestStatus: true, sourceProbe: true, sourceRevision: true },
    });
    const audio = await tx.sourceAudio.findUnique({ where: {
      projectId_sourceRevision: { projectId, sourceRevision: project.sourceRevision },
    }, select: { durationSeconds: true } });
    const probe = sourceProbeSchema.safeParse(project.sourceProbe);
    // Audio readiness is independent of video readiness. Whole-source evidence
    // is immutable and fenced to the current revision before it reaches here.
    const audioReady = Boolean(audio) && !["failed", "pending", "uploading"].includes(project.ingestStatus);
    if (!audioReady && project.ingestStatus !== "ready") return null;
    return knownSeconds(audio?.durationSeconds ?? (probe.success ? probe.data.durationSec : null));
  }

  /**
   * Settles a Project's minutes from its probed source duration inside the
   * transaction that admits its speech-to-text Workflow Run. Call it before
   * taking the Project generation lock. Settlement is final for its period.
   */
  async settle(tx: Tx, projectId: string): Promise<ProcessingUsageSettlement> {
    const head = await tx.project.findUnique({
      where: { id: projectId },
      select: { workspaceId: true, createdAt: true },
    });
    if (!head) throw new Error("processing_usage_project_missing");
    await this.lockWorkspace(tx, head.workspaceId);
    const [row, seconds, workspace] = await Promise.all([
      tx.processingUsageReservation.findUnique({ where: { projectId } }),
      this.measuredSource(tx, projectId),
      this.workspaceTier(tx, head.workspaceId, head.createdAt),
    ]);
    if (row?.state === "settled" || row?.state === "refunded")
      return {
        outcome: "settled",
        charged: false,
        settledSeconds: row.settledSeconds ?? 0,
      };
    if (seconds === null) return { outcome: "not_ready" };

    const { tier, limits } = workspace;
    // Every intake reserves at acceptance. A missing row is a defect; a
    // released one was swept before settlement and needs an explicit retry.
    if (!row) throw new Error("processing_usage_not_reserved");
    if (row.state !== "reserved") {
      const failure = reservationReleased(tier);
      this.log({
        level: "warn",
        message: "processing_usage_settle_refused",
        intent: "settle",
        disposition: "refused",
        workspaceId: row.workspaceId,
        projectId,
        intakeKind: row.intakeKind,
        previousState: row.state,
        failureCode: failure.code,
      });
      return { outcome: "refused", failure };
    }

    const { remainingSeconds, granted } = await this.remaining(tx, row.workspaceId, limits, row.periodStart);
    const debitSeconds = creditDebitSeconds(seconds);
    const failure =
      workspace.status !== "active"
        ? inactiveWorkspace()
        : sourceExceedsLimit(seconds, limits.maxSourceSeconds)
          ? tooLong({ tier, limits, granted, seconds, remainingSeconds: row.reservedSeconds + remainingSeconds })
          : debitSeconds > row.reservedSeconds + remainingSeconds
            ? creditsExhausted({
                tier,
                limits,
                granted,
                periodStart: row.periodStart,
                remainingSeconds: row.reservedSeconds + remainingSeconds,
                requestedSeconds: seconds,
              })
            : null;
    if (failure) {
      this.log({
        level: "warn",
        message: "processing_usage_settle_refused",
        intent: "settle",
        disposition: "refused",
        workspaceId: row.workspaceId,
        projectId,
        intakeKind: row.intakeKind,
        previousState: row.state,
        reservedSeconds: row.reservedSeconds,
        settledSeconds: debitSeconds,
        remainingSeconds,
        failureCode: failure.code,
      });
      await this.release(tx, { projectId, reason: failure.code });
      return { outcome: "refused", failure };
    }
    const settled = await tx.processingUsageReservation.updateMany({
      where: { projectId, state: "reserved" },
      data: { state: "settled", settledSeconds: debitSeconds, settledAt: this.now() },
    });
    if (settled.count !== 1) throw new Error("processing_usage_settlement_lost");
    this.log({
      level: "info",
      message: "processing_usage_settled",
      intent: "settle",
      disposition: "settled",
      workspaceId: row.workspaceId,
      projectId,
      intakeKind: row.intakeKind,
      previousState: row.state,
      nextState: "settled",
      reservedSeconds: row.reservedSeconds,
      settledSeconds: debitSeconds,
      remainingSeconds: remainingSeconds + row.reservedSeconds - debitSeconds,
    });
    return { outcome: "settled", charged: true, settledSeconds: debitSeconds };
  }

  /** Releases an unsettled reservation in the transaction that settles the
   * intake's terminal outcome. Idempotent; settled usage is never touched. */
  async release(
    tx: Tx,
    input: { projectId: string; reason: string; expectedUpdatedAt?: Date },
  ): Promise<boolean> {
    const row = await tx.processingUsageReservation.findUnique({
      where: { projectId: input.projectId },
    });
    if (!row || row.state !== "reserved") return false;
    const reason = boundedReason(input.reason);
    const released = await tx.processingUsageReservation.updateMany({
      where: {
        projectId: input.projectId,
        state: "reserved",
        ...(input.expectedUpdatedAt ? { updatedAt: input.expectedUpdatedAt } : {}),
      },
      data: { state: "released", reason, releasedAt: this.now() },
    });
    if (released.count !== 1) return false;
    this.log({
      level: "info",
      message: "processing_usage_released",
      intent: "release",
      disposition: "released",
      workspaceId: row.workspaceId,
      projectId: row.projectId,
      intakeKind: row.intakeKind,
      previousState: row.state,
      nextState: "released",
      reservedSeconds: row.reservedSeconds,
      reason,
    });
    return true;
  }

  /** Operator-only correction of settled usage. Records the actor and reason. */
  async refund(input: {
    projectId: string;
    actorUserId: string;
    reason: string;
  }): Promise<ProcessingUsageReservationView> {
    return this.deps.prisma.$transaction((tx) => this.refundIn(tx, input), PROCESSING_USAGE_TRANSACTION);
  }

  /** `refund` inside the caller's transaction, so it commits with the caller's own rows. */
  async refundIn(
    tx: Tx,
    input: { projectId: string; actorUserId: string; reason: string },
  ): Promise<ProcessingUsageReservationView> {
    const reason = input.reason.trim().slice(0, MAX_REASON_LENGTH);
    if (!reason) throw new Error("processing_usage_refund_reason_required");
    const head = await tx.processingUsageReservation.findUnique({
      where: { projectId: input.projectId },
      select: { workspaceId: true },
    });
    if (!head)
      throw new ExpectedDomainFailureError({
        code: "processing_usage_not_found",
        kind: "missing",
        message: "No processing usage exists for this Project.",
      });
    await this.lockWorkspace(tx, head.workspaceId);
    const row = await tx.processingUsageReservation.findUniqueOrThrow({
      where: { projectId: input.projectId },
    });
    if (row.state !== "settled")
      throw new ExpectedDomainFailureError({
        code: "processing_usage_not_refundable",
        kind: "conflict",
        message: "Only settled processing usage can be refunded.",
      });
    const refunded = await tx.processingUsageReservation.update({
      where: { projectId: input.projectId },
      data: {
        state: "refunded",
        reason,
        refundedByUserId: input.actorUserId,
        refundedAt: this.now(),
      },
    });
    this.log({
      level: "warn",
      message: "processing_usage_refunded",
      intent: "refund",
      disposition: "refunded",
      workspaceId: row.workspaceId,
      projectId: row.projectId,
      intakeKind: row.intakeKind,
      previousState: row.state,
      nextState: "refunded",
      settledSeconds: row.settledSeconds,
      reason,
    });
    return view(refunded);
  }

  /**
   * Spending the next attempt checks, excluding this Project's own hold.
   * Settlement keeps a live reservation in its admission period. A released
   * reservation is re-admitted in the current period by an explicit retry.
   * A `settled` or `refunded` reservation is already final: its retry skips
   * the length and credit checks, so this guidance does not apply to it.
   */
  async projectCreditUsage(
    projectId: string,
  ): Promise<{ periodStart: Date; spentCredits: number; grantedCredits?: number; state: ProcessingUsageState } | null> {
    const row = await this.deps.prisma.processingUsageReservation.findUnique({
      where: { projectId },
      select: { workspaceId: true, state: true, periodStart: true, reservedSeconds: true },
    });
    if (!row) return null;
    const periodStart = row.state === "reserved" ? row.periodStart : processingPeriodStart(this.now());
    const usage = await this.periodUsage(this.deps.prisma, row.workspaceId, periodStart);
    const ownReservation = row.state === "reserved" ? row.reservedSeconds : 0;
    return {
      periodStart,
      spentCredits: Math.max(0, Math.floor((usage.settled + usage.reserved - ownReservation) / 60)),
      // Credits staff added to that month, which a plan's allowance does not have to cover.
      ...(usage.granted > 0 ? { grantedCredits: usage.granted } : {}),
      state: row.state,
    };
  }

  /** The one usage projection web, MCP, and REST render. */
  async summarize(workspaceId: string): Promise<ProcessingUsageSummary> {
    const { tier, limits } = await this.workspaceTier(this.deps.prisma, workspaceId);
    return this.summary(workspaceId, tier, limits);
  }

  /** The same projection for a caller that read the plan with the membership. */
  async summarizeForTier(workspaceId: string, tier: PricingTier): Promise<ProcessingUsageSummary> {
    return this.summary(workspaceId, tier, await readWorkspaceLimits(this.deps.prisma, workspaceId, tier, this.now()));
  }

  private async summary(workspaceId: string, tier: PricingTier, limits: WorkspaceLimits): Promise<ProcessingUsageSummary> {
    const db = this.deps.prisma;
    const periodStart = processingPeriodStart(this.now());
    const [usage, inFlight] = await Promise.all([
      this.periodUsage(db, workspaceId, periodStart),
      this.inFlight(db, workspaceId),
    ]);
    const limitCredits = limits.monthlyCredits + usage.granted;
    // Debits are whole credits, so these divisions are exact and the parts sum.
    const usedCredits = Math.floor(usage.settled / 60);
    const reservedCredits = Math.floor(usage.reserved / 60);
    return {
      tier,
      usedCredits,
      reservedCredits,
      limitCredits,
      planCredits: planDefinition(tier).limits.monthlyCredits,
      grantedCredits: usage.granted,
      remainingCredits: Math.max(0, limitCredits - usedCredits - reservedCredits),
      periodStart,
      renewsAt: processingPeriodEnd(periodStart),
      inFlight,
      inFlightLimit: limits.processingCapacity,
      maxUploadSeconds: limits.maxSourceSeconds,
      socialDestinations: limits.socialDestinations,
      libraryStorageBytes: limits.libraryStorageBytes,
    };
  }

  /**
   * One hourly maintenance page of reservations stranded by crashes or missed
   * terminal paths: a terminal Upload Session that never handed off, an Ingest
   * Job that failed or was cancelled, or an intake whose Project no longer
   * exists. Completed Ingest Jobs waiting for or deferring their generation
   * handoff, including browser setup awaiting commitment, are never released.
   */
  async reconcileStranded(
    tx: Tx,
    page: Pick<MaintenancePage, "cutoff" | "after" | "limit">,
  ): Promise<MaintenancePageResult> {
    // Expired Speech Cleanup and Repurpose holds stopped counting at expiry; the
    // first page of each sweep marks a bounded batch of them released, and gives
    // back the credits of dubs that can no longer complete.
    if (!page.after) {
      const released = await releaseExpiredSpeechCleanupHolds(tx, { before: page.cutoff, now: this.now() });
      if (released > 0) console.warn(JSON.stringify({ level: "info", message: "speech_cleanup_holds_released", released }));
      const content = await releaseExpiredContentCredits(tx, { before: page.cutoff, now: this.now() });
      if (content > 0) console.warn(JSON.stringify({ level: "info", message: "content_credits_released", released: content }));
      const dubs = await releaseStrandedDubCredits(tx, this.now());
      if (dubs > 0) console.warn(JSON.stringify({ level: "info", message: "dub_credits_released", released: dubs }));
    }
    const before = new Date(page.cutoff.getTime() - STRANDED_RESERVATION_GRACE_MS);
    const candidates = await tx.$queryRaw<
      Array<{ id: string; projectId: string; updatedAt: Date; reason: string }>
    >`
      SELECT usage."id", usage."projectId", usage."updatedAt",
        CASE
          WHEN session."status" IN ('aborted', 'expired', 'failed') THEN 'upload_session_terminal'
          WHEN project."id" IS NULL THEN 'intake_missing'
          ELSE 'ingest_terminal'
        END AS "reason"
      FROM "ProcessingUsageReservation" usage
      LEFT JOIN "Project" project ON project."id" = usage."projectId"
      LEFT JOIN "UploadSession" session ON session."preallocatedProjectId" = usage."projectId"
      LEFT JOIN LATERAL (
        SELECT job."status" FROM "IngestJob" job
        WHERE job."projectId" = usage."projectId"
        ORDER BY job."createdAt" DESC, job."id" DESC
        LIMIT 1
      ) latest ON TRUE
      WHERE usage."state" = 'reserved' AND usage."updatedAt" < (${before}::timestamp)
        ${page.after ? Prisma.sql`AND (usage."updatedAt", usage."id") > ((${page.after.at}::timestamp), ${page.after.id}::uuid)` : Prisma.empty}
        AND (
          session."status" IN ('aborted', 'expired', 'failed')
          OR (project."id" IS NULL AND (session."id" IS NULL OR session."status" = 'queued_for_ingest'))
          OR (project."id" IS NOT NULL AND latest."status" IN ('failed', 'cancelled'))
        )
      ORDER BY usage."updatedAt" ASC, usage."id" ASC
      LIMIT ${page.limit + 1}
    `;
    const selected = candidates.slice(0, page.limit);
    for (const candidate of selected) {
      // The updatedAt fence skips rows a manual retry re-admitted meanwhile.
      await this.release(tx, {
        projectId: candidate.projectId,
        reason: `reconciled_${candidate.reason}`,
        expectedUpdatedAt: candidate.updatedAt,
      });
    }
    const last = selected.at(-1);
    return {
      processed: selected.length,
      next: candidates.length > page.limit && last ? { at: last.updatedAt, id: last.id } : null,
    };
  }
}
