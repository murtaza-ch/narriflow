import { describe, expect, test } from "bun:test";
import { CAPTION_PRESETS, DEFAULT_CAPTION_PRESET, type BrandTemplateSummary } from "@narriflow/validators";
import { draftFromCatalog, draftOfLook } from "./look-draft";
import { clearLookDraft, lookDraftKey, readLookDraft, writeLookDraft } from "./look-stored-draft";

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

const look: BrandTemplateSummary = {
  id: "10000000-0000-4000-8000-000000000001",
  userId: "20000000-0000-4000-8000-000000000001",
  name: "Bold pop",
  isBuiltIn: false,
  builtInKey: null,
  captionPreset: DEFAULT_CAPTION_PRESET,
  primaryColor: "#FFFFFF",
  secondaryColor: "#00FF88",
  accentColor: null,
  title: null,
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
};
const edited = (() => {
  const draft = draftOfLook(look);
  return { ...draft, input: { ...draft.input, name: "Bolder" } };
})();

describe("the unsaved look kept for this tab", () => {
  test("keys name the Workspace and the brand", () => {
    expect(lookDraftKey("w1", "p1")).toBe("narriflow:look-draft:w1:p1");
    expect(lookDraftKey("w2", "p1")).not.toBe(lookDraftKey("w1", "p1"));
  });

  test("an edit of a saved look comes back on the same save", () => {
    const storage = memoryStorage();
    writeLookDraft("k", edited, [look], storage);
    expect(readLookDraft("k", [look], storage)).toEqual(edited);
    clearLookDraft("k", storage);
    expect(readLookDraft("k", [look], storage)).toBeNull();
  });

  test("a look saved again since, or gone, drops the draft so it can't undo that save", () => {
    const storage = memoryStorage();
    writeLookDraft("k", edited, [look], storage);
    expect(readLookDraft("k", [{ ...look, updatedAt: "2026-11-02T00:00:00.000Z" }], storage)).toBeNull();
    expect(storage.items.has("k")).toBe(false);
    writeLookDraft("k", edited, [look], storage);
    expect(readLookDraft("k", [], storage)).toBeNull();
  });

  test("a new look from the catalog comes back unsaved", () => {
    const storage = memoryStorage();
    const draft = draftFromCatalog(CAPTION_PRESETS[0]!, { primaryColor: "#102A43", secondaryColor: "#F0B429" });
    writeLookDraft("k", draft, [], storage);
    expect(readLookDraft("k", [], storage)).toEqual(draft);
  });

  test("what isn't a draft, or matches the saved look, restores nothing; broken storage only loses the convenience", () => {
    const storage = memoryStorage();
    storage.setItem("broken", "{not json");
    expect(readLookDraft("broken", [look], storage)).toBeNull();
    storage.setItem("other", JSON.stringify({ templateId: null, savedAt: null, input: { name: 1 } }));
    expect(readLookDraft("other", [look], storage)).toBeNull();
    writeLookDraft("same", draftOfLook(look), [look], storage);
    expect(readLookDraft("same", [look], storage)).toBeNull();
    const throwing = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } };
    expect(() => writeLookDraft("k", edited, [look], throwing)).not.toThrow();
    expect(readLookDraft("k", [look], throwing)).toBeNull();
    expect(() => clearLookDraft("k", throwing)).not.toThrow();
  });
});
