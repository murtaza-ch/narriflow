import { describe, expect, test } from "bun:test";
import { buildGenerationContentPack, type RecipeSnapshot } from "@narriflow/validators";
import { committedConfigure, linkRecipeDraftKey, readLinkRecipeDraft, resumedLinkRecipe, writeLinkRecipeDraft } from "./link-recipe-draft";
import { recipeFormSettings } from "./recipe-settings";
import {
  applyRecipeChoice,
  initialRecipeForm,
  recipeCopy,
  recipeUpdate,
  resetToApplied,
  resolveRecipeChoice,
  resumedRecipeForm,
  type UploadRecipeContext,
  type UploadRecipeFormState,
} from "./upload-recipe-form";

const BRAND = "00000000-0000-4000-8000-0000000000b1";
const OTHER_BRAND = "00000000-0000-4000-8000-0000000000b2";
const RECIPE: RecipeSnapshot = {
  id: "00000000-0000-4000-8000-0000000000e1",
  workspaceId: "00000000-0000-4000-8000-0000000000c1",
  name: "Weekly show",
  revision: 4,
  brandProfileId: BRAND,
  languageCode: "en",
  contentPack: buildGenerationContentPack({ defaultAspectRatio: "1:1", captionPreset: "karaoke" }),
  finishing: null,
  ruleCount: 0,
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
};

function memoryStorage() {
  const items = new Map<string, string>();
  return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value) };
}

describe("the Recipe a link import was set up from", () => {
  test("comes back after a reload with its exact revision and the brand chosen at Commit", () => {
    const storage = memoryStorage();
    const key = linkRecipeDraftKey("w1", "p1");
    writeLinkRecipeDraft(key, { applied: { source: { kind: "recipe", recipe: RECIPE }, settings: recipeFormSettings(RECIPE) }, brandProfileId: BRAND }, storage);
    const kept = readLinkRecipeDraft(key, storage);
    expect(kept?.brandProfileId).toBe(BRAND);
    expect(kept?.applied?.source).toEqual({ kind: "recipe", recipe: RECIPE });
    expect(kept?.applied?.settings).toEqual(recipeFormSettings(RECIPE));
  });

  test("a starter comes back by id; no Recipe, nothing stored, or broken storage reopen with no Recipe", () => {
    const storage = memoryStorage();
    const starter = resolveRecipeChoice({ kind: "starter", id: "webinar-highlights" }, [])!;
    writeLinkRecipeDraft("s", { applied: { source: starter, settings: recipeFormSettings({ ...RECIPE, ...("base" in starter ? starter.base : {}) }) }, brandProfileId: null }, storage);
    expect(readLinkRecipeDraft("s", storage)?.applied?.source).toEqual(starter);
    writeLinkRecipeDraft("none", { applied: null, brandProfileId: BRAND }, storage);
    expect(readLinkRecipeDraft("none", storage)).toEqual({ applied: null, brandProfileId: BRAND });
    expect(readLinkRecipeDraft("missing", storage)).toBeNull();
    storage.setItem("broken", "{nope");
    expect(readLinkRecipeDraft("broken", storage)).toBeNull();
    expect(linkRecipeDraftKey("w2", "p1")).not.toBe(linkRecipeDraftKey("w1", "p1"));
  });
});

describe("a resumed Configure in a tab with nothing stored", () => {
  test("keeps the brand the Project froze at Commit, so Save as recipe saves it", () => {
    const kept = resumedLinkRecipe("missing", BRAND, memoryStorage());
    expect(kept).toEqual({ applied: null, brandProfileId: BRAND });
    const form = resumedRecipeForm({ languageCode: "en", contentPack: RECIPE.contentPack }, kept);
    const copy = recipeCopy(form, "From Configure", { finishingAvailable: false, canManagePublishing: false, reviewRoundsAvailable: false });
    expect("input" in copy && copy.input.brandProfileId).toBe(BRAND);
  });

  test("the frozen brand wins over this tab's record; a record for another brand reopens with no Recipe", () => {
    const storage = memoryStorage();
    writeLinkRecipeDraft("p1", { applied: { source: { kind: "recipe", recipe: RECIPE }, settings: recipeFormSettings(RECIPE) }, brandProfileId: OTHER_BRAND }, storage);
    expect(resumedLinkRecipe("p1", BRAND, storage)).toEqual({ applied: null, brandProfileId: BRAND });
    writeLinkRecipeDraft("p2", { applied: { source: { kind: "recipe", recipe: RECIPE }, settings: recipeFormSettings(RECIPE) }, brandProfileId: BRAND }, storage);
    expect(resumedLinkRecipe("p2", BRAND, storage).applied?.source).toEqual({ kind: "recipe", recipe: RECIPE });
  });
});

describe("Configure after a Commit, with the accepted Project's brand", () => {
  const LOOK = "00000000-0000-4000-8000-00000000aa01";
  const OTHER_LOOK = "00000000-0000-4000-8000-00000000bb01";
  // A second Recipe on the other brand, and a newer revision of RECIPE that moved to it.
  const OTHER: RecipeSnapshot = { ...RECIPE, id: "00000000-0000-4000-8000-0000000000e2", name: "Other show", brandProfileId: OTHER_BRAND };
  const MOVED: RecipeSnapshot = { ...RECIPE, revision: 5, brandProfileId: OTHER_BRAND };
  const context = (recipes: RecipeSnapshot[] = [RECIPE, OTHER]): UploadRecipeContext => ({
    recipes,
    defaultRecipeId: RECIPE.id,
    brandProfiles: [
      { id: BRAND, defaultTemplateId: LOOK },
      { id: OTHER_BRAND, defaultTemplateId: OTHER_LOOK },
    ],
    brandProfilesAvailable: true,
    defaultBrandProfileId: BRAND,
    initialMode: "clip",
    finishingAvailable: true,
  });
  const project = { brandProfileId: BRAND, brandTemplateId: LOOK };
  const draft = { languageCode: "en", contentPack: RECIPE.contentPack };
  const rights = { finishingAvailable: false, canManagePublishing: false, reviewRoundsAvailable: false };
  const edit = (state: UploadRecipeFormState) => ({ ...state, settings: { ...state.settings, clip: { ...state.settings.clip, clipCountTarget: 9 } } });

  /** The first Commit applied RECIPE with BRAND; its answer was lost, and the retry form chose OTHER and its brand. */
  function retriedWithOtherBrand() {
    const first = initialRecipeForm(context());
    expect(first.settings.brandProfileId).toBe(BRAND);
    const retry = applyRecipeChoice(first, { kind: "recipe", id: OTHER.id }, context());
    expect(retry.settings.brandProfileId).toBe(OTHER_BRAND);
    return committedConfigure(retry, draft, project);
  }

  test("a lost response then a retry with another brand opens Configure with the Project's brand and no Recipe", () => {
    const storage = memoryStorage();
    const opened = retriedWithOtherBrand();
    expect(opened.form.settings.brandProfileId).toBe(BRAND);
    expect(opened.form.brandTemplateId).toBe(LOOK);
    expect(opened.form.applied).toBeNull();
    writeLinkRecipeDraft("p", opened.kept, storage);
    expect(readLinkRecipeDraft("p", storage)).toEqual({ applied: null, brandProfileId: BRAND });
    expect(resumedLinkRecipe("p", BRAND, storage)).toEqual({ applied: null, brandProfileId: BRAND });
  });

  test("Save as recipe from Configure writes the frozen brand", () => {
    const copy = recipeCopy(edit(retriedWithOtherBrand().form), "From Configure", rights);
    expect("input" in copy && copy.input.brandProfileId).toBe(BRAND);
  });

  test("a Recipe applied with the Project's brand keeps its provenance, even when the retry changed only the brand", () => {
    const first = initialRecipeForm(context());
    const retry = { ...first, settings: { ...first.settings, brandProfileId: OTHER_BRAND }, brandTemplateId: OTHER_LOOK };
    const opened = committedConfigure(retry, draft, project);
    expect(opened.form.applied?.source).toEqual({ kind: "recipe", recipe: RECIPE });
    expect(opened.form.settings.brandProfileId).toBe(BRAND);
    // Update recipe sends the clip edit, never the retry's brand.
    expect(recipeUpdate(edit(opened.form))?.patch).toEqual({ contentPack: { ...RECIPE.contentPack, clipCountTarget: 9 }, expectedRevision: RECIPE.revision });
  });

  test("a fresh Commit that changed the applied Recipe's brand keeps the Recipe, so Update recipe can save the brand", () => {
    const first = initialRecipeForm(context());
    const changed = { ...first, settings: { ...first.settings, brandProfileId: OTHER_BRAND }, brandTemplateId: OTHER_LOOK };
    const opened = committedConfigure(changed, draft, { brandProfileId: OTHER_BRAND, brandTemplateId: OTHER_LOOK });
    expect(opened.form.applied?.source).toEqual({ kind: "recipe", recipe: RECIPE });
    expect(recipeUpdate(opened.form)?.patch).toEqual({ brandProfileId: OTHER_BRAND, expectedRevision: RECIPE.revision });
  });

  test("Reset, Apply latest and choosing another Recipe keep the frozen brand and look", () => {
    const first = initialRecipeForm(context());
    const { form } = committedConfigure(first, draft, project);
    const reset = resetToApplied(edit(form), context());
    expect([reset.settings.brandProfileId, reset.brandTemplateId, reset.settings.clip.clipCountTarget]).toEqual([BRAND, LOOK, RECIPE.contentPack.clipCountTarget]);
    // The Recipe moved to the other brand since it was applied: Apply latest takes its settings, not its brand.
    const latest = applyRecipeChoice(form, { kind: "recipe", id: RECIPE.id }, context([MOVED, OTHER]));
    expect(latest.applied?.source).toEqual({ kind: "recipe", recipe: MOVED });
    expect([latest.settings.brandProfileId, latest.brandTemplateId]).toEqual([BRAND, LOOK]);
    expect(recipeUpdate(edit(latest))?.patch.brandProfileId).toBeUndefined();
    const other = applyRecipeChoice(form, { kind: "recipe", id: OTHER.id }, context());
    expect([other.settings.brandProfileId, other.brandTemplateId]).toEqual([BRAND, LOOK]);
    const copy = recipeCopy(other, "Copy", rights);
    expect("input" in copy && copy.input.brandProfileId).toBe(BRAND);
  });

  test("the upload form before Commit still takes a Recipe's brand", () => {
    const chosen = applyRecipeChoice(initialRecipeForm(context()), { kind: "recipe", id: OTHER.id }, context());
    expect([chosen.settings.brandProfileId, chosen.brandTemplateId]).toEqual([OTHER_BRAND, OTHER_LOOK]);
  });
});
