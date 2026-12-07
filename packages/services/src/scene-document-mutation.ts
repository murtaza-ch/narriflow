import {
  buildClipCutPlan,
  deletedRangesEqual,
  rebaseSceneBlocks,
  type EditorDocument,
  type SceneBlock,
  type StudioMotionGraphic,
} from "@narriflow/validators";
import { requirePlanFeature } from "./plan-features";

export interface SceneDocumentMutationAnalysis {
  changedSceneBlocks: SceneBlock[];
  introducedSceneReferences: SceneBlock[];
  introducedVisualAssetIds: string[];
}

function sceneReference(scene: SceneBlock) {
  if (scene.content.kind === "image" || scene.content.kind === "video") {
    return scene.content.asset;
  }
  return scene.content.kind === "text" ? scene.content.fontAsset : null;
}

function visualAssetIds(document: EditorDocument): string[] {
  return [
    ...document.sceneBlocks.flatMap((scene) =>
      scene.content.kind === "image" || scene.content.kind === "video"
        ? [scene.content.asset.id]
        : [],
    ),
    ...document.studioEdits.visualBroll.map(
      (placement) => placement.asset.id,
    ),
    ...document.studioEdits.motionGraphics.flatMap((graphic) =>
      Object.values(graphic.images).map((image) => image.id),
    ),
  ];
}

function sceneChanges(current: EditorDocument, next: EditorDocument) {
  const currentById = new Map(
    current.sceneBlocks.map((scene) => [scene.id, scene]),
  );
  const nextById = new Map(next.sceneBlocks.map((scene) => [scene.id, scene]));
  const changedIds = new Set(
    [...currentById.keys(), ...nextById.keys()].filter(
      (id) =>
        JSON.stringify(currentById.get(id)) !==
        JSON.stringify(nextById.get(id)),
    ),
  );
  return { currentById, nextById, changedIds };
}

/** The Scene references a document change introduces, for reference validation. */
export function analyzeSceneDocumentMutation(
  current: EditorDocument,
  next: EditorDocument,
): SceneDocumentMutationAnalysis {
  const { currentById, changedIds } = sceneChanges(current, next);
  const changedSceneBlocks = next.sceneBlocks.filter((scene) =>
    changedIds.has(scene.id),
  );
  const introducedSceneReferences = next.sceneBlocks.filter((scene) => {
    const previous = currentById.get(scene.id);
    return (
      !previous ||
      previous.content.kind !== scene.content.kind ||
      JSON.stringify(sceneReference(previous)) !==
        JSON.stringify(sceneReference(scene))
    );
  });
  const currentVisualAssetIds = new Set(visualAssetIds(current));
  const introducedVisualAssetIds = [
    ...new Set(
      visualAssetIds(next).filter((id) => !currentVisualAssetIds.has(id)),
    ),
  ];

  return {
    changedSceneBlocks,
    introducedSceneReferences,
    introducedVisualAssetIds,
  };
}

/**
 * Every visual-asset, audio and custom-font reference a document holds, wherever it sits: Scene media and
 * Scene fonts, B-roll, Motion Graphic image fields, Media Overlays, Music Blocks and sound effects, the caption
 * font, and Text Layer fonts (a title is a Text Layer). The one place that knows these locations, so asset and font counts cannot drift apart.
 */
function* documentUploadReferences(document: EditorDocument): Generator<{ kind: "asset" | "font" | "audio"; id: string }> {
  for (const scene of document.sceneBlocks) {
    if (scene.content.kind === "image" || scene.content.kind === "video") yield { kind: "asset", id: scene.content.asset.id };
    else if (scene.content.kind === "text" && scene.content.fontAsset) yield { kind: "font", id: scene.content.fontAsset.id };
  }
  for (const placement of document.studioEdits.visualBroll) yield { kind: "asset", id: placement.asset.id };
  for (const graphic of document.studioEdits.motionGraphics) {
    for (const image of Object.values(graphic.images)) yield { kind: "asset", id: image.id };
  }
  if (document.captionPreset.fontAsset) yield { kind: "font", id: document.captionPreset.fontAsset.id };
  for (const layer of document.studioEdits.textLayers) {
    if (layer.style.fontAsset) yield { kind: "font", id: layer.style.fontAsset.id };
  }
  for (const overlay of document.studioEdits.mediaOverlays) yield { kind: "asset", id: overlay.asset.id };
  // Audio: Music Block tracks and sound effects. Whether an id is a user upload (plan-gated) or curated is decided
  // against the library, not here.
  for (const block of document.studioEdits.music.blocks) {
    if (block.assetId !== null) yield { kind: "audio", id: block.assetId };
  }
  for (const placement of document.studioEdits.sfx) yield { kind: "audio", id: placement.assetId };
}

/** How many times each asset, font and audio file is referenced: a multiset, so no client-supplied id decides what is new. */
function uploadReferenceCounts(document: EditorDocument) {
  const counts = { asset: new Map<string, number>(), font: new Map<string, number>(), audio: new Map<string, number>() };
  for (const { kind, id } of documentUploadReferences(document)) counts[kind].set(id, (counts[kind].get(id) ?? 0) + 1);
  return counts;
}

/**
 * The uploads a document change newly selects, for the upload entitlement: every asset, font and audio file whose
 * reference count went up (a duplicated Music Block raises its track's count). A new slot reusing a held upload, a duplicated Scene or Text Layer, a swap
 * (A to B raises B) and forged or colliding ids all raise a count; a reference that is kept or moved
 * leaves it unchanged. A reset only restores what the document had, so it selects nothing.
 */
export function introducedUploadSelection(
  current: EditorDocument,
  next: EditorDocument,
  intentKind?: string,
): { assetIds: string[]; audioIds: string[]; fontCount: number } {
  if (intentKind === "reset") return { assetIds: [], audioIds: [], fontCount: 0 };
  const before = uploadReferenceCounts(current);
  const after = uploadReferenceCounts(next);
  const raised = (kind: "asset" | "font" | "audio") => [...after[kind]].filter(([id, count]) => count > (before[kind].get(id) ?? 0)).map(([id]) => id);
  return { assetIds: raised("asset"), audioIds: raised("audio"), fontCount: raised("font").length };
}

/** Reducer arithmetic and per-edit rounding can leave a shifted anchor a few
 *  milliseconds from a single-step rebase; no user move is that small. */
const SCENE_SHIFT_TOLERANCE_SEC = 0.01;

/** Where each kept Scene lands if the change only removed Scenes and moved
 *  the timeline under them (cuts, reverts, clip trims), using the reducer's
 *  own rebase. */
function cleanupSceneAnchors(current: EditorDocument, next: EditorDocument): Map<string, number> {
  const nextIds = new Set(next.sceneBlocks.map((scene) => scene.id));
  const currentWindow = { startSec: current.clipStartSec, endSec: current.clipEndSec };
  const oldMap = buildClipCutPlan(current.deletedRanges, currentWindow).map;
  const sameTimeline =
    current.clipStartSec === next.clipStartSec &&
    current.clipEndSec === next.clipEndSec &&
    deletedRangesEqual(current.deletedRanges, next.deletedRanges, currentWindow);
  const newMap = sameTimeline
    ? oldMap
    : buildClipCutPlan(next.deletedRanges, { startSec: next.clipStartSec, endSec: next.clipEndSec }).map;
  return new Map(
    rebaseSceneBlocks(current.sceneBlocks, oldMap, newMap, (scene) => nextIds.has(scene.id))
      .map((scene) => [scene.id, scene.anchorSec]),
  );
}

/** A kept Scene whose change only removes paid content: its motion turned
 *  off, its template link dropped (the Studio drops it on any edit), or its
 *  position shifted by removals and cuts. */
function isSceneCleanup(
  previous: SceneBlock | undefined,
  scene: SceneBlock,
  cleanupAnchorSec: number | undefined,
): boolean {
  if (!previous || cleanupAnchorSec === undefined) return false;
  if (Math.abs(scene.anchorSec - cleanupAnchorSec) > SCENE_SHIFT_TOLERANCE_SEC) return false;
  const motionOff = scene.motion.entrance === "none" && scene.motion.exit === "none";
  return JSON.stringify({
    ...previous,
    anchorSec: scene.anchorSec,
    motion: motionOff ? scene.motion : previous.motion,
    templateSnapshot: scene.templateSnapshot === null ? null : previous.templateSnapshot,
  }) === JSON.stringify(scene);
}

/**
 * The plan rules for one Clip Editor Document change, enforced by
 * document persistence for every replace, field patch, reset, and bulk edit.
 * Adding, activating, or changing paid content (Scenes with their motion, Auto Censor)
 * needs the plan feature. Removing or disabling it never does, so a downgraded
 * Workspace can always clean a document up.
 */
export function assertEditorDocumentFeatureDelta(
  pricingTier: string,
  current: EditorDocument,
  next: EditorDocument,
): void {
  const { currentById, changedIds } = sceneChanges(current, next);
  // Removed Scenes, and kept Scenes whose change is only cleanup, need no
  // plan; only added or edited Scenes in the next document are gated.
  const changedScenes = next.sceneBlocks.filter((scene) => changedIds.has(scene.id));
  if (changedScenes.length > 0) {
    const cleanupAnchors = cleanupSceneAnchors(current, next);
    if (changedScenes.some((scene) =>
      !isSceneCleanup(currentById.get(scene.id), scene, cleanupAnchors.get(scene.id)))) {
      requirePlanFeature(pricingTier, "brand.scenes");
    }
  }

  const currentCensor = new Map(current.censorSegments.map((segment) => [segment.id, segment]));
  const changedCensor = next.censorSegments.filter(
    (segment) => JSON.stringify(currentCensor.get(segment.id)) !== JSON.stringify(segment),
  );
  if (changedCensor.some((segment) => !currentCensor.has(segment.id) || segment.enabled)) {
    requirePlanFeature(pricingTier, "editor.censoring");
  }

  assertPictureEffectDelta(pricingTier, current, next);
}

/**
 * Picture effects: a new or changed non-`none` Seam transition, enabling Auto transitions or changing
 * their style while they are on, and an Animation Block with a new id or a changed type need
 * `editor.transitions`. Enabling Auto zoom, or adding or marking a block as placed by it, also needs
 * `editor.autoZoom`. A style picked while its toggle is off applies nothing, and resetting to the
 * defaults must stay free, so it is not gated: switching the toggle on is. Moving, resizing
 * and removing blocks, removing records, setting `none` and switching a toggle off never need a
 * feature, so a downgraded Workspace can still clean up.
 */
function assertPictureEffectDelta(pricingTier: string, current: EditorDocument, next: EditorDocument): void {
  const before = current.studioEdits;
  const after = next.studioEdits;

  const currentSeams = new Map(before.transitions.seams.map((seam) => [seam.sourceMs, seam]));
  const seamAdded = after.transitions.seams.some((seam) => {
    if (seam.type === "none") return false;
    const previous = currentSeams.get(seam.sourceMs);
    return !previous || previous.type !== seam.type || previous.durationSec !== seam.durationSec;
  });
  const autoTransitionsRaised =
    after.transitions.auto.enabled &&
    (!before.transitions.auto.enabled || before.transitions.auto.type !== after.transitions.auto.type);
  const currentBlocks = new Map(before.animations.blocks.map((block) => [block.id, block]));
  const blockAddedOrRetyped = after.animations.blocks.some((block) => currentBlocks.get(block.id)?.type !== block.type);
  if (seamAdded || autoTransitionsRaised || blockAddedOrRetyped) requirePlanFeature(pricingTier, "editor.transitions");

  const autoZoomRaised =
    (after.animations.autoZoom.enabled && !before.animations.autoZoom.enabled) ||
    after.animations.blocks.some((block) => block.auto && !currentBlocks.get(block.id)?.auto);
  if (autoZoomRaised) requirePlanFeature(pricingTier, "editor.autoZoom");
}

/**
 * The graphics of `next` whose image slots hold an upload `current` does not (same asset id and
 * fingerprint), each with only those uploads: what a document change asks the asset library to vouch
 * for. A kept or removed upload is not listed.
 */
export function introducedMotionGraphicImages(
  current: EditorDocument,
  next: EditorDocument,
): Array<Pick<StudioMotionGraphic, "id" | "images">> {
  const held = new Set(current.studioEdits.motionGraphics.flatMap((graphic) =>
    Object.values(graphic.images).map((image) => `${image.id}:${image.fingerprint}`),
  ));
  return next.studioEdits.motionGraphics.flatMap((graphic) => {
    const images = Object.fromEntries(
      Object.entries(graphic.images).filter(([, image]) => !held.has(`${image.id}:${image.fingerprint}`)),
    );
    return Object.keys(images).length > 0 ? [{ id: graphic.id, images }] : [];
  });
}
