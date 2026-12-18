import { describe, expect, test } from "bun:test";
import {
  captionedVideoFramingEdits,
  captionPresetSchema,
  DEFAULT_BACKGROUND_LOOK,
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
import { compositionBackgroundBlurSigmaPx } from "./background-blur";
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

/** A scene background record for the 9:16 ratio; the rest of the look is the default. */
function look(id: string, startSec: number, endSec: number, extra: Record<string, unknown> = {}) {
  return { id, aspectRatio: "9:16", startSec, endSec, ...DEFAULT_BACKGROUND_LOOK, ...extra };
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
    // Default 9:16 preferences allow Fill, Fit, Split, ScreenShare and Gameplay (not Three or Four); 16:9 allows Fill and Fit.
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
      background: { scenes: [look("none-all", 0, 6, { style: "none" })] },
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
      background: { scenes: [look("rounded", 0, 6, { style: "color", color: "#112233", cornerPct: 10, paddingPct: 5 })] },
    });
    const vertical = plan(document).plan.targets[0]!;
    expect(vertical.scenes[0]?.layout?.kind).toBe("fill");
    expect(backgroundLayer(vertical, 0)?.fill).toEqual({ kind: "color", color: "#112233" });
    const [tile] = sourceLayers(vertical, 0);
    expect(tile?.mask?.kind).toBe("rounded");
    expect(tile!.destination.x).toBeGreaterThan(0);
    expect(tile!.destination.width).toBeLessThan(1080);
  });

  describe("each scene has its own background look", () => {
    const fillOnly = { ...DEFAULT_LAYOUT_PREFERENCES, "9:16": { layouts: ["fill" as const], fitCrop: "original" as const } };
    const withBackground = (scenes: readonly Record<string, unknown>[], imageUrl: string | null = null) =>
      makeDocument({ layout: { preferences: fillOnly, scenes: [] }, background: { imageUrl, scenes } });

    test("two Fill scenes with different looks get different fills, corners and padding, and a third keeps none", () => {
      const document = withBackground([
        look("a", 0, 2, { style: "color", color: "#112233", cornerPct: 10, paddingPct: 5 }),
        look("b", 2, 4, { style: "blur", blur: 80, cornerPct: 0, paddingPct: 3 }),
      ]);
      const vertical = plan(document).plan.targets[0]!;
      expect(vertical.scenes.map((scene) => scene.layout?.kind)).toEqual(["fill", "fill", "fill"]);
      expect(backgroundLayer(vertical, 0)?.fill).toEqual({ kind: "color", color: "#112233" });
      expect(backgroundLayer(vertical, 1)?.fill).toEqual({ kind: "blur", sigmaPx: compositionBackgroundBlurSigmaPx(80, VERTICAL) });
      expect(backgroundLayer(vertical, 2)).toBeUndefined();
      const [first] = sourceLayers(vertical, 0);
      const [second] = sourceLayers(vertical, 1);
      const [third] = sourceLayers(vertical, 2);
      expect(first?.mask?.kind).toBe("rounded");
      expect(second?.mask).toBeUndefined();
      expect(third?.destination).toEqual({ x: 0, y: 0, width: 1080, height: 1920 });
      expect(first!.destination.width).toBeLessThan(second!.destination.width);
      expect(second!.destination.width).toBeLessThan(third!.destination.width);
    });

    test("a record of another ratio does not reach this one", () => {
      const document = withBackground([{ ...look("wide", 0, 6, { style: "color", color: "#112233", paddingPct: 5 }), aspectRatio: "16:9" }]);
      expect(backgroundLayer(plan(document).plan.targets[0]!, 0)).toBeUndefined();
    });

    test("a Fit scene with no record is Blur 30", () => {
      const document = makeDocument({ layout: { preferences: { ...DEFAULT_LAYOUT_PREFERENCES, "9:16": { layouts: ["fit"], fitCrop: "original" } }, scenes: [] } });
      const vertical = plan(document).plan.targets[0]!;
      expect(backgroundLayer(vertical, 1)?.fill).toEqual({ kind: "blur", sigmaPx: compositionBackgroundBlurSigmaPx(30, VERTICAL) });
    });

    test("the Image style in two scenes draws the clip's one image", () => {
      const document = withBackground(
        [look("a", 0, 2, { style: "image", paddingPct: 4 }), look("b", 2, 4, { style: "image", color: "#223344", cornerPct: 6 })],
        "https://cdn.example/bg.png",
      );
      const result = planClipComposition({
        document,
        source: SOURCE,
        evidence: { layout: evidenceFor(document) },
        assets: { backgroundImage: { state: "available", ref: "background:bg" } },
        targets: [VERTICAL],
      });
      if (result.status === "invalid") throw new Error(result.error.code);
      const vertical = result.plan.targets[0]!;
      expect(backgroundLayer(vertical, 0)?.fill).toEqual({ kind: "image", ref: "background:bg", fallbackColor: "#000000" });
      expect(backgroundLayer(vertical, 1)?.fill).toEqual({ kind: "image", ref: "background:bg", fallbackColor: "#223344" });
      expect(result.plan.notices.some((notice) => notice.code.startsWith("background_image"))).toBe(false);
    });

    test("an Image scene without its image says so, and a clip with no Image scene does not", () => {
      const withImage = plan(withBackground([look("a", 0, 2, { style: "image", paddingPct: 4 })], "https://cdn.example/bg.png"));
      expect(withImage.plan.notices).toContainEqual(expect.objectContaining({ code: "background_image_unavailable" }));
      expect(backgroundLayer(withImage.plan.targets[0]!, 0)?.fill).toEqual({ kind: "color", color: "#000000" });
      const without = plan(withBackground([look("a", 0, 2, { style: "color", color: "#112233", paddingPct: 4 })], "https://cdn.example/bg.png"));
      expect(without.plan.notices.some((notice) => notice.code.startsWith("background_image"))).toBe(false);
    });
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

  describe("without usable evidence the scene follows the allowed set", () => {
    const failed = {
      version: 2 as const,
      engine: "scene-evidence-v3" as const,
      sourceIdentity: SOURCE.identity,
      analyzedAtISO: "2026-12-04T00:00:00.000Z",
      state: "failed" as const,
      reason: "analysis_unavailable" as const,
    };
    const ALLOWED = {
      "Fill, Fit and Split": { layouts: ["fill", "fit", "split"], expected: "fill" },
      "Fit": { layouts: ["fit"], expected: "fit" },
      "Split": { layouts: ["split"], expected: "fit" },
      "Fit and Split": { layouts: ["fit", "split"], expected: "fit" },
    } as const;
    const withPreferences = (layouts: readonly string[], scenes: unknown[] = []) =>
      makeDocument({
        layout: { preferences: { ...DEFAULT_LAYOUT_PREFERENCES, "9:16": { layouts, fitCrop: "original" } }, scenes },
      });
    // The three states: pending (no evidence), failed, and uncovered (evidence for the first 3 s of a 6 s clip).
    const STATES = {
      pending: { code: "layout_analyzing", evidence: () => null },
      failed: { code: "layout_analysis_unavailable", evidence: () => failed },
      uncovered: {
        code: "layout_partial_coverage",
        evidence: (document: ReturnType<typeof makeDocument>) =>
          layoutEvidenceFixture({
            sourceIdentity: SOURCE.identity,
            document,
            range: { startSec: 0, endSec: 3 },
            scenes: [{ startSec: 0, endSec: 3, subjects: [{ cx: 0.5 }] }],
          }),
      },
    } as const;
    /** The scene with no evidence: the only one, or the uncovered tail. */
    const unmeasured = (state: keyof typeof STATES, document: ReturnType<typeof makeDocument>) => {
      const result = plan(document, { evidence: STATES[state].evidence(document) as never });
      const vertical = result.plan.targets[0]!;
      const index = vertical.scenes.length - 1;
      expect(vertical.scenes.length).toBe(state === "uncovered" ? 2 : 1);
      expect(result.plan.notices).toContainEqual(expect.objectContaining({ code: STATES[state].code, targetId: "vertical" }));
      return { vertical, index, scene: vertical.scenes[index]! };
    };

    for (const state of ["pending", "failed", "uncovered"] as const) {
      describe(state, () => {
        for (const [name, { layouts, expected }] of Object.entries(ALLOWED)) {
          test(`allowed ${name} is ${expected}, centred`, () => {
            const { vertical, index, scene } = unmeasured(state, withPreferences(layouts));
            expect(scene.layout).toMatchObject({ kind: expected, source: "ai", editId: null });
            const tiles = sourceLayers(vertical, index);
            expect(tiles).toHaveLength(1);
            expect(tiles[0]!.tile.manualCrop).toBe(false);
            expect(tiles[0]!.tile.subjectId).toBeNull();
            if (expected === "fill") {
              // A 9:16 cover crop in the middle of the 1920 x 1080 source.
              expect(tiles[0]!.sourceCrop.x + tiles[0]!.sourceCrop.width / 2).toBe(960);
              expect(tiles[0]!.destination).toEqual({ x: 0, y: 0, width: 1080, height: 1920 });
            }
          });
        }

        test("a Fit pin applies and a Fill pin applies, whatever the allowed set, with centred tiles", () => {
          for (const pinned of ["fit", "fill"] as const) {
            // A stored tile crop is ignored without evidence: the tile stays centred (it applies again once evidence lands).
            const document = withPreferences(["split"], [
              { id: "pin", aspectRatio: "9:16", startSec: 0, endSec: 6, layout: pinned, crops: [{ x: 0, y: 0, w: 0.25, h: 0.5 }] },
            ]);
            const { vertical, index, scene } = unmeasured(state, document);
            expect(scene.layout).toMatchObject({ kind: pinned, source: "manual", editId: "pin" });
            const tiles = sourceLayers(vertical, index);
            expect(tiles[0]!.tile.manualCrop).toBe(false);
            expect(tiles[0]!.tile.subjectId).toBeNull();
          }
        });

        test("a pin of any other layout is ignored and the rule applies", () => {
          for (const pinned of ["split", "three", "four", "screenshare", "gameplay"] as const) {
            const document = withPreferences(["fit", "split"], [
              { id: "pin", aspectRatio: "9:16", startSec: 0, endSec: 6, layout: pinned, crops: [{ x: 0, y: 0, w: 0.25, h: 0.5 }] },
            ]);
            const { vertical, index, scene } = unmeasured(state, document);
            expect(scene.layout).toMatchObject({ kind: "fit", source: "ai", editId: null });
            expect(sourceLayers(vertical, index)[0]!.tile.manualCrop).toBe(false);
          }
        });

        test("a Captioned Video with fit framing is Fit", () => {
          const document = makeDocument(captionedVideoFramingEdits("fit"));
          expect(unmeasured(state, document).scene.layout).toMatchObject({ kind: "fit", source: "ai", editId: null });
        });
      });
    }

    test("a measured scene with no subject is Fit, while the uncovered tail after it stays Fill", () => {
      const document = withPreferences(["fill", "fit", "split"]);
      const evidence = layoutEvidenceFixture({
        sourceIdentity: SOURCE.identity,
        document,
        range: { startSec: 0, endSec: 3 },
        scenes: [{ startSec: 0, endSec: 3 }],
      });
      const vertical = plan(document, { evidence }).plan.targets[0]!;
      expect(vertical.scenes.map((scene) => scene.layout.kind)).toEqual(["fit", "fill"]);
    });

    test("the same plan serves another ratio: a 16:9 clip allowing Fit only is Fit", () => {
      const document = makeDocument(captionedVideoFramingEdits("fit"));
      const result = plan(document, { evidence: null, targets: [WIDE] });
      expect(result.plan.targets[0]!.scenes[0]!.layout).toMatchObject({ kind: "fit" });
    });
  });
});
