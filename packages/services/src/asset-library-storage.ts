import { Prisma } from "@prisma/client";
import { resolveBrandOwner, type BrandActorScope } from "./brand-ownership";

type Tx = Pick<Prisma.TransactionClient, "$queryRaw">;

/** Library Storage of one Workspace, in bytes. Every live file counts in `usedBytes`; every open Asset Upload
 * counts in `reservedBytes`. One statement reads both, so a file is counted in exactly one of them. */
export interface LibraryStorageUsage { usedBytes: number; reservedBytes: number }

/**
 * The Workspace storage lock. Offer, `complete` and cancel take it first, before the validation request lock and
 * before any row. Publication never takes it, so there is no cycle.
 */
export async function acquireLibraryStorageLock(tx: Tx, workspaceId: string): Promise<void> {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`asset-library-storage:${workspaceId}`}, 0)) IS NULL AS "locked"`;
}

/**
 * An `AssetUpload` row `u`, joined to its validation job `j`, that still reserves its bytes: no job yet and not
 * expired, or a job that is not terminal. Expiry needs no write. The columns are UTC timestamps without a zone,
 * so the clock is read in UTC whatever the session time zone.
 */
export const OPEN_ASSET_UPLOAD = Prisma.sql`((u."jobId" IS NULL AND u."expiresAt" > (clock_timestamp() AT TIME ZONE 'UTC'))
  OR (u."jobId" IS NOT NULL AND j."status" NOT IN ('completed','failed','cancelled')))`;

/** The brand owner's filter in raw SQL: a team Workspace's rows by `workspaceId`, a personal one's by `userId`
 * (the same rows `brandOwnerWhere` selects). */
export function brandOwnerSql(scope: Pick<BrandActorScope, "workspaceId" | "workspaceOwnerUserId" | "isPersonalWorkspace">): Prisma.Sql {
  const owner = resolveBrandOwner(scope);
  return owner.workspaceId ? Prisma.sql`"workspaceId" = ${owner.workspaceId}::uuid` : Prisma.sql`"userId" = ${owner.userId}::uuid`;
}

/**
 * Plan D2, one statement: live uploaded visuals, live fonts and live user audio of the owner, and the Workspace's
 * open reservations. Publication sets its job `completed` and writes the asset row in one transaction, so this
 * one snapshot sees those bytes as reserved or as used, never as neither or both. Not locked here; a caller
 * that decides on the total takes `acquireLibraryStorageLock` first.
 */
export async function libraryStorageUsage(
  tx: Tx,
  scope: Pick<BrandActorScope, "workspaceId" | "workspaceOwnerUserId" | "isPersonalWorkspace">,
): Promise<LibraryStorageUsage> {
  const owner = brandOwnerSql(scope);
  const [row] = await tx.$queryRaw<Array<{ usedBytes: bigint; reservedBytes: bigint }>>`SELECT
  ((SELECT COALESCE(SUM("sizeBytes"), 0) FROM "VisualAsset" WHERE ${owner} AND "provenance" = 'uploaded' AND "deletedAt" IS NULL)
 + (SELECT COALESCE(SUM("sizeBytes"), 0) FROM "BrandFont" WHERE ${owner} AND "deletedAt" IS NULL)
 + (SELECT COALESCE(SUM("sizeBytes"), 0) FROM "AudioAsset" WHERE "workspaceId" = ${scope.workspaceId}::uuid AND "userId" IS NOT NULL AND "deletedAt" IS NULL))::bigint AS "usedBytes",
  (SELECT COALESCE(SUM(u."reservedBytes"), 0)
     FROM "AssetUpload" u LEFT JOIN "NativeValidationJob" j ON j."id" = u."jobId"
    WHERE u."workspaceId" = ${scope.workspaceId}::uuid AND ${OPEN_ASSET_UPLOAD})::bigint AS "reservedBytes"`;
  if (!row) throw new Error("Library storage unavailable");
  return { usedBytes: Number(row.usedBytes), reservedBytes: Number(row.reservedBytes) };
}
