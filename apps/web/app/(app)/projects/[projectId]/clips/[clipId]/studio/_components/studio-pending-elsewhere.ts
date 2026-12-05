import { editorDocumentsEqual } from "@narriflow/validators";
import {
  canWriteEditorStorage,
  editorLeaseKey,
  loadEditorDraft,
  readEditorLease,
  type StorageLike,
  type StoredEditorDraft,
} from "./local-editor-draft";
import {
  decidePendingEdits,
  type OtherWriterPresence,
  type OtherWriterProbe,
  type PendingStudioEdits,
} from "./studio-pending-rule";
import { queryLiveWriterUnsaved } from "./studio-writer-query";

/**
 * Anything that reads the clip's saved editor document on the server (the project page's Render, Export,
 * Duplicate, title ideas, Dub) asks first, because boundary commits mean the saved copy can be arbitrarily
 * behind a Studio tab. The rule itself is `decidePendingEdits`; this file is how the project page looks.
 */

export interface StudioEditsLocation {
  userId: string;
  projectId: string;
  clipId: string;
}

export interface PendingStudioEditsSources {
  /** Rejects when the draft store cannot be read. */
  loadDraft(): Promise<StoredEditorDraft | null>;
  /** Finds and asks the tab that writes this clip. */
  probeWriter(): Promise<OtherWriterProbe>;
}

export const UNSAVED_EDITS_ELSEWHERE_COPY =
  "This clip has unsaved edits in the Studio. Open it and save, then try again.";
export const LINGERING_DRAFT_COPY = "This clip may have unsaved edits in the Studio. Open it to check, then try again.";
export const EDITING_ELSEWHERE_COPY = "This clip is being edited in another tab. Save there first, then try again.";

interface LockQuery {
  query(): Promise<{ held?: ReadonlyArray<{ name?: string | null }> }>;
}

export interface EditorPresenceEnvironment {
  now(): number;
  /** Where a lease can be read, and whether the coordinator could write one (`canWriteEditorStorage`). */
  storage: StorageLike | null;
  locks: LockQuery | null;
}

/** The names of the Web Locks held right now; `null` when the browser has no lock list or will not give it. */
export type LockSnapshot = ReadonlySet<string> | null;

/** The page's own storage and lock manager; each is absent where the browser blocks it. */
export function browserEditorPresence(): EditorPresenceEnvironment {
  let storage: StorageLike | null = null;
  try {
    storage = typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    storage = null;
  }
  const locks = typeof navigator !== "undefined" && navigator.locks ? navigator.locks : null;
  return { now: () => Date.now(), storage, locks };
}

/** One look at the held locks. A batch takes it once and reads every clip from it. */
export async function snapshotEditorLocks(environment: EditorPresenceEnvironment): Promise<LockSnapshot> {
  if (!environment.locks) return null;
  try {
    const snapshot = await environment.locks.query();
    return new Set((snapshot.held ?? []).flatMap((lock) => (lock.name ? [lock.name] : [])));
  } catch {
    // A lock list the browser will not give says nothing about who writes.
    return null;
  }
}

/**
 * A Studio writes under a Web Lock named for the clip, and keeps a localStorage lease only where Web Locks are
 * unavailable. The coordinator grants a degraded writer, which registers nowhere, only when storage writes
 * fail, so this mirrors it: no live lease or held lock, and either storage cannot be written or the browser
 * has Web Locks whose list it will not give, means a writer could exist unseen.
 */
export function editorPresence(
  environment: EditorPresenceEnvironment,
  locks: LockSnapshot,
  projectId: string,
  clipId: string,
): OtherWriterPresence {
  const leaseKey = editorLeaseKey(projectId, clipId);
  if (environment.storage) {
    const lease = readEditorLease(environment.storage, leaseKey);
    if (lease && lease.expiresAt > environment.now()) return "present";
  }
  if (locks?.has(leaseKey)) return "present";
  // The coordinator's own probe for this clip: where it fails a writer is degraded and registers nowhere.
  if (!environment.storage || !canWriteEditorStorage(environment.storage, projectId, clipId)) return "undetectable";
  if (environment.locks !== null && locks === null) return "undetectable";
  return "absent";
}

/**
 * Finds the tab that writes this clip and asks it. A detected writer is unique, so its first answer is the
 * answer. When none can be detected the browser has no way to make writers exclusive: ask anyway, hear every
 * reply, and let any dirty one count.
 */
export async function probeOtherWriter(input: {
  environment: EditorPresenceEnvironment;
  projectId: string;
  clipId: string;
  locks?: LockSnapshot;
  /** The asking tab's own coordination id, so its own reply is not counted as another writer's. */
  ignoreOwnerId?: string;
  ask?: typeof queryLiveWriterUnsaved;
}): Promise<OtherWriterProbe> {
  const { environment, projectId, clipId, ignoreOwnerId, ask = queryLiveWriterUnsaved } = input;
  const locks = input.locks === undefined ? await snapshotEditorLocks(environment) : input.locks;
  const presence = editorPresence(environment, locks, projectId, clipId);
  if (presence === "absent") return { presence, unsaved: null };
  return {
    presence,
    unsaved: await ask(projectId, clipId, { collectAll: presence === "undetectable", ignoreOwnerId }),
  };
}

export function browserPendingEditsSources(
  location: StudioEditsLocation,
  shared: { environment?: EditorPresenceEnvironment; locks?: LockSnapshot } = {},
): PendingStudioEditsSources {
  return {
    loadDraft: () => loadEditorDraft(location.userId, location.projectId, location.clipId),
    probeWriter: () =>
      probeOtherWriter({
        environment: shared.environment ?? browserEditorPresence(),
        projectId: location.projectId,
        clipId: location.clipId,
        locks: shared.locks,
      }),
  };
}

export async function pendingStudioEdits(
  location: StudioEditsLocation,
  sources: PendingStudioEditsSources = browserPendingEditsSources(location),
): Promise<PendingStudioEdits> {
  return decidePendingEdits({
    probeWriter: sources.probeWriter,
    draftDiffers: async () => {
      const stored = await sources.loadDraft();
      return stored !== null && !editorDocumentsEqual(stored.document, stored.baseDocument);
    },
  });
}

/** The shape `ClipActionsMenu.beforeServerRead` and the Studio's checkpoint share. */
export type StudioEditsCheck = { ok: true } | { ok: false; message: string };

export async function checkStudioEditsElsewhere(
  location: StudioEditsLocation,
  sources?: PendingStudioEditsSources,
): Promise<StudioEditsCheck> {
  const pending = await pendingStudioEdits(location, sources);
  if (pending === "unsaved") return { ok: false, message: UNSAVED_EDITS_ELSEWHERE_COPY };
  if (pending === "draft") return { ok: false, message: LINGERING_DRAFT_COPY };
  if (pending === "unknown") return { ok: false, message: EDITING_ELSEWHERE_COPY };
  return { ok: true };
}

/** Thrown by a project-page action that stopped because a Studio may hold edits the cloud lacks; its message is the copy to show. */
export class StudioEditsPendingError extends Error {}

export type StudioEditsBatchCheck = { ok: true } | { ok: false; message: string; clipIds: string[] };

/**
 * A batch (render several clips, retry failed renders) reads every clip's saved document, so one clip with
 * pending Studio edits holds the whole batch rather than rendering a mix of current and stale clips. The
 * message says how many are pending; `clipIds` names them. The most definite cause comes first: the writer's
 * own "unsaved", then a lingering draft, then a silent writer. One lock snapshot serves every clip.
 */
export async function checkStudioEditsForClips(
  input: { userId: string; projectId: string; clipIds: readonly string[] },
  options: {
    sourcesFor?: (clipId: string) => PendingStudioEditsSources;
    environment?: EditorPresenceEnvironment;
  } = {},
): Promise<StudioEditsBatchCheck> {
  const clipIds = [...new Set(input.clipIds)];
  let sourcesFor = options.sourcesFor;
  if (!sourcesFor) {
    const environment = options.environment ?? browserEditorPresence();
    const locks = await snapshotEditorLocks(environment);
    sourcesFor = (clipId) =>
      browserPendingEditsSources({ userId: input.userId, projectId: input.projectId, clipId }, { environment, locks });
  }
  const pending = await Promise.all(
    clipIds.map(async (clipId) => {
      const location = { userId: input.userId, projectId: input.projectId, clipId };
      return { clipId, pending: await pendingStudioEdits(location, sourcesFor(clipId)) };
    }),
  );
  const named = (cause: PendingStudioEdits) => pending.filter((entry) => entry.pending === cause).map((entry) => entry.clipId);
  const unsaved = named("unsaved");
  const draft = named("draft");
  const unknown = named("unknown");
  if (unsaved.length > 0) {
    return {
      ok: false,
      clipIds: unsaved,
      message:
        unsaved.length === 1
          ? UNSAVED_EDITS_ELSEWHERE_COPY
          : `${unsaved.length} of these clips have unsaved edits in the Studio. Open them and save, then try again.`,
    };
  }
  if (draft.length > 0) {
    return {
      ok: false,
      clipIds: draft,
      message:
        draft.length === 1
          ? LINGERING_DRAFT_COPY
          : `${draft.length} of these clips may have unsaved edits in the Studio. Open them to check, then try again.`,
    };
  }
  if (unknown.length > 0) {
    return {
      ok: false,
      clipIds: unknown,
      message:
        unknown.length === 1
          ? EDITING_ELSEWHERE_COPY
          : `${unknown.length} of these clips are being edited in another tab. Save there first, then try again.`,
    };
  }
  return { ok: true };
}
