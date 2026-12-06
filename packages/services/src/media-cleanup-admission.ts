import { lockRestoreMetadataPlans,readRestoreMetadataBarrier } from "./execution-restore-pages";
import { readExecutionAdmission } from "./execution-admission";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { MediaCleanupAdmissionStore, MediaCleanupObligationInput, MediaCleanupAdmissionOptions } from "./media-cleanup-contract";
import { queueMediaCleanupRangeWithinTransaction } from "./media-cleanup-drain";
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
      const woken = await wakeParkedMediaCleanup(store, rows.map(row => ({ id: row.id, notBefore: notBefore.get(`${row.origin}\u0000${row.cleanupClass}\u0000${row.objectKey}`) ?? null })));
      // A re-admitted range can replay an already completed page receipt, which
      // queues nothing. Each woken row gets its own dispatch at the moved due time.
      for (let start = 0; start < woken.length; start += 100) await queueMediaCleanupBatchWithinTransaction(store, woken.slice(start, start + 100));
    }
    await queueMediaCleanupRangeWithinTransaction(store, rows.map(row => row.id));
  }
  return result.count;
}

/** Pull a parked row's next check forward to its `notBefore` (database now when
 * absent), never later. Only a row that is open, unclaimed and parked by the
 * hold evaluator (`object_retained`) moves: a never-attempted row keeps the due
 * time its producer chose, and a storage-retry backoff keeps its own. Returns the
 * moved ids; the caller queues them in the same transaction so each gets a
 * dispatch for the new due time. */
export async function wakeParkedMediaCleanup(tx: Prisma.TransactionClient, wakes: ReadonlyArray<{ id: string; notBefore?: Date | null }>): Promise<string[]> {
  if (!wakes.length) return [];
  const ids = wakes.map(wake => wake.id), notBefores = wakes.map(wake => wake.notBefore?.toISOString() ?? "");
  // Lock every named row first, in the cleanup batch's exact order, so this
  // update cannot hold a later key while a range drain waits on it.
  await tx.$queryRaw`SELECT id FROM "MediaCleanupObligation" WHERE id = ANY(${ids}::uuid[])
    ORDER BY "objectKey" COLLATE "C", origin COLLATE "C", "cleanupClass" COLLATE "C", id FOR UPDATE`;
  const moved = await tx.$queryRaw<Array<{ id: string }>>`UPDATE "MediaCleanupObligation" AS m SET "nextAttemptAt" = LEAST(m."nextAttemptAt", wake.due), "updatedAt" = clock_timestamp() AT TIME ZONE 'UTC'
    FROM (SELECT w.id::uuid AS id, COALESCE(NULLIF(w."notBefore", '')::timestamp, clock_timestamp() AT TIME ZONE 'UTC') AS due
      FROM unnest(${ids}::text[], ${notBefores}::text[]) AS w(id, "notBefore")) AS wake
    WHERE m.id = wake.id AND m."completedAt" IS NULL AND m."claimId" IS NULL AND m."failureCode" = 'object_retained' AND m."nextAttemptAt" > wake.due RETURNING m.id::text AS id`;
  return moved.map(row => row.id);
}

/** Adapter for producers that plan storage I/O outside their later domain
 * publication transaction. The intent and its range wake still commit together. */
export function createScheduledMediaCleanupAdmissionStore(database: PrismaClient): MediaCleanupAdmissionStore {
  return { async createMany(input) {
    return database.$transaction(async tx => {
      const result = await tx.mediaCleanupObligation.createMany(input);
      const rows = await tx.mediaCleanupObligation.findMany({ where: { OR: input.data.map(row => ({ origin: row.origin, cleanupClass: row.cleanupClass, objectKey: row.objectKey })) }, select: { id: true } });
      await queueMediaCleanupRangeWithinTransaction(tx, rows.map(row => row.id));
      return result;
    });
  } };
}
