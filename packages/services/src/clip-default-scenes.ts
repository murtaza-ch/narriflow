import type { Prisma } from "@prisma/client";
import { hasFeature, NO_DEFAULT_SCENE_BLOCKS, resolvePricingTier, sceneBlockSchema, sceneTemplateDefinitionSchema, type DefaultSceneBlocks, type SceneBlock } from "@narriflow/validators";
import { brandOwnerWhere } from "./brand-ownership";
import { assertDefinitionAsset, freezeSceneTemplate, SceneTemplateError } from "./scene-template.service";

/** The selection seed is hashed and compared when the capsule commits, so the blocks carry fixed ids. */
export const DEFAULT_INTRO_SCENE_BLOCK_ID = "5ce4e000-0000-4000-8000-000000000001";
export const DEFAULT_OUTRO_SCENE_BLOCK_ID = "5ce4e000-0000-4000-8000-000000000002";

type DefaultScenesReader = Pick<Prisma.TransactionClient, "workspace" | "brandProfile" | "sceneTemplate" | "brandFont" | "visualAsset">;
type BrandScope = Parameters<typeof assertDefinitionAsset>[1];

/**
 * The Project's Brand Profile defaults as frozen Scene Blocks (anchor 0), read
 * once per selection preparation. Only a Workspace with `brand.defaultScenes`
 * gets them. A default that is gone, changed, or references an asset or font
 * that is no longer available, or a video range outside its asset, is skipped,
 * never a failed generation. The capsule's final input check calls this again,
 * so a change in between is caught by the staged-capsule hash. New generations
 * use the defaults read at selection preparation; a change that races that read
 * applies to the next generation.
 */
export async function resolveDefaultSceneBlocks(db: DefaultScenesReader, project: { workspaceId: string; brandProfileId: string | null }): Promise<DefaultSceneBlocks> {
  if (!project.brandProfileId) return NO_DEFAULT_SCENE_BLOCKS;
  const workspace = await db.workspace.findUnique({ where: { id: project.workspaceId }, select: { ownerUserId: true, personalOwnerUserId: true, pricingTier: true } });
  if (!workspace || !hasFeature(resolvePricingTier(workspace.pricingTier), "brand.defaultScenes")) return NO_DEFAULT_SCENE_BLOCKS;
  const scope: BrandScope = { workspaceId: project.workspaceId, workspaceOwnerUserId: workspace.personalOwnerUserId ?? workspace.ownerUserId, isPersonalWorkspace: workspace.personalOwnerUserId !== null };
  const profile = await db.brandProfile.findFirst({ where: { id: project.brandProfileId, ...brandOwnerWhere(scope), deletedAt: null },
    select: { id: true, defaultIntroSceneTemplateId: true, defaultOutroSceneTemplateId: true } });
  if (!profile) return NO_DEFAULT_SCENE_BLOCKS;
  // One query at a time: this runs inside the capsule's interactive transaction.
  const intro = await freezeDefault(db, scope, profile.id, profile.defaultIntroSceneTemplateId, "intro", DEFAULT_INTRO_SCENE_BLOCK_ID);
  const outro = await freezeDefault(db, scope, profile.id, profile.defaultOutroSceneTemplateId, "outro", DEFAULT_OUTRO_SCENE_BLOCK_ID);
  return { intro, outro };
}

async function freezeDefault(db: DefaultScenesReader, scope: BrandScope, profileId: string, templateId: string | null, role: "intro" | "outro", id: string): Promise<SceneBlock | null> {
  if (!templateId) return null;
  const skip = (reason: string) => {
    console.warn(JSON.stringify({ level: "info", message: "default_scene_skipped", profileId, templateId, role, reason }));
    return null;
  };
  const template = await db.sceneTemplate.findFirst({ where: { id: templateId, profileId, role, deletedAt: null } });
  if (!template) return skip("template_missing");
  const definition = sceneTemplateDefinitionSchema.safeParse(template.definition);
  if (!definition.success) return skip("definition_invalid");
  try {
    // The same reference check the manual Apply Scene uses.
    await assertDefinitionAsset(db, scope, profileId, definition.data);
  } catch (error) {
    if (error instanceof SceneTemplateError) return skip(error.code);
    throw error;
  }
  const block = sceneBlockSchema.safeParse(freezeSceneTemplate(template, definition.data, { id, anchorSec: 0 }));
  return block.success ? block.data : skip("block_invalid");
}
