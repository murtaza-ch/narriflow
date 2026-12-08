import { ASSET_UPLOAD_THUMBNAIL_MAX_BYTES } from "@narriflow/validators";
import { Prisma } from "@prisma/client";
import { resolveBrandOwner, type BrandActorScope } from "./brand-ownership";

type Tx = Pick<Prisma.TransactionClient, "$queryRaw">;

/** Library Storage of one Workspace, in bytes. Every live file counts in `usedBytes`; every open Asset Upload
 * counts in `reservedBytes`. One statement reads both, so a file is counted in exactly one of them. */
export interface LibraryStorageUsage { usedBytes: number; reservedBytes: number }

/**
 * The Workspace storage lock. Offer, `complete` and cancel take it first, before the upload row and the brand owner
 * lock. Nothing that takes the owner lock first takes this one, so there is no cycle.
 */
export async function acquireLibraryStorageLock(tx: Tx, workspaceId: string): Promise<void> {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`asset-library-storage:${workspaceId}`}, 0)) IS NULL AS "locked"`;
}

/** What an image or video holds beyond its own bytes: room for the tile `complete` may store. */
export const ASSET_UPLOAD_THUMBNAIL_ALLOWANCE_BYTES = ASSET_UPLOAD_THUMBNAIL_MAX_BYTES;

/**
 * An `AssetUpload` row `u` that still reserves its bytes: not published and not expired. Expiry needs no write. The
 * columns are UTC timestamps without a zone, so the clock is read in UTC whatever the session time zone.
 */
export const OPEN_ASSET_UPLOAD = Prisma.sql`(u."publishedAssetId" IS NULL AND u."expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC'))`;

/** An `AssetUpload` row `u` that expired over a day ago: it reserves nothing and no replay needs it. */
export const STALE_ASSET_UPLOAD = Prisma.sql`u."expiresAt" < (clock_timestamp() AT TIME ZONE 'UTC') - interval '1 day'`;

/** The bytes one open upload reserves. */
const RESERVED_BYTES = Prisma.sql`u."declaredBytes" + CASE WHEN u."kind" IN ('image', 'video') THEN ${ASSET_UPLOAD_THUMBNAIL_ALLOWANCE_BYTES} ELSE 0 END`;

/** Live uploaded visuals, live fonts and live user audio of the owner, as one scalar expression. */
export function libraryUsedBytesSql(scope: Pick<BrandActorScope, "workspaceId" | "workspaceOwnerUserId" | "isPersonalWorkspace">): Prisma.Sql {
  const owner = brandOwnerSql(scope);
  // A visual's thumbnail is counted at its allowance (the most `complete` accepts), so tiles never store bytes free.
  return Prisma.sql`(SELECT COALESCE(SUM("sizeBytes" + CASE WHEN "thumbnailStorageKey" IS NOT NULL THEN ${ASSET_UPLOAD_THUMBNAIL_ALLOWANCE_BYTES} ELSE 0 END), 0) FROM "VisualAsset" WHERE ${owner} AND "provenance" = 'uploaded' AND "deletedAt" IS NULL)
 + (SELECT COALESCE(SUM("sizeBytes"), 0) FROM "BrandFont" WHERE ${owner} AND "deletedAt" IS NULL)
 + (SELECT COALESCE(SUM("sizeBytes"), 0) FROM "AudioAsset" WHERE "workspaceId" = ${scope.workspaceId}::uuid AND "userId" IS NOT NULL AND "deletedAt" IS NULL)`;
}

/** The Workspace's open reservations, as one scalar expression. */
export function libraryReservedBytesSql(workspaceId: string): Prisma.Sql {
  return Prisma.sql`(SELECT COALESCE(SUM(${RESERVED_BYTES}), 0) FROM "AssetUpload" u WHERE u."workspaceId" = ${workspaceId}::uuid AND ${OPEN_ASSET_UPLOAD})`;
}

/** The brand owner's filter in raw SQL: a team Workspace's rows by `workspaceId`, a personal one's by `userId`
 * (the same rows `brandOwnerWhere` selects). */
export function brandOwnerSql(scope: Pick<BrandActorScope, "workspaceId" | "workspaceOwnerUserId" | "isPersonalWorkspace">): Prisma.Sql {
  const owner = resolveBrandOwner(scope);
  return owner.workspaceId ? Prisma.sql`"workspaceId" = ${owner.workspaceId}::uuid` : Prisma.sql`"userId" = ${owner.userId}::uuid`;
}

/**
 * Plan D2, one statement: live uploaded visuals, live fonts and live user audio of the owner, and the Workspace's
 * open reservations. `complete` writes the asset row and marks its upload published in one transaction, so this
 * one snapshot sees those bytes as reserved or as used, never as neither or both. Not locked here; a caller
 * that decides on the total takes `acquireLibraryStorageLock` first.
 */
export async function libraryStorageUsage(
  tx: Tx,
  scope: Pick<BrandActorScope, "workspaceId" | "workspaceOwnerUserId" | "isPersonalWorkspace">,
): Promise<LibraryStorageUsage> {
  const [row] = await tx.$queryRaw<Array<{ usedBytes: bigint; reservedBytes: bigint }>>`SELECT
  (${libraryUsedBytesSql(scope)})::bigint AS "usedBytes",
  (${libraryReservedBytesSql(scope.workspaceId)})::bigint AS "reservedBytes"`;
  if (!row) throw new Error("Library storage unavailable");
  return { usedBytes: Number(row.usedBytes), reservedBytes: Number(row.reservedBytes) };
}
