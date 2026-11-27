import { describe, expect, test } from "bun:test";
import { buildGenerationContentPack, type RecipeSnapshot } from "@narriflow/validators";
import { blankFormSettings } from "./recipe-settings";
import { applyRecipeChoice, initialRecipeForm, recipeDrift, type UploadRecipeContext, unavailableRecipeBrand, resolveRecipeChoice } from "./upload-recipe-form";

const BRAND_A = "00000000-0000-4000-8000-0000000000a1";
const BRAND_B = "00000000-0000-4000-8000-0000000000b1";
const GONE_BRAND = "00000000-0000-4000-8000-0000000000f9";
const LOOK_A = "00000000-0000-4000-8000-00000000aa01";
const LOOK_B = "00000000-0000-4000-8000-00000000bb01";
const WORKSPACE_LOOK = "00000000-0000-4000-8000-00000000cc01";

function recipe(id: string, overrides: Partial<RecipeSnapshot> = {}): RecipeSnapshot {
  return {
    id,
    workspaceId: "00000000-0000-4000-8000-0000000000c1",
    name: `Recipe ${id.slice(-2)}`,
    revision: 1,
    brandProfileId: BRAND_B,
    languageCode: "en",
    contentPack: buildGenerationContentPack({ clipCountTarget: 6, defaultAspectRatio: "1:1", removeSilences: true }),
    finishing: null,
    ruleCount: 0,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    ...overrides,
  };
}

const SQUARE = recipe("00000000-0000-4000-8000-0000000000e1");
const CAPTIONS = recipe("00000000-0000-4000-8000-0000000000e2", {
  brandProfileId: null,
  contentPack: buildGenerationContentPack({ mode: "caption_only", defaultAspectRatio: "16:9" }),
});
const ORPHAN = recipe("00000000-0000-4000-8000-0000000000e3", { brandProfileId: GONE_BRAND });

function context(overrides: Partial<UploadRecipeContext> = {}): UploadRecipeContext {
  return {
    recipes: [SQUARE, CAPTIONS, ORPHAN],
    defaultRecipeId: SQUARE.id,
    brandProfiles: [
      { id: BRAND_A, defaultTemplateId: LOOK_A },
      { id: BRAND_B, defaultTemplateId: LOOK_B },
    ],
    defaultBrandProfileId: BRAND_A,
    defaultTemplateId: WORKSPACE_LOOK,
    initialMode: "clip",
    ...overrides,
  };
}

describe("the upload form opening", () => {
  test("a fresh form applies the Workspace default Recipe, its brand, look and format", () => {
    const state = initialRecipeForm(context());
    expect(state.choice).toEqual({ kind: "recipe", id: SQUARE.id });
    expect(state.settings.brandProfileId).toBe(BRAND_B);
    expect(state.brandTemplateId).toBe(LOOK_B);
    expect(state.settings.clip.defaultAspectRatio).toBe("1:1");
    expect(state.settings.clip.removeSilences).toBe(true);
    expect(recipeDrift(state, context()).kind).toBe("applied");
  });

  test("with no default Recipe it opens on the plain settings and the default brand", () => {
    const state = initialRecipeForm(context({ defaultRecipeId: null }));
    expect(state.choice).toBeNull();
    expect(state.settings).toEqual(blankFormSettings("clip", BRAND_A));
    expect(state.brandTemplateId).toBe(LOOK_A);
    expect(recipeDrift(state, context({ defaultRecipeId: null }))).toEqual({ kind: "none", changed: false });
  });

  test("a page opened to caption a video does not take a default Recipe that makes clips", () => {
    expect(initialRecipeForm(context({ initialMode: "caption_only" })).choice).toBeNull();
    const captions = initialRecipeForm(context({ initialMode: "caption_only", defaultRecipeId: CAPTIONS.id }));
    expect(captions.choice).toEqual({ kind: "recipe", id: CAPTIONS.id });
  });
});

describe("choosing a Recipe", () => {
  test("another Recipe re-fills every field, including the format; no brand brings the Workspace default look", () => {
    const state = applyRecipeChoice(initialRecipeForm(context()), { kind: "recipe", id: CAPTIONS.id }, context());
    expect(state.settings.clip.mode).toBe("caption_only");
    expect(state.settings.clip.defaultAspectRatio).toBe("16:9");
    expect(state.settings.brandProfileId).toBeNull();
    expect(state.brandTemplateId).toBe(WORKSPACE_LOOK);
  });

  test("None returns to the plain settings and keeps the brand", () => {
    const state = applyRecipeChoice(initialRecipeForm(context()), null, context());
    expect(state.choice).toBeNull();
    expect(state.settings).toEqual(blankFormSettings("clip", BRAND_B));
  });

  test("a starter takes the Workspace default brand, as creating a Recipe from it would", () => {
    const state = applyRecipeChoice(initialRecipeForm(context()), { kind: "starter", id: "webinar-highlights" }, context());
    expect(state.settings.brandProfileId).toBe(BRAND_A);
    expect(state.settings.clip.defaultAspectRatio).toBe("16:9");
    expect(recipeDrift(state, context()).kind).toBe("applied");
  });

  test("a Recipe whose brand is not offered keeps the current brand and says so", () => {
    const state = applyRecipeChoice(initialRecipeForm(context()), { kind: "recipe", id: ORPHAN.id }, context());
    expect(state.settings.brandProfileId).toBe(BRAND_B);
    expect(state.brandTemplateId).toBe(LOOK_B);
    expect(unavailableRecipeBrand(resolveRecipeChoice(state.choice, context().recipes), context())).toBe(GONE_BRAND);
    // The kept brand is not a drift from the Recipe.
    expect(recipeDrift(state, context()).kind).toBe("applied");
  });
});

describe("drift", () => {
  test("an edit marks the Recipe modified and re-applying it resets", () => {
    const opened = initialRecipeForm(context());
    const edited = { ...opened, settings: { ...opened.settings, clip: { ...opened.settings.clip, clipCountTarget: 9 } } };
    expect(recipeDrift(edited, context()).kind).toBe("modified");
    expect(recipeDrift(applyRecipeChoice(edited, edited.choice, context()), context()).kind).toBe("applied");
  });

  test("changing only the brand is not a change to the Recipe", () => {
    const opened = initialRecipeForm(context());
    expect(recipeDrift({ ...opened, settings: { ...opened.settings, brandProfileId: BRAND_A } }, context()).kind).toBe("applied");
  });

  test("a saved Recipe that now matches the form clears Modified", () => {
    const opened = initialRecipeForm(context());
    const edited = { ...opened, settings: { ...opened.settings, clip: { ...opened.settings.clip, clipCountTarget: 9 } } };
    const updated = { ...SQUARE, revision: 2, contentPack: { ...SQUARE.contentPack, clipCountTarget: 9 } };
    expect(recipeDrift(edited, context({ recipes: [updated, CAPTIONS] })).kind).toBe("applied");
  });

  test("a chosen Recipe deleted elsewhere reads as no Recipe, with the settings kept", () => {
    const opened = initialRecipeForm(context());
    expect(recipeDrift(opened, context({ recipes: [CAPTIONS] }))).toEqual({ kind: "none", changed: true });
  });
});
