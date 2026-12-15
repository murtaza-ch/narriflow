import { recipeSnapshotSchema } from "@narriflow/validators";
import { recipeFormSettings } from "./recipe-settings";
import { type AppliedRecipe, resolveRecipeChoice, resumedRecipeForm, sourceRecipe, type UploadRecipeFormState } from "./upload-recipe-form";

/**
 * The Recipe a link import was set up from, kept in this tab's session
 * storage beside the server's draft pack. The draft holds the settings; this
 * holds which Recipe revision they came from, the brand that Recipe filled in
 * (what Configure's frozen brand is measured against), and the brand chosen at
 * Commit, so a reloaded Configure still offers Modified, Reset, Update recipe
 * and Save as new. A per-viewer convenience: storage may be missing or throw,
 * or hold a record without the applied brand, and Configure then reopens with
 * no Recipe.
 */
export interface KeptLinkRecipe {
  applied: AppliedRecipe | null;
  brandProfileId: string | null;
}

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

/** The version changes when a saved Recipe's settings change shape, so an older record is never read. */
export function linkRecipeDraftKey(workspaceId: string, projectId: string) {
  return `narriflow:link-recipe:v2:${workspaceId}:${projectId}`;
}

function sessionStore(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

export function writeLinkRecipeDraft(key: string, kept: KeptLinkRecipe, storage: Storage | null = sessionStore()) {
  const source = kept.applied?.source;
  const value = {
    brandProfileId: kept.brandProfileId,
    appliedBrandProfileId: kept.applied?.settings.brandProfileId ?? null,
    recipe: source?.kind === "recipe" ? source.recipe : null,
    starterId: source?.kind === "starter" ? source.starter.id : null,
  };
  try {
    storage?.setItem(key, JSON.stringify(value));
  } catch {
    // Full or blocked storage only loses the convenience.
  }
}

export function readLinkRecipeDraft(key: string, storage: Storage | null = sessionStore()): KeptLinkRecipe | null {
  try {
    const raw = storage?.getItem(key);
    if (!raw) return null;
    const value = JSON.parse(raw) as { brandProfileId?: unknown; appliedBrandProfileId?: unknown; recipe?: unknown; starterId?: unknown };
    // A record without the applied Recipe's own brand (the previous build wrote none) cannot say what
    // Configure is measured against: it is dropped, and Configure resumes from the server's draft.
    const { appliedBrandProfileId } = value;
    if (typeof appliedBrandProfileId !== "string" && appliedBrandProfileId !== null) return null;
    const brandProfileId = typeof value.brandProfileId === "string" ? value.brandProfileId : null;
    const recipe = value.recipe ? recipeSnapshotSchema.safeParse(value.recipe) : null;
    const source = recipe?.success
      ? ({ kind: "recipe", recipe: recipe.data } as const)
      : typeof value.starterId === "string"
        ? resolveRecipeChoice({ kind: "starter", id: value.starterId }, [])
        : null;
    const applied = source ? { source, settings: { ...recipeFormSettings(sourceRecipe(source)), brandProfileId: appliedBrandProfileId } } : null;
    return { applied, brandProfileId };
  } catch {
    return null;
  }
}

/**
 * What a resumed Configure keeps: always the brand the Project froze at
 * Commit, and this tab's Recipe only when its record names that same brand.
 * With nothing stored, or a record for another brand, it has no Recipe.
 */
export function resumedLinkRecipe(key: string, frozenBrandProfileId: string | null, storage: Storage | null = sessionStore()): KeptLinkRecipe {
  const stored = readLinkRecipeDraft(key, storage);
  return { applied: stored?.brandProfileId === frozenBrandProfileId ? stored.applied : null, brandProfileId: frozenBrandProfileId };
}

/** The brand the Project accepted at Commit froze: its Brand Profile and look. */
export interface ProjectBrand {
  brandProfileId: string | null;
  brandTemplateId: string | null;
}

/**
 * What Configure opens with after Commit answers: the server's draft and the
 * accepted Project's brand, never the form's. A replayed Commit (the first
 * answer was lost, and the retry changed the brand) answers with a Project
 * made from another brand. The applied Recipe is then kept only when it was
 * applied with the Project's brand; otherwise Configure has no Recipe, so
 * neither the save-back row nor this tab's record can carry the retry's brand.
 */
export function committedConfigure(
  form: Pick<UploadRecipeFormState, "applied" | "settings">,
  draft: { languageCode: string | null; contentPack: UploadRecipeFormState["basePack"] },
  project: ProjectBrand,
): { kept: KeptLinkRecipe; form: UploadRecipeFormState } {
  const sentProjectBrand = form.settings.brandProfileId === project.brandProfileId;
  const appliedWithProjectBrand = form.applied?.settings.brandProfileId === project.brandProfileId;
  const kept = { applied: sentProjectBrand || appliedWithProjectBrand ? form.applied : null, brandProfileId: project.brandProfileId };
  return { kept, form: resumedRecipeForm(draft, { ...kept, brandTemplateId: project.brandTemplateId }) };
}
