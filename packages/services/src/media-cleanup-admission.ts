import { lockRestoreMetadataPlans,readRestoreMetadataBarrier } from "./execution-restore-pages";
import { readExecutionAdmission } from "./execution-admission";
import type { Prisma, PrismaClient } from "@prisma/client";
import { OBJECT_SUPERSEDED, type MediaCleanupAdmissionStore, type MediaCleanupObligationInput, type MediaCleanupAdmissionOptions } from "./media-cleanup-contract";
import { queueMediaCleanupBatchWithinTransaction } from "./media-cleanup-control";

export async function admitMediaCleanupObligations(
  store: MediaCleanupAdmissionStore | Prisma.TransactionClient,
  obligations: readonly MediaCleanupObligationInput[],
  options: MediaCleanupAdmissionOptions = {},
): Promise<number> {
  if (options.deferDispatch && (!("mediaCleanupObligation" in store) || (await readExecutionAdmission(store)).admissionOpen)) throw new Error("cleanup_restore_requires_closed_admission");
  if(options.deferDispatch && "mediaCleanupObligation" in store){const state=await store.executionEpoch.findUniqueOrThrow({where:{id:1},select:{epoch:true,changedAt:true}});await lockRestoreMetadataPlans(store,state.epoch);if(await readRestoreMetadataBarrier(store,state.epoch,state.changedAt))throw Error("cleanup_restore_metadata_sealed");}
  const unique = [
    ...new Map(
      obligations.map((obligation) => [
        `${obligation.origin}\u0000${obligation.cleanupClass}\u0000${obligation.objectKey}`,
        obligation,
      ]),
    ).values(),
  ];
  if (unique.length === 0) return 0;
  const target = "mediaCleanupObligation" in store ? store.mediaCleanupObligation : store;
  const result = await target.createMany({
    data: unique.map((obligation) => ({
      origin: obligation.origin,
      cleanupClass: obligation.cleanupClass,
      projectId: obligation.projectId ?? null,
      clipId: obligation.clipId ?? null,
      objectKey: obligation.objectKey,
      ...(obligation.notBefore ? { nextAttemptAt: obligation.notBefore } : {}),
      ...(options.heldClaim ?? {}),
    })),
    skipDuplicates: true,
  });
  if ("mediaCleanupObligation" in store && !options.deferDispatch) {
    const rows = await store.mediaCleanupObligation.findMany({ where: { OR: unique.map(row => ({ origin: row.origin, cleanupClass: row.cleanupClass, objectKey: row.objectKey })) }, select: { id: true, origin: true, cleanupClass: true, objectKey: true } });
    // Admitting a key again is how a producer says its reference is gone, so a
    // row parked behind a long revisit is asked now. The hold evaluator still
    // decides; this only moves its next look earlier. Held-claim admissions are
    // provisional compensation, not releases.
    if (!options.heldClaim) {
      const notBefore = new Map(unique.map(row => [`${row.origin}\u0000${row.cleanupClass}\u0000${row.objectKey}`, row.notBefore ?? null]));
      await wakeParkedMediaCleanup(store, rows.map(row => ({ id: row.id, notBefore: notBefore.get(`${row.origin}\u0000${row.cleanupClass}\u0000${row.objectKey}`) ?? null })));
    }
    // One page, due when the first of these rows (woken ones at their moved
    // time) can be claimed. Pages reach the rest through their next due time.
    await queueMediaCleanupBatchWithinTransaction(store, rows.map(row => row.id));
  }
  return result.count;
}

/** Pull a parked row's next check forward to its `notBefore` (database now when
 * absent), never later. Only a row that is open, unclaimed and parked by the
 * hold evaluator (`object_retained`) moves: a never-attempted row keeps the due
 * time its producer chose, and a storage-retry backoff keeps its own. A superseded
 * render's grace (`object_superseded`) is left alone, except by a purge: a purged
 * Project holds nothing, so its pass asks those rows now instead of waiting out the
 * grace. Returns the moved ids; the caller queues a page in the same transaction, so
 * the earliest moved row gets a page at its new due time. */
export async function wakeParkedMediaCleanup(tx: Prisma.TransactionClient, wakes: ReadonlyArray<{ id: string; notBefore?: Date | null }>,
  options: { purge?: boolean } = {}): Promise<string[]> {
  if (!wakes.length) return [];
  const ids = wakes.map(wake => wake.id), notBefores = wakes.map(wake => wake.notBefore?.toISOString() ?? "");
  const codes = options.purge ? ["object_retained", OBJECT_SUPERSEDED] : ["object_retained"];
  // Lock every named row first, in the cleanup batch's exact order, so this
  // update cannot hold a later key while a cleanup page settling its batch waits on it.
  await tx.$queryRaw`SELECT id FROM "MediaCleanupObligation" WHERE id = ANY(${ids}::uuid[])
    ORDER BY "objectKey" COLLATE "C", origin COLLATE "C", "cleanupClass" COLLATE "C", id FOR UPDATE`;
  const moved = await tx.$queryRaw<Array<{ id: string }>>`UPDATE "MediaCleanupObligation" AS m SET "nextAttemptAt" = LEAST(m."nextAttemptAt", wake.due), "updatedAt" = clock_timestamp() AT TIME ZONE 'UTC'
    FROM (SELECT w.id::uuid AS id, COALESCE(NULLIF(w."notBefore", '')::timestamp, clock_timestamp() AT TIME ZONE 'UTC') AS due
      FROM unnest(${ids}::text[], ${notBefores}::text[]) AS w(id, "notBefore")) AS wake
    WHERE m.id = wake.id AND m."completedAt" IS NULL AND m."claimId" IS NULL AND m."failureCode" = ANY(${codes}::text[]) AND m."nextAttemptAt" > wake.due RETURNING m.id::text AS id`;
  return moved.map(row => row.id);
}

/** Adapter for producers that plan storage I/O outside their later domain
 * publication transaction. The intent and its page still commit together. */
export function createScheduledMediaCleanupAdmissionStore(database: PrismaClient): MediaCleanupAdmissionStore {
  return { async createMany(input) {
    return database.$transaction(async tx => {
      const result = await tx.mediaCleanupObligation.createMany(input);
      const rows = await tx.mediaCleanupObligation.findMany({ where: { OR: input.data.map(row => ({ origin: row.origin, cleanupClass: row.cleanupClass, objectKey: row.objectKey })) }, select: { id: true } });
      await queueMediaCleanupBatchWithinTransaction(tx, rows.map(row => row.id));
      return result;
    });
  } };
}
