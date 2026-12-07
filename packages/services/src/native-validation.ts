import { createHash, randomUUID } from "node:crypto";
import { readExecutionAdmission, assertExecutionAdmissionOpen } from "./execution-admission";
import { Prisma, type NativeValidationJob, type PrismaClient } from "@prisma/client";
import { VALIDATION_THUMBNAIL_MAX_BYTES, nativeValidationEvidenceSchema, nativeValidationInputSchema, storedContentTypesFor, validatedFontFaceSchema, type NativeValidationEvidence, type NativeValidationInput } from "@narriflow/validators/native-validation";
import type { ExecutionDeadline, ExecutionDispatchReference } from "@narriflow/validators/execution";
import { appendExecutionDispatch, readExecutionDispatch } from "./execution-dispatch";
import { assertBrandManageAllowed, assertBrandMutationAllowed, assertBrandUploadsAllowed, brandOwnerStoragePrefix, resolveBrandOwner, type BrandActorScope } from "./brand-ownership";
import { decideFontPublication } from "./brand-font-cap";
import { ExpectedDomainFailureError } from "./expected-domain-failure";
import { admitMediaCleanupObligations } from "./media-cleanup-admission";
import { planLimits } from "./plan-features";
import { publishVisualAssetRow } from "./visual-asset-publication";
import type { ExecutorArtifactCommit, ExecutorDomainControl, ExecutorMutationContext, ExecutorMutationResult, ExecutorExpiryObservation, ExecutorExpiryResult } from "./executor-domain-control";
import type { WorkerAssetValidationOutcome } from "./worker-asset-validation";

type Tx = Prisma.TransactionClient;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const deadlineMs = 10 * 60_000;
/** An output this attempt committed, as the job remembers it until every output is in. */
interface PendingObject { artifactId: string; storageKey: string; sha256: string; byteLength: number }
/** What a job keeps in `result` while it waits for its outputs. */
interface PendingValidation { binary?: PendingObject & { contentType: string }; thumbnail?: PendingObject; evidence?: NativeValidationEvidence; probeArtifactId?: string }
/** A converted SVG or GIF is a PNG: its title's extension says so. */
const convertedTitle = (title: string, inputContentType: string) => title.replace(inputContentType === "image/svg+xml" ? /\.svg$/i : /\.gif$/i, ".png");
export function nativeValidationExecutionInputHash(row: Pick<NativeValidationJob,"id"|"deploymentEpoch"|"requestFingerprint"|"inputEtag"|"inputByteLength">) { return digest(["native-validation-v1",row.id,row.deploymentEpoch,row.requestFingerprint,row.inputEtag,Number(row.inputByteLength)]); }
export class NativeValidationError extends ExpectedDomainFailureError {
  constructor(code: "native_validation_unavailable" | "native_validation_missing" | "native_validation_conflict" | "native_validation_object_invalid", details?: { jobId?: string }) {
    super({ code, kind: code === "native_validation_missing" ? "missing" : code === "native_validation_conflict" ? "conflict" : code === "native_validation_object_invalid" ? "unprocessable" : "unavailable", message: "Asset validation is unavailable", details });
  }
}
export interface NativeValidationDependencies {
  head(key: string): Promise<{ contentType: string | null; sizeBytes: number | null; etag: string }>;
  register(ids: readonly string[]): Promise<void>;
}
export interface NativeValidationReference { id: string; attemptToken: string; generation: number; deploymentEpoch: number }
export interface NativeValidationCommit extends ExecutorArtifactCommit { evidence?: NativeValidationEvidence }
export type NativeValidationPreparation =
  | { kind: "terminal" | "superseded" }
  | { kind: "sleep" | "capacity_wait"; dueAt: Date }
  | { kind: "dependency_wait"; dueAt: Date; deadlineDispatchId: string; dispatchIds: readonly string[] }
  | { kind: "waiting"; deadline: ExecutionDeadline; deliveryId: string; dispatchIds: readonly string[] };

async function now(tx: Tx) {
  const [clock] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS "now"`;
  if (!clock) throw new NativeValidationError("native_validation_unavailable");
  return clock.now;
}

/** The object an admission names, as the caller's storage HEAD read it before any transaction opened. */
export interface NativeValidationObject { etag: string | null; sizeBytes: number | null; contentType: string | null }
export type NativeValidationJobView = ReturnType<typeof publicJob>;

function normalizedInput(raw: NativeValidationInput): NativeValidationInput {
  const validated = nativeValidationInputSchema.parse(raw);
  return { ...validated, fingerprint: validated.fingerprint.toLowerCase() };
}
const jobKind = (input: NativeValidationInput) => input.kind === "font" ? "brand_font" : input.kind === "audio" ? "audio_asset" : "visual_asset";
/** Where an input's key must live: the brand owner's font or visual prefix, or the Workspace's audio prefix. */
function inputKeyPrefix(scope: BrandActorScope, input: NativeValidationInput) {
  return input.kind === "audio" ? `workspaces/${scope.workspaceId}/audio-assets/` : brandOwnerStoragePrefix(scope, input.kind === "font" ? "brand-fonts" : "visual-assets");
}
const objectMatches = (input: NativeValidationInput, object: NativeValidationObject) =>
  object.contentType === input.contentType && object.sizeBytes === input.sizeBytes && !!object.etag && object.etag.length <= 160;

function publicJob(row: NativeValidationJob) {
  return { jobId: row.id, status: row.status === "completed" ? "ready" as const : row.status === "failed" || row.status === "cancelled" ? "failed" as const : "pending" as const,
    kind: row.kind === "brand_font" ? "font" as const : row.kind === "audio_asset" ? "audio" as const : "visual" as const,
    result: row.status === "completed" ? row.result : null, errorCode: row.errorCode, replayed: false };
}

/** Workspace row, then the brand owner's lock: the order `lockExecution` takes before a job row. */
async function lockNativeValidationOwner(tx: Tx, job: Pick<NativeValidationJob, "workspaceId" | "ownerWorkspaceId" | "ownerUserId">) {
  await tx.$queryRaw`SELECT "id" FROM "Workspace" WHERE "id"=${job.workspaceId}::uuid FOR SHARE`;
  const ownerKey = `native-validation-owner:${job.ownerWorkspaceId ?? job.ownerUserId}`;
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${ownerKey},0)) IS NULL AS "locked"`;
}

/** Workspace closure: cancels every validation job of the Workspace that is not finished, in the lock
 * order `lockExecution` uses (Workspace row, owner lock, job row), so an executor's next command sees a
 * cancelled job. An executor may still be writing its output; the cleanup hold waits for the grant and the
 * operation deadline plus 120 seconds before anything is deleted. The job row stays: it names the keys.
 * Returns how many jobs were cancelled. */
export async function cancelNativeValidationJobsForClosure(tx: Tx, workspaceId: string, at: Date): Promise<number> {
  const open = await tx.nativeValidationJob.findMany({
    where: { workspaceId, status: { notIn: ["completed", "failed", "cancelled"] } },
    select: { id: true, workspaceId: true, ownerWorkspaceId: true, ownerUserId: true },
    orderBy: { id: "asc" },
  });
  let cancelled = 0;
  for (const found of open) {
    await lockNativeValidationOwner(tx, found);
    await tx.$queryRaw`SELECT "id" FROM "NativeValidationJob" WHERE "id"=${found.id}::uuid FOR UPDATE`;
    const result = await tx.nativeValidationJob.updateMany({
      where: { id: found.id, status: { notIn: ["completed", "failed", "cancelled"] } },
      data: { status: "cancelled", completedAt: at, executorOwner: null, leaseExpiresAt: null },
    });
    cancelled += result.count;
  }
  return cancelled;
}

/** The job is pending until the native executor commits both sealed outputs.
 * Uploaded source bytes never become an insertable asset directly. */
export class NativeValidationService implements ExecutorDomainControl<NativeValidationReference, NativeValidationCommit> {
  constructor(private readonly database: PrismaClient, private readonly dependencies: NativeValidationDependencies) {}

  async admit(scope: BrandActorScope, raw: NativeValidationInput) {
    const input = normalizedInput(raw);
    // Who may manage the brand is checked first. The upload entitlement is new work, so it comes after
    // replay resolution: a retry of an accepted upload still answers with its job after a downgrade.
    assertBrandManageAllowed(scope);
    // Audio is admitted only through an Asset Upload (`admitWithin`).
    if (input.kind === "audio" || !input.key.startsWith(inputKeyPrefix(scope, input))) throw new NativeValidationError("native_validation_object_invalid");
    const requestFingerprint = digest(input);
    const kind = jobKind(input);
    const known = await this.database.nativeValidationJob.findUnique({ where: { workspaceId_kind_requestFingerprint: { workspaceId: scope.workspaceId, kind, requestFingerprint } } });
    if (known) {
      const ids = await this.database.$transaction(tx => this.registerJob(tx, known));
      await this.confirm(known.id, ids);
      return { ...publicJob(known), replayed: true };
    }
    // Fonts and visual uploads share the upload entitlement.
    assertBrandUploadsAllowed(scope);
    const object = await this.dependencies.head(input.key);
    if (!objectMatches(input, object)) throw new NativeValidationError("native_validation_object_invalid");
    const admitted = await this.database.$transaction(tx => this.admitWithin(tx, scope, input, object));
    await admitted.registerDispatch();
    return admitted.job;
  }

  /**
   * Creates the job for `input`, or finds it on replay of the same request, inside the caller's transaction.
   * `object` is the caller's HEAD of the input, read before the transaction opened: nothing here calls storage,
   * and nothing registers a dispatch. The caller commits, then calls `registerDispatch()`. Role and key prefix
   * are checked; the upload entitlement is the caller's to check before it opens the transaction.
   * Locks, in order: the execution epoch (shared), the request lock `native-validation:<ws>:<kind>:<fp>`, the
   * Workspace row (`FOR KEY SHARE`).
   */
  async admitWithin(tx: Tx, scope: BrandActorScope, raw: NativeValidationInput, object: NativeValidationObject): Promise<{ job: NativeValidationJobView; registerDispatch: () => Promise<void> }> {
    const input = normalizedInput(raw);
    assertBrandManageAllowed(scope);
    if (!input.key.startsWith(inputKeyPrefix(scope, input)) || !objectMatches(input, object)) throw new NativeValidationError("native_validation_object_invalid");
    const etag = object.etag!;
    const kind = jobKind(input); const requestFingerprint = digest(input);
    const epoch = await readExecutionAdmission(tx);
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`native-validation:${scope.workspaceId}:${kind}:${requestFingerprint}`},0)) IS NULL AS "locked"`;
    const replay = await tx.nativeValidationJob.findUnique({ where: { workspaceId_kind_requestFingerprint: { workspaceId: scope.workspaceId, kind, requestFingerprint } } });
    if (replay) {
      const ids = await this.registerJob(tx, replay);
      return { job: { ...publicJob(replay), replayed: true }, registerDispatch: () => this.confirm(replay.id, ids) };
    }
    // Recheck after the storage HEAD: closure may have committed meanwhile, and its cancel sweep has already run.
    // `FOR KEY SHARE` waits for closure's row lock; the job insert's foreign key takes the same lock anyway.
    const [workspace] = await tx.$queryRaw<Array<{ status: string }>>`SELECT status::text AS status FROM "Workspace" WHERE id = ${scope.workspaceId}::uuid FOR KEY SHARE`;
    if (!workspace || workspace.status === "closed") throw new NativeValidationError("native_validation_unavailable");
    assertExecutionAdmissionOpen(epoch);
    const clock = await now(tx); const owner = resolveBrandOwner(scope); const id = randomUUID();
    const row = await tx.nativeValidationJob.create({ data: { id, workspaceId: scope.workspaceId, createdByUserId: scope.actorUserId,
      ownerUserId: owner.userId, ownerWorkspaceId: owner.workspaceId, kind, requestFingerprint,
      input: input as Prisma.InputJsonValue, inputHash: nativeValidationExecutionInputHash({id,deploymentEpoch:epoch.epoch,requestFingerprint,inputEtag:etag,inputByteLength:BigInt(input.sizeBytes)}),
      inputStorageKey: input.key, inputEtag: etag, inputByteLength: BigInt(input.sizeBytes), deploymentEpoch: epoch.epoch,
      createdAt: clock, operationDeadlineAt: new Date(clock.getTime() + deadlineMs) } });
    const ids = await this.registerJob(tx, row);
    return { job: publicJob(row), registerDispatch: () => this.confirm(row.id, ids) };
  }

  /**
   * Synchronously records a Worker-validated (or Worker-rejected) upload and publishes its library row
   * inside the caller's transaction — zero `ExecutionDispatch`, zero Workflow, zero Modal round trip.
   * Lock order matches `admitWithin`, then takes `lockNativeValidationOwner` (Workspace FOR SHARE -> owner lock)
   * which is strictly after `asset-library-storage:<ws>` and `AssetUpload FOR UPDATE` with no cycles.
   */
  async publishDirectWithin(
    tx: Tx,
    scope: BrandActorScope,
    raw: NativeValidationInput,
    object: NativeValidationObject,
    outcome: Exclude<WorkerAssetValidationOutcome, { mode: "fallback" }>,
  ): Promise<{ job: NativeValidationJobView; unadoptedKeys: string[] }> {
    const input = normalizedInput(raw);
    assertBrandManageAllowed(scope);
    if (!input.key.startsWith(inputKeyPrefix(scope, input)) || !objectMatches(input, object)) {
      throw new NativeValidationError("native_validation_object_invalid");
    }
    const etag = object.etag!;
    const kind = jobKind(input);
    const requestFingerprint = digest(input);
    const epoch = await readExecutionAdmission(tx);
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`native-validation:${scope.workspaceId}:${kind}:${requestFingerprint}`},0)) IS NULL AS "locked"`;
    const candidateKeys = outcome.mode === "validated"
      ? [outcome.publishedKey, ...(outcome.thumbnailKey ? [outcome.thumbnailKey] : [])]
      : [];
    const replay = await tx.nativeValidationJob.findUnique({ where: { workspaceId_kind_requestFingerprint: { workspaceId: scope.workspaceId, kind, requestFingerprint } } });
    if (replay) {
      if (candidateKeys.length > 0) {
        const clock = await now(tx);
        await admitMediaCleanupObligations(tx, candidateKeys.map((objectKey) => ({
          origin: "native_validation_input" as const, cleanupClass: "upload_source" as const, objectKey, notBefore: clock,
        })));
      }
      return { job: { ...publicJob(replay), replayed: true }, unadoptedKeys: candidateKeys };
    }
    const [workspace] = await tx.$queryRaw<Array<{ status: string }>>`SELECT status::text AS status FROM "Workspace" WHERE id = ${scope.workspaceId}::uuid FOR KEY SHARE`;
    if (!workspace || workspace.status === "closed") throw new NativeValidationError("native_validation_unavailable");
    assertExecutionAdmissionOpen(epoch);
    const clock = await now(tx);
    const owner = resolveBrandOwner(scope);
    const id = randomUUID();
    const inputHash = nativeValidationExecutionInputHash({ id, deploymentEpoch: epoch.epoch, requestFingerprint, inputEtag: etag, inputByteLength: BigInt(input.sizeBytes) });

    if (outcome.mode === "rejected") {
      const row = await tx.nativeValidationJob.create({
        data: {
          id, workspaceId: scope.workspaceId, createdByUserId: scope.actorUserId,
          ownerUserId: owner.userId, ownerWorkspaceId: owner.workspaceId, kind, requestFingerprint,
          input: input as Prisma.InputJsonValue, inputHash,
          inputStorageKey: input.key, inputEtag: etag, inputByteLength: BigInt(input.sizeBytes), deploymentEpoch: epoch.epoch,
          status: "failed", errorCode: outcome.errorCode, result: Prisma.DbNull,
          createdAt: clock, completedAt: clock, operationDeadlineAt: new Date(clock.getTime() + deadlineMs),
        },
      });
      return { job: publicJob(row), unadoptedKeys: [] };
    }

    // Take the brand owner lock before reading/writing BrandFont, AudioAsset or VisualAsset.
    await lockNativeValidationOwner(tx, { workspaceId: scope.workspaceId, ownerWorkspaceId: owner.workspaceId, ownerUserId: owner.userId });
    const published = await this.publishEvidence(tx, {
      workspaceId: scope.workspaceId,
      createdByUserId: scope.actorUserId,
      ownerUserId: owner.userId,
      ownerWorkspaceId: owner.workspaceId,
    }, input, clock, outcome.evidence, outcome.publishedKey, outcome.thumbnailKey);

    const cleanupKeys = [...published.unadoptedKeys, ...published.cleanupCheckKeys];
    if (cleanupKeys.length > 0) {
      await admitMediaCleanupObligations(tx, cleanupKeys.map((objectKey) => ({
        origin: "native_validation_input" as const, cleanupClass: "upload_source" as const, objectKey, notBefore: clock,
      })));
    }

    if (!published.ok) {
      const row = await tx.nativeValidationJob.create({
        data: {
          id, workspaceId: scope.workspaceId, createdByUserId: scope.actorUserId,
          ownerUserId: owner.userId, ownerWorkspaceId: owner.workspaceId, kind, requestFingerprint,
          input: input as Prisma.InputJsonValue, inputHash,
          inputStorageKey: input.key, inputEtag: etag, inputByteLength: BigInt(input.sizeBytes), deploymentEpoch: epoch.epoch,
          status: "failed", errorCode: published.errorCode, result: Prisma.DbNull,
          createdAt: clock, completedAt: clock, operationDeadlineAt: new Date(clock.getTime() + deadlineMs),
        },
      });
      return { job: publicJob(row), unadoptedKeys: published.unadoptedKeys };
    }

    const row = await tx.nativeValidationJob.create({
      data: {
        id, workspaceId: scope.workspaceId, createdByUserId: scope.actorUserId,
        ownerUserId: owner.userId, ownerWorkspaceId: owner.workspaceId, kind, requestFingerprint,
        input: input as Prisma.InputJsonValue, inputHash,
        inputStorageKey: input.key, inputEtag: etag, inputByteLength: BigInt(input.sizeBytes), deploymentEpoch: epoch.epoch,
        status: "completed", result: published.result, errorCode: null,
        createdAt: clock, completedAt: clock, operationDeadlineAt: new Date(clock.getTime() + deadlineMs),
      },
    });
    return { job: publicJob(row), unadoptedKeys: published.unadoptedKeys };
  }

  /** An admitted job again: registers its dispatch when it is not terminal (idempotent), then answers with it.
   * The Asset Upload's `complete` calls this when its row is already bound to the job. */
  async resume(scope: BrandActorScope, id: string): Promise<NativeValidationJobView> {
    const owner = resolveBrandOwner(scope);
    const row = await this.database.nativeValidationJob.findFirst({ where: { id, workspaceId: scope.workspaceId, ownerUserId: owner.userId, ownerWorkspaceId: owner.workspaceId } });
    if (!row) throw new NativeValidationError("native_validation_missing");
    const ids = await this.database.$transaction(tx => this.registerJob(tx, row));
    await this.confirm(row.id, ids);
    return { ...publicJob(row), replayed: true };
  }

  async get(scope: BrandActorScope, id: string) {
    const owner = resolveBrandOwner(scope);
    const row = await this.database.nativeValidationJob.findFirst({ where: { id, workspaceId: scope.workspaceId, ownerUserId: owner.userId, ownerWorkspaceId: owner.workspaceId } });
    if (!row) throw new NativeValidationError("native_validation_missing");
    return publicJob(row);
  }

  /** The Workflow prepares one admitted subject; it never scans or owns a lease. */
  async prepareExecution(reference: ExecutionDispatchReference): Promise<NativeValidationPreparation> {
    return this.database.$transaction(async tx => {
      const [epoch] = await tx.$queryRaw<Array<{ epoch: number }>>`SELECT "epoch" FROM "ExecutionEpoch" WHERE "id"=1 FOR SHARE`;
      if (reference.kind !== "operation_driver" || reference.subject.kind !== "native_validation" || epoch?.epoch !== reference.deploymentEpoch) return { kind: "superseded" };
      const registered = await readExecutionDispatch(tx, reference.dispatchId);
      const ledger = registered?.reference;
      if (!ledger || ledger.kind !== reference.kind || ledger.subject.kind !== reference.subject.kind || ledger.subject.id !== reference.subject.id || ledger.generation !== reference.generation || ledger.deploymentEpoch !== reference.deploymentEpoch || ledger.inputHash !== reference.inputHash) return { kind: "superseded" };
      const initial = await tx.nativeValidationJob.findUnique({ where: { id: reference.subject.id } });
      if (!initial) return { kind: "superseded" };
      await this.lockOwner(tx, initial);
      await tx.$queryRaw`SELECT "id" FROM "NativeValidationJob" WHERE "id"=${initial.id}::uuid FOR UPDATE`;
      const job = await tx.nativeValidationJob.findUniqueOrThrow({ where: { id: initial.id } }); const clock = await now(tx);
      if (job.deploymentEpoch !== epoch.epoch || job.generation !== reference.generation || job.inputHash !== reference.inputHash) return { kind: "superseded" };
      if (["completed", "failed", "cancelled"].includes(job.status)) return { kind: "terminal" };
      if (job.retryAt && job.retryAt > clock) return { kind: "sleep", dueAt: job.retryAt };
      if (job.operationDeadlineAt <= clock) { await this.finishFailure(tx, job, clock, "asset_validation_deadline", false); return { kind: "terminal" }; }
      const token = job.attemptToken ?? randomUUID();
      const dispatch = await appendExecutionDispatch(tx, { deploymentEpoch: job.deploymentEpoch, generation: job.generation, kind: "modal_execution",
        subject: { kind: "native_validation", id: job.id }, inputHash: job.inputHash, dueAt: job.retryAt ?? job.createdAt });
      await tx.executionAttempt.upsert({ where: { attemptToken: token }, create: { attemptToken: token, dispatchId: dispatch.reference.dispatchId,
        deploymentEpoch: job.deploymentEpoch, generation: job.generation, inputHash: job.inputHash, functionName: "asset_validation", operationDeadlineAt: job.operationDeadlineAt }, update: {} });
      if (!job.attemptToken) await tx.nativeValidationJob.update({ where: { id: job.id }, data: { attemptToken: token } });
      const until = job.leaseExpiresAt ?? job.operationDeadlineAt;
      const deadline = { reference: dispatch.reference, attemptToken: token, kind: job.leaseExpiresAt ? "lease" as const : "operation" as const, observedDeadlineAt: until.toISOString() };
      const watchdog = await appendExecutionDispatch(tx, { deploymentEpoch: job.deploymentEpoch, generation: job.generation, kind: "operation_driver",
        subject: { kind: "native_validation", id: job.id }, inputHash: job.inputHash, dueAt: until, deadlineKind: deadline.kind, observedDeadlineAt: until });
      return { kind: "waiting", deadline, deliveryId: watchdog.reference.dispatchId, dispatchIds: [watchdog.reference.dispatchId, dispatch.reference.dispatchId] };
    });
  }

  private async lockOwner(tx: Tx, job: NativeValidationJob) {
    await lockNativeValidationOwner(tx, job);
  }

  async lockExecution(tx: Tx, reference: ExecutionDispatchReference, attemptToken: string) {
    const initial = await tx.nativeValidationJob.findUnique({ where: { id: reference.subject.id } });
    if (!initial || reference.subject.kind !== "native_validation" || reference.kind !== "modal_execution") return { kind: "terminal" as const, disposition: { disposition: "superseded" as const } };
    await this.lockOwner(tx, initial);
    await tx.$queryRaw`SELECT "id" FROM "NativeValidationJob" WHERE "id"=${initial.id}::uuid FOR UPDATE`;
    const job = await tx.nativeValidationJob.findUniqueOrThrow({ where: { id: initial.id } });
    if (job.deploymentEpoch !== reference.deploymentEpoch || job.generation !== reference.generation || job.inputHash !== reference.inputHash || job.attemptToken !== attemptToken) return { kind: "terminal" as const, disposition: { disposition: "superseded" as const } };
    if (job.status === "completed") return { kind: "terminal" as const, disposition: { disposition: "completed" as const } };
    if (job.status === "cancelled") return { kind: "terminal" as const, disposition: { disposition: "cancelled" as const } };
    if (job.status === "failed") return { kind: "terminal" as const, disposition: { disposition: "failed" as const, failureCode: job.errorCode ?? "asset_validation_failed" } };
    const workspace = await tx.workspace.findUnique({ where: { id: job.workspaceId } });
    const membership = await tx.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: job.workspaceId, userId: job.createdByUserId } } });
    try {
      const actorUser=await tx.user.findUnique({where:{id:job.createdByUserId},select:{deletedAt:true}});
      if(!actorUser || actorUser.deletedAt)throw new Error("deleted actor");
      if (!workspace || (job.ownerUserId ? workspace.personalOwnerUserId !== job.ownerUserId : workspace.personalOwnerUserId !== null || workspace.id !== job.ownerWorkspaceId) || (workspace.ownerUserId !== job.createdByUserId && !membership)) throw new Error("missing actor");
      const actor = { actorUserId: job.createdByUserId, workspaceId: workspace.id, workspaceOwnerUserId: workspace.ownerUserId, role: workspace.ownerUserId === job.createdByUserId ? "owner" as const : membership!.role, status: workspace.status, pricingTier: workspace.pricingTier, isPersonalWorkspace: workspace.personalOwnerUserId !== null };
      assertBrandMutationAllowed(actor, "brand.customFonts");
    } catch {
      await tx.nativeValidationJob.update({ where: { id: job.id }, data: { status: "cancelled", completedAt: await now(tx), executorOwner: null, leaseExpiresAt: null } });
      return { kind: "terminal" as const, disposition: { disposition: "cancelled" as const } };
    }
    return { kind: "current" as const, ref: { id: job.id, attemptToken, generation: job.generation, deploymentEpoch: job.deploymentEpoch } };
  }

  private async owned(tx: Tx, ref: NativeValidationReference, context: ExecutorMutationContext) {
    const clock = await now(tx);
    const job = await tx.nativeValidationJob.findFirst({ where: { id: ref.id, status: "processing", attemptToken: context.attemptToken, executorOwner: context.owner,
      generation: context.reference.generation, deploymentEpoch: context.reference.deploymentEpoch, leaseExpiresAt: { gt: clock }, operationDeadlineAt: { gt: clock } } });
    if (!job || ref.attemptToken !== context.attemptToken) throw new NativeValidationError("native_validation_conflict");
    return { job, clock };
  }

  async acquireExecution(tx: Tx, ref: NativeValidationReference, context: ExecutorMutationContext): Promise<ExecutorMutationResult> {
    const clock = await now(tx);
    const job = await tx.nativeValidationJob.findUniqueOrThrow({ where: { id: ref.id } });
    if (job.status !== "queued" || job.executorOwner || job.attemptToken !== context.attemptToken || job.chargedAttempts >= job.maxAttempts || job.operationDeadlineAt <= clock ||
      (job.retryAt && job.retryAt > clock) || job.operationDeadlineAt.getTime() !== context.operationDeadlineAt.getTime()) throw new NativeValidationError("native_validation_conflict");
    await tx.nativeValidationJob.update({ where: { id: job.id }, data: { status: "processing", executorOwner: context.owner, leaseExpiresAt: context.leaseExpiresAt, errorCode: null } });
    return this.wake(tx, job, clock, "validation_acquired", context.leaseExpiresAt);
  }
  async renewExecution(tx: Tx, ref: NativeValidationReference, context: ExecutorMutationContext): Promise<ExecutorMutationResult> {
    await this.owned(tx, ref, context);
    await tx.nativeValidationJob.update({ where: { id: ref.id }, data: { leaseExpiresAt: context.leaseExpiresAt } });
    return undefined;
  }
  async startExecution(tx: Tx, ref: NativeValidationReference, context: ExecutorMutationContext): Promise<ExecutorMutationResult> {
    const { job } = await this.owned(tx, ref, context);
    if (job.chargedAttempts >= job.maxAttempts) throw new NativeValidationError("native_validation_conflict");
    await tx.nativeValidationJob.update({ where: { id: ref.id }, data: { chargedAttempts: { increment: 1 } } });
    return undefined;
  }
  async progressExecution(tx: Tx, ref: NativeValidationReference, context: ExecutorMutationContext): Promise<ExecutorMutationResult> { await this.owned(tx, ref, context); return undefined; }

  async commitArtifactExecution(tx: Tx, ref: NativeValidationReference, context: ExecutorMutationContext, artifact: NativeValidationCommit): Promise<ExecutorMutationResult> {
    const { job, clock } = await this.owned(tx, ref, context);
    const input = nativeValidationInputSchema.parse(job.input);
    if (artifact.bindingHash !== job.inputHash) throw new NativeValidationError("native_validation_object_invalid");
    const pending: PendingValidation = job.result && typeof job.result === "object" && !Array.isArray(job.result) ? job.result as PendingValidation : {};
    const invalid = () => new NativeValidationError("native_validation_object_invalid");
    const sealed = (): PendingObject => ({ artifactId: artifact.artifactId, storageKey: artifact.storageKey, sha256: artifact.sha256, byteLength: Number(artifact.byteLength) });
    const expectedRole = input.kind === "font" ? "validated_font" : "validated_asset";
    if (artifact.role === expectedRole) {
      // A font or audio file is stored as itself. A visual job may store the PNG (or GIF) an SVG or GIF converts to;
      // only the probe says whether it did, so a visual's identity is checked once every output is in.
      const stored = input.kind === "visual" ? storedContentTypesFor(input.contentType) : [input.contentType];
      if (!stored.includes(artifact.contentType)) throw invalid();
      if (input.kind !== "visual" && (artifact.sha256 !== input.fingerprint || artifact.byteLength !== BigInt(input.sizeBytes))) throw invalid();
      if (pending.binary && pending.binary.artifactId !== artifact.artifactId) throw new NativeValidationError("native_validation_conflict");
      pending.binary = { ...sealed(), contentType: artifact.contentType };
    } else if (artifact.role === "thumbnail") {
      // Only a visual job lists the library tile.
      if (input.kind !== "visual" || artifact.contentType !== "image/webp" || artifact.byteLength < 1n || artifact.byteLength > BigInt(VALIDATION_THUMBNAIL_MAX_BYTES)) throw invalid();
      if (pending.thumbnail && pending.thumbnail.artifactId !== artifact.artifactId) throw new NativeValidationError("native_validation_conflict");
      pending.thumbnail = sealed();
    } else if (artifact.role === "probe") {
      const evidence = nativeValidationEvidenceSchema.parse(artifact.evidence);
      if (artifact.byteLength > 64n * 1024n || artifact.contentType !== "application/json" || evidence.kind !== input.kind) throw invalid();
      if (evidence.kind === "visual") {
        if (!storedContentTypesFor(input.contentType).includes(evidence.contentType)) throw invalid();
      } else if (evidence.sha256 !== input.fingerprint || evidence.byteLength !== input.sizeBytes) throw invalid();
      if (evidence.kind === "font") {
        const format = input.contentType === "font/woff2" ? "woff2" : input.contentType === "font/otf" ? "otf" : "ttf";
        if (evidence.format !== format || evidence.family !== evidence.face.name || evidence.weight !== evidence.face.weight) throw invalid();
      }
      if (evidence.kind === "audio" && evidence.contentType !== input.contentType) throw invalid();
      pending.evidence = evidence; pending.probeArtifactId = artifact.artifactId;
    } else throw invalid();
    // Publication waits for every output the work package lists: the binary and the probe, and for a visual its tile.
    if (!pending.binary || !pending.evidence || !pending.probeArtifactId || (input.kind === "visual" && !pending.thumbnail)) {
      await tx.nativeValidationJob.update({ where: { id: job.id }, data: { result: pending as Prisma.InputJsonValue } });
      return undefined;
    }
    // A reference alone is not sealed evidence. The other outputs must already
    // be committed by this exact attempt/owner; the current output is committed
    // atomically by ExecutorControl immediately after this domain transition.
    const others = [pending.binary.artifactId, pending.probeArtifactId, ...(pending.thumbnail ? [pending.thumbnail.artifactId] : [])].filter(id => id !== artifact.artifactId);
    for (const id of others) {
      const other = await tx.executionArtifact.findFirst({ where: { id, attemptToken: context.attemptToken, owner: context.owner, committedAt: { not: null } } });
      if (!other) throw new NativeValidationError("native_validation_conflict");
    }
    const evidence = pending.evidence;
    if (evidence.kind === "visual" && input.kind === "visual" && pending.thumbnail) {
      const { binary, thumbnail } = pending;
      const tile = evidence.thumbnail;
      if (evidence.sha256 !== binary.sha256 || evidence.byteLength !== binary.byteLength || evidence.contentType !== binary.contentType ||
        !tile || tile.sha256 !== thumbnail.sha256 || tile.byteLength !== thumbnail.byteLength) throw invalid();
    }
    const published = await this.publishEvidence(tx, job, input, clock, evidence, pending.binary.storageKey, pending.thumbnail?.storageKey ?? null);
    if (!published.ok) return this.refusePublication(tx, job, clock, published.errorCode);
    await tx.nativeValidationJob.update({ where: { id: job.id }, data: { status: "completed", result: published.result, errorCode: null, completedAt: clock, executorOwner: null, leaseExpiresAt: null } });
    return this.wake(tx, job, clock, "validation_ready");
  }

  /** Single publication rule shared by Modal executor commits and synchronous Worker validation. */
  private async publishEvidence(
    tx: Tx,
    job: Pick<NativeValidationJob, "workspaceId" | "createdByUserId" | "ownerUserId" | "ownerWorkspaceId">,
    input: NativeValidationInput,
    clock: Date,
    evidence: NativeValidationEvidence,
    binaryStorageKey: string,
    thumbnailStorageKey: string | null,
  ): Promise<
    | { ok: true; result: { assetId: string; fingerprint: string }; unadoptedKeys: string[]; cleanupCheckKeys: string[] }
    | { ok: false; errorCode: string; unadoptedKeys: string[]; cleanupCheckKeys: string[] }
  > {
    const owner = { userId: job.ownerUserId, workspaceId: job.ownerWorkspaceId };
    const allNewKeys = [binaryStorageKey, ...(thumbnailStorageKey ? [thumbnailStorageKey] : [])];
    if (evidence.kind === "font") {
      const existing = await tx.brandFont.findFirst({ where: { ...owner, fingerprint: evidence.sha256 } });
      // The cap counts live validated fonts once per brand owner, under this owner's lock (`lockOwner`).
      // A refusal publishes no font and settles the job as failed.
      const workspace = await tx.workspace.findUnique({ where: { id: job.workspaceId }, select: { pricingTier: true } });
      const liveFonts = await tx.brandFont.findMany({ where: { ...owner, deletedAt: null }, select: { face: true } });
      const decision = decideFontPublication({
        cap: planLimits(workspace?.pricingTier).brandFonts,
        liveValidated: liveFonts.filter((font) => validatedFontFaceSchema.safeParse(font.face).success).length,
        existing: existing ? { deleted: existing.deletedAt !== null, hasFace: Boolean(existing.face) } : null,
      });
      if (decision === "refused") return { ok: false, errorCode: "brand_font_cap_reached", unadoptedKeys: allNewKeys, cleanupCheckKeys: [] };
      // The licenseConfirmed* columns record who added the font and when: the licence question is gone (owner,
      // 2026-12-08), and dropping or renaming them needs a migration.
      const { storageKey, ...revived } = { ...owner, licenseConfirmedByUserId: job.createdByUserId, family: evidence.family, style: evidence.style, weight: evidence.weight, format: evidence.format,
        storageKey: binaryStorageKey, sizeBytes: BigInt(evidence.byteLength), fingerprint: evidence.sha256, face: evidence.face as Prisma.InputJsonValue,
        licenseConfirmedAt: clock, deletedAt: null };
      // A revived font keeps the key it has: font objects are held while any BrandFont row names them.
      const font = existing ? await tx.brandFont.update({ where: { id: existing.id }, data: existing.deletedAt || !existing.face ? revived : {} }) : await tx.brandFont.create({ data: { ...revived, storageKey } });
      return { ok: true, result: { assetId: font.id, fingerprint: font.fingerprint }, unadoptedKeys: existing ? [binaryStorageKey] : [], cleanupCheckKeys: [] };
    }
    if (evidence.kind === "audio" && input.kind === "audio") {
      // Under the owner lock: a live user file of this Workspace with these bytes is the answer; a deleted one is never revived.
      const existing = await tx.audioAsset.findFirst({ where: { workspaceId: job.workspaceId, userId: { not: null }, fingerprint: evidence.sha256, deletedAt: null }, select: { id: true } });
      const audio = existing ?? await tx.audioAsset.create({ data: { kind: input.audioKind, userId: job.createdByUserId, workspaceId: job.workspaceId, createdByUserId: job.createdByUserId,
        storageKey: binaryStorageKey, title: input.title, durationSec: evidence.durationSec, sizeBytes: BigInt(evidence.byteLength), fingerprint: evidence.sha256, contentType: evidence.contentType }, select: { id: true } });
      return { ok: true, result: { assetId: audio.id, fingerprint: evidence.sha256 }, unadoptedKeys: existing ? [binaryStorageKey] : [], cleanupCheckKeys: [] };
    }
    if (evidence.kind === "visual" && input.kind === "visual" && thumbnailStorageKey) {
      // An unconverted file is the upload itself; a converted one is a different file of a different type, and the
      // row describes it.
      const sameBytes = evidence.sha256 === input.fingerprint && evidence.byteLength === input.sizeBytes && evidence.contentType === input.contentType;
      if (evidence.converted ? evidence.contentType === input.contentType : !sameBytes) {
        return { ok: false, errorCode: "asset_validation_fingerprint_mismatch", unadoptedKeys: allNewKeys, cleanupCheckKeys: [] };
      }
      const published = await publishVisualAssetRow(tx, owner, { createdByUserId: job.createdByUserId,
        title: evidence.converted ? convertedTitle(input.title, input.contentType) : input.title, kind: evidence.mediaKind,
        storageKey: binaryStorageKey, thumbnailStorageKey, contentType: evidence.contentType, sizeBytes: BigInt(evidence.byteLength),
        width: evidence.width, height: evidence.height, durationSec: evidence.durationSec, fingerprint: evidence.sha256, provenance: "uploaded" });
      const unadoptedKeys = published.outcome === "created" ? []
        : published.outcome === "reused" ? allNewKeys
        : [binaryStorageKey];
      // On promotion, thumbnailStorageKey is adopted only if the existing row had none; admitting a hold-checked
      // cleanup obligation lets `libraryRowHolds` keep it if adopted and reap it if not, without eager deletion.
      const cleanupCheckKeys = published.outcome === "promoted" ? [thumbnailStorageKey] : [];
      return { ok: true, result: { assetId: published.id, fingerprint: published.fingerprint }, unadoptedKeys, cleanupCheckKeys };
    }
    throw new NativeValidationError("native_validation_object_invalid");
  }

  /** A deterministic refusal at publication: nothing is published and the job settles as failed. The outputs it
   * leaves are released by the cleanup obligations admitted when they were assigned. */
  private async refusePublication(tx: Tx, job: NativeValidationJob, clock: Date, errorCode: string) {
    await tx.nativeValidationJob.update({ where: { id: job.id }, data: { status: "failed", result: Prisma.DbNull, errorCode, completedAt: clock, executorOwner: null, leaseExpiresAt: null } });
    return this.wake(tx, job, clock, "validation_failed");
  }

  private async wake(tx: Tx, job: NativeValidationJob, clock: Date, wakeKind: string, lease?: Date) {
    const dispatch = await appendExecutionDispatch(tx, { deploymentEpoch: job.deploymentEpoch, generation: job.generation, kind: "operation_driver", subject: { kind: "native_validation", id: job.id },
      inputHash: job.inputHash, dueAt: clock, wakeKind, ...(lease ? { deadlineKind: "lease" as const, observedDeadlineAt: lease } : {}) });
    return { dispatchIds: [dispatch.reference.dispatchId] };
  }

  private async finishFailure(tx: Tx, job: NativeValidationJob, clock: Date, errorCode: string, retryable: boolean) {
    const retry = retryable && job.chargedAttempts < job.maxAttempts && job.operationDeadlineAt > new Date(clock.getTime() + 5000);
    const updated = await tx.nativeValidationJob.update({ where: { id: job.id }, data: { status: retry ? "queued" : "failed", generation: retry ? { increment: 1 } : job.generation,
      attemptToken: null, executorOwner: null, leaseExpiresAt: null, result: Prisma.DbNull, errorCode,
      retryAt: retry ? new Date(clock.getTime() + Math.min(60_000, 5000 * 2 ** job.chargedAttempts)) : null, completedAt: retry ? null : clock } });
    return this.wake(tx, updated, clock, retry ? "validation_retry" : "validation_failed");
  }
  async failExecution(tx: Tx, ref: NativeValidationReference, context: ExecutorMutationContext, failure: { failureCode: string; retryable: boolean }): Promise<ExecutorMutationResult> {
    const { job, clock } = await this.owned(tx, ref, context);
    return this.finishFailure(tx, job, clock, failure.failureCode, failure.retryable);
  }
  async releaseExecution(tx: Tx, ref: NativeValidationReference, context: ExecutorMutationContext, release: { reason: string }): Promise<ExecutorMutationResult> {
    const { job, clock } = await this.owned(tx, ref, context);
    if (release.reason === "cancelled") {
      await tx.nativeValidationJob.update({ where: { id: job.id }, data: { status: "cancelled", completedAt: clock, executorOwner: null, leaseExpiresAt: null, errorCode: "asset_validation_cancelled" } });
      return this.wake(tx, job, clock, "validation_cancelled");
    }
    return this.finishFailure(tx, job, clock, `validation_${release.reason}`, release.reason !== "cancelled");
  }
  async expireExecution(tx: Tx, reference: ExecutionDispatchReference, attemptToken: string, observation: ExecutorExpiryObservation): Promise<ExecutorExpiryResult> {
    const locked = await this.lockExecution(tx, reference, attemptToken);
    if (locked.kind === "terminal") return { kind: locked.disposition.disposition === "superseded" ? "superseded" : "terminal" };
    const job = await tx.nativeValidationJob.findUniqueOrThrow({ where: { id: locked.ref.id } }); const clock = await now(tx);
    const due = observation.kind === "lease" ? job.leaseExpiresAt : job.operationDeadlineAt;
    if (!due || due.getTime() !== observation.observedDeadlineAt.getTime()) return due && due > clock ? { kind: "sleep", dueAt: due } : { kind: "superseded" };
    if (due > clock) return { kind: "sleep", dueAt: due };
    const wakes = await this.finishFailure(tx, job, clock, "asset_validation_deadline", observation.kind === "lease");
    return { kind: "expired", dispatchIds: wakes.dispatchIds };
  }

  private async registerJob(tx: Tx, row: NativeValidationJob) {
    if (["completed", "failed", "cancelled"].includes(row.status)) return [];
    const dispatch = await appendExecutionDispatch(tx, { deploymentEpoch: row.deploymentEpoch, generation: row.generation,
      kind: "operation_driver", subject: { kind: "native_validation", id: row.id }, inputHash: row.inputHash, dueAt: row.createdAt });
    return [dispatch.reference.dispatchId];
  }

  private async confirm(jobId: string, ids: readonly string[]) {
    if (!ids.length) return;
    try { await this.dependencies.register(ids); }
    catch { throw new NativeValidationError("native_validation_unavailable", { jobId }); }
  }
}
