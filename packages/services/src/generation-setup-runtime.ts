import { Prisma, type PrismaClient } from "@prisma/client";
import {
  configureDraftRecordSchema,
  type ConfigureDraftRecord,
  finishingSettingsSchema,
  type FinishingSettings,
  type StoredGenerationDraft,
  parseStoredContentPack,
  type VersionedGenerationDraft,
} from "@narriflow/validators";
import type { ActorScope } from "./actor-scope";
import { requireExecutionAdmissionOpen } from "./execution-admission";
import { freezeCommittedPackOnItsGeneration } from "./generation-finishing";
import type { GenerationSetupStore } from "./generation-setup";
import { lockWorkspaceUsage, PROCESSING_USAGE_TRANSACTION } from "./processing-usage";
import { accessibleProjectWhere } from "./project-access";

type SetupPrisma = Pick<PrismaClient, "$transaction" | "project" | "workflowRun" | "contentPack">;

/** Configure's record for `draft` at `version`: the language and switch travel with the pack. */
export function configureDraftRecord(draft: StoredGenerationDraft, version: number): ConfigureDraftRecord {
  return { version, languageCode: draft.languageCode, finishing: draft.finishing };
}

function packData(draft: StoredGenerationDraft, isDraft: boolean, version: number) {
  const parsed = parseStoredContentPack(draft.contentPack);
  return { ...parsed, captionedVideo: parsed.captionedVideo ?? Prisma.DbNull, draft: isDraft, configureDraft: configureDraftRecord(draft, version) as Prisma.InputJsonValue };
}

function configureRecord(value: Prisma.JsonValue): ConfigureDraftRecord | null {
  return value === null ? null : (configureDraftRecordSchema.safeParse(value).data ?? null);
}

/** The Configure draft one pack row holds (settings, language, switch and
 * version from the same row), or null when the pack is not Configure's. */
export function storedConfigureDraft(pack: { configureDraft: Prisma.JsonValue }): VersionedGenerationDraft | null {
  const record = configureRecord(pack.configureDraft);
  if (!record) return null;
  return { contentPack: parseStoredContentPack(pack), languageCode: record.languageCode, finishing: record.finishing, version: record.version };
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
      const configure = configureRecord(pack.configureDraft);
      return {
        id: pack.id,
        draft: pack.draft,
        contentPack: parseStoredContentPack(pack),
        // Configure's pack carries its own language; any other pack runs with the Project's.
        languageCode: configure ? configure.languageCode : pack.project.languageCode,
        finishing,
        configure,
      };
    },

    writeDraft: (scope, projectId, draft, expectedVersion) =>
      prisma.$transaction(async (tx) => {
        const current = await lockedDraft(tx, projectId);
        if (!current) return { saved: false, reason: "closed" } as const;
        if (current.version !== expectedVersion) return { saved: false, reason: "stale", version: current.version } as const;
        const version = current.version + 1;
        await writeLocked(tx, current.id, packData(draft, true, version));
        await tx.project.update({ where: projectWhere(scope, projectId), data: { languageCode: draft.languageCode, updatedByUserId: scope.actorUserId } });
        return { saved: true, version } as const;
      }),

    commit: (scope, projectId, draft, finishing: FinishingSettings | null, expectedVersion) =>
      prisma.$transaction(async (tx) => {
        await requireExecutionAdmissionOpen(tx);
        const current = await lockedDraft(tx, projectId);
        if (!current) return { committed: false, reason: "closed" } as const;
        // A save landed after this finalize read the draft: commit nothing over it.
        if (current.version !== expectedVersion) return { committed: false, reason: "stale" } as const;
        await writeLocked(tx, current.id, {
          ...packData(draft, false, current.version + 1),
          finishing: finishing ? (finishingSettingsSchema.parse(finishing) as Prisma.InputJsonValue) : Prisma.DbNull,
        });
        await tx.project.update({ where: projectWhere(scope, projectId), data: { languageCode: draft.languageCode, updatedByUserId: scope.actorUserId } });
        return { committed: true } as const;
      }),

    ingestStatus: async (projectId) =>
      (await prisma.project.findUnique({ where: { id: projectId }, select: { ingestStatus: true } }))?.ingestStatus ?? "queued",

    // The ingest hand-off's fence, in its order: the Execution Epoch, the
    // Workspace usage lock, then the Project generation lock. A generation's
    // settlement holds the usage lock (shared) while it transitions Finishing,
    // so it either sees the row this inserts or runs after and finds it.
    freezeFinishing: (projectId, packId) =>
      prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "epoch" FROM "ExecutionEpoch" WHERE "id" = 1 FOR SHARE`;
        const project = await tx.project.findUnique({ where: { id: projectId }, select: { workspaceId: true } });
        if (!project) return;
        await lockWorkspaceUsage(tx, project.workspaceId);
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${projectId}, 0)) IS NULL AS "locked"`;
        await freezeOnGeneration(tx, { projectId, contentPackId: packId });
      }, PROCESSING_USAGE_TRANSACTION),
  };
}
