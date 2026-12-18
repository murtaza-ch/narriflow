import { describe, expect, test } from "bun:test";
import {
  backgroundLookAt,
  DEFAULT_BACKGROUND_LOOK,
  DEFAULT_LAYOUT_PREFERENCES,
  defaultStudioBackground,
  fitCropRatiosForAspect,
  type LayoutPreferences,
  layoutKindsForAspect,
  layoutPreferenceIssue,
  layoutPreferencesSchema,
  layoutSummaryLabel,
  sceneLayoutEditSchema,
  sceneLayoutEditsIssue,
  sceneLayoutEditsSchema,
  studioBackgroundEqual,
  studioBackgroundSchema,
  studioLayoutSchema,
  toggleAllowedLayout,
} from "./scene-layout";

describe("layout vocabulary per aspect", () => {
  test("9:16 offers all seven layouts and three Fit crops", () => {
    expect(layoutKindsForAspect("9:16")).toEqual([
      "fill",
      "fit",
      "split",
      "three",
      "four",
      "screenshare",
      "gameplay",
    ]);
    expect(fitCropRatiosForAspect("9:16")).toEqual(["original", "4:3", "1:1"]);
  });

  test("the other ratios offer Fill, Fit and two Fit crops", () => {
    for (const aspect of ["16:9", "1:1", "4:5"] as const) {
      expect(layoutKindsForAspect(aspect)).toEqual(["fill", "fit"]);
      expect(fitCropRatiosForAspect(aspect)).toEqual(["original", "4:3"]);
    }
  });
});

describe("layoutPreferencesSchema", () => {
  test("defaults to Fill, Fit, Split, ScreenShare, Gameplay on 9:16 and Fill, Fit elsewhere, Original crop", () => {
    const parsed = layoutPreferencesSchema.parse(undefined);
    expect(parsed).toEqual(DEFAULT_LAYOUT_PREFERENCES);
    expect(parsed["9:16"].layouts).toEqual(["fill", "fit", "split", "screenshare", "gameplay"]);
    expect(parsed["4:5"]).toEqual({ layouts: ["fill", "fit"], fitCrop: "original" });
  });

  test("the default is a fresh copy each time", () => {
    const first = layoutPreferencesSchema.parse(undefined);
    first["9:16"].layouts.push("four");
    expect(layoutPreferencesSchema.parse(undefined)["9:16"].layouts).toEqual([
      "fill",
      "fit",
      "split",
      "screenshare",
      "gameplay",
    ]);
    expect(DEFAULT_LAYOUT_PREFERENCES["9:16"].layouts).toEqual(["fill", "fit", "split", "screenshare", "gameplay"]);
  });

  test("rejects an empty, duplicated or unavailable selection", () => {
    const withRow = (row: unknown) => ({ ...DEFAULT_LAYOUT_PREFERENCES, "16:9": row });
    expect(
      layoutPreferencesSchema.safeParse(withRow({ layouts: [], fitCrop: "original" })).success,
    ).toBe(false);
    expect(
      layoutPreferencesSchema.safeParse(withRow({ layouts: ["fill", "fill"], fitCrop: "original" }))
        .success,
    ).toBe(false);
    expect(
      layoutPreferencesSchema.safeParse(withRow({ layouts: ["split"], fitCrop: "original" })).success,
    ).toBe(false);
    expect(
      layoutPreferencesSchema.safeParse(withRow({ layouts: ["fit"], fitCrop: "1:1" })).success,
    ).toBe(false);
  });

  test("accepts every portrait layout and the 1:1 crop on 9:16", () => {
    const preferences = {
      ...DEFAULT_LAYOUT_PREFERENCES,
      "9:16": { layouts: layoutKindsForAspect("9:16"), fitCrop: "1:1" },
    };
    expect(layoutPreferencesSchema.safeParse(preferences).success).toBe(true);
  });

  test("rejects a missing ratio or an unknown key", () => {
    const { "4:5": _omitted, ...missing } = DEFAULT_LAYOUT_PREFERENCES;
    expect(layoutPreferencesSchema.safeParse(missing).success).toBe(false);
    expect(
      layoutPreferencesSchema.safeParse({ ...DEFAULT_LAYOUT_PREFERENCES, "21:9": {} }).success,
    ).toBe(false);
  });

  test("layoutPreferenceIssue names the problem", () => {
    expect(layoutPreferenceIssue("9:16", { layouts: ["fill"], fitCrop: "original" })).toBeNull();
    expect(layoutPreferenceIssue("1:1", { layouts: ["gameplay"], fitCrop: "original" })).toBe(
      "gameplay is not offered for 1:1",
    );
  });
});

describe("layoutSummaryLabel", () => {
  test("joins selected names in canonical order", () => {
    expect(layoutSummaryLabel(["split", "fill", "fit"])).toBe("Fill, Fit, Split");
    expect(layoutSummaryLabel(["gameplay", "screenshare"])).toBe("ScreenShare, Gameplay");
    expect(layoutSummaryLabel(["fill"])).toBe("Fill");
  });
});

describe("toggleAllowedLayout", () => {
  const preferences: LayoutPreferences = structuredClone(DEFAULT_LAYOUT_PREFERENCES);

  test("checks a layout in canonical order without touching other ratios", () => {
    const next = toggleAllowedLayout(preferences, "9:16", "three");
    expect(next["9:16"].layouts).toEqual(["fill", "fit", "split", "three", "screenshare", "gameplay"]);
    expect(next["16:9"]).toBe(preferences["16:9"]);
    expect(preferences["9:16"].layouts).toEqual(["fill", "fit", "split", "screenshare", "gameplay"]);
  });

  test("unchecks a layout and keeps the Fit crop", () => {
    const withCrop = { ...preferences, "9:16": { layouts: preferences["9:16"].layouts, fitCrop: "4:3" as const } };
    const next = toggleAllowedLayout(withCrop, "9:16", "fit");
    expect(next["9:16"]).toEqual({ layouts: ["fill", "split", "screenshare", "gameplay"], fitCrop: "4:3" });
  });

  test("refuses to uncheck the last layout", () => {
    const fillOnly = { ...preferences, "1:1": { layouts: ["fill" as const], fitCrop: "original" as const } };
    expect(toggleAllowedLayout(fillOnly, "1:1", "fill")).toBe(fillOnly);
  });

  test("ignores a layout the ratio does not offer", () => {
    expect(toggleAllowedLayout(preferences, "16:9", "split")).toBe(preferences);
  });
});

describe("scene layout edits", () => {
  const edit = (overrides: Record<string, unknown> = {}) => ({
    id: "scene-1",
    aspectRatio: "9:16",
    startSec: 0,
    endSec: 2,
    layout: "split",
    ...overrides,
  });

  test("accepts a pinned scene with per-tile crops", () => {
    const parsed = sceneLayoutEditSchema.parse(
      edit({ crops: [{ x: 0.1, y: 0.1, w: 0.5, h: 0.5 }, null] }),
    );
    expect(parsed.crops).toEqual([{ x: 0.1, y: 0.1, w: 0.5, h: 0.5 }, null]);
  });

  test("has no tracking field", () => {
    expect(sceneLayoutEditSchema.safeParse(edit({ tracking: false })).success).toBe(false);
  });

  test("rejects a scene shorter than 0.075 s", () => {
    expect(sceneLayoutEditSchema.safeParse(edit({ endSec: 0.07 })).success).toBe(false);
    expect(sceneLayoutEditSchema.safeParse(edit({ endSec: 0.075 })).success).toBe(true);
  });

  test("rejects more crops than the layout has tiles, and crops outside the frame", () => {
    expect(
      sceneLayoutEditSchema.safeParse(edit({ layout: "fill", crops: [null, null] })).success,
    ).toBe(false);
    expect(
      sceneLayoutEditSchema.safeParse(edit({ crops: [{ x: 0.6, y: 0, w: 0.5, h: 1 }] })).success,
    ).toBe(false);
  });

  test("edits of one ratio never overlap; other ratios are independent", () => {
    const first = edit();
    const touching = edit({ id: "scene-2", startSec: 2, endSec: 3 });
    const overlapping = edit({ id: "scene-2", startSec: 1.5, endSec: 3 });
    const otherRatio = edit({ id: "scene-2", aspectRatio: "16:9", layout: "fit" });
    expect(sceneLayoutEditsSchema.safeParse([first, touching]).success).toBe(true);
    expect(sceneLayoutEditsSchema.safeParse([touching, first]).success).toBe(true);
    expect(sceneLayoutEditsSchema.safeParse([first, otherRatio]).success).toBe(true);
    expect(sceneLayoutEditsSchema.safeParse([overlapping, first]).success).toBe(false);
    expect(sceneLayoutEditsIssue([first, overlapping] as never)).toBe("scene edits overlap in 9:16");
  });

  test("ids are unique", () => {
    expect(
      sceneLayoutEditsIssue([edit(), edit({ startSec: 5, endSec: 6 })] as never),
    ).toBe("scene edit ids must be unique");
  });

  test("holds at most 128 edits", () => {
    const edits = Array.from({ length: 129 }, (_, index) =>
      edit({ id: `scene-${index}`, startSec: index, endSec: index + 0.5 }),
    );
    expect(sceneLayoutEditsSchema.safeParse(edits).success).toBe(false);
    expect(sceneLayoutEditsSchema.safeParse(edits.slice(0, 128)).success).toBe(true);
  });
});

describe("studioLayoutSchema", () => {
  test("parses empty input to default preferences and no scene edits", () => {
    expect(studioLayoutSchema.parse({})).toEqual({
      preferences: DEFAULT_LAYOUT_PREFERENCES,
      scenes: [],
    });
  });

  test("has no tracking field", () => {
    expect(studioLayoutSchema.safeParse({ tracking: false }).success).toBe(false);
  });
});

describe("studioBackgroundSchema", () => {
  const record = (id: string, startSec: number, endSec: number, extra: Record<string, unknown> = {}) => ({
    id,
    aspectRatio: "9:16",
    startSec,
    endSec,
    ...DEFAULT_BACKGROUND_LOOK,
    ...extra,
  });

  test("defaults to no image and no scene records", () => {
    expect(studioBackgroundSchema.parse({})).toEqual({ imageUrl: null, scenes: [] });
    expect(defaultStudioBackground()).toEqual({ imageUrl: null, scenes: [] });
  });

  test("the default look is Blur 30 with no colour, corner or padding", () => {
    expect(DEFAULT_BACKGROUND_LOOK).toEqual({ style: "blur", blur: 30, color: null, cornerPct: 0, paddingPct: 0 });
  });

  test("accepts a look per scene and keeps its bounds", () => {
    const parsed = studioBackgroundSchema.parse({
      scenes: [record("a", 0, 4, { style: "color", color: "#112233", cornerPct: 12, paddingPct: 5 }), record("b", 4, 9, { blur: 80 })],
    });
    expect(parsed.scenes.map((scene) => scene.style)).toEqual(["color", "blur"]);
    for (const bad of [{ cornerPct: 60 }, { paddingPct: 25 }, { blur: 101 }, { blur: 1.5 }, { style: "solid" }, { color: "green" }]) {
      expect(studioBackgroundSchema.safeParse({ scenes: [record("a", 0, 4, bad)] }).success).toBe(false);
    }
  });

  test("rejects overlap within a ratio, duplicate ids and bad ranges, and allows the same range in another ratio", () => {
    expect(studioBackgroundSchema.safeParse({ scenes: [record("a", 0, 4), record("b", 3, 6)] }).success).toBe(false);
    expect(studioBackgroundSchema.safeParse({ scenes: [record("a", 0, 4), record("a", 4, 6)] }).success).toBe(false);
    // The only minimum is one millisecond, the timeline's grid: a very short scene holds its own record.
    expect(studioBackgroundSchema.safeParse({ scenes: [record("a", 4, 4.01)] }).success).toBe(true);
    expect(studioBackgroundSchema.safeParse({ scenes: [record("a", 3.994, 3.995)] }).success).toBe(true);
    expect(studioBackgroundSchema.safeParse({ scenes: [record("a", 2, 2.0004)] }).success).toBe(false);
    expect(studioBackgroundSchema.safeParse({ scenes: [record("a", 4, 4)] }).success).toBe(false);
    expect(studioBackgroundSchema.safeParse({ scenes: [record("a", 4, 3)] }).success).toBe(false);
    expect(studioBackgroundSchema.safeParse({ scenes: [record("a", 0, 4), record("b", 0, 4, { aspectRatio: "1:1" })] }).success).toBe(true);
    expect(
      studioBackgroundSchema.safeParse({ scenes: Array.from({ length: 129 }, (_, at) => record(`s${at}`, at, at + 1)) }).success,
    ).toBe(false);
  });

  test("rejects the old clip-wide shape", () => {
    expect(
      studioBackgroundSchema.safeParse({
        style: "color",
        blur: 12,
        color: "#112233",
        tiles: { split: { cornerPct: 10, paddingPct: 4 } },
      }).success,
    ).toBe(false);
  });

  test("accepts only http(s) image URLs", () => {
    expect(studioBackgroundSchema.safeParse({ imageUrl: "https://cdn.example/bg.png" }).success).toBe(true);
    expect(studioBackgroundSchema.safeParse({ imageUrl: "javascript:alert(1)" }).success).toBe(false);
  });
});

describe("backgroundLookAt", () => {
  const green = { ...DEFAULT_BACKGROUND_LOOK, style: "color" as const, color: "#00FF00", cornerPct: 8 };
  const background = studioBackgroundSchema.parse({
    scenes: [{ id: "a", aspectRatio: "9:16", startSec: 2, endSec: 6, ...green }],
  });

  test("uses the record that covers the scene's midpoint", () => {
    expect(backgroundLookAt(background, "9:16", 3, 5)).toEqual(green);
    // Midpoint 6 is the record's end, which is outside it.
    expect(backgroundLookAt(background, "9:16", 5, 7)).toEqual(DEFAULT_BACKGROUND_LOOK);
    // A scene starting inside the record but centred beyond it takes the default; one centred inside takes the record.
    expect(backgroundLookAt(background, "9:16", 5.5, 9)).toEqual(DEFAULT_BACKGROUND_LOOK);
    expect(backgroundLookAt(background, "9:16", 1, 5)).toEqual(green);
    expect(backgroundLookAt(background, "9:16", 3, 8.5)).toEqual(green);
  });

  test("falls back to the default with no covering record or another ratio", () => {
    expect(backgroundLookAt(background, "9:16", 6, 10)).toEqual(DEFAULT_BACKGROUND_LOOK);
    expect(backgroundLookAt(background, "1:1", 3, 5)).toEqual(DEFAULT_BACKGROUND_LOOK);
    expect(backgroundLookAt(defaultStudioBackground(), "9:16", 0, 10)).toEqual(DEFAULT_BACKGROUND_LOOK);
  });

  test("returns the look only, without the record's id and range", () => {
    expect(Object.keys(backgroundLookAt(background, "9:16", 3, 5)).sort()).toEqual(["blur", "color", "cornerPct", "paddingPct", "style"]);
  });
});

describe("studioBackgroundEqual", () => {
  const look = { ...DEFAULT_BACKGROUND_LOOK, paddingPct: 4 };
  const one = studioBackgroundSchema.parse({ scenes: [{ id: "a", aspectRatio: "9:16", startSec: 0, endSec: 4, ...look }] });

  test("compares every field of every record", () => {
    expect(studioBackgroundEqual(one, structuredClone(one))).toBe(true);
    expect(studioBackgroundEqual(one, defaultStudioBackground())).toBe(false);
    expect(studioBackgroundEqual(one, { ...one, imageUrl: "https://cdn.example/bg.png" })).toBe(false);
    for (const change of [{ blur: 31 }, { paddingPct: 5 }, { cornerPct: 1 }, { color: "#000000" }, { style: "none" as const }, { endSec: 5 }]) {
      expect(studioBackgroundEqual(one, { ...one, scenes: [{ ...one.scenes[0]!, ...change }] })).toBe(false);
    }
  });
});
