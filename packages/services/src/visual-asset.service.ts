import { randomUUID } from "node:crypto";
import type { VisualAsset } from "@prisma/client";
import {
  isAnimatedImage,
  reusableAssetSoftDeleteSchema,
  resolvePricingTier,
  visualAssetFinalizeSchema,
  visualAssetUploadSchema,
  workspaceAllowsCapability,
  type SceneBlock,
  type StudioMotionGraphic,
  type StudioVisualBrollPlacement,
  type ReusableAssetSoftDeleteInput,
  type VisualAssetFinalizeInput,
  type VisualAssetUploadInput,
} from "@narriflow/validators";
import {
  assertBrandManageAllowed,
  assertBrandMutationAllowedWithAnalytics,
  assertBrandUploadsAllowed,
  BrandAccessError,
  brandOwnerStoragePrefix,
  brandOwnerWhere,
  brandUploadsAllowed,
  lockBrandOwner,
  resolveBrandOwner,
  type BrandActorScope,
} from "./brand-ownership";
import { assertKitsEditable, markKitsEdited } from "./brand-kit-eligibility";
import {
  headObject,
  isR2Configured,
  presignDownloadUrl,
  presignSingleUploadUrl,
} from "./r2-storage";
import { analyticsService } from "./analytics.service";
import { getNativeValidationService } from "./native-validation-runtime";
import { withSerializableTransaction } from "./serializable-transaction";
import {
  ExpectedDomainFailureError,
  type ExpectedDomainFailureCatalog,
  type ExpectedDomainFailureDetails,
} from "./expected-domain-failure";
import { requirePrisma } from "./require-prisma";


export interface VisualMediaProbe {
  kind: "image" | "video";
  contentType:
    | "image/png"
    | "image/jpeg"
    | "image/webp"
    | "video/mp4"
    | "video/quicktime";
  width: number;
  height: number;
  durationSec: number | null;
}

export interface VisualAssetStorage {
  presign(input: { key: string; contentType: string }): Promise<string>;
  head(key: string): Promise<{ contentType: string | null; sizeBytes: number | null } | null>;
  accessUrl(key: string): Promise<string>;
}

const visualAssetIntegrityFailureCatalog = {
  scene_visual_asset_invalid: "unprocessable",
  scene_visual_asset_range_invalid: "unprocessable",
  visual_asset_fingerprint_mismatch: "unprocessable",
	visual_asset_in_use: "conflict",
  visual_asset_key_forbidden: "forbidden",
  visual_asset_kind_mismatch: "unprocessable",
  visual_asset_mime_mismatch: "unprocessable",
  visual_asset_not_found: "missing",
  visual_asset_not_generated: "unprocessable",
  visual_asset_object_missing: "missing",
  visual_asset_probe_failed: "unavailable",
  visual_asset_replacement_invalid: "unprocessable",
  visual_asset_size_mismatch: "unprocessable",
	visual_asset_storage_unavailable: "unavailable",
  visual_broll_asset_invalid: "unprocessable",
  motion_graphic_image_invalid: "unprocessable",
} as const satisfies ExpectedDomainFailureCatalog<string>;

type VisualAssetIntegrityFailureCode = keyof typeof visualAssetIntegrityFailureCatalog;

export class VisualAssetIntegrityError extends ExpectedDomainFailureError<VisualAssetIntegrityFailureCode> {
  constructor(code: VisualAssetIntegrityFailureCode, details?: ExpectedDomainFailureDetails) {
    super({ code, kind: visualAssetIntegrityFailureCatalog[code], message: "The selected visual asset could not be verified", details });
    this.name = "VisualAssetIntegrityError";
  }
}

/** What holds a visual asset: live clips and live Scene templates. A brand's library does not. */
export type VisualAssetUsage = {
  clips: readonly string[];
  sceneTemplates: readonly string[];
};

const USAGE_NAMES_SHOWN = 3;

/** "A, B, C and 2 more" - enough to find the place, short enough to read. */
function namesWithMore(names: readonly string[]) {
  const shown = names.slice(0, USAGE_NAMES_SHOWN).map((name) => name.length > 40 ? `${name.slice(0, 39)}…` : name).join(", ");
  const rest = names.length - USAGE_NAMES_SHOWN;
  return rest > 0 ? `${shown} and ${rest} more` : shown;
}

/** Where the asset is used, as one readable line: "clips A, B and 2 more; scene template Hero". */
export function describeVisualAssetUsage(usage: VisualAssetUsage): string {
  return [
    usage.clips.length > 0 ? `${usage.clips.length === 1 ? "clip" : "clips"} ${namesWithMore(usage.clips)}` : null,
    usage.sceneTemplates.length > 0 ? `${usage.sceneTemplates.length === 1 ? "scene template" : "scene templates"} ${namesWithMore(usage.sceneTemplates)}` : null,
  ].filter((part): part is string => part !== null).join("; ");
}

export class VisualAssetReferenceError extends ExpectedDomainFailureError<"visual_asset_in_use"> {
  constructor(usage: VisualAssetUsage) {
    super({
      code: "visual_asset_in_use",
      kind: visualAssetIntegrityFailureCatalog.visual_asset_in_use,
      message:
        "Remove this asset from every Clip and Scene template before deleting it",
      details: { usedIn: describeVisualAssetUsage(usage) },
    });
    this.name = "VisualAssetReferenceError";
  }
}

type SceneVisualAssetRecord = {
	id: string;
	kind: "image" | "video";
	fingerprint: string;
	durationSec: number | null;
	/** Present when the caller selected it; an animated image (a stored GIF) cannot be drawn where B-roll and graphics are. */
	contentType?: string;
};

/** A stored GIF is always animated (a still GIF is stored as PNG), and only Media Overlays can play one. */
const cannotDrawAnimation = (asset: SceneVisualAssetRecord) => isAnimatedImage({ kind: asset.kind, contentType: asset.contentType ?? "" });

export function assertSceneVisualAssetReferences(
	scenes: readonly SceneBlock[],
	assets: readonly SceneVisualAssetRecord[],
): void {
	const byId = new Map(assets.map((asset) => [asset.id, asset]));
	for (const scene of scenes) {
		if (scene.content.kind !== "image" && scene.content.kind !== "video") continue;
		const asset = byId.get(scene.content.asset.id);
		if (
			!asset ||
			asset.kind !== scene.content.kind ||
			asset.fingerprint !== scene.content.asset.fingerprint
		) {
			throw new VisualAssetIntegrityError("scene_visual_asset_invalid");
		}
		if (
			scene.content.kind === "video" &&
			(asset.durationSec === null || scene.content.sourceEndSec > asset.durationSec + 0.001)
		) {
			throw new VisualAssetIntegrityError("scene_visual_asset_range_invalid");
		}
	}
}

export function assertVisualBrollAssetReferences(
  placements: readonly StudioVisualBrollPlacement[],
  assets: readonly SceneVisualAssetRecord[],
): void {
  const byId = new Map(assets.map((asset) => [asset.id, asset]));
  // Name every unusable placement so the Studio can offer to remove them.
  const placementIds = placements
    .filter((placement) => {
      const asset = byId.get(placement.asset.id);
      return !asset || asset.kind !== "image" || cannotDrawAnimation(asset) || asset.fingerprint !== placement.asset.fingerprint;
    })
    .map((placement) => placement.id);
  if (placementIds.length > 0) {
    throw new VisualAssetIntegrityError("visual_broll_asset_invalid", { placementIds });
  }
}

/**
 * Every upload in a Motion Graphic image slot must be a live image of the brand with the stored
 * fingerprint. The failure names the graphics holding an unusable one, so the Studio can say where.
 */
export function assertMotionGraphicImageAssetReferences(
  graphics: readonly Pick<StudioMotionGraphic, "id" | "images">[],
  assets: readonly SceneVisualAssetRecord[],
): void {
  const byId = new Map(assets.map((asset) => [asset.id, asset]));
  const graphicIds = graphics
    .filter((graphic) => Object.values(graphic.images).some((reference) => {
      const asset = byId.get(reference.id);
      return !asset || asset.kind !== "image" || cannotDrawAnimation(asset) || asset.fingerprint !== reference.fingerprint;
    }))
    .map((graphic) => graphic.id);
  if (graphicIds.length > 0) {
    throw new VisualAssetIntegrityError("motion_graphic_image_invalid", { graphicIds });
  }
}

/** The visual asset ids the document's Motion Graphic image slots hold. */
export function motionGraphicImageAssetIds(graphics: readonly Pick<StudioMotionGraphic, "images">[]): string[] {
  return [...new Set(graphics.flatMap((graphic) => Object.values(graphic.images).map((reference) => reference.id)))];
}

export function visualAssetKindForContentType(contentType: string): "image" | "video" {
  return contentType.startsWith("image/") ? "image" : "video";
}

export function assertFinalizedVisualObject(
  declared: { contentType: string; sizeBytes: number },
  object: { contentType: string | null; sizeBytes: number | null } | null,
  probe: VisualMediaProbe | null,
): asserts probe is VisualMediaProbe {
  if (!object) throw new VisualAssetIntegrityError("visual_asset_object_missing");
  if (object.contentType !== declared.contentType) throw new VisualAssetIntegrityError("visual_asset_mime_mismatch");
  if (object.sizeBytes !== declared.sizeBytes) throw new VisualAssetIntegrityError("visual_asset_size_mismatch");
  if (!probe || probe.width <= 0 || probe.height <= 0) throw new VisualAssetIntegrityError("visual_asset_probe_failed");
  if (probe.contentType !== declared.contentType) throw new VisualAssetIntegrityError("visual_asset_mime_mismatch");
  if (probe.kind !== visualAssetKindForContentType(declared.contentType)) throw new VisualAssetIntegrityError("visual_asset_kind_mismatch");
}

function extensionForVisual(contentType: string) {
  return ({
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
    "video/mp4": "mp4",
    "video/quicktime": "mov",
  } as Record<string, string>)[contentType] ?? "bin";
}

const productionStorage: VisualAssetStorage = {
  async presign({ key, contentType }) {
    return presignSingleUploadUrl({ key, contentType });
  },
  async head(key) {
    try {
      return await headObject(key);
    } catch {
      return null;
    }
  },
  async accessUrl(key) {
    return presignDownloadUrl({ key });
  },
};


function toRow(asset: VisualAsset, accessUrl: string | null, replayed = false) {
  return {
    id: asset.id,
    title: asset.title,
    kind: asset.kind as "image" | "video",
    contentType: asset.contentType,
    sizeBytes: Number(asset.sizeBytes),
    width: asset.width,
    height: asset.height,
    durationSec: asset.durationSec,
    fingerprint: asset.fingerprint,
    provenance: asset.provenance as "uploaded" | "generated" | "extracted_frame",
    accessUrl,
    replayed,
    createdAt: asset.createdAt.toISOString(),
  };
}

export class VisualAssetService {
  private requirePrisma = requirePrisma;
  constructor(private readonly storage: VisualAssetStorage = productionStorage) {}

  async presignUpload(scope: BrandActorScope, input: VisualAssetUploadInput) {
    await assertBrandMutationAllowedWithAnalytics(scope, "brand.customFonts", "profile");
    const parsed = visualAssetUploadSchema.parse(input);
    if (!isR2Configured()) {
      throw new VisualAssetIntegrityError("visual_asset_storage_unavailable");
    }
    const key = `${brandOwnerStoragePrefix(scope, "visual-assets")}${randomUUID()}.${extensionForVisual(parsed.contentType)}`;
    return { key, contentType: parsed.contentType, uploadUrl: await this.storage.presign({ key, contentType: parsed.contentType }) };
  }

  async finalizeUpload(scope: BrandActorScope, input: VisualAssetFinalizeInput) {
    // The upload entitlement is checked by native validation after it resolves a replay, so a retry of an
    // accepted upload answers with its job even after a downgrade.
    assertBrandManageAllowed(scope);
    const parsed = visualAssetFinalizeSchema.parse(input);
    if (!parsed.key.startsWith(brandOwnerStoragePrefix(scope, "visual-assets"))) throw new VisualAssetIntegrityError("visual_asset_key_forbidden");
    return getNativeValidationService().admit(scope, { kind: "visual", ...parsed });
  }

  async list(scope: BrandActorScope) {
    const prisma = this.requirePrisma();
    const rows = await prisma.visualAsset.findMany({ where: { ...brandOwnerWhere(scope), deletedAt: null }, orderBy: { createdAt: "desc" } });
    return Promise.all(rows.map(async (row) => toRow(row, await this.storage.accessUrl(row.storageKey))));
  }

	async assertSceneReferences(scope: BrandActorScope, scenes: readonly SceneBlock[]) {
		return this.assertSceneReferencesWithPolicy(scope, scenes, false);
	}

	async assertSceneReferencesWithPolicy(
		scope: BrandActorScope,
		scenes: readonly SceneBlock[],
		allowDeleted: boolean,
	) {
		const assetIds = [...new Set(scenes.flatMap((scene) =>
			scene.content.kind === "image" || scene.content.kind === "video"
				? [scene.content.asset.id]
				: [],
		))];
		if (assetIds.length === 0) return;
		const assets = await this.requirePrisma().visualAsset.findMany({
			where: { id: { in: assetIds }, ...brandOwnerWhere(scope), ...(allowDeleted ? {} : { deletedAt: null }) },
			select: { id: true, kind: true, fingerprint: true, durationSec: true },
		});
		assertSceneVisualAssetReferences(
			scenes,
			assets.map((asset) => ({ ...asset, kind: asset.kind as "image" | "video" })),
		);
	}

	async resolveSceneReferences(scope: BrandActorScope, scenes: readonly SceneBlock[]) {
		const assetIds = [...new Set(scenes.flatMap((scene) =>
			scene.content.kind === "image" || scene.content.kind === "video"
				? [scene.content.asset.id]
				: [],
		))];
		if (assetIds.length === 0) return [];
		const rows = await this.requirePrisma().visualAsset.findMany({
			where: { id: { in: assetIds }, ...brandOwnerWhere(scope) },
		});
		return Promise.all(rows.map(async (row) => {
			const exists = await this.storage.head(row.storageKey).catch(() => null);
			const accessUrl = exists ? await this.storage.accessUrl(row.storageKey).catch(() => null) : null;
			return { ...toRow(row, accessUrl), missing: accessUrl === null, insertable: false as const };
		}));
	}

  /**
   * Refuses a selection of uploads the plan does not allow: a document change that newly selects an
   * uploaded image or video (scene media, B-roll, a graphic image, a Media Overlay), user-uploaded audio
   * (a Music Block or sound effect) or a custom font. Generated and extracted images and curated audio are not
   * uploads. Audio of another Workspace is not looked at here: the library guard refuses it as missing. Selection
   * only: reading or rendering a reference that exists never calls this.
   */
  async assertUploadSelection(scope: BrandActorScope, selection: { assetIds: readonly string[]; audioIds: readonly string[]; fontCount: number }) {
    if (brandUploadsAllowed(scope)) return;
    if (selection.fontCount > 0) assertBrandUploadsAllowed(scope);
    if (selection.assetIds.length > 0) {
      const uploaded = await this.requirePrisma().visualAsset.findFirst({
        where: { id: { in: [...selection.assetIds] }, ...brandOwnerWhere(scope), provenance: "uploaded" },
        select: { id: true },
      });
      if (uploaded) assertBrandUploadsAllowed(scope);
    }
    if (selection.audioIds.length > 0) {
      const userAudio = await this.requirePrisma().audioAsset.findFirst({
        where: { id: { in: [...selection.audioIds] }, workspaceId: scope.workspaceId, userId: { not: null } },
        select: { id: true },
      });
      if (userAudio) assertBrandUploadsAllowed(scope);
    }
  }

  /**
   * Shape only: every placement names an image of the brand (not an animated one) with the stored fingerprint. A
   * deleted row passes: whether a file is live is decided inside the commit by the library guard, which refuses only
   * a file the save introduces, so a document that keeps a deleted placement still saves.
   */
  async assertVisualBrollReferences(
    scope: BrandActorScope,
    placements: readonly StudioVisualBrollPlacement[],
  ) {
    const assetIds = [...new Set(placements.map((placement) => placement.asset.id))];
    if (assetIds.length === 0) return;
    const assets = await this.requirePrisma().visualAsset.findMany({
      where: { id: { in: assetIds }, ...brandOwnerWhere(scope) },
      select: { id: true, kind: true, fingerprint: true, durationSec: true, contentType: true },
    });
    assertVisualBrollAssetReferences(
      placements,
      assets.map((asset) => ({ ...asset, kind: asset.kind as "image" | "video" })),
    );
  }

  /** Motion Graphic image uploads must be images of the brand (like visual B-roll); shape only, liveness is the commit guard's. */
  async assertMotionGraphicImageReferences(
    scope: BrandActorScope,
    graphics: readonly Pick<StudioMotionGraphic, "id" | "images">[],
  ) {
    const assetIds = motionGraphicImageAssetIds(graphics);
    if (assetIds.length === 0) return;
    const assets = await this.requirePrisma().visualAsset.findMany({
      where: { id: { in: assetIds }, ...brandOwnerWhere(scope) },
      select: { id: true, kind: true, fingerprint: true, durationSec: true, contentType: true },
    });
    assertMotionGraphicImageAssetReferences(
      graphics,
      assets.map((asset) => ({ ...asset, kind: asset.kind as "image" | "video" })),
    );
  }

  /** The Motion Graphic image uploads a document holds, with picture URLs (deleted ones too: the document keeps them). */
  async resolveMotionGraphicImageReferences(
    scope: BrandActorScope,
    graphics: readonly Pick<StudioMotionGraphic, "images">[],
  ) {
    return this.resolveRetainedVisualAssets(scope, motionGraphicImageAssetIds(graphics));
  }

  async resolveVisualBrollReferences(
    scope: BrandActorScope,
    placements: readonly StudioVisualBrollPlacement[],
  ) {
    return this.resolveRetainedVisualAssets(scope, [...new Set(placements.map((placement) => placement.asset.id))]);
  }

  private async resolveRetainedVisualAssets(scope: BrandActorScope, assetIds: readonly string[]) {
    if (assetIds.length === 0) return [];
    const rows = await this.requirePrisma().visualAsset.findMany({
      where: { id: { in: [...assetIds] }, ...brandOwnerWhere(scope) },
    });
    return Promise.all(rows.map(async (row) => {
      const exists = await this.storage.head(row.storageKey).catch(() => null);
      const accessUrl = exists ? await this.storage.accessUrl(row.storageKey).catch(() => null) : null;
      return { ...toRow(row, accessUrl), missing: accessUrl === null, insertable: false as const };
    }));
  }

  async recordGeneratedInsertionsBestEffort(
    scope: BrandActorScope,
    projectId: string,
    assetIds: readonly string[],
  ) {
    if (assetIds.length === 0) return;
    try {
      const jobs = await this.requirePrisma().generatedMediaJob.findMany({
        where: {
          workspaceId: scope.workspaceId,
          resultAssetId: { in: [...new Set(assetIds)] },
          status: "completed",
        },
        select: { id: true, resultAssetId: true, aspectRatio: true },
      });
      await this.requirePrisma().generatedMediaJob.updateMany({
        where: { id: { in: jobs.map((job) => job.id) }, insertedAt: null },
        data: { insertedAt: new Date() },
      });
      await Promise.all(jobs.map((job) => analyticsService.recordBrandProgramEventBestEffort({
        type: "generated_asset_inserted",
        workspaceId: scope.workspaceId,
        actorUserId: scope.actorUserId,
        projectId,
        metadata: {
          generatedMediaJobId: job.id,
          assetId: job.resultAssetId ?? undefined,
          assetKind: "image",
          aspectRatio: job.aspectRatio as "9:16" | "16:9" | "1:1",
          planTier: resolvePricingTier(scope.pricingTier),
          outcome: "succeeded",
        },
      })));
    } catch {
      console.warn(JSON.stringify({
        level: "warn",
        message: "generated_asset_insertion_analytics_failed",
        workspaceId: scope.workspaceId,
        projectId,
      }));
    }
  }

  async softDelete(scope: BrandActorScope, id: string, input: ReusableAssetSoftDeleteInput) {
    assertBrandManageAllowed(scope);
    return this.softDeleteOwned(scope, id, input, false);
  }

  async softDeleteGenerated(scope: BrandActorScope, id: string, input: ReusableAssetSoftDeleteInput) {
    if (!workspaceAllowsCapability({ role: scope.role, status: scope.status }, "content.edit")) {
      throw new BrandAccessError("brand_forbidden");
    }
    return this.softDeleteOwned(scope, id, input, true);
  }

  private async softDeleteOwned(
    scope: BrandActorScope,
    id: string,
    input: ReusableAssetSoftDeleteInput,
    generatedOnly: boolean,
  ) {
    const parsed = reusableAssetSoftDeleteSchema.parse(input);
    const prisma = this.requirePrisma();
    await withSerializableTransaction(prisma, async (tx) => {
      // A replacement writes kits: the owner lock comes first, before any asset or kit row, as in every kit writer.
      if (parsed.replacementId) await lockBrandOwner(tx, "brand-profiles", resolveBrandOwner(scope));
      // Lock the asset and its replacement, in id order, before reading memberships. An
      // attach holds a share lock on its asset while it writes the membership, so it either
      // finishes first (and this serializable transaction retries if it missed the row) or
      // waits and then finds the asset deleted.
      const lockIds = [...new Set([id, ...(parsed.replacementId ? [parsed.replacementId] : [])])].sort();
      await tx.$queryRaw`SELECT "id" FROM "VisualAsset" WHERE "id" = ANY(${lockIds}::uuid[]) ORDER BY "id" FOR UPDATE`;
      const asset = await tx.visualAsset.findFirst({
        where: { id, ...brandOwnerWhere(scope), deletedAt: null },
        include: {
          profiles: { select: { id: true, profileId: true, profile: { select: { deletedAt: true } } } },
          sceneTemplates: { where: { deletedAt: null, profile: { deletedAt: null } }, select: { id: true, name: true } },
        },
      });
      if (!asset) throw new VisualAssetIntegrityError("visual_asset_not_found");
      if (generatedOnly && asset.provenance !== "generated") {
        throw new VisualAssetIntegrityError("visual_asset_not_generated");
      }
      // A Project holds the asset until its purge starts. An expired Project is
      // hidden but intact, and a paid plan can still bring it back before then,
      // so its clips keep holding the asset.
      const clips = await tx.$queryRaw<Array<{ title: string | null }>>`
        SELECT c.title FROM "Clip" c JOIN "Project" p ON p.id = c."projectId"
        WHERE p."workspaceId" = ${scope.workspaceId}::uuid AND p."purgeStartedAt" IS NULL AND (
          c."studioEdits" @> jsonb_build_object('visualBroll', jsonb_build_array(jsonb_build_object('asset', jsonb_build_object('id', ${id}::text))))
          OR jsonb_path_exists(c."studioEdits", '$.motionGraphics[*].images.* ? (@.id == $id)', jsonb_build_object('id', ${id}::text))
          OR c."sceneBlocks" @> jsonb_build_array(jsonb_build_object('content', jsonb_build_object('asset', jsonb_build_object('id', ${id}::text)))))`;
      // Clips and Scene templates hold the asset. A brand's library only lists it:
      // deleting removes it there too (or moves it to the replacement).
      const usage: VisualAssetUsage = {
        clips: clips.map((clip) => clip.title?.trim() || "Untitled clip"),
        sceneTemplates: asset.sceneTemplates.map((template) => template.name),
      };
      if (usage.clips.length + usage.sceneTemplates.length > 0) {
        throw new VisualAssetReferenceError(usage);
      }
      const replacement = parsed.replacementId
        ? await tx.visualAsset.findFirst({ where: { id: parsed.replacementId, ...brandOwnerWhere(scope), deletedAt: null, kind: asset.kind }, select: { id: true, provenance: true } })
        : null;
      if (parsed.replacementId && !replacement) throw new VisualAssetIntegrityError("visual_asset_replacement_invalid");
      // The replacement edits every live kit holding the asset and selects the replacement for them: the
      // whole replacement is refused when one of those kits is locked or it newly selects an upload the plan does not allow.
      let kitIds: string[] = [];
      const liveKitIds = asset.profiles.filter((membership) => !membership.profile.deletedAt).map((membership) => membership.profileId);
      if (replacement && liveKitIds.length > 0) {
        if (replacement.provenance === "uploaded" && !brandUploadsAllowed(scope)) assertBrandUploadsAllowed(scope);
        kitIds = await assertKitsEditable(tx, scope, liveKitIds);
      }
      if (replacement) {
        for (const membership of asset.profiles) {
          const existing = await tx.brandProfileAsset.findUnique({ where: { profileId_assetId: { profileId: membership.profileId, assetId: replacement.id } }, select: { id: true } });
          if (existing) await tx.brandProfileAsset.delete({ where: { id: membership.id } });
          else await tx.brandProfileAsset.update({ where: { id: membership.id }, data: { assetId: replacement.id } });
        }
        await markKitsEdited(tx, kitIds);
      } else if (asset.profiles.length > 0) {
        await tx.brandProfileAsset.deleteMany({ where: { assetId: asset.id } });
      }
      await tx.visualAsset.update({ where: { id }, data: { deletedAt: new Date() } });
    });
  }
}

export const visualAssetService = new VisualAssetService();
