import { describe, expect, test } from "bun:test";
import { type CompositionScene, type CompositionSeam, layoutEvidenceFixture, planClipComposition } from "@narriflow/composition-plan";
import {
  captionPresetSchema,
  defaultStudioLayout,
  editorDocumentSchema,
  type LayoutKind,
  type StudioLayout,
  studioEditsSchema,
} from "@narriflow/validators";
import {
  applySceneLayout,
  canChangeSceneLayout,
  canSelectSceneTiles,
  currentLayoutNote,
  LAYOUT_STATE_COPY,
  layoutEvidenceStatusFromNotices,
  layoutSceneAt,
  layoutSceneIndexAt,
  layoutTrackEqual,
  layoutTrackScenes,
  layoutTriggerLabel,
  sceneLayoutChoices,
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
  layout: { kind, source: "ai", editId: null, range: { startSec, endSec } },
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
  layout: { kind, source: "ai", editId: null, range: { startSec, endSec } },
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
    const whole = { startSec: 0, endSec: 4 };
    const next = { startSec: 4, endSec: 9 };
    const slice = (id: string, startSec: number, endSec: number, kind: LayoutKind, range: typeof whole) =>
      sourceScene(id, startSec, endSec, kind, { layout: { kind, source: "ai", editId: null, range } });
    const track = layoutTrackScenes([
      slice("scene:9:16:0:insert-slice:0", 0, 2, "fill", whole),
      insertedScene("scene:inserted:9:16:a", 2, 5),
      slice("scene:9:16:0:insert-slice:1", 5, 7, "fill", whole),
      slice("scene:9:16:1:insert-slice:2", 7, 12, "fit", next),
    ]);
    expect(track.map((scene) => scene.editRange)).toEqual([whole, null, whole, next]);
    expect(track[1]!.layout).toBeNull();
  });

  test("slices that touch on the clock (B-roll splits a scene) are one entry with the scene's range", () => {
    const whole = { startSec: 0, endSec: 10 };
    const slice = (id: string, startSec: number, endSec: number) =>
      sourceScene(id, startSec, endSec, "fill", { layout: { kind: "fill", source: "ai", editId: null, range: whole } });
    const track = layoutTrackScenes([slice("scene:v:0:slice:0", 0, 2), slice("scene:v:0:slice:1", 2, 4), slice("scene:v:0:slice:2", 4, 10)]);
    expect(track).toHaveLength(1);
    expect(track[0]).toMatchObject({ startSec: 0, endSec: 10, editRange: whole });
  });
});

describe("a layout scene split by B-roll, through the planner", () => {
  const SOURCE = { identity: "source:broll-layout", kind: "video" as const, width: 1920, height: 1080 };
  const TARGET = { id: "vertical", aspectRatio: "9:16" as const, width: 1080, height: 1920 };
  const documentWith = (layout: StudioLayout) =>
    editorDocumentSchema.parse({
      version: 1,
      clipStartSec: 0,
      clipEndSec: 10,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({ layout }),
      brollUrl: null,
      deletedRanges: [],
    });
  // One evidence scene [0,10] with two people (the AI picks Fill or Split by its own rules; a pin decides), B-roll over [2,4].
  const replan = (layout: StudioLayout) => {
    const document = documentWith(layout);
    const result = planClipComposition({
      document,
      source: SOURCE,
      evidence: {
        layout: layoutEvidenceFixture({
          sourceIdentity: SOURCE.identity,
          document,
          scenes: [{ startSec: 0, endSec: 10, subjects: [{ cx: 0.25 }, { cx: 0.75 }] }],
        }),
      },
      assets: {
        backgroundImage: { state: "missing" },
        broll: { state: "available", placements: [{ id: "b", ref: "broll:b", startSec: 2, endSec: 4, kind: "video" }] },
      },
      targets: [TARGET],
    });
    if (result.status === "invalid") throw new Error(result.error.code);
    return result.plan.targets[0]!;
  };

  test("the track has one entry per evidence scene, and a pin or crop from any slice writes the scene's range", () => {
    const target = replan(defaultStudioLayout());
    expect(target.scenes).toHaveLength(3);
    const track = layoutTrackScenes(target.scenes);
    expect(track).toHaveLength(1);
    expect(track[0]).toMatchObject({ startSec: 0, endSec: 10, editRange: { startSec: 0, endSec: 10 } });

    // Choosing Three from the playhead at 1 s pins the whole scene, so every slice follows it on replan.
    const pinned = applySceneLayout(defaultStudioLayout(), "9:16", layoutSceneAt(track, 1)!, "three", "pin");
    expect(pinned !== "limit" && pinned?.scenes).toEqual([{ id: "pin", aspectRatio: "9:16", startSec: 0, endSec: 10, layout: "three" }]);
    const after = replan(pinned as StudioLayout);
    expect(after.scenes.map((scene) => [scene.layout?.kind, scene.layout?.source, scene.layout?.editId])).toEqual([
      ["three", "manual", "pin"],
      ["three", "manual", "pin"],
      ["three", "manual", "pin"],
    ]);

    // A tile crop written from the last slice's entry lands on the same edit and every slice draws it.
    const afterTrack = layoutTrackScenes(after.scenes);
    const cropped = setTileCrop(pinned as StudioLayout, "9:16", layoutSceneAt(afterTrack, 9)!, 0, { x: 0.1, y: 0.1, w: 0.5, h: 0.5 }, "unused");
    expect(cropped).not.toBeNull();
    const withCrop = replan(cropped as StudioLayout);
    for (const scene of withCrop.scenes) {
      const first = scene.layers.find((layer) => layer.kind === "source-video" && layer.tile.index === 0);
      expect(first?.kind === "source-video" && first.tile.manualCrop).toBe(true);
    }
    expect((cropped as StudioLayout).scenes).toHaveLength(1);
    expect((cropped as StudioLayout).scenes[0]).toMatchObject({ startSec: 0, endSec: 10 });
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

  test("the current list is inert while pending and on inserted scenes; after a failure it offers Fill and Fit", () => {
    expect(canChangeSceneLayout(scenes[0]!, "available", "9:16")).toBe(true);
    expect(canChangeSceneLayout(scenes[0]!, "failed", "9:16")).toBe(true);
    expect(canChangeSceneLayout(scenes[0]!, "pending", "9:16")).toBe(false);
    expect(canChangeSceneLayout({ ...scenes[0]!, layout: null, editRange: null }, "available", "9:16")).toBe(false);
  });
});

describe("Current layout without usable evidence", () => {
  test("one wording per state, and none promises a layout", () => {
    expect(currentLayoutNote("failed")).toBe(LAYOUT_STATE_COPY.failed);
    expect(currentLayoutNote("pending")).toBe("Finding the best layout for each scene. You can pick one once this finishes.");
    expect(currentLayoutNote("available", { ...trackScene(0, 10), layout: { ...trackScene(0, 10).layout!, uncovered: true } })).toBe(
      "Layouts for this part are chosen when you export.",
    );
    expect(currentLayoutNote("available")).toContain("Move the playhead");
    // The uncovered wording wins over the failed one on a gap scene.
    const gap = { ...trackScene(0, 10), layout: { ...trackScene(0, 10).layout!, uncovered: true } };
    expect(currentLayoutNote("failed", gap)).toBe(LAYOUT_STATE_COPY.uncovered);
    for (const copy of Object.values(LAYOUT_STATE_COPY)) expect(copy).not.toMatch(/\bFill\b(?! or Fit)/);
  });

  test("a failed scene offers exactly Fill and Fit, on every ratio, and a pin works", () => {
    const failedScene = trackScene(0, 10, "fit");
    expect(sceneLayoutChoices(failedScene, "failed", "9:16")).toEqual(["fill", "fit"]);
    expect(sceneLayoutChoices(failedScene, "failed", "16:9")).toEqual(["fill", "fit"]);
    expect(sceneLayoutChoices(failedScene, "available", "9:16")).toHaveLength(7);
    const pinned = applySceneLayout(defaultStudioLayout(), "9:16", failedScene, "fill", "pin", "failed");
    expect(pinned !== null && pinned !== "limit" && pinned.scenes).toEqual([
      { id: "pin", aspectRatio: "9:16", startSec: 0, endSec: 10, layout: "fill" },
    ]);
    // Nothing measured frames Split, so the model refuses it even though the ratio offers it.
    expect(applySceneLayout(defaultStudioLayout(), "9:16", failedScene, "split", "pin", "failed")).toBeNull();
  });

  test("pending and uncovered scenes offer no picker and no tile selection", () => {
    const covered = trackScene(0, 10);
    const gap = { ...covered, layout: { ...covered.layout!, uncovered: true as const } };
    for (const status of ["pending", "unprepared"] as const) {
      expect(sceneLayoutChoices(covered, status, "9:16")).toEqual([]);
      expect(canSelectSceneTiles(covered, status)).toBe(false);
      expect(applySceneLayout(defaultStudioLayout(), "9:16", covered, "fit", "pin", status)).toBeNull();
    }
    for (const status of ["available", "failed"] as const) {
      expect(sceneLayoutChoices(gap, status, "9:16")).toEqual([]);
      expect(canSelectSceneTiles(gap, status)).toBe(false);
    }
    expect(canSelectSceneTiles(covered, "failed")).toBe(false);
    expect(canSelectSceneTiles(covered, "available")).toBe(true);
    expect(canSelectSceneTiles({ ...covered, layout: null, editRange: null }, "available")).toBe(false);
  });

  const documentWith = (layout: StudioLayout) =>
    editorDocumentSchema.parse({
      version: 1,
      clipStartSec: 0,
      clipEndSec: 10,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({ layout }),
      brollUrl: null,
      deletedRanges: [],
    });
  const planWithoutEvidence = (layout: StudioLayout) => {
    const result = planClipComposition({
      document: documentWith(layout),
      source: { identity: "source:failed", kind: "video", width: 1920, height: 1080 },
      evidence: { layout: null },
      assets: { backgroundImage: { state: "missing" } },
      targets: [{ id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 }],
    });
    if (result.status === "invalid") throw new Error(result.error.code);
    return layoutTrackScenes(result.plan.targets[0]!.scenes);
  };

  test("a Fit pin applies without evidence and a Split pin is ignored, so the picker offers only what applies", () => {
    const pin = (layout: LayoutKind): StudioLayout => ({
      ...defaultStudioLayout(),
      scenes: [{ id: "p", aspectRatio: "9:16", startSec: 0, endSec: 10, layout }],
    });
    expect(planWithoutEvidence(pin("split"))[0]?.layout).toMatchObject({ kind: "fill", source: "ai", editId: null });
    expect(planWithoutEvidence(pin("fit"))[0]?.layout).toMatchObject({ kind: "fit", source: "manual", editId: "p" });
    const track = planWithoutEvidence(defaultStudioLayout());
    expect(track[0]?.layout).toMatchObject({ kind: "fill", source: "ai", editId: null });
    // Pinning Fit from the failed picker round-trips through the plan.
    const next = applySceneLayout(defaultStudioLayout(), "9:16", track[0]!, "fit", "pin", "failed");
    expect(planWithoutEvidence(next as StudioLayout)[0]?.layout).toMatchObject({ kind: "fit", source: "manual", editId: "pin" });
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
    const scene: LayoutTrackScene = { ...trackScene(4, 9, "three"), layout: { kind: "three", source: "manual", editId: "old", range: { startSec: 4, endSec: 9 } } };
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
    expect(result?.layout.preferences["9:16"].layouts).toEqual(["fill", "fit", "screenshare", "gameplay"]);
    expect(result?.layout.scenes.map((edit) => edit.id)).toEqual(["b"]);
    expect(result?.reset).toBe(true);
  });

  test("checking also clears, in canonical order", () => {
    const result = toggleAllowedLayout(layout, "9:16", "three");
    expect(result?.layout.preferences["9:16"].layouts).toEqual(["fill", "fit", "split", "three", "screenshare", "gameplay"]);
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
  const track = { aspect: "9:16" as const, evidenceStatus: "available" as const, scenes: [trackScene(0, 4)], seams: [] };

  test("equal by value, unequal on layout or status changes", () => {
    expect(layoutTrackEqual(track, { ...track, scenes: [trackScene(0, 4)] })).toBe(true);
    expect(layoutTrackEqual(track, { ...track, scenes: [trackScene(0, 4, "fit")] })).toBe(false);
    expect(layoutTrackEqual(track, { ...track, evidenceStatus: "pending" })).toBe(false);
    const gap = { ...trackScene(0, 4), layout: { ...trackScene(0, 4).layout!, uncovered: true as const } };
    expect(layoutTrackEqual(track, { ...track, scenes: [gap] })).toBe(false);
    expect(layoutTrackEqual({ ...track, scenes: [gap] }, { ...track, scenes: [{ ...gap }] })).toBe(true);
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

describe("evidence status from the plan's notices", () => {
  const SOURCE = { identity: "source:partial", kind: "video" as const, width: 1920, height: 1080 };
  const TARGET = { id: "vertical", aspectRatio: "9:16" as const, width: 1080, height: 1920 };
  const documentWith = (layout: StudioLayout) =>
    editorDocumentSchema.parse({
      version: 1,
      clipStartSec: 0,
      clipEndSec: 10,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({ layout }),
      brollUrl: null,
      deletedRanges: [],
    });
  // The clip plays 0..10 but the evidence analysed 0..6: two people over the measured part, a gap after.
  const plan = (layout: StudioLayout, evidence: "partial" | "missing" | "analysis_unavailable" | "detection_unavailable") => {
    const document = documentWith(layout);
    const measured = layoutEvidenceFixture({
      sourceIdentity: SOURCE.identity,
      document,
      range: { startSec: 0, endSec: 6 },
      scenes: [{ startSec: 0, endSec: 6, subjects: [{ cx: 0.25 }, { cx: 0.75 }] }],
    });
    const result = planClipComposition({
      document,
      source: SOURCE,
      evidence: { layout: evidence === "partial" ? measured : evidence === "missing" ? null : ({ ...measured, state: "failed", reason: evidence } as never) },
      assets: { backgroundImage: { state: "missing" } },
      targets: [TARGET],
    });
    if (result.status === "invalid") throw new Error(result.error.code);
    return result.plan;
  };
  const statusOf = (notices: readonly { code: string }[]) => layoutEvidenceStatusFromNotices(notices.map((notice) => notice.code), true);

  test("a partial clip stays available: a covered scene can be pinned, the gap scene shows only its note", () => {
    const planned = plan(defaultStudioLayout(), "partial");
    expect(planned.notices.map((notice) => notice.code)).toEqual(["layout_partial_coverage"]);
    const status = statusOf(planned.notices);
    expect(status).toBe("available");
    const track = layoutTrackScenes(planned.targets[0]!.scenes);
    expect(track.length).toBeGreaterThanOrEqual(2);
    // Playhead on the measured part (0..6).
    const covered = layoutSceneAt(track, 1)!;
    expect(covered.layout?.uncovered).toBeUndefined();
    expect(canChangeSceneLayout(covered, status, "9:16")).toBe(true);
    expect(layoutTriggerLabel(covered, status)).toMatch(/^Layout: /);
    const pinned = applySceneLayout(defaultStudioLayout(), "9:16", covered, covered.layout!.kind === "split" ? "fill" : "split", "pin");
    expect(pinned === null || pinned === "limit").toBe(false);
    // The pin lands: the replanned covered scene follows it.
    const after = layoutTrackScenes(plan(pinned as StudioLayout, "partial").targets[0]!.scenes);
    expect(layoutSceneAt(after, 1)?.layout).toMatchObject({ source: "manual", editId: "pin" });
    // Playhead on the gap (6..10): only the note, no picker, no pin.
    const gap = layoutSceneAt(track, 8)!;
    expect(gap.layout?.uncovered).toBe(true);
    expect(canChangeSceneLayout(gap, status, "9:16")).toBe(false);
    expect(canSelectSceneTiles(gap, status)).toBe(false);
    expect(currentLayoutNote(status, gap)).toBe(LAYOUT_STATE_COPY.uncovered);
    expect(currentLayoutNote(status, covered)).toContain("Move the playhead");
    for (const kind of ["fill", "fit", "split"] as const) expect(applySceneLayout(defaultStudioLayout(), "9:16", gap, kind, "pin")).toBeNull();
    expect(setTileCrop(defaultStudioLayout(), "9:16", gap, 0, { x: 0, y: 0, w: 0.5, h: 0.5 }, "crop")).toBeNull();
  });

  test("a Fit pin on the uncovered span applies and a Split pin is ignored", () => {
    const pinFit: StudioLayout = { ...defaultStudioLayout(), scenes: [{ id: "gap-fit", aspectRatio: "9:16", startSec: 6, endSec: 10, layout: "fit" }] };
    expect(layoutSceneAt(layoutTrackScenes(plan(pinFit, "partial").targets[0]!.scenes), 8)?.layout).toMatchObject({
      kind: "fit",
      source: "manual",
      editId: "gap-fit",
      uncovered: true,
    });
  });

  test("a pin on the uncovered span is ignored by the plan and never crashes it", () => {
    const covered = layoutSceneAt(layoutTrackScenes(plan(defaultStudioLayout(), "partial").targets[0]!.scenes), 1)!;
    const pinOnGap: StudioLayout = { ...defaultStudioLayout(), scenes: [{ id: "gap-pin", aspectRatio: "9:16", startSec: 6, endSec: 10, layout: "split" }] };
    const track = layoutTrackScenes(plan(pinOnGap, "partial").targets[0]!.scenes);
    const gap = layoutSceneAt(track, 8)!;
    expect(gap.layout).toMatchObject({ source: "ai", editId: null, uncovered: true });
    expect(layoutSceneAt(track, 1)?.layout?.kind).toBe(covered.layout?.kind);
  });

  test.each([["fit"], ["split"]] as const)("with only %s allowed the gap is Fit, like the covered scene", (only) => {
    const base = defaultStudioLayout();
    const restricted: StudioLayout = { ...base, preferences: { ...base.preferences, "9:16": { ...base.preferences["9:16"], layouts: [only] } } };
    const track = layoutTrackScenes(plan(restricted, "partial").targets[0]!.scenes);
    expect(layoutSceneAt(track, 1)?.layout?.kind).toBe(only);
    expect(layoutSceneAt(track, 8)?.layout).toMatchObject({ kind: "fit", uncovered: true });
  });

  test.each(["analysis_unavailable", "detection_unavailable"] as const)("%s is a typed failure with the unavailable copy", (reason) => {
    const planned = plan(defaultStudioLayout(), reason);
    expect(planned.notices.map((notice) => notice.code)).toEqual([`layout_${reason}`]);
    expect(statusOf(planned.notices)).toBe("failed");
    expect(currentLayoutNote("failed")).toBe(LAYOUT_STATE_COPY.failed);
  });

  test("the status mapping: evidence present or missing, crossed with a render in flight or not", () => {
    for (const preparing of [true, false]) {
      // Evidence present (no analyzing notice), however the render state stands.
      expect(layoutEvidenceStatusFromNotices([], preparing)).toBe("available");
      expect(layoutEvidenceStatusFromNotices(["background_image_pending"], preparing)).toBe("available");
      expect(layoutEvidenceStatusFromNotices(["layout_partial_coverage"], preparing)).toBe("available");
      expect(layoutEvidenceStatusFromNotices(["layout_analysis_unavailable"], preparing)).toBe("failed");
      expect(layoutEvidenceStatusFromNotices(["layout_detection_unavailable"], preparing)).toBe("failed");
      expect(layoutEvidenceStatusFromNotices(["layout_partial_coverage", "layout_analysis_unavailable"], preparing)).toBe("failed");
    }
    // Evidence missing: pending while something is in flight, a distinct state when nothing is.
    expect(layoutEvidenceStatusFromNotices(["layout_analyzing"], true)).toBe("pending");
    expect(layoutEvidenceStatusFromNotices(["layout_analyzing"], false)).toBe("unprepared");
  });

  test("pending and unprepared plan the same and offer no picker, tiles or crop; only the copy differs", () => {
    const planned = plan(defaultStudioLayout(), "missing");
    expect(planned.notices.map((notice) => notice.code)).toEqual(["layout_analyzing"]);
    const track = layoutTrackScenes(planned.targets[0]!.scenes);
    const scene = layoutSceneAt(track, 1)!;
    for (const status of ["pending", "unprepared"] as const) {
      expect(sceneLayoutChoices(scene, status, "9:16")).toEqual([]);
      expect(canChangeSceneLayout(scene, status, "9:16")).toBe(false);
      expect(canSelectSceneTiles(scene, status)).toBe(false);
      for (const kind of ["fill", "fit", "split"] as const) expect(applySceneLayout(defaultStudioLayout(), "9:16", scene, kind, "pin", status)).toBeNull();
    }
    expect(currentLayoutNote("pending", scene)).toBe(LAYOUT_STATE_COPY.analyzing);
    expect(currentLayoutNote("unprepared", scene)).toBe(LAYOUT_STATE_COPY.unprepared);
    expect(LAYOUT_STATE_COPY.unprepared).toBe("Layouts are chosen when this clip is exported.");
    expect(layoutTriggerLabel(scene, "pending")).toBe("Layout: Analyzing…");
    expect(layoutTriggerLabel(scene, "unprepared")).toMatch(/^Layout: (Fill|Fit)$/);
  });
});

describe("layoutTrackEqual seams", () => {
  const seam = (over: Partial<CompositionSeam> = {}): CompositionSeam => ({
    sourceMs: 12_000,
    editedSec: 2,
    compositionSec: 2,
    kind: "layout",
    leftSec: 2,
    rightSec: 6,
    eligible: true,
    blockedBy: null,
    maxDurationSec: 1,
    record: null,
    transition: { type: "flash-white", durationSec: 0.5, source: "manual" },
    ...over,
  });
  const withSeams = (seams: CompositionSeam[]) => ({ aspect: "9:16" as const, evidenceStatus: "available" as const, scenes: [trackScene(0, 4)], seams });

  test("identical seams are equal, even as new objects", () => {
    expect(layoutTrackEqual(withSeams([seam()]), withSeams([seam()]))).toBe(true);
  });

  test("a changed field, a changed record or a different count is not equal", () => {
    expect(layoutTrackEqual(withSeams([seam()]), withSeams([seam({ compositionSec: 2.5 })]))).toBe(false);
    expect(layoutTrackEqual(withSeams([seam()]), withSeams([seam({ transition: { type: "flash-black", durationSec: 0.5, source: "manual" } })]))).toBe(false);
    expect(layoutTrackEqual(withSeams([seam()]), withSeams([seam({ transition: null })]))).toBe(false);
    expect(layoutTrackEqual(withSeams([seam()]), withSeams([seam({ record: { sourceMs: 12_000, type: "none", durationSec: 0.5 } })]))).toBe(false);
    expect(layoutTrackEqual(withSeams([seam()]), withSeams([seam(), seam({ sourceMs: 20_000 })]))).toBe(false);
    expect(layoutTrackEqual(withSeams([seam()]), withSeams([]))).toBe(false);
  });
});
