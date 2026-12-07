import { Prisma, type PrismaClient } from "@prisma/client";
import type { AssetLibraryMediaSource, AssetLibraryMediaTarget } from "@narriflow/validators";
import {
  assertBrandManageAllowed,
  assertBrandUploadsAllowed,
  brandOwnerWhere,
  brandUploadsAllowed,
  lockBrandOwner,
  resolveBrandOwner,
  type BrandActorScope,
} from "./brand-ownership";
import { assertKitsEditable, markKitsEdited } from "./brand-kit-eligibility";
import { ExpectedDomainFailureError, type ExpectedDomainFailureDetails } from "./expected-domain-failure";
import { lockLibraryForDelete } from "./library-reference-guard";
import { admitMediaCleanupObligations } from "./media-cleanup-admission";
import type { MediaCleanupObligationInput } from "./media-cleanup-contract";
import { ASSET_LIBRARY_DELETE_GRACE_MS } from "./media-cleanup-holds";
import { requirePrisma } from "./require-prisma";

/**
 * Deleting library media (plan D7, ticket 11). One rule for every `VisualAsset`, whatever its provenance, and for
 * user audio: refused while a live clip, a live Scene Template or an unfinished export names the file; otherwise
 * the row is soft-deleted and its objects are handed to cleanup 24 hours later. Brand kit memberships do not hold
 * a file: they go with it.
 */

type LibraryMediaKind = AssetLibraryMediaSource;
type VisualAssetProvenance = "uploaded" | "generated" | "extracted_frame";

export interface MediaUsageClip {
  clipId: string;
  projectId: string;
  title: string;
}

export interface MediaUsageSceneTemplate {
  id: string;
  name: string;
  /** The kit the template lives in: where it is edited. */
  brandKitId: string;
}

export interface MediaUsageBrandKit {
  id: string;
  name: string;
}

export interface MediaUsage {
  /** The most recently edited clips that use the file, at most `MEDIA_USAGE_CLIPS_SHOWN`. */
  clips: MediaUsageClip[];
  /** Further clips that use it. */
  moreClips: number;
  /** Live Scene Templates in live kits. Always empty for audio: a Scene Template holds no audio. */
  sceneTemplates: MediaUsageSceneTemplate[];
  /** Live kits with a membership. Never blocks the delete. */
  brandKits: MediaUsageBrandKit[];
  /** An export bound to a frozen snapshot that names the file is `pending` or `rendering`. */
  exporting: boolean;
}

export const MEDIA_USAGE_CLIPS_SHOWN = 5;

export class AssetLibraryAssetInUseError extends ExpectedDomainFailureError<"asset_library_asset_in_use"> {
  constructor(usage: MediaUsage) {
    super({
      code: "asset_library_asset_in_use",
      kind: "conflict",
      message: "This file is in use. Remove it there first.",
      details: usage as unknown as ExpectedDomainFailureDetails,
    });
    this.name = "AssetLibraryAssetInUseError";
  }
}

/** The replacement is not a live file of the same kind, is one of the files being deleted, or was given for audio. */
export class AssetLibraryReplacementError extends ExpectedDomainFailureError<"visual_asset_replacement_invalid"> {
  constructor() {
    super({ code: "visual_asset_replacement_invalid", kind: "unprocessable", message: "Choose another file of the same kind as the replacement" });
    this.name = "AssetLibraryReplacementError";
  }
}

export type DeleteMediaInput =
  | {
      kind: "visual";
      ids: readonly string[];
      /** Moves kit memberships to this file instead of removing them. */
      replacementId?: string | null;
      /** The provenances this caller may delete. The library deletes uploads; a generation result deletes `generated`. */
      provenances?: readonly VisualAssetProvenance[];
    }
  | { kind: "audio"; ids: readonly string[]; replacementId?: null };

export interface AssetLibraryDeleteDeps {
  prisma: () => PrismaClient;
  admitCleanup: (tx: Prisma.TransactionClient, obligations: MediaCleanupObligationInput[]) => Promise<unknown>;
  now: () => Date;
}

type Db = Pick<Prisma.TransactionClient, "$queryRaw">;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ids the way Postgres prints a uuid: lower case, once, sorted. Anything that is not a uuid names no row. */
function normalizedIds(ids: readonly string[]): string[] {
  return [...new Set(ids.filter((id) => UUID.test(id)).map((id) => id.toLowerCase()))].sort();
}

/** The brand owner's rows of the table aliased `alias` (the rows `brandOwnerWhere` selects). */
function ownerOf(scope: BrandActorScope, alias: string): Prisma.Sql {
  const owner = resolveBrandOwner(scope);
  return owner.workspaceId
    ? Prisma.sql`${Prisma.raw(alias)}."workspaceId" = ${owner.workspaceId}::uuid`
    : Prisma.sql`${Prisma.raw(alias)}."userId" = ${owner.userId}::uuid`;
}

/**
 * Every library id a Clip Editor Document names, one JSON value per use, from its `sceneBlocks` and `studioEdits`
 * columns (a `Clip` row, or the same keys of a frozen `ClipRender.clipSnapshot`). The paths are the ones
 * `libraryMediaReferences` (validators) reads; lax jsonpath, so a layer without the key adds nothing.
 *
 * Visual: `sceneBlocks[].content.asset.id` (image and video scene blocks), `studioEdits.visualBroll[].asset.id`,
 * `studioEdits.motionGraphics[].images.<slot>.id`, `studioEdits.mediaOverlays[].asset.id`.
 * Audio: `studioEdits.music.blocks[].assetId` (null for a pasted link), `studioEdits.sfx[].assetId`.
 */
function documentReferences(kind: LibraryMediaKind, sceneBlocks: Prisma.Sql, studioEdits: Prisma.Sql): Prisma.Sql {
  return kind === "visual"
    ? Prisma.sql`SELECT jsonb_path_query(${sceneBlocks}, '$[*].content.asset.id') AS "id"
        UNION ALL SELECT jsonb_path_query(${studioEdits}, '$.visualBroll[*].asset.id')
        UNION ALL SELECT jsonb_path_query(${studioEdits}, '$.motionGraphics[*].images.*.id')
        UNION ALL SELECT jsonb_path_query(${studioEdits}, '$.mediaOverlays[*].asset.id')`
    : Prisma.sql`SELECT jsonb_path_query(${studioEdits}, '$.music.blocks[*].assetId') AS "id"
        UNION ALL SELECT jsonb_path_query(${studioEdits}, '$.sfx[*].assetId')`;
}

/** True when the document names one of `ids`. Compared as lower-case text, so an upper-case id in a document still matches. */
function namesAny(kind: LibraryMediaKind, sceneBlocks: Prisma.Sql, studioEdits: Prisma.Sql, ids: readonly string[]): Prisma.Sql {
  return Prisma.sql`EXISTS (SELECT 1 FROM (${documentReferences(kind, sceneBlocks, studioEdits)}) AS ref
    WHERE lower(ref."id" #>> '{}') = ANY(${[...ids]}::text[]))`;
}

/**
 * The usage scan: one short statement per table, none of them locking. In the delete they run after the row lock,
 * each a fresh Read Committed snapshot under the exclusive library lock; `mediaUsage` runs them on their own.
 */
function usageStatements(scope: BrandActorScope, kind: LibraryMediaKind, ids: readonly string[]) {
  const workspaceId = scope.workspaceId;
  return {
    // Clip: the current document of every clip in a Project of the Workspace whose purge has not started (an
    // expired Project is hidden but intact and can come back). Paths: see `documentReferences`.
    clips: (db: Db) => db.$queryRaw<Array<{ clipId: string; projectId: string; title: string | null; total: number }>>(Prisma.sql`
      SELECT c."id"::text AS "clipId", c."projectId"::text AS "projectId", c."title", (COUNT(*) OVER ())::int AS "total"
        FROM "Clip" c JOIN "Project" p ON p."id" = c."projectId"
       WHERE p."workspaceId" = ${workspaceId}::uuid AND p."purgeStartedAt" IS NULL
         AND ${namesAny(kind, Prisma.sql`c."sceneBlocks"`, Prisma.sql`c."studioEdits"`, ids)}
       ORDER BY c."updatedAt" DESC, c."id"
       LIMIT ${Prisma.raw(String(MEDIA_USAGE_CLIPS_SHOWN))}`),
    // SceneTemplate: `definition.content.asset.id`, which every create and update mirrors into `sourceAssetId`
    // (scene-template.service.ts). Live templates of the owner's live kits. A Scene Template holds no audio.
    sceneTemplates: kind === "visual"
      ? (db: Db) => db.$queryRaw<Array<{ id: string; name: string; brandKitId: string }>>(Prisma.sql`
      SELECT t."id"::text AS "id", t."name", t."profileId"::text AS "brandKitId" FROM "SceneTemplate" t JOIN "BrandProfile" b ON b."id" = t."profileId"
       WHERE t."sourceAssetId" = ANY(${[...ids]}::uuid[]) AND t."deletedAt" IS NULL AND b."deletedAt" IS NULL AND ${ownerOf(scope, "b")}
       ORDER BY t."name", t."id"`)
      : null,
    // ClipRender: an export-bound row (`exportVariantId` set) that can still run, whose frozen `clipSnapshot` names
    // the file. Paths: `clipSnapshot.sceneBlocks` and `clipSnapshot.studioEdits`, as in `documentReferences`. No
    // age test: a queued group has no deadline and a retry resets a failed row to `pending` keeping `createdAt`.
    exporting: (db: Db) => db.$queryRaw<Array<{ exporting: boolean }>>(Prisma.sql`
      SELECT EXISTS (
        SELECT 1 FROM "ClipRender" r JOIN "Clip" c ON c."id" = r."clipId" JOIN "Project" p ON p."id" = c."projectId"
         WHERE p."workspaceId" = ${workspaceId}::uuid AND r."exportVariantId" IS NOT NULL AND r."status" IN ('pending', 'rendering')
           AND ${namesAny(kind, Prisma.sql`r."clipSnapshot"->'sceneBlocks'`, Prisma.sql`r."clipSnapshot"->'studioEdits'`, ids)}
      ) AS "exporting"`),
    // BrandProfileAudio: live kits of the owner whose Music lists the track. Reported, never blocking. An image or
    // video membership (BrandProfileAsset) is only the kit's shelf in the Intro & outro picker, shown nowhere else, so
    // it is no place the file is used: after its Scene Template was deleted the dialog still sent the person to a kit
    // that showed nothing (owner, 2026-12-08). The delete still removes those memberships (step 7).
    brandKits: kind === "audio"
      ? (db: Db) => db.$queryRaw<Array<{ id: string; name: string }>>(Prisma.sql`
      SELECT DISTINCT b."id"::text AS "id", b."name" FROM "BrandProfileAudio" m JOIN "BrandProfile" b ON b."id" = m."profileId"
       WHERE m."audioId" = ANY(${[...ids]}::uuid[]) AND b."deletedAt" IS NULL AND ${ownerOf(scope, "b")}
       ORDER BY b."name", "id"`)
      : null,
  };
}

type UsageRows = {
  clips: Array<{ clipId: string; projectId: string; title: string | null; total: number }>;
  sceneTemplates: MediaUsageSceneTemplate[];
  exporting: Array<{ exporting: boolean }>;
  brandKits: MediaUsageBrandKit[];
};

function toUsage(rows: UsageRows): MediaUsage {
  const total = rows.clips[0] ? Number(rows.clips[0].total) : 0;
  return {
    clips: rows.clips.map((clip) => ({ clipId: clip.clipId, projectId: clip.projectId, title: clip.title?.trim() || "Untitled clip" })),
    moreClips: Math.max(0, total - rows.clips.length),
    sceneTemplates: rows.sceneTemplates.map((template) => ({ id: template.id, name: template.name, brandKitId: template.brandKitId })),
    brandKits: rows.brandKits.map((kit) => ({ id: kit.id, name: kit.name })),
    exporting: rows.exporting[0]?.exporting === true,
  };
}

const EMPTY_USAGE: MediaUsage = { clips: [], moreClips: 0, sceneTemplates: [], brandKits: [], exporting: false };

export const blocksDelete = (usage: MediaUsage) => usage.clips.length > 0 || usage.sceneTemplates.length > 0 || usage.exporting;

type LockedRow = { id: string; kind: string | null; storageKey: string; thumbnailStorageKey: string | null };

export class AssetLibraryDeleteService {
  private readonly deps: AssetLibraryDeleteDeps;

  constructor(deps: Partial<AssetLibraryDeleteDeps> = {}) {
    this.deps = {
      prisma: deps.prisma ?? requirePrisma,
      admitCleanup: deps.admitCleanup ?? ((tx, obligations) => admitMediaCleanupObligations(tx, obligations)),
      now: deps.now ?? (() => new Date()),
    };
  }

  /** Where a file is used, for the delete dialog. Reads only; takes no lock. Another Workspace's id reads as unused. */
  async mediaUsage(scope: BrandActorScope, target: AssetLibraryMediaTarget): Promise<MediaUsage> {
    const ids = normalizedIds([target.id]);
    if (ids.length === 0) return { ...EMPTY_USAGE };
    const db = this.deps.prisma();
    const statements = usageStatements(scope, target.kind, ids);
    const [clips, sceneTemplates, exporting, brandKits] = await Promise.all([
      statements.clips(db),
      statements.sceneTemplates?.(db) ?? [],
      statements.exporting(db),
      statements.brandKits?.(db) ?? [],
    ]);
    return toUsage({ clips, sceneTemplates, exporting, brandKits });
  }

  /**
   * Deletes library media, or refuses with `asset_library_asset_in_use` and the usage. An id that names no live row
   * of the owner (another Workspace's, already deleted, unknown, or of a provenance the caller may not delete) is
   * skipped; when none is left the call returns having changed nothing.
   */
  async deleteMedia(scope: BrandActorScope, input: DeleteMediaInput): Promise<void> {
    // 1. Role. No plan check: a downgraded Workspace can delete.
    assertBrandManageAllowed(scope);
    const ids = normalizedIds(input.ids);
    if (ids.length === 0) return;
    const replacementId = input.replacementId ? input.replacementId.toLowerCase() : null;
    if (replacementId && (input.kind !== "visual" || ids.includes(replacementId))) throw new AssetLibraryReplacementError();
    const provenances = input.kind === "visual" ? [...(input.provenances ?? ["uploaded"])] : [];
    const now = this.deps.now();

    // Read Committed on purpose (plan D7): every statement after the lock reads a fresh snapshot, so the usage scan
    // sees whatever committed before it ran. The library lock is exclusive and is the first statement: once it is
    // granted, every writer that passed its guard (the shared lock) has committed, and no other can write a
    // reference until this commits. Serializable would be wrong here: its snapshot can predate the lock wait. The
    // delete takes no lock a waiting writer could hold: writers take the shared library lock before any asset row,
    // kit row or brand owner lock, which are the only locks taken below.
    await this.deps.prisma().$transaction(async (tx) => {
      // 2. The library lock, exclusive.
      await lockLibraryForDelete(tx, scope.workspaceId);
      // 3. Only a replacement writes kits, so only then the brand owner lock, second.
      if (replacementId) await lockBrandOwner(tx, "brand-profiles", resolveBrandOwner(scope));
      // 4. The rows, in id order. No row: nothing to do.
      const rows = await this.lockRows(tx, scope, input.kind, ids, provenances);
      if (rows.length === 0) return;
      const lockedIds = rows.map((row) => row.id.toLowerCase());
      // 5. The usage scan, as later statements.
      const statements = usageStatements(scope, input.kind, lockedIds);
      const usage = toUsage({
        clips: await statements.clips(tx),
        sceneTemplates: statements.sceneTemplates ? await statements.sceneTemplates(tx) : [],
        exporting: await statements.exporting(tx),
        brandKits: statements.brandKits ? await statements.brandKits(tx) : [],
      });
      // 6. In use: refuse, naming where.
      if (blocksDelete(usage)) throw new AssetLibraryAssetInUseError(usage);
      // 7. Kit memberships go with the file, or move to the replacement.
      if (input.kind === "audio") {
        await tx.brandProfileAudio.deleteMany({ where: { audioId: { in: lockedIds } } });
      } else if (replacementId) {
        await this.moveMemberships(tx, scope, rows, replacementId);
      } else {
        // No kit revision bump, so no kit row is locked or written.
        await tx.brandProfileAsset.deleteMany({ where: { assetId: { in: lockedIds } } });
      }
      // 8. Soft delete. The row keeps its keys, fingerprint and dimensions: the hold evaluator and the
      // missing-file placeholder read them.
      if (input.kind === "audio") {
        await tx.audioAsset.updateMany({ where: { id: { in: lockedIds } }, data: { deletedAt: now } });
      } else {
        await tx.visualAsset.updateMany({ where: { id: { in: lockedIds } }, data: { deletedAt: now } });
      }
      // 9. The objects, after the grace the hold evaluator also applies from `deletedAt`.
      const notBefore = new Date(now.getTime() + ASSET_LIBRARY_DELETE_GRACE_MS);
      const obligations: MediaCleanupObligationInput[] = rows.flatMap((row) =>
        [row.storageKey, row.thumbnailStorageKey]
          .filter((key): key is string => Boolean(key))
          .map((objectKey) => ({ origin: "asset_library_delete" as const, cleanupClass: "owner_object" as const, objectKey, notBefore })));
      await this.deps.admitCleanup(tx, obligations);
    });
  }

  private lockRows(
    tx: Db,
    scope: BrandActorScope,
    kind: LibraryMediaKind,
    ids: readonly string[],
    provenances: readonly string[],
  ): Promise<LockedRow[]> {
    if (kind === "audio") {
      // User audio of the Workspace; curated rows (no user) are never deleted here.
      return tx.$queryRaw<LockedRow[]>(Prisma.sql`
        SELECT "id"::text AS "id", NULL::text AS "kind", "storageKey", NULL::text AS "thumbnailStorageKey" FROM "AudioAsset"
         WHERE "id" = ANY(${[...ids]}::uuid[]) AND "workspaceId" = ${scope.workspaceId}::uuid AND "userId" IS NOT NULL AND "deletedAt" IS NULL
         ORDER BY "id" FOR UPDATE`);
    }
    return tx.$queryRaw<LockedRow[]>(Prisma.sql`
      SELECT v."id"::text AS "id", v."kind"::text AS "kind", v."storageKey", v."thumbnailStorageKey" FROM "VisualAsset" v
       WHERE v."id" = ANY(${[...ids]}::uuid[]) AND ${ownerOf(scope, "v")} AND v."deletedAt" IS NULL
         AND v."provenance"::text = ANY(${[...provenances]}::text[])
       ORDER BY v."id" FOR UPDATE`);
  }

  /**
   * The replacement path, unchanged from the visual delete: the replacement must be a live file of the owner of the
   * same kind; every live kit holding a deleted file must be editable, and selecting an upload needs the upload
   * entitlement; each membership moves to the replacement (or goes, when the kit already has it); the kits are
   * marked edited. The replacement row is not locked: deletes of the Workspace queue on the library lock.
   */
  private async moveMemberships(tx: Prisma.TransactionClient, scope: BrandActorScope, rows: readonly LockedRow[], replacementId: string) {
    const replacement = await tx.visualAsset.findFirst({
      where: { id: replacementId, ...brandOwnerWhere(scope), deletedAt: null },
      select: { id: true, kind: true, provenance: true },
    });
    if (!replacement || rows.some((row) => row.kind !== replacement.kind)) throw new AssetLibraryReplacementError();
    const memberships = await tx.brandProfileAsset.findMany({
      where: { assetId: { in: rows.map((row) => row.id) } },
      select: { id: true, profileId: true, profile: { select: { deletedAt: true } } },
      orderBy: { id: "asc" },
    });
    const liveKitIds = memberships.filter((membership) => !membership.profile.deletedAt).map((membership) => membership.profileId);
    let kitIds: string[] = [];
    if (liveKitIds.length > 0) {
      if (replacement.provenance === "uploaded" && !brandUploadsAllowed(scope)) assertBrandUploadsAllowed(scope);
      kitIds = await assertKitsEditable(tx, scope, liveKitIds);
    }
    for (const membership of memberships) {
      const existing = await tx.brandProfileAsset.findUnique({
        where: { profileId_assetId: { profileId: membership.profileId, assetId: replacement.id } },
        select: { id: true },
      });
      if (existing) await tx.brandProfileAsset.delete({ where: { id: membership.id } });
      else await tx.brandProfileAsset.update({ where: { id: membership.id }, data: { assetId: replacement.id } });
    }
    await markKitsEdited(tx, kitIds);
  }
}

export const assetLibraryDeleteService = new AssetLibraryDeleteService();
