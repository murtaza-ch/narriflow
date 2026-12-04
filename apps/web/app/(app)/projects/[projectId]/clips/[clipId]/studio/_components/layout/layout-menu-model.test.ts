import { describe, expect, test } from "bun:test";
import type { CompositionScene } from "@narriflow/composition-plan";
import { defaultStudioLayout, type LayoutKind, type StudioLayout } from "@narriflow/validators";
import {
  applySceneLayout,
  canChangeSceneLayout,
  layoutSceneAt,
  layoutSceneIndexAt,
  layoutTrackEqual,
  layoutTrackScenes,
  layoutTriggerLabel,
  setFitCrop,
  setTileCrop,
  toggleAllowedLayout,
  type LayoutTrackScene,
} from "./layout-menu-model";

const sourceScene = (
  id: string,
  startSec: number,
  endSec: number,
  kind: LayoutKind,
  extra: Partial<CompositionScene> = {},
): CompositionScene => ({
  id,
  startSec,
  endSec,
  layout: { kind, source: "ai", editId: null },
  layers: [],
  ...extra,
});

const insertedScene = (id: string, startSec: number, endSec: number): CompositionScene => ({
  id,
  startSec,
  endSec,
  sourceRange: null,
  layers: [],
});

const trackScene = (startSec: number, endSec: number, kind: LayoutKind = "fill"): LayoutTrackScene => ({
  id: `scene:${startSec}`,
  startSec,
  endSec,
  layout: { kind, source: "ai", editId: null },
  editRange: { startSec, endSec },
});

const withEdits = (scenes: StudioLayout["scenes"]): StudioLayout => ({ ...defaultStudioLayout(), scenes });

describe("layoutTrackScenes", () => {
  test("source scenes edit their own range; inserted scenes have no layout", () => {
    const track = layoutTrackScenes([
      sourceScene("scene:9:16:0", 0, 4, "fill"),
      sourceScene("scene:9:16:1", 4, 9, "split"),
    ]);
    expect(track.map((scene) => scene.editRange)).toEqual([
      { startSec: 0, endSec: 4 },
      { startSec: 4, endSec: 9 },
    ]);
    expect(track[1]!.layout?.kind).toBe("split");
  });

  test("slices of one scene split by an inserted scene carry the whole scene's pre-insertion range", () => {
    const track = layoutTrackScenes([
      sourceScene("scene:9:16:0:insert-slice:0", 0, 2, "fill", { sourceRange: { startSec: 0, endSec: 2 } }),
      insertedScene("scene:inserted:9:16:a", 2, 5),
      sourceScene("scene:9:16:0:insert-slice:1", 5, 7, "fill", { sourceRange: { startSec: 2, endSec: 4 } }),
      sourceScene("scene:9:16:1:insert-slice:2", 7, 12, "fit", { sourceRange: { startSec: 4, endSec: 9 } }),
    ]);
    expect(track.map((scene) => scene.editRange)).toEqual([
      { startSec: 0, endSec: 4 },
      null,
      { startSec: 0, endSec: 4 },
      { startSec: 4, endSec: 9 },
    ]);
    expect(track[1]!.layout).toBeNull();
  });
});

describe("scene at the playhead", () => {
  const scenes = [trackScene(0, 4), trackScene(4, 9, "split")];

  test("a boundary belongs to the next scene; the clip's end to the last", () => {
    expect(layoutSceneAt(scenes, 0)?.startSec).toBe(0);
    expect(layoutSceneAt(scenes, 4)?.layout?.kind).toBe("split");
    expect(layoutSceneIndexAt(scenes, 9)).toBe(1);
    expect(layoutSceneIndexAt(scenes, 12)).toBe(1);
    expect(layoutSceneIndexAt(scenes, -1)).toBe(-1);
  });

  test("trigger reads the scene's layout, or Analyzing while evidence is pending", () => {
    expect(layoutTriggerLabel(scenes[1]!, "available")).toBe("Layout: Split");
    expect(layoutTriggerLabel(scenes[0]!, "failed")).toBe("Layout: Fill");
    expect(layoutTriggerLabel(scenes[0]!, "pending")).toBe("Layout: Analyzing…");
    expect(layoutTriggerLabel(null, "available")).toBe("Layout");
  });

  test("the current list is inert while pending and on inserted scenes", () => {
    expect(canChangeSceneLayout(scenes[0]!, "available")).toBe(true);
    expect(canChangeSceneLayout(scenes[0]!, "failed")).toBe(true);
    expect(canChangeSceneLayout(scenes[0]!, "pending")).toBe(false);
    expect(canChangeSceneLayout({ ...scenes[0]!, layout: null, editRange: null }, "available")).toBe(false);
  });
});

describe("applySceneLayout", () => {
  test("writes one edit with the scene's exact range", () => {
    const next = applySceneLayout(defaultStudioLayout(), "9:16", trackScene(4, 9), "split", "edit-1");
    expect(next).not.toBeNull();
    expect(next !== "limit" && next?.scenes).toEqual([
      { id: "edit-1", aspectRatio: "9:16", startSec: 4, endSec: 9, layout: "split" },
    ]);
  });

  test("replaces overlapping edits of the same ratio and keeps others", () => {
    const layout = withEdits([
      { id: "old", aspectRatio: "9:16", startSec: 4, endSec: 9, layout: "three", crops: [null, null, null] },
      { id: "before", aspectRatio: "9:16", startSec: 0, endSec: 4, layout: "fit" },
      { id: "other-ratio", aspectRatio: "1:1", startSec: 4, endSec: 9, layout: "fit" },
    ]);
    const scene: LayoutTrackScene = { ...trackScene(4, 9, "three"), layout: { kind: "three", source: "manual", editId: "old" } };
    const next = applySceneLayout(layout, "9:16", scene, "four", "new");
    expect(next !== "limit" && next?.scenes.map((edit) => edit.id)).toEqual(["before", "other-ratio", "new"]);
  });

  test("a layout unchecked globally can still be pinned", () => {
    const layout: StudioLayout = { ...defaultStudioLayout(), preferences: { ...defaultStudioLayout().preferences, "9:16": { layouts: ["fill"], fitCrop: "original" } } };
    const next = applySceneLayout(layout, "9:16", trackScene(0, 4), "gameplay", "g");
    expect(next !== "limit" && next?.scenes[0]?.layout).toBe("gameplay");
  });

  test("changes nothing for the scene's current layout, a kind the ratio lacks, or an inserted scene", () => {
    const layout = defaultStudioLayout();
    expect(applySceneLayout(layout, "9:16", trackScene(0, 4, "fill"), "fill", "x")).toBeNull();
    expect(applySceneLayout(layout, "16:9", trackScene(0, 4, "fill"), "split", "x")).toBeNull();
    expect(applySceneLayout(layout, "9:16", { ...trackScene(0, 4), layout: null, editRange: null }, "fit", "x")).toBeNull();
  });

  test("refuses past the edit limit", () => {
    const edits = Array.from({ length: 128 }, (_, index) => ({
      id: `e${index}`,
      aspectRatio: "9:16" as const,
      startSec: index,
      endSec: index + 1,
      layout: "fit" as const,
    }));
    expect(applySceneLayout(withEdits(edits), "9:16", trackScene(200, 204), "split", "x")).toBe("limit");
    // Replacing an overlapping edit stays within the limit.
    const replaced = applySceneLayout(withEdits(edits), "9:16", trackScene(3, 4, "fit"), "split", "x");
    expect(replaced !== "limit" && replaced?.scenes).toHaveLength(128);
  });
});

describe("toggleAllowedLayout", () => {
  const layout = withEdits([
    { id: "a", aspectRatio: "9:16", startSec: 0, endSec: 4, layout: "split" },
    { id: "b", aspectRatio: "1:1", startSec: 0, endSec: 4, layout: "fit" },
  ]);

  test("unchecking clears that ratio's scene edits only", () => {
    const result = toggleAllowedLayout(layout, "9:16", "split");
    expect(result?.layout.preferences["9:16"].layouts).toEqual(["fill", "fit"]);
    expect(result?.layout.scenes.map((edit) => edit.id)).toEqual(["b"]);
    expect(result?.reset).toBe(true);
  });

  test("checking also clears, in canonical order", () => {
    const result = toggleAllowedLayout(layout, "9:16", "three");
    expect(result?.layout.preferences["9:16"].layouts).toEqual(["fill", "fit", "split", "three"]);
    expect(result?.reset).toBe(true);
  });

  test("no scene edits means no reset", () => {
    expect(toggleAllowedLayout(defaultStudioLayout(), "9:16", "fit")?.reset).toBe(false);
  });

  test("the last checked layout stays checked", () => {
    const single: StudioLayout = {
      ...layout,
      preferences: { ...layout.preferences, "9:16": { layouts: ["fill"], fitCrop: "original" } },
    };
    expect(toggleAllowedLayout(single, "9:16", "fill")).toBeNull();
  });
});

describe("setFitCrop", () => {
  test("sets the ratio's crop and keeps scene edits", () => {
    const layout = withEdits([{ id: "a", aspectRatio: "9:16", startSec: 0, endSec: 4, layout: "fit" }]);
    const next = setFitCrop(layout, "9:16", "1:1");
    expect(next?.preferences["9:16"].fitCrop).toBe("1:1");
    expect(next?.scenes).toBe(layout.scenes);
  });

  test("changes nothing for the same crop or one the ratio lacks", () => {
    expect(setFitCrop(defaultStudioLayout(), "9:16", "original")).toBeNull();
    expect(setFitCrop(defaultStudioLayout(), "16:9", "1:1")).toBeNull();
  });
});

describe("layoutTrackEqual", () => {
  const track = { aspect: "9:16" as const, evidenceStatus: "available" as const, scenes: [trackScene(0, 4)] };

  test("equal by value, unequal on layout or status changes", () => {
    expect(layoutTrackEqual(track, { ...track, scenes: [trackScene(0, 4)] })).toBe(true);
    expect(layoutTrackEqual(track, { ...track, scenes: [trackScene(0, 4, "fit")] })).toBe(false);
    expect(layoutTrackEqual(track, { ...track, evidenceStatus: "pending" })).toBe(false);
    expect(layoutTrackEqual(track, null)).toBe(false);
    expect(layoutTrackEqual(null, null)).toBe(true);
  });
});

describe("setTileCrop", () => {
  const rect = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 };
  const other = { x: 0.5, y: 0.1, w: 0.2, h: 0.2 };

  test("a crop on an AI scene pins its current layout with the scene's exact range", () => {
    const next = setTileCrop(defaultStudioLayout(), "9:16", trackScene(2, 6, "split"), 1, rect, "edit-a");
    expect(next).toEqual({
      ...defaultStudioLayout(),
      scenes: [{ id: "edit-a", aspectRatio: "9:16", startSec: 2, endSec: 6, layout: "split", crops: [null, rect] }],
    });
  });

  test("keeps the other tiles' crops and the edit id when the scene is already pinned to this layout", () => {
    const layout = withEdits([
      { id: "e1", aspectRatio: "9:16", startSec: 2, endSec: 6, layout: "split", crops: [other] },
    ]);
    const next = setTileCrop(layout, "9:16", trackScene(2, 6, "split"), 1, rect, "new") as StudioLayout;
    expect(next.scenes).toEqual([
      { id: "e1", aspectRatio: "9:16", startSec: 2, endSec: 6, layout: "split", crops: [other, rect] },
    ]);
  });

  test("replaces overlapping edits of the ratio and keeps other ratios", () => {
    const layout = withEdits([
      { id: "a", aspectRatio: "9:16", startSec: 0, endSec: 3, layout: "four", crops: [other] },
      { id: "b", aspectRatio: "16:9", startSec: 0, endSec: 9, layout: "fit" },
    ]);
    const next = setTileCrop(layout, "9:16", trackScene(2, 6, "fill"), 0, rect, "n") as StudioLayout;
    expect(next.scenes.map((edit) => edit.id).sort()).toEqual(["b", "n"]);
  });

  test("clearing the last crop keeps the pin; clearing a crop that was never there does nothing", () => {
    const layout = withEdits([{ id: "e1", aspectRatio: "9:16", startSec: 2, endSec: 6, layout: "split", crops: [null, rect] }]);
    const cleared = setTileCrop(layout, "9:16", trackScene(2, 6, "split"), 1, null, "x") as StudioLayout;
    expect(cleared.scenes).toEqual([{ id: "e1", aspectRatio: "9:16", startSec: 2, endSec: 6, layout: "split" }]);
    expect(setTileCrop(cleared, "9:16", trackScene(2, 6, "split"), 1, null, "x")).toBeNull();
    expect(setTileCrop(defaultStudioLayout(), "9:16", trackScene(2, 6, "split"), 0, null, "x")).toBeNull();
  });

  test("the same rect changes nothing; a tile the layout lacks is refused", () => {
    const layout = withEdits([{ id: "e1", aspectRatio: "9:16", startSec: 2, endSec: 6, layout: "split", crops: [rect] }]);
    expect(setTileCrop(layout, "9:16", trackScene(2, 6, "split"), 0, { ...rect }, "x")).toBeNull();
    expect(setTileCrop(defaultStudioLayout(), "9:16", trackScene(2, 6, "split"), 2, rect, "x")).toBeNull();
    expect(setTileCrop(defaultStudioLayout(), "9:16", trackScene(2, 6, "fill"), 1, rect, "x")).toBeNull();
  });

  test("an edit pinned to another layout does not lend its crops", () => {
    const layout = withEdits([{ id: "e1", aspectRatio: "9:16", startSec: 2, endSec: 6, layout: "four", crops: [other, other] }]);
    const next = setTileCrop(layout, "9:16", trackScene(2, 6, "split"), 0, rect, "n") as StudioLayout;
    expect(next.scenes).toEqual([{ id: "n", aspectRatio: "9:16", startSec: 2, endSec: 6, layout: "split", crops: [rect] }]);
  });

  test("refuses past the edit limit and a scene without an edit range", () => {
    const many = withEdits(
      Array.from({ length: 128 }, (_, i) => ({
        id: `e${i}`,
        aspectRatio: "9:16" as const,
        startSec: 100 + i,
        endSec: 100.5 + i,
        layout: "fill" as const,
      })),
    );
    expect(setTileCrop(many, "9:16", trackScene(2, 6, "fill"), 0, rect, "n")).toBe("limit");
    expect(setTileCrop(defaultStudioLayout(), "9:16", { ...trackScene(2, 6, "fill"), editRange: null }, 0, rect, "n")).toBeNull();
  });
});
