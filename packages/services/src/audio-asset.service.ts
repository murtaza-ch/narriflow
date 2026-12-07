/**
 * Music/SFX library (docs/plans/vizard-parity.md "Music/SFX library").
 *
 * `AudioAsset` rows are either curated (userId null, managed by content
 * operations using packages/db/audio-library/manifest.json as the catalog) or
 * user-owned uploads (userId set, soft-deletable). Uploads and deletes go
 * through the Asset Library (`asset-upload.service.ts`,
 * `asset-library-delete.ts`); this module lists, favourites and serves
 * playback through a short-lived presigned download URL rather than a public
 * bucket.
 */
import { Prisma, type AudioAsset } from "@prisma/client";
import { parseOrigin } from "@narriflow/validators/api/origins";
import {
  listAudioAssetsQuerySchema,
  type AudioAssetKindInput,
  type AudioAssetLicenseInput,
  type ListAudioAssetsQuery,
} from "@narriflow/validators";
import { presignDownloadUrl } from "./r2-storage";
import {
  ExpectedDomainFailureError,
  type ExpectedDomainFailureCatalog,
} from "./expected-domain-failure";
import { requirePrisma } from "./require-prisma";
import { readServiceEnvironment } from "./runtime-environment";

const audioAssetFailureCatalog = {
  audio_asset_not_found: "missing",
  audio_asset_presign_failed: "unavailable",
} as const satisfies ExpectedDomainFailureCatalog<string>;

export type AudioAssetFailureCode = keyof typeof audioAssetFailureCatalog;

export class AudioAssetError extends ExpectedDomainFailureError<AudioAssetFailureCode> {
  constructor(code: AudioAssetFailureCode, message: string) {
    super({ code, kind: audioAssetFailureCatalog[code], message });
    this.name = "AudioAssetError";
  }
}

/** L3: thrown when the id doesn't resolve to a live row
 *  the caller owns — lets the route map this to a clean 404 instead of the
 *  generic 400 every other service error gets. */
export class AudioAssetNotFoundError extends ExpectedDomainFailureError<"audio_asset_not_found"> {
  constructor() {
    const code = "audio_asset_not_found" satisfies AudioAssetFailureCode;
    super({ code, kind: audioAssetFailureCatalog[code], message: "Audio asset not found" });
    this.name = "AudioAssetNotFoundError";
  }
}

/** Stable render-boundary classification for a live asset whose short-lived
 * access location could not be refreshed. The underlying storage error is
 * deliberately not exposed because provider messages may contain credentials. */
export class AudioAssetAccessError extends ExpectedDomainFailureError<"audio_asset_presign_failed"> {
  constructor() {
    const code = "audio_asset_presign_failed" satisfies AudioAssetFailureCode;
    super({ code, kind: audioAssetFailureCatalog[code], message: "Audio asset access is temporarily unavailable" });
    this.name = "AudioAssetAccessError";
  }
}

export interface AudioAssetListRow {
  id: string;
  kind: AudioAssetKindInput;
  scope: "curated" | "user";
  title: string;
  moodTags: string[];
  durationSec: number;
  favorited: boolean;
  /** Public, immutable preview URL for curated rows; null for user uploads. */
  previewUrl: string | null;
  artist: string | null;
  license: AudioAssetLicenseInput | null;
  /** Exact credit text. Null means no credit is required. */
  attribution: string | null;
}

/**
 * Origin of the public library bucket (`AUDIO_LIBRARY_PUBLIC_ORIGIN`). Missing
 * or invalid settings, or no service environment scope, yield undefined so
 * curated rows fall back to presigned access instead of failing.
 */
function libraryPublicOriginFromEnvironment(): string | undefined {
  try {
    const raw = readServiceEnvironment().AUDIO_LIBRARY_PUBLIC_ORIGIN?.trim().replace(/\/+$/, "");
    return (raw && parseOrigin(raw)) || undefined;
  } catch {
    return undefined;
  }
}

/** Curated rows belong to no user and no Workspace; only they are ever public. */
function isCuratedRow(row: Pick<AudioAsset, "userId" | "workspaceId">): boolean {
  return row.userId === null && row.workspaceId === null;
}

function publicLibraryUrl(origin: string, storageKey: string): string {
  return `${origin}/${storageKey.split("/").map(encodeURIComponent).join("/")}`;
}

type AudioWorkspaceContext = { workspaceId: string; actorUserId: string };

const CONTENT_TYPE_EXT: Record<string, string> = {
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
};

export function extensionForAudioContentType(contentType: string): string {
  return CONTENT_TYPE_EXT[contentType] ?? "bin";
}

function toListRow(row: AudioAsset, favorited = false, libraryOrigin?: string): AudioAssetListRow {
  return {
    id: row.id,
    kind: row.kind as AudioAssetKindInput,
    scope: row.userId ? "user" : "curated",
    title: row.title,
    moodTags: row.moodTags,
    durationSec: row.durationSec,
    favorited,
    previewUrl: libraryOrigin && isCuratedRow(row) ? publicLibraryUrl(libraryOrigin, row.storageKey) : null,
    artist: row.artist,
    license: row.license,
    attribution: row.attribution,
  };
}

export class AudioAssetService {
  private requirePrisma = requirePrisma;

  constructor(
    private readonly storage = { presignDownloadUrl },
    private readonly libraryOrigin: () => string | undefined = libraryPublicOriginFromEnvironment,
  ) {}

  /** Bounded metadata pages. Only playback/render resolution signs access URLs. */
  async listAssets(
    userId: string,
    query: Pick<ListAudioAssetsQuery, "kind"> & Partial<Omit<ListAudioAssetsQuery, "kind">>,
    context?: AudioWorkspaceContext,
  ): Promise<{ assets: AudioAssetListRow[]; moodTags: string[]; nextOffset: number | null }> {
    const parsed = listAudioAssetsQuerySchema.parse(query);
    const prisma = this.requirePrisma();
    const owner = context
      ? Prisma.sql`asset."workspaceId" = ${context.workspaceId}::uuid`
      : Prisma.sql`asset."userId" = ${userId}::uuid`;
    const favoriteOwner = context
      ? Prisma.sql`favorite."workspaceId" = ${context.workspaceId}::uuid`
      : Prisma.sql`favorite."userId" = ${userId}::uuid`;
    const favorite = Prisma.sql`EXISTS (
      SELECT 1 FROM "AudioAssetFavorite" favorite
      WHERE favorite."assetId" = asset.id AND ${favoriteOwner}
    )`;
    const scope = parsed.scope === "user"
      ? owner
      : parsed.scope === "curated"
        ? Prisma.sql`asset."userId" IS NULL`
        : Prisma.sql`(asset."userId" IS NULL OR ${owner})`;
    const mood = parsed.mood
      ? Prisma.sql`AND (asset."userId" IS NOT NULL OR EXISTS (
          SELECT 1 FROM unnest(asset."moodTags") tag
          WHERE strpos(lower(tag), lower(${parsed.mood})) > 0
        ))`
      : Prisma.empty;
    const search = parsed.search
      ? Prisma.sql`AND strpos(lower(concat_ws(' ', asset.title, asset.artist, array_to_string(asset."moodTags", ' '))), lower(${parsed.search})) > 0`
      : Prisma.empty;
    const [rows, tags] = await Promise.all([
      prisma.$queryRaw<(AudioAsset & { favorited: boolean })[]>(Prisma.sql`
        SELECT asset.*, ${favorite} AS favorited
        FROM "AudioAsset" asset
        WHERE asset.kind = ${parsed.kind}::"AudioAssetKind"
          AND asset."deletedAt" IS NULL
          AND ${scope}
          ${mood} ${search}
          ${parsed.favorited === undefined ? Prisma.empty : Prisma.sql`AND ${favorite} = ${parsed.favorited}`}
        ORDER BY (asset."userId" IS NOT NULL) ASC,
          CASE WHEN asset."userId" IS NULL THEN asset."sortOrder" END ASC,
          CASE WHEN asset."userId" IS NULL THEN asset.title END ASC,
          CASE WHEN asset."userId" IS NOT NULL THEN asset."createdAt" END DESC,
          asset.id ASC
        LIMIT ${parsed.limit + 1} OFFSET ${parsed.offset}
      `),
      // Aggregate facets in PostgreSQL rather than reading every catalog row. Only the first page's facets are read.
      parsed.offset > 0
        ? Promise.resolve<{ tag: string }[]>([])
        : prisma.$queryRaw<{ tag: string }[]>(Prisma.sql`
            SELECT DISTINCT unnest("moodTags") AS tag FROM "AudioAsset"
            WHERE kind = ${parsed.kind}::"AudioAssetKind" AND "userId" IS NULL AND "deletedAt" IS NULL
            ORDER BY tag
          `),
    ]);
    const origin = this.libraryOrigin();
    const assets = rows.slice(0, parsed.limit).map((row) => toListRow(row, row.favorited, origin));
    return {
      assets,
      moodTags: tags.map(({ tag }) => tag),
      nextOffset: rows.length > parsed.limit ? parsed.offset + assets.length : null,
    };
  }

  /** Persist the Saved/star state for a curated or caller-owned live asset. */
  async setFavorite(
    userId: string,
    assetId: string,
    favorited: boolean,
    context?: AudioWorkspaceContext,
  ): Promise<{ favorited: boolean }> {
    const prisma = this.requirePrisma();
    const asset = await prisma.audioAsset.findFirst({
      where: {
        id: assetId,
        deletedAt: null,
        OR: [{ userId: null }, context ? { workspaceId: context.workspaceId } : { userId }],
      },
      select: { id: true },
    });
    if (!asset) throw new AudioAssetNotFoundError();

    if (favorited) {
      if (context) {
        await prisma.audioAssetFavorite.upsert({
          where: { workspaceId_assetId: { workspaceId: context.workspaceId, assetId } },
          update: {},
          create: { userId, workspaceId: context.workspaceId, assetId },
        });
      } else {
        const existing = await prisma.audioAssetFavorite.findFirst({ where: { userId, assetId } });
        if (!existing) await prisma.audioAssetFavorite.create({ data: { userId, assetId } });
      }
    } else {
      await prisma.audioAssetFavorite.deleteMany({
        where: { assetId, ...(context ? { workspaceId: context.workspaceId } : { userId }) },
      });
    }

    return { favorited };
  }

  /**
   * `assetId` must resolve to a curated row or one owned by `userId` and not
   * soft-deleted. Returns `null` (never throws) on any mismatch so callers
   * can 404 uniformly instead of leaking which case failed.
   */
  async getPlaybackSource(
    userId: string,
    assetId: string,
    context?: AudioWorkspaceContext,
  ): Promise<{ url: string; durationSec: number; attribution: string | null } | null> {
    const prisma = this.requirePrisma();
    const row = await prisma.audioAsset.findFirst({
      where: {
        id: assetId,
        deletedAt: null,
        OR: [{ userId: null }, context ? { workspaceId: context.workspaceId } : { userId }],
      },
    });
    if (!row) return null;
    // The credit travels with the playback source, so a clip's credits never depend on list pages.
    const attribution = isCuratedRow(row) ? row.attribution : null;
    // Curated objects are public and immutable (content-addressed key): no presign.
    const origin = this.libraryOrigin();
    if (origin && isCuratedRow(row)) {
      return { url: publicLibraryUrl(origin, row.storageKey), durationSec: row.durationSec, attribution };
    }
    return {
      url: await this.storage.presignDownloadUrl({ key: row.storageKey }),
      durationSec: row.durationSec,
      attribution,
    };
  }

  /**
   * Worker-side resolution for render time, scoped to the render's owning
   * user exactly like `getPlaybackSource` above (`OR: [{ userId: null },
   * { userId: ownerUserId }]`) — M4: a render must never resolve another
   * tenant's private upload just because it captured the row's id from a
   * `studioEdits.music.blocks[].assetId`/`sfx[].assetId` value.
   *
   * M3: also filters `deletedAt: null`: a soft-deleted file resolves to
   * nothing here (its object is kept 24 hours by the cleanup hold, then
   * deleted). Callers treat a `null` return like any other resolve-miss (the
   * Clip Render Attempt logs the unavailable optional track and omits it
   * without failing the clip).
   */
  async resolveRenderSource(
    ownerUserId: string,
    assetId: string,
    workspaceId?: string | null,
  ): Promise<{ url: string; title: string; durationSec: number } | null> {
    const prisma = this.requirePrisma();
    const row = await prisma.audioAsset.findFirst({
      where: {
        id: assetId,
        deletedAt: null,
        OR: [{ userId: null, workspaceId: null }, workspaceId ? { workspaceId } : { userId: ownerUserId, workspaceId: null }],
      },
    });
    if (!row) return null;
    try {
      return {
        url: await this.storage.presignDownloadUrl({ key: row.storageKey }),
        title: row.title,
        durationSec: row.durationSec,
      };
    } catch {
      throw new AudioAssetAccessError();
    }
  }
}

export const audioAssetService = new AudioAssetService();
