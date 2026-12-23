import { EDITOR_PACKAGE_DRAIN_MS } from "@narriflow/validators";
import { Prisma } from "@prisma/client";
import type { MaintenancePhaseHandler } from "./execution-maintenance";
import { lockExecutionRecoveryParents } from "./execution-recovery-locks";

/** Removes the rows of Editor Packages whose stored file is due for deletion: a day after they were ready, and the
 * drain. The file itself goes through its own cleanup obligation at that same instant (`media-cleanup-holds.ts`), and
 * every read already treats the package as absent from its expiry, so nothing depends on when this runs. The Project is
 * locked first, as creating a package does, and the delete checks the row again: a package rebuilt meanwhile is a new row. */
export const expireEditorPackagesPage: MaintenancePhaseHandler = async (tx, page) => {
  if (page.after?.tie) throw new Error("maintenance_cursor_invalid");
  const due = new Date(page.cutoff.getTime() - EDITOR_PACKAGE_DRAIN_MS);
  const after = page.after ? Prisma.sql`AND (e."packageExpiresAt", e.id) > ((${page.after.at}::timestamp), ${page.after.id}::uuid)` : Prisma.empty;
  const rows = await tx.$queryRaw<Array<{ id: string; at: Date; workspaceId: string; projectId: string }>>`
    SELECT e.id, e."packageExpiresAt" AS at, p."workspaceId", e."projectId" FROM "ClipExport" e JOIN "Project" p ON p.id = e."projectId"
    WHERE e."kind" = 'editor_package' AND e."packageExpiresAt" <= (${due}::timestamp) ${after}
    ORDER BY e."packageExpiresAt", e.id LIMIT ${page.limit + 1}`;
  const selected = rows.slice(0, page.limit);
  if (selected.length > 0) {
    await lockExecutionRecoveryParents(tx, selected);
    await tx.clipExport.deleteMany({ where: { id: { in: selected.map((row) => row.id) }, kind: "editor_package", packageExpiresAt: { lte: due } } });
  }
  const last = selected.at(-1);
  return { processed: selected.length, next: rows.length > page.limit && last ? { at: last.at, id: last.id } : null, dispatchIds: [] };
};
