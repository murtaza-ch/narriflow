import { expect, test } from "bun:test";
import {
  DEFAULT_CAPTION_PRESET,
  editorDocumentSchema,
  editorDocumentsEqual,
  studioEditsSchema,
  type EditorDocument,
} from "@narriflow/validators";
import { saveIssueFor } from "./save-issue";
import { checkpointBeforeLeaving } from "./studio-leave";
import { createBrowserStudioSessionLifecycle } from "./studio-editing-session-lifecycle-browser";
import { pendingStudioEdits } from "./studio-pending-elsewhere";
import type { OtherWriterProbe } from "./studio-pending-rule";
import {
  CLOSE_CHECKPOINT_TIMEOUT_MS,
  TAKEOVER_READ_TIMEOUT_MS,
  createStudioEditingSession,
  type StudioCloudSaveOutcome,
  type StudioCloudResetOutcome,
  type StudioCoordinationParticipant,
  type StudioOperationResult,
  type StudioDraftRecord,
  type StudioSessionDependencies,
  type StudioSessionSnapshot,
} from "./studio-editing-session";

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

function makeTimedDocument(): EditorDocument {
  const sceneId = "8ab9d330-688f-4574-932c-27ac661245c1";
  return editorDocumentSchema.parse({
    version: 1,
    ...makeDocument(),
    sceneBlocks: [{
      schemaVersion: 1,
      id: sceneId,
      anchorSec: 4,
      durationSec: 2,
      content: { kind: "color", color: "#111827" },
      motion: { entrance: "fade", exit: "scale-out", durationSec: 0.5 },
      templateSnapshot: null,
    }],
    censorSegments: [{
      schemaVersion: 1,
      id: "dbb670b3-e28a-4514-bf2d-63e56608a4d0",
      sourceWordIds: ["word-1"],
      sourceStartSec: 14,
      sourceEndSec: 14.5,
      treatment: "beep",
      paddingSec: 0.1,
      beepSettings: { frequencyHz: 1_000, levelDb: -12 },
      captionMaskPolicy: null,
      suggestionFingerprint: "a".repeat(64),
      policyVersion: "profanity-v1",
      enabled: true,
    }],
    mediaMotions: [{
      schemaVersion: 1,
      id: "2adf79cc-35b2-4de5-85dc-c9ed197763e4",
      target: { kind: "scene_block", sceneBlockId: sceneId },
      startSec: 4,
      endSec: 6,
      entrance: "scale-in",
      exit: "fade",
      enabled: true,
    }],
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

class ControlledCloud {
  readonly saves: Array<{
    baseRevision: number;
    document: EditorDocument;
    result: ReturnType<typeof deferred<StudioCloudSaveOutcome>>;
  }> = [];
  readonly resets: Array<{
    baseRevision: number;
    result: ReturnType<typeof deferred<StudioCloudResetOutcome>>;
  }> = [];
  readonly keepalives: Array<{
    baseRevision: number;
    document: EditorDocument;
  }> = [];
  private nextHeadLoad: ReturnType<
    typeof deferred<{ revision: number; document: EditorDocument }>
  > | null = null;

  constructor(
    private revision: number,
    private document: EditorDocument,
  ) {}

  headLoads = 0;

  loadHead = async () => {
    this.headLoads += 1;
    const pending = this.nextHeadLoad;
    if (pending) {
      this.nextHeadLoad = null;
      return pending.promise;
    }
    return {
      revision: this.revision,
      document: structuredClone(this.document),
    };
  };

  save: StudioSessionDependencies["cloud"]["save"] = (input) => {
    const result = deferred<StudioCloudSaveOutcome>();
    this.saves.push({
      baseRevision: input.baseRevision,
      document: structuredClone(input.document),
      result,
    });
    if (
      input.baseRevision !== this.revision &&
      editorDocumentsEqual(input.document, this.document)
    ) {
      result.resolve({
        kind: "saved",
        revision: this.revision,
        document: structuredClone(this.document),
      });
    }
    return result.promise;
  };

  acknowledge(index: number, revision: number): void {
    const save = this.saves[index];
    if (!save) throw new Error(`Missing save ${index}`);
    this.revision = revision;
    this.document = structuredClone(save.document);
    save.result.resolve({
      kind: "saved",
      revision,
      document: structuredClone(save.document),
    });
  }

  respond(index: number, outcome: StudioCloudSaveOutcome): void {
    const save = this.saves[index];
    if (!save) throw new Error(`Missing save ${index}`);
    save.result.resolve(outcome);
  }

  setHead(revision: number, document: EditorDocument): void {
    this.revision = revision;
    this.document = structuredClone(document);
  }

  deferHeadLoad() {
    const result = deferred<{ revision: number; document: EditorDocument }>();
    this.nextHeadLoad = result;
    return result;
  }

  commitButLoseResponse(index: number, revision: number): void {
    const save = this.saves[index];
    if (!save) throw new Error(`Missing save ${index}`);
    this.revision = revision;
    this.document = structuredClone(save.document);
    save.result.resolve({ kind: "transient", reason: "network" });
  }

  reset: StudioSessionDependencies["cloud"]["reset"] = (input) => {
    const result = deferred<StudioCloudResetOutcome>();
    this.resets.push({ baseRevision: input.baseRevision, result });
    return result.promise;
  };

  keepalive: StudioSessionDependencies["cloud"]["keepalive"] = (input) => {
    this.keepalives.push({
      baseRevision: input.baseRevision,
      document: structuredClone(input.document),
    });
  };
}

class ManualRuntime {
  nowMs = 100;
  online = true;
  private nextTimerId = 1;
  private readonly timers = new Map<
    number,
    { at: number; callback: () => void }
  >();
  private readonly onlineListeners = new Set<(online: boolean) => void>();

  now = () => this.nowMs;
  createId = () => "writer";
  random = () => 0.5;
  isOnline = () => this.online;
  setTimeout = (callback: () => void, delayMs: number) => {
    const id = this.nextTimerId;
    this.nextTimerId += 1;
    this.timers.set(id, { at: this.nowMs + delayMs, callback });
    return id;
  };
  clearTimeout = (id: number) => {
    this.timers.delete(id);
  };
  subscribeOnline = (listener: (online: boolean) => void) => {
    this.onlineListeners.add(listener);
    return () => this.onlineListeners.delete(listener);
  };

  advance(ms: number): void {
    const target = this.nowMs + ms;
    while (true) {
      const due = [...this.timers.entries()]
        .filter(([, timer]) => timer.at <= target)
        .sort((left, right) => left[1].at - right[1].at)[0];
      if (!due) break;
      this.timers.delete(due[0]);
      this.nowMs = due[1].at;
      due[1].callback();
    }
    this.nowMs = target;
  }

  setOnline(online: boolean): void {
    this.online = online;
    for (const listener of this.onlineListeners) listener(online);
  }
}

function waitForSnapshot(
  session: ReturnType<typeof createStudioEditingSession>,
  predicate: (snapshot: StudioSessionSnapshot) => boolean,
): Promise<StudioSessionSnapshot> {
  const current = session.getSnapshot();
  if (predicate(current)) return Promise.resolve(current);
  return new Promise((resolve) => {
    const unsubscribe = session.subscribe(() => {
      const next = session.getSnapshot();
      if (!predicate(next)) return;
      unsubscribe();
      resolve(next);
    });
  });
}

async function waitUntil(predicate: () => boolean): Promise<void> {
  for (let turn = 0; turn < 100; turn += 1) {
    if (predicate()) return;
    await Promise.resolve();
  }
  throw new Error("Condition did not become true");
}

interface SessionHooks {
  /** Receives the participant the session registers with coordination. */
  capture?: (participant: StudioCoordinationParticipant) => void;
  /** Holds coordination.start until it resolves, so the session stays "starting" with ownership pending. */
  gateStart?: Promise<void>;
}

function startSession(
  cloud: ControlledCloud,
  runtime = new ManualRuntime(),
  ownership: "writer" | "reader" | "degraded" = "writer",
  drafts: StudioSessionDependencies["drafts"] = {
    load: async () => null,
    write: async () => "written",
    remove: async () => "removed",
  },
  probeOtherWriter?: () => Promise<OtherWriterProbe>,
  hooks: SessionHooks = {},
) {
  return createStudioEditingSession(
    {
      userId: "user",
      projectId: "project",
      clipId: "clip",
      cloudRevision: 3,
      document: makeDocument(),
      segments: [],
    },
    {
      drafts,
      coordination: {
        start: async (participant) => {
          hooks.capture?.(participant);
          await hooks.gateStart;
          return { kind: ownership, generation: 1 };
        },
        takeOver: async () => ({
          kind: "acquired",
          generation: 2,
          forced: false,
        }),
        close: () => undefined,
        ...(probeOtherWriter ? { probeOtherWriter } : {}),
      },
      cloud,
      runtime,
    },
  );
}

async function makeSession(...args: Parameters<typeof startSession>) {
  const session = startSession(...args);
  await waitForSnapshot(session, (snapshot) => snapshot.status === "ready");
  return session;
}

test("checkpoints every timed-edit family without narrowing the document", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud);
  const timed = makeTimedDocument();
  session.dispatch({ type: "document.edit", action: {
    type: "insertSceneBlock",
    scene: timed.sceneBlocks[0]!,
  } });
  session.dispatch({ type: "document.edit", action: {
    type: "insertCensorSegment",
    segment: timed.censorSegments[0]!,
  } });
  session.dispatch({ type: "document.edit", action: {
    type: "insertMediaMotion",
    motion: timed.mediaMotions[0]!,
  } });

  const checkpoint = session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 1);
  expect(cloud.saves[0]?.document).toEqual(timed);
  cloud.acknowledge(0, 4);
  expect(await checkpoint).toEqual({ kind: "cloud-current", revision: 4 });
});

test("ignores an older document-generation response and serializes one latest follow-up", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud);

  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/a.mp4" },
  });
  const checkpoint = session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 1);
  expect(cloud.saves).toHaveLength(1);

  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/b.mp4" },
  });
  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/c.mp4" },
  });
  expect(cloud.saves).toHaveLength(1);

  cloud.acknowledge(0, 4);
  await waitUntil(() => cloud.saves.length === 2);
  expect(session.getSnapshot().document.brollUrl).toBe(
    "https://cdn.example.com/c.mp4",
  );
  expect(cloud.saves[1]?.baseRevision).toBe(4);
  expect(cloud.saves[1]?.document.brollUrl).toBe(
    "https://cdn.example.com/c.mp4",
  );

  cloud.acknowledge(1, 5);
  expect(await checkpoint).toEqual({ kind: "cloud-current", revision: 5 });
  expect(session.getSnapshot().cloud).toMatchObject({
    state: "current",
    revision: 5,
    dirty: false,
  });
});

test("retries a lost response with the same idempotent checkpoint envelope", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime);
  session.dispatch({
    type: "document.edit",
    action: {
      type: "setBrollUrl",
      brollUrl: "https://cdn.example.com/committed.mp4",
    },
  });
  const checkpoint = session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 1);

  cloud.commitButLoseResponse(0, 4);
  await waitForSnapshot(
    session,
    (snapshot) => snapshot.cloud.state === "retrying",
  );
  runtime.advance(999);
  await Promise.resolve();
  expect(cloud.saves).toHaveLength(1);
  runtime.advance(1);
  await waitUntil(() => cloud.saves.length === 2);
  expect(cloud.saves[1]).toMatchObject({
    baseRevision: 3,
    document: { brollUrl: "https://cdn.example.com/committed.mp4" },
  });

  expect(await checkpoint).toEqual({ kind: "cloud-current", revision: 4 });
  expect(cloud.saves).toHaveLength(2);
});

test("reset blocks edits, drains the checkpoint chain, and requires reload", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud);
  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/a.mp4" },
  });

  const reset = session.perform({ type: "reset-to-original" });
  expect(
    session.dispatch({
      type: "document.edit",
      action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/b.mp4" },
    }),
  ).toEqual({ accepted: false, reason: "starting" });
  await waitUntil(() => cloud.saves.length === 1);
  expect(cloud.resets).toHaveLength(0);

  cloud.acknowledge(0, 4);
  await waitUntil(() => cloud.resets.length === 1);
  expect(cloud.resets[0]?.baseRevision).toBe(4);
  cloud.resets[0]?.result.resolve({
    kind: "reset",
    revision: 5,
    document: makeDocument(),
  });

  expect(await reset).toEqual({
    kind: "reset-complete",
    revision: 5,
    document: makeDocument(),
    reloadRequired: true,
  });
  expect(session.getSnapshot().status).toBe("closed");
});

test("retries a transient reset and lets explicit Save wake it immediately", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime);
  const reset = session.perform({ type: "reset-to-original" });
  await waitUntil(() => cloud.resets.length === 1);
  cloud.resets[0]?.result.resolve({ kind: "transient", reason: "server" });
  await waitForSnapshot(session, (snapshot) => snapshot.cloud.state === "retrying");
  expect(cloud.resets).toHaveLength(1);

  expect(await session.perform({ type: "checkpoint-cloud" })).toEqual({
    kind: "cloud-current",
    revision: 3,
  });
  await waitUntil(() => cloud.resets.length === 2);
  cloud.resets[1]?.result.resolve({
    kind: "reset",
    revision: 4,
    document: makeDocument(),
  });
  expect(await reset).toMatchObject({
    kind: "reset-complete",
    revision: 4,
    reloadRequired: true,
  });
});

test("reconnect wakes an offline reset without waiting for backoff", async () => {
  const runtime = new ManualRuntime();
  runtime.online = false;
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime);
  const reset = session.perform({ type: "reset-to-original" });
  await waitForSnapshot(session, (snapshot) => snapshot.cloud.state === "offline");
  expect(cloud.resets).toHaveLength(0);

  runtime.setOnline(true);
  await waitUntil(() => cloud.resets.length === 1);
  cloud.resets[0]?.result.resolve({
    kind: "reset",
    revision: 4,
    document: makeDocument(),
  });
  expect(await reset).toMatchObject({ kind: "reset-complete", revision: 4 });
});

test("close is idempotent and never starts keepalive beside a regular save", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud);
  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/a.mp4" },
  });
  const checkpoint = session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 1);

  expect(await session.perform({ type: "close", reason: "pagehide" })).toEqual({
    kind: "closed",
  });
  expect(cloud.keepalives).toHaveLength(0);
  cloud.acknowledge(0, 4);
  await Promise.resolve();
  expect(session.getSnapshot().status).toBe("closed");
  expect(await session.perform({ type: "close", reason: "unmount" })).toEqual({
    kind: "closed",
  });
  expect(await checkpoint).toEqual({ kind: "cloud-blocked", reason: "closed" });
});

test("close attempts one keepalive only when dirty and no regular save is active", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud);
  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/a.mp4" },
  });

  await session.perform({ type: "close", reason: "pagehide" });
  expect(cloud.keepalives).toEqual([
    {
      baseRevision: 3,
      document: expect.objectContaining({
        brollUrl: "https://cdn.example.com/a.mp4",
      }),
    },
  ]);
});

test("closing on unmount saves through the regular save path and never uses keepalive", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const removed: unknown[] = [];
  const session = await makeSession(cloud, new ManualRuntime(), "writer", {
    load: async () => null,
    write: async () => "written",
    remove: async (key) => {
      removed.push(key);
      return "removed";
    },
  });
  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/a.mp4" },
  });

  const closing = session.perform({ type: "close", reason: "unmount" });
  await waitUntil(() => cloud.saves.length === 1);
  expect(cloud.saves[0]).toMatchObject({
    baseRevision: 3,
    document: { brollUrl: "https://cdn.example.com/a.mp4" },
  });
  cloud.acknowledge(0, 4);

  expect(await closing).toEqual({ kind: "closed" });
  expect(cloud.keepalives).toHaveLength(0);
  expect(session.getSnapshot().status).toBe("closed");
  expect(session.getSnapshot().cloud).toMatchObject({ revision: 4, dirty: false });
  // Saved and current: nothing newer than the cloud copy is left on the device.
  expect(removed).not.toEqual([]);
});

test("closing on unmount keeps an in-flight save's response and still sends the newest edit", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud);
  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/a.mp4" },
  });
  const checkpoint = session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 1);
  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/b.mp4" },
  });

  const closing = session.perform({ type: "close", reason: "unmount" });
  cloud.acknowledge(0, 4);
  await waitUntil(() => cloud.saves.length === 2);
  // Built on the acknowledged revision: the first response was not dropped into a conflict.
  expect(cloud.saves[1]).toMatchObject({
    baseRevision: 4,
    document: { brollUrl: "https://cdn.example.com/b.mp4" },
  });
  cloud.acknowledge(1, 5);

  expect(await closing).toEqual({ kind: "closed" });
  await checkpoint;
  expect(cloud.keepalives).toHaveLength(0);
  expect(session.getSnapshot().cloud).toMatchObject({ revision: 5, dirty: false });
});

test("closing on unmount gives up after the checkpoint timeout and leaves the Device Draft", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const written: Array<{ document: unknown; baseRevision: number }> = [];
  const session = await makeSession(cloud, runtime, "writer", {
    load: async () => null,
    write: async (record) => {
      written.push({ document: record.document, baseRevision: record.baseRevision });
      return "written";
    },
    remove: async () => "removed",
  });
  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/a.mp4" },
  });

  const closing = session.perform({ type: "close", reason: "unmount" });
  await waitUntil(() => cloud.saves.length === 1);
  runtime.advance(CLOSE_CHECKPOINT_TIMEOUT_MS);

  expect(await closing).toEqual({ kind: "closed" });
  expect(cloud.keepalives).toHaveLength(0);
  expect(written.at(-1)).toMatchObject({
    baseRevision: 3,
    document: expect.objectContaining({ brollUrl: "https://cdn.example.com/a.mp4" }),
  });
});

test("a page hide during an unmount checkpoint closes at once", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud);
  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/a.mp4" },
  });
  const closing = session.perform({ type: "close", reason: "unmount" });
  await waitUntil(() => cloud.saves.length === 1);

  expect(await session.perform({ type: "close", reason: "pagehide" })).toEqual({ kind: "closed" });
  expect(await closing).toEqual({ kind: "closed" });
  expect(session.getSnapshot().status).toBe("closed");
});

test("a close-time write that cannot be sent leaves the Device Draft as the recoverable copy", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  // The transport reports nothing sent (no token snapshot, body over the keepalive budget).
  cloud.keepalive = () => undefined;
  const removed: unknown[] = [];
  const written: Array<{ document: unknown; baseRevision: number }> = [];
  const session = await makeSession(cloud, new ManualRuntime(), "writer", {
    load: async () => null,
    write: async (record) => {
      written.push({ document: record.document, baseRevision: record.baseRevision });
      return "written";
    },
    remove: async (key) => {
      removed.push(key);
      return "removed";
    },
  });
  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/a.mp4" },
  });

  await session.perform({ type: "close", reason: "pagehide" });

  expect(removed).toEqual([]);
  expect(written.at(-1)).toMatchObject({
    baseRevision: 3,
    document: expect.objectContaining({ brollUrl: "https://cdn.example.com/a.mp4" }),
  });
});

test("close rejects new edits while its final Device Draft is still writing", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const runtime = new ManualRuntime();
  const draftWrite = deferred<"written" | "stale">();
  const session = await makeSession(
    cloud,
    runtime,
    "writer",
    {
      load: async () => null,
      write: async () => draftWrite.promise,
      remove: async () => "removed",
    },
  );
  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/a.mp4" },
  });
  const close = session.perform({ type: "close", reason: "unmount" });
  // The checkpoint is stuck behind the Device Draft write; the timeout releases the close.
  runtime.advance(CLOSE_CHECKPOINT_TIMEOUT_MS);
  await waitUntil(() => session.getSnapshot().status === "closed");
  expect(
    session.dispatch({
      type: "document.edit",
      action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/b.mp4" },
    }),
  ).toEqual({ accepted: false, reason: "closed" });
  draftWrite.resolve("written");
  expect(await close).toEqual({ kind: "closed" });
});

test("closing after the Studio already waited to leave does not wait again", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime);
  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/a.mp4" },
  });
  // No clock advance: a close that waited for the checkpoint would never settle here.
  expect(await session.perform({ type: "close", reason: "navigation" })).toEqual({ kind: "closed" });
  expect(session.getSnapshot().status).toBe("closed");
});

test("closing while offline does not wait for a checkpoint that cannot run", async () => {
  const runtime = new ManualRuntime();
  runtime.online = false;
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime);
  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/a.mp4" },
  });
  expect(await session.perform({ type: "close", reason: "unmount" })).toEqual({ kind: "closed" });
  expect(cloud.saves).toHaveLength(0);
});

test("reconnect wakes an offline checkpoint immediately", async () => {
  const runtime = new ManualRuntime();
  runtime.online = false;
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime);
  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/a.mp4" },
  });
  const checkpoint = session.perform({ type: "checkpoint-cloud" });
  await waitForSnapshot(session, (snapshot) => snapshot.cloud.state === "offline");
  expect(cloud.saves).toHaveLength(0);

  runtime.setOnline(true);
  await waitUntil(() => cloud.saves.length === 1);
  cloud.acknowledge(0, 4);
  expect(await checkpoint).toEqual({ kind: "cloud-current", revision: 4 });
});

test("explicit Save wakes a retry immediately without creating overlap", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime);
  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/a.mp4" },
  });
  const firstWaiter = session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 1);
  cloud.respond(0, { kind: "transient", reason: "server" });
  await waitForSnapshot(session, (snapshot) => snapshot.cloud.state === "retrying");

  const explicitSave = session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 2);
  expect(cloud.saves[1]?.baseRevision).toBe(3);
  cloud.acknowledge(1, 4);
  expect(await Promise.all([firstWaiter, explicitSave])).toEqual([
    { kind: "cloud-current", revision: 4 },
    { kind: "cloud-current", revision: 4 },
  ]);
});

test("a semantic rejection preserves editing and a corrected version can checkpoint", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud);
  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/bad.mp4" },
  });
  const rejected = session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 1);
  cloud.respond(0, { kind: "rejected", code: "unsafe_media_url" });
  expect(await rejected).toEqual({
    kind: "cloud-blocked",
    reason: "semantic-rejection",
    code: "unsafe_media_url",
  });
  expect(session.getSnapshot()).toMatchObject({
    durability: { device: "durable" },
    capabilities: { mutate: true },
    cloud: { state: "rejected", dirty: true },
  });

  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/good.mp4" },
  });
  const corrected = session.perform({ type: "prepare-cloud-revision" });
  await waitUntil(() => cloud.saves.length === 2);
  cloud.acknowledge(1, 4);
  expect(await corrected).toEqual({ kind: "cloud-prepared", revision: 4 });
});

test("a rejection keeps the server's message and details for the save status", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud);
  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/bad.mp4" },
  });
  void session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 1);
  cloud.respond(0, {
    kind: "rejected",
    code: "plan_feature_required",
    message: "Scenes need Creator",
    details: { feature: "brand.scenes" },
  });
  const snapshot = await waitForSnapshot(session, (next) => next.cloud.state === "rejected");
  expect(snapshot.cloud.rejection).toEqual({
    message: "Scenes need Creator",
    details: { feature: "brand.scenes" },
  });
});

test("retry-cloud-save sends the kept edits again after sign-in is lost", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud);
  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/a.mp4" },
  });
  void session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 1);
  cloud.respond(0, { kind: "authentication-lost" });
  await waitForSnapshot(session, (next) => next.cloud.state === "authentication-lost");

  expect(await session.perform({ type: "retry-cloud-save" })).toEqual({ kind: "cloud-retrying" });
  await waitUntil(() => cloud.saves.length === 2);
  expect(cloud.saves[1]?.document.brollUrl).toBe("https://cdn.example.com/a.mp4");
  cloud.acknowledge(1, 4);
  await waitForSnapshot(session, (next) => next.cloud.state === "current");
});

test("retry-cloud-save has nothing to do when the save is not blocked", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud);
  expect(await session.perform({ type: "retry-cloud-save" })).toEqual({
    kind: "unavailable",
    reason: "invalid-state",
  });
});

test("revert-to-cloud returns to the saved version as an edit that Undo reverses", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud);
  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/bad.mp4" },
  });
  void session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 1);
  cloud.respond(0, { kind: "rejected", code: "plan_feature_required" });
  await waitForSnapshot(session, (next) => next.cloud.state === "rejected");
  await new Promise((done) => setTimeout(done, 0));

  expect(await session.perform({ type: "revert-to-cloud" })).toEqual({
    kind: "cloud-reverted",
    revision: 3,
  });
  const snapshot = session.getSnapshot();
  expect(snapshot.document.brollUrl).toBeNull();
  expect(snapshot.cloud).toMatchObject({ state: "current", dirty: false, revision: 3 });
  expect(snapshot.history.canUndo).toBe(true);
  expect(await session.perform({ type: "revert-to-cloud" })).toEqual({
    kind: "unavailable",
    reason: "invalid-state",
  });

  session.dispatch({ type: "history.undo" });
  expect(session.getSnapshot().document.brollUrl).toBe("https://cdn.example.com/bad.mp4");
  expect(session.getSnapshot().cloud).toMatchObject({ dirty: true });
});

test("revert-to-cloud is refused while a save is in flight and cannot be overtaken by it", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud);
  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/a.mp4" },
  });
  void session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 1);
  expect(session.getSnapshot().cloud.state).toBe("saving");

  expect(await session.perform({ type: "revert-to-cloud" })).toEqual({
    kind: "unavailable",
    reason: "invalid-state",
  });
  cloud.acknowledge(0, 4);
  await waitForSnapshot(session, (next) => next.cloud.state === "current");
  expect(session.getSnapshot().document.brollUrl).toBe("https://cdn.example.com/a.mp4");
});

test("retry-cloud-save after a rejection makes one attempt per call", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud);
  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/a.mp4" },
  });
  void session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 1);
  cloud.respond(0, { kind: "rejected", code: "plan_feature_required" });
  await waitForSnapshot(session, (next) => next.cloud.state === "rejected");

  // Still refused after the first retry: no loop, the status stays rejected.
  expect(await session.perform({ type: "retry-cloud-save" })).toEqual({ kind: "cloud-retrying" });
  await waitUntil(() => cloud.saves.length === 2);
  cloud.respond(1, { kind: "rejected", code: "plan_feature_required" });
  await waitForSnapshot(session, (next) => next.cloud.state === "rejected");
  await Promise.resolve();
  expect(cloud.saves).toHaveLength(2);

  // The plan was upgraded: the next click saves the same kept edits.
  expect(await session.perform({ type: "retry-cloud-save" })).toEqual({ kind: "cloud-retrying" });
  await waitUntil(() => cloud.saves.length === 3);
  cloud.acknowledge(2, 4);
  await waitForSnapshot(session, (next) => next.cloud.state === "current");
});

test("removing dangling B-roll placements lets the next explicit save succeed", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime);
  const placementId = "00000000-0000-4000-8000-000000000001";
  const placement = {
    id: placementId,
    asset: {
      kind: "visual_asset" as const,
      id: "00000000-0000-4000-8000-000000000002",
      fingerprint: "a".repeat(64),
    },
    startSec: 1,
    endSec: 3,
    fit: "cover" as const,
  };
  const withBroll = (visualBroll: Array<typeof placement>) =>
    ({
      type: "setStudioEdits",
      studioEdits: { ...session.getSnapshot().document.studioEdits, visualBroll },
    }) as const;
  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/a.mp4" },
  });
  session.dispatch({ type: "document.edit", action: withBroll([placement]) });
  void session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 1);
  cloud.respond(0, {
    kind: "rejected",
    code: "visual_broll_asset_invalid",
    details: { placementIds: [placementId] },
  });
  const blocked = await waitForSnapshot(session, (next) => next.cloud.state === "rejected");
  expect(saveIssueFor(blocked.cloud, blocked.status)).toMatchObject({
    kind: "missing-media",
    layers: { placementIds: [placementId] },
  });

  // What the "Remove missing media" action dispatches: an ordinary edit. It clears the stopped state and waits
  // on this device until a boundary (here an explicit save) commits it.
  session.dispatch({ type: "document.edit", action: withBroll([]) });
  expect(session.getSnapshot().cloud.state).toBe("pending");
  runtime.advance(10 * 60_000);
  await Promise.resolve();
  expect(cloud.saves).toHaveLength(1);
  void session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 2);
  expect(cloud.saves[1]?.document.studioEdits.visualBroll).toEqual([]);
  cloud.acknowledge(1, 4);
  await waitForSnapshot(session, (next) => next.cloud.state === "current");
});

test("merges disjoint cloud changes after a revision conflict and resets history", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud);
  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/local.mp4" },
  });
  const remote = makeDocument();
  remote.captionPreset = { ...remote.captionPreset, fontSize: 42 };
  cloud.setHead(4, remote);

  const checkpoint = session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 1);
  cloud.respond(0, { kind: "revision-conflict", currentRevision: 4 });

  await waitUntil(() => cloud.saves.length === 2);
  expect(cloud.saves[1]).toMatchObject({
    baseRevision: 4,
    document: {
      brollUrl: "https://cdn.example.com/local.mp4",
      captionPreset: { fontSize: 42 },
    },
  });
  expect(session.getSnapshot().history).toEqual({ canUndo: false, canRedo: false });

  cloud.acknowledge(1, 5);
  expect(await checkpoint).toEqual({ kind: "cloud-current", revision: 5 });
});

test("blocks edits for ordered-array conflicts and keeping cloud starts fresh", async () => {
  const removed: Array<{ key: string; generation: number }> = [];
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, new ManualRuntime(), "writer", {
    load: async () => null,
    write: async () => "written",
    remove: async (key, generation) => {
      removed.push({ key, generation });
      return "removed";
    },
  });
  session.dispatch({
    type: "document.edit",
    action: {
      type: "setDeletedRanges",
      ranges: [{ startSec: 12, endSec: 13 }],
    },
  });
  const remote = makeDocument();
  remote.deletedRanges = [{ startSec: 20, endSec: 21 }];
  cloud.setHead(4, remote);

  const checkpoint = session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 1);
  cloud.respond(0, { kind: "revision-conflict", currentRevision: 4 });

  expect(await checkpoint).toEqual({
    kind: "cloud-blocked",
    reason: "unresolved-conflict",
  });
  expect(session.getSnapshot()).toMatchObject({
    status: "conflict",
    recovery: { kind: "conflict", conflictPaths: ["deletedRanges"] },
    durability: { device: "durable" },
    cloud: { revision: 4, dirty: true },
    capabilities: { mutate: false },
  });
  expect(
    session.dispatch({
      type: "document.edit",
      action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/nope.mp4" },
    }),
  ).toEqual({ accepted: false, reason: "conflict" });
  expect(await session.perform({ type: "checkpoint-cloud" })).toEqual({
    kind: "cloud-blocked",
    reason: "unresolved-conflict",
  });

  expect(await session.perform({ type: "resolve-conflict", choice: "cloud" })).toEqual({
    kind: "conflict-resolved",
    choice: "cloud",
  });
  expect(session.getSnapshot()).toMatchObject({
    document: { deletedRanges: [{ startSec: 20, endSec: 21 }] },
    status: "ready",
    history: { canUndo: false, canRedo: false },
    cloud: { state: "current", revision: 4, dirty: false },
  });
  expect(removed).toContainEqual({ key: "user:project:clip", generation: 1 });
});

test("refreshes and converges a newer cloud head before bfcache editing resumes", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const runtime = new ManualRuntime();
  const session = await makeSession(cloud, runtime);
  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/local.mp4" },
  });
  const remote = makeDocument();
  remote.captionPreset = { ...remote.captionPreset, fontSize: 48 };
  const head = cloud.deferHeadLoad();

  const resume = session.perform({ type: "resume" });
  expect(
    session.dispatch({
      type: "document.edit",
      action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/late.mp4" },
    }),
  ).toEqual({ accepted: false, reason: "starting" });
  head.resolve({ revision: 4, document: remote });

  expect(await resume).toEqual({
    kind: "cloud-refreshed",
    revision: 4,
    convergence: "merged",
  });
  expect(session.getSnapshot()).toMatchObject({
    document: {
      brollUrl: "https://cdn.example.com/local.mp4",
      captionPreset: { fontSize: 48 },
    },
    status: "ready",
    history: { canUndo: false, canRedo: false },
    cloud: { revision: 4, dirty: true },
  });
  // A merge that leaves the document dirty starts no save on its own.
  runtime.advance(10 * 60_000);
  await Promise.resolve();
  expect(cloud.saves).toHaveLength(0);
  expect(session.getSnapshot().cloud).toMatchObject({ state: "pending", dirty: true });
  void session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 1);
  expect(cloud.saves[0]).toMatchObject({
    baseRevision: 4,
    document: {
      brollUrl: "https://cdn.example.com/local.mp4",
      captionPreset: { fontSize: 48 },
    },
  });
});

test("keeps resume blocked and retries a stale cloud head", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(
    2,
    makeDocument("https://cdn.example.com/stale.mp4"),
  );
  const session = await makeSession(cloud, runtime);
  const resume = session.perform({ type: "resume" });
  await waitForSnapshot(session, (snapshot) => snapshot.cloud.state === "retrying");
  expect(session.getSnapshot()).toMatchObject({
    status: "starting",
    capabilities: { mutate: false },
    document: { brollUrl: null },
    cloud: { revision: 3 },
  });

  cloud.setHead(4, makeDocument("https://cdn.example.com/fresh.mp4"));
  runtime.advance(999);
  await Promise.resolve();
  expect(session.getSnapshot().status).toBe("starting");
  runtime.advance(1);

  expect(await resume).toEqual({
    kind: "cloud-refreshed",
    revision: 4,
    convergence: "current",
  });
  expect(session.getSnapshot()).toMatchObject({
    status: "ready",
    document: { brollUrl: "https://cdn.example.com/fresh.mp4" },
    cloud: { revision: 4, state: "current", dirty: false },
  });
});

test("keeping device rebases the whole document and resumes checkpointing", async () => {
  const written: StudioDraftRecord[] = [];
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, new ManualRuntime(), "writer", {
    load: async () => null,
    write: async (record) => {
      written.push(structuredClone(record));
      return "written";
    },
    remove: async () => "removed",
  });
  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/device.mp4" },
  });
  const remote = makeDocument("https://cdn.example.com/cloud.mp4");
  cloud.setHead(4, remote);
  const conflictedCheckpoint = session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 1);
  cloud.respond(0, { kind: "revision-conflict", currentRevision: 4 });
  expect(await conflictedCheckpoint).toEqual({
    kind: "cloud-blocked",
    reason: "unresolved-conflict",
  });

  expect(await session.perform({ type: "resolve-conflict", choice: "device" })).toEqual({
    kind: "conflict-resolved",
    choice: "device",
  });
  expect(session.getSnapshot()).toMatchObject({
    document: { brollUrl: "https://cdn.example.com/device.mp4" },
    status: "ready",
    history: { canUndo: false, canRedo: false },
    cloud: { revision: 4, dirty: true },
  });

  const rebasedCheckpoint = session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 2);
  expect(cloud.saves[1]).toMatchObject({
    baseRevision: 4,
    document: { brollUrl: "https://cdn.example.com/device.mp4" },
  });
  expect(written.at(-1)).toMatchObject({
    baseRevision: 4,
    baseDocument: { brollUrl: "https://cdn.example.com/cloud.mp4" },
    document: { brollUrl: "https://cdn.example.com/device.mp4" },
  });
  cloud.acknowledge(1, 5);
  expect(await rebasedCheckpoint).toEqual({ kind: "cloud-current", revision: 5 });
});

test("ignores a cloud refresh response from a closed session generation", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud);
  const head = cloud.deferHeadLoad();
  const resume = session.perform({ type: "resume" });
  await session.perform({ type: "close", reason: "navigation" });

  head.resolve({
    revision: 4,
    document: makeDocument("https://cdn.example.com/stale.mp4"),
  });

  expect(await resume).toEqual({ kind: "cloud-blocked", reason: "closed" });
  expect(session.getSnapshot()).toMatchObject({
    status: "closed",
    document: { brollUrl: null },
    cloud: { revision: 3 },
  });
});

test("keeps cloud editing available when obsolete draft cleanup is degraded", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, new ManualRuntime(), "writer", {
    load: async () => null,
    write: async () => "written",
    remove: async () => {
      throw new Error("IndexedDB unavailable");
    },
  });
  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/device.mp4" },
  });
  cloud.setHead(4, makeDocument("https://cdn.example.com/cloud.mp4"));
  const checkpoint = session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 1);
  cloud.respond(0, { kind: "revision-conflict", currentRevision: 4 });
  await checkpoint;

  expect(await session.perform({ type: "resolve-conflict", choice: "cloud" })).toEqual({
    kind: "conflict-resolved-degraded",
    choice: "cloud",
    reason: "device-draft-unavailable",
  });
  expect(session.getSnapshot()).toMatchObject({
    status: "ready",
    document: { brollUrl: "https://cdn.example.com/cloud.mp4" },
    durability: { device: "degraded", protectsNavigation: true },
    cloud: { state: "current", revision: 4, dirty: false },
    capabilities: { mutate: true },
  });
});

for (const terminal of [
  {
    outcome: { kind: "authentication-lost" } as const,
    state: "authentication-lost" as const,
    reason: "authentication-lost" as const,
  },
  {
    outcome: { kind: "missing" } as const,
    state: "missing" as const,
    reason: "missing" as const,
  },
]) {
  test(`exposes ${terminal.state} as a distinct terminal cloud state`, async () => {
    const cloud = new ControlledCloud(3, makeDocument());
    const session = await makeSession(cloud);
    session.dispatch({
      type: "document.edit",
      action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/a.mp4" },
    });
    const checkpoint = session.perform({ type: "checkpoint-cloud" });
    await waitUntil(() => cloud.saves.length === 1);
    cloud.respond(0, terminal.outcome);

    expect(await checkpoint).toEqual({
      kind: "cloud-blocked",
      reason: terminal.reason,
    });
    expect(session.getSnapshot().cloud.state).toBe(terminal.state);
  });
}

test("prepares an already-current revision from a clean read-only session", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, new ManualRuntime(), "reader");

  expect(await session.perform({ type: "prepare-cloud-revision" })).toEqual({
    kind: "cloud-prepared",
    revision: 3,
  });
  expect(cloud.saves).toHaveLength(0);
});

test("waits for startup recovery before preparing the exact cloud revision", async () => {
  const cloudDocument = makeDocument();
  const recoveredDocument = makeDocument(
    "https://cdn.example.com/recovered.mp4",
  );
  const draftLoad = deferred<StudioDraftRecord | null>();
  const cloud = new ControlledCloud(3, cloudDocument);
  const runtime = new ManualRuntime();
  const session = createStudioEditingSession(
    {
      userId: "user",
      projectId: "project",
      clipId: "clip",
      cloudRevision: 3,
      document: cloudDocument,
      segments: [],
    },
    {
      drafts: {
        load: async () => draftLoad.promise,
        write: async () => "written",
        remove: async () => "removed",
      },
      coordination: {
        start: async () => ({ kind: "writer", generation: 2 }),
        takeOver: async () => ({
          kind: "acquired",
          generation: 3,
          forced: false,
        }),
        close: () => undefined,
      },
      cloud,
      runtime,
    },
  );
  let settled = false;
  const prepared = session
    .perform({ type: "prepare-cloud-revision" })
    .then((result) => {
      settled = true;
      return result;
    });
  await Promise.resolve();
  expect(settled).toBe(false);

  draftLoad.resolve({
    formatVersion: 1,
    key: "user:project:clip",
    userId: "user",
    projectId: "project",
    clipId: "clip",
    baseRevision: 3,
    baseDocument: cloudDocument,
    document: recoveredDocument,
    updatedAt: 90,
    writerId: "prior-writer",
    ownershipGeneration: 1,
  });
  await waitUntil(() => cloud.saves.length === 1);
  expect(cloud.saves[0]?.document.brollUrl).toBe(
    "https://cdn.example.com/recovered.mp4",
  );
  cloud.acknowledge(0, 4);
  expect(await prepared).toEqual({ kind: "cloud-prepared", revision: 4 });
});

test("makes the Device Draft durable before starting its cloud checkpoint", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const draftWrite = deferred<"written" | "stale">();
  let writes = 0;
  const session = await makeSession(
    cloud,
    new ManualRuntime(),
    "writer",
    {
      load: async () => null,
      write: async () => {
        writes += 1;
        return draftWrite.promise;
      },
      remove: async () => "removed",
    },
  );
  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/a.mp4" },
  });
  void session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => writes === 1);
  expect(cloud.saves).toHaveLength(0);

  draftWrite.resolve("written");
  await waitUntil(() => cloud.saves.length === 1);
});

test("uses jittered exponential retry delays capped at thirty seconds", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime);
  session.dispatch({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/a.mp4" },
  });
  void session.perform({ type: "checkpoint-cloud" });
  const delays = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000];
  for (const [index, delay] of delays.entries()) {
    await waitUntil(() => cloud.saves.length === index + 1);
    cloud.respond(index, { kind: "transient", reason: "server" });
    await waitForSnapshot(session, (snapshot) => snapshot.cloud.state === "retrying");
    runtime.advance(delay - 1);
    await Promise.resolve();
    expect(cloud.saves).toHaveLength(index + 1);
    runtime.advance(1);
  }
  await waitUntil(() => cloud.saves.length === delays.length + 1);
});

const brollEdit = (name: string) =>
  ({
    type: "document.edit",
    action: { type: "setBrollUrl", brollUrl: `https://cdn.example.com/${name}.mp4` },
  }) as const;

test("ordinary edits, undo and redo never save: ten idle minutes make no request", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime);
  for (let index = 0; index < 20; index += 1) {
    session.dispatch(brollEdit(`edit-${index}`));
    runtime.advance(1_000);
  }
  session.dispatch({ type: "history.undo" });
  session.dispatch({ type: "history.redo" });
  runtime.advance(10 * 60_000);
  await Promise.resolve();
  await Promise.resolve();
  expect(cloud.saves).toHaveLength(0);
  expect(cloud.keepalives).toHaveLength(0);
  expect(session.getSnapshot().cloud).toMatchObject({ state: "pending", dirty: true });
  expect(session.getSnapshot().document.brollUrl).toBe("https://cdn.example.com/edit-19.mp4");
});

test("checkpoint-cloud saves exactly once and reports the cloud current", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime);
  for (let index = 0; index < 5; index += 1) session.dispatch(brollEdit(`edit-${index}`));
  const checkpoint = session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 1);
  expect(cloud.saves[0]).toMatchObject({
    baseRevision: 3,
    document: { brollUrl: "https://cdn.example.com/edit-4.mp4" },
  });
  cloud.acknowledge(0, 4);
  expect(await checkpoint).toEqual({ kind: "cloud-current", revision: 4 });
  runtime.advance(10 * 60_000);
  await Promise.resolve();
  expect(cloud.saves).toHaveLength(1);
  expect(session.getSnapshot().cloud).toMatchObject({ state: "current", dirty: false });
});

test("prepare-cloud-revision on a dirty document saves exactly once", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud);
  session.dispatch(brollEdit("a"));
  const prepared = session.perform({ type: "prepare-cloud-revision" });
  await waitUntil(() => cloud.saves.length === 1);
  cloud.acknowledge(0, 4);
  expect(await prepared).toEqual({ kind: "cloud-prepared", revision: 4 });
  expect(cloud.saves).toHaveLength(1);
});

test("an edit during a commit a boundary is waiting on saves again: two saves, then current", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud);
  session.dispatch(brollEdit("a"));
  const waiter = session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 1);
  session.dispatch(brollEdit("b"));
  cloud.acknowledge(0, 4);
  await waitUntil(() => cloud.saves.length === 2);
  expect(cloud.saves[1]).toMatchObject({
    baseRevision: 4,
    document: { brollUrl: "https://cdn.example.com/b.mp4" },
  });
  cloud.acknowledge(1, 5);
  expect(await waiter).toEqual({ kind: "cloud-current", revision: 5 });
  expect(cloud.saves).toHaveLength(2);
});

const trimTo = (startSec: number, endSec: number) =>
  ({ type: "trim", startSec, endSec, transcriptSlice: [], segments: [] }) as const;

test("a trim that changes the window commits at once; an edit during that commit does not chain another save", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime);
  expect(await session.perform(trimTo(12, 38))).toEqual({ kind: "trimmed" });
  await waitUntil(() => cloud.saves.length === 1);
  expect(cloud.saves[0]).toMatchObject({ baseRevision: 3, document: { clipStartSec: 12, clipEndSec: 38 } });

  // No waiter is left on this commit, so a later edit only makes the document dirty again.
  session.dispatch(brollEdit("during"));
  cloud.acknowledge(0, 4);
  await waitForSnapshot(session, (snapshot) => snapshot.cloud.revision === 4);
  runtime.advance(10 * 60_000);
  await Promise.resolve();
  await Promise.resolve();
  expect(cloud.saves).toHaveLength(1);
  expect(session.getSnapshot().cloud).toMatchObject({ state: "pending", dirty: true, revision: 4 });
});

test("a trim that keeps the window the cloud holds does not commit", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime);
  // 10.0004 and 40 rounds to the cloud's 10.000:40.000 window, yet it is a different document.
  expect(await session.perform(trimTo(10.0004, 40))).toEqual({ kind: "trimmed" });
  runtime.advance(10 * 60_000);
  await Promise.resolve();
  expect(session.getSnapshot().document.clipStartSec).toBe(10.0004);
  expect(session.getSnapshot().cloud).toMatchObject({ state: "pending", dirty: true });
  expect(cloud.saves).toHaveLength(0);
});

test("a commit a window trim owes survives a revision conflict that merges cleanly", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud);
  await session.perform(trimTo(12, 38));
  await waitUntil(() => cloud.saves.length === 1);
  const remote = makeDocument();
  remote.captionPreset = { ...remote.captionPreset, fontSize: 48 };
  cloud.setHead(4, remote);
  cloud.respond(0, { kind: "revision-conflict", currentRevision: 4 });
  await waitUntil(() => cloud.saves.length === 2);
  expect(cloud.saves[1]).toMatchObject({
    baseRevision: 4,
    document: { clipStartSec: 12, clipEndSec: 38, captionPreset: { fontSize: 48 } },
  });
});

test("unmount while dirty saves once; page hide while dirty sends one keepalive and no save", async () => {
  const unmounting = new ControlledCloud(3, makeDocument());
  const unmounted = await makeSession(unmounting);
  unmounted.dispatch(brollEdit("a"));
  const closing = unmounted.perform({ type: "close", reason: "unmount" });
  await waitUntil(() => unmounting.saves.length === 1);
  unmounting.acknowledge(0, 4);
  await closing;
  expect(unmounting.saves).toHaveLength(1);
  expect(unmounting.keepalives).toHaveLength(0);

  const hiding = new ControlledCloud(3, makeDocument());
  const hidden = await makeSession(hiding);
  hidden.dispatch(brollEdit("a"));
  await hidden.perform({ type: "close", reason: "pagehide" });
  expect(hiding.keepalives).toHaveLength(1);
  expect(hiding.saves).toHaveLength(0);
});

test("a recovered dirty Device Draft waits on this device at session start", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime, "writer", {
    load: async () => recoveredDraft(),
    write: async () => "written",
    remove: async () => "removed",
  });
  runtime.advance(10 * 60_000);
  await Promise.resolve();
  expect(session.getSnapshot().document.brollUrl).toBe("https://cdn.example.com/recovered.mp4");
  expect(session.getSnapshot().cloud).toMatchObject({ state: "pending", dirty: true });
  expect(cloud.saves).toHaveLength(0);
});

test("taking over with a dirty Device Draft does not save by itself", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime, "reader", {
    load: async () => recoveredDraft(),
    write: async () => "written",
    remove: async () => "removed",
  });
  expect(session.getSnapshot().ownership.kind).toBe("reader");
  expect(await session.perform({ type: "take-over" })).toMatchObject({ kind: "ownership-acquired" });
  runtime.advance(10 * 60_000);
  await Promise.resolve();
  expect(session.getSnapshot().cloud).toMatchObject({ state: "pending", dirty: true });
  expect(cloud.saves).toHaveLength(0);
});

test("choosing the device version after a conflict does not save by itself", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime);
  session.dispatch(brollEdit("device"));
  cloud.setHead(4, makeDocument("https://cdn.example.com/cloud.mp4"));
  const blocked = session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 1);
  cloud.respond(0, { kind: "revision-conflict", currentRevision: 4 });
  expect(await blocked).toEqual({ kind: "cloud-blocked", reason: "unresolved-conflict" });
  await session.perform({ type: "resolve-conflict", choice: "device" });
  runtime.advance(10 * 60_000);
  await Promise.resolve();
  expect(cloud.saves).toHaveLength(1);
  expect(session.getSnapshot().cloud).toMatchObject({ state: "pending", dirty: true, revision: 4 });
});

test("coming back online with edits no boundary asked to save does not save them", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime);
  session.dispatch(brollEdit("a"));
  runtime.setOnline(false);
  expect(session.getSnapshot().cloud).toMatchObject({ state: "offline", dirty: true });
  runtime.setOnline(true);
  runtime.advance(10 * 60_000);
  await Promise.resolve();
  expect(cloud.saves).toHaveLength(0);
  expect(session.getSnapshot().cloud).toMatchObject({ state: "pending", dirty: true });
});

test("a requested commit that failed transiently still retries after going offline and back online", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime);
  session.dispatch(brollEdit("a"));
  const checkpoint = session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 1);
  cloud.respond(0, { kind: "transient", reason: "server" });
  await waitForSnapshot(session, (snapshot) => snapshot.cloud.state === "retrying");
  runtime.setOnline(false);
  expect(session.getSnapshot().cloud.state).toBe("offline");
  runtime.setOnline(true);
  await waitUntil(() => cloud.saves.length === 2);
  cloud.acknowledge(1, 4);
  expect(await checkpoint).toEqual({ kind: "cloud-current", revision: 4 });
});

function recoveredDraft(): StudioDraftRecord {
  return {
    formatVersion: 1,
    key: "user:project:clip",
    userId: "user",
    projectId: "project",
    clipId: "clip",
    baseRevision: 3,
    baseDocument: makeDocument(),
    document: makeDocument("https://cdn.example.com/recovered.mp4"),
    updatedAt: 90,
    writerId: "prior-writer",
    ownershipGeneration: 1,
  };
}

test("a newer window trim made while an older trim's save retries is still committed", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime);
  await session.perform(trimTo(12, 38));
  await waitUntil(() => cloud.saves.length === 1);
  cloud.respond(0, { kind: "transient", reason: "server" });
  await waitForSnapshot(session, (snapshot) => snapshot.cloud.state === "retrying");

  // The newer trim wakes the retry, which still carries the older window it was built with.
  await session.perform(trimTo(14, 36));
  await waitUntil(() => cloud.saves.length === 2);
  expect(cloud.saves[1]).toMatchObject({ document: { clipStartSec: 12, clipEndSec: 38 } });
  cloud.acknowledge(1, 4);

  // That save paid only the older trim, so the newer window is committed next.
  await waitUntil(() => cloud.saves.length === 3);
  expect(cloud.saves[2]).toMatchObject({ baseRevision: 4, document: { clipStartSec: 14, clipEndSec: 36 } });
  cloud.acknowledge(2, 5);
  await waitForSnapshot(session, (snapshot) => snapshot.cloud.state === "current");
  runtime.advance(10 * 60_000);
  await Promise.resolve();
  expect(cloud.saves).toHaveLength(3);
  expect(session.getSnapshot().cloud).toMatchObject({ state: "current", dirty: false, revision: 5 });
});

test("an ordinary edit while a trim commit's Device Draft cleanup runs does not save", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  let releaseRemove: (() => void) | undefined;
  const session = await makeSession(cloud, runtime, "writer", {
    load: async () => null,
    write: async () => "written",
    remove: () =>
      new Promise((resolve) => {
        releaseRemove = () => resolve("removed");
      }),
  });
  await session.perform(trimTo(12, 38));
  await waitUntil(() => cloud.saves.length === 1);
  cloud.acknowledge(0, 4);
  await waitUntil(() => releaseRemove !== undefined);

  session.dispatch(brollEdit("ordinary"));
  releaseRemove?.();
  await waitForSnapshot(session, (snapshot) => snapshot.cloud.revision === 4 && snapshot.cloud.state === "pending");
  runtime.advance(10 * 60_000);
  await Promise.resolve();
  await Promise.resolve();
  expect(cloud.saves).toHaveLength(1);
  expect(session.getSnapshot().cloud).toMatchObject({ state: "pending", dirty: true, revision: 4 });
});

test("coming back online resumes an owed trim commit without owing an ordinary edit made since", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime);
  await session.perform(trimTo(12, 38));
  await waitUntil(() => cloud.saves.length === 1);
  cloud.respond(0, { kind: "transient", reason: "server" });
  await waitForSnapshot(session, (snapshot) => snapshot.cloud.state === "retrying");
  session.dispatch(brollEdit("ordinary"));
  runtime.setOnline(false);
  runtime.setOnline(true);
  await waitUntil(() => cloud.saves.length === 2);
  expect(cloud.saves[1]).toMatchObject({ document: { clipStartSec: 12, clipEndSec: 38, brollUrl: null } });
  cloud.acknowledge(1, 4);
  await waitForSnapshot(session, (snapshot) => snapshot.cloud.revision === 4);
  runtime.advance(10 * 60_000);
  await Promise.resolve();
  await Promise.resolve();
  expect(cloud.saves).toHaveLength(2);
  expect(session.getSnapshot().cloud).toMatchObject({ state: "pending", dirty: true, revision: 4 });
});

test("a boundary queued during a save does not save past a blocked outcome", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime);
  await session.perform(trimTo(12, 38));
  await waitUntil(() => cloud.saves.length === 1);
  await session.perform(trimTo(14, 36));
  cloud.respond(0, { kind: "authentication-lost" });
  await waitForSnapshot(session, (snapshot) => snapshot.cloud.state === "authentication-lost");
  runtime.advance(10 * 60_000);
  await Promise.resolve();
  await Promise.resolve();
  expect(cloud.saves).toHaveLength(1);
  expect(session.getSnapshot().cloud.state).toBe("authentication-lost");
});

test("a boundary queued during a save that the save already paid does not save a later ordinary edit", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  let releaseRemove: (() => void) | undefined;
  const session = await makeSession(cloud, runtime, "writer", {
    load: async () => null,
    write: async () => "written",
    remove: () =>
      new Promise((resolve) => {
        releaseRemove = () => resolve("removed");
      }),
  });
  await session.perform(trimTo(12, 38));
  await waitUntil(() => cloud.saves.length === 1);
  // The same trim again while the first is saving queues a boundary for a document the save already carries.
  await session.perform(trimTo(12, 38));
  cloud.acknowledge(0, 4);
  await waitUntil(() => releaseRemove !== undefined || cloud.saves.length > 1);
  expect(cloud.saves).toHaveLength(1);
  expect(releaseRemove).toBeDefined();
  session.dispatch(brollEdit("ordinary"));
  releaseRemove?.();
  runtime.advance(10 * 60_000);
  // Let any save the cleanup could start reach the transport before counting.
  await new Promise((resolve) => setTimeout(resolve, 20));
  const saves = cloud.saves.map((save) => save.document.brollUrl);
  expect(saves).not.toContain("https://cdn.example.com/ordinary.mp4");
  expect(session.getSnapshot().cloud).toMatchObject({ dirty: true });
});

test("a late transient failure after undo back to the saved version does not retry with later ordinary edits", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime);
  await session.perform(trimTo(12, 38));
  await waitUntil(() => cloud.saves.length === 1);
  // Undo returns to the saved document, which pays nothing and owes nothing; then an ordinary edit.
  session.dispatch({ type: "history.undo" });
  expect(session.getSnapshot().cloud).toMatchObject({ state: "current", dirty: false });
  session.dispatch(brollEdit("ordinary"));
  cloud.respond(0, { kind: "transient", reason: "server" });
  await waitForSnapshot(session, (snapshot) => snapshot.cloud.state === "pending");
  runtime.advance(10 * 60_000);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(cloud.saves).toHaveLength(1);
  expect(session.getSnapshot().cloud).toMatchObject({ state: "pending", dirty: true, revision: 3 });
});

test("an owed commit whose retry fired during an unchanged resume refresh still completes", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime);
  session.dispatch(brollEdit("a"));
  const prepared = session.perform({ type: "prepare-cloud-revision" });
  await waitUntil(() => cloud.saves.length === 1);
  cloud.respond(0, { kind: "transient", reason: "server" });
  await waitForSnapshot(session, (snapshot) => snapshot.cloud.state === "retrying");

  const head = cloud.deferHeadLoad();
  const resume = session.perform({ type: "resume" });
  // The retry fires while the refresh holds the session in "starting", so it cannot save yet.
  runtime.advance(60_000);
  await Promise.resolve();
  expect(cloud.saves).toHaveLength(1);
  head.resolve({ revision: 3, document: makeDocument() });
  await resume;

  await waitUntil(() => cloud.saves.length === 2);
  cloud.acknowledge(1, 4);
  expect(await prepared).toEqual({ kind: "cloud-prepared", revision: 4 });
});

test("an owed commit retried after a changed-head resume saves the merged document on the new revision", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime);
  session.dispatch(brollEdit("a"));
  const prepared = session.perform({ type: "prepare-cloud-revision" });
  await waitUntil(() => cloud.saves.length === 1);
  cloud.respond(0, { kind: "transient", reason: "server" });
  await waitForSnapshot(session, (snapshot) => snapshot.cloud.state === "retrying");

  // Another writer changes a disjoint field before the retry fires.
  const remote = makeDocument();
  remote.captionPreset = { ...remote.captionPreset, fontSize: 42 };
  cloud.setHead(4, remote);
  await session.perform({ type: "resume" });

  await waitUntil(() => cloud.saves.length === 2);
  expect(cloud.saves[1]).toMatchObject({
    baseRevision: 4,
    document: { captionPreset: { fontSize: 42 } },
  });
  expect(cloud.saves[1]?.document).toEqual({
    ...cloud.saves[0]!.document,
    captionPreset: remote.captionPreset,
  });
  cloud.acknowledge(1, 5);
  expect(await prepared).toEqual({ kind: "cloud-prepared", revision: 5 });
  runtime.advance(15 * 60_000);
  expect(cloud.saves).toHaveLength(2);
});

test("a revision conflict for a save that a resume already overtook converges on the adopted head", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime);
  session.dispatch(brollEdit("a"));
  const prepared = session.perform({ type: "prepare-cloud-revision" });
  await waitUntil(() => cloud.saves.length === 1);

  // While the base-3 save is in flight, another writer reaches revision 4 and a resume adopts it.
  const remote = makeDocument();
  remote.captionPreset = { ...remote.captionPreset, fontSize: 42 };
  cloud.setHead(4, remote);
  await session.perform({ type: "resume" });
  expect(cloud.saves).toHaveLength(1);

  cloud.respond(0, { kind: "revision-conflict", currentRevision: 4 });
  await waitUntil(() => cloud.saves.length === 2);
  expect(cloud.saves[1]).toMatchObject({
    baseRevision: 4,
    document: { captionPreset: { fontSize: 42 } },
  });
  expect(cloud.saves[1]?.document).toEqual({
    ...cloud.saves[0]!.document,
    captionPreset: remote.captionPreset,
  });
  cloud.acknowledge(1, 5);
  expect(await prepared).toEqual({ kind: "cloud-prepared", revision: 5 });
  runtime.advance(15 * 60_000);
  expect(cloud.saves).toHaveLength(2);
});

// Fable fixes (2026-12-05)

const blockedStorage: StudioSessionDependencies["drafts"] = {
  load: async () => {
    throw new Error("storage blocked");
  },
  write: async () => "written",
  remove: async () => "removed",
};

test("without a Device Draft, edits owe a cloud commit 5 s after the last one", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime, "writer", blockedStorage);
  expect(session.getSnapshot().durability.device).toBe("degraded");
  for (let index = 0; index < 20; index += 1) {
    session.dispatch(brollEdit(`edit-${index}`));
    runtime.advance(500);
  }
  // 10 s of edits: the trailing window keeps sliding, so nothing is saved yet.
  await Promise.resolve();
  expect(cloud.saves).toHaveLength(0);
  runtime.advance(4_000);
  await Promise.resolve();
  expect(cloud.saves).toHaveLength(0);
  runtime.advance(1_000);
  await waitUntil(() => cloud.saves.length === 1);
  expect(cloud.saves[0]?.document.brollUrl).toBe("https://cdn.example.com/edit-19.mp4");
  cloud.acknowledge(0, 4);
  await waitForSnapshot(session, (snapshot) => snapshot.cloud.state === "current");
  runtime.advance(10 * 60_000);
  await Promise.resolve();
  expect(cloud.saves).toHaveLength(1);
});

test("without a Device Draft, nonstop editing is still saved within 30 s of the first unsaved edit", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime, "writer", blockedStorage);
  for (let second = 0; second < 29; second += 1) {
    session.dispatch(brollEdit(`edit-${second}`));
    runtime.advance(1_000);
  }
  await Promise.resolve();
  expect(cloud.saves).toHaveLength(0);
  session.dispatch(brollEdit("edit-29"));
  runtime.advance(1_000);
  await waitUntil(() => cloud.saves.length === 1);
  expect(cloud.saves[0]?.document.brollUrl).toMatch(/edit-(29|30)\.mp4$/);
  // Edits keep coming during the save: the next window starts from the first one after it.
  cloud.acknowledge(0, 4);
  await waitForSnapshot(session, (snapshot) => snapshot.cloud.revision === 4);
  expect(cloud.saves).toHaveLength(1);
});

test("a Device Draft that fails while editing starts the same cloud commit timer", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime, "writer", {
    load: async () => null,
    write: async () => {
      throw new Error("quota exceeded");
    },
    remove: async () => "removed",
  });
  session.dispatch(brollEdit("a"));
  runtime.advance(100);
  await waitForSnapshot(session, (snapshot) => snapshot.durability.device === "degraded");
  expect(cloud.saves).toHaveLength(0);
  runtime.advance(5_000);
  await waitUntil(() => cloud.saves.length === 1);
});

test("the degraded-draft timer stops when the edits are undone, and on page hide", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime, "writer", blockedStorage);
  session.dispatch(brollEdit("a"));
  session.dispatch({ type: "history.undo" });
  runtime.advance(60_000);
  await Promise.resolve();
  expect(cloud.saves).toHaveLength(0);

  session.dispatch(brollEdit("b"));
  await session.perform({ type: "close", reason: "pagehide" });
  runtime.advance(60_000);
  await Promise.resolve();
  expect(cloud.saves).toHaveLength(0);
  expect(cloud.keepalives).toHaveLength(1);
});

test("with a healthy Device Draft no timer commits, however long the edits wait", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime);
  for (let index = 0; index < 20; index += 1) {
    session.dispatch(brollEdit(`edit-${index}`));
    runtime.advance(500);
  }
  runtime.advance(10 * 60_000);
  await Promise.resolve();
  expect(cloud.saves).toHaveLength(0);
});

test("a reader whose writer tab holds unsaved edits blocks the barrier", async () => {
  let stored: StudioDraftRecord | null = null;
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, new ManualRuntime(), "reader", {
    load: async () => stored,
    write: async () => "written",
    remove: async () => "removed",
  });
  // The writer tab saves a draft after this tab opened.
  stored = recoveredDraft();
  expect(await session.perform({ type: "prepare-cloud-revision" })).toEqual({
    kind: "cloud-blocked",
    reason: "unsaved-in-another-tab",
  });
  expect(await session.perform({ type: "checkpoint-cloud" })).toEqual({
    kind: "cloud-blocked",
    reason: "unsaved-in-another-tab",
  });
  expect(cloud.saves).toHaveLength(0);
});

test("a reader prepares when the stored draft equals the cloud document or none exists", async () => {
  let stored: StudioDraftRecord | null = null;
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, new ManualRuntime(), "reader", {
    load: async () => stored,
    write: async () => "written",
    remove: async () => "removed",
  });
  expect(await session.perform({ type: "prepare-cloud-revision" })).toEqual({ kind: "cloud-prepared", revision: 3 });
  stored = { ...recoveredDraft(), document: makeDocument() };
  expect(await session.perform({ type: "prepare-cloud-revision" })).toEqual({ kind: "cloud-prepared", revision: 3 });
  expect(await session.perform({ type: "checkpoint-cloud" })).toEqual({ kind: "cloud-current", revision: 3 });
});

const probe =
  (presence: OtherWriterProbe["presence"], unsaved: boolean | null = null) =>
  async (): Promise<OtherWriterProbe> => ({ presence, unsaved });

test("a reader that cannot read the draft store blocks the barrier while another tab is writing", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, new ManualRuntime(), "reader", blockedStorage, probe("present"));
  expect(await session.perform({ type: "prepare-cloud-revision" })).toEqual({
    kind: "cloud-blocked",
    reason: "editing-in-another-tab",
  });
  expect(await session.perform({ type: "checkpoint-cloud" })).toEqual({
    kind: "cloud-blocked",
    reason: "editing-in-another-tab",
  });
  expect(cloud.saves).toHaveLength(0);
});

test("a reader asks the live writer: dirty blocks as unsaved, whatever the stores hold", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, new ManualRuntime(), "reader", memoryDrafts().drafts, probe("present", true));
  expect(await session.perform({ type: "prepare-cloud-revision" })).toEqual({
    kind: "cloud-blocked",
    reason: "unsaved-in-another-tab",
  });
  expect(cloud.saves).toHaveLength(0);
});

test("a reader trusts a writer that answers clean over a lingering draft", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const { held, drafts } = memoryDrafts();
  held.record = recoveredDraft();
  const session = await makeSession(cloud, new ManualRuntime(), "reader", drafts, probe("present", false));
  expect(await session.perform({ type: "prepare-cloud-revision" })).toEqual({ kind: "cloud-prepared", revision: 3 });
});

test("a reader cannot show a silent live writer clean: an empty readable draft store blocks", async () => {
  // The writer's draft writes fail (quota) while reads work, so the store is readable and empty.
  const cloud = new ControlledCloud(3, makeDocument());
  const emptyReadable: StudioSessionDependencies["drafts"] = {
    load: async () => null,
    write: async () => {
      throw new Error("QuotaExceededError");
    },
    remove: async () => "removed",
  };
  const session = await makeSession(cloud, new ManualRuntime(), "reader", emptyReadable, probe("present"));
  expect(await session.perform({ type: "prepare-cloud-revision" })).toEqual({
    kind: "cloud-blocked",
    reason: "editing-in-another-tab",
  });
  expect(await session.perform({ type: "checkpoint-cloud" })).toEqual({
    kind: "cloud-blocked",
    reason: "editing-in-another-tab",
  });
});

test("a reader asks a writer it cannot detect, and a dirty answer blocks both barriers", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, new ManualRuntime(), "reader", memoryDrafts().drafts, probe("undetectable", true));
  for (const type of ["prepare-cloud-revision", "checkpoint-cloud"] as const) {
    expect(await session.perform({ type })).toEqual({ kind: "cloud-blocked", reason: "unsaved-in-another-tab" });
  }
  expect(cloud.saves).toHaveLength(0);
});

test("a reader whose undetectable writer stays silent, with no draft, still goes ahead", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, new ManualRuntime(), "reader", memoryDrafts().drafts, probe("undetectable"));
  expect(await session.perform({ type: "prepare-cloud-revision" })).toEqual({ kind: "cloud-prepared", revision: 3 });
});

test("a reader with no writer present and no draft prepares", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, new ManualRuntime(), "reader", memoryDrafts().drafts, probe("absent"));
  expect(await session.perform({ type: "prepare-cloud-revision" })).toEqual({ kind: "cloud-prepared", revision: 3 });
});

test("a reader that cannot read the draft store prepares when no other tab is writing", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, new ManualRuntime(), "reader", blockedStorage, probe("absent"));
  expect(await session.perform({ type: "prepare-cloud-revision" })).toEqual({ kind: "cloud-prepared", revision: 3 });
  const noSeam = await makeSession(cloud, new ManualRuntime(), "reader", blockedStorage);
  expect(await noSeam.perform({ type: "prepare-cloud-revision" })).toEqual({ kind: "cloud-prepared", revision: 3 });
});

test("a reader whose writer check fails prepares", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, new ManualRuntime(), "reader", blockedStorage, async () => {
    throw new Error("locks denied");
  });
  expect(await session.perform({ type: "prepare-cloud-revision" })).toEqual({ kind: "cloud-prepared", revision: 3 });
});

/** A Device Draft store that keeps what was written, as IndexedDB does. */
function memoryDrafts() {
  const held: { record: StudioDraftRecord | null } = { record: null };
  const drafts: StudioSessionDependencies["drafts"] = {
    load: async () => (held.record ? structuredClone(held.record) : null),
    write: async (record) => {
      held.record = structuredClone(record);
      return "written";
    },
    remove: async () => {
      held.record = null;
      return "removed";
    },
  };
  return { held, drafts };
}

const projectCheck = (held: { record: StudioDraftRecord | null }) =>
  pendingStudioEdits(
    { userId: "user", projectId: "project", clipId: "clip" },
    { loadDraft: async () => held.record, probeWriter: probe("absent") },
  );

test("an undo made during a save leaves a recovery draft against the acknowledged baseline", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const { held, drafts } = memoryDrafts();
  const session = await makeSession(cloud, runtime, "writer", drafts);
  session.dispatch(brollEdit("first"));
  const checkpoint = session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 1);
  session.dispatch({ type: "history.undo" });
  runtime.advance(100);
  await waitUntil(() => held.record === null);
  expect(await checkpoint).toEqual({ kind: "cloud-current", revision: 3 });

  cloud.acknowledge(0, 4);
  await waitForSnapshot(session, (snapshot) => snapshot.cloud.revision === 4 && snapshot.cloud.dirty);
  expect(session.getSnapshot().durability.device).toBe("pending");
  runtime.advance(100);
  await waitUntil(() => held.record !== null);
  expect(held.record).toMatchObject({ baseRevision: 4, document: { brollUrl: null }, baseDocument: { brollUrl: "https://cdn.example.com/first.mp4" } });
  expect(await projectCheck(held)).toBe("draft");
  await waitForSnapshot(session, (snapshot) => snapshot.durability.device === "durable");
  runtime.advance(10 * 60_000);
  await Promise.resolve();
  expect(cloud.saves).toHaveLength(1);
});

test("an acknowledgement that leaves edits dirty with no draft storage arms the degraded commit, not a save of its own", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime, "writer", blockedStorage);
  session.dispatch(brollEdit("first"));
  const checkpoint = session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 1);
  session.dispatch({ type: "history.undo" });
  expect(await checkpoint).toEqual({ kind: "cloud-current", revision: 3 });
  cloud.acknowledge(0, 4);
  await waitForSnapshot(session, (snapshot) => snapshot.cloud.revision === 4 && snapshot.cloud.dirty);
  expect(cloud.saves).toHaveLength(1);
  runtime.advance(5_000);
  await waitUntil(() => cloud.saves.length === 2);
  expect(cloud.saves[1]).toMatchObject({ baseRevision: 4, document: { brollUrl: null } });
});

test("a refresh that finds the lost-response save already committed clears the obsolete draft", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const { held, drafts } = memoryDrafts();
  const session = await makeSession(cloud, runtime, "writer", drafts);
  session.dispatch(brollEdit("lost"));
  const checkpoint = session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 1);
  expect(held.record).not.toBeNull();
  cloud.commitButLoseResponse(0, 4);
  await waitForSnapshot(session, (snapshot) => snapshot.cloud.state === "retrying");

  expect(await session.perform({ type: "resume" })).toMatchObject({ kind: "cloud-refreshed", revision: 4, convergence: "current" });
  expect(await checkpoint).toEqual({ kind: "cloud-current", revision: 4 });
  expect(await session.perform({ type: "checkpoint-cloud" })).toEqual({ kind: "cloud-current", revision: 4 });
  expect(held.record).toBeNull();
  expect(await projectCheck(held)).toBeNull();
  expect(session.getSnapshot().durability.device).toBe("durable");
  expect(cloud.saves).toHaveLength(1);
});

test("Save clears an obsolete draft that still differs from its base", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const { held, drafts } = memoryDrafts();
  const session = await makeSession(cloud, runtime, "writer", drafts);
  // A draft left behind by an earlier lifecycle: its document is saved, its base is not.
  held.record = { ...recoveredDraft(), document: makeDocument(), baseDocument: makeDocument("https://cdn.example.com/old.mp4") };
  expect(await projectCheck(held)).toBe("draft");
  expect(await session.perform({ type: "checkpoint-cloud" })).toEqual({ kind: "cloud-current", revision: 3 });
  await waitUntil(() => held.record === null);
  expect(await projectCheck(held)).toBeNull();
  expect(cloud.saves).toHaveLength(0);
});

test("an edit undone back to the cloud document removes the Device Draft, so no stale draft claims unsaved edits", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const written: StudioDraftRecord[] = [];
  const removed: string[] = [];
  const session = await makeSession(cloud, runtime, "writer", {
    load: async () => null,
    write: async (record) => {
      written.push(record);
      return "written";
    },
    remove: async (key) => {
      removed.push(key);
      return "removed";
    },
  });
  session.dispatch(brollEdit("a"));
  runtime.advance(100);
  await waitUntil(() => written.length === 1);
  expect(editorDocumentsEqual(written[0]!.document, written[0]!.baseDocument)).toBe(false);
  session.dispatch({ type: "history.undo" });
  runtime.advance(100);
  await waitUntil(() => removed.length === 1);
  expect(written).toHaveLength(1);
  expect(cloud.saves).toHaveLength(0);
});

test("undoing a window trim after it was saved commits the restored window", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime);
  await session.perform(trimTo(12, 38));
  await waitUntil(() => cloud.saves.length === 1);
  cloud.acknowledge(0, 4);
  await waitForSnapshot(session, (snapshot) => snapshot.cloud.state === "current" && snapshot.cloud.revision === 4);

  session.dispatch({ type: "history.undo" });
  expect(session.getSnapshot().document).toMatchObject({ clipStartSec: 10, clipEndSec: 40 });
  await waitUntil(() => cloud.saves.length === 2);
  expect(cloud.saves[1]).toMatchObject({ baseRevision: 4, document: { clipStartSec: 10, clipEndSec: 40 } });
  cloud.acknowledge(1, 5);
  await waitForSnapshot(session, (snapshot) => snapshot.cloud.revision === 5);

  session.dispatch({ type: "history.redo" });
  await waitUntil(() => cloud.saves.length === 3);
  expect(cloud.saves[2]).toMatchObject({ baseRevision: 5, document: { clipStartSec: 12, clipEndSec: 38 } });
});

test("undoing a trim while its save is in flight commits the restored window once the save lands", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime);
  await session.perform(trimTo(12, 38));
  await waitUntil(() => cloud.saves.length === 1);
  // Back to the window the cloud still holds, while the trim's PUT is unanswered.
  session.dispatch({ type: "history.undo" });
  expect(session.getSnapshot().document).toMatchObject({ clipStartSec: 10, clipEndSec: 40 });
  expect(cloud.saves).toHaveLength(1);

  cloud.acknowledge(0, 4);
  await waitUntil(() => cloud.saves.length === 2);
  expect(cloud.saves[1]).toMatchObject({ baseRevision: 4, document: { clipStartSec: 10, clipEndSec: 40 } });
  cloud.acknowledge(1, 5);
  await waitForSnapshot(session, (snapshot) => snapshot.cloud.state === "current" && snapshot.cloud.revision === 5);
  expect(session.getSnapshot().cloud.dirty).toBe(false);
  runtime.advance(10 * 60_000);
  await Promise.resolve();
  expect(cloud.saves).toHaveLength(2);
});

test("an ordinary edit made while a trim's save is in flight adds no save", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime);
  await session.perform(trimTo(12, 38));
  await waitUntil(() => cloud.saves.length === 1);
  session.dispatch(brollEdit("during"));
  cloud.acknowledge(0, 4);
  await waitForSnapshot(session, (snapshot) => snapshot.cloud.revision === 4);
  runtime.advance(10 * 60_000);
  await Promise.resolve();
  await Promise.resolve();
  expect(cloud.saves).toHaveLength(1);
  expect(session.getSnapshot().cloud).toMatchObject({ state: "pending", dirty: true });
});

test("undoing an unsaved trim that kept the cloud's window does not commit", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime);
  await session.perform(trimTo(10.0004, 40));
  session.dispatch({ type: "history.undo" });
  session.dispatch({ type: "history.redo" });
  runtime.advance(10 * 60_000);
  await Promise.resolve();
  await Promise.resolve();
  expect(cloud.saves).toHaveLength(0);
});

test("undoing an ordinary edit after a trim was saved does not commit", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime);
  await session.perform(trimTo(12, 38));
  await waitUntil(() => cloud.saves.length === 1);
  cloud.acknowledge(0, 4);
  await waitForSnapshot(session, (snapshot) => snapshot.cloud.state === "current" && snapshot.cloud.revision === 4);
  session.dispatch(brollEdit("a"));
  session.dispatch({ type: "history.undo" });
  runtime.advance(10 * 60_000);
  await Promise.resolve();
  expect(cloud.saves).toHaveLength(1);
});

test("a draft cleanup that fails after a save leaves later edits on the degraded-draft timer", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  let rejectRemove: ((error: Error) => void) | undefined;
  const session = await makeSession(cloud, runtime, "writer", {
    load: async () => null,
    write: async () => "written",
    remove: () =>
      new Promise((_, reject) => {
        rejectRemove = reject;
      }),
  });
  await session.perform(trimTo(12, 38));
  await waitUntil(() => cloud.saves.length === 1);
  cloud.acknowledge(0, 4);
  await waitUntil(() => rejectRemove !== undefined);
  // An edit lands while the obsolete draft is being removed, then removal fails.
  session.dispatch(brollEdit("later"));
  rejectRemove?.(new Error("storage gone"));
  await waitForSnapshot(session, (snapshot) => snapshot.durability.device === "degraded");
  runtime.advance(60_000);
  await waitUntil(() => cloud.saves.length === 2);
  expect(cloud.saves[1]?.document.brollUrl).toBe("https://cdn.example.com/later.mp4");
});

test("choosing this device's edits in a conflict without a Device Draft restarts the degraded-draft timer", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime, "writer", blockedStorage);
  session.dispatch(brollEdit("local"));
  cloud.setHead(4, makeDocument("https://cdn.example.com/remote.mp4"));
  await session.perform({ type: "resume" });
  expect(session.getSnapshot().status).toBe("conflict");
  // The timer fires while the conflict is open and cannot save.
  runtime.advance(6_000);
  await Promise.resolve();
  expect(cloud.saves).toHaveLength(0);
  await session.perform({ type: "resolve-conflict", choice: "device" });
  runtime.advance(60_000);
  await waitUntil(() => cloud.saves.length === 1);
  expect(cloud.saves[0]).toMatchObject({
    baseRevision: 4,
    document: { brollUrl: "https://cdn.example.com/local.mp4" },
  });
});

// ---- Round 4 ----

test("a tab answers other tabs' unsaved query only once it is the ready writer", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const gate = deferred<void>();
  let participant: StudioCoordinationParticipant | null = null;
  const session = startSession(cloud, new ManualRuntime(), "writer", memoryDrafts().drafts, undefined, {
    capture: (registered) => {
      participant = registered;
    },
    gateStart: gate.promise,
  });
  await waitUntil(() => participant !== null);
  // Ownership is still pending and the session is starting: its "clean" would be a guess.
  expect(participant!.isCloudDirty()).toBeNull();
  gate.resolve();
  await waitForSnapshot(session, (snapshot) => snapshot.status === "ready");
  expect(participant!.isCloudDirty()).toBe(false);
  session.dispatch(brollEdit("first"));
  expect(participant!.isCloudDirty()).toBe(true);
});

test("a reader never answers the unsaved query", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  let participant: StudioCoordinationParticipant | null = null;
  await makeSession(cloud, new ManualRuntime(), "reader", memoryDrafts().drafts, undefined, {
    capture: (registered) => {
      participant = registered;
    },
  });
  expect(participant!.isCloudDirty()).toBeNull();
});

test("a writer in an unresolved conflict answers dirty, and one refreshing with edits answers dirty", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  let participant: StudioCoordinationParticipant | null = null;
  const session = await makeSession(cloud, new ManualRuntime(), "writer", memoryDrafts().drafts, undefined, {
    capture: (registered) => {
      participant = registered;
    },
  });
  session.dispatch({ type: "document.edit", action: { type: "setDeletedRanges", ranges: [{ startSec: 12, endSec: 13 }] } });
  const remote = makeDocument();
  remote.deletedRanges = [{ startSec: 20, endSec: 21 }];
  cloud.setHead(4, remote);
  const checkpoint = session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 1);
  const head = cloud.deferHeadLoad();
  cloud.respond(0, { kind: "revision-conflict", currentRevision: 4 });
  await waitForSnapshot(session, (snapshot) => snapshot.status === "starting");
  expect(participant!.isCloudDirty()).toBe(true);
  head.resolve({ revision: 4, document: structuredClone(remote) });
  expect(await checkpoint).toEqual({ kind: "cloud-blocked", reason: "unresolved-conflict" });
  expect(session.getSnapshot().status).toBe("conflict");
  expect(participant!.isCloudDirty()).toBe(true);
});

/** A draft store whose reads and removals hang until released, as a slow IndexedDB does. */
function hangingDrafts() {
  const release = deferred<void>();
  const drafts: StudioSessionDependencies["drafts"] = {
    load: async () => {
      await release.promise;
      return null;
    },
    write: async () => "written",
    remove: async () => {
      await release.promise;
      return "removed";
    },
  };
  return { drafts, release };
}

for (const type of ["checkpoint-cloud", "prepare-cloud-revision"] as const) {
  test(`${type} on a clean writer does not wait for the Device Draft store`, async () => {
    const cloud = new ControlledCloud(3, makeDocument());
    const hanging = hangingDrafts();
    // A store that answers at startup and hangs from then on: only the barrier touches it.
    let startup = true;
    const gatedDrafts: StudioSessionDependencies["drafts"] = {
      load: async (key) => (startup ? null : hanging.drafts.load(key)),
      write: async () => "written",
      remove: async (key, generation) => (startup ? "removed" : hanging.drafts.remove(key, generation)),
    };
    const target = await makeSession(cloud, new ManualRuntime(), "writer", gatedDrafts);
    startup = false;
    let settled: StudioOperationResult | null = null;
    void target.perform({ type }).then((result) => {
      settled = result;
    });
    await waitUntil(() => settled !== null);
    expect(settled).toEqual(
      type === "prepare-cloud-revision"
        ? { kind: "cloud-prepared", revision: 3 }
        : { kind: "cloud-current", revision: 3 },
    );
    // An edit that lands while the store is still hanging is not covered by that answer.
    target.dispatch(brollEdit("late"));
    expect(target.getSnapshot().cloud).toMatchObject({ dirty: true, state: "pending" });
    expect(cloud.saves).toHaveLength(0);
    hanging.release.resolve();
  });
}

test("an acknowledgement is current when the edits made while it was in flight end up equal to what it saved", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const { held, drafts } = memoryDrafts();
  const session = await makeSession(cloud, runtime, "writer", drafts);
  session.dispatch(brollEdit("first"));
  const checkpoint = session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 1);
  session.dispatch(brollEdit("second"));
  session.dispatch(brollEdit("first"));
  cloud.acknowledge(0, 4);
  expect(await checkpoint).toEqual({ kind: "cloud-current", revision: 4 });
  expect(session.getSnapshot().cloud).toMatchObject({ state: "current", revision: 4, dirty: false });
  runtime.advance(100);
  await waitUntil(() => held.record === null);
  expect(await projectCheck(held)).toBeNull();
  runtime.advance(10 * 60_000);
  await Promise.resolve();
  expect(cloud.saves).toHaveLength(1);
});

const unsavedElsewhere: StudioOperationResult = { kind: "cloud-blocked", reason: "unsaved-in-another-tab" };
const currentResult = (type: "checkpoint-cloud" | "prepare-cloud-revision", revision: number): StudioOperationResult =>
  type === "prepare-cloud-revision" ? { kind: "cloud-prepared", revision } : { kind: "cloud-current", revision };

for (const type of ["checkpoint-cloud", "prepare-cloud-revision"] as const) {
  test(`${type} on a clean degraded owner asks the other tabs, since degraded ownership is not exclusive`, async () => {
    const cloud = new ControlledCloud(3, makeDocument());
    const session = await makeSession(cloud, new ManualRuntime(), "degraded", memoryDrafts().drafts, probe("undetectable", true));
    expect(await session.perform({ type })).toEqual(unsavedElsewhere);
    expect(cloud.saves).toHaveLength(0);
  });

  test(`${type} on a degraded owner whose own save just landed is blocked while another degraded tab stays dirty`, async () => {
    const cloud = new ControlledCloud(3, makeDocument());
    const session = await makeSession(cloud, new ManualRuntime(), "degraded", memoryDrafts().drafts, probe("undetectable", true));
    session.dispatch(brollEdit("own"));
    const barrier = session.perform({ type });
    await waitUntil(() => cloud.saves.length === 1);
    cloud.acknowledge(0, 4);
    expect(await barrier).toEqual(unsavedElsewhere);
    expect(session.getSnapshot().cloud).toMatchObject({ state: "current", revision: 4, dirty: false });
    expect(cloud.saves).toHaveLength(1);
  });

  test(`${type} on a degraded owner with no other tab answering goes ahead, before and after its own save`, async () => {
    const cloud = new ControlledCloud(3, makeDocument());
    const session = await makeSession(cloud, new ManualRuntime(), "degraded", memoryDrafts().drafts, probe("undetectable"));
    expect(await session.perform({ type })).toEqual(currentResult(type, 3));
    session.dispatch(brollEdit("own"));
    const barrier = session.perform({ type });
    await waitUntil(() => cloud.saves.length === 1);
    cloud.acknowledge(0, 4);
    expect(await barrier).toEqual(currentResult(type, 4));
  });

  test(`${type} that a reader's check answered clean is not returned once the tab took over and edited`, async () => {
    const cloud = new ControlledCloud(3, makeDocument());
    const gate = deferred<OtherWriterProbe>();
    let asked = 0;
    const session = await makeSession(cloud, new ManualRuntime(), "reader", memoryDrafts().drafts, () => {
      asked += 1;
      return gate.promise;
    });
    const barrier = session.perform({ type });
    await waitUntil(() => asked === 1);
    expect(await session.perform({ type: "take-over" })).toMatchObject({ kind: "ownership-acquired" });
    expect(session.dispatch(brollEdit("late"))).toMatchObject({ accepted: true });
    gate.resolve({ presence: "absent", unsaved: null });
    await waitUntil(() => cloud.saves.length === 1);
    expect(cloud.saves[0]?.document.brollUrl).toBe("https://cdn.example.com/late.mp4");
    expect(session.getSnapshot().cloud).toMatchObject({ state: expect.stringMatching(/pending|saving/), dirty: true });
    cloud.acknowledge(0, 4);
    expect(await barrier).toEqual(currentResult(type, 4));
    expect(cloud.saves).toHaveLength(1);
  });
}

/** The real lifecycle `beforeunload` listener over a session: how many times it would stop the page unloading. */
function beforeUnloadProbe(session: ReturnType<typeof createStudioEditingSession>): () => number {
  const listeners: Array<(event: Event) => void> = [];
  createBrowserStudioSessionLifecycle(
    { getSnapshot: () => session.getSnapshot(), perform: async () => ({ kind: "unavailable", reason: "invalid-state" }) },
    {
      addEventListener: (type, listener) => {
        if (type === "beforeunload") listeners.push(listener);
      },
      removeEventListener: () => undefined,
      setTimeout: () => 0,
      clearTimeout: () => undefined,
    },
  ).mount();
  return () => {
    let count = 0;
    const event = {
      preventDefault: () => {
        count += 1;
      },
      returnValue: undefined,
    } as unknown as BeforeUnloadEvent;
    for (const listener of listeners) listener(event);
    return count;
  };
}

test("a finished draft removal does not clear navigation protection for a newer document still being written", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const removals: Array<ReturnType<typeof deferred<"removed">>> = [];
  const writes: Array<ReturnType<typeof deferred<"written">>> = [];
  const session = await makeSession(cloud, runtime, "writer", {
    load: async () => null,
    write: () => {
      const held = deferred<"written">();
      writes.push(held);
      return held.promise;
    },
    remove: () => {
      const held = deferred<"removed">();
      removals.push(held);
      return held.promise;
    },
  });
  // Save on a clean writer answers current at once and starts the background draft removal.
  expect(await session.perform({ type: "checkpoint-cloud" })).toEqual({ kind: "cloud-current", revision: 3 });
  await waitUntil(() => removals.length === 1);
  // A newer edit, offline, whose Device Draft write queues behind the removal.
  session.dispatch(brollEdit("newer"));
  runtime.setOnline(false);
  runtime.advance(100);
  expect(session.getSnapshot().durability.protectsNavigation).toBe(true);

  const prevented = beforeUnloadProbe(session);

  removals[0]!.resolve("removed");
  await waitUntil(() => writes.length === 1);
  // The removal is done and the newer document's write is still held: the edit has no copy anywhere.
  expect(session.getSnapshot().durability).toMatchObject({ protectsNavigation: true });
  expect(prevented()).toBe(1);

  writes[0]!.resolve("written");
  await waitForSnapshot(session, (snapshot) => snapshot.durability.device === "durable");
  expect(session.getSnapshot().durability).toEqual({ device: "durable", protectsNavigation: false });
});

test("an acknowledgement's draft removal does not clear navigation protection for a newer edit still being written", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const removals: Array<ReturnType<typeof deferred<"removed">>> = [];
  const writes: Array<ReturnType<typeof deferred<"written">>> = [];
  let holdWrites = false;
  const session = await makeSession(cloud, runtime, "writer", {
    load: async () => null,
    write: () => {
      // The first edit's Device Draft lands at once; once held, later ones wait.
      if (!holdWrites) return Promise.resolve("written" as const);
      const held = deferred<"written">();
      writes.push(held);
      return held.promise;
    },
    remove: () => {
      const held = deferred<"removed">();
      removals.push(held);
      return held.promise;
    },
  });
  session.dispatch(brollEdit("first"));
  runtime.advance(100);
  const checkpoint = session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 1);
  holdWrites = true;
  cloud.acknowledge(0, 4);
  await waitUntil(() => removals.length === 1);
  // A newer edit while the acknowledgement's removal is held; offline so no save races it.
  session.dispatch(brollEdit("newer"));
  runtime.setOnline(false);
  runtime.advance(100);
  const prevented = beforeUnloadProbe(session);
  expect(prevented()).toBe(1);

  removals[0]!.resolve("removed");
  await waitUntil(() => writes.length === 1);
  expect(session.getSnapshot().durability.protectsNavigation).toBe(true);
  expect(prevented()).toBe(1);

  writes[0]!.resolve("written");
  await waitForSnapshot(session, (snapshot) => snapshot.durability.device === "durable");
  expect(session.getSnapshot().durability).toEqual({ device: "durable", protectsNavigation: false });
  void checkpoint;
});

test("an undo back to the cloud version whose removal is overtaken by the save's acknowledgement stays protected until its draft is written", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const removals: Array<ReturnType<typeof deferred<"removed">>> = [];
  const writes: Array<ReturnType<typeof deferred<"written">>> = [];
  let holdWrites = false;
  const session = await makeSession(cloud, runtime, "writer", {
    load: async () => null,
    write: () => {
      if (!holdWrites) return Promise.resolve("written" as const);
      const held = deferred<"written">();
      writes.push(held);
      return held.promise;
    },
    remove: () => {
      const held = deferred<"removed">();
      removals.push(held);
      return held.promise;
    },
  });
  session.dispatch(brollEdit("saved"));
  runtime.advance(100);
  const checkpoint = session.perform({ type: "checkpoint-cloud" });
  await waitUntil(() => cloud.saves.length === 1);
  holdWrites = true;
  // Undo back to the cloud version while the save is in flight: the draft is redundant, so removal starts.
  session.dispatch({ type: "history.undo" });
  runtime.advance(100);
  await waitUntil(() => removals.length === 1);
  // The acknowledgement lands first: the cloud now holds the edit the undo reverted, so the document is dirty again.
  cloud.acknowledge(0, 4);
  await waitUntil(() => session.getSnapshot().cloud.revision === 4);
  expect(session.getSnapshot().cloud.dirty).toBe(true);
  const prevented = beforeUnloadProbe(session);

  removals[0]!.resolve("removed");
  await waitUntil(() => removals.length >= 1 && session.getSnapshot().cloud.dirty);
  await Promise.resolve();
  await Promise.resolve();
  expect(session.getSnapshot().durability.protectsNavigation).toBe(true);
  expect(prevented()).toBe(1);
  runtime.advance(100);
  await waitUntil(() => writes.length === 1);
  expect(session.getSnapshot().durability.protectsNavigation).toBe(true);

  writes[0]!.resolve("written");
  await waitForSnapshot(session, (snapshot) => snapshot.durability.device === "durable");
  expect(session.getSnapshot().durability).toEqual({ device: "durable", protectsNavigation: false });
  void checkpoint;
});

for (const type of ["checkpoint-cloud", "prepare-cloud-revision"] as const) {
  test(`${type} that a degraded owner is still checking another tab for resolves closed when the page hides, not when the read ends`, async () => {
    const cloud = new ControlledCloud(3, makeDocument());
    const release = deferred<void>();
    let startup = true;
    let heldReads = 0;
    const session = await makeSession(
      cloud,
      new ManualRuntime(),
      "degraded",
      {
        load: async () => {
          if (startup) return null;
          heldReads += 1;
          await release.promise;
          return null;
        },
        write: async () => "written",
        remove: async () => "removed",
      },
      probe("undetectable"),
    );
    startup = false;
    session.dispatch(brollEdit("own"));
    const results: StudioOperationResult[] = [];
    const barrier = session.perform({ type }).then((result) => {
      results.push(result);
      return result;
    });
    await waitUntil(() => cloud.saves.length === 1);
    cloud.acknowledge(0, 4);
    await waitUntil(() => heldReads === 1);
    expect(await session.perform({ type: "close", reason: "pagehide" })).toEqual({ kind: "closed" });
    await waitUntil(() => results.length === 1);
    expect(results).toEqual([{ kind: "cloud-blocked", reason: "closed" }]);
    release.resolve();
    await barrier;
    await Promise.resolve();
    expect(results).toHaveLength(1);
  });

  test(`${type} on a reader whose other-tab check is held resolves closed when the page hides`, async () => {
    const cloud = new ControlledCloud(3, makeDocument());
    const gate = deferred<OtherWriterProbe>();
    let asked = 0;
    const session = await makeSession(cloud, new ManualRuntime(), "reader", memoryDrafts().drafts, () => {
      asked += 1;
      return gate.promise;
    });
    const results: StudioOperationResult[] = [];
    const barrier = session.perform({ type }).then((result) => {
      results.push(result);
      return result;
    });
    await waitUntil(() => asked === 1);
    await session.perform({ type: "close", reason: "pagehide" });
    await waitUntil(() => results.length === 1);
    expect(results).toEqual([{ kind: "cloud-blocked", reason: "closed" }]);
    gate.resolve({ presence: "absent", unsaved: null });
    await barrier;
    await Promise.resolve();
    expect(results).toHaveLength(1);
  });
}

test("a draft removal that succeeds after the draft store degraded does not declare edits durable that no draft can hold", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  // Quota: writes throw while reads and removals still work.
  const session = await makeSession(cloud, runtime, "writer", {
    load: async () => null,
    write: async () => {
      throw new Error("QuotaExceededError");
    },
    remove: async () => "removed",
  });
  session.dispatch(brollEdit("first"));
  runtime.advance(100);
  await waitForSnapshot(session, (snapshot) => snapshot.durability.device === "degraded");
  // The degraded commit saves, and its acknowledgement removes the (empty) draft successfully.
  runtime.advance(60_000);
  await waitUntil(() => cloud.saves.length === 1);
  cloud.acknowledge(0, 4);
  await waitForSnapshot(session, (snapshot) => snapshot.cloud.state === "current" && snapshot.cloud.revision === 4);
  await Promise.resolve();
  await Promise.resolve();
  // Offline edits after that have no draft and no cloud copy.
  runtime.setOnline(false);
  session.dispatch(brollEdit("later"));
  runtime.advance(100);
  expect(session.getSnapshot().cloud.dirty).toBe(true);
  expect(session.getSnapshot().durability).toEqual({ device: "degraded", protectsNavigation: true });
  expect(beforeUnloadProbe(session)()).toBe(1);
  expect(await checkpointBeforeLeaving(session, 50, () => false)).toBe("confirm");
});

test("choosing the cloud version in a conflict on a session whose draft store degraded leaves it clean and still degraded for later edits", async () => {
  const runtime = new ManualRuntime();
  const cloud = new ControlledCloud(3, makeDocument());
  const session = await makeSession(cloud, runtime, "writer", {
    load: async () => null,
    write: async () => {
      throw new Error("QuotaExceededError");
    },
    remove: async () => "removed",
  });
  session.dispatch(brollEdit("device"));
  runtime.advance(100);
  await waitForSnapshot(session, (snapshot) => snapshot.durability.device === "degraded");
  cloud.setHead(4, makeDocument("https://cdn.example.com/cloud.mp4"));
  runtime.advance(60_000);
  await waitUntil(() => cloud.saves.length === 1);
  cloud.respond(0, { kind: "revision-conflict", currentRevision: 4 });
  await waitForSnapshot(session, (snapshot) => snapshot.status === "conflict");
  expect(await session.perform({ type: "resolve-conflict", choice: "cloud" })).toMatchObject({ kind: "conflict-resolved" });
  const clean = session.getSnapshot();
  expect(clean.cloud).toMatchObject({ state: "current", dirty: false, revision: 4 });
  expect(clean.document.brollUrl).toBe("https://cdn.example.com/cloud.mp4");
  // Clean, so nothing needs confirming; the store is still unusable, so the next edit is unprotected.
  expect(await checkpointBeforeLeaving(session, 50, () => false)).toBe("leave");
  runtime.setOnline(false);
  session.dispatch(brollEdit("after"));
  expect(await checkpointBeforeLeaving(session, 50, () => false)).toBe("confirm");
});

/**
 * A clean degraded owner whose first Device Draft read after startup is held (the other-tab check of a barrier
 * waits on it), with an optional hold on draft writes. Its probe answers "undetectable, nobody answered".
 */
async function heldReadSession() {
  const cloud = new ControlledCloud(3, makeDocument());
  const runtime = new ManualRuntime();
  const readGate = deferred<void>();
  let startup = true;
  let reads = 0;
  let holdWrites = false;
  const writes: Array<ReturnType<typeof deferred<"written">>> = [];
  let participant: StudioCoordinationParticipant | null = null;
  const session = await makeSession(
    cloud,
    runtime,
    "degraded",
    {
      load: async () => {
        if (startup) return null;
        reads += 1;
        if (reads === 1) await readGate.promise;
        return null;
      },
      write: () => {
        if (!holdWrites) return Promise.resolve("written" as const);
        const held = deferred<"written">();
        writes.push(held);
        return held.promise;
      },
      remove: async () => "removed",
    },
    probe("undetectable"),
    { capture: (registered) => (participant = registered) },
  );
  startup = false;
  return {
    cloud,
    runtime,
    session,
    writes,
    participant: () => participant!,
    reads: () => reads,
    holdWrites: () => {
      holdWrites = true;
    },
    releaseRead: () => readGate.resolve(),
  };
}

function collectResult(promise: Promise<StudioOperationResult>) {
  const results: StudioOperationResult[] = [];
  const settled = promise.then((result) => {
    results.push(result);
    return result;
  });
  return { results, settled };
}

const blockedClosed: StudioOperationResult = { kind: "cloud-blocked", reason: "closed" };

for (const type of ["checkpoint-cloud", "prepare-cloud-revision"] as const) {
  test(`${type}: a cancelled confirmation does nothing when its late check ends, even after ownership returns and a new edit lands`, async () => {
    const held = await heldReadSession();
    const { results, settled } = collectResult(held.session.perform({ type }));
    await waitUntil(() => held.reads() === 1);
    held.session.dispatch(brollEdit("first"));
    held.participant().onOwnershipLost();
    await waitUntil(() => results.length === 1);
    expect(results).toEqual([{ kind: "cloud-blocked", reason: "read-only" }]);
    expect(await held.session.perform({ type: "take-over" })).toMatchObject({ kind: "ownership-acquired" });
    // An ordinary edit: no boundary has asked for a save of it.
    held.session.dispatch(brollEdit("later"));
    expect(held.cloud.saves).toHaveLength(0);
    held.releaseRead();
    await settled;
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    expect(held.cloud.saves).toHaveLength(0);
    expect(results).toHaveLength(1);
  });

  test(`${type}: close settles a confirming barrier at once, while the draft read and the close-time draft write are both held`, async () => {
    const held = await heldReadSession();
    const { results, settled } = collectResult(held.session.perform({ type }));
    await waitUntil(() => held.reads() === 1);
    held.holdWrites();
    held.session.dispatch(brollEdit("newer"));
    held.runtime.advance(100);
    await waitUntil(() => held.writes.length === 1);
    const closing = held.session.perform({ type: "close", reason: "pagehide" });
    await waitUntil(() => results.length === 1);
    expect(results).toEqual([blockedClosed]);
    expect(held.session.getSnapshot().status).toBe("closed");
    held.releaseRead();
    // Close queues its own checkpoint behind the held write; let every write through.
    let released = 0;
    for (let turn = 0; turn < 200; turn += 1) {
      while (released < held.writes.length) held.writes[released++]!.resolve("written");
      await Promise.resolve();
    }
    await closing;
    await settled;
    expect(results).toHaveLength(1);
  });

  for (const outcome of [
    { kind: "rejected", code: "INVALID_EDIT" },
    { kind: "authentication-lost" },
    { kind: "missing" },
    { kind: "revision-conflict", currentRevision: 4 },
  ] as const) {
    test(`${type}: a terminal reset failure (${outcome.kind}) settles an older confirming barrier while its read is held`, async () => {
      const held = await heldReadSession();
      const { results, settled } = collectResult(held.session.perform({ type }));
      await waitUntil(() => held.reads() === 1);
      const reset = held.session.perform({ type: "reset-to-original" });
      await waitUntil(() => held.cloud.resets.length === 1);
      held.cloud.resets[0]!.result.resolve(outcome);
      const resetResult = await reset;
      expect(resetResult.kind).toBe("cloud-blocked");
      await waitUntil(() => results.length === 1);
      expect(results[0]).toEqual(resetResult);
      held.releaseRead();
      await settled;
      expect(results).toHaveLength(1);
    });
  }
}

for (const type of ["checkpoint-cloud", "prepare-cloud-revision"] as const) {
  test(`${type}: an older confirming barrier survives a recoverable save-conflict refresh and succeeds with the merged save`, async () => {
    const held = await heldReadSession();
    const older = collectResult(held.session.perform({ type }));
    await waitUntil(() => held.reads() === 1);
    held.session.dispatch(brollEdit("local"));
    const regular = collectResult(held.session.perform({ type }));
    await waitUntil(() => held.cloud.saves.length === 1);
    // The remote head moved on a disjoint field, so the refresh merges without a conflict.
    const remote = makeDocument();
    remote.deletedRanges = [{ startSec: 20, endSec: 21 }];
    const head = held.cloud.deferHeadLoad();
    held.cloud.respond(0, { kind: "revision-conflict", currentRevision: 4 });
    await waitForSnapshot(held.session, (snapshot) => snapshot.status === "starting");
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    // Recoverable: the session is refreshing, not in a terminal revision conflict.
    expect(held.session.getSnapshot().status).toBe("starting");
    expect(older.results).toEqual([]);
    head.resolve({ revision: 4, document: structuredClone(remote) });
    await waitUntil(() => held.cloud.saves.length === 2);
    held.cloud.acknowledge(1, 5);
    await regular.settled;
    const current = type === "prepare-cloud-revision"
      ? { kind: "cloud-prepared", revision: 5 }
      : { kind: "cloud-current", revision: 5 };
    expect(regular.results).toEqual([current]);
    held.releaseRead();
    await older.settled;
    expect(older.results).toEqual([current]);
  });

  for (const ownership of ["writer", "degraded"] as const) {
    test(`${type}: a ${ownership} owner's close settles a save waiter at once, while the draft write is held`, async () => {
      const cloud = new ControlledCloud(3, makeDocument());
      const writes: Array<ReturnType<typeof deferred<"written">>> = [];
      let holdWrites = false;
      const session = await makeSession(cloud, new ManualRuntime(), ownership, {
        load: async () => null,
        write: () => {
          if (!holdWrites) return Promise.resolve("written" as const);
          const gate = deferred<"written">();
          writes.push(gate);
          return gate.promise;
        },
        remove: async () => "removed",
      });
      holdWrites = true;
      session.dispatch(brollEdit("edit"));
      const { results, settled } = collectResult(session.perform({ type }));
      // The barrier's save waits behind the held draft write.
      await waitUntil(() => writes.length === 1);
      const closing = session.perform({ type: "close", reason: "pagehide" });
      await waitUntil(() => results.length === 1);
      expect(results).toEqual([blockedClosed]);
      expect(session.getSnapshot().status).toBe("closed");
      expect(cloud.saves).toHaveLength(0);
      let released = 0;
      for (let turn = 0; turn < 200; turn += 1) {
        while (released < writes.length) writes[released++]!.resolve("written");
        await Promise.resolve();
      }
      await closing;
      await settled;
      expect(results).toHaveLength(1);
      expect(cloud.saves).toHaveLength(0);
    });
  }
}

for (const type of ["checkpoint-cloud", "prepare-cloud-revision"] as const) {
  test(`${type}: an older confirmation whose read ends during the conflict refresh waits for the merged result`, async () => {
    const held = await heldReadSession();
    const older = collectResult(held.session.perform({ type }));
    await waitUntil(() => held.reads() === 1);
    held.session.dispatch(brollEdit("local"));
    const regular = collectResult(held.session.perform({ type }));
    await waitUntil(() => held.cloud.saves.length === 1);
    const remote = makeDocument();
    remote.deletedRanges = [{ startSec: 20, endSec: 21 }];
    const head = held.cloud.deferHeadLoad();
    held.cloud.respond(0, { kind: "revision-conflict", currentRevision: 4 });
    await waitForSnapshot(held.session, (snapshot) => snapshot.status === "starting");
    // The slow read finishes while the recovery head is still held.
    held.releaseRead();
    for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
    expect(older.results).toEqual([]);
    head.resolve({ revision: 4, document: structuredClone(remote) });
    await waitUntil(() => held.cloud.saves.length === 2);
    held.cloud.acknowledge(1, 5);
    await regular.settled;
    await older.settled;
    const current = type === "prepare-cloud-revision"
      ? { kind: "cloud-prepared", revision: 5 }
      : { kind: "cloud-current", revision: 5 };
    expect(regular.results).toEqual([current]);
    expect(older.results).toEqual([current]);
  });

  for (const outcome of [
    { kind: "rejected", code: "INVALID_EDIT" },
    { kind: "authentication-lost" },
    { kind: "missing" },
  ] as const) {
    test(`${type}: a terminal save response (${outcome.kind}) that lands while resume holds its head settles an older confirmation`, async () => {
      const held = await heldReadSession();
      const older = collectResult(held.session.perform({ type }));
      await waitUntil(() => held.reads() === 1);
      held.session.dispatch(brollEdit("local"));
      const regular = collectResult(held.session.perform({ type }));
      await waitUntil(() => held.cloud.saves.length === 1);
      const head = held.cloud.deferHeadLoad();
      const resume = held.session.perform({ type: "resume" });
      await waitForSnapshot(held.session, (snapshot) => snapshot.status === "starting");
      held.cloud.respond(0, outcome);
      await regular.settled;
      await waitUntil(() => older.results.length === 1);
      expect(older.results).toEqual(regular.results);
      expect(older.results[0]?.kind).toBe("cloud-blocked");
      head.resolve({ revision: 3, document: makeDocument() });
      await resume;
      held.releaseRead();
      await older.settled;
      expect(older.results).toHaveLength(1);
    });
  }
}

for (const type of ["checkpoint-cloud", "prepare-cloud-revision"] as const) {
  test(`${type}: a take-over that ends in an unresolved conflict settles an older confirmation whose read is held`, async () => {
    const cloud = new ControlledCloud(3, makeDocument());
    const gate = deferred<void>();
    let startup = true;
    let reads = 0;
    const session = await makeSession(
      cloud,
      new ManualRuntime(),
      "reader",
      {
        load: async () => {
          if (startup) return null;
          reads += 1;
          if (reads === 1) {
            await gate.promise;
            return null;
          }
          // The take-over's own read finds the other writer's retained draft.
          return recoveredDraft();
        },
        write: async () => "written",
        remove: async () => "removed",
      },
      probe("absent"),
    );
    startup = false;
    const older = collectResult(session.perform({ type }));
    await waitUntil(() => reads === 1);
    cloud.setHead(4, makeDocument("https://cdn.example.com/cloud.mp4"));
    expect(await session.perform({ type: "take-over" })).toMatchObject({ kind: "ownership-acquired" });
    expect(session.getSnapshot().status).toBe("conflict");
    await waitUntil(() => older.results.length === 1);
    expect(older.results).toEqual([{ kind: "cloud-blocked", reason: "unresolved-conflict" }]);
    gate.resolve();
    await older.settled;
    expect(older.results).toHaveLength(1);
  });

  test(`${type}: an older non-reset confirmation survives a recoverable conflict refresh inside a reset's checkpoint`, async () => {
    const held = await heldReadSession();
    const older = collectResult(held.session.perform({ type }));
    await waitUntil(() => held.reads() === 1);
    held.session.dispatch(brollEdit("local"));
    const reset = held.session.perform({ type: "reset-to-original" });
    await waitUntil(() => held.cloud.saves.length === 1);
    const remote = makeDocument();
    remote.deletedRanges = [{ startSec: 20, endSec: 21 }];
    const head = held.cloud.deferHeadLoad();
    held.cloud.respond(0, { kind: "revision-conflict", currentRevision: 4 });
    await waitForSnapshot(held.session, (snapshot) => snapshot.status === "starting");
    held.releaseRead();
    for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
    expect(older.results).toEqual([]);
    head.resolve({ revision: 4, document: structuredClone(remote) });
    await waitUntil(() => held.cloud.saves.length === 2);
    held.cloud.acknowledge(1, 5);
    await older.settled;
    expect(older.results).toEqual([
      type === "prepare-cloud-revision"
        ? { kind: "cloud-prepared", revision: 5 }
        : { kind: "cloud-current", revision: 5 },
    ]);
    await waitUntil(() => held.cloud.resets.length === 1);
    held.cloud.resets[0]!.result.resolve({ kind: "reset", revision: 6, document: makeDocument() });
    expect(await reset).toMatchObject({ kind: "reset-complete", revision: 6 });
  });
}

/** A writer whose save hit a 409 and whose recovery head load is held, so the session sits in a head refresh. */
async function heldRefreshSession() {
  const cloud = new ControlledCloud(3, makeDocument());
  let participant: StudioCoordinationParticipant | null = null;
  const session = await makeSession(cloud, new ManualRuntime(), "writer", memoryDrafts().drafts, undefined, {
    capture: (registered) => (participant = registered),
  });
  return { cloud, session, participant: () => participant! };
}

for (const type of ["checkpoint-cloud", "prepare-cloud-revision"] as const) {
  async function refreshInFlight() {
    const held = await heldRefreshSession();
    held.session.dispatch(brollEdit("local"));
    const first = collectResult(held.session.perform({ type }));
    await waitUntil(() => held.cloud.saves.length === 1);
    const head = held.cloud.deferHeadLoad();
    held.cloud.respond(0, { kind: "revision-conflict", currentRevision: 4 });
    await waitForSnapshot(held.session, (snapshot) => snapshot.status === "starting");
    return { ...held, head, first };
  }

  test(`${type}: a barrier that arrives during a head refresh resolves closed when the page hides, before the head is released`, async () => {
    const held = await refreshInFlight();
    const fresh = collectResult(held.session.perform({ type }));
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    expect(fresh.results).toEqual([]);
    await held.session.perform({ type: "close", reason: "pagehide" });
    await waitUntil(() => fresh.results.length === 1);
    expect(fresh.results).toEqual([blockedClosed]);
    held.head.resolve({ revision: 4, document: makeDocument() });
    await fresh.settled;
    await held.first.settled;
    expect(fresh.results).toHaveLength(1);
    expect(held.first.results).toEqual([blockedClosed]);
  });

  test(`${type}: a barrier that arrives after close, while the refresh is still running, resolves closed`, async () => {
    const held = await refreshInFlight();
    await held.session.perform({ type: "close", reason: "pagehide" });
    const late = collectResult(held.session.perform({ type }));
    await waitUntil(() => late.results.length === 1);
    expect(late.results).toEqual([blockedClosed]);
    held.head.resolve({ revision: 4, document: makeDocument() });
  });

  test(`${type}: losing ownership mid-refresh with edits settles a barrier that arrived during it as read-only`, async () => {
    const held = await refreshInFlight();
    const fresh = collectResult(held.session.perform({ type }));
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    expect(fresh.results).toEqual([]);
    held.participant().onOwnershipLost();
    await waitUntil(() => fresh.results.length === 1);
    expect(fresh.results).toEqual([{ kind: "cloud-blocked", reason: "read-only" }]);
    held.head.resolve({ revision: 4, document: makeDocument() });
    await fresh.settled;
    expect(fresh.results).toHaveLength(1);
  });

  test(`${type}: losing ownership mid-refresh with no edits releases a barrier that arrived during it`, async () => {
    const held = await heldRefreshSession();
    const head = held.cloud.deferHeadLoad();
    const resume = held.session.perform({ type: "resume" });
    await waitForSnapshot(held.session, (snapshot) => snapshot.status === "starting");
    const fresh = collectResult(held.session.perform({ type }));
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    expect(fresh.results).toEqual([]);
    held.participant().onOwnershipLost();
    await waitUntil(() => fresh.results.length === 1);
    expect(fresh.results).toEqual([
      type === "prepare-cloud-revision"
        ? { kind: "cloud-prepared", revision: 3 }
        : { kind: "cloud-current", revision: 3 },
    ]);
    head.resolve({ revision: 3, document: makeDocument() });
    await resume;
    expect(fresh.results).toHaveLength(1);
  });
}

/** What a barrier resolves to once the cloud holds `revision`. */
const currentAt = (type: "checkpoint-cloud" | "prepare-cloud-revision", revision: number): StudioOperationResult =>
  type === "prepare-cloud-revision" ? { kind: "cloud-prepared", revision } : { kind: "cloud-current", revision };

/** A remote head that differs from the base on a disjoint field, so a refresh merges it without a conflict. */
function disjointRemote(): EditorDocument {
  const remote = makeDocument();
  remote.deletedRanges = [{ startSec: 20, endSec: 21 }];
  return remote;
}

for (const type of ["checkpoint-cloud", "prepare-cloud-revision"] as const) {
  test(`${type}: a refresh superseded by a newer one does not keep later barriers waiting on its held head load`, async () => {
    const held = await heldRefreshSession();
    // A save is in flight.
    held.session.dispatch(brollEdit("local"));
    const first = collectResult(held.session.perform({ type }));
    await waitUntil(() => held.cloud.saves.length === 1);
    // R1: a resume refresh whose head load is held for the whole test.
    const r1Head = held.cloud.deferHeadLoad();
    const resume = held.session.perform({ type: "resume" });
    await waitForSnapshot(held.session, (snapshot) => snapshot.status === "starting");
    // The save gets a 409; its refresh R2 supersedes R1 and completes by merging.
    held.cloud.setHead(4, disjointRemote());
    held.cloud.respond(0, { kind: "revision-conflict", currentRevision: 4 });
    await waitUntil(() => held.cloud.saves.length === 2);
    held.cloud.acknowledge(1, 5);
    await first.settled;
    expect(first.results).toEqual([currentAt(type, 5)]);
    // A new barrier with a new edit must save and resolve; R1's load is still held.
    held.session.dispatch(brollEdit("later"));
    const next = collectResult(held.session.perform({ type }));
    await waitUntil(() => held.cloud.saves.length === 3);
    held.cloud.acknowledge(2, 6);
    await waitUntil(() => next.results.length === 1);
    expect(next.results).toEqual([currentAt(type, 6)]);
    r1Head.resolve({ revision: 3, document: makeDocument() });
    await resume;
  });

  test(`${type}: ownership lost mid-refresh, then a take-over and a completed 409 refresh, leaves barriers unblocked`, async () => {
    const held = await heldRefreshSession();
    const r1Head = held.cloud.deferHeadLoad();
    const resume = held.session.perform({ type: "resume" });
    await waitForSnapshot(held.session, (snapshot) => snapshot.status === "starting");
    held.participant().onOwnershipLost();
    expect(await held.session.perform({ type: "take-over" })).toMatchObject({ kind: "ownership-acquired" });
    held.session.dispatch(brollEdit("local"));
    const first = collectResult(held.session.perform({ type }));
    await waitUntil(() => held.cloud.saves.length === 1);
    held.cloud.setHead(4, disjointRemote());
    held.cloud.respond(0, { kind: "revision-conflict", currentRevision: 4 });
    await waitUntil(() => held.cloud.saves.length === 2);
    held.cloud.acknowledge(1, 5);
    await first.settled;
    expect(first.results).toEqual([currentAt(type, 5)]);
    const next = collectResult(held.session.perform({ type }));
    await waitUntil(() => next.results.length === 1);
    expect(next.results).toEqual([currentAt(type, 5)]);
    r1Head.resolve({ revision: 3, document: makeDocument() });
    await resume;
  });

  test(`${type}: after a take-over and a completed refresh, a dead refresh from the old generation blocks nothing (Sol's repro)`, async () => {
    const held = await heldRefreshSession();
    const oldHead = held.cloud.deferHeadLoad();
    const oldResume = held.session.perform({ type: "resume" });
    await waitForSnapshot(held.session, (snapshot) => snapshot.status === "starting");
    held.participant().onOwnershipLost();
    expect(await held.session.perform({ type: "take-over" })).toMatchObject({ kind: "ownership-acquired" });
    expect(await held.session.perform({ type: "resume" })).toMatchObject({ kind: "cloud-refreshed" });
    expect(held.session.getSnapshot().cloud).toMatchObject({ state: "current", dirty: false, revision: 3 });
    const barrier = collectResult(held.session.perform({ type }));
    await waitUntil(() => barrier.results.length === 1);
    expect(barrier.results).toEqual([currentAt(type, 3)]);
    oldHead.resolve({ revision: 3, document: makeDocument() });
    await oldResume;
    expect(barrier.results).toHaveLength(1);
  });
}

for (const type of ["checkpoint-cloud", "prepare-cloud-revision"] as const) {
  async function readerResuming() {
    const cloud = new ControlledCloud(3, makeDocument());
    const session = await makeSession(cloud, new ManualRuntime(), "reader");
    const oldHead = cloud.deferHeadLoad();
    const oldResume = session.perform({ type: "resume" });
    await waitForSnapshot(session, (snapshot) => snapshot.status === "starting");
    return { cloud, session, oldHead, oldResume };
  }

  test(`${type}: a take-over that supersedes a reader's held resume answers a barrier before the old head returns, and the late head publishes nothing (Sol re-review 11)`, async () => {
    const held = await readerResuming();
    expect(await held.session.perform({ type: "take-over" })).toMatchObject({ kind: "ownership-acquired" });
    expect(held.session.getSnapshot()).toMatchObject({
      status: "ready",
      ownership: { kind: "writer", generation: 2 },
      cloud: { state: "current", dirty: false },
    });
    const barrier = collectResult(held.session.perform({ type }));
    await waitUntil(() => barrier.results.length === 1);
    expect(barrier.results).toEqual([currentAt(type, 3)]);
    expect(held.session.getSnapshot().ownership).toMatchObject({ kind: "writer", generation: 2 });
    // The old refresh's head finally returns: it must be dropped.
    const seen: string[] = [];
    const unsubscribe = held.session.subscribe(() => {
      const snapshot = held.session.getSnapshot();
      seen.push(`${snapshot.status}/${snapshot.ownership.kind}/${snapshot.ownership.generation}`);
    });
    held.oldHead.resolve({ revision: 3, document: makeDocument() });
    await held.oldResume;
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    unsubscribe();
    expect(seen).toEqual([]);
    expect(held.session.getSnapshot()).toMatchObject({
      status: "ready",
      ownership: { kind: "writer", generation: 2 },
    });
    expect(barrier.results).toHaveLength(1);
    expect(held.cloud.saves).toHaveLength(0);
  });

  test(`${type}: a failed take-over leaves the reader's refresh live, and it still completes as a reader`, async () => {
    const cloud = new ControlledCloud(3, makeDocument());
    const runtime = new ManualRuntime();
    const session = createStudioEditingSession(
      { userId: "user", projectId: "project", clipId: "clip", cloudRevision: 3, document: makeDocument(), segments: [] },
      {
        drafts: { load: async () => null, write: async () => "written", remove: async () => "removed" },
        coordination: {
          start: async () => ({ kind: "reader", generation: 1 }),
          takeOver: async () => ({ kind: "failed" }),
          close: () => undefined,
        },
        cloud,
        runtime,
      },
    );
    await waitForSnapshot(session, (snapshot) => snapshot.status === "ready");
    const oldHead = cloud.deferHeadLoad();
    const resume = session.perform({ type: "resume" });
    await waitForSnapshot(session, (snapshot) => snapshot.status === "starting");
    expect(await session.perform({ type: "take-over" })).toMatchObject({ kind: "unavailable" });
    oldHead.resolve({ revision: 3, document: makeDocument() });
    expect(await resume).toMatchObject({ kind: "cloud-refreshed", revision: 3 });
    expect(session.getSnapshot().ownership).toMatchObject({ kind: "reader", generation: 1 });
  });
}

for (const type of ["checkpoint-cloud", "prepare-cloud-revision"] as const) {
  /** A reader whose resume R1 and `coordination.takeOver` are both held. */
  async function readerTakingOver() {
    const cloud = new ControlledCloud(3, makeDocument());
    const acquisition = deferred<{ kind: "acquired"; generation: number; forced: boolean }>();
    const session = createStudioEditingSession(
      { userId: "user", projectId: "project", clipId: "clip", cloudRevision: 3, document: makeDocument(), segments: [] },
      {
        drafts: { load: async () => null, write: async () => "written", remove: async () => "removed" },
        coordination: {
          start: async () => ({ kind: "reader", generation: 1 }),
          takeOver: () => acquisition.promise,
          close: () => undefined,
        },
        cloud,
        runtime: new ManualRuntime(),
      },
    );
    await waitForSnapshot(session, (snapshot) => snapshot.status === "ready");
    const r1Head = cloud.deferHeadLoad();
    const r1 = session.perform({ type: "resume" });
    await waitForSnapshot(session, (snapshot) => snapshot.status === "starting");
    const takeOver = session.perform({ type: "take-over" });
    return { cloud, session, acquisition, r1Head, r1, takeOver };
  }

  async function acquireWithR1Done() {
    const held = await readerTakingOver();
    // R1 completes during the coordination await and restores its pre-refresh projection.
    held.r1Head.resolve({ revision: 3, document: makeDocument() });
    expect(await held.r1).toMatchObject({ kind: "cloud-refreshed", revision: 3 });
    const takeOverHead = held.cloud.deferHeadLoad();
    held.acquisition.resolve({ kind: "acquired", generation: 2, forced: false });
    // Let take-over reach its head load.
    for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
    return { ...held, takeOverHead };
  }

  test(`${type}: a resume admitted during take-over's head load does not outlive the take-over (Sol re-review 12)`, async () => {
    const held = await acquireWithR1Done();
    const r2Head = held.cloud.deferHeadLoad();
    const r2 = held.session.perform({ type: "resume" });
    held.takeOverHead.resolve({ revision: 3, document: makeDocument() });
    expect(await held.takeOver).toMatchObject({ kind: "ownership-acquired" });
    expect(held.session.getSnapshot()).toMatchObject({ status: "ready", ownership: { kind: "writer", generation: 2 } });
    const barrier = collectResult(held.session.perform({ type }));
    await waitUntil(() => barrier.results.length === 1);
    expect(barrier.results).toEqual([currentAt(type, 3)]);
    r2Head.resolve({ revision: 3, document: makeDocument() });
    await r2;
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    expect(held.session.getSnapshot()).toMatchObject({ status: "ready", ownership: { kind: "writer", generation: 2 } });
    expect(barrier.results).toHaveLength(1);
    expect(held.cloud.saves).toHaveLength(0);
  });

  test(`${type}: resume during take-over is a no-op and starts no head load`, async () => {
    const held = await acquireWithR1Done();
    const loadsBefore = held.cloud.headLoads;
    expect(await held.session.perform({ type: "resume" })).toEqual({ kind: "unavailable", reason: "invalid-state" });
    expect(held.cloud.headLoads).toBe(loadsBefore);
    held.takeOverHead.resolve({ revision: 3, document: makeDocument() });
    expect(await held.takeOver).toMatchObject({ kind: "ownership-acquired" });
    // Take-over is over: resume works again, as a writer.
    expect(await held.session.perform({ type: "resume" })).toMatchObject({ kind: "cloud-refreshed", revision: 3 });
    expect(held.session.getSnapshot().ownership).toMatchObject({ kind: "writer", generation: 2 });
  });
}

for (const type of ["checkpoint-cloud", "prepare-cloud-revision"] as const) {
  /** A reader whose take-over holds its head load (`oldHead`); each acquisition gets the next generation. */
  async function readerTakeOverHoldingHead() {
    const cloud = new ControlledCloud(3, makeDocument());
    let participant: StudioCoordinationParticipant | null = null;
    let generation = 1;
    const session = createStudioEditingSession(
      { userId: "user", projectId: "project", clipId: "clip", cloudRevision: 3, document: makeDocument(), segments: [] },
      {
        drafts: { load: async () => null, write: async () => "written", remove: async () => "removed" },
        coordination: {
          start: async (registered) => {
            participant = registered;
            return { kind: "reader", generation: 1 };
          },
          takeOver: async () => ({ kind: "acquired", generation: ++generation, forced: false }),
          close: () => undefined,
        },
        cloud,
        runtime: new ManualRuntime(),
      },
    );
    await waitForSnapshot(session, (snapshot) => snapshot.status === "ready");
    const oldHead = cloud.deferHeadLoad();
    const oldTakeOver = session.perform({ type: "take-over" });
    for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
    return { cloud, session, oldHead, oldTakeOver, participant: () => participant! };
  }

  test(`${type}: ownership lost during a take-over's held head read lets resume run at once (Sol re-review 13)`, async () => {
    const held = await readerTakeOverHoldingHead();
    held.participant().onOwnershipLost();
    held.cloud.setHead(4, makeDocument());
    const loadsBefore = held.cloud.headLoads;
    expect(await held.session.perform({ type: "resume" })).toMatchObject({ kind: "cloud-refreshed", revision: 4 });
    expect(held.cloud.headLoads).toBe(loadsBefore + 1);
    expect(held.session.getSnapshot()).toMatchObject({ status: "ready", ownership: { kind: "reader" } });
    const barrier = collectResult(held.session.perform({ type }));
    await waitUntil(() => barrier.results.length === 1);
    expect(barrier.results).toEqual([currentAt(type, 4)]);
    // The obsolete head returns: its take-over publishes nothing.
    const seen: string[] = [];
    const unsubscribe = held.session.subscribe(() => seen.push(held.session.getSnapshot().ownership.kind));
    held.oldHead.resolve({ revision: 3, document: makeDocument() });
    expect(await held.oldTakeOver).toEqual({ kind: "unavailable", reason: "invalid-state" });
    unsubscribe();
    expect(seen).toEqual([]);
    expect(held.session.getSnapshot()).toMatchObject({ status: "ready", ownership: { kind: "reader" } });
    expect(barrier.results).toHaveLength(1);
  });

  test(`${type}: after ownership loss a second take-over is admitted while the obsolete one is still reading`, async () => {
    const held = await readerTakeOverHoldingHead();
    held.participant().onOwnershipLost();
    expect(await held.session.perform({ type: "take-over" })).toMatchObject({ kind: "ownership-acquired" });
    expect(held.session.getSnapshot().ownership).toMatchObject({ kind: "writer", generation: 3 });
    held.oldHead.resolve({ revision: 3, document: makeDocument() });
    expect(await held.oldTakeOver).toEqual({ kind: "unavailable", reason: "invalid-state" });
    expect(held.session.getSnapshot()).toMatchObject({ status: "ready", ownership: { kind: "writer", generation: 3 } });
  });

  test(`${type}: an obsolete take-over finishing late does not clear a newer take-over's exclusion`, async () => {
    const held = await readerTakeOverHoldingHead();
    held.participant().onOwnershipLost();
    const newerHead = held.cloud.deferHeadLoad();
    const newer = held.session.perform({ type: "take-over" });
    for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
    // The obsolete one finishes first.
    held.oldHead.resolve({ revision: 3, document: makeDocument() });
    expect(await held.oldTakeOver).toEqual({ kind: "unavailable", reason: "invalid-state" });
    const loads = held.cloud.headLoads;
    expect(await held.session.perform({ type: "resume" })).toEqual({ kind: "unavailable", reason: "invalid-state" });
    expect(held.cloud.headLoads).toBe(loads);
    newerHead.resolve({ revision: 3, document: makeDocument() });
    expect(await newer).toMatchObject({ kind: "ownership-acquired" });
    expect(await held.session.perform({ type: "resume" })).toMatchObject({ kind: "cloud-refreshed", revision: 3 });
  });
}

for (const type of ["checkpoint-cloud", "prepare-cloud-revision"] as const) {
  test(`${type}: a clean owner that loses ownership while its refresh retries answers as a clean reader, not a parked one`, async () => {
    const held = await heldRefreshSession();
    const loadHead = held.cloud.loadHead;
    held.cloud.loadHead = async () => {
      throw new Error("network");
    };
    const resume = held.session.perform({ type: "resume" });
    await waitForSnapshot(held.session, (snapshot) => snapshot.cloud.state === "retrying");
    held.participant().onOwnershipLost();
    expect(held.session.getSnapshot()).toMatchObject({
      status: "ready",
      ownership: { kind: "reader" },
      cloud: { state: "current", dirty: false },
    });
    const barrier = collectResult(held.session.perform({ type }));
    await waitUntil(() => barrier.results.length === 1);
    expect(barrier.results).toEqual([currentAt(type, 3)]);
    held.cloud.loadHead = loadHead;
    await resume;
  });
}

test("take-over is not offered while a take-over runs, even after a reader's refresh ends during it", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const acquisition = deferred<{ kind: "acquired"; generation: number; forced: boolean }>();
  const session = createStudioEditingSession(
    { userId: "user", projectId: "project", clipId: "clip", cloudRevision: 3, document: makeDocument(), segments: [] },
    {
      drafts: { load: async () => null, write: async () => "written", remove: async () => "removed" },
      coordination: {
        start: async () => ({ kind: "reader", generation: 1 }),
        takeOver: () => acquisition.promise,
        close: () => undefined,
      },
      cloud,
      runtime: new ManualRuntime(),
    },
  );
  await waitForSnapshot(session, (snapshot) => snapshot.status === "ready");
  const r1Head = cloud.deferHeadLoad();
  const r1 = session.perform({ type: "resume" });
  await waitForSnapshot(session, (snapshot) => snapshot.status === "starting");
  const takeOver = session.perform({ type: "take-over" });
  expect(session.getSnapshot().capabilities.takeOver).toBe(false);
  // The reader's refresh ends while coordination is still deciding.
  r1Head.resolve({ revision: 3, document: makeDocument() });
  expect(await r1).toMatchObject({ kind: "cloud-refreshed", revision: 3 });
  expect(session.getSnapshot()).toMatchObject({ status: "starting", ownership: { kind: "pending" } });
  expect(session.getSnapshot().capabilities.takeOver).toBe(false);
  // Acquired, with the head read still held: the snapshot already says so.
  const takeOverHead = cloud.deferHeadLoad();
  acquisition.resolve({ kind: "acquired", generation: 2, forced: false });
  await waitUntil(() => session.getSnapshot().ownership.generation === 2);
  expect(session.getSnapshot()).toMatchObject({ status: "starting", ownership: { kind: "pending", generation: 2 } });
  expect(session.getSnapshot().capabilities.takeOver).toBe(false);
  takeOverHead.resolve({ revision: 3, document: makeDocument() });
  expect(await takeOver).toMatchObject({ kind: "ownership-acquired" });
  expect(session.getSnapshot()).toMatchObject({ status: "ready", ownership: { kind: "writer", generation: 2 } });
});

test("a take-over whose reads never answer gives up at its deadline, stays a reader, and can be tried again", async () => {
  const cloud = new ControlledCloud(3, makeDocument());
  const runtime = new ManualRuntime();
  const relinquished: number[] = [];
  let generation = 1;
  const session = createStudioEditingSession(
    { userId: "user", projectId: "project", clipId: "clip", cloudRevision: 3, document: makeDocument(), segments: [] },
    {
      drafts: { load: async () => null, write: async () => "written", remove: async () => "removed" },
      coordination: {
        start: async () => ({ kind: "reader", generation: 1 }),
        takeOver: async () => ({ kind: "acquired", generation: ++generation, forced: false }),
        relinquish: () => relinquished.push(generation),
        close: () => undefined,
      },
      cloud,
      runtime,
    },
  );
  await waitForSnapshot(session, (snapshot) => snapshot.status === "ready");
  const hungHead = cloud.deferHeadLoad();
  const first = collectResult(session.perform({ type: "take-over" }));
  await waitUntil(() => cloud.headLoads === 1);
  const barrier = collectResult(session.perform({ type: "checkpoint-cloud" }));
  runtime.advance(TAKEOVER_READ_TIMEOUT_MS - 1);
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  expect(first.results).toEqual([]);
  runtime.advance(1);
  await waitUntil(() => first.results.length === 1);
  expect(first.results).toEqual([{ kind: "unavailable", reason: "invalid-state" }]);
  expect(relinquished).toEqual([2]);
  expect(session.getSnapshot()).toMatchObject({ status: "ready", ownership: { kind: "reader" } });
  expect(session.getSnapshot().capabilities.takeOver).toBe(true);
  await waitUntil(() => barrier.results.length === 1);
  expect(barrier.results).toEqual([{ kind: "cloud-current", revision: 3 }]);
  // Trying again works, and the late head from the abandoned attempt changes nothing.
  expect(await session.perform({ type: "take-over" })).toMatchObject({ kind: "ownership-acquired" });
  const seen: string[] = [];
  const unsubscribe = session.subscribe(() => seen.push(session.getSnapshot().ownership.kind));
  hungHead.resolve({ revision: 2, document: makeDocument() });
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  unsubscribe();
  expect(seen).toEqual([]);
  expect(session.getSnapshot()).toMatchObject({ status: "ready", ownership: { kind: "writer", generation: 3 } });
});

for (const type of ["checkpoint-cloud", "prepare-cloud-revision"] as const) {
  test(`${type}: a clean reader holding a server-rejected reset answers as the writer would, not parked (Sol follow-up review 1)`, async () => {
    const held = await heldRefreshSession();
    const reset = held.session.perform({ type: "reset-to-original" });
    await waitUntil(() => held.cloud.resets.length === 1);
    held.cloud.resets[0]?.result.resolve({ kind: "rejected", code: "test" });
    await reset;
    expect(held.session.getSnapshot().cloud).toMatchObject({ state: "rejected", dirty: false });
    held.participant().onOwnershipLost();
    expect(held.session.getSnapshot()).toMatchObject({ status: "ready", ownership: { kind: "reader" } });
    const barrier = collectResult(held.session.perform({ type }));
    await waitUntil(() => barrier.results.length === 1);
    expect(barrier.results).toEqual([{ kind: "cloud-blocked", reason: "semantic-rejection", code: "test" }]);
  });
}
