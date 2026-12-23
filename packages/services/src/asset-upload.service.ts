import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import {
  ASSET_UPLOAD_THUMBNAIL_MAX_BYTES,
  assetUploadCompleteSchema,
  assetUploadIdSchema,
  assetUploadOfferSchema,
  classifyAssetUpload,
  libraryFontRequirement,
  libraryStorageRequirement,
  type AssetUploadComplete,
  type AssetUploadContentType,
  type AssetUploadKind,
  type AssetUploadOffer,
  type AssetUploadOfferResult,
} from "@narriflow/validators";
import { validatedFontFaceSchema } from "@narriflow/validators/native-validation";
import {
  acquireLibraryStorageLock,
  ASSET_UPLOAD_THUMBNAIL_ALLOWANCE_BYTES,
  libraryReservedBytesSql,
  libraryUsedBytesSql,
  OPEN_ASSET_UPLOAD,
  STALE_ASSET_UPLOAD,
  type LibraryStorageUsage,
} from "./asset-library-storage";
import { decideFontPublication } from "./brand-font-cap";
import type { ParsedBrandFont } from "./brand-font-contract";
import {
  assertBrandManageAllowed,
  assertBrandMutationAllowedWithAnalytics,
  brandOwnerStoragePrefix,
  brandOwnerWhere,
  resolveBrandOwner,
  type BrandActorScope,
} from "./brand-ownership";
import { databaseNow } from "./execution-clock";
import { ExpectedDomainFailureError, type ExpectedDomainFailureCatalog, type ExpectedDomainFailureDetails } from "./expected-domain-failure";
import { admitMediaCleanupObligations } from "./media-cleanup-admission";
import { planLimits } from "./plan-features";
import { effectiveLimit } from "./workspace-limits";
import { publishVisualAssetRow } from "./visual-asset-publication";
import { parseWorkerBrandFont } from "./worker-font-parser";

/** How long an offer's signed PUT, and so its reservation, lasts. */
export const ASSET_UPLOAD_TTL_SECONDS = 60 * 60;
/** An unpublished upload's objects are deleted this long after the offer's expiry. */
export const ASSET_UPLOAD_CLEANUP_GRACE_MS = 15 * 60_000;
/** Largest font `complete` reads to parse (`ASSET_LIBRARY_FONT_MAX_BYTES`). */
const FONT_READ_MAX_BYTES = 20 * 1024 ** 2;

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
  asset_upload_checksum_mismatch: "unprocessable",
  asset_upload_invalid: "unprocessable",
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
  asset_upload_checksum_mismatch: "The uploaded file doesn't match",
  asset_upload_invalid: "This file can't be used",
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
  fingerprint: string;
  audioKind: "music" | "sfx" | null;
  storageKey: string;
  expiresAt: Date;
  publishedAssetId: string | null;
}

/** What `complete` checked about the stored file, handed to publication. */
export interface AssetUploadFacts {
  title: string;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  /** The tile `complete` stored, or null. */
  thumbnailStorageKey: string | null;
  /** The parsed font; fonts only. */
  font: ParsedBrandFont | null;
}

/** A publication: the library row, and the keys of this upload that no row adopted (another row already held the bytes). */
export interface AssetUploadPublication { assetId: string; unadoptedKeys: string[] }

/** The statements of one transaction, all for one Workspace. Production: `prismaAssetUploadStore`. */
export interface AssetUploadTransaction {
  lockStorage(): Promise<void>;
  clock(): Promise<Date>;
  /** One read for an offer: the clock, storage usage, font slots in use (live validated fonts plus open font
   * uploads; fonts only, else 0), the live storage override and whether a row expired over a day ago. */
  offerSnapshot(isFont: boolean): Promise<{ clock: Date; usage: LibraryStorageUsage; storageOverrideBytes: number | null; fontSlotsTaken: number; hasStaleUploads: boolean }>;
  /** Deletes this Workspace's rows that expired over a day ago: they reserve nothing and no replay needs them. */
  sweepExpired(): Promise<void>;
  insert(row: AssetUploadRow): Promise<void>;
  admitCleanup(objectKeys: readonly string[], notBefore: Date): Promise<void>;
  /** The row `FOR UPDATE`, or null when it is not this Workspace's or is gone. */
  lockUpload(id: string): Promise<AssetUploadRow | null>;
  /** Writes (or reuses) the library row under the brand owner's lock, and marks the upload published. */
  publish(row: AssetUploadRow, facts: AssetUploadFacts): Promise<AssetUploadPublication>;
  /** Deletes the row when it is not published. */
  deleteOpen(id: string): Promise<void>;
}

export interface AssetUploadStore {
  transaction<T>(scope: BrandActorScope, run: (tx: AssetUploadTransaction) => Promise<T>): Promise<T>;
  find(workspaceId: string, id: string): Promise<AssetUploadRow | null>;
  /** A live file of this owner with these bytes, which an offer answers with instead of an upload. */
  findDuplicate(scope: BrandActorScope, kind: AssetUploadKind, fingerprint: string): Promise<{ kind: AssetUploadKind; assetId: string } | null>;
}

export interface AssetUploadStorage {
  /** A PUT that R2 accepts only with exactly these bytes: the length and the SHA-256 (base64) are signed. */
  presignPut(input: { key: string; contentType: string; sizeBytes: number; sha256Base64: string; expiresInSeconds: number }): Promise<string>;
  /** The stored object's size and the SHA-256 (hex) R2 verified at the PUT, or null when there is no object. */
  head(key: string): Promise<{ sizeBytes: number; sha256: string | null } | null>;
  /** The object's first `length` bytes. */
  readPrefix(key: string, length: number): Promise<Uint8Array>;
  /** The whole object, refused above `maxBytes`. */
  read(key: string, maxBytes: number): Promise<Uint8Array>;
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  /** Best-effort removal; the cleanup obligation is the backstop. */
  deleteObject(key: string): Promise<void>;
}

export interface AssetUploadDependencies {
  storage: AssetUploadStorage;
  /** Wall clock for the PUT's lifetime; the reservation itself uses the database clock. */
  now?: () => number;
}

const EXTENSIONS: Record<AssetUploadContentType, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif",
  "video/mp4": "mp4", "video/quicktime": "mov",
  "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/mp4": "m4a", "audio/x-m4a": "m4a",
  "font/ttf": "ttf", "font/otf": "otf", "font/woff2": "woff2", "application/font-sfnt": "ttf",
};

function ownerPrefix(scope: BrandActorScope, kind: AssetUploadKind): string {
  return kind === "audio" ? `workspaces/${scope.workspaceId}/audio-assets/`
    : brandOwnerStoragePrefix(scope, kind === "font" ? "brand-fonts" : "visual-assets");
}

/** The final key: the PUT writes it and the library row names it. Under a prefix the closure inventory lists. */
export function assetUploadStorageKey(scope: BrandActorScope, kind: AssetUploadKind, id: string, contentType: AssetUploadContentType): string {
  return `${ownerPrefix(scope, kind)}${id}.${EXTENSIONS[contentType]}`;
}

/** Where `complete` stores an image's or video's tile; null for audio and fonts. Derived from the final key. */
export function assetUploadThumbnailKey(row: Pick<AssetUploadRow, "kind" | "storageKey">): string | null {
  if (row.kind !== "image" && row.kind !== "video") return null;
  const slash = row.storageKey.lastIndexOf("/") + 1;
  const name = row.storageKey.slice(slash);
  return `${row.storageKey.slice(0, slash)}thumbnails/${name.slice(0, name.indexOf("."))}`;
}

function titleFrom(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return (dot > 0 ? filename.slice(0, dot) : filename).trim().slice(0, 120).trim() || "Untitled";
}

const ascii = (bytes: Uint8Array, start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
const startsWith = (bytes: Uint8Array, signature: readonly number[]) => signature.every((byte, index) => bytes[index] === byte);
const isPng = (b: Uint8Array) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const isJpeg = (b: Uint8Array) => startsWith(b, [0xff, 0xd8, 0xff]);
const isWebp = (b: Uint8Array) => ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP";
/** A plausible MPEG audio frame header: sync, a known version, Layer III. */
const isMp3Frame = (b: Uint8Array) => b[0] === 0xff && ((b[1] ?? 0) & 0xe0) === 0xe0 && ((b[1] ?? 0) & 0x18) !== 0x08 && ((b[1] ?? 0) & 0x06) === 0x02;

/** Whether the first 12 bytes carry the signature of the declared type: HTML or SVG never pass as media. */
export function magicMatches(contentType: string, head: Uint8Array): boolean {
  switch (contentType) {
    case "image/png": return isPng(head);
    case "image/jpeg": return isJpeg(head);
    case "image/webp": return isWebp(head);
    case "image/gif": return ["GIF87a", "GIF89a"].includes(ascii(head, 0, 6));
    case "video/mp4": case "video/quicktime": case "audio/mp4": case "audio/x-m4a": return ascii(head, 4, 8) === "ftyp";
    case "audio/mpeg": return ascii(head, 0, 3) === "ID3" || isMp3Frame(head);
    case "audio/wav": case "audio/x-wav": return ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 12) === "WAVE";
    default: return false;
  }
}

const FONT_FORMATS: Record<string, ParsedBrandFont["format"]> = {
  "font/ttf": "ttf", "application/font-sfnt": "ttf", "font/otf": "otf", "font/woff2": "woff2",
};

const hexToBase64 = (hex: string) => Buffer.from(hex, "hex").toString("base64");

/**
 * Every Asset Library upload: an offer that reserves the bytes and signs one PUT to the final key, a `complete` that
 * checks the stored object and publishes its library row, and a cancel. Each transaction takes the Workspace storage
 * lock first, so the offers, completes and cancels of one Workspace run one at a time.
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
    const duplicate = await this.store.findDuplicate(scope, type.kind, input.fingerprint);
    if (duplicate) return { status: "duplicate", ...duplicate };
    const reserving = input.sizeBytes + (type.kind === "image" || type.kind === "video" ? ASSET_UPLOAD_THUMBNAIL_ALLOWANCE_BYTES : 0);
    const id = randomUUID();
    const storageKey = assetUploadStorageKey(scope, type.kind, id, type.contentType);
    // Lock order: the storage lock, then this Workspace's AssetUpload rows. The usage read and the insert are under
    // the lock, so two offers cannot both see the same free bytes.
    const row = await this.store.transaction(scope, async (tx) => {
      await tx.lockStorage();
      const { clock, usage, storageOverrideBytes, fontSlotsTaken, hasStaleUploads } = await tx.offerSnapshot(type.kind === "font");
      if (hasStaleUploads) await tx.sweepExpired();
      const storageLimit = effectiveLimit(planLimits(scope.pricingTier).libraryStorageBytes, storageOverrideBytes);
      const full = libraryStorageRequirement(scope.pricingTier, usage.usedBytes + usage.reservedBytes, reserving, storageLimit);
      if (full) {
        throw refuse("asset_library_storage_full", scope, log, {
          usedBytes: usage.usedBytes, reservedBytes: usage.reservedBytes, limitBytes: full.limitBytes,
          availableBytes: Math.max(0, full.limitBytes - usage.usedBytes - usage.reservedBytes), requiredTier: full.requiredTier,
        });
      }
      if (type.kind === "font") {
        const fonts = libraryFontRequirement(scope.pricingTier, fontSlotsTaken);
        if (fonts) throw refuse("asset_library_font_limit_reached", scope, log, { limit: fonts.limit, requiredTier: fonts.requiredTier });
      }
      const created: AssetUploadRow = {
        id, workspaceId: scope.workspaceId, createdByUserId: scope.actorUserId, kind: type.kind, filename: input.filename,
        contentType: type.contentType, declaredBytes: input.sizeBytes, fingerprint: input.fingerprint,
        audioKind: type.kind === "audio" ? (input.audioKind ?? "music") : null, storageKey,
        expiresAt: new Date(clock.getTime() + ASSET_UPLOAD_TTL_SECONDS * 1000), publishedAssetId: null,
      };
      await tx.insert(created);
      // Reaps an abandoned upload's objects; a key a library row names is kept (`libraryRowHolds`).
      const thumbnailKey = assetUploadThumbnailKey(created);
      await tx.admitCleanup(thumbnailKey ? [storageKey, thumbnailKey] : [storageKey], new Date(created.expiresAt.getTime() + ASSET_UPLOAD_CLEANUP_GRACE_MS));
      return created;
    });
    const expiresInSeconds = Math.min(ASSET_UPLOAD_TTL_SECONDS, Math.max(1, Math.floor((row.expiresAt.getTime() - this.now()) / 1000)));
    let uploadUrl: string;
    try {
      uploadUrl = await this.deps.storage.presignPut({
        key: storageKey, contentType: type.contentType, sizeBytes: input.sizeBytes, sha256Base64: hexToBase64(input.fingerprint), expiresInSeconds,
      });
    } catch (error) {
      // Nothing can be uploaded, so give the bytes back now rather than at expiry.
      await this.cancel(scope, row.id).catch(() => undefined);
      throw error;
    }
    return { status: "upload", uploadId: row.id, uploadUrl, contentType: type.contentType, expiresAt: row.expiresAt };
  }

  /**
   * Checks the stored object and publishes its library row. R2 verified the bytes against the signed length and
   * SHA-256, so the object is read only to check its signature (or, for a font, to parse it). Width, height,
   * duration and the tile come from the browser and are only bounds-checked. Idempotent: a published upload answers
   * with its row.
   */
  async complete(scope: BrandActorScope, uploadId: string, raw: AssetUploadComplete): Promise<{ kind: AssetUploadKind; assetId: string }> {
    assertBrandManageAllowed(scope);
    const id = assetUploadIdSchema.safeParse(uploadId);
    if (!id.success) throw refuse("asset_upload_not_found", scope, {});
    const found = await this.store.find(scope.workspaceId, id.data);
    if (!found) throw refuse("asset_upload_not_found", scope, { uploadId: id.data });
    if (found.publishedAssetId) return { kind: found.kind, assetId: found.publishedAssetId };
    const log = { uploadId: found.id, kind: found.kind, sizeBytes: found.declaredBytes };
    if (this.now() >= found.expiresAt.getTime()) throw refuse("asset_upload_expired", scope, log);
    const body = assetUploadCompleteSchema.parse(raw);
    const invalid = (reason: string) => refuse("asset_upload_invalid", scope, { ...log, reason }, { reason });
    const metadata = this.metadataFor(found, body, invalid);

    // Outside any transaction: no storage call happens while a lock is held.
    const object = await this.deps.storage.head(found.storageKey);
    if (!object) throw refuse("asset_upload_object_missing", scope, log);
    if (object.sizeBytes !== found.declaredBytes) throw refuse("asset_upload_size_mismatch", scope, log);
    if (!object.sha256 || object.sha256 !== found.fingerprint) throw refuse("asset_upload_checksum_mismatch", scope, log);

    let font: ParsedBrandFont | null = null;
    if (found.kind === "font") {
      try {
        font = parseWorkerBrandFont(await this.deps.storage.read(found.storageKey, FONT_READ_MAX_BYTES));
      } catch {
        throw invalid("font_unreadable");
      }
      if (font.format !== FONT_FORMATS[found.contentType] || !validatedFontFaceSchema.safeParse(font.face).success) throw invalid("font_unreadable");
    } else if (!magicMatches(found.contentType, await this.deps.storage.readPrefix(found.storageKey, 12))) {
      throw invalid("signature_mismatch");
    }

    let thumbnailStorageKey: string | null = null;
    if (body.thumbnail) {
      const bytes = new Uint8Array(Buffer.from(body.thumbnail.base64, "base64"));
      if (bytes.byteLength < 12 || bytes.byteLength > ASSET_UPLOAD_THUMBNAIL_MAX_BYTES) throw invalid("thumbnail_size");
      if (!(body.thumbnail.contentType === "image/webp" ? isWebp(bytes) : isJpeg(bytes))) throw invalid("thumbnail_signature");
      thumbnailStorageKey = assetUploadThumbnailKey(found)!;
      await this.deps.storage.put(thumbnailStorageKey, bytes, body.thumbnail.contentType);
    }

    // Lock order: the storage lock, the row (`FOR UPDATE`), then, inside `publish`, the Workspace row and the brand
    // owner lock. Expiry is re-checked under the lock, so a `complete` that stalled after its HEAD cannot publish
    // once another offer has taken the freed bytes.
    const outcome = await this.store.transaction(scope, async (tx) => {
      await tx.lockStorage();
      const row = await tx.lockUpload(found.id);
      if (!row) throw refuse("asset_upload_not_found", scope, log);
      if (row.publishedAssetId) return { assetId: row.publishedAssetId, unadoptedKeys: [] };
      if ((await tx.clock()).getTime() >= row.expiresAt.getTime()) throw refuse("asset_upload_expired", scope, log);
      return tx.publish(row, { title: titleFrom(row.filename), ...metadata, thumbnailStorageKey, font });
    });
    // Another row already held these bytes: this upload's objects are garbage. Removing them now is only tidiness.
    await Promise.all(outcome.unadoptedKeys.map((key) => this.deps.storage.deleteObject(key).catch(() => undefined)));
    return { kind: found.kind, assetId: outcome.assetId };
  }

  /** The facts each kind must send, and nothing it must not. */
  private metadataFor(row: AssetUploadRow, body: AssetUploadComplete, invalid: (reason: string) => AssetUploadError) {
    const sized = body.width !== undefined && body.height !== undefined;
    const timed = body.durationSec !== undefined;
    const animated = row.contentType === "image/gif";
    if (row.kind === "font") {
      if (body.width !== undefined || body.height !== undefined || timed || body.thumbnail) throw invalid("metadata_unexpected");
      return { width: null, height: null, durationSec: null };
    }
    if (row.kind === "audio") {
      if (!timed || body.width !== undefined || body.height !== undefined || body.thumbnail) throw invalid("metadata_unexpected");
      return { width: null, height: null, durationSec: body.durationSec! };
    }
    const wantsDuration = row.kind === "video" || animated;
    if (!sized || timed !== wantsDuration || (animated && (body.durationSec! < 0.1 || body.durationSec! > 60))) throw invalid("metadata_unexpected");
    return { width: body.width!, height: body.height!, durationSec: body.durationSec ?? null };
  }

  /** Gives the reservation back. A published upload is left alone. Succeeds either way. */
  async cancel(scope: BrandActorScope, uploadId: string): Promise<void> {
    assertBrandManageAllowed(scope);
    const id = assetUploadIdSchema.safeParse(uploadId);
    if (!id.success) return;
    // Lock order: the storage lock, then the row. Whichever of cancel and `complete` takes the lock first wins.
    await this.store.transaction(scope, async (tx) => {
      await tx.lockStorage();
      const row = await tx.lockUpload(id.data);
      if (row && !row.publishedAssetId) await tx.deleteOpen(row.id);
    });
  }
}

type Tx = Prisma.TransactionClient;
type PublishTx = Pick<Tx, "$queryRaw" | "workspace" | "brandFont" | "audioAsset" | "visualAsset">;

/**
 * The Workspace row, then the brand owner's lock: the order thumbnail-frame and generated-media publishers take.
 * The status is read under that row lock, so a closure that committed while `complete` checked storage wins.
 */
async function lockBrandOwner(tx: Pick<Tx, "$queryRaw">, scope: BrandActorScope) {
  const owner = resolveBrandOwner(scope);
  const [workspace] = await tx.$queryRaw<Array<{ status: string }>>`SELECT "status"::text AS "status" FROM "Workspace" WHERE "id"=${scope.workspaceId}::uuid FOR SHARE`;
  if (!workspace || workspace.status === "closed") throw new AssetUploadError("asset_upload_not_found");
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`native-validation-owner:${owner.workspaceId ?? owner.userId}`},0)) IS NULL AS "locked"`;
}

/**
 * The single publication rule for an upload, inside the caller's transaction and under the brand owner's lock it
 * takes here. A font is capped per owner (`decideFontPublication`); a font, audio file or visual whose bytes are
 * already live is answered with that row, and this upload's objects are left unadopted.
 */
export async function publishAssetUploadWithin(tx: PublishTx, scope: BrandActorScope, row: AssetUploadRow, facts: AssetUploadFacts): Promise<AssetUploadPublication> {
  await lockBrandOwner(tx, scope);
  const owner = resolveBrandOwner(scope);
  const thumbnailKeys = facts.thumbnailStorageKey ? [facts.thumbnailStorageKey] : [];
  if (row.kind === "font") {
    const font = facts.font!;
    const existing = await tx.brandFont.findFirst({ where: { ...owner, fingerprint: row.fingerprint } });
    const workspace = await tx.workspace.findUnique({ where: { id: scope.workspaceId }, select: { pricingTier: true } });
    const live = await tx.brandFont.findMany({ where: { ...owner, deletedAt: null }, select: { face: true } });
    const liveValidated = live.filter((entry) => validatedFontFaceSchema.safeParse(entry.face).success).length;
    const cap = planLimits(workspace?.pricingTier).brandFonts;
    const decision = decideFontPublication({ cap, liveValidated, existing: existing ? { deleted: existing.deletedAt !== null, hasFace: Boolean(existing.face) } : null });
    if (decision === "refused") {
      const requirement = libraryFontRequirement(workspace?.pricingTier, liveValidated);
      throw new AssetUploadError("asset_library_font_limit_reached", { limit: cap, requiredTier: requirement?.requiredTier ?? null });
    }
    // The licenseConfirmed* columns record who added the font and when.
    const revived = { ...owner, licenseConfirmedByUserId: row.createdByUserId, family: font.family, style: font.style, weight: font.weight, format: font.format,
      sizeBytes: BigInt(row.declaredBytes), fingerprint: row.fingerprint, face: font.face as unknown as Prisma.InputJsonValue, licenseConfirmedAt: await databaseNow(tx), deletedAt: null };
    // A revived font keeps the key it has: font objects are held while any BrandFont row names them.
    const saved = existing
      ? await tx.brandFont.update({ where: { id: existing.id }, data: existing.deletedAt || !existing.face ? revived : {} })
      : await tx.brandFont.create({ data: { ...revived, storageKey: row.storageKey } });
    return { assetId: saved.id, unadoptedKeys: existing ? [row.storageKey] : [] };
  }
  if (row.kind === "audio") {
    // A live user file of this Workspace with these bytes is the answer; a deleted one is never revived.
    const existing = await tx.audioAsset.findFirst({ where: { workspaceId: scope.workspaceId, userId: { not: null }, fingerprint: row.fingerprint, deletedAt: null }, select: { id: true } });
    const audio = existing ?? await tx.audioAsset.create({ data: { kind: row.audioKind ?? "music", userId: row.createdByUserId, workspaceId: scope.workspaceId,
      createdByUserId: row.createdByUserId, storageKey: row.storageKey, title: facts.title, durationSec: facts.durationSec!, sizeBytes: BigInt(row.declaredBytes),
      fingerprint: row.fingerprint, contentType: row.contentType }, select: { id: true } });
    return { assetId: audio.id, unadoptedKeys: existing ? [row.storageKey] : [] };
  }
  const published = await publishVisualAssetRow(tx, owner, { createdByUserId: row.createdByUserId, title: facts.title, kind: row.kind,
    storageKey: row.storageKey, thumbnailStorageKey: facts.thumbnailStorageKey, contentType: row.contentType, sizeBytes: BigInt(row.declaredBytes),
    width: facts.width!, height: facts.height!, durationSec: facts.durationSec, fingerprint: row.fingerprint, provenance: "uploaded" });
  // A promoted row keeps its own key and adopts the tile only when it had none; the cleanup obligation decides the tile.
  const unadoptedKeys = published.outcome === "created" ? [] : published.outcome === "reused" ? [row.storageKey, ...thumbnailKeys] : [row.storageKey];
  return { assetId: published.id, unadoptedKeys };
}

type AssetUploadRecord = Prisma.AssetUploadGetPayload<object>;
function toRow(row: AssetUploadRecord): AssetUploadRow {
  return { ...row, declaredBytes: Number(row.declaredBytes) };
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

function prismaAssetUploadTransaction(client: Tx, scope: BrandActorScope): AssetUploadTransaction {
  const workspaceId = scope.workspaceId;
  return {
    lockStorage: () => acquireLibraryStorageLock(client, workspaceId),
    clock: () => databaseNow(client),
    async offerSnapshot(isFont) {
      const [row] = await client.$queryRaw<Array<{ clock: Date; usedBytes: bigint; reservedBytes: bigint; storageOverride: bigint | null; openFonts: number; hasStaleUploads: boolean }>>`SELECT
  (clock_timestamp() AT TIME ZONE 'UTC') AS "clock",
  (${libraryUsedBytesSql(scope)})::bigint AS "usedBytes",
  (${libraryReservedBytesSql(workspaceId)})::bigint AS "reservedBytes",
  (SELECT o."value" FROM "WorkspaceLimitOverride" o WHERE o."workspaceId" = ${workspaceId}::uuid AND o."limitKey" = 'libraryStorageBytes'
    AND (o."expiresAt" IS NULL OR o."expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC'))) AS "storageOverride",
  (SELECT COUNT(*)::int FROM "AssetUpload" u WHERE u."workspaceId" = ${workspaceId}::uuid AND u."kind" = 'font' AND ${OPEN_ASSET_UPLOAD}) AS "openFonts",
  EXISTS (SELECT 1 FROM "AssetUpload" u WHERE u."workspaceId" = ${workspaceId}::uuid AND ${STALE_ASSET_UPLOAD}) AS "hasStaleUploads"`;
      if (!row) throw new Error("Library storage unavailable");
      // Uploads first, then fonts: a publication committing in between is counted twice, never zero times, so
      // the pre-check can only be stricter than the cap that publication enforces.
      let liveFonts = 0;
      if (isFont) {
        const fonts = await client.brandFont.findMany({ where: { ...brandOwnerWhere(scope), deletedAt: null }, select: { face: true } });
        liveFonts = fonts.filter((font) => validatedFontFaceSchema.safeParse(font.face).success).length;
      }
      return {
        clock: row.clock, usage: { usedBytes: Number(row.usedBytes), reservedBytes: Number(row.reservedBytes) },
        storageOverrideBytes: row.storageOverride ? Number(row.storageOverride) : null,
        fontSlotsTaken: isFont ? row.openFonts + liveFonts : 0, hasStaleUploads: row.hasStaleUploads,
      };
    },
    async sweepExpired() {
      await client.$executeRaw`DELETE FROM "AssetUpload" u WHERE u."workspaceId" = ${workspaceId}::uuid AND ${STALE_ASSET_UPLOAD}`;
    },
    async insert(row) {
      await client.assetUpload.create({ data: { ...row, declaredBytes: BigInt(row.declaredBytes) } });
    },
    async admitCleanup(objectKeys, notBefore) {
      await admitMediaCleanupObligations(client, objectKeys.map((objectKey) => ({ origin: "asset_upload_input" as const, cleanupClass: "upload_source" as const, objectKey, notBefore })));
    },
    async lockUpload(id) {
      const locked = await client.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "AssetUpload" WHERE "id" = ${id}::uuid AND "workspaceId" = ${workspaceId}::uuid FOR UPDATE`;
      if (!locked.length) return null;
      const row = await client.assetUpload.findUnique({ where: { id } });
      return row ? toRow(row) : null;
    },
    async publish(row, facts) {
      const published = await publishAssetUploadWithin(client, scope, row, facts);
      await client.assetUpload.update({ where: { id: row.id }, data: { publishedAssetId: published.assetId } });
      return published;
    },
    async deleteOpen(id) {
      await client.assetUpload.deleteMany({ where: { id, workspaceId, publishedAssetId: null } });
    },
  };
}
