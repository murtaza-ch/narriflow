import { describe, expect, test } from "bun:test";
import { buildGenerationContentPack, finishingSettingsSchema, type RecipeSnapshot } from "@narriflow/validators";
import { buildUploadGenerationContext } from "./content-pack-form";
import { blankFormSettings, blankSaveBase, formDiffers, recipeFormSettings, recipeInputFromForm } from "./recipe-settings";

const BRAND_PROFILE_ID = "00000000-0000-4000-8000-0000000000b1";
const PRO = { finishingAvailable: true };

describe("filling the setup form from a Recipe", () => {
  test("maps the Recipe's language, Brand Profile, and clip settings onto the form's fields", () => {
    const contentPack = buildGenerationContentPack({ clipCountTarget: 6, clipLengthPreset: "under_30s", defaultAspectRatio: "1:1", autoHook: false, removeSilences: true, removeFillerWords: true, addEmojis: true, specificMoments: "the demo", mode: "caption_only" });
    const settings = recipeFormSettings({ languageCode: "es", brandProfileId: BRAND_PROFILE_ID, contentPack: { ...contentPack, toneConstraints: ["punchy", "warm"] } });
    expect(settings).toEqual({
      languageCode: "es",
      brandProfileId: BRAND_PROFILE_ID,
      clip: {
        mode: "caption_only", clipLengthPreset: "under_30s", captionPreset: "brand_default", defaultAspectRatio: "1:1", autoHook: false, removeSilences: true, removeFillerWords: true, addEmojis: true,
        specificMoments: "the demo", platformTargets: ["tiktok", "youtube_shorts", "instagram_reels"], clipCountTarget: 6, toneConstraints: "punchy, warm",
      },
    });
  });

  test("an undetected language fills as auto, and no Recipe reference or source-specific range travels with the form", () => {
    const settings = recipeFormSettings({ languageCode: null, brandProfileId: null, contentPack: buildGenerationContentPack() });
    expect(settings.languageCode).toBe("auto");
    expect(settings.brandProfileId).toBeNull();
    expect(JSON.stringify(settings)).not.toMatch(/recipe|processingStartSec|processingEndSec/i);
  });

  test("the submitted settings are the explicit ones the form builds, so they equal the Recipe's when untouched", () => {
    const contentPack = buildGenerationContentPack({ clipCountTarget: 8, clipLengthPreset: "30_to_60s", autoHook: false, removeSilences: true, addEmojis: true });
    const filled = recipeFormSettings({ languageCode: "en", brandProfileId: null, contentPack: { ...contentPack, toneConstraints: ["concise", "conversational"] } });
    const submitted = buildUploadGenerationContext({
      languageCode: filled.languageCode, mode: filled.clip.mode, clipLengthPreset: filled.clip.clipLengthPreset, autoHook: filled.clip.autoHook, removeSilences: filled.clip.removeSilences, removeFillerWords: filled.clip.removeFillerWords, addEmojis: filled.clip.addEmojis, specificMoments: filled.clip.specificMoments,
      processingStartSec: null, processingEndSec: null, captionPreset: filled.clip.captionPreset, brandTemplateId: null, brandProfileId: filled.brandProfileId,
      defaultAspectRatio: filled.clip.defaultAspectRatio, clipCountTarget: filled.clip.clipCountTarget, platformTargets: filled.clip.platformTargets, toneConstraints: filled.clip.toneConstraints,
    });
    expect(submitted.languageCode).toBe("en");
    expect(submitted.contentPack).toMatchObject({ clipCountTarget: 8, clipLengthPreset: "30_to_60s", autoHook: false, removeSilences: true, removeFillerWords: false, addEmojis: true, defaultAspectRatio: "9:16" });
  });
});

function recipe(overrides: Partial<RecipeSnapshot> = {}): RecipeSnapshot {
  return {
    id: "00000000-0000-4000-8000-0000000000e1",
    workspaceId: "00000000-0000-4000-8000-0000000000c1",
    name: "Weekly show",
    revision: 2,
    brandProfileId: BRAND_PROFILE_ID,
    languageCode: "en",
    contentPack: {
      ...buildGenerationContentPack({ clipCountTarget: 6, clipLengthPreset: "30_to_60s", defaultAspectRatio: "1:1", removeSilences: true }),
      // Tuned by hand outside the form: a save must keep it.
      maxDurationSec: 75,
      toneConstraints: ["punchy", "warm"],
    },
    finishing: finishingSettingsSchema.parse({ topClips: 3, delivery: "ready_to_review" }),
    ruleCount: 0,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("drift between the form and its Recipe", () => {
  test("an untouched form matches the Recipe it was filled from", () => {
    const settings = recipeFormSettings(recipe());
    expect(formDiffers(settings, recipeFormSettings(recipe()))).toBe(false);
  });

  test("any Recipe field the form holds marks it changed, including the format", () => {
    const base = recipeFormSettings(recipe());
    expect(formDiffers({ ...base, languageCode: "fr" }, base)).toBe(true);
    expect(formDiffers({ ...base, clip: { ...base.clip, defaultAspectRatio: "9:16" } }, base)).toBe(true);
    expect(formDiffers({ ...base, clip: { ...base.clip, clipCountTarget: 7 } }, base)).toBe(true);
    expect(formDiffers({ ...base, clip: { ...base.clip, mode: "caption_only" } }, base)).toBe(true);
  });

  test("the brand never marks the Recipe changed on its own", () => {
    const base = recipeFormSettings(recipe());
    expect(formDiffers({ ...base, brandProfileId: null }, base)).toBe(false);
  });

  test("writing the same settings differently is no change: tone spacing, platform order, trailing spaces, empty lists the submit fills in", () => {
    const base = recipeFormSettings(recipe());
    expect(formDiffers({ ...base, clip: { ...base.clip, toneConstraints: "punchy,warm " } }, base)).toBe(false);
    expect(formDiffers({ ...base, clip: { ...base.clip, platformTargets: [...base.clip.platformTargets].reverse() } }, base)).toBe(false);
    expect(formDiffers({ ...base, clip: { ...base.clip, specificMoments: "  " } }, base)).toBe(false);
    const plain = blankFormSettings("clip", null);
    expect(formDiffers({ ...plain, clip: { ...plain.clip, toneConstraints: "", platformTargets: [] } }, plain)).toBe(false);
  });
});

describe("saving the form as a Recipe", () => {
  test("round trip: the saved input fills the form back exactly as it was", () => {
    const saved = recipe();
    const form = recipeFormSettings(saved);
    const edited = {
      ...form,
      languageCode: "es",
      brandProfileId: null,
      clip: { ...form.clip, clipCountTarget: 12, clipLengthPreset: "under_30s" as const, defaultAspectRatio: "16:9" as const, addEmojis: true, specificMoments: "the demo", toneConstraints: "calm, clear" },
    };
    const result = recipeInputFromForm(edited, saved, saved.name, PRO);
    if ("error" in result) throw new Error(result.error);
    const filledBack = recipeFormSettings({ ...result.input, languageCode: result.input.languageCode ?? null, brandProfileId: result.input.brandProfileId ?? null });
    expect(filledBack).toEqual(edited);
    expect(formDiffers(filledBack, edited)).toBe(false);
  });

  test("what the form does not hold carries over from the Recipe being updated", () => {
    const saved = recipe();
    const form = recipeFormSettings(saved);
    const result = recipeInputFromForm({ ...form, clip: { ...form.clip, addEmojis: true } }, saved, saved.name, PRO);
    if ("error" in result) throw new Error(result.error);
    expect(result.input.finishing).toEqual(saved.finishing);
    // The length did not change, so its hand-tuned range stays.
    expect(result.input.contentPack.maxDurationSec).toBe(75);
    expect(result.input.contentPack.toneConstraints).toEqual(["punchy", "warm"]);
    expect(result.input.name).toBe("Weekly show");
  });

  test("a new Recipe from a form with no Recipe has no Finishing and the name given", () => {
    const result = recipeInputFromForm(blankFormSettings("caption_only", BRAND_PROFILE_ID), blankSaveBase(), "  Captions  ", PRO);
    if ("error" in result) throw new Error(result.error);
    expect(result.input).toMatchObject({ name: "Captions", brandProfileId: BRAND_PROFILE_ID, languageCode: null, finishing: null });
    expect(result.input.contentPack.mode).toBe("caption_only");
  });

  test("below Pro a Recipe saved from the form has no Finishing, even from one that has it", () => {
    const saved = recipe();
    expect(saved.finishing).not.toBeNull();
    const result = recipeInputFromForm(recipeFormSettings(saved), saved, "Weekly show (copy)", { finishingAvailable: false });
    if ("error" in result) throw new Error(result.error);
    expect(result.input.finishing).toBeNull();
  });

  test("a saved tone entry with a comma stays one entry while the form's tone is unchanged", () => {
    const saved = recipe({ contentPack: { ...recipe().contentPack, toneConstraints: ["warm, but direct"] } });
    const form = recipeFormSettings(saved);
    const same = recipeInputFromForm({ ...form, clip: { ...form.clip, addEmojis: true } }, saved, saved.name, PRO);
    if ("error" in same) throw new Error(same.error);
    expect(same.input.contentPack.toneConstraints).toEqual(["warm, but direct"]);
    const changed = recipeInputFromForm({ ...form, clip: { ...form.clip, toneConstraints: "warm, but direct, concise" } }, saved, saved.name, PRO);
    if ("error" in changed) throw new Error(changed.error);
    expect(changed.input.contentPack.toneConstraints).toEqual(["warm", "but direct", "concise"]);
  });

  test("settings a Recipe cannot hold say what to fix instead of saving", () => {
    const form = blankFormSettings("clip", null);
    const result = recipeInputFromForm({ ...form, clip: { ...form.clip, clipCountTarget: 40 } }, blankSaveBase(), "Too many", PRO);
    expect(result).toEqual({ error: "Clips per video must be between 3 and 30." });
  });
});
