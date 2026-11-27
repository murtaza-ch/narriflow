import { describe, expect, test } from "bun:test";
import { buildGenerationContentPack, finishingSettingsSchema, type RecipeSnapshot } from "@narriflow/validators";
import { blankFormSettings } from "./recipe-settings";
import { describeImportFinishing } from "./import-finishing";
import {
  applyRecipeChoice,
  importFinishing,
  initialRecipeForm,
  recipeDrift,
  submittedFinishing,
  type UploadRecipeContext,
  unavailableRecipeBrand,
  resolveRecipeChoice,
} from "./upload-recipe-form";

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
    finishingAvailable: true,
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

describe("the Then row", () => {
  const ACCOUNT = "00000000-0000-4000-8000-0000000000d1";
  const FINISHES = recipe("00000000-0000-4000-8000-0000000000e4", {
    finishing: finishingSettingsSchema.parse({ topClips: 3, copyPlatforms: ["tiktok", "instagram_reels"], delivery: "propose_to_queue", queueAccountIds: [ACCOUNT] }),
  });
  const REVIEW_ROUND = recipe("00000000-0000-4000-8000-0000000000e5", {
    finishing: finishingSettingsSchema.parse({ topClips: 2, delivery: "send_review_round" }),
  });
  const withFinishing = (overrides: Partial<UploadRecipeContext> = {}) => context({ recipes: [FINISHES, REVIEW_ROUND, SQUARE], defaultRecipeId: FINISHES.id, ...overrides });

  test("a Recipe with Finishing runs it, even after other settings change, and the import sends it", () => {
    const state = initialRecipeForm(withFinishing());
    const plan = importFinishing(state, withFinishing());
    expect(plan).toMatchObject({ kind: "runs", skipped: false, reviewRoundsOnlyInAutopilot: false });
    expect(submittedFinishing(plan)).toEqual(FINISHES.finishing);
    const edited = { ...state, settings: { ...state.settings, clip: { ...state.settings.clip, clipCountTarget: 4 } } };
    expect(submittedFinishing(importFinishing(edited, withFinishing()))).toEqual(FINISHES.finishing);
  });

  test("skipping sends no Finishing for this import, and choosing a Recipe again clears the skip", () => {
    const state = { ...initialRecipeForm(withFinishing()), skipFinishing: true };
    const plan = importFinishing(state, withFinishing());
    expect(plan).toMatchObject({ kind: "runs", skipped: true });
    expect(submittedFinishing(plan)).toBeNull();
    const again = applyRecipeChoice(state, { kind: "recipe", id: FINISHES.id }, withFinishing());
    expect(again.skipFinishing).toBe(false);
  });

  test("below the plan it needs, the row offers the upgrade and nothing is sent", () => {
    const below = withFinishing({ finishingAvailable: false });
    const plan = importFinishing(initialRecipeForm(below), below);
    expect(plan).toEqual({ kind: "upgrade" });
    expect(submittedFinishing(plan)).toBeNull();
  });

  test("a Recipe that sends review rounds says so and the import falls back to ready to review", () => {
    const state = applyRecipeChoice(initialRecipeForm(withFinishing()), { kind: "recipe", id: REVIEW_ROUND.id }, withFinishing());
    const plan = importFinishing(state, withFinishing());
    expect(plan).toMatchObject({ kind: "runs", reviewRoundsOnlyInAutopilot: true });
    expect(submittedFinishing(plan)).toMatchObject({ topClips: 2, delivery: "ready_to_review", queueAccountIds: [] });
  });

  test("no Recipe, or one without Finishing, has no row", () => {
    expect(importFinishing(applyRecipeChoice(initialRecipeForm(withFinishing()), null, withFinishing()), withFinishing())).toEqual({ kind: "none" });
    expect(importFinishing(initialRecipeForm(context()), context())).toEqual({ kind: "none" });
  });

  test("the line says what happens after the clips are ready", () => {
    const label = (platform: string) => ({ tiktok: "TikTok", instagram_reels: "Instagram Reels" })[platform] ?? platform;
    expect(describeImportFinishing(FINISHES.finishing!, "clip", label)).toBe("Then: export the top 3 at 1080p, write copy for TikTok and Instagram Reels, propose to the queue");
    const single = finishingSettingsSchema.parse({ topClips: 1, minScore: 70, aspectRatios: ["9:16", "1:1"], resolution: "720p" });
    expect(describeImportFinishing(single, "clip", label)).toBe("Then: export the top clip scoring 70+ at 720p in 9:16 and 1:1, leave them ready to review");
    expect(describeImportFinishing(single, "caption_only", label)).toBe("Then: export the captioned video at 720p in 9:16 and 1:1, leave it ready to review");
  });
});
