import { describe, expect, test } from "bun:test";
import { createDatabaseScope, withDatabaseScope } from "@narriflow/db/client";
import { Prisma } from "@prisma/client";
import {
  DEFAULT_CAPTION_PRESET,
  editorDocumentSchema,
  libraryMediaReferences,
  type EditorDocument,
} from "@narriflow/validators";
import {
  ClipEditorRevisionConflictError,
  createClipEditorDocumentPersistence,
  createInMemoryClipEditorDocumentStore,
  encodeClipEditorDocumentForStorage,
  introducedReferenceCheck,
  prismaClipEditorDocumentStore,
  type ClipEditorDocumentStoredState,
} from "./clip-editor-document-persistence";
import type { BrandActorScope } from "./brand-ownership";
import { libraryDocumentCheck, libraryFontKey } from "./library-reference-guard";
import { createMediaOverlayReferences } from "./media-overlay-references";
import { VisualAssetService } from "./visual-asset.service";

const BUSINESS = { pricingTier: "business", libraryOwner: { userId: null, workspaceId: "workspace-1" } as const };
const OWNER = BUSINESS.libraryOwner;

const ID = {
  overlayAsset: "a1000000-0000-4000-8000-000000000001",
  otherAsset: "a1000000-0000-4000-8000-000000000002",
  graphicAsset: "a1000000-0000-4000-8000-000000000004",
  musicAsset: "b1000000-0000-4000-8000-000000000001",
  overlay: "d1000000-0000-4000-8000-000000000001",
  overlay2: "d1000000-0000-4000-8000-000000000002",
} as const;
const fingerprint = "e".repeat(32);
const asset = (id: string) => ({ kind: "visual_asset" as const, id, fingerprint });
const overlay = (id: string, assetId: string, startSec = 1) => ({ id, asset: asset(assetId), startSec, endSec: startSec + 2 });

function doc(studioEdits: Record<string, unknown> = {}, overrides: Record<string, unknown> = {}): EditorDocument {
  return editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 10,
    clipEndSec: 30,
    captionPreset: DEFAULT_CAPTION_PRESET,
    transcriptSlice: [],
    brollUrl: null,
    deletedRanges: [],
    studioEdits,
    ...overrides,
  });
}

function stored(clipId: string, document: EditorDocument, original: EditorDocument | null = null): ClipEditorDocumentStoredState {
  return {
    workspaceId: "workspace-1", projectId: "project-1", clipId, revision: 3, document, original,
    title: "T", hookText: "H", sourceDurationSec: 300, wholeSource: false, llmModel: "caption-only", sourceAudioOnly: false,
    sourceStorageKey: "projects/project-1/source.mp4", viralityScore: 70, status: "detected",
    preview: { storageKey: null, startSec: null, durationSec: null }, evidence: { layout: null },
    scores: { durationOptimality: 80, tiktok: 80, youtube: 70, instagram: 75 }, mutableRenders: [],
  };
}

const scopeOf = (state: ClipEditorDocumentStoredState) => ({ actorUserId: "editor-1", workspaceId: state.workspaceId, projectId: state.projectId, clipId: state.clipId });

function setup(state: ClipEditorDocumentStoredState) {
  const store = createInMemoryClipEditorDocumentStore([state]);
  const persistence = createClipEditorDocumentPersistence({ authorize: async () => BUSINESS, store });
  return { store, persistence, scope: scopeOf(state) };
}

const withOverlay = doc({ mediaOverlays: [overlay(ID.overlay, ID.overlayAsset)] });

describe("a document save and the library lock guard", () => {
  test("a save that names no library file issues no guard statement", async () => {
    const { store, persistence, scope } = setup(stored("clip-1", doc()));
    await persistence.mutateDocument({ ...scope, intent: { kind: "replace", baseRevision: 3, document: doc({}, { brollUrl: "https://example.test/a.mp4" }) } });
    expect(store.libraryGuardCalls()).toEqual([]);
    expect(store.inspect("clip-1")!.writeCount).toBe(1);
  });

  test("a save that names a live file guards it once and writes", async () => {
    const { store, persistence, scope } = setup(stored("clip-1", doc()));
    store.setLiveLibraryFiles({ visualIds: [ID.overlayAsset], audioIds: [] });
    const result = await persistence.mutateDocument({ ...scope, intent: { kind: "replace", baseRevision: 3, document: withOverlay } });
    expect(result.noop).toBe(false);
    expect(store.libraryGuardCalls()).toEqual([{ visualIds: [ID.overlayAsset], audioIds: [] }]);
    expect(store.inspect("clip-1")!.state.document.studioEdits.mediaOverlays).toHaveLength(1);
  });

  test("a device draft saved after its overlay's file was deleted elsewhere is refused with the overlay ids; without them it saves", async () => {
    const { store, persistence, scope } = setup(stored("clip-1", doc()));
    store.setLiveLibraryFiles({ visualIds: [], audioIds: [] });
    const attempt = persistence.mutateDocument({ ...scope, intent: { kind: "replace", baseRevision: 3, document: withOverlay } });
    await expect(attempt).rejects.toMatchObject({ code: "library_media_missing", kind: "unprocessable", details: { overlayIds: [ID.overlay] } });
    expect(store.inspect("clip-1")!.writeCount).toBe(0);
    const withoutOverlays = doc({}, { brollUrl: "https://example.test/b.mp4" });
    await persistence.mutateDocument({ ...scope, intent: { kind: "replace", baseRevision: 3, document: withoutOverlays } });
    expect(store.inspect("clip-1")!.writeCount).toBe(1);
  });

  test("a file deleted between the plan and the commit is caught by the guard inside the commit", async () => {
    const { store, persistence, scope } = setup(stored("clip-1", doc()));
    store.interleaveBeforeNextCommit(() => store.setLiveLibraryFiles({ visualIds: [], audioIds: [] }));
    await expect(persistence.mutateDocument({ ...scope, intent: { kind: "replace", baseRevision: 3, document: withOverlay } }))
      .rejects.toMatchObject({ code: "library_media_missing" });
    expect(store.inspect("clip-1")!.writeCount).toBe(0);
  });

  test("a document that already had a Missing file overlay saves with a different edit, and the overlay stays", async () => {
    const { store, persistence, scope } = setup(stored("clip-1", withOverlay));
    store.setLiveLibraryFiles({ visualIds: [], audioIds: [] });
    const edited = doc({ mediaOverlays: [{ ...overlay(ID.overlay, ID.overlayAsset), centerXPct: 25 }] }, { brollUrl: "https://example.test/c.mp4" });
    await persistence.mutateDocument({ ...scope, intent: { kind: "replace", baseRevision: 3, document: edited } });
    const written = store.inspect("clip-1")!.state.document;
    expect(written.studioEdits.mediaOverlays.map((item) => item.id)).toEqual([ID.overlay]);
    expect(written.brollUrl).toBe("https://example.test/c.mp4");
  });

  test("a motion graphic image the AI generated, deleted, introduced by a stale draft: refused; the guard does not look at provenance", async () => {
    const { store, persistence, scope } = setup(stored("clip-1", doc()));
    store.setLiveLibraryFiles({ visualIds: [], audioIds: [] });
    const stale = doc({ motionGraphics: [{ id: "g1", templateId: "big-number-classic", startSec: 2, endSec: 5, images: { photo: asset(ID.graphicAsset) } }] });
    await expect(persistence.mutateDocument({ ...scope, intent: { kind: "replace", baseRevision: 3, document: stale } }))
      .rejects.toMatchObject({ code: "library_media_missing", details: { graphicIds: ["g1"] } });
  });

  test("a user sound effect another Workspace owns, or a deleted track, is refused naming the layer", async () => {
    const { store, persistence, scope } = setup(stored("clip-1", doc()));
    store.setLiveLibraryFiles({ visualIds: [], audioIds: [] });
    const next = doc({
      music: { blocks: [{ id: "m1", assetId: ID.musicAsset, title: null, startSec: 0, endSec: 5 }], ducking: false },
      sfx: [{ id: "s1", assetId: ID.musicAsset, startSec: 6 }],
    });
    await expect(persistence.mutateDocument({ ...scope, intent: { kind: "set_studio_edits", studioEdits: next.studioEdits } }))
      .rejects.toMatchObject({ code: "library_media_missing", details: { musicBlockIds: ["m1"], sfxIds: ["s1"] } });
  });
});

describe("Reset to original and the library", () => {
  test("an original that used a file since deleted resets, drops the layer, and reports it", async () => {
    const original = doc({ mediaOverlays: [overlay(ID.overlay, ID.overlayAsset), overlay(ID.overlay2, ID.otherAsset, 5)] });
    const { store, persistence, scope } = setup(stored("clip-1", doc({}, { brollUrl: "https://example.test/x.mp4" }), original));
    store.setLiveLibraryFiles({ visualIds: [ID.otherAsset], audioIds: [] });
    const result = await persistence.mutateDocument({ ...scope, intent: { kind: "reset", baseRevision: 3 } });
    expect(result.removedMissingMedia).toBe(1);
    expect(result.document.studioEdits.mediaOverlays.map((item) => item.id)).toEqual([ID.overlay2]);
    const references = libraryMediaReferences(store.inspect("clip-1")!.state.document);
    expect(references.map((reference) => reference.assetId)).toEqual([ID.otherAsset]);
  });

  test("a reset with every file live reports 0 and restores the original as it was", async () => {
    const original = doc({ mediaOverlays: [overlay(ID.overlay, ID.overlayAsset)] });
    const { persistence, scope } = setup(stored("clip-1", doc({}, { brollUrl: "https://example.test/x.mp4" }), original));
    const result = await persistence.mutateDocument({ ...scope, intent: { kind: "reset", baseRevision: 3 } });
    expect(result.removedMissingMedia).toBe(0);
    expect(result.document.studioEdits.mediaOverlays).toHaveLength(1);
  });

  test("an equal original that names a since-deleted file still reaches the guarded commit: the layer is dropped and reported", async () => {
    const { store, persistence, scope } = setup(stored("clip-1", withOverlay, withOverlay));
    store.setLiveLibraryFiles({ visualIds: [], audioIds: [] });
    const result = await persistence.mutateDocument({ ...scope, intent: { kind: "reset", baseRevision: 3 } });
    expect(result.noop).toBe(false);
    expect(result.removedMissingMedia).toBe(1);
    expect(result.document.studioEdits.mediaOverlays).toEqual([]);
    expect(store.libraryGuardCalls()).toEqual([{ visualIds: [ID.overlayAsset], audioIds: [] }]);
    expect(store.inspect("clip-1")!.writeCount).toBe(1);
    expect(store.inspect("clip-1")!.state.document.studioEdits.mediaOverlays).toEqual([]);
  });

  test("with no stored original the document is the implicit original: a dead layer is dropped and reported", async () => {
    const { store, persistence, scope } = setup(stored("clip-1", withOverlay, null));
    store.setLiveLibraryFiles({ visualIds: [], audioIds: [] });
    const result = await persistence.mutateDocument({ ...scope, intent: { kind: "reset", baseRevision: 3 } });
    expect(result.noop).toBe(false);
    expect(result.removedMissingMedia).toBe(1);
    expect(store.inspect("clip-1")!.state.document.studioEdits.mediaOverlays).toEqual([]);
    expect(store.inspect("clip-1")!.state.revision).toBe(4);
  });

  test("an equal original whose files are all live is a no-op decided inside the guarded transaction: no write, revision unchanged, 0 removed", async () => {
    const { store, persistence, scope } = setup(stored("clip-1", withOverlay, withOverlay));
    store.setLiveLibraryFiles({ visualIds: [ID.overlayAsset], audioIds: [] });
    const result = await persistence.mutateDocument({ ...scope, intent: { kind: "reset", baseRevision: 3 } });
    expect(result).toMatchObject({ noop: true, revision: 3, removedMissingMedia: 0 });
    expect(store.libraryGuardCalls()).toHaveLength(1);
    expect(store.inspect("clip-1")!.writeCount).toBe(0);
  });

  test("an original that differs from the document only by a dead layer settles equal: a no-op that reports the layer it dropped", async () => {
    const { store, persistence, scope } = setup(stored("clip-1", doc(), withOverlay));
    store.setLiveLibraryFiles({ visualIds: [], audioIds: [] });
    const result = await persistence.mutateDocument({ ...scope, intent: { kind: "reset", baseRevision: 3 } });
    expect(result).toMatchObject({ noop: true, revision: 3, removedMissingMedia: 1 });
    expect(store.inspect("clip-1")!.writeCount).toBe(0);
  });

  test("an equal-original reset under a stale base revision is a conflict, not a write", async () => {
    const { store, persistence, scope } = setup(stored("clip-1", withOverlay, withOverlay));
    store.setLiveLibraryFiles({ visualIds: [], audioIds: [] });
    await expect(persistence.mutateDocument({ ...scope, intent: { kind: "reset", baseRevision: 2 } })).rejects.toBeInstanceOf(ClipEditorRevisionConflictError);
    expect(store.inspect("clip-1")!.writeCount).toBe(0);
  });

  test("a reset of a document that names no library file issues no guard statement, with or without a stored original", async () => {
    for (const original of [doc(), null]) {
      const { store, persistence, scope } = setup(stored("clip-1", doc(), original));
      const result = await persistence.mutateDocument({ ...scope, intent: { kind: "reset", baseRevision: 3 } });
      expect(result).toMatchObject({ noop: true, removedMissingMedia: 0 });
      expect(store.libraryGuardCalls()).toEqual([]);
    }
  });

  test("a save that is not a reset reports no removed count", async () => {
    const { persistence, scope } = setup(stored("clip-1", doc()));
    const result = await persistence.mutateDocument({ ...scope, intent: { kind: "replace", baseRevision: 3, document: doc({}, { brollUrl: "https://example.test/y.mp4" }) } });
    expect(result).not.toHaveProperty("removedMissingMedia");
  });
});

describe("the bulk save (Apply to all) and the library", () => {
  const clipIds = Array.from({ length: 10 }, (_, index) => `clip-${String(index).padStart(2, "0")}`);
  const states = () => clipIds.map((clipId) => stored(clipId, doc()));
  const commits = (documents: ClipEditorDocumentStoredState[], next: EditorDocument) => documents.map((state) => ({
    scope: { actorUserId: "editor-1", workspaceId: state.workspaceId, projectId: state.projectId, clipId: state.clipId },
    expectedRevision: state.revision,
    nextDocument: next,
    captureOriginal: state.document,
    retirePreview: false,
    expectedPreview: null,
    scores: state.scores,
    cleanupIntents: [],
    library: { owner: OWNER, check: libraryDocumentCheck(state.document, next, "patch_studio_edits")! },
  }));
  const bulkScope = { actorUserId: "editor-1", workspaceId: "workspace-1", projectId: "project-1" };

  test("introducing a deleted file into ten clips is refused once, naming the ten clips, and no clip is written", async () => {
    const seeds = states();
    const store = createInMemoryClipEditorDocumentStore(seeds);
    store.setLiveLibraryFiles({ visualIds: [], audioIds: [] });
    const attempt = store.commitProjectSelection({ scope: bulkScope, expectedRevisions: seeds.map((state) => ({ clipId: state.clipId, revision: 3 })), documents: commits(seeds, withOverlay) });
    await expect(attempt).rejects.toMatchObject({ code: "library_media_missing", details: { clipIds, overlayIds: [ID.overlay] } });
    expect(store.libraryGuardCalls()).toHaveLength(1);
    expect(clipIds.map((clipId) => store.inspect(clipId)!.writeCount)).toEqual(clipIds.map(() => 0));
  });

  test("a live file is written to every clip after one guard over the union", async () => {
    const seeds = states();
    const store = createInMemoryClipEditorDocumentStore(seeds);
    store.setLiveLibraryFiles({ visualIds: [ID.overlayAsset], audioIds: [] });
    const committed = await store.commitProjectSelection({ scope: bulkScope, expectedRevisions: seeds.map((state) => ({ clipId: state.clipId, revision: 3 })), documents: commits(seeds, withOverlay) });
    expect(committed).toBe(true);
    expect(store.libraryGuardCalls()).toEqual([{ visualIds: [ID.overlayAsset], audioIds: [] }]);
    expect(clipIds.every((clipId) => store.inspect(clipId)!.state.document.studioEdits.mediaOverlays.length === 1)).toBe(true);
  });
});

/** The Prisma store over a fake transaction that logs each statement and write in order. */
function prismaFixture(options: { live?: { visual?: string[]; audio?: string[]; fonts?: Array<{ id: string; fingerprint: string; face: unknown }> }; clipRows?: Array<{ id: string; editorRevision: number }>; failShareWith?: string } = {}) {
  const log: string[] = [];
  const text = (first: TemplateStringsArray | Prisma.Sql, rest: unknown[]) =>
    (Array.isArray(first) ? Prisma.sql(first as unknown as TemplateStringsArray, ...rest) : (first as Prisma.Sql)).text;
  const rowFor = (clipId: string, document: EditorDocument) => ({
    ...encodeClipEditorDocumentForStorage(document, { durationSec: 300, wholeSource: false }),
    id: clipId, projectId: "project-1", editorRevision: 4, editorOriginal: null, title: "T", hookText: "H", viralityScore: 70, status: "edited",
    llmModel: "caption-only", previewStorageKey: null, previewStartSec: null, previewDurationSec: null, layoutEvidence: null,
    durationOptimalityScore: 80, tiktokScore: 80, youtubeScore: 70, instagramScore: 75, renders: [],
    project: { workspaceId: "workspace-1", sourceDurationSeconds: 300, sourceProbe: null, sourceStorageKey: "source.mp4" },
  });
  const written = new Map<string, unknown>();
  const tx = {
    $queryRaw: async (first: TemplateStringsArray | Prisma.Sql, ...rest: unknown[]) => {
      const sql = text(first, rest);
      if (sql.includes("pg_advisory_xact_lock_shared")) { log.push("library lock shared"); return [{ locked: false }]; }
      if (sql.includes('FROM "VisualAsset"')) {
        log.push("visual rows FOR SHARE");
        if (options.failShareWith) throw Object.assign(new Error("could not serialize access"), { code: options.failShareWith });
        return (options.live?.visual ?? []).map((id) => ({ id }));
      }
      if (sql.includes('FROM "BrandFont"')) { log.push("font rows FOR SHARE"); return options.live?.fonts ?? []; }
      if (sql.includes('"userId" IS NOT NULL')) { log.push("user audio rows FOR SHARE"); return (options.live?.audio ?? []).map((id) => ({ id })); }
      if (sql.includes('"userId" IS NULL')) { log.push("curated audio check"); return []; }
      if (sql.includes('FROM "Clip"')) {
        log.push("clip rows FOR UPDATE");
        return (options.clipRows ?? []).map((row) => ({ ...row, previewStorageKey: null, previewStartSec: null, previewDurationSec: null }));
      }
      return [];
    },
    project: { count: async () => { log.push("project count"); return 1; } },
    clip: {
      updateMany: async ({ data }: { data: { studioEdits: unknown } }) => { log.push("clip updateMany"); written.set("single", data.studioEdits); return { count: 1 }; },
      update: async ({ where, data }: { where: { id: string }; data: { studioEdits: unknown } }) => { log.push(`clip update ${where.id}`); written.set(where.id, data.studioEdits); return {}; },
      findFirst: async () => { log.push("clip findFirst"); return rowFor("clip-1", doc()); },
      findUniqueOrThrow: async ({ where }: { where: { id: string } }) => rowFor(where.id, doc({ mediaOverlays: [] })),
    },
    clipRender: { deleteMany: async () => { log.push("clipRender deleteMany"); return { count: 0 }; } },
  };
  const client = { $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx) };
  const scope = createDatabaseScope({ createClient: () => ({ client: client as never, dispose: async () => {} }) });
  return { log, written, run: <T>(operation: () => Promise<T>) => withDatabaseScope(scope, operation) };
}

describe("the Prisma store: statement order", () => {
  const current = doc();
  const commitInput = (next: EditorDocument, clipId = "clip-1") => ({
    scope: { actorUserId: "editor-1", workspaceId: "workspace-1", projectId: "project-1", clipId },
    expectedRevision: 3,
    nextDocument: next,
    captureOriginal: null,
    retirePreview: false,
    expectedPreview: null,
    scores: { durationOptimality: 80, tiktok: 80, youtube: 70, instagram: 75 },
    cleanupIntents: [],
    library: { owner: OWNER, check: libraryDocumentCheck(current, next, "replace")! },
  });

  test("a single save: the advisory lock, then the row locks, then the guarded update", async () => {
    const fixture = prismaFixture({ live: { visual: [ID.overlayAsset] } });
    const next = doc({ mediaOverlays: [overlay(ID.overlay, ID.overlayAsset)], music: { blocks: [{ id: "m1", assetId: ID.musicAsset, title: null, startSec: 0, endSec: 5 }], ducking: false } });
    // Music is not live: it is introduced, so the save is refused after its update, which the throw rolls back.
    await expect(fixture.run(() => prismaClipEditorDocumentStore.commit({ ...commitInput(next) }))).rejects.toMatchObject({ code: "library_media_missing", details: { musicBlockIds: ["m1"] } });
    expect(fixture.log).toEqual([
      "library lock shared",
      "visual rows FOR SHARE",
      "user audio rows FOR SHARE",
      "curated audio check",
      "clip updateMany",
    ]);
  });

  test("a single save of live files writes the document after the same statements", async () => {
    const fixture = prismaFixture({ live: { visual: [ID.overlayAsset] } });
    const next = doc({ mediaOverlays: [overlay(ID.overlay, ID.overlayAsset)] });
    const result = await fixture.run(() => prismaClipEditorDocumentStore.commit(commitInput(next)));
    expect(result).not.toBeNull();
    expect(fixture.log).toEqual(["library lock shared", "visual rows FOR SHARE", "clip updateMany", "clipRender deleteMany"]);
  });

  test("a single save that names no library file has no guard statement", async () => {
    const fixture = prismaFixture();
    await fixture.run(() => prismaClipEditorDocumentStore.commit({ ...commitInput(doc()), library: undefined }));
    expect(fixture.log).toEqual(["clip updateMany", "clipRender deleteMany"]);
  });

  test("a reset writes the original without the dead layers, after the guard", async () => {
    const fixture = prismaFixture({ live: { visual: [ID.otherAsset] } });
    const original = doc({ mediaOverlays: [overlay(ID.overlay, ID.overlayAsset), overlay(ID.overlay2, ID.otherAsset, 5)] });
    await fixture.run(() => prismaClipEditorDocumentStore.commit({ ...commitInput(original), library: { owner: OWNER, check: libraryDocumentCheck(current, original, "reset")! } }));
    expect(fixture.log.slice(0, 3)).toEqual(["library lock shared", "visual rows FOR SHARE", "clip updateMany"]);
    const studioEdits = fixture.written.get("single") as { mediaOverlays: Array<{ id: string }> };
    expect(studioEdits.mediaOverlays.map((item) => item.id)).toEqual([ID.overlay2]);
  });

  test("a reset whose settled document equals the stored one writes nothing and returns the stored state", async () => {
    const fixture = prismaFixture({ live: { visual: [] } });
    const original = doc({ mediaOverlays: [overlay(ID.overlay, ID.overlayAsset)] });
    const result = await fixture.run(() => prismaClipEditorDocumentStore.commit({
      ...commitInput(original),
      library: { owner: OWNER, check: libraryDocumentCheck(current, original, "reset")!, unchangedFrom: current },
    }));
    expect(result).not.toBeNull();
    expect(fixture.log).toEqual(["library lock shared", "visual rows FOR SHARE", "clip findFirst"]);
  });

  test("a commit that names library files and has no owner is a wiring error, not a skipped guard", async () => {
    const fixture = prismaFixture();
    const next = doc({ mediaOverlays: [overlay(ID.overlay, ID.overlayAsset)] });
    await expect(fixture.run(() => prismaClipEditorDocumentStore.commit({ ...commitInput(next), library: { owner: null, check: libraryDocumentCheck(current, next, "replace")! } })))
      .rejects.toMatchObject({ code: "persistence_unavailable" });
    expect(fixture.log).toEqual([]);
  });

  const bulkIds = ["clip-a", "clip-b", "clip-c"];
  const bulkInput = (next: EditorDocument) => ({
    scope: { actorUserId: "editor-1", workspaceId: "workspace-1", projectId: "project-1" },
    expectedRevisions: bulkIds.map((clipId) => ({ clipId, revision: 3 })),
    documents: bulkIds.map((clipId) => ({ ...commitInput(next, clipId), library: { owner: OWNER, check: libraryDocumentCheck(current, next, "patch_studio_edits")! } })),
  });
  const bulkRows = bulkIds.map((id) => ({ id, editorRevision: 3 }));

  test("a bulk save: the advisory lock and row locks once, then the clips' FOR UPDATE, then the writes", async () => {
    const fixture = prismaFixture({ live: { visual: [ID.overlayAsset] }, clipRows: bulkRows });
    const committed = await fixture.run(() => prismaClipEditorDocumentStore.commitProjectSelection(bulkInput(doc({ mediaOverlays: [overlay(ID.overlay, ID.overlayAsset)] }))));
    expect(committed).toBe(true);
    expect(fixture.log).toEqual([
      "library lock shared",
      "visual rows FOR SHARE",
      "project count",
      "clip rows FOR UPDATE",
      "clipRender deleteMany",
      "clip update clip-a",
      "clip update clip-b",
      "clip update clip-c",
    ]);
  });

  test("a bulk save that would introduce a deleted file is refused once, naming the clips, before any write", async () => {
    const fixture = prismaFixture({ clipRows: bulkRows });
    await expect(fixture.run(() => prismaClipEditorDocumentStore.commitProjectSelection(bulkInput(doc({ mediaOverlays: [overlay(ID.overlay, ID.overlayAsset)] })))))
      .rejects.toMatchObject({ code: "library_media_missing", details: { clipIds: bulkIds, overlayIds: [ID.overlay] } });
    expect(fixture.log).toEqual(["library lock shared", "visual rows FOR SHARE", "project count", "clip rows FOR UPDATE"]);
  });

  test("a bulk save over a stale plan retries instead of refusing", async () => {
    const fixture = prismaFixture({ clipRows: bulkRows.map((row) => ({ ...row, editorRevision: 4 })) });
    const committed = await fixture.run(() => prismaClipEditorDocumentStore.commitProjectSelection(bulkInput(doc({ mediaOverlays: [overlay(ID.overlay, ID.overlayAsset)] }))));
    expect(committed).toBe(false);
    expect(fixture.log).not.toContain("clip update clip-a");
  });

  test("a bulk save whose raw lock PostgreSQL aborts with 40001 asks the caller to re-plan", async () => {
    const fixture = prismaFixture({ clipRows: bulkRows, failShareWith: "40001" });
    const committed = await fixture.run(() => prismaClipEditorDocumentStore.commitProjectSelection(bulkInput(doc({ mediaOverlays: [overlay(ID.overlay, ID.overlayAsset)] }))));
    expect(committed).toBe(false);
  });

  test("a bulk save that names no library file has no guard statement", async () => {
    const fixture = prismaFixture({ clipRows: bulkRows });
    const input = bulkInput(doc());
    const committed = await fixture.run(() => prismaClipEditorDocumentStore.commitProjectSelection({
      ...input,
      documents: input.documents.map((document) => ({ ...document, library: undefined })),
    }));
    expect(committed).toBe(true);
    expect(fixture.log.slice(0, 2)).toEqual(["project count", "clip rows FOR UPDATE"]);
  });
});

describe("a lost revision", () => {
  test("is a conflict under an explicit base revision, not a library refusal", async () => {
    const { store, persistence, scope } = setup(stored("clip-1", doc()));
    store.setLiveLibraryFiles({ visualIds: [], audioIds: [] });
    store.mutateStored("clip-1", (state) => { state.revision = 9; });
    await expect(persistence.mutateDocument({ ...scope, intent: { kind: "replace", baseRevision: 3, document: withOverlay } }))
      .rejects.toBeInstanceOf(ClipEditorRevisionConflictError);
  });
});

describe("the reference check before the commit: shape and plan, not liveness", () => {
  const OWNER_ID = "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
  const actorFor = (pricingTier: string): BrandActorScope => ({
    actorUserId: OWNER_ID, workspaceId: "workspace-1", workspaceOwnerUserId: OWNER_ID, role: "owner", status: "active", pricingTier, isPersonalWorkspace: true,
  });
  const USER_TRACK = "50000000-0000-4000-8000-000000000001";
  const CURATED_TRACK = "50000000-0000-4000-8000-000000000002";
  const FOREIGN_TRACK = "50000000-0000-4000-8000-000000000003";

  function checkFor(pricingTier: string) {
    const calls: string[] = [];
    const visualAssets = new VisualAssetService();
    const audioRows = [
      { id: USER_TRACK, workspaceId: "workspace-1", userId: OWNER_ID },
      { id: CURATED_TRACK, workspaceId: null, userId: null },
      { id: FOREIGN_TRACK, workspaceId: "someone-else", userId: "someone-else" },
    ];
    Object.assign(visualAssets as unknown as Record<string, unknown>, {
      requirePrisma: () => ({
        visualAsset: {
          findFirst: async () => ({ id: ID.overlayAsset }),
          findMany: async () => [{ id: ID.graphicAsset, kind: "image", fingerprint, durationSec: null, contentType: "image/png" }],
        },
        audioAsset: { findFirst: async (args: { where: { id: { in: string[] }; workspaceId: string } }) =>
          audioRows.find((row) => args.where.id.in.includes(row.id) && row.workspaceId === args.where.workspaceId && row.userId !== null) ?? null },
      }),
    });
    const overlays = createMediaOverlayReferences({
      prisma: () => ({ visualAsset: { findMany: async () => [{ id: ID.overlayAsset, kind: "image", fingerprint, durationSec: null }] } }) as never,
      storage: { head: async () => null, accessUrl: async () => "" },
    });
    const check = introducedReferenceCheck({
      requireActor: async () => { calls.push("actor"); return actorFor(pricingTier); },
      visualAssets,
      overlays,
    });
    return { check, calls };
  }
  const run = (pricingTier: string, current: EditorDocument, next: EditorDocument, intentKind = "replace") =>
    checkFor(pricingTier).check({ actorUserId: OWNER_ID, workspaceId: "workspace-1" }, current, next, intentKind);
  const music = (assetId: string, id = "m1", startSec = 0, volume = 35) => ({ blocks: [{ id, assetId, title: null, startSec, endSec: startSec + 4, volume }], ducking: false });

  test("a change that introduces nothing needs no actor lookup", async () => {
    const { check, calls } = checkFor("creator");
    await check({ actorUserId: OWNER_ID, workspaceId: "workspace-1" }, doc(), doc({}, { brollUrl: "https://example.test/z.mp4" }), "replace");
    expect(calls).toEqual([]);
  });

  test("Creator: adding an overlay gives the plan refusal; moving, rotating or cropping an existing one is saved", async () => {
    await expect(run("creator", doc(), withOverlay)).rejects.toMatchObject({ code: "plan_feature_required", details: { feature: "brand.customFonts" } });
    const adjusted = doc({ mediaOverlays: [{ ...overlay(ID.overlay, ID.overlayAsset), centerXPct: 10, rotationDeg: 20, crop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 } }] });
    await expect(run("creator", withOverlay, adjusted)).resolves.toBeUndefined();
    await expect(run("pro", doc(), withOverlay)).resolves.toBeUndefined();
  });

  test("Creator and Free: a user track, a user sound effect, a swapped track and a duplicated block are refused; a kept block moves freely; curated music saves", async () => {
    for (const plan of ["creator", "free"]) {
      await expect(run(plan, doc(), doc({ music: music(USER_TRACK) }))).rejects.toMatchObject({ code: "plan_feature_required" });
      await expect(run(plan, doc(), doc({ sfx: [{ id: "s1", assetId: USER_TRACK, startSec: 2 }] }))).rejects.toMatchObject({ code: "plan_feature_required" });
      await expect(run(plan, doc({ music: music(CURATED_TRACK) }), doc({ music: music(USER_TRACK) }))).rejects.toMatchObject({ code: "plan_feature_required" });
      const held = doc({ music: music(USER_TRACK) });
      const duplicated = doc({ music: { blocks: [...music(USER_TRACK).blocks, { ...music(USER_TRACK, "m2", 6).blocks[0]! }], ducking: false } });
      await expect(run(plan, held, duplicated)).rejects.toMatchObject({ code: "plan_feature_required" });
      await expect(run(plan, held, doc({ music: music(USER_TRACK, "m1", 3, 80) }))).resolves.toBeUndefined();
      await expect(run(plan, doc(), doc({ music: music(CURATED_TRACK) }))).resolves.toBeUndefined();
      await expect(run(plan, doc(), doc({ music: music(FOREIGN_TRACK) }))).resolves.toBeUndefined();
    }
    await expect(run("pro", doc(), doc({ music: music(USER_TRACK) }))).resolves.toBeUndefined();
  });

  test("an overlay that is not a valid upload is refused before the plan gate", async () => {
    const generated = doc({ mediaOverlays: [overlay(ID.overlay, ID.otherAsset)] });
    await expect(run("pro", doc(), generated)).rejects.toMatchObject({ code: "media_overlay_asset_invalid", details: { overlayIds: [ID.overlay] } });
  });

  describe("a kept overlay whose file was deleted (production wiring, store honouring deletedAt)", () => {
    const VIDEO_ASSET = "a1000000-0000-4000-8000-000000000009";
    function wired(stored0: EditorDocument) {
      const rows = [
        { id: ID.overlayAsset, kind: "image", fingerprint, durationSec: null, deletedAt: new Date() },
        { id: VIDEO_ASSET, kind: "video", fingerprint, durationSec: 10, deletedAt: new Date() },
      ];
      const overlays = createMediaOverlayReferences({
        prisma: () => ({
          visualAsset: {
            findMany: async (args: { where: { id: { in: string[] }; deletedAt?: null } }) =>
              rows.filter((row) => args.where.id.in.includes(row.id) && (args.where.deletedAt === null ? row.deletedAt === null : true)),
          },
        }) as never,
        storage: { head: async () => null, accessUrl: async () => "" },
      });
      const store = createInMemoryClipEditorDocumentStore([stored("clip-1", stored0)]);
      store.setLiveLibraryFiles({ visualIds: [], audioIds: [] });
      const persistence = createClipEditorDocumentPersistence({
        authorize: async () => BUSINESS,
        store,
        assertIntroducedReferences: introducedReferenceCheck({
          requireActor: async () => actorFor("business"),
          visualAssets: new VisualAssetService(),
          overlays,
        }),
      });
      return { store, persistence, scope: scopeOf(stored("clip-1", stored0)) };
    }
    const videoOverlay = (endSec: number) => ({ id: ID.overlay2, asset: asset(VIDEO_ASSET), startSec: 1, endSec, sourceStartSec: 0 });

    test("a timeline move is saved", async () => {
      const { store, persistence, scope } = wired(withOverlay);
      const moved = doc({ mediaOverlays: [overlay(ID.overlay, ID.overlayAsset, 2)] });
      await persistence.mutateDocument({ ...scope, intent: { kind: "replace", baseRevision: 3, document: moved } });
      expect(store.inspect("clip-1")!.state.document.studioEdits.mediaOverlays[0]).toMatchObject({ startSec: 2, endSec: 4 });
    });

    test("a shortening trim, of a still and of a video, is saved", async () => {
      const { store, persistence, scope } = wired(doc({ mediaOverlays: [overlay(ID.overlay, ID.overlayAsset), videoOverlay(7)] }));
      const trimmed = doc({ mediaOverlays: [{ ...overlay(ID.overlay, ID.overlayAsset), endSec: 2 }, videoOverlay(4)] });
      await persistence.mutateDocument({ ...scope, intent: { kind: "replace", baseRevision: 3, document: trimmed } });
      expect(store.inspect("clip-1")!.state.document.studioEdits.mediaOverlays.map((item) => item.endSec)).toEqual([2, 4]);
    });

    test("a retimed video that would play past its source is still refused as invalid, deleted or not", async () => {
      const { persistence, scope } = wired(doc({ mediaOverlays: [videoOverlay(7)] }));
      await expect(persistence.mutateDocument({ ...scope, intent: { kind: "replace", baseRevision: 3, document: doc({ mediaOverlays: [videoOverlay(20)] }) } }))
        .rejects.toMatchObject({ code: "media_overlay_asset_invalid", details: { overlayIds: [ID.overlay2] } });
    });

    test("introducing a deleted file passes the shape check and is refused by the commit guard", async () => {
      const { store, persistence, scope } = wired(doc());
      await expect(persistence.mutateDocument({ ...scope, intent: { kind: "replace", baseRevision: 3, document: withOverlay } }))
        .rejects.toMatchObject({ code: "library_media_missing", details: { overlayIds: [ID.overlay] } });
      expect(store.inspect("clip-1")!.writeCount).toBe(0);
    });
  });

  test("a reset skips both: it only restores what the document had", async () => {
    const { check, calls } = checkFor("free");
    await check({ actorUserId: OWNER_ID, workspaceId: "workspace-1" }, doc(), doc({ mediaOverlays: [overlay(ID.overlay, ID.otherAsset)], music: music(USER_TRACK) }), "reset");
    expect(calls).toEqual([]);
  });
});

describe("brand fonts a save introduces (Sol wave 6 finding 4)", () => {
  const FONT = "f1000000-0000-4000-8000-000000000001";
  const OTHER_FONT = "f1000000-0000-4000-8000-000000000002";
  const print = "a".repeat(64);
  const face = { name: "Brand Sans", file: "", assName: "Brand Sans", weight: 400, style: "normal", ascent: 0.9, descent: 0.2, capHeight: 0.7 };
  const fontRef = (id: string) => ({ kind: "brand_font" as const, id, fingerprint: print });
  const withCaptionFont = (id: string | null) => doc({}, { captionPreset: { ...DEFAULT_CAPTION_PRESET, fontAsset: id ? fontRef(id) : null } });
  const withTitleFont = (id: string, caption: string | null = null) =>
    doc({ textLayers: [{ id: "t1", role: "title", text: "Hello", style: { fontAsset: fontRef(id) } }] }, { captionPreset: { ...DEFAULT_CAPTION_PRESET, fontAsset: caption ? fontRef(caption) : null } });
  const PRO = { pricingTier: "pro", libraryOwner: OWNER };
  const proActor: BrandActorScope = {
    actorUserId: "editor-1", workspaceId: "workspace-1", workspaceOwnerUserId: "editor-1", role: "owner", status: "active", pricingTier: "pro", isPersonalWorkspace: true,
  };

  /** The real reference check (plan gate) and the in-memory store's commit guard, as the Studio's save runs them. */
  function wired(current: EditorDocument) {
    const state = stored("clip-1", current);
    const store = createInMemoryClipEditorDocumentStore([state]);
    const persistence = createClipEditorDocumentPersistence({
      authorize: async () => PRO,
      store,
      assertIntroducedReferences: introducedReferenceCheck({
        requireActor: async () => proActor,
        visualAssets: new VisualAssetService(),
        overlays: createMediaOverlayReferences({ prisma: () => ({}) as never, storage: { head: async () => null, accessUrl: async () => "" } }),
      }),
    });
    return { store, persistence, scope: scopeOf(state) };
  }

  test("a caption font deleted while its menu was open (after the plan read, before the commit) is refused, and nothing is written", async () => {
    const { store, persistence, scope } = wired(doc());
    store.interleaveBeforeNextCommit(() => store.setLiveLibraryFiles({ visualIds: [], audioIds: [], fonts: [] }));
    await expect(persistence.mutateDocument({ ...scope, intent: { kind: "replace", baseRevision: 3, document: withCaptionFont(FONT) } }))
      .rejects.toMatchObject({ code: "library_font_missing", kind: "unprocessable", details: { captionFont: true, textLayerIds: [] } });
    expect(store.libraryGuardCalls()).toEqual([{ visualIds: [], audioIds: [], fontKeys: [libraryFontKey(fontRef(FONT))] }]);
    expect(store.inspect("clip-1")!.writeCount).toBe(0);
  });

  test("on Pro, a live font of the owner with its fingerprint saves after one guard", async () => {
    const { store, persistence, scope } = wired(doc());
    store.setLiveLibraryFiles({ visualIds: [], audioIds: [], fonts: [fontRef(FONT)] });
    await persistence.mutateDocument({ ...scope, intent: { kind: "replace", baseRevision: 3, document: withTitleFont(FONT) } });
    expect(store.inspect("clip-1")!.state.document.studioEdits.textLayers[0]!.style.fontAsset?.id).toBe(FONT);
    expect(store.libraryGuardCalls()).toHaveLength(1);
  });

  test("a Text Layer font of another owner (not among the live rows) is refused naming the layer", async () => {
    const { store, persistence, scope } = wired(doc());
    store.setLiveLibraryFiles({ visualIds: [], audioIds: [], fonts: [fontRef(FONT)] });
    await expect(persistence.mutateDocument({ ...scope, intent: { kind: "replace", baseRevision: 3, document: withTitleFont(OTHER_FONT) } }))
      .rejects.toMatchObject({ code: "library_font_missing", details: { captionFont: false, textLayerIds: ["t1"] } });
    expect(store.inspect("clip-1")!.writeCount).toBe(0);
  });

  test("a clip that already holds a deleted font keeps saving other edits, and the font stays", async () => {
    const { store, persistence, scope } = wired(withTitleFont(FONT, FONT));
    store.setLiveLibraryFiles({ visualIds: [], audioIds: [], fonts: [] });
    const edited = doc(
      { textLayers: [{ id: "t1", role: "title", text: "Hello again", style: { fontAsset: fontRef(FONT) } }] },
      { captionPreset: { ...DEFAULT_CAPTION_PRESET, fontAsset: fontRef(FONT) }, brollUrl: "https://example.test/f.mp4" },
    );
    await persistence.mutateDocument({ ...scope, intent: { kind: "replace", baseRevision: 3, document: edited } });
    const written = store.inspect("clip-1")!.state.document;
    expect(written.captionPreset.fontAsset?.id).toBe(FONT);
    expect(written.studioEdits.textLayers[0]!.text).toBe("Hello again");
    expect(store.libraryGuardCalls()).toEqual([]);
  });

  test("the Prisma store asks for the introduced font after the shared lock and before the guarded update", async () => {
    const next = withCaptionFont(FONT);
    const input = {
      scope: { actorUserId: "editor-1", workspaceId: "workspace-1", projectId: "project-1", clipId: "clip-1" },
      expectedRevision: 3, nextDocument: next, captureOriginal: null, retirePreview: false, expectedPreview: null,
      scores: { durationOptimality: 80, tiktok: 80, youtube: 70, instagram: 75 }, cleanupIntents: [],
      library: { owner: OWNER, check: libraryDocumentCheck(doc(), next, "replace")! },
    };
    const refused = prismaFixture({ live: { fonts: [] } });
    await expect(refused.run(() => prismaClipEditorDocumentStore.commit(input))).rejects.toMatchObject({ code: "library_font_missing" });
    expect(refused.log).toEqual(["library lock shared", "font rows FOR SHARE", "clip updateMany"]);
    const saved = prismaFixture({ live: { fonts: [{ id: FONT, fingerprint: print, face }] } });
    expect(await saved.run(() => prismaClipEditorDocumentStore.commit(input))).not.toBeNull();
    expect(saved.log).toEqual(["library lock shared", "font rows FOR SHARE", "clip updateMany", "clipRender deleteMany"]);
  });

  test("Apply to all with a deleted caption font: one refusal names every clip, before any write", async () => {
    const bulkIds = ["clip-a", "clip-b"];
    const next = withCaptionFont(FONT);
    const fixture = prismaFixture({ live: { fonts: [] }, clipRows: bulkIds.map((id) => ({ id, editorRevision: 3 })) });
    const documents = bulkIds.map((clipId) => ({
      scope: { actorUserId: "editor-1", workspaceId: "workspace-1", projectId: "project-1", clipId },
      expectedRevision: 3, nextDocument: next, captureOriginal: null, retirePreview: false, expectedPreview: null,
      scores: { durationOptimality: 80, tiktok: 80, youtube: 70, instagram: 75 }, cleanupIntents: [],
      library: { owner: OWNER, check: libraryDocumentCheck(doc(), next, "patch_caption_preset")! },
    }));
    await expect(fixture.run(() => prismaClipEditorDocumentStore.commitProjectSelection({
      scope: { actorUserId: "editor-1", workspaceId: "workspace-1", projectId: "project-1" },
      expectedRevisions: bulkIds.map((clipId) => ({ clipId, revision: 3 })),
      documents,
    }))).rejects.toMatchObject({ code: "library_font_missing", details: { captionFont: true, clipIds: bulkIds } });
    expect(fixture.log).toEqual(["library lock shared", "font rows FOR SHARE", "project count", "clip rows FOR UPDATE"]);
  });
});
