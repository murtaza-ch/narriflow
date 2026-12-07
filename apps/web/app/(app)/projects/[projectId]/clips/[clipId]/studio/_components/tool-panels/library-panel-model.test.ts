import { describe, expect, test } from "bun:test";
import {
  applyEditorAction,
  captionPresetSchema,
  type EditorDocument,
  editorDocumentSchema,
  type SceneBlock,
  type StudioEdits,
  studioEditsSchema,
} from "@narriflow/validators";
import type { UpgradePrompt } from "@/app/(app)/_components/upgrade";
import type { AssetFacts } from "../media-overlay-commands";
import { overlayBaseTimeAt } from "../media-overlay-clock";
import type { StudioVisualAsset } from "../studio-shell";
import { bindMediaOverlayCommands } from "../use-media-overlay-commands";
import {
  bindLibraryActions,
  type LibraryEntitlements,
  type LibraryRow,
  type Toast,
  libraryAssetFacts,
  libraryGate,
  libraryMenuActions,
  mainTrackInsertion,
  mainTrackPlan,
  uploadSectionFor,
} from "./library-panel-model";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const FP = "c".repeat(64);

function row(n: number, kind: LibraryRow["kind"], overrides: Partial<LibraryRow> = {}): LibraryRow {
  const contentType = kind === "video" ? "video/mp4" : kind === "audio" ? "audio/mpeg" : overrides.animated ? "image/gif" : "image/png";
  return {
    id: uuid(n),
    kind,
    animated: false,
    title: `file-${n}`,
    contentType,
    sizeBytes: 1000,
    width: kind === "audio" ? null : 1280,
    height: kind === "audio" ? null : 720,
    durationSec: kind === "image" ? null : 12,
    fingerprint: FP,
    thumbnailUrl: kind === "audio" ? null : `https://cdn.test/${n}.webp`,
    createdAt: "2026-12-07T10:00:00.000Z",
    ...overrides,
  };
}

const facts = (mediaKind: AssetFacts["mediaKind"], durationSec: number | null): Pick<AssetFacts, "id" | "fingerprint" | "mediaKind" | "durationSec"> => ({
  id: uuid(1),
  fingerprint: FP,
  mediaKind,
  durationSec,
});

function colorScene(id: number, anchorSec: number, durationSec: number): SceneBlock {
  return {
    schemaVersion: 1,
    id: uuid(id),
    anchorSec,
    durationSec,
    content: { kind: "color", color: "#112233" },
    motion: { entrance: "none", exit: "none", durationSec: 0.5 },
    templateSnapshot: null,
  };
}

function document(options: { clipEndSec?: number; sceneBlocks?: SceneBlock[]; studioEdits?: Partial<StudioEdits> } = {}): EditorDocument {
  const parsed = editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 0,
    clipEndSec: options.clipEndSec ?? 60,
    captionPreset: captionPresetSchema.parse({}),
    transcriptSlice: [],
    studioEdits: { ...studioEditsSchema.parse({}), ...options.studioEdits },
    brollUrl: null,
    deletedRanges: [],
  });
  // Scenes go in through the editor's own action, as the Studio inserts them.
  return (options.sceneBlocks ?? []).reduce((doc, scene) => applyEditorAction(doc, { type: "insertSceneBlock", scene }), parsed);
}

const open: LibraryEntitlements = { uploads: null, scenes: null, sceneWrite: { images: true, videos: true } };
const pro: UpgradePrompt = { tier: "pro", headline: "Upgrade to add your own uploads", highlight: "Uploads" };
const creator: UpgradePrompt = { tier: "creator", headline: "Upgrade to add scenes", highlight: "Scenes" };

describe("the tile", () => {
  test("facts come from the row: kind by visualMediaKind, size, duration and thumbnail", () => {
    expect(libraryAssetFacts(row(1, "image"))).toMatchObject({ mediaKind: "image", contentType: "image/png", width: 1280, height: 720, durationSec: null, thumbnailUrl: "https://cdn.test/1.webp" });
    expect(libraryAssetFacts(row(2, "image", { animated: true, durationSec: 1.2 })).mediaKind).toBe("animated-image");
    expect(libraryAssetFacts(row(3, "video")).mediaKind).toBe("video");
  });

  test("menus: visual, audio, read-only", () => {
    expect(libraryMenuActions(row(1, "image"), false)).toEqual(["timeline", "main-track", "manage"]);
    expect(libraryMenuActions(row(1, "image", { animated: true }), false)).toEqual(["timeline", "main-track", "manage"]);
    expect(libraryMenuActions(row(1, "video"), false)).toEqual(["timeline", "main-track", "manage"]);
    expect(libraryMenuActions(row(1, "audio"), false)).toEqual(["timeline", "sound-effect", "manage"]);
    expect(libraryMenuActions(row(1, "video"), true)).toEqual(["manage"]);
  });

  test("a tab uploads into its own section", () => {
    expect(uploadSectionFor("all")).toBe("media");
    expect(uploadSectionFor("audio")).toBe("audio");
  });
});

describe("Scene Block for the main track", () => {
  test("an image: 3 s, or the room from 1 s; under 1 s of room is no room", () => {
    expect(mainTrackPlan(facts("image", null), 120)).toMatchObject({ kind: "add", durationSec: 3, shortened: false, content: { kind: "image", fit: "contain", backgroundColor: "#000000" } });
    expect(mainTrackPlan(facts("image", null), 2)).toMatchObject({ kind: "add", durationSec: 2 });
    expect(mainTrackPlan(facts("image", null), 1)).toMatchObject({ kind: "add", durationSec: 1 });
    expect(mainTrackPlan(facts("image", null), 0.5)).toEqual({ kind: "no-room" });
  });

  test("an animated image: one loop, at least 3 s, at most 30 s and the room", () => {
    expect(mainTrackPlan(facts("animated-image", 1.2), 120)).toMatchObject({ kind: "add", durationSec: 3, content: { kind: "image" } });
    expect(mainTrackPlan(facts("animated-image", 7.5), 120)).toMatchObject({ durationSec: 7.5 });
    expect(mainTrackPlan(facts("animated-image", 45), 120)).toMatchObject({ durationSec: 30 });
    expect(mainTrackPlan(facts("animated-image", 7.5), 4)).toMatchObject({ durationSec: 4 });
    expect(mainTrackPlan(facts("animated-image", 7.5), 0.9)).toEqual({ kind: "no-room" });
  });

  test("a video: from its start, min(duration, 120, room), sound on at 100", () => {
    expect(mainTrackPlan(facts("video", 90), 120)).toEqual({
      kind: "add",
      durationSec: 90,
      shortened: false,
      content: { kind: "video", asset: { kind: "visual_asset", id: uuid(1), fingerprint: FP }, sourceStartSec: 0, sourceEndSec: 90, fit: "contain", backgroundColor: "#000000", muted: false, volume: 100 },
    });
    expect(mainTrackPlan(facts("video", 150), 120)).toMatchObject({ durationSec: 120, shortened: true, content: { sourceEndSec: 120 } });
    expect(mainTrackPlan(facts("video", 90), 30.5)).toMatchObject({ durationSec: 30.5, shortened: true });
    expect(mainTrackPlan(facts("video", 90), 0.05)).toEqual({ kind: "no-room" });
    expect(mainTrackPlan(facts("video", 90), 0.1)).toMatchObject({ durationSec: 0.1 });
  });

  test("room is 120 s minus the Scene Blocks; the block goes to the clip end with no motion", () => {
    const doc = document({ sceneBlocks: [colorScene(1, 0, 5)] });
    const insertion = mainTrackInsertion(doc, facts("image", null), uuid(9));
    expect(insertion).toMatchObject({ kind: "insert", scene: { id: uuid(9), anchorSec: 65, durationSec: 3, motion: { entrance: "none", exit: "none" }, templateSnapshot: null } });
  });

  test("scenes totalling 119.5 s leave no room for an image; 118 s leaves 2 s", () => {
    const at = (total: number) => document({ sceneBlocks: [colorScene(1, 0, 30), colorScene(2, 0, 30), colorScene(3, 0, 30), colorScene(4, 0, total - 90)] });
    expect(mainTrackInsertion(at(119.5), facts("image", null), uuid(9))).toEqual({ kind: "no-room" });
    expect(mainTrackInsertion(at(118), facts("image", null), uuid(9))).toMatchObject({ kind: "insert", scene: { durationSec: 2 } });
  });

  test("the built block is one the editor accepts", () => {
    const doc = document();
    for (const kind of ["image", "animated-image", "video"] as const) {
      const insertion = mainTrackInsertion(doc, facts(kind, kind === "image" ? null : 8), uuid(9));
      if (insertion.kind !== "insert") throw new Error("expected an insertion");
      expect(applyEditorAction(doc, { type: "insertSceneBlock", scene: insertion.scene })).not.toBe(doc);
    }
  });
});

describe("gates", () => {
  test("uploads first; main track also needs scenes of its kind; manage is always open", () => {
    const noUploads = { ...open, uploads: pro };
    expect(libraryGate("upload", null, noUploads)).toEqual({ kind: "upgrade", prompt: pro });
    expect(libraryGate("timeline", row(1, "audio"), noUploads)).toEqual({ kind: "upgrade", prompt: pro });
    expect(libraryGate("sound-effect", row(1, "audio"), noUploads)).toEqual({ kind: "upgrade", prompt: pro });
    expect(libraryGate("main-track", row(1, "video"), { ...noUploads, scenes: creator, sceneWrite: { images: false, videos: false } })).toEqual({ kind: "upgrade", prompt: pro });
    expect(libraryGate("manage", row(1, "video"), noUploads)).toEqual({ kind: "open" });
    const noScenes = { ...open, scenes: creator, sceneWrite: { images: true, videos: false } };
    expect(libraryGate("main-track", row(1, "video"), noScenes)).toEqual({ kind: "upgrade", prompt: creator });
    expect(libraryGate("main-track", row(1, "image"), noScenes)).toEqual({ kind: "open" });
    expect(libraryGate("timeline", row(1, "video"), noScenes)).toEqual({ kind: "open" });
    expect(libraryGate("main-track", row(1, "video"), { ...noScenes, scenes: null })).toEqual({ kind: "unavailable" });
  });
});

/** A Studio over a real document and the editor's own actions; every write is synchronous. */
function studio(initial: EditorDocument, options: { entitlements?: LibraryEntitlements; writable?: boolean; playhead?: number } = {}) {
  let doc = initial;
  let assets: StudioVisualAsset[] = [];
  let ids = 100;
  const toasts: Toast[] = [];
  const upgrades: UpgradePrompt[] = [];
  const seeks: number[] = [];
  let selectedMusic: string | null = null;
  let manage = 0;
  const playhead = () => options.playhead ?? 0;
  const overlays = bindMediaOverlayCommands({
    getDocument: () => doc,
    writeEdits: (next) => {
      doc = { ...doc, studioEdits: next };
      return { accepted: true };
    },
    playheadSec: playhead,
    clipBaseDurationSec: () => doc.clipEndSec - doc.clipStartSec,
    visualAssets: () => assets,
    registerVisualAsset: (asset) => {
      assets = [asset, ...assets];
    },
    selectMediaOverlay: () => undefined,
    endCoalesce: () => undefined,
    newId: () => uuid(++ids),
  });
  const actions = bindLibraryActions({
    getDocument: () => doc,
    writable: () => options.writable ?? true,
    writeEdits: (update) => {
      doc = applyEditorAction(doc, { type: "setStudioEdits", studioEdits: update(doc.studioEdits) });
    },
    insertSceneBlock: (scene) => {
      doc = applyEditorAction(doc, { type: "insertSceneBlock", scene });
    },
    seekTo: (sec) => seeks.push(sec),
    playheadSec: playhead,
    compositeToBaseEdited: (sec) => overlayBaseTimeAt(doc, sec),
    clipBaseDurationSec: () => doc.clipEndSec - doc.clipStartSec,
    visualAssets: () => assets,
    registerVisualAsset: (asset) => {
      assets = [asset, ...assets];
    },
    selectMusicBlock: (id) => {
      selectedMusic = id;
    },
    addOverlayAtPlayhead: options.writable === false ? null : overlays.addOverlayAtPlayhead,
    entitlements: () => options.entitlements ?? open,
    openUpgrade: (prompt) => upgrades.push(prompt),
    notify: (toast) => toasts.push(toast),
    openManageAssets: () => {
      manage += 1;
    },
    newId: () => uuid(++ids),
  });
  return { actions, doc: () => doc, assets: () => assets, toasts, upgrades, seeks, selectedMusic: () => selectedMusic, manage: () => manage };
}

describe("actions write at once", () => {
  test("Add to timeline (visual): an overlay at the playhead from the tile's facts, the file registered with no URL", () => {
    const s = studio(document(), { playhead: 4 });
    expect(s.actions.run("timeline", row(1, "image"))).toEqual({ kind: "added" });
    expect(s.doc().studioEdits.mediaOverlays).toHaveLength(1);
    expect(s.doc().studioEdits.mediaOverlays[0]).toMatchObject({ startSec: 4, asset: { id: uuid(1) } });
    expect(s.assets()[0]).toMatchObject({ id: uuid(1), accessUrl: null, provenance: "uploaded" });
  });

  test("Add to main track: one Scene Block at the end, playhead to its start, a toast; the file registered first", () => {
    const s = studio(document());
    expect(s.actions.run("main-track", row(1, "image"))).toEqual({ kind: "added" });
    expect(s.doc().sceneBlocks).toHaveLength(1);
    expect(s.doc().sceneBlocks[0]).toMatchObject({ anchorSec: 60, durationSec: 3, content: { kind: "image", fit: "contain" } });
    expect(s.seeks).toEqual([60]);
    expect(s.assets()[0]).toMatchObject({ id: uuid(1), accessUrl: null });
    expect(s.toasts.at(-1)).toEqual({ type: "success", title: "Added to the end of your clip" });
  });

  test("a 5-minute clip with no scenes takes a 90 s video whole", () => {
    const s = studio(document({ clipEndSec: 300 }));
    s.actions.run("main-track", row(1, "video", { durationSec: 90 }));
    expect(s.doc().sceneBlocks[0]).toMatchObject({ anchorSec: 300, durationSec: 90, content: { kind: "video", sourceStartSec: 0, sourceEndSec: 90, muted: false, volume: 100 } });
    expect(s.toasts.at(-1)?.title).toBe("Added to the end of your clip");
  });

  test("a video longer than the room is added in part and says so", () => {
    const s = studio(document({ sceneBlocks: [colorScene(1, 0, 30)] }));
    s.actions.run("main-track", row(1, "video", { durationSec: 200 }));
    expect(s.doc().sceneBlocks.find((scene) => scene.content.kind === "video")?.durationSec).toBe(90);
    expect(s.toasts.at(-1)).toEqual({ type: "success", title: "Added the first 1:30", description: "Added scenes can total up to 2:00." });
  });

  test("no room: nothing inserted and the reason shown", () => {
    const full = document({ sceneBlocks: [colorScene(1, 0, 30), colorScene(2, 0, 30), colorScene(3, 0, 30), colorScene(4, 0, 29.5)] });
    const s = studio(full);
    expect(s.actions.run("main-track", row(1, "image"))).toEqual({ kind: "refused", reason: "no-room" });
    expect(s.doc()).toBe(full);
    expect(s.assets()).toEqual([]);
    expect(s.toasts.at(-1)).toEqual({ type: "info", title: "No room to add this", description: "This clip's added scenes already total 2:00. Shorten or remove one first." });
  });

  test("Add to timeline (audio): a 5 s scene at the start and the playhead at 12 s place the block at base 7 s", () => {
    const bed = { id: "bed", assetId: uuid(50), url: null, title: "Bed", startSec: 0, endSec: 3, sourceStartSec: 0, volume: 35, fadeInSec: 0, fadeOutSec: 0 };
    const doc = document({ sceneBlocks: [colorScene(1, 0, 5)], studioEdits: { music: { ...studioEditsSchema.parse({}).music, blocks: [bed] } } });
    const s = studio(doc, { playhead: 12 });
    expect(s.actions.run("timeline", row(2, "audio"))).toEqual({ kind: "added" });
    const added = s.doc().studioEdits.music.blocks.find((block) => block.assetId === uuid(2));
    expect(added).toMatchObject({ startSec: 7, url: null, title: "file-2" });
    expect(s.selectedMusic()).toBe(added!.id);
  });

  test("audio the music lane can't take shows the Music panel's message and changes nothing", () => {
    const blocks = Array.from({ length: 12 }, (_, index) => ({ id: `b${index}`, assetId: uuid(60 + index), url: null, title: null, startSec: index * 2, endSec: index * 2 + 1, sourceStartSec: 0, volume: 35, fadeInSec: 0, fadeOutSec: 0 }));
    const doc = document({ studioEdits: { music: { ...studioEditsSchema.parse({}).music, blocks } } });
    const s = studio(doc, { playhead: 50 });
    expect(s.actions.run("timeline", row(2, "audio"))).toEqual({ kind: "refused", reason: "limit" });
    expect(s.doc()).toBe(doc);
    expect(s.toasts.at(-1)).toEqual({ type: "info", title: "The music lane is full", description: "Delete a block to add another track." });
  });

  test("Add as sound effect: at the playhead, volume 80; the twenty-first is refused with the SFX message", () => {
    const s = studio(document(), { playhead: 3.5 });
    s.actions.run("sound-effect", row(2, "audio"));
    expect(s.doc().studioEdits.sfx[0]).toMatchObject({ assetId: uuid(2), startSec: 3.5, volume: 80, title: "file-2" });
    const full = document({ studioEdits: { sfx: Array.from({ length: 20 }, (_, index) => ({ id: `s${index}`, assetId: uuid(70), title: null, startSec: index, volume: 80 })) } });
    const t = studio(full);
    expect(t.actions.run("sound-effect", row(2, "audio"))).toEqual({ kind: "refused", reason: "limit" });
    expect(t.doc()).toBe(full);
    expect(t.toasts.at(-1)).toEqual({ type: "info", title: "This clip has 20 sound effects", description: "Remove an effect before adding another." });
  });

  test("overlay refusals show their toast", () => {
    const s = studio(document(), { playhead: 0 });
    expect(s.actions.run("timeline", row(1, "video", { durationSec: 0.2 }))).toEqual({ kind: "refused", reason: "too_short" });
    expect(s.toasts.at(-1)).toEqual({ type: "info", title: "This video is too short", description: "An overlay needs at least half a second of video." });
  });

  test("without the upload entitlement every Add opens the uploads prompt and writes nothing; scenes opens its own", () => {
    const base = document();
    const s = studio(base, { entitlements: { ...open, uploads: pro } });
    for (const action of ["timeline", "main-track"] as const) expect(s.actions.run(action, row(1, "video"))).toEqual({ kind: "upgrade" });
    for (const action of ["timeline", "sound-effect"] as const) expect(s.actions.run(action, row(2, "audio"))).toEqual({ kind: "upgrade" });
    expect(s.upgrades).toEqual([pro, pro, pro, pro]);
    expect(s.doc()).toBe(base);
    const t = studio(base, { entitlements: { ...open, scenes: creator, sceneWrite: { images: false, videos: false } } });
    expect(t.actions.run("main-track", row(1, "image"))).toEqual({ kind: "upgrade" });
    expect(t.upgrades).toEqual([creator]);
    expect(t.actions.run("timeline", row(1, "image"))).toEqual({ kind: "added" });
  });

  test("read-only: nothing writes; Manage assets still opens", () => {
    const base = document();
    const s = studio(base, { writable: false });
    expect(s.actions.run("main-track", row(1, "image"))).toEqual({ kind: "read-only" });
    expect(s.actions.run("timeline", row(2, "audio"))).toEqual({ kind: "read-only" });
    expect(s.doc()).toBe(base);
    expect(s.actions.run("manage", row(1, "image"))).toEqual({ kind: "opened" });
    expect(s.manage()).toBe(1);
  });
});
