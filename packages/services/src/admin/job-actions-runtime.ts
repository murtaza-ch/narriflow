import { getPrismaClient } from "@narriflow/db/client";
import { clipExportService } from "../clip-export.service";
import { getIngestJobLifecycle } from "../ingest-job-lifecycle-runtime";
import { socialPublicationRecovery } from "../social-publication-recovery";
import { createAdminJobActions, type JobTarget, type RetryableJobKind } from "./job-actions";

function database() {
  const prisma = getPrismaClient();
  if (!prisma) throw new Error("DATABASE_URL is required for the admin dashboard");
  return prisma;
}

const PROJECT = { select: { id: true, workspaceId: true, workspace: { select: { ownerUserId: true } } } } as const;

async function findJobTarget(kind: RetryableJobKind, id: string): Promise<JobTarget | null> {
  const prisma = database();
  const none = { clipId: null, dubId: null };
  const row =
    kind === "exports"
      ? await prisma.clipExport.findUnique({ where: { id }, select: { project: PROJECT, clipId: true, dubId: true } })
      : kind === "imports"
        ? await prisma.ingestJob.findUnique({ where: { id }, select: { project: PROJECT } }).then((job) => job && { ...job, ...none })
        : await prisma.socialPost.findUnique({ where: { id }, select: { project: PROJECT } }).then((post) => post && { ...post, ...none });
  if (!row) return null;
  return {
    kind,
    id,
    projectId: row.project.id,
    workspaceId: row.project.workspaceId,
    ownerUserId: row.project.workspace.ownerUserId,
    clipId: row.clipId,
    dubId: row.dubId,
  };
}

export const adminJobActions = createAdminJobActions({
  find: findJobTarget,
  ingest: getIngestJobLifecycle,
  exports: clipExportService,
  publications: socialPublicationRecovery,
});
