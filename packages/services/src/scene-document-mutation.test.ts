import { describe, expect, test } from "bun:test";
import {
  applyEditorAction,
  captionPresetSchema,
  editorDocumentSchema,
  studioEditsSchema,
  studioTextLayerSchema,
  type EditorDocument,
  type SceneBlock,
} from "@narriflow/validators";
import { PlanRequirementError } from "./plan-features";
import {
  analyzeSceneDocumentMutation,
  assertEditorDocumentFeatureDelta,
  introducedMotionGraphicImages,
  introducedUploadSelection,
} from "./scene-document-mutation";

const SCENE_ID = "10000000-0000-4000-8000-000000000001";
const SECOND_SCENE_ID = "10000000-0000-4000-8000-000000000002";
const VISUAL_ASSET_ID = "20000000-0000-4000-8000-000000000001";
const SECOND_VISUAL_ASSET_ID = "20000000-0000-4000-8000-000000000002";
const BROLL_ID = "30000000-0000-4000-8000-000000000001";
const FONT_ID = "40000000-0000-4000-8000-000000000001";

function baseDocument(): EditorDocument {
  return editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 0,
    clipEndSec: 20,
    captionPreset: captionPresetSchema.parse({}),
    transcriptSlice: [],
    studioEdits: studioEditsSchema.parse({}),
    brollUrl: null,
    deletedRanges: [],
  });
}

function colorScene(
  id = SCENE_ID,
  overrides: Partial<SceneBlock> = {},
): SceneBlock {
  return {
    schemaVersion: 1,
    id,
    anchorSec: 0,
    durationSec: 3,
    content: { kind: "color", color: "#1D4ED8" },
    motion: { entrance: "none", exit: "none", durationSec: 0.5 },
    templateSnapshot: null,
    ...overrides,
  };
}

function imageScene(id = SCENE_ID, assetId = VISUAL_ASSET_ID): SceneBlock {
  return colorScene(id, {
    content: {
      kind: "image",
      asset: {
        kind: "visual_asset",
        id: assetId,
        fingerprint: "a".repeat(64),
      },
      fit: "cover",
      backgroundColor: "#000000",
    },
  });
}

function textScene(id = SCENE_ID): SceneBlock {
  return colorScene(id, {
    content: {
      kind: "text",
      text: "Opening",
      fontFamily: "Archivo",
      fontAsset: null,
      color: "#FFFFFF",
      backgroundColor: "#000000",
    },
  });
}

describe("analyzeSceneDocumentMutation", () => {
  test("returns no Scene Block work for an unchanged document", () => {
    const current = baseDocument();

    expect(analyzeSceneDocumentMutation(current, current)).toEqual({
      changedSceneBlocks: [],
      introducedSceneReferences: [],
      introducedVisualAssetIds: [],
    });
  });

  test("rejects adding or changing a Scene Block when the workspace lacks the entitlement", () => {
    const current = baseDocument();
    const next = { ...current, sceneBlocks: [colorScene()] };

    expect(() => assertEditorDocumentFeatureDelta("free", current, next)).toThrow(
      PlanRequirementError,
    );
    try {
      assertEditorDocumentFeatureDelta("free", current, next);
    } catch (error) {
      expect(error).toMatchObject({
        code: "plan_feature_required",
        kind: "payment_required",
        details: { feature: "brand.scenes", currentTier: "free", requiredTier: "creator" },
      });
    }
    expect(() =>
      assertEditorDocumentFeatureDelta("free", next, {
        ...next,
        sceneBlocks: [colorScene(SCENE_ID, { durationSec: 4 })],
      }),
    ).toThrow(PlanRequirementError);
  });

  test("lets a downgraded Free workspace delete a Scene Block", () => {
    const current = { ...baseDocument(), sceneBlocks: [colorScene(), imageScene(SECOND_SCENE_ID)] };

    expect(() =>
      assertEditorDocumentFeatureDelta("free", current, { ...current, sceneBlocks: [current.sceneBlocks[0]!] }),
    ).not.toThrow();
    expect(() => assertEditorDocumentFeatureDelta("free", current, baseDocument())).not.toThrow();
  });

  test.each([
    ["scene_cards", colorScene()],
    ["scene_cards", textScene()],
    ["scene_images", imageScene()],
    [
      "scene_videos",
      colorScene(SCENE_ID, {
        content: {
          kind: "video",
          asset: {
            kind: "visual_asset",
            id: VISUAL_ASSET_ID,
            fingerprint: "b".repeat(64),
          },
          sourceStartSec: 0,
          sourceEndSec: 3,
          fit: "cover",
          backgroundColor: "#000000",
          muted: false,
          volume: 100,
        },
      }),
    ],
    [
      "scene_templates",
      colorScene(SCENE_ID, {
        templateSnapshot: {
          templateId: "50000000-0000-4000-8000-000000000001",
          templateRevision: 1,
          fingerprint: "c".repeat(64),
          name: "Opening",
        },
      }),
    ],
  ] as const)("admits entitled %s Scene Blocks without deployment switches", (_group, scene) => {
    const current = baseDocument();
    expect(() => assertEditorDocumentFeatureDelta("creator", current, { ...current, sceneBlocks: [scene] })).not.toThrow();
  });

  test("classifies changed Scene Blocks separately from introduced references", () => {
    const currentScene = imageScene();
    const current = { ...baseDocument(), sceneBlocks: [currentScene] };
    const restyled = {
      ...currentScene,
      content: { ...currentScene.content, fit: "contain" as const },
    };
    const introduced = imageScene(SECOND_SCENE_ID, SECOND_VISUAL_ASSET_ID);
    const next = { ...current, sceneBlocks: [restyled, introduced] };

    const analysis = analyzeSceneDocumentMutation(current, next);

    expect(analysis.changedSceneBlocks).toEqual([restyled, introduced]);
    expect(analysis.introducedSceneReferences).toEqual([introduced]);
  });

  test("lets a downgraded workspace delete Scenes without returning them for reference checks", () => {
    const removed = colorScene();
    const kept = colorScene(SECOND_SCENE_ID, { content: { kind: "color", color: "#000000" } });
    const current = { ...baseDocument(), sceneBlocks: [removed, kept] };
    expect(analyzeSceneDocumentMutation(current, baseDocument()).changedSceneBlocks).toEqual([]);

    expect(() =>
      assertEditorDocumentFeatureDelta("creator", current, baseDocument()),
    ).not.toThrow();
    expect(() =>
      assertEditorDocumentFeatureDelta("free", current, { ...current, sceneBlocks: [kept] }),
    ).not.toThrow();
    // Content that remains and changes is still checked.
    expect(() =>
      assertEditorDocumentFeatureDelta("free", current, {
        ...current,
        sceneBlocks: [{ ...kept, durationSec: 4 }],
      }),
    ).toThrow(PlanRequirementError);
  });

  test("lets a downgraded Free workspace turn a saved Scene's motion off, but not change it otherwise", () => {
    const animated = colorScene(SCENE_ID, { motion: { entrance: "fade", exit: "fade", durationSec: 0.5 } });
    const current = { ...baseDocument(), sceneBlocks: [animated] };
    const stopped = { ...animated, motion: { entrance: "none" as const, exit: "none" as const, durationSec: 0.5 } };

    expect(() =>
      assertEditorDocumentFeatureDelta("free", current, { ...current, sceneBlocks: [stopped] }),
    ).not.toThrow();
    expect(() =>
      assertEditorDocumentFeatureDelta("free", current, { ...current, sceneBlocks: [stopped] }),
    ).not.toThrow();
    expect(() =>
      assertEditorDocumentFeatureDelta("free", current, {
        ...current,
        sceneBlocks: [{ ...stopped, durationSec: 4 }],
      }),
    ).toThrow(PlanRequirementError);
    expect(() =>
      assertEditorDocumentFeatureDelta("free", current, {
        ...current,
        sceneBlocks: [{ ...animated, motion: { entrance: "fade", exit: "none", durationSec: 0.5 } }],
      }),
    ).toThrow(PlanRequirementError);
  });

  test("deduplicates newly introduced visual assets across scenes and B-roll", () => {
    const current = baseDocument();
    const next = editorDocumentSchema.parse({
      ...current,
      sceneBlocks: [
        imageScene(SCENE_ID, VISUAL_ASSET_ID),
        {
          ...imageScene(SECOND_SCENE_ID, VISUAL_ASSET_ID),
          anchorSec: 3,
        },
      ],
      studioEdits: {
        ...current.studioEdits,
        visualBroll: [{
          id: BROLL_ID,
          asset: {
            kind: "visual_asset",
            id: SECOND_VISUAL_ASSET_ID,
            fingerprint: "d".repeat(64),
          },
          startSec: 4,
          endSec: 7,
          fit: "cover",
        }],
      },
    });

    expect(
      analyzeSceneDocumentMutation(current, next)
        .introducedVisualAssetIds,
    ).toEqual([VISUAL_ASSET_ID, SECOND_VISUAL_ASSET_ID]);
  });

  test("returns only the replacement visual asset when a reference changes", () => {
    const current = {
      ...baseDocument(),
      sceneBlocks: [imageScene(SCENE_ID, VISUAL_ASSET_ID)],
    };
    const next = {
      ...current,
      sceneBlocks: [imageScene(SCENE_ID, SECOND_VISUAL_ASSET_ID)],
    };

    expect(
      analyzeSceneDocumentMutation(current, next)
        .introducedVisualAssetIds,
    ).toEqual([SECOND_VISUAL_ASSET_ID]);
  });

  test("does not introduce a visual asset when its reference is removed", () => {
    const current = {
      ...baseDocument(),
      sceneBlocks: [imageScene(SCENE_ID, VISUAL_ASSET_ID)],
    };

    expect(
      analyzeSceneDocumentMutation(current, baseDocument())
        .introducedVisualAssetIds,
    ).toEqual([]);
  });

  test("treats a changed brand-font reference as newly introduced", () => {
    const currentScene = textScene();
    const nextScene = {
      ...currentScene,
      content: {
        ...currentScene.content,
        fontFamily: "Narriflow Sans",
        fontAsset: {
          kind: "brand_font" as const,
          id: FONT_ID,
          fingerprint: "e".repeat(64),
        },
      },
    };
    const current = { ...baseDocument(), sceneBlocks: [currentScene] };

    expect(
      analyzeSceneDocumentMutation(
        current,
        { ...current, sceneBlocks: [nextScene] },
      ).introducedSceneReferences,
    ).toEqual([nextScene]);
  });
});

describe("assertEditorDocumentFeatureDelta after a downgrade", () => {
  const THIRD_SCENE_ID = "10000000-0000-4000-8000-000000000003";
  // 20s of footage with an intro card, a card after 10s, and an end card.
  function documentWithScenes(extra: Partial<EditorDocument> = {}): EditorDocument {
    return editorDocumentSchema.parse({
      ...baseDocument(),
      sceneBlocks: [
        colorScene(SCENE_ID, { anchorSec: 0 }),
        colorScene(SECOND_SCENE_ID, { anchorSec: 13 }),
        colorScene(THIRD_SCENE_ID, { anchorSec: 26 }),
      ],
      ...extra,
    });
  }
  test("deleting any Scene is cleanup, though it shifts the Scenes after it", () => {
    const current = documentWithScenes();
    for (const id of [SCENE_ID, SECOND_SCENE_ID, THIRD_SCENE_ID]) {
      const next = applyEditorAction(current, { type: "deleteSceneBlock", id });
      expect(next).not.toBe(current);
      expect(() => assertEditorDocumentFeatureDelta("free", current, next)).not.toThrow();
    }
    const two = applyEditorAction(
      applyEditorAction(current, { type: "deleteSceneBlock", id: SCENE_ID }),
      { type: "deleteSceneBlock", id: SECOND_SCENE_ID },
    );
    expect(() => assertEditorDocumentFeatureDelta("free", current, two)).not.toThrow();
  });

  test("cutting footage moves Scenes with it and is not a Scene edit", () => {
    const current = documentWithScenes();
    const cut = applyEditorAction(current, { type: "deleteRange", range: { startSec: 2, endSec: 4 } });
    expect(cut.sceneBlocks.map((scene) => scene.anchorSec)).toEqual([0, 11, 24]);
    expect(() => assertEditorDocumentFeatureDelta("free", current, cut)).not.toThrow();

    // One autosave can carry several such edits.
    const batched = applyEditorAction(
      applyEditorAction(cut, { type: "deleteSceneBlock", id: SCENE_ID }),
      { type: "deleteRange", range: { startSec: 15, endSec: 16.3 } },
    );
    expect(() => assertEditorDocumentFeatureDelta("free", current, batched)).not.toThrow();
  });

  test("moving or reordering a kept Scene is still an edit", () => {
    const current = documentWithScenes();
    const moved = applyEditorAction(current, { type: "moveSceneBlock", id: SECOND_SCENE_ID, anchorSec: 3 });
    expect(moved).not.toBe(current);
    expect(() => assertEditorDocumentFeatureDelta("free", current, moved)).toThrow(PlanRequirementError);

    const cutThenMoved = applyEditorAction(
      applyEditorAction(current, { type: "deleteRange", range: { startSec: 2, endSec: 4 } }),
      { type: "moveSceneBlock", id: THIRD_SCENE_ID, anchorSec: 3 },
    );
    expect(() => assertEditorDocumentFeatureDelta("free", current, cutThenMoved)).toThrow(PlanRequirementError);

  });

  test("turning off a template Scene's motion is cleanup; changing it is not", () => {
    const template = colorScene(SCENE_ID, {
      motion: { entrance: "fade", exit: "fade", durationSec: 0.5 },
      templateSnapshot: {
        templateId: "50000000-0000-4000-8000-000000000001",
        templateRevision: 1,
        fingerprint: "c".repeat(64),
        name: "Opening",
      },
    });
    const current = { ...baseDocument(), sceneBlocks: [template] };
    const off = applyEditorAction(current, {
      type: "updateSceneMotion",
      id: SCENE_ID,
      motion: { entrance: "none", exit: "none", durationSec: 0.5 },
    });
    expect(off.sceneBlocks[0]?.templateSnapshot).toBeNull();
    expect(() => assertEditorDocumentFeatureDelta("free", current, off)).not.toThrow();

    const changed = applyEditorAction(current, {
      type: "updateSceneMotion",
      id: SCENE_ID,
      motion: { entrance: "scale-in", exit: "none", durationSec: 0.5 },
    });
    expect(() => assertEditorDocumentFeatureDelta("free", current, changed)).toThrow(PlanRequirementError);
  });
});

describe("assertEditorDocumentFeatureDelta Scene Block motion", () => {
  test("is gated by Scenes, not by a separate motion plan feature", () => {
    const current = baseDocument();
    const animated = { ...current, sceneBlocks: [colorScene(SCENE_ID, { motion: { entrance: "fade", exit: "fade", durationSec: 0.5 } })] };
    expect(() => assertEditorDocumentFeatureDelta("free", current, animated)).toThrow(
      expect.objectContaining({ code: "plan_feature_required", details: expect.objectContaining({ feature: "brand.scenes" }) }),
    );
    expect(() => assertEditorDocumentFeatureDelta("creator", current, animated)).not.toThrow();
    const retimed = { ...animated, sceneBlocks: [{ ...animated.sceneBlocks[0], motion: { entrance: "scale-in" as const, exit: "none" as const, durationSec: 0.5 } }] };
    expect(() => assertEditorDocumentFeatureDelta("free", animated, retimed)).toThrow(PlanRequirementError);
  });
});

describe("assertEditorDocumentFeatureDelta censor", () => {
  function documentWithCensor(): EditorDocument {
    return editorDocumentSchema.parse({
      ...baseDocument(),
      censorSegments: [{
        schemaVersion: 1,
        id: "50000000-0000-4000-8000-000000000001",
        sourceWordIds: ["word:one"],
        sourceStartSec: 1,
        sourceEndSec: 1.4,
        treatment: "beep",
        paddingSec: 0.06,
        beepSettings: { frequencyHz: 1_000, levelDb: -8 },
        captionMaskPolicy: null,
        suggestionFingerprint: "e".repeat(64),
        policyVersion: "auto-censor-v1",
        enabled: true,
      }],
    });
  }

  test("lets a downgraded workspace disable or remove an existing censor", () => {
    const current = documentWithCensor();
    expect(() => assertEditorDocumentFeatureDelta("free", current, {
      ...current,
      censorSegments: [{ ...current.censorSegments[0]!, enabled: false }],
    })).not.toThrow();
    expect(() => assertEditorDocumentFeatureDelta("free", current, { ...current, censorSegments: [] })).not.toThrow();
  });

  test("still gates creating, enabling, or editing an enabled censor", () => {
    const current = documentWithCensor();
    const disabled = { ...current, censorSegments: [{ ...current.censorSegments[0]!, enabled: false }] };
    const refusal = expect.objectContaining({ code: "plan_feature_required", details: expect.objectContaining({ feature: "editor.censoring" }) });
    expect(() => assertEditorDocumentFeatureDelta("free", disabled, current)).toThrow(refusal);
    expect(() => assertEditorDocumentFeatureDelta("free", baseDocument(), current)).toThrow(refusal);
    expect(() => assertEditorDocumentFeatureDelta("free", current, {
      ...current,
      censorSegments: [{ ...current.censorSegments[0]!, paddingSec: 0.1 }],
    })).toThrow(refusal);
  });
});

describe("introducedMotionGraphicImages", () => {
  const upload = (n: number, fingerprint = "ab".repeat(32)) => ({ kind: "visual_asset" as const, id: `00000000-0000-4000-8000-00000000000${n}`, fingerprint });
  const doc = (graphics: Array<{ id: string; images: Record<string, ReturnType<typeof upload>> }>) =>
    ({ studioEdits: { motionGraphics: graphics } }) as unknown as Parameters<typeof introducedMotionGraphicImages>[0];

  test("lists only uploads the change adds, by asset id and fingerprint", () => {
    const current = doc([{ id: "a", images: { avatar: upload(1) } }]);
    expect(introducedMotionGraphicImages(current, current)).toEqual([]);
    expect(introducedMotionGraphicImages(current, doc([]))).toEqual([]);
    // Moved to another graphic: already held, so not re-vouched.
    expect(introducedMotionGraphicImages(current, doc([{ id: "b", images: { avatar: upload(1) } }]))).toEqual([]);
    expect(introducedMotionGraphicImages(current, doc([{ id: "a", images: { avatar: upload(1), photo: upload(2) } }]))).toEqual([{ id: "a", images: { photo: upload(2) } }]);
    // A different fingerprint for the same asset is a new reference.
    expect(introducedMotionGraphicImages(current, doc([{ id: "a", images: { avatar: upload(1, "cd".repeat(32)) } }]))).toEqual([{ id: "a", images: { avatar: upload(1, "cd".repeat(32)) } }]);
  });
});

describe("introducedUploadSelection", () => {
  const withScenes = (document: EditorDocument, sceneBlocks: SceneBlock[]): EditorDocument => ({ ...document, sceneBlocks });
  const fontScene = (id = SCENE_ID): SceneBlock => {
    const scene = textScene(id);
    return { ...scene, content: { ...scene.content, fontAsset: { kind: "brand_font", id: FONT_ID, fingerprint: "b".repeat(64) } } as SceneBlock["content"] };
  };

  test("a newly added uploaded image, and a newly named custom font, are selections", () => {
    const current = baseDocument();
    expect(introducedUploadSelection(current, withScenes(current, [imageScene()]))).toEqual({ assetIds: [VISUAL_ASSET_ID], audioIds: [], fontCount: 0 });
    expect(introducedUploadSelection(current, withScenes(current, [fontScene()]))).toEqual({ assetIds: [], audioIds: [], fontCount: 1 });
  });

  test("a scene that keeps its image or font is not a new selection", () => {
    const current = withScenes(baseDocument(), [imageScene(SCENE_ID), fontScene(SECOND_SCENE_ID)]);
    const moved = withScenes(current, [{ ...imageScene(SCENE_ID), anchorSec: 4 }, { ...fontScene(SECOND_SCENE_ID), anchorSec: 8 }]);
    expect(introducedUploadSelection(current, moved)).toEqual({ assetIds: [], audioIds: [], fontCount: 0 });
    expect(introducedUploadSelection(current, baseDocument())).toEqual({ assetIds: [], audioIds: [], fontCount: 0 });
  });

  test("swapping a scene's image for another is a new selection", () => {
    const current = withScenes(baseDocument(), [imageScene(SCENE_ID, VISUAL_ASSET_ID)]);
    expect(introducedUploadSelection(current, withScenes(current, [imageScene(SCENE_ID, SECOND_VISUAL_ASSET_ID)]))).toEqual({ assetIds: [SECOND_VISUAL_ASSET_ID], audioIds: [], fontCount: 0 });
  });

  test("a reset only restores what the document had, so it selects nothing", () => {
    const current = baseDocument();
    expect(introducedUploadSelection(current, withScenes(current, [imageScene(), fontScene(SECOND_SCENE_ID)]), "reset")).toEqual({ assetIds: [], audioIds: [], fontCount: 0 });
  });

  describe("an upload already on the clip is a new selection when a new slot uses it", () => {
    const broll = (id: string, assetId: string, startSec = 4) => ({
      id, asset: { kind: "visual_asset" as const, id: assetId, fingerprint: "a".repeat(64) }, startSec, endSec: startSec + 2, fit: "cover" as const,
    });
    const withBroll = (document: EditorDocument, visualBroll: ReturnType<typeof broll>[]): EditorDocument =>
      ({ ...document, studioEdits: { ...document.studioEdits, visualBroll } });
    const BROLL_TWO = "30000000-0000-4000-8000-000000000002";

    test("a second image Scene using the same asset counts; the Scene that keeps it does not", () => {
      const current = withScenes(baseDocument(), [imageScene(SCENE_ID)]);
      expect(introducedUploadSelection(current, withScenes(current, [imageScene(SCENE_ID), imageScene(SECOND_SCENE_ID)]))).toEqual({ assetIds: [VISUAL_ASSET_ID], audioIds: [], fontCount: 0 });
      expect(introducedUploadSelection(current, withScenes(current, [{ ...imageScene(SCENE_ID), anchorSec: 5 }]))).toEqual({ assetIds: [], audioIds: [], fontCount: 0 });
    });

    test("new B-roll that reuses a Scene's asset counts, and so does B-roll that reuses B-roll", () => {
      const current = withScenes(baseDocument(), [imageScene(SCENE_ID)]);
      expect(introducedUploadSelection(current, withBroll(current, [broll(BROLL_ID, VISUAL_ASSET_ID)]))).toEqual({ assetIds: [VISUAL_ASSET_ID], audioIds: [], fontCount: 0 });
      const held = withBroll(baseDocument(), [broll(BROLL_ID, VISUAL_ASSET_ID)]);
      expect(introducedUploadSelection(held, withBroll(held, [broll(BROLL_ID, VISUAL_ASSET_ID), broll(BROLL_TWO, VISUAL_ASSET_ID, 8)]))).toEqual({ assetIds: [VISUAL_ASSET_ID], audioIds: [], fontCount: 0 });
    });

    test("a slot that keeps its asset is exempt, even when it moves; a slot swapped to another asset counts", () => {
      const held = withBroll(withScenes(baseDocument(), [imageScene(SCENE_ID)]), [broll(BROLL_ID, VISUAL_ASSET_ID)]);
      const moved = withBroll(withScenes(held, [{ ...imageScene(SCENE_ID), anchorSec: 6 }]), [broll(BROLL_ID, VISUAL_ASSET_ID, 9)]);
      expect(introducedUploadSelection(held, moved)).toEqual({ assetIds: [], audioIds: [], fontCount: 0 });
      expect(introducedUploadSelection(held, withBroll(held, [broll(BROLL_ID, SECOND_VISUAL_ASSET_ID)]))).toEqual({ assetIds: [SECOND_VISUAL_ASSET_ID], audioIds: [], fontCount: 0 });
    });

    test("a graphic's image slot is held by its graphic id and field", () => {
      const graphic = (id: string, images: Record<string, string>) => ({
        id, templateId: "reply-to-comment-classic", startSec: 1, endSec: 4, centerX: 50, centerY: 40, scale: 1, hideCaptions: false, fields: {}, fonts: {}, colours: {},
        images: Object.fromEntries(Object.entries(images).map(([field, assetId]) => [field, { kind: "visual_asset" as const, id: assetId, fingerprint: "a".repeat(64) }])),
      });
      const withGraphics = (document: EditorDocument, graphics: ReturnType<typeof graphic>[]): EditorDocument =>
        ({ ...document, studioEdits: { ...document.studioEdits, motionGraphics: graphics as never } });
      const G1 = "11111111-1111-4111-8111-111111111111";
      const G2 = "22222222-2222-4222-8222-222222222222";
      const held = withGraphics(baseDocument(), [graphic(G1, { avatar: VISUAL_ASSET_ID })]);
      expect(introducedUploadSelection(held, withGraphics(held, [graphic(G1, { avatar: VISUAL_ASSET_ID })]))).toEqual({ assetIds: [], audioIds: [], fontCount: 0 });
      expect(introducedUploadSelection(held, withGraphics(held, [graphic(G1, { avatar: VISUAL_ASSET_ID }), graphic(G2, { avatar: VISUAL_ASSET_ID })]))).toEqual({ assetIds: [VISUAL_ASSET_ID], audioIds: [], fontCount: 0 });
      expect(introducedUploadSelection(held, withGraphics(held, [graphic(G1, { avatar: VISUAL_ASSET_ID, logo: VISUAL_ASSET_ID })]))).toEqual({ assetIds: [VISUAL_ASSET_ID], audioIds: [], fontCount: 0 });
    });

    test("colliding Motion Graphic keys cannot hide a second use of a held asset", () => {
      const graphic = (id: string, images: Record<string, string>) => ({
        id, templateId: "reply-to-comment-classic", startSec: 1, endSec: 4, centerX: 50, centerY: 40, scale: 1, hideCaptions: false, fields: {}, fonts: {}, colours: {},
        images: Object.fromEntries(Object.entries(images).map(([field, assetId]) => [field, { kind: "visual_asset" as const, id: assetId, fingerprint: "a".repeat(64) }])),
      });
      const withGraphics = (document: EditorDocument, graphics: ReturnType<typeof graphic>[]): EditorDocument =>
        ({ ...document, studioEdits: { ...document.studioEdits, motionGraphics: graphics as never } });
      // `g` + field `x:y` and `g:x` + field `y` would join to the same key.
      const held = withGraphics(baseDocument(), [graphic("g", { "x:y": VISUAL_ASSET_ID })]);
      expect(introducedUploadSelection(held, withGraphics(held, [graphic("g", { "x:y": VISUAL_ASSET_ID }), graphic("g:x", { y: VISUAL_ASSET_ID })]))).toEqual({ assetIds: [VISUAL_ASSET_ID], audioIds: [], fontCount: 0 });
      // The same asset in two fields of one graphic counts too, and a duplicate graphic id does not hide it.
      expect(introducedUploadSelection(held, withGraphics(held, [graphic("g", { "x:y": VISUAL_ASSET_ID }), graphic("g", { "x:y": VISUAL_ASSET_ID })]))).toEqual({ assetIds: [VISUAL_ASSET_ID], audioIds: [], fontCount: 0 });
    });

    test("a duplicate Scene id or B-roll id cannot hide a second use of a held asset", () => {
      const current = withScenes(baseDocument(), [imageScene(SCENE_ID)]);
      expect(introducedUploadSelection(current, withScenes(current, [imageScene(SCENE_ID), imageScene(SCENE_ID)]))).toEqual({ assetIds: [VISUAL_ASSET_ID], audioIds: [], fontCount: 0 });
      const broll = (assetId: string) => ({ id: BROLL_ID, asset: { kind: "visual_asset" as const, id: assetId, fingerprint: "a".repeat(64) }, startSec: 4, endSec: 6, fit: "cover" as const });
      const held = { ...current, studioEdits: { ...current.studioEdits, visualBroll: [broll(VISUAL_ASSET_ID)] } };
      expect(introducedUploadSelection(held, { ...held, studioEdits: { ...held.studioEdits, visualBroll: [broll(VISUAL_ASSET_ID), broll(VISUAL_ASSET_ID)] } })).toEqual({ assetIds: [VISUAL_ASSET_ID], audioIds: [], fontCount: 0 });
    });

    test("moving an upload from one slot to another keeps every count, so it is not new", () => {
      const current = withScenes(baseDocument(), [imageScene(SCENE_ID)]);
      expect(introducedUploadSelection(current, withScenes(current, [imageScene(SECOND_SCENE_ID)]))).toEqual({ assetIds: [], audioIds: [], fontCount: 0 });
    });

    test("a reset stays exempt", () => {
      const current = withScenes(baseDocument(), [imageScene(SCENE_ID)]);
      const duplicated = withBroll(withScenes(current, [imageScene(SCENE_ID), imageScene(SECOND_SCENE_ID)]), [broll(BROLL_ID, VISUAL_ASSET_ID)]);
      expect(introducedUploadSelection(current, duplicated, "reset")).toEqual({ assetIds: [], audioIds: [], fontCount: 0 });
    });
  });

  describe("fonts named outside Scenes: the caption font and Text Layers (a title is one)", () => {
    const FONT = { kind: "brand_font" as const, id: FONT_ID, fingerprint: "b".repeat(64) };
    const OTHER = { kind: "brand_font" as const, id: "40000000-0000-4000-8000-000000000002", fingerprint: "c".repeat(64) };
    const withCaptionFont = (document: EditorDocument, fontAsset: typeof FONT | null): EditorDocument =>
      ({ ...document, captionPreset: { ...document.captionPreset, fontAsset } });
    const layer = (id: string, fontAsset: typeof FONT | null, role: "body" | "title" = "body") =>
      studioTextLayerSchema.parse({ id, role, text: "Hello", style: { fontAsset } });
    const withLayers = (document: EditorDocument, textLayers: ReturnType<typeof layer>[]): EditorDocument =>
      ({ ...document, studioEdits: { ...document.studioEdits, textLayers } });

    test("a newly set caption font is a selection; keeping it, or clearing it, is not", () => {
      const current = baseDocument();
      expect(introducedUploadSelection(current, withCaptionFont(current, FONT))).toEqual({ assetIds: [], audioIds: [], fontCount: 1 });
      const held = withCaptionFont(current, FONT);
      expect(introducedUploadSelection(held, withCaptionFont(held, FONT))).toEqual({ assetIds: [], audioIds: [], fontCount: 0 });
      expect(introducedUploadSelection(held, withCaptionFont(held, null))).toEqual({ assetIds: [], audioIds: [], fontCount: 0 });
      expect(introducedUploadSelection(held, withCaptionFont(held, OTHER))).toEqual({ assetIds: [], audioIds: [], fontCount: 1 });
    });

    test("a new or restyled Text Layer, and a title, that names a font is a selection; an unchanged one is not", () => {
      const current = baseDocument();
      expect(introducedUploadSelection(current, withLayers(current, [layer("a", FONT), layer("t", FONT, "title"), layer("plain", null)]))).toEqual({ assetIds: [], audioIds: [], fontCount: 1 });
      const held = withLayers(current, [layer("a", FONT)]);
      expect(introducedUploadSelection(held, withLayers(held, [{ ...layer("a", FONT), text: "Moved on" }]))).toEqual({ assetIds: [], audioIds: [], fontCount: 0 });
      // The same font on another layer is a new selection; so is another font on the same layer.
      expect(introducedUploadSelection(held, withLayers(held, [layer("a", FONT), layer("b", FONT)]))).toEqual({ assetIds: [], audioIds: [], fontCount: 1 });
      expect(introducedUploadSelection(held, withLayers(held, [layer("a", OTHER)]))).toEqual({ assetIds: [], audioIds: [], fontCount: 1 });
    });

    test("duplicate Text Layer ids cannot hide a second layer reusing a held font", () => {
      const held = withLayers(baseDocument(), [layer("a", FONT)]);
      expect(introducedUploadSelection(held, withLayers(held, [layer("a", FONT), layer("a", FONT)]))).toEqual({ assetIds: [], audioIds: [], fontCount: 1 });
      // Two duplicate-id layers that were already there are not new.
      const duplicated = withLayers(baseDocument(), [layer("a", FONT), layer("a", FONT)]);
      expect(introducedUploadSelection(duplicated, withLayers(duplicated, [layer("a", FONT), layer("a", FONT)]))).toEqual({ assetIds: [], audioIds: [], fontCount: 0 });
    });

    test("a font reused by the caption and a layer counts for each use; moving it between them does not", () => {
      const held = withCaptionFont(baseDocument(), FONT);
      expect(introducedUploadSelection(held, withLayers(held, [layer("a", FONT)]))).toEqual({ assetIds: [], audioIds: [], fontCount: 1 });
      expect(introducedUploadSelection(held, withLayers(withCaptionFont(held, null), [layer("a", FONT)]))).toEqual({ assetIds: [], audioIds: [], fontCount: 0 });
    });

    test("a Scene font counts with the caption and layer uses of the same font", () => {
      const held = withCaptionFont(baseDocument(), FONT);
      expect(introducedUploadSelection(held, withScenes(held, [fontScene()]))).toEqual({ assetIds: [], audioIds: [], fontCount: 1 });
    });

    test("a reset selects nothing here either", () => {
      const current = baseDocument();
      expect(introducedUploadSelection(current, withCaptionFont(withLayers(current, [layer("a", FONT)]), FONT), "reset")).toEqual({ assetIds: [], audioIds: [], fontCount: 0 });
    });
  });
});

describe("introducedUploadSelection: Media Overlays, Music Blocks and sound effects", () => {
  const OVERLAY_ASSET = "20000000-0000-4000-8000-0000000000a1";
  const TRACK = "50000000-0000-4000-8000-000000000001";
  const OTHER_TRACK = "50000000-0000-4000-8000-000000000002";
  const SFX = "50000000-0000-4000-8000-000000000003";
  const overlay = (id: string, assetId = OVERLAY_ASSET) => ({
    id: `60000000-0000-4000-8000-00000000000${id}`,
    asset: { kind: "visual_asset" as const, id: assetId, fingerprint: "a".repeat(64) },
    startSec: 1,
    endSec: 3,
  });
  const edited = (document: EditorDocument, studioEdits: Record<string, unknown>): EditorDocument =>
    editorDocumentSchema.parse({ ...document, studioEdits: { ...document.studioEdits, ...studioEdits } });
  const block = (id: string, assetId: string | null, startSec = 0, extra: Record<string, unknown> = {}) => ({
    id, assetId, url: assetId ? null : "https://example.test/track.mp3", title: null, startSec, endSec: startSec + 4, ...extra,
  });
  const withMusic = (blocks: ReturnType<typeof block>[]) => edited(baseDocument(), { music: { blocks, ducking: false } });
  const none = { assetIds: [], audioIds: [], fontCount: 0 };

  test("an added overlay selects its asset; moving, rotating or cropping a kept one does not", () => {
    const current = baseDocument();
    const added = edited(current, { mediaOverlays: [overlay("1")] });
    expect(introducedUploadSelection(current, added)).toEqual({ ...none, assetIds: [OVERLAY_ASSET] });
    const adjusted = edited(added, { mediaOverlays: [{ ...overlay("1"), centerXPct: 20, rotationDeg: 15, crop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 } }] });
    expect(introducedUploadSelection(added, adjusted)).toEqual(none);
    expect(introducedUploadSelection(added, current)).toEqual(none);
  });

  test("a duplicated overlay raises its asset's count", () => {
    const held = edited(baseDocument(), { mediaOverlays: [overlay("1")] });
    const duplicated = edited(held, { mediaOverlays: [overlay("1"), overlay("2")] });
    expect(introducedUploadSelection(held, duplicated)).toEqual({ ...none, assetIds: [OVERLAY_ASSET] });
  });

  test("adding a music track or a sound effect selects its audio id; a block with only a pasted link selects none", () => {
    const current = baseDocument();
    expect(introducedUploadSelection(current, withMusic([block("m1", TRACK)]))).toEqual({ ...none, audioIds: [TRACK] });
    expect(introducedUploadSelection(current, edited(current, { sfx: [{ id: "s1", assetId: SFX, startSec: 2 }] }))).toEqual({ ...none, audioIds: [SFX] });
    expect(introducedUploadSelection(current, withMusic([block("m1", null)]))).toEqual(none);
  });

  test("swapping a block's track to another selects the new one; duplicating a block raises the track's count", () => {
    const held = withMusic([block("m1", TRACK)]);
    expect(introducedUploadSelection(held, withMusic([block("m1", OTHER_TRACK)]))).toEqual({ ...none, audioIds: [OTHER_TRACK] });
    expect(introducedUploadSelection(held, withMusic([block("m1", TRACK), block("m2", TRACK, 6)]))).toEqual({ ...none, audioIds: [TRACK] });
  });

  test("moving, trimming or changing the volume of a kept block selects nothing", () => {
    const held = withMusic([block("m1", TRACK, 0, { volume: 35 })]);
    expect(introducedUploadSelection(held, withMusic([block("m1", TRACK, 3, { volume: 35 })]))).toEqual(none);
    expect(introducedUploadSelection(held, withMusic([{ ...block("m1", TRACK, 0, { volume: 35 }), endSec: 2 }]))).toEqual(none);
    expect(introducedUploadSelection(held, withMusic([block("m1", TRACK, 0, { volume: 80 })]))).toEqual(none);
    const sfxHeld = edited(baseDocument(), { sfx: [{ id: "s1", assetId: SFX, startSec: 2 }] });
    expect(introducedUploadSelection(sfxHeld, edited(sfxHeld, { sfx: [{ id: "s1", assetId: SFX, startSec: 5, volume: 20 }] }))).toEqual(none);
  });

  test("a reset selects no audio and no overlay", () => {
    const current = baseDocument();
    const restored = edited(current, { mediaOverlays: [overlay("1")], music: { blocks: [block("m1", TRACK)], ducking: false } });
    expect(introducedUploadSelection(current, restored, "reset")).toEqual(none);
  });
});
