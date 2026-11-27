import { describe, expect, test } from "bun:test";
import { buildGenerationContentPack, finishingSettingsSchema, type RecipeSnapshot } from "@narriflow/validators";
import { blankFormSettings, copyFinishing, importContentPack, recipeEdits, recipeFormSettings } from "./recipe-settings";

const BRAND_PROFILE_ID = "00000000-0000-4000-8000-0000000000b1";
const NO_RANGE = { processingStartSec: null, processingEndSec: null };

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
      // Tuned by hand outside the form: an import and a save must keep it.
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
    expect(JSON.stringify(settings)).not.toMatch(/recipe|processingStartSec|processingEndSec/i);
  });
});

describe("what an import submits", () => {
  test("an untouched Recipe submits exactly its own pack, hand-tuned durations included", () => {
    const saved = recipe({ contentPack: { ...buildGenerationContentPack({ clipLengthPreset: "auto" }), clipDurationSecTarget: 25, preferredMaxDurationSec: 30, maxDurationSec: 32 } });
    const submitted = importContentPack(recipeFormSettings(saved).clip, saved.contentPack, NO_RANGE);
    expect(submitted).toEqual(saved.contentPack);
    expect(submitted.maxDurationSec).toBe(32);
  });

  test("a saved empty tone list is submitted empty, not as the browser's default tone", () => {
    const saved = recipe({ contentPack: { ...recipe().contentPack, toneConstraints: [] } });
    expect(importContentPack(recipeFormSettings(saved).clip, saved.contentPack, NO_RANGE).toneConstraints).toEqual([]);
  });

  test("a cleared platform list submits the Recipe's platforms; a reordered one keeps the Recipe's order", () => {
    const saved = recipe({ contentPack: { ...recipe().contentPack, platformTargets: ["youtube_shorts"] } });
    const { clip } = recipeFormSettings(saved);
    expect(importContentPack({ ...clip, platformTargets: [] }, saved.contentPack, NO_RANGE).platformTargets).toEqual(["youtube_shorts"]);
    const three = recipe();
    const reversed = [...recipeFormSettings(three).clip.platformTargets].reverse();
    expect(importContentPack({ ...recipeFormSettings(three).clip, platformTargets: reversed }, three.contentPack, NO_RANGE).platformTargets).toEqual(three.contentPack.platformTargets);
  });

  test("a new length replaces the range it implies; the source's processing range always travels", () => {
    const saved = recipe();
    const { clip } = recipeFormSettings(saved);
    const submitted = importContentPack({ ...clip, clipLengthPreset: "under_30s" }, saved.contentPack, { processingStartSec: 5, processingEndSec: 65 });
    expect(submitted.maxDurationSec).not.toBe(75);
    expect(submitted).toMatchObject({ clipLengthPreset: "under_30s", processingStartSec: 5, processingEndSec: 65 });
  });

  test("a saved tone entry with a comma stays one entry while the words are unchanged", () => {
    const saved = recipe({ contentPack: { ...recipe().contentPack, toneConstraints: ["warm, but direct"] } });
    const { clip } = recipeFormSettings(saved);
    expect(importContentPack(clip, saved.contentPack, NO_RANGE).toneConstraints).toEqual(["warm, but direct"]);
    expect(importContentPack({ ...clip, toneConstraints: "warm, but direct, concise" }, saved.contentPack, NO_RANGE).toneConstraints).toEqual(["warm", "but direct", "concise"]);
  });
});

describe("what the form changes on its Recipe", () => {
  test("an untouched form changes nothing", () => {
    expect(recipeEdits(recipeFormSettings(recipe()), recipe())).toEqual({});
  });

  test("a language-only edit changes only the language, even over a saved empty tone list", () => {
    const saved = recipe({ contentPack: { ...recipe().contentPack, toneConstraints: [] } });
    const form = recipeFormSettings(saved);
    expect(recipeEdits({ ...form, languageCode: "fr" }, saved)).toEqual({ languageCode: "fr" });
    expect(recipeEdits({ ...form, languageCode: "auto" }, saved)).toEqual({ languageCode: null });
  });

  test("a clip edit sends the Recipe's pack with only that field changed", () => {
    const saved = recipe();
    const form = recipeFormSettings(saved);
    expect(recipeEdits({ ...form, clip: { ...form.clip, addEmojis: true } }, saved)).toEqual({ contentPack: { ...saved.contentPack, addEmojis: true } });
  });

  test("writing the same settings differently is no change: tone spacing, platform order, trailing spaces", () => {
    const saved = recipe();
    const form = recipeFormSettings(saved);
    expect(recipeEdits({ ...form, clip: { ...form.clip, toneConstraints: "punchy,warm " } }, saved)).toEqual({});
    expect(recipeEdits({ ...form, clip: { ...form.clip, platformTargets: [...form.clip.platformTargets].reverse() } }, saved)).toEqual({});
    expect(recipeEdits({ ...form, clip: { ...form.clip, specificMoments: "  " } }, saved)).toEqual({});
  });

  test("the brand never counts as a change on its own", () => {
    expect(recipeEdits({ ...recipeFormSettings(recipe()), brandProfileId: null }, recipe())).toEqual({});
  });

  test("the plain form matches the plain settings", () => {
    const plain = blankFormSettings("clip", null);
    expect(recipeEdits(plain, { languageCode: null, contentPack: buildGenerationContentPack() })).toEqual({});
  });
});

describe("the Finishing a copy saves", () => {
  const ACCOUNT = "00000000-0000-4000-8000-0000000000d1";
  const ALL = { finishingAvailable: true, canManagePublishing: true, reviewRoundsAvailable: true };
  const queue = finishingSettingsSchema.parse({ topClips: 3, delivery: "propose_to_queue", queueAccountIds: [ACCOUNT] });
  const review = finishingSettingsSchema.parse({ topClips: 2, delivery: "send_review_round" });

  test("is kept as saved when the person can use all of it", () => {
    expect(copyFinishing(queue, ALL)).toEqual({ finishing: queue, note: null });
  });

  test("below Pro it is dropped", () => {
    expect(copyFinishing(queue, { ...ALL, finishingAvailable: false })).toEqual({ finishing: null, note: null });
  });

  test("queue delivery without publishing rights stops at review, and says so", () => {
    const copy = copyFinishing(queue, { ...ALL, canManagePublishing: false });
    expect(copy.finishing).toEqual({ ...queue, delivery: "ready_to_review", queueAccountIds: [] });
    expect(copy.note).toMatch(/can't manage publishing/);
  });

  test("review-round delivery below Review Rooms stops at review, and says so", () => {
    const copy = copyFinishing(review, { ...ALL, reviewRoundsAvailable: false });
    expect(copy.finishing).toEqual({ ...review, delivery: "ready_to_review", queueAccountIds: [] });
    expect(copy.note).toMatch(/review rooms/);
  });
});
