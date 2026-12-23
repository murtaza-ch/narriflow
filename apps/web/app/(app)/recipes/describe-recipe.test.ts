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
  test("a blank Recipe leads with how many clips wait for review, then how they look", () => {
    expect(describeRecipe(draft(), context)).toEqual({
      outcome: "All good clips, waiting for your review",
      details: ["Clips that open on a hook.", "Captions in the Acme look, 9:16."],
    });
  });

  test("length, moments, language, cleanup, a built-in look and emojis all show", () => {
    const { details } = describeRecipe(
      draft({ clipLengthRanges: ["30_to_59s", "60_to_89s"], specificMoments: "pricing", languageCode: "en", speechCleanup: { mode: "rule", pauses: "balanced", fillers: ["hesitation"] }, captionPreset: "headline", addEmojis: true, defaultAspectRatio: "1:1" }),
      context,
    );
    expect(details).toEqual([
      "Clips of 30–59s, 60–89s that match the moments you described and open on a hook in English speech.",
      "Removes pauses and filler words, then captions in the Headline style with emojis, 1:1.",
    ]);
  });

  test("caption only says the whole video becomes one clip", () => {
    expect(describeRecipe(draft({ mode: "caption_only", maxClips: 12 }), context).outcome).toBe("The whole video as one captioned clip");
    expect(describeRecipe(draft({ mode: "caption_only", languageCode: "en" }), context).details[0]).toBe("Transcribed in English.");
  });

  test("no brand reads as the default look", () => {
    expect(describeRecipe(draft({ brandProfileId: null }), { ...context, brandName: null }).details).toContain("Captions in the default look, 9:16.");
  });

  test("finishing leads with the picks and where they go, then the pool, formats and copy on their own lines", () => {
    const finishing = { ...draft().finishing, enabled: true, topClips: "3", minScore: "60", aspectRatios: ["9:16" as const, "1:1" as const], copyPlatforms: ["tiktok" as const] };
    expect(describeRecipe(draft({ maxClips: 10, clipLengthRanges: ["30_to_59s"], finishing }), context)).toEqual({
      outcome: "Top 3 clips, ready for review",
      details: ["Picked from up to 10 clips of 30–59s that open on a hook.", "Captions in the Acme look, 9:16.", "Exports in 9:16 and 1:1, only clips scoring 60+.", "Copy for TikTok."],
    });
    expect(describeRecipe(draft({ finishing: { ...finishing, delivery: "propose_to_queue", queueAccountIds: ["a"] } }), context).outcome).toBe("Top 3 clips, proposed to 1 queue account");
    expect(describeRecipe(draft({ finishing: { ...finishing, delivery: "send_review_round" } }), context).outcome).toBe("Top 3 clips, sent to reviewers");
    // Below Pro the settings are kept but don't run, so the outcome is the plain clips.
    const below = describeRecipe(draft({ finishing }), { ...context, finishingAvailable: false });
    expect(below.outcome).toBe("All good clips, waiting for your review");
    expect(below.details.at(-1)).toBe("Finishing is saved but needs the Pro plan to run.");
  });
});
