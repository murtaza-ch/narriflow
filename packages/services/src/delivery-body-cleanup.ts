import type { Prisma } from "@prisma/client";
import { queueMediaCleanupBatchWithinTransaction } from "./media-cleanup-control";

type Tx = Prisma.TransactionClient;

/** How long a `seal` that passed its first check may still be writing after the delivery's expiry:
 * one HEAD and one conditional PUT, each aborted after 10 seconds, with room to spare. */
export const NOTIFICATION_BODY_WRITE_DRAIN_MS = 120_000;

/** A delivery body is held until its expiry plus the write drain, whether or not the expiry has passed.
 * Closure expires a delivery at once, and `seal` may still be mid-write: a delete confirmed before the
 * last byte lands would leave a body behind with a completed obligation. Null once the drain is over. */
export function notificationBodyRetainUntil(expiresAt: Date, now: Date): Date | null {
  const until = new Date(expiresAt.getTime() + NOTIFICATION_BODY_WRITE_DRAIN_MS);
  return until > now ? until : null;
}

/** When the body's cleanup may first run after its delivery expires at `expiresAt`. */
export function notificationBodyCleanupDueAt(expiresAt: Date): Date {
  return new Date(expiresAt.getTime() + NOTIFICATION_BODY_WRITE_DRAIN_MS);
}

/** Whether a body's cleanup row moves to its delivery's closure time. It is open, unclaimed, and either
 * never attempted (no failure code) or parked by the hold evaluator, and its due time is later than the
 * target. A claimed row is mid-delete and a row in storage-retry backoff (`storage_delete_unconfirmed`)
 * keeps its own schedule, so neither moves. Never moves a row later. */
export function bodyCleanupMoves(
  row: { completedAt: Date | null; claimId: string | null; failureCode: string | null; nextAttemptAt: Date },
  due: Date,
): boolean {
  return !row.completedAt && !row.claimId && (row.failureCode === null || row.failureCode === "object_retained") && row.nextAttemptAt > due;
}

/**
 * Moves each delivery body's cleanup obligation to its delivery's `expiresAt` plus the write drain, and
 * queues the moved rows so the new due time gets its own dispatch. The obligation is admitted at creation
 * for the old expiry plus a day, so without this a body would outlive a closure by up to 31 days. The rows
 * are locked together in the cleanup batch's key order, so this cannot hold one key while a range drain
 * waits on another. The hold evaluator still decides, so a wake cannot delete early. Returns dispatch ids.
 */
export async function wakeDeliveryBodyCleanups(
  tx: Tx,
  bodies: ReadonlyArray<{ bodyStorageKey: string; expiresAt: Date }>,
  queue: typeof queueMediaCleanupBatchWithinTransaction = queueMediaCleanupBatchWithinTransaction,
): Promise<string[]> {
  const dueByKey = new Map(bodies.map((body) => [body.bodyStorageKey, notificationBodyCleanupDueAt(body.expiresAt)]));
  if (!dueByKey.size) return [];
  const rows = await tx.$queryRaw<Array<{ id: string; objectKey: string; completedAt: Date | null; claimId: string | null; failureCode: string | null; nextAttemptAt: Date }>>`
    SELECT id, "objectKey", "completedAt", "claimId", "failureCode", "nextAttemptAt" FROM "MediaCleanupObligation"
    WHERE origin = 'outbound_delivery' AND "cleanupClass" = 'notification_body' AND "objectKey" = ANY(${[...dueByKey.keys()]}::text[])
    ORDER BY "objectKey" COLLATE "C", origin COLLATE "C", "cleanupClass" COLLATE "C", id FOR UPDATE`;
  const moved: string[] = [];
  const dues: string[] = [];
  for (const row of rows) {
    const due = dueByKey.get(row.objectKey)!;
    if (!bodyCleanupMoves(row, due)) continue;
    moved.push(row.id);
    dues.push(due.toISOString());
  }
  // One statement for every moved row, already locked above: a Workspace with thousands of recent deliveries
  // must not cost thousands of round trips inside the closure transaction. Times are stored as UTC wall time.
  if (moved.length)
    await tx.$executeRaw`UPDATE "MediaCleanupObligation" m SET "nextAttemptAt" = v.due
      FROM unnest(${moved}::uuid[], ${dues}::timestamp[]) AS v(id, due) WHERE m.id = v.id`;
  const dispatchIds: string[] = [];
  for (let start = 0; start < moved.length; start += 100) {
    const references = await queue(tx, moved.slice(start, start + 100));
    dispatchIds.push(...references.map((reference) => reference.dispatchId));
  }
  return dispatchIds;
}
