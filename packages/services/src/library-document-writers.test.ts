import { describe, expect, test } from "bun:test";
import { Prisma } from "@prisma/client";
import {
  DEFAULT_CAPTION_PRESET,
  buildGenerationContentPack,
  editorDocumentSchema,
  libraryMediaReferences,
  type DefaultSceneBlocks,
  type EditorDocument,
  type SceneBlock,
  type TranscriptUtterance,
} from "@narriflow/validators";
import { buildDetectedClipRows, prepareDetectedClipSeed, type DetectedClip } from "./clip-detection-persistence";
import { decodeClipEditorDocumentFromStorage, encodeClipEditorDocumentForStorage } from "./clip-editor-document-persistence";
import {
  LibraryAssetDeletedError,
  assertExportSnapshotFilesLive,
  detectedClipLibraryPlan,
  dropMissingLibraryMedia,
  libraryIdsOfDocuments,
  readExportSnapshotLibrary,
  stripDetectedClipRows,
  stripMissingLibraryMedia,
} from "./library-document-writers";

const OWNER = { userId: null, workspaceId: "workspace-1" } as const;
const SCOPE = { workspaceId: "workspace-1", owner: OWNER };
const ID = {
  overlayAsset: "a1000000-0000-4000-8000-000000000001",
  introAsset: "a1000000-0000-4000-8000-000000000002",
  outroAsset: "a1000000-0000-4000-8000-000000000003",
  music: "b1000000-0000-4000-8000-000000000001",
  sfx: "b1000000-0000-4000-8000-000000000002",
  overlay: "d1000000-0000-4000-8000-000000000001",
  intro: "e1000000-0000-4000-8000-000000000001",
  outro: "e1000000-0000-4000-8000-000000000002",
} as const;
const fingerprint = "e".repeat(64);

/** A fake transaction that logs the guard's statements in order and answers which files are live. */
function guardTx(live: { visual?: string[]; audio?: string[]; curated?: string[] } = {}) {
  const log: string[] = [];
  const tx = {
    $queryRaw: async (first: TemplateStringsArray | Prisma.Sql) => {
      const sql = Array.isArray(first) ? (first as unknown as string[]).join("?") : (first as Prisma.Sql).text;
      if (sql.includes("pg_advisory_xact_lock_shared")) { log.push("library lock shared"); return [{ locked: false }]; }
      if (sql.includes('FROM "VisualAsset"')) { log.push("visual rows FOR SHARE"); return (live.visual ?? []).map((id) => ({ id })); }
      if (sql.includes('"userId" IS NOT NULL')) { log.push("user audio rows FOR SHARE"); return (live.audio ?? []).map((id) => ({ id })); }
      if (sql.includes('"userId" IS NULL')) { log.push("curated audio check"); return (live.curated ?? []).map((id) => ({ id })); }
      log.push(`unexpected ${sql}`);
      return [];
    },
  };
  return { tx: tx as never, log };
}

function doc(studioEdits: Record<string, unknown> = {}, overrides: Record<string, unknown> = {}): EditorDocument {
  return editorDocumentSchema.parse({
    version: 1, clipStartSec: 10, clipEndSec: 30, captionPreset: DEFAULT_CAPTION_PRESET, transcriptSlice: [],
    brollUrl: null, deletedRanges: [], studioEdits, ...overrides,
  });
}
const overlay = (id: string, assetId: string) => ({ id, asset: { kind: "visual_asset", id: assetId, fingerprint }, startSec: 1, endSec: 3 });
const musicBlock = (assetId: string) => ({ id: "m1", assetId, title: "Track", startSec: 0, endSec: null, sourceStartSec: 0 });

describe("stripMissingLibraryMedia", () => {
  test("a document that names no library file runs no statement", async () => {
    const { tx, log } = guardTx();
    const result = await stripMissingLibraryMedia(tx, SCOPE, [doc()]);
    expect(log).toEqual([]);
    expect(result.dropped).toBe(0);
  });

  test("layers whose file is not live are dropped, every other layer is kept", async () => {
    const document = doc({ mediaOverlays: [overlay(ID.overlay, ID.overlayAsset)], music: { blocks: [musicBlock(ID.music)], ducking: false } });
    const { tx, log } = guardTx({ visual: [ID.overlayAsset] });
    const result = await stripMissingLibraryMedia(tx, SCOPE, [document]);
    expect(log).toEqual(["library lock shared", "visual rows FOR SHARE", "user audio rows FOR SHARE", "curated audio check"]);
    expect(result.dropped).toBe(1);
    expect(result.documents[0]!.studioEdits.music.blocks).toEqual([]);
    expect(result.documents[0]!.studioEdits.mediaOverlays).toEqual(document.studioEdits.mediaOverlays);
  });

  test("a live curated track is kept, and a document with every file live is returned as it was", async () => {
    const document = doc({ mediaOverlays: [overlay(ID.overlay, ID.overlayAsset)], music: { blocks: [musicBlock(ID.music)], ducking: false } });
    const { tx } = guardTx({ visual: [ID.overlayAsset], curated: [ID.music] });
    const result = await stripMissingLibraryMedia(tx, SCOPE, [document]);
    expect(result.dropped).toBe(0);
    expect(result.documents[0]).toBe(document);
  });

  test("with the library lock already held only the live-row reads run", async () => {
    const { tx, log } = guardTx({ visual: [ID.overlayAsset] });
    await stripMissingLibraryMedia(tx, SCOPE, [doc({ mediaOverlays: [overlay(ID.overlay, ID.overlayAsset)] })], { lockHeld: true });
    expect(log).toEqual(["visual rows FOR SHARE"]);
  });

  test("ids are compared the way Postgres compares a uuid: case does not matter", () => {
    const document = doc({ mediaOverlays: [overlay(ID.overlay, ID.overlayAsset.toUpperCase().replace("A1", "a1"))] });
    expect(libraryIdsOfDocuments([document]).visualIds).toEqual([ID.overlayAsset]);
    const result = dropMissingLibraryMedia([document], { liveVisualIds: new Set([ID.overlayAsset]), liveAudioIds: new Set() });
    expect(result.dropped).toBe(0);
  });
});

/* ---------------------------------- generation ---------------------------------- */

const slice: TranscriptUtterance[] = [{
  index: 0, speaker: 0, speakerLabel: "Speaker 1", startSec: 10, endSec: 30, text: "So we go", confidence: null,
  words: [{ word: "So", startSec: 10, endSec: 11, confidence: null }, { word: "we", startSec: 11, endSec: 12, confidence: null }, { word: "go", startSec: 12, endSec: 30, confidence: null }],
}];
const detected: DetectedClip = {
  startSec: 10, endSec: 30, title: "t", hookText: "h", payoffText: null, reasoning: "r", category: "story", platformFit: ["tiktok"],
  hookStrengthScore: 50, emotionalIntensityScore: 50, storyCompletenessScore: 50, pacingScore: 50, durationOptimalityScore: 50,
  viralityScore: 50, tiktokScore: 50, youtubeScore: 50, instagramScore: 50, transcriptSlice: slice,
};
const introScene: SceneBlock = {
  id: ID.intro, schemaVersion: 1, anchorSec: 0, durationSec: 2,
  content: { kind: "video", asset: { kind: "visual_asset", id: ID.introAsset, fingerprint }, sourceStartSec: 0, sourceEndSec: 2, fit: "cover", backgroundColor: "#000000", muted: true, volume: 100 },
  motion: { entrance: "none", exit: "none" }, templateSnapshot: null,
};
const outroScene: SceneBlock = {
  id: ID.outro, schemaVersion: 1, anchorSec: 0, durationSec: 3,
  content: { kind: "image", asset: { kind: "visual_asset", id: ID.outroAsset, fingerprint }, fit: "contain", backgroundColor: "#000000" },
  motion: { entrance: "none", exit: "none" }, templateSnapshot: null,
};
const kit = {
  version: 1, profileId: "4d119c8d-acde-4d95-82a4-0e61210e61db", profileRevision: 3, name: "Kit", identity: {}, voice: {}, approvalRule: "none", style: null,
  audio: { music: [{ assetId: ID.music, title: "Kit track", durationSec: 120 }], sfx: [] },
};

function preparedRows(options: { music?: boolean; scenes?: DefaultSceneBlocks; clips?: number } = {}) {
  const seed = prepareDetectedClipSeed(
    { brandSnapshot: null, brandProfileSnapshot: options.music === false ? null : kit, sourceDurationSeconds: 60 },
    buildGenerationContentPack({}),
    { pauseRanges: null, audioEvents: null, languageCode: "en", defaultScenes: options.scenes ?? { intro: null, outro: null } },
  );
  return buildDetectedClipRows({
    projectId: "project-1", workflowRunId: "run-1", clips: Array.from({ length: options.clips ?? 2 }, () => detected), seed, utterances: slice,
    llmMeta: { provider: "openai", model: "m", totalTokensUsed: 1 },
  });
}
const documentOf = (row: object) => decodeClipEditorDocumentFromStorage(row, { durationSec: null, wholeSource: false });

describe("generation: prepared rows", () => {
  test("rows that name no library file make no plan, so no lock and no statement", () => {
    expect(detectedClipLibraryPlan(preparedRows({ music: false }))).toBeNull();
  });

  test("a kit whose music was deleted: clips are created without music, nothing throws, one layer dropped per clip", async () => {
    const rows = preparedRows({ scenes: { intro: introScene, outro: outroScene } });
    const plan = detectedClipLibraryPlan(rows)!;
    const { tx, log } = guardTx({ visual: [ID.introAsset, ID.outroAsset] });
    const result = await stripDetectedClipRows(tx, SCOPE, rows, plan, { lockHeld: true });
    expect(result.dropped).toBe(2);
    expect(log).toEqual(["visual rows FOR SHARE", "user audio rows FOR SHARE", "curated audio check"]);
    for (const row of result.rows) {
      expect(documentOf(row).studioEdits.music.blocks).toEqual([]);
      expect(documentOf(row).sceneBlocks.map((scene) => scene.id)).toEqual([ID.intro, ID.outro]);
    }
  });

  test("a kit whose intro video was deleted: clips keep the outro, and each row's sceneBlocks column matches its document", async () => {
    const rows = preparedRows({ music: false, scenes: { intro: introScene, outro: outroScene } });
    const before = documentOf(rows[0]!);
    expect(before.sceneBlocks).toHaveLength(2);
    const { tx } = guardTx({ visual: [ID.outroAsset] });
    const result = await stripDetectedClipRows(tx, SCOPE, rows, detectedClipLibraryPlan(rows)!, { lockHeld: true });
    expect(result.dropped).toBe(2);
    for (const row of result.rows) {
      const after = documentOf(row);
      expect(after.sceneBlocks.map((scene) => scene.id)).toEqual([ID.outro]);
      // The stored column is the document's own encoding of the stripped scenes, not the prepared one.
      expect(row.sceneBlocks).toEqual(encodeClipEditorDocumentForStorage(after, { durationSec: null, wholeSource: false }).sceneBlocks);
      // The outro closed the gap the intro left, the way the editor's own delete does.
      expect(after.sceneBlocks[0]!.anchorSec).toBeLessThan(before.sceneBlocks[1]!.anchorSec);
      // The window, and so every duration-derived score, is untouched.
      expect([row.startSec, row.endSec, row.durationOptimalityScore]).toEqual([rows[0]!.startSec, rows[0]!.endSec, rows[0]!.durationOptimalityScore]);
    }
  });

  test("a kit whose files are all live: the rows are inserted unchanged", async () => {
    const rows = preparedRows({ scenes: { intro: introScene, outro: outroScene } });
    const { tx } = guardTx({ visual: [ID.introAsset, ID.outroAsset], curated: [ID.music] });
    const result = await stripDetectedClipRows(tx, SCOPE, rows, detectedClipLibraryPlan(rows)!, { lockHeld: true });
    expect(result.dropped).toBe(0);
    expect(result.rows).toEqual(rows);
    for (const [index, row] of result.rows.entries()) expect(row).toBe(rows[index]!);
  });

  test("a downgraded Workspace still seeds a live user upload: liveness is the only test (application, not selection)", async () => {
    const rows = preparedRows({ clips: 1 });
    const { tx } = guardTx({ audio: [ID.music] });
    const result = await stripDetectedClipRows(tx, SCOPE, rows, detectedClipLibraryPlan(rows)!, { lockHeld: true });
    expect(result.dropped).toBe(0);
    expect(documentOf(result.rows[0]!).studioEdits.music.blocks.map((block) => block.assetId)).toEqual([ID.music]);
  });

  test("with the lock not yet held the same call takes it first", async () => {
    const rows = preparedRows({ clips: 1 });
    const { tx, log } = guardTx({ audio: [ID.music] });
    await stripDetectedClipRows(tx, SCOPE, rows, detectedClipLibraryPlan(rows)!);
    expect(log[0]).toBe("library lock shared");
  });
});

/* ------------------------------- export reactivation ------------------------------- */

describe("export reactivation reads the frozen snapshot", () => {
  const snapshotOf = (document: EditorDocument) => encodeClipEditorDocumentForStorage(document, { durationSec: 300, wholeSource: false });
  function exportTx(snapshots: unknown[], live: { visual?: string[]; audio?: string[]; curated?: string[] } = {}) {
    const { tx, log } = guardTx(live);
    const raw = tx as unknown as { $queryRaw: unknown };
    return {
      log,
      tx: Object.assign(raw, {
        clipRender: { findMany: async () => snapshots.map((clipSnapshot) => ({ clipSnapshot })) },
        project: { findUnique: async () => ({ workspaceId: "workspace-1", sourceDurationSeconds: 300, sourceProbe: null, workspace: { personalOwnerUserId: null } }) },
      }) as never,
    };
  }
  const named = doc({ mediaOverlays: [overlay(ID.overlay, ID.overlayAsset)], music: { blocks: [musicBlock(ID.music)], ducking: false } });

  test("a snapshot that names no library file needs no lock", async () => {
    const { tx } = exportTx([snapshotOf(doc())]);
    expect(await readExportSnapshotLibrary(tx, "project-1", ["variant-1"])).toBeNull();
    expect(await readExportSnapshotLibrary(tx, "project-1", [])).toBeNull();
  });

  test("a snapshot whose overlay was deleted is refused with asset_library_asset_deleted and the web copy", async () => {
    const { tx, log } = exportTx([snapshotOf(named)], { curated: [ID.music] });
    const library = (await readExportSnapshotLibrary(tx, "project-1", ["variant-1"]))!;
    expect(library.scope).toEqual({ workspaceId: "workspace-1", owner: { userId: null, workspaceId: "workspace-1" } });
    await expect(assertExportSnapshotFilesLive(tx, library)).rejects.toMatchObject({
      code: "asset_library_asset_deleted",
      message: "A file this clip uses was deleted from your library. Remove it in the editor, then export again.",
    });
    await expect(assertExportSnapshotFilesLive(tx, library)).rejects.toBeInstanceOf(LibraryAssetDeletedError);
    // Under the lock the caller holds: row reads only.
    expect(log).not.toContain("library lock shared");
  });

  test("music, sound effects and every scene block count as references, not just overlays", () => {
    const everything = doc({ mediaOverlays: [overlay(ID.overlay, ID.overlayAsset)], music: { blocks: [musicBlock(ID.music)], ducking: false },
      sfx: [{ id: "s1", assetId: ID.sfx, title: "Pop", startSec: 1, volume: 80 }] }, { sceneBlocks: [introScene] });
    expect(libraryMediaReferences(everything).map((reference) => reference.layer.type).sort()).toEqual(["mediaOverlay", "musicBlock", "sceneBlock", "sfx"]);
  });

  test("every file live: the retry may proceed", async () => {
    const { tx } = exportTx([snapshotOf(named)], { visual: [ID.overlayAsset], curated: [ID.music] });
    const library = (await readExportSnapshotLibrary(tx, "project-1", ["variant-1"]))!;
    await expect(assertExportSnapshotFilesLive(tx, library)).resolves.toBeUndefined();
  });
});
