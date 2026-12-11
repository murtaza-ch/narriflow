import { describe, expect, test } from "bun:test";
import { buildGenerationContentPack, finishingSettingsSchema, type RecipeSnapshot } from "@narriflow/validators";
import { blankFormSettings, recipeFormSettings } from "./recipe-settings";
import { describeImportFinishing } from "./import-finishing";
import {
  adoptRecipe,
  appliedChoice,
  applyRecipeChoice,
  importFinishing,
  importGenerationContext,
  initialRecipeForm,
  recipeCopy,
  recipeDrift,
  recipeUpdate,
  resetToApplied,
  resumedRecipeForm,
  submittedFinishing,
  finalizedFinishing,
  finishingPlan,
  formDraftFinishing,
  reappliedFinishing,
  type UploadRecipeContext,
  type UploadRecipeFormState,
  unavailableRecipeBrand,
} from "./upload-recipe-form";

const BRAND_A = "00000000-0000-4000-8000-0000000000a1";
const BRAND_B = "00000000-0000-4000-8000-0000000000b1";
const GONE_BRAND = "00000000-0000-4000-8000-0000000000f9";
const LOOK_A = "00000000-0000-4000-8000-00000000aa01";
const LOOK_B = "00000000-0000-4000-8000-00000000bb01";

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
    brandProfilesAvailable: true,
    defaultBrandProfileId: BRAND_A,
    initialMode: "clip",
    finishingAvailable: true,
    ...overrides,
  };
}

const NO_RANGE = { processingStartSec: null, processingEndSec: null };
const ALL_RIGHTS = { finishingAvailable: true, canManagePublishing: true, reviewRoundsAvailable: true };
const edit = (state: UploadRecipeFormState, clip: Partial<UploadRecipeFormState["settings"]["clip"]>) => ({
  ...state,
  settings: { ...state.settings, clip: { ...state.settings.clip, ...clip } },
});

describe("the upload form opening", () => {
  test("a fresh form applies the Workspace default Recipe, its brand, look and format", () => {
    const state = initialRecipeForm(context());
    expect(appliedChoice(state)).toEqual({ kind: "recipe", id: SQUARE.id });
    expect(state.settings.brandProfileId).toBe(BRAND_B);
    expect(state.brandTemplateId).toBe(LOOK_B);
    expect(state.settings.clip.defaultAspectRatio).toBe("1:1");
    expect(state.settings.clip.removeSilences).toBe(true);
    expect(recipeDrift(state, context()).kind).toBe("applied");
  });

  test("with no default Recipe it opens on the plain settings and the default brand", () => {
    const state = initialRecipeForm(context({ defaultRecipeId: null }));
    expect(state.applied).toBeNull();
    expect(state.settings).toEqual(blankFormSettings("clip", BRAND_A));
    expect(state.brandTemplateId).toBe(LOOK_A);
    expect(recipeDrift(state, context({ defaultRecipeId: null }))).toEqual({ kind: "none", changed: false });
  });

  test("a page opened to caption a video does not take a default Recipe that makes clips", () => {
    expect(initialRecipeForm(context({ initialMode: "caption_only" })).applied).toBeNull();
    const captions = initialRecipeForm(context({ initialMode: "caption_only", defaultRecipeId: CAPTIONS.id }));
    expect(appliedChoice(captions)).toEqual({ kind: "recipe", id: CAPTIONS.id });
  });

  test("below the plan for Brand Profiles a default Recipe's brand is not applied, and the picker says why", () => {
    const below = context({ brandProfilesAvailable: false });
    const state = initialRecipeForm(below);
    expect(appliedChoice(state)).toEqual({ kind: "recipe", id: SQUARE.id });
    expect(state.settings.brandProfileId).toBeNull();
    expect(state.brandTemplateId).toBeNull();
    expect(unavailableRecipeBrand(state, below)).toEqual({ id: BRAND_B, reason: "plan" });
    // A starter applies the Workspace default brand only when the plan can use it, too.
    const starter = applyRecipeChoice(state, { kind: "starter", id: "webinar-highlights" }, below);
    expect(starter.settings.brandProfileId).toBeNull();
  });

  test("no brand keeps the default look as a sentinel, never the fallback's id", () => {
    const state = applyRecipeChoice(initialRecipeForm(context()), { kind: "recipe", id: CAPTIONS.id }, context());
    expect(state.settings.brandProfileId).toBeNull();
    expect(state.brandTemplateId).toBeNull();
    expect(initialRecipeForm(context({ defaultRecipeId: null, defaultBrandProfileId: null })).brandTemplateId).toBeNull();
  });
});

describe("choosing a Recipe", () => {
  test("another Recipe re-fills every field, including the format", () => {
    const state = applyRecipeChoice(initialRecipeForm(context()), { kind: "recipe", id: CAPTIONS.id }, context());
    expect(state.settings.clip.mode).toBe("caption_only");
    expect(state.settings.clip.defaultAspectRatio).toBe("16:9");
  });

  test("None returns to the plain settings and keeps the brand", () => {
    const state = applyRecipeChoice(initialRecipeForm(context()), null, context());
    expect(state.applied).toBeNull();
    expect(state.settings).toEqual(blankFormSettings("clip", BRAND_B));
  });

  test("a starter takes the Workspace default brand, as creating a Recipe from it would", () => {
    const state = applyRecipeChoice(initialRecipeForm(context()), { kind: "starter", id: "webinar-highlights" }, context());
    expect(state.settings.brandProfileId).toBe(BRAND_A);
    expect(state.settings.clip.defaultAspectRatio).toBe("16:9");
    expect(recipeDrift(state, context()).kind).toBe("applied");
  });

  test("a Recipe whose brand is gone keeps the current brand and says so", () => {
    const state = applyRecipeChoice(initialRecipeForm(context()), { kind: "recipe", id: ORPHAN.id }, context());
    expect(state.settings.brandProfileId).toBe(BRAND_B);
    expect(state.brandTemplateId).toBe(LOOK_B);
    expect(unavailableRecipeBrand(state, context())).toEqual({ id: GONE_BRAND, reason: "missing" });
    expect(recipeDrift(state, context()).kind).toBe("applied");
  });
});

describe("the applied snapshot", () => {
  // Someone else changes the caption style in revision 2 after this form applied revision 1.
  const NEWER = { ...SQUARE, revision: 2, contentPack: { ...SQUARE.contentPack, captionPreset: "karaoke" as const } };

  test("a newer revision in the list does not make an untouched form Modified", () => {
    const opened = initialRecipeForm(context());
    expect(recipeDrift(opened, context({ recipes: [NEWER, CAPTIONS] })).kind).toBe("applied");
  });

  test("Update sends only the changed field against the applied revision, never the old caption style", () => {
    const opened = initialRecipeForm(context());
    const update = recipeUpdate({ ...opened, settings: { ...opened.settings, languageCode: "fr" } });
    expect(update).toEqual({ recipeId: SQUARE.id, patch: { languageCode: "fr", expectedRevision: 1 } });
  });

  test("Update sends a brand only when the person changed it, not one the plan held back", () => {
    const below = context({ brandProfilesAvailable: false });
    const opened = initialRecipeForm(below);
    expect(recipeUpdate(edit(opened, { clipCountTarget: 9 }))?.patch).not.toHaveProperty("brandProfileId");
    const rebranded = { ...opened, settings: { ...opened.settings, brandProfileId: BRAND_A } };
    expect(recipeUpdate(rebranded)?.patch).toMatchObject({ brandProfileId: BRAND_A });
  });

  test("a starter has no Update", () => {
    expect(recipeUpdate(applyRecipeChoice(initialRecipeForm(context()), { kind: "starter", id: "webinar-highlights" }, context()))).toBeNull();
  });

  test("Reset puts back the snapshot that was applied, not the list's newer one", () => {
    const opened = initialRecipeForm(context());
    const reset = resetToApplied(edit(opened, { clipCountTarget: 9 }), context({ recipes: [NEWER, CAPTIONS] }));
    expect(reset.settings).toEqual(opened.settings);
    expect(reset.applied?.source).toEqual({ kind: "recipe", recipe: SQUARE });
  });

  test("Apply latest takes the newer revision", () => {
    const latest = applyRecipeChoice(initialRecipeForm(context()), { kind: "recipe", id: SQUARE.id }, context({ recipes: [NEWER, CAPTIONS] }));
    expect(latest.settings.clip.captionPreset).toBe("karaoke");
    expect(recipeUpdate(edit(latest, { clipCountTarget: 9 }))?.patch.expectedRevision).toBe(2);
  });

  test("a saved Recipe becomes the snapshot, so Modified clears", () => {
    const edited = edit(initialRecipeForm(context()), { clipCountTarget: 9 });
    expect(recipeDrift(edited, context()).kind).toBe("modified");
    const updated = { ...SQUARE, revision: 2, contentPack: { ...SQUARE.contentPack, clipCountTarget: 9 } };
    const adopted = adoptRecipe(edited, updated);
    expect(recipeDrift(adopted, context()).kind).toBe("applied");
    expect(recipeUpdate(adopted)?.patch.expectedRevision).toBe(2);
  });

  test("a Recipe deleted elsewhere stays applied as it was", () => {
    expect(recipeDrift(initialRecipeForm(context()), context({ recipes: [CAPTIONS] })).kind).toBe("applied");
  });

  test("an import submits the applied Recipe's own pack until a field is edited", () => {
    const tuned = { ...SQUARE, contentPack: { ...SQUARE.contentPack, toneConstraints: [], clipDurationSecTarget: 25, preferredMaxDurationSec: 30, maxDurationSec: 32 } };
    const opened = initialRecipeForm(context({ recipes: [tuned] }));
    expect(importGenerationContext(opened, NO_RANGE)).toEqual({ contentPack: tuned.contentPack, languageCode: "en" });
    expect(importGenerationContext(edit(opened, { addEmojis: true }), NO_RANGE).contentPack).toEqual({ ...tuned.contentPack, addEmojis: true });
  });
});

describe("what an import sends", () => {
  test("Auto language is null, an official code is kept, and anything else is refused", () => {
    const opened = initialRecipeForm(context({ defaultRecipeId: null }));
    expect(importGenerationContext(opened, NO_RANGE).languageCode).toBeNull();
    expect(importGenerationContext({ ...opened, settings: { ...opened.settings, languageCode: "ur" } }, NO_RANGE).languageCode).toBe("ur");
    expect(() => importGenerationContext({ ...opened, settings: { ...opened.settings, languageCode: "en-US" } }, NO_RANGE)).toThrow();
  });

  test("the form's switches and format reach the pack, and an unknown duration sends no range", () => {
    const opened = initialRecipeForm(context({ defaultRecipeId: null }));
    const pack = importGenerationContext(edit(opened, { defaultAspectRatio: "1:1", autoHook: false, removeSilences: true, removeFillerWords: true, addEmojis: true }), NO_RANGE).contentPack;
    expect(pack).toMatchObject({ defaultAspectRatio: "1:1", autoHook: false, removeSilences: true, removeFillerWords: true, addEmojis: true, processingStartSec: null, processingEndSec: null });
  });
});

describe("Save as new recipe", () => {
  const ACCOUNT = "00000000-0000-4000-8000-0000000000d1";
  const QUEUE = recipe("00000000-0000-4000-8000-0000000000e6", {
    contentPack: { ...SQUARE.contentPack, preferredMaxDurationSec: 60, maxDurationSec: 75 },
    finishing: finishingSettingsSchema.parse({ topClips: 3, delivery: "propose_to_queue", queueAccountIds: [ACCOUNT] }),
  });
  const opened = () => initialRecipeForm(context({ recipes: [QUEUE], defaultRecipeId: QUEUE.id }));

  test("starts from the applied snapshot with the edited fields over it", () => {
    const copy = recipeCopy(edit(opened(), { addEmojis: true }), " Copy ", ALL_RIGHTS);
    if ("error" in copy) throw new Error(copy.error);
    expect(copy.input).toMatchObject({ name: "Copy", brandProfileId: BRAND_B, languageCode: "en", finishing: QUEUE.finishing });
    expect(copy.input.contentPack).toEqual({ ...QUEUE.contentPack, addEmojis: true });
    expect(copy.note).toBeNull();
  });

  test("applies the plan rules to its Finishing", () => {
    const noQueue = recipeCopy(opened(), "Copy", { ...ALL_RIGHTS, canManagePublishing: false });
    if ("error" in noQueue) throw new Error(noQueue.error);
    expect(noQueue.input.finishing).toMatchObject({ delivery: "ready_to_review", queueAccountIds: [] });
    expect(noQueue.note).not.toBeNull();
    const belowPro = recipeCopy(opened(), "Copy", { ...ALL_RIGHTS, finishingAvailable: false });
    if ("error" in belowPro) throw new Error(belowPro.error);
    expect(belowPro.input.finishing).toBeNull();
  });

  test("with no Recipe it saves the form over the defaults, with no Finishing", () => {
    const plain = initialRecipeForm(context({ defaultRecipeId: null }));
    const copy = recipeCopy(plain, "Mine", ALL_RIGHTS);
    if ("error" in copy) throw new Error(copy.error);
    expect(copy.input).toMatchObject({ brandProfileId: BRAND_A, languageCode: null, finishing: null });
  });

  test("needs a name", () => {
    expect(recipeCopy(opened(), "  ", ALL_RIGHTS)).toEqual({ error: "Recipe name is required." });
  });
});

describe("a resumed link draft", () => {
  test("reopens with the draft's settings and, when this browser kept it, the Recipe it was applied from", () => {
    const opened = initialRecipeForm(context());
    const draftPack = { ...SQUARE.contentPack, processingStartSec: 5, processingEndSec: 65 };
    const resumed = resumedRecipeForm({ languageCode: "en", contentPack: draftPack }, { applied: opened.applied, brandProfileId: BRAND_B });
    expect(resumed.settings).toEqual(recipeFormSettings({ languageCode: "en", brandProfileId: BRAND_B, contentPack: draftPack }));
    expect(recipeDrift(resumed, context()).kind).toBe("applied");
    expect(recipeUpdate(edit(resumed, { clipCountTarget: 9 }))?.patch).toEqual({ contentPack: { ...SQUARE.contentPack, clipCountTarget: 9 }, expectedRevision: 1 });
    expect(resumedRecipeForm({ languageCode: null, contentPack: draftPack }, { applied: null, brandProfileId: null }).applied).toBeNull();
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

  test("a caption-only import exports its one clip whatever the Recipe's minimum score", () => {
    const scored = recipe("00000000-0000-4000-8000-0000000000e6", { finishing: finishingSettingsSchema.parse({ topClips: 3, minScore: 70 }) });
    const ctx = withFinishing({ recipes: [scored], defaultRecipeId: scored.id });
    const state = initialRecipeForm(ctx);
    expect(submittedFinishing(importFinishing(state, ctx))).toMatchObject({ minScore: 70 });
    // Get AI clips turned off: the import is captioned only.
    const captioned = { ...state, settings: { ...state.settings, clip: { ...state.settings.clip, mode: "caption_only" as const } } };
    expect(submittedFinishing(importFinishing(captioned, ctx))).toMatchObject({ minScore: 0, topClips: 3 });
    expect(formDraftFinishing(captioned)?.settings.minScore).toBe(0);
  });

  test("Finishing comes from the applied snapshot: a refresh of the Recipe list changes neither it nor the clip settings", () => {
    const state = initialRecipeForm(withFinishing());
    const edited = { ...FINISHES, revision: 2, finishing: finishingSettingsSchema.parse({ topClips: 9, delivery: "ready_to_review" }) };
    const refreshed = withFinishing({ recipes: [edited, REVIEW_ROUND, SQUARE] });
    expect(submittedFinishing(importFinishing(state, refreshed))).toEqual(FINISHES.finishing);
    expect(importGenerationContext(state, { processingStartSec: null, processingEndSec: null }).contentPack).toMatchObject({ clipCountTarget: FINISHES.contentPack.clipCountTarget });
  });

  test("a link import's draft keeps the switch on or off with the settings and where they came from", () => {
    const state = initialRecipeForm(withFinishing());
    const on = formDraftFinishing(state);
    expect(on).toEqual({ state: "on", settings: FINISHES.finishing, recipe: { id: FINISHES.id, revision: FINISHES.revision }, reviewRoundsOnlyInAutopilot: false });
    const skipped = formDraftFinishing({ ...state, skipFinishing: true });
    expect(skipped).toMatchObject({ state: "off", settings: FINISHES.finishing });
    // Reopened, an off switch still shows the row and can be turned back on.
    expect(finishingPlan(skipped, true)).toMatchObject({ kind: "runs", skipped: true });
    const reviewRound = formDraftFinishing(applyRecipeChoice(state, { kind: "recipe", id: REVIEW_ROUND.id }, withFinishing()));
    expect(finishingPlan(reviewRound, true)).toMatchObject({ kind: "runs", skipped: false, reviewRoundsOnlyInAutopilot: true });
    expect(finishingPlan(on, false)).toEqual({ kind: "upgrade" });
    expect(finishingPlan(null, true)).toEqual({ kind: "none" });
    // Below the plan the finalize carries none; the draft still keeps it for the upgrade line.
    expect(finalizedFinishing(on, false)).toBeNull();
    expect(finalizedFinishing(skipped, true)).toEqual(skipped);
    expect(formDraftFinishing(applyRecipeChoice(state, null, withFinishing()))).toBeNull();
  });

  test("Configure's Apply latest replaces the Finishing with the newer revision's, along with the clip settings", () => {
    // Configure opened from revision 1, which proposes posts; the person changed a clip setting.
    const opened = edit(initialRecipeForm(withFinishing()), { clipCountTarget: 4 });
    const configureFinishing = formDraftFinishing(opened);
    expect(configureFinishing?.settings.delivery).toBe("propose_to_queue");
    // Someone saves revision 2, which stops ready to review; Update recipe conflicts and the person applies the latest.
    const latest = { ...FINISHES, revision: 2, contentPack: buildGenerationContentPack({ clipCountTarget: 9 }), finishing: finishingSettingsSchema.parse({ topClips: 5, delivery: "ready_to_review" }) };
    const refreshed = withFinishing({ recipes: [latest, REVIEW_ROUND, SQUARE] });
    const applied = applyRecipeChoice(opened, appliedChoice(opened), refreshed);
    expect(importGenerationContext(applied, NO_RANGE).contentPack.clipCountTarget).toBe(9);
    // What Configure shows in the Then row and finalizes: revision 2's, nothing of revision 1's.
    expect(reappliedFinishing(applied, "clip")).toEqual({
      state: "on",
      settings: latest.finishing,
      recipe: { id: FINISHES.id, revision: 2 },
      reviewRoundsOnlyInAutopilot: false,
    });
    // In the mode Commit fixed, even when the Recipe makes the other kind.
    expect(reappliedFinishing(applied, "caption_only")?.settings.minScore).toBe(0);
  });

  test("the label says what finishes and for what; the detail names the export and the copy", () => {
    const label = (platform: string) => ({ tiktok: "TikTok", instagram_reels: "Instagram Reels" })[platform] ?? platform;
    expect(describeImportFinishing(FINISHES.finishing!, "clip", label)).toEqual({ label: "Finish top 3 for the queue", detail: "1080p export · copy for TikTok and Instagram Reels" });
    const single = finishingSettingsSchema.parse({ topClips: 1, minScore: 70, aspectRatios: ["9:16", "1:1"], resolution: "720p" });
    expect(describeImportFinishing(single, "clip", label)).toEqual({ label: "Finish the top clip scoring 70+ for review", detail: "720p export in 9:16 and 1:1" });
    expect(describeImportFinishing(single, "caption_only", label)).toEqual({ label: "Finish the captioned video for review", detail: "720p export in 9:16 and 1:1" });
  });
});
