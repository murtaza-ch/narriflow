import { describe, expect, test } from "bun:test";
import {
  DEFAULT_LAYOUT_PREFERENCES,
  fitCropRatiosForAspect,
  type LayoutPreferences,
  layoutKindsForAspect,
  layoutPreferenceIssue,
  layoutPreferencesSchema,
  layoutSummaryLabel,
  sceneLayoutEditSchema,
  sceneLayoutEditsIssue,
  sceneLayoutEditsSchema,
  studioLayoutBackgroundSchema,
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
  test("defaults to Fill, Fit, Split on 9:16 and Fill, Fit elsewhere, Original crop", () => {
    const parsed = layoutPreferencesSchema.parse(undefined);
    expect(parsed).toEqual(DEFAULT_LAYOUT_PREFERENCES);
    expect(parsed["9:16"].layouts).toEqual(["fill", "fit", "split"]);
    expect(parsed["4:5"]).toEqual({ layouts: ["fill", "fit"], fitCrop: "original" });
  });

  test("the default is a fresh copy each time", () => {
    const first = layoutPreferencesSchema.parse(undefined);
    first["9:16"].layouts.push("four");
    expect(layoutPreferencesSchema.parse(undefined)["9:16"].layouts).toEqual([
      "fill",
      "fit",
      "split",
    ]);
    expect(DEFAULT_LAYOUT_PREFERENCES["9:16"].layouts).toEqual(["fill", "fit", "split"]);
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
    expect(next["9:16"].layouts).toEqual(["fill", "fit", "split", "three"]);
    expect(next["16:9"]).toBe(preferences["16:9"]);
    expect(preferences["9:16"].layouts).toEqual(["fill", "fit", "split"]);
  });

  test("unchecks a layout and keeps the Fit crop", () => {
    const withCrop = { ...preferences, "9:16": { layouts: preferences["9:16"].layouts, fitCrop: "4:3" as const } };
    const next = toggleAllowedLayout(withCrop, "9:16", "fit");
    expect(next["9:16"]).toEqual({ layouts: ["fill", "split"], fitCrop: "4:3" });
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

describe("studioLayoutBackgroundSchema", () => {
  test("defaults to a 30 blur with no corner or padding", () => {
    expect(studioLayoutBackgroundSchema.parse({})).toEqual({
      style: "blur",
      blur: 30,
      color: null,
      imageUrl: null,
      tiles: {},
    });
  });

  test("keeps corner and padding per layout kind within bounds", () => {
    expect(
      studioLayoutBackgroundSchema.safeParse({ tiles: { split: { cornerPct: 10, paddingPct: 4 } } })
        .success,
    ).toBe(true);
    expect(
      studioLayoutBackgroundSchema.safeParse({ tiles: { split: { cornerPct: 60, paddingPct: 4 } } })
        .success,
    ).toBe(false);
    expect(
      studioLayoutBackgroundSchema.safeParse({ tiles: { pip: { cornerPct: 0, paddingPct: 0 } } })
        .success,
    ).toBe(false);
  });

  test("accepts only http(s) image URLs and hex colors", () => {
    expect(
      studioLayoutBackgroundSchema.safeParse({ imageUrl: "https://cdn.example/bg.png" }).success,
    ).toBe(true);
    expect(
      studioLayoutBackgroundSchema.safeParse({ imageUrl: "javascript:alert(1)" }).success,
    ).toBe(false);
    expect(studioLayoutBackgroundSchema.safeParse({ color: "#00ff00" }).success).toBe(true);
    expect(studioLayoutBackgroundSchema.safeParse({ color: "green" }).success).toBe(false);
  });
});
