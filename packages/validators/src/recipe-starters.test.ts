import { describe, expect, test } from "bun:test";
import { recipeInputSchema } from "./recipe";
import { getRecipeStarter, RECIPE_STARTERS } from "./recipe-starters";

describe("Recipe starters", () => {
  test("every starter is a valid Recipe input without a brand, so the Workspace default applies", () => {
    expect(RECIPE_STARTERS.length).toBeGreaterThanOrEqual(5);
    for (const starter of RECIPE_STARTERS) {
      const parsed = recipeInputSchema.safeParse(starter.input);
      expect(parsed.success, starter.id).toBe(true);
      expect("brandProfileId" in starter.input, starter.id).toBe(false);
      expect(starter.input.name).toBe(starter.name);
      expect(starter.tagline.length).toBeGreaterThan(0);
    }
  });

  test("ids are unique and resolve; an unknown id does not", () => {
    const ids = RECIPE_STARTERS.map((starter) => starter.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(getRecipeStarter("ready-to-post")?.input.finishing).toMatchObject({ topClips: 3, delivery: "ready_to_review" });
    // Only the starter whose text promises a number limits the clips.
    expect(RECIPE_STARTERS.filter((starter) => starter.input.contentPack.maxClips != null).map((starter) => starter.id)).toEqual(["podcast-to-shorts"]);
    expect(getRecipeStarter("captions-only")?.input.contentPack.mode).toBe("caption_only");
    expect(getRecipeStarter("nope")).toBeUndefined();
    expect(getRecipeStarter(null)).toBeUndefined();
  });
});
