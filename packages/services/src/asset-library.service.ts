import { Prisma, type PrismaClient } from "@prisma/client";
import {
  ASSET_LIBRARY_ACCESS_URL_SECONDS,
  assetLibraryMediaListQuerySchema,
  assetLibraryMediaTargetSchema,
  brandPlanRequirement,
  decodeAssetLibraryCursor,
  encodeAssetLibraryCursor,
  isAnimatedImage,
  planLimits,
  resolvePricingTier,
  workspaceAllowsCapability,
  type AssetLibraryAccess,
  type AssetLibraryMediaFilter,
  type AssetLibraryMediaKind,
  type AssetLibraryMediaListQuery,
  type AssetLibraryMediaPage,
  type AssetLibraryMediaRow,
  type AssetLibraryMediaSource,
  type AssetLibraryMediaTarget,
  type AssetLibrarySummary,
} from "@narriflow/validators";
import { validatedFontFaceSchema } from "@narriflow/validators/native-validation";
import { libraryStorageUsage, brandOwnerSql, type LibraryStorageUsage } from "./asset-library-storage";
import { brandOwnerWhere, type BrandActorScope } from "./brand-ownership";
import { ExpectedDomainFailureError, type ExpectedDomainFailureCatalog } from "./expected-domain-failure";
import { presignDownloadUrl } from "./r2-storage";
import { readWorkspaceLimits } from "./workspace-limits";

const assetLibraryReadFailures = {
  asset_library_asset_not_found: "missing",
  asset_library_query_invalid: "invalid",
} as const satisfies ExpectedDomainFailureCatalog<string>;
export type AssetLibraryReadFailureCode = keyof typeof assetLibraryReadFailures;

const readFailureMessages: Record<AssetLibraryReadFailureCode, string> = {
  asset_library_asset_not_found: "File not found",
  asset_library_query_invalid: "The list request is not valid",
};

/** `asset_library_asset_not_found` answers another Workspace's id, a generated image, a deleted file and a
 * malformed id alike; `asset_library_query_invalid` answers a bad limit, tab or cursor. */
export class AssetLibraryReadError extends ExpectedDomainFailureError<AssetLibraryReadFailureCode> {
  constructor(code: AssetLibraryReadFailureCode) {
    super({ code, kind: assetLibraryReadFailures[code], message: readFailureMessages[code] });
    this.name = "AssetLibraryReadError";
  }
}

/** A tile picture's URL outlives a page view; a download or playback URL is used at once. */
export const ASSET_LIBRARY_THUMBNAIL_URL_SECONDS = 60 * 60;

/** One live library file as the store reads it. `createdAt` is ISO 8601 in UTC, millisecond precision: the
 * database's own text, so the cursor never depends on a driver's time-zone handling. */
export interface AssetLibraryMediaRecord {
  id: string;
  kind: AssetLibraryMediaKind;
  /** Never part of a row; only `mediaAccess` signs it. */
  storageKey: string;
  title: string;
  contentType: string;
  sizeBytes: number | bigint;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  fingerprint: string;
  thumbnailStorageKey: string | null;
  createdAt: string;
}

export interface AssetLibraryFontRecord {
  storageKey: string;
  family: string;
  style: string;
  format: string;
}

export interface AssetLibraryStore {
  /** Live uploaded visuals and live user audio, newest first by `(createdAt, id)`, strictly after `after`. */
  listMedia(
    scope: BrandActorScope,
    query: { kind: AssetLibraryMediaFilter; after: { createdAt: string; id: string } | null; limit: number },
  ): Promise<AssetLibraryMediaRecord[]>;
  findMedia(scope: BrandActorScope, id: string, source: AssetLibraryMediaSource): Promise<AssetLibraryMediaRecord | null>;
  /** A live font whose face was validated. */
  findFont(scope: BrandActorScope, id: string): Promise<AssetLibraryFontRecord | null>;
  usage(scope: BrandActorScope): Promise<LibraryStorageUsage>;
  /** The Workspace's effective storage limit. */
  storageLimitBytes(scope: BrandActorScope): Promise<number>;
  /** Live fonts whose face was validated. */
  fontCount(scope: BrandActorScope): Promise<number>;
}

export interface AssetLibraryStorage {
  signedUrl(input: { key: string; expiresInSeconds: number; fileName?: string }): Promise<string>;
}

export interface AssetLibraryDependencies {
  storage: AssetLibraryStorage;
  now?: () => number;
}

const MEDIA_EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif",
  "video/mp4": "mp4", "video/quicktime": "mov",
  "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/mp4": "m4a", "audio/x-m4a": "m4a",
};

/** The download's name: the title with the extension of the stored type, so an SVG upload (stored as PNG) saves
 * as `.png`. A slash would make the header builder keep only what follows it, so it becomes a dash first. */
export function libraryDownloadFileName(title: string, extension: string): string {
  const stem = title.replace(/[\\/]+/g, "-").trim() || "download";
  return stem.toLowerCase().endsWith(`.${extension}`) ? stem : `${stem}.${extension}`;
}

/** The one mapper for the list and the read by id. */
function toRow(record: AssetLibraryMediaRecord, thumbnailUrl: string | null): AssetLibraryMediaRow {
  const audio = record.kind === "audio";
  return {
    id: record.id,
    kind: record.kind,
    animated: isAnimatedImage(record),
    title: record.title,
    contentType: record.contentType,
    sizeBytes: Number(record.sizeBytes),
    width: audio ? null : record.width,
    height: audio ? null : record.height,
    durationSec: record.durationSec,
    fingerprint: record.fingerprint,
    thumbnailUrl: audio ? null : thumbnailUrl,
    createdAt: record.createdAt,
  };
}

/**
 * The reads behind the Asset Library page and the Studio panel. They need `content.view` (the route's admission)
 * and no plan, so a downgraded Workspace still lists and downloads. Only tile pictures are signed in a list; a
 * full file is signed by `mediaAccess` and `fontAccess`.
 */
export class AssetLibraryService {
  private readonly now: () => number;
  constructor(private readonly store: AssetLibraryStore, private readonly deps: AssetLibraryDependencies) {
    this.now = deps.now ?? Date.now;
  }

  async listMedia(scope: BrandActorScope, raw: AssetLibraryMediaListQuery): Promise<AssetLibraryMediaPage> {
    const parsed = assetLibraryMediaListQuerySchema.safeParse(raw);
    if (!parsed.success) throw new AssetLibraryReadError("asset_library_query_invalid");
    const { kind, limit } = parsed.data;
    let after: { createdAt: string; id: string } | null = null;
    if (parsed.data.cursor !== undefined) {
      const cursor = decodeAssetLibraryCursor(parsed.data.cursor);
      // A cursor belongs to one Workspace and one tab: another's is refused, never read as the first page.
      if (!cursor || cursor.w !== scope.workspaceId || cursor.k !== kind) throw new AssetLibraryReadError("asset_library_query_invalid");
      after = { createdAt: cursor.t, id: cursor.i };
    }
    // One row more than the page says whether another page exists.
    const records = await this.store.listMedia(scope, { kind, after, limit: limit + 1 });
    const page = records.slice(0, limit);
    const last = page[page.length - 1];
    const items = await this.rows(page);
    return {
      items,
      nextCursor: records.length > limit && last
        ? encodeAssetLibraryCursor({ w: scope.workspaceId, k: kind, t: last.createdAt, i: last.id })
        : null,
    };
  }

  async getMedia(scope: BrandActorScope, target: AssetLibraryMediaTarget): Promise<AssetLibraryMediaRow> {
    const record = await this.requireMedia(scope, target);
    return (await this.rows([record]))[0]!;
  }

  async summary(scope: BrandActorScope): Promise<AssetLibrarySummary> {
    const [usage, fonts, limitBytes] = await Promise.all([
      this.store.usage(scope),
      this.store.fontCount(scope),
      this.store.storageLimitBytes(scope),
    ]);
    const limits = planLimits(scope.pricingTier);
    return {
      storage: { usedBytes: usage.usedBytes, reservedBytes: usage.reservedBytes, limitBytes },
      fonts: { used: fonts, limit: limits.brandFonts },
      requirement: brandPlanRequirement(scope, "brand.customFonts"),
      canManage: workspaceAllowsCapability({ role: scope.role, status: scope.status }, "brand.manage"),
    };
  }

  /** A URL for the whole file. With `download` it saves as `<title>.<extension of the stored type>`. */
  async mediaAccess(scope: BrandActorScope, input: AssetLibraryMediaTarget & { download?: boolean }): Promise<AssetLibraryAccess> {
    const record = await this.requireMedia(scope, { id: input.id, kind: input.kind });
    const extension = MEDIA_EXTENSIONS[record.contentType] ?? "bin";
    return this.access(record.storageKey, input.download ? libraryDownloadFileName(record.title, extension) : undefined);
  }

  /** A URL for a font file; always a download, named `<family> <style>.<format>`. */
  async fontAccess(scope: BrandActorScope, id: string): Promise<AssetLibraryAccess> {
    const parsed = assetLibraryMediaTargetSchema.shape.id.safeParse(id);
    const font = parsed.success ? await this.store.findFont(scope, parsed.data) : null;
    if (!font) throw new AssetLibraryReadError("asset_library_asset_not_found");
    return this.access(font.storageKey, libraryDownloadFileName(`${font.family} ${font.style}`, font.format));
  }

  private async access(key: string, fileName: string | undefined): Promise<AssetLibraryAccess> {
    const expiresAt = new Date(this.now() + ASSET_LIBRARY_ACCESS_URL_SECONDS * 1000).toISOString();
    const url = await this.deps.storage.signedUrl({ key, expiresInSeconds: ASSET_LIBRARY_ACCESS_URL_SECONDS, ...(fileName ? { fileName } : {}) });
    return { url, expiresAt };
  }

  private async requireMedia(scope: BrandActorScope, target: AssetLibraryMediaTarget): Promise<AssetLibraryMediaRecord> {
    const parsed = assetLibraryMediaTargetSchema.safeParse(target);
    const record = parsed.success ? await this.store.findMedia(scope, parsed.data.id, parsed.data.kind) : null;
    if (!record) throw new AssetLibraryReadError("asset_library_asset_not_found");
    return record;
  }

  private async rows(records: readonly AssetLibraryMediaRecord[]): Promise<AssetLibraryMediaRow[]> {
    return Promise.all(records.map(async (record) => {
      const key = record.kind === "audio" ? null : record.thumbnailStorageKey;
      const url = key ? await this.deps.storage.signedUrl({ key, expiresInSeconds: ASSET_LIBRARY_THUMBNAIL_URL_SECONDS }) : null;
      return toRow(record, url);
    }));
  }
}

type MediaRow = Omit<AssetLibraryMediaRecord, "kind"> & { kind: string };

const ISO_UTC = Prisma.raw(`'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`);

/**
 * The page, in one statement. Each table is filtered by its own owner predicate and by the tab, and by the cursor
 * (`(createdAt, id)` strictly before the last row of the previous page, a row-value comparison that Postgres
 * pushes into both branches so each can walk its `(owner, deletedAt, createdAt)` index). The rows then sort by
 * `createdAt DESC, id DESC`: two files of the same millisecond, in either table, always order the same way, so no
 * page boundary can repeat or skip one. `id` is unique across both tables, so the pair is a total order.
 * The cursor timestamp is cast to `timestamp` from a `Z` string, which Postgres reads as the same UTC wall time
 * the column holds, whatever the session time zone.
 */
export function assetLibraryMediaPageSql(
  scope: Pick<BrandActorScope, "workspaceId" | "workspaceOwnerUserId" | "isPersonalWorkspace">,
  query: { kind: AssetLibraryMediaFilter; after: { createdAt: string; id: string } | null; limit: number },
): Prisma.Sql {
  const before = query.after
    ? Prisma.sql`AND ("createdAt", "id") < (${query.after.createdAt}::timestamp, ${query.after.id}::uuid)`
    : Prisma.empty;
  const visualKind = query.kind === "audio" ? Prisma.sql`AND FALSE` : query.kind === "all" ? Prisma.empty : Prisma.sql`AND "kind"::text = ${query.kind}`;
  const audioKind = query.kind === "all" || query.kind === "audio" ? Prisma.empty : Prisma.sql`AND FALSE`;
  return Prisma.sql`SELECT "id", "kind", "storageKey", "title", "contentType", "sizeBytes", "width", "height", "durationSec", "fingerprint", "thumbnailStorageKey", "createdAtIso" AS "createdAt"
  FROM (
    SELECT "id", "kind"::text AS "kind", "storageKey", "title", "contentType", "sizeBytes"::bigint AS "sizeBytes", "width", "height", "durationSec"::double precision AS "durationSec", "fingerprint", "thumbnailStorageKey", "createdAt", to_char("createdAt", ${ISO_UTC}) AS "createdAtIso"
      FROM "VisualAsset"
     WHERE ${brandOwnerSql(scope)} AND "provenance" = 'uploaded' AND "deletedAt" IS NULL ${visualKind} ${before}
    UNION ALL
    SELECT "id", 'audio'::text AS "kind", "storageKey", "title", COALESCE("contentType", '') AS "contentType", COALESCE("sizeBytes", 0)::bigint AS "sizeBytes", NULL::int AS "width", NULL::int AS "height", "durationSec"::double precision AS "durationSec", COALESCE("fingerprint", '') AS "fingerprint", NULL::text AS "thumbnailStorageKey", "createdAt", to_char("createdAt", ${ISO_UTC}) AS "createdAtIso"
      FROM "AudioAsset"
     WHERE "workspaceId" = ${scope.workspaceId}::uuid AND "userId" IS NOT NULL AND "deletedAt" IS NULL ${audioKind} ${before}
  ) AS "media"
 ORDER BY "createdAt" DESC, "id" DESC
 LIMIT ${query.limit}`;
}

function asRecord(row: MediaRow): AssetLibraryMediaRecord {
  return { ...row, kind: row.kind as AssetLibraryMediaKind };
}

const isoOf = (date: Date) => date.toISOString();

/** The store against PostgreSQL. */
export function prismaAssetLibraryStore(database: PrismaClient): AssetLibraryStore {
  return {
    async listMedia(scope, query) {
      const rows = await database.$queryRaw<MediaRow[]>(assetLibraryMediaPageSql(scope, query));
      return rows.map(asRecord);
    },
    async findMedia(scope, id, source) {
      if (source === "audio") {
        const audio = await database.audioAsset.findFirst({ where: { id, workspaceId: scope.workspaceId, userId: { not: null }, deletedAt: null } });
        if (!audio) return null;
        return {
          id: audio.id, kind: "audio", storageKey: audio.storageKey, title: audio.title, contentType: audio.contentType ?? "",
          sizeBytes: audio.sizeBytes ?? 0, width: null, height: null, durationSec: audio.durationSec,
          fingerprint: audio.fingerprint ?? "", thumbnailStorageKey: null, createdAt: isoOf(audio.createdAt),
        };
      }
      // A generated or extracted image is not a library file, so it is never found here.
      const visual = await database.visualAsset.findFirst({ where: { id, ...brandOwnerWhere(scope), provenance: "uploaded", deletedAt: null } });
      if (!visual) return null;
      return {
        id: visual.id, kind: visual.kind, storageKey: visual.storageKey, title: visual.title, contentType: visual.contentType,
        sizeBytes: visual.sizeBytes, width: visual.width, height: visual.height, durationSec: visual.durationSec,
        fingerprint: visual.fingerprint, thumbnailStorageKey: visual.thumbnailStorageKey, createdAt: isoOf(visual.createdAt),
      };
    },
    async findFont(scope, id) {
      const font = await database.brandFont.findFirst({ where: { id, ...brandOwnerWhere(scope), deletedAt: null } });
      if (!font || !validatedFontFaceSchema.safeParse(font.face).success) return null;
      return { storageKey: font.storageKey, family: font.family, style: font.style, format: font.format };
    },
    usage: (scope) => libraryStorageUsage(database, scope),
    async storageLimitBytes(scope) {
      const limits = await readWorkspaceLimits(database, scope.workspaceId, resolvePricingTier(scope.pricingTier));
      return limits.libraryStorageBytes;
    },
    async fontCount(scope) {
      const fonts = await database.brandFont.findMany({ where: { ...brandOwnerWhere(scope), deletedAt: null }, select: { face: true } });
      return fonts.filter((font) => validatedFontFaceSchema.safeParse(font.face).success).length;
    },
  };
}

/** R2, signing the object with the download header when a name is given. */
export const r2AssetLibraryStorage: AssetLibraryStorage = {
  signedUrl: ({ key, expiresInSeconds, fileName }) => presignDownloadUrl({ key, expiresIn: expiresInSeconds, ...(fileName ? { fileName } : {}) }),
};
