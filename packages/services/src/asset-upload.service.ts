import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import {
  assetUploadIdSchema,
  assetUploadOfferSchema,
  assetUploadReservedBytes,
  classifyAssetUpload,
  libraryFontRequirement,
  libraryStorageRequirement,
  type AssetUploadContentType,
  type AssetUploadKind,
  type AssetUploadOffer,
  type AssetUploadOfferResult,
} from "@narriflow/validators";
import { validatedFontFaceSchema, type NativeValidationInput } from "@narriflow/validators/native-validation";
import { acquireLibraryStorageLock, brandOwnerSql, libraryStorageUsage, OPEN_ASSET_UPLOAD, type LibraryStorageUsage } from "./asset-library-storage";
import {
  assertBrandManageAllowed,
  assertBrandMutationAllowedWithAnalytics,
  brandOwnerStoragePrefix,
  brandOwnerWhere,
  type BrandActorScope,
} from "./brand-ownership";
import { databaseNow } from "./execution-clock";
import { ExpectedDomainFailureError, type ExpectedDomainFailureCatalog, type ExpectedDomainFailureDetails } from "./expected-domain-failure";
import { admitMediaCleanupObligations } from "./media-cleanup-admission";
import type { NativeValidationJobView, NativeValidationObject } from "./native-validation";
import { plannedOutputKeys, type UploadPosterInput, type WorkerAssetValidationOutcome, type WorkerAssetValidationRequest } from "./worker-asset-validation";

/** How long an offer's signed PUT, and so its reservation without a job, lasts. */
export const ASSET_UPLOAD_TTL_SECONDS = 60 * 60;
/** The uploaded input is deleted this long after the offer's expiry: past the PUT and the 10-minute validation. */
export const ASSET_UPLOAD_INPUT_GRACE_MS = 15 * 60_000;
/**
 * A fast-path attempt's three clocks. It writes outputs only within FAST_PATH_WRITE_WINDOW_MS of starting (Worker
 * clock), its publication adopts them only within FAST_PATH_PUBLISH_WINDOW_MS of admitting their cleanup (database
 * clock), and that cleanup falls due FAST_PATH_OUTPUT_GRACE_MS after admission. The grace is well past both windows,
 * so the cleaner never meets an output that can still be written or adopted.
 */
export const FAST_PATH_WRITE_WINDOW_MS = 5 * 60_000;
export const FAST_PATH_PUBLISH_WINDOW_MS = 10 * 60_000;
export const FAST_PATH_OUTPUT_GRACE_MS = 30 * 60_000;

const assetUploadFailures = {
  asset_library_storage_full: "conflict",
  asset_library_font_limit_reached: "conflict",
  asset_upload_type_unsupported: "unprocessable",
  asset_upload_too_large: "unprocessable",
  asset_upload_empty: "unprocessable",
  asset_upload_not_found: "missing",
  asset_upload_expired: "conflict",
  asset_upload_object_missing: "missing",
  asset_upload_size_mismatch: "unprocessable",
} as const satisfies ExpectedDomainFailureCatalog<string>;
export type AssetUploadFailureCode = keyof typeof assetUploadFailures;

const failureMessages: Record<AssetUploadFailureCode, string> = {
  asset_library_storage_full: "Your library is full",
  asset_library_font_limit_reached: "This plan has no room for another font",
  asset_upload_type_unsupported: "This file type isn't supported",
  asset_upload_too_large: "This file is too large",
  asset_upload_empty: "This file is empty",
  asset_upload_not_found: "Upload not found",
  asset_upload_expired: "This upload expired",
  asset_upload_object_missing: "The file hasn't finished uploading",
  asset_upload_size_mismatch: "The uploaded file doesn't match",
};

export class AssetUploadError extends ExpectedDomainFailureError<AssetUploadFailureCode> {
  constructor(code: AssetUploadFailureCode, details?: ExpectedDomainFailureDetails) {
    super({ code, kind: assetUploadFailures[code], message: failureMessages[code], details });
    this.name = "AssetUploadError";
  }
}

/** Logs the refusal (no URL, key or file name) and returns the error to throw. */
function refuse(code: AssetUploadFailureCode, scope: BrandActorScope, context: Record<string, unknown>, details?: ExpectedDomainFailureDetails) {
  console.warn(JSON.stringify({ level: "warn", message: "asset_upload_refused", code, workspaceId: scope.workspaceId, ...context }));
  return new AssetUploadError(code, details);
}

/** One `AssetUpload` row, with bytes as numbers. */
export interface AssetUploadRow {
  id: string;
  workspaceId: string;
  createdByUserId: string;
  kind: AssetUploadKind;
  filename: string;
  contentType: string;
  declaredBytes: number;
  reservedBytes: number;
  fingerprint: string;
  audioKind: "music" | "sfx" | null;
  storageKey: string;
  expiresAt: Date;
  jobId: string | null;
}

/** The statements of one transaction, all for one Workspace. Production: `prismaAssetUploadStore`. */
export interface AssetUploadTransaction {
  /** The transaction's Prisma client, handed to `admitWithin`. */
  readonly client: Prisma.TransactionClient;
  lockStorage(): Promise<void>;
  clock(): Promise<Date>;
  /** Optional single-query snapshot for `offer`: reads clock, storage usage, open font uploads and staleness together. */
  offerSnapshot?(isFont: boolean): Promise<{ clock: Date; usage: LibraryStorageUsage; fontSlotsTaken: number; hasStaleUploads: boolean }>;
  /** Deletes this Workspace's rows that reserve nothing and that no `complete` replay needs: no job and expired
   * over a day ago, or a job terminal (or gone) for over a day. */
  sweepFinished(): Promise<void>;
  usage(): Promise<LibraryStorageUsage>;
  /** Font slots in use: live validated fonts plus open font uploads. */
  fontSlotsTaken(): Promise<number>;
  insert(row: AssetUploadRow): Promise<void>;
  admitInputCleanup(objectKey: string, notBefore: Date): Promise<void>;
  /** Cleanup for the objects a fast-path attempt may write, due at `notBefore`. The cleaner keeps any key a library
   * row names and deletes the rest, so the attempt needs no delete of its own on any path. */
  admitOutputCleanup(objectKeys: readonly string[], notBefore: Date): Promise<void>;
  /** The row `FOR UPDATE`, or null when it is not this Workspace's or is gone. */
  lockUpload(id: string): Promise<AssetUploadRow | null>;
  bindJob(id: string, jobId: string): Promise<void>;
  /** Deletes the row when it has no job. */
  deleteUnbound(id: string): Promise<void>;
}

export interface AssetUploadStore {
  transaction<T>(scope: BrandActorScope, run: (tx: AssetUploadTransaction) => Promise<T>): Promise<T>;
  find(workspaceId: string, id: string): Promise<AssetUploadRow | null>;
  /** A live file of this owner with these bytes, which an offer answers with instead of an upload. */
  findDuplicate(scope: BrandActorScope, kind: AssetUploadKind, fingerprint: string): Promise<{ kind: AssetUploadKind; assetId: string } | null>;
}

export interface AssetUploadStorage {
  /** The stored object, or null when there is none. */
  head(key: string): Promise<NativeValidationObject | null>;
  presignPut(input: { key: string; contentType: string; expiresInSeconds: number }): Promise<string>;
  /** Optional best-effort removal of a temporary upload or unadopted validated object. */
  deleteObject?(key: string): Promise<void>;
}

export interface AssetUploadValidation {
  admitWithin(tx: Prisma.TransactionClient, scope: BrandActorScope, input: NativeValidationInput, object: NativeValidationObject): Promise<{ job: NativeValidationJobView; registerDispatch: () => Promise<void> }>;
  publishDirectWithin?(
    tx: Prisma.TransactionClient,
    scope: BrandActorScope,
    input: NativeValidationInput,
    object: NativeValidationObject,
    outcome: Exclude<WorkerAssetValidationOutcome, { mode: "fallback" }>,
  ): Promise<{ job: NativeValidationJobView; unadoptedKeys: string[] }>;
  resume(scope: BrandActorScope, jobId: string): Promise<NativeValidationJobView>;
}

export interface AssetUploadDependencies {
  storage: AssetUploadStorage;
  validation: AssetUploadValidation;
  /** Optional synchronous Worker validator; returns `{ mode: "fallback" }` to defer to Modal. */
  validateDirect?: (request: WorkerAssetValidationRequest) => Promise<WorkerAssetValidationOutcome>;
  /** Wall clock for the PUT's lifetime; the reservation itself uses the database clock. */
  now?: () => number;
}

const EXTENSIONS: Record<AssetUploadContentType, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/svg+xml": "svg", "image/gif": "gif",
  "video/mp4": "mp4", "video/quicktime": "mov",
  "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/mp4": "m4a", "audio/x-m4a": "m4a",
  "font/ttf": "ttf", "font/otf": "otf", "font/woff2": "woff2", "application/font-sfnt": "ttf",
};

/** The PUT target, under a prefix the closure inventory already lists and `admitWithin` accepts. */
export function assetUploadStorageKey(scope: BrandActorScope, kind: AssetUploadKind, id: string, contentType: AssetUploadContentType): string {
  const prefix = kind === "audio" ? `workspaces/${scope.workspaceId}/audio-assets/`
    : brandOwnerStoragePrefix(scope, kind === "font" ? "brand-fonts" : "visual-assets");
  return `${prefix}uploads/${id}.${EXTENSIONS[contentType]}`;
}

function titleFrom(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return (dot > 0 ? filename.slice(0, dot) : filename).trim().slice(0, 120).trim() || "Untitled";
}

type InputOf<K extends NativeValidationInput["kind"]> = Extract<NativeValidationInput, { kind: K }>;
/** What the validation job is asked to check, built from the row the offer wrote. Its content type is one the
 * offer classified, so the job's own schema accepts it. */
function validationInput(row: AssetUploadRow): NativeValidationInput {
  const common = { key: row.storageKey, sizeBytes: row.declaredBytes, fingerprint: row.fingerprint };
  if (row.kind === "font") return { kind: "font", ...common, contentType: row.contentType as InputOf<"font">["contentType"] };
  if (row.kind === "audio") {
    return { kind: "audio", ...common, contentType: row.contentType as InputOf<"audio">["contentType"], title: titleFrom(row.filename), audioKind: row.audioKind ?? "music" };
  }
  return { kind: "visual", ...common, contentType: row.contentType as InputOf<"visual">["contentType"], title: titleFrom(row.filename), provenance: "uploaded" };
}

/**
 * Every Asset Library upload: an offer that reserves the bytes, a `complete` that binds the upload to its
 * validation job, and a cancel (plan D2). Each transaction takes the Workspace storage lock first, so the
 * offers, completes and cancels of one Workspace run one at a time.
 */
export class AssetUploadService {
  private readonly now: () => number;
  constructor(private readonly store: AssetUploadStore, private readonly deps: AssetUploadDependencies) {
    this.now = deps.now ?? Date.now;
  }

  async offer(scope: BrandActorScope, raw: AssetUploadOffer): Promise<AssetUploadOfferResult> {
    assertBrandManageAllowed(scope);
    await assertBrandMutationAllowedWithAnalytics(scope, "brand.customFonts", "font");
    const input = assetUploadOfferSchema.parse(raw);
    const type = classifyAssetUpload(input);
    const log = { sizeBytes: input.sizeBytes, ...(type.ok ? { kind: type.kind } : {}) };
    if (!type.ok) throw refuse("asset_upload_type_unsupported", scope, { ...log, reason: type.reason }, { reason: type.reason });
    if (input.sizeBytes < 1) throw refuse("asset_upload_empty", scope, log);
    if (input.sizeBytes > type.maxBytes) throw refuse("asset_upload_too_large", scope, log, { maxBytes: type.maxBytes });
    // A converted file (SVG, GIF) is stored as other bytes, so only publication can find its duplicate.
    if (!type.converted) {
      const duplicate = await this.store.findDuplicate(scope, type.kind, input.fingerprint);
      if (duplicate) return { status: "duplicate", ...duplicate };
    }
    const reservedBytes = assetUploadReservedBytes(type, input.sizeBytes);
    const id = randomUUID();
    const storageKey = assetUploadStorageKey(scope, type.kind, id, type.contentType);
    // Lock order: the storage lock, then this Workspace's AssetUpload rows (the sweep and the insert).
    // No validation lock is taken. The usage read and the insert are under the lock, so two offers cannot both
    // see the same free bytes: the second sees the first's reservation.
    const row = await this.store.transaction(scope, async (tx) => {
      await tx.lockStorage();
      let clock: Date;
      let usage: LibraryStorageUsage;
      let fontSlots: number | null = null;
      if (tx.offerSnapshot) {
        const snap = await tx.offerSnapshot(type.kind === "font");
        clock = snap.clock;
        usage = snap.usage;
        fontSlots = snap.fontSlotsTaken;
        if (snap.hasStaleUploads) await tx.sweepFinished();
      } else {
        clock = await tx.clock();
        await tx.sweepFinished();
        usage = await tx.usage();
      }
      const full = libraryStorageRequirement(scope.pricingTier, usage.usedBytes + usage.reservedBytes, reservedBytes);
      if (full) {
        throw refuse("asset_library_storage_full", scope, log, {
          usedBytes: usage.usedBytes, reservedBytes: usage.reservedBytes, limitBytes: full.limitBytes,
          availableBytes: Math.max(0, full.limitBytes - usage.usedBytes - usage.reservedBytes), requiredTier: full.requiredTier,
        });
      }
      if (type.kind === "font") {
        const fonts = libraryFontRequirement(scope.pricingTier, fontSlots ?? (await tx.fontSlotsTaken()));
        if (fonts) throw refuse("asset_library_font_limit_reached", scope, log, { limit: fonts.limit, requiredTier: fonts.requiredTier });
      }
      const created: AssetUploadRow = {
        id, workspaceId: scope.workspaceId, createdByUserId: scope.actorUserId, kind: type.kind, filename: input.filename,
        contentType: type.contentType, declaredBytes: input.sizeBytes, reservedBytes, fingerprint: input.fingerprint,
        audioKind: type.kind === "audio" ? (input.audioKind ?? "music") : null, storageKey,
        expiresAt: new Date(clock.getTime() + ASSET_UPLOAD_TTL_SECONDS * 1000), jobId: null,
      };
      await tx.insert(created);
      await tx.admitInputCleanup(storageKey, new Date(created.expiresAt.getTime() + ASSET_UPLOAD_INPUT_GRACE_MS));
      return created;
    });
    const expiresInSeconds = Math.min(ASSET_UPLOAD_TTL_SECONDS, Math.max(1, Math.floor((row.expiresAt.getTime() - this.now()) / 1000)));
    let uploadUrl: string;
    try {
      uploadUrl = await this.deps.storage.presignPut({ key: storageKey, contentType: type.contentType, expiresInSeconds });
    } catch (error) {
      // Nothing can be uploaded, so give the bytes back now rather than at expiry.
      await this.cancel(scope, row.id).catch(() => undefined);
      throw error;
    }
    return { status: "upload", uploadId: row.id, uploadUrl, contentType: type.contentType, expiresAt: row.expiresAt };
  }

  async complete(
    scope: BrandActorScope,
    uploadId: string,
    options?: { poster?: UploadPosterInput | null },
  ): Promise<NativeValidationJobView> {
    assertBrandManageAllowed(scope);
    const id = assetUploadIdSchema.safeParse(uploadId);
    if (!id.success) throw refuse("asset_upload_not_found", scope, {});
    const found = await this.store.find(scope.workspaceId, id.data);
    if (!found) throw refuse("asset_upload_not_found", scope, { uploadId: id.data });
    // A row bound to its job answers with the job, and registers its dispatch again when the earlier
    // registration failed after commit.
    if (found.jobId) return this.deps.validation.resume(scope, found.jobId);
    const log = { uploadId: found.id, kind: found.kind, sizeBytes: found.declaredBytes };
    // Outside any transaction: no storage call happens while a lock is held.
    const object = await this.deps.storage.head(found.storageKey);
    if (!object) {
      // A concurrent `complete` may have published this upload and removed its object since the read above.
      const again = await this.store.find(scope.workspaceId, found.id);
      if (again?.jobId) return this.deps.validation.resume(scope, again.jobId);
      throw refuse("asset_upload_object_missing", scope, log);
    }
    if (object.sizeBytes !== found.declaredBytes || object.contentType !== found.contentType) {
      // Lock order: the storage lock, then the row.
      await this.store.transaction(scope, async (tx) => {
        await tx.lockStorage();
        const row = await tx.lockUpload(found.id);
        if (row && !row.jobId) await tx.deleteUnbound(row.id);
      });
      throw refuse("asset_upload_size_mismatch", scope, log);
    }

    // Fast path: validate synchronously inside the Worker (outside any DB lock) when supported.
    // Its outputs' cleanup is admitted before anything is written and falls due after the attempt can have ended, so
    // an output is reaped unless the publication adopted it, whether the attempt failed, stopped mid-write, fell back
    // to the media worker, or its commit's answer was lost. Nothing here deletes an output on an error path.
    if (this.deps.validateDirect && this.deps.validation.publishDirectWithin && object.etag) {
      const input = validationInput(found);
      const attemptId = randomUUID();
      const planned = plannedOutputKeys(input, attemptId).all;
      // Taken before the admission, so a slow admission answer shortens the write window instead of moving it.
      const started = Date.now();
      const admittedAt = await this.store.transaction(scope, async (tx) => {
        const clock = await tx.clock();
        await tx.admitOutputCleanup(planned, new Date(clock.getTime() + FAST_PATH_OUTPUT_GRACE_MS));
        return clock;
      });
      const outcome = await this.deps.validateDirect({
        uploadId: found.id, input, etag: object.etag, poster: options?.poster ?? null, attemptId,
        writeDeadline: started + FAST_PATH_WRITE_WINDOW_MS,
      });
      // Every write has settled by now. An attempt that ran past its publish window on the Worker clock is not
      // published, whatever the database clock says: its outputs get a fresh cleanup obligation, due now (its first
      // one may have run before a slow write landed), and the media worker checks the upload. Deciding "late" once,
      // here, keeps that due-now cleanup from ever meeting a publication.
      const lateOnWorker = Date.now() - started > FAST_PATH_PUBLISH_WINDOW_MS;
      if (lateOnWorker) {
        await this.store.transaction(scope, async (tx) => {
          const clock = await tx.clock();
          for (const key of planned) await tx.admitInputCleanup(key, clock);
        });
      }
      if (outcome.mode !== "fallback" && !lateOnWorker) {
        type DirectAdmitted = { boundJobId: string } | { late: true } | { job: NativeValidationJobView; unadoptedKeys: string[] };
        const direct = await this.store.transaction<DirectAdmitted>(scope, async (tx) => {
          await tx.lockStorage();
          const row = await tx.lockUpload(found.id);
          if (!row) throw refuse("asset_upload_not_found", scope, log);
          if (row.jobId) return { boundJobId: row.jobId };
          const clock = await tx.clock();
          if (clock.getTime() >= row.expiresAt.getTime()) throw refuse("asset_upload_expired", scope, log);
          // Too late to adopt: the outputs are left to their cleanup and the media worker checks the upload.
          if (clock.getTime() - admittedAt.getTime() > FAST_PATH_PUBLISH_WINDOW_MS) return { late: true };
          const published = await this.deps.validation.publishDirectWithin!(tx.client, scope, validationInput(row), object, outcome);
          await tx.bindJob(row.id, published.job.jobId);
          return published;
        });
        if ("boundJobId" in direct) return this.deps.validation.resume(scope, direct.boundJobId);
        if (!("late" in direct)) {
          // Committed: the upload object and the outputs no row adopted are garbage now; removing them early is
          // only tidiness (their cleanup is already admitted).
          await Promise.all(
            [found.storageKey, ...direct.unadoptedKeys].map((key) => this.deps.storage.deleteObject?.(key).catch(() => undefined)),
          );
          return direct.job;
        }
      }
    }

    // Fallback path: hand off to the async Modal validation job.
    // Lock order: the storage lock, then the AssetUpload row (`FOR UPDATE`), then, inside `admitWithin`, the
    // execution epoch (shared), the validation request lock and the Workspace row. Nothing else takes the row
    // without the storage lock, so the row lock before the request lock cannot form a cycle.
    // Linearisation point: the job insert and the row's `jobId` commit together. Before it the upload can be
    // cancelled or expire; after it, it is the job's. Expiry is re-checked here, under the lock, so a `complete`
    // that stalled after its HEAD cannot admit once another offer has taken the freed bytes.
    type Admitted = { boundJobId: string } | { job: NativeValidationJobView; registerDispatch: () => Promise<void> };
    const admitted = await this.store.transaction<Admitted>(scope, async (tx) => {
      await tx.lockStorage();
      const row = await tx.lockUpload(found.id);
      if (!row) throw refuse("asset_upload_not_found", scope, log);
      if (row.jobId) return { boundJobId: row.jobId };
      const clock = await tx.clock();
      if (clock.getTime() >= row.expiresAt.getTime()) throw refuse("asset_upload_expired", scope, log);
      const { job, registerDispatch } = await this.deps.validation.admitWithin(tx.client, scope, validationInput(row), object);
      await tx.bindJob(row.id, job.jobId);
      return { job, registerDispatch };
    });
    if ("boundJobId" in admitted) return this.deps.validation.resume(scope, admitted.boundJobId);
    // After commit. A failure surfaces; the next `complete` finds the bound row and registers again.
    await admitted.registerDispatch();
    return admitted.job;
  }

  /** Gives the reservation back. A bound upload belongs to its job and is left alone. Succeeds either way. */
  async cancel(scope: BrandActorScope, uploadId: string): Promise<void> {
    assertBrandManageAllowed(scope);
    const id = assetUploadIdSchema.safeParse(uploadId);
    if (!id.success) return;
    // Lock order: the storage lock, then the row. Whichever of cancel and `complete` takes the lock first wins.
    await this.store.transaction(scope, async (tx) => {
      await tx.lockStorage();
      const row = await tx.lockUpload(id.data);
      if (row && !row.jobId) await tx.deleteUnbound(row.id);
    });
  }
}

type AssetUploadRecord = Prisma.AssetUploadGetPayload<object>;
function toRow(row: AssetUploadRecord): AssetUploadRow {
  return { ...row, declaredBytes: Number(row.declaredBytes), reservedBytes: Number(row.reservedBytes) };
}

/** The store against PostgreSQL. Read Committed: each statement sees what committed before it began. */
export function prismaAssetUploadStore(database: PrismaClient): AssetUploadStore {
  return {
    transaction: (scope, run) => database.$transaction((client) => run(prismaAssetUploadTransaction(client, scope))),
    async find(workspaceId, id) {
      const row = await database.assetUpload.findFirst({ where: { id, workspaceId } });
      return row ? toRow(row) : null;
    },
    async findDuplicate(scope, kind, fingerprint) {
      if (kind === "font") {
        const fonts = await database.brandFont.findMany({ where: { ...brandOwnerWhere(scope), fingerprint, deletedAt: null }, select: { id: true, face: true } });
        const font = fonts.find((row) => validatedFontFaceSchema.safeParse(row.face).success);
        return font ? { kind: "font", assetId: font.id } : null;
      }
      if (kind === "audio") {
        const audio = await database.audioAsset.findFirst({ where: { workspaceId: scope.workspaceId, userId: { not: null }, fingerprint, deletedAt: null }, select: { id: true } });
        return audio ? { kind: "audio", assetId: audio.id } : null;
      }
      // Only an uploaded file is a library file; a generated or extracted image with these bytes is not.
      const visual = await database.visualAsset.findFirst({ where: { ...brandOwnerWhere(scope), fingerprint, provenance: "uploaded", deletedAt: null }, select: { id: true, kind: true } });
      return visual ? { kind: visual.kind, assetId: visual.id } : null;
    },
  };
}

function prismaAssetUploadTransaction(client: Prisma.TransactionClient, scope: BrandActorScope): AssetUploadTransaction {
  const workspaceId = scope.workspaceId;
  return {
    client,
    lockStorage: () => acquireLibraryStorageLock(client, workspaceId),
    clock: () => databaseNow(client),
    async offerSnapshot(isFont) {
      const owner = brandOwnerSql(scope);
      const [row] = await client.$queryRaw<Array<{
        clock: Date;
        usedBytes: bigint;
        reservedBytes: bigint;
        openFonts: number;
        hasStaleUploads: boolean;
      }>>`SELECT
        (clock_timestamp() AT TIME ZONE 'UTC') AS "clock",
        ((SELECT COALESCE(SUM("sizeBytes"), 0) FROM "VisualAsset" WHERE ${owner} AND "provenance" = 'uploaded' AND "deletedAt" IS NULL)
       + (SELECT COALESCE(SUM("sizeBytes"), 0) FROM "BrandFont" WHERE ${owner} AND "deletedAt" IS NULL)
       + (SELECT COALESCE(SUM("sizeBytes"), 0) FROM "AudioAsset" WHERE "workspaceId" = ${workspaceId}::uuid AND "userId" IS NOT NULL AND "deletedAt" IS NULL))::bigint AS "usedBytes",
        (SELECT COALESCE(SUM(u."reservedBytes"), 0)
           FROM "AssetUpload" u LEFT JOIN "NativeValidationJob" j ON j."id" = u."jobId"
          WHERE u."workspaceId" = ${workspaceId}::uuid AND ${OPEN_ASSET_UPLOAD})::bigint AS "reservedBytes",
        (SELECT COUNT(*)::int
           FROM "AssetUpload" u LEFT JOIN "NativeValidationJob" j ON j."id" = u."jobId"
          WHERE u."workspaceId" = ${workspaceId}::uuid AND u."kind" = 'font' AND ${OPEN_ASSET_UPLOAD}) AS "openFonts",
        EXISTS (
          SELECT 1 FROM "AssetUpload" u
           WHERE u."workspaceId" = ${workspaceId}::uuid
             AND ((u."jobId" IS NULL AND u."expiresAt" < (clock_timestamp() AT TIME ZONE 'UTC') - interval '1 day')
               OR (u."jobId" IS NOT NULL AND NOT EXISTS (
                 SELECT 1 FROM "NativeValidationJob" j WHERE j."id" = u."jobId"
                   AND (j."status" NOT IN ('completed','failed','cancelled') OR j."completedAt" >= (clock_timestamp() AT TIME ZONE 'UTC') - interval '1 day'))))
        ) AS "hasStaleUploads"`;
      if (!row) throw new Error("Library storage unavailable");
      let liveFonts = 0;
      if (isFont) {
        const fonts = await client.brandFont.findMany({ where: { ...brandOwnerWhere(scope), deletedAt: null }, select: { face: true } });
        liveFonts = fonts.filter((font) => validatedFontFaceSchema.safeParse(font.face).success).length;
      }
      return {
        clock: row.clock,
        usage: { usedBytes: Number(row.usedBytes), reservedBytes: Number(row.reservedBytes) },
        fontSlotsTaken: row.openFonts + liveFonts,
        hasStaleUploads: row.hasStaleUploads,
      };
    },
    async sweepFinished() {
      await client.$executeRaw`DELETE FROM "AssetUpload" u
 WHERE u."workspaceId" = ${workspaceId}::uuid
   AND ((u."jobId" IS NULL AND u."expiresAt" < (clock_timestamp() AT TIME ZONE 'UTC') - interval '1 day')
     OR (u."jobId" IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM "NativeValidationJob" j WHERE j."id" = u."jobId"
          AND (j."status" NOT IN ('completed','failed','cancelled') OR j."completedAt" >= (clock_timestamp() AT TIME ZONE 'UTC') - interval '1 day'))))`;
    },
    usage: () => libraryStorageUsage(client, scope),
    async fontSlotsTaken() {
      // Uploads first, then fonts: a publication committing in between is counted twice, never zero times, so
      // the pre-check can only be stricter than the cap that publication enforces.
      const [open] = await client.$queryRaw<Array<{ count: number }>>`SELECT COUNT(*)::int AS "count"
  FROM "AssetUpload" u LEFT JOIN "NativeValidationJob" j ON j."id" = u."jobId"
 WHERE u."workspaceId" = ${workspaceId}::uuid AND u."kind" = 'font' AND ${OPEN_ASSET_UPLOAD}`;
      const fonts = await client.brandFont.findMany({ where: { ...brandOwnerWhere(scope), deletedAt: null }, select: { face: true } });
      return (open?.count ?? 0) + fonts.filter((font) => validatedFontFaceSchema.safeParse(font.face).success).length;
    },
    async insert(row) {
      await client.assetUpload.create({ data: { ...row, declaredBytes: BigInt(row.declaredBytes), reservedBytes: BigInt(row.reservedBytes) } });
    },
    async admitInputCleanup(objectKey, notBefore) {
      await admitMediaCleanupObligations(client, [{ origin: "asset_upload_input", cleanupClass: "upload_source", objectKey, notBefore }]);
    },
    async admitOutputCleanup(objectKeys, notBefore) {
      await admitMediaCleanupObligations(client, objectKeys.map((objectKey) => ({ origin: "native_validation_input" as const, cleanupClass: "upload_source" as const, objectKey, notBefore })));
    },
    async lockUpload(id) {
      const locked = await client.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "AssetUpload" WHERE "id" = ${id}::uuid AND "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
      if (!locked.length) return null;
      const row = await client.assetUpload.findUnique({ where: { id } });
      return row ? toRow(row) : null;
    },
    async bindJob(id, jobId) {
      await client.assetUpload.update({ where: { id }, data: { jobId } });
    },
    async deleteUnbound(id) {
      await client.assetUpload.deleteMany({ where: { id, workspaceId, jobId: null } });
    },
  };
}
