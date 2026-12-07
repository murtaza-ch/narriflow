import { applyEditorAction, type EditorDocument } from "./editor-document";

/**
 * The library files a Clip Editor Document names, and the one way to drop the ones that are gone
 * (plan D7). Pure: the caller decides which ids are dead (a deleted library row, or a file the
 * Workspace cannot use), so the save guard, Reset, duplicate, clip creation, generation and the
 * Studio's "Remove missing media" all mean the same thing by "drop the layers".
 *
 * Audio ids are AudioAsset ids. Curated audio is named the same way as an upload; the caller's
 * dead set never contains a live curated id, so it is never removed.
 */

export type LibraryMediaLayer =
  | { type: "sceneBlock" | "brollPlacement" | "mediaOverlay" | "musicBlock" | "sfx"; id: string }
  | { type: "motionGraphic"; id: string; slot: string };

export interface LibraryMediaReference {
  kind: "visual" | "audio";
  assetId: string;
  layer: LibraryMediaLayer;
}

/** Every library file the document names, one entry per use, in document order. */
export function libraryMediaReferences(document: EditorDocument): LibraryMediaReference[] {
  const references: LibraryMediaReference[] = [];
  for (const scene of document.sceneBlocks) {
    if (scene.content.kind === "video" || scene.content.kind === "image") {
      references.push({ kind: "visual", assetId: scene.content.asset.id, layer: { type: "sceneBlock", id: scene.id } });
    }
  }
  const edits = document.studioEdits;
  for (const placement of edits.visualBroll) {
    references.push({ kind: "visual", assetId: placement.asset.id, layer: { type: "brollPlacement", id: placement.id } });
  }
  for (const graphic of edits.motionGraphics) {
    for (const [slot, image] of Object.entries(graphic.images)) {
      references.push({ kind: "visual", assetId: image.id, layer: { type: "motionGraphic", id: graphic.id, slot } });
    }
  }
  for (const overlay of edits.mediaOverlays) {
    references.push({ kind: "visual", assetId: overlay.asset.id, layer: { type: "mediaOverlay", id: overlay.id } });
  }
  for (const block of edits.music.blocks) {
    if (block.assetId !== null) {
      references.push({ kind: "audio", assetId: block.assetId, layer: { type: "musicBlock", id: block.id } });
    }
  }
  for (const placement of edits.sfx) {
    references.push({ kind: "audio", assetId: placement.assetId, layer: { type: "sfx", id: placement.id } });
  }
  return references;
}

/**
 * The document without the layers that use a dead file, and how many references were dropped. A
 * scene block, B-roll placement, Media Overlay, Music Block or sound effect that names a dead file
 * is removed; a Motion Graphic loses only the image slot (the graphic stays). A removed scene block
 * goes through the editor's own delete, so later scenes close the gap and its motion goes with it;
 * other layers are timed in base edited time and do not move. Returns `document` itself when
 * nothing names a dead file.
 */
export function removeLibraryMedia(
  document: EditorDocument,
  dead: { visualIds: ReadonlySet<string>; audioIds: ReadonlySet<string> },
): { document: EditorDocument; removed: number } {
  const isDead = (reference: LibraryMediaReference) =>
    (reference.kind === "visual" ? dead.visualIds : dead.audioIds).has(reference.assetId);
  const deadReferences = libraryMediaReferences(document).filter(isDead);
  if (deadReferences.length === 0) return { document, removed: 0 };

  const deadLayerIds = (type: LibraryMediaLayer["type"]) =>
    new Set(deadReferences.filter((reference) => reference.layer.type === type).map((reference) => reference.layer.id));
  const deadSlots = new Map<string, Set<string>>();
  for (const reference of deadReferences) {
    if (reference.layer.type !== "motionGraphic") continue;
    const slots = deadSlots.get(reference.layer.id) ?? new Set<string>();
    slots.add(reference.layer.slot);
    deadSlots.set(reference.layer.id, slots);
  }

  let next = document;
  for (const id of deadLayerIds("sceneBlock")) next = applyEditorAction(next, { type: "deleteSceneBlock", id });
  const scenesRemoved = document.sceneBlocks.length - next.sceneBlocks.length;

  const edits = next.studioEdits;
  const brollIds = deadLayerIds("brollPlacement");
  const overlayIds = deadLayerIds("mediaOverlay");
  const musicIds = deadLayerIds("musicBlock");
  const sfxIds = deadLayerIds("sfx");
  const visualBroll = edits.visualBroll.filter((placement) => !brollIds.has(placement.id));
  const mediaOverlays = edits.mediaOverlays.filter((overlay) => !overlayIds.has(overlay.id));
  const musicBlocks = edits.music.blocks.filter((block) => !musicIds.has(block.id));
  const sfx = edits.sfx.filter((placement) => !sfxIds.has(placement.id));
  let slotsCleared = 0;
  const motionGraphics = edits.motionGraphics.map((graphic) => {
    const slots = deadSlots.get(graphic.id);
    if (!slots) return graphic;
    const images = Object.fromEntries(Object.entries(graphic.images).filter(([slot]) => !slots.has(slot)));
    slotsCleared += Object.keys(graphic.images).length - Object.keys(images).length;
    return { ...graphic, images };
  });

  const removed = scenesRemoved
    + (edits.visualBroll.length - visualBroll.length)
    + (edits.mediaOverlays.length - mediaOverlays.length)
    + (edits.music.blocks.length - musicBlocks.length)
    + (edits.sfx.length - sfx.length)
    + slotsCleared;
  return {
    document: {
      ...next,
      studioEdits: {
        ...edits,
        visualBroll,
        mediaOverlays,
        motionGraphics: slotsCleared > 0 ? motionGraphics : edits.motionGraphics,
        music: musicBlocks.length === edits.music.blocks.length ? edits.music : { ...edits.music, blocks: musicBlocks },
        sfx,
      },
    },
    removed,
  };
}
