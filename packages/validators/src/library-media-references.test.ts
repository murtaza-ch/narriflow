import { describe, expect, test } from "bun:test";

import { DEFAULT_CAPTION_PRESET } from "./caption-preset";
import { editorDocumentSchema, type EditorDocument } from "./editor-document";
import { libraryMediaReferences, removeLibraryMedia } from "./library-media-references";

const fingerprint = "e".repeat(32);
const asset = (id: string) => ({ kind: "visual_asset" as const, id, fingerprint });

const ID = {
  videoSceneAsset: "a1000000-0000-4000-8000-000000000001",
  imageSceneAsset: "a1000000-0000-4000-8000-000000000002",
  brollAsset: "a1000000-0000-4000-8000-000000000003",
  graphicAsset: "a1000000-0000-4000-8000-000000000004",
  graphicLogoAsset: "a1000000-0000-4000-8000-000000000005",
  overlayAsset: "a1000000-0000-4000-8000-000000000006",
  musicAsset: "b1000000-0000-4000-8000-000000000001",
  sfxAsset: "b1000000-0000-4000-8000-000000000002",
  videoScene: "c1000000-0000-4000-8000-000000000001",
  imageScene: "c1000000-0000-4000-8000-000000000002",
  colorScene: "c1000000-0000-4000-8000-000000000003",
  broll: "d1000000-0000-4000-8000-000000000001",
  overlay: "d1000000-0000-4000-8000-000000000002",
  sceneMotion: "e1000000-0000-4000-8000-000000000001",
} as const;

/** A clip on source [10,40) that uses every layer type that can name a library file. */
function fixture(): EditorDocument {
  return editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 10,
    clipEndSec: 40,
    captionPreset: DEFAULT_CAPTION_PRESET,
    transcriptSlice: [],
    brollUrl: null,
    deletedRanges: [],
    sceneBlocks: [
      {
        schemaVersion: 1, id: ID.videoScene, anchorSec: 0, durationSec: 3, templateSnapshot: null,
        content: { kind: "video", asset: asset(ID.videoSceneAsset), sourceStartSec: 0, sourceEndSec: 5, fit: "contain", backgroundColor: "#000000", muted: false, volume: 100 },
        motion: { entrance: "fade", exit: "none", durationSec: 0.5 },
      },
      {
        schemaVersion: 1, id: ID.imageScene, anchorSec: 13, durationSec: 2, templateSnapshot: null,
        content: { kind: "image", asset: asset(ID.imageSceneAsset), fit: "contain", backgroundColor: "#000000" },
        motion: { entrance: "none", exit: "none", durationSec: 0.5 },
      },
      {
        schemaVersion: 1, id: ID.colorScene, anchorSec: 35, durationSec: 1, templateSnapshot: null,
        content: { kind: "color", color: "#1D4ED8" },
        motion: { entrance: "none", exit: "none", durationSec: 0.5 },
      },
    ],
    mediaMotions: [{
      schemaVersion: 1, id: ID.sceneMotion, target: { kind: "scene_block", sceneBlockId: ID.videoScene },
      startSec: 0, endSec: 3, entrance: "fade", exit: "none", durationSec: 0.5, enabled: true,
    }],
    studioEdits: {
      textLayers: [{ id: "text-1", role: "body", text: "Hello", startSec: 1, endSec: 4 }],
      visualBroll: [{ id: ID.broll, asset: asset(ID.brollAsset), startSec: 6, endSec: 8, fit: "cover" }],
      motionGraphics: [{
        id: "graphic-1", templateId: "big-number-classic", startSec: 2, endSec: 5,
        images: { photo: asset(ID.graphicAsset), logo: asset(ID.graphicLogoAsset) },
      }],
      mediaOverlays: [{ id: ID.overlay, asset: asset(ID.overlayAsset), startSec: 3, endSec: 7, sourceStartSec: 1 }],
      music: {
        blocks: [
          { id: "music-1", assetId: ID.musicAsset, title: "Bed", startSec: 0, endSec: 10 },
          { id: "music-2", url: "https://example.com/track.mp3", startSec: 10, endSec: null },
        ],
        ducking: true,
      },
      sfx: [{ id: "sfx-1", assetId: ID.sfxAsset, startSec: 4 }],
    },
  });
}

const none = { visualIds: new Set<string>(), audioIds: new Set<string>() };

describe("libraryMediaReferences", () => {
  test("lists one entry per use of every layer type, in document order", () => {
    expect(libraryMediaReferences(fixture())).toEqual([
      { kind: "visual", assetId: ID.videoSceneAsset, layer: { type: "sceneBlock", id: ID.videoScene } },
      { kind: "visual", assetId: ID.imageSceneAsset, layer: { type: "sceneBlock", id: ID.imageScene } },
      { kind: "visual", assetId: ID.brollAsset, layer: { type: "brollPlacement", id: ID.broll } },
      { kind: "visual", assetId: ID.graphicAsset, layer: { type: "motionGraphic", id: "graphic-1", slot: "photo" } },
      { kind: "visual", assetId: ID.graphicLogoAsset, layer: { type: "motionGraphic", id: "graphic-1", slot: "logo" } },
      { kind: "visual", assetId: ID.overlayAsset, layer: { type: "mediaOverlay", id: ID.overlay } },
      { kind: "audio", assetId: ID.musicAsset, layer: { type: "musicBlock", id: "music-1" } },
      { kind: "audio", assetId: ID.sfxAsset, layer: { type: "sfx", id: "sfx-1" } },
    ]);
  });

  test("a document that names no library file returns []", () => {
    const doc = fixture();
    const bare = editorDocumentSchema.parse({ ...doc, sceneBlocks: [], mediaMotions: [], studioEdits: {} });
    expect(libraryMediaReferences(bare)).toEqual([]);
  });

  test("a file used twice appears twice", () => {
    const doc = fixture();
    const twice = editorDocumentSchema.parse({
      ...doc,
      studioEdits: {
        ...doc.studioEdits,
        mediaOverlays: [
          ...doc.studioEdits.mediaOverlays,
          { ...doc.studioEdits.mediaOverlays[0]!, id: "d1000000-0000-4000-8000-000000000009", startSec: 10, endSec: 12 },
        ],
      },
    });
    expect(libraryMediaReferences(twice).filter((reference) => reference.assetId === ID.overlayAsset)).toHaveLength(2);
  });
});

describe("removeLibraryMedia", () => {
  test("one dead file of each kind removes exactly those layers and the result parses", () => {
    const doc = fixture();
    const { document: next, removed } = removeLibraryMedia(doc, {
      visualIds: new Set([ID.videoSceneAsset, ID.brollAsset, ID.graphicAsset, ID.overlayAsset]),
      audioIds: new Set([ID.musicAsset, ID.sfxAsset]),
    });
    expect(removed).toBe(6);
    expect(editorDocumentSchema.safeParse(next).success).toBe(true);

    // The removed scene goes with its motion; later scenes close the gap.
    expect(next.sceneBlocks.map((scene) => [scene.id, scene.anchorSec])).toEqual([[ID.imageScene, 10], [ID.colorScene, 32]]);
    expect(next.mediaMotions).toEqual([]);
    expect(next.studioEdits.visualBroll).toEqual([]);
    expect(next.studioEdits.mediaOverlays).toEqual([]);
    expect(next.studioEdits.sfx).toEqual([]);
    expect(next.studioEdits.music).toEqual({ ...doc.studioEdits.music, blocks: [doc.studioEdits.music.blocks[1]!] });
    // The graphic stays without the dead slot.
    expect(next.studioEdits.motionGraphics).toEqual([{ ...doc.studioEdits.motionGraphics[0]!, images: { logo: asset(ID.graphicLogoAsset) } }]);

    // Everything else is untouched; layers in base edited time keep their times.
    const { visualBroll: _b, mediaOverlays: _o, sfx: _s, music: _m, motionGraphics: _g, ...otherEdits } = next.studioEdits;
    const { visualBroll: _b0, mediaOverlays: _o0, sfx: _s0, music: _m0, motionGraphics: _g0, ...originalOtherEdits } = doc.studioEdits;
    expect(otherEdits).toEqual(originalOtherEdits);
    const { sceneBlocks: _sc, mediaMotions: _mm, studioEdits: _se, ...rest } = next;
    const { sceneBlocks: _sc0, mediaMotions: _mm0, studioEdits: _se0, ...originalRest } = doc;
    expect(rest).toEqual(originalRest);
    expect(libraryMediaReferences(next).map((reference) => reference.assetId)).toEqual([ID.imageSceneAsset, ID.graphicLogoAsset]);
  });

  test("empty dead sets return the same document and remove nothing", () => {
    const doc = fixture();
    const result = removeLibraryMedia(doc, none);
    expect(result.document).toBe(doc);
    expect(result.removed).toBe(0);
  });

  test("a dead id the document does not name changes nothing", () => {
    const doc = fixture();
    const result = removeLibraryMedia(doc, {
      visualIds: new Set(["f1000000-0000-4000-8000-000000000001", ID.musicAsset]),
      audioIds: new Set(["f1000000-0000-4000-8000-000000000002", ID.overlayAsset]),
    });
    expect(result.document).toBe(doc);
    expect(result.removed).toBe(0);
  });

  test("removing the only music block leaves a valid document with no music", () => {
    const doc = fixture();
    const single = editorDocumentSchema.parse({
      ...doc,
      studioEdits: { ...doc.studioEdits, music: { blocks: [doc.studioEdits.music.blocks[0]!], ducking: true } },
    });
    const { document: next, removed } = removeLibraryMedia(single, { visualIds: new Set(), audioIds: new Set([ID.musicAsset]) });
    expect(removed).toBe(1);
    expect(next.studioEdits.music).toEqual({ blocks: [], ducking: true });
    expect(editorDocumentSchema.safeParse(next).success).toBe(true);
  });

  test("removing a scene block moves nothing timed in base edited time", () => {
    const doc = fixture();
    const { document: next, removed } = removeLibraryMedia(doc, { visualIds: new Set([ID.imageSceneAsset]), audioIds: new Set() });
    expect(removed).toBe(1);
    expect(next.sceneBlocks.map((scene) => [scene.id, scene.anchorSec])).toEqual([[ID.videoScene, 0], [ID.colorScene, 33]]);
    expect(next.studioEdits).toEqual(doc.studioEdits);
    expect(next.mediaMotions).toEqual(doc.mediaMotions);
    expect(editorDocumentSchema.safeParse(next).success).toBe(true);
  });

  test("both slots of one graphic count separately and the graphic stays", () => {
    const doc = fixture();
    const { document: next, removed } = removeLibraryMedia(doc, {
      visualIds: new Set([ID.graphicAsset, ID.graphicLogoAsset]),
      audioIds: new Set(),
    });
    expect(removed).toBe(2);
    expect(next.studioEdits.motionGraphics).toEqual([{ ...doc.studioEdits.motionGraphics[0]!, images: {} }]);
    expect(editorDocumentSchema.safeParse(next).success).toBe(true);
  });
});
