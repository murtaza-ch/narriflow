import {recoverProjectNotificationDeliveries} from "./notification-execution";
import { WorkflowFailure, WorkflowAttemptLost, type WorkflowAttemptRef } from "./workflow-attempt-contract";
export { WORKFLOW_LEASE_DURATION_MS, type WorkflowAttemptContext, WorkflowFailure, WorkflowAttemptLost, workflowHttpFailureDisposition, workflowFailureFromUnknown, rethrowWorkflowAttemptLost, type WorkflowFailureDisposition, type WorkflowAttemptRef } from "./workflow-attempt-contract";
import { randomUUID } from "node:crypto";
import { readExecutionAdmission, assertExecutionAdmissionOpen, type ExecutionAdmission } from "./execution-admission";
import { queueLibraryIndex, recoverLibraryIndex } from "./library-index";
import { cancelRenderGroupsWithinTransaction, admitRenderGroupsWithinTransaction, failUnfinishedRendersWithinTransaction, renderGroupParentProgress, renderGroupParentSettlement, type RenderGroupAdmission } from "./render-group-lifecycle";
import { renderGroupExecutionInputHash, renderGroupExportIdentity, renderGroupConfigurationFromIdentity, partitionRenderGroups, retryableTransactionFailure, type RenderGroupRef } from "./render-group-contract";
import { hasFeature } from "./plan-features";
import { exportWithHistoryWhere } from "./clip-history";
import { Prisma, type PrismaClient, type WorkflowRun, type Project } from "@prisma/client";
import { getPrismaClient } from "@narriflow/db/client";
import {
  SCRIBE_MODEL_ID,
  workflowStageUpdatedEventSchema,
  planTranscript, parseStoredContentPack, sourceProbeSchema, fitSuppliedUtterances, scribeModelForLanguage, toProviderLanguageCode,
  clipAspectRatioToDb, resolvePricingTier, audioEventsSchema, USER_ERROR_MESSAGES,
} from "@narriflow/validators";
import type {
  AudioEvent,
  ClipCategory,
  ClipSelectionSummary,
  ContentPack,
  RenderTerminalNotificationPayload,
  WorkflowStage,
  WorkflowStatus,
} from "@narriflow/validators";
import { ExpectedDomainFailureError } from "./expected-domain-failure";
import { accessibleProjectWhere } from "./project-access";
import { syncClipExportAggregates } from "./clip-export-aggregates";
import {
  admitRetiredClipMediaCleanup,
  admitMediaCleanupObligations,
} from "./media-cleanup";
import { rawTranscriptWritesEndAt } from "./media-cleanup-contract";
import { queueExportsFinishedByRun, queueFinishedGenerations } from "./operation-finished";
import { flushWorkspaceEvents } from "./workspace-event";
import { collectExecutionDispatch, hasExecutionDispatchCollector, takeExecutionDispatchIds } from "./execution-dispatch-runtime";
import { finalizeGenerationUsage, releaseFailedDubUsage, lockGenerationUsage } from "./generated-media-usage-ledger";
import { appendWorkflowEvent, type WorkflowEventInput } from "./workflow-event-append";
import { flushProjectProgressDrains, queueProjectProgressCatchup } from "./progress-outbox";
import { progressDeliveryPort } from "./progress-delivery";
import { deliverExecutionDispatches } from "./execution-dispatch-runtime";
import { appendExecutionDispatch, appendStableExecutionDispatch, readExecutionDispatch, executionDispatchIdentity, type ExecutionDispatchRecord } from "./execution-dispatch";
import { appendWorkflowRunDispatch, readWorkflowRunInputHash } from "./workflow-dispatch";
import { workflowRunExecutionInputHash } from "./workflow-execution-input";
import { executionDispatchReferenceSchema, type ExecutionDispatchReference, type ExecutionDisposition, providerAttemptReferenceSchema, type ProviderAttemptReference } from "@narriflow/validators/execution";
const RENDER_PARENT_RECHECK_MS = 15 * 60_000;

export type { ProviderAttemptReference } from "@narriflow/validators/execution";

import { lockWorkspaceUsage } from "./processing-usage";
import { appendExportBundleExpiry } from "./export-bundle-expiry";
import type { ExecutorDomainLock, ExecutorMutationContext, ExecutorMutationResult, ExecutorFailureInput, ExecutorReleaseInput, ExecutorProgressInput, ExecutorArtifactCommit, ExecutorExpiryObservation, ExecutorExpiryResult } from "./executor-domain-control";
import { appendScribeCapacityWakesWithinTransaction } from "./transcription-admission";
import { lockClipSelectionParent, clipSelectionLineageCurrent, clipSelectionMembership, clipSelectionPhase, cancelClipSelectionWindowsWithinTransaction, selectionParentDueAt } from "./clip-selection-window";
import { brandOwnerForWorkspace } from "./brand-ownership";
import { acquireLibraryLockShared } from "./library-reference-guard";
import { encodeSpareMoment } from "./spare-moment";
import { linkGenerationSpeechCleanup, settleGenerationSpeechCleanup, type SettledGenerationCleanup } from "./generation-speech-cleanup";
import { assertExportSnapshotFilesLive, detectedClipLibraryPlan, readExportSnapshotLibrary, stripDetectedClipRows, type LibraryWriteScope } from "./library-document-writers";
import { admitCaptionedExportWithinTransaction, resolvePlanRenderOutput } from "./clip-export.service";
import { clearProjectWatermarksWithinTransaction, type WatermarkClearanceResult } from "./watermark-clearance";
import { assertSelectionProof, selectionProofPredatesRows, selectionSummaryOf, selectionWritableClips, type ClipSelectionEditorCounts, type ClipSelectionFinalizationResult, type PreparedClipSelectionFinalization } from "./clip-selection-finalization";

type RenderProgressCounts = { requested: number; succeeded: number; failed: number; superseded: number; progress: number };

type RenderDeadline = { reference: ExecutionDispatchReference; observedDeadlineAt: Date };

/** The parent sleeps until the latest admitted group's deadline. With none admitted
 * it rechecks, because a group waiting for a slot has no deadline to wake it. */
function renderRunWait(reference: ExecutionDispatchReference, deadlines: RenderDeadline[], now: Date) {
  const last = deadlines.reduce<RenderDeadline | null>((latest, value) => !latest || value.observedDeadlineAt > latest.observedDeadlineAt ? value : latest, null);
  const wait = last ? { dueAt: last.observedDeadlineAt, deliveryId: last.reference.dispatchId } : { dueAt: new Date(now.getTime() + RENDER_PARENT_RECHECK_MS), deliveryId: reference.dispatchId };
  return { ...wait, deadlines };
}

type LiveRenderGroup = { id: string; generation: number; deploymentEpoch: number; operationDeadlineAt: Date | null };
type ObligationRow = { reference: ExecutionDispatchReference; acknowledgedAt: Date | null };

/** Each live group's driver and, once admitted, its operation watchdog at the
 * group's current generation. Reads only; a missing row is returned as null. */
async function renderGroupObligations(db: Pick<PrismaClient, "executionDispatch">, groups: readonly LiveRenderGroup[]) {
  const keys = await Promise.all(groups.map(async group => {
    const identity = { deploymentEpoch: group.deploymentEpoch, kind: "operation_driver" as const, subject: { kind: "render_group" as const, id: group.id }, generation: group.generation };
    return { group, driver: (await executionDispatchIdentity(identity)).deliveryKey,
      watchdog: group.operationDeadlineAt ? (await executionDispatchIdentity({ ...identity, deadlineKind: "operation", observedDeadlineAt: group.operationDeadlineAt })).deliveryKey : null };
  }));
  const wanted = keys.flatMap(key => key.watchdog ? [key.driver, key.watchdog] : [key.driver]);
  const rows = wanted.length ? await db.executionDispatch.findMany({ where: { deliveryKey: { in: wanted } },
    select: { id: true, deliveryKey: true, deploymentEpoch: true, kind: true, subjectKind: true, subjectId: true, generation: true, inputHash: true, acknowledgedAt: true } }) : [];
  const byKey = new Map(rows.map(row => [row.deliveryKey, { acknowledgedAt: row.acknowledgedAt, reference: executionDispatchReferenceSchema.parse({ dispatchId: row.id,
    deploymentEpoch: row.deploymentEpoch, kind: row.kind, subject: { kind: row.subjectKind, id: row.subjectId }, generation: row.generation, inputHash: row.inputHash }) } satisfies ObligationRow]));
  return {
    drivers: keys.map(key => byKey.get(key.driver) ?? null),
    watchdogs: keys.flatMap(key => key.watchdog && key.group.operationDeadlineAt
      ? [{ group: key.group, observedDeadlineAt: key.group.operationDeadlineAt, row: byKey.get(key.watchdog) ?? null, driver: byKey.get(key.driver) ?? null }] : []),
  };
}
/** An explicit release delays its next generation for physical process drain.
 * Ownership is already revoked; this delay never extends the old lease. */
export const WORKFLOW_RELEASE_GRACE_MS = 30_000;
export const WORKFLOW_MAX_ATTEMPTS = 3;
export const WORKFLOW_RETRIES_EXHAUSTED_CODE = "workflow_retries_exhausted";

const WORKFLOW_RETRY_BASE_DELAY_MS = 30_000;
const TRANSACTION_RETRY_LIMIT = 10;

type TransactionClient = Prisma.TransactionClient;

export interface WorkflowExecutionReference {
  id: string;
  projectId: string;
  stage: WorkflowStage;
  generation: number;
  deploymentEpoch: number;
  attemptToken: string;
}

/** Identifies the attempt a provider callback belongs to. The webhook carries
 * only `webhook_metadata`, so the project is resolved from the run. */

/** Provider ids a callback or recovery read supplies, to fence against a
 * different submission recorded for the same attempt. */
export interface ProviderIds {
  requestId?: string | null;
  transcriptionId?: string | null;
}

/** Outcome of a provider-driven settlement. Everything but `applied` is an
 * acknowledged no-op: nothing was written and nothing was resurrected. */
export type ProviderSettlementResult = (
  | { kind: "applied" }
  /** The same completion or acceptance was already recorded. */
  | { kind: "duplicate" }
  /** A newer attempt owns the run, the provider ids disagree, or the run is not waiting yet. */
  | {
      kind: "stale";
      reason:
        | "run_missing"
        | "invalid_reference"
        | "epoch_superseded"
        | "source_superseded"
        | "attempt_superseded"
        | "provider_job_mismatch"
        | "provider_deadline_expired"
        | "not_waiting"
        | "submission_pending"
        | "submission_confirmed";
    }
  /** The run already reached a terminal status (completed, failed, partial). */
  | { kind: "terminal"; status: WorkflowStatus }) & { dispatchIds?: string[] };

export interface ProviderSubmissionIntent {
  kind: "begun" | "already_waiting";
  reference: ProviderAttemptReference;
  serverTime: Date;
  submissionDeadlineAt: Date | null;
  providerAudioGrantExpiresAt: Date;
  dispatchIds: string[];
}

export type ProviderDeadlineResult = ProviderSettlementResult | { kind: "sleep"; dueAt: Date; dispatchIds?: string[] };
export type ProviderControlState =
  | (Extract<ProviderAttemptLookup, { kind: "waiting" }> & { serverTime: Date; nextCheckAt: Date | null })
  | Exclude<ProviderAttemptLookup, { kind: "waiting" }>;

type ProviderSettlementIntent = "accept" | "complete" | "fail";

function validProviderReference(key: ProviderAttemptReference): boolean {
  // Internal claim records also carry progress/project fields. Only the strict
  // lineage is projected here; HTTP metadata validates its entire object.
  return providerAttemptReferenceSchema.safeParse({ workflowRunId: key.workflowRunId, attemptId: key.attemptId,
    deploymentEpoch: key.deploymentEpoch, sourceRevision: key.sourceRevision, sourceAudioId: key.sourceAudioId }).success;
}


export type ProviderAttemptLookup =
  | {
      kind: "waiting";
      attempt: WorkflowAttemptRef;
      providerJobId: string | null;
      providerRequestId: string | null;
      submissionDeadlineAt: Date | null;
      resultDeadlineAt: Date | null;
      submittedAt: Date | null;
    }
  | Exclude<ProviderSettlementResult, { kind: "applied" }>;

export interface WorkflowAggregateResult {
  requestedCount: number;
  succeededCount: number;
  failedCount: number;
}

/** The one log line of a committed generated selection. */
type CommittedClipSelection = ClipSelectionEditorCounts & Omit<ClipSelectionSummary, "deliveredClipIds"> & { workflowRunId: string; failedEditors: number };

export interface RenderWorkSet {
  workflowRunId: string;
  frozenAt: Date;
  variantIds: readonly string[];
}

export interface RenderWorkSetOutcome {
  status: "completed" | "partial" | "failed" | "pending";
  requested: number;
  succeeded: number;
  failed: number;
  superseded: number;
  followUpWorkflowRunId: string | null;
}

export type RenderRunPreparation =
  | { kind: "prepared"; workSet: RenderWorkSet; groups: RenderGroupRef[]; dispatchIds: string[] }
  | { kind: "dispatched"; dispatchIds: [] }
  | { kind: "waiting_for_video"; dueAt: Date; deadlineDispatchId: string; dispatchIds: string[] }
  | { kind: "superseded" | "terminal"; dispatchIds: string[] };
export type RenderRunSettlement =
  | { kind: "settled"; outcome: RenderWorkSetOutcome; dispatchIds: string[]; wait?: {
    dueAt: Date; deliveryId: string;
    /** Ephemeral command scope only. Workflow directives retain one reference. */
    deadlines: { reference: ExecutionDispatchReference; observedDeadlineAt: Date }[];
  } }
  | { kind: "superseded" | "not_prepared"; dispatchIds: string[] };

export type { RenderTerminalNotificationPayload } from "@narriflow/validators";

type RenderLineageVariant = {
  id: string;
  status: "pending" | "rendering" | "completed" | "failed";
  exportVariantId: string | null;
};

type RenderTerminalSettlement = {
  status: "completed" | "partial" | "failed";
  errorCode: string | null;
  requested: number;
  succeeded: number;
  failed: number;
  superseded: number;
  notification?: RenderTerminalNotificationPayload;
};

export interface CompleteTranscriptInput {
  provider: string;
  providerModel: string | null;
  providerJobId: string | null;
  /** The provider's request id; left unchanged on the row when omitted. */
  providerRequestId?: string | null;
  languageCode: string | null;
  languageConfidence: number | null;
  text: string;
  utterances: unknown;
  speakerCount: number;
  durationSeconds: number | null;
  rawStorageKey: string | null;
  /** Tagged audio events (laughter, applause, music). Omitted or null: not
   *  measured, as for supplied captions. Replaces the previous transcript's. */
  audioEvents?: AudioEvent[] | null;
}

export interface WorkflowLifecycleDependencies {
  prisma?: PrismaClient;
  leaseOwner?: string;
}

export interface RetryFailedClipExportInput {
  projectId: string;
  exportId: string;
  expectedRetryCount: number;
  variantIds: string[];
  beforeMutation?: (tx: Prisma.TransactionClient) => Promise<void>;
  /** A refusal the caller found before the transaction (a storage preflight). It is raised only after every library
   * file the failed snapshots name proved live, and before any reset, so `asset_library_asset_deleted` takes precedence. */
  refuseWhenFilesLive?: Error;
}

export interface AdmitWorkflowRunInput {
  projectId: string;
  idempotencyKey: string;
  stage: WorkflowStage;
  contentPackId?: string | null;
  contentPack?: ContentPack;
}

export interface DetectedClipArtifactInput {
  projectId: string;
  workflowRunId: string;
  index: number;
  startSec: number;
  endSec: number;
  title?: string | null;
  hookText: string;
  payoffText?: string | null;
  reasoning: string;
  category: ClipCategory;
  platformFit?: string[];
  transcriptSlice: Prisma.InputJsonValue;
  brollCues?: unknown;
  /** Clip Emphasis Words from `buildDetectedClipRows`. */
  emphasisWords?: Prisma.InputJsonValue;
  captionPreset: Prisma.InputJsonValue;
  studioEdits: Prisma.InputJsonValue;
  brollUrl: string | null;
  deletedRanges: Prisma.InputJsonValue;
  viralityScore: number;
  hookStrengthScore: number;
  emotionalIntensityScore: number;
  storyCompletenessScore?: number;
  pacingScore: number;
  durationOptimalityScore: number;
  tiktokScore: number;
  youtubeScore: number;
  instagramScore: number;
  llmProvider: string;
  llmModel: string;
  llmTokensUsed?: number | null;
}

export interface RenderArtifactInput {
  clipId: string;
  aspectRatio: string;
  status?: "pending";
  resolution: string;
}

export interface CompletedDubArtifactInput {
  status: "completed";
  transcriptText: string;
  translatedText: string;
  audioStorageKey: string;
  audioSizeBytes: bigint;
  durationSec: number | null;
  model: string;
  errorCode: null;
  /** Why the dub's video was not started, when it was not. */
  videoErrorCode: string | null;
  completedAt: Date;
}

export interface AdmitTranscriptWorkflowRunInput
  extends Omit<AdmitWorkflowRunInput, "stage"> {
  languageCode?: string | null;
  transcriptProvider: string;
  transcriptProviderModel: string | null;
}

function retryBackoffMs(attemptCount: number, providerWaitMs: number | null = null) {
  const backoff = WORKFLOW_RETRY_BASE_DELAY_MS * 2 ** Math.max(0, attemptCount - 1);
  // A provider's Retry-After lengthens the wait, bounded so one header cannot park a run.
  return Math.max(backoff, Math.min(providerWaitMs ?? 0, 15 * 60_000));
}

function terminalStatusForAggregate(
  result: WorkflowAggregateResult,
): Extract<WorkflowStatus, "completed" | "partial" | "failed"> {
  if (result.succeededCount === 0 && result.failedCount > 0) return "failed";
  if (result.succeededCount > 0 && result.failedCount > 0) return "partial";
  return "completed";
}

function validateAggregate(result: WorkflowAggregateResult) {
  if (
    !Number.isInteger(result.requestedCount) ||
    !Number.isInteger(result.succeededCount) ||
    !Number.isInteger(result.failedCount) ||
    result.requestedCount < 0 ||
    result.succeededCount < 0 ||
    result.failedCount < 0 ||
    result.succeededCount + result.failedCount !== result.requestedCount
  ) {
    throw new Error("Invalid workflow aggregate result counts");
  }
}

export class WorkflowRunLifecycle {
  private readonly prisma: PrismaClient;
  readonly leaseOwner: string;

  constructor(dependencies: WorkflowLifecycleDependencies = {}) {
    const prisma = dependencies.prisma ?? getPrismaClient();
    if (!prisma) throw new Error("Database client unavailable");
    this.prisma = prisma;
    this.leaseOwner = dependencies.leaseOwner ?? randomUUID();
  }

  private async transaction<T>(
    operation: (tx: TransactionClient) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 1; attempt <= TRANSACTION_RETRY_LIMIT; attempt += 1) {
      try {
        // Workspace Events queued by the operation are written last, after every
        // lock the operation takes, and are dropped with a retried attempt.
        let progressDispatchIds: string[] = [];
        const result = await this.prisma.$transaction(async (tx) => {
          const result = await operation(tx);
          await flushWorkspaceEvents(tx);
          for (const id of await flushProjectProgressDrains(tx)) collectExecutionDispatch(tx, id);
          progressDispatchIds = takeExecutionDispatchIds(tx);
          return result;
        });
        if (progressDeliveryPort() && !hasExecutionDispatchCollector()) await deliverExecutionDispatches(progressDispatchIds);
        if (result !== null && typeof result === "object" && "dispatchIds" in result && Array.isArray(result.dispatchIds)) {
          return { ...result, dispatchIds: [...new Set([...result.dispatchIds, ...progressDispatchIds])] };
        }
        return result;
      } catch (error) {
        if (
          attempt === TRANSACTION_RETRY_LIMIT ||
          !retryableTransactionFailure(error)
        ) {
          throw error;
        }
      }
    }
    throw new Error("Workflow transaction retry limit exhausted");
  }

  private async databaseNow(tx: TransactionClient): Promise<Date> {
    // Prisma adapters decode raw timestamps as UTC. Return a UTC wall-clock
    // timestamp explicitly so a database session timezone cannot shift leases.
    const databaseClock = await tx.$queryRaw<Array<{ databaseNow: Date }>>`
      SELECT (clock_timestamp() AT TIME ZONE 'UTC') AS "databaseNow"
    `;
    const databaseNow = databaseClock[0]?.databaseNow;
    if (!databaseNow) throw new Error("Database clock unavailable");
    return databaseNow;
  }

  private ownedAttemptWhere(
    attempt: WorkflowAttemptRef,
    databaseNow: Date,
  ): Prisma.WorkflowRunWhereInput {
    return {
      id: attempt.workflowRunId,
      projectId: attempt.projectId,
      stage: attempt.stage,
      attemptId: attempt.attemptId,
      OR: [
        { status: "waiting" },
        {
          status: "running",
          leaseOwner: this.leaseOwner,
          leaseExpiresAt: { gt: databaseNow },
        },
      ],
    };
  }

  private appendEvent(tx: TransactionClient, input: WorkflowEventInput) {
    return appendWorkflowEvent(tx, input);
  }

  private async lockAdmissionProject(
    tx: TransactionClient,
    projectId: string,
  ) {
    await tx.$queryRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${projectId}, 0)) IS NULL AS "locked"
    `;
  }

  private async requireCommittedContentPack(
    tx: TransactionClient,
    projectId: string,
    contentPackId: string,
  ) {
    const contentPack = await tx.contentPack.findFirst({
      where: { id: contentPackId, projectId, draft: false },
      select: { id: true },
    });
    if (!contentPack) throw new Error("workflow_content_pack_invalid");
  }

  private async executionState(tx: TransactionClient, reference: ExecutionDispatchReference, attemptToken: string): Promise<
    { kind: "current"; ref: WorkflowExecutionReference; run: WorkflowRun; now: Date; restricted: boolean } | { kind: "terminal"; disposition: ExecutionDisposition }
  > {
    if (reference.subject.kind !== "workflow_run") return { kind: "terminal", disposition: { disposition: "superseded" } };
    const initial = await tx.workflowRun.findUnique({ where: { id: reference.subject.id }, include: { project: { select: { workspaceId: true } } } });
    if (!initial || initial.stage === "clip_rendering") return { kind: "terminal", disposition: { disposition: "superseded" } };
    await lockWorkspaceUsage(tx, initial.project.workspaceId);
    await this.lockAdmissionProject(tx, initial.projectId);
    await tx.$queryRaw`SELECT "id" FROM "Project" WHERE "id" = ${initial.projectId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "WorkflowRun" WHERE "id" = ${initial.id}::uuid FOR UPDATE`;
    const run = await tx.workflowRun.findUniqueOrThrow({ where: { id: initial.id } });
    const now = await this.databaseNow(tx);
    const project = await tx.project.findFirst({ where: { id: run.projectId, ...accessibleProjectWhere(now) }, select: { sourceRevision: true, ingestStatus: true, workspace: { select: { status: true } } } });
    if (!project || run.deploymentEpoch !== reference.deploymentEpoch || run.generation !== reference.generation) return { kind: "terminal", disposition: { disposition: "superseded" } };
    if (project.ingestStatus === "failed") return { kind: "terminal", disposition: { disposition: "cancelled" } };
    try {
      if (await readWorkflowRunInputHash(tx, run, project.sourceRevision) !== reference.inputHash) return { kind: "terminal", disposition: { disposition: "superseded" } };
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "workflow_source_revision_superseded") throw error;
      return { kind: "terminal", disposition: { disposition: "superseded" } };
    }
    if (run.status === "completed" || run.status === "partial") return { kind: "terminal", disposition: { disposition: "completed" } };
    if (run.status === "cancelled") return { kind: "terminal", disposition: { disposition: "cancelled" } };
    if (run.status === "failed") return { kind: "terminal", disposition: { disposition: "failed", failureCode: "workflow_failed" } };
    if ((run.status === "running" || run.status === "waiting") && run.attemptId !== attemptToken) return { kind: "terminal", disposition: { disposition: "superseded" } };
    return { kind: "current", ref: { id: run.id, projectId: run.projectId, stage: run.stage as WorkflowStage, generation: run.generation,
      deploymentEpoch: run.deploymentEpoch, attemptToken }, run, now, restricted: project.workspace.status !== "active" };
  }

  async lockExecution(tx: TransactionClient, reference: ExecutionDispatchReference, attemptToken: string): Promise<ExecutorDomainLock<WorkflowExecutionReference>> {
    const state = await this.executionState(tx, reference, attemptToken);
    if (state.kind === "terminal") return state;
    return state.restricted ? { kind: "terminal", disposition: { disposition: "superseded" }, restricted: true } : { kind: "current", ref: state.ref };
  }

  private executionAttempt(ref: WorkflowExecutionReference, context: ExecutorMutationContext, attemptCount = 0): WorkflowAttemptRef {
    if (context.reference.subject.kind !== "workflow_run" || context.reference.subject.id !== ref.id || context.reference.generation !== ref.generation ||
      context.reference.deploymentEpoch !== ref.deploymentEpoch || context.attemptToken !== ref.attemptToken) throw new Error("workflow_execution_reference_lost");
    return { workflowRunId: ref.id, projectId: ref.projectId, stage: ref.stage, attemptId: ref.attemptToken, attemptCount };
  }

  /** A per-command owner binding; same-Tx helpers never open a nested transaction. */
  private executionOwner(owner: string): WorkflowRunLifecycle {
    return new WorkflowRunLifecycle({ prisma: this.prisma, leaseOwner: owner });
  }

  private async ownedExecution(tx: TransactionClient, ref: WorkflowExecutionReference, context: ExecutorMutationContext) {
    const attempt = this.executionAttempt(ref, context);
    const now = await this.databaseNow(tx);
    const run = await tx.workflowRun.findFirst({ where: { id: ref.id, projectId: ref.projectId, stage: ref.stage, generation: ref.generation,
      deploymentEpoch: ref.deploymentEpoch, status: "running", attemptId: ref.attemptToken, leaseOwner: context.owner,
      leaseExpiresAt: { gt: now }, operationDeadlineAt: { gt: now } } });
    if (!run) throw new WorkflowAttemptLost(attempt);
    return { run, now, attempt: { ...attempt, attemptCount: run.attemptCount } };
  }

  private async bindExecutionWithinTransaction(tx: TransactionClient, ref: WorkflowExecutionReference, context: ExecutorMutationContext) {
    const attempt = this.executionAttempt(ref, context);
    const run = await tx.workflowRun.findUniqueOrThrow({ where: { id: ref.id } });
    const now = await this.databaseNow(tx);
    if (run.stage === "clip_rendering" || run.status !== "queued" || run.attemptId || run.leaseOwner || run.generation !== ref.generation || run.deploymentEpoch !== ref.deploymentEpoch ||
      run.attemptCount >= WORKFLOW_MAX_ATTEMPTS || (run.nextAttemptAt && run.nextAttemptAt > now) || context.leaseExpiresAt <= now ||
      context.leaseExpiresAt > context.operationDeadlineAt || context.operationDeadlineAt <= now ||
      (run.operationDeadlineAt && run.operationDeadlineAt.getTime() !== context.operationDeadlineAt.getTime())) throw new WorkflowAttemptLost(attempt);
    if (run.stage === "stt") {
      const usage = await tx.processingUsageReservation.findUnique({ where: { projectId: run.projectId }, select: { state: true } });
      if (usage?.state !== "settled" && usage?.state !== "refunded") throw new Error("processing_usage_not_settled");
    }
    await tx.workflowRun.update({ where: { id: run.id }, data: { status: "running", progress: 10, attemptId: ref.attemptToken, leaseOwner: context.owner,
      leaseExpiresAt: context.leaseExpiresAt, heartbeatAt: now, operationDeadlineAt: context.operationDeadlineAt, nextAttemptAt: null, nextPollAt: null, waitingSince: null, errorCode: null,
      requestedCount: null, ...(run.stage === "dubbing" ? {} : { succeededCount: null }), failedCount: null } });
    return { run, now };
  }

  async acquireExecution(tx: TransactionClient, ref: WorkflowExecutionReference, context: ExecutorMutationContext): Promise<ExecutorMutationResult> {
    const { run, now } = await this.bindExecutionWithinTransaction(tx, ref, context);
    const absolute = await appendExecutionDispatch(tx, { deploymentEpoch: ref.deploymentEpoch, kind: "operation_driver", subject: { kind: "workflow_run", id: run.id },
      generation: ref.generation, inputHash: context.reference.inputHash, dueAt: context.operationDeadlineAt, deadlineKind: "operation", observedDeadlineAt: context.operationDeadlineAt });
    const acquired = await appendExecutionDispatch(tx, { deploymentEpoch: ref.deploymentEpoch, kind: "operation_driver", subject: { kind: "workflow_run", id: run.id },
      generation: ref.generation, inputHash: context.reference.inputHash, dueAt: now, wakeKind: "execution_acquired", deadlineKind: "lease", observedDeadlineAt: context.leaseExpiresAt });
    return { dispatchIds: [absolute.reference.dispatchId, acquired.reference.dispatchId] };
  }

  async startExecution(tx: TransactionClient, ref: WorkflowExecutionReference, context: ExecutorMutationContext): Promise<ExecutorMutationResult> {
    const { run } = await this.ownedExecution(tx, ref, context);
    const execution = await tx.executionAttempt.findUniqueOrThrow({ where: { attemptToken: ref.attemptToken }, select: { processStartedAt: true } });
    if (execution.processStartedAt) return undefined;
    await tx.workflowRun.update({ where: { id: run.id }, data: { attemptCount: { increment: 1 } } });
    if (run.stage === "stt") await tx.transcript.update({ where: { projectId: run.projectId }, data: { workflowAttemptId: ref.attemptToken,
      status: "processing", provider: "elevenlabs", providerModel: SCRIBE_MODEL_ID, providerJobId: null, providerRequestId: null, providerSubmissionDeadlineAt: null, errorCode: null } });
    return undefined;
  }

  async renewExecution(tx: TransactionClient, ref: WorkflowExecutionReference, context: ExecutorMutationContext): Promise<ExecutorMutationResult> {
    const { run, now, attempt } = await this.ownedExecution(tx, ref, context);
    if (!run.operationDeadlineAt || run.operationDeadlineAt.getTime() !== context.operationDeadlineAt.getTime() || context.leaseExpiresAt <= now || context.leaseExpiresAt > run.operationDeadlineAt) throw new WorkflowAttemptLost(attempt);
    await tx.workflowRun.update({ where: { id: run.id }, data: { heartbeatAt: now, leaseExpiresAt: context.leaseExpiresAt } });
    return undefined;
  }

  async progressExecution(tx: TransactionClient, ref: WorkflowExecutionReference, context: ExecutorMutationContext, progress: ExecutorProgressInput): Promise<ExecutorMutationResult> {
    const { attempt } = await this.ownedExecution(tx, ref, context);
    await this.executionOwner(context.owner).reportProgressWithinTransaction(tx, attempt, progress.progress ?? 0);
    return undefined;
  }

  async commitArtifactExecution(_tx: TransactionClient, _ref: WorkflowExecutionReference, _context: ExecutorMutationContext, _artifact: ExecutorArtifactCommit): Promise<ExecutorMutationResult> {
    throw new Error("workflow_requires_typed_settlement");
  }

  private async executionWakes(tx: TransactionClient, ref: WorkflowExecutionReference, inputHash: string, retry: boolean): Promise<{ dispatchIds: string[] }> {
    if (retry) await tx.workflowRun.update({ where: { id: ref.id }, data: { generation: { increment: 1 }, operationDeadlineAt: null } });
    const finished = await appendExecutionDispatch(tx, { deploymentEpoch: ref.deploymentEpoch, kind: "operation_driver", subject: { kind: "workflow_run", id: ref.id },
      generation: ref.generation, inputHash, dueAt: await this.databaseNow(tx), wakeKind: "execution_finished" });
    const dispatchIds = [finished.reference.dispatchId];
    if (retry) dispatchIds.push((await this.dispatchRunWithinTransaction(tx, ref.id)).reference.dispatchId);
    return { dispatchIds };
  }

  async failExecution(tx: TransactionClient, ref: WorkflowExecutionReference, context: ExecutorMutationContext, failure: ExecutorFailureInput): Promise<ExecutorMutationResult> {
    const { attempt } = await this.ownedExecution(tx, ref, context);
    await this.executionOwner(context.owner).failAttemptWithinTransaction(tx, attempt, new WorkflowFailure(failure.failureCode, failure.retryable ? "retryable" : "permanent", failure.failureCode), {});
    const current = await tx.workflowRun.findUniqueOrThrow({ where: { id: ref.id }, select: { status: true } });
    return this.executionWakes(tx, ref, context.reference.inputHash, current.status === "queued");
  }

  async releaseExecution(tx: TransactionClient, ref: WorkflowExecutionReference, context: ExecutorMutationContext, release: ExecutorReleaseInput): Promise<ExecutorMutationResult> {
    const { attempt } = await this.ownedExecution(tx, ref, context);
    // Acquisition is uncharged; actual process-start records the charge.
    // Releasing or shutting down cannot undo a process that already ran.
    if (!await this.executionOwner(context.owner).releaseAttemptWithinTransaction(tx, attempt, { refundAttempt: false, reason: release.reason })) throw new WorkflowAttemptLost(attempt);
    return this.executionWakes(tx, ref, context.reference.inputHash, true);
  }

  /** Ends a queued run that no attempt owns. The caller holds the run's locks from `lockExecution`. */
  async failUnacquiredWithinTransaction(tx: TransactionClient, run: WorkflowRun, attemptId: string, errorCode: string): Promise<void> {
    await tx.workflowRun.update({ where: { id: run.id }, data: { status: "failed", progress: 100, errorCode, nextAttemptAt: null } });
    if (run.stage === "stt") await tx.transcript.updateMany({ where: { projectId: run.projectId, status: "queued" }, data: { status: "failed", errorCode } });
    const event = { workflowRunId: run.id, projectId: run.projectId, stage: run.stage as WorkflowStage, attemptId };
    await this.appendEvent(tx, { ...event, status: "failed", progress: 100, errorCode, transition: "expired_unacquired" });
    await this.emitFinishedOperations(tx, event);
  }

  async expireExecution(tx: TransactionClient, reference: ExecutionDispatchReference, attemptToken: string, observation: ExecutorExpiryObservation): Promise<ExecutorExpiryResult> {
    const state = await this.executionState(tx, reference, attemptToken);
    if (state.kind === "terminal") return { kind: state.disposition.disposition === "superseded" ? "superseded" : "terminal" };
    const { run, ref, now } = state;
    const admitted = await tx.executionAttempt.findUniqueOrThrow({ where: { attemptToken }, include: { dispatch: true } });
    if (admitted.dispatchId !== reference.dispatchId || admitted.deploymentEpoch !== reference.deploymentEpoch || admitted.generation !== reference.generation ||
      admitted.inputHash !== reference.inputHash || admitted.dispatch.subjectKind !== "workflow_run" || admitted.dispatch.subjectId !== run.id) return { kind: "superseded" };
    if (observation.kind === "operation" && observation.observedDeadlineAt.getTime() !== admitted.operationDeadlineAt.getTime()) return { kind: "superseded" };
    const dueAt = new Date(Math.min(run.leaseExpiresAt?.getTime() ?? Infinity, admitted.operationDeadlineAt.getTime()));
    if (dueAt > now) return { kind: "sleep", dueAt };
    if (run.status === "waiting") throw new Error("provider_wait_execution_not_closed");
    const absolute = admitted.operationDeadlineAt <= now;
    if (run.status === "queued" && !run.attemptId) {
      if (!absolute) return { kind: "superseded" };
      await this.failUnacquiredWithinTransaction(tx, run, attemptToken, "operation_deadline_exceeded");
    } else {
      if (!run.attemptId || !run.leaseOwner || run.leaseExpiresAt === null || run.attemptId !== attemptToken) return { kind: "superseded" };
      await this.executionOwner(run.leaseOwner).failAttemptWithinTransaction(tx, { workflowRunId: run.id, projectId: run.projectId, stage: run.stage as WorkflowStage, attemptId: attemptToken, attemptCount: run.attemptCount },
        new WorkflowFailure(absolute ? "operation_deadline_exceeded" : "worker_stalled", absolute ? "permanent" : "retryable", "Workflow deadline expired"), { expiredLeaseOnly: true });
    }
    const current = await tx.workflowRun.findUniqueOrThrow({ where: { id: ref.id }, select: { status: true } });
    return { kind: "expired", ...await this.executionWakes(tx, ref, reference.inputHash, current.status === "queued") };
  }

  /** Registers the frozen run in the caller's domain transaction. Safe to replay. */
  async dispatchRunWithinTransaction(tx: TransactionClient, runId: string): Promise<ExecutionDispatchRecord> {
    const dispatch = await appendWorkflowRunDispatch(tx, runId);
    collectExecutionDispatch(tx, dispatch.reference.dispatchId);
    return dispatch;
  }

  /** A stored receipt can recollect its exact parent/drain; it never admits work. */
  async recoverClipRenderRunWithinTransaction(tx: TransactionClient, runId: string, workspaceId: string,
    receipt?: { projectId?: string; result?: unknown }) {
    const initial = await tx.workflowRun.findFirst({ where: { id: runId, ...(receipt?.projectId ? { projectId: receipt.projectId } : {}), stage: "clip_rendering", project: { workspaceId } }, select: { projectId: true } });
    if (!initial) return;
    const admission = await this.lockRenderAdmissionWithinTransaction(tx, initial.projectId, workspaceId);
    await tx.$queryRaw`SELECT "id" FROM "WorkflowRun" WHERE "id" = ${runId}::uuid FOR UPDATE`;
    const now = await this.databaseNow(tx);
    const parent = await tx.workflowRun.findFirst({ where: { id: runId, projectId: initial.projectId, stage: "clip_rendering", deploymentEpoch: admission.epoch,
      project: { workspaceId, ...accessibleProjectWhere(now), workspace: { status: "active" } } } });
    if (!parent) return;
    if (["queued", "running", "waiting"].includes(parent.status)) { await this.dispatchRunWithinTransaction(tx, parent.id); return; }
    if (!receipt?.result || typeof receipt.result !== "object" || Array.isArray(receipt.result)) return;
    const result = receipt.result as Record<string, unknown>, response = result.response as { workflowRunId?: unknown } | null;
    if (response?.workflowRunId !== parent.id || !Array.isArray(result.selection)) throw new Error("render_receipt_selection_invalid");
    const deferred: string[] = [];
    for (const value of result.selection) {
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("render_receipt_selection_invalid");
      const item = value as Record<string, unknown>;
      if (typeof item.id !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(item.id) || typeof item.deferredToDrain !== "boolean") throw new Error("render_receipt_selection_invalid");
      if (item.deferredToDrain) deferred.push(item.id);
    }
    if (!deferred.length) return;
    // All members accepted before this first drain froze belong to this one
    // successor. Never follow arbitrary current cache ownership or a run graph.
    const drain = await this.liveRenderSuccessor(tx, parent.projectId, parent.id, admission.epoch);
    if (!drain) return;
    const pending = await tx.clipRender.findMany({ where: { id: { in: deferred }, clip: { projectId: parent.projectId }, status: { in: ["pending", "rendering"] },
      OR: [{ workflowRunId: null }, { workflowRunId: drain.id }] }, select: { id: true, workflowRunId: true } });
    if (!pending.length) return;
    if (drain.renderWorkSetFrozenAt) {
      const members = await tx.renderGroupMember.findMany({ where: { workflowRunId: drain.id, clipRenderId: { in: pending.filter(row => row.workflowRunId === drain.id).map(row => row.id) },
        invalidatedAt: null, outcomes: { none: { result: { in: ["completed", "permanent", "superseded"] } } } }, select: { clipRenderId: true } });
      if (!members.length) return;
    }
    await this.dispatchRunWithinTransaction(tx, drain.id);
  }

  /** New export admission and receipt recovery share the normal render ledger.
   * Call before taking a Clip lock; selection completion already holds these locks. */
  async lockRenderAdmissionWithinTransaction(tx: TransactionClient, projectId: string, workspaceId: string) {
    const admission = await readExecutionAdmission(tx);
    await lockWorkspaceUsage(tx, workspaceId);
    await this.lockAdmissionProject(tx, projectId);
    await tx.$queryRaw`SELECT "id" FROM "Project" WHERE "id" = ${projectId}::uuid FOR UPDATE`;
    return admission;
  }

  /** Caller holds Project admission serialization; successors have exact native lineage. */
  private async liveRenderParentOrDrain(tx: TransactionClient, projectId: string, parentId: string | null, epoch: number): Promise<WorkflowRun | null> {
    const parent = parentId ? await tx.workflowRun.findFirst({ where: { id: parentId, projectId, stage: "clip_rendering", deploymentEpoch: epoch } }) : null;
    if (!parent) return null;
    if (["queued", "running", "waiting"].includes(parent.status)) return parent;
    return this.liveRenderSuccessor(tx, projectId, parent.id, epoch);
  }

  /** The run that renders what a settled run left behind: its own drain, or the unfrozen run
   * its settlement found instead (`admitLateRenderFollowUp`), which adopts every unassigned render. */
  private async liveRenderSuccessor(tx: TransactionClient, projectId: string, parentId: string, epoch: number): Promise<WorkflowRun | null> {
    const drain = await tx.workflowRun.findFirst({ where: { projectId, stage: "clip_rendering", deploymentEpoch: epoch,
      idempotencyKey: `drain-${parentId}`, status: { in: ["queued", "running", "waiting"] } } });
    if (drain) return drain;
    const joinable = await this.joinableRenderRun(tx, projectId);
    return joinable?.deploymentEpoch === epoch ? joinable : null;
  }

  /** The live render run that new export work joins: one that has not frozen its
   * work set yet, and so still adopts it. A frozen run waits only for the renders
   * it already has, so an export beside it gets a run of its own and starts now.
   * The live index allows one queued or running render run per Project, and any
   * number of frozen (`waiting`) ones. Caller holds Project admission serialization. */
  private joinableRenderRun(tx: TransactionClient, projectId: string): Promise<WorkflowRun | null> {
    return tx.workflowRun.findFirst({ where: { projectId, stage: "clip_rendering",
      OR: [{ status: { in: ["queued", "running"] } }, { status: "waiting", renderWorkSetFrozenAt: null }] } });
  }

  async handoffClipExportWithinTransaction(tx: TransactionClient, exportId: string, workspaceId: string,
    acceptedReceipt?: { id: string; actorUserId: string }) {
    // Recovery authority is the committed, authenticated receipt's exact tuple,
    // not an admission bypass flag or the mere existence of a pending export.
    const receipt = acceptedReceipt ? await tx.operationReceipt.findFirst({ where: {
      id: acceptedReceipt.id, actorUserId: acceptedReceipt.actorUserId, workspaceId,
      command: "create_clip_export", resourceType: "clip_export", resourceId: exportId,
    }, select: { id: true } }) : null;
    if (acceptedReceipt && !receipt) throw new Error("render_receipt_recovery_invalid");
    const initial = await tx.clipExport.findFirst({ where: { id: exportId, workspaceId, project: { ...accessibleProjectWhere(), workspace: { status: "active" } } }, select: { projectId: true } });
    if (!initial) throw new ExpectedDomainFailureError({ code: "project_not_found", kind: "missing", message: "Project not found" });
    const admission = await this.lockRenderAdmissionWithinTransaction(tx, initial.projectId, workspaceId);
    const now = await this.databaseNow(tx);
    const exported = await tx.clipExport.findFirst({ where: { id: exportId, workspaceId, project: { ...accessibleProjectWhere(now), workspace: { status: "active" } } }, include: { variants: { include: { render: true } } } });
    if (!exported) throw new ExpectedDomainFailureError({ code: "project_not_found", kind: "missing", message: "Project not found" });
    const pending = exported.variants.flatMap(variant => variant.render?.status === "pending" && !variant.render.workflowRunId ? [variant.render] : []);
    const assigned = [...new Set(exported.variants.flatMap(variant => variant.render?.workflowRunId ? [variant.render.workflowRunId] : []))];
    for (const run of await tx.workflowRun.findMany({ where: { id: { in: assigned }, projectId: exported.projectId, stage: "clip_rendering", deploymentEpoch: admission.epoch, status: { in: ["queued", "running", "waiting"] } } })) {
      await this.dispatchRunWithinTransaction(tx, run.id);
    }
    if (!pending.length) return;
    // A missing handoff is still the original accepted operation, never a new budget.
    const deadline = new Date(exported.createdAt.getTime() + 45 * 60_000);
    if (deadline <= now && exported.retryCount === 0) {
      const ids = pending.map(render => render.id), variantIds = pending.map(render => render.exportVariantId!);
      await tx.clipRender.updateMany({ where: { id: { in: ids }, status: "pending", workflowRunId: null }, data: { status: "failed", failureDisposition: "permanent", errorCode: "operation_deadline_exceeded", completedAt: now } });
      await tx.clipExportVariant.updateMany({ where: { id: { in: variantIds } }, data: { status: "failed", errorCode: "operation_deadline_exceeded", completedAt: now } });
      await syncClipExportAggregates(tx, variantIds);
      await flushWorkspaceEvents(tx);
      return;
    }
    const epoch = await tx.executionEpoch.findUniqueOrThrow({ where: { id: 1 } });
    if (exported.retryCount === 0 && exported.createdAt < epoch.changedAt) throw new Error("render_admission_epoch_superseded");
    // Only the recorded retry parent, or the run that renders what it left behind,
    // proves that this retry handoff survived. Another frozen run is unrelated.
    let run: WorkflowRun | null;
    if (exported.retryCount !== 0) {
      run = await this.liveRenderParentOrDrain(tx, exported.projectId, exported.workflowRunId, admission.epoch);
      if (!run) throw new Error("render_retry_handoff_missing");
    } else run = await this.joinableRenderRun(tx, exported.projectId);
    if (run && run.deploymentEpoch !== admission.epoch) throw new Error("render_admission_epoch_superseded");
    const joined = run;
    if (!run) {
      if (!receipt) assertExecutionAdmissionOpen(admission);
      // Explicit retry admission owns its own budget. A missing retry parent
      // cannot be reconstructed from the original export acceptance timestamp.
      if (exported.retryCount !== 0) throw new Error("render_retry_handoff_missing");
      const admitted = await this.admitWithinTransaction(tx, { projectId: exported.projectId, stage: "clip_rendering", idempotencyKey: `export:${exportId}:${exported.retryCount}` });
      run = await tx.workflowRun.update({ where: { id: admitted.id }, data: { operationDeadlineAt: deadline } });
    }
    await tx.$queryRaw`SELECT "id" FROM "WorkflowRun" WHERE "id" = ${run.id}::uuid FOR UPDATE`;
    if (!run.renderWorkSetFrozenAt) {
      await tx.clipRender.updateMany({ where: { id: { in: pending.map(render => render.id) }, workflowRunId: null, status: "pending" }, data: { workflowRunId: run.id } });
    }
    // Only a retry whose recorded parent froze still waits for that run: its settlement admits the late-work drain.
    await tx.clipExport.update({ where: { id: exportId }, data: { workflowRunId: run.id } });
    await this.dispatchRunWithinTransaction(tx, run.id);
    // A new run's admission event already re-reads the Project and its exports. A run that was already live says
    // nothing of its own, so open pages would not show the new export. A replay is absorbed by the event's key.
    if (joined && pending.length) await this.appendEvent(tx, { projectId: exported.projectId, workflowRunId: joined.id, attemptId: joined.id,
      stage: "clip_rendering", status: joined.status as WorkflowStatus, progress: joined.progress, errorCode: null, transition: `export_joined:${exportId}`,
      changes: [{ kind: "export", id: exportId, clipId: exported.clipId, status: "pending" }] });
  }

  private async admitWithinTransaction(
    tx: TransactionClient,
    input: Omit<AdmitWorkflowRunInput, "contentPack">,
  ): Promise<{ id: string; created: boolean }> {
    if (input.stage === "stt") {
      // Processing Usage settles inside every speech-to-text admission
      // transaction before this point. No stt run exists without it.
      const usage = await tx.processingUsageReservation.findUnique({
        where: { projectId: input.projectId },
        select: { state: true },
      });
      if (usage?.state !== "settled" && usage?.state !== "refunded")
        throw new Error("processing_usage_not_settled");
    }
    const workflowRunId = randomUUID();
    const inserted = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO "WorkflowRun" (
        "id", "deploymentEpoch", "projectId", "idempotencyKey", "stage", "status",
        "progress", "attemptCount", "contentPackId",
        "createdAt", "updatedAt"
      ) VALUES (
        ${workflowRunId}::uuid, (SELECT "epoch" FROM "ExecutionEpoch" WHERE "id" = 1), ${input.projectId}::uuid,
        ${input.idempotencyKey}, ${input.stage}, 'queued', 0, 0,
        ${input.contentPackId ?? null}::uuid,
        (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'), (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
      )
      ON CONFLICT ("projectId", "idempotencyKey") DO NOTHING
      RETURNING "id"
    `;
    if (inserted[0]) {
      await this.appendEvent(tx, {
        projectId: input.projectId,
        workflowRunId: inserted[0].id,
        attemptId: inserted[0].id,
        stage: input.stage,
        status: "queued",
        progress: 0,
        errorCode: null,
        transition: "admitted",
        newRun: true,
        // A new run changes what the Project screen shows; its percent and stage events do not.
        changes: [{ kind: "project" }],
      });
      return { id: inserted[0].id, created: true };
    }
    const winner = await tx.workflowRun.findUniqueOrThrow({
      where: {
        projectId_idempotencyKey: {
          projectId: input.projectId,
          idempotencyKey: input.idempotencyKey,
        },
      },
      select: { id: true },
    });
    return { id: winner.id, created: false };
  }

  private async recoverAdmissionConflict(
    input: Pick<AdmitWorkflowRunInput, "projectId" | "idempotencyKey" | "stage">,
    error: unknown,
  ) {
    if ((error as { code?: unknown }).code !== "P2002") throw error;
    const idempotentWinner = await this.prisma.workflowRun.findUnique({
      where: {
        projectId_idempotencyKey: {
          projectId: input.projectId,
          idempotencyKey: input.idempotencyKey,
        },
      },
      select: { id: true },
    });
    if (idempotentWinner) return { id: idempotentWinner.id, created: false };
    const liveWinner = await this.prisma.workflowRun.findFirst({
      where: {
        projectId: input.projectId,
        stage: input.stage,
        status: { in: ["queued", "running", "waiting"] },
      },
      select: { id: true },
    });
    if (!liveWinner) throw error;
    return { id: liveWinner.id, created: false };
  }

  async admit(input: AdmitWorkflowRunInput): Promise<{ id: string; created: boolean }> {
    return this.admitRoot(input);
  }

  /** Ordinary render requests mutate their variants and register the run in
   * one admission transaction, including when an active run absorbs them. The
   * caller's transaction already holds the render admission locks
   * (`lockRenderAdmissionWithinTransaction`); `admission` is what they read. */
  async admitClipRendering(input: { projectId: string; idempotencyKey: string; variants: readonly {
    clipId: string; aspectRatio: Prisma.ClipRenderCreateManyInput["aspectRatio"]; resolution: Prisma.ClipRenderCreateManyInput["resolution"];
  }[] }, held?: { tx: TransactionClient; admission: ExecutionAdmission }): Promise<{ id: string; created: boolean }> {
    return this.admitRoot({ projectId: input.projectId, idempotencyKey: input.idempotencyKey, stage: "clip_rendering" }, input.variants, held);
  }

  private async admitRoot(input: AdmitWorkflowRunInput, variants?: readonly {
    clipId: string; aspectRatio: Prisma.ClipRenderCreateManyInput["aspectRatio"]; resolution: Prisma.ClipRenderCreateManyInput["resolution"];
  }[], held?: { tx: TransactionClient; admission: ExecutionAdmission }): Promise<{ id: string; created: boolean }> {
    const admit = async (tx: TransactionClient) => {
        // Both locks last until commit, so a caller that holds them needs neither again.
        const admission = held?.admission ?? await readExecutionAdmission(tx);
        if (!held) await this.lockAdmissionProject(tx, input.projectId);
        const existing = await tx.workflowRun.findUnique({
          where: {
            projectId_idempotencyKey: {
              projectId: input.projectId,
              idempotencyKey: input.idempotencyKey,
            },
          },
          select: { id: true },
        });
        if (variants && existing) {
          // The native run key is this command's receipt. A completed replay
          // cannot reset its terminal cache into unowned pending work.
          if (await tx.workflowRun.count({ where: { id: existing.id, status: { in: ["queued", "running", "waiting"] } } })) await this.dispatchRunWithinTransaction(tx, existing.id);
          return { id: existing.id, created: false };
        }
        if (variants) {
          assertExecutionAdmissionOpen(admission);
          const clipIds = [...new Set(variants.map(variant => variant.clipId))];
          const clips = await tx.clip.findMany({ where: { id: { in: clipIds }, projectId: input.projectId },
            select: { renders: { where: { exportVariantId: null }, select: { id: true, clipId: true, aspectRatio: true, status: true } } } });
          if (clips.length !== clipIds.length) throw new Error("clip_render_admission_invalid");
          const byIdentity = new Map(clips.flatMap(clip => clip.renders).map(row => [`${row.clipId}:${row.aspectRatio}`, row]));
          const creates: Prisma.ClipRenderCreateManyInput[] = [];
          const resets = new Map<Prisma.ClipRenderCreateManyInput["resolution"], string[]>();
          for (const variant of variants) {
            const row = byIdentity.get(`${variant.clipId}:${variant.aspectRatio}`);
            if (!row) creates.push({ ...variant, status: "pending" });
            else if (!["pending", "rendering"].includes(row.status)) {
              const ids = resets.get(variant.resolution) ?? []; ids.push(row.id); resets.set(variant.resolution, ids);
            }
          }
          if (creates.length) await tx.clipRender.createMany({ data: creates });
          for (const [resolution, ids] of resets) await tx.clipRender.updateMany({ where: { id: { in: ids } }, data: {
            status: "pending", storageKey: null, sizeBytes: null, durationSec: null, errorCode: null, failureDisposition: null,
            captionDiagnostics: Prisma.DbNull, workflowAttemptId: null, workflowRunId: null, startedAt: null, completedAt: null, resolution, watermark: false,
          } });
        }
        if (existing) return { id: existing.id, created: false };
        const active = await tx.workflowRun.findFirst({
          where: {
            projectId: input.projectId,
            stage: input.stage,
            status: { in: ["queued", "running", "waiting"] },
          },
          // `queued` sorts first: the run that has not frozen is the one that adopts new renders.
          orderBy: { status: "asc" },
          select: { id: true },
        });
        if (active) { if (variants) await this.dispatchRunWithinTransaction(tx, active.id); return { id: active.id, created: false }; }
        assertExecutionAdmissionOpen(admission);

        let contentPackId = input.contentPackId ?? null;
        if (input.contentPack) {
          const contentPack = await tx.contentPack.create({
            data: {
              ...input.contentPack,
              projectId: input.projectId,
            },
            select: { id: true },
          });
          contentPackId = contentPack.id;
        } else if (contentPackId) {
          await this.requireCommittedContentPack(
            tx,
            input.projectId,
            contentPackId,
          );
        }
        const admitted = await this.admitWithinTransaction(tx, {
          projectId: input.projectId, idempotencyKey: input.idempotencyKey, stage: input.stage, contentPackId,
        });
        await this.dispatchRunWithinTransaction(tx, admitted.id);
        return admitted;
    };
    if (held) return admit(held.tx);
    try { return await this.transaction(admit); }
    catch (error) { return this.recoverAdmissionConflict(input, error); }
  }

  /** Manual retries share admission serialization with rescue and settlement.
   * Only settled failed children may leave their old lineage. Unassigned work
   * joins an unfrozen run or its normal drain follow-up. */
  async retryFailedClipExport(input: RetryFailedClipExportInput): Promise<boolean> {
    return this.transaction(async (tx) => {
      // library lock before any asset or kit lock; see library-reference-guard.ts. A retry makes failed
      // snapshots executable again, so it is a reference writer; the lock is the first of this transaction.
      const library = await readExportSnapshotLibrary(tx, input.projectId, input.variantIds);
      if (library) await acquireLibraryLockShared(tx, library.scope.workspaceId);
      return this.retryFailedClipExportWithinTransaction(tx, input);
    });
  }

  /** The one reset, admit and dispatch implementation behind a manual retry and
   * a create-export that lands on its own failed export. A caller already
   * inside `lockRenderAdmissionWithinTransaction` may call it: the epoch read
   * is a shared lock and the project advisory lock is held by this same
   * session, so both are re-entrant and no lock is taken in a new order. It
   * dispatches the run itself, so the caller must not hand the export off again.
   *
   * Reference writer: a snapshot that names a library file is checked live before it is reset. The caller
   * holds the library lock shared, taken before every other lock (`retryFailedClipExport` above, or
   * `ClipExportService.create` when its document names library files: a reused export freezes the same
   * revision, so its snapshot names the same files). */
  async retryFailedClipExportWithinTransaction(tx: TransactionClient, input: RetryFailedClipExportInput): Promise<boolean> {
    const admission = await readExecutionAdmission(tx);
    await input.beforeMutation?.(tx);
    await this.lockAdmissionProject(tx, input.projectId);
    const failed = await tx.clipExportVariant.findMany({
      where: {
        id: { in: input.variantIds }, exportId: input.exportId, status: "failed",
        export: { projectId: input.projectId, retryCount: input.expectedRetryCount, project: accessibleProjectWhere() },
        render: {
          status: "failed",
          OR: [{ workflowRunId: null }, { workflowRun: { status: { in: ["completed", "partial", "failed", "cancelled"] } } }],
        },
      },
      select: { id: true },
    });
    if (failed.length === 0) {
      const exported = await tx.clipExport.findFirst({ where: { id: input.exportId, projectId: input.projectId }, select: { workflowRunId: true, variants: { select: { status: true } } } });
      if (exported) {
        const run = await this.liveRenderParentOrDrain(tx, input.projectId, exported.workflowRunId, admission.epoch);
        if (run) await this.dispatchRunWithinTransaction(tx, run.id);
        else if (exported.variants.some(variant => variant.status === "pending" || variant.status === "rendering")) throw new Error("render_retry_handoff_missing");
      }
      return false;
    }
    assertExecutionAdmissionOpen(admission);
    const ids = failed.map((variant) => variant.id);
    const snapshotLibrary = await readExportSnapshotLibrary(tx, input.projectId, ids);
    if (snapshotLibrary) await assertExportSnapshotFilesLive(tx, snapshotLibrary);
    if (input.refuseWhenFilesLive) throw input.refuseWhenFilesLive;
    const reset = { status: "pending" as const, errorCode: null, startedAt: null,
      completedAt: null, storageKey: null, sizeBytes: null, durationSec: null };
    await tx.clipRender.updateMany({
      where: { exportVariantId: { in: ids }, status: "failed" },
      data: { ...reset, workflowRunId: null, workflowAttemptId: null, failureDisposition: null, watermark: false },
    });
    await tx.clipExportVariant.updateMany({
      where: { id: { in: ids }, status: "failed" }, data: reset,
    });
    const exported = await tx.clipExport.update({
      where: { id: input.exportId },
      data: { retryCount: { increment: 1 } },
      select: { retryCount: true, clipId: true },
    });
    const active = await this.joinableRenderRun(tx, input.projectId);
    const admitted = active ?? await this.admitWithinTransaction(tx, {
      projectId: input.projectId, stage: "clip_rendering",
      idempotencyKey: `export-retry:${input.exportId}:${exported.retryCount}`,
    });
    await tx.clipExport.update({ where: { id: input.exportId }, data: { workflowRunId: admitted.id } });
    await syncClipExportAggregates(tx, ids);
    await this.dispatchRunWithinTransaction(tx, admitted.id);
    // A new run's admission event already re-reads the Project and its exports. A run that was
    // already live says nothing of its own, so open pages would keep showing the failed export.
    if (active) await this.appendEvent(tx, { projectId: input.projectId, workflowRunId: active.id, attemptId: active.attemptId ?? active.id,
      stage: "clip_rendering", status: active.status as WorkflowStatus, progress: active.progress, errorCode: null,
      transition: `export_retried:${input.exportId}:${exported.retryCount}`,
      changes: [{ kind: "export", id: input.exportId, clipId: exported.clipId, status: "pending" }] });
    return true;
  }

  /** After an upgrade gains `export.noWatermark`: resets the Project's marked
   * outputs and hands them to the live render run, or admits one, as a manual
   * export retry does. Admission closed or a lost entitlement does nothing. */
  async clearProjectWatermarks(input: { projectId: string; workspaceId: string }): Promise<WatermarkClearanceResult> {
    return this.transaction(async (tx) => {
      await this.lockRenderAdmissionWithinTransaction(tx, input.projectId, input.workspaceId);
      const cleared = await clearProjectWatermarksWithinTransaction(tx, { ...input, lineageRunId: null });
      if (cleared.kind !== "cleared" || !cleared.renderIds.length) return cleared;
      const active = await tx.workflowRun.findFirst({
        where: { projectId: input.projectId, stage: "clip_rendering", status: { in: ["queued", "running", "waiting"] } },
        orderBy: { status: "asc" },
        select: { id: true },
      });
      // `queued` sorts first: an unfrozen run adopts the pending rows; a frozen one's settlement drains them.
      const run = active ?? await this.admitWithinTransaction(tx, {
        projectId: input.projectId, stage: "clip_rendering", idempotencyKey: `watermark-clearance:${randomUUID()}`,
      });
      if (cleared.exportIds.length) await tx.clipExport.updateMany({ where: { id: { in: cleared.exportIds } }, data: { workflowRunId: run.id } });
      await this.dispatchRunWithinTransaction(tx, run.id);
      return cleared;
    });
  }

  /** Admits a run and persists its domain handoff in the same transaction.
   * Workers can never claim a queued run whose required domain row is still
   * missing. The project advisory lock preserves the ordinary admission
   * serialization contract. */
  async admitWithHandoff<T>(
    input: AdmitWorkflowRunInput,
    handoff: (tx: TransactionClient, run: { id: string; created: boolean }) => Promise<T>,
    transactionClient?: TransactionClient,
  ): Promise<{ id: string; created: boolean; handoff: T }> {
    const admit = async (tx: TransactionClient) => {
      // A caller transaction is an already admitted parent's atomic handoff.
      const admission = transactionClient ? null : await readExecutionAdmission(tx);
      if (input.stage === "dubbing") {
        const project = await tx.project.findUniqueOrThrow({ where: { id: input.projectId }, select: { workspaceId: true } });
        await lockWorkspaceUsage(tx, project.workspaceId);
        await lockGenerationUsage(tx, project.workspaceId);
      }
      await this.lockAdmissionProject(tx, input.projectId);
      const existing = await tx.workflowRun.findUnique({
        where: { projectId_idempotencyKey: { projectId: input.projectId, idempotencyKey: input.idempotencyKey } },
        select: { id: true },
      });
      let admitted: { id: string; created: boolean };
      if (existing) {
        admitted = { id: existing.id, created: false };
      } else {
        if (admission) assertExecutionAdmissionOpen(admission);
        const active = await tx.workflowRun.findFirst({
          where: { projectId: input.projectId, stage: input.stage, status: { in: ["queued", "running", "waiting"] } },
          select: { id: true },
        });
        if (active) throw new Error("workflow_stage_admission_busy");
        if (input.contentPackId) await this.requireCommittedContentPack(tx, input.projectId, input.contentPackId);
        admitted = await this.admitWithinTransaction(tx, { ...input, contentPackId: input.contentPackId ?? null });
      }
      const value = await handoff(tx, admitted);
      await this.dispatchRunWithinTransaction(tx, admitted.id);
      return { ...admitted, handoff: value };
    };
    return transactionClient ? admit(transactionClient) : this.transaction(admit);
  }

  async admitTranscript(
    input: AdmitTranscriptWorkflowRunInput,
    transactionClient?: TransactionClient,
  ): Promise<{ id: string; created: boolean }> {
    const admit = async (tx: TransactionClient) => {
      const admission = transactionClient ? null : await readExecutionAdmission(tx);
      await this.lockAdmissionProject(tx, input.projectId);
      const existing = await tx.workflowRun.findUnique({
        where: {
          projectId_idempotencyKey: {
            projectId: input.projectId,
            idempotencyKey: input.idempotencyKey,
          },
        },
        select: { id: true },
      });
      if (existing) return { id: existing.id, created: false };
      const active = await tx.workflowRun.findFirst({
        where: {
          projectId: input.projectId,
          stage: "stt",
          status: { in: ["queued", "running", "waiting"] },
        },
        select: { id: true },
      });
      if (active) return { id: active.id, created: false };
      if (admission) assertExecutionAdmissionOpen(admission);

      let contentPackId = input.contentPackId ?? null;
      if (input.contentPack) {
        const contentPack = await tx.contentPack.create({
          data: {
            ...input.contentPack,
            projectId: input.projectId,
          },
          select: { id: true },
        });
        contentPackId = contentPack.id;
      } else if (contentPackId) {
        await this.requireCommittedContentPack(tx, input.projectId, contentPackId);
      }
      // The status is read before the audio: an import commits its Source Audio before it is ready, or takes none.
      const project = await tx.project.findUniqueOrThrow({ where: { id: input.projectId }, select: { ingestStatus: true, sourceRevision: true, sourceProbe: true } });
      const audio = await tx.sourceAudio.findUnique({ where: { projectId_sourceRevision: { projectId: input.projectId, sourceRevision: project.sourceRevision } }, select: { id: true } });
      // Refused while the Transcript this run would replace is untouched. A running import can still bring the audio.
      if (!audio && project.ingestStatus === "ready" && await this.transcribesSpeech(tx, contentPackId, project.sourceProbe))
        throw new ExpectedDomainFailureError({ code: "source_audio_unavailable", kind: "unprocessable", message: USER_ERROR_MESSAGES.source_audio_unavailable! });
      const admitted = await this.admitWithinTransaction(tx, {
        projectId: input.projectId,
        idempotencyKey: input.idempotencyKey,
        stage: "stt",
        contentPackId,
      });
      if (!admitted.created) return admitted;
      if (await this.savedTranscriptServes(tx, input, contentPackId)) {
        const run = await tx.workflowRun.findUniqueOrThrow({ where: { id: admitted.id } });
        await this.handOffTranscript(tx, run, run.id, { id: run.id, status: "queued" });
        return admitted;
      }

      if (input.languageCode !== undefined) {
        await tx.project.update({
          where: { id: input.projectId },
          data: { languageCode: input.languageCode },
        });
      }
      await tx.transcript.upsert({
        where: { projectId: input.projectId },
        create: {
          projectId: input.projectId,
          status: "queued",
          provider: input.transcriptProvider,
          providerModel: input.transcriptProviderModel,
          sourceAudioId: audio?.id ?? null,
          sourceRevision: project.sourceRevision,
          providerJobId: null,
          errorCode: null,
        },
        update: {
          status: "queued",
          provider: input.transcriptProvider,
          providerModel: input.transcriptProviderModel,
          sourceAudioId: audio?.id ?? null,
          sourceRevision: project.sourceRevision,
          providerJobId: null,
          workflowAttemptId: null,
          errorCode: null,
          completedAt: null,
        },
      });
      await this.dispatchRunWithinTransaction(tx, admitted.id);
      return admitted;
    };
    if (transactionClient) return admit(transactionClient);
    try {
      return await this.transaction(admit);
    } catch (error) {
      return this.recoverAdmissionConflict({ ...input, stage: "stt" }, error);
    }
  }

  /**
   * Whether the Project's completed Transcript already is what this generation would transcribe: the same source
   * audio, the same requested language and a Scribe model still chosen for it. Reads `languageCode` before this
   * admission writes it: only a generation's settings change it, and each one that did transcribed in it.
   */
  private async savedTranscriptServes(tx: TransactionClient, input: AdmitTranscriptWorkflowRunInput, contentPackId: string | null): Promise<boolean> {
    const project = await tx.project.findUniqueOrThrow({ where: { id: input.projectId }, select: { languageCode: true, sourceRevision: true, sourceProbe: true,
      transcript: { select: { status: true, provider: true, providerModel: true, languageCode: true, sourceRevision: true, sourceAudioId: true } } } });
    const transcript = project.transcript;
    if (transcript?.status !== "completed" || transcript.provider !== input.transcriptProvider || !transcript.sourceAudioId || transcript.sourceRevision !== project.sourceRevision) return false;
    if (input.languageCode !== undefined && input.languageCode !== project.languageCode) return false;
    const audio = await tx.sourceAudio.findUnique({ where: { projectId_sourceRevision: { projectId: input.projectId, sourceRevision: project.sourceRevision } }, select: { id: true } });
    if (audio?.id !== transcript.sourceAudioId) return false;
    // Automatic detection submits with the language its probe pinned, or with none.
    const requested = toProviderLanguageCode(project.languageCode);
    const models = requested ? [scribeModelForLanguage(requested)] : [scribeModelForLanguage(null), scribeModelForLanguage(toProviderLanguageCode(transcript.languageCode))];
    if (!transcript.providerModel || !models.includes(transcript.providerModel)) return false;
    return this.transcribesSpeech(tx, contentPackId, project.sourceProbe);
  }

  /** False when supplied or switched-off captions, or a source without sound, replace speech-to-text: their own plan writes the Transcript. */
  private async transcribesSpeech(tx: TransactionClient, contentPackId: string | null, sourceProbe: Prisma.JsonValue): Promise<boolean> {
    const pack = contentPackId ? await tx.contentPack.findUnique({ where: { id: contentPackId } }) : null;
    const probe = sourceProbeSchema.safeParse(sourceProbe);
    return planTranscript({ captionedVideo: pack ? parseStoredContentPack(pack).captionedVideo : undefined, sourceProbe: probe.success ? probe.data : null }).kind === "speech_to_text";
  }

  async findReusableGenerationRun(
    projectId: string,
    includeCompleted: boolean,
  ): Promise<{ id: string; updatedAt: Date } | null> {
    return this.prisma.workflowRun.findFirst({
      where: {
        projectId,
        ...(includeCompleted
          ? {}
          : { status: { in: ["queued", "running", "waiting"] } }),
      },
      orderBy: { updatedAt: "desc" },
      select: { id: true, updatedAt: true },
    });
  }

  async cancelQueuedProjectRuns(input: {
    projectId: string;
    errorCode: string;
  }): Promise<number> {
    return this.transaction(async (tx) => {
      await this.lockAdmissionProject(tx, input.projectId);
      await tx.$queryRaw`SELECT "id" FROM "WorkflowRun" WHERE "projectId" = ${input.projectId}::uuid AND "status" = 'queued' ORDER BY "id" FOR UPDATE`;
      const queued = await tx.workflowRun.findMany({
        where: { projectId: input.projectId, status: "queued" },
        select: { id: true, stage: true },
      });
      const cancelled = await tx.workflowRun.updateMany({
        where: { id: { in: queued.map((run) => run.id) }, status: "queued" },
        data: { status: "cancelled", errorCode: input.errorCode },
      });
      for (const run of queued) {
        if (run.stage === "clip_rendering") await cancelRenderGroupsWithinTransaction(tx, run.id, input.errorCode);
        await this.emitFinishedOperations(tx, { workflowRunId: run.id, projectId: input.projectId, stage: run.stage });
      }
      return cancelled.count;
    });
  }

  /** Caller holds epoch, Workspace usage, Project and Ingest locks in that order.
   * A completed Transcript is paid work and stays, unless `discardTranscript`
   * says the audio it came from does not belong to this source. */
  async cancelSourceExecutionsWithinTransaction(tx: TransactionClient, input: { projectId: string; deploymentEpoch: number; errorCode: string; now: Date; discardTranscript?: boolean }): Promise<{ dispatchIds: string[] }> {
    const current = await tx.executionEpoch.findUniqueOrThrow({ where: { id: 1 } });
    if (current.epoch !== input.deploymentEpoch) return { dispatchIds: [] };
    await tx.$queryRaw`SELECT "id" FROM "WorkflowRun" WHERE "projectId" = ${input.projectId}::uuid AND "deploymentEpoch" = ${input.deploymentEpoch}
      AND status IN ('queued', 'running', 'waiting') ORDER BY "id" FOR UPDATE`;
    const runs = await tx.workflowRun.findMany({ where: { projectId: input.projectId, deploymentEpoch: input.deploymentEpoch, status: { in: ["queued", "running", "waiting"] } }, orderBy: { id: "asc" } });
    await tx.$queryRaw`SELECT g."id" FROM "RenderGroup" g JOIN "WorkflowRun" r ON r.id = g."workflowRunId"
      WHERE r."projectId" = ${input.projectId}::uuid AND g."deploymentEpoch" = ${input.deploymentEpoch} AND g.status IN ('queued', 'running') ORDER BY g.id FOR UPDATE OF g`;
    const groups = await tx.renderGroup.findMany({ where: { deploymentEpoch: input.deploymentEpoch, workflowRun: { projectId: input.projectId }, status: { in: ["queued", "running"] } }, orderBy: { id: "asc" } });
    const groupIds = groups.map(group => group.id), runIds = runs.map(run => run.id);
    if (groupIds.length) await tx.$queryRaw`SELECT "groupId", "clipRenderId" FROM "RenderGroupMember" WHERE "groupId" IN (${Prisma.join(groupIds.map(id => Prisma.sql`${id}::uuid`))}) ORDER BY "groupId", "clipRenderId" FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "ClipSelectionWindow" WHERE "projectId" = ${input.projectId}::uuid AND "deploymentEpoch" = ${input.deploymentEpoch}
      AND status IN ('queued', 'running') ORDER BY id FOR UPDATE`;
    const selectionCapacityDispatchIds = await cancelClipSelectionWindowsWithinTransaction(tx, { ...input, cause: runs.find(run => run.stage === "moment_detection")?.id ?? input.projectId });
    await tx.$queryRaw`SELECT a."attemptToken" FROM "ExecutionAttempt" a JOIN "ExecutionDispatch" d ON d.id = a."dispatchId"
      LEFT JOIN "WorkflowRun" r ON d."subjectKind" = 'workflow_run' AND d."subjectId" = r.id::text
      LEFT JOIN "RenderGroup" g ON d."subjectKind" = 'render_group' AND d."subjectId" = g.id::text
      LEFT JOIN "WorkflowRun" parent ON parent.id = g."workflowRunId"
      WHERE a."deploymentEpoch" = ${input.deploymentEpoch} AND (r."projectId" = ${input.projectId}::uuid OR parent."projectId" = ${input.projectId}::uuid)
      AND a.status IN ('admitted', 'running') ORDER BY a."attemptToken" FOR UPDATE OF a`;
    await tx.executionAttempt.updateMany({ where: { deploymentEpoch: input.deploymentEpoch, status: { in: ["admitted", "running"] },
      dispatch: { OR: [{ subjectKind: "workflow_run", subjectId: { in: runIds } }, { subjectKind: "render_group", subjectId: { in: groupIds } }] } },
      data: { status: "failed", revokedAt: input.now, finishedAt: input.now, failureCode: input.errorCode } });
    await tx.workflowRun.updateMany({ where: { id: { in: runIds } }, data: { status: "cancelled", errorCode: input.errorCode, leaseOwner: null, leaseExpiresAt: null,
      heartbeatAt: null, nextAttemptAt: null, nextPollAt: null, waitingSince: null, updatedAt: input.now } });
    await tx.transcript.updateMany({ where: { projectId: input.projectId, ...(input.discardTranscript ? {} : { status: { not: "completed" } }) }, data: { status: "failed", errorCode: input.errorCode,
      providerSubmissionDeadlineAt: null, providerResultDeadlineAt: null } });
    if (groupIds.length) {
      await tx.renderGroupMember.updateMany({ where: { groupId: { in: groupIds }, invalidatedAt: null }, data: { invalidatedAt: input.now } });
      await tx.renderGroupExecution.updateMany({ where: { groupId: { in: groupIds }, finishedAt: null }, data: { finishedAt: input.now, result: "superseded", errorCode: input.errorCode } });
      await tx.renderGroup.updateMany({ where: { id: { in: groupIds } }, data: { status: "superseded", errorCode: input.errorCode, attemptToken: null, attemptProgress: null,
        leaseOwner: null, leaseExpiresAt: null, heartbeatAt: null, nextAttemptAt: null, settledAt: input.now, updatedAt: input.now } });
    }
    // A render that never reached a group, or waits for a drain, has no other owner.
    await failUnfinishedRendersWithinTransaction(tx, { clip: { projectId: input.projectId } }, input.errorCode, input.now);
    // Nor can a spare moment be rendered without the source.
    await tx.spareMoment.deleteMany({ where: { projectId: input.projectId } });
    const capacityDispatchIds: string[] = [...selectionCapacityDispatchIds];
    if (runs.some(run => run.stage === "stt")) {
      const event = runs.find(run => run.stage === "stt")!;
      capacityDispatchIds.push(...(await appendScribeCapacityWakesWithinTransaction(tx, { deploymentEpoch: input.deploymentEpoch, attemptId: event.attemptId ?? event.id })).dispatchIds);
    }
    // Authority is revoked in bulk above. Terminal events and delivery intent
    // are created in bounded pages behind a persisted full-UUID cursor.
    return this.sourceCancellationPage(tx, { projectId: input.projectId, deploymentEpoch: input.deploymentEpoch, errorCode: input.errorCode, cancelledAt: input.now }, capacityDispatchIds);
  }

  private async appendStableExecutionWake(tx: TransactionClient, reference: ExecutionDispatchReference, wakeKind: string, dueAt: Date): Promise<ExecutionDispatchRecord> {
    return appendStableExecutionDispatch(tx, { deploymentEpoch: reference.deploymentEpoch, kind: "operation_driver", subject: reference.subject, generation: reference.generation, wakeKind, inputHash: reference.inputHash, dueAt });
  }

  private async sourceCancellationPage(tx: TransactionClient, input: { projectId: string; deploymentEpoch: number; errorCode: string; cancelledAt: Date }, extraIds: string[] = [],
    after?: { kind: "workflow_run" | "render_group"; id: string }): Promise<{ dispatchIds: string[] }> {
    // Reserve Ingest terminal2 + audio-ready1 + progress1 + notification1.
    const available = 123 - extraIds.length;
    if (available < 2) throw new Error("Source cancellation wake budget exceeded");
    const rows = await tx.$queryRaw<Array<{ kind: "workflow_run" | "render_group"; id: string }>>`SELECT kind, id FROM (
      SELECT 'workflow_run'::text AS kind, r.id FROM "WorkflowRun" r WHERE r."projectId" = ${input.projectId}::uuid
        AND r."deploymentEpoch" = ${input.deploymentEpoch} AND r.status = 'cancelled' AND r."errorCode" = ${input.errorCode}
        AND r."updatedAt" = (${input.cancelledAt}::timestamp)
      UNION ALL SELECT 'render_group'::text AS kind, g.id FROM "RenderGroup" g JOIN "WorkflowRun" r ON r.id = g."workflowRunId"
        WHERE r."projectId" = ${input.projectId}::uuid AND g."deploymentEpoch" = ${input.deploymentEpoch} AND g.status = 'superseded' AND g."errorCode" = ${input.errorCode}
        AND g."updatedAt" = (${input.cancelledAt}::timestamp)
        AND EXISTS (SELECT 1 FROM "ExecutionDispatch" d WHERE d."subjectKind" = 'render_group' AND d."subjectId" = g.id::text AND d."deploymentEpoch" = g."deploymentEpoch" AND d.generation = g.generation)
      ) cancelled WHERE (${after?.kind ?? null}::text IS NULL OR kind > ${after?.kind ?? null} OR (kind = ${after?.kind ?? null} AND id > ${after?.id ?? null}::uuid))
      ORDER BY kind, id LIMIT ${available + 1}`;
    const hasMore = rows.length > available;
    const page: string[] = [];
    for (const row of rows.slice(0, hasMore ? available - 1 : available)) {
      const subject = row.kind === "workflow_run" ? await tx.workflowRun.findUniqueOrThrow({ where: { id: row.id } }) : await tx.renderGroup.findUniqueOrThrow({ where: { id: row.id } });
      if (row.kind === "workflow_run") {
        const run = subject as WorkflowRun;
        await this.appendEvent(tx, { workflowRunId: run.id, projectId: run.projectId, stage: run.stage as WorkflowStage, attemptId: run.attemptId ?? run.id,
          status: "failed", progress: run.progress, errorCode: input.errorCode, transition: "source_cancelled" });
        await this.emitFinishedOperations(tx, { workflowRunId: run.id, projectId: run.projectId, stage: run.stage });
      }
      const registered = await tx.executionDispatch.findFirstOrThrow({ where: { deploymentEpoch: input.deploymentEpoch, subjectKind: row.kind, subjectId: row.id,
        generation: subject.generation, wakeKind: null, deadlineKind: null }, orderBy: { createdAt: "asc" } });
      const registration = (await readExecutionDispatch(tx, registered.id))!;
      page.push((await this.appendStableExecutionWake(tx, registration.reference, "source_cancelled", input.cancelledAt)).reference.dispatchId);
    }
    if (hasMore) {
      const cursor = (await readExecutionDispatch(tx, page.at(-1)!))!;
      const continuation = await this.appendStableExecutionWake(tx, cursor.reference, `cancel_${cursor.reference.dispatchId.replaceAll("-", "")}`, cursor.dueAt);
      page.push(continuation.reference.dispatchId);
    }
    return { dispatchIds: [...extraIds, ...page] };
  }

  async continueSourceCancellation(value: ExecutionDispatchReference): Promise<{ dispatchIds: string[] }> {
    const reference = executionDispatchReferenceSchema.parse(value);
    return this.transaction(async tx => {
      const [epoch] = await tx.$queryRaw<Array<{ epoch: number }>>`SELECT "epoch" FROM "ExecutionEpoch" WHERE "id" = 1 FOR SHARE`;
      const record = await readExecutionDispatch(tx, reference.dispatchId);
      if (epoch?.epoch !== reference.deploymentEpoch || !record || JSON.stringify(record.reference) !== JSON.stringify(reference) || !/^cancel_[a-f0-9]{32}$/.test(record.wakeKind ?? "")) return { dispatchIds: [] };
      const hex = record.wakeKind!.slice(7), cursorId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
      const cursor = await readExecutionDispatch(tx, cursorId);
      if (!cursor || cursor.wakeKind !== "source_cancelled" || cursor.reference.deploymentEpoch !== reference.deploymentEpoch || cursor.reference.subject.kind !== reference.subject.kind || cursor.reference.subject.id !== reference.subject.id ||
        cursor.reference.generation !== reference.generation || cursor.reference.inputHash !== reference.inputHash) return { dispatchIds: [] };
      const run = reference.subject.kind === "workflow_run" ? await tx.workflowRun.findUnique({ where: { id: reference.subject.id }, include: { project: { select: { workspaceId: true } } } }) : null;
      const group = reference.subject.kind === "render_group" ? await tx.renderGroup.findUnique({ where: { id: reference.subject.id }, include: { workflowRun: { include: { project: { select: { workspaceId: true } } } } } }) : null;
      const projectId = run?.projectId ?? group?.workflowRun.projectId, workspaceId = run?.project.workspaceId ?? group?.workflowRun.project.workspaceId;
      const subject = run ?? group;
      if (!projectId || !workspaceId || !subject || !subject.errorCode || subject.updatedAt.getTime() !== cursor.dueAt.getTime() ||
        (run && run.status !== "cancelled") || (group && group.status !== "superseded")) return { dispatchIds: [] };
      await lockWorkspaceUsage(tx, workspaceId);
      await this.lockAdmissionProject(tx, projectId);
      await tx.$queryRaw`SELECT "id" FROM "Project" WHERE "id" = ${projectId}::uuid FOR UPDATE`;
      queueProjectProgressCatchup(tx, projectId);
      return this.sourceCancellationPage(tx, { projectId, deploymentEpoch: reference.deploymentEpoch, errorCode: subject.errorCode, cancelledAt: cursor.dueAt }, [],
        { kind: run ? "workflow_run" : "render_group", id: reference.subject.id });
    });
  }

  /** Cancel the unclaimed part of this exact generation. Shared render runs
   * retain unrelated variants, and a running detection claim keeps authority. */
  async cancelQueuedGenerationOperation(input: { workspaceId: string; projectId: string; workflowRunId: string }): Promise<boolean> {
    return this.transaction(async (tx) => {
      await this.lockAdmissionProject(tx, input.projectId);
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT run."id" FROM "WorkflowRun" AS run
        INNER JOIN "Project" AS project ON project."id" = run."projectId"
        WHERE run."id" = ${input.workflowRunId}::uuid AND run."projectId" = ${input.projectId}::uuid
          AND project."workspaceId" = ${input.workspaceId}::uuid
        FOR UPDATE OF run
      `;
      if (!locked.length) return false;
      const origin = await tx.workflowRun.findFirst({ where: { id: input.workflowRunId, projectId: input.projectId,
        project: { workspaceId: input.workspaceId, ...accessibleProjectWhere() } } });
      if (!origin || origin.stage !== "stt") return false;
      if (origin.status === "queued") {
        await this.lockAdmissionProject(tx, input.projectId);
        return this.cancelQueuedRun(tx, origin);
      }
      if (origin.status !== "completed") return false;
      const child = await tx.workflowRun.findFirst({ where: { projectId: input.projectId, stage: "moment_detection",
        idempotencyKey: `${origin.idempotencyKey}__moment_detection`, contentPackId: origin.contentPackId } });
      if (!child) return false;
      // The Project admission lock precedes both generation row locks.
      await tx.$queryRaw`SELECT "id" FROM "WorkflowRun" WHERE "id" = ${child.id}::uuid FOR UPDATE`;
      const detection = await tx.workflowRun.findUniqueOrThrow({ where: { id: child.id } });
      if (detection.status !== "queued" && detection.status !== "completed") return false;
      await this.lockAdmissionProject(tx, input.projectId);
      if (detection.status === "queued") return this.cancelQueuedRun(tx, detection);
      const history = await tx.workflowEvent.findMany({ where: { projectId: input.projectId,
        OR: [{ workflowRunId: detection.id }, { stage: "clip_rendering" }] }, orderBy: { seq: "desc" }, select: { payload: true } });
      const parsed = history.flatMap((event) => {
        const value = workflowStageUpdatedEventSchema.safeParse(event.payload);
        return value.success && value.data.projectId === input.projectId ? [value.data] : [];
      });
      const handoff = parsed.find((event) => event.workflowRunId === detection.id && event.generationRenders);
      if (!handoff?.generationRenders) return false;
      const settledIds = new Set(parsed.flatMap((event) => (event.generationRenderResults ?? []).map((result) => result.renderId)));
      const outstandingIds = handoff.generationRenders.map((render) => render.renderId).filter((id) => !settledIds.has(id));
      const pending = await tx.clipRender.findMany({ where: { id: { in: outstandingIds }, status: "pending", exportVariantId: null,
        clip: { projectId: input.projectId, workflowRunId: detection.id } }, select: { id: true } });
      const cancelled = await tx.clipRender.updateMany({ where: { id: { in: pending.map((render) => render.id) }, status: "pending", exportVariantId: null,
        clip: { projectId: input.projectId, workflowRunId: detection.id } },
        data: { status: "failed", errorCode: "MCP_CANCELLED", failureDisposition: "permanent", completedAt: new Date() } });
      if (cancelled.count) {
        await this.appendEvent(tx, { projectId: input.projectId, workflowRunId: detection.id,
          attemptId: detection.attemptId ?? detection.id, stage: "moment_detection", status: "completed", progress: 100,
          errorCode: "MCP_CANCELLED", transition: "mcp_render_cancelled",
          generationRenderResults: (await tx.clipRender.findMany({ where: { id: { in: pending.map((render) => render.id) }, errorCode: "MCP_CANCELLED" }, select: { id: true } }))
            .map((render) => ({ renderId: render.id, status: "failed", errorCode: "MCP_CANCELLED" })) });
        await this.emitFinishedOperations(tx, { workflowRunId: detection.id, projectId: input.projectId, stage: "moment_detection" });
      }
      return cancelled.count > 0;
    });
  }

  private async cancelQueuedRun(tx: TransactionClient, run: {
    id: string; projectId: string; stage: string; attemptId: string | null; progress: number;
  }): Promise<boolean> {
      const changed = await tx.workflowRun.updateMany({ where: { id: run.id, status: "queued" },
        data: { status: "failed", errorCode: "MCP_CANCELLED", nextAttemptAt: null, nextPollAt: null } });
      if (!changed.count) return false;
      if (run.stage === "stt") await tx.transcript.updateMany({ where: { projectId: run.projectId, status: "queued" },
        data: { status: "failed", errorCode: "MCP_CANCELLED" } });
      await this.appendEvent(tx, { projectId: run.projectId, workflowRunId: run.id, attemptId: run.attemptId ?? run.id,
        stage: run.stage as WorkflowStage, status: "failed", progress: run.progress, errorCode: "MCP_CANCELLED", transition: "mcp_cancelled" });
      await this.emitFinishedOperations(tx, { workflowRunId: run.id, projectId: run.projectId, stage: run.stage });
      return true;
  }

  private async requireOwnedExportBundle(
    tx: TransactionClient,
    attempt: WorkflowAttemptRef,
    input: { bundleId: string; operationId: string },
  ) {
    await this.fenceChildMutation(tx, attempt, "export_bundle");
    const bundle = await tx.exportBundle.findFirst({
      where: {
        id: input.bundleId,
        operationId: input.operationId,
        workflowRunId: attempt.workflowRunId,
        operation: { projectId: attempt.projectId },
      },
      select: { id: true },
    });
    if (!bundle) throw new WorkflowAttemptLost(attempt);
  }

  async beginExportBundleBuildWithinTransaction(tx: TransactionClient, attempt: WorkflowAttemptRef,
    input: { bundleId: string; operationId: string; attemptStorageKey: string | null }): Promise<void> {
      await this.requireOwnedExportBundle(tx, attempt, input);
      await tx.exportBundle.update({
        where: { id: input.bundleId },
        data: {
          status: "building",
          attemptStorageKey: input.attemptStorageKey,
          errorCode: null,
        },
      });
      await tx.campaignOperationItem.updateMany({
        where: {
          operationId: input.operationId,
          status: "failed",
          errorCode: "export_bundle_build_failed",
        },
        data: { status: "pending", errorCode: null, settledAt: null },
      });
      await tx.campaignOperation.update({
        where: { id: input.operationId },
        data: {
          status: "running",
          succeededCount: 0,
          failedCount: 0,
          completedAt: null,
        },
      });
  }

  async completeExportBundleBuildWithinTransaction(tx: TransactionClient, attempt: WorkflowAttemptRef,
    input: { bundleId: string; operationId: string; storageKey: string; sizeBytes: number; checksumSha256: string; operationStatus: "completed" | "partial"; succeededCount: number }): Promise<void> {
      await this.requireOwnedExportBundle(tx, attempt, input);
      const completedAt = await this.databaseNow(tx);
      await tx.campaignOperationItem.updateMany({
        where: { operationId: input.operationId, status: "pending" },
        data: { status: "succeeded", settledAt: completedAt, errorCode: null },
      });
      const completedBundle = await tx.exportBundle.update({
        where: { id: input.bundleId },
        data: {
          status: "completed",
          attemptStorageKey: null,
          storageKey: input.storageKey,
          sizeBytes: BigInt(input.sizeBytes),
          checksumSha256: input.checksumSha256,
          completedAt,
          errorCode: null,
        },
      });
      await appendExportBundleExpiry(tx, completedBundle);
      await tx.campaignOperation.update({
        where: { id: input.operationId },
        data: {
          status: input.operationStatus,
          succeededCount: input.succeededCount,
          failedCount: 0,
          completedAt,
        },
      });
  }

  private async beginRenderWorkSetWithinTransaction(tx: TransactionClient, attempt: Pick<WorkflowAttemptRef, "workflowRunId" | "projectId">): Promise<RenderWorkSet> {
      const run = await tx.workflowRun.findUniqueOrThrow({
        where: { id: attempt.workflowRunId },
        select: { renderWorkSetFrozenAt: true },
      });

      let frozenAt = run.renderWorkSetFrozenAt;
      if (!frozenAt) {
        const candidates = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT render."id"
          FROM "ClipRender" AS render
          INNER JOIN "Clip" AS clip ON clip."id" = render."clipId"
          WHERE clip."projectId" = ${attempt.projectId}::uuid
            AND render."status" = 'pending'
            AND render."workflowRunId" IS NULL
          ORDER BY render."createdAt", render."id"
          FOR UPDATE OF render
        `;
        const candidateIds = candidates.map((candidate) => candidate.id);
        if (candidateIds.length > 0) {
          await tx.clipRender.updateMany({
            where: {
              id: { in: candidateIds },
              status: "pending",
              workflowRunId: null,
            },
            data: { workflowRunId: attempt.workflowRunId },
          });
        }
        await tx.clipExport.updateMany({ where: { projectId: attempt.projectId, variants: { some: { render: { workflowRunId: attempt.workflowRunId } } } }, data: { workflowRunId: attempt.workflowRunId } });
        frozenAt = await this.databaseNow(tx);
        const assignedCount = await tx.clipRender.count({ where: { workflowRunId: attempt.workflowRunId } });
        await tx.workflowRun.update({
          where: { id: attempt.workflowRunId },
          data: {
            renderWorkSetFrozenAt: frozenAt,
            requestedCount: assignedCount,
          },
        });
      }

      const variants = await tx.clipRender.findMany({
        where: { workflowRunId: attempt.workflowRunId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true },
      });
      return {
        workflowRunId: attempt.workflowRunId,
        frozenAt,
        variantIds: variants.map((variant) => variant.id),
      };
  }

  /**
   * Locks the owning Workflow Run row inside the caller's child-artifact
   * transaction. Reaping and terminal settlement must acquire the same row
   * lock, so ownership cannot change between this check and the child write.
   */
  private async fenceChildMutation(
    tx: TransactionClient,
    attempt: WorkflowAttemptRef,
    expectedStage: WorkflowStage,
  ): Promise<void> {
    if (attempt.stage !== expectedStage) throw new WorkflowAttemptLost(attempt);
    await this.lockAdmissionProject(tx, attempt.projectId);
    const owned = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM "WorkflowRun"
      WHERE "id" = ${attempt.workflowRunId}
        AND "projectId" = ${attempt.projectId}::uuid
        AND "status" = 'running'
        AND "attemptId" = ${attempt.attemptId}::uuid
        AND "stage" = ${expectedStage}
        AND "leaseOwner" = ${this.leaseOwner}
        AND "leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')
      FOR UPDATE
    `;
    if (owned.length === 0) throw new WorkflowAttemptLost(attempt);
    const current = await tx.workflowRun.findFirst({ where: this.ownedAttemptWhere(attempt, await this.databaseNow(tx)), select: { id: true } });
    if (!current) throw new WorkflowAttemptLost(attempt);
  }

  /** Queues the Workspace Events for operations a run's terminal settlement
   * finished; the transaction wrapper writes them last. Call it after follow-up
   * work is admitted: a lineage is only terminal once nothing is left to drain. */
  private async emitFinishedOperations(
    tx: TransactionClient,
    run: { workflowRunId: string; projectId: string; stage: string },
  ) {
    if (run.stage === "clip_rendering") await queueExportsFinishedByRun(tx, run.workflowRunId);
    if (run.stage === "stt" || run.stage === "moment_detection" || run.stage === "clip_rendering") {
      await queueFinishedGenerations(tx, { id: run.workflowRunId, projectId: run.projectId });
    }
  }

  /** The library scope of the Workspace a clip-selection run belongs to: a plain read, no lock. */
  private async libraryScopeOfRun(tx: TransactionClient, reference: ExecutionDispatchReference): Promise<LibraryWriteScope | null> {
    if (reference.subject.kind !== "workflow_run") return null;
    const run = await tx.workflowRun.findUnique({ where: { id: reference.subject.id }, select: { project: { select: { workspaceId: true, workspace: { select: { personalOwnerUserId: true } } } } } });
    if (!run) return null;
    return { workspaceId: run.project.workspaceId, owner: brandOwnerForWorkspace({ id: run.project.workspaceId, personalOwnerUserId: run.project.workspace.personalOwnerUserId }) };
  }

  /**
   * The library lock is already held (`finalizeClipSelection` takes it before any Project or run lock) when
   * `library` is set. The prepared rows then drop the layers whose file is not live (kit music, frozen intro and
   * outro scenes), before any clip is deleted or written. Application, not selection: no entitlement is checked.
   * The spare moments belong to the same installed result, so they are replaced here too; their library files are
   * checked when one is added.
   */
  private async replaceDetectedClipsWithinTransaction(tx: TransactionClient, origin: { projectId: string; workflowRunId: string }, preparedClips: DetectedClipArtifactInput[], spares: DetectedClipArtifactInput[],
    library: { scope: LibraryWriteScope; plan: NonNullable<ReturnType<typeof detectedClipLibraryPlan>> } | null = null): Promise<number> {
      let clips = preparedClips;
      let dropped = 0;
      if (library) {
        const stripped = await stripDetectedClipRows(tx, library.scope, preparedClips, library.plan, { lockHeld: true });
        clips = stripped.rows;
        dropped = stripped.dropped;
      }
      if (await tx.clipExport.findFirst({ where: { projectId: origin.projectId, ...exportWithHistoryWhere }, select: { id: true } })) throw new Error("detected_clip_replacement_history_conflict");
      await admitRetiredClipMediaCleanup(
        tx,
        "detected_clip_replacement",
        origin.projectId,
      );
      await tx.clip.deleteMany({ where: { projectId: origin.projectId } });
      if (clips.length > 0) {
        await tx.clip.createMany({
          data: clips.map((clip) => ({
            ...clip,
            projectId: origin.projectId,
            workflowRunId: origin.workflowRunId,
            brollCues:
              clip.brollCues === null || clip.brollCues === undefined
                ? Prisma.JsonNull
                : (clip.brollCues as Prisma.InputJsonValue),
          })),
        });
      }
      await tx.spareMoment.deleteMany({ where: { projectId: origin.projectId } });
      if (spares.length > 0) await tx.spareMoment.createMany({ data: spares.map((spare, rank) => ({ projectId: origin.projectId, workflowRunId: origin.workflowRunId, rank, clip: encodeSpareMoment(spare) })) });
      return dropped;
  }

  private async admitAutoRenderWorkWithinTransaction(tx: TransactionClient, origin: { projectId: string; workflowRunId: string; eventId: string }, input: { idempotencyKey: string; renders: RenderArtifactInput[] }) {
      if (input.renders.length > 0) {
        const projectClipCount = await tx.clip.count({
          where: {
            projectId: origin.projectId,
            id: { in: input.renders.map((render) => render.clipId) },
          },
        });
        if (
          projectClipCount !==
          new Set(input.renders.map((render) => render.clipId)).size
        ) {
          throw new WorkflowFailure("selection_render_membership_invalid", "permanent", "A selection render belongs to a different Project");
        }
        await tx.clipRender.createMany({
          data: input.renders.map((render) => ({
            ...render,
            aspectRatio: render.aspectRatio as Prisma.ClipRenderCreateManyInput["aspectRatio"],
          })),
          skipDuplicates: true,
        });
      }

      // The variants and their queued render run commit together. They are
      // deliberately not assigned to the detection attempt: beginRenderWorkSet
      // binds them to the render run, and the Render Group lifecycle binds
      // each child to the render attempt that actually owns its mutation.
      await this.lockAdmissionProject(tx, origin.projectId);
      const existing = await tx.workflowRun.findUnique({
        where: {
          projectId_idempotencyKey: {
            projectId: origin.projectId,
            idempotencyKey: input.idempotencyKey,
          },
        },
        select: { id: true },
      });
      const active = await tx.workflowRun.findFirst({
        where: {
          projectId: origin.projectId,
          stage: "clip_rendering",
          status: { in: ["queued", "running", "waiting"] },
        },
        // `queued` sorts first: the run that has not frozen is the one that adopts these renders.
        orderBy: { status: "asc" },
        select: { id: true },
      });
      const admitted = existing ? { id: existing.id, created: false } : active ? { id: active.id, created: false } : await this.admitWithinTransaction(tx, {
        projectId: origin.projectId,
        idempotencyKey: input.idempotencyKey,
        stage: "clip_rendering",
        contentPackId: null,
      });
      const detection = await tx.workflowRun.findUniqueOrThrow({ where: { id: origin.workflowRunId }, select: { progress: true } });
      const generationRenders = await tx.clipRender.findMany({ where: { exportVariantId: null,
        clip: { projectId: origin.projectId, workflowRunId: origin.workflowRunId },
        OR: input.renders.map((render) => ({ clipId: render.clipId, aspectRatio: render.aspectRatio as Prisma.ClipRenderWhereInput["aspectRatio"] })) },
        orderBy: { id: "asc" }, select: { id: true, clipId: true } });
      await this.appendEvent(tx, { projectId: origin.projectId, workflowRunId: origin.workflowRunId,
        attemptId: origin.eventId, stage: "moment_detection", status: "running", progress: detection.progress,
        errorCode: null, transition: `render_handoff:${admitted.id}`, followUpWorkflowRunId: admitted.id,
        generationRenders: generationRenders.map((render) => ({ renderId: render.id, clipId: render.clipId })) });
      await this.dispatchRunWithinTransaction(tx, admitted.id);
      return admitted;
  }

  async markDubProcessingWithinTransaction(tx: TransactionClient, attempt: WorkflowAttemptRef, dubId: string) {
      await this.fenceChildMutation(tx, attempt, "dubbing");
      // No provider call starts without the dub's own live count.
      const usage = await tx.generatedMediaUsageReservation.findUnique({
        where: { jobId: dubId },
        select: { kind: true, status: true },
      });
      if (usage?.kind !== "dub" || usage.status !== "reserved") {
        await tx.clipDub.updateMany({
          where: { id: dubId, projectId: attempt.projectId, workflowRunId: attempt.workflowRunId, status: "queued" },
          data: {
            status: "failed",
            workflowAttemptId: attempt.attemptId,
            errorCode: "dub_usage_not_reserved",
            completedAt: new Date(),
          },
        });
        return { count: 0 };
      }
      return tx.clipDub.updateMany({
        where: { id: dubId, projectId: attempt.projectId, workflowRunId: attempt.workflowRunId, status: "queued" },
        data: {
          status: "processing",
          workflowAttemptId: attempt.attemptId,
          startedAt: new Date(),
          errorCode: null,
        },
      });
  }

  async completeDubWithinTransaction(tx: TransactionClient, attempt: WorkflowAttemptRef, dubId: string, data: CompletedDubArtifactInput) {
      await this.fenceChildMutation(tx, attempt, "dubbing");
      const completed = await tx.clipDub.updateMany({
        where: {
          id: dubId,
          projectId: attempt.projectId,
          workflowRunId: attempt.workflowRunId,
          status: "processing",
          workflowAttemptId: attempt.attemptId,
        },
        data,
      });
      // Usable output and its count commit together.
      if (completed.count === 1) {
        await finalizeGenerationUsage(tx, { kind: "dub", jobId: dubId, units: 1 });
      }
      return completed;
  }

  async releaseAttemptWithinTransaction(tx: TransactionClient, attempt: WorkflowAttemptRef, options: { refundAttempt?: boolean; reason?: string } = {}): Promise<boolean> {
      if (attempt.stage === "clip_rendering") await this.lockAdmissionProject(tx, attempt.projectId);
      const now = await this.databaseNow(tx);
      const changed = await tx.workflowRun.updateMany({
        where: {
          id: attempt.workflowRunId, projectId: attempt.projectId, stage: attempt.stage,
          attemptId: attempt.attemptId, status: "running", leaseOwner: this.leaseOwner,
          leaseExpiresAt: { gt: now },
        },
        data: {
          status: "queued", progress: 0, ...(options.refundAttempt !== false ? { attemptCount: { decrement: 1 } } : {}), attemptId: null,
          leaseOwner: null, leaseExpiresAt: null, heartbeatAt: null,
          nextAttemptAt: new Date(now.getTime() + WORKFLOW_RELEASE_GRACE_MS),
          nextPollAt: null, waitingSince: null, errorCode: null,
        },
      });
      if (changed.count === 0) return false;
      await this.settleAttemptChildren(tx, attempt, { requeue: true, errorCode: options.reason ?? "worker_shutdown" });
      if (attempt.stage === "dubbing") {
        const aggregate = await this.dubbingAggregate(tx, attempt);
        await tx.workflowRun.update({ where: { id: attempt.workflowRunId }, data: { succeededCount: aggregate.succeededCount } });
      }
      await this.appendEvent(tx, {
        ...attempt, status: "queued", progress: 0, errorCode: null, transition: "released",
      });
      return true;
  }

  async reportProgressWithinTransaction(tx: TransactionClient, attempt: WorkflowAttemptRef, progress: number): Promise<void> {
    const normalizedProgress = Math.max(0, Math.min(99, Math.round(progress)));
      const databaseNow = await this.databaseNow(tx);
      const run = await tx.workflowRun.findFirst({
        where: {
          ...this.ownedAttemptWhere(attempt, databaseNow),
        },
        select: { status: true },
      });
      if (!run) throw new WorkflowAttemptLost(attempt);
      const won = await tx.workflowRun.updateMany({
        where: {
          ...this.ownedAttemptWhere(attempt, databaseNow),
          status: run.status,
        },
        data: { progress: normalizedProgress },
      });
      if (won.count === 0) throw new WorkflowAttemptLost(attempt);

      await this.appendEvent(tx, {
        projectId: attempt.projectId,
        workflowRunId: attempt.workflowRunId,
        attemptId: attempt.attemptId,
        stage: attempt.stage,
        status: run.status as "running" | "waiting",
        progress: normalizedProgress,
        errorCode: null,
        transition: `progress:${normalizedProgress}`,
      });
  }

  async beginProviderSubmissionWithinTransaction(tx: TransactionClient, attempt: WorkflowAttemptRef, input: { deadline: Date }): Promise<void> {
      const databaseNow = await this.databaseNow(tx);
      const won = await tx.workflowRun.updateMany({
        where: {
          ...this.ownedAttemptWhere(attempt, databaseNow),
          status: "running",
        },
        data: {
          status: "waiting",
          progress: 40,
          leaseOwner: null,
          leaseExpiresAt: null,
          heartbeatAt: null,
          waitingSince: databaseNow,
          nextPollAt: input.deadline,
        },
      });
      if (won.count === 0) throw new WorkflowAttemptLost(attempt);
      await tx.transcript.updateMany({
        where: { projectId: attempt.projectId },
        data: {
          providerJobId: null,
          providerRequestId: null,
          providerSubmissionDeadlineAt: input.deadline,
          providerSubmittedAt: databaseNow,
          providerResultDeadlineAt: null,
          workflowAttemptId: attempt.attemptId,
          status: "processing",
        },
      });
      await this.appendEvent(tx, {
        projectId: attempt.projectId,
        workflowRunId: attempt.workflowRunId,
        attemptId: attempt.attemptId,
        stage: attempt.stage,
        status: "waiting",
        progress: 40,
        errorCode: null,
        transition: "provider-submission-begun",
      });
  }

  /** Compound STT control is never externally visible with a live generic owner. */
  async beginProviderControlWithinTransaction(tx: TransactionClient, ref: WorkflowExecutionReference, context: ExecutorMutationContext): Promise<ProviderSubmissionIntent> {
    if (ref.stage !== "stt") throw new Error("provider_control_stage_invalid");
    const generic = await tx.executionAttempt.findUniqueOrThrow({ where: { attemptToken: ref.attemptToken }, include: { dispatch: true } });
    if (generic.status !== "admitted" || generic.owner || generic.processStartedAt || generic.revokedAt || generic.functionName !== "stt" ||
      generic.dispatchId !== context.reference.dispatchId || generic.deploymentEpoch !== ref.deploymentEpoch || generic.generation !== ref.generation ||
      generic.inputHash !== context.reference.inputHash || generic.dispatch.subjectKind !== "workflow_run" || generic.dispatch.subjectId !== ref.id) throw new Error("provider_control_reference_lost");
    await this.bindExecutionWithinTransaction(tx, ref, context);
    await tx.executionAttempt.update({ where: { attemptToken: ref.attemptToken }, data: { owner: context.owner, leaseExpiresAt: context.leaseExpiresAt } });
    await this.startExecution(tx, ref, context);
    await tx.executionAttempt.update({ where: { attemptToken: ref.attemptToken }, data: { status: "running", processStartedAt: await this.databaseNow(tx) } });
    return this.beginProviderSubmissionExecution(tx, ref, context);
  }

  /** Resolves the frozen plan under the same domain locks as actual admission. */
  async completeTranscriptionPlanWithinTransaction(tx: TransactionClient, ref: WorkflowExecutionReference): Promise<
    { kind: "speech_to_text"; languageCode: string | null } | { kind: "completed"; dispatchIds: string[] }
  > {
    const run = await tx.workflowRun.findUniqueOrThrow({ where: { id: ref.id } });
    if (run.stage !== "stt" || run.status !== "queued" || run.attemptId || run.leaseOwner || run.generation !== ref.generation || run.deploymentEpoch !== ref.deploymentEpoch) throw new Error("transcript_plan_reference_lost");
    const project = await tx.project.findUniqueOrThrow({ where: { id: run.projectId }, select: { sourceProbe: true, languageCode: true } });
    const pack = run.contentPackId ? await tx.contentPack.findFirst({ where: { id: run.contentPackId, projectId: run.projectId, draft: false } }) : null;
    if (run.contentPackId && !pack) throw new Error("workflow_configuration_missing");
    const probe = sourceProbeSchema.safeParse(project.sourceProbe);
    const plan = planTranscript({ captionedVideo: pack ? parseStoredContentPack(pack).captionedVideo : undefined, sourceProbe: probe.success ? probe.data : null });
    const languageCode = toProviderLanguageCode(project.languageCode);
    if (plan.kind === "speech_to_text") return { kind: "speech_to_text", languageCode };
    const durationSeconds = probe.success ? probe.data.durationSec : null;
    const utterances = plan.kind === "supplied" ? fitSuppliedUtterances(plan.utterances, durationSeconds ?? Infinity) : [];
    await tx.workflowRun.update({ where: { id: run.id }, data: { status: "waiting", attemptId: ref.attemptToken, leaseOwner: null, leaseExpiresAt: null } });
    await tx.transcript.upsert({ where: { projectId: run.projectId }, create: { projectId: run.projectId, workflowAttemptId: ref.attemptToken },
      update: { workflowAttemptId: ref.attemptToken } });
    const childDispatchId = await this.completeTranscriptWithin(tx, { workflowRunId: run.id, projectId: run.projectId, stage: "stt", attemptId: ref.attemptToken, attemptCount: run.attemptCount },
      { provider: plan.kind === "supplied" ? "supplied_captions" : "none", providerModel: null, providerJobId: null, languageCode,
        languageConfidence: null, text: utterances.map(utterance => utterance.text).join(" "), utterances, speakerCount: utterances.length ? 1 : 0, durationSeconds, rawStorageKey: null },
      { id: run.id, status: "waiting", attemptId: ref.attemptToken });
    const reference = (await appendWorkflowRunDispatch(tx, run.id)).reference;
    const wake = await this.appendStableExecutionWake(tx, reference, "execution_finished", await this.databaseNow(tx));
    return { kind: "completed", dispatchIds: [childDispatchId, wake.reference.dispatchId] };
  }

  /** Records intent and closes active TS ownership before the single provider POST. */
  async beginProviderSubmissionExecution(tx: TransactionClient, ref: WorkflowExecutionReference, context: ExecutorMutationContext): Promise<ProviderSubmissionIntent> {
    const identity = this.executionAttempt(ref, context);
    const state = await this.executionState(tx, context.reference, ref.attemptToken);
    if (state.kind === "terminal") throw new WorkflowAttemptLost(identity);
    const history = await tx.executionAttempt.findUniqueOrThrow({ where: { attemptToken: ref.attemptToken }, include: { dispatch: true } });
    if (history.dispatchId !== context.reference.dispatchId || history.deploymentEpoch !== ref.deploymentEpoch || history.generation !== ref.generation ||
      history.inputHash !== context.reference.inputHash || history.dispatch.subjectKind !== "workflow_run" || history.dispatch.subjectId !== ref.id || history.functionName !== "stt") throw new WorkflowAttemptLost(identity);
    if (state.run.status === "waiting") {
      if (history.status !== "completed" || !history.revokedAt) throw new Error("provider_wait_execution_not_closed");
      const prior = await tx.transcript.findUniqueOrThrow({ where: { projectId: ref.projectId } });
      if (!prior.providerSubmittedAt || !prior.sourceAudioId) throw new Error("provider_intent_missing");
      const obligations = await tx.executionDispatch.findMany({ where: { subjectKind: "workflow_run", subjectId: ref.id, deploymentEpoch: ref.deploymentEpoch,
        generation: ref.generation, OR: [{ deadlineKind: "provider_submission" }, { wakeKind: "provider_wait" }] }, select: { id: true, deadlineKind: true }, take: 3 });
      if (obligations.length !== 2) throw new Error("provider_intent_obligations_missing");
      obligations.sort((left, right) => Number(left.deadlineKind === null) - Number(right.deadlineKind === null));
      return { kind: "already_waiting", reference: { workflowRunId: ref.id, attemptId: ref.attemptToken, deploymentEpoch: ref.deploymentEpoch,
        sourceRevision: prior.sourceRevision, sourceAudioId: prior.sourceAudioId }, serverTime: prior.providerSubmittedAt,
        submissionDeadlineAt: prior.providerSubmissionDeadlineAt, providerAudioGrantExpiresAt: new Date(prior.providerSubmittedAt.getTime() + 4 * 60 * 60_000),
        dispatchIds: obligations.map(obligation => obligation.id) };
    }
    const { run, attempt, now } = await this.ownedExecution(tx, ref, context);
    if (ref.stage !== "stt") throw new WorkflowAttemptLost(attempt);
    const active = await tx.executionAttempt.findUniqueOrThrow({ where: { attemptToken: ref.attemptToken }, include: { dispatch: true } });
    if (active.dispatchId !== context.reference.dispatchId || active.deploymentEpoch !== ref.deploymentEpoch || active.generation !== ref.generation ||
      active.inputHash !== context.reference.inputHash || active.owner !== context.owner || active.status !== "running" || active.revokedAt || !active.processStartedAt ||
      !active.leaseExpiresAt || active.leaseExpiresAt <= now || active.operationDeadlineAt <= now ||
      active.dispatch.subjectKind !== "workflow_run" || active.dispatch.subjectId !== ref.id) throw new WorkflowAttemptLost(attempt);
    const transcript = await tx.transcript.findUniqueOrThrow({ where: { projectId: run.projectId }, select: { sourceAudioId: true, sourceRevision: true } });
    const project = await tx.project.findUniqueOrThrow({ where: { id: run.projectId }, select: { sourceRevision: true } });
    if (!transcript.sourceAudioId || transcript.sourceRevision !== project.sourceRevision) throw new Error("source_audio_pending");
    const sourceAudio = await tx.sourceAudio.findFirst({ where: { id: transcript.sourceAudioId, projectId: run.projectId, sourceRevision: transcript.sourceRevision } });
    if (!sourceAudio) throw new Error("source_audio_pending");
    const sourceArtifact = await tx.executionArtifact.findUnique({ where: { storageKey: sourceAudio.storageKey } });
    if (!sourceArtifact || sourceArtifact.role !== "source_audio" || !sourceArtifact.committedAt || sourceArtifact.etag !== sourceAudio.etag ||
      sourceArtifact.byteLength !== sourceAudio.byteLength || sourceArtifact.checksumSha256 !== sourceAudio.checksumSha256) throw new Error("source_audio_unverified");
    const reference: ProviderAttemptReference = { workflowRunId: run.id, attemptId: ref.attemptToken, deploymentEpoch: ref.deploymentEpoch,
      sourceRevision: transcript.sourceRevision, sourceAudioId: transcript.sourceAudioId };
    const submissionDeadlineAt = new Date(now.getTime() + 10 * 60_000);
    await this.executionOwner(context.owner).beginProviderSubmissionWithinTransaction(tx, attempt, { deadline: submissionDeadlineAt });
    await tx.executionAttempt.update({ where: { attemptToken: ref.attemptToken }, data: { status: "completed", revokedAt: now, finishedAt: now } });
    const deadline = await appendExecutionDispatch(tx, { deploymentEpoch: ref.deploymentEpoch, kind: "operation_driver", subject: { kind: "workflow_run", id: ref.id },
      generation: ref.generation, inputHash: context.reference.inputHash, dueAt: submissionDeadlineAt, deadlineKind: "provider_submission", observedDeadlineAt: submissionDeadlineAt });
    const wake = await appendExecutionDispatch(tx, { deploymentEpoch: ref.deploymentEpoch, kind: "operation_driver", subject: { kind: "workflow_run", id: ref.id },
      generation: ref.generation, inputHash: context.reference.inputHash, dueAt: now, wakeKind: "provider_wait" });
    const persisted = await tx.transcript.findUniqueOrThrow({ where: { projectId: ref.projectId }, select: { providerSubmittedAt: true } });
    if (!persisted.providerSubmittedAt) throw new Error("provider_intent_missing");
    const providerAudioGrantExpiresAt = new Date(persisted.providerSubmittedAt.getTime() + 4 * 60 * 60_000);
    await tx.executionArtifact.updateMany({ where: { id: sourceArtifact.id, grantExpiresAt: { lt: providerAudioGrantExpiresAt } }, data: { grantExpiresAt: providerAudioGrantExpiresAt } });
    return { kind: "begun", reference, serverTime: persisted.providerSubmittedAt, submissionDeadlineAt, providerAudioGrantExpiresAt,
      dispatchIds: [deadline.reference.dispatchId, wake.reference.dispatchId] };
  }

  /**
   * Records the provider's 202 (`providerJobId` = transcription id, never the
   * request id) and moves the poll to `nextPollAt`. Idempotent, and a no-op for
   * an attempt that is already terminal, superseded, or completed by a
   * callback that beat this write: it never resurrects a run.
   */
  async recordProviderAcceptance(
    key: ProviderAttemptReference,
    input: { requestId: string; transcriptionId: string; model: string; nextPollAt: Date },
  ): Promise<ProviderSettlementResult> {
    return this.transaction(async (tx) => {
      const lookup = await this.lockProviderAttempt(tx, key, "accept", {
        requestId: input.requestId,
        transcriptionId: input.transcriptionId,
      });
      if (lookup.kind !== "waiting") return { ...lookup, dispatchIds: await this.providerRecordedWakes(tx, key, "accept") };
      const { attempt } = lookup;
      if (!lookup.submittedAt) throw new Error("provider_intent_missing");
      const resultDeadlineAt = new Date(lookup.submittedAt.getTime() + 2 * 60 * 60_000);
      if (!Number.isFinite(input.nextPollAt.getTime())) throw new Error("provider_check_invalid");
      await tx.transcript.updateMany({
        where: { projectId: attempt.projectId, workflowAttemptId: attempt.attemptId },
        data: {
          providerJobId: input.transcriptionId,
          providerRequestId: input.requestId,
          // The model the submission actually used (Urdu stays on Scribe v2).
          providerModel: input.model,
          providerSubmissionDeadlineAt: null,
          providerResultDeadlineAt: resultDeadlineAt,
          status: "processing",
        },
      });
      await tx.workflowRun.updateMany({
        where: { id: attempt.workflowRunId, attemptId: attempt.attemptId, status: "waiting" },
        data: { nextPollAt: new Date(Math.min(input.nextPollAt.getTime(), resultDeadlineAt.getTime())) },
      });
      await this.appendEvent(tx, {
        projectId: attempt.projectId,
        workflowRunId: attempt.workflowRunId,
        attemptId: attempt.attemptId,
        stage: attempt.stage,
        status: "waiting",
        progress: 40,
        errorCode: null,
        transition: "provider-waiting",
      });
      const run = await tx.workflowRun.findUniqueOrThrow({ where: { id: key.workflowRunId } });
      const reference = (await appendWorkflowRunDispatch(tx, run.id)).reference;
      const deadline = await appendExecutionDispatch(tx, { deploymentEpoch: run.deploymentEpoch, kind: "operation_driver", subject: reference.subject,
        generation: run.generation, inputHash: reference.inputHash, dueAt: resultDeadlineAt, deadlineKind: "provider_result", observedDeadlineAt: resultDeadlineAt });
      const wake = await this.appendStableExecutionWake(tx, reference, "provider_accepted", await this.databaseNow(tx));
      return { kind: "applied", dispatchIds: [deadline.reference.dispatchId, wake.reference.dispatchId] } as const;
    });
  }

  /** Reads where a provider callback stands, without writing. The finalizer
   * uses it to learn the project before it stores anything. */
  async lookupProviderAttempt(
    key: ProviderAttemptReference,
    ids: ProviderIds = {},
  ): Promise<ProviderAttemptLookup> {
    return this.transaction(async tx => {
      const lookup = await this.classifyProviderAttempt(tx, key, "complete", ids);
      if (lookup.kind === "waiting") return lookup;
      const dispatchIds = await this.providerRecordedWakes(tx, key, "complete");
      return dispatchIds.length ? { ...lookup, dispatchIds } : lookup;
    });
  }

  /** Recovers a completed supplied/empty plan or provider receipt, without new work. */
  async readCompletedTranscriptionWakesWithinTransaction(tx: TransactionClient, reference: ExecutionDispatchReference): Promise<string[]> {
    const ledger = await readExecutionDispatch(tx, reference.dispatchId);
    if (!ledger || ledger.reference.deploymentEpoch !== reference.deploymentEpoch || ledger.reference.generation !== reference.generation ||
      ledger.reference.inputHash !== reference.inputHash || ledger.reference.kind !== reference.kind || reference.kind !== "operation_driver" ||
      ledger.reference.subject.kind !== reference.subject.kind || reference.subject.kind !== "workflow_run" || ledger.reference.subject.id !== reference.subject.id) return [];
    const run = await tx.workflowRun.findUnique({ where: { id: reference.subject.id } });
    if (!run || run.stage !== "stt" || run.status !== "completed" || run.generation !== reference.generation || run.deploymentEpoch !== reference.deploymentEpoch) return [];
    queueProjectProgressCatchup(tx, run.projectId);
    const history = run.attemptId ? await tx.executionAttempt.findUnique({ where: { attemptToken: run.attemptId } }) : null;
    const transcript = await tx.transcript.findUnique({ where: { projectId: run.projectId }, select: { id: true, workflowAttemptId: true, sourceAudioId: true, sourceRevision: true } });
    if (history && run.attemptId && transcript) return this.providerRecordedWakes(tx, { workflowRunId: run.id, attemptId: run.attemptId,
      deploymentEpoch: run.deploymentEpoch, sourceAudioId: transcript.sourceAudioId, sourceRevision: transcript.sourceRevision }, "complete");
    const child = await tx.workflowRun.findUnique({ where: { projectId_idempotencyKey: { projectId: run.projectId, idempotencyKey: `${run.idempotencyKey}__moment_detection` } }, select: { id: true } });
    const records = await tx.executionDispatch.findMany({ where: { deploymentEpoch: reference.deploymentEpoch, OR: [
      { subjectKind: "workflow_run", subjectId: run.id, generation: run.generation, kind: "operation_driver", wakeKind: "execution_finished", inputHash: reference.inputHash },
      ...(child ? [{ subjectKind: "workflow_run", subjectId: child.id, generation: 1, kind: "operation_driver", wakeKind: null, deadlineKind: null }] : []),
    ] }, orderBy: { id: "asc" }, take: 3, select: { id: true } });
    const library = transcript?.workflowAttemptId === run.attemptId ? await recoverLibraryIndex(tx,transcript.id) : null;
    return [...records.map(row => row.id), ...(library ? [library.dispatchId] : [])];
  }

  /** Fresh lease-free provider state for one exact Workflow command. */
  async readProviderControl(key: ProviderAttemptReference): Promise<ProviderControlState> {
    return this.transaction(async tx => {
      const lookup = await this.lockProviderAttempt(tx, key, "fail", {});
      if (lookup.kind !== "waiting") {
        const dispatchIds = await this.providerRecordedWakes(tx, key, "complete");
        return dispatchIds.length ? { ...lookup, dispatchIds } : lookup;
      }
      const run = await tx.workflowRun.findUniqueOrThrow({ where: { id: key.workflowRunId }, select: { nextPollAt: true } });
      return { ...lookup, serverTime: await this.databaseNow(tx), nextCheckAt: run.nextPollAt };
    });
  }

  /** A provider GET observation schedules the next bounded recovery read. */
  async observeProviderPending(key: ProviderAttemptReference, input: { observedCheckAt: Date; intervalMs: number }): Promise<ProviderDeadlineResult> {
    if (!Number.isSafeInteger(input.intervalMs) || input.intervalMs < 1_000 || input.intervalMs > 5 * 60_000 || !Number.isFinite(input.observedCheckAt.getTime())) throw new Error("provider_check_invalid");
    return this.transaction(async tx => {
      const lookup = await this.lockProviderAttempt(tx, key, "fail", {});
      if (lookup.kind !== "waiting") return { ...lookup, dispatchIds: await this.providerRecordedWakes(tx, key, "complete") };
      const run = await tx.workflowRun.findUniqueOrThrow({ where: { id: key.workflowRunId } }), now = await this.databaseNow(tx);
      if (!lookup.providerJobId || !lookup.resultDeadlineAt || !run.nextPollAt) return { kind: "stale", reason: "submission_pending" };
      if (lookup.resultDeadlineAt <= now) {
        await this.failAttemptWithinTransaction(tx, lookup.attempt, new WorkflowFailure("elevenlabs_result_timeout", "retryable", "Transcription provider deadline expired"), {});
        return { kind: "applied", ...await this.providerTransitionWakes(tx, key) };
      }
      const dueAt = run.nextPollAt.getTime() !== input.observedCheckAt.getTime() || run.nextPollAt > now ? run.nextPollAt : new Date(Math.min(now.getTime() + input.intervalMs, lookup.resultDeadlineAt.getTime()));
      if (dueAt.getTime() !== run.nextPollAt.getTime()) await tx.workflowRun.update({ where: { id: run.id }, data: { nextPollAt: dueAt } });
      const reference = (await appendWorkflowRunDispatch(tx, run.id)).reference;
      const wake = await appendExecutionDispatch(tx, { deploymentEpoch: run.deploymentEpoch, kind: "operation_driver", subject: reference.subject,
        generation: run.generation, inputHash: reference.inputHash, dueAt, wakeKind: "provider_check", deadlineKind: "retry", observedDeadlineAt: dueAt });
      return { kind: "sleep", dueAt, dispatchIds: [wake.reference.dispatchId] };
    });
  }

  /**
   * Completes a waiting transcript by `(workflowRunId, attemptId)` from a
   * process that holds no lease (the webhook, or the worker's GET recovery).
   * Fenced by the run, the attempt, and the provider ids in `input`; an id the
   * delivery omits keeps its recorded value.
   */
  async completeProviderTranscript(
    key: ProviderAttemptReference,
    input: CompleteTranscriptInput,
  ): Promise<ProviderSettlementResult> {
    return this.transaction(async (tx) => {
      const lookup = await this.lockProviderAttempt(tx, key, "complete", {
        requestId: input.providerRequestId,
        transcriptionId: input.providerJobId,
      });
      if (lookup.kind !== "waiting") return { ...lookup, dispatchIds: await this.providerRecordedWakes(tx, key, "complete") };
      // The row is locked: ids recorded by an acceptance that raced this
      // completion survive a delivery that does not carry them.
      const childDispatchId = await this.completeTranscriptWithin(
        tx,
        lookup.attempt,
        {
          ...input,
          providerJobId: input.providerJobId ?? lookup.providerJobId,
          providerRequestId: input.providerRequestId ?? lookup.providerRequestId,
        },
        this.waitingAttemptWhere(lookup.attempt),
      );
      const wakes = await this.providerTransitionWakes(tx, key);
      return { kind: "applied", dispatchIds: [childDispatchId, ...wakes.dispatchIds] } as const;
    });
  }

  /** Fails a waiting provider attempt (a `webhook_error`, a permanent provider
   * result) with the normal retry policy: retryable failures requeue. */
  async failProviderAttempt(
    key: ProviderAttemptReference,
    failure: WorkflowFailure,
    ids: ProviderIds = {},
  ): Promise<ProviderSettlementResult> {
    return this.transaction(async (tx) => {
      const lookup = await this.lockProviderAttempt(tx, key, "fail", ids);
      if (lookup.kind !== "waiting") return { ...lookup, dispatchIds: await this.providerRecordedWakes(tx, key, "fail") };
      await this.failAttemptWithinTransaction(tx, lookup.attempt, failure, {});
      return { kind: "applied", ...await this.providerTransitionWakes(tx, key) } as const;
    });
  }

  private async providerTransitionWakes(tx: TransactionClient, key: ProviderAttemptReference): Promise<{ dispatchIds: string[] }> {
    const history = await tx.executionAttempt.findUniqueOrThrow({ where: { attemptToken: key.attemptId }, include: { dispatch: true } });
    const run = await tx.workflowRun.findUniqueOrThrow({ where: { id: key.workflowRunId } });
    if (history.dispatch.subjectKind !== "workflow_run" || history.dispatch.subjectId !== run.id || history.deploymentEpoch !== key.deploymentEpoch ||
      run.deploymentEpoch !== key.deploymentEpoch || run.generation !== history.generation) throw new Error("provider_execution_lineage_lost");
    const own = await this.executionWakes(tx, { id: run.id, projectId: run.projectId, stage: "stt", deploymentEpoch: run.deploymentEpoch,
      generation: history.generation, attemptToken: key.attemptId }, history.inputHash, run.status === "queued");
    const capacity = await appendScribeCapacityWakesWithinTransaction(tx, { deploymentEpoch: key.deploymentEpoch, attemptId: key.attemptId });
    return { dispatchIds: [...own.dispatchIds, ...capacity.dispatchIds] };
  }

  /** Replays only immutable wake obligations; it grants no provider permission. */
  private async providerRecordedWakes(tx: TransactionClient, key: ProviderAttemptReference, intent: ProviderSettlementIntent): Promise<string[]> {
    if (!validProviderReference(key)) return [];
    const history = await tx.executionAttempt.findUnique({ where: { attemptToken: key.attemptId }, include: { dispatch: true } });
    const run = await tx.workflowRun.findUnique({ where: { id: key.workflowRunId } });
    const epoch = await tx.executionEpoch.findUnique({ where: { id: 1 } });
    if (!history || !run || epoch?.epoch !== key.deploymentEpoch || history.deploymentEpoch !== key.deploymentEpoch || run.deploymentEpoch !== key.deploymentEpoch ||
      history.functionName !== "stt" || history.dispatch.subjectKind !== "workflow_run" || history.dispatch.subjectId !== run.id) return [];
    // Historical receipt replay compares the frozen tuple itself. A newer
    // Transcript cannot erase delivery obligations already committed by it.
    const expectedHash = await workflowRunExecutionInputHash({ id: run.id, projectId: run.projectId, stage: run.stage, contentPackId: run.contentPackId,
      deploymentEpoch: history.deploymentEpoch, generation: history.generation, sourceAudioId: key.sourceAudioId, sourceRevision: key.sourceRevision });
    if (expectedHash !== history.inputHash) return [];
    queueProjectProgressCatchup(tx, run.projectId);
    const own = await tx.executionDispatch.findMany({ where: { deploymentEpoch: key.deploymentEpoch, subjectKind: "workflow_run", subjectId: run.id,
      generation: history.generation, ...(intent === "accept" ? { OR: [{ deadlineKind: "provider_result" }, { wakeKind: "provider_accepted" }] } : { wakeKind: "execution_finished" }) },
      orderBy: { id: "asc" }, take: 3 });
    const ids = own.map(row => row.id);
    if (intent === "accept" || !own.length) return ids;
    const completedTranscript = run.status === "completed" ? await tx.transcript.findUnique({ where: { projectId: run.projectId }, select: { id: true, workflowAttemptId: true } }) : null;
    if (completedTranscript?.workflowAttemptId === key.attemptId) {
      const library = await recoverLibraryIndex(tx,completedTranscript.id);
      if (library) ids.push(library.dispatchId);
    }
    const next = await tx.executionDispatch.findFirst({ where: { deploymentEpoch: key.deploymentEpoch, subjectKind: "workflow_run", subjectId: run.id,
      generation: history.generation + 1, kind: "operation_driver", wakeKind: null, deadlineKind: null } });
    if (next) ids.push(next.id);
    {
      const child = await tx.workflowRun.findUnique({ where: { projectId_idempotencyKey: { projectId: run.projectId, idempotencyKey: `${run.idempotencyKey}__moment_detection` } } });
      if (child) {
        const first = await tx.executionDispatch.findFirst({ where: { deploymentEpoch: key.deploymentEpoch, subjectKind: "workflow_run", subjectId: child.id,
          generation: 1, kind: "operation_driver", wakeKind: null, deadlineKind: null } });
        if (first) ids.push(first.id);
      }
    }
    ids.push(...(await tx.executionDispatch.findMany({ where: { deploymentEpoch: key.deploymentEpoch,
      OR: [{ wakeKind: `cap_${key.attemptId.replaceAll("-", "")}` }, { wakeKind: `stt_${key.attemptId.replaceAll("-", "")}` }] },
      orderBy: { createdAt: "asc" }, take: 101, select: { id: true } })).map(row => row.id));
    return ids;
  }

  /** Provider deadlines are separate from the already-closed TS execution. */
  async expireProviderDeadline(key: ProviderAttemptReference, observation: { kind: "submission" | "result"; observedDeadlineAt: Date }): Promise<ProviderDeadlineResult> {
    return this.transaction(async tx => {
      const lookup = await this.lockProviderAttempt(tx, key, "fail", {});
      if (lookup.kind !== "waiting") return { ...lookup, dispatchIds: await this.providerRecordedWakes(tx, key, "fail") };
      if (observation.kind === "submission" && lookup.providerJobId) return { kind: "stale", reason: "submission_confirmed" };
      const dueAt = observation.kind === "submission" ? lookup.submissionDeadlineAt : lookup.resultDeadlineAt;
      if (!dueAt || !Number.isFinite(observation.observedDeadlineAt.getTime()) || observation.observedDeadlineAt.getTime() !== dueAt.getTime()) return { kind: "stale", reason: "submission_pending" };
      if (dueAt > await this.databaseNow(tx)) return { kind: "sleep", dueAt };
      const code = observation.kind === "submission" ? "elevenlabs_submission_unconfirmed" : "elevenlabs_result_timeout";
      await this.failAttemptWithinTransaction(tx, lookup.attempt, new WorkflowFailure(code, "retryable", "Transcription provider deadline expired"), {});
      return { kind: "applied", ...await this.providerTransitionWakes(tx, key) };
    });
  }

  /**
   * The Scribe POST may have been accepted although our client never saw the
   * answer. Its webhook carries the attempt in metadata and can arrive after
   * the 10 minute submission deadline, so an unconfirmed submission waits as
   * long as an accepted one: until `providerSubmittedAt` + the result window.
   * The metadata-matched webhook completes this attempt until then; with none,
   * the new deadline fails it for the normal retry.
   */
  async extendUnconfirmedSubmission(key: ProviderAttemptReference): Promise<ProviderDeadlineResult> {
    return this.transaction(async tx => {
      const lookup = await this.lockProviderAttempt(tx, key, "fail", {});
      if (lookup.kind !== "waiting") return { ...lookup, dispatchIds: await this.providerRecordedWakes(tx, key, "fail") };
      if (lookup.providerJobId) return { kind: "stale", reason: "submission_confirmed" };
      if (!lookup.submittedAt || !lookup.submissionDeadlineAt) throw new Error("provider_intent_missing");
      const holdUntil = new Date(lookup.submittedAt.getTime() + 2 * 60 * 60_000);
      const run = await tx.workflowRun.findUniqueOrThrow({ where: { id: key.workflowRunId } });
      const reference = (await appendWorkflowRunDispatch(tx, run.id)).reference;
      if (lookup.submissionDeadlineAt < holdUntil) {
        await tx.transcript.updateMany({ where: { projectId: lookup.attempt.projectId, workflowAttemptId: lookup.attempt.attemptId, providerJobId: null },
          data: { providerSubmissionDeadlineAt: holdUntil } });
        await tx.workflowRun.updateMany({ where: this.waitingAttemptWhere(lookup.attempt), data: { nextPollAt: holdUntil } });
      }
      const deadline = await appendExecutionDispatch(tx, { deploymentEpoch: run.deploymentEpoch, kind: "operation_driver", subject: reference.subject,
        generation: run.generation, inputHash: reference.inputHash, dueAt: holdUntil, deadlineKind: "provider_submission", observedDeadlineAt: holdUntil });
      return { kind: "sleep", dueAt: holdUntil, dispatchIds: [deadline.reference.dispatchId] };
    });
  }

  /** A waiting run needs no lease: this is `ownedAttemptWhere`'s waiting arm,
   * without widening that predicate for running work. */
  private waitingAttemptWhere(
    attempt: WorkflowAttemptRef,
  ): Prisma.WorkflowRunWhereInput {
    return {
      id: attempt.workflowRunId,
      projectId: attempt.projectId,
      stage: attempt.stage,
      attemptId: attempt.attemptId,
      status: "waiting",
    };
  }

  private async lockProviderAttempt(
    tx: TransactionClient,
    key: ProviderAttemptReference,
    intent: ProviderSettlementIntent,
    ids: ProviderIds,
  ): Promise<ProviderAttemptLookup> {
    if (!validProviderReference(key)) return { kind: "stale", reason: "invalid_reference" };
    const [epoch] = await tx.$queryRaw<Array<{ epoch: number }>>`SELECT "epoch" FROM "ExecutionEpoch" WHERE "id" = 1 FOR SHARE`;
    if (!epoch || epoch.epoch !== key.deploymentEpoch) return { kind: "stale", reason: "epoch_superseded" };
    const run = await tx.workflowRun.findUnique({ where: { id: key.workflowRunId }, include: { project: { select: { workspaceId: true } } } });
    if (!run) return { kind: "stale", reason: "run_missing" };
    await lockWorkspaceUsage(tx, run.project.workspaceId);
    await this.lockAdmissionProject(tx, run.projectId);
    await tx.$queryRaw`SELECT "id" FROM "Project" WHERE "id" = ${run.projectId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "WorkflowRun" WHERE "id" = ${key.workflowRunId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "Transcript" WHERE "projectId" = ${run.projectId}::uuid FOR UPDATE`;
    return this.classifyProviderAttempt(tx, key, intent, ids);
  }

  private async classifyProviderAttempt(
    db: PrismaClient | TransactionClient,
    key: ProviderAttemptReference,
    intent: ProviderSettlementIntent,
    ids: ProviderIds,
  ): Promise<ProviderAttemptLookup> {
    if (!validProviderReference(key)) return { kind: "stale", reason: "invalid_reference" };
    const epoch = await db.executionEpoch.findUnique({ where: { id: 1 }, select: { epoch: true } });
    if (epoch?.epoch !== key.deploymentEpoch) return { kind: "stale", reason: "epoch_superseded" };
    const run = await db.workflowRun.findUnique({
      where: { id: key.workflowRunId },
      select: {
        id: true,
        deploymentEpoch: true,
        project: { select: { sourceRevision: true, ingestStatus: true } },
        projectId: true,
        stage: true,
        status: true,
        attemptId: true,
        attemptCount: true,
      },
    });
    if (!run || run.stage !== "stt") {
      return { kind: "stale", reason: "run_missing" };
    }
    if (run.deploymentEpoch !== key.deploymentEpoch) return { kind: "stale", reason: "epoch_superseded" };
    if (run.project.sourceRevision !== key.sourceRevision || run.project.ingestStatus === "failed") return { kind: "stale", reason: "source_superseded" };
    if (run.attemptId !== key.attemptId) {
      return { kind: "stale", reason: "attempt_superseded" };
    }
    const status = run.status as WorkflowStatus;
    const transcript = await db.transcript.findUnique({
      where: { projectId: run.projectId },
      select: {
        workflowAttemptId: true,
        sourceAudioId: true,
        sourceRevision: true,
        providerJobId: true,
        providerRequestId: true,
        providerSubmissionDeadlineAt: true,
        providerResultDeadlineAt: true,
        providerSubmittedAt: true,
      },
    });
    if (transcript && (transcript.sourceRevision !== key.sourceRevision || transcript.sourceAudioId !== key.sourceAudioId)) return { kind: "stale", reason: "source_superseded" };
    if (status === "queued" || status === "running") {
      return { kind: "stale", reason: "not_waiting" };
    }
    if (status !== "waiting") {
      // A completion that lands twice, or an acceptance recorded after the
      // callback completed the run, is a duplicate; anything else is terminal.
      return status === "completed" && intent !== "fail"
        ? { kind: "duplicate" }
        : { kind: "terminal", status };
    }
    if (transcript?.workflowAttemptId !== run.attemptId) {
      return { kind: "stale", reason: "attempt_superseded" };
    }
    const differs = (recorded: string | null, supplied: string | null | undefined) =>
      Boolean(recorded && supplied && recorded !== supplied);
    if (
      differs(transcript.providerJobId, ids.transcriptionId) ||
      differs(transcript.providerRequestId, ids.requestId)
    ) {
      return { kind: "stale", reason: "provider_job_mismatch" };
    }
    if (intent !== "fail") {
      const [clock] = await db.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS "now"`;
      const deadline = transcript.providerJobId ? transcript.providerResultDeadlineAt : transcript.providerSubmissionDeadlineAt;
      if (!clock || !deadline || deadline <= clock.now) return { kind: "stale", reason: "provider_deadline_expired" };
    }
    if (
      intent === "accept" &&
      transcript.providerJobId &&
      transcript.providerJobId === ids.transcriptionId
    ) {
      return { kind: "duplicate" };
    }
    return {
      kind: "waiting",
      attempt: {
        workflowRunId: run.id,
        projectId: run.projectId,
        stage: "stt",
        attemptId: run.attemptId,
        attemptCount: run.attemptCount,
      },
      providerJobId: transcript.providerJobId,
      providerRequestId: transcript.providerRequestId,
      submissionDeadlineAt: transcript.providerSubmissionDeadlineAt,
      resultDeadlineAt: transcript.providerResultDeadlineAt,
      submittedAt: transcript.providerSubmittedAt,
    };
  }

  private async completeTranscriptWithin(
    tx: TransactionClient,
    attempt: WorkflowAttemptRef,
    input: CompleteTranscriptInput,
    owned: Prisma.WorkflowRunWhereInput,
  ) {
    const run = await tx.workflowRun.findFirst({
      where: { ...owned, stage: "stt" },
    });
    if (!run) throw new WorkflowAttemptLost(attempt);

    const currentTranscript = await tx.transcript.findUnique({
      where: { projectId: attempt.projectId },
      select: { workflowAttemptId: true, providerJobId: true, providerModel: true, rawStorageKey: true },
    });
    if (
      currentTranscript?.workflowAttemptId !== attempt.attemptId ||
      (input.providerJobId &&
        currentTranscript.providerJobId &&
        currentTranscript.providerJobId !== input.providerJobId)
    ) {
      throw new WorkflowAttemptLost(attempt);
    }

    const completedAt = new Date();
    const completedFields = {
      status: "completed" as const,
      workflowAttemptId: attempt.attemptId,
      provider: input.provider,
      // A Scribe result keeps the model recorded when Scribe accepted the job.
      providerModel: input.provider === "elevenlabs" ? input.providerModel ?? currentTranscript.providerModel : input.providerModel,
      providerJobId: input.providerJobId,
      ...(input.providerRequestId !== undefined
        ? { providerRequestId: input.providerRequestId }
        : {}),
      providerSubmissionDeadlineAt: null,
      languageCode: input.languageCode,
      languageConfidence: input.languageConfidence,
      text: input.text,
      utterancesJson: input.utterances as Prisma.InputJsonValue,
      speakerCount: input.speakerCount,
      durationSeconds: input.durationSeconds,
      rawStorageKey: input.rawStorageKey,
      // SQL NULL, not JSON null: not measured.
      audioEventsJson: input.audioEvents ? audioEventsSchema.parse(input.audioEvents) as Prisma.InputJsonValue : Prisma.DbNull,
      errorCode: null,
      completedAt,
    };
    const completedTranscript = await tx.transcript.upsert({
      where: { projectId: attempt.projectId },
      create: { projectId: attempt.projectId, ...completedFields },
      update: { ...completedFields, selectionGeneration: { increment: 1 } },
    });
    // Only this column names the raw result, so a project's deletion could never find the one replaced here.
    const replacedKey = currentTranscript.rawStorageKey;
    if (replacedKey && replacedKey !== input.rawStorageKey)
      await admitMediaCleanupObligations(tx, [{ origin: "transcript_replacement", cleanupClass: "transcript_raw", projectId: attempt.projectId, objectKey: replacedKey,
        notBefore: rawTranscriptWritesEndAt(completedAt) }]);
    await queueLibraryIndex(tx, completedTranscript.id);
    if (input.durationSeconds && input.durationSeconds > 0) {
      await tx.project.updateMany({
        where: { id: attempt.projectId, sourceDurationSeconds: null },
        data: { sourceDurationSeconds: input.durationSeconds },
      });
    }

    return this.handOffTranscript(tx, run, attempt.attemptId, owned);
  }

  /** Completes a speech-to-text run whose Transcript is stored and starts its moment detection. Returns the detection's dispatch ID. */
  private async handOffTranscript(
    tx: TransactionClient,
    run: Pick<WorkflowRun, "id" | "projectId" | "idempotencyKey" | "deploymentEpoch" | "contentPackId" | "attemptCount">,
    attemptId: string,
    owned: Prisma.WorkflowRunWhereInput,
  ): Promise<string> {
    const attempt: WorkflowAttemptRef = { workflowRunId: run.id, projectId: run.projectId, stage: "stt", attemptId, attemptCount: run.attemptCount };
    const childIdempotencyKey = `${run.idempotencyKey}__moment_detection`;
    const child = await tx.workflowRun.upsert({
      where: {
        projectId_idempotencyKey: {
          projectId: attempt.projectId,
          idempotencyKey: childIdempotencyKey,
        },
      },
      create: {
        deploymentEpoch: run.deploymentEpoch,
        projectId: attempt.projectId,
        idempotencyKey: childIdempotencyKey,
        stage: "moment_detection",
        status: "queued",
        progress: 0,
        contentPackId: run.contentPackId,
      },
      update: {},
      select: { id: true, attemptId: true },
    });

    const won = await tx.workflowRun.updateMany({
      where: { ...owned, id: run.id },
      data: {
        status: "completed",
        progress: 100,
        errorCode: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        heartbeatAt: null,
        nextPollAt: null,
      },
    });
    if (won.count === 0) throw new WorkflowAttemptLost(attempt);

    await this.appendEvent(tx, {
      projectId: attempt.projectId,
      workflowRunId: attempt.workflowRunId,
      attemptId: attempt.attemptId,
      stage: "stt",
      status: "completed",
      progress: 100,
      errorCode: null,
      transition: "terminal:completed",
    });
    await this.appendEvent(tx, {
      projectId: attempt.projectId,
      workflowRunId: child.id,
      attemptId: attempt.attemptId,
      stage: "moment_detection",
      status: "queued",
      progress: 0,
      errorCode: null,
      transition: `child:${child.id}:queued`,
    });
    return (await this.dispatchRunWithinTransaction(tx, child.id)).reference.dispatchId;
  }

  /** Ends a run whose source or settings can never be searched, such as a video shorter than every chosen length. It is
   * decided before any window row exists; once rows exist they decide the run. */
  async refuseClipSelection(reference: ExecutionDispatchReference, errorCode: string): Promise<ClipSelectionFinalizationResult> {
    return this.transaction(async tx => {
      const state = await lockClipSelectionParent(tx, reference);
      if (!state) return { kind: "superseded", dispatchIds: [] };
      const { run, project } = state;
      if (["completed", "failed", "cancelled"].includes(run.status)) return { kind: run.status as "completed" | "failed" | "cancelled", dispatchIds: [] };
      if (await tx.clipSelectionWindow.count({ where: { workflowRunId: run.id, workflowGeneration: run.generation, deploymentEpoch: run.deploymentEpoch } })) return { kind: "phase_advanced", dispatchIds: [] };
      queueProjectProgressCatchup(tx, project.id);
      await tx.workflowRun.update({ where: { id: run.id }, data: { status: "failed", progress: 100, errorCode, selectionSummary: Prisma.DbNull, nextAttemptAt: null, nextPollAt: null } });
      await this.appendEvent(tx, { projectId: project.id, workflowRunId: run.id, attemptId: run.id, stage: "moment_detection", status: "failed", progress: 100, errorCode, transition: "terminal:failed" });
      await this.emitFinishedOperations(tx, { workflowRunId: run.id, projectId: project.id, stage: "moment_detection" });
      return { kind: "failed", dispatchIds: [] };
    });
  }

  /** Verified private results become Clips, render obligations and one terminal event together. */
  async finalizeClipSelection(reference: ExecutionDispatchReference, prepared: PreparedClipSelectionFinalization | null): Promise<ClipSelectionFinalizationResult> {
    const writable = prepared ? selectionWritableClips(prepared.outcome) : null;
    // Rows that name no library file take no library lock and run no guard statement. A clip with AI cleanup may be
    // written from its Rule-based row instead, so the lock covers both; the strip plan is built from the rows chosen.
    const fallbackRows = prepared?.outcome.kind === "edited" ? (prepared.outcome.speechCleanup ?? []).map(settlement => settlement.ruleClip) : [];
    const needsLibrary = !!writable && (detectedClipLibraryPlan(writable) !== null || (fallbackRows.length > 0 && detectedClipLibraryPlan(fallbackRows) !== null));
    // Set by the attempt that commits; every attempt starts from zero, so a failed or retried attempt leaves nothing behind.
    let droppedLibraryMedia: { count: number; projectId: string } | null = null;
    let edited: CommittedClipSelection | null = null;
    let speechCleanup: { settled: number; late: number; credits: number; workflowRunId: string } | null = null;
    const result: ClipSelectionFinalizationResult = await this.transaction(async tx => {
      droppedLibraryMedia = null;
      edited = null;
      speechCleanup = null;
      // library lock before any asset or kit lock; see library-reference-guard.ts. It is the first lock of
      // the transaction, ahead of the epoch, Workspace usage, Project and run rows `lockClipSelectionParent` takes.
      const libraryScope = needsLibrary ? await this.libraryScopeOfRun(tx, reference) : null;
      if (libraryScope) await acquireLibraryLockShared(tx, libraryScope.workspaceId);
      const state = await lockClipSelectionParent(tx, reference);
      if (!state) return { kind: "superseded", dispatchIds: [] };
      const { run, project, now, transcript } = state;
      if (libraryScope && libraryScope.workspaceId !== project.workspaceId) throw new Error("clip_selection_library_scope_mismatch");
      await tx.$queryRaw`SELECT id FROM "ClipSelectionWindow" WHERE "workflowRunId" = ${run.id}::uuid AND "workflowGeneration" = ${run.generation} ORDER BY id FOR UPDATE`;
      const windows = await tx.clipSelectionWindow.findMany({ where: { workflowRunId: run.id, workflowGeneration: run.generation, deploymentEpoch: run.deploymentEpoch }, orderBy: { windowIndex: "asc" } });
      // Every exit that commits or replays catches progress up; a `phase_advanced` answer changes nothing and queues nothing.
      const catchUp = () => queueProjectProgressCatchup(tx, project.id);
      if (!windows.length) {
        catchUp();
        // A refused run ended before any row existed.
        return { kind: ["completed", "failed", "cancelled"].includes(run.status) ? run.status as "completed" | "failed" | "cancelled" : "not_prepared", dispatchIds: [] };
      }
      const membership = clipSelectionMembership(windows);
      if (!clipSelectionLineageCurrent(windows, transcript)) { catchUp(); return { kind: "superseded", dispatchIds: [] }; }
      const { proposers } = membership;
      // This stable UUID correlates events. It is never an executor token or a parent lease.
      const origin = { projectId: project.id, workflowRunId: run.id, eventId: proposers[0]!.id };
      const replayWakes = async () => {
        const handoff = await tx.workflowEvent.findFirst({ where: { workflowRunId: run.id, dedupeKey: { startsWith: `${run.id}:${origin.eventId}:render_handoff:` } }, orderBy: { seq: "desc" }, select: { payload: true } });
        if (!handoff) return [];
        const event = workflowStageUpdatedEventSchema.parse(handoff.payload);
        return event.followUpWorkflowRunId ? [(await this.dispatchRunWithinTransaction(tx, event.followUpWorkflowRunId)).reference.dispatchId] : [];
      };
      if (["completed", "failed", "cancelled"].includes(run.status)) { catchUp(); return { kind: run.status as "completed" | "failed" | "cancelled", dispatchIds: await replayWakes() }; }
      const phase = clipSelectionPhase(membership);
      // Evidence read before the rows moved on says nothing about them now: the caller takes another pass.
      // That holds for an editor that has since failed too. A failed phase carries no receipts to check.
      if (prepared && selectionProofPredatesRows(membership, prepared.proof)) return { kind: "phase_advanced", dispatchIds: [] };
      if (phase !== "failed" && (prepared ? await assertSelectionProof(membership, prepared) === "phase_advanced" : phase === "needs_editor" || phase === "edited")) return { kind: "phase_advanced", dispatchIds: [] };
      catchUp();
      const rows = [...proposers, ...membership.editors];
      // A failed proposer or editor beside a completed one lost only its own row; the run fails only in the failed phase,
      // with the code of the row that decided it: a cancelled row, else the first failed proposer when none completed,
      // else the first failed editor. Membership and the phase guarantee that row exists; its absence is a defect, never
      // attributed to an unrelated row.
      const failed = phase !== "failed" ? undefined : rows.find(window => window.status === "cancelled")
        ?? (proposers.some(window => window.status === "completed") ? membership.editors.find(window => window.status === "failed") : proposers.find(window => window.status === "failed"));
      if (phase === "failed" && !failed) throw new Error("selection_failed_row_missing");
      if (phase === "proposing" || phase === "editing") {
        const progress = phase === "editing" ? 35 : 5 + Math.round(proposers.filter(window => window.status !== "queued" && window.status !== "running").length / proposers.length * 25);
        await tx.workflowRun.update({ where: { id: run.id }, data: { progress } });
        await this.appendEvent(tx, { projectId: project.id, workflowRunId: run.id, attemptId: origin.eventId, stage: "moment_detection", status: "waiting", progress,
          errorCode: null, transition: `selection_progress:${progress}` });
        // A proposing or editing phase has a live row, so a due time exists.
        return { kind: "wait", dueAt: selectionParentDueAt(rows, now)!, dispatchIds: [] };
      }
      const outcome = prepared?.outcome;
      const failureCode = failed?.errorCode ?? (outcome?.kind === "failure" ? outcome.code
        : outcome?.kind === "empty_pool" || (outcome?.kind === "edited" && !outcome.clips.length) ? "no_clips_detected" : null);
      let generationExport: { exportId: string; clipId: string } | undefined;
      let deliveredClipIds: string[] = [];
      const dispatchIds: string[] = [];
      if (failed || failureCode) {
        dispatchIds.push(...await cancelClipSelectionWindowsWithinTransaction(tx, { projectId: project.id, workflowRunId: run.id, deploymentEpoch: run.deploymentEpoch,
          errorCode: failureCode ?? "selection_window_failed", now, cause: origin.eventId }));
      } else {
        if (!writable?.length || (outcome?.kind !== "caption_only" && outcome?.kind !== "edited")) throw new Error("selection_finalization_clips_missing");
        // AI speech cleanup settles here, under the parent's exclusive Workspace usage lock, only where its clips are written.
        // A clip whose hold can no longer settle is written with its Rule-based cuts instead. A hold a newer parent command
        // took over means that command delivers: this one writes nothing and waits until its hold ends.
        let clips = writable, linked: SettledGenerationCleanup[] = [];
        if (outcome.kind === "edited" && outcome.speechCleanup?.length) {
          const settled = await settleGenerationSpeechCleanup(tx, outcome.speechCleanup, writable, now);
          if (settled.kind === "taken_over") return { kind: "wait", dueAt: settled.until, dispatchIds: [] };
          clips = settled.rows;
          linked = settled.linked;
          speechCleanup = { workflowRunId: run.id, settled: settled.settled, late: settled.late, credits: settled.credits };
        }
        const libraryPlan = libraryScope ? detectedClipLibraryPlan(clips) : null;
        const dropped = await this.replaceDetectedClipsWithinTransaction(tx, origin, clips, outcome.kind === "edited" ? outcome.spares : [], libraryScope && libraryPlan ? { scope: libraryScope, plan: libraryPlan } : null);
        if (dropped > 0) droppedLibraryMedia = { count: dropped, projectId: project.id };
        const inserted = await tx.clip.findMany({ where: { projectId: project.id, workflowRunId: run.id }, orderBy: { index: "asc" }, select: { id: true, index: true } });
        deliveredClipIds = inserted.map(clip => clip.id);
        if (linked.length) {
          const idByIndex = new Map(inserted.map(clip => [clip.index, clip.id]));
          await linkGenerationSpeechCleanup(tx, { projectId: project.id, linked, clipIds: clips.map(clip => idByIndex.get(clip.index) ?? "") });
        }
        const pack = outcome.contentPack;
        let renders: RenderArtifactInput[] = [];
        if (pack.mode === "caption_only" && pack.captionedVideo) generationExport = await admitCaptionedExportWithinTransaction(tx, origin, pack.captionedVideo);
        else {
          const workspace = await tx.workspace.findUniqueOrThrow({ where: { id: project.workspaceId }, select: { pricingTier: true } });
          const resolution = resolvePlanRenderOutput(resolvePricingTier(workspace.pricingTier), "1080p").resolution;
          renders = deliveredClipIds.map(clipId => ({ clipId, aspectRatio: clipAspectRatioToDb[pack.defaultAspectRatio], resolution, status: "pending" }));
        }
        const render = await this.admitAutoRenderWorkWithinTransaction(tx, origin, { idempotencyKey: `auto-render-${run.id}`, renders });
        if (generationExport) await tx.clipExport.update({ where: { id: generationExport.exportId }, data: { workflowRunId: render.id } });
        dispatchIds.push((await this.dispatchRunWithinTransaction(tx, render.id)).reference.dispatchId);
      }
      const status = failed || failureCode ? "failed" : "completed";
      const summary = failed || !outcome ? null : selectionSummaryOf(outcome, deliveredClipIds);
      await tx.workflowRun.update({ where: { id: run.id }, data: { status, progress: 100, errorCode: status === "failed" ? failureCode ?? "selection_window_failed" : null,
        selectionSummary: summary ?? Prisma.DbNull,
        attemptId: null, leaseOwner: null, leaseExpiresAt: null, heartbeatAt: null, nextAttemptAt: null, nextPollAt: null } });
      await this.appendEvent(tx, { projectId: project.id, workflowRunId: run.id, attemptId: origin.eventId, stage: "moment_detection", status, progress: 100,
        errorCode: status === "failed" ? failureCode ?? "selection_window_failed" : null, transition: `terminal:${status}`, ...(generationExport ? { generationExport } : {}) });
      await this.emitFinishedOperations(tx, { workflowRunId: run.id, projectId: project.id, stage: "moment_detection" });
      if (summary && outcome?.kind === "edited") edited = { workflowRunId: run.id, ...outcome.counts, clipsDelivered: summary.clipsDelivered, spareMoments: summary.spareMoments,
        belowFloor: summary.belowFloor, uncheckedWindows: summary.uncheckedWindows, emptyLengths: summary.emptyLengths, failedEditors: membership.editors.filter(window => window.status === "failed").length };
      return { kind: status, dispatchIds };
    });
    // After commit only: one line per generated run, never for a refused or retried attempt.
    const dropped = droppedLibraryMedia as { count: number; projectId: string } | null;
    if (dropped) console.warn(JSON.stringify({ level: "info", message: "generation_library_media_dropped", count: dropped.count, projectId: dropped.projectId }));
    const cleanup = speechCleanup as { settled: number; late: number; credits: number; workflowRunId: string } | null;
    if (cleanup) console.warn(JSON.stringify({ level: "info", message: "generation_speech_cleanup_settled", ...cleanup }));
    const committed = edited as CommittedClipSelection | null;
    if (committed) {
      const { mergeRejected, ...counts } = committed;
      console.warn(JSON.stringify({ level: "info", message: "clip_selection_edited", ...counts, mergeSamePayoffLine: mergeRejected.same_payoff_line,
        mergeNearDuplicate: mergeRejected.near_duplicate, mergeBelowScoreFloor: mergeRejected.below_score_floor, mergeOverSafetyCap: mergeRejected.over_safety_cap }));
    }
    return result;
  }

  private async lockRenderRun(tx: TransactionClient, reference: ExecutionDispatchReference): Promise<
    { run: WorkflowRun; project: Project; now: Date } | null
  > {
    const parsed = executionDispatchReferenceSchema.safeParse(reference);
    if (!parsed.success || reference.kind !== "render_run" || reference.subject.kind !== "workflow_run") return null;
    const [epoch] = await tx.$queryRaw<Array<{ epoch: number }>>`SELECT "epoch" FROM "ExecutionEpoch" WHERE "id" = 1 FOR SHARE`;
    if (!epoch || reference.deploymentEpoch !== epoch.epoch) return null;
    const ledger = (await readExecutionDispatch(tx, reference.dispatchId))?.reference;
    if (!ledger || ledger.kind !== reference.kind || ledger.subject.kind !== reference.subject.kind || ledger.subject.id !== reference.subject.id ||
      ledger.deploymentEpoch !== reference.deploymentEpoch || ledger.generation !== reference.generation || ledger.inputHash !== reference.inputHash) return null;
    const id = reference.subject.id;
    const initial = await tx.workflowRun.findUnique({ where: { id }, include: { project: { select: { workspaceId: true } } } });
    if (!initial) return null;
    // Shared: the render-run driver never touches the ledger, derives capacity for an admission or changes Workspace
    // access, and it never later asks for exclusive on this key. Billing and closure still exclude it (ADR 0012).
    // The Project lock below stays exclusive, so one Project's runs still settle one at a time.
    await lockWorkspaceUsage(tx, initial.project.workspaceId, "shared");
    await this.lockAdmissionProject(tx, initial.projectId);
    await tx.$queryRaw`SELECT "id" FROM "Project" WHERE "id" = ${initial.projectId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "WorkflowRun" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const now = await this.databaseNow(tx);
    const run = await tx.workflowRun.findUniqueOrThrow({ where: { id } });
    const project = await tx.project.findFirst({ where: { id: run.projectId, ...accessibleProjectWhere(now), workspace: { status: "active" } } });
    if (!project || run.stage !== "clip_rendering" || run.deploymentEpoch !== epoch.epoch || run.generation !== reference.generation) return null;
    return { run, project, now };
  }

  /** Unlocked read of a frozen run's live groups and the obligations that keep
   * each one moving: its acknowledged driver and, once admitted to a render slot,
   * its acknowledged operation watchdog. A group waiting for a slot has no
   * watchdog yet, and that is not undispatched work. Every command that admits a
   * group or retries it commits that watchdog with it (`render-group-lifecycle.ts`),
   * so `covered` is false only while a delivery is still pending. */
  private async renderRunCoverage(reference: ExecutionDispatchReference) {
    if (reference.kind !== "render_run" || reference.subject.kind !== "workflow_run") return null;
    const run = await this.prisma.workflowRun.findUnique({ where: { id: reference.subject.id }, select: { id: true, projectId: true, stage: true, status: true, generation: true,
      deploymentEpoch: true, requestedCount: true, renderWorkSetGeneration: true, renderWorkSetFrozenAt: true, project: { select: { ingestStatus: true, sourceStorageKey: true } } } });
    if (run?.stage !== "clip_rendering" || run.status !== "waiting" || !run.renderWorkSetFrozenAt || !run.renderWorkSetGeneration || run.generation !== reference.generation ||
      run.deploymentEpoch !== reference.deploymentEpoch || run.project.ingestStatus !== "ready" || !run.project.sourceStorageKey) return null;
    const groups = await this.prisma.renderGroup.findMany({ where: { workflowRunId: run.id, status: { in: ["queued", "running"] } }, orderBy: { id: "asc" },
      select: { id: true, generation: true, deploymentEpoch: true, operationDeadlineAt: true } });
    const { drivers, watchdogs } = await renderGroupObligations(this.prisma, groups);
    const covered = drivers.every(row => row?.acknowledgedAt) && watchdogs.every(watchdog => watchdog.row?.acknowledgedAt);
    return { run: { ...run, renderWorkSetGeneration: run.renderWorkSetGeneration }, groups, watchdogs, covered };
  }

  /** A wake after the work set froze has nothing to admit when every live group
   * is covered. This read holds no lock, so outcome wakes do not queue behind the
   * Project lock. Settlement re-reads under the locks; a stale true
   * skips only work that was already committed. */
  private async renderRunDispatched(reference: ExecutionDispatchReference): Promise<boolean> {
    const coverage = await this.renderRunCoverage(reference);
    return coverage?.covered === true;
  }

  /** Short parent command: frozen membership and all child obligations commit together. */
  async prepareRenderRun(reference: ExecutionDispatchReference): Promise<RenderRunPreparation> {
    if (await this.renderRunDispatched(reference)) return { kind: "dispatched", dispatchIds: [] };
    return this.transaction(async (tx) => {
      const state = await this.lockRenderRun(tx, reference);
      if (!state) return { kind: "superseded", dispatchIds: [] };
      queueProjectProgressCatchup(tx, state.run.projectId);
      const { run, project, now } = state;
      if (["completed", "partial", "failed", "cancelled"].includes(run.status)) return { kind: "terminal", dispatchIds: [] };
      const workSet = await this.beginRenderWorkSetWithinTransaction(tx, { workflowRunId: run.id, projectId: run.projectId });
      const existingGroups = run.renderWorkSetGeneration ? await tx.renderGroup.findMany({ where: { workflowRunId: run.id }, orderBy: { id: "asc" }, include: { members: true } }) : null;
      const workspace = await tx.workspace.findUniqueOrThrow({ where: { id: project.workspaceId }, select: { pricingTier: true } });
      const configurations: RenderGroupAdmission[] = existingGroups
        ? existingGroups.map(group => ({ configuration: renderGroupConfigurationFromIdentity(group.clipId, group.exportIdentity), variantIds: group.members.map(member => member.clipRenderId) }))
        : partitionRenderGroups(await tx.clipRender.findMany({ where: { workflowRunId: run.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: { id: true, clipId: true, aspectRatio: true, resolution: true, editorRevision: true, clip: { select: { editorRevision: true } }, exportVariant: { select: { exportId: true, watermark: true } } } }),
          !hasFeature(resolvePricingTier(workspace.pricingTier), "export.noWatermark"));
      const groups = await admitRenderGroupsWithinTransaction(tx, { workflowRunId: run.id, projectId: run.projectId, groups: configurations });
      await tx.workflowRun.update({ where: { id: run.id }, data: { status: "waiting", attemptId: null, leaseOwner: null, leaseExpiresAt: null, heartbeatAt: null, nextAttemptAt: null } });
      const parent = await this.dispatchRunWithinTransaction(tx, run.id);
      const dispatchIds: string[] = [];
      if (project.ingestStatus !== "ready" || !project.sourceStorageKey) {
        const dueAt = run.operationDeadlineAt ?? new Date(run.createdAt.getTime() + 45 * 60_000);
        if (!run.operationDeadlineAt) await tx.workflowRun.update({ where: { id: run.id }, data: { operationDeadlineAt: dueAt } });
        const watchdog = await appendExecutionDispatch(tx, { ...parent.reference, dueAt, deadlineKind: "operation", observedDeadlineAt: dueAt });
        dispatchIds.push(watchdog.reference.dispatchId);
        if (dueAt <= now) {
          await tx.clipRender.updateMany({ where: { workflowRunId: run.id, status: { in: ["pending", "rendering"] } },
            data: { status: "failed", errorCode: "source_video_unavailable", failureDisposition: "permanent", completedAt: now } });
          await tx.renderGroup.updateMany({ where: { workflowRunId: run.id, status: "queued" }, data: { status: "failed", settledAt: now, nextAttemptAt: null } });
          const outcome = await this.settleRenderWorkSetWithinTransaction(tx, { workflowRunId: run.id, projectId: run.projectId, eventId: workSet.workflowRunId });
          if (outcome.followUpWorkflowRunId) dispatchIds.push((await this.dispatchRunWithinTransaction(tx, outcome.followUpWorkflowRunId)).reference.dispatchId);
          return { kind: "terminal", dispatchIds };
        }
        return { kind: "waiting_for_video", dueAt, deadlineDispatchId: watchdog.reference.dispatchId, dispatchIds };
      }
      for (const ref of groups) {
        const group = await tx.renderGroup.findUniqueOrThrow({ where: { id: ref.groupId }, include: { members: { select: { clipRenderId: true } } } });
        const configuration = configurations.find(candidate => candidate.configuration.clipId === group.clipId && renderGroupExportIdentity(candidate.configuration) === group.exportIdentity)?.configuration;
        if (!configuration) throw new Error("render_group_configuration_missing");
        if (!["queued", "running"].includes(group.status)) continue;
        const identity = { deploymentEpoch: group.deploymentEpoch, kind: "operation_driver" as const, subject: { kind: "render_group" as const, id: group.id }, generation: group.generation };
        const dispatch = await appendStableExecutionDispatch(tx, { ...identity,
          inputHash: await renderGroupExecutionInputHash({ ...ref, parentInputHash: parent.reference.inputHash, exportIdentity: group.exportIdentity,
            memberIds: group.members.map(member => member.clipRenderId), configuration }),
          dueAt: group.nextAttemptAt ?? group.createdAt });
        // The group's own driver sets its deadline when it is admitted to a render slot.
        if (group.operationDeadlineAt) {
          const dueAt = group.operationDeadlineAt;
          const watchdog = await appendExecutionDispatch(tx, { ...identity, inputHash: dispatch.reference.inputHash, dueAt, deadlineKind: "operation", observedDeadlineAt: dueAt });
          dispatchIds.push(watchdog.reference.dispatchId);
        }
        dispatchIds.push(dispatch.reference.dispatchId);
      }
      return { kind: "prepared", workSet, groups, dispatchIds };
    });
  }

  /** Parent waits are durable Workflow waits; this command never acquires a SQL lease.
   * A group outcome usually takes the light wake. The locked settlement runs only
   * when no group is live, a deadline is due or a group is not yet covered. */
  async settleRenderRun(reference: ExecutionDispatchReference): Promise<RenderRunSettlement> {
    return await this.lightRenderRunWake(reference) ?? this.settleRenderRunLocked(reference);
  }

  /** Reports progress while groups are still live. It takes no Workspace, parent,
   * group or member lock and writes no WorkflowRun row: live children hold that
   * row shared, so an UPDATE here would queue every later child behind it. It
   * appends only the progress event, and only the Project row it orders events on.
   * Null hands the wake to the locked settlement. */
  private async lightRenderRunWake(reference: ExecutionDispatchReference): Promise<RenderRunSettlement | null> {
    const coverage = await this.renderRunCoverage(reference);
    if (!coverage?.covered || !coverage.groups.length) return null;
    const { run } = coverage;
    const [epoch] = await this.prisma.$queryRaw<Array<{ epoch: number }>>`SELECT "epoch" FROM "ExecutionEpoch" WHERE "id" = 1`;
    const ledger = (await readExecutionDispatch(this.prisma, reference.dispatchId))?.reference;
    if (epoch?.epoch !== reference.deploymentEpoch || !ledger || ledger.kind !== reference.kind || ledger.subject.kind !== reference.subject.kind ||
      ledger.subject.id !== reference.subject.id || ledger.deploymentEpoch !== reference.deploymentEpoch || ledger.generation !== reference.generation ||
      ledger.inputHash !== reference.inputHash) return null;
    const now = await this.databaseNow(this.prisma as unknown as TransactionClient);
    if (coverage.watchdogs.some(watchdog => watchdog.observedDeadlineAt <= now)) return null;
    if (!await this.prisma.project.findFirst({ where: { id: run.projectId, ...accessibleProjectWhere(now), workspace: { status: "active" } }, select: { id: true } })) return null;
    const counts = await renderGroupParentProgress(this.prisma, run.id);
    const reported = await this.transaction(async (tx) => {
      // The epoch first, as in `lockRenderRun`: the progress dispatch below joins
      // the current epoch, so a fence that moved since the read above ends here.
      const [fenced] = await tx.$queryRaw<Array<{ epoch: number }>>`SELECT "epoch" FROM "ExecutionEpoch" WHERE "id" = 1 FOR SHARE`;
      if (fenced?.epoch !== reference.deploymentEpoch) return false;
      // Events are ordered on the Project row. Holding it first orders this event
      // against the terminal one, so a late wake never reports a finished run as live.
      await tx.$queryRaw`SELECT "id" FROM "Project" WHERE "id" = ${run.projectId}::uuid FOR UPDATE`;
      // The access check again, as `lockRenderRun` makes it: a Project that expired or a
      // Workspace that closed while the counts were read goes to the locked settlement.
      const lockedAt = await this.databaseNow(tx);
      if (!await tx.project.findFirst({ where: { id: run.projectId, ...accessibleProjectWhere(lockedAt), workspace: { status: "active" } }, select: { id: true } })) return false;
      const current = await tx.workflowRun.findUnique({ where: { id: run.id }, select: { status: true, generation: true, deploymentEpoch: true, renderWorkSetGeneration: true } });
      if (current?.status !== "waiting" || current.generation !== run.generation || current.deploymentEpoch !== run.deploymentEpoch ||
        current.renderWorkSetGeneration !== run.renderWorkSetGeneration) return false;
      queueProjectProgressCatchup(tx, run.projectId);
      await this.appendRenderProgressEvent(tx, { workflowRunId: run.id, projectId: run.projectId, eventId: run.renderWorkSetGeneration, status: "waiting" }, counts);
      return true;
    });
    if (!reported) return null;
    const deadlines = coverage.watchdogs.map(watchdog => ({ reference: watchdog.row!.reference, observedDeadlineAt: watchdog.observedDeadlineAt }));
    return { kind: "settled", dispatchIds: [], wait: renderRunWait(reference, deadlines, now),
      outcome: { status: "pending", requested: run.requestedCount ?? 0, succeeded: counts.succeeded, failed: counts.failed, superseded: counts.superseded, followUpWorkflowRunId: null } };
  }

  private async settleRenderRunLocked(reference: ExecutionDispatchReference): Promise<RenderRunSettlement> {
    return this.transaction(async (tx) => {
      const state = await this.lockRenderRun(tx, reference);
      if (!state) return { kind: "superseded", dispatchIds: [] };
      queueProjectProgressCatchup(tx, state.run.projectId);
      if (state.run.status === "cancelled") return { kind: "superseded", dispatchIds: [] };
      if (!state.run.renderWorkSetGeneration || !state.run.renderWorkSetFrozenAt) return { kind: "not_prepared", dispatchIds: [] };
      const outcome = await this.settleRenderWorkSetWithinTransaction(tx, { workflowRunId: state.run.id, projectId: state.run.projectId,
        // Correlation for event dedupe only. It is never persisted as an execution attempt.
        eventId: state.run.renderWorkSetGeneration });
      const dispatchIds = outcome.followUpWorkflowRunId ? [(await this.dispatchRunWithinTransaction(tx, outcome.followUpWorkflowRunId)).reference.dispatchId] : [];
      if (outcome.status === "pending") {
        const groups = await tx.renderGroup.findMany({ where: { workflowRunId: state.run.id, status: { in: ["queued", "running"] } }, orderBy: { id: "asc" },
          select: { id: true, generation: true, deploymentEpoch: true, operationDeadlineAt: true } });
        if (!groups.length) throw new Error("render_parent_obligation_missing");
        // Admission, every retry and the restore redispatch commit the group's
        // watchdog, so this normally only reads them, and sends a pending delivery
        // again. A watchdog that is still missing is re-armed here at the group's
        // exact epoch and generation.
        const deadlines: { reference: ExecutionDispatchReference; observedDeadlineAt: Date }[] = [];
        for (const watchdog of (await renderGroupObligations(tx, groups)).watchdogs) {
          let row = watchdog.row;
          if (!row) {
            console.warn(JSON.stringify({ level: "error", message: "render_group_watchdog_missing", workflowRunId: state.run.id, groupId: watchdog.group.id, rearmed: Boolean(watchdog.driver) }));
            // Without its driver the group has no input hash to bind to; the next
            // wake's preparation re-registers both under these locks.
            if (!watchdog.driver) continue;
            const { group, observedDeadlineAt } = watchdog;
            row = { acknowledgedAt: null, reference: (await appendExecutionDispatch(tx, { deploymentEpoch: group.deploymentEpoch, generation: group.generation, kind: "operation_driver",
              subject: { kind: "render_group", id: group.id }, inputHash: watchdog.driver.reference.inputHash, dueAt: observedDeadlineAt, deadlineKind: "operation", observedDeadlineAt })).reference };
          }
          if (!row.acknowledgedAt) dispatchIds.push(row.reference.dispatchId);
          deadlines.push({ reference: row.reference, observedDeadlineAt: watchdog.observedDeadlineAt });
        }
        // Every live group may still be waiting for a slot. A group outcome wakes the
        // parent sooner; the recheck only keeps the wait bounded.
        return { kind: "settled", outcome, dispatchIds, wait: renderRunWait(reference, deadlines, await this.databaseNow(tx)) };
      }
      return { kind: "settled", outcome, dispatchIds };
    });
  }

  /** The `groups_progress` event for one set of counts and percent. The caller
   * holds the Project row that orders events (`lockRenderRun` or the light
   * wake), so the latest render event read here includes any child report that
   * landed while the counts were read. The counts are not in the public event,
   * so one that neither raises that percent nor changes its status appends
   * nothing. The dedupe key still drops an exact repeat. */
  private async appendRenderProgressEvent(tx: TransactionClient, ref: { workflowRunId: string; projectId: string; eventId: string; status: WorkflowStatus },
    counts: RenderProgressCounts) {
    const latest = await tx.workflowEvent.findFirst({ where: { projectId: ref.projectId, workflowRunId: ref.workflowRunId, stage: "clip_rendering" },
      orderBy: { seq: "desc" }, select: { progress: true, status: true } });
    if (latest && latest.progress >= counts.progress && latest.status === ref.status) return;
    return this.appendEvent(tx, { workflowRunId: ref.workflowRunId, projectId: ref.projectId, stage: "clip_rendering", attemptId: ref.eventId, status: ref.status,
      progress: counts.progress, errorCode: null, transition: `groups_progress:${counts.succeeded}:${counts.failed}:${counts.superseded}:${counts.progress}` });
  }

  private async settleRenderWorkSetWithinTransaction(tx: TransactionClient, ref: { workflowRunId: string; projectId: string; eventId: string }): Promise<RenderWorkSetOutcome> {
    const event = { workflowRunId: ref.workflowRunId, projectId: ref.projectId, stage: "clip_rendering" as const, attemptId: ref.eventId };
    const run = await tx.workflowRun.findUniqueOrThrow({ where: { id: ref.workflowRunId } });
    if (["completed", "partial", "failed"].includes(run.status) && run.requestedCount !== null && run.succeededCount !== null && run.failedCount !== null) {
      await recoverProjectNotificationDeliveries(tx,{projectId:ref.projectId,sourceId:ref.workflowRunId,outcomes:["clips_ready","no_clips","generation_failed"]});
      const followUp = await tx.workflowRun.findUnique({ where: { projectId_idempotencyKey: { projectId: ref.projectId, idempotencyKey: `drain-${ref.workflowRunId}` } }, select: { id: true } });
      return { status: run.status as "completed" | "partial" | "failed", requested: run.requestedCount, succeeded: run.succeededCount, failed: run.failedCount,
        superseded: Math.max(0, run.requestedCount - run.succeededCount - run.failedCount), followUpWorkflowRunId: followUp?.id ?? null };
    }
    const decision = await renderGroupParentSettlement(tx, ref.workflowRunId);
    if (!decision.eligible) {
      // This path holds the parent row exclusively already, so its write adds no wait.
      await tx.workflowRun.update({ where: { id: ref.workflowRunId }, data: { progress: decision.progress, succeededCount: decision.succeeded, failedCount: decision.failed } });
      await this.appendRenderProgressEvent(tx, { ...ref, status: run.status as WorkflowStatus }, decision);
      return { status: "pending", requested: run.requestedCount ?? 0, succeeded: decision.succeeded, failed: decision.failed, superseded: decision.superseded, followUpWorkflowRunId: null };
    }
    const members = await tx.renderGroupMember.findMany({ where: { workflowRunId: ref.workflowRunId, invalidatedAt: null }, select: { clipRenderId: true } });
    const variants = await tx.clipRender.findMany({ where: { id: { in: members.map(member => member.clipRenderId) }, workflowRunId: ref.workflowRunId }, select: { id: true, status: true, exportVariantId: true } });
    const terminal = await this.settleTerminalRenderLineage(tx, event, { requestedCount: decision.requested, variants, failureErrorCode: "render_work_set_failed" });
    // "Your clips are ready" is about the clips' own renders, not an export that rendered beside them.
    const tellPeople = decision.notify && variants.some(variant => variant.exportVariantId === null);
    await this.appendEvent(tx, { ...event, status: terminal.status, progress: 100, errorCode: terminal.errorCode, transition: `terminal:${terminal.status}`, notification: tellPeople ? terminal.notification : undefined });
    // Finished events first: they report this run's outcome, which the reset below
    // would hide by detaching the rows and moving each export's retryCount on.
    await this.emitFinishedOperations(tx, event);
    // A work set frozen with the Free-plan mark before an upgrade: its marked
    // outputs reset to pending here, and the late-work drain renders them clean.
    await clearProjectWatermarksWithinTransaction(tx, { projectId: ref.projectId, lineageRunId: ref.workflowRunId });
    const followUpWorkflowRunId = await this.admitLateRenderFollowUp(tx, event);
    return { status: terminal.status, requested: terminal.requested, succeeded: terminal.succeeded, failed: terminal.failed, superseded: terminal.superseded, followUpWorkflowRunId };
  }

  private async dubbingAggregate(db: TransactionClient | PrismaClient, attempt: WorkflowAttemptRef): Promise<WorkflowAggregateResult> {
    const [run, completed, failedCount] = await Promise.all([
      db.workflowRun.findUniqueOrThrow({ where: { id: attempt.workflowRunId }, select: { succeededCount: true } }),
      db.clipDub.count({
        where: {
          projectId: attempt.projectId,
          workflowRunId: attempt.workflowRunId,
          workflowAttemptId: attempt.attemptId,
          status: "completed",
        },
      }),
      db.clipDub.count({
        where: {
          projectId: attempt.projectId,
          workflowRunId: attempt.workflowRunId,
          workflowAttemptId: attempt.attemptId,
          status: { in: ["failed", "unknown"] },
        },
      }),
    ]);
    const succeededCount = (run.succeededCount ?? 0) + completed;
    return { requestedCount: succeededCount + failedCount, succeededCount, failedCount };
  }

  /** Typed native finalizers call this only after verifying their sealed output. */
  async completeExecutionWithinTransaction(tx: TransactionClient, ref: WorkflowExecutionReference, context: ExecutorMutationContext,
    aggregate: WorkflowAggregateResult | null = null): Promise<ExecutorMutationResult> {
    const { attempt } = await this.ownedExecution(tx, ref, context);
    if (aggregate) validateAggregate(aggregate);
    await this.executionOwner(context.owner).settleSuccessWithinTransaction(tx, attempt, aggregate ? terminalStatusForAggregate(aggregate) : "completed", aggregate);
    return this.executionWakes(tx, ref, context.reference.inputHash, false);
  }

  private async settleSuccessWithinTransaction(tx: TransactionClient, attempt: WorkflowAttemptRef,
    status: Extract<WorkflowStatus, "completed" | "partial" | "failed">, aggregate: WorkflowAggregateResult | null,
    admit?: (tx: TransactionClient) => Promise<{ exportId: string; clipId: string }>) {
      if (attempt.stage === "clip_rendering") {
        await this.lockAdmissionProject(tx, attempt.projectId);
        await this.fenceChildMutation(tx, attempt, "clip_rendering");
        throw new WorkflowAttemptLost(attempt);
      }
      const databaseNow = await this.databaseNow(tx);
      const won = await tx.workflowRun.updateMany({
        where: {
          ...this.ownedAttemptWhere(attempt, databaseNow),
        },
        data: {
          status,
          progress: 100,
          errorCode: status === "failed" ? "aggregate_failed" : null,
          leaseOwner: null,
          leaseExpiresAt: null,
          heartbeatAt: null,
          nextPollAt: null,
          requestedCount: aggregate?.requestedCount ?? null,
          succeededCount: aggregate?.succeededCount ?? null,
          failedCount: aggregate?.failedCount ?? null,
        },
      });
      if (won.count === 0) throw new WorkflowAttemptLost(attempt);
      const generationExport = await admit?.(tx);
      await this.appendEvent(tx, {
        projectId: attempt.projectId,
        workflowRunId: attempt.workflowRunId,
        attemptId: attempt.attemptId,
        stage: attempt.stage,
        status,
        progress: 100,
        errorCode: status === "failed" ? "aggregate_failed" : null,
        transition: `terminal:${status}`,
        ...(generationExport ? { generationExport } : {}),
      });
      await this.emitFinishedOperations(tx, attempt);
  }

  async failAttemptWithinTransaction(
    tx: TransactionClient,
    attempt: WorkflowAttemptRef,
    failure: WorkflowFailure,
    options: { expiredLeaseOnly?: boolean },
  ) {
    const databaseNow = await this.databaseNow(tx);
    if (attempt.stage === "clip_rendering") {
      await this.lockAdmissionProject(tx, attempt.projectId);
    }
    const run = await tx.workflowRun.findFirst({
      where: {
        id: attempt.workflowRunId,
        projectId: attempt.projectId,
        stage: attempt.stage,
        status: { in: ["running", "waiting"] },
        attemptId: attempt.attemptId,
      },
    });
    if (!run) throw new WorkflowAttemptLost(attempt);

    if (attempt.stage === "clip_rendering") {
      await tx.$queryRaw`SELECT "id" FROM "WorkflowRun" WHERE "id" = ${run.id}::uuid FOR UPDATE`;
      const now = await this.databaseNow(tx);
      const changed = await tx.workflowRun.updateMany({ where: options.expiredLeaseOnly
        ? { id: run.id, attemptId: attempt.attemptId, status: "running", leaseExpiresAt: { lte: now } }
        : this.ownedAttemptWhere(attempt, now),
        data: { status: "queued", attemptId: null, leaseOwner: null, leaseExpiresAt: null, heartbeatAt: null,
          nextAttemptAt: now, errorCode: null } });
      if (!changed.count) throw new WorkflowAttemptLost(attempt);
      await this.appendEvent(tx, { ...attempt, status: "queued", progress: run.progress, errorCode: null, transition: `coordinator_requeued:${attempt.attemptId}` });
      return;
    }
    const requeue =
      failure.disposition === "retryable" && run.attemptCount < WORKFLOW_MAX_ATTEMPTS;
    const status: WorkflowStatus = requeue ? "queued" : "failed";
    const errorCode = requeue
      ? null
      : failure.disposition === "retryable"
        ? WORKFLOW_RETRIES_EXHAUSTED_CODE
        : failure.code;
    const nextAttemptAt = requeue
      ? new Date(databaseNow.getTime() + retryBackoffMs(run.attemptCount, failure.retryAfterMs))
      : null;

    const won = await tx.workflowRun.updateMany({
      where: options.expiredLeaseOnly
        ? {
            id: run.id,
            projectId: attempt.projectId,
            stage: attempt.stage,
            attemptId: attempt.attemptId,
            status: "running",
            leaseExpiresAt: { lte: databaseNow },
          }
        : {
            ...this.ownedAttemptWhere(attempt, databaseNow),
            id: run.id,
          },
      data: {
        status,
        progress: requeue ? 0 : 100,
        errorCode,
        attemptId: requeue ? null : attempt.attemptId,
        leaseOwner: null,
        leaseExpiresAt: null,
        heartbeatAt: null,
        nextAttemptAt,
        nextPollAt: null,
        waitingSince: null,
      },
    });
    if (won.count === 0) throw new WorkflowAttemptLost(attempt);
      await this.settleAttemptChildren(tx, attempt, {
        requeue,
        errorCode: errorCode ?? failure.code,
      });
    let settledStatus: WorkflowStatus = status;
    let settledErrorCode = errorCode;
    if (attempt.stage === "dubbing") {
      const aggregate = await this.dubbingAggregate(tx, attempt);
      if (requeue) {
        await tx.workflowRun.update({ where: { id: run.id }, data: { succeededCount: aggregate.succeededCount } });
      } else {
        settledStatus = aggregate.requestedCount > 0 ? terminalStatusForAggregate(aggregate) : "failed";
        settledErrorCode = settledStatus === "failed" ? errorCode : null;
        await tx.workflowRun.update({ where: { id: run.id }, data: { ...aggregate, status: settledStatus, errorCode: settledErrorCode } });
      }
    }
    await this.appendEvent(tx, {
      projectId: attempt.projectId,
      workflowRunId: attempt.workflowRunId,
      attemptId: attempt.attemptId,
      stage: attempt.stage,
      status: settledStatus,
      progress: requeue ? 0 : 100,
      errorCode: settledErrorCode,
      transition: requeue
        ? `requeued:${run.attemptCount}`
        : `terminal:${settledStatus}`,
    });
    if (!requeue) await this.emitFinishedOperations(tx, attempt);
  }

  private async settleTerminalRenderLineage(
    tx: TransactionClient,
    attempt: Pick<WorkflowAttemptRef, "workflowRunId" | "projectId">,
    input: {
      requestedCount: number | null;
      variants: readonly RenderLineageVariant[];
      failureErrorCode: string;
      unfinishedErrorCode?: string;
    },
  ): Promise<RenderTerminalSettlement> {
    const requested = Math.max(
      input.requestedCount ?? input.variants.length,
      input.variants.length,
    );
    const succeeded = input.variants.filter(
      (variant) => variant.status === "completed",
    ).length;
    const failed = input.variants.length - succeeded;
    const superseded = Math.max(0, requested - input.variants.length);
    const status: RenderTerminalSettlement["status"] =
      succeeded > 0 && failed > 0
        ? "partial"
        : succeeded > 0 || failed === 0
          ? "completed"
          : "failed";
    const errorCode = status === "failed" ? input.failureErrorCode : null;
    const unfinishedErrorCode =
      errorCode ?? input.unfinishedErrorCode ?? "render_variant_interrupted";
    const unfinished = input.variants.filter(
      (variant) => variant.status === "pending" || variant.status === "rendering",
    );
    if (unfinished.length > 0) {
      await tx.clipRender.updateMany({
        where: { id: { in: unfinished.map((variant) => variant.id) } },
        data: {
          status: "failed",
          errorCode: unfinishedErrorCode,
          failureDisposition: "retryable",
          completedAt: new Date(),
        },
      });
    }
    const failedExportVariantIds = unfinished.flatMap((variant) =>
      variant.exportVariantId
        ? [variant.exportVariantId]
        : [],
    );
    if (failedExportVariantIds.length > 0) {
      await tx.clipExportVariant.updateMany({
        where: { id: { in: failedExportVariantIds } },
        data: {
          status: "failed",
          errorCode: unfinishedErrorCode,
          completedAt: new Date(),
        },
      });
      await syncClipExportAggregates(tx, failedExportVariantIds);
    }
    const settledFailureExportIds = input.variants.flatMap((variant) =>
      variant.status === "failed" && variant.exportVariantId ? [variant.exportVariantId] : [],
    );
    if (settledFailureExportIds.length > 0) {
      await tx.clipExportVariant.updateMany({
        where: { id: { in: settledFailureExportIds }, status: { in: ["pending", "rendering"] } },
        data: { status: "failed", completedAt: new Date() },
      });
      await syncClipExportAggregates(tx, settledFailureExportIds);
    }
    await tx.workflowRun.update({
      where: { id: attempt.workflowRunId },
      data: {
        status,
        progress: 100,
        errorCode,
        leaseOwner: null,
        leaseExpiresAt: null,
        heartbeatAt: null,
        nextAttemptAt: null,
        requestedCount: requested,
        succeededCount: succeeded,
        failedCount: failed,
      },
    });

    const supersededOnly = requested > 0 && input.variants.length === 0;
    const notification = supersededOnly
      ? undefined
      : {
          kind:
            status === "completed"
              ? ("clip_render.completed" as const)
              : status === "partial"
                ? ("clip_render.partial" as const)
                : ("clip_render.failed" as const),
          projectId: attempt.projectId,
          workflowRunId: attempt.workflowRunId,
          requested,
          succeeded,
          failed,
          superseded,
        };
    return {
      status,
      errorCode,
      requested,
      succeeded,
      failed,
      superseded,
      notification,
    };
  }

  private async admitLateRenderFollowUp(
    tx: TransactionClient,
    attempt: Pick<WorkflowAttemptRef, "workflowRunId" | "projectId">,
  ): Promise<string | null> {
    const lateVariant = await tx.clipRender.findFirst({
      where: {
        workflowRunId: null,
        status: "pending",
        clip: { projectId: attempt.projectId },
      },
      select: { id: true },
    });
    if (!lateVariant) return null;
    // An export's own run may be queued beside this one. It adopts every unassigned render when it freezes.
    const joinable = await this.joinableRenderRun(tx, attempt.projectId);
    if (joinable) {
      await this.dispatchRunWithinTransaction(tx, joinable.id);
      return joinable.id;
    }
    const followUp = await this.admitWithinTransaction(tx, {
      projectId: attempt.projectId,
      idempotencyKey: `drain-${attempt.workflowRunId}`,
      stage: "clip_rendering",
      contentPackId: null,
    });
    await this.dispatchRunWithinTransaction(tx, followUp.id);
    return followUp.id;
  }

  private async settleAttemptChildren(
    tx: TransactionClient,
    attempt: WorkflowAttemptRef,
    outcome: { requeue: boolean; errorCode: string },
  ) {
    if (attempt.stage === "dubbing") {
      await tx.clipDub.updateMany({
        where: {
          projectId: attempt.projectId,
          workflowRunId: attempt.workflowRunId,
          OR: [
            { workflowAttemptId: attempt.attemptId, status: { in: outcome.requeue ? ["processing", "failed"] : ["processing"] } },
            ...(!outcome.requeue ? [{ workflowAttemptId: null, status: "queued" as const }] : []),
          ],
        },
        data: outcome.requeue
          ? {
              status: "queued",
              workflowAttemptId: null,
              errorCode: null,
              startedAt: null,
              completedAt: null,
            }
          : {
              status: "failed",
              workflowAttemptId: attempt.attemptId,
              errorCode: outcome.errorCode,
              completedAt: new Date(),
            },
      });
      // A requeued dub keeps its reservation. Only this accepted run can
      // settle a known failure; an unknown paid outcome keeps its count.
      if (!outcome.requeue) {
        await releaseFailedDubUsage(tx, {
          projectId: attempt.projectId,
          workflowRunId: attempt.workflowRunId,
          attemptId: attempt.attemptId,
          reason: outcome.errorCode,
        });
      }
    }
    if (attempt.stage === "stt") {
      await tx.transcript.updateMany({
        where: {
          projectId: attempt.projectId,
          workflowAttemptId: attempt.attemptId,
        },
        data: outcome.requeue
          ? {
              status: "processing",
              workflowAttemptId: null,
              providerJobId: null,
              providerRequestId: null,
              providerSubmissionDeadlineAt: null,
              errorCode: null,
            }
          : {
              status: "failed",
              errorCode: outcome.errorCode,
              providerSubmissionDeadlineAt: null,
            },
      });
    }
  }
}


export function getWorkflowRunLifecycle() {
  return new WorkflowRunLifecycle();
}

