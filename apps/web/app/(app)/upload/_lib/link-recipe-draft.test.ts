import { describe, expect, test } from "bun:test";
import { buildGenerationContentPack, type RecipeSnapshot } from "@narriflow/validators";
import { linkRecipeDraftKey, readLinkRecipeDraft, writeLinkRecipeDraft } from "./link-recipe-draft";
import { recipeFormSettings } from "./recipe-settings";
import { resolveRecipeChoice } from "./upload-recipe-form";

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
