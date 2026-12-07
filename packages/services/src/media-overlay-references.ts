import type { PrismaClient } from "@prisma/client";
import { isAnimatedImage, type StudioMediaOverlay, type EditorDocument } from "@narriflow/validators";
import { brandOwnerWhere, type BrandActorScope } from "./brand-ownership";
import { ExpectedDomainFailureError } from "./expected-domain-failure";
import { headObject, presignDownloadUrl } from "./r2-storage";
import { requirePrisma } from "./require-prisma";

/** A Media Overlay names a file that cannot be one: not an upload of the brand, a changed file, or a video shorter than the overlay plays. */
export class MediaOverlayReferenceError extends ExpectedDomainFailureError<"media_overlay_asset_invalid"> {
  constructor(overlayIds: readonly string[]) {
    super({
      code: "media_overlay_asset_invalid",
      kind: "unprocessable",
      message: "A media overlay uses a file that was deleted or changed. Remove it from the clip.",
      details: { overlayIds: [...overlayIds] },
    });
    this.name = "MediaOverlayReferenceError";
  }
}

/** Slack the plan allows between a video's stored duration and the media time an overlay reaches. */
const VIDEO_RANGE_SLACK_SEC = 0.001;

export interface MediaOverlayAssetRecord {
  id: string;
  kind: string;
  fingerprint: string;
  durationSec: number | null;
}

/**
 * Pure, intrinsic only. The overlays whose asset is not in `assets` (callers pass the brand owner's uploads, deleted
 * rows included: whether a file is live is the commit guard's decision), is not an image or video, has another
 * fingerprint, or, for a video, is shorter than `sourceStartSec + (endSec - startSec)`. Names every offending overlay
 * so the Studio can offer to remove them.
 */
export function assertMediaOverlayAssetReferences(overlays: readonly StudioMediaOverlay[], assets: readonly MediaOverlayAssetRecord[]): void {
  const byId = new Map(assets.map((asset) => [asset.id, asset]));
  const invalid = overlays.filter((overlay) => {
    const asset = byId.get(overlay.asset.id);
    if (!asset || (asset.kind !== "image" && asset.kind !== "video")) return true;
    if (asset.fingerprint !== overlay.asset.fingerprint) return true;
    if (asset.kind === "image") return false;
    return asset.durationSec === null || overlay.sourceStartSec + (overlay.endSec - overlay.startSec) > asset.durationSec + VIDEO_RANGE_SLACK_SEC;
  });
  if (invalid.length > 0) throw new MediaOverlayReferenceError(invalid.map((overlay) => overlay.id));
}

/**
 * The overlays of `next` a document change asks the library to vouch for: new ones, and kept ones whose file or
 * play range changed (the range check depends on both). A moved, scaled, rotated or cropped overlay is not listed,
 * so they get the intrinsic check again. Liveness is never decided here: an overlay whose file was deleted since,
 * kept or retimed, stays savable ("Missing file"); only a save that raises the file's reference count is refused, by
 * the commit guard.
 */
export function introducedMediaOverlays(current: EditorDocument, next: EditorDocument): StudioMediaOverlay[] {
  const held = new Map(current.studioEdits.mediaOverlays.map((overlay) => [overlay.id, overlay]));
  return next.studioEdits.mediaOverlays.filter((overlay) => {
    const before = held.get(overlay.id);
    return !before
      || before.asset.id !== overlay.asset.id
      || before.asset.fingerprint !== overlay.asset.fingerprint
      || before.startSec !== overlay.startSec
      || before.endSec !== overlay.endSec
      || before.sourceStartSec !== overlay.sourceStartSec;
  });
}

export interface MediaOverlayStorage {
  head(key: string): Promise<{ contentType: string | null; sizeBytes: number | null } | null>;
  accessUrl(key: string): Promise<string>;
}

const productionStorage: MediaOverlayStorage = {
  async head(key) {
    try {
      return await headObject(key);
    } catch {
      return null;
    }
  },
  accessUrl: (key) => presignDownloadUrl({ key }),
};

export interface ResolvedMediaOverlayAsset {
  id: string;
  title: string;
  provenance: "uploaded" | "generated" | "extracted_frame";
  kind: "image" | "video";
  contentType: string;
  width: number;
  height: number;
  durationSec: number | null;
  fingerprint: string;
  animated: boolean;
  /** Null when the object is gone. */
  accessUrl: string | null;
  /** The tile picture; null when the file has none or its object is gone. */
  thumbnailUrl: string | null;
  deleted: boolean;
  /** The file cannot be played: its row is deleted or its object is gone. The Studio shows "Missing file". */
  missing: boolean;
}

export function createMediaOverlayReferences(deps: { prisma: () => Pick<PrismaClient, "visualAsset">; storage: MediaOverlayStorage }) {
  const assetIds = (overlays: readonly Pick<StudioMediaOverlay, "asset">[]) => [...new Set(overlays.map((overlay) => overlay.asset.id))];
  return {
    /**
     * Every overlay's file must be an upload of the brand owner (image or video) with the stored fingerprint, and a
     * video must be long enough for the overlay's range. Fails with `media_overlay_asset_invalid` and
     * `details.overlayIds`. Intrinsic check before the commit: a deleted row still passes, because whether the file
     * is live, and whether a save introduces a dead one, is decided by the library guard inside the transaction.
     */
    async assertMediaOverlayReferences(scope: BrandActorScope, overlays: readonly StudioMediaOverlay[]): Promise<void> {
      const ids = assetIds(overlays);
      if (ids.length === 0) return;
      const rows = await deps.prisma().visualAsset.findMany({
        where: { id: { in: ids }, ...brandOwnerWhere(scope), provenance: "uploaded" },
        select: { id: true, kind: true, fingerprint: true, durationSec: true },
      });
      assertMediaOverlayAssetReferences(overlays, rows);
    },

    /** The files the overlays name, deleted rows included, with picture URLs, for the Studio and the render snapshot. */
    async resolveMediaOverlayReferences(scope: BrandActorScope, overlays: readonly Pick<StudioMediaOverlay, "asset">[]): Promise<ResolvedMediaOverlayAsset[]> {
      const ids = assetIds(overlays);
      if (ids.length === 0) return [];
      const rows = await deps.prisma().visualAsset.findMany({ where: { id: { in: ids }, ...brandOwnerWhere(scope) } });
      return Promise.all(rows.map(async (row) => {
        const exists = await deps.storage.head(row.storageKey).catch(() => null);
        const accessUrl = exists ? await deps.storage.accessUrl(row.storageKey).catch(() => null) : null;
        const thumbnailUrl = accessUrl && row.thumbnailStorageKey ? await deps.storage.accessUrl(row.thumbnailStorageKey).catch(() => null) : null;
        const kind = row.kind as "image" | "video";
        return {
          id: row.id,
          title: row.title,
          provenance: row.provenance as ResolvedMediaOverlayAsset["provenance"],
          kind,
          contentType: row.contentType,
          width: row.width,
          height: row.height,
          durationSec: row.durationSec,
          fingerprint: row.fingerprint,
          animated: isAnimatedImage({ kind, contentType: row.contentType }),
          accessUrl,
          thumbnailUrl,
          deleted: row.deletedAt !== null,
          missing: row.deletedAt !== null || accessUrl === null,
        };
      }));
    },
  };
}

export const mediaOverlayReferences = createMediaOverlayReferences({ prisma: requirePrisma, storage: productionStorage });
