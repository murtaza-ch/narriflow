import { expect, test } from "bun:test";
import {
  DEFAULT_CAPTION_PRESET,
  editorDocumentSchema,
  editorDocumentsEqual,
  studioEditsSchema,
  type EditorDocument,
} from "@narriflow/validators";
import { saveIssueFor } from "./save-issue";
import {
  CLOSE_CHECKPOINT_TIMEOUT_MS,
  createStudioEditingSession,
  type StudioCloudSaveOutcome,
  type StudioCloudResetOutcome,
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

  loadHead = async () => {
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

async function makeSession(
  cloud: ControlledCloud,
  runtime = new ManualRuntime(),
  ownership: "writer" | "reader" | "degraded" = "writer",
  drafts: StudioSessionDependencies["drafts"] = {
    load: async () => null,
    write: async () => "written",
    remove: async () => "removed",
  },
) {
  const session = createStudioEditingSession(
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
        start: async () => ({ kind: ownership, generation: 1 }),
        takeOver: async () => ({
          kind: "acquired",
          generation: 2,
          forced: false,
        }),
        close: () => undefined,
      },
      cloud,
      runtime,
    },
  );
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
  expect(saveIssueFor(blocked.cloud, blocked.status)).toEqual({
    kind: "deleted-broll",
    placementIds: [placementId],
  });

  // What the "Remove it" action dispatches: an ordinary edit. It clears the stopped state and waits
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
