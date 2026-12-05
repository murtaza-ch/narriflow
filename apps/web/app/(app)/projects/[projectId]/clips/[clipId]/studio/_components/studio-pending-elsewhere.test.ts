import { describe, expect, test } from "bun:test";
import {
  DEFAULT_CAPTION_PRESET,
  editorDocumentSchema,
  studioEditsSchema,
  type EditorDocument,
} from "@narriflow/validators";
import { editorDraftKey, editorLeaseKey, type StorageLike, type StoredEditorDraft } from "./local-editor-draft";
import {
  EDITING_ELSEWHERE_COPY,
  LINGERING_DRAFT_COPY,
  UNSAVED_EDITS_ELSEWHERE_COPY,
  StudioEditsPendingError,
  checkStudioEditsElsewhere,
  checkStudioEditsForClips,
  editorPresence,
  pendingStudioEdits,
  snapshotEditorLocks,
  type EditorPresenceEnvironment,
  type PendingStudioEditsSources,
} from "./studio-pending-elsewhere";
import { decidePendingEdits, type OtherWriterProbe } from "./studio-pending-rule";

function makeDocument(brollUrl: string | null = null): EditorDocument {
  return editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 10,
    clipEndSec: 40,
    captionPreset: DEFAULT_CAPTION_PRESET,
    transcriptSlice: [],
    studioEdits: studioEditsSchema.parse(undefined),
    brollUrl,
    deletedRanges: [],
  });
}

function draft(document: EditorDocument): StoredEditorDraft {
  return {
    formatVersion: 1,
    key: editorDraftKey("user", "project", "clip"),
    userId: "user",
    projectId: "project",
    clipId: "clip",
    baseRevision: 3,
    baseDocument: makeDocument(),
    document,
    updatedAt: 100,
    writerId: "writer",
    ownershipGeneration: 1,
  };
}

const location = { userId: "user", projectId: "project", clipId: "clip" };
const unreadable = async () => {
  throw new Error("storage blocked");
};

const probe = (presence: OtherWriterProbe["presence"], unsaved: boolean | null = null) => async (): Promise<OtherWriterProbe> => ({
  presence,
  unsaved,
});
const changed = draft(makeDocument("https://cdn.example.com/a.mp4"));
const sources = (stored: StoredEditorDraft | null | "unreadable", probeWriter: PendingStudioEditsSources["probeWriter"]): PendingStudioEditsSources => ({
  loadDraft: stored === "unreadable" ? unreadable : async () => stored,
  probeWriter,
});

describe("decidePendingEdits", () => {
  const seams = (writer: OtherWriterProbe | "throws", differs: boolean | "throws") => ({
    probeWriter: async () => {
      if (writer === "throws") throw new Error("locks denied");
      return writer;
    },
    draftDiffers: async () => {
      if (differs === "throws") throw new Error("storage blocked");
      return differs;
    },
  });

  test("the writer's own answer decides, over any draft", async () => {
    expect(await decidePendingEdits(seams({ presence: "present", unsaved: true }, false))).toBe("unsaved");
    expect(await decidePendingEdits(seams({ presence: "present", unsaved: false }, true))).toBeNull();
    expect(await decidePendingEdits(seams({ presence: "undetectable", unsaved: true }, false))).toBe("unsaved");
  });

  test("without an answer a differing draft is a lingering draft, and a registered silent writer is unknown", async () => {
    expect(await decidePendingEdits(seams({ presence: "absent", unsaved: null }, true))).toBe("draft");
    expect(await decidePendingEdits(seams({ presence: "present", unsaved: null }, true))).toBe("draft");
    expect(await decidePendingEdits(seams({ presence: "present", unsaved: null }, false))).toBe("unknown");
    expect(await decidePendingEdits(seams({ presence: "present", unsaved: null }, "throws"))).toBe("unknown");
  });

  test("nothing found, or a writer that cannot be detected and stays silent, goes ahead", async () => {
    expect(await decidePendingEdits(seams({ presence: "absent", unsaved: null }, false))).toBeNull();
    expect(await decidePendingEdits(seams({ presence: "absent", unsaved: null }, "throws"))).toBeNull();
    expect(await decidePendingEdits(seams({ presence: "undetectable", unsaved: null }, false))).toBeNull();
    expect(await decidePendingEdits(seams("throws", false))).toBeNull();
    expect(await decidePendingEdits(seams("throws", true))).toBe("draft");
  });
});

describe("pendingStudioEdits", () => {
  test("a stored draft that differs from its base is a lingering draft, not a definite unsaved edit", async () => {
    expect(await pendingStudioEdits(location, sources(changed, probe("absent")))).toBe("draft");
  });

  test("a stored draft equal to its base, or none, with no writer present is nothing to wait for", async () => {
    for (const stored of [draft(makeDocument()), null]) {
      expect(await pendingStudioEdits(location, sources(stored, probe("absent")))).toBeNull();
    }
  });

  test("a live writer that answers dirty is unsaved, with or without a draft", async () => {
    for (const stored of [null, draft(makeDocument())]) {
      expect(await pendingStudioEdits(location, sources(stored, probe("present", true)))).toBe("unsaved");
    }
  });

  test("a live writer that answers clean overrides a lingering draft", async () => {
    expect(await pendingStudioEdits(location, sources(changed, probe("present", false)))).toBeNull();
  });

  test("a live writer that stays silent cannot be shown clean: an empty or unreadable store is unknown", async () => {
    for (const stored of [null, draft(makeDocument()), "unreadable"] as const) {
      expect(await pendingStudioEdits(location, sources(stored, probe("present")))).toBe("unknown");
    }
  });

  test("a silent writer's draft that differs from its base is still pending", async () => {
    expect(await pendingStudioEdits(location, sources(changed, probe("present")))).toBe("draft");
  });

  test("an unreadable draft store with no writer, or a probe that fails, allows the action", async () => {
    expect(await pendingStudioEdits(location, sources("unreadable", probe("absent")))).toBeNull();
    expect(await pendingStudioEdits(location, sources("unreadable", unreadable))).toBeNull();
  });
});

describe("checkStudioEditsElsewhere", () => {
  test("names each cause and says nothing when the action may go ahead", async () => {
    expect(await checkStudioEditsElsewhere(location, sources(null, probe("present", true)))).toEqual({
      ok: false,
      message: UNSAVED_EDITS_ELSEWHERE_COPY,
    });
    expect(await checkStudioEditsElsewhere(location, sources(changed, probe("absent")))).toEqual({
      ok: false,
      message: LINGERING_DRAFT_COPY,
    });
    expect(await checkStudioEditsElsewhere(location, sources("unreadable", probe("present")))).toEqual({
      ok: false,
      message: EDITING_ELSEWHERE_COPY,
    });
    expect(await checkStudioEditsElsewhere(location, sources(null, probe("absent")))).toEqual({ ok: true });
  });

  test("a lingering draft hedges where a live writer's own answer is definite", () => {
    expect(UNSAVED_EDITS_ELSEWHERE_COPY).toBe("This clip has unsaved edits in the Studio. Open it and save, then try again.");
    expect(LINGERING_DRAFT_COPY).toBe("This clip may have unsaved edits in the Studio. Open it to check, then try again.");
  });
});

describe("checkStudioEditsForClips", () => {
  const clips = { userId: "user", projectId: "project", clipIds: ["a", "b", "c"] };
  const sourcesFor =
    (cause: { unsaved?: string[]; draft?: string[]; unknown?: string[] }) =>
    (clipId: string): PendingStudioEditsSources =>
      sources(
        cause.draft?.includes(clipId) ? changed : null,
        probe(cause.unknown?.includes(clipId) ? "present" : cause.unsaved?.includes(clipId) ? "present" : "absent", cause.unsaved?.includes(clipId) ? true : null),
      );

  test("clips with nothing pending go ahead", async () => {
    expect(await checkStudioEditsForClips(clips, { sourcesFor: sourcesFor({}) })).toEqual({ ok: true });
  });

  test("the whole batch is held, naming how many clips are pending and which", async () => {
    expect(await checkStudioEditsForClips(clips, { sourcesFor: sourcesFor({ unsaved: ["b"] }) })).toEqual({
      ok: false,
      message: UNSAVED_EDITS_ELSEWHERE_COPY,
      clipIds: ["b"],
    });
    expect(await checkStudioEditsForClips(clips, { sourcesFor: sourcesFor({ unsaved: ["a", "c"] }) })).toEqual({
      ok: false,
      message: "2 of these clips have unsaved edits in the Studio. Open them and save, then try again.",
      clipIds: ["a", "c"],
    });
  });

  test("lingering drafts hedge, and a silent writer is named last", async () => {
    expect(await checkStudioEditsForClips(clips, { sourcesFor: sourcesFor({ draft: ["a"] }) })).toEqual({
      ok: false,
      message: LINGERING_DRAFT_COPY,
      clipIds: ["a"],
    });
    expect(await checkStudioEditsForClips(clips, { sourcesFor: sourcesFor({ draft: ["a", "b"] }) })).toEqual({
      ok: false,
      message: "2 of these clips may have unsaved edits in the Studio. Open them to check, then try again.",
      clipIds: ["a", "b"],
    });
    expect(await checkStudioEditsForClips(clips, { sourcesFor: sourcesFor({ unknown: ["a", "b"] }) })).toEqual({
      ok: false,
      message: "2 of these clips are being edited in another tab. Save there first, then try again.",
      clipIds: ["a", "b"],
    });
    expect(await checkStudioEditsForClips(clips, { sourcesFor: sourcesFor({ unsaved: ["c"], draft: ["a"], unknown: ["b"] }) })).toEqual({
      ok: false,
      message: UNSAVED_EDITS_ELSEWHERE_COPY,
      clipIds: ["c"],
    });
  });

  test("one lock snapshot serves the whole batch", async () => {
    let queries = 0;
    const environment: EditorPresenceEnvironment = {
      now: () => 1_000,
      storage: null,
      locks: {
        query: async () => {
          queries += 1;
          return { held: [] };
        },
      },
    };
    expect(await checkStudioEditsForClips({ ...clips, clipIds: ["a", "b", "c", "d", "e"] }, { environment })).toEqual({ ok: true });
    expect(queries).toBe(1);
  });

  test("the error the callers throw carries the message", () => {
    expect(new StudioEditsPendingError("held").message).toBe("held");
  });
});

describe("editorPresence", () => {
  const leaseKey = editorLeaseKey("project", "clip");
  const memory = (initial: Record<string, string> = {}): StorageLike => {
    const values = new Map(Object.entries(initial));
    return {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => void values.set(key, value),
      removeItem: (key) => void values.delete(key),
    };
  };
  const lease = (expiresAt: number) => JSON.stringify({ ownerId: "other", expiresAt });
  const locks = (...names: string[]) => new Set(names);
  const env = (storage: StorageLike | null): EditorPresenceEnvironment => ({ now: () => 1_000, storage, locks: null });
  /** Readable, but every write throws, as under a full quota. */
  const unwritable = (): StorageLike => ({
    getItem: () => null,
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
    removeItem: () => undefined,
  });

  test("a live storage lease counts; an expired one does not", () => {
    expect(editorPresence(env(memory({ [leaseKey]: lease(5_000) })), null, "project", "clip")).toBe("present");
    expect(editorPresence(env(memory({ [leaseKey]: lease(500) })), null, "project", "clip")).toBe("absent");
    expect(editorPresence(env(memory()), null, "project", "clip")).toBe("absent");
  });

  test("a held Web Lock for this clip counts, which is how a writer shows up when it keeps no lease", () => {
    expect(editorPresence(env(null), locks(leaseKey), "project", "clip")).toBe("present");
    expect(editorPresence(env(memory()), locks(editorLeaseKey("project", "other-clip")), "project", "clip")).toBe("absent");
  });

  test("nobody can be called absent when storage cannot be written or a lock list cannot be read", () => {
    expect(editorPresence(env(null), null, "project", "clip")).toBe("undetectable");
    // Readable but unwritable storage: the coordinator would have made a writer degraded, which registers nowhere.
    expect(editorPresence(env(unwritable()), null, "project", "clip")).toBe("undetectable");
    expect(editorPresence(env(unwritable()), locks(), "project", "clip")).toBe("undetectable");
    expect(editorPresence(env(memory()), null, "project", "clip")).toBe("absent");
    expect(editorPresence(env(memory()), locks(), "project", "clip")).toBe("absent");
    const withLocks = { ...env(memory()), locks: { query: async () => ({ held: [] }) } };
    expect(editorPresence(withLocks, null, "project", "clip")).toBe("undetectable");
    expect(editorPresence(withLocks, locks(), "project", "clip")).toBe("absent");
  });

  test("the lock snapshot is null when the browser has no list or will not give it", async () => {
    expect(await snapshotEditorLocks({ now: () => 0, storage: null, locks: null })).toBeNull();
    expect(await snapshotEditorLocks({ now: () => 0, storage: null, locks: { query: unreadable } })).toBeNull();
    expect(
      await snapshotEditorLocks({ now: () => 0, storage: null, locks: { query: async () => ({ held: [{ name: leaseKey }, { name: null }] }) } }),
    ).toEqual(new Set([leaseKey]));
  });
});
