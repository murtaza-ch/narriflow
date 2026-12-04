import { describe, expect, test } from "bun:test";
import { DEFAULT_CAPTION_PRESET, editorDocumentSchema, studioEditsSchema, type EditorDocument } from "@narriflow/validators";
import {
  ClipEditorRevisionConflictError,
  createClipEditorDocumentPersistence,
  createInMemoryClipEditorDocumentStore,
  previewEffect,
  type ClipEditorDocumentStore,
  type ClipEditorDocumentStoredState,
} from "./clip-editor-document-persistence";

const RED = "#FF0000", BLUE = "#0000FF";
const doc = (startSec: number, endSec: number, highlightColor = RED, over: Partial<EditorDocument> = {}): EditorDocument => editorDocumentSchema.parse({
  version: 1, clipStartSec: startSec, clipEndSec: endSec, captionPreset: { ...DEFAULT_CAPTION_PRESET, highlightColor }, transcriptSlice: [],
  studioEdits: studioEditsSchema.parse(undefined), brollUrl: null, deletedRanges: [], ...over,
});
/** A proxy over source seconds `start..end`. */
const proxy = (start: number, end: number) => ({ storageKey: `projects/p/clips/c/preview-${start}-${end}.mp4`, startSec: start, durationSec: end - start });
const NO_PROXY = { storageKey: null, startSec: null, durationSec: null };

function state(over: Partial<ClipEditorDocumentStoredState> = {}, clipId = "clip-1"): ClipEditorDocumentStoredState {
  return {
    workspaceId: "w", projectId: "p", clipId, revision: 3, document: doc(12, 48), original: doc(12, 48), title: null, hookText: "hook", sourceDurationSec: 300, wholeSource: false,
    llmModel: "caption-only", sourceAudioOnly: false, sourceStorageKey: "projects/p/source.mp4", sourceTranscript: [], viralityScore: 70, status: "detected",
    preview: proxy(6, 54), evidence: { layout: null }, scores: { durationOptimality: 80, tiktok: 80, youtube: 70, instagram: 75 }, mutableRenders: [], ...over,
  };
}
const effect = (from: Partial<ClipEditorDocumentStoredState>, next: EditorDocument) => previewEffect(state(from), next);

describe("previewEffect: retain or retire the proxy on the state the decision was made on", () => {
  test("a proxy that is not there is never retired, and nothing is guarded when nothing is affected", () => {
    expect(effect({ preview: NO_PROXY }, doc(10, 40))).toEqual({ affected: true, retire: false, expectedPreview: NO_PROXY });
    expect(effect({}, doc(12, 48, RED, { brollUrl: "https://cdn.example.com/a.mp4" }))).toEqual({ affected: false, retire: false, expectedPreview: null });
  });

  test("a trim inside the proxy keeps it and guards the observed tuple; one ms outside retires it", () => {
    expect(effect({}, doc(10, 40))).toEqual({ affected: true, retire: false, expectedPreview: proxy(6, 54) });
    expect(effect({}, doc(6, 54))).toMatchObject({ retire: false });
    expect(effect({}, doc(5.999, 54))).toMatchObject({ retire: true });
    expect(effect({}, doc(6, 54.001))).toMatchObject({ retire: true });
    expect(effect({}, doc(60, 90))).toMatchObject({ retire: true });
  });

  test("a sentence snap is judged on the effective window the render renders, not the raw trim", () => {
    const sentence = { index: 0, speaker: 0, speakerLabel: "A", startSec: 5, endSec: 20, text: "a long first sentence here", confidence: null,
      words: ["a", "long", "first", "sentence", "here"].map((word, i) => ({ word, startSec: 5 + i * 3, endSec: 5 + (i + 1) * 3, confidence: null })) };
    const base = { llmModel: "fixture", document: doc(12, 30, RED, { transcriptSlice: [sentence] }) };
    const next = (startSec: number) => doc(startSec, 30, RED, { transcriptSlice: [sentence] });
    // Sentence expansion renders 12 and 11 from 11.0 s, so the proxy from 11 s keeps serving the trim to 11.
    expect(effect({ ...base, preview: proxy(11, 34) }, next(11))).toEqual({ affected: true, retire: false, expectedPreview: proxy(11, 34) });
    // Raw 10 s lies inside the proxy from 9 s, but the render starts at 8 s: the proxy no longer contains what renders.
    expect(effect({ ...base, preview: proxy(9, 34) }, next(10))).toMatchObject({ affected: true, retire: true });
    // The same raw trim with an unchanged effective window is not a window change at all.
    expect(effect({ ...base, preview: proxy(9, 34) }, doc(12, 30, RED, { transcriptSlice: [sentence], brollUrl: "https://cdn.example.com/a.mp4" }))).toMatchObject({ affected: false, retire: false });
  });

  test("an audio-only highlight colour change always retires the proxy, with or without a trim; a video colour change is no effect", () => {
    expect(effect({ sourceAudioOnly: true }, doc(12, 48, BLUE))).toEqual({ affected: true, retire: true, expectedPreview: proxy(6, 54) });
    // Combined trim and colour, with the window contained: the proxy still bakes the old colour.
    expect(effect({ sourceAudioOnly: true }, doc(10, 40, BLUE))).toMatchObject({ affected: true, retire: true });
    expect(effect({ sourceAudioOnly: true }, doc(10, 40))).toMatchObject({ affected: true, retire: false });
    expect(effect({ sourceAudioOnly: false }, doc(12, 48, BLUE))).toEqual({ affected: false, retire: false, expectedPreview: null });
    expect(effect({ sourceAudioOnly: true, preview: NO_PROXY }, doc(12, 48, BLUE))).toMatchObject({ affected: true, retire: false });
  });
});

function setup(seeds: ClipEditorDocumentStoredState[] = [state()]) {
  const store = createInMemoryClipEditorDocumentStore(seeds);
  const commits: Array<{ expectedPreview: unknown; retirePreview: boolean }> = [];
  const recording: ClipEditorDocumentStore = { ...store, commit: async input => { commits.push({ expectedPreview: input.expectedPreview, retirePreview: input.retirePreview }); return store.commit(input); } };
  const persistence = createClipEditorDocumentPersistence({ authorize: async () => ({ pricingTier: "business" }), store: recording });
  const scope = { actorUserId: "u", workspaceId: "w", projectId: "p", clipId: seeds[0]!.clipId };
  return { store, persistence, scope, commits };
}
/** The intervening writer of Sol's sequence: a late preparation publishes a narrower proxy without bumping the revision. */
const publishesNarrowProxy = (store: ReturnType<typeof setup>["store"], clipId = "clip-1") =>
  store.interleaveBeforeNextCommit(() => store.mutateStored(clipId, current => { current.preview = proxy(16, 34); }));
const proxyKeys = (store: ReturnType<typeof setup>["store"]) => store.inspect("clip-1")!.cleanupObligations.filter(item => item.cleanupClass === "preview_proxy").map(item => item.objectKey);

describe("a publication between the planner's read and its commit", () => {
  const trimmed = doc(10, 40);
  const cases: Array<[string, (s: ReturnType<typeof setup>) => Promise<{ revision: number; noop: boolean }>]> = [
    ["a field intent", s => s.persistence.mutateDocument({ ...s.scope, intent: { kind: "set_boundaries", startSec: 10, endSec: 40 } })],
    ["an explicit-base replace", s => s.persistence.mutateDocument({ ...s.scope, intent: { kind: "replace", baseRevision: 3, document: trimmed } })],
    ["an explicit-base reset", s => s.persistence.mutateDocument({ ...s.scope, intent: { kind: "reset", baseRevision: 3 } })],
  ];
  test.each(cases)("%s re-plans against the published tuple, retires it, and throws no conflict", async (name, run) => {
    const s = setup(name.includes("reset") ? [state({ document: doc(20, 30), original: doc(10, 40) })] : [state()]);
    publishesNarrowProxy(s.store);
    const result = await run(s);
    expect(result).toMatchObject({ revision: 4, noop: false });
    // The first commit was planned on 6..54 and kept it; the guard failed. The second sees 16..34, which does not contain 10..40.
    expect(s.commits.map(commit => commit.retirePreview)).toEqual([false, true]);
    expect(s.commits[0]!.expectedPreview).toEqual(proxy(6, 54));
    expect(s.commits[1]!.expectedPreview).toEqual(proxy(16, 34));
    expect(s.store.inspect("clip-1")!.state.preview).toEqual(NO_PROXY);
    expect(proxyKeys(s.store)).toEqual([proxy(16, 34).storageKey]);
  });

  test("an explicit-base replace whose revision changed in between conflicts and does not retry into success", async () => {
    const s = setup();
    s.store.interleaveBeforeNextCommit(() => s.store.mutateStored("clip-1", current => { current.revision += 1; current.document = doc(12, 48, RED, { brollUrl: "https://cdn.example.com/other.mp4" }); }));
    await expect(s.persistence.mutateDocument({ ...s.scope, intent: { kind: "replace", baseRevision: 3, document: trimmed } })).rejects.toBeInstanceOf(ClipEditorRevisionConflictError);
    expect(s.commits).toHaveLength(1);
    expect(s.store.inspect("clip-1")!.state.revision).toBe(4);
  });

  test("a lost-response replace whose document already landed is acknowledged without a commit, even with a stale base", async () => {
    const s = setup();
    await s.persistence.mutateDocument({ ...s.scope, intent: { kind: "replace", baseRevision: 3, document: trimmed } });
    s.commits.length = 0;
    expect(await s.persistence.mutateDocument({ ...s.scope, intent: { kind: "replace", baseRevision: 3, document: trimmed } })).toMatchObject({ revision: 4, noop: true });
    expect(s.commits).toHaveLength(0);
  });

  test("a publication that keeps being outpaced ends in retryable contention, not a conflict", async () => {
    const s = setup();
    let publications = 0;
    const original = s.store.commit.bind(s.store);
    const racing: ClipEditorDocumentStore = { ...s.store, commit: async input => { s.store.mutateStored("clip-1", current => { current.preview = proxy(16 + publications, 34); publications += 1; }); return original(input); } };
    const persistence = createClipEditorDocumentPersistence({ authorize: async () => ({ pricingTier: "business" }), store: racing, fieldRetryLimit: 2 });
    await expect(persistence.mutateDocument({ ...s.scope, intent: { kind: "replace", baseRevision: 3, document: trimmed } })).rejects.toMatchObject({ code: "retryable_contention" });
    expect(publications).toBe(2);
  });

  test("an audio-only trim combined with a colour change, raced by a contained proxy of the old colour, retires the newly published proxy", async () => {
    const s = setup([state({ sourceAudioOnly: true })]);
    s.store.interleaveBeforeNextCommit(() => s.store.mutateStored("clip-1", current => { current.preview = proxy(8, 52); }));
    await s.persistence.mutateDocument({ ...s.scope, intent: { kind: "replace", baseRevision: 3, document: doc(10, 40, BLUE) } });
    expect(s.commits.map(commit => commit.retirePreview)).toEqual([true, true]);
    expect(s.commits[1]!.expectedPreview).toEqual(proxy(8, 52));
    expect(s.store.inspect("clip-1")!.state.preview).toEqual(NO_PROXY);
    expect(proxyKeys(s.store)).toEqual([proxy(8, 52).storageKey]);
  });

  test("a commit that leaves the proxy alone carries no guard, so a caption edit never contends with a publication", async () => {
    const s = setup();
    await s.persistence.mutateDocument({ ...s.scope, intent: { kind: "set_broll_url", brollUrl: "https://cdn.example.com/a.mp4" } });
    expect(s.commits).toEqual([{ expectedPreview: null, retirePreview: false }]);
    expect(s.store.inspect("clip-1")!.state.preview).toEqual(proxy(6, 54));
  });
});

describe("a project-wide caption preset on audio-only and video clips", () => {
  const audio = state({ clipId: "clip-a", sourceAudioOnly: true }, "clip-a"), video = state({ clipId: "clip-v" }, "clip-v");
  const preset = { ...DEFAULT_CAPTION_PRESET, highlightColor: BLUE };
  const request = { actorUserId: "u", workspaceId: "w", projectId: "p", intent: { kind: "set_caption_preset" as const, captionPreset: preset } };
  const setupSelection = () => {
    const store = createInMemoryClipEditorDocumentStore([audio, video]);
    return { store, persistence: createClipEditorDocumentPersistence({ authorize: async () => ({ pricingTier: "business" }), store }) };
  };

  test("the audio-only clip's proxy is retired under its guard and the video clip's is kept", async () => {
    const { store, persistence } = setupSelection();
    expect(await persistence.mutateProjectSelection(request)).toMatchObject({ updated: 2 });
    expect(store.inspect("clip-a")!.state.preview).toEqual(NO_PROXY);
    expect(store.inspect("clip-v")!.state.preview).toEqual(proxy(6, 54));
    expect(store.inspect("clip-a")!.cleanupObligations.map(item => item.cleanupClass)).toContain("preview_proxy");
    expect(store.inspect("clip-v")!.cleanupObligations.map(item => item.cleanupClass)).not.toContain("preview_proxy");
  });

  test("a publication on the audio-only clip between read and commit makes the batch retry and retire the new proxy", async () => {
    const { store, persistence } = setupSelection();
    store.interleaveBeforeNextCommit(() => store.mutateStored("clip-a", current => { current.preview = proxy(16, 34); }));
    expect(await persistence.mutateProjectSelection(request)).toMatchObject({ updated: 2 });
    expect(store.inspect("clip-a")!.state.preview).toEqual(NO_PROXY);
    expect(store.inspect("clip-a")!.cleanupObligations.filter(item => item.cleanupClass === "preview_proxy").map(item => item.objectKey)).toEqual([proxy(16, 34).storageKey]);
    expect(store.inspect("clip-v")!.state.preview).toEqual(proxy(6, 54));
  });
});
