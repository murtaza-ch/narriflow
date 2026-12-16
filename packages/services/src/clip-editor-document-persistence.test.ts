import { describe, expect, test } from "bun:test";
import { createDatabaseScope, withDatabaseScope } from "@narriflow/db/client";
import {
  DEFAULT_CAPTION_PRESET,
  DEFAULT_TITLE_STYLE,
  STUDIO_EDIT_LIMITS,
  editorDocumentSchema,
  studioEditsSchema,
  studioTextLayerSchema,
  type TextLayerTitlePatch,
  type EditorDocument,
  type TranscriptUtterance,
} from "@narriflow/validators";
import {
  ClipEditorDocumentPersistenceError,
  ClipEditorRevisionConflictError,
  createClipEditorDocumentPersistence,
  createInMemoryClipEditorDocumentStore,
  decodeClipEditorDocumentFromStorage,
  decodeFrozenClipEditorDocument,
  encodeClipEditorDocumentForStorage,
  prismaClipEditorDocumentStore,
  type ClipEditorDocumentDiagnostics,
  type ClipEditorDocumentSeed,
  type ClipEditorDocumentStore,
  type ClipEditorDocumentStoredState,
} from "./clip-editor-document-persistence";

const BUSINESS = { pricingTier: "business" };

function utterance(text: string, startSec = 10): TranscriptUtterance {
  const words = text.split(" ");
  return {
    index: 0,
    speaker: 0,
    speakerLabel: "Speaker A",
    startSec,
    endSec: startSec + words.length * 0.5,
    text,
    confidence: null,
    words: words.map((word, index) => ({
      word,
      startSec: startSec + index * 0.5,
      endSec: startSec + (index + 1) * 0.5,
      confidence: null,
    })),
  };
}

function document(overrides: Partial<EditorDocument> = {}): EditorDocument {
  return editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 10,
    clipEndSec: 30,
    captionPreset: DEFAULT_CAPTION_PRESET,
    transcriptSlice: [utterance("one two three four")],
    studioEdits: studioEditsSchema.parse(undefined),
    brollUrl: null,
    deletedRanges: [],
    ...overrides,
  });
}

function stored(overrides: Partial<ClipEditorDocumentSeed> = {}) {
  return {
    workspaceId: "workspace-1",
    projectId: "project-1",
    clipId: "clip-1",
    revision: 3,
    document: document(),
    original: null,
    title: "One two three",
    hookText: "Hook words here",
    sourceDurationSec: 300,
    wholeSource: false,
    llmModel: "caption-only",
    sourceAudioOnly: false,
    sourceStorageKey: "projects/project-1/source.mp4",
    sourceTranscript: [utterance("one two three four five six", 10)],
    viralityScore: 70,
    status: "detected" as const,
    preview: {
      storageKey: "projects/project-1/clips/clip-1/preview.mp4",
      startSec: 6,
      durationSec: 28,
    },
    evidence: { layout: { version: 1 } },
    scores: { durationOptimality: 80, tiktok: 80, youtube: 70, instagram: 75 },
    mutableRenders: [{ id: "render-1", storageKey: "projects/project-1/renders/current.mp4" }],
    ...overrides,
  } satisfies ClipEditorDocumentSeed;
}

function actorScope(state: ClipEditorDocumentStoredState) {
  return {
    actorUserId: "editor-1",
    workspaceId: state.workspaceId,
  };
}

function setup(state = stored()) {
  const store = createInMemoryClipEditorDocumentStore([state]);
  const persistence = createClipEditorDocumentPersistence({ authorize: async () => BUSINESS, store });
  const scope = {
    ...actorScope(state),
    projectId: state.projectId,
    clipId: state.clipId,
  };
  return { persistence, scope, store };
}

describe("Clip Editor Document Persistence", () => {
  test("an admitted non-owner editor reads and saves within the Workspace", async () => {
    const state = stored();
    const store = createInMemoryClipEditorDocumentStore([state]);
    const admissions: unknown[] = [];
    const persistence = createClipEditorDocumentPersistence({
      store,
      authorize: async (scope, capability) => { admissions.push({ scope, capability }); return BUSINESS; },
    });
    const scope = { actorUserId: "editor-member", workspaceId: state.workspaceId, projectId: state.projectId, clipId: state.clipId };
    const current = await persistence.readDocument(scope);
    await persistence.mutateDocument({ ...scope, intent: { kind: "replace", baseRevision: current.revision, document: { ...current.document, brollUrl: "https://example.test/editor.mp4" } } });
    expect(admissions).toEqual([{ scope, capability: "content.view" }, { scope: expect.objectContaining(scope), capability: "content.edit" }]);
    expect((await store.read(scope))!.revision).toBe(state.revision + 1);
  });

  test("a denied actor cannot reach storage and an admitted actor cannot cross Workspaces", async () => {
    const state = stored();
    const store = createInMemoryClipEditorDocumentStore([state]);
    let reads = 0;
    const persistence = createClipEditorDocumentPersistence({
      store: { ...store, read: async (scope) => { reads += 1; return store.read(scope); } },
      authorize: async (scope) => { if (scope.actorUserId === "denied") throw new Error("workspace_access_denied"); return BUSINESS; },
    });
    const scope = { actorUserId: "denied", workspaceId: state.workspaceId, projectId: state.projectId, clipId: state.clipId };
    await expect(persistence.readDocument(scope)).rejects.toThrow("workspace_access_denied");
    expect(reads).toBe(0);
    await expect(persistence.mutateDocument({ ...scope, intent: { kind: "replace", baseRevision: state.revision, document: state.document } })).rejects.toThrow("workspace_access_denied");
    expect(reads).toBe(0);
    await expect(persistence.readDocument({ ...scope, actorUserId: "editor", workspaceId: "different-workspace" })).rejects.toMatchObject({ code: "clip_not_found" });
    expect((await store.read({ ...scope, actorUserId: "editor" }))!.revision).toBe(state.revision);
  });

  test("the storage codec round-trips canonical creation values and owns null defaults", () => {
    const encoded = encodeClipEditorDocumentForStorage(document(), { durationSec: 300, wholeSource: false });
    expect(
      decodeClipEditorDocumentFromStorage(
        {
          ...encoded,
          captionPreset: null,
          studioEdits: null,
          deletedRanges: null,
        },
        { durationSec: 300, wholeSource: false },
      ),
    ).toEqual(document());
  });

  test("a stored Text Layer of the old flat shape decodes in the default style and round-trips", () => {
    const encoded = encodeClipEditorDocumentForStorage(document(), { durationSec: 300, wholeSource: false });
    const oldLayer = {
      id: "title", text: "Don't miss: 50% off", startSec: 0.3, endSec: 3.2, positionX: 50, positionY: 22,
      fontName: "Montserrat", fontSize: 64, color: "#FFFFFF", backgroundColor: "#000000", backgroundOpacity: 0.5,
      bold: true, outlineColor: "#000000", outlineWidth: 3,
    };
    const decoded = decodeClipEditorDocumentFromStorage(
      { ...encoded, studioEdits: { ...(encoded.studioEdits as object), textLayers: [oldLayer] } },
      { durationSec: 300, wholeSource: false },
    );
    const layer = decoded.studioEdits.textLayers[0]!;
    expect(layer).toMatchObject({ id: "title", role: "body", text: oldLayer.text, startSec: 0.3, endSec: 3.2, positionY: 22, widthPct: 86 });
    expect(layer.style).toEqual(studioEditsSchema.parse({ textLayers: [{ id: "x", text: "x" }] }).textLayers[0]!.style);
    const again = encodeClipEditorDocumentForStorage(decoded, { durationSec: 300, wholeSource: false });
    expect(decodeClipEditorDocumentFromStorage(again, { durationSec: 300, wholeSource: false })).toEqual(decoded);
  });

  test("a whole-source clip runs to the exact end of its source, not the rounded second", () => {
    const whole = (endSec: number) => document({ clipStartSec: 0, clipEndSec: endSec, transcriptSlice: [] });
    // An 8.4 second source is stored as 8 seconds; its probe says 8.4, and the clip keeps all of it.
    const encoded = encodeClipEditorDocumentForStorage(whole(8.4), { durationSec: 8.4, wholeSource: true });
    expect(encoded).toMatchObject({ startSec: 0, endSec: 8.4, wholeSource: true });
    expect(decodeClipEditorDocumentFromStorage(encoded, { durationSec: 8.4, wholeSource: true }).clipEndSec).toBe(8.4);
    // The rounded duration is no edge for it: this is the 0.4 s the clip used to lose.
    expect(() => encodeClipEditorDocumentForStorage(whole(8.4), { durationSec: 8, wholeSource: true })).toThrow(
      expect.objectContaining({ code: "editor_boundaries_invalid" }),
    );
  });

  test("a 180.4 second source is a 3 minute source: its whole-source clip is valid, and 180.5 is not", () => {
    const whole = (endSec: number) => document({ clipStartSec: 0, clipEndSec: endSec, transcriptSlice: [] });
    expect(encodeClipEditorDocumentForStorage(whole(180.4), { durationSec: 180.4, wholeSource: true }).endSec).toBe(180.4);
    expect(() => encodeClipEditorDocumentForStorage(whole(180.5), { durationSec: 180.5, wholeSource: true })).toThrow(
      expect.objectContaining({ code: "editor_boundaries_invalid" }),
    );
  });

  test("a detected clip may run to 900 seconds, with no rounding slack", () => {
    const source = { durationSec: 1000, wholeSource: false };
    const detected = (endSec: number) => document({ clipStartSec: 0, clipEndSec: endSec, transcriptSlice: [] });
    for (const endSec of [150, 180, 900]) {
      const encoded = encodeClipEditorDocumentForStorage(detected(endSec), source);
      expect(encoded).toMatchObject({ startSec: 0, endSec });
      expect(decodeClipEditorDocumentFromStorage(encoded, source)).toEqual(detected(endSec));
    }
    expect(() => encodeClipEditorDocumentForStorage(detected(900.4), source)).toThrow(
      expect.objectContaining({ code: "editor_boundaries_invalid" }),
    );
  });

  test("a boundary save never grows a clip past its family's ceiling: three minutes for a short or whole-source clip", async () => {
    // One sentence of 400 words, one a second, so every save wants to grow to its end.
    const words = Array.from({ length: 400 }, (_, i) => ({ ...utterance("w", i).words[0]!, word: "w", startSec: i, endSec: i + 1 }));
    const sourceTranscript = [{ ...utterance("w", 0), text: words.map((word) => word.word).join(" "), startSec: 0, endSec: 400, words }];
    const saved = async (wholeSource: boolean, startSec: number, endSec: number, sourceDurationSec = 400) => {
      const { persistence, scope } = setup(stored({ wholeSource, sourceDurationSec, sourceTranscript, document: document({ clipStartSec: 0, clipEndSec: 60, transcriptSlice: [] }) }));
      const { document: next } = await persistence.mutateDocument({ ...scope, intent: { kind: "set_boundaries", startSec, endSec } });
      return next.clipEndSec - next.clipStartSec;
    };
    expect(await saved(true, 0, 180.4, 180.4)).toBeCloseTo(180, 3);
    expect(await saved(false, 0, 180)).toBeLessThanOrEqual(180);
    expect(await saved(false, 0, 200)).toBeGreaterThan(180);
  });

  test("a boundary save on a 150 second clip keeps 150 seconds", async () => {
    // One word a second, each ending its own sentence.
    const sourceTranscript = Array.from({ length: 200 }, (_, i) => utterance(`w${i}.`, 10 + i));
    const { persistence, scope } = setup(stored({
      document: document({ clipStartSec: 10, clipEndSec: 160 }),
      sourceTranscript,
    }));

    const result = await persistence.mutateDocument({ ...scope, intent: { kind: "set_boundaries", startSec: 20, endSec: 170 } });

    expect(result.document).toMatchObject({ clipStartSec: 20, clipEndSec: 170 });
  });

  test("a frozen snapshot without a wholeSource flag is corrupt, not a detected clip", () => {
    const frozen = encodeClipEditorDocumentForStorage(document({ clipStartSec: 0, clipEndSec: 8.4, transcriptSlice: [] }), { durationSec: 8.4, wholeSource: true });
    expect(decodeFrozenClipEditorDocument(frozen, 8.4).clipEndSec).toBe(8.4);
    const { wholeSource: _omitted, ...narrow } = frozen;
    expect(() => decodeFrozenClipEditorDocument(narrow, 8.4)).toThrow(expect.objectContaining({ code: "corrupt_stored_document" }));
  });

  test("fails closed when storage contains an unknown future document version", () => {
    const encoded = encodeClipEditorDocumentForStorage(document(), { durationSec: 300, wholeSource: false });
    expect(() => decodeClipEditorDocumentFromStorage({ ...encoded, editorDocumentVersion: 99 }, { durationSec: 300, wholeSource: false })).toThrow(
      expect.objectContaining({ code: "unsupported_editor_document_version" }),
    );
  });

  test("canonical no-op performs no write or invalidation", async () => {
    const { persistence, scope, store } = setup();
    const result = await persistence.mutateDocument({
      ...scope,
      intent: { kind: "replace", baseRevision: 3, document: document() },
    });

    expect(result).toMatchObject({ revision: 3, noop: true });
    const snapshot = store.inspect(scope.clipId)!;
    expect(snapshot.writeCount).toBe(0);
    expect(snapshot.state.mutableRenders).toHaveLength(1);
    expect(snapshot.cleanupObligations).toHaveLength(0);
  });

  test("real save captures one immutable original and durably retires mutable renders", async () => {
    const { persistence, scope, store } = setup();
    const next = document({ brollUrl: "https://cdn.example.com/cutaway.mp4" });
    const result = await persistence.mutateDocument({
      ...scope,
      intent: { kind: "replace", baseRevision: 3, document: next },
    });

    expect(result).toMatchObject({ revision: 4, noop: false, document: next });
    const snapshot = store.inspect(scope.clipId)!;
    expect(snapshot.state.original).toEqual(document());
    expect(snapshot.state.mutableRenders).toHaveLength(0);
    expect(snapshot.state.preview.storageKey).not.toBeNull();
    expect(snapshot.state.evidence).toEqual(stored().evidence);
    expect(snapshot.cleanupObligations.map((item) => item.objectKey)).toEqual([
      "projects/project-1/renders/current.mp4",
    ]);
  });

  test("lost successful response is acknowledged, while a different stale save conflicts", async () => {
    const { persistence, scope, store } = setup();
    const next = document({ brollUrl: "https://cdn.example.com/cutaway.mp4" });
    await persistence.mutateDocument({
      ...scope,
      intent: { kind: "replace", baseRevision: 3, document: next },
    });
    const acknowledged = await persistence.mutateDocument({
      ...scope,
      intent: { kind: "replace", baseRevision: 3, document: next },
    });
    expect(acknowledged).toMatchObject({ revision: 4, noop: true });
    expect(store.inspect(scope.clipId)!.writeCount).toBe(1);

    await expect(
      persistence.mutateDocument({
        ...scope,
        intent: { kind: "replace", baseRevision: 3, document: document({ brollUrl: null }) },
      }),
    ).rejects.toBeInstanceOf(ClipEditorRevisionConflictError);
  });

  test("a boundary mutation outside the stored proxy retires it but keeps layout evidence", async () => {
    const { persistence, scope, store } = setup();
    const result = await persistence.mutateDocument({
      ...scope,
      intent: { kind: "set_boundaries", startSec: 12, endSec: 40 },
    });

    expect(result.revision).toBe(4);
    const snapshot = store.inspect(scope.clipId)!;
    expect(snapshot.state.preview.storageKey).toBeNull();
    expect(snapshot.state.evidence).toEqual(stored().evidence);
    expect(snapshot.cleanupObligations.map((item) => item.cleanupClass).sort()).toEqual([
      "mutable_render",
      "preview_peaks",
      "preview_proxy",
    ]);
  });

  test("an unchanged boundary intent preserves corrected words as a semantic no-op", async () => {
    const raw = utterance("one two three four");
    const corrected = structuredClone(raw);
    corrected.words[0]!.word = "ONE";
    corrected.text = "ONE two three four";
    const seed = stored({
      sourceTranscript: [raw],
      document: document({ transcriptSlice: [corrected] }),
    });
    const { persistence, scope, store } = setup(seed);

    const result = await persistence.mutateDocument({
      ...scope,
      intent: { kind: "set_boundaries", startSec: 10, endSec: 30 },
    });

    expect(result).toMatchObject({ revision: 3, noop: true });
    expect(result.document.transcriptSlice[0]?.words[0]?.word).toBe("ONE");
    expect(store.inspect(scope.clipId)?.writeCount).toBe(0);
  });

  test("Reset restores the complete immutable original and repeated Reset is zero-write", async () => {
    const original = document({
      brollUrl: "https://cdn.example.com/original.mp4",
      deletedRanges: [{ startSec: 14, endSec: 15 }],
    });
    const { persistence, scope, store } = setup(stored({ original }));
    const first = await persistence.mutateDocument({
      ...scope,
      intent: { kind: "reset", baseRevision: 3 },
    });
    expect(first).toMatchObject({ revision: 4, document: original, noop: false });
    expect(store.inspect(scope.clipId)!.state.original).toEqual(original);

    const lostResponseRetry = await persistence.mutateDocument({
      ...scope,
      intent: { kind: "reset", baseRevision: 3 },
    });
    expect(lostResponseRetry).toMatchObject({ revision: 4, noop: true });
    expect(store.inspect(scope.clipId)!.writeCount).toBe(1);

    await persistence.mutateDocument({
      ...scope,
      intent: {
        kind: "replace",
        baseRevision: 4,
        document: document({ brollUrl: null }),
      },
    });
    await expect(
      persistence.mutateDocument({
        ...scope,
        intent: { kind: "reset", baseRevision: 4 },
      }),
    ).rejects.toMatchObject({ details: { currentRevision: 5 } });
  });

  test("transcript intent applies to the latest document without moving boundaries", async () => {
    const { persistence, scope, store } = setup();
    await persistence.mutateDocument({
      ...scope,
      intent: {
        kind: "replace",
        baseRevision: 3,
        document: document({ brollUrl: "https://cdn.example.com/new.mp4" }),
      },
    });
    const result = await persistence.mutateDocument({
      ...scope,
      intent: {
        kind: "set_transcript",
        transcriptSlice: [utterance("replacement words", 9.5)],
      },
    });

    expect(result.revision).toBe(5);
    expect(result.document.brollUrl).toBe("https://cdn.example.com/new.mp4");
    expect(result.document.clipStartSec).toBe(10);
    expect(result.document.clipEndSec).toBe(30);
    expect(result.document.transcriptSlice[0]?.startSec).toBeGreaterThanOrEqual(10);
    expect(store.inspect(scope.clipId)!.state.preview.storageKey).not.toBeNull();
    expect(store.inspect(scope.clipId)!.state.evidence).toEqual(stored().evidence);
    expect(store.inspect(scope.clipId)!.state.scores).toEqual(stored().scores);
  });

  test("caption preset intent applies to the latest document and retires only mutable renders", async () => {
    const { persistence, scope, store } = setup();
    const captionPreset = {
      ...DEFAULT_CAPTION_PRESET,
      fontName: "Bebas Neue",
      primaryColor: "#123456",
    };

    const result = await persistence.mutateDocument({
      ...scope,
      intent: { kind: "set_caption_preset", captionPreset },
    });

    expect(result).toMatchObject({
      revision: 4,
      noop: false,
      document: { captionPreset },
    });
    expect(store.inspect(scope.clipId)).toMatchObject({
      writeCount: 1,
      state: {
        original: document(),
        status: "edited",
        preview: stored().preview,
        evidence: stored().evidence,
        scores: stored().scores,
        mutableRenders: [],
      },
      cleanupObligations: [
        {
          cleanupClass: "mutable_render",
          objectKey: "projects/project-1/renders/current.mp4",
        },
      ],
    });
  });

  test("null caption intent resolves to the canonical default as a zero-write no-op", async () => {
    const { persistence, scope, store } = setup();

    const result = await persistence.mutateDocument({
      ...scope,
      intent: { kind: "set_caption_preset", captionPreset: null },
    });

    expect(result).toMatchObject({ revision: 3, noop: true });
    expect(result.document.captionPreset).toEqual(DEFAULT_CAPTION_PRESET);
    expect(store.inspect(scope.clipId)).toMatchObject({
      writeCount: 0,
      cleanupObligations: [],
      state: { original: null, mutableRenders: stored().mutableRenders },
    });
  });

  test("B-roll intent uses shared media safety and preserves unrelated document fields", async () => {
    const current = document({
      captionPreset: { ...DEFAULT_CAPTION_PRESET, fontName: "Anton" },
    });
    const { persistence, scope, store } = setup(stored({ document: current }));

    const result = await persistence.mutateDocument({
      ...scope,
      intent: {
        kind: "set_broll_url",
        brollUrl: "https://cdn.example.com/cutaway.mp4",
      },
    });

    expect(result.document).toMatchObject({
      brollUrl: "https://cdn.example.com/cutaway.mp4",
      captionPreset: current.captionPreset,
      studioEdits: current.studioEdits,
    });
    await expect(
      persistence.mutateDocument({
        ...scope,
        intent: {
          kind: "set_broll_url",
          brollUrl: "http://127.0.0.1/private.mp4",
        },
      }),
    ).rejects.toMatchObject({ code: "remote_url_unsafe", kind: "invalid" });
    expect(store.inspect(scope.clipId)?.writeCount).toBe(1);
  });

  test("Studio edits replace only that document field and deep-equivalent retries are no-ops", async () => {
    const { persistence, scope, store } = setup();
    const studioEdits = studioEditsSchema.parse({
      sourceAudio: { volume: 72, muted: false },
    });

    const first = await persistence.mutateDocument({
      ...scope,
      intent: { kind: "set_studio_edits", studioEdits },
    });
    const retry = await persistence.mutateDocument({
      ...scope,
      intent: {
        kind: "set_studio_edits",
        studioEdits: studioEditsSchema.parse(structuredClone(studioEdits)),
      },
    });

    expect(first).toMatchObject({ revision: 4, noop: false });
    expect(first.document).toMatchObject({
      captionPreset: DEFAULT_CAPTION_PRESET,
      brollUrl: null,
      studioEdits,
    });
    expect(retry).toMatchObject({ revision: 4, noop: true });
    expect(store.inspect(scope.clipId)?.writeCount).toBe(1);
  });

  test("project selection applies one grouped layout intent atomically and excludes the open clip", async () => {
    const titlePatch = { style: { ...DEFAULT_TITLE_STYLE, color: "#123456" }, positionX: 50, positionY: 12, widthPct: 86, startSec: 0, endSec: 5 };
    const matchingLayer = studioTextLayerSchema.parse({ id: "title", role: "title", text: "Mine", ...titlePatch });
    const open = stored({ clipId: "clip-open" });
    const matching = stored({
      clipId: "clip-matching",
      document: document({ studioEdits: studioEditsSchema.parse({ textLayers: [matchingLayer] }) }),
    });
    const changedDocument = document({
      brollUrl: "https://cdn.example.com/keep.mp4",
      studioEdits: studioEditsSchema.parse({
        sourceAudio: { volume: 61, muted: false },
      }),
    });
    const changed = stored({ clipId: "clip-changed", document: changedDocument });
    const store = createInMemoryClipEditorDocumentStore([open, matching, changed]);
    const persistence = createClipEditorDocumentPersistence({ authorize: async () => BUSINESS, store });

    const result = await persistence.mutateProjectSelection({
      ...actorScope(open),
      projectId: open.projectId,
      excludeClipId: open.clipId,
      intent: {
        kind: "patch_studio_edits",
        patches: [{ title: titlePatch }],
      },
    });

    expect(result).toEqual({ updated: 1, captionEmojisAdded: 0, captionEmojisStale: 0, title: { restyled: 0, created: 1, skipped: 0 } });
    expect(store.inspect(open.clipId)).toMatchObject({ writeCount: 0 });
    expect(store.inspect(matching.clipId)).toMatchObject({
      writeCount: 0,
      state: { revision: 3, original: null, mutableRenders: matching.mutableRenders },
    });
    expect(store.inspect(changed.clipId)).toMatchObject({
      writeCount: 1,
      state: {
        revision: 4,
        original: changedDocument,
        document: {
          brollUrl: changedDocument.brollUrl,
          captionPreset: changedDocument.captionPreset,
          transcriptSlice: changedDocument.transcriptSlice,
          studioEdits: {
            textLayers: [expect.objectContaining({ role: "title", ...titlePatch })],
            sourceAudio: changedDocument.studioEdits.sourceAudio,
          },
        },
        preview: changed.preview,
        evidence: changed.evidence,
        scores: changed.scores,
        mutableRenders: [],
      },
      cleanupObligations: [
        {
          cleanupClass: "mutable_render",
          objectKey: "projects/project-1/renders/current.mp4",
        },
      ],
    });
  });

  test("project caption selection skips matching targets and changes each other clip once", async () => {
    const captionPreset = {
      ...DEFAULT_CAPTION_PRESET,
      fontName: "Anton",
      primaryColor: "#ABCDEF",
    };
    const matching = stored({
      clipId: "clip-matching",
      document: document({ captionPreset }),
    });
    const changed = stored({ clipId: "clip-changed" });
    const store = createInMemoryClipEditorDocumentStore([matching, changed]);
    const persistence = createClipEditorDocumentPersistence({ authorize: async () => BUSINESS, store });

    await expect(
      persistence.mutateProjectSelection({
        ...actorScope(matching),
        projectId: matching.projectId,
        intent: { kind: "set_caption_preset", captionPreset },
      }),
    ).resolves.toEqual({ updated: 1, captionEmojisAdded: 0, captionEmojisStale: 0 });
    expect(store.inspect(matching.clipId)).toMatchObject({ writeCount: 0 });
    expect(store.inspect(changed.clipId)).toMatchObject({
      writeCount: 1,
      state: { revision: 4, document: { captionPreset }, mutableRenders: [] },
    });
  });

  test("project selection rejects a mismatched Workspace", async () => {
    const state = stored();
    const store = createInMemoryClipEditorDocumentStore([state]);
    const persistence = createClipEditorDocumentPersistence({ authorize: async () => BUSINESS, store });

    await expect(
      persistence.mutateProjectSelection({
        ...actorScope(state),
        workspaceId: "workspace-other",
        projectId: state.projectId,
        intent: {
          kind: "set_caption_preset",
          captionPreset: { ...DEFAULT_CAPTION_PRESET, fontName: "Anton" },
        },
      }),
    ).rejects.toMatchObject({ code: "project_not_found" });
    expect(store.inspect(state.clipId)).toMatchObject({
      writeCount: 0,
      state: { revision: state.revision },
    });
  });

  test("a malformed project target is skipped and counted; the other targets change", async () => {
    const valid = stored({ clipId: "clip-valid" });
    const malformed = stored({ clipId: "clip-malformed" });
    malformed.document = {
      ...malformed.document,
      studioEdits: { textLayers: "bad" },
    } as never;
    const store = createInMemoryClipEditorDocumentStore([valid, malformed]);
    const persistence = createClipEditorDocumentPersistence({ authorize: async () => BUSINESS, store });
    const before = store.inspect(malformed.clipId);

    await expect(
      persistence.mutateProjectSelection({
        ...actorScope(valid),
        projectId: valid.projectId,
        intent: {
          kind: "set_caption_preset",
          captionPreset: { ...DEFAULT_CAPTION_PRESET, fontName: "Anton" },
        },
      }),
    ).resolves.toEqual({ updated: 1, unreadable: 1, captionEmojisAdded: 0, captionEmojisStale: 0 });
    expect(store.inspect(malformed.clipId)).toEqual(before);
    expect(store.inspect(valid.clipId)!.state.document.captionPreset.fontName).toBe("Anton");
  });

  test("project contention exhausts without a partial mutation", async () => {
    const first = stored({ clipId: "clip-first" });
    const second = stored({ clipId: "clip-second" });
    const store = createInMemoryClipEditorDocumentStore([first, second]);
    store.forceContention(3);
    const persistence = createClipEditorDocumentPersistence({ authorize: async () => BUSINESS, store });

    await expect(
      persistence.mutateProjectSelection({
        ...actorScope(first),
        projectId: first.projectId,
        intent: {
          kind: "set_caption_preset",
          captionPreset: { ...DEFAULT_CAPTION_PRESET, fontName: "Anton" },
        },
      }),
    ).rejects.toMatchObject({ code: "retryable_contention" });
    expect(store.inspect(first.clipId)).toMatchObject({ writeCount: 0 });
    expect(store.inspect(second.clipId)).toMatchObject({ writeCount: 0 });
  });

  test("bounded field retries surface typed retryable contention", async () => {
    const { persistence, scope, store } = setup();
    store.forceContention(3);
    await expect(
      persistence.mutateDocument({
        ...scope,
        intent: { kind: "set_transcript", transcriptSlice: [utterance("new words")] },
      }),
    ).rejects.toMatchObject<Partial<ClipEditorDocumentPersistenceError>>({
      code: "retryable_contention",
    });
    expect(store.inspect(scope.clipId)!.writeCount).toBe(0);
  });

  test("Reset without an original is revision guarded and changes nothing", async () => {
    const { persistence, scope, store } = setup();
    const noop = await persistence.mutateDocument({
      ...scope,
      intent: { kind: "reset", baseRevision: 3 },
    });
    expect(noop).toMatchObject({ revision: 3, noop: true });
    await expect(
      persistence.mutateDocument({
        ...scope,
        intent: { kind: "reset", baseRevision: 2 },
      }),
    ).rejects.toMatchObject({ details: { currentRevision: 3 } });
    expect(store.inspect(scope.clipId)).toMatchObject({
      writeCount: 0,
      cleanupObligations: [],
      state: { original: null, revision: 3 },
    });
  });

  test("validation rejects unsafe Reset media and a boundary change after source removal", async () => {
    const unsafeOriginal = document({ brollUrl: "http://127.0.0.1/private.mp4" });
    const unsafe = setup(stored({ original: unsafeOriginal }));
    await expect(
      unsafe.persistence.mutateDocument({
        ...unsafe.scope,
        intent: { kind: "reset", baseRevision: 3 },
      }),
    ).rejects.toMatchObject({ code: "remote_url_unsafe", kind: "invalid" });
    expect(unsafe.store.inspect(unsafe.scope.clipId)!.writeCount).toBe(0);

    const purged = setup(stored({ sourceStorageKey: null }));
    await expect(
      purged.persistence.mutateDocument({
        ...purged.scope,
        intent: { kind: "set_boundaries", startSec: 12, endSec: 32 },
      }),
    ).rejects.toMatchObject({ code: "editor_boundaries_invalid" });
    expect(purged.store.inspect(purged.scope.clipId)!.state.preview.storageKey).not.toBeNull();
  });

  test.each([
    studioEditsSchema.parse({
      music: { blocks: [{ id: "bed", url: "http://127.0.0.1/music.mp3", startSec: 0 }] },
    }),
    studioEditsSchema.parse({
      background: {
        imageUrl: "http://127.0.0.1/background.png",
      },
    }),
  ])("full replacement rejects unsafe Studio media without mutation", async (studioEdits) => {
    const { persistence, scope, store } = setup();
    await expect(
      persistence.mutateDocument({
        ...scope,
        intent: {
          kind: "replace",
          baseRevision: 3,
          document: document({ studioEdits }),
        },
      }),
    ).rejects.toMatchObject({ code: "remote_url_unsafe", kind: "invalid" });
    expect(store.inspect(scope.clipId)!.writeCount).toBe(0);
  });

  test("deleted-range changes retain preview, scores and layout evidence", async () => {
    const { persistence, scope, store } = setup();
    await persistence.mutateDocument({
      ...scope,
      intent: {
        kind: "replace",
        baseRevision: 3,
        document: document({ deletedRanges: [{ startSec: 14, endSec: 15 }] }),
      },
    });
    const snapshot = store.inspect(scope.clipId)!;
    expect(snapshot.state.preview).toEqual(stored().preview);
    expect(snapshot.state.scores).toEqual(stored().scores);
    expect(snapshot.state.evidence).toEqual(stored().evidence);
    expect(snapshot.cleanupObligations.map((item) => item.cleanupClass)).toEqual([
      "mutable_render",
    ]);
  });

  test.each([
    {
      name: "transcript",
      intent: {
        kind: "set_transcript" as const,
        transcriptSlice: [utterance("changed transcript words")],
      },
    },
    {
      name: "caption",
      intent: {
        kind: "set_caption_preset" as const,
        captionPreset: { ...DEFAULT_CAPTION_PRESET, fontName: "Anton" },
      },
    },
    {
      name: "B-roll",
      intent: {
        kind: "set_broll_url" as const,
        brollUrl: "https://cdn.example.com/matrix.mp4",
      },
    },
    {
      name: "Studio visual",
      intent: {
        kind: "set_studio_edits" as const,
        studioEdits: studioEditsSchema.parse({
          background: { scenes: [{ id: "look", aspectRatio: "9:16", startSec: 0, endSec: 2, style: "color", blur: 30, color: "#123456", cornerPct: 0, paddingPct: 0 }] },
        }),
      },
    },
    {
      name: "Studio audio",
      intent: {
        kind: "set_studio_edits" as const,
        studioEdits: studioEditsSchema.parse({
          sourceAudio: { volume: 40, muted: false },
        }),
      },
    },
  ])("$name changes retire renders while retaining window-bound work", async ({ intent }) => {
    const seed = stored();
    const { persistence, scope, store } = setup(seed);

    await persistence.mutateDocument({ ...scope, intent });

    expect(store.inspect(scope.clipId)).toMatchObject({
      state: {
        mutableRenders: [],
        preview: seed.preview,
        evidence: seed.evidence,
        scores: seed.scores,
      },
      cleanupObligations: [{ cleanupClass: "mutable_render" }],
    });
  });

  test("same-window Reset retains eligible preview and evidence", async () => {
    const original = document({ brollUrl: "https://cdn.example.com/original.mp4" });
    const { persistence, scope, store } = setup(stored({ original }));
    await persistence.mutateDocument({
      ...scope,
      intent: { kind: "reset", baseRevision: 3 },
    });
    const snapshot = store.inspect(scope.clipId)!;
    expect(snapshot.state.preview).toEqual(stored().preview);
    expect(snapshot.state.evidence).toEqual(stored().evidence);
    expect(snapshot.state.scores).toEqual(stored().scores);
  });

  test("unknown source duration permits an otherwise valid boundary window", async () => {
    const { persistence, scope } = setup(stored({ sourceDurationSec: null }));
    const result = await persistence.mutateDocument({
      ...scope,
      intent: { kind: "set_boundaries", startSec: 290, endSec: 310 },
    });
    expect(result).toMatchObject({
      revision: 4,
      document: { clipStartSec: 290, clipEndSec: 310 },
    });
  });

  test("the exact maximum boundary duration remains valid", async () => {
    const { persistence, scope } = setup();
    const result = await persistence.mutateDocument({
      ...scope,
      intent: { kind: "set_boundaries", startSec: 10, endSec: 130 },
    });
    expect(result.document).toMatchObject({ clipStartSec: 10, clipEndSec: 130 });
  });

  test("a no-op transcript field intent preserves every dependent record", async () => {
    const seed = stored();
    const { persistence, scope, store } = setup(seed);
    const result = await persistence.mutateDocument({
      ...scope,
      intent: { kind: "set_transcript", transcriptSlice: seed.document.transcriptSlice },
    });
    expect(result).toMatchObject({ revision: 3, noop: true });
    expect(store.inspect(scope.clipId)).toMatchObject({
      writeCount: 0,
      cleanupObligations: [],
      state: {
        original: null,
        mutableRenders: seed.mutableRenders,
        preview: seed.preview,
        evidence: seed.evidence,
        scores: seed.scores,
      },
    });
  });

  test("a no-op field intent rebases when a full save wins before acknowledgement", async () => {
    const seed = stored();
    const backing = createInMemoryClipEditorDocumentStore([seed]);
    const competing = createClipEditorDocumentPersistence({ authorize: async () => BUSINESS, store: backing });
    let raced = false;
    const persistence = createClipEditorDocumentPersistence({ authorize: async () => BUSINESS,
      store: {
        read: (scope) => backing.read(scope),
        commit: (input) => backing.commit(input),
        async confirmRevision(scope, revision) {
          if (!raced) {
            raced = true;
            await competing.mutateDocument({
              ...scope,
              intent: {
                kind: "replace",
                baseRevision: revision,
                document: document({ brollUrl: "https://cdn.example.com/race.mp4" }),
              },
            });
          }
          return backing.confirmRevision(scope, revision);
        },
      },
    });

    const result = await persistence.mutateDocument({
      ...actorScope(seed),
      projectId: seed.projectId,
      clipId: seed.clipId,
      intent: { kind: "set_transcript", transcriptSlice: seed.document.transcriptSlice },
    });

    expect(result).toMatchObject({
      revision: 4,
      noop: true,
      document: { brollUrl: "https://cdn.example.com/race.mp4" },
    });
    expect(backing.inspect(seed.clipId)?.writeCount).toBe(1);
  });

  test("Reset without an original conflicts when a first save wins before acknowledgement", async () => {
    const seed = stored();
    const backing = createInMemoryClipEditorDocumentStore([seed]);
    const competing = createClipEditorDocumentPersistence({ authorize: async () => BUSINESS, store: backing });
    let raced = false;
    const persistence = createClipEditorDocumentPersistence({ authorize: async () => BUSINESS,
      store: {
        read: (scope) => backing.read(scope),
        commit: (input) => backing.commit(input),
        async confirmRevision(scope, revision) {
          if (!raced) {
            raced = true;
            await competing.mutateDocument({
              ...scope,
              intent: {
                kind: "replace",
                baseRevision: revision,
                document: document({ brollUrl: "https://cdn.example.com/race.mp4" }),
              },
            });
          }
          return backing.confirmRevision(scope, revision);
        },
      },
    });

    await expect(
      persistence.mutateDocument({
        ...actorScope(seed),
        projectId: seed.projectId,
        clipId: seed.clipId,
        intent: { kind: "reset", baseRevision: seed.revision },
      }),
    ).rejects.toMatchObject({ details: { currentRevision: 4 } });
    expect(backing.inspect(seed.clipId)).toMatchObject({
      writeCount: 1,
      state: { revision: 4, original: seed.document },
    });
  });

  test("a boundary-changing Reset after source removal preserves current state", async () => {
    const original = document({ clipStartSec: 12, clipEndSec: 32 });
    const seed = stored({ original, sourceStorageKey: null });
    const { persistence, scope, store } = setup(seed);
    await expect(
      persistence.mutateDocument({
        ...scope,
        intent: { kind: "reset", baseRevision: 3 },
      }),
    ).rejects.toMatchObject({ code: "editor_boundaries_invalid" });
    expect(store.inspect(scope.clipId)).toMatchObject({
      writeCount: 0,
      cleanupObligations: [],
      state: { revision: 3, document: seed.document, preview: seed.preview },
    });
  });

  test("frame-unsafe deleted-range slivers are rejected before commit", async () => {
    const { persistence, scope, store } = setup();
    await expect(
      persistence.mutateDocument({
        ...scope,
        intent: {
          kind: "replace",
          baseRevision: 3,
          document: document({ deletedRanges: [{ startSec: 10, endSec: 29.99 }] }),
        },
      }),
    ).rejects.toMatchObject({ code: "editor_document_empty_timeline" });
    expect(store.inspect(scope.clipId)!.writeCount).toBe(0);
  });

  // As plain differences these are 9.999999999999998 and 900.0000000000001 seconds.
  test.each([[6.016, 16.016], [124.005, 1024.005]])("a trim from %p to %p is exactly a limit, so it is saved", async (startSec, endSec) => {
    const { persistence, scope, store } = setup(stored({ sourceDurationSec: 2000 }));
    await persistence.mutateDocument({ ...scope, intent: { kind: "set_boundaries", startSec, endSec } });
    expect(store.inspect(scope.clipId)!.writeCount).toBe(1);
  });

  test.each([
    [-1, 20],
    [20, 10],
    [10, 14],
    [10, 911],
    [290, 310],
  ])("boundary validation rejects %p to %p without mutation", async (startSec, endSec) => {
    const { persistence, scope, store } = setup();
    await expect(
      persistence.mutateDocument({
        ...scope,
        intent: { kind: "set_boundaries", startSec, endSec },
      }),
    ).rejects.toMatchObject({ code: "editor_boundaries_invalid" });
    expect(store.inspect(scope.clipId)!.writeCount).toBe(0);
  });

  test("malformed stored document is a typed corruption outcome", async () => {
    const malformed = stored();
    malformed.document = {
      ...malformed.document,
      studioEdits: { textLayers: "bad" },
    } as never;
    const { persistence, scope } = setup(malformed);
    await expect(persistence.readDocument(scope)).rejects.toMatchObject({
      code: "corrupt_stored_document",
    });
  });

  test("injected commit failure leaves the complete stored state untouched", async () => {
    const seed = stored();
    const backing = createInMemoryClipEditorDocumentStore([seed]);
    const persistence = createClipEditorDocumentPersistence({ authorize: async () => BUSINESS,
      store: {
        read: (scope) => backing.read(scope),
        confirmRevision: (scope, revision) => backing.confirmRevision(scope, revision),
        async commit() {
          throw new Error("injected transaction failure");
        },
      },
    });
    const before = backing.inspect(seed.clipId);
    await expect(
      persistence.mutateDocument({
        ...actorScope(seed),
        projectId: seed.projectId,
        clipId: seed.clipId,
        intent: {
          kind: "replace",
          baseRevision: seed.revision,
          document: document({ brollUrl: "https://cdn.example.com/new.mp4" }),
        },
      }),
    ).rejects.toThrow("injected transaction failure");
    expect(backing.inspect(seed.clipId)).toEqual(before);
  });

  test("mutation diagnostics expose settlement metadata without document or storage contents", async () => {
    const seed = stored();
    const store = createInMemoryClipEditorDocumentStore([seed]);
    const events: Array<Parameters<ClipEditorDocumentDiagnostics["record"]>[0]> = [];
    const persistence = createClipEditorDocumentPersistence({ authorize: async () => BUSINESS,
      store,
      diagnostics: { record: (event) => events.push(event) },
      now: () => new Date("2026-08-29T00:00:00.000Z"),
    });

    await persistence.mutateDocument({
      ...actorScope(seed),
      projectId: seed.projectId,
      clipId: seed.clipId,
      intent: {
        kind: "set_broll_url",
        brollUrl: "https://cdn.example.com/private-object-key.mp4",
      },
    });

    expect(events).toEqual([
      {
        actorUserId: "editor-1",
        projectId: seed.projectId,
        clipId: seed.clipId,
        mutationKind: "set_broll_url",
        attempt: 1,
        baseRevision: null,
        resultingRevision: 4,
        noop: false,
        invalidationClasses: ["mutable_renders"],
        cleanupCount: 1,
        outcome: "accepted",
        elapsedMs: 0,
      },
    ]);
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain("private-object-key");
    expect(serialized).not.toContain("current.mp4");
    expect(serialized).not.toContain("captionPreset");
  });
});

describe("Clip Editor Document plan deltas", () => {
  const FREE = { pricingTier: "free" };
  const scene = {
    schemaVersion: 1 as const,
    id: "10000000-0000-4000-8000-000000000001",
    anchorSec: 0,
    durationSec: 3,
    content: { kind: "color" as const, color: "#1D4ED8" },
    motion: { entrance: "none" as const, exit: "none" as const, durationSec: 0.5 },
    templateSnapshot: null,
  };

  function freeSetup(state = stored()) {
    const store = createInMemoryClipEditorDocumentStore([state]);
    const persistence = createClipEditorDocumentPersistence({ authorize: async () => FREE, store });
    return { store, persistence, scope: { ...actorScope(state), projectId: state.projectId, clipId: state.clipId } };
  }

  test("lets a downgraded Free workspace remove existing Scenes, and refuses adding them back", async () => {
    const paid = document({ sceneBlocks: [scene] });
    const { persistence, scope } = freeSetup(stored({ document: paid }));
    const cleaned = await persistence.mutateDocument({ ...scope, intent: { kind: "replace", baseRevision: 3, document: document() } });
    expect(cleaned).toMatchObject({ revision: 4, noop: false });
    expect(cleaned.document.sceneBlocks).toEqual([]);
    await expect(persistence.mutateDocument({ ...scope, intent: { kind: "replace", baseRevision: 4, document: document({ sceneBlocks: [scene] }) } }))
      .rejects.toMatchObject({ code: "plan_feature_required", details: { feature: "brand.scenes" } });
  });

  test("keeps unchanged paid content editable around on Free", async () => {
    const paid = document({ sceneBlocks: [scene] });
    const { persistence, scope } = freeSetup(stored({ document: paid }));
    const result = await persistence.mutateDocument({ ...scope, intent: { kind: "set_broll_url", brollUrl: "https://example.test/broll.mp4" } });
    expect(result.noop).toBe(false);
    expect(result.document.sceneBlocks).toEqual([scene]);
  });
});

describe("Clip Emphasis Words", () => {
  const withWords = () => document({ emphasisWords: ["three", "one two"] });

  test("the codec stores them in their column and reads null or an omitted column as none", () => {
    const encoded = encodeClipEditorDocumentForStorage(withWords(), { durationSec: 300, wholeSource: false });
    expect(encoded.emphasisWords).toEqual(["three", "one two"]);
    expect(decodeClipEditorDocumentFromStorage(encoded, { durationSec: 300, wholeSource: false })).toEqual(withWords());
    expect("emphasisWords" in encodeClipEditorDocumentForStorage(document(), { durationSec: 300, wholeSource: false })).toBe(false);
    const none = decodeClipEditorDocumentFromStorage({ ...encoded, emphasisWords: null }, { durationSec: 300, wholeSource: false });
    expect("emphasisWords" in none).toBe(false);
    const { emphasisWords: _omitted, ...narrow } = encoded;
    expect(decodeClipEditorDocumentFromStorage(narrow, { durationSec: 300, wholeSource: false })).toEqual(document());
  });

  test("an editor save keeps the stored words whatever the client sends", async () => {
    const { persistence, scope, store } = setup(stored({ document: withWords() }));
    const current = await persistence.readDocument(scope);
    const { emphasisWords: _dropped, ...withoutWords } = current.document;
    await persistence.mutateDocument({ ...scope, intent: { kind: "replace", baseRevision: current.revision, document: { ...withoutWords, brollUrl: "https://example.test/a.mp4" } } });
    expect((await store.read(scope))!.document.emphasisWords).toEqual(["three", "one two"]);
    const next = await persistence.readDocument(scope);
    const result = await persistence.mutateDocument({ ...scope, intent: { kind: "replace", baseRevision: next.revision, document: { ...next.document, emphasisWords: ["four"], brollUrl: null } } });
    expect(result.document.emphasisWords).toEqual(["three", "one two"]);
  });
});

describe("Apply to all clips: title", () => {
  const style = { ...DEFAULT_TITLE_STYLE, color: "#123456", fontSize: 64 };
  const patch: TextLayerTitlePatch = { style, positionX: 30, positionY: 70, widthPct: 60, startSec: 1, endSec: 6 };
  const look = { positionX: 30, positionY: 70, widthPct: 60, style };
  const body = (id: string) => studioTextLayerSchema.parse({ id, text: `Body ${id}` });
  const title = (overrides: Record<string, unknown> = {}) => studioTextLayerSchema.parse({ id: "title", role: "title", text: "My own words", ...overrides });
  const withLayers = (textLayers: unknown[], overrides: Partial<EditorDocument> = {}) =>
    document({ studioEdits: studioEditsSchema.parse({ textLayers }), ...overrides });

  async function apply(clips: ClipEditorDocumentStoredState[], titlePatch: TextLayerTitlePatch = patch, excludeClipId?: string) {
    const store = createInMemoryClipEditorDocumentStore(clips);
    const persistence = createClipEditorDocumentPersistence({ authorize: async () => BUSINESS, store });
    const result = await persistence.mutateProjectSelection({
      ...actorScope(clips[0]!), projectId: clips[0]!.projectId, ...(excludeClipId ? { excludeClipId } : {}),
      intent: { kind: "patch_studio_edits", patches: [{ title: titlePatch }] },
    });
    const layersOf = (clipId: string) => store.inspect(clipId)!.state.document.studioEdits.textLayers;
    return { result, store, layersOf };
  }

  test("restyles each clip's title and keeps its words, creates one from the title or hook text, and skips the rest", async () => {
    const clips = [
      stored({ clipId: "a-open", document: withLayers([title({ text: "Open clip" })]) }),
      stored({ clipId: "b-restyle", document: withLayers([body("intro"), title()]) }),
      stored({ clipId: "c-from-title", title: "From the AI title" }),
      stored({ clipId: "d-from-hook", title: "  ", hookText: "From the hook" }),
      stored({ clipId: "e-full", document: withLayers(Array.from({ length: STUDIO_EDIT_LIMITS.textLayers }, (_, index) => body(`b${index}`))) }),
      stored({ clipId: "f-no-text", title: null, hookText: " " }),
      stored({ clipId: "g-matching", document: withLayers([title({ ...look, startSec: 1, endSec: 6 })]) }),
    ];
    const { result, store, layersOf } = await apply(clips, patch, "a-open");

    expect(result).toEqual({ updated: 3, captionEmojisAdded: 0, captionEmojisStale: 0, title: { restyled: 1, created: 2, skipped: 2 } });
    expect(store.inspect("a-open")!.writeCount).toBe(0);
    expect(layersOf("b-restyle")).toEqual([body("intro"), { ...title(), ...look, startSec: 1, endSec: 6 }]);
    expect(layersOf("c-from-title")).toEqual([{ id: "title", role: "title", text: "From the AI title", ...look, startSec: 1, endSec: 6 }]);
    expect(layersOf("d-from-hook")).toEqual([expect.objectContaining({ role: "title", text: "From the hook" })]);
    for (const skipped of ["e-full", "f-no-text", "g-matching"]) expect(store.inspect(skipped)!.writeCount).toBe(0);
    // Changed clips lose their renders as every other Apply to all does.
    expect(store.inspect("b-restyle")!.state).toMatchObject({ revision: 4, mutableRenders: [] });
  });

  test("timing is clamped to each clip's edited duration after cuts", async () => {
    // A 20 s window with 16 s cut out is 4 s long.
    const short = { deletedRanges: [{ startSec: 12, endSec: 28 }] };
    const clips = [
      stored({ clipId: "a", document: document(short) }),
      stored({ clipId: "b", document: withLayers([title()], short) }),
      stored({ clipId: "c" }),
    ];
    const { result, layersOf } = await apply(clips, { ...patch, startSec: 19, endSec: null });
    expect(result.title).toEqual({ restyled: 1, created: 2, skipped: 0 });
    expect(layersOf("a")[0]).toMatchObject({ startSec: 3.5, endSec: null });
    expect(layersOf("b")[0]).toMatchObject({ text: "My own words", startSec: 3.5, endSec: null });
    expect(layersOf("c")[0]).toMatchObject({ startSec: 19, endSec: null });

    const ended = await apply([stored({ clipId: "a", document: document(short) })]);
    expect(ended.layersOf("a")[0]).toMatchObject({ startSec: 1, endSec: 4 });
  });

  test("a clip whose title id is taken by a body layer gets the next free id", async () => {
    const { layersOf } = await apply([stored({ clipId: "a", document: withLayers([body("title")]) })]);
    expect(layersOf("a").map((layer) => [layer.id, layer.role])).toEqual([["title", "body"], ["title-2", "title"]]);
  });

  test("a patch that is not a title is refused before any clip is written", async () => {
    const store = createInMemoryClipEditorDocumentStore([stored()]);
    const persistence = createClipEditorDocumentPersistence({ authorize: async () => BUSINESS, store });
    await expect(persistence.mutateProjectSelection({ ...actorScope(stored()), projectId: "project-1",
      intent: { kind: "patch_studio_edits", patches: [{} as never] } })).rejects.toMatchObject({ code: "editor_document_invalid" });
    expect(store.inspect("clip-1")?.writeCount ?? 0).toBe(0);
  });
});

describe("The source transcript is read only for a boundary edit", () => {
  /** Counts transcript reads, and refuses them while `refuse` is set. */
  function counting(state = stored()) {
    const inner = createInMemoryClipEditorDocumentStore([state]);
    const reads = { count: 0, refuse: true };
    const store: ClipEditorDocumentStore = {
      ...inner,
      async readSourceTranscript(scope) {
        reads.count += 1;
        if (reads.refuse) throw new Error("only a boundary edit reads the source transcript");
        return inner.readSourceTranscript(scope);
      },
    };
    const persistence = createClipEditorDocumentPersistence({ authorize: async () => BUSINESS, store });
    const scope = { ...actorScope(state), projectId: state.projectId, clipId: state.clipId };
    return { persistence, scope, reads, inner };
  }

  test("the stored state a read returns carries no transcript", async () => {
    const { inner, scope } = counting();
    expect(await inner.read(scope)).not.toHaveProperty("sourceTranscript");
  });

  test("Studio open, save, Reset, field edits and Apply to all never read it", async () => {
    const { persistence, scope, reads } = counting(stored({ original: document() }));
    await persistence.readDocument(scope);
    const saved = await persistence.mutateDocument({ ...scope, intent: { kind: "replace", baseRevision: 3, document: document({ brollUrl: "https://cdn.example.com/a.mp4" }) } });
    await persistence.mutateDocument({ ...scope, intent: { kind: "reset", baseRevision: saved.revision } });
    await persistence.mutateDocument({ ...scope, intent: { kind: "set_transcript", transcriptSlice: [utterance("one two three")] } });
    await persistence.mutateDocument({ ...scope, intent: { kind: "set_caption_preset", captionPreset: null } });
    await persistence.mutateDocument({ ...scope, intent: { kind: "set_broll_url", brollUrl: null } });
    await persistence.mutateDocument({ ...scope, intent: { kind: "set_studio_edits", studioEdits: studioEditsSchema.parse(undefined) } });
    await persistence.readProjectSelection(scope);
    await persistence.mutateProjectSelection({ ...scope, intent: { kind: "patch_studio_edits", patches: [{ title: { style: DEFAULT_TITLE_STYLE, positionX: 50, positionY: 12, widthPct: 86, startSec: 0, endSec: 5 } }] } });
    expect(reads.count).toBe(0);
  });

  test("a boundary edit takes its words from the real source transcript", async () => {
    const { persistence, scope, reads } = counting();
    reads.refuse = false;
    // The stored slice ends at "four"; only the source transcript has "five six".
    const result = await persistence.mutateDocument({ ...scope, intent: { kind: "set_boundaries", startSec: 10, endSec: 40 } });
    expect(reads.count).toBe(1);
    expect(result.document.transcriptSlice.flatMap((item) => item.words.map((word) => word.word))).toEqual(["one", "two", "three", "four", "five", "six"]);
  });

  test("the Prisma store reads the clip without the transcript and the transcript on its own", async () => {
    const queries: Array<{ model: string; args: unknown }> = [];
    const clipRow = {
      ...encodeClipEditorDocumentForStorage(document(), { durationSec: 300, wholeSource: false }),
      id: "clip-1", projectId: "project-1", editorRevision: 3, editorOriginal: null, title: "T", hookText: "H", viralityScore: 70, status: "detected",
      llmModel: "caption-only", previewStorageKey: null, previewStartSec: null, previewDurationSec: null, layoutEvidence: null,
      durationOptimalityScore: 80, tiktokScore: 80, youtubeScore: 70, instagramScore: 75, renders: [],
      project: { workspaceId: "workspace-1", sourceDurationSeconds: 300, sourceProbe: null, sourceStorageKey: "source.mp4" },
    };
    const client = {
      clip: { findFirst: async (args: unknown) => { queries.push({ model: "clip", args }); return clipRow; } },
      transcript: { findFirst: async (args: unknown) => { queries.push({ model: "transcript", args }); return { utterancesJson: [utterance("one two")] }; } },
    };
    const database = createDatabaseScope({ createClient: () => ({ client: client as never, dispose: async () => {} }) });
    const scope = { actorUserId: "u", workspaceId: "workspace-1", projectId: "project-1", clipId: "clip-1" };
    const [state, transcript] = await withDatabaseScope(database, async () => [
      await prismaClipEditorDocumentStore.read(scope),
      await prismaClipEditorDocumentStore.readSourceTranscript(scope),
    ] as const);
    expect(state).not.toHaveProperty("sourceTranscript");
    expect(JSON.stringify(queries[0]!.args)).not.toContain("transcript\"");
    expect(transcript.map((item) => item.text)).toEqual(["one two"]);
    expect(queries[1]).toMatchObject({ model: "transcript", args: { where: { projectId: "project-1", project: { workspaceId: "workspace-1" } }, select: { utterancesJson: true } } });
  });

  test("the Prisma store answers an empty list only when the Project has no transcript, and refuses a malformed one", async () => {
    const run = (row: unknown) => {
      const client = { transcript: { findFirst: async () => row } };
      const database = createDatabaseScope({ createClient: () => ({ client: client as never, dispose: async () => {} }) });
      return withDatabaseScope(database, () => prismaClipEditorDocumentStore.readSourceTranscript({ actorUserId: "u", workspaceId: "w", projectId: "p", clipId: "c" }));
    };
    expect(await run(null)).toEqual([]);
    expect(run({ utterancesJson: null })).rejects.toMatchObject({ code: "corrupt_stored_document" });
  });
});

describe("Apply to all clips: the upload-selection check runs per changed clip", () => {
  const font = { kind: "brand_font" as const, id: "40000000-0000-4000-8000-000000000001", fingerprint: "b".repeat(64) };
  const withFont = { ...DEFAULT_CAPTION_PRESET, fontAsset: font };

  function setup(refuse: boolean, clips: ReturnType<typeof stored>[]) {
    const store = createInMemoryClipEditorDocumentStore(clips);
    const checks: Array<{ intentKind: string | undefined; hadFont: boolean; hasFont: boolean }> = [];
    const persistence = createClipEditorDocumentPersistence({
      authorize: async () => BUSINESS,
      store,
      async assertIntroducedReferences(_scope, current, next, intentKind) {
        checks.push({ intentKind, hadFont: Boolean(current.captionPreset.fontAsset), hasFont: Boolean(next.captionPreset.fontAsset) });
        if (refuse && next.captionPreset.fontAsset && !current.captionPreset.fontAsset) throw new Error("plan_feature_required");
      },
    });
    return { store, persistence, checks, scope: { ...actorScope(clips[0]!), projectId: "project-1" } };
  }

  test("a font the plan does not allow is refused for the whole selection before anything is written", async () => {
    const clips = [stored({ clipId: "a" }), stored({ clipId: "b" })];
    const { store, persistence, checks, scope } = setup(true, clips);
    await expect(persistence.mutateProjectSelection({ ...scope, intent: { kind: "set_caption_preset", captionPreset: withFont } })).rejects.toThrow("plan_feature_required");
    expect(checks.length).toBeGreaterThan(0);
    expect(checks.every((check) => check.intentKind === "set_caption_preset" && check.hasFont && !check.hadFont)).toBe(true);
    expect(store.inspect("a")!.writeCount).toBe(0);
    expect(store.inspect("b")!.writeCount).toBe(0);
  });

  test("an allowed selection is checked once per changed clip and written; an unchanged clip is not checked", async () => {
    const unchanged = stored({ clipId: "b", document: document({ captionPreset: withFont }) });
    const clips = [stored({ clipId: "a" }), unchanged, stored({ clipId: "c" })];
    const { store, persistence, checks, scope } = setup(false, clips);
    const result = await persistence.mutateProjectSelection({ ...scope, intent: { kind: "set_caption_preset", captionPreset: withFont } });
    expect(result).toMatchObject({ updated: 2 });
    expect(checks).toHaveLength(2);
    expect(store.inspect("a")!.writeCount).toBe(1);
    expect(store.inspect("b")!.writeCount).toBe(0);
  });

  test("a project-wide title that names an uploaded font is checked too", async () => {
    const clips = [stored({ clipId: "a" })];
    const store = createInMemoryClipEditorDocumentStore(clips);
    const seen: number[] = [];
    const persistence = createClipEditorDocumentPersistence({
      authorize: async () => BUSINESS,
      store,
      async assertIntroducedReferences(_scope, current, next) {
        seen.push(next.studioEdits.textLayers.filter((layer) => layer.style.fontAsset).length - current.studioEdits.textLayers.filter((layer) => layer.style.fontAsset).length);
        throw new Error("plan_feature_required");
      },
    });
    const style = { ...DEFAULT_TITLE_STYLE, fontAsset: font };
    await expect(persistence.mutateProjectSelection({ ...actorScope(clips[0]!), projectId: "project-1",
      intent: { kind: "patch_studio_edits", patches: [{ title: { style, positionX: 50, positionY: 12, widthPct: 86, startSec: 0, endSec: 5 } }] } })).rejects.toThrow("plan_feature_required");
    expect(seen).toEqual([1]);
    expect(store.inspect("a")!.writeCount).toBe(0);
  });
});

describe("Apply to all clips: an unreadable clip", () => {
  // A window that ends before it starts fails canonicalization, as a corrupt stored row does.
  const corrupt = () => stored({ clipId: "b-corrupt", document: { ...document(), clipEndSec: 5 } });

  test("is skipped and counted; the other clips still update and its revision still guards the commit", async () => {
    const clips = [stored({ clipId: "a-good" }), corrupt(), stored({ clipId: "c-good" })];
    const store = createInMemoryClipEditorDocumentStore(clips);
    const persistence = createClipEditorDocumentPersistence({ authorize: async () => BUSINESS, store });
    const scope = { ...actorScope(clips[0]!), projectId: "project-1" };
    const title = await persistence.mutateProjectSelection({ ...scope,
      intent: { kind: "patch_studio_edits", patches: [{ title: { style: DEFAULT_TITLE_STYLE, positionX: 50, positionY: 12, widthPct: 86, startSec: 0, endSec: 5 } }] } });
    expect(title).toMatchObject({ updated: 2, unreadable: 1, title: { restyled: 0, created: 2, skipped: 1 } });
    expect(store.inspect("b-corrupt")!.writeCount).toBe(0);
    expect((await persistence.readProjectSelection(scope)).map((clip) => clip.clipId)).toEqual(["a-good", "c-good"]);
  });

  test("the Prisma bulk read returns a row that does not decode as unreadable, with its revision", async () => {
    const row = (id: string, editorOriginal: unknown) => ({
      ...encodeClipEditorDocumentForStorage(document(), { durationSec: 300, wholeSource: false }),
      id, projectId: "project-1", editorRevision: 7, editorOriginal, title: "T", hookText: "H", viralityScore: 70, status: "detected",
      previewStorageKey: null, previewStartSec: null, previewDurationSec: null, layoutEvidence: null,
      durationOptimalityScore: 80, tiktokScore: 80, youtubeScore: 70, instagramScore: 75, renders: [],
    });
    const client = { project: { findFirst: async () => ({ workspaceId: "workspace-1", sourceDurationSeconds: 300, sourceProbe: null, sourceStorageKey: null, transcript: null,
      clips: [row("a-good", null), row("b-bad-original", { not: "a document" })] }) } };
    const scope = createDatabaseScope({ createClient: () => ({ client: client as never, dispose: async () => {} }) });
    const entries = await withDatabaseScope(scope, () => prismaClipEditorDocumentStore.readProjectSelection({ actorUserId: "u", workspaceId: "workspace-1", projectId: "project-1" }));
    expect(entries).toHaveLength(2);
    expect(entries![0]).toMatchObject({ clipId: "a-good", revision: 7, title: "T", hookText: "H" });
    expect(entries![1]).toEqual({ unreadable: true, clipId: "b-bad-original", revision: 7 });
  });
});

describe("Apply to all clips: title timing and counts", () => {
  const style = { ...DEFAULT_TITLE_STYLE, color: "#123456" };
  const patch = (startSec: number, endSec: number | null): TextLayerTitlePatch => ({ style, positionX: 50, positionY: 12, widthPct: 86, startSec, endSec });
  const run = async (clips: ClipEditorDocumentStoredState[], patches: Parameters<ReturnType<typeof createClipEditorDocumentPersistence>["mutateProjectSelection"]>[0]["intent"], excludeClipId?: string) => {
    const store = createInMemoryClipEditorDocumentStore(clips);
    const persistence = createClipEditorDocumentPersistence({ authorize: async () => BUSINESS, store });
    const result = await persistence.mutateProjectSelection({ ...actorScope(stored()), projectId: "project-1", intent: patches, ...(excludeClipId ? { excludeClipId } : {}) });
    return { result, layers: (clipId: string) => store.inspect(clipId)!.state.document.studioEdits.textLayers };
  };
  // A 20 s window with 10 s cut out is 10 s long.
  const tenSeconds = { deletedRanges: [{ startSec: 15, endSec: 25 }] };

  test("an interval that fits the clip is kept; only a forced change clamps the end and applies the floor", async () => {
    const fits = await run([stored({ clipId: "a", document: document(tenSeconds) })], { kind: "patch_studio_edits", patches: [{ title: patch(9.8, 10) }] });
    expect(fits.layers("a")[0]).toMatchObject({ startSec: 9.8, endSec: 10 });
    const forced = await run([stored({ clipId: "a", document: document(tenSeconds) })], { kind: "patch_studio_edits", patches: [{ title: patch(9.8, 12) }] });
    expect(forced.layers("a")[0]).toMatchObject({ startSec: 9.5, endSec: 10 });
    const late = await run([stored({ clipId: "a", document: document(tenSeconds) })], { kind: "patch_studio_edits", patches: [{ title: patch(15, null) }] });
    expect(late.layers("a")[0]).toMatchObject({ startSec: 9.5, endSec: null });
  });

  test("a title request that touches no clip still answers with zero counts", async () => {
    // The project's only clip is the open one.
    const { result } = await run([stored({ clipId: "open" })], { kind: "patch_studio_edits", patches: [{ title: patch(0, 5) }] }, "open");
    expect(result).toEqual({ updated: 0, captionEmojisAdded: 0, captionEmojisStale: 0, title: { restyled: 0, created: 0, skipped: 0 } });
  });

  test("a title that already matches is not counted as restyled", async () => {
    const matching = studioTextLayerSchema.parse({ id: "title", role: "title", text: "Mine", style, positionX: 50, positionY: 12, widthPct: 86, startSec: 0, endSec: 5 });
    const clip = stored({ clipId: "a", document: document({ studioEdits: studioEditsSchema.parse({ textLayers: [matching] }) }) });
    const { result } = await run([clip], { kind: "patch_studio_edits", patches: [{ title: patch(0, 5) }] });
    expect(result).toEqual({ updated: 0, captionEmojisAdded: 0, captionEmojisStale: 0, title: { restyled: 0, created: 0, skipped: 0 } });
  });
});

describe("Motion Graphic image references are vouched for on every write", () => {
  const upload = (n: number) => ({ kind: "visual_asset" as const, id: `00000000-0000-4000-8000-00000000000${n}`, fingerprint: "ab".repeat(32) });
  const graphic = (images: Record<string, ReturnType<typeof upload>>) => ({
    id: "11111111-1111-4111-8111-111111111111", templateId: "reply-to-comment-classic", startSec: 1, endSec: 4, centerX: 50, centerY: 40, scale: 1, hideCaptions: false, fields: {}, images, fonts: {}, colours: {},
  });
  const withGraphic = (images: Record<string, ReturnType<typeof upload>>) =>
    document({ studioEdits: studioEditsSchema.parse({ motionGraphics: [graphic(images)] }) });

  function setupChecked(refuse: (introduced: string[]) => boolean, initial = document()) {
    const state = stored({ document: initial });
    const store = createInMemoryClipEditorDocumentStore([state]);
    const checks: string[][] = [];
    const persistence = createClipEditorDocumentPersistence({
      authorize: async () => BUSINESS,
      store,
      async assertIntroducedReferences(_scope, current, next) {
        const held = new Set(current.studioEdits.motionGraphics.flatMap((g) => Object.values(g.images).map((image) => image.id)));
        const introduced = next.studioEdits.motionGraphics.flatMap((g) => Object.values(g.images).map((image) => image.id)).filter((id) => !held.has(id));
        checks.push(introduced);
        if (refuse(introduced)) throw new Error("motion_graphic_image_invalid");
      },
    });
    const scope = { ...actorScope(state), projectId: state.projectId, clipId: state.clipId };
    return { persistence, store, scope, state, checks };
  }

  test("a studio-edits patch (the clip PATCH) with an unusable upload is refused before anything is written", async () => {
    const { persistence, store, scope, state, checks } = setupChecked(() => true);
    await expect(persistence.mutateDocument({ ...scope, intent: { kind: "set_studio_edits", studioEdits: withGraphic({ avatar: upload(1) }).studioEdits } })).rejects.toThrow("motion_graphic_image_invalid");
    expect(checks).toEqual([[upload(1).id]]);
    expect((await store.read(scope))!.revision).toBe(state.revision);
  });

  test("a whole-document replacement (the editor PUT) with an unusable upload is refused the same way", async () => {
    const { persistence, store, scope, state, checks } = setupChecked(() => true);
    await expect(persistence.mutateDocument({ ...scope, intent: { kind: "replace", baseRevision: state.revision, document: withGraphic({ avatar: upload(2) }) } })).rejects.toThrow("motion_graphic_image_invalid");
    expect(checks).toEqual([[upload(2).id]]);
    expect((await store.read(scope))!.revision).toBe(state.revision);
  });

  test("a vouched-for upload is written; the check sees the change being made", async () => {
    const { persistence, store, scope, state, checks } = setupChecked(() => false);
    await persistence.mutateDocument({ ...scope, intent: { kind: "set_studio_edits", studioEdits: withGraphic({ avatar: upload(3) }).studioEdits } });
    expect(checks).toEqual([[upload(3).id]]);
    const saved = await store.read(scope);
    expect(saved!.revision).toBe(state.revision + 1);
    expect(saved!.document.studioEdits.motionGraphics[0]!.images).toEqual({ avatar: upload(3) });
  });
});
