import type { ClipExportStatus, Prisma } from "@prisma/client";
import { deriveClipExportAggregate } from "./clip-export-aggregate";
import { queueExportFinished } from "./operation-finished";
import { appendPublicationExportWake } from "./publication-producers";
import { appendFinishingExportWake } from "./generation-finishing-producers";

/** The caller flushes Workspace Events last, in the same transaction. */
export async function syncClipExportAggregate(tx: Prisma.TransactionClient, exportId: string): Promise<ReturnType<typeof deriveClipExportAggregate>> {
  // Serialize sibling aggregates after child writes. Bulk callers lock in ID order.
  const [current] = await tx.$queryRaw<Array<{ status: ClipExportStatus; progress: number }>>`
    SELECT "status", "progress" FROM "ClipExport" WHERE "id" = ${exportId}::uuid FOR UPDATE`;
  const variants = await tx.clipExportVariant.findMany({
    where: { exportId },
    select: { id: true, status: true, errorCode: true },
  });
  const aggregate = deriveClipExportAggregate(variants.map((variant) => variant.status));
  // The renderer reports a finer percent between these (`progressExecution`): keep it while the export
  // is in flight, so the bar never steps back. An export asked for again starts over.
  const reported = current && (current.status === "queued" || current.status === "rendering") ? current.progress : 0;
  await tx.clipExport.update({
    where: { id: exportId },
    data: {
      status: aggregate.status,
      progress: Math.max(aggregate.progress, reported),
      errorCode: aggregate.status === "failed" ? variants.find((variant) => variant.errorCode)?.errorCode ?? null : null,
      completedAt: aggregate.terminal ? new Date() : null,
    },
  });
  for (const variant of variants) await appendPublicationExportWake(tx,variant.id);
  if (aggregate.terminal) {
    await appendFinishingExportWake(tx,exportId);
    await queueExportFinished(tx, exportId);
  }
  return aggregate;
}

/** Recompute every export affected by a variant mutation, inside its transaction. */
export async function syncClipExportAggregates(tx: Prisma.TransactionClient, exportVariantIds: string[]): Promise<void> {
  if (exportVariantIds.length === 0) return;
  const owners = await tx.clipExportVariant.findMany({
    where: { id: { in: exportVariantIds } },
    select: { exportId: true },
    distinct: ["exportId"],
    orderBy: { exportId: "asc" },
  });
  for (const { exportId } of owners) await syncClipExportAggregate(tx, exportId);
}
