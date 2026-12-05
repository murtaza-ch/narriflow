import { afterEach, describe, expect, test } from "bun:test";
import { editorLeaseKey } from "./local-editor-draft";
import { createBrowserStudioSessionDependencies } from "./studio-editing-session-browser";
import type { StudioCloudHttp } from "./studio-cloud-http";
import { browserEditorPresence, probeOtherWriter, type EditorPresenceEnvironment } from "./studio-pending-elsewhere";
import { studioChannelName, queryLiveWriterUnsaved } from "./studio-writer-query";

const unusedCloudHttp: StudioCloudHttp = {
  load: async () => ({ status: 500, body: null }),
  save: async () => ({ status: 500, body: null }),
  reset: async () => ({ status: 500, body: null }),
  keepalive: () => false,
};

/** An in-memory BroadcastChannel: a message reaches every other channel of the same name, never the sender. */
const bus = new Map<string, Set<FakeChannel>>();
class FakeChannel {
  private readonly listeners = new Set<(event: { data: unknown }) => void>();
  closed = false;
  constructor(readonly name: string) {
    const peers = bus.get(name) ?? new Set();
    peers.add(this);
    bus.set(name, peers);
  }
  postMessage(data: unknown) {
    for (const peer of bus.get(this.name) ?? []) {
      if (peer === this || peer.closed) continue;
      queueMicrotask(() => {
        for (const listener of peer.listeners) listener({ data: structuredClone(data) });
      });
    }
  }
  addEventListener(_type: string, listener: (event: { data: unknown }) => void) {
    this.listeners.add(listener);
  }
  removeEventListener(_type: string, listener: (event: { data: unknown }) => void) {
    this.listeners.delete(listener);
  }
  close() {
    this.closed = true;
    bus.get(this.name)?.delete(this);
  }
}

const saved = {
  navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator"),
  localStorage: Object.getOwnPropertyDescriptor(globalThis, "localStorage"),
  window: Object.getOwnPropertyDescriptor(globalThis, "window"),
  BroadcastChannel: Object.getOwnPropertyDescriptor(globalThis, "BroadcastChannel"),
};

afterEach(() => {
  bus.clear();
  for (const [name, descriptor] of Object.entries(saved)) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

function installBrowser(holdsLock: boolean) {
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      locks: {
        request: async (_name: string, _options: unknown, callback: (lock: unknown) => Promise<void>) => {
          if (!holdsLock) {
            await callback(null);
            return;
          }
          void callback({ name: "clip", mode: "exclusive" });
          return new Promise<void>(() => undefined);
        },
      },
    },
  });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key),
    },
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      setInterval: () => 1,
      clearInterval: () => undefined,
      setTimeout,
      clearTimeout,
    },
  });
  Object.defineProperty(globalThis, "BroadcastChannel", { configurable: true, value: FakeChannel });
}

async function startTab(dirty: () => boolean | null, holdsLock: boolean) {
  installBrowser(holdsLock);
  const coordination = createBrowserStudioSessionDependencies(
    { userId: "user", projectId: "project", clipId: "clip" },
    unusedCloudHttp,
  ).coordination;
  const started = await coordination.start({
    onTakeoverRequested: async () => "checkpointed",
    onOwnershipLost: () => undefined,
    isCloudDirty: dirty,
  });
  return { coordination, started };
}

describe("asking the writing tab whether it holds unsaved edits", () => {
  test("the channel is named for the clip, shared by the tab and the project page", () => {
    expect(studioChannelName("project", "clip")).toBe("narriflow:studio:project:clip");
  });

  test("a tab that owns writes answers with its in-memory dirty flag", async () => {
    let dirty = true;
    const { coordination, started } = await startTab(() => dirty, true);
    expect(started.kind).toBe("writer");
    expect(await queryLiveWriterUnsaved("project", "clip", { timeoutMs: 200 })).toBe(true);
    dirty = false;
    expect(await queryLiveWriterUnsaved("project", "clip", { timeoutMs: 200 })).toBe(false);
    coordination.close();
  });

  test("a tab that does not own writes never answers", async () => {
    const { coordination, started } = await startTab(() => true, false);
    expect(started.kind).toBe("reader");
    const startedAt = Date.now();
    expect(await queryLiveWriterUnsaved("project", "clip", { timeoutMs: 40 })).toBeNull();
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(30);
    coordination.close();
  });

  test("another clip's writer is not asked", async () => {
    const { coordination } = await startTab(() => true, true);
    expect(await queryLiveWriterUnsaved("project", "other-clip", { timeoutMs: 40 })).toBeNull();
    coordination.close();
  });

  test("without a BroadcastChannel there is no answer", async () => {
    Object.defineProperty(globalThis, "BroadcastChannel", { configurable: true, value: undefined });
    expect(await queryLiveWriterUnsaved("project", "clip", { timeoutMs: 20 })).toBeNull();
  });

  test("a reader tab's own seam asks the same question", async () => {
    const writer = await startTab(() => true, true);
    // A second tab in the same page with no lock: a reader, which asks through its adapter.
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        locks: {
          request: async (_n: string, _o: unknown, cb: (lock: unknown) => Promise<void>) => void (await cb(null)),
          query: async () => ({ held: [{ name: editorLeaseKey("project", "clip") }] }),
        },
      },
    });
    const reader = createBrowserStudioSessionDependencies(
      { userId: "user", projectId: "project", clipId: "clip" },
      unusedCloudHttp,
    ).coordination;
    await reader.start({ onTakeoverRequested: async () => "checkpointed", onOwnershipLost: () => undefined, isCloudDirty: () => false });
    expect(await reader.probeOtherWriter?.()).toEqual({ presence: "present", unsaved: true });
    reader.close();
    writer.coordination.close();
  });

  test("a tab that cannot vouch for an answer stays silent", async () => {
    const { coordination } = await startTab(() => null, true);
    expect(await queryLiveWriterUnsaved("project", "clip", { timeoutMs: 40 })).toBeNull();
    coordination.close();
  });
});

/** Degraded coordination: no Web Locks and no usable localStorage, so no lock or lease to find a writer by. */
function installDegradedBrowser() {
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { addEventListener: () => undefined, removeEventListener: () => undefined, setTimeout, clearTimeout },
  });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    },
  });
  Object.defineProperty(globalThis, "BroadcastChannel", { configurable: true, value: FakeChannel });
}

async function startDegradedTab(dirty: boolean) {
  const coordination = createBrowserStudioSessionDependencies(
    { userId: "user", projectId: "project", clipId: "clip" },
    unusedCloudHttp,
  ).coordination;
  const started = await coordination.start({
    onTakeoverRequested: async () => "checkpointed",
    onOwnershipLost: () => undefined,
    isCloudDirty: () => dirty,
  });
  expect(started.kind).toBe("degraded");
  return coordination;
}

const noRegistries: EditorPresenceEnvironment = { now: () => 1_000, storage: null, locks: null };

describe("a degraded writer, which registers neither a lock nor a lease", () => {
  test("is found by asking: the probe cannot call the clip clean for lack of a registry", async () => {
    installDegradedBrowser();
    const writer = await startDegradedTab(true);
    expect(await probeOtherWriter({ environment: noRegistries, projectId: "project", clipId: "clip" })).toEqual({
      presence: "undetectable",
      unsaved: true,
    });
    writer.close();
  });

  test("a clean reply that arrives first cannot mask another tab's dirty one", async () => {
    installDegradedBrowser();
    const clean = await startDegradedTab(false);
    const dirty = await startDegradedTab(true);
    // The first reply alone says clean: that is what a first-answer query would report.
    expect(await queryLiveWriterUnsaved("project", "clip", { timeoutMs: 100 })).toBe(false);
    expect(await queryLiveWriterUnsaved("project", "clip", { timeoutMs: 100, collectAll: true })).toBe(true);
    clean.close();
    dirty.close();
  });

  test("all clean, or nobody answering, is what the probe reports, and the caller allows the action", async () => {
    installDegradedBrowser();
    const clean = await startDegradedTab(false);
    expect(await queryLiveWriterUnsaved("project", "clip", { timeoutMs: 60, collectAll: true })).toBe(false);
    clean.close();
    expect(await queryLiveWriterUnsaved("project", "clip", { timeoutMs: 40, collectAll: true })).toBeNull();
  });

  test("a clip with a readable registry and no writer is not asked at all", async () => {
    let asked = 0;
    const probe = await probeOtherWriter({
      environment: {
        now: () => 1_000,
        storage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
        locks: null,
      },
      projectId: "project",
      clipId: "clip",
      ask: async () => {
        asked += 1;
        return true;
      },
    });
    expect(probe).toEqual({ presence: "absent", unsaved: null });
    expect(asked).toBe(0);
  });
});

describe("a tab does not count its own reply", () => {
  test("a dirty degraded tab alone is not a dirty other writer, but the query without the option hears it", async () => {
    installDegradedBrowser();
    const own = await startDegradedTab(true);
    expect(await queryLiveWriterUnsaved("project", "clip", { timeoutMs: 60, collectAll: true })).toBe(true);
    expect(await own.probeOtherWriter?.()).toEqual({ presence: "undetectable", unsaved: null });
    own.close();
  });

  test("another degraded tab's dirty reply still counts for the asking tab", async () => {
    installDegradedBrowser();
    const own = await startDegradedTab(false);
    const other = await startDegradedTab(true);
    expect(await own.probeOtherWriter?.()).toEqual({ presence: "undetectable", unsaved: true });
    own.close();
    other.close();
  });
});

/**
 * Presence must be classified the way the coordinator grants ownership: a writer is degraded exactly when its
 * localStorage write probe fails (or Web Locks are missing/denied and storage cannot lease). These run the
 * real adapter and the real `browserEditorPresence()` against the environments that used to read as "absent"
 * and skip the BroadcastChannel query.
 */
describe("presence classification mirrors the coordinator", () => {
  const denied = () => {
    throw new Error("denied");
  };
  const memoryStorage = () => {
    const values = new Map<string, string>();
    return {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key),
    };
  };

  function install(options: { locks: unknown; storage: unknown }) {
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: options.locks ? { locks: options.locks } : {},
    });
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { addEventListener: () => undefined, removeEventListener: () => undefined, setTimeout, clearTimeout },
    });
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: options.storage });
    Object.defineProperty(globalThis, "BroadcastChannel", { configurable: true, value: FakeChannel });
  }

  async function dirtyDegradedWriterThenProbe() {
    const writer = await startDegradedTab(true);
    const probe = await probeOtherWriter({
      environment: browserEditorPresence(),
      projectId: "project",
      clipId: "clip",
    });
    writer.close();
    return probe;
  }

  test("no Web Locks and localStorage get, set and remove all throw", async () => {
    install({ locks: null, storage: { getItem: denied, setItem: denied, removeItem: denied } });
    expect(await dirtyDegradedWriterThenProbe()).toEqual({ presence: "undetectable", unsaved: true });
  });

  test("no Web Locks, reads return null, writes throw", async () => {
    install({ locks: null, storage: { getItem: () => null, setItem: denied, removeItem: denied } });
    expect(await dirtyDegradedWriterThenProbe()).toEqual({ presence: "undetectable", unsaved: true });
  });

  test("Web Locks are denied, the lock list is empty, and storage writes fail", async () => {
    install({
      locks: { request: async () => denied(), query: async () => ({ held: [] }) },
      storage: { getItem: () => null, setItem: denied, removeItem: denied },
    });
    expect(await dirtyDegradedWriterThenProbe()).toEqual({ presence: "undetectable", unsaved: true });
  });

  test("storage with a fixed write headroom: a probe smaller than the coordinator's passes, but the coordinator went degraded", async () => {
    // Writes whose key and value together exceed the headroom throw; removals work; capacity never changes.
    const headroom = 40;
    const values = new Map<string, string>();
    const sizes: Array<{ key: string; fits: boolean }> = [];
    install({
      locks: null,
      storage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => {
          const fits = key.length + value.length <= headroom;
          sizes.push({ key, fits });
          if (!fits) throw new Error("QuotaExceededError");
          values.set(key, value);
        },
        removeItem: (key: string) => void values.delete(key),
      },
    });
    const writer = await startDegradedTab(true);
    const coordinatorProbe = sizes.find((entry) => entry.key.endsWith(":signal:probe"));
    expect(coordinatorProbe?.fits).toBe(false);
    const probe = await probeOtherWriter({ environment: browserEditorPresence(), projectId: "project", clipId: "clip" });
    expect(probe).toEqual({ presence: "undetectable", unsaved: true });
    writer.close();
  });

  test("a lock list the browser will not give is undetectable even with working storage", async () => {
    install({
      locks: { request: async () => undefined, query: async () => denied() },
      storage: memoryStorage(),
    });
    const probe = await probeOtherWriter({
      environment: browserEditorPresence(),
      projectId: "project",
      clipId: "clip",
      ask: async () => null,
    });
    expect(probe).toEqual({ presence: "undetectable", unsaved: null });
  });

  test("working storage and no writer is absent, and nothing is broadcast", async () => {
    install({ locks: null, storage: memoryStorage() });
    let asked = 0;
    const probe = await probeOtherWriter({
      environment: browserEditorPresence(),
      projectId: "project",
      clipId: "clip",
      ask: async () => {
        asked += 1;
        return true;
      },
    });
    expect(probe).toEqual({ presence: "absent", unsaved: null });
    expect(asked).toBe(0);
  });

  test("working Web Locks with a readable list and no holder is absent too", async () => {
    install({ locks: { request: async () => undefined, query: async () => ({ held: [] }) }, storage: memoryStorage() });
    let asked = 0;
    const probe = await probeOtherWriter({
      environment: browserEditorPresence(),
      projectId: "project",
      clipId: "clip",
      ask: async () => {
        asked += 1;
        return true;
      },
    });
    expect(probe).toEqual({ presence: "absent", unsaved: null });
    expect(asked).toBe(0);
  });
});
