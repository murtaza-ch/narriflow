import { describe, expect, test } from "bun:test";
import {
  captionPresetSchema,
  DEFAULT_LAYOUT_PREFERENCES,
  editorDocumentSchema,
  studioEditsSchema,
} from "@narriflow/validators";
import {
  planClipComposition,
  type CompositionBackgroundLayer,
  type CompositionSourceVideoLayer,
  type CompositionTargetPlan,
} from "./clip-composition-plan";
import { layoutEvidenceFixture } from "./layout-evidence.fixtures";

/** Scene layouts in the plan: AI choice, pinned edits, tiles, background and stale evidence. */

const SOURCE = { identity: "source:layouts", kind: "video" as const, width: 1920, height: 1080 };
const VERTICAL = { id: "vertical", aspectRatio: "9:16" as const, width: 1080, height: 1920 };
const WIDE = { id: "wide", aspectRatio: "16:9" as const, width: 1920, height: 1080 };

function makeDocument(studioEdits: Record<string, unknown> = {}) {
  return editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 0,
    clipEndSec: 6,
    captionPreset: captionPresetSchema.parse({}),
    transcriptSlice: [],
    studioEdits: studioEditsSchema.parse(studioEdits),
    brollUrl: null,
    deletedRanges: [],
  });
}

/** A solo scene, a two-person scene, then a four-person scene. */
function evidenceFor(document: ReturnType<typeof makeDocument>) {
  return layoutEvidenceFixture({
    sourceIdentity: SOURCE.identity,
    document,
    scenes: [
      { startSec: 0, endSec: 2, subjects: [{ cx: 0.5 }] },
      { startSec: 2, endSec: 4, subjects: [{ cx: 0.25 }, { cx: 0.75 }] },
      { startSec: 4, endSec: 6, subjects: [{ cx: 0.2 }, { cx: 0.4 }, { cx: 0.6 }, { cx: 0.8 }] },
    ],
  });
}

function plan(
  document: ReturnType<typeof makeDocument>,
  options: { evidence?: ReturnType<typeof evidenceFor> | null; targets?: readonly (typeof VERTICAL | typeof WIDE)[] } = {},
) {
  const result = planClipComposition({
    document,
    source: SOURCE,
    evidence: { layout: options.evidence === undefined ? evidenceFor(document) : options.evidence },
    assets: { backgroundImage: { state: "missing" } },
    targets: options.targets ?? [VERTICAL],
  });
  if (result.status === "invalid") throw new Error(result.error.code);
  return result;
}

function sourceLayers(target: CompositionTargetPlan, sceneIndex: number) {
  return (target.scenes[sceneIndex]?.layers ?? []).filter(
    (layer): layer is CompositionSourceVideoLayer => layer.kind === "source-video",
  );
}

function backgroundLayer(target: CompositionTargetPlan, sceneIndex: number) {
  return (target.scenes[sceneIndex]?.layers ?? []).find(
    (layer): layer is CompositionBackgroundLayer => layer.kind === "background",
  );
}

describe("scene layouts in the composition plan", () => {
  test("the AI picks a layout per scene from the ratio's preferences", () => {
    const result = plan(makeDocument(), { targets: [VERTICAL, WIDE] });
    expect(result.status).toBe("ready");
    const [vertical, wide] = result.plan.targets;
    // Default 9:16 preferences allow Fill, Fit and Split (not Four); 16:9 allows Fill and Fit.
    expect(vertical!.scenes.map((scene) => scene.layout?.kind)).toEqual(["fill", "split", "fit"]);
    expect(vertical!.scenes.every((scene) => scene.layout?.source === "ai" && scene.layout.editId === null)).toBe(true);
    expect(sourceLayers(vertical!, 1)).toHaveLength(2);
    expect(sourceLayers(vertical!, 1).map((layer) => layer.tile.index)).toEqual([0, 1]);
    expect(wide!.scenes.every((scene) => scene.layout?.kind !== "split")).toBe(true);
  });

  test("a pinned edit decides the scene its range covers, and draws Four with four tiles", () => {
    const document = makeDocument({
      layout: {
        preferences: DEFAULT_LAYOUT_PREFERENCES,
        scenes: [{ id: "pin-four", aspectRatio: "9:16", startSec: 4, endSec: 6, layout: "four" }],
      },
    });
    const result = plan(document, { targets: [VERTICAL, WIDE] });
    const [vertical, wide] = result.plan.targets;
    expect(vertical!.scenes[2]?.layout).toEqual({ kind: "four", source: "manual", editId: "pin-four", range: { startSec: 4, endSec: 6 } });
    expect(sourceLayers(vertical!, 2)).toHaveLength(4);
    expect(new Set(sourceLayers(vertical!, 2).map((layer) => layer.id)).size).toBe(4);
    // The edit belongs to 9:16; the wide target keeps its AI choice.
    expect(wide!.scenes[2]?.layout?.source).toBe("ai");
  });

  test("an edit's crop pins its tile", () => {
    const crop = { x: 0.1, y: 0.2, w: 0.3, h: 0.5 };
    const document = makeDocument({
      layout: {
        preferences: DEFAULT_LAYOUT_PREFERENCES,
        scenes: [{ id: "pin-fill", aspectRatio: "9:16", startSec: 0, endSec: 2, layout: "fill", crops: [crop] }],
      },
    });
    const [layer] = sourceLayers(plan(document).plan.targets[0]!, 0);
    expect(layer?.tile.manualCrop).toBe(true);
    expect(layer?.sourceCropTrack).toBeUndefined();
  });

  test("an edit for a layout the ratio does not offer falls back to the AI choice", () => {
    const document = makeDocument({
      layout: {
        preferences: DEFAULT_LAYOUT_PREFERENCES,
        scenes: [{ id: "pin-split", aspectRatio: "16:9", startSec: 2, endSec: 4, layout: "split" }],
      },
    });
    const [wide] = plan(document, { targets: [WIDE] }).plan.targets;
    expect(wide!.scenes[1]?.layout?.source).toBe("ai");
    expect(wide!.scenes[1]?.layout?.kind).not.toBe("split");
  });

  test("Fit draws the source over the blurred background", () => {
    const document = makeDocument({
      layout: { preferences: { ...DEFAULT_LAYOUT_PREFERENCES, "9:16": { layouts: ["fit"], fitCrop: "original" } }, scenes: [] },
    });
    const vertical = plan(document).plan.targets[0]!;
    expect(vertical.scenes.map((scene) => scene.layout?.kind)).toEqual(["fit", "fit", "fit"]);
    const background = backgroundLayer(vertical, 0);
    expect(background?.fill.kind).toBe("blur");
    expect(background?.zIndex).toBeLessThan(sourceLayers(vertical, 0)[0]!.zIndex);
    // Fit keeps the source's 16:9 shape inside the portrait canvas.
    const [tile] = sourceLayers(vertical, 0);
    expect(tile!.destination.width).toBe(1080);
    expect(tile!.destination.height).toBeLessThan(1920);
  });

  test("background None is black and Fill needs no background", () => {
    const document = makeDocument({
      background: { style: "none" },
      layout: { preferences: { ...DEFAULT_LAYOUT_PREFERENCES, "9:16": { layouts: ["fit", "fill"], fitCrop: "original" } }, scenes: [] },
    });
    const vertical = plan(document).plan.targets[0]!;
    const fitScene = vertical.scenes.findIndex((scene) => scene.layout?.kind === "fit");
    const fillScene = vertical.scenes.findIndex((scene) => scene.layout?.kind === "fill");
    if (fitScene >= 0) expect(backgroundLayer(vertical, fitScene)?.fill).toEqual({ kind: "color", color: "#000000" });
    if (fillScene >= 0) expect(backgroundLayer(vertical, fillScene)).toBeUndefined();
    expect(fitScene >= 0 || fillScene >= 0).toBe(true);
  });

  test("padding and corners inset rounded tiles over the background", () => {
    const document = makeDocument({
      background: { style: "color", color: "#112233", tiles: { fill: { cornerPct: 10, paddingPct: 5 } } },
    });
    const vertical = plan(document).plan.targets[0]!;
    expect(vertical.scenes[0]?.layout?.kind).toBe("fill");
    expect(backgroundLayer(vertical, 0)?.fill).toEqual({ kind: "color", color: "#112233" });
    const [tile] = sourceLayers(vertical, 0);
    expect(tile?.mask?.kind).toBe("rounded");
    expect(tile!.destination.x).toBeGreaterThan(0);
    expect(tile!.destination.width).toBeLessThan(1080);
  });

  test("evidence for another part of the source plans one pending Fill scene", () => {
    const document = makeDocument();
    const stale = layoutEvidenceFixture({
      sourceIdentity: SOURCE.identity,
      document,
      range: { startSec: 20, endSec: 26 },
    });
    const result = plan(document, { evidence: stale });
    expect(result.status).toBe("pending");
    const vertical = result.plan.targets[0]!;
    expect(vertical.scenes).toHaveLength(1);
    expect(vertical.scenes[0]?.layout).toEqual({ kind: "fill", source: "ai", editId: null, range: { startSec: 0, endSec: 6 } });
    expect(result.plan.notices).toContainEqual(expect.objectContaining({ code: "layout_analyzing", targetId: "vertical" }));
  });

  test("every planned source crop and track key is on FFmpeg's even grid", () => {
    // Tracked subjects whose keys fall between scene bounds, so the plan interpolates scene endpoints.
    const document = makeDocument();
    const evidence = layoutEvidenceFixture({
      sourceIdentity: SOURCE.identity,
      document,
      scenes: [
        { startSec: 0, endSec: 2.5, subjects: [{ cx: 0.31, cy: 0.37, track: [{ timeSec: 0.3, cx: 0.33, cy: 0.41 }, { timeSec: 2.9, cx: 0.61, cy: 0.29 }] }] },
        { startSec: 2.5, endSec: 6, subjects: [{ cx: 0.27, track: [{ timeSec: 2, cx: 0.2, cy: 0.33 }, { timeSec: 5.3, cx: 0.41, cy: 0.47 }] }, { cx: 0.73 }] },
      ],
    });
    const vertical = plan(document, { evidence }).plan.targets[0]!;
    const crops = vertical.scenes.flatMap((_, index) =>
      sourceLayers(vertical, index).flatMap((layer) => [layer.sourceCrop, ...(layer.sourceCropTrack ?? [])]),
    );
    expect(crops.length).toBeGreaterThan(4);
    for (const crop of crops) {
      expect([crop.x % 2, crop.y % 2, crop.width % 2, crop.height % 2]).toEqual([0, 0, 0, 0]);
    }
  });

  describe("without usable evidence the clip is one centred Fill scene", () => {
    // Four only, and a pinned Four crop covering the whole clip's midpoint (3 s).
    const fourOnly = makeDocument({
      layout: {
        preferences: { ...DEFAULT_LAYOUT_PREFERENCES, "9:16": { layouts: ["four"], fitCrop: "original" } },
        scenes: [{ id: "pin-four", aspectRatio: "9:16", startSec: 0, endSec: 6, layout: "four", crops: [{ x: 0, y: 0, w: 0.25, h: 0.5 }] }],
      },
    });
    const failed = (reason: "analysis_unavailable" | "detection_unavailable") => ({
      version: 2 as const,
      engine: "scene-evidence-v2" as const,
      sourceIdentity: SOURCE.identity,
      analyzedAtISO: "2026-12-04T00:00:00.000Z",
      state: "failed" as const,
      reason,
    });
    const cases = [
      { name: "missing", evidence: null, status: "pending", code: "layout_analyzing" },
      {
        name: "another part of the source",
        evidence: layoutEvidenceFixture({ sourceIdentity: SOURCE.identity, document: fourOnly, range: { startSec: 20, endSec: 26 } }),
        status: "pending",
        code: "layout_analyzing",
      },
      { name: "failed detection", evidence: failed("detection_unavailable"), status: "ready", code: "layout_detection_unavailable" },
      { name: "failed analysis", evidence: failed("analysis_unavailable"), status: "ready", code: "layout_analysis_unavailable" },
    ] as const;
    for (const entry of cases) {
      test(`${entry.name} evidence ignores the allowed set and scene edits`, () => {
        const result = plan(fourOnly, { evidence: entry.evidence as never });
        expect(result.status).toBe(entry.status);
        const vertical = result.plan.targets[0]!;
        expect(vertical.scenes).toHaveLength(1);
        expect(vertical.scenes[0]?.layout).toEqual({ kind: "fill", source: "ai", editId: null, range: { startSec: 0, endSec: 6 } });
        const tiles = sourceLayers(vertical, 0);
        expect(tiles).toHaveLength(1);
        // Centred: a 9:16 cover crop in the middle of the 1920 x 1080 source, not the pinned crop.
        expect(tiles[0]!.tile.manualCrop).toBe(false);
        expect(tiles[0]!.sourceCrop.x + tiles[0]!.sourceCrop.width / 2).toBe(960);
        expect(tiles[0]!.destination).toEqual({ x: 0, y: 0, width: 1080, height: 1920 });
        expect(result.plan.notices).toContainEqual(expect.objectContaining({ code: entry.code, targetId: "vertical" }));
      });
    }
  });
});
