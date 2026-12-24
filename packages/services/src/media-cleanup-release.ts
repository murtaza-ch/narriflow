import type { Prisma } from "@prisma/client";
import { admitMediaCleanupObligations } from "./media-cleanup-admission";

/**
 * Asks Media Cleanup to look again at the committed files matching `where`, in the transaction that deleted the
 * rows naming them (ADR 0010, W1). Every such file already has its obligation, parked while a row held it; the
 * hold evaluator still decides when each one goes.
 */
export async function releaseExecutionFiles(tx: Prisma.TransactionClient, where: Prisma.ExecutionArtifactWhereInput): Promise<void> {
  const files = await tx.executionArtifact.findMany({ where: { AND: [where, { committedAt: { not: null } }] }, select: { storageKey: true } });
  await admitMediaCleanupObligations(tx, files.map(({ storageKey }) => ({
    origin: "assigned_execution_artifact" as const, cleanupClass: "assigned_artifact" as const, objectKey: storageKey,
  })));
}
