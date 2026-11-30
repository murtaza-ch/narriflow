import { describe, expect, test } from "bun:test";
import {
  applyEditorAction,
  captionPresetSchema,
  editorDocumentSchema,
  studioEditsSchema,
  type EditorDocument,
  type SceneBlock,
} from "@narriflow/validators";
import { PlanRequirementError } from "./plan-features";
import {
  analyzeSceneDocumentMutation,
  assertEditorDocumentFeatureDelta,
  introducedMotionGraphicImages,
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
  const wholeClipMotion = {
    schemaVersion: 1 as const,
    id: "50000000-0000-4000-8000-000000000001",
    target: { kind: "broll" as const },
    startSec: 0,
    endSec: 29,
    entrance: "pan-left" as const,
    exit: "ken-burns-out" as const,
    durationSec: 0.5,
    enabled: true,
  };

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
    const current = documentWithScenes({ mediaMotions: [wholeClipMotion] });
    const cut = applyEditorAction(current, { type: "deleteRange", range: { startSec: 2, endSec: 4 } });
    expect(cut.sceneBlocks.map((scene) => scene.anchorSec)).toEqual([0, 11, 24]);
    expect(cut.mediaMotions[0]?.endSec).toBe(27);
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

    const motionChanged = { ...current, mediaMotions: [{ ...wholeClipMotion, endSec: 20 }] };
    expect(() =>
      assertEditorDocumentFeatureDelta("free", motionChanged, { ...motionChanged, mediaMotions: [{ ...wholeClipMotion, startSec: 1, endSec: 20 }] }),
    ).toThrow(PlanRequirementError);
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

describe("assertEditorDocumentFeatureDelta motion", () => {
  const transitioned = (document: EditorDocument, type: "fade" | "wipe-left" = "fade") => ({
    ...document,
    studioEdits: { ...document.studioEdits, transition: { type, durationSec: 0.4 } },
  });

  test("gates enabling or changing active motion on Free", () => {
    const current = baseDocument();
    expect(() => assertEditorDocumentFeatureDelta("free", current, transitioned(current))).toThrow(
      expect.objectContaining({ code: "plan_feature_required", details: expect.objectContaining({ feature: "editor.motion" }) }),
    );
    expect(() => assertEditorDocumentFeatureDelta("creator", current, transitioned(current))).not.toThrow();
    expect(() =>
      assertEditorDocumentFeatureDelta("free", transitioned(current), transitioned(current, "wipe-left")),
    ).toThrow(PlanRequirementError);
  });

  test("lets a downgraded workspace remove or disable active motion", () => {
    const none = baseDocument();
    expect(() => assertEditorDocumentFeatureDelta("free", transitioned(none), none)).not.toThrow();
    const motion = {
      schemaVersion: 1 as const,
      id: "50000000-0000-4000-8000-000000000001",
      target: { kind: "broll" as const },
      startSec: 0,
      endSec: 2,
      entrance: "pan-left" as const,
      exit: "ken-burns-out" as const,
      durationSec: 0.5,
      enabled: true,
    };
    const animated = { ...none, mediaMotions: [motion] };
    expect(() => assertEditorDocumentFeatureDelta("free", none, animated)).toThrow(PlanRequirementError);
    expect(() =>
      assertEditorDocumentFeatureDelta("free", animated, { ...animated, mediaMotions: [{ ...motion, enabled: false }] }),
    ).not.toThrow();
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
