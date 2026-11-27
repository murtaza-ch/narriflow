import { Prisma, type PrismaClient } from "@prisma/client";
import {
  configureDraftRecordSchema,
  type ConfigureDraftRecord,
  finishingSettingsSchema,
  type FinishingSettings,
  type StoredGenerationDraft,
  parseStoredContentPack,
} from "@narriflow/validators";
import type { ActorScope } from "./actor-scope";
import { requireExecutionAdmissionOpen } from "./execution-admission";
import { freezeCommittedPackOnItsGeneration } from "./generation-finishing";
import type { GenerationSetupStore } from "./generation-setup";
import { accessibleProjectWhere } from "./project-access";

type SetupPrisma = Pick<PrismaClient, "$transaction" | "project" | "workflowRun" | "contentPack">;

function packData(draft: StoredGenerationDraft, isDraft: boolean, record: ConfigureDraftRecord) {
  const parsed = parseStoredContentPack(draft.contentPack);
  return { ...parsed, captionedVideo: parsed.captionedVideo ?? Prisma.DbNull, draft: isDraft, configureDraft: record as Prisma.InputJsonValue };
}

function configureRecord(value: Prisma.JsonValue): ConfigureDraftRecord | null {
  return value === null ? null : (configureDraftRecordSchema.safeParse(value).data ?? null);
}

/**
 * Configure's Postgres store. Every draft write and the commit take the
 * Project row lock first, so they apply one at a time in the order they reach
 * the database: the version a save names is compared with the one it would
 * replace, and the commit sees the last accepted draft.
 */
export function createPrismaGenerationSetupStore(
  prisma: SetupPrisma,
  options: { freezeOnGeneration?: typeof freezeCommittedPackOnItsGeneration } = {},
): GenerationSetupStore {
  const freezeOnGeneration = options.freezeOnGeneration ?? freezeCommittedPackOnItsGeneration;
  const projectWhere = (scope: ActorScope, projectId: string) => ({ id: projectId, workspaceId: scope.workspaceId, ...accessibleProjectWhere() });

  /** The latest pack, locked behind its Project, while it is still an unbound draft. */
  async function lockedDraft(tx: Prisma.TransactionClient, projectId: string) {
    await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId}::uuid FOR UPDATE`;
    const latest = await tx.contentPack.findFirst({
      where: { projectId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true, draft: true, configureDraft: true, _count: { select: { workflowRuns: true } } },
    });
    if (!latest?.draft || latest._count.workflowRuns > 0) return null;
    return { id: latest.id, version: configureRecord(latest.configureDraft)?.version ?? 0 };
  }

  /** The locked draft's write; the predicate restates what the lock read. */
  async function writeLocked(tx: Prisma.TransactionClient, packId: string, data: Prisma.ContentPackUpdateManyMutationInput) {
    const written = await tx.contentPack.updateMany({ where: { id: packId, draft: true, workflowRuns: { none: {} } }, data });
    if (written.count !== 1) throw new Error("A locked Configure draft changed under its lock");
  }

  return {
    project: (scope, projectId) =>
      prisma.project.findFirst({ where: projectWhere(scope, projectId), select: { ingestStatus: true, createdByUserId: true } }),

    latestRunId: async (projectId) =>
      (await prisma.workflowRun.findFirst({ where: { projectId }, orderBy: [{ updatedAt: "desc" }, { id: "desc" }], select: { id: true } }))?.id ?? null,

    async latestPack(projectId) {
      const pack = await prisma.contentPack.findFirst({
        where: { projectId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        include: { project: { select: { languageCode: true } } },
      });
      if (!pack) return null;
      const finishing = pack.finishing === null ? null : (finishingSettingsSchema.safeParse(pack.finishing).data ?? null);
      return {
        id: pack.id,
        draft: pack.draft,
        contentPack: parseStoredContentPack(pack),
        languageCode: pack.project.languageCode,
        finishing,
        configure: configureRecord(pack.configureDraft),
      };
    },

    writeDraft: (scope, projectId, draft, expectedVersion) =>
      prisma.$transaction(async (tx) => {
        const current = await lockedDraft(tx, projectId);
        if (!current) return { saved: false, reason: "closed" } as const;
        if (current.version !== expectedVersion) return { saved: false, reason: "stale", version: current.version } as const;
        const version = current.version + 1;
        await writeLocked(tx, current.id, packData(draft, true, { version, finishing: draft.finishing }));
        await tx.project.update({ where: projectWhere(scope, projectId), data: { languageCode: draft.languageCode, updatedByUserId: scope.actorUserId } });
        return { saved: true, version } as const;
      }),

    commit: (scope, projectId, draft, finishing: FinishingSettings | null) =>
      prisma.$transaction(async (tx) => {
        await requireExecutionAdmissionOpen(tx);
        const current = await lockedDraft(tx, projectId);
        if (!current) return false;
        await writeLocked(tx, current.id, {
          ...packData(draft, false, { version: current.version + 1, finishing: draft.finishing }),
          finishing: finishing ? (finishingSettingsSchema.parse(finishing) as Prisma.InputJsonValue) : Prisma.DbNull,
        });
        await tx.project.update({ where: projectWhere(scope, projectId), data: { languageCode: draft.languageCode, updatedByUserId: scope.actorUserId } });
        return true;
      }),

    ingestStatus: async (projectId) =>
      (await prisma.project.findUnique({ where: { id: projectId }, select: { ingestStatus: true } }))?.ingestStatus ?? "queued",

    freezeFinishing: (projectId, packId) => prisma.$transaction((tx) => freezeOnGeneration(tx, { projectId, contentPackId: packId })),
  };
}
