import { admitMediaCleanupObligations } from "./media-cleanup-admission";
import { publicationEphemeralSchema, type PublicationEphemeral } from "@narriflow/validators/publication-execution";
import type { ExecutionArtifact, Prisma, PrismaClient } from "@prisma/client";
import { executionOutputDescriptorSchema, executionPartPlanSchema, executionTransferCommandSchema, executionTransferDispositionSchema,
  EXECUTION_TRANSFER_PART_BYTES, EXECUTION_TRANSFER_SINGLE_PUT_MAX_BYTES, isExecutionSinglePut, type ExecutionOutputDescriptor, type ExecutionPartPlan, type ExecutionTransferCommand, type ExecutionTransferDisposition } from "@narriflow/validators/execution-transfer";
import { executionMediaFunctionSchema } from "@narriflow/validators/execution";
import { uploadMimeTypes } from "@narriflow/validators";
import type { ExecutorLiveAuthority } from "./executor-control";
import { ExecutorControlError } from "./executor-control";
import type { VerifiedExecutionRequest } from "./execution-signature";
import { ExecutionStorageError, type createExecutionStorage, type ExecutionPinSource, type ExecutionMultipartAssignment } from "./execution-storage";

type Tx = Prisma.TransactionClient;
type Authority<TRef> = {
  authorize(fence: unknown, requireStarted?: boolean): Promise<ExecutorLiveAuthority>;
  withAuthority<T>(fence: unknown, requireStarted: boolean, work: (tx: Tx, authority: ExecutorLiveAuthority, ref: TRef) => Promise<T>, verifiedRequest?: VerifiedExecutionRequest): Promise<T>;
};
export interface ExecutionPreparedPackage {
  /** Fresh invocation-only provider access. Never serialized into an inbox or private input object. */
  publication?: PublicationEphemeral;
  input: { kind: "inline"; command: Prisma.JsonValue } | { kind: "object" };
  sources: readonly (ExecutionPinSource & { name: string; sha256?: string })[];
  /** Only these server-selected sources need an initial grant. Other exact IDs
   * remain available through source-read after actual process start. */
  initialSourceNames?: readonly string[];
  outputs: readonly ExecutionOutputDescriptor[];
  /** Fresh domain accessibility bound, not an operation deadline. Local
   * signing must finish before it expires; never serialized or extended. */
  permissionExpiresAt?: Date;
}
interface Options<TRef, TPrepared> {
  database: PrismaClient;
  authority: Authority<TRef>;
  storage: ReturnType<typeof createExecutionStorage>;
  /** Domain-specific resolvers validate their immutable command schema. No SQL
   * client, transaction, grant or permission escapes this request. */
  resolvePackage?(authority: ExecutorLiveAuthority): Promise<ExecutionPreparedPackage>;
  /** Only frozen local inputs; use this transaction and its freshly locked
   * domain reference. No provider or storage I/O may run under these locks. */
  resolvePackageWithinAuthority?(tx: Tx, authority: ExecutorLiveAuthority, ref: TRef, prepared: TPrepared | undefined): Promise<ExecutionPreparedPackage>;
  /** Bounded immutable input I/O only, before locks. This data grants no
   * permission: the local resolver must rebind it to the fresh locked rows. */
  preparePackage?(command: Extract<ExecutionTransferCommand, { action: "work-package" | "source-read" }>, verified: VerifiedExecutionRequest): Promise<TPrepared>;
  /** Local frozen-source resolution only; use this transaction and perform no provider I/O. */
  resolvePinSource?(row: Readonly<ExecutionArtifact>, authority: ExecutorLiveAuthority, tx: Tx): Promise<ExecutionPinSource>;
}

const contentTypes: Readonly<Record<string, readonly string[]>> = {
  source_thumbnail_small: ["image/webp"], source_thumbnail_large: ["image/webp"],
  source_audio: ["audio/webm", "audio/mp4", "audio/mpeg", "audio/wav", "audio/ogg", "audio/aac"],
  source_video: ["application/octet-stream", "audio/ogg", "audio/flac", ...uploadMimeTypes],
  render_variant: ["video/mp4"], editor_package: ["application/zip"], render_outcome: ["application/json"], clip_preview: ["video/mp4"], preview_peaks: ["application/json"], layout_evidence: ["application/json"], probe: ["application/json", "audio/wav"],
  thumbnail: ["image/png", "image/jpeg", "image/webp"], export_bundle: ["application/zip"], dub_mix: ["audio/wav", "audio/mpeg", "audio/mp4"], selection_window: ["application/json"],
  validated_font: ["font/ttf", "font/otf", "font/woff2", "application/font-sfnt", "application/x-font-ttf", "application/x-font-opentype", "application/octet-stream"],
  validated_asset: ["image/png", "image/jpeg", "image/webp", "image/gif", "video/mp4", "video/quicktime", "video/webm", "video/x-matroska",
    "audio/mpeg", "audio/wav", "audio/x-wav", "audio/mp4", "audio/x-m4a"],
  outbound_receipt: ["application/json"], publication_checkpoint: ["application/octet-stream"],
};
const invalid = (): never => { throw new ExecutorControlError("artifact_invalid"); };
const pending = { disposition: "transfer_pending" };
const granted = { disposition: "transfer_granted" };
function isGranted(value: Prisma.JsonValue) { return value !== null && typeof value === "object" && !Array.isArray(value) && value.disposition === "transfer_granted"; }
function isPending(value: Prisma.JsonValue) { return value !== null && typeof value === "object" && !Array.isArray(value) && value.disposition === "transfer_pending"; }
function wireGrant(value: { url: string; headers: Record<string, string>; expiresAt: Date }) { return { ...value, expiresAt: value.expiresAt.toISOString() }; }
function base64Sha256(hex: string) { return btoa(String.fromCharCode(...(hex.match(/../g) ?? []).map(pair => Number.parseInt(pair, 16)))); }
function stored(row: ExecutionArtifact) {
  if (!row.uploadByteLength) return invalid();
  return { artifactId: row.id, storageKey: row.storageKey, bindingHash: row.bindingHash, contentType: row.contentType, byteLength: Number(row.uploadByteLength) };
}
function assignment(row: ExecutionArtifact): ExecutionMultipartAssignment {
  if (!row.multipartUploadId || !row.uploadByteLength) return invalid();
  return { artifactId: row.id, storageKey: row.storageKey, bindingHash: row.bindingHash, contentType: row.contentType,
    byteLength: Number(row.uploadByteLength), uploadId: row.multipartUploadId, partSizeBytes: EXECUTION_TRANSFER_PART_BYTES };
}
function partBytes(row: ExecutionArtifact, number: number) {
  if (!row.uploadByteLength || number < 1 || number > Math.ceil(Number(row.uploadByteLength) / EXECUTION_TRANSFER_PART_BYTES)) return invalid();
  return Math.min(EXECUTION_TRANSFER_PART_BYTES, Number(row.uploadByteLength) - (number - 1) * EXECUTION_TRANSFER_PART_BYTES);
}

/** Only assigned outputs and exact frozen reads. Never accepts a storage key or URL. */
export function createExecutionTransfer<TRef, TPrepared = undefined>(options: Options<TRef, TPrepared>) {
  const db = options.database;
  async function row(tx: Tx, id: string, authority: ExecutorLiveAuthority) {
    await tx.$queryRaw`SELECT "id" FROM "ExecutionArtifact" WHERE "id"=${id}::uuid FOR UPDATE`;
    const found = await tx.executionArtifact.findUnique({ where: { id } });
    const prefix = `execution/${authority.fence.reference.deploymentEpoch}/${authority.fence.attemptToken}/${authority.fence.owner}/`;
    if (!found || found.attemptToken !== authority.fence.attemptToken || found.owner !== authority.fence.owner || !found.storageKey.startsWith(prefix)) return invalid();
    return found;
  }
  async function readReceipt(verified: VerifiedExecutionRequest) {
    const found = await db.executionInboxReceipt.findUnique({ where: { audience_deliveryId: { audience: verified.metadata.audience, deliveryId: verified.metadata.deliveryId } } });
    if (found && found.requestHash !== verified.requestHash) throw new ExecutorControlError("replay_conflict");
    return found && !isPending(found.disposition) && !isGranted(found.disposition) ? executionTransferDispositionSchema.parse(found.disposition) : null;
  }
  async function begin(verified: VerifiedExecutionRequest, command: ExecutionTransferCommand) {
    return db.$transaction(async tx => {
      const [epoch] = await tx.$queryRaw<Array<{ epoch: number }>>`SELECT "epoch" FROM "ExecutionEpoch" WHERE "id"=1 FOR SHARE`;
      if (!epoch || epoch.epoch !== command.fence.reference.deploymentEpoch) throw new ExecutorControlError("authority_lost");
      const lock = `executor-inbox:${verified.metadata.audience}:${verified.metadata.deliveryId}`;
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lock},0)) IS NULL AS "locked"`;
      return openReceipt(tx, verified);
    });
  }
  /** The caller holds this delivery's inbox lock. Returns the recorded answer of an exact replay. */
  async function openReceipt(tx: Tx, verified: VerifiedExecutionRequest): Promise<ExecutionTransferDisposition | null> {
    const prior = await tx.executionInboxReceipt.findUnique({ where: { audience_deliveryId: { audience: verified.metadata.audience, deliveryId: verified.metadata.deliveryId } } });
    if (prior) {
      if (prior.requestHash !== verified.requestHash) throw new ExecutorControlError("replay_conflict");
      return isPending(prior.disposition) || isGranted(prior.disposition) ? null : executionTransferDispositionSchema.parse(prior.disposition);
    }
    const [clock] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS "now"`;
    if (!clock) throw new ExecutorControlError("authority_lost");
    await tx.executionInboxReceipt.create({ data: { audience: verified.metadata.audience, deliveryId: verified.metadata.deliveryId, requestHash: verified.requestHash,
      keyId: verified.metadata.keyId, disposition: pending, committedAt: clock.now, expiresAt: new Date(clock.now.getTime() + 7 * 24 * 60 * 60_000) } });
    return null;
  }
  /** Records the answer in the transaction that made it true. The first recorded answer stands. */
  async function closeReceipt(tx: Tx, verified: VerifiedExecutionRequest, result: ExecutionTransferDisposition): Promise<ExecutionTransferDisposition> {
    const value = executionTransferDispositionSchema.parse(result);
    if (new TextEncoder().encode(JSON.stringify(value)).byteLength > 64 * 1024) throw new ExecutorControlError("artifact_invalid");
    const identity = { audience: verified.metadata.audience, deliveryId: verified.metadata.deliveryId };
    await tx.executionInboxReceipt.updateMany({ where: { ...identity, requestHash: verified.requestHash, disposition: { equals: pending } }, data: { disposition: value as Prisma.InputJsonValue } });
    const winner = await tx.executionInboxReceipt.findUniqueOrThrow({ where: { audience_deliveryId: identity } });
    if (winner.requestHash !== verified.requestHash) throw new ExecutorControlError("replay_conflict");
    return executionTransferDispositionSchema.parse(winner.disposition);
  }
  async function finish(verified: VerifiedExecutionRequest, command: ExecutionTransferCommand, result: ExecutionTransferDisposition) {
    const value = executionTransferDispositionSchema.parse(result);
    if (new TextEncoder().encode(JSON.stringify(value)).byteLength > 64 * 1024) throw new ExecutorControlError("artifact_invalid");
    return options.authority.withAuthority(command.fence, command.action !== "work-package", async tx => {
      const where = { audience: verified.metadata.audience, deliveryId: verified.metadata.deliveryId, requestHash: verified.requestHash };
      if (["work_package", "source_read"].includes(value.disposition)) {
        // Only canonical command identity is durable. Replays pass this fresh
        // ownership boundary again and issue new grants; URLs and credentials
        // never become seven-day inbox facts or revive a revoked owner.
        await tx.executionInboxReceipt.updateMany({where:{...where,disposition:{equals:pending}},data:{disposition:granted}});
        const receipt=await tx.executionInboxReceipt.findUniqueOrThrow({where:{audience_deliveryId:{audience:where.audience,deliveryId:where.deliveryId}}});
        if(receipt.requestHash!==verified.requestHash)throw new ExecutorControlError("replay_conflict");
        if(!isGranted(receipt.disposition))throw new ExecutorControlError("artifact_invalid");
        return value;
      }
      return closeReceipt(tx, verified, value);
    });
  }
  async function initialize(command: Extract<ExecutionTransferCommand, { action: "upload-initialize" }>, verified: VerifiedExecutionRequest): Promise<ExecutionTransferDisposition> {
    let firstAttempt = false;
    // The opened upload, its part grants and the delivery's answer commit together.
    const ready = async (tx: Tx, found: ExecutionArtifact, authority: ExecutorLiveAuthority): Promise<ExecutionTransferDisposition> => {
      const value = assignment(found);
      const opened = { disposition: "upload_ready" as const, artifactId: found.id, uploadId: value.uploadId, byteLength: value.byteLength, partSizeBytes: EXECUTION_TRANSFER_PART_BYTES,
        partCount: Math.ceil(value.byteLength / EXECUTION_TRANSFER_PART_BYTES) };
      if (!command.parts) return closeReceipt(tx, verified, opened);
      return recordParts(tx, found, authority, command.parts, verified, grants => ({ ...opened, grants }));
    };
    const started = await options.authority.withAuthority(command.fence, true, async (tx, authority) => {
      const replay = await openReceipt(tx, verified);
      if (replay) return { answer: replay };
      const found = await row(tx, command.artifactId, authority);
      firstAttempt = found.uploadByteLength === null;
      // An output of at most one part is a single PUT. Only a source pin keeps multipart at that size.
      if (found.sourceEtag === null && command.byteLength <= EXECUTION_TRANSFER_SINGLE_PUT_MAX_BYTES) return invalid();
      if (found.committedAt || found.multipartCompleteIntentAt || found.multipartAbortIntentAt || !contentTypes[found.role]?.includes(command.contentType) || BigInt(command.byteLength) > found.maxBytes ||
        (found.sourceByteLength !== null && found.sourceByteLength !== BigInt(command.byteLength)) ||
        (found.uploadByteLength !== null && (found.uploadByteLength !== BigInt(command.byteLength) || found.contentType !== command.contentType))) return invalid();
      if (found.multipartUploadId) return { answer: await ready(tx, found, authority) };
      return { record: found.uploadByteLength !== null ? found : await tx.executionArtifact.update({ where: { id: found.id }, data: { uploadByteLength: BigInt(command.byteLength), contentType: command.contentType, multipartPartChecksums: [] } }) };
    }, verified);
    if (started.answer) return started.answer;
    const { record } = started;
    // Only an earlier attempt that recorded its length can have left an upload behind.
    const existing = firstAttempt ? [] : await options.storage.findUnfinished(record.storageKey);
    const created = existing[0]?.uploadId ?? (await options.storage.create({ artifactId: record.id, storageKey: record.storageKey, bindingHash: record.bindingHash, contentType: record.contentType, byteLength: command.byteLength })).uploadId;
    const { adopted, answer } = await options.authority.withAuthority(command.fence, true, async (tx, authority) => {
      const current = await row(tx, command.artifactId, authority);
      if (current.committedAt || current.multipartCompleteIntentAt || current.multipartAbortIntentAt) return invalid();
      const adopted = current.multipartUploadId ? current : await tx.executionArtifact.update({ where: { id: current.id }, data: { multipartUploadId: created } });
      return { adopted, answer: await ready(tx, adopted, authority) };
    }, verified);
    if (adopted.multipartUploadId !== created && !existing.length) await options.storage.abort({ ...assignment(adopted), uploadId: created });
    return answer;
  }
  type RequestedParts = Extract<ExecutionTransferCommand, { action: "upload-parts" }>["parts"];
  type PartGrants = Extract<ExecutionTransferDisposition, { disposition: "upload_parts" }>["grants"];
  /** Plans these parts and signs their grants. Grants answer this call only; the inbox records that they were given. */
  async function recordParts(tx: Tx, found: ExecutionArtifact, authority: ExecutorLiveAuthority, requested: RequestedParts, verified: VerifiedExecutionRequest,
    answer: (grants: PartGrants) => ExecutionTransferDisposition) {
    const assigned = assignment(found), parts: ExecutionPartPlan = executionPartPlanSchema.parse(found.multipartPartChecksums ?? []);
    for (const part of requested) {
      if (part.byteLength !== partBytes(found, part.partNumber)) return invalid();
      while (parts.length < part.partNumber) parts.push(null);
      const tuple: [number, string, string] = [part.byteLength, part.checksumMd5, part.checksumSha256];
      const prior = parts[part.partNumber - 1];
      if (prior && JSON.stringify(prior) !== JSON.stringify(tuple)) return invalid();
      parts[part.partNumber - 1] = tuple;
    }
    const grants = await Promise.all(requested.map(async part => ({ partNumber: part.partNumber,
      ...wireGrant(await options.storage.signPart(assigned, { ...part, leaseExpiresAt: authority.leaseExpiresAt, operationDeadlineAt: authority.operationDeadlineAt })) })));
    return retainGrant(tx, found, authority, verified, answer(grants), grants.map(item => Date.parse(item.expiresAt)), parts);
  }
  async function retainGrant(tx: Tx, found: ExecutionArtifact, authority: ExecutorLiveAuthority, verified: VerifiedExecutionRequest, result: ExecutionTransferDisposition,
    expires: readonly number[], parts?: ExecutionPartPlan) {
    const value = executionTransferDispositionSchema.parse(result);
    if (new TextEncoder().encode(JSON.stringify(value)).byteLength > 64 * 1024) return invalid();
    await tx.executionArtifact.update({ where: { id: found.id }, data: {
      ...(parts ? { multipartPartChecksums: parts } : {}),
      grantExpiresAt: new Date(Math.max(found.grantExpiresAt.getTime(), ...expires)),
    } });
    await recordGrant(tx, verified, authority, expires);
    return value;
  }
  async function grant(command: Extract<ExecutionTransferCommand, { action: "upload-parts" | "source-range" | "upload-put" }>, verified: VerifiedExecutionRequest) {
    // Only local presigning runs while these locks are held. Storage mutations
    // retain their existing persisted-intent phases outside the transaction.
    return options.authority.withAuthority(command.fence, true, async (tx, authority) => {
      const found = await row(tx, command.artifactId, authority);
      if (found.committedAt || found.multipartCompleteIntentAt || found.multipartAbortIntentAt) return invalid();
      if (command.action === "upload-put") return grantPut(tx, found, authority, command, verified);
      if (command.action === "upload-parts") return recordParts(tx, found, authority, command.parts, verified, grants => ({ disposition: "upload_parts", artifactId: found.id, grants }));
      if (!options.resolvePinSource) return invalid();
      const frozen = await options.resolvePinSource(found, authority, tx);
      if (frozen.etag !== found.sourceEtag || BigInt(frozen.byteLength) !== found.sourceByteLength) return invalid();
      const start = (command.partNumber - 1) * EXECUTION_TRANSFER_PART_BYTES;
      const range = wireGrant(await options.storage.signSourceRange(assignment(found), frozen, { start, end: start + partBytes(found, command.partNumber), ...authority }));
      return retainGrant(tx, found, authority, verified, { disposition: "source_range", artifactId: found.id, partNumber: command.partNumber, grant: range }, [Date.parse(range.expiresAt)]);
    }, verified);
  }
  /** The first grant fixes the output's length, type and SHA-256. Every later grant for its key signs the same
   * values, so R2 can only ever hold these bytes there, and `If-None-Match: *` stops any second write. */
  async function grantPut(tx: Tx, found: ExecutionArtifact, authority: ExecutorLiveAuthority, command: Extract<ExecutionTransferCommand, { action: "upload-put" }>,
    verified: VerifiedExecutionRequest) {
    if (found.sourceEtag !== null || found.multipartUploadId || !contentTypes[found.role]?.includes(command.contentType) || BigInt(command.byteLength) > found.maxBytes ||
      (found.uploadByteLength !== null && (found.uploadByteLength !== BigInt(command.byteLength) || found.contentType !== command.contentType || found.checksumSha256 !== command.sha256))) return invalid();
    const current = found.uploadByteLength !== null ? found : await tx.executionArtifact.update({ where: { id: found.id },
      data: { uploadByteLength: BigInt(command.byteLength), contentType: command.contentType, checksumSha256: command.sha256 } });
    if (!isExecutionSinglePut(current)) return invalid();
    const put = wireGrant(await options.storage.signPut(stored(current), { ...authority, checksumSha256: base64Sha256(command.sha256) }));
    return retainGrant(tx, current, authority, verified, { disposition: "upload_put", artifactId: current.id, key: current.storageKey,
      byteLength: command.byteLength, sha256: command.sha256, grant: put }, [Date.parse(put.expiresAt)]);
  }
  async function recordGrant(tx: Tx, verified: VerifiedExecutionRequest, authority: ExecutorLiveAuthority, expires: readonly number[], permissionExpiresAt?: Date) {
    const [recordClock] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS "now"`;
    if (!recordClock) throw new ExecutorControlError("authority_lost");
    await tx.executionInboxReceipt.upsert({ where: { audience_deliveryId: { audience: verified.metadata.audience, deliveryId: verified.metadata.deliveryId } },
      create: { audience: verified.metadata.audience, deliveryId: verified.metadata.deliveryId, requestHash: verified.requestHash,
        keyId: verified.metadata.keyId, disposition: granted, committedAt: recordClock.now, expiresAt: new Date(recordClock.now.getTime() + 7 * 24 * 60 * 60_000) },
      update: { disposition: granted },
    });
    // Signing is asynchronous local work. A lease or deadline that expires
    // while it runs must roll back the plan, retention and inbox together.
    const [clock] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS "now"`;
    if (!clock || authority.leaseExpiresAt <= clock.now || authority.operationDeadlineAt <= clock.now) throw new ExecutorControlError("authority_lost");
    if (permissionExpiresAt && (!Number.isFinite(permissionExpiresAt.getTime()) || permissionExpiresAt <= clock.now)) throw new ExecutorControlError("authority_lost");
    if (expires.some(expiry => expiry <= clock.now.getTime() || expiry > authority.leaseExpiresAt.getTime() || expiry > authority.operationDeadlineAt.getTime() || expiry > clock.now.getTime() + 120_000)) {
      throw new ExecutionStorageError("storage_grant_expired");
    }
  }
  /** Seals a multipart upload. For a single PUT it only reads back what R2 stored: an executor that lost its PUT
   * answer, or met 412 on a retry, learns here whether the stored object is exactly its own. */
  async function complete(command: Extract<ExecutionTransferCommand, { action: "upload-complete" }>, verified: VerifiedExecutionRequest): Promise<ExecutionTransferDisposition> {
    let firstAttempt = false;
    const started = await options.authority.withAuthority(command.fence, true, async (tx, authority) => {
      const replay = await openReceipt(tx, verified);
      if (replay) return { answer: replay };
      const found = await row(tx, command.artifactId, authority);
      firstAttempt = found.multipartCompleteIntentAt === null;
      if (found.multipartAbortIntentAt || found.uploadByteLength !== BigInt(command.byteLength) || (found.checksumSha256 && found.checksumSha256 !== command.sha256)) return invalid();
      // A single PUT's grant recorded its SHA-256, so the check above already bound it.
      if (isExecutionSinglePut(found)) return { record: found, single: true };
      assignment(found);
      const parts = executionPartPlanSchema.parse(found.multipartPartChecksums);
      if (parts.length !== Math.ceil(command.byteLength / EXECUTION_TRANSFER_PART_BYTES) || parts.some(part => !part)) return invalid();
      return { record: found.multipartCompleteIntentAt ? found : await tx.executionArtifact.update({ where: { id: found.id }, data: { multipartCompleteIntentAt: new Date(), checksumSha256: command.sha256 } }) };
    }, verified);
    if (started.answer) return started.answer;
    const { record } = started;
    const sealed = "single" in started ? await options.storage.headPut(stored(record), base64Sha256(command.sha256)) : await sealMultipart(record, firstAttempt);
    return options.authority.withAuthority(command.fence, true, async (tx, authority) => {
      const current = await row(tx, command.artifactId, authority);
      if (current.multipartAbortIntentAt || current.checksumSha256 !== command.sha256 || current.uploadByteLength !== BigInt(sealed?.byteLength ?? command.byteLength)) return invalid();
      // Nothing at the key: the PUT this completion vouches for never landed. Said only once this owner's
      // authority and assignment held again, so an executor may keep working on this answer alone.
      if (!sealed) throw new ExecutionStorageError("storage_object_missing");
      if (current.etag && (current.etag !== sealed.etag || current.byteLength !== BigInt(sealed.byteLength))) return invalid();
      if (!current.committedAt) await tx.executionArtifact.update({ where: { id: current.id }, data: { etag: sealed.etag, byteLength: BigInt(sealed.byteLength) } });
      return closeReceipt(tx, verified, { disposition: "upload_completed", artifactId: record.id,
        object: { key: sealed.key, etag: sealed.etag, byteLength: sealed.byteLength, contentType: sealed.contentType, sha256: command.sha256 } });
    }, verified);
  }
  async function sealMultipart(record: ExecutionArtifact, firstAttempt: boolean) {
    const upload = assignment(record);
    // Completion never starts before its intent is recorded, so a first attempt has no object to find.
    const found = firstAttempt ? null : await options.storage.head(upload);
    if (found) return found;
    try {
      return await options.storage.complete(upload, executionPartPlanSchema.parse(record.multipartPartChecksums).map(part => part ? part[1] : invalid()));
    } catch (error) {
      if (!(error instanceof ExecutionStorageError) || !["storage_completion_unconfirmed", "storage_upload_missing"].includes(error.code)) throw error;
      return await options.storage.head(upload) ?? (() => { throw new ExecutionStorageError("storage_completion_unconfirmed"); })();
    }
  }
  async function assignOutputs(tx: Tx, live: ExecutorLiveAuthority, descriptors: readonly ExecutionOutputDescriptor[]) {
    const values = [], cleanupKeys: string[] = [];
    for (const descriptor of descriptors) {
      if (!contentTypes[descriptor.role]?.includes(descriptor.contentType) || (descriptor.sourceEtag === undefined) !== (descriptor.sourceByteLength === undefined)) return invalid();
      const identity = { attemptToken: live.fence.attemptToken, owner: live.fence.owner, role: descriptor.role, bindingHash: descriptor.bindingHash };
      let found = await tx.executionArtifact.findUnique({ where: { attemptToken_owner_role_bindingHash: identity } });
      if (!found) {
        const id = crypto.randomUUID();
        let storageKey = `execution/${live.fence.reference.deploymentEpoch}/${live.fence.attemptToken}/${live.fence.owner}/${id}`;
        if (descriptor.role === "clip_preview") storageKey += ".mp4";
        if (descriptor.role === "preview_peaks") {
          const preview = await tx.executionArtifact.findUnique({ where: { attemptToken_owner_role_bindingHash: { ...identity, role: "clip_preview" } } });
          if (!preview || !preview.storageKey.endsWith(".mp4")) return invalid();
          storageKey = preview.storageKey.slice(0, -4) + ".peaks.json";
        }
        const [clock] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS "now"`;
        if (!clock) throw new ExecutorControlError("epoch_unavailable");
        found = await tx.executionArtifact.create({ data: { ...identity, id, storageKey,
          contentType: descriptor.contentType, maxBytes: BigInt(descriptor.maxBytes), sourceEtag: descriptor.sourceEtag ?? null,
          sourceByteLength: descriptor.sourceByteLength === undefined ? null : BigInt(descriptor.sourceByteLength), createdAt: clock.now, grantExpiresAt: new Date(clock.now.getTime() + 1000) } });
      }
      if (found.maxBytes !== BigInt(descriptor.maxBytes) || found.sourceEtag !== (descriptor.sourceEtag ?? null) || found.sourceByteLength !== (descriptor.sourceByteLength === undefined ? null : BigInt(descriptor.sourceByteLength))) return invalid();
      cleanupKeys.push(found.storageKey);
      values.push({ ...descriptor, artifactId: found.id, contentTypes: [...contentTypes[descriptor.role]!] });
    }
    await admitMediaCleanupObligations(tx, cleanupKeys.map(objectKey => ({ origin: "assigned_execution_artifact" as const, cleanupClass: "assigned_artifact" as const, objectKey,
      notBefore: new Date(live.operationDeadlineAt.getTime() + 120_000) })));
    return values;
  }
  async function workPackage(command: Extract<ExecutionTransferCommand, { action: "work-package" }>) {
    const authority = await options.authority.authorize(command.fence, false);
    if (!options.resolvePackage) return invalid();
    const prepared = await options.resolvePackage(authority);
    if (prepared.outputs.length > 16 || prepared.sources.length > 4096) return invalid();
    if ((authority.functionName === "publication") !== (prepared.publication !== undefined)) return invalid();
    if (prepared.publication !== undefined) publicationEphemeralSchema.parse(prepared.publication);
    const descriptors = prepared.outputs.map(value => executionOutputDescriptorSchema.parse(value));
    const outputs = await options.authority.withAuthority(command.fence, false, (tx, live) => assignOutputs(tx, live, descriptors));
    return signWorkPackage(prepared, authority, outputs);
  }
  async function signWorkPackage(prepared: ExecutionPreparedPackage, authority: ExecutorLiveAuthority, outputs: Awaited<ReturnType<typeof assignOutputs>>) {
    const publication = prepared.publication === undefined ? undefined : publicationEphemeralSchema.parse(prepared.publication);
    const input = prepared.input.kind === "inline" ? prepared.input : await (async () => {
      if (!authority.input) throw new ExecutorControlError("storage_unavailable");
      const frozen = { storageKey: authority.input.storageKey, etag: authority.input.etag, byteLength: Number(authority.input.byteLength) };
      return { kind: "object" as const, ...frozen, sha256: authority.input.sha256, ...wireGrant(await options.storage.signInput(frozen, authority)) };
    })();
    const initial = prepared.initialSourceNames === undefined ? prepared.sources.slice(0, 16) : prepared.initialSourceNames.map(name => prepared.sources.find(source => source.name === name));
    if (initial.length > 16 || new Set(initial.map(source => source?.name)).size !== initial.length || initial.some(source => source === undefined)) return invalid();
    const sources = await Promise.all(initial.map(async source => {
      if (!source) return invalid();
      return { ...source, ...wireGrant(await options.storage.signSource(source, authority)) };
    }));
    return executionTransferDispositionSchema.parse({ disposition: "work_package", functionName: executionMediaFunctionSchema.parse(authority.functionName), inputHash: authority.fence.reference.inputHash, input, sources, outputs, ...(publication ? {publication} : {}) });
  }
  async function localPackageGrant(command: Extract<ExecutionTransferCommand, { action: "work-package" | "source-read" }>, verified: VerifiedExecutionRequest) {
    const preparedInput = await options.preparePackage?.(command, verified);
    return options.authority.withAuthority(command.fence, command.action !== "work-package", async (tx, live, ref) => {
      if (!options.resolvePackageWithinAuthority) return invalid();
      const prepared = await options.resolvePackageWithinAuthority(tx, live, ref, preparedInput);
      if (prepared.outputs.length > 16 || prepared.sources.length > 4096 || (live.functionName === "publication") !== (prepared.publication !== undefined)) return invalid();
      let value: ExecutionTransferDisposition;
      const expires: number[] = [];
      if (command.action === "work-package") {
        const outputs = await assignOutputs(tx, live, prepared.outputs.map(value => executionOutputDescriptorSchema.parse(value)));
        const result = await signWorkPackage(prepared, live, outputs);
        if (result.disposition !== "work_package") return invalid();
        expires.push(...result.sources.map(source => Date.parse(source.expiresAt)));
        if (result.input.kind === "object") expires.push(Date.parse(result.input.expiresAt));
        value = result;
      } else {
        const source = prepared.sources.find(value => value.name === command.sourceId);
        if (!source) return invalid();
        const { name: _name, ...object } = source;
        const grant = wireGrant(await options.storage.signSource(source, live));
        expires.push(Date.parse(grant.expiresAt));
        value = executionTransferDispositionSchema.parse({ disposition: "source_read", sourceId: command.sourceId, object, grant });
      }
      if (new TextEncoder().encode(JSON.stringify(value)).byteLength > 64 * 1024) return invalid();
      await recordGrant(tx, verified, live, expires, prepared.permissionExpiresAt);
      return value;
    }, verified);
  }
  async function execute(input: { command: unknown; verifiedRequest: VerifiedExecutionRequest }): Promise<ExecutionTransferDisposition> {
    const command = executionTransferCommandSchema.parse(input.command), verified = input.verifiedRequest;
    if (!["executor-control", "dev-device"].includes(verified.metadata.audience)) throw new ExecutorControlError("invalid_audience");
    if (command.action === "upload-parts" || command.action === "source-range" || command.action === "upload-put") return grant(command, verified);
    if ((command.action === "work-package" || command.action === "source-read") && options.resolvePackageWithinAuthority) return localPackageGrant(command, verified);
    const replay = await readReceipt(verified);
    if (replay) return replay;
    if (command.action === "upload-initialize") return initialize(command, verified);
    if (command.action === "upload-complete") return complete(command, verified);
    const recorded = await begin(verified, command);
    if (recorded) return recorded;
    let result: ExecutionTransferDisposition;
    if (command.action === "work-package") result = await workPackage(command);
    else if (command.action === "source-read") {
      const authority = await options.authority.authorize(command.fence);
      if (!options.resolvePackage) return invalid();
      const prepared = await options.resolvePackage(authority);
      const source = prepared.sources.find(value => value.name === command.sourceId);
      if (!source) return invalid();
      const { name: _name, ...object } = source;
      result = { disposition: "source_read", sourceId: command.sourceId, object, grant: wireGrant(await options.storage.signSource(source, authority)) };
    } else {
      const found = await options.authority.withAuthority(command.fence, true, async (tx, authority) => {
        const current = await row(tx, command.artifactId, authority);
        // A planned single PUT has no multipart upload to abort and its object may already be stored; the key stays
        // under its cleanup obligation, and an abort intent would only block its commit.
        if (current.committedAt || current.multipartCompleteIntentAt || isExecutionSinglePut(current)) throw new ExecutionStorageError("storage_completion_unconfirmed");
        return current.multipartAbortIntentAt ? current : tx.executionArtifact.update({ where: { id: current.id }, data: { multipartAbortIntentAt: new Date() } });
      });
      if (found.multipartUploadId) await options.storage.abort(assignment(found));
      result = { disposition: "upload_aborted", artifactId: found.id };
    }
    return finish(verified, command, result);
  }
  return { execute };
}
