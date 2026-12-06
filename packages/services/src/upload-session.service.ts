import { saveUploadThumbnail, uploadThumbnailKey } from "./upload-thumbnail";
import { appendUploadSessionDispatch, UPLOAD_WORKSPACE_CLOSED_FAILURE_CODE } from "./upload-session-dispatch";
import { readServiceEnvironment, type ServiceEnvironment } from "./runtime-environment";
import { readExecutionAdmission, assertExecutionAdmissionOpen } from "./execution-admission";
import type { ActorScope } from "./actor-scope";
import { getIngestJobLifecycle } from "./ingest-job-lifecycle-runtime";
import { freezeIngestAcquisition } from "./ingest-acquisition";
import { getProcessingUsage } from "./processing-usage-runtime";
import {
  isProcessingUsageFailureCode,
  lockWorkspaceUsage,
  PROCESSING_USAGE_TRANSACTION,
} from "./processing-usage";
import { randomUUID } from "node:crypto";
import { Prisma, type UploadSession as PrismaUploadSession } from "@prisma/client";
import {
  contentPackSchema,
  parseStoredContentPack,
  discardUploadSessionSchema,
  finalizeUploadSessionSchema,
  MAX_UPLOAD_SIZE_BYTES,
  MAX_SINGLE_UPLOAD_SIZE_BYTES,
  MAX_UPLOAD_GRANT_TTL_SECONDS,
  SINGLE_PUT_CLEANUP_DELAY_MS,
  grantUploadPartsSchema,
  openUploadSessionSchema,
  readUploadSessionSchema,
  resolvePricingTier,
  uploadCompletionIntentSchema,
  uploadMimeTypes,
  acceptedRecipe,
  acceptedRecipeSchema,
  buildRecipeGenerationContext,
  sourceLanguageInputSchema,
  type FinishingSettings,
  type OpenUploadSessionInput as ValidatedOpenUploadSessionInput,
  type ReadUploadSessionInput as ValidatedReadUploadSessionInput,
  type DiscardUploadSessionInput as ValidatedDiscardUploadSessionInput,
  type FinalizeUploadSessionInput as ValidatedFinalizeUploadSessionInput,
  type GrantUploadPartsInput as ValidatedGrantUploadPartsInput,
} from "@narriflow/validators";
import { brandTemplateService } from "./brand-template.service";
import type { RecipeUse } from "./recipe.service";
import { registerUploadCallback, type CallbackRegistration } from "./completion-callback";
import { ensureUploadCallback, prepareUploadCallback } from "./completion-callback-runtime";
import type { IntegrationMutation } from "./operation-receipt";
import { brandProfileService } from "./brand-profile.service";
import { retentionAssignmentForNewProject } from "./project-retention.service";
import {
  ExpectedDomainFailureError,
  type ExpectedDomainFailureCatalog,
} from "./expected-domain-failure";
import {
  abortMultipartUpload,
  classifyR2StorageError,
  completeMultipartUpload,
  createMultipartUpload,
  deleteObject,
  headObject,
  InvalidMultipartUploadIdentityError,
  listExactKeyMultipartUploads,
  listUploadedParts,
  presignMultipartPartUrls,
  presignSingleUploadUrl,
  isExactMissingMultipartUploadError,
} from "./r2-storage";
import { workspaceService } from "./workspace.service";
import { emitUploadIntakeFinished } from "./operation-finished";
import { intakeContentPackData } from "./generation-finishing";
import { admitFirstPartyFinishing } from "./first-party-finishing";
import { admitMediaCleanupObligations } from "./media-cleanup";
import { requirePrisma } from "./require-prisma";

const MEBIBYTE = 1024 * 1024;
const GIBIBYTE = 1024 * MEBIBYTE;

export type UploadTransferKind = "single" | "multipart";
export type UploadSessionStatus =
  | "initiating"
  | "uploading"
  | "finalizing"
  | "reconciling"
  | "compensating"
  | "queued_for_ingest"
  | "aborted"
  | "expired"
  | "failed";

export interface UploadSessionConfig {
  readonly maximumSourceBytes: number;
  readonly smallFileThresholdBytes: number;
  readonly multipartPartSizeBytes: number;
  readonly multipartConcurrency: number;
  readonly maximumMultipartParts: number;
  readonly maximumGrantParts: number;
  readonly uploadGrantTtlSeconds: number;
  readonly sessionIdleMs: number;
  readonly sessionHardLifetimeMs: number;
  readonly reconciliationLeaseMs: number;
  readonly reconciliationOperationDeadlineMs: number;
  readonly reconciliationMaximumAttempts: number;
  readonly reconciliationProviderCallBudget: number;
  readonly reconciliationBackoffBaseMs: number;
  readonly reconciliationBackoffCeilingMs: number;
}

export function defaultUploadSessionConfig(
  overrides: Partial<UploadSessionConfig> = {},
): UploadSessionConfig {
  const config = {
    maximumSourceBytes: MAX_UPLOAD_SIZE_BYTES,
    smallFileThresholdBytes: 100 * MEBIBYTE,
    multipartPartSizeBytes: 16 * MEBIBYTE,
    multipartConcurrency: 4,
    maximumMultipartParts: 10_000,
    maximumGrantParts: 16,
    uploadGrantTtlSeconds: 15 * 60,
    sessionIdleMs: 24 * 60 * 60 * 1000,
    sessionHardLifetimeMs: 6 * 24 * 60 * 60 * 1000,
    reconciliationLeaseMs: 60_000,
    reconciliationOperationDeadlineMs: 10_000,
    reconciliationMaximumAttempts: 8,
    reconciliationProviderCallBudget: 20,
    reconciliationBackoffBaseMs: 5_000,
    reconciliationBackoffCeilingMs: 15 * 60 * 1_000,
    ...overrides,
  };

  for (const [name, value] of Object.entries(config)) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new Error(`Invalid Upload Session configuration: ${name}`);
    }
  }
  if (config.smallFileThresholdBytes > config.maximumSourceBytes) {
    throw new Error(
      "Invalid Upload Session configuration: smallFileThresholdBytes",
    );
  }
  if (config.uploadGrantTtlSeconds > MAX_UPLOAD_GRANT_TTL_SECONDS) {
    throw new Error("Invalid Upload Session configuration: uploadGrantTtlSeconds");
  }
  if (
    config.multipartPartSizeBytes < 5 * MEBIBYTE ||
    config.multipartPartSizeBytes > 5 * GIBIBYTE ||
    config.maximumMultipartParts > 10_000 ||
    config.maximumGrantParts > 16 ||
    config.multipartConcurrency > 16
  ) {
    throw new Error("Invalid Upload Session multipart configuration");
  }
  if (config.sessionIdleMs >= config.sessionHardLifetimeMs) {
    throw new Error("Invalid Upload Session configuration: sessionHardLifetimeMs");
  }
  if (
    config.reconciliationMaximumAttempts > 32 ||
    config.reconciliationProviderCallBudget > 64 ||
    config.reconciliationBackoffBaseMs > config.reconciliationBackoffCeilingMs ||
    config.reconciliationLeaseMs < config.reconciliationOperationDeadlineMs * 3
  ) {
    throw new Error("Invalid Upload Session reconciliation configuration");
  }
  return Object.freeze(config);
}

export interface UploadSessionRecord {
  id: string;
  workspaceId: string;
  actorUserId: string;
  clientIdempotencyKey: string;
  immutableInputFingerprint: string;
  preallocatedProjectId: string;
  title: string;
  fileName: string;
  fileSizeBytes: number;
  contentType: string;
  browserFingerprint: string;
  brandTemplateId: string | null;
  brandSnapshot: unknown;
  brandProfileId: string | null;
  brandProfileSnapshot: unknown;
  generation: unknown;
  transferKind: UploadTransferKind;
  partSizeBytes: number | null;
  partCount: number;
  storageKey: string;
  providerUploadId: string | null;
  admissionAttemptId: string | null;
  admissionClaimExpiresAt: Date | null;
  admissionPreparedAt: Date | null;
  completionParts: Array<{ partNumber: number; etag: string }> | null;
  completionIntentMalformed: boolean;
  queuedJobId: string | null;
  failureCode: string | null;
  cleanupRetryAt: Date | null;
  reconcileAt: Date | null;
  reconciliationAttemptId: string | null;
  reconciliationLeaseExpiresAt: Date | null;
  reconciliationAttemptCount: number;
  status: UploadSessionStatus;
  expiresAt: Date;
  hardExpiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface UploadSessionPersistence {
  findByClientKey(input: {
    workspaceId: string;
    clientIdempotencyKey: string;
  }): Promise<UploadSessionRecord | null>;
  /** Creates the durable session. With `usage`, the same transaction admits
   * the intake's Processing Usage Reservation and may throw its typed refusal. */
  reserve(
    record: UploadSessionRecord,
    usage?: { declaredSeconds: number | null },
  ): Promise<{
    created: boolean;
    session: UploadSessionRecord;
  }>;
  claimAdmission(input: {
    executionEpoch?:number;
    sessionId: string;
    admissionAttemptId: string;
    claimExpiresAt: Date;
    updatedAt: Date;
  }): Promise<{ claimed: boolean; session: UploadSessionRecord }>;
  prepareAdmission(input: {
    executionEpoch?:number;
    sessionId: string;
    admissionAttemptId: string;
    brandTemplateId: string | null;
    brandSnapshot: unknown;
    brandProfileId: string | null;
    brandProfileSnapshot: unknown;
    updatedAt: Date;
  }): Promise<UploadSessionRecord>;
  waitForAdmission(sessionId: string): Promise<UploadSessionRecord>;
  bindMultipartProvider(input: {
    executionEpoch?:number;
    sessionId: string;
    admissionAttemptId: string;
    providerUploadId: string;
    updatedAt: Date;
  }): Promise<UploadSessionRecord>;
  markSingleReady(input: {
    executionEpoch?:number;
    sessionId: string;
    admissionAttemptId: string;
    updatedAt: Date;
  }): Promise<UploadSessionRecord>;
  releaseAdmissionClaim(input: {
    executionEpoch?:number;
    sessionId: string;
    admissionAttemptId: string;
    updatedAt: Date;
  }): Promise<void>;
  findByIdForWorkspace(input: {
    sessionId: string;
    workspaceId: string;
  }): Promise<UploadSessionRecord | null>;
  renewTransferActivity(input: {
    sessionId: string;
    expiresAt: Date;
    updatedAt: Date;
  }): Promise<UploadSessionRecord>;
  expireTransfer(input: {
    executionEpoch?:number;
    sessionId: string;
    expiredAt: Date;
  }): Promise<UploadSessionRecord>;
  /** Stores the durable finalization intent. A Completion Callback, when
   * given, is registered in the same transaction as a successful claim. */
  beginFinalization(input: {
    executionEpoch?:number;
    sessionId: string;
    parts: Array<{ partNumber: number; etag: string }>;
    reconcileAt: Date;
    updatedAt: Date;
    callback?: CallbackRegistration;
  }): Promise<{ claimed: boolean; session: UploadSessionRecord }>;
  /** Registers the upload intake's callback for a session whose finalization
   * was already accepted. Idempotent; another URL is a conflict. */
  registerUploadCallback(input: {
    sessionId: string;
    workspaceId: string;
    callback: CallbackRegistration;
  }): Promise<void>;
  /** Replays an accepted handoff and collects its current initial obligation,
   * without repeating storage verification or admitting another Ingest Job. */
  replayHandoff(input: {
    executionEpoch?: number;
    sessionId: string;
    workspaceId: string;
    actorUserId: string;
  }): Promise<UploadSessionRecord>;
  handoff(input: {
    executionEpoch?:number;
    sessionId: string;
    queuedJobId: string;
    verifiedSizeBytes: number;
    verifiedContentType: string;
    verifiedEtag: string | null;
    reconciliationAttemptId?: string;
    updatedAt: Date;
  }): Promise<UploadSessionRecord>;
  recordFailure(input: {
    executionEpoch?:number;
    sessionId: string;
    admissionAttemptId?: string;
    status: "compensating" | "failed";
    failureCode: string;
    cleanupRetryAt?: Date | null;
    updatedAt: Date;
  }): Promise<UploadSessionRecord>;
  recordCleanupRetry(input: {
    executionEpoch?:number;
    sessionId: string;
    failureCode: string | null;
    cleanupRetryAt: Date | null;
    reconciliationAttemptId?: string;
    updatedAt: Date;
  }): Promise<UploadSessionRecord>;
  markReconciling(input: {
    executionEpoch?:number;
    sessionId: string;
    failureCode: string;
    reconcileAt: Date;
    reconciliationAttemptId?: string;
    updatedAt: Date;
  }): Promise<UploadSessionRecord>;
  readDueReconciliation(input: { sessionId: string; now: Date }): Promise<UploadSessionRecord | null>;
  claimReconciliation(input: {
    executionEpoch?:number;
    sessionId: string;
    reconciliationAttemptId: string;
    leaseExpiresAt: Date;
    updatedAt: Date;
  }): Promise<{ claimed: boolean; session: UploadSessionRecord }>;
  renewReconciliationClaim(input: {
    executionEpoch?:number;
    sessionId: string;
    reconciliationAttemptId: string;
    leaseExpiresAt: Date;
    updatedAt: Date;
  }): Promise<UploadSessionRecord>;
  beginDiscard(input: {
    executionEpoch?:number;
    sessionId: string;
    reconciliationAttemptId: string;
    leaseExpiresAt: Date;
    updatedAt: Date;
  }): Promise<{ claimed: boolean; session: UploadSessionRecord }>;
  releaseReconciliation(input: {
    executionEpoch?:number;
    sessionId: string;
    reconciliationAttemptId: string;
    updatedAt: Date;
  }): Promise<UploadSessionRecord>;
  beginCompensation(input: {
    executionEpoch?:number;
    sessionId: string;
    reconciliationAttemptId: string;
    failureCode: string;
    updatedAt: Date;
  }): Promise<UploadSessionRecord>;
  settleTerminal(input: {
    executionEpoch?:number;
    sessionId: string;
    reconciliationAttemptId: string;
    status: "expired" | "aborted" | "failed";
    failureCode: string;
    updatedAt: Date;
  }): Promise<UploadSessionRecord>;
  /** A compensating session keeps the failure code it is compensating for. */
  deferReconciliation(input: {
    executionEpoch?:number;
    sessionId: string;
    reconciliationAttemptId: string;
    failureCode: string;
    reconcileAt: Date;
    updatedAt: Date;
  }): Promise<UploadSessionRecord>;
}

export interface UploadSessionStorage {
  grantSinglePut(input: {
    storageKey: string;
    contentType: string;
    expiresInSeconds: number;
  }): Promise<{ url: string }>;
  createMultipart(input: {
    storageKey: string;
    contentType: string;
    metadata: Record<string, string>;
    signal?: AbortSignal;
  }): Promise<{ providerUploadId: string }>;
  grantMultipartParts(input: {
    storageKey: string;
    providerUploadId: string;
    partNumbers: number[];
    expiresInSeconds: number;
  }): Promise<Array<{ partNumber: number; url: string }>>;
  completeMultipart(input: {
    storageKey: string;
    providerUploadId: string;
    parts: Array<{ partNumber: number; etag: string }>;
    signal?: AbortSignal;
  }): Promise<void>;
  listMultipartParts(input: {
    storageKey: string;
    providerUploadId: string;
    signal?: AbortSignal;
    onProviderCall?: () => void;
  }): Promise<Array<{ partNumber: number; etag: string }>>;
  headExactObject(storageKey: string, signal?: AbortSignal): Promise<{
    sizeBytes: number;
    contentType: string | null;
    etag?: string | null;
  }>;
  headExactObjectIfExists(storageKey: string, signal?: AbortSignal): Promise<{
    sizeBytes: number;
    contentType: string | null;
    etag?: string | null;
  } | null>;
  listExactKeyMultipartUploads(
    storageKey: string,
    signal?: AbortSignal,
    onProviderCall?: () => void,
  ): Promise<
    Array<{ providerUploadId: string; initiatedAt: Date | null }>
  >;
  abortMultipart(input: {
    storageKey: string;
    providerUploadId: string;
    signal?: AbortSignal;
  }): Promise<void>;
  deleteExactObject(storageKey: string, signal?: AbortSignal): Promise<void>;
}

export interface UploadSessionAdmission {
  resolveBrand(input: {
    workspaceId: string;
    actorUserId: string;
    brandTemplateId: string | null;
    brandProfileId: string | null;
    useDefaultBrandProfile?: boolean;
  }): Promise<{
    templateId: string | null;
    snapshot: unknown;
    profileId: string | null;
    profileSnapshot: unknown;
  } | null>;
}

export interface UploadSessionModuleDependencies {
  config: UploadSessionConfig;
  persistence: UploadSessionPersistence;
  storage: UploadSessionStorage;
  admission: UploadSessionAdmission;
  now(): Date;
  createId(): string;
  random?(): number;
  diagnose?(event: UploadSessionDiagnosticEvent): void;
}

export interface UploadSessionDiagnosticEvent {
  phase:
    | "reservation"
    | "provider_creation"
    | "provider_bind"
    | "adoption"
    | "duplicate_abort"
    | "compensation"
    | "reconciliation";
  disposition: "started" | "succeeded" | "failed";
  sessionId: string;
  state?: UploadSessionStatus;
  providerOperation?: "head" | "complete" | "abort" | "delete" | "list";
  providerCallCount?: number;
  failureCode?: string;
  declaredAbandonedBytes?: number;
  declaredAbandonedAgeMs?: number;
  durationMs?: number;
  nextRetryAt?: string;
  takeover?: boolean;
  replay?: boolean;
}

export function uploadSessionDiagnosticRecord(
  event: UploadSessionDiagnosticEvent,
) {
  return {
    level: event.disposition === "failed" ? "warn" : "info",
    message: "upload_session_transition",
    uploadSessionId: event.sessionId,
    phase: event.phase,
    disposition: event.disposition,
    ...(event.state === undefined ? {} : { state: event.state }),
    ...(event.providerOperation === undefined
      ? {}
      : { providerOperation: event.providerOperation }),
    ...(event.providerCallCount === undefined
      ? {}
      : { providerCallCount: event.providerCallCount }),
    ...(event.failureCode === undefined
      ? {}
      : { failureCode: event.failureCode }),
    ...(event.declaredAbandonedBytes === undefined
      ? {}
      : { declaredAbandonedBytes: event.declaredAbandonedBytes }),
    ...(event.declaredAbandonedAgeMs === undefined
      ? {}
      : { declaredAbandonedAgeMs: event.declaredAbandonedAgeMs }),
    ...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
    ...(event.nextRetryAt === undefined
      ? {}
      : { nextRetryAt: event.nextRetryAt }),
    ...(event.takeover === undefined ? {} : { takeover: event.takeover }),
    ...(event.replay === undefined ? {} : { replay: event.replay }),
  } as const;
}

export interface OpenUploadSessionInput {
  /** Frozen intake preference; omitted means ordinary completion notifications. */
  notifyOnComplete?: boolean;
  actorUserId: string;
  workspaceId: string;
  clientIdempotencyKey: string;
  title: string;
  source: {
    fileName: string;
    sizeBytes: number;
    contentType: string;
    browserFingerprint: string;
  };
  brandTemplateId: string | null;
  brandProfileId: string | null;
  /** An assistant omitted the Brand Profile: admission applies the Workspace
   * default once. The requested input, not the resolved default, is fingerprinted. */
  useDefaultBrandProfile?: boolean;
  generation: unknown;
  /** An integration named a Recipe instead of sending settings. Admission reads
   * it once, after the replay lookup, and freezes its settings onto the
   * session. The Recipe's ID is fingerprinted, never its revision. */
  recipe?: RecipeUse;
  /** Acceptance checks for a new session only: run after the replay lookup
   * finds none and before anything is reserved. A resumed session keeps what
   * it was opened with. Not part of the fingerprint. */
  admitNew?: () => Promise<void>;
  /** Browser media metadata; reserved at admission, never trusted to settle. */
  declaredDurationSeconds?: number | null;
  transfer?: "auto" | "single";
}

export interface ReadUploadSessionInput {
  actorUserId: string;
  workspaceId: string;
  clientIdempotencyKey: string;
  sessionId: string | null;
  browserFingerprint: string;
}

export interface DiscardUploadSessionInput {
  actorUserId: string;
  workspaceId: string;
  sessionId: string;
}

export type DiscardUploadSessionOutcome =
  | { outcome: "discarded"; sessionId: string }
  | {
      outcome: "compensating";
      sessionId: string;
      retryAfterSeconds: number;
    };

export type OpenUploadSessionOutcome =
  | {
      outcome: "queued_for_ingest";
      sessionId: string;
      projectId: string;
      queuedJobId: string;
    }
  | {
      outcome: "reconciling";
      sessionId: string;
      projectId: string;
      retryAfterSeconds: number;
    }
  | {
      outcome: "uploading";
      sessionId: string;
      projectId: string;
      expiresAt: string;
      transfer:
    | {
        kind: "single";
        contentType: string;
        grant: { url: string; contentType: string };
      }
    | {
        kind: "multipart";
        partSizeBytes: number;
        partCount: number;
        concurrency: number;
        grants: Array<{ partNumber: number; url: string }>;
        grantExpiresAt: string;
        completedParts: Array<{ partNumber: number; etag: string }>;
        };
    };

export type ReadUploadSessionOutcome =
  | OpenUploadSessionOutcome
  | {
      outcome: "terminal";
      sessionId: string;
      state: "aborted" | "expired" | "failed";
      failureCode: string | null;
      freshUploadAllowed: boolean;
    };

export interface FinalizeUploadSessionInput {
  actorUserId: string;
  workspaceId: string;
  sessionId: string;
  parts: Array<{ partNumber: number; etag: string }>;
  /** Completion Callback for the upload intake this finalize starts. */
  callback?: CallbackRegistration;
}

export interface GrantUploadPartsInput {
  actorUserId: string;
  workspaceId: string;
  sessionId: string;
  partNumbers: number[];
}

export type GrantUploadPartsOutcome = {
  outcome: "granted";
  sessionId: string;
  expiresAt: string;
  grants: Array<{ partNumber: number; url: string }>;
};

export type QueuedUploadHandoffOutcome = {
  outcome: "queued_for_ingest";
  sessionId: string;
  projectId: string;
  queuedJobId: string;
};

export type FinalizeUploadSessionOutcome =
  | QueuedUploadHandoffOutcome
  | {
      outcome: "reconciling";
      sessionId: string;
      retryAfterSeconds: number;
    };

export { UPLOAD_WORKSPACE_CLOSED_FAILURE_CODE };
/** The hand-off's one status test: a closed Workspace gets no Project. */
export function isClosedWorkspaceHandoff(workspace: { status: string }): boolean {
  return workspace.status === "closed";
}

const uploadSessionFailureCatalog = {
  upload_session_idempotency_conflict: "conflict",
  upload_session_not_found: "missing",
  upload_session_invalid_state: "conflict",
  upload_session_integrity_failed: "unprocessable",
  multipart_required: "unprocessable",
} as const satisfies ExpectedDomainFailureCatalog<string>;

export type UploadSessionFailureCode = keyof typeof uploadSessionFailureCatalog;

export class MultipartRequiredError extends ExpectedDomainFailureError<"multipart_required"> {
  constructor() {
    super({ code: "multipart_required", kind: uploadSessionFailureCatalog.multipart_required,
      message: "Files larger than 5 GiB require multipart upload. Use the auto transfer plan." });
    this.name = "MultipartRequiredError";
  }
}

export class UploadSessionIdempotencyConflictError extends ExpectedDomainFailureError<"upload_session_idempotency_conflict"> {
  constructor() {
    const code = "upload_session_idempotency_conflict" satisfies UploadSessionFailureCode;
    super({ code, kind: uploadSessionFailureCatalog[code], message: "This upload key is already bound to different upload settings." });
    this.name = "UploadSessionIdempotencyConflictError";
  }
}

export class UploadSessionNotFoundError extends ExpectedDomainFailureError<"upload_session_not_found"> {
  constructor() {
    const code = "upload_session_not_found" satisfies UploadSessionFailureCode;
    super({ code, kind: uploadSessionFailureCatalog[code], message: "Upload Session not found." });
    this.name = "UploadSessionNotFoundError";
  }
}

export class UploadSessionInvalidStateError extends ExpectedDomainFailureError<"upload_session_invalid_state"> {
  constructor(message = "The Upload Session cannot accept that operation.") {
    const code = "upload_session_invalid_state" satisfies UploadSessionFailureCode;
    super({ code, kind: uploadSessionFailureCatalog[code], message });
    this.name = "UploadSessionInvalidStateError";
  }
}

export class UploadSessionIntegrityError extends ExpectedDomainFailureError<"upload_session_integrity_failed"> {
  constructor(message: string) {
    const code = "upload_session_integrity_failed" satisfies UploadSessionFailureCode;
    super({ code, kind: uploadSessionFailureCatalog[code], message });
    this.name = "UploadSessionIntegrityError";
  }
}

export class UploadSessionStorageProbeError extends Error {
  constructor(
    readonly disposition:
      | "missing"
      | "access_denied"
      | "invalid_metadata"
      | "unavailable",
  ) {
    super(`Upload Session storage probe ${disposition}`);
    this.name = "UploadSessionStorageProbeError";
  }
}

export class UploadSessionAdmissionClaimLostError extends Error {
  constructor() {
    super("Upload Session admission claim was superseded.");
    this.name = "UploadSessionAdmissionClaimLostError";
  }
}

export class UploadSessionReconciliationClaimLostError extends Error {
  constructor() {
    super("Upload Session reconciliation claim was superseded.");
    this.name = "UploadSessionReconciliationClaimLostError";
  }
}

class UploadSessionProviderIdentityError extends Error {
  constructor() {
    super("Storage provider returned a malformed upload identity.");
    this.name = "UploadSessionProviderIdentityError";
  }
}

function assertOpaqueProviderIdentity(value: string) {
  if (!value || value.length > 2_048) {
    throw new UploadSessionProviderIdentityError();
  }
  return value;
}

function sanitizeFileName(fileName: string) {
  return (
    fileName
      .trim()
      .replace(/[^a-zA-Z0-9._-]/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 120) || "source.bin"
  );
}

function immutableInputFingerprint(input: OpenUploadSessionInput) {
  return JSON.stringify({
    title: input.title,
    source: input.source,
    brandTemplateId: input.brandTemplateId,
    ...(input.recipe
      ? { recipeId: input.recipe.id }
      : {
          brandProfileId: input.brandProfileId,
          useDefaultBrandProfile: input.useDefaultBrandProfile || undefined,
          generation: input.generation,
        }),
    notifyOnComplete: input.notifyOnComplete === false ? false : undefined,
    declaredDurationSeconds: input.declaredDurationSeconds ?? undefined,
    transfer: input.transfer === "single" ? "single" : undefined,
  });
}

function terminalFreshUploadAllowed(session: UploadSessionRecord) {
  if (session.status === "aborted" || session.status === "expired") return true;
  if (session.status !== "failed") return false;
  switch (session.failureCode) {
    case "credits_exhausted":
    case "upload_too_long":
    case "workspace_processing_capacity_reached":
    case "upload_admission_failed":
    case "unsupported_media_type":
    case "provider_creation_failed":
    case "upload_object_size_mismatch":
    case "upload_object_content_type_mismatch":
    case "upload_object_missing":
    case "multipart_upload_missing":
    case "multipart_completion_bucket_missing":
    case "upload_cleanup_bucket_missing":
      return true;
    case "completion_intent_malformed":
    case "multipart_completion_invalid_parts":
      return (
        session.transferKind === "multipart" &&
        Boolean(session.providerUploadId)
      );
    default:
      return false;
  }
}

export function planUploadTransfer(
  sizeBytes: number,
  config: UploadSessionConfig,
  transfer: "auto" | "single" = "auto",
): {
  kind: UploadTransferKind;
  partSizeBytes: number | null;
  partCount: number;
} {
  if (
    !Number.isSafeInteger(sizeBytes) ||
    sizeBytes < 1 ||
    sizeBytes > config.maximumSourceBytes
  ) {
    throw new Error("Unsupported upload source size");
  }
  if (transfer === "single" && sizeBytes > MAX_SINGLE_UPLOAD_SIZE_BYTES) throw new MultipartRequiredError();
  if (transfer === "single" || sizeBytes <= Math.min(config.smallFileThresholdBytes, MAX_SINGLE_UPLOAD_SIZE_BYTES)) {
    return { kind: "single", partSizeBytes: null, partCount: 1 };
  }
  const partSizeBytes = Math.max(
    config.multipartPartSizeBytes,
    Math.ceil(sizeBytes / config.maximumMultipartParts),
  );
  const partCount = Math.ceil(sizeBytes / partSizeBytes);
  if (partCount > config.maximumMultipartParts) {
    throw new Error("Upload source exceeds multipart provider limits");
  }
  return { kind: "multipart", partSizeBytes, partCount };
}

function normalizeCompletionParts(
  parts: Array<{ partNumber: number; etag: string }>,
  expectedPartCount: number,
) {
  if (parts.length !== expectedPartCount) return null;
  const normalized = new Map<number, string>();
  for (const part of parts) {
    if (
      !Number.isInteger(part.partNumber) ||
      part.partNumber < 1 ||
      part.partNumber > expectedPartCount ||
      typeof part.etag !== "string" ||
      part.etag.trim().length === 0 ||
      normalized.has(part.partNumber)
    ) {
      return null;
    }
    normalized.set(part.partNumber, part.etag);
  }
  return Array.from(normalized, ([partNumber, etag]) => ({
    partNumber,
    etag,
  })).sort((left, right) => left.partNumber - right.partNumber);
}

function normalizeProviderPartInventory(
  parts: Array<{ partNumber: number; etag: string }>,
  expectedPartCount: number,
) {
  const normalized = new Map<number, string>();
  for (const part of parts) {
    if (
      !Number.isInteger(part.partNumber) ||
      part.partNumber < 1 ||
      part.partNumber > expectedPartCount ||
      typeof part.etag !== "string" ||
      part.etag.trim().length === 0 ||
      normalized.has(part.partNumber)
    ) {
      throw new UploadSessionIntegrityError(
        "Stored multipart inventory does not match the Upload Session.",
      );
    }
    normalized.set(part.partNumber, part.etag);
  }
  return Array.from(normalized, ([partNumber, etag]) => ({
    partNumber,
    etag,
  })).sort((left, right) => left.partNumber - right.partNumber);
}

function normalizeUploadContentType(value: string | null) {
  if (!value) return null;
  const base = value.split(";", 1)[0]!.trim().toLowerCase();
  const normalized = base === "audio/x-wav" ? "audio/wav" : base;
  return uploadMimeTypes.includes(
    normalized as (typeof uploadMimeTypes)[number],
  )
    ? normalized
    : null;
}

function isAmbiguousProviderFailure(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const candidate = error as {
    name?: unknown;
    code?: unknown;
    $metadata?: { httpStatusCode?: unknown };
  };
  const identity = [candidate.name, candidate.code]
    .filter((value): value is string => typeof value === "string")
    .join(" ");
  const status = candidate.$metadata?.httpStatusCode;
  return (
    /timeout|timedout|network|connection|socket|requesttimeout/i.test(identity) ||
    (typeof status === "number" && (status === 408 || status === 429 || status >= 500))
  );
}

export function createUploadSessionModule(
  dependencies: UploadSessionModuleDependencies,
) {
  type ResolvedBrand = Awaited<
    ReturnType<UploadSessionAdmission["resolveBrand"]>
  >;
  const admissionPreflights = new Map<string, Promise<ResolvedBrand>>();
  const preflightInitialAdmission = (input: OpenUploadSessionInput) => {
    const key = `${input.workspaceId}:${input.clientIdempotencyKey}`;
    const existing = admissionPreflights.get(key);
    if (existing) return existing;
    const preflight = (async () => {
      return dependencies.admission.resolveBrand({
        workspaceId: input.workspaceId,
        actorUserId: input.actorUserId,
        brandTemplateId: input.brandTemplateId,
        brandProfileId: input.brandProfileId,
        useDefaultBrandProfile: input.useDefaultBrandProfile,
      });
    })();
    admissionPreflights.set(key, preflight);
    const release = () => {
      if (admissionPreflights.get(key) === preflight) {
        admissionPreflights.delete(key);
      }
    };
    void preflight.then(release, release);
    return preflight;
  };
  const diagnose = (
    sessionId: string,
    phase: Parameters<NonNullable<typeof dependencies.diagnose>>[0]["phase"],
    disposition: Parameters<
      NonNullable<typeof dependencies.diagnose>
    >[0]["disposition"],
    context: Omit<
      Parameters<NonNullable<typeof dependencies.diagnose>>[0],
      "sessionId" | "phase" | "disposition"
    > = {},
  ) => dependencies.diagnose?.({ sessionId, phase, disposition, ...context });

  const withReconciliationDeadline = async <Result>(
    operation: (signal?: AbortSignal) => Promise<Result>,
    timeoutMs = dependencies.config.reconciliationOperationDeadlineMs,
  ) => {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    try {
      return await Promise.race([
        operation(controller.signal),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => {
            controller.abort();
            const error = new Error("Upload Session provider operation timed out");
            error.name = "TimeoutError";
            reject(error);
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  };

  const reconciliationRetryDelayMs = (attemptCount: number) => {
    const exponential = Math.min(
      dependencies.config.reconciliationBackoffCeilingMs,
      dependencies.config.reconciliationBackoffBaseMs *
        2 ** Math.max(0, attemptCount - 1),
    );
    return Math.max(
      1,
      Math.min(
        dependencies.config.reconciliationBackoffCeilingMs,
        Math.floor(
          exponential * (0.5 + (dependencies.random?.() ?? Math.random())),
        ),
      ),
    );
  };

  const markInlineReconciliation = async (
    session: UploadSessionRecord,
    failureCode: string,
  ): Promise<FinalizeUploadSessionOutcome> => {
    try {
      await dependencies.persistence.markReconciling({
        sessionId: session.id,
        failureCode,
        reconcileAt: new Date(dependencies.now().getTime() + 5_000),
        updatedAt: dependencies.now(),
      });
    } catch (error) {
      if (error instanceof UploadSessionReconciliationClaimLostError) {
        return settledInlineWinner(session);
      }
      throw error;
    }
    return {
      outcome: "reconciling",
      sessionId: session.id,
      retryAfterSeconds: 5,
    };
  };

  const settledInlineWinner = async (
    session: UploadSessionRecord,
  ): Promise<FinalizeUploadSessionOutcome> => {
    const latest = await dependencies.persistence.findByIdForWorkspace({
      sessionId: session.id,
      workspaceId: session.workspaceId,
    });
    if (!latest) throw new UploadSessionNotFoundError();
    return settledFinalizationOutcome(latest);
  };

  const failInlineFinalization = async (
    session: UploadSessionRecord,
    failureCode: string,
    message: string,
  ): Promise<FinalizeUploadSessionOutcome> => {
    try {
      await dependencies.persistence.recordFailure({
        sessionId: session.id,
        status: "failed",
        failureCode,
        updatedAt: dependencies.now(),
      });
    } catch (error) {
      if (error instanceof UploadSessionReconciliationClaimLostError) {
        return settledInlineWinner(session);
      }
      throw error;
    }
    throw new UploadSessionIntegrityError(message);
  };

  const compensateInlineMultipartFailure = async (
    session: UploadSessionRecord,
    failureCode: string,
    message: string,
  ): Promise<FinalizeUploadSessionOutcome> => {
    try {
      await dependencies.persistence.recordFailure({
        sessionId: session.id,
        status: "compensating",
        failureCode,
        updatedAt: dependencies.now(),
      });
      await withReconciliationDeadline((signal) =>
        dependencies.storage.abortMultipart({
          storageKey: session.storageKey,
          providerUploadId: session.providerUploadId!,
          signal,
        }),
      );
      await dependencies.persistence.recordFailure({
        sessionId: session.id,
        status: "failed",
        failureCode,
        cleanupRetryAt: null,
        updatedAt: dependencies.now(),
      });
    } catch (error) {
      if (error instanceof UploadSessionReconciliationClaimLostError) {
        return settledInlineWinner(session);
      }
      try {
        await dependencies.persistence.recordFailure({
          sessionId: session.id,
          status: "compensating",
          failureCode,
          cleanupRetryAt: new Date(dependencies.now().getTime() + 60_000),
          updatedAt: dependencies.now(),
        });
      } catch (settlementError) {
        if (
          settlementError instanceof UploadSessionReconciliationClaimLostError
        ) {
          return settledInlineWinner(session);
        }
        throw settlementError;
      }
    }
    throw new UploadSessionIntegrityError(message);
  };

  const handoffInline = async (
    session: UploadSessionRecord,
    object: { sizeBytes: number; contentType: string | null; etag?: string | null },
  ) => {
    try {
      return await handoffVerifiedObject(
        session,
        object,
        undefined,
        (operation) => withReconciliationDeadline(operation),
      );
    } catch (error) {
      if (error instanceof UploadSessionIntegrityError) throw error;
      if (error instanceof UploadSessionReconciliationClaimLostError) {
        return settledInlineWinner(session);
      }
      return markInlineReconciliation(session, "upload_handoff_ambiguous");
    }
  };

  const admissionAttemptIdFor = (session: UploadSessionRecord) => {
    if (!session.admissionAttemptId) {
      throw new UploadSessionAdmissionClaimLostError();
    }
    return session.admissionAttemptId;
  };

  async function failMalformedProviderIdentity(
    session: UploadSessionRecord,
    admissionAttemptId: string,
  ) {
    await dependencies.persistence.recordFailure({
      sessionId: session.id,
      admissionAttemptId,
      status: "failed",
      failureCode: "provider_identity_invalid",
      updatedAt: dependencies.now(),
    });
    diagnose(session.id, "provider_creation", "failed");
  }

  async function compensateObject(
    session: UploadSessionRecord,
    failureCode: string,
    runProviderOperation?: <Result>(
      operation: (signal?: AbortSignal) => Promise<Result>,
    ) => Promise<Result>,
  ) {
    diagnose(session.id, "compensation", "started");
    await dependencies.persistence.recordFailure({
      sessionId: session.id,
      status: "compensating",
      failureCode,
      updatedAt: dependencies.now(),
    });
    try {
      if (runProviderOperation) {
        await runProviderOperation((signal) =>
          dependencies.storage.deleteExactObject(session.storageKey, signal),
        );
      } else {
        await dependencies.storage.deleteExactObject(session.storageKey);
      }
      await dependencies.persistence.recordFailure({
        sessionId: session.id,
        status: "failed",
        failureCode,
        cleanupRetryAt: null,
        updatedAt: dependencies.now(),
      });
      diagnose(session.id, "compensation", "succeeded");
    } catch {
      await dependencies.persistence.recordFailure({
        sessionId: session.id,
        status: "compensating",
        failureCode,
        cleanupRetryAt: new Date(dependencies.now().getTime() + 60_000),
        updatedAt: dependencies.now(),
      });
      diagnose(session.id, "compensation", "failed");
    }
  }

  async function handoffVerifiedObject(
    session: UploadSessionRecord,
    object: { sizeBytes: number; contentType: string | null; etag?: string | null },
    reconciliationAttemptId?: string,
    runProviderOperation?: <Result>(
      operation: (signal?: AbortSignal) => Promise<Result>,
      operationChargesProviderCalls?: boolean,
    ) => Promise<Result>,
    onIntegrityCleanup?: () => void,
  ): Promise<QueuedUploadHandoffOutcome> {
    const compensateIntegrityFailure = async (failureCode: string, alreadyCompensating = false) => {
      if (!reconciliationAttemptId) {
        await compensateObject(session, failureCode, runProviderOperation);
        return;
      }
      if (!alreadyCompensating)
        await dependencies.persistence.beginCompensation({
          sessionId: session.id,
          reconciliationAttemptId,
          failureCode,
          updatedAt: dependencies.now(),
        });
      onIntegrityCleanup?.();
      if (runProviderOperation) {
        await runProviderOperation((signal) =>
          dependencies.storage.deleteExactObject(session.storageKey, signal),
        );
      } else {
        await dependencies.storage.deleteExactObject(session.storageKey);
      }
      await dependencies.persistence.settleTerminal({
        sessionId: session.id,
        reconciliationAttemptId,
        status: "failed",
        failureCode,
        updatedAt: dependencies.now(),
      });
    };
    if (object.sizeBytes !== session.fileSizeBytes) {
      await compensateIntegrityFailure("upload_object_size_mismatch");
      throw new UploadSessionIntegrityError(
        "Uploaded object size does not match the declared source.",
      );
    }
    const declaredContentType = normalizeUploadContentType(session.contentType);
    const verifiedContentType = normalizeUploadContentType(object.contentType);
    if (
      !declaredContentType ||
      !verifiedContentType ||
      declaredContentType !== verifiedContentType
    ) {
      await compensateIntegrityFailure("upload_object_content_type_mismatch");
      throw new UploadSessionIntegrityError(
        "Uploaded object content type does not match the declared source.",
      );
    }
    const queued = await dependencies.persistence.handoff({
      sessionId: session.id,
      queuedJobId: dependencies.createId(),
      verifiedSizeBytes: object.sizeBytes,
      verifiedContentType,
      verifiedEtag: object.etag ?? null,
      reconciliationAttemptId,
      updatedAt: dependencies.now(),
    });
    if (queued.status === "compensating" && queued.failureCode === UPLOAD_WORKSPACE_CLOSED_FAILURE_CODE) {
      // The Workspace closed before this hand-off: no Project exists. Delete the object now, as the
      // reconciler would, and settle the session. A failed delete leaves it compensating for the reconciler.
      await compensateIntegrityFailure(UPLOAD_WORKSPACE_CLOSED_FAILURE_CODE, true);
      throw new UploadSessionIntegrityError("This Workspace is closed.");
    }
    return {
      outcome: "queued_for_ingest",
      sessionId: queued.id,
      projectId: queued.preallocatedProjectId,
      queuedJobId: queued.queuedJobId!,
    };
  }

  async function queuedHandoffOutcome(session: UploadSessionRecord) {
    const queued = await dependencies.persistence.replayHandoff({
      sessionId: session.id,
      workspaceId: session.workspaceId,
      actorUserId: session.actorUserId,
    });
    return {
      outcome: "queued_for_ingest" as const,
      sessionId: queued.id,
      projectId: queued.preallocatedProjectId,
      queuedJobId: queued.queuedJobId!,
    };
  }

  async function settledFinalizationOutcome(settled: UploadSessionRecord) {
    if (settled.status === "queued_for_ingest" && settled.queuedJobId) {
      return queuedHandoffOutcome(settled);
    }
    if (
      settled.status === "finalizing" ||
      settled.status === "reconciling"
    ) {
      return {
        outcome: "reconciling" as const,
        sessionId: settled.id,
        retryAfterSeconds: 5,
      };
    }
    throw new UploadSessionInvalidStateError(
      `Upload Session finalization settled as ${settled.status}.`,
    );
  }

  const expireTransfer = async (session: UploadSessionRecord, expiredAt: Date) => {
    const expired = await dependencies.persistence.expireTransfer({
      sessionId: session.id,
      expiredAt,
    });
    throw new UploadSessionInvalidStateError(
      expired.status === "compensating"
        ? "The Upload Session has expired and is being cleaned up."
        : `Upload Session is ${expired.status}.`,
    );
  };

  const assertTransferActive = async (session: UploadSessionRecord) => {
    const activityAt = dependencies.now();
    if (
      session.expiresAt.getTime() <= activityAt.getTime() ||
      session.hardExpiresAt.getTime() <= activityAt.getTime()
    ) {
      return expireTransfer(session, activityAt);
    }
    try {
      return await dependencies.persistence.renewTransferActivity({
        sessionId: session.id,
        expiresAt: new Date(
          Math.min(
            activityAt.getTime() + dependencies.config.sessionIdleMs,
            session.hardExpiresAt.getTime(),
          ),
        ),
        updatedAt: activityAt,
      });
    } catch (error) {
      if (error instanceof UploadSessionInvalidStateError) {
        return expireTransfer(session, dependencies.now());
      }
      throw error;
    }
  };

  async function cleanupMultipartDuplicates(
    session: UploadSessionRecord,
    knownCandidates?: Array<{
      providerUploadId: string;
      initiatedAt: Date | null;
    }>,
    runProviderOperation: <Result>(
      operation: (signal?: AbortSignal) => Promise<Result>,
      operationChargesProviderCalls?: boolean,
    ) => Promise<Result> =
      (operation) => operation(),
    reconciliationAttemptId?: string,
    onProviderCall?: () => void,
  ) {
    if (!session.providerUploadId) {
      throw new Error("Upload Session provider binding is incomplete");
    }
    const candidates =
      knownCandidates ??
      (await runProviderOperation((signal) =>
        dependencies.storage.listExactKeyMultipartUploads(
          session.storageKey,
          signal,
          onProviderCall,
        ),
        Boolean(onProviderCall),
      ));
    const losingProviderIds = new Set(
      candidates
        .map((candidate) => candidate.providerUploadId)
        .filter((providerUploadId) => providerUploadId !== session.providerUploadId),
    );
    let cleanupFailed = false;
    for (const providerUploadId of losingProviderIds) {
      try {
        await runProviderOperation((signal) =>
          dependencies.storage.abortMultipart({
            storageKey: session.storageKey,
            providerUploadId,
            signal,
          }),
        );
        diagnose(session.id, "duplicate_abort", "succeeded");
      } catch {
        cleanupFailed = true;
      }
    }
    if (cleanupFailed) {
      await dependencies.persistence.recordCleanupRetry({
        sessionId: session.id,
        failureCode: "duplicate_upload_cleanup_failed",
        cleanupRetryAt: new Date(dependencies.now().getTime() + 60_000),
        reconciliationAttemptId,
        updatedAt: dependencies.now(),
      });
      diagnose(session.id, "duplicate_abort", "failed");
      throw new UploadSessionInvalidStateError(
        "Upload Session storage cleanup must be retried.",
      );
    }
    if (session.cleanupRetryAt || losingProviderIds.size > 0) {
      await dependencies.persistence.recordCleanupRetry({
        sessionId: session.id,
        failureCode: null,
        cleanupRetryAt: null,
        reconciliationAttemptId,
        updatedAt: dependencies.now(),
      });
    }
  }

  async function convergeAfterLostAdmissionClaim(
    session: UploadSessionRecord,
  ) {
    const settled = await dependencies.persistence.waitForAdmission(session.id);
    if (
      settled.status !== "uploading" ||
      settled.transferKind !== "multipart" ||
      !settled.providerUploadId
    ) {
      throw new UploadSessionInvalidStateError(
        "Upload Session admission is still in progress.",
      );
    }
    return settled;
  }
  async function uploadingOutcome(
    session: UploadSessionRecord,
    knownCompletedParts?: Array<{ partNumber: number; etag: string }>,
  ): Promise<OpenUploadSessionOutcome> {
    let activeSession = await assertTransferActive(session);
    if (session.transferKind === "single") {
      const grant = await dependencies.storage.grantSinglePut({
        storageKey: activeSession.storageKey,
        contentType: activeSession.contentType,
        expiresInSeconds: dependencies.config.uploadGrantTtlSeconds,
      });
      return {
        outcome: "uploading",
        sessionId: session.id,
        projectId: session.preallocatedProjectId,
        expiresAt: activeSession.expiresAt.toISOString(),
        transfer: {
          kind: "single",
          contentType: activeSession.contentType,
          grant: { url: grant.url, contentType: activeSession.contentType },
        },
      };
    }
    if (!activeSession.providerUploadId) {
      throw new Error("Upload Session provider binding is incomplete");
    }
    const completedParts = normalizeProviderPartInventory(
      knownCompletedParts ??
        (await dependencies.storage.listMultipartParts({
          storageKey: session.storageKey,
          providerUploadId: activeSession.providerUploadId,
        })),
      session.partCount,
    );
    const completedPartNumbers = new Set(
      completedParts.map((part) => part.partNumber),
    );
    const partNumbers = Array.from(
      { length: session.partCount },
      (_, index) => index + 1,
    ).filter((partNumber) => !completedPartNumbers.has(partNumber));
    const grantPartNumbers = partNumbers.slice(
      0,
      dependencies.config.maximumGrantParts,
    );
    activeSession = await assertTransferActive(activeSession);
    const grants = await dependencies.storage.grantMultipartParts({
      storageKey: activeSession.storageKey,
      providerUploadId: activeSession.providerUploadId!,
      partNumbers: grantPartNumbers,
      expiresInSeconds: dependencies.config.uploadGrantTtlSeconds,
    });
    const grantExpiresAt = new Date(
      dependencies.now().getTime() +
        dependencies.config.uploadGrantTtlSeconds * 1_000,
    ).toISOString();
    return {
      outcome: "uploading",
      sessionId: session.id,
      projectId: session.preallocatedProjectId,
      expiresAt: activeSession.expiresAt.toISOString(),
      transfer: {
        kind: "multipart",
        partSizeBytes: session.partSizeBytes!,
        partCount: session.partCount,
        concurrency: dependencies.config.multipartConcurrency,
        grants,
        grantExpiresAt,
        completedParts,
      },
    };
  }

  async function recoverInitiatingSession(
    session: UploadSessionRecord,
    runProviderOperation: <Result>(
      operation: (signal?: AbortSignal) => Promise<Result>,
      operationChargesProviderCalls?: boolean,
    ) => Promise<Result> =
      (operation) => operation(),
    reconciliationAttemptId?: string,
    onProviderCall?: () => void,
  ) {
    let prepared = session;
    const admissionAttemptId = admissionAttemptIdFor(prepared);
    if (!prepared.admissionPreparedAt) {
      try {
        prepared = await dependencies.persistence.prepareAdmission({
          sessionId: prepared.id,
          admissionAttemptId,
          brandTemplateId: prepared.brandTemplateId,
          brandSnapshot: prepared.brandSnapshot,
          brandProfileId: prepared.brandProfileId,
          brandProfileSnapshot: prepared.brandProfileSnapshot,
          updatedAt: dependencies.now(),
        });
      } catch (error) {
        if (error instanceof UploadSessionAdmissionClaimLostError) {
          throw new UploadSessionInvalidStateError(
            "Upload Session admission was superseded.",
          );
        }
        await dependencies.persistence.recordFailure({
          sessionId: prepared.id,
          admissionAttemptId,
          status: "failed",
          failureCode: "upload_admission_failed",
          updatedAt: dependencies.now(),
        });
        throw error;
      }
    }
    if (prepared.transferKind === "single") {
      return dependencies.persistence.markSingleReady({
        sessionId: prepared.id,
        admissionAttemptId,
        updatedAt: dependencies.now(),
      });
    }
    let candidates: Array<{
      providerUploadId: string;
      initiatedAt: Date | null;
    }>;
    try {
      candidates = await runProviderOperation((signal) =>
        dependencies.storage.listExactKeyMultipartUploads(
          prepared.storageKey,
          signal,
          onProviderCall,
        ),
        Boolean(onProviderCall),
      );
    } catch (error) {
      if (error instanceof UploadSessionProviderIdentityError) {
        await failMalformedProviderIdentity(prepared, admissionAttemptId);
      }
      throw error;
    }
    try {
      for (const candidate of candidates) {
        assertOpaqueProviderIdentity(candidate.providerUploadId);
      }
    } catch (error) {
      if (error instanceof UploadSessionProviderIdentityError) {
        await failMalformedProviderIdentity(prepared, admissionAttemptId);
      }
      throw error;
    }
    const ordered = candidates.slice().sort((left, right) => {
      const time =
        (left.initiatedAt?.getTime() ?? Number.MAX_SAFE_INTEGER) -
        (right.initiatedAt?.getTime() ?? Number.MAX_SAFE_INTEGER);
      return time || left.providerUploadId.localeCompare(right.providerUploadId);
    });
    let adopted = ordered[0];
    if (!adopted) {
      diagnose(prepared.id, "provider_creation", "started");
      const created = await runProviderOperation((signal) =>
        dependencies.storage.createMultipart({
          storageKey: prepared.storageKey,
          contentType: prepared.contentType,
          metadata: {
            upload_session_id: prepared.id,
            file_name: prepared.fileName,
          },
          signal,
        }),
      );
      try {
        adopted = {
          providerUploadId: assertOpaqueProviderIdentity(
            created.providerUploadId,
          ),
          initiatedAt: dependencies.now(),
        };
      } catch (error) {
        if (error instanceof UploadSessionProviderIdentityError) {
          await failMalformedProviderIdentity(prepared, admissionAttemptId);
        }
        throw error;
      }
      diagnose(prepared.id, "provider_creation", "succeeded");
    } else {
      assertOpaqueProviderIdentity(adopted.providerUploadId);
      diagnose(prepared.id, "adoption", "succeeded");
    }
    diagnose(prepared.id, "provider_bind", "started");
    let bound: UploadSessionRecord;
    try {
      bound = await dependencies.persistence.bindMultipartProvider({
        sessionId: prepared.id,
        admissionAttemptId,
        providerUploadId: adopted.providerUploadId,
        updatedAt: dependencies.now(),
      });
    } catch (error) {
      if (error instanceof UploadSessionAdmissionClaimLostError) {
        bound = await convergeAfterLostAdmissionClaim(prepared);
      } else {
      await dependencies.persistence
        .releaseAdmissionClaim({
          sessionId: prepared.id,
          admissionAttemptId,
          updatedAt: dependencies.now(),
        })
        .catch(() => {});
      diagnose(prepared.id, "provider_bind", "failed");
      throw error;
      }
    }
    diagnose(prepared.id, "provider_bind", "succeeded");
    await cleanupMultipartDuplicates(
      bound,
      [
        ...ordered,
        ...(ordered.some(
          (candidate) => candidate.providerUploadId === adopted.providerUploadId,
        )
          ? []
          : [adopted]),
      ],
      runProviderOperation,
      reconciliationAttemptId,
      onProviderCall,
    );
    return bound;
  }

  return {
    async open(requested: OpenUploadSessionInput): Promise<OpenUploadSessionOutcome> {
      const fingerprint = immutableInputFingerprint(requested);
      const resumeExisting = async (existing: UploadSessionRecord) => {
        if (existing.actorUserId !== requested.actorUserId) {
          throw new UploadSessionNotFoundError();
        }
        if (existing.immutableInputFingerprint !== fingerprint) {
          throw new UploadSessionIdempotencyConflictError();
        }
        if (existing.status === "queued_for_ingest" && existing.queuedJobId) {
          return queuedHandoffOutcome(existing);
        }
        if (
          existing.status === "finalizing" ||
          existing.status === "reconciling"
        ) {
          return {
            outcome: "reconciling" as const,
            sessionId: existing.id,
            projectId: existing.preallocatedProjectId,
            retryAfterSeconds: Math.max(
              1,
              Math.ceil(
                ((existing.reconcileAt?.getTime() ??
                  dependencies.now().getTime() + 5_000) -
                  dependencies.now().getTime()) /
                  1_000,
              ),
            ),
          };
        }
        let settled = existing;
        const admissionClaimIsLive =
          settled.status === "initiating" &&
          settled.admissionClaimExpiresAt &&
          settled.admissionClaimExpiresAt.getTime() >
            dependencies.now().getTime();
        if (admissionClaimIsLive) {
          settled = await dependencies.persistence.waitForAdmission(settled.id);
        }
        let active = settled;
        if (settled.status === "initiating") {
          const claimStartedAt = dependencies.now();
          const claim = await dependencies.persistence.claimAdmission({
            sessionId: settled.id,
            admissionAttemptId: dependencies.createId(),
            claimExpiresAt: new Date(claimStartedAt.getTime() + 30_000),
            updatedAt: claimStartedAt,
          });
          if (claim.claimed) {
            active = await recoverInitiatingSession(claim.session);
          } else {
            active = await dependencies.persistence.waitForAdmission(
              settled.id,
            );
            if (active.status === "initiating") {
              throw new UploadSessionInvalidStateError(
                "Upload Session admission is still in progress.",
              );
            }
          }
        }
        if (active.status !== "uploading") {
          throw new UploadSessionInvalidStateError(
            `Upload Session is ${active.status}.`,
          );
        }
        const activityAt = dependencies.now();
        if (
          active.expiresAt.getTime() <= activityAt.getTime() ||
          active.hardExpiresAt.getTime() <= activityAt.getTime()
        ) {
          return expireTransfer(active, activityAt);
        }
        if (active.transferKind === "multipart" && active.cleanupRetryAt) {
          await cleanupMultipartDuplicates(active);
        }
        if (active.transferKind === "single") {
          const object = await dependencies.storage.headExactObjectIfExists(
            active.storageKey,
          );
          if (object) {
            const finalization =
              await dependencies.persistence.beginFinalization({
                sessionId: active.id,
                parts: [],
                reconcileAt: new Date(dependencies.now().getTime() + 5_000),
                updatedAt: dependencies.now(),
              });
            if (!finalization.claimed) {
              const handoff = await settledFinalizationOutcome(finalization.session);
              return handoff.outcome === "reconciling"
                ? { ...handoff, projectId: active.preallocatedProjectId }
                : handoff;
            }
            const handoff = await handoffInline(finalization.session, object);
            return handoff.outcome === "reconciling"
              ? { ...handoff, projectId: active.preallocatedProjectId }
              : handoff;
          }
        }
        return uploadingOutcome(active);
      };
      const existing = await dependencies.persistence.findByClientKey({
        workspaceId: requested.workspaceId,
        clientIdempotencyKey: requested.clientIdempotencyKey,
      });
      if (existing) {
        diagnose(existing.id, "reservation", "succeeded", {
          state: existing.status,
          replay: true,
        });
        return resumeExisting(existing);
      }

      // A named Recipe is read, and new-acceptance checks run, only now that no session exists for this key.
      await requested.admitNew?.();
      const recipe = requested.recipe ? await requested.recipe.resolve() : null;
      const input: OpenUploadSessionInput = recipe
        ? {
            ...requested,
            brandProfileId: recipe.brandProfileId,
            useDefaultBrandProfile: false,
            generation: { ...buildRecipeGenerationContext(recipe), recipe: acceptedRecipe(recipe) },
          }
        : requested;
      const now = dependencies.now();
      const sessionId = dependencies.createId();
      const projectId = dependencies.createId();
      const transfer = planUploadTransfer(
        input.source.sizeBytes,
        dependencies.config,
        input.transfer,
      );
      const storageKey = `workspaces/${input.workspaceId}/upload-sessions/${sessionId}/${sanitizeFileName(input.source.fileName)}`;
      const reservationRecord = (brand: ResolvedBrand): UploadSessionRecord => ({
        id: sessionId,
        workspaceId: input.workspaceId,
        actorUserId: input.actorUserId,
        clientIdempotencyKey: input.clientIdempotencyKey,
        immutableInputFingerprint: fingerprint,
        preallocatedProjectId: projectId,
        title: input.title,
        fileName: input.source.fileName,
        fileSizeBytes: input.source.sizeBytes,
        contentType: input.source.contentType,
        browserFingerprint: input.source.browserFingerprint,
        brandTemplateId: brand?.templateId ?? null,
        brandSnapshot: brand?.snapshot ?? null,
        brandProfileId: brand?.profileId ?? null,
        brandProfileSnapshot: brand?.profileSnapshot ?? null,
        // The frozen intake envelope also carries Recipe/Finishing metadata; the Content Pack is unchanged.
        generation: input.notifyOnComplete === false ? { ...(input.generation as Record<string, unknown>), notifyOnComplete: false } : input.generation,
        transferKind: transfer.kind,
        partSizeBytes: transfer.partSizeBytes,
        partCount: transfer.partCount,
        storageKey,
        providerUploadId: null,
        admissionAttemptId: dependencies.createId(),
        admissionClaimExpiresAt: new Date(now.getTime() + 30_000),
        admissionPreparedAt: null,
        completionParts: null,
        completionIntentMalformed: false,
        queuedJobId: null,
        failureCode: null,
        cleanupRetryAt: null,
        reconcileAt: null,
        reconciliationAttemptId: null,
        reconciliationLeaseExpiresAt: null,
        reconciliationAttemptCount: 0,
        status: "initiating",
        expiresAt: new Date(now.getTime() + dependencies.config.sessionIdleMs),
        hardExpiresAt: new Date(
          now.getTime() + dependencies.config.sessionHardLifetimeMs,
        ),
        createdAt: now,
        updatedAt: now,
      });
      if (!normalizeUploadContentType(input.source.contentType)) {
        const invalid = await dependencies.persistence.reserve(
          reservationRecord(null),
        );
        if (invalid.created) {
          await dependencies.persistence.recordFailure({
            sessionId: invalid.session.id,
            admissionAttemptId: admissionAttemptIdFor(invalid.session),
            status: "failed",
            failureCode: "unsupported_media_type",
            updatedAt: dependencies.now(),
          });
        }
        throw new Error("Unsupported upload content type");
      }

      const recordRefusal = async (failureCode: string) => {
        const refused = await dependencies.persistence.reserve(
          reservationRecord(null),
        );
        if (refused.created) {
          await dependencies.persistence.recordFailure({
            sessionId: refused.session.id,
            admissionAttemptId: admissionAttemptIdFor(refused.session),
            status: "failed",
            failureCode,
            updatedAt: dependencies.now(),
          });
        }
      };
      let brand: ResolvedBrand;
      try {
        brand = await preflightInitialAdmission(input);
      } catch (error) {
        await recordRefusal("upload_admission_failed");
        throw error;
      }

      let reservation: Awaited<
        ReturnType<UploadSessionPersistence["reserve"]>
      >;
      try {
        // The session row and its Processing Usage Reservation commit together.
        reservation = await dependencies.persistence.reserve(
          reservationRecord(brand),
          { declaredSeconds: input.declaredDurationSeconds ?? null },
        );
      } catch (error) {
        if (
          error instanceof ExpectedDomainFailureError &&
          isProcessingUsageFailureCode(error.code)
        )
          await recordRefusal(error.code);
        throw error;
      }
      if (!reservation.created) {
        diagnose(reservation.session.id, "reservation", "succeeded", {
          state: reservation.session.status,
          replay: true,
        });
        return resumeExisting(reservation.session);
      }
      diagnose(reservation.session.id, "reservation", "succeeded", {
        state: reservation.session.status,
        replay: false,
      });

      let prepared: UploadSessionRecord;
      const admissionAttemptId = admissionAttemptIdFor(reservation.session);
      try {
        prepared = await dependencies.persistence.prepareAdmission({
          sessionId: reservation.session.id,
          admissionAttemptId,
          brandTemplateId: reservation.session.brandTemplateId,
          brandSnapshot: reservation.session.brandSnapshot,
          brandProfileId: reservation.session.brandProfileId,
          brandProfileSnapshot: reservation.session.brandProfileSnapshot,
          updatedAt: dependencies.now(),
        });
      } catch (error) {
        if (error instanceof UploadSessionAdmissionClaimLostError) {
          throw new UploadSessionInvalidStateError(
            "Upload Session admission was superseded.",
          );
        }
        await dependencies.persistence.recordFailure({
          sessionId: reservation.session.id,
          admissionAttemptId,
          status: "failed",
          failureCode: "upload_admission_failed",
          updatedAt: dependencies.now(),
        });
        throw error;
      }

      if (prepared.transferKind === "single") {
        const session = await dependencies.persistence.markSingleReady({
          sessionId: prepared.id,
          admissionAttemptId,
          updatedAt: dependencies.now(),
        });
        return uploadingOutcome(session, []);
      }

      diagnose(prepared.id, "provider_creation", "started");
      let provider: { providerUploadId: string };
      try {
        provider = await dependencies.storage.createMultipart({
          storageKey: prepared.storageKey,
          contentType: prepared.contentType,
          metadata: {
            upload_session_id: prepared.id,
            file_name: prepared.fileName,
          },
        });
        assertOpaqueProviderIdentity(provider.providerUploadId);
        diagnose(prepared.id, "provider_creation", "succeeded");
      } catch (error) {
        diagnose(prepared.id, "provider_creation", "failed");
        if (error instanceof UploadSessionProviderIdentityError) {
          await failMalformedProviderIdentity(prepared, admissionAttemptId);
          throw error;
        }
        try {
          const candidates =
            await dependencies.storage.listExactKeyMultipartUploads(
              prepared.storageKey,
            );
          if (candidates.length > 0) {
            const recovered = await recoverInitiatingSession(prepared);
            return uploadingOutcome(recovered);
          }
          await dependencies.persistence.recordFailure({
            sessionId: prepared.id,
            admissionAttemptId,
            status: "failed",
            failureCode: "provider_creation_failed",
            updatedAt: dependencies.now(),
          });
        } catch {
          // Discovery failure is ambiguous: retain the durable initiating row
          // so the exact-key recovery path can safely retry later.
          await dependencies.persistence
            .releaseAdmissionClaim({
              sessionId: prepared.id,
              admissionAttemptId,
              updatedAt: dependencies.now(),
            })
            .catch(() => {});
        }
        throw error;
      }
      diagnose(prepared.id, "provider_bind", "started");
      let session: UploadSessionRecord;
      try {
        session = await dependencies.persistence.bindMultipartProvider({
          sessionId: prepared.id,
          admissionAttemptId,
          providerUploadId: provider.providerUploadId,
          updatedAt: dependencies.now(),
        });
      } catch (error) {
        if (error instanceof UploadSessionAdmissionClaimLostError) {
          session = await convergeAfterLostAdmissionClaim(prepared);
        } else {
        await dependencies.persistence
          .releaseAdmissionClaim({
            sessionId: prepared.id,
            admissionAttemptId,
            updatedAt: dependencies.now(),
          })
          .catch(() => {});
        diagnose(prepared.id, "provider_bind", "failed");
        throw error;
        }
      }
      diagnose(prepared.id, "provider_bind", "succeeded");
      if (session.providerUploadId !== provider.providerUploadId) {
        await cleanupMultipartDuplicates(session, [
          {
            providerUploadId: provider.providerUploadId,
            initiatedAt: dependencies.now(),
          },
        ]);
      }
      return uploadingOutcome(session, []);
    },

    async status(
      input: ReadUploadSessionInput,
    ): Promise<ReadUploadSessionOutcome> {
      let session = await dependencies.persistence.findByClientKey({
        workspaceId: input.workspaceId,
        clientIdempotencyKey: input.clientIdempotencyKey,
      });
      if (
        !session ||
        session.actorUserId !== input.actorUserId ||
        (input.sessionId !== null && session.id !== input.sessionId) ||
        session.browserFingerprint !== input.browserFingerprint
      ) {
        throw new UploadSessionNotFoundError();
      }
      if (session.status === "queued_for_ingest" && session.queuedJobId) {
        return queuedHandoffOutcome(session);
      }
      if (
        session.status === "finalizing" ||
        session.status === "reconciling" ||
        session.status === "compensating"
      ) {
        return {
          outcome: "reconciling",
          sessionId: session.id,
          projectId: session.preallocatedProjectId,
          retryAfterSeconds: Math.max(
            1,
            Math.ceil(
              ((session.reconcileAt?.getTime() ??
                dependencies.now().getTime() + 5_000) -
                dependencies.now().getTime()) /
                1_000,
            ),
          ),
        };
      }
      if (session.status !== "uploading") {
        if (
          session.status === "aborted" ||
          session.status === "expired" ||
          session.status === "failed"
        ) {
          return {
            outcome: "terminal",
            sessionId: session.id,
            state: session.status,
            failureCode: session.failureCode,
            freshUploadAllowed: terminalFreshUploadAllowed(session),
          };
        }
        throw new UploadSessionInvalidStateError(`Upload Session is ${session.status}.`);
      }
      const activityAt = dependencies.now();
      if (
        session.expiresAt.getTime() <= activityAt.getTime() ||
        session.hardExpiresAt.getTime() <= activityAt.getTime()
      ) {
        session = await dependencies.persistence.expireTransfer({
          sessionId: session.id,
          expiredAt: activityAt,
        });
        if (session.status === "compensating") {
          return {
            outcome: "reconciling",
            sessionId: session.id,
            projectId: session.preallocatedProjectId,
            retryAfterSeconds: 1,
          };
        }
        if (session.status === "expired") {
          return {
            outcome: "terminal",
            sessionId: session.id,
            state: "expired",
            failureCode: session.failureCode,
            freshUploadAllowed: true,
          };
        }
        throw new UploadSessionInvalidStateError(
          `Upload Session is ${session.status}.`,
        );
      }
      return uploadingOutcome(session);
    },

    async discard(
      input: DiscardUploadSessionInput,
    ): Promise<DiscardUploadSessionOutcome> {
      const current = await dependencies.persistence.findByIdForWorkspace({
        sessionId: input.sessionId,
        workspaceId: input.workspaceId,
      });
      if (!current || current.actorUserId !== input.actorUserId) {
        throw new UploadSessionNotFoundError();
      }
      if (current.status === "aborted" && current.failureCode === "user_discarded") {
        return { outcome: "discarded", sessionId: current.id };
      }
      if (
        current.status === "compensating" &&
        current.failureCode === "user_discarded"
      ) {
        return {
          outcome: "compensating",
          sessionId: current.id,
          retryAfterSeconds: 5,
        };
      }
      if (current.status !== "uploading") {
        throw new UploadSessionInvalidStateError(
          "This Upload Session can no longer be discarded.",
        );
      }

      const startedAt = dependencies.now();
      const reconciliationAttemptId = dependencies.createId();
      const claim = await dependencies.persistence.beginDiscard({
        sessionId: current.id,
        reconciliationAttemptId,
        leaseExpiresAt: new Date(
          startedAt.getTime() + dependencies.config.reconciliationLeaseMs,
        ),
        updatedAt: startedAt,
      });
      if (!claim.claimed) {
        if (
          claim.session.status === "aborted" &&
          claim.session.failureCode === "user_discarded"
        ) {
          return { outcome: "discarded", sessionId: claim.session.id };
        }
        if (
          claim.session.status === "compensating" &&
          claim.session.failureCode === "user_discarded"
        ) {
          return {
            outcome: "compensating",
            sessionId: claim.session.id,
            retryAfterSeconds: 5,
          };
        }
        throw new UploadSessionInvalidStateError(
          "This Upload Session can no longer be discarded.",
        );
      }

      diagnose(current.id, "compensation", "started", {
        state: "compensating",
        declaredAbandonedBytes: current.fileSizeBytes,
        declaredAbandonedAgeMs: Math.max(
          0,
          startedAt.getTime() - current.updatedAt.getTime(),
        ),
      });
      try {
        if (claim.session.transferKind === "multipart") {
          if (!claim.session.providerUploadId) {
            throw new Error("Upload Session provider binding is incomplete");
          }
          await withReconciliationDeadline((signal) =>
            dependencies.storage.abortMultipart({
              storageKey: claim.session.storageKey,
              providerUploadId: claim.session.providerUploadId!,
              signal,
            }),
          );
        } else {
          await withReconciliationDeadline((signal) =>
            dependencies.storage.deleteExactObject(
              claim.session.storageKey,
              signal,
            ),
          );
        }
        await dependencies.persistence.settleTerminal({
          sessionId: claim.session.id,
          reconciliationAttemptId,
          status: "aborted",
          failureCode: "user_discarded",
          updatedAt: dependencies.now(),
        });
        diagnose(current.id, "compensation", "succeeded", {
          state: "aborted",
          declaredAbandonedBytes: current.fileSizeBytes,
          declaredAbandonedAgeMs: Math.max(
            0,
            dependencies.now().getTime() - current.updatedAt.getTime(),
          ),
        });
        return { outcome: "discarded", sessionId: current.id };
      } catch (error) {
        if (error instanceof UploadSessionReconciliationClaimLostError) {
          const winner = await dependencies.persistence.findByIdForWorkspace({
            sessionId: current.id,
            workspaceId: current.workspaceId,
          });
          if (
            winner?.status === "aborted" &&
            winner.failureCode === "user_discarded"
          ) {
            return { outcome: "discarded", sessionId: current.id };
          }
          throw new UploadSessionInvalidStateError(
            "This Upload Session can no longer be discarded.",
          );
        }
        await dependencies.persistence.deferReconciliation({
          sessionId: claim.session.id,
          reconciliationAttemptId,
          failureCode: "user_discarded",
          reconcileAt: new Date(dependencies.now().getTime() + 5_000),
          updatedAt: dependencies.now(),
        });
        diagnose(current.id, "compensation", "failed", {
          state: "compensating",
          failureCode: "upload_cleanup_retry_scheduled",
          declaredAbandonedBytes: current.fileSizeBytes,
          declaredAbandonedAgeMs: Math.max(
            0,
            dependencies.now().getTime() - current.updatedAt.getTime(),
          ),
        });
        return {
          outcome: "compensating",
          sessionId: current.id,
          retryAfterSeconds: 5,
        };
      }
    },

    async grant(input: GrantUploadPartsInput): Promise<GrantUploadPartsOutcome> {
      const session = await dependencies.persistence.findByIdForWorkspace({
        sessionId: input.sessionId,
        workspaceId: input.workspaceId,
      });
      if (!session || session.actorUserId !== input.actorUserId) {
        throw new UploadSessionNotFoundError();
      }
      if (
        session.status !== "uploading" ||
        session.transferKind !== "multipart" ||
        !session.providerUploadId
      ) {
        throw new UploadSessionInvalidStateError();
      }
      const activityAt = dependencies.now();
      if (
        session.expiresAt.getTime() <= activityAt.getTime() ||
        session.hardExpiresAt.getTime() <= activityAt.getTime()
      ) {
        return expireTransfer(session, activityAt);
      }
      const uniquePartNumbers = new Set(input.partNumbers);
      if (
        input.partNumbers.length < 1 ||
        input.partNumbers.length > dependencies.config.maximumGrantParts ||
        uniquePartNumbers.size !== input.partNumbers.length ||
        input.partNumbers.some(
          (partNumber) =>
            !Number.isInteger(partNumber) ||
            partNumber < 1 ||
            partNumber > session.partCount,
        )
      ) {
        throw new UploadSessionInvalidStateError(
          "Requested upload parts are outside the session transfer plan.",
        );
      }
      let activeSession: UploadSessionRecord;
      try {
        activeSession = await dependencies.persistence.renewTransferActivity({
          sessionId: session.id,
          expiresAt: new Date(
            Math.min(
              activityAt.getTime() + dependencies.config.sessionIdleMs,
              session.hardExpiresAt.getTime(),
            ),
          ),
          updatedAt: activityAt,
        });
      } catch (error) {
        if (error instanceof UploadSessionInvalidStateError) {
          return expireTransfer(session, dependencies.now());
        }
        throw error;
      }
      const grants = await dependencies.storage.grantMultipartParts({
        storageKey: activeSession.storageKey,
        providerUploadId: activeSession.providerUploadId!,
        partNumbers: input.partNumbers,
        expiresInSeconds: dependencies.config.uploadGrantTtlSeconds,
      });
      return {
        outcome: "granted",
        sessionId: session.id,
        expiresAt: new Date(
          dependencies.now().getTime() +
            dependencies.config.uploadGrantTtlSeconds * 1_000,
        ).toISOString(),
        grants,
      };
    },

    async finalize(
      input: FinalizeUploadSessionInput,
    ): Promise<FinalizeUploadSessionOutcome> {
      const current = await dependencies.persistence.findByIdForWorkspace({
        sessionId: input.sessionId,
        workspaceId: input.workspaceId,
      });
      if (!current || current.actorUserId !== input.actorUserId) {
        throw new UploadSessionNotFoundError();
      }
      // A finalization accepted earlier (including open's implicit single-PUT
      // finalization) still registers this request's callback, exactly once.
      const registerAccepted = async (sessionId: string) => {
        if (input.callback) await dependencies.persistence.registerUploadCallback({ sessionId, workspaceId: input.workspaceId, callback: input.callback });
      };
      if (current.status === "queued_for_ingest" && current.queuedJobId) {
        await registerAccepted(current.id);
        return queuedHandoffOutcome(current);
      }
      if (current.status === "finalizing") {
        await registerAccepted(current.id);
        return settledFinalizationOutcome(current);
      }
      if (current.status === "reconciling") {
        await registerAccepted(current.id);
        return {
          outcome: "reconciling",
          sessionId: current.id,
          retryAfterSeconds: 5,
        };
      }
      if (current.status !== "uploading") {
        throw new UploadSessionInvalidStateError();
      }
      const finalizationAcceptedAt = dependencies.now();
      if (
        current.expiresAt.getTime() <= finalizationAcceptedAt.getTime() ||
        current.hardExpiresAt.getTime() <= finalizationAcceptedAt.getTime()
      ) {
        return expireTransfer(current, finalizationAcceptedAt);
      }
      const parts =
        current.transferKind === "single"
          ? input.parts.length === 0
            ? []
            : null
          : normalizeCompletionParts(input.parts, current.partCount);
      if (!parts) {
        throw new UploadSessionInvalidStateError(
          "Uploaded part set does not match the Upload Session.",
        );
      }
      const finalization = await dependencies.persistence.beginFinalization({
        sessionId: current.id,
        parts,
        reconcileAt: new Date(finalizationAcceptedAt.getTime() + 5_000),
        updatedAt: finalizationAcceptedAt,
        callback: input.callback,
      });
      if (!finalization.claimed) {
        if (
          finalization.session.status === "uploading" &&
          (finalization.session.expiresAt.getTime() <=
            finalizationAcceptedAt.getTime() ||
            finalization.session.hardExpiresAt.getTime() <=
              finalizationAcceptedAt.getTime())
        ) {
          return expireTransfer(finalization.session, finalizationAcceptedAt);
        }
        if (["finalizing", "reconciling", "queued_for_ingest"].includes(finalization.session.status)) {
          await registerAccepted(finalization.session.id);
        }
        return settledFinalizationOutcome(finalization.session);
      }
      const finalizing = finalization.session;
      if (finalizing.transferKind === "multipart") {
        if (!finalizing.providerUploadId) {
          throw new Error("Upload Session provider binding is incomplete");
        }
        try {
          await withReconciliationDeadline((signal) =>
            dependencies.storage.completeMultipart({
              storageKey: finalizing.storageKey,
              providerUploadId: finalizing.providerUploadId!,
              parts,
              signal,
            }),
          );
        } catch (error) {
          if (isAmbiguousProviderFailure(error)) {
            return markInlineReconciliation(
              finalizing,
              "multipart_completion_ambiguous",
            );
          }
          if (isExactMissingMultipartUploadError(error)) {
            let exactObject: {
              sizeBytes: number;
              contentType: string | null;
            } | null;
            try {
              exactObject = await withReconciliationDeadline((signal) =>
                dependencies.storage.headExactObjectIfExists(
                  finalizing.storageKey,
                  signal,
                ),
              );
            } catch (probeError) {
              if (
                !(probeError instanceof UploadSessionStorageProbeError) ||
                probeError.disposition === "unavailable"
              ) {
                return markInlineReconciliation(
                  finalizing,
                  "upload_object_probe_unavailable",
                );
              }
              const failureCode =
                probeError.disposition === "access_denied"
                  ? "upload_object_access_denied"
                  : "upload_object_metadata_invalid";
              return failInlineFinalization(
                finalizing,
                failureCode,
                "Uploaded object could not be verified.",
              );
            }
            if (exactObject) {
              return handoffInline(finalizing, exactObject);
            }
            return markInlineReconciliation(
              finalizing,
              "multipart_upload_missing",
            );
          }
          const failureCode = permanentMultipartCompletionFailure(error);
          if (failureCode) {
            if (failureCode === "multipart_completion_invalid_parts") {
              return compensateInlineMultipartFailure(
                finalizing,
                failureCode,
                "The storage provider rejected multipart completion.",
              );
            }
            return failInlineFinalization(
              finalizing,
              failureCode,
              "The storage provider rejected multipart completion.",
            );
          }
          throw error;
        }
      }
      let object: { sizeBytes: number; contentType: string | null };
      try {
        object = await withReconciliationDeadline((signal) =>
          dependencies.storage.headExactObject(finalizing.storageKey, signal),
        );
      } catch (error) {
        const failureCode =
          error instanceof UploadSessionStorageProbeError
            ? {
                missing: "upload_object_missing",
                access_denied: "upload_object_access_denied",
                invalid_metadata: "upload_object_metadata_invalid",
                unavailable: "upload_object_probe_unavailable",
              }[error.disposition]
            : "upload_object_probe_unavailable";
        if (
          !(error instanceof UploadSessionStorageProbeError) ||
          error.disposition === "missing" ||
          error.disposition === "unavailable"
        ) {
          return markInlineReconciliation(finalizing, failureCode);
        }
        return failInlineFinalization(
          finalizing,
          failureCode,
          "Uploaded object could not be verified.",
        );
      }
      return handoffInline(finalizing, object);
    },

    async reconcileSession(target: {sessionId:string;beforeProvider?(session:UploadSessionRecord):Promise<void>;beforeHttp?():Promise<void>}) {
      const sessionId = discardUploadSessionSchema.shape.sessionId.parse(target?.sessionId);
      const candidate = await dependencies.persistence.readDueReconciliation({ sessionId, now: dependencies.now() });
      if (!candidate) return { claimed: 0, settled: 0, deferred: 0 };
      let claimed = 0;
      let settled = 0;
      let deferred = 0;
      const processCandidate = async (candidate: UploadSessionRecord) => {
        const claimStartedAt = dependencies.now();
        const candidateUpdatedAtMs = candidate.updatedAt.getTime();
        const reconciliationAttemptId = dependencies.createId();
        const claim = await dependencies.persistence.claimReconciliation({
          sessionId: candidate.id,
          reconciliationAttemptId,
          leaseExpiresAt: new Date(
            claimStartedAt.getTime() + dependencies.config.reconciliationLeaseMs,
          ),
          updatedAt: claimStartedAt,
        });
        if (!claim.claimed) return;
        claimed += 1;
        const session = claim.session;
        await target.beforeProvider?.(session);
        const attemptStartedAtMs = dependencies.now().getTime();
        let providerOperation:
          | "head"
          | "complete"
          | "abort"
          | "delete"
          | "list"
          | undefined;
        let recoveryAdmissionAttemptId: string | undefined;
        let compensationStarted = session.status === "compensating";
        let providerCallCount = 0;
        const attemptWallDeadlineMs =
          Date.now() +
          dependencies.config.reconciliationLeaseMs -
          dependencies.config.reconciliationOperationDeadlineMs;
        const chargeProviderCall = () => {
          if (
            providerCallCount >=
            dependencies.config.reconciliationProviderCallBudget
          ) {
            throw new Error("Upload Session provider call budget exhausted");
          }
          providerCallCount += 1;
        };
        const runProviderOperation = async <Result>(
          operation: (signal?: AbortSignal) => Promise<Result>,
          operationChargesProviderCalls = false,
        ) => {
          await target.beforeHttp?.();
          if (!operationChargesProviderCalls) chargeProviderCall();
          let remainingAttemptMs = attemptWallDeadlineMs - Date.now();
          if (remainingAttemptMs <= 0) {
            throw new Error("Upload Session reconciliation lease budget exhausted");
          }
          const renewalAt = dependencies.now();
          await withReconciliationDeadline(
            () =>
              dependencies.persistence.renewReconciliationClaim({
                sessionId: session.id,
                reconciliationAttemptId,
                leaseExpiresAt: new Date(
                  renewalAt.getTime() +
                    dependencies.config.reconciliationLeaseMs,
                ),
                updatedAt: renewalAt,
              }),
            Math.min(
              dependencies.config.reconciliationOperationDeadlineMs,
              remainingAttemptMs,
            ),
          );
          remainingAttemptMs = attemptWallDeadlineMs - Date.now();
          if (remainingAttemptMs <= 0) {
            throw new Error("Upload Session reconciliation lease budget exhausted");
          }
          return withReconciliationDeadline(
            operation,
            Math.min(
              dependencies.config.reconciliationOperationDeadlineMs,
              remainingAttemptMs,
            ),
          );
        };
        diagnose(session.id, "reconciliation", "started", {
          state: session.status,
          takeover: session.reconciliationAttemptCount > 1,
        });
        try {
          if (
            session.status === "uploading" &&
            session.cleanupRetryAt &&
            session.cleanupRetryAt.getTime() <= claimStartedAt.getTime() &&
            session.expiresAt.getTime() > claimStartedAt.getTime()
          ) {
            if (!session.providerUploadId) {
              throw new Error("Upload Session provider binding is incomplete");
            }
            providerOperation = "list";
            const candidates = await runProviderOperation((signal) =>
              dependencies.storage.listExactKeyMultipartUploads(
                session.storageKey,
                signal,
                chargeProviderCall,
              ),
              true,
            );
            for (const candidate of candidates) {
              if (candidate.providerUploadId === session.providerUploadId) continue;
              providerOperation = "abort";
              await runProviderOperation((signal) =>
                dependencies.storage.abortMultipart({
                  storageKey: session.storageKey,
                  providerUploadId: candidate.providerUploadId,
                  signal,
                }),
              );
            }
            await dependencies.persistence.recordCleanupRetry({
              sessionId: session.id,
              failureCode: null,
              cleanupRetryAt: null,
              reconciliationAttemptId,
              updatedAt: dependencies.now(),
            });
            await dependencies.persistence.releaseReconciliation({
              sessionId: session.id,
              reconciliationAttemptId,
              updatedAt: dependencies.now(),
            });
            settled += 1;
            diagnose(session.id, "reconciliation", "succeeded", {
              state: session.status,
              providerOperation,
              providerCallCount,
              durationMs: dependencies.now().getTime() - attemptStartedAtMs,
            });
            return;
          }
          if (
            ((session.status === "initiating" ||
              session.status === "uploading") &&
              session.expiresAt.getTime() <= claimStartedAt.getTime()) ||
            session.status === "compensating"
          ) {
            const compensating =
              session.status === "compensating"
                ? session
                : await dependencies.persistence.beginCompensation({
                    sessionId: session.id,
                    reconciliationAttemptId,
                    failureCode: "upload_session_expired",
                    updatedAt: dependencies.now(),
                  });
            compensationStarted = true;
            if (
              compensating.transferKind === "multipart" &&
              compensating.providerUploadId
            ) {
              providerOperation = "abort";
              await runProviderOperation((signal) =>
                dependencies.storage.abortMultipart({
                  storageKey: compensating.storageKey,
                  providerUploadId: compensating.providerUploadId!,
                  signal,
                }),
              );
            } else if (compensating.transferKind === "multipart") {
              providerOperation = "list";
              const unfinished = await runProviderOperation((signal) =>
                dependencies.storage.listExactKeyMultipartUploads(
                  compensating.storageKey,
                  signal,
                  chargeProviderCall,
                ),
                true,
              );
              for (const upload of unfinished) {
                providerOperation = "abort";
                await runProviderOperation((signal) =>
                  dependencies.storage.abortMultipart({
                    storageKey: compensating.storageKey,
                    providerUploadId: upload.providerUploadId,
                    signal,
                  }),
                );
              }
            } else {
              providerOperation = "delete";
              await runProviderOperation((signal) =>
                dependencies.storage.deleteExactObject(
                  compensating.storageKey,
                  signal,
                ),
              );
            }
            await dependencies.persistence.settleTerminal({
              sessionId: compensating.id,
              reconciliationAttemptId,
              status:
                compensating.failureCode === "upload_session_expired" ||
                session.status === "uploading"
                  ? "expired"
                  : compensating.failureCode === "user_discarded"
                    ? "aborted"
                  : "failed",
              failureCode:
                compensating.failureCode ?? "upload_compensation_completed",
              updatedAt: dependencies.now(),
            });
            settled += 1;
            diagnose(session.id, "reconciliation", "succeeded", {
              state: session.status,
              providerOperation,
              providerCallCount,
              failureCode: compensating.failureCode ?? undefined,
              declaredAbandonedBytes: compensating.fileSizeBytes,
              declaredAbandonedAgeMs: Math.max(
                0,
                claimStartedAt.getTime() - candidateUpdatedAtMs,
              ),
              durationMs: dependencies.now().getTime() - attemptStartedAtMs,
            });
            return;
          }
          if (session.status === "initiating") {
            const admissionAttemptId = dependencies.createId();
            recoveryAdmissionAttemptId = admissionAttemptId;
            const admissionClaim = await dependencies.persistence.claimAdmission({
              sessionId: session.id,
              admissionAttemptId,
              claimExpiresAt: new Date(
                dependencies.now().getTime() +
                  dependencies.config.reconciliationLeaseMs,
              ),
              updatedAt: dependencies.now(),
            });
            if (!admissionClaim.claimed) {
              throw new UploadSessionInvalidStateError(
                "Upload Session admission recovery was superseded.",
              );
            }
            await recoverInitiatingSession(
              admissionClaim.session,
              runProviderOperation,
              reconciliationAttemptId,
              chargeProviderCall,
            );
            await dependencies.persistence.releaseReconciliation({
              sessionId: session.id,
              reconciliationAttemptId,
              updatedAt: dependencies.now(),
            });
            settled += 1;
            diagnose(session.id, "reconciliation", "succeeded", {
              state: session.status,
              providerOperation: "list",
              providerCallCount,
              durationMs: dependencies.now().getTime() - attemptStartedAtMs,
            });
            return;
          }
          providerOperation = "head";
          const existingObject = await runProviderOperation((signal) =>
            dependencies.storage.headExactObjectIfExists(
              session.storageKey,
              signal,
            ),
          );
          if (existingObject) {
            await handoffVerifiedObject(
              session,
              existingObject,
              reconciliationAttemptId,
              runProviderOperation,
              () => {
                compensationStarted = true;
                providerOperation = "delete";
              },
            );
            settled += 1;
            diagnose(session.id, "reconciliation", "succeeded", {
              state: session.status,
              providerOperation,
              providerCallCount,
              durationMs: dependencies.now().getTime() - attemptStartedAtMs,
            });
            return;
          }
          if (session.completionIntentMalformed) {
            const compensating =
              await dependencies.persistence.beginCompensation({
                sessionId: session.id,
                reconciliationAttemptId,
                failureCode: "completion_intent_malformed",
                updatedAt: dependencies.now(),
              });
            compensationStarted = true;
            if (compensating.providerUploadId) {
              providerOperation = "abort";
              await runProviderOperation((signal) =>
                dependencies.storage.abortMultipart({
                  storageKey: compensating.storageKey,
                  providerUploadId: compensating.providerUploadId!,
                  signal,
                }),
              );
            }
            await dependencies.persistence.settleTerminal({
              sessionId: session.id,
              reconciliationAttemptId,
              status: "failed",
              failureCode: "completion_intent_malformed",
              updatedAt: dependencies.now(),
            });
            settled += 1;
            diagnose(session.id, "reconciliation", "succeeded", {
              state: session.status,
              providerOperation,
              providerCallCount,
              failureCode: "completion_intent_malformed",
              durationMs: dependencies.now().getTime() - attemptStartedAtMs,
            });
            return;
          }
          if (
            session.transferKind === "multipart" &&
            session.providerUploadId &&
            session.completionParts
          ) {
            providerOperation = "complete";
            try {
              await runProviderOperation((signal) =>
                dependencies.storage.completeMultipart({
                  storageKey: session.storageKey,
                  providerUploadId: session.providerUploadId!,
                  parts: session.completionParts!,
                  signal,
                }),
              );
            } catch (error) {
              // The inline finalize can complete the upload after the probe
              // above. Adopt its object, as the inline path does.
              if (!isExactMissingMultipartUploadError(error)) throw error;
              const completedElsewhere = await runProviderOperation((signal) =>
                dependencies.storage.headExactObjectIfExists(
                  session.storageKey,
                  signal,
                ),
              );
              if (!completedElsewhere) throw error;
            }
            const object = await runProviderOperation((signal) =>
              dependencies.storage.headExactObject(session.storageKey, signal),
            );
            await handoffVerifiedObject(
              session,
              object,
              reconciliationAttemptId,
              runProviderOperation,
              () => {
                compensationStarted = true;
                providerOperation = "delete";
              },
            );
            settled += 1;
            diagnose(session.id, "reconciliation", "succeeded", {
              state: session.status,
              providerOperation,
              providerCallCount,
              durationMs: dependencies.now().getTime() - attemptStartedAtMs,
            });
            return;
          }
          throw new UploadSessionStorageProbeError("missing");
        } catch (error) {
          if (error instanceof UploadSessionReconciliationClaimLostError) return;
          if (recoveryAdmissionAttemptId) {
            await dependencies.persistence.releaseAdmissionClaim({
              sessionId: session.id,
              admissionAttemptId: recoveryAdmissionAttemptId,
              updatedAt: dependencies.now(),
            });
          }
          if (error instanceof UploadSessionIntegrityError) {
            settled += 1;
            diagnose(session.id, "reconciliation", "succeeded", {
              state: session.status,
              providerOperation,
              providerCallCount,
              failureCode: "upload_object_integrity_failed",
              durationMs: dependencies.now().getTime() - attemptStartedAtMs,
            });
            return;
          }
          const permanentFailureCode =
            (providerOperation === "complete"
              ? permanentMultipartCompletionFailure(error) ??
                (isExactMissingMultipartUploadError(error)
                  ? "multipart_upload_missing"
                  : null)
              : providerOperation === "abort" ||
                  providerOperation === "delete" ||
                  providerOperation === "list"
                ? permanentCleanupFailure(error)
                : null) ??
            (error instanceof UploadSessionStorageProbeError &&
                  error.disposition === "missing"
                ? session.transferKind === "single"
                  ? "upload_object_missing"
                  : "multipart_upload_missing"
                : error instanceof UploadSessionStorageProbeError &&
                    error.disposition === "access_denied"
                  ? "upload_object_access_denied"
                  : error instanceof UploadSessionStorageProbeError &&
                      error.disposition === "invalid_metadata"
                    ? "upload_object_metadata_invalid"
                    : session.reconciliationAttemptCount >=
                        dependencies.config.reconciliationMaximumAttempts
                      ? "upload_reconciliation_exhausted"
                      : null);
          if (permanentFailureCode) {
            try {
              if (compensationStarted) {
                await dependencies.persistence.settleTerminal({
                  sessionId: session.id,
                  reconciliationAttemptId,
                  status: "failed",
                  failureCode: permanentFailureCode,
                  updatedAt: dependencies.now(),
                });
                settled += 1;
                diagnose(session.id, "reconciliation", "failed", {
                  state: session.status,
                  providerOperation,
                  providerCallCount,
                  failureCode: permanentFailureCode,
                  durationMs: dependencies.now().getTime() - attemptStartedAtMs,
                });
                return;
              }
              const compensating = await dependencies.persistence.beginCompensation({
                sessionId: session.id,
                reconciliationAttemptId,
                failureCode: permanentFailureCode,
                updatedAt: dependencies.now(),
              });
              compensationStarted = true;
              if (
                (permanentFailureCode ===
                  "multipart_completion_invalid_parts" ||
                  permanentFailureCode ===
                    "upload_reconciliation_exhausted") &&
                compensating.providerUploadId
              ) {
                providerOperation = "abort";
                await runProviderOperation((signal) =>
                  dependencies.storage.abortMultipart({
                    storageKey: compensating.storageKey,
                    providerUploadId: compensating.providerUploadId!,
                    signal,
                  }),
                );
              } else if (compensating.transferKind === "single") {
                providerOperation = "delete";
                await runProviderOperation((signal) =>
                  dependencies.storage.deleteExactObject(
                    compensating.storageKey,
                    signal,
                  ),
                );
              }
              await dependencies.persistence.settleTerminal({
                sessionId: session.id,
                reconciliationAttemptId,
                status: "failed",
                failureCode: permanentFailureCode,
                updatedAt: dependencies.now(),
              });
              settled += 1;
              diagnose(session.id, "reconciliation", "failed", {
                state: session.status,
                providerOperation,
                providerCallCount,
                failureCode: permanentFailureCode,
                durationMs: dependencies.now().getTime() - attemptStartedAtMs,
              });
              return;
            } catch (settlementError) {
              if (
                settlementError instanceof
                UploadSessionReconciliationClaimLostError
              ) {
                return;
              }
            }
          }
          const retryDelayMs = reconciliationRetryDelayMs(
            session.reconciliationAttemptCount,
          );
          const nextRetryAt = new Date(
            dependencies.now().getTime() + retryDelayMs,
          );
          if (session.status === "uploading" && session.cleanupRetryAt) {
            await dependencies.persistence.recordCleanupRetry({
              sessionId: session.id,
              failureCode: "duplicate_upload_cleanup_failed",
              cleanupRetryAt: nextRetryAt,
              reconciliationAttemptId,
              updatedAt: dependencies.now(),
            });
          }
          try {
            const deferredFailureCode =
              session.status === "uploading" && session.cleanupRetryAt
                ? "duplicate_upload_cleanup_failed"
                : "upload_reconciliation_deferred";
            await dependencies.persistence.deferReconciliation({
              sessionId: session.id,
              failureCode: deferredFailureCode,
              reconcileAt: nextRetryAt,
              reconciliationAttemptId,
              updatedAt: dependencies.now(),
            });
          } catch (deferError) {
            if (
              deferError instanceof UploadSessionReconciliationClaimLostError
            ) {
              return;
            }
            throw deferError;
          }
          deferred += 1;
          diagnose(session.id, "reconciliation", "failed", {
            state: session.status,
            providerOperation,
            providerCallCount,
            failureCode:
              session.status === "uploading" && session.cleanupRetryAt
                ? "duplicate_upload_cleanup_failed"
                : "upload_reconciliation_deferred",
            durationMs: dependencies.now().getTime() - attemptStartedAtMs,
            nextRetryAt: nextRetryAt.toISOString(),
          });
        }
      };
      await processCandidate(candidate);
      return { claimed, settled, deferred };
    },
  };
}

function configuredInteger(
  env: ServiceEnvironment,
  name: string,
  fallback: number,
  limits: { minimum: number; maximum: number },
) {
  const raw = env[name]?.trim();
  const value = raw === undefined || raw === "" ? fallback : Number(raw);
  if (
    !Number.isSafeInteger(value) ||
    value < limits.minimum ||
    value > limits.maximum
  ) {
    throw new Error(
      `${name} must be an integer between ${limits.minimum} and ${limits.maximum}`,
    );
  }
  return value;
}

export function uploadSessionConfigFromEnv(
  env: ServiceEnvironment = readServiceEnvironment(),
): UploadSessionConfig {
  const maximumSourceBytes = MAX_UPLOAD_SIZE_BYTES;
  return defaultUploadSessionConfig({
    maximumSourceBytes,
    smallFileThresholdBytes: configuredInteger(
      env,
      "UPLOAD_SINGLE_PUT_THRESHOLD_BYTES",
      100 * MEBIBYTE,
      { minimum: 1, maximum: maximumSourceBytes },
    ),
    multipartPartSizeBytes: configuredInteger(
      env,
      "UPLOAD_MULTIPART_PART_SIZE_BYTES",
      16 * MEBIBYTE,
      { minimum: 5 * MEBIBYTE, maximum: maximumSourceBytes },
    ),
    multipartConcurrency: configuredInteger(
      env,
      "UPLOAD_MULTIPART_CONCURRENCY",
      4,
      { minimum: 1, maximum: 16 },
    ),
    maximumMultipartParts: configuredInteger(
      env,
      "UPLOAD_MAXIMUM_MULTIPART_PARTS",
      10_000,
      { minimum: 1, maximum: 10_000 },
    ),
    maximumGrantParts: configuredInteger(
      env,
      "UPLOAD_MAXIMUM_GRANT_PARTS",
      16,
      { minimum: 1, maximum: 16 },
    ),
    uploadGrantTtlSeconds: configuredInteger(
      env,
      "UPLOAD_GRANT_TTL_SECONDS",
      15 * 60,
      { minimum: 60, maximum: MAX_UPLOAD_GRANT_TTL_SECONDS },
    ),
    sessionIdleMs: configuredInteger(
      env,
      "UPLOAD_SESSION_IDLE_MS",
      24 * 60 * 60 * 1_000,
      { minimum: 60_000, maximum: 6 * 24 * 60 * 60 * 1_000 },
    ),
    sessionHardLifetimeMs: configuredInteger(
      env,
      "UPLOAD_SESSION_HARD_LIFETIME_MS",
      6 * 24 * 60 * 60 * 1_000,
      { minimum: 60 * 60 * 1_000, maximum: 6 * 24 * 60 * 60 * 1_000 },
    ),
    reconciliationLeaseMs: configuredInteger(
      env,
      "UPLOAD_RECONCILIATION_LEASE_MS",
      60_000,
      { minimum: 10_000, maximum: 5 * 60 * 1_000 },
    ),
    reconciliationOperationDeadlineMs: configuredInteger(
      env,
      "UPLOAD_RECONCILIATION_OPERATION_DEADLINE_MS",
      10_000,
      { minimum: 1_000, maximum: 60_000 },
    ),
    reconciliationMaximumAttempts: configuredInteger(
      env,
      "UPLOAD_RECONCILIATION_MAX_ATTEMPTS",
      8,
      { minimum: 1, maximum: 32 },
    ),
    reconciliationProviderCallBudget: configuredInteger(
      env,
      "UPLOAD_RECONCILIATION_PROVIDER_CALL_BUDGET",
      20,
      { minimum: 1, maximum: 64 },
    ),
    reconciliationBackoffBaseMs: configuredInteger(
      env,
      "UPLOAD_RECONCILIATION_BACKOFF_BASE_MS",
      5_000,
      { minimum: 1_000, maximum: 60_000 },
    ),
    reconciliationBackoffCeilingMs: configuredInteger(
      env,
      "UPLOAD_RECONCILIATION_BACKOFF_CEILING_MS",
      15 * 60 * 1_000,
      { minimum: 5_000, maximum: 60 * 60 * 1_000 },
    ),
  });
}


async function admitTerminatedUploadCleanup(tx: Prisma.TransactionClient, session: PrismaUploadSession, now: Date) {
  await admitMediaCleanupObligations(tx, [session.storageKey, uploadThumbnailKey(session.id)].map(objectKey => ({
    origin: "upload_session_termination" as const,
    cleanupClass: "upload_source" as const,
    projectId: session.preallocatedProjectId,
    objectKey,
    notBefore: new Date(now.getTime() + (objectKey === session.storageKey ? SINGLE_PUT_CLEANUP_DELAY_MS : 120_000)),
  })));
}

function completionPartsFromJson(value: Prisma.JsonValue | null) {
  const parsed = uploadCompletionIntentSchema.safeParse(value);
  return {
    parts: parsed.success ? parsed.data.parts : null,
    malformed: value !== null && !parsed.success,
  };
}

function fromPrismaUploadSession(row: PrismaUploadSession): UploadSessionRecord {
  const completionIntent = completionPartsFromJson(row.completionParts);
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    actorUserId: row.actorUserId,
    clientIdempotencyKey: row.clientIdempotencyKey,
    immutableInputFingerprint: row.immutableInputFingerprint,
    preallocatedProjectId: row.preallocatedProjectId,
    title: row.title,
    fileName: row.fileName,
    fileSizeBytes: Number(row.fileSizeBytes),
    contentType: row.contentType,
    browserFingerprint: row.browserFingerprint,
    brandTemplateId: row.brandTemplateId,
    brandSnapshot: row.brandSnapshot,
    brandProfileId: row.brandProfileId,
    brandProfileSnapshot: row.brandProfileSnapshot,
    generation: row.generationSettings,
    transferKind: row.transferKind,
    partSizeBytes: row.partSizeBytes,
    partCount: row.partCount,
    storageKey: row.storageKey,
    providerUploadId: row.providerUploadId,
    admissionAttemptId: row.admissionAttemptId,
    admissionClaimExpiresAt: row.admissionClaimExpiresAt,
    admissionPreparedAt: row.admissionPreparedAt,
    completionParts: completionIntent.parts,
    completionIntentMalformed: completionIntent.malformed,
    queuedJobId: row.queuedJobId,
    failureCode: row.failureCode,
    cleanupRetryAt: row.cleanupRetryAt,
    reconcileAt: row.reconcileAt,
    reconciliationAttemptId: row.reconciliationAttemptId,
    reconciliationLeaseExpiresAt: row.reconciliationLeaseExpiresAt,
    reconciliationAttemptCount: row.reconciliationAttemptCount,
    status: row.status,
    expiresAt: row.expiresAt,
    hardExpiresAt: row.hardExpiresAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

async function waitForSessionState(
  sessionId: string,
  isSettled: (session: UploadSessionRecord) => boolean,
) {
  for (let attempt = 0; attempt < 1_200; attempt += 1) {
    const row = await requirePrisma().uploadSession.findUnique({
      where: { id: sessionId },
    });
    if (!row) throw new Error("Upload Session not found");
    const session = fromPrismaUploadSession(row);
    if (isSettled(session)) return session;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const row = await requirePrisma().uploadSession.findUnique({
    where: { id: sessionId },
  });
  if (!row) throw new Error("Upload Session not found");
  return fromPrismaUploadSession(row);
}


async function guardUploadEpoch(tx:Prisma.TransactionClient,expected?:number){const current=await readExecutionAdmission(tx);if(expected!==undefined&&expected!==current.epoch)throw new Error("upload_execution_epoch_changed");}
function fencedUploadPersistence(executionEpoch:number):UploadSessionPersistence {return {...prismaUploadSessionPersistence,
 claimAdmission:(input)=>prismaUploadSessionPersistence.claimAdmission({...input,executionEpoch}),
 prepareAdmission:(input)=>prismaUploadSessionPersistence.prepareAdmission({...input,executionEpoch}),
 bindMultipartProvider:(input)=>prismaUploadSessionPersistence.bindMultipartProvider({...input,executionEpoch}),
 markSingleReady:(input)=>prismaUploadSessionPersistence.markSingleReady({...input,executionEpoch}),
 releaseAdmissionClaim:(input)=>prismaUploadSessionPersistence.releaseAdmissionClaim({...input,executionEpoch}),
 replayHandoff:(input)=>prismaUploadSessionPersistence.replayHandoff({...input,executionEpoch}),
 handoff:(input)=>prismaUploadSessionPersistence.handoff({...input,executionEpoch}),
 recordFailure:(input)=>prismaUploadSessionPersistence.recordFailure({...input,executionEpoch}),
 recordCleanupRetry:(input)=>prismaUploadSessionPersistence.recordCleanupRetry({...input,executionEpoch}),
 markReconciling:(input)=>prismaUploadSessionPersistence.markReconciling({...input,executionEpoch}),
 claimReconciliation:(input)=>prismaUploadSessionPersistence.claimReconciliation({...input,executionEpoch}),
 renewReconciliationClaim:(input)=>prismaUploadSessionPersistence.renewReconciliationClaim({...input,executionEpoch}),
 beginDiscard:(input)=>prismaUploadSessionPersistence.beginDiscard({...input,executionEpoch}),
 releaseReconciliation:(input)=>prismaUploadSessionPersistence.releaseReconciliation({...input,executionEpoch}),
 beginCompensation:(input)=>prismaUploadSessionPersistence.beginCompensation({...input,executionEpoch}),
 settleTerminal:(input)=>prismaUploadSessionPersistence.settleTerminal({...input,executionEpoch}),
 deferReconciliation:(input)=>prismaUploadSessionPersistence.deferReconciliation({...input,executionEpoch}),
};}

export const prismaUploadSessionPersistence: UploadSessionPersistence = {
  async findByClientKey({ workspaceId, clientIdempotencyKey }) {
    return requirePrisma().$transaction(async tx=>{
      await readExecutionAdmission(tx);
    const row = await tx.uploadSession.findUnique({
      where: {
        workspaceId_clientIdempotencyKey: {
          workspaceId,
          clientIdempotencyKey,
        },
      },
    });
    if(row)await appendUploadSessionDispatch(tx,row);
    return row ? fromPrismaUploadSession(row) : null;
    });
  },
  async reserve(record, usage) {
    try {
      const row = await requirePrisma().$transaction(async (tx) => {
        const admission = await readExecutionAdmission(tx);
        // Replay durable identity under the same lock as quota admission.
        // A competing open may have committed while this one waited for the
        // last slot; its existing session must win before another reservation.
        await lockWorkspaceUsage(tx, record.workspaceId);
        const existing = await tx.uploadSession.findUnique({
          where: { workspaceId_clientIdempotencyKey: { workspaceId: record.workspaceId, clientIdempotencyKey: record.clientIdempotencyKey } },
        });
        if (existing) return existing;
        assertExecutionAdmissionOpen(admission);
        if (usage)
          await getProcessingUsage().reserve(tx, {
            workspaceId: record.workspaceId,
            projectId: record.preallocatedProjectId,
            actorUserId: record.actorUserId,
            intakeKind: "upload",
            declaredSeconds: usage.declaredSeconds,
          });
        const created=await tx.uploadSession.create({
        data: {
          id: record.id,
          workspaceId: record.workspaceId,
          actorUserId: record.actorUserId,
          clientIdempotencyKey: record.clientIdempotencyKey,
          immutableInputFingerprint: record.immutableInputFingerprint,
          preallocatedProjectId: record.preallocatedProjectId,
          title: record.title,
          fileName: record.fileName,
          fileSizeBytes: BigInt(record.fileSizeBytes),
          contentType: record.contentType,
          browserFingerprint: record.browserFingerprint,
          brandTemplateId: record.brandTemplateId,
          brandSnapshot:
            record.brandSnapshot === null
              ? Prisma.JsonNull
              : (record.brandSnapshot as Prisma.InputJsonValue),
          brandProfileId: record.brandProfileId,
          brandProfileSnapshot:
            record.brandProfileSnapshot === null
              ? Prisma.JsonNull
              : (record.brandProfileSnapshot as Prisma.InputJsonValue),
          generationSettings: record.generation as Prisma.InputJsonValue,
          transferKind: record.transferKind,
          partSizeBytes: record.partSizeBytes,
          partCount: record.partCount,
          storageKey: record.storageKey,
          status: "initiating",
          admissionAttemptId: record.admissionAttemptId,
          admissionClaimExpiresAt: new Date(record.createdAt.getTime() + 30_000),
          expiresAt: record.expiresAt,
          hardExpiresAt: record.hardExpiresAt,
          createdAt: record.createdAt,
        },
        });
        await appendUploadSessionDispatch(tx,created);return created;
      }, PROCESSING_USAGE_TRANSACTION);
      return { created: row.id === record.id, session: fromPrismaUploadSession(row) };
    } catch (error) {
      if (
        !(error instanceof Prisma.PrismaClientKnownRequestError) ||
        error.code !== "P2002"
      ) {
        throw error;
      }
      const row = await requirePrisma().uploadSession.findUnique({
        where: {
          workspaceId_clientIdempotencyKey: {
            workspaceId: record.workspaceId,
            clientIdempotencyKey: record.clientIdempotencyKey,
          },
        },
      });
      if (!row) throw error;
      return { created: false, session: fromPrismaUploadSession(row) };
    }
  },
  async claimAdmission({executionEpoch,
    sessionId,
    admissionAttemptId,
    claimExpiresAt,
    updatedAt,
  }) {
    return requirePrisma().$transaction(async tx=>{
      await guardUploadEpoch(tx,executionEpoch);
    const updated = await tx.uploadSession.updateMany({
      where: {
        id: sessionId,
        status: "initiating",
        providerUploadId: null,
        OR: [
          { admissionClaimExpiresAt: null },
          { admissionClaimExpiresAt: { lte: updatedAt } },
        ],
      },
      data: {
        admissionAttemptId,
        admissionClaimExpiresAt: claimExpiresAt,
        updatedAt,
      },
    });
    const row = await tx.uploadSession.findUnique({
      where: { id: sessionId },
    });
    if (!row) throw new Error("Upload Session not found");
    await appendUploadSessionDispatch(tx,row);
    return {
      claimed: updated.count === 1,
      session: fromPrismaUploadSession(row),
    };
    });
  },
  async prepareAdmission({executionEpoch,
    sessionId,
    admissionAttemptId,
    brandTemplateId,
    brandSnapshot,
    brandProfileId,
    brandProfileSnapshot,
    updatedAt,
  }) {
    return requirePrisma().$transaction(async tx=>{
      await guardUploadEpoch(tx,executionEpoch);
    const updated = await tx.uploadSession.updateMany({
      where: { id: sessionId, status: "initiating", admissionAttemptId },
      data: {
        brandTemplateId,
        brandSnapshot:
          brandSnapshot === null
            ? Prisma.JsonNull
            : (brandSnapshot as Prisma.InputJsonValue),
        brandProfileId,
        brandProfileSnapshot:
          brandProfileSnapshot === null
            ? Prisma.JsonNull
            : (brandProfileSnapshot as Prisma.InputJsonValue),
        admissionPreparedAt: updatedAt,
        updatedAt,
      },
    });
    const row = await tx.uploadSession.findUnique({
      where: { id: sessionId },
    });
    if (!row) throw new Error("Upload Session not found");
    if (updated.count !== 1) throw new UploadSessionAdmissionClaimLostError();
    await appendUploadSessionDispatch(tx,row);
    return fromPrismaUploadSession(row);
    });
  },
  async waitForAdmission(sessionId) {
    return waitForSessionState(
      sessionId,
      (session) => session.status !== "initiating" || !!session.providerUploadId,
    );
  },
  async bindMultipartProvider({executionEpoch,
    sessionId,
    admissionAttemptId,
    providerUploadId,
    updatedAt,
  }) {
    return requirePrisma().$transaction(async tx=>{
      await guardUploadEpoch(tx,executionEpoch);
    const updated = await tx.uploadSession.updateMany({
      where: {
        id: sessionId,
        status: "initiating",
        providerUploadId: null,
        admissionAttemptId,
      },
      data: {
        providerUploadId,
        providerInitiatedAt: updatedAt,
        status: "uploading",
        admissionAttemptId: null,
        admissionClaimExpiresAt: null,
        updatedAt,
      },
    });
    const row = await tx.uploadSession.findUnique({
      where: { id: sessionId },
    });
    if (!row) throw new Error("Upload Session not found");
    if (updated.count === 0 && !row.providerUploadId) {
      throw new UploadSessionAdmissionClaimLostError();
    }
    await appendUploadSessionDispatch(tx,row);
    return fromPrismaUploadSession(row);
    });
  },
  async markSingleReady({executionEpoch, sessionId, admissionAttemptId, updatedAt }) {
    return requirePrisma().$transaction(async tx=>{
      await guardUploadEpoch(tx,executionEpoch);
    const updated = await tx.uploadSession.updateMany({
      where: { id: sessionId, status: "initiating", admissionAttemptId },
      data: {
        status: "uploading",
        admissionAttemptId: null,
        admissionClaimExpiresAt: null,
        updatedAt,
      },
    });
    const row = await tx.uploadSession.findUnique({
      where: { id: sessionId },
    });
    if (!row) throw new Error("Upload Session not found");
    if (updated.count !== 1) throw new UploadSessionAdmissionClaimLostError();
    await appendUploadSessionDispatch(tx,row);
    return fromPrismaUploadSession(row);
    });
  },
  async releaseAdmissionClaim({executionEpoch, sessionId, admissionAttemptId, updatedAt }) {
    return requirePrisma().$transaction(async tx=>{
      await guardUploadEpoch(tx,executionEpoch);
    await tx.uploadSession.updateMany({
      where: {
        id: sessionId,
        status: "initiating",
        admissionAttemptId,
      },
      data: {
        admissionAttemptId: null,
        admissionClaimExpiresAt: updatedAt,
        updatedAt,
      },
    });
      const row=await tx.uploadSession.findUnique({where:{id:sessionId}});if(row)await appendUploadSessionDispatch(tx,row);
    });
  },
  async findByIdForWorkspace({ sessionId, workspaceId }) {
    const row = await requirePrisma().uploadSession.findFirst({
      where: { id: sessionId, workspaceId },
    });
    return row ? fromPrismaUploadSession(row) : null;
  },
  async renewTransferActivity({ sessionId, expiresAt, updatedAt }) {
    const updated = await requirePrisma().uploadSession.updateMany({
      where: {
        id: sessionId,
        status: "uploading",
        expiresAt: { gt: updatedAt },
        hardExpiresAt: { gt: updatedAt },
        reconciliationAttemptId: null,
      },
      data: { expiresAt, updatedAt },
    });
    const row = await requirePrisma().uploadSession.findUnique({
      where: { id: sessionId },
    });
    if (!row) throw new Error("Upload Session not found");
    if (updated.count !== 1) throw new UploadSessionInvalidStateError();
    return fromPrismaUploadSession(row);
  },
  async expireTransfer({ executionEpoch,sessionId, expiredAt }) {
    return requirePrisma().$transaction(async tx=>{
      await guardUploadEpoch(tx,executionEpoch);
    await tx.uploadSession.updateMany({
      where: {
        id: sessionId,
        status: "uploading",
        reconciliationAttemptId: null,
        OR: [
          { expiresAt: { lte: expiredAt } },
          { hardExpiresAt: { lte: expiredAt } },
        ],
      },
      data: {
        status: "compensating",
        failureCode: "upload_session_expired",
        reconcileAt: expiredAt,
        updatedAt: expiredAt,
      },
    });
    const row = await tx.uploadSession.findUnique({
      where: { id: sessionId },
    });
    if (!row) throw new Error("Upload Session not found");
    await appendUploadSessionDispatch(tx,row);
    return fromPrismaUploadSession(row);
    });
  },
  async beginFinalization({ executionEpoch,sessionId, parts, reconcileAt, updatedAt, callback }) {
    return requirePrisma().$transaction(async (tx) => {
      await guardUploadEpoch(tx,executionEpoch);
      const updated = await tx.uploadSession.updateMany({
        where: {
          id: sessionId,
          status: "uploading",
          expiresAt: { gt: updatedAt },
          hardExpiresAt: { gt: updatedAt },
          OR: [
            { reconciliationAttemptId: null },
            { reconciliationLeaseExpiresAt: { lte: updatedAt } },
          ],
        },
        data: {
          status: "finalizing",
          completionParts: {
            version: 1,
            parts,
          } satisfies Prisma.InputJsonValue,
          reconcileAt,
          reconciliationAttemptId: null,
          reconciliationLeaseExpiresAt: null,
          updatedAt,
        },
      });
      const row = await tx.uploadSession.findUnique({
        where: { id: sessionId },
      });
      if (!row) throw new Error("Upload Session not found");
      if (updated.count === 1 && callback) {
        await registerUploadCallback(tx, { workspaceId: row.workspaceId, sessionId, registration: callback });
      }
      await appendUploadSessionDispatch(tx,row);
      return {
        claimed: updated.count === 1,
        session: fromPrismaUploadSession(row),
      };
    });
  },
  async registerUploadCallback({ sessionId, workspaceId, callback }) {
    await ensureUploadCallback({ workspaceId, sessionId, registration: callback });
  },
  async replayHandoff({ executionEpoch, sessionId, workspaceId, actorUserId }) {
    return requirePrisma().$transaction(async (tx) => {
      await guardUploadEpoch(tx, executionEpoch);
      const row = await tx.uploadSession.findFirst({ where: { id: sessionId, workspaceId, actorUserId } });
      if (!row) throw new UploadSessionNotFoundError();
      if (row.status !== "queued_for_ingest" || !row.queuedJobId) throw new UploadSessionInvalidStateError();
      await getIngestJobLifecycle().queueExecutionWithinTransaction(tx, row.queuedJobId);
      return fromPrismaUploadSession(row);
    });
  },
  async handoff({executionEpoch,
    sessionId,
    queuedJobId,
    verifiedSizeBytes,
    verifiedContentType,
    verifiedEtag,
    reconciliationAttemptId,
    updatedAt,
  }) {
    const initial = await requirePrisma().uploadSession.findUnique({
      where: { id: sessionId },
    });
    if (!initial) throw new Error("Upload Session not found");
    if (initial.status === "queued_for_ingest") {
      return prismaUploadSessionPersistence.replayHandoff({ executionEpoch, sessionId, workspaceId: initial.workspaceId, actorUserId: initial.actorUserId });
    }
    const generation = initial.generationSettings as {
      notifyOnComplete?: boolean;
      languageCode?: unknown;
      contentPack?: unknown;
      finishing?: FinishingSettings | null;
      recipe?: { id: string; revision: number } | null;
    };
    // Auto (or a code outside the current catalog) is stored as no requested
    // language, never the literal "auto".
    const languageCode = sourceLanguageInputSchema.safeParse(generation.languageCode).data ?? null;
    const contentPack = contentPackSchema.parse(generation.contentPack);

    try {
      const settled = await requirePrisma().$transaction(async (tx) => {
      await guardUploadEpoch(tx,executionEpoch);
        await lockWorkspaceUsage(tx, initial.workspaceId);
        const current = await tx.uploadSession.findUnique({
          where: { id: sessionId },
        });
        if (!current) throw new Error("Upload Session not found");
        if (current.status === "queued_for_ingest") {
          if (!current.queuedJobId) throw new UploadSessionInvalidStateError();
          await getIngestJobLifecycle().queueExecutionWithinTransaction(tx, current.queuedJobId);
          return current;
        }
        if (
          (current.status !== "finalizing" && current.status !== "reconciling") ||
          (reconciliationAttemptId &&
            current.reconciliationAttemptId !== reconciliationAttemptId) ||
          (!reconciliationAttemptId &&
            current.reconciliationAttemptId !== null)
        ) {
          if (reconciliationAttemptId) {
            throw new UploadSessionReconciliationClaimLostError();
          }
          throw new Error("Upload Session is not ready for handoff");
        }
        // Lock surviving attribution through creation; a removed creator does
        // not prevent a durably admitted Upload Session from handing off.
        const creators = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT id FROM "User" WHERE id = ${current.actorUserId}::uuid FOR KEY SHARE
        `);
        const creatorUserId = creators[0]?.id ?? null;
        // The usage lock keeps this tier current. A deadline runs from handoff,
        // because a session can sit open for days before its Project exists.
        const workspace = await tx.workspace.findUniqueOrThrow({
          where: { id: current.workspaceId },
          select: { pricingTier: true, status: true },
        });
        // Closure sets `closed` under this same usage lock. A session admitted before it must not
        // create a Project after it: nothing is created, and the session moves to compensating so the
        // reconciler deletes the object and settles it (its reservation is returned on settlement).
        if (isClosedWorkspaceHandoff(workspace)) {
          const compensating = await tx.uploadSession.updateMany({
            where: { id: current.id, status: current.status, reconciliationAttemptId: reconciliationAttemptId ?? null },
            data: { status: "compensating", failureCode: UPLOAD_WORKSPACE_CLOSED_FAILURE_CODE, updatedAt },
          });
          if (compensating.count !== 1) throw new UploadSessionReconciliationClaimLostError();
          const moved = await tx.uploadSession.findUniqueOrThrow({ where: { id: current.id } });
          await appendUploadSessionDispatch(tx, moved);
          return moved;
        }
        const retention = retentionAssignmentForNewProject({ tier: workspace.pricingTier, createdAt: updatedAt });
        await tx.project.create({
          data: {
            id: current.preallocatedProjectId,
            workspaceId: current.workspaceId,
            createdByUserId: creatorUserId,
            updatedByUserId: creatorUserId,
            title: current.title,
            notifyOnComplete: generation.notifyOnComplete !== false,
            sourceMediaUrl: `r2://${readServiceEnvironment().R2_BUCKET ?? "unknown-bucket"}/${current.storageKey}`,
            sourceType: "upload",
            sourceInput: current.fileName,
            sourceStorageKey: current.storageKey,
            sourceMimeType: verifiedContentType,
            sourceSizeBytes: BigInt(verifiedSizeBytes),
            languageCode,
            ingestStatus: "queued",
            brandTemplateId: current.brandTemplateId,
            brandSnapshot: current.brandSnapshot ?? Prisma.JsonNull,
            brandProfileId: current.brandProfileId,
            brandProfileSnapshot: current.brandProfileSnapshot ?? Prisma.JsonNull,
            retentionPolicyKey: retention?.retentionPolicyKey ?? null,
            expiresAt: retention?.expiresAt ?? null,
            workflowEventSeq: 0,
            createdAt: current.createdAt,
          },
        });
        if (current.brandProfileId) {
          const profileSnapshot = current.brandProfileSnapshot as {
            style?: { templateId?: unknown } | null;
          } | null;
          const templateId =
            typeof profileSnapshot?.style?.templateId === "string"
              ? profileSnapshot.style.templateId
              : null;
          await tx.programAnalyticsEvent.create({
            data: {
              workspaceId: current.workspaceId,
              actorUserId: current.actorUserId,
              projectId: current.preallocatedProjectId,
              type: "brand_profile_applied",
              metadata: {
                profileId: current.brandProfileId,
                ...(templateId ? { templateId } : {}),
                assetKind: "profile",
                planTier: resolvePricingTier(workspace.pricingTier),
                outcome: "succeeded",
              },
            },
          });
        }
        const createdPack = await tx.contentPack.create({
          data: {
            projectId: current.preallocatedProjectId,
            ...intakeContentPackData({ ...generation, contentPack }),
          },
        });
        const ingest = getIngestJobLifecycle();
        await ingest.enqueue(tx, {
            id: queuedJobId,
            projectId: current.preallocatedProjectId,
            uploadSessionId: current.id,
            jobType: "upload_finalize",
            acquisition: freezeIngestAcquisition({ id: createdPack.id, draft: createdPack.draft, captionedVideo: parseStoredContentPack(createdPack).captionedVideo ?? null }),
            payload: {
              storageKey: current.storageKey,
              verifiedSizeBytes,
              verifiedContentType,
              verifiedEtag,
              uploadSessionId: current.id,
            },
        });
        const handoff = await tx.uploadSession.updateMany({
          where: {
            id: current.id,
            status: current.status,
            reconciliationAttemptId: reconciliationAttemptId ?? null,
          },
          data: {
            status: "queued_for_ingest",
            verifiedSizeBytes: BigInt(verifiedSizeBytes),
            verifiedContentType,
            queuedJobId,
            queuedAt: updatedAt,
            reconcileAt: null,
            reconciliationAttemptId: null,
            reconciliationLeaseExpiresAt: null,
            updatedAt,
          },
        });
        if (handoff.count !== 1) {
          throw new UploadSessionReconciliationClaimLostError();
        }
        return tx.uploadSession.findUniqueOrThrow({
          where: { id: current.id },
        });
      });
      return fromPrismaUploadSession(settled);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        const replay = await requirePrisma().uploadSession.findUnique({
          where: { id: sessionId },
        });
        if (replay?.status === "queued_for_ingest") {
          return prismaUploadSessionPersistence.replayHandoff({ executionEpoch, sessionId, workspaceId: replay.workspaceId, actorUserId: replay.actorUserId });
        }
      }
      throw error;
    }
  },
  async recordFailure({executionEpoch,
    sessionId,
    admissionAttemptId,
    status,
    failureCode,
    cleanupRetryAt,
    updatedAt,
  }) {
    return requirePrisma().$transaction(async (tx) => {
      await guardUploadEpoch(tx,executionEpoch);
    const updated = await tx.uploadSession.updateMany({
      where: {
        id: sessionId,
        ...(admissionAttemptId
          ? { admissionAttemptId, status: "initiating" as const }
          : {
              reconciliationAttemptId: null,
              status: { in: ["finalizing", "compensating"] },
            }),
      },
      data: {
        status,
        failureCode,
        cleanupRetryAt,
        admissionAttemptId: null,
        admissionClaimExpiresAt: null,
        updatedAt,
      },
    });
    const row = await tx.uploadSession.findUnique({
      where: { id: sessionId },
    });
    if (!row) throw new Error("Upload Session not found");
    if (updated.count !== 1) {
      if (admissionAttemptId) throw new UploadSessionAdmissionClaimLostError();
      throw new UploadSessionReconciliationClaimLostError();
    }
    if (status === "failed") {
      await admitTerminatedUploadCleanup(tx, row, updatedAt);
      await getProcessingUsage().release(tx, {
        projectId: row.preallocatedProjectId,
        reason: failureCode,
      });
      await emitUploadIntakeFinished(tx, { workspaceId: row.workspaceId, sessionId, status });
    }
    await appendUploadSessionDispatch(tx,row);
    return fromPrismaUploadSession(row);
    });
  },
  async recordCleanupRetry({executionEpoch,
    sessionId,
    failureCode,
    cleanupRetryAt,
    reconciliationAttemptId,
    updatedAt,
  }) {
    return requirePrisma().$transaction(async tx=>{
      await guardUploadEpoch(tx,executionEpoch);
    const updated = await tx.uploadSession.updateMany({
      where: {
        id: sessionId,
        reconciliationAttemptId: reconciliationAttemptId ?? null,
      },
      data: { failureCode, cleanupRetryAt, updatedAt },
    });
    const row = await tx.uploadSession.findUnique({
      where: { id: sessionId },
    });
    if (!row) throw new Error("Upload Session not found");
    if (updated.count !== 1) {
      throw new UploadSessionReconciliationClaimLostError();
    }
    await appendUploadSessionDispatch(tx,row);
    return fromPrismaUploadSession(row);
    });
  },
  async markReconciling({executionEpoch,
    sessionId,
    failureCode,
    reconcileAt,
    reconciliationAttemptId,
    updatedAt,
  }) {
    return requirePrisma().$transaction(async tx=>{
      await guardUploadEpoch(tx,executionEpoch);
    const updated = await tx.uploadSession.updateMany({
      where: {
        id: sessionId,
        status: { in: ["finalizing", "reconciling"] },
        reconciliationAttemptId: reconciliationAttemptId ?? null,
      },
      data: {
        status: "reconciling",
        failureCode,
        reconcileAt,
        reconciliationAttemptId: null,
        reconciliationLeaseExpiresAt: null,
        updatedAt,
      },
    });
    const row = await tx.uploadSession.findUnique({
      where: { id: sessionId },
    });
    if (!row) throw new Error("Upload Session not found");
    if (updated.count !== 1) {
      throw new UploadSessionReconciliationClaimLostError();
    }
    await appendUploadSessionDispatch(tx,row);
    return fromPrismaUploadSession(row);
    });
  },
  async readDueReconciliation({ now, sessionId }) {
    const row = await requirePrisma().uploadSession.findFirst({
      where: {
        id: discardUploadSessionSchema.shape.sessionId.parse(sessionId),
        OR: [
          {
            status: "uploading",
            OR: [
              { expiresAt: { lte: now } },
              { cleanupRetryAt: { lte: now } },
            ],
          },
          {
            status: "initiating",
            admissionClaimExpiresAt: { lte: now },
            OR: [{ reconcileAt: null }, { reconcileAt: { lte: now } }],
          },
          {
            status: { in: ["finalizing", "reconciling", "compensating"] },
            OR: [{ reconcileAt: null }, { reconcileAt: { lte: now } }],
          },
        ],
        AND: [
          {
            OR: [
              { reconciliationLeaseExpiresAt: null },
              { reconciliationLeaseExpiresAt: { lte: now } },
            ],
          },
        ],
      },
    });
    return row ? fromPrismaUploadSession(row) : null;
  },
  async claimReconciliation({executionEpoch,
    sessionId,
    reconciliationAttemptId,
    leaseExpiresAt,
    updatedAt,
  }) {
    return requirePrisma().$transaction(async tx=>{
      await guardUploadEpoch(tx,executionEpoch);
    const updated = await tx.uploadSession.updateMany({
      where: {
        id: sessionId,
        OR: [
          {
            status: "initiating",
            admissionClaimExpiresAt: { lte: updatedAt },
            OR: [
              { reconcileAt: null },
              { reconcileAt: { lte: updatedAt } },
            ],
          },
          {
            status: "uploading",
            OR: [
              { expiresAt: { lte: updatedAt } },
              { cleanupRetryAt: { lte: updatedAt } },
            ],
          },
          {
            status: { in: ["finalizing", "reconciling", "compensating"] },
            OR: [{ reconcileAt: null }, { reconcileAt: { lte: updatedAt } }],
          },
        ],
        AND: [
          {
            OR: [
              { reconciliationLeaseExpiresAt: null },
              { reconciliationLeaseExpiresAt: { lte: updatedAt } },
            ],
          },
        ],
      },
      data: {
        reconciliationAttemptId,
        reconciliationLeaseExpiresAt: leaseExpiresAt,
        reconciliationAttemptCount: { increment: 1 },
        updatedAt,
      },
    });
    const row = await tx.uploadSession.findUnique({
      where: { id: sessionId },
    });
    if (!row) throw new Error("Upload Session not found");
    await appendUploadSessionDispatch(tx,row);
    return {
      claimed: updated.count === 1,
      session: fromPrismaUploadSession(row),
    };
    });
  },
  async renewReconciliationClaim({executionEpoch,
    sessionId,
    reconciliationAttemptId,
    leaseExpiresAt,
    updatedAt,
  }) {
    return requirePrisma().$transaction(async tx=>{
      await guardUploadEpoch(tx,executionEpoch);
    const updated = await tx.uploadSession.updateMany({
      where: { id: sessionId, reconciliationAttemptId },
      data: {
        reconciliationLeaseExpiresAt: leaseExpiresAt,
        updatedAt,
      },
    });
    const row = await tx.uploadSession.findUnique({
      where: { id: sessionId },
    });
    if (!row) throw new Error("Upload Session not found");
    if (updated.count !== 1) {
      throw new UploadSessionReconciliationClaimLostError();
    }
    return fromPrismaUploadSession(row);
    });
  },
  async beginDiscard({executionEpoch,
    sessionId,
    reconciliationAttemptId,
    leaseExpiresAt,
    updatedAt,
  }) {
    return requirePrisma().$transaction(async tx=>{
      await guardUploadEpoch(tx,executionEpoch);
    const updated = await tx.uploadSession.updateMany({
      where: {
        id: sessionId,
        status: "uploading",
        OR: [
          { reconciliationAttemptId: null },
          { reconciliationLeaseExpiresAt: { lte: updatedAt } },
        ],
      },
      data: {
        status: "compensating",
        failureCode: "user_discarded",
        reconcileAt: updatedAt,
        reconciliationAttemptId,
        reconciliationLeaseExpiresAt: leaseExpiresAt,
        reconciliationAttemptCount: { increment: 1 },
        updatedAt,
      },
    });
    const row = await tx.uploadSession.findUnique({
      where: { id: sessionId },
    });
    if (!row) throw new Error("Upload Session not found");
    await appendUploadSessionDispatch(tx,row);
    return {
      claimed: updated.count === 1,
      session: fromPrismaUploadSession(row),
    };
    });
  },
  async releaseReconciliation({executionEpoch,
    sessionId,
    reconciliationAttemptId,
    updatedAt,
  }) {
    return requirePrisma().$transaction(async tx=>{
      await guardUploadEpoch(tx,executionEpoch);
    const updated = await tx.uploadSession.updateMany({
      where: { id: sessionId, reconciliationAttemptId },
      data: {
        reconcileAt: null,
        reconciliationAttemptId: null,
        reconciliationLeaseExpiresAt: null,
        updatedAt,
      },
    });
    const row = await tx.uploadSession.findUnique({
      where: { id: sessionId },
    });
    if (!row) throw new Error("Upload Session not found");
    if (updated.count !== 1) {
      throw new UploadSessionReconciliationClaimLostError();
    }
    await appendUploadSessionDispatch(tx,row);
    return fromPrismaUploadSession(row);
    });
  },
  async beginCompensation({executionEpoch,
    sessionId,
    reconciliationAttemptId,
    failureCode,
    updatedAt,
  }) {
    return requirePrisma().$transaction(async tx=>{
      await guardUploadEpoch(tx,executionEpoch);
    const updated = await tx.uploadSession.updateMany({
      where: {
        id: sessionId,
        status: {
          in: ["initiating", "uploading", "finalizing", "reconciling"],
        },
        reconciliationAttemptId,
      },
      data: { status: "compensating", failureCode, updatedAt },
    });
    const row = await tx.uploadSession.findUnique({
      where: { id: sessionId },
    });
    if (!row) throw new Error("Upload Session not found");
    if (updated.count !== 1) {
      throw new UploadSessionReconciliationClaimLostError();
    }
    await appendUploadSessionDispatch(tx,row);
    return fromPrismaUploadSession(row);
    });
  },
  async settleTerminal({executionEpoch,
    sessionId,
    reconciliationAttemptId,
    status,
    failureCode,
    updatedAt,
  }) {
    return requirePrisma().$transaction(async (tx) => {
      await guardUploadEpoch(tx,executionEpoch);
    const updated = await tx.uploadSession.updateMany({
      where: { id: sessionId, status: "compensating", reconciliationAttemptId },
      data: {
        status,
        failureCode,
        reconcileAt: null,
        cleanupRetryAt: null,
        reconciliationAttemptId: null,
        reconciliationLeaseExpiresAt: null,
        updatedAt,
      },
    });
    const row = await tx.uploadSession.findUnique({
      where: { id: sessionId },
    });
    if (!row) throw new Error("Upload Session not found");
    if (updated.count !== 1) {
      throw new UploadSessionReconciliationClaimLostError();
    }
    // An Upload Session that ends without a handoff returns its reservation.
    await admitTerminatedUploadCleanup(tx, row, updatedAt);
    await getProcessingUsage().release(tx, {
      projectId: row.preallocatedProjectId,
      reason: failureCode,
    });
    await emitUploadIntakeFinished(tx, { workspaceId: row.workspaceId, sessionId, status });
    await appendUploadSessionDispatch(tx,row);
    return fromPrismaUploadSession(row);
    });
  },
  async deferReconciliation({executionEpoch,
    sessionId,
    reconciliationAttemptId,
    failureCode,
    reconcileAt,
    updatedAt,
  }) {
    return requirePrisma().$transaction(async tx=>{
      await guardUploadEpoch(tx,executionEpoch);
    const release = {
      reconcileAt,
      reconciliationAttemptId: null,
      reconciliationLeaseExpiresAt: null,
      updatedAt,
    };
    // The claim fence holds the status still, so at most one update matches.
    const updated =
      (
        await tx.uploadSession.updateMany({
          where: {
            id: sessionId,
            reconciliationAttemptId,
            status: { not: "compensating" },
          },
          data: { failureCode, ...release },
        })
      ).count ||
      (
        await tx.uploadSession.updateMany({
          where: { id: sessionId, reconciliationAttemptId, status: "compensating" },
          data: release,
        })
      ).count;
    const row = await tx.uploadSession.findUnique({
      where: { id: sessionId },
    });
    if (!row) throw new Error("Upload Session not found");
    if (updated !== 1) {
      throw new UploadSessionReconciliationClaimLostError();
    }
    await appendUploadSessionDispatch(tx,row);
    return fromPrismaUploadSession(row);
    });
  },
};

function permanentMultipartCompletionFailure(error: unknown) {
  if (typeof error !== "object" || error === null) return null;
  const candidate = error as {
    name?: unknown;
    code?: unknown;
    Code?: unknown;
    $metadata?: { httpStatusCode?: unknown };
  };
  const identity = [candidate.name, candidate.code, candidate.Code]
    .filter((value): value is string => typeof value === "string")
    .join(" ");
  const status = candidate.$metadata?.httpStatusCode;
  if (/invalidpart|invalidpartorder|entitytoosmall/i.test(identity)) {
    return "multipart_completion_invalid_parts";
  }
  if (/nosuchbucket/i.test(identity)) {
    return "multipart_completion_bucket_missing";
  }
  if (status === 403 || /accessdenied|forbidden/i.test(identity)) {
    return "multipart_completion_access_denied";
  }
  if (status === 404 || /(^|\s)notfound($|\s)/i.test(identity)) {
    return "multipart_completion_unknown_not_found";
  }
  return null;
}

function permanentCleanupFailure(error: unknown) {
  if (typeof error !== "object" || error === null) return null;
  const candidate = error as {
    name?: unknown;
    code?: unknown;
    Code?: unknown;
    $metadata?: { httpStatusCode?: unknown };
  };
  const identity = [candidate.name, candidate.code, candidate.Code]
    .filter((value): value is string => typeof value === "string")
    .join(" ");
  if (
    candidate.$metadata?.httpStatusCode === 403 ||
    /accessdenied|forbidden/i.test(identity)
  ) {
    return "upload_cleanup_access_denied";
  }
  if (/nosuchbucket/i.test(identity)) {
    return "upload_cleanup_bucket_missing";
  }
  return null;
}

const r2UploadSessionStorage: UploadSessionStorage = {
  async grantSinglePut({ storageKey, contentType, expiresInSeconds }) {
    return {
      url: await presignSingleUploadUrl({
        key: storageKey,
        contentType,
        expiresIn: expiresInSeconds,
      }),
    };
  },
  async createMultipart({ storageKey, contentType, metadata, signal }) {
    const created = await createMultipartUpload({
      key: storageKey,
      contentType,
      metadata,
      signal,
    });
    return { providerUploadId: created.uploadId };
  },
  async grantMultipartParts({
    storageKey,
    providerUploadId,
    partNumbers,
    expiresInSeconds,
  }) {
    return presignMultipartPartUrls({
      key: storageKey,
      uploadId: providerUploadId,
      partNumbers,
      expiresIn: expiresInSeconds,
    });
  },
  async completeMultipart({ storageKey, providerUploadId, parts, signal }) {
    await completeMultipartUpload({
      key: storageKey,
      uploadId: providerUploadId,
      etags: parts,
      signal,
    });
  },
  async listMultipartParts({
    storageKey,
    providerUploadId,
    signal,
    onProviderCall,
  }) {
    return listUploadedParts({
      key: storageKey,
      uploadId: providerUploadId,
      signal,
      onProviderCall,
    });
  },
  async headExactObject(storageKey, signal) {
    try {
      const object = await headObject(storageKey, { signal });
      if (object.sizeBytes === null) {
        throw new UploadSessionStorageProbeError("invalid_metadata");
      }
      return {
        sizeBytes: object.sizeBytes,
        contentType: object.contentType,
        etag: object.etag,
      };
    } catch (error) {
      if (error instanceof UploadSessionStorageProbeError) throw error;
      const disposition = classifyR2StorageError(error);
      throw new UploadSessionStorageProbeError(
        disposition === "storage_object_missing"
          ? "missing"
          : disposition === "storage_access_denied"
            ? "access_denied"
            : "unavailable",
      );
    }
  },
  async headExactObjectIfExists(storageKey, signal) {
    try {
      return await this.headExactObject(storageKey, signal);
    } catch (error) {
      if (
        error instanceof UploadSessionStorageProbeError &&
        error.disposition === "missing"
      ) {
        return null;
      }
      throw error;
    }
  },
  async listExactKeyMultipartUploads(storageKey, signal, onProviderCall) {
    try {
      return (await listExactKeyMultipartUploads({
        key: storageKey,
        signal,
        onProviderCall,
      })).map(
        (upload) => ({
          providerUploadId: upload.uploadId,
          initiatedAt: upload.initiatedAt,
        }),
      );
    } catch (error) {
      if (error instanceof InvalidMultipartUploadIdentityError) {
        throw new UploadSessionProviderIdentityError();
      }
      throw error;
    }
  },
  async abortMultipart({ storageKey, providerUploadId, signal }) {
    try {
      await abortMultipartUpload({
        key: storageKey,
        uploadId: providerUploadId,
        signal,
      });
    } catch (error) {
      if (!isExactMissingMultipartUploadError(error)) throw error;
    }
  },
  async deleteExactObject(storageKey, signal) {
    await deleteObject(storageKey, { signal });
  },
};

const productionUploadSessionModule = (executionEpoch?:number) => createUploadSessionModule({
  config: uploadSessionConfigFromEnv(),
  persistence: executionEpoch===undefined?prismaUploadSessionPersistence:fencedUploadPersistence(executionEpoch),
  storage: r2UploadSessionStorage,
  admission: {
    async resolveBrand(input) {
      const actor = await workspaceService.requireActor(input.actorUserId, input.workspaceId, "content.view");
      const profileId = input.brandProfileId ?? (input.useDefaultBrandProfile ? await brandProfileService.getApplicableDefaultId(actor) : null);
      if (profileId) {
        const resolved = await brandProfileService.resolveForProject(actor, {
          profileId,
          templateId: input.brandTemplateId,
        });
        return {
          templateId: resolved.templateId,
          snapshot: resolved.templateSnapshot,
          profileId: resolved.profileId,
          profileSnapshot: resolved.profileSnapshot,
        };
      }
      const template = await brandTemplateService.resolveSnapshotForUser(
        actor.workspaceOwnerUserId,
        input.brandTemplateId,
        { workspaceId: input.workspaceId, actorUserId: input.actorUserId },
      );
      return template
        ? { templateId: template.templateId, snapshot: template.snapshot, profileId: null, profileSnapshot: null }
        : null;
    },
  },
  now: () => new Date(),
  createId: randomUUID,
  diagnose(event) {
    console.warn(JSON.stringify(uploadSessionDiagnosticRecord(event)));
  },
});

export class UploadSessionService {
  async open(
    scope: ActorScope,
    input: ValidatedOpenUploadSessionInput,
    /** `firstParty`: the browser's own upload form, whose Finishing is admitted here.
     * Integrations admit theirs under their own transport rules first. */
    options: { recipe?: RecipeUse; firstParty?: boolean } = {},
  ) {
    const startedAt = performance.now();
    const parsed = openUploadSessionSchema.parse(input);
    const finishing = options.firstParty ? parsed.generationContext?.finishing : undefined;
    const contentPack = parsed.generationContext?.contentPack;
    // Only integrations name a Recipe; the browser always sends its settings.
    if (parsed.recipeId !== options.recipe?.id) {
      throw new ExpectedDomainFailureError({
        code: "upload_recipe_unsupported",
        kind: "invalid",
        message: "Recipes apply to assistant and API uploads. Send the upload's settings explicitly.",
      });
    }
    const { actorUserId, workspaceId } = scope;
    await workspaceService.requireActor(
      actorUserId,
      workspaceId,
      "processing.consume",
    );
    const result = await productionUploadSessionModule().open({
      actorUserId,
      workspaceId: workspaceId,
      clientIdempotencyKey: parsed.clientIdempotencyKey,
      title: parsed.title,
      source: parsed.source,
      brandTemplateId: parsed.brandTemplateId ?? null,
      brandProfileId: parsed.brandProfileId ?? null,
      // Browser intake always states its choice; only an omitted field means default.
      useDefaultBrandProfile: parsed.brandProfileId === undefined,
      generation: parsed.generationContext ?? null,
      notifyOnComplete: parsed.notifyOnComplete,
      ...(options.recipe && { recipe: options.recipe }),
      ...(finishing && contentPack && { admitNew: () => admitFirstPartyFinishing(scope, finishing, contentPack.defaultAspectRatio) }),
      declaredDurationSeconds: parsed.declaredDurationSeconds ?? null,
      transfer: parsed.transfer,
    });
    console.warn(
      JSON.stringify({
        level: "info",
        message: "upload_session_opened",
        uploadSessionId: result.sessionId,
        workspaceId: workspaceId,
        state: result.outcome,
        transferKind:
          result.outcome === "uploading" ? result.transfer.kind : null,
        partCount:
          result.outcome === "uploading" && result.transfer.kind === "multipart"
            ? result.transfer.partCount
            : 1,
        expectedProviderOperations:
          result.outcome !== "uploading"
            ? null
            : result.transfer.kind === "single"
              ? { putObject: 1, headObject: 1 }
              : {
                  createMultipartUpload: 1,
                  uploadPart: result.transfer.partCount,
                  completeMultipartUpload: 1,
                  headObject: 1,
                },
        firstGrantLatencyMs: Math.round(performance.now() - startedAt),
        terminalOutcome:
          result.outcome === "queued_for_ingest" ? "queued_for_ingest" : null,
      }),
    );
    return result;
  }

  async finalize(
    scope: ActorScope,
    input: ValidatedFinalizeUploadSessionInput,
    options: Pick<IntegrationMutation, "callback"> = {},
  ) {
    const startedAt = performance.now();
    const parsed = finalizeUploadSessionSchema.parse(input);
    const { actorUserId, workspaceId } = scope;
    await workspaceService.requireActor(
      actorUserId,
      workspaceId,
      "processing.consume",
    );
    if (parsed.thumbnail) {
      try { await saveUploadThumbnail(requirePrisma(), scope, parsed.sessionId, parsed.thumbnail); }
      catch { console.warn(JSON.stringify({ level: "warn", message: "upload_thumbnail_unavailable", uploadSessionId: parsed.sessionId })); }
    }
    const result = await productionUploadSessionModule().finalize({
      actorUserId,
      workspaceId: workspaceId,
      sessionId: parsed.sessionId,
      parts: parsed.parts,
      callback: prepareUploadCallback(options),
    });
    console.warn(
      JSON.stringify({
        level: "info",
        message: "upload_session_finalized",
        uploadSessionId: result.sessionId,
        workspaceId: workspaceId,
        state: result.outcome,
        finalizeDurationMs: Math.round(performance.now() - startedAt),
        completionPartCount: parsed.parts.length,
        terminalOutcome:
          result.outcome === "queued_for_ingest" ? "queued_for_ingest" : null,
      }),
    );
    return result;
  }

  async grant(
    scope: ActorScope,
    input: ValidatedGrantUploadPartsInput,
  ) {
    const parsed = grantUploadPartsSchema.parse(input);
    const { actorUserId, workspaceId } = scope;
    await workspaceService.requireActor(
      actorUserId,
      workspaceId,
      "processing.consume",
    );
    const startedAt = performance.now();
    const result = await productionUploadSessionModule().grant({
      actorUserId,
      workspaceId: workspaceId,
      sessionId: parsed.sessionId,
      partNumbers: parsed.partNumbers,
    });
    console.warn(
      JSON.stringify({
        level: "info",
        message: "upload_session_grant_issued",
        uploadSessionId: result.sessionId,
        workspaceId: workspaceId,
        grantedPartCount: result.grants.length,
        providerOperationClass: "upload_part",
        plannedProviderCallCount: result.grants.length,
        grantLatencyMs: Math.round(performance.now() - startedAt),
      }),
    );
    return result;
  }

  /** The Recipe and revision the caller's own Upload Session opened with, kept
   * in its settings; null when it opened with explicit ones. */
  async recipeUsed(scope: ActorScope, sessionId: string) {
    await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "processing.consume");
    const record = await prismaUploadSessionPersistence.findByIdForWorkspace({ sessionId, workspaceId: scope.workspaceId });
    if (!record || record.actorUserId !== scope.actorUserId) throw new UploadSessionNotFoundError();
    const recipe = acceptedRecipeSchema.safeParse((record.generation as { recipe?: unknown } | null)?.recipe);
    return recipe.success ? recipe.data : null;
  }

  /** Reads the caller's own Upload Session by ID, for API callers that
   * address sessions by ID rather than by browser key and fingerprint. */
  async statusById(scope: ActorScope, sessionId: string) {
    await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "processing.consume");
    return this.ownStatus(scope, await prismaUploadSessionPersistence.findByIdForWorkspace({ sessionId, workspaceId: scope.workspaceId }));
  }

  /** Reads the caller's own Upload Session by its stored key. Integrations
   * use this instead of the browser key-and-fingerprint check. */
  async statusByClientKey(scope: ActorScope, clientIdempotencyKey: string) {
    await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "processing.consume");
    return this.ownStatus(scope, await prismaUploadSessionPersistence.findByClientKey({ workspaceId: scope.workspaceId, clientIdempotencyKey }));
  }

  /** Whether the caller already has an Upload Session under this stored key. A
   * lookup only: it starts no reconciliation and authorizes no new upload, so a
   * handoff past its expiry can learn whether there is something to resume. */
  async hasOwnSessionByClientKey(scope: ActorScope, clientIdempotencyKey: string) {
    await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "processing.consume");
    const session = await prismaUploadSessionPersistence.findByClientKey({ workspaceId: scope.workspaceId, clientIdempotencyKey });
    return session !== null && session.actorUserId === scope.actorUserId;
  }

  private async ownStatus(scope: ActorScope, session: UploadSessionRecord | null) {
    if (!session || session.actorUserId !== scope.actorUserId) throw new UploadSessionNotFoundError();
    return productionUploadSessionModule().status({
      actorUserId: scope.actorUserId,
      workspaceId: scope.workspaceId,
      clientIdempotencyKey: session.clientIdempotencyKey,
      sessionId: session.id,
      browserFingerprint: session.browserFingerprint,
    });
  }

  async status(
    scope: ActorScope,
    input: ValidatedReadUploadSessionInput,
  ) {
    const parsed = readUploadSessionSchema.parse(input);
    const { actorUserId, workspaceId } = scope;
    await workspaceService.requireActor(
      actorUserId,
      workspaceId,
      "processing.consume",
    );
    const result = await productionUploadSessionModule().status({
      actorUserId,
      workspaceId: workspaceId,
      clientIdempotencyKey: parsed.clientIdempotencyKey,
      sessionId: parsed.sessionId,
      browserFingerprint: parsed.browserFingerprint,
    });
    console.warn(
      JSON.stringify({
        level: "info",
        message: "upload_session_resumed",
        uploadSessionId: result.sessionId,
        workspaceId: workspaceId,
        state: result.outcome,
        terminalOutcome:
          result.outcome === "terminal"
            ? result.state
            : result.outcome === "queued_for_ingest"
              ? "queued_for_ingest"
              : null,
      }),
    );
    return result;
  }

  async discard(
    scope: ActorScope,
    input: ValidatedDiscardUploadSessionInput,
  ) {
    const parsed = discardUploadSessionSchema.parse(input);
    const { actorUserId, workspaceId } = scope;
    await workspaceService.requireActor(
      actorUserId,
      workspaceId,
      "processing.consume",
    );
    const result = await productionUploadSessionModule().discard({
      actorUserId,
      workspaceId: workspaceId,
      sessionId: parsed.sessionId,
    });
    console.warn(
      JSON.stringify({
        level: "info",
        message: "upload_session_discarded",
        uploadSessionId: result.sessionId,
        workspaceId: workspaceId,
        state: result.outcome,
        terminalOutcome: result.outcome === "discarded" ? "aborted" : null,
      }),
    );
    return result;
  }

  async reconcileSession(sessionId:string,executionEpoch:number,beforeProvider:(session:UploadSessionRecord)=>Promise<void>,beforeHttp:()=>Promise<void>) {
    return productionUploadSessionModule(executionEpoch).reconcileSession({sessionId,beforeProvider,beforeHttp});
  }

}

export const uploadSessionService = new UploadSessionService();
