import { describe, expect, test } from "bun:test";
import { buildGenerationContentPack, finishingSettingsSchema, type RecipeSnapshot } from "@narriflow/validators";
import { describeRecipeWarnings, draftFromRecipe, emptyRecipeDraft, recipeChanges, recipeFromDraft } from "./recipe-form";

const BRAND_PROFILE_ID = "00000000-0000-4000-8000-0000000000b1";

function recipe(overrides: Partial<RecipeSnapshot> = {}): RecipeSnapshot {
  return {
    id: "00000000-0000-4000-8000-0000000000e1",
    workspaceId: "00000000-0000-4000-8000-0000000000c1",
    name: "Weekly show",
    revision: 2,
    brandProfileId: BRAND_PROFILE_ID,
    languageCode: "en",
    contentPack: buildGenerationContentPack({ clipCountTarget: 6, defaultAspectRatio: "1:1" }),
    finishing: null,
    ruleCount: 0,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("Recipe form", () => {
  test("a blank form starts from the Workspace default Brand Profile and saves the default generation settings", () => {
    const draft = { ...emptyRecipeDraft(BRAND_PROFILE_ID), name: "  Weekly show  " };
    const result = recipeFromDraft(draft);
    if ("error" in result) throw new Error(result.error);
    expect(result.input).toMatchObject({ name: "Weekly show", brandProfileId: BRAND_PROFILE_ID, languageCode: null, finishing: null });
    expect(result.input.contentPack).toMatchObject({ clipCountTarget: 10, defaultAspectRatio: "9:16", clipLengthPreset: "auto", autoHook: true, removeSilences: false, removeFillerWords: false, addEmojis: false });
  });

  test("an edit opens as the saved draft and round-trips to the same settings", () => {
    const saved = recipe({ finishing: finishingSettingsSchema.parse({ topClips: 2 }) });
    const result = recipeFromDraft(draftFromRecipe(saved), saved.contentPack);
    if ("error" in result) throw new Error(result.error);
    expect(recipeChanges(result.input, saved, false)).toEqual({});
  });

  test("opening finishing that saved no export format is not an edit of it", () => {
    const saved = recipe({ finishing: finishingSettingsSchema.parse({ topClips: 2 }) });
    const opened = draftFromRecipe(saved);
    const result = recipeFromDraft({ ...opened, name: "Renamed" }, saved.contentPack);
    if ("error" in result) throw new Error(result.error);
    expect(recipeChanges(result.input, saved, false)).toEqual({ name: "Renamed" });
    // Turning a field in the finishing section is.
    const edited = recipeFromDraft({ ...opened, finishing: { ...opened.finishing, topClips: "4" } }, saved.contentPack);
    if ("error" in edited) throw new Error(edited.error);
    expect(recipeChanges(edited.input, saved, true)).toMatchObject({ finishing: { topClips: 4 } });
  });

  test("changing the clip length replaces the duration range; leaving it keeps a hand-tuned one", () => {
    const tuned = recipe({ contentPack: { ...buildGenerationContentPack(), maxDurationSec: 80, preferredMaxDurationSec: 70 } });
    const kept = recipeFromDraft(draftFromRecipe(tuned), tuned.contentPack);
    if ("error" in kept) throw new Error(kept.error);
    expect(kept.input.contentPack).toMatchObject({ maxDurationSec: 80, preferredMaxDurationSec: 70 });

    const changed = recipeFromDraft({ ...draftFromRecipe(tuned), clipLengthPreset: "under_30s" }, tuned.contentPack);
    if ("error" in changed) throw new Error(changed.error);
    expect(changed.input.contentPack).toMatchObject({ clipLengthPreset: "under_30s", maxDurationSec: 35, preferredMaxDurationSec: 30 });
  });

  test("silence and filler-word removal round-trip through the draft", () => {
    const saved = recipe({ contentPack: buildGenerationContentPack({ removeSilences: true, removeFillerWords: true }) });
    const opened = draftFromRecipe(saved);
    expect(opened).toMatchObject({ removeSilences: true, removeFillerWords: true });
    const result = recipeFromDraft({ ...opened, removeFillerWords: false }, saved.contentPack);
    if ("error" in result) throw new Error(result.error);
    expect(result.input.contentPack).toMatchObject({ removeSilences: true, removeFillerWords: false });
  });

  test("Add emojis opens from the saved Recipe and saves what the switch says", () => {
    const saved = recipe({ contentPack: buildGenerationContentPack({ addEmojis: true }) });
    const opened = draftFromRecipe(saved);
    expect(opened.addEmojis).toBe(true);
    const off = recipeFromDraft({ ...opened, addEmojis: false }, saved.contentPack);
    if ("error" in off) throw new Error(off.error);
    expect(off.input.contentPack.addEmojis).toBe(false);
    expect(recipeChanges(off.input, saved, false)).toMatchObject({ contentPack: { addEmojis: false } });
    const on = recipeFromDraft({ ...emptyRecipeDraft(null), name: "Show", addEmojis: true });
    if ("error" in on) throw new Error(on.error);
    expect(on.input.contentPack.addEmojis).toBe(true);
  });

  test("says what to fix instead of sending a bad Recipe", () => {
    const draft = emptyRecipeDraft(null);
    expect(recipeFromDraft({ ...draft, name: " " })).toEqual({ error: "Recipe name is required." });
    expect(recipeFromDraft({ ...draft, name: "Show", clipCountTarget: "2" })).toEqual({ error: "Clips per video must be between 3 and 30." });
    expect(recipeFromDraft({ ...draft, name: "Show", finishing: { ...draft.finishing, enabled: true, topClips: "0" } })).toEqual({ error: "Finish between 1 and 10 clips per video." });
  });

  test("a PATCH carries only the fields the form changed", () => {
    const saved = recipe();
    const draft = { ...draftFromRecipe(saved), name: "Renamed", brandProfileId: null };
    const result = recipeFromDraft(draft, saved.contentPack);
    if ("error" in result) throw new Error(result.error);
    expect(recipeChanges(result.input, saved, false)).toEqual({ name: "Renamed", brandProfileId: null });
  });

  test("a save's warning names the rules that will finish without proposing posts", () => {
    expect(describeRecipeWarnings([])).toBeNull();
    const message = describeRecipeWarnings([{ code: "rules_cannot_propose", ruleIds: ["00000000-0000-4000-8000-0000000000a1"], ruleNames: ["Member's rule", "Other rule"] }]);
    expect(message).toContain("Member's rule, Other rule can't propose posts");
    expect(message).toContain("still export clips and write copy");
  });

  test("moments, platforms, tone, caption style and mode round-trip through the draft", () => {
    const saved = recipe({
      contentPack: {
        ...buildGenerationContentPack({ mode: "caption_only", specificMoments: "When they talk about pricing", captionPreset: "headline" }),
        platformTargets: ["tiktok", "facebook_reels"],
        toneConstraints: ["energetic", "funny"],
      },
    });
    const opened = draftFromRecipe(saved);
    expect(opened).toMatchObject({ mode: "caption_only", specificMoments: "When they talk about pricing", platformTargets: ["tiktok", "facebook_reels"], toneConstraints: "energetic, funny", captionPreset: "headline" });
    const same = recipeFromDraft(opened, saved.contentPack);
    if ("error" in same) throw new Error(same.error);
    expect(recipeChanges(same.input, saved, false)).toEqual({});

    const edited = recipeFromDraft(
      { ...opened, mode: "clip", specificMoments: "  Bold claims  ", platformTargets: ["youtube_shorts"], toneConstraints: "serious, educational", captionPreset: "brand_default" },
      saved.contentPack,
    );
    if ("error" in edited) throw new Error(edited.error);
    expect(edited.input.contentPack).toMatchObject({ mode: "clip", specificMoments: "Bold claims", platformTargets: ["youtube_shorts"], toneConstraints: ["serious", "educational"], captionPreset: "brand_default" });
  });

  test("settings the form doesn't show carry over from a Recipe made by the API", () => {
    const saved = recipe({
      contentPack: {
        ...buildGenerationContentPack({ specificMoments: "pricing " }),
        toneConstraints: ["warm, but direct"],
        processingStartSec: 30,
        processingEndSec: 600,
        outputTypes: ["short_clip", "quote_cards"],
      },
    });
    const result = recipeFromDraft({ ...draftFromRecipe(saved), clipCountTarget: "12" }, saved.contentPack);
    if ("error" in result) throw new Error(result.error);
    expect(result.input.contentPack).toMatchObject({ processingStartSec: 30, processingEndSec: 600, outputTypes: saved.contentPack.outputTypes, clipCountTarget: 12 });
    // Text the form would rewrite stays exactly as saved while untouched.
    expect(result.input.contentPack.toneConstraints).toEqual(["warm, but direct"]);
    expect(result.input.contentPack.specificMoments).toBe("pricing ");
    expect(recipeChanges(result.input, saved, false)).toEqual({ contentPack: result.input.contentPack });
  });

  test("a Recipe needs at least one platform", () => {
    expect(recipeFromDraft({ ...emptyRecipeDraft(null), name: "Show", platformTargets: [] })).toEqual({ error: "Choose at least one platform." });
  });
});
