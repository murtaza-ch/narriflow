import { recipeSnapshotSchema } from "@narriflow/validators";
import { recipeFormSettings } from "./recipe-settings";
import { type AppliedRecipe, resolveRecipeChoice, sourceRecipe } from "./upload-recipe-form";

/**
 * The Recipe a link import was set up from, kept in this tab's session
 * storage beside the server's draft pack. The draft holds the settings; this
 * holds which Recipe revision they came from and the brand chosen at Commit,
 * so a reloaded Configure still offers Modified, Reset, Update recipe and
 * Save as new. A per-viewer convenience: storage may be missing or throw, and
 * Configure then reopens with no Recipe.
 */
export interface KeptLinkRecipe {
  applied: AppliedRecipe | null;
  brandProfileId: string | null;
}

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

export function linkRecipeDraftKey(workspaceId: string, projectId: string) {
  return `narriflow:link-recipe:${workspaceId}:${projectId}`;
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
    const value = JSON.parse(raw) as { brandProfileId?: unknown; recipe?: unknown; starterId?: unknown };
    const brandProfileId = typeof value.brandProfileId === "string" ? value.brandProfileId : null;
    const recipe = value.recipe ? recipeSnapshotSchema.safeParse(value.recipe) : null;
    const source = recipe?.success
      ? ({ kind: "recipe", recipe: recipe.data } as const)
      : typeof value.starterId === "string"
        ? resolveRecipeChoice({ kind: "starter", id: value.starterId }, [])
        : null;
    // Configure doesn't change the brand, so it is the one the Recipe was applied with.
    const applied = source ? { source, settings: { ...recipeFormSettings(sourceRecipe(source)), brandProfileId } } : null;
    return { applied, brandProfileId };
  } catch {
    return null;
  }
}

/** What a resumed Configure keeps: this tab's record, or, with none stored,
 * no Recipe and the brand the Project froze at Commit. */
export function resumedLinkRecipe(key: string, frozenBrandProfileId: string | null, storage: Storage | null = sessionStore()): KeptLinkRecipe {
  return readLinkRecipeDraft(key, storage) ?? { applied: null, brandProfileId: frozenBrandProfileId };
}
