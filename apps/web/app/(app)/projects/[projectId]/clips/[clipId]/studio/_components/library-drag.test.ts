import { describe, expect, test } from "bun:test";
import {
  applyEditorAction,
  captionPresetSchema,
  type EditorDocument,
  editorDocumentSchema,
  type SceneBlock,
  type StudioEdits,
  type StudioMediaOverlay,
  type StudioMusicBlock,
  studioEditsSchema,
  TIMED_EDIT_LIMITS,
} from "@narriflow/validators";
import {
  DRAG_START_PX,
  type DragPhase,
  type DropLanes,
  type DropTarget,
  type DropZoom,
  edgeScrollSpeed,
  previewDrop,
  resolveDropTarget,
  stepDrag,
  type TileKind,
} from "./library-drag";
import { addMediaOverlay } from "./media-overlay-commands";
import { addMusicTrack } from "./music-blocks";
import { type LibraryEntitlements, type LibraryRow, libraryAssetFacts, mainTrackInsertion } from "./tool-panels/library-panel-model";
import { bindMediaOverlayCommands } from "./use-media-overlay-commands";

// --- Fixtures ----------------------------------------------------------------------------------------------------
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const FP = "d".repeat(64);
/** Layer ids must be UUIDs: a short name becomes one, stable per name. */
const names = new Map<string, string>();
function idOf(name: string): string {
  if (!names.has(name)) names.set(name, uuid(1000 + names.size));
  return names.get(name)!;
}

function row(n: number, kind: "image" | "gif" | "video" | "audio", durationSec: number | null = null): LibraryRow {
  const fileKind = kind === "gif" ? "image" : kind;
  return {
    id: uuid(n),
    kind: fileKind,
    animated: kind === "gif",
    title: `file-${n}`,
    contentType: kind === "video" ? "video/mp4" : kind === "audio" ? "audio/mpeg" : kind === "gif" ? "image/gif" : "image/png",
    sizeBytes: 1000,
    width: kind === "audio" ? null : 1280,
    height: kind === "audio" ? null : 720,
    durationSec: durationSec ?? (kind === "video" ? 12 : kind === "gif" ? 1.5 : kind === "audio" ? 30 : null),
    fingerprint: FP,
    thumbnailUrl: null,
    createdAt: "2026-12-07T10:00:00.000Z",
  } as LibraryRow;
}

function scene(id: number, anchorSec: number, durationSec: number): SceneBlock {
  return { schemaVersion: 1, id: uuid(id), anchorSec, durationSec, content: { kind: "color", color: "#112233" }, motion: { entrance: "none", exit: "none", durationSec: 0.5 }, templateSnapshot: null };
}

function overlay(name: string, startSec: number, endSec: number): StudioMediaOverlay {
  return {
    id: idOf(name),
    asset: { kind: "visual_asset", id: uuid(99), fingerprint: FP },
    startSec,
    endSec,
    sourceStartSec: 0,
    centerXPct: 50,
    centerYPct: 50,
    scale: 1,
    rotationDeg: 0,
    crop: { x: 0, y: 0, width: 1, height: 1 },
  };
}

function music(name: string, startSec: number, endSec: number | null): StudioMusicBlock {
  return { id: idOf(name), assetId: uuid(50), url: null, title: "Bed", startSec, endSec, sourceStartSec: 0, volume: 35, fadeInSec: 0, fadeOutSec: 0 };
}

function doc(options: { clipEndSec?: number; scenes?: SceneBlock[]; edits?: Partial<StudioEdits> } = {}): EditorDocument {
  const parsed = editorDocumentSchema.parse({
    version: 1, clipStartSec: 0, clipEndSec: options.clipEndSec ?? 60, captionPreset: captionPresetSchema.parse({}), transcriptSlice: [],
    studioEdits: { ...studioEditsSchema.parse({}), ...options.edits }, brollUrl: null, deletedRanges: [],
  });
  return (options.scenes ?? []).reduce((current, block) => applyEditorAction(current, { type: "insertSceneBlock", scene: block }), parsed);
}

/** A document `spareBytes` under the encoded-size limit (a long transcript line takes the room). */
function nearlyFullDoc(spareBytes: number): EditorDocument {
  const withText = (length: number) =>
    editorDocumentSchema.parse({
      ...doc(),
      transcriptSlice: [{ index: 0, speaker: null, speakerLabel: "A", startSec: 0, endSec: 1, text: "x".repeat(length), confidence: null, words: [] }],
    });
  const base = new TextEncoder().encode(JSON.stringify(withText(1))).byteLength;
  return withText(1 + TIMED_EDIT_LIMITS.documentBytes - base - spareBytes);
}

const clipOf = (document: EditorDocument) => document.clipEndSec - document.clipStartSec;
const totalOf = (document: EditorDocument) => clipOf(document) + document.sceneBlocks.reduce((sum, block) => sum + block.durationSec, 0);

// The strip on screen: x 100..900, y 0..300; time 0 at x 120; 10 px per second.
const BANDS = { video: 30, scenes: 74, media: 110, music: 200 } as const;
function lanesFor(document: EditorDocument, withMedia = true): DropLanes {
  return {
    left: 100,
    right: 900,
    top: 0,
    bottom: 300,
    bands: [
      { lane: "video", top: BANDS.video, height: 40 },
      ...(document.sceneBlocks.length > 0 ? [{ lane: "scenes" as const, top: BANDS.scenes, height: 30 }] : []),
      ...(withMedia ? [{ lane: "media" as const, top: BANDS.media, height: 26 }] : []),
      { lane: "music", top: BANDS.music, height: 30 },
    ],
  };
}
const zoomFor = (document: EditorDocument, snapping = true): DropZoom => ({ timeZeroX: 120, pxPerSec: 10, durationSec: totalOf(document), snapping });
const xAt = (compositeSec: number) => 120 + compositeSec * 10;

function resolve(document: EditorDocument, tileKind: TileKind, x: number, y: number, options: { playheadSec?: number; snapping?: boolean } = {}): DropTarget {
  return resolveDropTarget({
    tileKind,
    pointer: { x, y },
    lanes: lanesFor(document),
    zoom: zoomFor(document, options.snapping ?? true),
    document,
    playheadSec: options.playheadSec ?? 999,
    clipBaseDurationSec: clipOf(document),
  });
}

const open: LibraryEntitlements = { uploads: null, scenes: null, sceneWrite: { images: true, videos: true } };
const preview = (target: DropTarget, tile: LibraryRow, document: EditorDocument, entitlements = open) =>
  previewDrop(target, tile, document, { clipBaseDurationSec: clipOf(document), entitlements });

/** Ticket 18's bound `addOverlayAtCompositeTime` over a plain document: what a drop on the Media lane writes. */
function realOverlayDrop(document: EditorDocument, tile: LibraryRow, compositeSec: number) {
  let current = document;
  const commands = bindMediaOverlayCommands({
    getDocument: () => current,
    writeEdits: (next) => {
      current = applyEditorAction(current, { type: "setStudioEdits", studioEdits: next });
      return { accepted: true } as never;
    },
    playheadSec: () => 0,
    clipBaseDurationSec: () => clipOf(document),
    visualAssets: () => [],
    registerVisualAsset: () => undefined,
    selectMediaOverlay: () => undefined,
    endCoalesce: () => undefined,
    newId: () => idOf("dropped"),
  });
  const outcome = commands.addOverlayAtCompositeTime(libraryAssetFacts(tile), compositeSec);
  return { outcome, document: current };
}

// --- The session -------------------------------------------------------------------------------------------------
describe("the drag session", () => {
  const down = { type: "down" as const, pointerId: 1, x: 10, y: 10, pointerType: "mouse", button: 0 };
  const pressed = stepDrag({ kind: "idle" }, down).phase;

  test("a press starts a drag only past 6 px; a release before that is a click", () => {
    expect(pressed).toEqual({ kind: "pressed", pointerId: 1, x: 10, y: 10 });
    expect(stepDrag(pressed, { type: "move", pointerId: 1, x: 10 + DRAG_START_PX, y: 10 })).toEqual({ phase: pressed, effect: "none" });
    expect(stepDrag(pressed, { type: "move", pointerId: 1, x: 15, y: 15 })).toEqual({ phase: { kind: "dragging", pointerId: 1 }, effect: "start" });
    expect(stepDrag(pressed, { type: "up", pointerId: 1 })).toEqual({ phase: { kind: "idle" }, effect: "click" });
  });

  test("moves and the release of a drag; another pointer is ignored", () => {
    const dragging: DragPhase = { kind: "dragging", pointerId: 1 };
    expect(stepDrag(dragging, { type: "move", pointerId: 1, x: 500, y: 2 }).effect).toBe("move");
    expect(stepDrag(dragging, { type: "move", pointerId: 2, x: 500, y: 2 })).toEqual({ phase: dragging, effect: "none" });
    expect(stepDrag(dragging, { type: "up", pointerId: 2 })).toEqual({ phase: dragging, effect: "none" });
    expect(stepDrag(dragging, { type: "up", pointerId: 1 })).toEqual({ phase: { kind: "idle" }, effect: "drop" });
  });

  test("touch and other buttons never press; cancel ends either phase", () => {
    expect(stepDrag({ kind: "idle" }, { ...down, pointerType: "touch" }).phase.kind).toBe("idle");
    expect(stepDrag({ kind: "idle" }, { ...down, button: 2 }).phase.kind).toBe("idle");
    expect(stepDrag(pressed, { type: "cancel" })).toEqual({ phase: { kind: "idle" }, effect: "none" });
    expect(stepDrag({ kind: "dragging", pointerId: 1 }, { type: "cancel" })).toEqual({ phase: { kind: "idle" }, effect: "cancel" });
  });

  test("the strip scrolls near its left and right edges only", () => {
    const lanes = { left: 100, right: 900 };
    expect(edgeScrollSpeed(500, lanes)).toBe(0);
    expect(edgeScrollSpeed(105, lanes)).toBeLessThan(0);
    expect(edgeScrollSpeed(895, lanes)).toBeGreaterThan(0);
    expect(Math.abs(edgeScrollSpeed(101, lanes))).toBeGreaterThan(Math.abs(edgeScrollSpeed(140, lanes)));
  });
});

// --- Targets -----------------------------------------------------------------------------------------------------
describe("where a tile lands", () => {
  const withScenes = doc({ scenes: [scene(1, 0, 5)] });

  test("visual: the Media lane is an overlay, the Video and Scenes lanes are the main track at any x", () => {
    expect(resolve(withScenes, "visual", xAt(20), BANDS.media + 5, { snapping: false })).toEqual({ kind: "overlay", compositeSec: 20, snappedTo: null });
    for (const x of [xAt(0), xAt(20), xAt(60)]) {
      expect(resolve(withScenes, "visual", x, BANDS.video + 5)).toEqual({ kind: "mainTrack" });
      expect(resolve(withScenes, "visual", x, BANDS.scenes + 5)).toEqual({ kind: "mainTrack" });
    }
  });

  test("visual on the Music lane, the ruler, another lane or outside the strip: none", () => {
    for (const [x, y] of [[xAt(10), BANDS.music + 5], [xAt(10), 10], [xAt(10), 170], [50, BANDS.media + 5], [950, BANDS.media + 5], [xAt(10), 400]]) {
      expect(resolve(withScenes, "visual", x!, y!)).toEqual({ kind: "none" });
    }
  });

  test("audio: only the Music lane", () => {
    expect(resolve(withScenes, "audio", xAt(12), BANDS.music + 5, { snapping: false })).toMatchObject({ kind: "music", baseSec: 7 });
    for (const y of [BANDS.media + 5, BANDS.video + 5, BANDS.scenes + 5]) expect(resolve(withScenes, "audio", xAt(12), y)).toEqual({ kind: "none" });
  });

  test("no lanes measured (the timeline hidden): none", () => {
    const document = doc();
    expect(resolveDropTarget({ tileKind: "visual", pointer: { x: 300, y: 120 }, lanes: null, zoom: null, document, playheadSec: 0, clipBaseDurationSec: 60 })).toEqual({ kind: "none" });
  });

  test("a pointer in the small gap between two drop lanes belongs to the nearer one", () => {
    const document = doc({ scenes: [scene(1, 0, 5)] });
    // Video 30..70, Scenes 74..104, Media 110..136: gaps of 4 and 6 px.
    expect(resolve(document, "visual", xAt(10), 71).kind).toBe("mainTrack");
    expect(resolve(document, "visual", xAt(10), 106, { snapping: false }).kind).toBe("mainTrack");
    expect(resolve(document, "visual", xAt(10), 108, { snapping: false }).kind).toBe("overlay");
  });

  // Sol round 1, finding 3: the band slack reached up into the ruler.
  test("the ruler's bottom pixels, and the edges next to lanes that take no drop, are no target", () => {
    const document = doc({ scenes: [scene(1, 0, 5)] });
    for (const y of [BANDS.video - 1, BANDS.video - 2, BANDS.video - 3]) expect(resolve(document, "visual", xAt(10), y)).toEqual({ kind: "none" });
    // Below Media come lanes that take nothing (Graphics, Text, Audio): its bottom edge does not reach them.
    expect(resolve(document, "visual", xAt(10), BANDS.media + 26 + 1)).toEqual({ kind: "none" });
    // Above and below Music.
    expect(resolve(document, "audio", xAt(10), BANDS.music - 1)).toEqual({ kind: "none" });
    expect(resolve(document, "audio", xAt(10), BANDS.music + 30 + 1)).toEqual({ kind: "none" });
    // The first and last pixels of a lane are the lane.
    expect(resolve(document, "visual", xAt(10), BANDS.video).kind).toBe("mainTrack");
    expect(resolve(document, "audio", xAt(10), BANDS.music + 29).kind).toBe("music");
  });

  test("the Media lane snaps to the playhead, the clip edges and overlay edges within 8 px", () => {
    const document = doc({ edits: { mediaOverlays: [overlay("a", 30, 34)] } });
    expect(resolve(document, "visual", xAt(20.6), BANDS.media + 5, { playheadSec: 20 })).toEqual({ kind: "overlay", compositeSec: 20, snappedTo: 20 });
    expect(resolve(document, "visual", xAt(34.5), BANDS.media + 5)).toEqual({ kind: "overlay", compositeSec: 34, snappedTo: 34 });
    expect(resolve(document, "visual", xAt(0.4), BANDS.media + 5)).toEqual({ kind: "overlay", compositeSec: 0, snappedTo: 0 });
    expect(resolve(document, "visual", xAt(59.5), BANDS.media + 5)).toEqual({ kind: "overlay", compositeSec: 60, snappedTo: 60 });
    // Past 8 px nothing snaps; snapping off, nothing snaps.
    expect(resolve(document, "visual", xAt(21), BANDS.media + 5, { playheadSec: 20 })).toEqual({ kind: "overlay", compositeSec: 21, snappedTo: null });
    expect(resolve(document, "visual", xAt(20.6), BANDS.media + 5, { playheadSec: 20, snapping: false })).toEqual({ kind: "overlay", compositeSec: 20.6, snappedTo: null });
  });

  test("a playhead inside a scene is no snap target; snapped times return to the composition clock", () => {
    const document = doc({ scenes: [scene(1, 10, 5)] });
    // Pointer at composite 3.5: base 3.5, the playhead at composite 12 (inside the scene) does not pull it.
    expect(resolve(document, "visual", xAt(3.5), BANDS.media + 5, { playheadSec: 12 })).toEqual({ kind: "overlay", compositeSec: 3.5, snappedTo: null });
    // Pointer at composite 25.4: base 20.4, snaps to the playhead's base 20, shown at composite 25.
    expect(resolve(document, "visual", xAt(25.4), BANDS.media + 5, { playheadSec: 25 })).toEqual({ kind: "overlay", compositeSec: 25, snappedTo: 20 });
  });

  test("the Music lane: base time, block ends snap, a block under the pointer is the one to replace", () => {
    const document = doc({ edits: { music: { ...studioEditsSchema.parse({}).music, blocks: [music("m1", 10, 20)] } } });
    expect(resolve(document, "audio", xAt(15), BANDS.music + 5)).toEqual({ kind: "music", baseSec: 15, replaceBlockId: idOf("m1") });
    expect(resolve(document, "audio", xAt(20.5), BANDS.music + 5)).toEqual({ kind: "music", baseSec: 20, replaceBlockId: null });
    // A block's start does not pull a drop in empty time onto the block.
    expect(resolve(document, "audio", xAt(9.5), BANDS.music + 5)).toEqual({ kind: "music", baseSec: 9.5, replaceBlockId: null });
  });

  // Sol round 1, finding 1: snapping must never change a swap into an add, or an add into a swap.
  test("the Music lane decides replace or add where the pointer is, before any snap", () => {
    const document = doc({ edits: { music: { ...studioEditsSchema.parse({}).music, blocks: [music("m1", 10, 20), music("m2", 25, 30)] } } });
    // Inside the block near its end: the end (20) is within 8 px, but the pointer is on the block.
    expect(resolve(document, "audio", xAt(19.8), BANDS.music + 5)).toEqual({ kind: "music", baseSec: 19.8, replaceBlockId: idOf("m1") });
    // Inside the block near its start.
    expect(resolve(document, "audio", xAt(10.2), BANDS.music + 5)).toEqual({ kind: "music", baseSec: 10.2, replaceBlockId: idOf("m1") });
    // Just after the block: empty time, snaps to its end, still an add.
    expect(resolve(document, "audio", xAt(20.2), BANDS.music + 5)).toEqual({ kind: "music", baseSec: 20, replaceBlockId: null });
    // Just before the block: empty time, never pulled onto it.
    expect(resolve(document, "audio", xAt(9.8), BANDS.music + 5)).toEqual({ kind: "music", baseSec: 9.8, replaceBlockId: null });
    // The playhead inside the next block is near, but snapping there would make the add a swap.
    expect(resolve(document, "audio", xAt(24.6), BANDS.music + 5, { playheadSec: 25.2 })).toEqual({ kind: "music", baseSec: 24.6, replaceBlockId: null });
    // The playhead in empty time still pulls an add.
    expect(resolve(document, "audio", xAt(22.4), BANDS.music + 5, { playheadSec: 22 })).toEqual({ kind: "music", baseSec: 22, replaceBlockId: null });
    // Each preview agrees: a swap of m1, an add from 20.
    expect(preview(resolve(document, "audio", xAt(19.8), BANDS.music + 5), row(4, "audio"), document)).toMatchObject({ ok: true, ghost: { label: "Replace", replaceBlockId: idOf("m1") } });
    expect(preview(resolve(document, "audio", xAt(20.2), BANDS.music + 5), row(4, "audio"), document)).toMatchObject({ ok: true, ghost: { startSec: 20, endSec: 25, replaceBlockId: null } });
  });
});

// --- Previews ----------------------------------------------------------------------------------------------------
describe("what a drop would do", () => {
  test("an overlay: the command's own start and default length, on the composition clock", () => {
    const document = doc();
    for (const [tile, length] of [[row(1, "image"), 2], [row(2, "gif", 3.5), 3.5], [row(3, "video", 12), 12]] as const) {
      const shown = preview({ kind: "overlay", compositeSec: 20, snappedTo: null }, tile, document);
      expect(shown).toEqual({ ok: true, ghost: { lane: "media", startSec: 20, endSec: 20 + length, label: "0:20.0", replaceBlockId: null } });
      const real = realOverlayDrop(document, tile, 20);
      expect(real.outcome.kind).toBe("added");
      expect(real.document.studioEdits.mediaOverlays[0]).toMatchObject({ startSec: 20, endSec: 20 + length });
    }
  });

  test("an overlay dropped inside an inserted scene starts right after it", () => {
    const document = doc({ scenes: [scene(1, 10, 5)] });
    const shown = preview({ kind: "overlay", compositeSec: 12, snappedTo: null }, row(1, "image"), document);
    expect(shown).toMatchObject({ ok: true, ghost: { startSec: 15, endSec: 17 } });
    expect(realOverlayDrop(document, row(1, "image"), 12).document.studioEdits.mediaOverlays[0]).toMatchObject({ startSec: 10, endSec: 12 });
  });

  test("an overlay near the clip end starts half a second before it", () => {
    const document = doc();
    expect(preview({ kind: "overlay", compositeSec: 59.8, snappedTo: null }, row(1, "image"), document)).toMatchObject({ ok: true, ghost: { startSec: 59.5, endSec: 60 } });
    expect(realOverlayDrop(document, row(1, "image"), 59.8).document.studioEdits.mediaOverlays[0]).toMatchObject({ startSec: 59.5, endSec: 60 });
  });

  test("each overlay refusal is the command's, with its reason and a danger ghost", () => {
    const twenty = doc({ edits: { mediaOverlays: Array.from({ length: 20 }, (_, index) => overlay(`o${index}`, index * 3, index * 3 + 1)) } });
    const four = doc({ edits: { mediaOverlays: ["a", "b", "c", "d"].map((id) => overlay(id, 10, 30)) } });
    const cases = [
      { document: twenty, tile: row(1, "image"), reason: "20 overlays", refusal: "limit" },
      { document: four, tile: row(1, "image"), reason: "4 at once", refusal: "simultaneous" },
      { document: doc(), tile: row(3, "video", 0.3), reason: "Too short", refusal: "too_short" },
    ];
    for (const { document, tile, reason, refusal } of cases) {
      const shown = preview({ kind: "overlay", compositeSec: 20, snappedTo: null }, tile, document);
      expect(shown.ok).toBe(false);
      expect(shown).toMatchObject({ reason, ghost: { lane: "media", startSec: 20, label: reason } });
      const real = realOverlayDrop(document, tile, 20);
      expect(real.outcome).toEqual({ kind: "refused", reason: refusal as never });
      expect(real.document).toBe(document);
    }
  });

  test("music: the bed when there is none; from the drop to the next block; a swap on a block", () => {
    const tile = row(4, "audio");
    expect(preview({ kind: "music", baseSec: 20, replaceBlockId: null }, tile, doc())).toEqual({
      ok: true,
      ghost: { lane: "music", startSec: 0, endSec: 60, label: "0:00.0", replaceBlockId: null },
    });
    const document = doc({ edits: { music: { ...studioEditsSchema.parse({}).music, blocks: [music("m1", 0, 5), music("m2", 30, 40)] } } });
    expect(preview({ kind: "music", baseSec: 10, replaceBlockId: null }, tile, document)).toEqual({
      ok: true,
      ghost: { lane: "music", startSec: 10, endSec: 30, label: "0:10.0", replaceBlockId: null },
    });
    expect(preview({ kind: "music", baseSec: 35, replaceBlockId: idOf("m2") }, tile, document)).toEqual({
      ok: true,
      ghost: { lane: "music", startSec: 30, endSec: 40, label: "Replace", replaceBlockId: idOf("m2") },
    });
  });

  test("music ghosts use the Music lane's conversion: a scene anchored at a block's end is inside the block", () => {
    const tile = row(4, "audio");
    // 60 s of source and a 5 s outro anchored at the end: the lane draws the bed to 65.
    expect(preview({ kind: "music", baseSec: 20, replaceBlockId: null }, tile, doc({ scenes: [scene(1, 60, 5)] }))).toMatchObject({
      ok: true,
      ghost: { lane: "music", startSec: 0, endSec: 65 },
    });
    // A 5 s scene anchored at 30, where m1 ends and m2 starts: the lane draws m1 to 35 and m2 from 35 to 45.
    const document = doc({ scenes: [scene(1, 30, 5)], edits: { music: { ...studioEditsSchema.parse({}).music, blocks: [music("m1", 0, 30), music("m2", 30, 40)] } } });
    expect(preview({ kind: "music", baseSec: 10, replaceBlockId: idOf("m1") }, tile, document)).toMatchObject({ ok: true, ghost: { startSec: 0, endSec: 35, label: "Replace" } });
    expect(preview({ kind: "music", baseSec: 35, replaceBlockId: idOf("m2") }, tile, document)).toMatchObject({ ok: true, ghost: { startSec: 35, endSec: 45, label: "Replace" } });
  });

  test("music with too little room before the next block: No room here, as addMusicTrack says", () => {
    const blocks = [music("m1", 0, 5), music("m2", 10, 40)];
    const document = doc({ edits: { music: { ...studioEditsSchema.parse({}).music, blocks } } });
    expect(addMusicTrack(blocks, { assetId: uuid(4), url: null, title: "x" }, 9.8, 60, "n").kind).toBe("no-room");
    expect(preview({ kind: "music", baseSec: 9.8, replaceBlockId: null }, row(4, "audio"), document)).toMatchObject({ ok: false, reason: "No room here", ghost: { lane: "music" } });
  });

  test("with one 5 s scene at the start, audio at composition 12 s lands at base 7 s and the ghost is at 12 s", () => {
    const document = doc({ scenes: [scene(1, 0, 5)], edits: { music: { ...studioEditsSchema.parse({}).music, blocks: [music("m1", 0, 2)] } } });
    const target = resolve(document, "audio", xAt(12), BANDS.music + 5, { snapping: false });
    expect(target).toEqual({ kind: "music", baseSec: 7, replaceBlockId: null });
    const shown = preview(target, row(4, "audio"), document);
    expect(shown).toMatchObject({ ok: true, ghost: { startSec: 12, endSec: 65 } });
    const real = addMusicTrack(document.studioEdits.music.blocks, { assetId: uuid(4), url: null, title: "x" }, 7, 60, "n");
    expect(real).toMatchObject({ kind: "added", blocks: [{ id: idOf("m1") }, { id: "n", startSec: 7, endSec: null }] });
  });

  test("the main track: at the clip end whatever the pointer, with the length the scene gets", () => {
    const document = doc({ scenes: [scene(1, 0, 5)] });
    for (const [tile, length] of [[row(1, "image"), 3], [row(2, "gif", 4), 4], [row(3, "video", 12), 12]] as const) {
      const insertion = mainTrackInsertion(document, libraryAssetFacts(tile), "x");
      expect(insertion.kind).toBe("insert");
      expect(preview({ kind: "mainTrack" }, tile, document)).toEqual({ ok: true, ghost: { lane: "video", startSec: 65, endSec: 65 + length, label: "Add to end", replaceBlockId: null } });
    }
    // A 3-minute video on a clip with no scenes: the first 2:00.
    expect(preview({ kind: "mainTrack" }, row(3, "video", 180), doc())).toMatchObject({ ok: true, ghost: { startSec: 60, endSec: 180 } });
  });

  test("the main track with 2:00 of added scenes: No room; without scenes: an upgrade", () => {
    const full = doc({ scenes: [scene(1, 0, 30), scene(2, 0, 30), scene(3, 0, 30), scene(4, 0, 30)] });
    expect(mainTrackInsertion(full, libraryAssetFacts(row(1, "image")), "x").kind).toBe("no-room");
    expect(preview({ kind: "mainTrack" }, row(1, "image"), full)).toMatchObject({ ok: false, reason: "No room", ghost: { lane: "video", startSec: 180, label: "No room" } });
    const locked = { uploads: null, scenes: { tier: "creator" }, sceneWrite: { images: false, videos: false } } as unknown as LibraryEntitlements;
    expect(preview({ kind: "mainTrack" }, row(1, "image"), doc(), locked)).toMatchObject({ ok: false, reason: "Needs an upgrade" });
  });

  // Sol round 1, finding 2: the preview must be the document's own answer, not only the 2:00 room.
  test("the main track when the document would refuse the scene: the 65th scene, or a document at its size limit", () => {
    const sixtyFour = doc({ scenes: Array.from({ length: 64 }, (_, index) => scene(100 + index, 0, 1)) });
    expect(mainTrackInsertion(sixtyFour, libraryAssetFacts(row(1, "image")), uuid(7)).kind).toBe("insert");
    expect(preview({ kind: "mainTrack" }, row(1, "image"), sixtyFour)).toMatchObject({ ok: false, reason: "64 scenes", ghost: { lane: "video", label: "64 scenes" } });
    const full = nearlyFullDoc(100);
    expect(preview({ kind: "mainTrack" }, row(1, "image"), full)).toMatchObject({ ok: false, reason: "Clip too large", ghost: { lane: "video", startSec: 60, label: "Clip too large" } });
    // With room to spare the same file is fine.
    expect(preview({ kind: "mainTrack" }, row(1, "image"), nearlyFullDoc(4000))).toMatchObject({ ok: true });
  });

  test("none previews nothing", () => {
    expect(preview({ kind: "none" }, row(1, "image"), doc())).toEqual({ ok: false, reason: null, ghost: null });
  });

  test("the preview never changes the document", () => {
    const document = doc();
    const before = JSON.stringify(document);
    preview({ kind: "overlay", compositeSec: 3, snappedTo: null }, row(1, "image"), document);
    preview({ kind: "music", baseSec: 3, replaceBlockId: null }, row(4, "audio"), document);
    preview({ kind: "mainTrack" }, row(1, "image"), document);
    expect(JSON.stringify(document)).toBe(before);
    expect(addMediaOverlay(document.studioEdits, { asset: libraryAssetFacts(row(1, "image")), atBaseSec: 3, clipBaseDurationSec: 60, newId: "z" })).not.toHaveProperty("refused");
  });
});
