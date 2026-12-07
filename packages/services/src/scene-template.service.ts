import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import {
  sceneTemplateCreateSchema,
  sceneTemplateDefinitionSchema,
  sceneTemplateDeleteSchema,
  sceneTemplateUpdateSchema,
  type SceneBlock,
  type SceneTemplateDefinition,
  type SceneTemplateRole,
} from "@narriflow/validators";
import { assertBrandManageAllowed, assertBrandMutationAllowedWithAnalytics, assertBrandUploadsAllowed, brandOwnerWhere, brandUploadsAllowed, lockBrandOwner, resolveBrandOwner, type BrandActorScope } from "./brand-ownership";
import { assertKitsEditable, markKitsEdited } from "./brand-kit-eligibility";
import { requirePlanFeature } from "./plan-features";
import { withSerializableTransaction } from "./serializable-transaction";
import { acquireLibraryLockShared, guardLibraryReferences } from "./library-reference-guard";
import { createOperationReceiptExecutor, type IntegrationMutation } from "./operation-receipt";
import { prismaOperationReceiptPersistence } from "./operation-receipt-runtime";
import { workspaceService } from "./workspace.service";
import {
  ExpectedDomainFailureError,
  type ExpectedDomainFailureCatalog,
} from "./expected-domain-failure";
import { requirePrisma } from "./require-prisma";

const sceneTemplateFailureCatalog = {
  brand_profile_not_found: "missing",
  scene_template_asset_invalid: "unprocessable",
  scene_template_asset_range_invalid: "unprocessable",
  scene_template_default_role_invalid: "invalid",
  scene_template_font_invalid: "unprocessable",
  scene_template_not_found: "missing",
  scene_template_profile_not_found: "missing",
  scene_template_revision_conflict: "conflict",
} as const satisfies ExpectedDomainFailureCatalog<string>;

type SceneTemplateFailureCode = keyof typeof sceneTemplateFailureCatalog;

export class SceneTemplateError extends ExpectedDomainFailureError<SceneTemplateFailureCode> {
  constructor(code: SceneTemplateFailureCode, message: string) {
    super({ code, kind: sceneTemplateFailureCatalog[code], message });
    this.name = "SceneTemplateError";
  }
}

function definitionFingerprint(definition: SceneTemplateDefinition) {
  return createHash("sha256").update(JSON.stringify(definition)).digest("hex");
}

function sourceAssetId(definition: SceneTemplateDefinition) {
  return definition.content.kind === "image" || definition.content.kind === "video"
    ? definition.content.asset.id
    : null;
}

type SceneTemplateReferenceReader = Pick<Prisma.TransactionClient, "brandFont" | "visualAsset">;

/**
 * Throws a `SceneTemplateError` unless the definition's asset or font is live,
 * owned and unchanged, and a video's selected range lies within the stored
 * asset's duration. Default scene seeding shares it.
 */
export async function assertDefinitionAsset(
  db: SceneTemplateReferenceReader,
  scope: Pick<BrandActorScope, "workspaceId" | "workspaceOwnerUserId" | "isPersonalWorkspace">,
  profileId: string,
  definition: SceneTemplateDefinition,
) {
  const assetId = sourceAssetId(definition);
  if (!assetId) {
    if (definition.content.kind !== "text" || !definition.content.fontAsset) return;
    const font = await db.brandFont.findFirst({
      where: { id: definition.content.fontAsset.id, ...brandOwnerWhere(scope), deletedAt: null, profiles: { some: { profileId } } },
      select: { fingerprint: true, family: true },
    });
    if (!font || font.fingerprint !== definition.content.fontAsset.fingerprint || font.family !== definition.content.fontFamily) {
      throw new SceneTemplateError("scene_template_font_invalid", "Scene template font is missing or changed");
    }
    return;
  }
  const reference = definition.content.kind === "image" || definition.content.kind === "video" ? definition.content.asset : null;
  const asset = await db.visualAsset.findFirst({ where: { id: assetId, ...brandOwnerWhere(scope), deletedAt: null }, select: { fingerprint: true, kind: true, durationSec: true } });
  if (!asset || !reference || asset.fingerprint !== reference.fingerprint || asset.kind !== definition.content.kind) {
    throw new SceneTemplateError("scene_template_asset_invalid", "Scene template asset is missing or changed");
  }
  if (definition.content.kind === "video" && (asset.durationSec === null || definition.content.sourceEndSec > asset.durationSec + 0.001)) {
    throw new SceneTemplateError("scene_template_asset_range_invalid", "Scene template video range is outside its asset");
  }
}

/**
 * Writers: the library lock, then the definition's file locked live, as the transaction's first statements. A
 * file that is not live (deleted, or another owner's) gets the refusal `assertDefinitionAsset` gives a missing
 * asset. A definition with no library image or video takes no lock and runs no statement.
 */
async function guardDefinitionFile(
  tx: Prisma.TransactionClient,
  scope: Pick<BrandActorScope, "workspaceId" | "workspaceOwnerUserId" | "isPersonalWorkspace">,
  definition: SceneTemplateDefinition,
) {
  const assetId = sourceAssetId(definition);
  if (!assetId) return;
  const live = await guardLibraryReferences(tx, { workspaceId: scope.workspaceId, owner: resolveBrandOwner(scope) }, { visualIds: [assetId], audioIds: [] });
  if (!live.liveVisualIds.has(assetId.toLowerCase())) {
    throw new SceneTemplateError("scene_template_asset_invalid", "Scene template asset is missing or changed");
  }
}

/** The upload a definition selects: its image or video asset, or its text font. Null for built-in content. */
function selectedUpload(definition: SceneTemplateDefinition): { id: string; fingerprint: string } | null {
  if (definition.content.kind === "text") return definition.content.fontAsset ?? null;
  return definition.content.kind === "image" || definition.content.kind === "video" ? definition.content.asset : null;
}

/**
 * Throws the plan refusal when a definition newly selects an upload (an uploaded image or video, or
 * a custom font) and the plan has no upload entitlement. Generated and extracted images are not
 * uploads. Call it where a definition is created, changed or inserted, never where it is read,
 * applied or rendered.
 */
export async function assertDefinitionUploadAllowed(
  db: Pick<Prisma.TransactionClient, "visualAsset">,
  scope: BrandActorScope,
  definition: SceneTemplateDefinition,
) {
  if (brandUploadsAllowed(scope)) return;
  if (definition.content.kind === "text") {
    if (definition.content.fontAsset) assertBrandUploadsAllowed(scope);
    return;
  }
  const assetId = sourceAssetId(definition);
  if (!assetId) return;
  const asset = await db.visualAsset.findFirst({ where: { id: assetId, ...brandOwnerWhere(scope) }, select: { provenance: true } });
  if (asset?.provenance === "uploaded") assertBrandUploadsAllowed(scope);
}

function defaultField(role: SceneTemplateRole) {
  if (role === "intro") return "defaultIntroSceneTemplateId" as const;
  if (role === "outro") return "defaultOutroSceneTemplateId" as const;
  return null;
}

export class SceneTemplateService {
  async list(scope: BrandActorScope, profileId: string) {
    return requirePrisma().sceneTemplate.findMany({ where: { profileId, profile: { ...brandOwnerWhere(scope), deletedAt: null }, deletedAt: null }, orderBy: [{ role: "asc" }, { name: "asc" }] });
  }

  /**
   * With a `mutation` the scene and its Operation Receipt commit in one
   * serializable transaction, like the unreceipted create, so a retry with the
   * same key returns the scene it already made.
   */
  async create(scope: BrandActorScope, profileId: string, value: unknown, mutation?: IntegrationMutation) {
    const input = sceneTemplateCreateSchema.parse(value);
    // Entitlement for new work. With a receipt it runs after the replay lookup, so a plan
    // change since the acceptance cannot hide the replay or replace a body-conflict 409.
    const assertNewWorkAllowed = async () => {
      await assertBrandMutationAllowedWithAnalytics(scope, "brand.scenes", "scene");
      if (input.makeDefault && !defaultField(input.role)) throw new SceneTemplateError("scene_template_default_role_invalid", "Only intro and outro scenes can be defaults");
      if (input.makeDefault) requirePlanFeature(scope.pricingTier, "brand.defaultScenes");
    };
    if (!mutation) await assertNewWorkAllowed();
    const prisma = requirePrisma();
    const createIn = async (tx: Prisma.TransactionClient) => {
      // library lock before any asset or kit lock; see library-reference-guard.ts
      await guardDefinitionFile(tx, scope, input.definition);
      // The owner lock and the kit check come before any kit row.
      const kitIds = await assertKitsEditable(tx, scope, [profileId]);
      const profile = await tx.brandProfile.findFirst({ where: { id: profileId, ...brandOwnerWhere(scope), deletedAt: null }, select: { id: true } });
      if (!profile) throw new SceneTemplateError("scene_template_profile_not_found", "Brand Profile was not found");
      await assertDefinitionAsset(tx, scope, profileId, input.definition);
      await assertDefinitionUploadAllowed(tx, scope, input.definition);
      const created = await tx.sceneTemplate.create({ data: { profileId, sourceAssetId: sourceAssetId(input.definition), createdByUserId: scope.actorUserId, name: input.name, role: input.role, definition: input.definition as Prisma.InputJsonValue, fingerprint: definitionFingerprint(input.definition) } });
      const field = input.makeDefault ? defaultField(input.role) : null;
      if (field) await tx.brandProfile.update({ where: { id: profileId }, data: { [field]: created.id, revision: { increment: 1 }, updatedByUserId: scope.actorUserId } });
      await markKitsEdited(tx, kitIds);
      return created;
    };
    if (!mutation) return withSerializableTransaction(prisma, createIn);
    const receipts = createOperationReceiptExecutor({
      ...prismaOperationReceiptPersistence(prisma),
      transaction: (run) => withSerializableTransaction(prisma, run),
    });
    const accepted = await receipts.execute({
      identity: {
        workspaceId: scope.workspaceId,
        actorUserId: scope.actorUserId,
        command: "create_scene_template",
        clientIdempotencyKey: mutation.clientIdempotencyKey,
      },
      input: { profileId, ...input },
      authorize: async () => {
        await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "brand.manage");
      },
      beforeAccept: mutation.beforeAccept,
      // library lock before any asset or kit lock; see library-reference-guard.ts. Ahead of the receipt lock.
      firstInTransaction: sourceAssetId(input.definition) ? (tx) => acquireLibraryLockShared(tx, scope.workspaceId) : undefined,
      mutate: async (tx) => {
        await assertNewWorkAllowed();
        const created = await createIn(tx);
        return { resourceType: "scene_template", resourceId: created.id, value: created };
      },
    });
    if (accepted.replayed) mutation.onReplay?.();
    return accepted.value;
  }

  async update(scope: BrandActorScope, profileId: string, templateId: string, value: unknown) {
    const input = sceneTemplateUpdateSchema.parse(value);
    // Clearing a default is cleanup, so a downgraded plan can still do it.
    const clearsDefaultOnly = input.makeDefault === false && input.name === undefined && input.role === undefined && input.definition === undefined;
    if (clearsDefaultOnly) assertBrandManageAllowed(scope);
    else await assertBrandMutationAllowedWithAnalytics(scope, "brand.scenes", "scene");
    if (input.makeDefault) requirePlanFeature(scope.pricingTier, "brand.defaultScenes");
    const prisma = requirePrisma();
    return withSerializableTransaction(prisma, async (tx) => {
      // library lock before any asset or kit lock; see library-reference-guard.ts. Only a definition this update
      // supplies writes a file reference; one it keeps is already named by the template.
      if (input.definition) await guardDefinitionFile(tx, scope, input.definition);
      // Clearing a default is cleanup and stays open on a locked kit. Any other edit passes the kit
      // check first, under the owner lock, before any kit row.
      const kitIds = clearsDefaultOnly ? [] : await assertKitsEditable(tx, scope, [profileId]);
      const current = await tx.sceneTemplate.findFirst({
        where: { id: templateId, profileId, profile: { ...brandOwnerWhere(scope), deletedAt: null }, deletedAt: null },
        include: { profile: { select: { defaultIntroSceneTemplateId: true, defaultOutroSceneTemplateId: true } } },
      });
      if (!current) throw new SceneTemplateError("scene_template_not_found", "Scene template was not found");
      if (current.revision !== input.expectedRevision) throw new SceneTemplateError("scene_template_revision_conflict", "Scene template changed before this update");
      const definition = input.definition ?? sceneTemplateDefinitionSchema.parse(current.definition);
      const role = (input.role ?? current.role) as SceneTemplateRole;
      await assertDefinitionAsset(tx, scope, profileId, definition);
      // Only a changed selection is new: a scene that keeps its upload stays editable.
      const before = selectedUpload(sceneTemplateDefinitionSchema.parse(current.definition));
      const after = selectedUpload(definition);
      if (after && (after.id !== before?.id || after.fingerprint !== before?.fingerprint)) await assertDefinitionUploadAllowed(tx, scope, definition);
      if (input.makeDefault && !defaultField(role)) throw new SceneTemplateError("scene_template_default_role_invalid", "Only intro and outro scenes can be defaults");
      const changed = await tx.sceneTemplate.updateMany({
        where: { id: current.id, revision: input.expectedRevision, deletedAt: null },
        data: { name: input.name, role, definition: definition as Prisma.InputJsonValue, sourceAssetId: sourceAssetId(definition), fingerprint: definitionFingerprint(definition), revision: { increment: 1 } },
      });
      if (changed.count !== 1) throw new SceneTemplateError("scene_template_revision_conflict", "Scene template changed before this update");
      const updated = await tx.sceneTemplate.findUniqueOrThrow({ where: { id: current.id } });
      const field = input.makeDefault ? defaultField(role) : null;
      const clearIntro = current.profile.defaultIntroSceneTemplateId === current.id &&
        (role !== "intro" || input.makeDefault === false);
      const clearOutro = current.profile.defaultOutroSceneTemplateId === current.id &&
        (role !== "outro" || input.makeDefault === false);
      if (field) {
        await tx.brandProfile.update({
          where: { id: profileId },
          data: {
            ...(field === "defaultIntroSceneTemplateId" ? { defaultIntroSceneTemplateId: updated.id } : {}),
            ...(field === "defaultOutroSceneTemplateId" ? { defaultOutroSceneTemplateId: updated.id } : {}),
            revision: { increment: 1 },
            updatedByUserId: scope.actorUserId,
          },
        });
      }
      if (clearIntro && field !== "defaultIntroSceneTemplateId") await tx.brandProfile.updateMany({ where: { id: profileId, defaultIntroSceneTemplateId: current.id }, data: { defaultIntroSceneTemplateId: null, revision: { increment: 1 }, updatedByUserId: scope.actorUserId } });
      if (clearOutro && field !== "defaultOutroSceneTemplateId") await tx.brandProfile.updateMany({ where: { id: profileId, defaultOutroSceneTemplateId: current.id }, data: { defaultOutroSceneTemplateId: null, revision: { increment: 1 }, updatedByUserId: scope.actorUserId } });
      await markKitsEdited(tx, kitIds);
      return updated;
    });
  }

  async softDelete(scope: BrandActorScope, profileId: string, templateId: string, value: unknown) {

    assertBrandManageAllowed(scope);
    const input = sceneTemplateDeleteSchema.parse(value);
    const current = await requirePrisma().sceneTemplate.findFirst({
      where: { id: templateId, profileId, profile: { ...brandOwnerWhere(scope), deletedAt: null }, deletedAt: null },
      include: { profile: { select: { defaultIntroSceneTemplateId: true, defaultOutroSceneTemplateId: true } } },
    });
    if (!current) throw new SceneTemplateError("scene_template_not_found", "Scene template was not found");
    if (current.revision !== input.expectedRevision) throw new SceneTemplateError("scene_template_revision_conflict", "Scene template changed before this update");
    return requirePrisma().$transaction(async (tx) => {
      // The owner lock comes before any other lock, as in every kit writer. Cleanup never checks eligibility or writes `editedAt`.
      await lockBrandOwner(tx, "brand-profiles", resolveBrandOwner(scope));
      const deleted = await tx.sceneTemplate.updateMany({
        where: { id: current.id, revision: input.expectedRevision, deletedAt: null },
        data: { deletedAt: new Date(), revision: { increment: 1 } },
      });
      if (deleted.count !== 1) throw new SceneTemplateError("scene_template_revision_conflict", "Scene template changed before this update");
      if (current.profile.defaultIntroSceneTemplateId === current.id) await tx.brandProfile.updateMany({ where: { id: profileId, defaultIntroSceneTemplateId: current.id }, data: { defaultIntroSceneTemplateId: null, revision: { increment: 1 }, updatedByUserId: scope.actorUserId } });
      if (current.profile.defaultOutroSceneTemplateId === current.id) await tx.brandProfile.updateMany({ where: { id: profileId, defaultOutroSceneTemplateId: current.id }, data: { defaultOutroSceneTemplateId: null, revision: { increment: 1 }, updatedByUserId: scope.actorUserId } });
      return { ok: true };
    });
  }

  async freezeForInsertion(scope: BrandActorScope, profileId: string, templateId: string, input: { id: string; anchorSec: number }): Promise<SceneBlock> {
    const prisma = requirePrisma();
    const template = await prisma.sceneTemplate.findFirst({ where: { id: templateId, profileId, profile: { ...brandOwnerWhere(scope), deletedAt: null }, deletedAt: null } });
    if (!template) throw new SceneTemplateError("scene_template_not_found", "Scene template was not found");
    const definition = sceneTemplateDefinitionSchema.parse(template.definition);
    await assertDefinitionAsset(prisma, scope, profileId, definition);
    // Inserting selects the template's upload into a clip: a new selection, whatever the kit's state.
    await assertDefinitionUploadAllowed(prisma, scope, definition);
    return freezeSceneTemplate(template, definition, input);
  }
}

/** The Scene Block a template inserts, frozen from its current definition. */
export function freezeSceneTemplate(template: { id: string; revision: number; fingerprint: string; name: string }, definition: SceneTemplateDefinition,
  input: { id: string; anchorSec: number }): SceneBlock {
  return {
    id: input.id,
    schemaVersion: 1,
    anchorSec: input.anchorSec,
    durationSec: definition.durationSec,
    content: structuredClone(definition.content),
    motion: structuredClone(definition.motion),
    templateSnapshot: { templateId: template.id, templateRevision: template.revision, fingerprint: template.fingerprint, name: template.name },
  };
}

export const sceneTemplateService = new SceneTemplateService();
