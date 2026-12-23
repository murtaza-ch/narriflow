import { describe, expect, test } from "bun:test";
import { buildGenerationContentPack, defaultAiSpeechCleanup, finishingSettingsSchema, type RecipeSnapshot } from "@narriflow/validators";
import { SPEECH_CLEANUP_MODES, speechCleanupForMode } from "../../_shared/speech-cleanup-options";
import { blankContentPack, blankFormSettings, copyFinishing, importContentPack, recipeEdits, recipeFormSettings } from "./recipe-settings";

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
    contentPack: buildGenerationContentPack({ maxClips: 6, clipLengthRanges: ["30_to_59s"], defaultAspectRatio: "1:1", speechCleanup: { mode: "rule", pauses: "balanced", fillers: [] } }),
    finishing: finishingSettingsSchema.parse({ topClips: 3, delivery: "ready_to_review" }),
    ruleCount: 0,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("filling the setup form from a Recipe", () => {
  test("maps the Recipe's language, Brand Profile, and clip settings onto the form's fields", () => {
    const contentPack = buildGenerationContentPack({ maxClips: 6, clipLengthRanges: ["under_30s"], defaultAspectRatio: "1:1", autoHook: false, speechCleanup: { mode: "rule", pauses: "balanced", fillers: [] }, addEmojis: true, specificMoments: "the demo", mode: "caption_only" });
    const settings = recipeFormSettings({ languageCode: "es", brandProfileId: BRAND_PROFILE_ID, contentPack });
    expect(settings).toEqual({
      languageCode: "es",
      brandProfileId: BRAND_PROFILE_ID,
      clip: {
        mode: "caption_only", clipLengthRanges: ["under_30s"], captionPreset: "brand_default", defaultAspectRatio: "1:1", autoHook: false, speechCleanup: { mode: "rule", pauses: "balanced", fillers: [] }, addEmojis: true,
        specificMoments: "the demo", maxClips: 6,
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
  test("an untouched Recipe submits exactly its own pack, its clip limit and lengths included", () => {
    const saved = recipe({ contentPack: buildGenerationContentPack({ maxClips: 7, clipLengthRanges: ["under_30s", "90s_to_3m"] }) });
    const submitted = importContentPack(recipeFormSettings(saved).clip, saved.contentPack, NO_RANGE);
    expect(submitted).toEqual(saved.contentPack);
    expect(submitted).toMatchObject({ maxClips: 7, clipLengthRanges: ["under_30s", "90s_to_3m"] });
  });

  test("a new limit and new lengths replace the saved ones; the source's processing range always travels", () => {
    const saved = recipe();
    const { clip } = recipeFormSettings(saved);
    const submitted = importContentPack({ ...clip, maxClips: null, clipLengthRanges: ["under_30s"] }, saved.contentPack, { processingStartSec: 5, processingEndSec: 65 });
    expect(submitted).toMatchObject({ maxClips: null, clipLengthRanges: ["under_30s"], processingStartSec: 5, processingEndSec: 65 });
  });
});

describe("speech cleanup in the import form", () => {
  test("a new import without a Recipe starts with cleanup off, like the project drawer and a new Recipe", () => {
    expect(blankFormSettings("clip", null).clip.speechCleanup).toEqual({ mode: "off" });
    expect(blankFormSettings("caption_only", null).clip.speechCleanup).toEqual({ mode: "off" });
    expect(blankContentPack("clip").speechCleanup).toEqual({ mode: "off" });
    // Turning it on offers AI cleanup first.
    expect(SPEECH_CLEANUP_MODES.map((mode) => mode.value)).toEqual(["off", "ai", "rule"]);
    expect(speechCleanupForMode("ai")).toEqual(defaultAiSpeechCleanup());
  });

  test("a caption-only import never takes a choice the form hides, and a caption-only Recipe keeps its own", () => {
    const { clip } = blankFormSettings("clip", null);
    expect(importContentPack({ ...clip, mode: "caption_only", speechCleanup: defaultAiSpeechCleanup() }, blankContentPack("clip"), NO_RANGE).speechCleanup).toEqual({ mode: "off" });
    const rule = { mode: "rule", pauses: "balanced", fillers: [] } as const;
    const captions = recipe({ contentPack: buildGenerationContentPack({ mode: "caption_only", speechCleanup: rule }) });
    expect(importContentPack(recipeFormSettings(captions).clip, captions.contentPack, NO_RANGE).speechCleanup).toEqual(rule);
  });
});

describe("what the form changes on its Recipe", () => {
  test("an untouched form changes nothing", () => {
    expect(recipeEdits(recipeFormSettings(recipe()), recipe())).toEqual({});
  });

  test("a language-only edit changes only the language", () => {
    const saved = recipe();
    const form = recipeFormSettings(saved);
    expect(recipeEdits({ ...form, languageCode: "fr" }, saved)).toEqual({ languageCode: "fr" });
    expect(recipeEdits({ ...form, languageCode: "auto" }, saved)).toEqual({ languageCode: null });
  });

  test("a clip edit sends the Recipe's pack with only that field changed", () => {
    const saved = recipe();
    const form = recipeFormSettings(saved);
    expect(recipeEdits({ ...form, clip: { ...form.clip, addEmojis: true } }, saved)).toEqual({ contentPack: { ...saved.contentPack, addEmojis: true } });
  });

  test("trailing spaces in the moments are no change", () => {
    const saved = recipe();
    const form = recipeFormSettings(saved);
    expect(recipeEdits({ ...form, clip: { ...form.clip, specificMoments: "  " } }, saved)).toEqual({});
  });

  test("the brand never counts as a change on its own", () => {
    expect(recipeEdits({ ...recipeFormSettings(recipe()), brandProfileId: null }, recipe())).toEqual({});
  });

  test("the plain form matches the plain settings", () => {
    const plain = blankFormSettings("clip", null);
    expect(recipeEdits(plain, { languageCode: null, contentPack: blankContentPack("clip") })).toEqual({});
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
