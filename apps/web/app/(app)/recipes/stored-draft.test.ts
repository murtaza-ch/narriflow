import { describe, expect, test } from "bun:test";
import { emptyRecipeDraft } from "./recipe-form";
import { clearStoredDraft, readStoredDraft, storedDraftKey, writeStoredDraft } from "./stored-draft";

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

const opened = { ...emptyRecipeDraft(null), name: "Weekly show" };

describe("the unsaved Recipe draft kept for this tab", () => {
  test("keys name the Workspace and the Recipe, or the starter a new one came from", () => {
    expect(storedDraftKey("w1", { recipeId: "r1" })).toBe("narriflow:recipe-draft:w1:r1");
    expect(storedDraftKey("w1", { starterId: "ready-to-post" })).toBe("narriflow:recipe-draft:w1:new:ready-to-post");
    expect(storedDraftKey("w1", { starterId: null })).toBe("narriflow:recipe-draft:w1:new:blank");
    expect(storedDraftKey("w2", { recipeId: "r1" })).not.toBe(storedDraftKey("w1", { recipeId: "r1" }));
  });

  test("a draft written on a revision comes back on that revision", () => {
    const storage = memoryStorage();
    const edited = { ...opened, name: "Renamed", toneConstraints: ["warm, but direct"] };
    writeStoredDraft("k", { draft: edited, revision: 3 }, storage);
    expect(readStoredDraft("k", 3, opened, storage)).toEqual(edited);
    clearStoredDraft("k", storage);
    expect(readStoredDraft("k", 3, opened, storage)).toBeNull();
  });

  test("a draft made on an older revision is dropped, so it can't undo a newer save", () => {
    const storage = memoryStorage();
    writeStoredDraft("k", { draft: { ...opened, name: "Renamed" }, revision: 2 }, storage);
    expect(readStoredDraft("k", 3, opened, storage)).toBeNull();
    expect(storage.items.has("k")).toBe(false);
  });

  test("a nullable field cleared or filled is an edit, not a draft to discard", () => {
    const storage = memoryStorage();
    const branded = { ...emptyRecipeDraft("00000000-0000-4000-8000-0000000000b1"), name: "Weekly show" };
    // Changing a saved Brand to No brand, plus an unrelated rename.
    const noBrand = { ...branded, brandProfileId: null, name: "Renamed" };
    writeStoredDraft("brand", { draft: noBrand, revision: 3 }, storage);
    expect(readStoredDraft("brand", 3, branded, storage)).toEqual(noBrand);
    // The export formats follow the Recipe's own (null) instead of a list.
    const ownFormat = { ...opened, finishing: { ...opened.finishing, enabled: true, aspectRatios: null } };
    writeStoredDraft("formats", { draft: ownFormat, revision: 3 }, storage);
    expect(readStoredDraft("formats", 3, opened, storage)).toEqual(ownFormat);
    // A null where the draft holds a group of fields is still not a draft we wrote.
    writeStoredDraft("bad", { draft: { ...opened, finishing: null } as never, revision: 3 }, storage);
    expect(readStoredDraft("bad", 3, opened, storage)).toBeNull();
  });

  test("what isn't a draft, or matches what opened, restores nothing", () => {
    const storage = memoryStorage();
    storage.setItem("broken", "{not json");
    expect(readStoredDraft("broken", null, opened, storage)).toBeNull();
    storage.setItem("other", JSON.stringify({ draft: { name: "x" }, revision: null }));
    expect(readStoredDraft("other", null, opened, storage)).toBeNull();
    writeStoredDraft("same", { draft: opened, revision: null }, storage);
    expect(readStoredDraft("same", null, opened, storage)).toBeNull();
  });

  test("storage that throws or is missing only loses the convenience", () => {
    const throwing = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    expect(() => writeStoredDraft("k", { draft: opened, revision: null }, throwing)).not.toThrow();
    expect(readStoredDraft("k", null, opened, throwing)).toBeNull();
    expect(() => clearStoredDraft("k", throwing)).not.toThrow();
    expect(readStoredDraft("k", null, opened, null)).toBeNull();
  });
});
