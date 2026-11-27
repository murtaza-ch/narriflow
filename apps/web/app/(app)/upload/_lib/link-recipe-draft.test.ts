import { describe, expect, test } from "bun:test";
import { buildGenerationContentPack, type RecipeSnapshot } from "@narriflow/validators";
import { linkRecipeDraftKey, readLinkRecipeDraft, resumedLinkRecipe, writeLinkRecipeDraft } from "./link-recipe-draft";
import { recipeFormSettings } from "./recipe-settings";
import { recipeCopy, resolveRecipeChoice, resumedRecipeForm } from "./upload-recipe-form";

const BRAND = "00000000-0000-4000-8000-0000000000b1";
const RECIPE: RecipeSnapshot = {
  id: "00000000-0000-4000-8000-0000000000e1",
  workspaceId: "00000000-0000-4000-8000-0000000000c1",
  name: "Weekly show",
  revision: 4,
  brandProfileId: BRAND,
  languageCode: "en",
  contentPack: buildGenerationContentPack({ defaultAspectRatio: "1:1", captionPreset: "karaoke" }),
  finishing: null,
  ruleCount: 0,
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
};

function memoryStorage() {
  const items = new Map<string, string>();
  return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value) };
}

describe("the Recipe a link import was set up from", () => {
  test("comes back after a reload with its exact revision and the brand chosen at Commit", () => {
    const storage = memoryStorage();
    const key = linkRecipeDraftKey("w1", "p1");
    writeLinkRecipeDraft(key, { applied: { source: { kind: "recipe", recipe: RECIPE }, settings: recipeFormSettings(RECIPE) }, brandProfileId: BRAND }, storage);
    const kept = readLinkRecipeDraft(key, storage);
    expect(kept?.brandProfileId).toBe(BRAND);
    expect(kept?.applied?.source).toEqual({ kind: "recipe", recipe: RECIPE });
    expect(kept?.applied?.settings).toEqual(recipeFormSettings(RECIPE));
  });

  test("a starter comes back by id; no Recipe, nothing stored, or broken storage reopen with no Recipe", () => {
    const storage = memoryStorage();
    const starter = resolveRecipeChoice({ kind: "starter", id: "webinar-highlights" }, [])!;
    writeLinkRecipeDraft("s", { applied: { source: starter, settings: recipeFormSettings({ ...RECIPE, ...("base" in starter ? starter.base : {}) }) }, brandProfileId: null }, storage);
    expect(readLinkRecipeDraft("s", storage)?.applied?.source).toEqual(starter);
    writeLinkRecipeDraft("none", { applied: null, brandProfileId: BRAND }, storage);
    expect(readLinkRecipeDraft("none", storage)).toEqual({ applied: null, brandProfileId: BRAND });
    expect(readLinkRecipeDraft("missing", storage)).toBeNull();
    storage.setItem("broken", "{nope");
    expect(readLinkRecipeDraft("broken", storage)).toBeNull();
    expect(linkRecipeDraftKey("w2", "p1")).not.toBe(linkRecipeDraftKey("w1", "p1"));
  });
});

describe("a resumed Configure in a tab with nothing stored", () => {
  test("keeps the brand the Project froze at Commit, so Save as recipe saves it", () => {
    const kept = resumedLinkRecipe("missing", BRAND, memoryStorage());
    expect(kept).toEqual({ applied: null, brandProfileId: BRAND });
    const form = resumedRecipeForm({ languageCode: "en", contentPack: RECIPE.contentPack }, kept);
    const copy = recipeCopy(form, "From Configure", { finishingAvailable: false, canManagePublishing: false, reviewRoundsAvailable: false });
    expect("input" in copy && copy.input.brandProfileId).toBe(BRAND);
  });

  test("this tab's stored record still wins", () => {
    const storage = memoryStorage();
    writeLinkRecipeDraft("p1", { applied: null, brandProfileId: null }, storage);
    expect(resumedLinkRecipe("p1", BRAND, storage)).toEqual({ applied: null, brandProfileId: null });
  });
});
