import { describe, expect, test } from "bun:test";
import { describeRecipe, type DescribeRecipeContext } from "./describe-recipe";
import { emptyRecipeDraft, type RecipeDraft } from "./recipe-form";

const context: DescribeRecipeContext = {
  brandName: "Acme",
  languageName: (code) => (code === "en" ? "English" : code),
  platformLabel: (platform) => (platform === "tiktok" ? "TikTok" : platform),
  finishingAvailable: true,
};

const draft = (patch: Partial<RecipeDraft> = {}): RecipeDraft => ({ ...emptyRecipeDraft("brand"), name: "Show", ...patch });

describe("describeRecipe", () => {
  test("a blank Recipe: what it finds, how it looks, and that clips wait for review", () => {
    expect(describeRecipe(draft(), context)).toEqual([
      "Finds 10 clips that open on a hook.",
      "Captions in the Acme look, 9:16.",
      "Clips wait in the Project for you to review.",
    ]);
  });

  test("length, moments, language, cleanup, a built-in look and emojis all show", () => {
    const [find, look] = describeRecipe(
      draft({ clipLengthPreset: "30_to_60s", specificMoments: "pricing", languageCode: "en", removeSilences: true, removeFillerWords: true, captionPreset: "headline", addEmojis: true, defaultAspectRatio: "1:1" }),
      context,
    );
    expect(find).toBe("Finds 10 clips of 30–60 s that match the moments you described and open on a hook in English speech.");
    expect(look).toBe("Removes silences and filler words, then captions in the Headline style with emojis, 1:1.");
  });

  test("caption only says the whole video becomes one clip", () => {
    expect(describeRecipe(draft({ mode: "caption_only", clipCountTarget: "12" }), context)[0]).toBe("Captions the whole video as one clip.");
  });

  test("no brand reads as the default look", () => {
    expect(describeRecipe(draft({ brandProfileId: null }), { ...context, brandName: null })[1]).toBe("Captions in the default look, 9:16.");
  });

  test("finishing names the picks, formats, copy and delivery", () => {
    const finishing = { ...draft().finishing, enabled: true, topClips: "3", minScore: "60", aspectRatios: ["9:16" as const, "1:1" as const], copyPlatforms: ["tiktok" as const] };
    expect(describeRecipe(draft({ finishing }), context)[2]).toBe("Then exports the top 3 clips scoring 60+ in 9:16 and 1:1 with copy for TikTok, and leaves them ready to review.");
    expect(describeRecipe(draft({ finishing: { ...finishing, delivery: "propose_to_queue", queueAccountIds: ["a"] } }), context)[2]).toContain("proposes them to 1 queue account.");
    expect(describeRecipe(draft({ finishing: { ...finishing, delivery: "send_review_round" } }), context)[2]).toContain("sends them to reviewers.");
    // Below Pro the settings are kept but don't run.
    expect(describeRecipe(draft({ finishing }), { ...context, finishingAvailable: false })[2]).toBe("Finishing is saved but needs the Pro plan to run.");
  });

  test("a count mid-edit doesn't produce nonsense", () => {
    expect(describeRecipe(draft({ clipCountTarget: "", autoHook: false }), context)[0]).toBe("Finds clips.");
  });
});
