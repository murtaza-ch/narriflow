import { BrandFontIntegrityError, assertSceneBrandFontReferences, } from "./brand-font-contract";
export { BrandFontIntegrityError, assertSceneBrandFontReferences, type ParsedBrandFont } from "./brand-font-contract";
import type { BrandFont, Prisma } from "@prisma/client";
import {
  reusableAssetSoftDeleteSchema,
  type ReusableAssetSoftDeleteInput,
  type CaptionFontFace,
  type SceneBlock,
} from "@narriflow/validators";
import {
  assertBrandManageAllowed,
  assertBrandMutationAllowedWithAnalytics,
  assertBrandUploadsAllowed,
  brandOwnerWhere,
  lockBrandOwner,
  resolveBrandOwner,
  type BrandActorScope,
} from "./brand-ownership";
import { assertKitsEditable, markKitsEdited } from "./brand-kit-eligibility";
import { headObject, presignDownloadUrl } from "./r2-storage";
import { validatedFontFaceSchema } from "@narriflow/validators/native-validation";
import { withSerializableTransaction } from "./serializable-transaction";
import { requirePrisma } from "./require-prisma";
import { ExpectedDomainFailureError } from "./expected-domain-failure";

function toRow(font: BrandFont, accessUrl: string | null, replayed = false, face: CaptionFontFace | null = null) {
  return {
    id: font.id,
    family: font.family,
    style: font.style,
    weight: font.weight,
    format: font.format as "ttf" | "otf" | "woff2",
    sizeBytes: Number(font.sizeBytes),
    fingerprint: font.fingerprint,
    accessUrl,
    face,
    replayed,
    createdAt: font.createdAt.toISOString(),
  };
}

/** A Scene Template of a kit: the kit id is where it is edited. */
export type FontSceneTemplateUse = { id: string; name: string; brandKitId: string };

/** A Brand Template (a look). Its kit is null when it belongs to none; the look's own page opens it then. */
export type FontBrandTemplateUse = { id: string; name: string; brandKitId: string | null };

export interface FontUsage {
  brandKits: Array<{ id: string; name: string }>;
  sceneTemplates: FontSceneTemplateUse[];
  brandTemplates: FontBrandTemplateUse[];
}

/** A Scene Template or Brand Template uses the font: the delete is refused until the template is changed (plan D7). */
export class BrandFontTemplateReferenceError extends ExpectedDomainFailureError<"brand_font_in_use"> {
  constructor(usage: Pick<FontUsage, "sceneTemplates" | "brandTemplates">) {
    super({
      code: "brand_font_in_use",
      kind: "conflict",
      message: "This font is used by a template. Change the font there first.",
      details: { sceneTemplates: usage.sceneTemplates, brandTemplates: usage.brandTemplates },
    });
    this.name = "BrandFontTemplateReferenceError";
  }
}

/**
 * The templates that use a font, by id, name and kit: live Scene Templates of the owner's live kits
 * (`definition.content.fontAsset.id`) and live Brand Templates of the Workspace (`captionPreset.fontAsset.id`,
 * `title.style.fontAsset.id`).
 */
async function templateFontUsage(
  db: Pick<Prisma.TransactionClient, "sceneTemplate" | "brandTemplate">,
  scope: BrandActorScope,
  fontId: string,
): Promise<Pick<FontUsage, "sceneTemplates" | "brandTemplates">> {
  const sceneTemplates = await db.sceneTemplate.findMany({
    where: {
      deletedAt: null,
      profile: { ...brandOwnerWhere(scope), deletedAt: null },
      definition: { path: ["content", "fontAsset", "id"], equals: fontId },
    },
    select: { id: true, name: true, profileId: true },
    orderBy: { name: "asc" },
  });
  const brandTemplates = await db.brandTemplate.findMany({
    where: {
      deletedAt: null,
      workspaceId: scope.workspaceId,
      OR: [
        { captionPreset: { path: ["fontAsset", "id"], equals: fontId } },
        { title: { path: ["style", "fontAsset", "id"], equals: fontId } },
      ],
    },
    select: { id: true, name: true, profileMembership: { select: { profileId: true } } },
    orderBy: { name: "asc" },
  });
  return {
    sceneTemplates: sceneTemplates.map((template) => ({ id: template.id, name: template.name, brandKitId: template.profileId })),
    brandTemplates: brandTemplates.map((template) => ({ id: template.id, name: template.name, brandKitId: template.profileMembership?.profileId ?? null })),
  };
}

export class BrandFontService {
  private requirePrisma = requirePrisma;
  constructor(private readonly storage = { headObject, presignDownloadUrl }) {}

  /**
   * A font as pickers and documents read it. `verifyObject` adds a `HEAD` before signing: retained references, bounded
   * by one document, keep it; the list skips it, so its cost never grows with a storage round trip per font. A listed
   * font whose object is really gone fails to load in the browser and falls back like any unloaded font.
   */
  private async row(font: BrandFont, options: { verifyObject: boolean }) {
    try {
      const face = validatedFontFaceSchema.safeParse(font.face);
      if (!face.success) return { ...toRow(font, null), missing: true };
      if (options.verifyObject) await this.storage.headObject(font.storageKey);
      return { ...toRow(font, await this.storage.presignDownloadUrl({ key: font.storageKey }), false, face.data), missing: false };
    } catch {
      return { ...toRow(font, null), missing: true };
    }
  }

  /** Deleted uploads remain resolvable by existing documents; new pickers use list(). */
  async resolveReferences(scope: BrandActorScope, references: readonly { id: string; fingerprint: string }[]) {
    if (!references.length) return [];
    const rows = await this.requirePrisma().brandFont.findMany({ where: {
      ...brandOwnerWhere(scope), id: { in: [...new Set(references.map((ref) => ref.id))] },
    } });
    return Promise.all(rows.filter(font => validatedFontFaceSchema.safeParse(font.face).success).filter((font) => references.some((ref) => ref.id === font.id && ref.fingerprint === font.fingerprint)).map((font) => this.row(font, { verifyObject: true })));
  }

  async assertSelection(scope: BrandActorScope, reference: { id: string; fingerprint: string } | null | undefined) {
    if (!reference) return;
    await assertBrandMutationAllowedWithAnalytics(scope, "brand.customFonts", "font");
    const font = await this.requirePrisma().brandFont.findFirst({ where: {
      ...brandOwnerWhere(scope), id: reference.id, fingerprint: reference.fingerprint, deletedAt: null,
    }, select: { id: true, face: true } });
    if (!font || !validatedFontFaceSchema.safeParse(font.face).success) throw new BrandFontIntegrityError("brand_font_not_found");
  }

  async list(scope: BrandActorScope) {
    const prisma = this.requirePrisma();
    const rows = await prisma.brandFont.findMany({ where: { ...brandOwnerWhere(scope), deletedAt: null }, orderBy: { createdAt: "desc" } });
    return Promise.all(rows.filter(row => validatedFontFaceSchema.safeParse(row.face).success).map((row) => this.row(row, { verifyObject: false })));
  }

	async resolveSceneReferences(scope: BrandActorScope, scenes: readonly SceneBlock[]) {
		const fontIds = [...new Set(scenes.flatMap((scene) =>
			scene.content.kind === "text" && scene.content.fontAsset
				? [scene.content.fontAsset.id]
				: [],
		))];
		if (fontIds.length === 0) return [];
		const rows = await this.requirePrisma().brandFont.findMany({
			where: { id: { in: fontIds }, ...brandOwnerWhere(scope) },
		});
		return Promise.all(rows.map(async (font) => {
			let accessUrl: string | null = null;
			try {
				if (!validatedFontFaceSchema.safeParse(font.face).success) throw new BrandFontIntegrityError("brand_font_not_found");
				await headObject(font.storageKey);
				accessUrl = await presignDownloadUrl({ key: font.storageKey });
			} catch {
				accessUrl = null;
			}
			return { id: font.id, family: font.family, style: font.style, weight: font.weight, fingerprint: font.fingerprint, accessUrl, missing: accessUrl === null, insertable: false as const };
		}));
	}

	async assertSceneReferences(
		scope: BrandActorScope,
		projectId: string,
		scenes: readonly SceneBlock[],
		options: { allowDeleted: boolean; requireActiveProfile: boolean },
	) {
		const fontIds = [...new Set(scenes.flatMap((scene) =>
			scene.content.kind === "text" && scene.content.fontAsset
				? [scene.content.fontAsset.id]
				: [],
		))];
		if (fontIds.length === 0) return;
		const project = options.requireActiveProfile
			? await this.requirePrisma().project.findFirst({
				where: { id: projectId, workspaceId: scope.workspaceId },
				select: { brandProfileId: true },
			})
			: null;
		if (options.requireActiveProfile && !project?.brandProfileId) {
			throw new BrandFontIntegrityError("scene_brand_font_profile_invalid");
		}
		const fonts = await this.requirePrisma().brandFont.findMany({
			where: {
				id: { in: fontIds },
				...brandOwnerWhere(scope),
				...(options.allowDeleted ? {} : { deletedAt: null }),
				...(project?.brandProfileId ? { profiles: { some: { profileId: project.brandProfileId } } } : {}),
			},
			select: { id: true, family: true, fingerprint: true, face: true },
		});
		assertSceneBrandFontReferences(scenes, fonts.filter(font => validatedFontFaceSchema.safeParse(font.face).success));
	}

  /** Where a font is used, by id and name, for the delete dialog. Reads only. */
  async fontUsage(scope: BrandActorScope, fontId: string): Promise<FontUsage> {
    const prisma = this.requirePrisma();
    const [brandKits, templates] = await Promise.all([
      prisma.brandProfile.findMany({
        where: { ...brandOwnerWhere(scope), deletedAt: null, fonts: { some: { fontId } } },
        select: { id: true, name: true },
        orderBy: { name: "asc" },
      }),
      templateFontUsage(prisma, scope, fontId),
    ]);
    return { brandKits, ...templates };
  }

  async softDelete(scope: BrandActorScope, id: string, input: ReusableAssetSoftDeleteInput) {
    assertBrandManageAllowed(scope);
    const parsed = reusableAssetSoftDeleteSchema.parse(input);
    if (parsed.replacementId === id) throw new BrandFontIntegrityError("brand_font_replacement_invalid");
    const prisma = this.requirePrisma();
    await withSerializableTransaction(prisma, async (tx) => {
      // The delete may write kits (it moves or removes their use of the font): the owner lock comes before any kit
      // row, as in every kit writer.
      await lockBrandOwner(tx, "brand-profiles", resolveBrandOwner(scope));
      // Only live profiles hold a font in use; a deleted profile never blocks cleanup.
      const font = await tx.brandFont.findFirst({ where: { id, ...brandOwnerWhere(scope), deletedAt: null }, include: { profiles: { where: { profile: { deletedAt: null } }, select: { id: true, profileId: true } } } });
      if (!font) throw new BrandFontIntegrityError("brand_font_not_found");
      const templates = await templateFontUsage(tx, scope, id);
      if (templates.sceneTemplates.length > 0 || templates.brandTemplates.length > 0) throw new BrandFontTemplateReferenceError(templates);
      const replacement = parsed.replacementId
        ? await tx.brandFont.findFirst({ where: { id: parsed.replacementId, ...brandOwnerWhere(scope), deletedAt: null }, select: { id: true, face: true } })
        : null;
      if (parsed.replacementId && (!replacement || !validatedFontFaceSchema.safeParse(replacement.face).success)) throw new BrandFontIntegrityError("brand_font_replacement_invalid");
      if (font.profiles.length > 0) {
        // A replacement edits every live kit holding the font and selects an upload for it: refused whole when one of
        // those kits is locked or the plan has no uploads. Without one, the font leaves its kits and that role falls
        // back to the default font. That is cleanup, not a kit edit: allowed on a locked kit, as deleting the kit is,
        // and it does not mark kits edited (which would change what a smaller plan keeps editable).
        const liveProfileIds = font.profiles.map((membership) => membership.profileId);
        let kitIds: string[] = [];
        if (replacement) {
          assertBrandUploadsAllowed(scope);
          kitIds = await assertKitsEditable(tx, scope, liveProfileIds);
        }
        // Profiles first, then their membership rows: the order every membership write takes. Only the live kits read
        // above: a deleted kit keeps its history as it was.
        await tx.brandProfile.updateMany({ where: { id: { in: liveProfileIds } }, data: { revision: { increment: 1 }, updatedByUserId: scope.actorUserId } });
        if (replacement) await tx.brandProfileFont.updateMany({ where: { fontId: id, profileId: { in: liveProfileIds } }, data: { fontId: replacement.id } });
        else await tx.brandProfileFont.deleteMany({ where: { fontId: id, profileId: { in: liveProfileIds } } });
        await markKitsEdited(tx, kitIds);
      }
      await tx.brandFont.update({ where: { id }, data: { deletedAt: new Date() } });
    });
  }
}

export const brandFontService = new BrandFontService();
