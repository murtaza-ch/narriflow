import { Prisma } from "@prisma/client";

type Tx = Prisma.TransactionClient;

/** The four ordinary retirement pages whose rows a Workspace closure keeps as its durable inventory. */
export type RetirementGuardTable = "NativeValidationJob" | "OutboundProbe" | "OutboundDelivery" | "UploadSession";

/**
 * The one shared selection condition of `validation_rows`, `probe_rows`, `retention_deliveries` and
 * `retention_uploads`: skip a row whose Workspace has a deleted owner. That is the closure's own trigger, so it holds
 * from the Clerk deletion on, before the daily page has set `closed`, whatever the order of the daily phases. Those
 * rows leave only through the closure inventory, and only once every key they name is confirmed deleted. A row whose
 * Workspace no longer exists matches nothing here and retires as before. `column` is the row's `workspaceId`.
 */
export function ownerNotDeleted(column: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`NOT EXISTS (SELECT 1 FROM "Workspace" retire_w JOIN "User" retire_u ON retire_u.id = retire_w."ownerUserId"
    WHERE retire_w.id = ${column} AND retire_u."deletedAt" IS NOT NULL)`;
}

/**
 * The owner lock statement. The selection alone does not hold at delete time: a page selects in one statement and
 * deletes in a later one, under READ COMMITTED, so a Clerk deletion that commits in between would leave the page
 * deleting rows of a Workspace whose owner is now deleted. After the selection, and before any key is admitted or
 * row deleted, this takes `FOR SHARE` on the current owner's User row of every selected row, in `u.id` order, and
 * reads `deletedAt` under that lock. The deletion's tombstone update needs the same row, so the two commits are
 * ordered: a deletion that committed first is seen here, and one that comes later waits for the page to commit.
 *
 * Returns the selected ids the page may retire. It returns the blocked rows from SQL, not the allowed ones, so a row
 * with no Workspace to join (a job or probe carries `workspaceId` with no relation, and a pending Business Workspace
 * can be hard-deleted) is not returned and still retires. The caller moves its cursor past the whole selected page.
 */
export async function retirableAfterOwnerLock(tx: Tx, table: RetirementGuardTable, ids: readonly string[]): Promise<string[]> {
  if (!ids.length) return [];
  const blocked = await tx.$queryRaw<Array<{ id: string; ownerDeleted: boolean }>>(Prisma.sql`SELECT d.id::text AS id, u."deletedAt" IS NOT NULL AS "ownerDeleted"
    FROM ${Prisma.raw(`"${table}"`)} d JOIN "Workspace" w ON w.id = d."workspaceId" JOIN "User" u ON u.id = w."ownerUserId"
    WHERE d.id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
    ORDER BY u.id FOR SHARE OF u`);
  const marked = new Set(blocked.filter((row) => row.ownerDeleted).map((row) => row.id));
  return ids.filter((id) => !marked.has(id));
}
