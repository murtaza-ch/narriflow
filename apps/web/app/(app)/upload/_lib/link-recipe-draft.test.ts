import { describe, expect, test } from "bun:test";
import { buildGenerationContentPack, type RecipeSnapshot } from "@narriflow/validators";
import { committedConfigure, linkRecipeDraftKey, readLinkRecipeDraft, resumedLinkRecipe, writeLinkRecipeDraft } from "./link-recipe-draft";
import { recipeFormSettings } from "./recipe-settings";
import {
  applyRecipeChoice,
  initialRecipeForm,
  recipeCopy,
  recipeDrift,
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

describe("a record written by the previous build", () => {
  test("has no applied brand, so it is dropped and Configure resumes from the server draft and the frozen brand", () => {
    const storage = memoryStorage();
    // The literal shape the previous build wrote: no `appliedBrandProfileId`.
    storage.setItem("old", JSON.stringify({ brandProfileId: BRAND, recipe: RECIPE, starterId: null }));
    expect(readLinkRecipeDraft("old", storage)).toBeNull();
    const kept = resumedLinkRecipe("old", BRAND, storage);
    expect(kept).toEqual({ applied: null, brandProfileId: BRAND });
    const form = resumedRecipeForm({ languageCode: "en", contentPack: RECIPE.contentPack }, kept);
    expect([form.settings.brandProfileId, form.applied, recipeUpdate(form)]).toEqual([BRAND, null, null]);
    expect(recipeDrift(form, { initialMode: "clip" }).kind).toBe("none");
    // An applied brand of the wrong type is no better.
    storage.setItem("bad", JSON.stringify({ brandProfileId: BRAND, appliedBrandProfileId: 7, recipe: RECIPE, starterId: null }));
    expect(readLinkRecipeDraft("bad", storage)).toBeNull();
    // The current shape still round-trips, a null applied brand included.
    writeLinkRecipeDraft("new", { applied: { source: { kind: "recipe", recipe: RECIPE }, settings: { ...recipeFormSettings(RECIPE), brandProfileId: null } }, brandProfileId: BRAND }, storage);
    expect(readLinkRecipeDraft("new", storage)?.applied?.settings.brandProfileId).toBeNull();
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

  test("a fresh Commit that changed only the applied Recipe's brand opens Modified, through Resume and Reset, and Update recipe saves the brand", () => {
    const storage = memoryStorage();
    const otherProject = { brandProfileId: OTHER_BRAND, brandTemplateId: OTHER_LOOK };
    const savesBrand = { brandProfileId: OTHER_BRAND, expectedRevision: RECIPE.revision };
    const first = initialRecipeForm(context());
    const changed = { ...first, settings: { ...first.settings, brandProfileId: OTHER_BRAND }, brandTemplateId: OTHER_LOOK };
    // The picker shows Update recipe only for a Modified form, and Update recipe sends `recipeUpdate`.
    const shown = (form: UploadRecipeFormState) => [recipeDrift(form, context()).kind, recipeUpdate(form)?.patch];
    const opened = committedConfigure(changed, draft, otherProject);
    expect(opened.form.applied?.source).toEqual({ kind: "recipe", recipe: RECIPE });
    expect(shown(opened.form)).toEqual(["modified", savesBrand]);
    expect(shown(resetToApplied(opened.form, context()))).toEqual(["modified", savesBrand]);
    // A reload in the same tab, as Configure writes the record and Resume reads it.
    writeLinkRecipeDraft("p", opened.kept, storage);
    const resumed = resumedRecipeForm(draft, { ...resumedLinkRecipe("p", OTHER_BRAND, storage), brandTemplateId: OTHER_LOOK });
    expect(resumed.applied?.source).toEqual({ kind: "recipe", recipe: RECIPE });
    expect(shown(resumed)).toEqual(["modified", savesBrand]);
    const reset = resetToApplied(resumed, context());
    expect([reset.settings.brandProfileId, reset.brandTemplateId]).toEqual([OTHER_BRAND, OTHER_LOOK]);
    expect(shown(reset)).toEqual(["modified", savesBrand]);
    // Reset writes its form back to the tab, and a second reload still has the Recipe's own brand to measure against.
    writeLinkRecipeDraft("p", { applied: reset.applied, brandProfileId: reset.settings.brandProfileId }, storage);
    expect(shown(resumedRecipeForm(draft, resumedLinkRecipe("p", OTHER_BRAND, storage)))).toEqual(["modified", savesBrand]);
  });

  test("a Configure whose brand matches the Recipe stays Applied after Resume and Reset", () => {
    const storage = memoryStorage();
    const opened = committedConfigure(initialRecipeForm(context()), draft, project);
    expect(recipeDrift(opened.form, context()).kind).toBe("applied");
    writeLinkRecipeDraft("p", opened.kept, storage);
    const resumed = resumedRecipeForm(draft, resumedLinkRecipe("p", BRAND, storage));
    expect(recipeDrift(resumed, context()).kind).toBe("applied");
    expect(recipeDrift(resetToApplied(edit(resumed), context()), context()).kind).toBe("applied");
  });

  test("Reset, Apply latest and choosing another Recipe keep the frozen brand and look", () => {
    const first = initialRecipeForm(context());
    const { form } = committedConfigure(first, draft, project);
    const reset = resetToApplied(edit(form), context());
    expect([reset.settings.brandProfileId, reset.brandTemplateId, reset.settings.clip.clipCountTarget]).toEqual([BRAND, LOOK, RECIPE.contentPack.clipCountTarget]);
    // The Recipe moved to the other brand since it was applied: Apply latest takes its settings, not its brand.
    // The latest revision is the new baseline, so the Project's brand now differs from it and Update recipe would write it back.
    const latest = applyRecipeChoice(form, { kind: "recipe", id: RECIPE.id }, context([MOVED, OTHER]));
    expect(latest.applied?.source).toEqual({ kind: "recipe", recipe: MOVED });
    expect([latest.settings.brandProfileId, latest.brandTemplateId]).toEqual([BRAND, LOOK]);
    expect(recipeDrift(latest, context()).kind).toBe("modified");
    expect(recipeUpdate(latest)?.patch).toEqual({ brandProfileId: BRAND, expectedRevision: MOVED.revision });
    const other = applyRecipeChoice(form, { kind: "recipe", id: OTHER.id }, context());
    expect([other.settings.brandProfileId, other.brandTemplateId]).toEqual([BRAND, LOOK]);
    const copy = recipeCopy(other, "Copy", rights);
    expect("input" in copy && copy.input.brandProfileId).toBe(BRAND);
  });

  test("Reset keeps the applied baseline after the Recipe's brand stops being offered", () => {
    const otherProject = { brandProfileId: OTHER_BRAND, brandTemplateId: OTHER_LOOK };
    const first = initialRecipeForm(context());
    const changed = { ...first, settings: { ...first.settings, brandProfileId: OTHER_BRAND }, brandTemplateId: OTHER_LOOK };
    const opened = committedConfigure(changed, draft, otherProject);
    // BRAND, the Recipe's own, is gone from the Workspace's brands.
    const gone = { ...context(), brandProfiles: [{ id: OTHER_BRAND, defaultTemplateId: OTHER_LOOK }] };
    const reset = resetToApplied(edit(opened.form), gone);
    expect(reset.applied).toEqual(opened.form.applied);
    expect([reset.settings.brandProfileId, reset.settings.clip.clipCountTarget]).toEqual([OTHER_BRAND, RECIPE.contentPack.clipCountTarget]);
    expect(recipeDrift(reset, gone).kind).toBe("modified");
    expect(recipeUpdate(reset)?.patch).toEqual({ brandProfileId: OTHER_BRAND, expectedRevision: RECIPE.revision });
  });

  test("Apply latest after a downgrade measures against the latest Recipe's own brand", () => {
    const { form } = committedConfigure(initialRecipeForm(context()), draft, project);
    expect(recipeDrift(form, context()).kind).toBe("applied");
    // The plan no longer applies Brand Profiles; the Recipe and the Project are both still on BRAND.
    const latestRecipe = { ...RECIPE, revision: 6 };
    const downgraded = { ...context([latestRecipe, OTHER]), brandProfilesAvailable: false };
    const latest = applyRecipeChoice(form, { kind: "recipe", id: RECIPE.id }, downgraded);
    expect(latest.applied?.source).toEqual({ kind: "recipe", recipe: latestRecipe });
    expect(latest.applied?.settings.brandProfileId).toBe(BRAND);
    expect([latest.settings.brandProfileId, latest.brandTemplateId]).toEqual([BRAND, LOOK]);
    expect(recipeDrift(latest, downgraded).kind).toBe("applied");
    expect(recipeUpdate(latest)?.patch).toEqual({ expectedRevision: latestRecipe.revision });
  });

  test("the upload form before Commit still takes a Recipe's brand", () => {
    const chosen = applyRecipeChoice(initialRecipeForm(context()), { kind: "recipe", id: OTHER.id }, context());
    expect([chosen.settings.brandProfileId, chosen.brandTemplateId]).toEqual([OTHER_BRAND, OTHER_LOOK]);
  });
});
