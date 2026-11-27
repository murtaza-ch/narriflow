import { describe, expect, test } from "bun:test";
import { CAPTION_POSITION_Y_DEFAULTS, CAPTION_PRESETS, DEFAULT_BRAND_TITLE, DEFAULT_CAPTION_PRESET, brandColorsFromCaption, captionPresetSchema, type BrandTemplateSummary } from "@narriflow/validators";
import { draftFromCatalog, draftOfLook, isLookDraftDirty, lookUpdateOf, nameForNewLook, rebaseLookDraft, withCaptionPosition, withCatalogLook, withLookColors } from "./look-draft";

const look: BrandTemplateSummary = {
  id: "10000000-0000-4000-8000-000000000001",
  userId: "20000000-0000-4000-8000-000000000001",
  name: "Bold pop",
  isBuiltIn: false,
  builtInKey: null,
  captionPreset: DEFAULT_CAPTION_PRESET,
  primaryColor: "#FFFFFF",
  secondaryColor: "#00FF88",
  accentColor: "#123456",
  title: null,
  revision: 3,
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
};
const brand = { primaryColor: "#102A43", secondaryColor: "#F0B429" };
const named = (id: string) => CAPTION_PRESETS.find((preset) => preset.id === id)!;

describe("a look draft's revision", () => {
  test("an update names the revision the draft was opened on", () => {
    const draft = draftOfLook(look);
    expect(lookUpdateOf({ ...draft, input: { ...draft.input, name: "Renamed" } })).toMatchObject({ name: "Renamed", expectedRevision: 3 });
  });

  test("after a refused save, the draft keeps its edits on top of the newer look, so saving again is a deliberate replace", () => {
    const draft = { ...draftOfLook(look), input: { ...draftOfLook(look).input, name: "Mine" } };
    const newer = { ...look, name: "Theirs", revision: 5 };
    const rebased = rebaseLookDraft(draft, newer);
    expect(rebased).toEqual({ templateId: look.id, saved: { ...draft.saved!, name: "Theirs" }, savedRevision: 5, input: draft.input });
    expect(lookUpdateOf(rebased).expectedRevision).toBe(5);
    expect(isLookDraftDirty(rebased)).toBe(true);
  });
});

describe("a look draft", () => {
  test("an opened look is clean; any edit makes it Modified, and undoing the edit makes it clean again", () => {
    const draft = draftOfLook(look);
    expect(isLookDraftDirty(draft)).toBe(false);
    const bigger = { ...draft, input: { ...draft.input, captionPreset: { ...draft.input.captionPreset, fontSize: draft.input.captionPreset.fontSize + 4 } } };
    expect(isLookDraftDirty(bigger)).toBe(true);
    expect(isLookDraftDirty({ ...bigger, input: draft.input })).toBe(false);
    expect(isLookDraftDirty({ ...draft, input: { ...draft.input, name: "Renamed" } })).toBe(true);
  });

  test("key order, surrounding spaces in the name and the null title default are not changes", () => {
    const draft = draftOfLook(look);
    const reordered = Object.fromEntries(Object.entries(draft.input.captionPreset).reverse()) as typeof draft.input.captionPreset;
    expect(isLookDraftDirty({ ...draft, input: { ...draft.input, captionPreset: reordered, name: " Bold pop ", title: DEFAULT_BRAND_TITLE } })).toBe(false);
    expect(isLookDraftDirty({ ...draft, input: { ...draft.input, title: { ...DEFAULT_BRAND_TITLE, enabled: false } } })).toBe(true);
  });

  test("no draft is never dirty; a new look always has something to save", () => {
    expect(isLookDraftDirty(null)).toBe(false);
    expect(isLookDraftDirty(draftFromCatalog(named("bold-pop"), brand))).toBe(true);
  });

  test("the editor never carries the template's dead accent column", () => {
    expect(draftOfLook(look).input).not.toHaveProperty("accentColor");
  });
});

describe("starting and switching looks", () => {
  test("a new look starts from the catalog entry in the brand's colours", () => {
    const draft = draftFromCatalog(named("bold-pop"), brand);
    expect(draft.templateId).toBeNull();
    expect(draft.input).toMatchObject({ name: "Bold Pop", ...brand, title: null });
    expect(brandColorsFromCaption(draft.input.captionPreset)).toEqual(brand);
    expect(captionPresetSchema.safeParse(draft.input.captionPreset).success).toBe(true);
  });

  test("switching from a Dynamic Style to a Scene Style uses the catalog's replacement: no dynamic field survives, placement does", () => {
    const dynamic = CAPTION_PRESETS.find((preset) => preset.preset.dynamic)!;
    const scene = CAPTION_PRESETS.find((preset) => preset.preset.scene)!;
    const start = draftFromCatalog(dynamic, brand).input;
    const placed = { ...start, captionPreset: { ...start.captionPreset, positionY: 40 } };
    const switched = withCatalogLook(placed, scene, brand);
    expect(switched.captionPreset.dynamic).toBeUndefined();
    expect(switched.captionPreset.scene).toEqual(expect.anything());
    expect(switched.captionPreset.positionY).toBe(40);
    expect(captionPresetSchema.safeParse(switched.captionPreset).success).toBe(true);
  });

  test("changing a colour repaints the caption's colour slots", () => {
    const input = withLookColors(draftOfLook(look).input, { primaryColor: "#000000", secondaryColor: "#FF3355" });
    expect(input).toMatchObject({ primaryColor: "#000000", secondaryColor: "#FF3355" });
    expect(brandColorsFromCaption(input.captionPreset)).toEqual({ primaryColor: "#000000", secondaryColor: "#FF3355" });
  });
});

describe("naming a new look", () => {
  test("keeps a free name and numbers a taken one", () => {
    expect(nameForNewLook("Bold pop", ["Clean"])).toBe("Bold pop");
    expect(nameForNewLook("Bold pop", ["bold pop", "Bold pop 2"])).toBe("Bold pop 3");
    expect(nameForNewLook("  ", [])).toBe("Untitled look");
    expect(nameForNewLook("x".repeat(60), ["x".repeat(60)]).length).toBeLessThanOrEqual(60);
  });
});

describe("the caption position chips", () => {
  test("after Fix stored a Y, Top moves the captions to the top", () => {
    const fixed = { ...DEFAULT_CAPTION_PRESET, position: "bottom" as const, positionY: 61 };
    const top = withCaptionPosition(fixed, "top");
    expect(top.position).toBe("top");
    expect(top.positionY).toBeUndefined();
  });

  test("a vertical chip keeps the look's horizontal anchor", () => {
    const left = { ...DEFAULT_CAPTION_PRESET, position: "bottom" as const, positionX: 20, positionY: 61 };
    expect(withCaptionPosition(left, "top")).toMatchObject({ position: "top", positionX: 20, positionY: undefined });
  });

  test("a Scene Style gets the chip's line as its stored Y", () => {
    const lyrics = { ...named("lyrics").preset, positionY: 40 };
    expect(withCaptionPosition(lyrics, "top").positionY).toBe(CAPTION_POSITION_Y_DEFAULTS.top);
  });
});
