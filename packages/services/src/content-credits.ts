import type { Prisma, PrismaClient } from "@prisma/client";
import type { ExecutionAdmission } from "./execution-admission";
import type { ProcessingUsage } from "./processing-usage";

/**
 * Content credits: one debit per Repurpose request, a whole set or one format,
 * sharing the Workspace's monthly credits with Processing Usage
 * (`ProcessingUsage.periodUsage`, ADR 0012).
 *
 * The full price is held before the model is asked and settled, less one credit
 * per failed format, in the transaction that saves the pieces. The work runs
 * inside one request, which can die without a word, so a hold counts only until
 * it expires. A live hold also keeps a second request off the same Project.
 */

type Tx = Prisma.TransactionClient;

/** Longer than the slowest request: the editor and the writers, each asked twice, take under three minutes. */
export const CONTENT_CREDIT_HOLD_MS = 4 * 60_000;
const MAX_REASON_LENGTH = 120;
/** Expired holds one hourly sweep releases at most. */
const EXPIRED_SWEEP_LIMIT = 500;

/**
 * Holds a request's credits and returns the debit, or null while another
 * request writes for the same Project. The caller read execution admission and
 * holds the exclusive Workspace usage lock.
 */
export async function holdContentCredits(
  tx: Tx,
  usage: Pick<ProcessingUsage, "admitFeatureDebit">,
  input: { admission: ExecutionAdmission; workspaceId: string; projectId: string; actorUserId: string; credits: number; subject: string; now: Date },
): Promise<string | null> {
  const { admission, workspaceId, projectId, actorUserId, credits, subject, now } = input;
  const live = await tx.contentCreditDebit.findFirst({
    where: { projectId, state: "reserved", expiresAt: { gt: now } },
    select: { id: true },
  });
  if (live) return null;
  const debitSeconds = credits * 60;
  const { periodStart } = await usage.admitFeatureDebit(tx, { workspaceId, debitSeconds, subject, admission });
  const debit = await tx.contentCreditDebit.create({
    data: { workspaceId, projectId, actorUserId, periodStart, debitSeconds, expiresAt: new Date(now.getTime() + CONTENT_CREDIT_HOLD_MS) },
    select: { id: true },
  });
  return debit.id;
}

/**
 * Charges `credits`, at most what was held, in the admission month. The caller
 * holds the exclusive Workspace usage lock and saves the pieces in the same
 * transaction. False when the hold expired: nothing is charged, so nothing may be saved.
 */
export async function settleContentCredits(tx: Tx, input: { debitId: string; credits: number; now: Date }): Promise<boolean> {
  const debitSeconds = input.credits * 60;
  const settled = await tx.contentCreditDebit.updateMany({
    where: { id: input.debitId, state: "reserved", expiresAt: { gt: input.now }, debitSeconds: { gte: debitSeconds } },
    data: { state: "settled", debitSeconds, settledAt: input.now },
  });
  return settled.count === 1;
}

/** Gives a held debit back. Releasing only frees credits, so it needs no Workspace lock. */
export async function releaseContentCredits(db: Tx | PrismaClient, input: { debitId: string; reason: string; now: Date }): Promise<void> {
  await db.contentCreditDebit.updateMany({
    where: { id: input.debitId, state: "reserved" },
    data: { state: "released", reason: input.reason.slice(0, MAX_REASON_LENGTH), releasedAt: input.now },
  });
}

/** Marks holds that expired before `before` released; they stopped counting when they expired. */
export async function releaseExpiredContentCredits(tx: Tx, input: { before: Date; now: Date }): Promise<number> {
  const released = await tx.contentCreditDebit.updateMany({
    where: { state: "reserved", expiresAt: { lt: input.before } },
    data: { state: "released", reason: "expired", releasedAt: input.now },
    limit: EXPIRED_SWEEP_LIMIT,
  });
  return released.count;
}
