import type { Prisma } from "@prisma/client";
import type { ExecutionAdmission } from "./execution-admission";
import type { ProcessingUsage } from "./processing-usage";

/**
 * Dub credits: one debit per dub that makes a new voice, sharing the
 * Workspace's monthly credits with Processing Usage (`ProcessingUsage.periodUsage`,
 * ADR 0012). A dub that plays a voice already paid for has no debit.
 *
 * The debit is reserved in the transaction that accepts the dub, settled in the
 * one that completes it, and released in the one that fails it, whatever the
 * reason, a lost provider answer included. Every move is a compare-and-set on
 * `reserved`, so a debit is settled or released once.
 */

type Tx = Prisma.TransactionClient;

const MAX_REASON_LENGTH = 120;
/** Debits one hourly sweep releases at most. */
const STRANDED_SWEEP_LIMIT = 500;

/** Holds a dub's credits. The caller read execution admission and holds the exclusive Workspace usage lock. */
export async function reserveDubCredits(
  tx: Tx,
  usage: Pick<ProcessingUsage, "admitFeatureDebit">,
  input: { admission: ExecutionAdmission; workspaceId: string; actorUserId: string; projectId: string; clipId: string; dubId: string; credits: number },
): Promise<void> {
  const { admission, credits, ...ids } = input;
  const debitSeconds = credits * 60;
  const { periodStart } = await usage.admitFeatureDebit(tx, { workspaceId: ids.workspaceId, debitSeconds, subject: "Dubbing this clip", admission });
  await tx.dubCreditDebit.create({ data: { ...ids, periodStart, debitSeconds } });
}

export async function dubCreditsReserved(tx: Tx, dubId: string): Promise<boolean> {
  return (await tx.dubCreditDebit.findUnique({ where: { dubId }, select: { state: true } }))?.state === "reserved";
}

/** Charges a completed dub in its admission month. A dub without a live hold must not complete. */
export async function settleDubCredits(tx: Tx, dubId: string): Promise<void> {
  const settled = await tx.dubCreditDebit.updateMany({ where: { dubId, state: "reserved" }, data: { state: "settled", settledAt: new Date() } });
  if (settled.count !== 1) throw new Error("dub_credits_not_reserved");
}

/** Gives a failed dub's credits back. Releasing only frees credits, so it needs no Workspace lock. */
export async function releaseDubCredits(tx: Tx, dubId: string, reason: string): Promise<void> {
  await tx.dubCreditDebit.updateMany({
    where: { dubId, state: "reserved" },
    data: { state: "released", reason: reason.slice(0, MAX_REASON_LENGTH), releasedAt: new Date() },
  });
}

/**
 * Ends the dubs still being made for clips the caller deletes next. The delete
 * takes their rows, and a run without its dub has nothing left to settle it: it
 * would block every later dub in the Project. The caller holds the Project lock.
 */
export async function endDubsOfDeletedClips(tx: Tx, clips: { projectId: string; clipId?: string }): Promise<void> {
  const dubs = await tx.clipDub.findMany({ where: { ...clips, status: { in: ["queued", "processing"] } }, select: { id: true, workflowRunId: true } });
  if (dubs.length === 0) return;
  await tx.workflowRun.updateMany({
    where: { id: { in: dubs.flatMap((dub) => dub.workflowRunId ?? []) }, stage: "dubbing", status: { in: ["queued", "running", "waiting"] } },
    data: { status: "cancelled", errorCode: "clip_deleted", leaseOwner: null, leaseExpiresAt: null, heartbeatAt: null, nextAttemptAt: null, nextPollAt: null },
  });
  for (const dub of dubs) await releaseDubCredits(tx, dub.id, "clip_deleted");
}

/**
 * Releases the holds no transaction released: the dub was deleted with its clip
 * or Project, or its run ended without settling it. A dub and its run are
 * accepted together, so a dub without a live run never completes.
 */
export async function releaseStrandedDubCredits(tx: Tx, now: Date): Promise<number> {
  return tx.$executeRaw`
    WITH stranded AS (
      SELECT debit."id", COALESCE(dub."errorCode", CASE WHEN dub."id" IS NULL THEN 'dub_deleted' ELSE 'dub_run_ended' END) AS "reason"
      FROM "DubCreditDebit" debit
      LEFT JOIN "ClipDub" dub ON dub."id" = debit."dubId"
      LEFT JOIN "WorkflowRun" run ON run."id" = dub."workflowRunId" AND run."status" IN ('queued', 'running', 'waiting')
      WHERE debit."state" = 'reserved' AND run."id" IS NULL AND (dub."id" IS NULL OR dub."status" <> 'completed')
      ORDER BY debit."createdAt", debit."id"
      LIMIT ${STRANDED_SWEEP_LIMIT}
      FOR UPDATE OF debit
    )
    UPDATE "DubCreditDebit" debit
    SET "state" = 'released', "reason" = LEFT(stranded."reason", ${MAX_REASON_LENGTH}::int), "releasedAt" = (${now}::timestamp)
    FROM stranded WHERE debit."id" = stranded."id" AND debit."state" = 'reserved'
  `;
}
