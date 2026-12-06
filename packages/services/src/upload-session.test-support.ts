import { randomUUID } from "node:crypto";
import {
  defaultUploadSessionConfig,
  UPLOAD_WORKSPACE_CLOSED_FAILURE_CODE,
  UploadSessionAdmissionClaimLostError,
  UploadSessionInvalidStateError,
  UploadSessionNotFoundError,
  UploadSessionReconciliationClaimLostError,
  UploadSessionStorageProbeError,
  type UploadSessionModuleDependencies,
  type UploadSessionPersistence,
  type UploadSessionRecord,
  type UploadSessionStorage,
} from "./upload-session.service";
import type { CallbackRegistration } from "./completion-callback";
import { ExpectedDomainFailureError } from "./expected-domain-failure";

export function createInMemoryUploadSessionHarness() {
  const sessions: UploadSessionRecord[] = [];
  const callbacks = new Map<string, CallbackRegistration>();
  const providerInitiations: Array<{
    storageKey: string;
    providerUploadId: string;
  }> = [];
  const projects: Array<Record<string, unknown>> = [];
  const contentPacks: Array<Record<string, unknown>> = [];
  const ingestJobs: Array<Record<string, unknown>> = [];
  const uploadedParts = new Map<
    string,
    Array<{ partNumber: number; etag: string }>
  >();
  const providerUploads = new Map<
    string,
    {
      storageKey: string;
      contentType: string;
      sizeBytes: number;
      initiatedAt: Date;
    }
  >();
  const exactObjects = new Map<
    string,
    { sizeBytes: number; contentType: string }
  >();
  let sequence = 0;
  let quotaChecks = 0;
  let brandResolutions = 0;
  let providerCompletions = 0;
  let objectProbes = 0;
  let singlePuts = 0;
  let exactKeyListings = 0;
  let multipartPartListings = 0;
  let objectDeletes = 0;
  let failProviderBinding = false;
  let quotaFailure: Error | null = null;
  let providerCreationFailure: Error | null = null;
  let providerCompletionFailure: { error: Error; afterObjectCreation: boolean } | null =
    null;
  let handoffFailure: Error | null = null;
  const closedWorkspaces = new Set<string>();
  let nextProviderIdentity: string | null = null;
  let providerAbortFailure: Error | null = null;
  let objectProbeFailure:
    | "missing"
    | "access_denied"
    | "invalid_metadata"
    | "unavailable"
    | null = null;
  const providerAborts: string[] = [];

  const persistence: UploadSessionPersistence = {
    async findByClientKey({ workspaceId, clientIdempotencyKey }) {
      return (
        sessions.find(
          (session) =>
            session.workspaceId === workspaceId &&
            session.clientIdempotencyKey === clientIdempotencyKey,
        ) ?? null
      );
    },
    async reserve(record, usage) {
      const existing = sessions.find(
        (session) =>
          session.workspaceId === record.workspaceId &&
          session.clientIdempotencyKey === record.clientIdempotencyKey,
      );
      if (existing) return { created: false, session: existing };
      if (usage) {
        quotaChecks += 1;
        if (quotaFailure) throw quotaFailure;
      }
      sessions.push(record);
      return { created: true, session: record };
    },
    async claimAdmission({
      sessionId,
      admissionAttemptId,
      claimExpiresAt,
      updatedAt,
    }) {
      const session = sessions.find((candidate) => candidate.id === sessionId);
      if (!session) throw new Error("Upload Session reservation not found");
      const canClaim =
        session.status === "initiating" &&
        !session.providerUploadId &&
        (!session.admissionClaimExpiresAt ||
          session.admissionClaimExpiresAt.getTime() <= updatedAt.getTime());
      if (canClaim) {
        session.admissionAttemptId = admissionAttemptId;
        session.admissionClaimExpiresAt = claimExpiresAt;
        session.updatedAt = updatedAt;
      }
      return { claimed: canClaim, session };
    },
    async prepareAdmission({
      sessionId,
      admissionAttemptId,
      brandTemplateId,
      brandSnapshot,
      brandProfileId,
      brandProfileSnapshot,
      updatedAt,
    }) {
      const session = sessions.find((candidate) => candidate.id === sessionId);
      if (!session) throw new Error("Upload Session reservation not found");
      if (
        session.status !== "initiating" ||
        session.admissionAttemptId !== admissionAttemptId
      ) {
        throw new UploadSessionAdmissionClaimLostError();
      }
      session.brandTemplateId = brandTemplateId;
      session.brandSnapshot = brandSnapshot;
      session.brandProfileId = brandProfileId;
      session.brandProfileSnapshot = brandProfileSnapshot;
      session.admissionPreparedAt = updatedAt;
      session.updatedAt = updatedAt;
      return session;
    },
    async waitForAdmission(sessionId) {
      for (let attempt = 0; attempt < 1_200; attempt += 1) {
        const session = sessions.find((candidate) => candidate.id === sessionId);
        if (!session) throw new Error("Upload Session reservation not found");
        if (session.status !== "initiating" || session.providerUploadId) {
          return session;
        }
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
      const session = sessions.find((candidate) => candidate.id === sessionId);
      if (!session) throw new Error("Upload Session reservation not found");
      return session;
    },
    async bindMultipartProvider({
      sessionId,
      admissionAttemptId,
      providerUploadId,
      updatedAt,
    }) {
      if (failProviderBinding) {
        failProviderBinding = false;
        throw new Error("injected provider bind loss");
      }
      const session = sessions.find((candidate) => candidate.id === sessionId);
      if (!session) throw new Error("Upload Session reservation not found");
      if (
        session.status !== "initiating" ||
        session.providerUploadId ||
        session.admissionAttemptId !== admissionAttemptId
      ) {
        if (session.providerUploadId) return session;
        throw new UploadSessionAdmissionClaimLostError();
      }
      session.providerUploadId = providerUploadId;
      session.status = "uploading";
      session.admissionAttemptId = null;
      session.admissionClaimExpiresAt = null;
      session.updatedAt = updatedAt;
      return session;
    },
    async markSingleReady({ sessionId, admissionAttemptId, updatedAt }) {
      const session = sessions.find((candidate) => candidate.id === sessionId);
      if (!session) throw new Error("Upload Session reservation not found");
      if (
        session.status !== "initiating" ||
        session.admissionAttemptId !== admissionAttemptId
      ) {
        throw new UploadSessionAdmissionClaimLostError();
      }
      session.status = "uploading";
      session.admissionAttemptId = null;
      session.admissionClaimExpiresAt = null;
      session.updatedAt = updatedAt;
      return session;
    },
    async releaseAdmissionClaim({
      sessionId,
      admissionAttemptId,
      updatedAt,
    }) {
      const session = sessions.find((candidate) => candidate.id === sessionId);
      if (!session) throw new Error("Upload Session reservation not found");
      if (
        session.status === "initiating" &&
        session.admissionAttemptId === admissionAttemptId
      ) {
        session.admissionAttemptId = null;
        session.admissionClaimExpiresAt = updatedAt;
        session.updatedAt = updatedAt;
      }
    },
    async findByIdForWorkspace({ sessionId, workspaceId }) {
      return (
        sessions.find(
          (session) =>
            session.id === sessionId && session.workspaceId === workspaceId,
        ) ?? null
      );
    },
    async renewTransferActivity({ sessionId, expiresAt, updatedAt }) {
      const session = sessions.find((candidate) => candidate.id === sessionId);
      if (!session) throw new Error("Upload Session reservation not found");
      if (
        session.status !== "uploading" ||
        session.reconciliationAttemptId !== null ||
        session.expiresAt.getTime() <= updatedAt.getTime() ||
        session.hardExpiresAt.getTime() <= updatedAt.getTime()
      ) {
        throw new UploadSessionInvalidStateError(
          "Upload Session cannot accept transfer activity",
        );
      }
      session.expiresAt = expiresAt;
      session.updatedAt = updatedAt;
      return session;
    },
    async expireTransfer({ sessionId, expiredAt }) {
      const session = sessions.find((candidate) => candidate.id === sessionId);
      if (!session) throw new Error("Upload Session reservation not found");
      if (
        session.status === "uploading" &&
        session.reconciliationAttemptId === null &&
        (session.expiresAt.getTime() <= expiredAt.getTime() ||
          session.hardExpiresAt.getTime() <= expiredAt.getTime())
      ) {
        session.status = "compensating";
        session.failureCode = "upload_session_expired";
        session.reconcileAt = expiredAt;
        session.updatedAt = expiredAt;
      }
      return session;
    },
    async registerUploadCallback({ sessionId, callback }) {
      const existing = callbacks.get(sessionId);
      if (existing && existing.urlFingerprint !== callback.urlFingerprint) {
        throw new ExpectedDomainFailureError({ code: "operation_idempotency_conflict", kind: "conflict", message: "Callback differs" });
      }
      callbacks.set(sessionId, callback);
    },
    async beginFinalization({ sessionId, parts, reconcileAt, updatedAt, callback }) {
      const session = sessions.find((candidate) => candidate.id === sessionId);
      if (!session) throw new Error("Upload Session reservation not found");
      if (
        session.status !== "uploading" ||
        session.reconciliationAttemptId !== null ||
        session.expiresAt.getTime() <= updatedAt.getTime() ||
        session.hardExpiresAt.getTime() <= updatedAt.getTime()
      ) {
        return { claimed: false, session };
      }
      session.status = "finalizing";
      if (callback) callbacks.set(sessionId, callback);
      session.completionParts = parts;
      session.completionIntentMalformed = false;
      session.reconcileAt = reconcileAt;
      session.updatedAt = updatedAt;
      return { claimed: true, session };
    },
    async replayHandoff({ sessionId, workspaceId, actorUserId }) {
      const session = sessions.find((candidate) => candidate.id === sessionId && candidate.workspaceId === workspaceId && candidate.actorUserId === actorUserId);
      if (!session) throw new UploadSessionNotFoundError();
      if (session.status !== "queued_for_ingest" || !session.queuedJobId) throw new UploadSessionInvalidStateError();
      return session;
    },
    async handoff({
      sessionId,
      queuedJobId,
      verifiedSizeBytes,
      verifiedContentType,
      reconciliationAttemptId,
      updatedAt,
    }) {
      const session = sessions.find((candidate) => candidate.id === sessionId);
      if (!session) throw new Error("Upload Session reservation not found");
      if (session.status === "queued_for_ingest") return session;
      if (
        reconciliationAttemptId &&
        session.reconciliationAttemptId !== reconciliationAttemptId
      ) {
        throw new UploadSessionReconciliationClaimLostError();
      }
      if (!reconciliationAttemptId && session.reconciliationAttemptId !== null) {
        throw new UploadSessionReconciliationClaimLostError();
      }
      if (session.status !== "finalizing" && session.status !== "reconciling") {
        if (reconciliationAttemptId) {
          throw new UploadSessionReconciliationClaimLostError();
        }
        throw new Error("Upload Session is not ready for handoff");
      }
      if (handoffFailure) {
        const error = handoffFailure;
        handoffFailure = null;
        throw error;
      }
      // Closure sets `closed` under the usage lock this hand-off takes: nothing is created, and the
      // session moves to compensating with its attempt kept, as the real transaction does.
      if (closedWorkspaces.has(session.workspaceId)) {
        session.status = "compensating";
        session.failureCode = UPLOAD_WORKSPACE_CLOSED_FAILURE_CODE;
        session.updatedAt = updatedAt;
        return session;
      }
      const generation = session.generation as {
        languageCode: string;
        contentPack: Record<string, unknown>;
      };
      projects.push({
        id: session.preallocatedProjectId,
        workspaceId: session.workspaceId,
        createdByUserId: session.actorUserId,
        updatedByUserId: session.actorUserId,
        title: session.title,
        sourceInput: session.fileName,
        sourceStorageKey: session.storageKey,
        sourceMimeType: verifiedContentType,
        sourceSizeBytes: verifiedSizeBytes,
        languageCode: generation.languageCode,
        ingestStatus: "queued",
        brandTemplateId: session.brandTemplateId,
        brandSnapshot: session.brandSnapshot,
      });
      contentPacks.push({
        projectId: session.preallocatedProjectId,
        ...generation.contentPack,
      });
      ingestJobs.push({
        id: queuedJobId,
        projectId: session.preallocatedProjectId,
        jobType: "upload_finalize",
        payload: {
          storageKey: session.storageKey,
          verifiedSizeBytes,
          verifiedContentType,
          uploadSessionId: session.id,
        },
      });
      session.status = "queued_for_ingest";
      session.queuedJobId = queuedJobId;
      session.reconcileAt = null;
      session.reconciliationAttemptId = null;
      session.reconciliationLeaseExpiresAt = null;
      session.updatedAt = updatedAt;
      return session;
    },
    async recordFailure({
      sessionId,
      admissionAttemptId,
      status,
      failureCode,
      cleanupRetryAt,
      updatedAt,
    }) {
      const session = sessions.find((candidate) => candidate.id === sessionId);
      if (!session) throw new Error("Upload Session reservation not found");
      if (
        admissionAttemptId &&
        session.admissionAttemptId !== admissionAttemptId
      ) {
        throw new UploadSessionAdmissionClaimLostError();
      }
      if (
        !admissionAttemptId &&
        (session.reconciliationAttemptId !== null ||
          (session.status !== "finalizing" && session.status !== "compensating"))
      ) {
        throw new UploadSessionReconciliationClaimLostError();
      }
      session.status = status;
      session.failureCode = failureCode;
      session.cleanupRetryAt = cleanupRetryAt ?? null;
      session.admissionAttemptId = null;
      session.admissionClaimExpiresAt = null;
      session.updatedAt = updatedAt;
      return session;
    },
    async recordCleanupRetry({
      sessionId,
      failureCode,
      cleanupRetryAt,
      reconciliationAttemptId,
      updatedAt,
    }) {
      const session = sessions.find((candidate) => candidate.id === sessionId);
      if (!session) throw new Error("Upload Session reservation not found");
      if (
        session.reconciliationAttemptId !== (reconciliationAttemptId ?? null)
      ) {
        throw new UploadSessionReconciliationClaimLostError();
      }
      session.failureCode = failureCode;
      session.cleanupRetryAt = cleanupRetryAt;
      session.updatedAt = updatedAt;
      return session;
    },
    async markReconciling({
      sessionId,
      failureCode,
      reconcileAt,
      reconciliationAttemptId,
      updatedAt,
    }) {
      const session = sessions.find((candidate) => candidate.id === sessionId);
      if (!session) throw new Error("Upload Session reservation not found");
      if (
        session.reconciliationAttemptId !== (reconciliationAttemptId ?? null)
      ) {
        throw new UploadSessionReconciliationClaimLostError();
      }
      if (session.status !== "finalizing" && session.status !== "reconciling") {
        throw new UploadSessionReconciliationClaimLostError();
      }
      session.status = "reconciling";
      session.failureCode = failureCode;
      session.reconcileAt = reconcileAt;
      session.reconciliationAttemptId = null;
      session.reconciliationLeaseExpiresAt = null;
      session.updatedAt = updatedAt;
      return session;
    },
    async readDueReconciliation({ now, sessionId }) {
      return sessions
        .find(
          (session) =>
            (session.id===sessionId) && ((session.status === "initiating" &&
              !!session.admissionClaimExpiresAt &&
              session.admissionClaimExpiresAt.getTime() <= now.getTime()) ||
              (session.status === "uploading" &&
                (session.expiresAt.getTime() <= now.getTime() ||
                  (!!session.cleanupRetryAt &&
                    session.cleanupRetryAt.getTime() <= now.getTime()))) ||
              (["finalizing", "reconciling", "compensating"] as const).includes(
                session.status as "finalizing" | "reconciling" | "compensating",
              )) &&
            (session.status === "uploading" ||
              !session.reconcileAt ||
              session.reconcileAt.getTime() <= now.getTime()) &&
            (!session.reconciliationLeaseExpiresAt ||
              session.reconciliationLeaseExpiresAt.getTime() <= now.getTime()),
        ) ?? null;
    },
    async claimReconciliation({
      sessionId,
      reconciliationAttemptId,
      leaseExpiresAt,
      updatedAt,
    }) {
      const session = sessions.find((candidate) => candidate.id === sessionId);
      if (!session) throw new Error("Upload Session reservation not found");
      const claimed =
        ((session.status === "initiating" &&
          !!session.admissionClaimExpiresAt &&
          session.admissionClaimExpiresAt.getTime() <= updatedAt.getTime()) ||
          (session.status === "uploading" &&
            (session.expiresAt.getTime() <= updatedAt.getTime() ||
              (!!session.cleanupRetryAt &&
                session.cleanupRetryAt.getTime() <= updatedAt.getTime()))) ||
          ["finalizing", "reconciling", "compensating"].includes(
            session.status,
          )) &&
        (session.status === "uploading" || !session.reconcileAt ||
          session.reconcileAt.getTime() <= updatedAt.getTime()) &&
        (!session.reconciliationLeaseExpiresAt ||
          session.reconciliationLeaseExpiresAt.getTime() <= updatedAt.getTime());
      if (claimed) {
        session.reconciliationAttemptId = reconciliationAttemptId;
        session.reconciliationLeaseExpiresAt = leaseExpiresAt;
        session.reconciliationAttemptCount += 1;
        session.updatedAt = updatedAt;
      }
      return { claimed, session };
    },
    async renewReconciliationClaim({
      sessionId,
      reconciliationAttemptId,
      leaseExpiresAt,
      updatedAt,
    }) {
      const session = sessions.find((candidate) => candidate.id === sessionId);
      if (!session) throw new Error("Upload Session reservation not found");
      if (session.reconciliationAttemptId !== reconciliationAttemptId) {
        throw new UploadSessionReconciliationClaimLostError();
      }
      session.reconciliationLeaseExpiresAt = leaseExpiresAt;
      session.updatedAt = updatedAt;
      return session;
    },
    async beginDiscard({
      sessionId,
      reconciliationAttemptId,
      leaseExpiresAt,
      updatedAt,
    }) {
      const session = sessions.find((candidate) => candidate.id === sessionId);
      if (!session) throw new Error("Upload Session reservation not found");
      const claimed =
        session.status === "uploading" &&
        session.reconciliationAttemptId === null;
      if (claimed) {
        session.status = "compensating";
        session.failureCode = "user_discarded";
        session.reconcileAt = updatedAt;
        session.reconciliationAttemptId = reconciliationAttemptId;
        session.reconciliationLeaseExpiresAt = leaseExpiresAt;
        session.reconciliationAttemptCount += 1;
        session.updatedAt = updatedAt;
      }
      return { claimed, session };
    },
    async releaseReconciliation({
      sessionId,
      reconciliationAttemptId,
      updatedAt,
    }) {
      const session = sessions.find((candidate) => candidate.id === sessionId);
      if (!session) throw new Error("Upload Session reservation not found");
      if (session.reconciliationAttemptId !== reconciliationAttemptId) {
        throw new UploadSessionReconciliationClaimLostError();
      }
      session.reconciliationAttemptId = null;
      session.reconciliationLeaseExpiresAt = null;
      session.reconcileAt = null;
      session.updatedAt = updatedAt;
      return session;
    },
    async beginCompensation({
      sessionId,
      reconciliationAttemptId,
      failureCode,
      updatedAt,
    }) {
      const session = sessions.find((candidate) => candidate.id === sessionId);
      if (!session) throw new Error("Upload Session reservation not found");
      if (
        session.reconciliationAttemptId !== reconciliationAttemptId ||
        !["initiating", "uploading", "finalizing", "reconciling"].includes(
          session.status,
        )
      ) {
        throw new UploadSessionReconciliationClaimLostError();
      }
      session.status = "compensating";
      session.failureCode = failureCode;
      session.updatedAt = updatedAt;
      return session;
    },
    async settleTerminal({
      sessionId,
      reconciliationAttemptId,
      status,
      failureCode,
      updatedAt,
    }) {
      const session = sessions.find((candidate) => candidate.id === sessionId);
      if (!session) throw new Error("Upload Session reservation not found");
      if (session.reconciliationAttemptId !== reconciliationAttemptId) {
        throw new UploadSessionReconciliationClaimLostError();
      }
      session.status = status;
      session.failureCode = failureCode;
      session.reconcileAt = null;
      session.reconciliationAttemptId = null;
      session.reconciliationLeaseExpiresAt = null;
      session.updatedAt = updatedAt;
      return session;
    },
    async deferReconciliation({
      sessionId,
      reconciliationAttemptId,
      failureCode,
      reconcileAt,
      updatedAt,
    }) {
      const session = sessions.find((candidate) => candidate.id === sessionId);
      if (!session) throw new Error("Upload Session reservation not found");
      if (session.reconciliationAttemptId !== reconciliationAttemptId) {
        throw new UploadSessionReconciliationClaimLostError();
      }
      if (session.status !== "compensating") session.failureCode = failureCode;
      session.reconcileAt = reconcileAt;
      session.reconciliationAttemptId = null;
      session.reconciliationLeaseExpiresAt = null;
      session.updatedAt = updatedAt;
      return session;
    },
  };

  const storage: UploadSessionStorage = {
    async grantSinglePut() {
      return { url: "https://upload.invalid/single" };
    },
    async createMultipart({ storageKey, contentType, metadata }) {
      if (providerCreationFailure) {
        const error = providerCreationFailure;
        providerCreationFailure = null;
        throw error;
      }
      sequence += 1;
      const providerUploadId =
        nextProviderIdentity ?? `opaque/provider/${sequence}`;
      nextProviderIdentity = null;
      providerInitiations.push({ storageKey, providerUploadId });
      providerUploads.set(providerUploadId, {
        storageKey,
        contentType,
        sizeBytes: Number(metadata.file_size_bytes ?? 0),
        initiatedAt: new Date(
          `2026-08-27T00:00:${String(sequence).padStart(2, "0")}.000Z`,
        ),
      });
      return { providerUploadId };
    },
    async grantMultipartParts({ partNumbers }) {
      return partNumbers.map((partNumber) => ({
        partNumber,
        url: `https://upload.invalid/part/${partNumber}`,
      }));
    },
    async completeMultipart({ storageKey, providerUploadId, parts }) {
      const provider = providerUploads.get(providerUploadId);
      if (!provider || provider.storageKey !== storageKey) {
        throw new Error("NoSuchUpload");
      }
      const uploaded = uploadedParts.get(providerUploadId) ?? [];
      if (JSON.stringify(uploaded) !== JSON.stringify(parts)) {
        throw new Error("InvalidPart");
      }
      providerCompletions += 1;
      if (!providerCompletionFailure || providerCompletionFailure.afterObjectCreation) {
        exactObjects.set(storageKey, {
          sizeBytes: provider.sizeBytes,
          contentType: provider.contentType,
        });
      }
      if (providerCompletionFailure) {
        const failure = providerCompletionFailure.error;
        providerCompletionFailure = null;
        throw failure;
      }
    },
    async listMultipartParts({
      storageKey,
      providerUploadId,
      onProviderCall,
    }) {
      onProviderCall?.();
      multipartPartListings += 1;
      const provider = providerUploads.get(providerUploadId);
      if (!provider || provider.storageKey !== storageKey) {
        throw new Error("NoSuchUpload");
      }
      return uploadedParts.get(providerUploadId) ?? [];
    },
    async headExactObject(storageKey) {
      objectProbes += 1;
      if (objectProbeFailure) {
        const disposition = objectProbeFailure;
        objectProbeFailure = null;
        throw new UploadSessionStorageProbeError(disposition);
      }
      const object = exactObjects.get(storageKey);
      if (!object) throw new UploadSessionStorageProbeError("missing");
      return object;
    },
    async headExactObjectIfExists(storageKey) {
      objectProbes += 1;
      if (objectProbeFailure) {
        const disposition = objectProbeFailure;
        objectProbeFailure = null;
        if (disposition === "missing") return null;
        throw new UploadSessionStorageProbeError(disposition);
      }
      return exactObjects.get(storageKey) ?? null;
    },
    async listExactKeyMultipartUploads(storageKey, _signal, onProviderCall) {
      onProviderCall?.();
      exactKeyListings += 1;
      return Array.from(providerUploads, ([providerUploadId, upload]) => ({
        providerUploadId,
        initiatedAt: upload.initiatedAt,
        storageKey: upload.storageKey,
      }))
        .filter((upload) => upload.storageKey === storageKey)
        .map(({ providerUploadId, initiatedAt }) => ({
          providerUploadId,
          initiatedAt,
        }));
    },
    async abortMultipart({ storageKey, providerUploadId }) {
      if (providerAbortFailure) {
        const error = providerAbortFailure;
        providerAbortFailure = null;
        throw error;
      }
      const upload = providerUploads.get(providerUploadId);
      if (!upload || upload.storageKey !== storageKey) return;
      providerAborts.push(providerUploadId);
      providerUploads.delete(providerUploadId);
    },
    async deleteExactObject(storageKey) {
      objectDeletes += 1;
      exactObjects.delete(storageKey);
    },
  };

  return {
    adapters: {
      config: defaultUploadSessionConfig(),
      persistence,
      storage,
      admission: {
        async resolveBrand() {
          brandResolutions += 1;
          return null;
        },
      },
      now: () => new Date("2026-08-27T00:00:00.000Z"),
      createId: randomUUID,
      random: () => 0.5,
    } satisfies UploadSessionModuleDependencies,
    facts: {
      sessions,
      callbacks,
      providerInitiations,
      projects,
      get quotaChecks() {
        return quotaChecks;
      },
      get brandResolutions() {
        return brandResolutions;
      },
      contentPacks,
      ingestJobs,
      get providerCompletions() {
        return providerCompletions;
      },
      get objectProbes() {
        return objectProbes;
      },
      get singlePuts() {
        return singlePuts;
      },
      get exactKeyListings() {
        return exactKeyListings;
      },
      get multipartPartListings() {
        return multipartPartListings;
      },
      get objectDeletes() {
        return objectDeletes;
      },
      providerAborts,
      get unfinishedProviderUploads() {
        return Array.from(providerUploads.keys()).sort();
      },
    },
    uploadMultipartParts(
      sessionId: string,
      parts: Array<{ partNumber: number; etag: string }>,
    ) {
      const session = sessions.find((candidate) => candidate.id === sessionId);
      if (!session?.providerUploadId) {
        throw new Error("Upload Session provider binding not found");
      }
      uploadedParts.set(session.providerUploadId, parts);
      const provider = providerUploads.get(session.providerUploadId);
      if (provider) provider.sizeBytes = session.fileSizeBytes;
    },
    putSingleObject(
      sessionId: string,
      object: { sizeBytes: number; contentType: string },
    ) {
      const session = sessions.find((candidate) => candidate.id === sessionId);
      if (!session || session.transferKind !== "single") {
        throw new Error("Single-transfer Upload Session not found");
      }
      singlePuts += 1;
      exactObjects.set(session.storageKey, object);
    },
    failNextProviderBinding() {
      failProviderBinding = true;
    },
    failQuota(error: Error) {
      quotaFailure = error;
    },
    failNextProviderCreation(error: Error) {
      providerCreationFailure = error;
    },
    failNextProviderCompletion(error: Error, afterObjectCreation = false) {
      providerCompletionFailure = { error, afterObjectCreation };
    },
    failNextHandoff(error: Error) {
      handoffFailure = error;
    },
    closeWorkspace(workspaceId: string) {
      closedWorkspaces.add(workspaceId);
    },
    returnNextProviderIdentity(providerUploadId: string) {
      nextProviderIdentity = providerUploadId;
    },
    failNextProviderAbort(error: Error) {
      providerAbortFailure = error;
    },
    failNextObjectProbe(
      disposition:
        | "missing"
        | "access_denied"
        | "invalid_metadata"
        | "unavailable",
    ) {
      objectProbeFailure = disposition;
    },
    createDuplicateUnfinishedUpload(sessionId: string) {
      const session = sessions.find((candidate) => candidate.id === sessionId);
      if (!session) throw new Error("Upload Session not found");
      const providerUploadId = `opaque/provider/${++sequence}`;
      providerUploads.set(providerUploadId, {
        storageKey: session.storageKey,
        contentType: session.contentType,
        sizeBytes: 0,
        initiatedAt: new Date(
          `2026-08-27T00:00:${String(sequence).padStart(2, "0")}.000Z`,
        ),
      });
      providerInitiations.push({
        storageKey: session.storageKey,
        providerUploadId,
      });
    },
  };
}
