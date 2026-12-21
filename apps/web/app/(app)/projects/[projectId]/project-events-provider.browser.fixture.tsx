import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { scopedKey } from "@narriflow/api-client/core";
import { invalidateAfterTerminalProgress } from "@narriflow/api-client/progress/invalidation";
import { PROGRESS_FALLBACK_POLL_MS, nextStreamDown, progressFallbackDelayMs } from "@narriflow/api-client/progress/fallback";

// Run this file alone: its hook mocks must not share a process with the provider's SSR tests.
const scope = { userId: "u", workspaceId: "w" };
let runtime: ReturnType<typeof makeRuntime>;
let stream: { onStatus: (status: { state: string }) => void };
mock.module("@narriflow/api-client/progress", () => ({
  invalidateAfterTerminalProgress,
  nextStreamDown,
  progressFallbackDelayMs,
  useProgressStream: (_runtime: unknown, _scope: unknown, _id: unknown, options: typeof stream) => { stream = options; },
}));
mock.module("@/lib/use-document-visible", () => ({ useDocumentVisible: () => true }));
mock.module("@/app/_components/api-provider", () => ({
  useApiRuntime: () => runtime,
  useWorkspaceScope: () => scope,
}));
const { ProjectEventsProvider, progressFingerprint, refreshFromSnapshot } = await import(
  "@/app/(app)/projects/[projectId]/project-events-provider"
);
type Snapshot = Parameters<typeof progressFingerprint>[0];
const snapshot = (lastSeq: number): Snapshot => ({
  lastSeq,
  project: { ingestStatus: "ready" },
  progress: { status: "processing" },
  activeRun: { workflowRunId: "r1", stage: "stt", status: "running" },
}) as Snapshot;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function makeRuntime() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  let reads = 0;
  let readFails = false;
  const bound = {
    baseUrl: "http://api.test",
    fetch: async () => {
      reads++;
      if (readFails) throw new Error("snapshot unavailable");
      return Response.json(snapshot(5));
    },
  };
  return { queryClient, transport: { scoped: () => bound }, reads: () => reads, failReads: () => { readFails = true; } };
}

const win = new Window({ url: "http://localhost:3000/projects/p" });
const globals = { window: win, document: win.document, navigator: win.navigator, HTMLElement: win.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true };
const descriptors = new Map<string, PropertyDescriptor | undefined>();
const originalSetInterval = globalThis.setInterval;
const originalClearInterval = globalThis.clearInterval;
const intervals = new Map<number, () => void>();
const displayTicks = new Set<number>();
let nextTimer = 1;
const roots = new Set<Root>();
const cleanups: Array<() => void> = [];
beforeAll(() => {
  for (const [key, value] of Object.entries(globals)) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  globalThis.setInterval = ((callback: () => void, delay: number, ...args: unknown[]) => {
    // The display tick never runs here; only the streamless refresh is driven.
    if (delay === 250) {
      const id = nextTimer++;
      displayTicks.add(id);
      return id;
    }
    // The streamless refresh runs on the shared stream-down cadence, 30 to 45 s.
    if (delay < PROGRESS_FALLBACK_POLL_MS || delay > PROGRESS_FALLBACK_POLL_MS * 1.5) return originalSetInterval(callback, delay, ...args);
    const id = nextTimer++;
    intervals.set(id, callback);
    return id;
  }) as typeof setInterval;
  globalThis.clearInterval = ((id: number) => {
    if (!intervals.delete(id) && !displayTicks.delete(id)) originalClearInterval(id);
  }) as typeof clearInterval;
});
afterEach(async () => {
  await act(async () => { for (const root of roots) root.unmount(); });
  roots.clear();
  for (const cleanup of cleanups.splice(0)) cleanup();
  expect(intervals.size).toBe(0);
  win.document.body.replaceChildren();
});
afterAll(async () => {
  globalThis.setInterval = originalSetInterval;
  globalThis.clearInterval = originalClearInterval;
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  await win.happyDOM.close();
});
async function flush() { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); }
async function tick() {
  expect(intervals.size).toBe(1);
  await act(async () => { intervals.values().next().value!(); });
  await flush();
}
async function flap() {
  await act(async () => stream.onStatus({ state: "open" }));
  expect(intervals.size).toBe(0);
  await act(async () => stream.onStatus({ state: "reconnecting" }));
  expect(intervals.size).toBe(1);
}
const pipeline = {
  ingestStatus: "ready",
  ingestErrorCode: null,
  transcribe: { status: "running", progress: 0, errorCode: null },
  detect: { status: null, progress: 0, errorCode: null },
  render: { status: null, progress: 0, errorCode: null },
  mode: "clip",
  sourceSeconds: 600,
} as const;
async function mount(progressShown = true) {
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  roots.add(root);
  const render = async (seq: number) => act(async () => root.render(
    <ProjectEventsProvider projectId="p" snapshot={snapshot(seq)} initialEvents={[]} pipeline={pipeline} working progressShown={progressShown}><span /></ProjectEventsProvider>,
  ));
  await render(4);
  // The stream cannot connect: a failed attempt makes it known down.
  await act(async () => stream.onStatus({ state: "reconnecting" }));
  return { render, unmount: async () => { await act(async () => root.unmount()); roots.delete(root); } };
}
function observeDetail() {
  const client = runtime.queryClient;
  const requests: Array<ReturnType<typeof deferred<{ seq: number }>>> = [];
  let aborts = 0;
  const observer = new QueryObserver(client, {
    queryKey: [...scopedKey(scope, "projects", "detail", "p"), "clips"],
    initialData: { seq: 4 }, staleTime: Infinity,
    queryFn: ({ signal }) => {
      const request = deferred<{ seq: number }>();
      requests.push(request);
      signal.addEventListener("abort", () => { aborts++; request.reject(new Error("aborted")); }, { once: true });
      return request.promise;
    },
  });
  const stop = observer.subscribe(() => {});
  cleanups.push(() => { stop(); client.clear(); });
  return { requests, aborts: () => aborts, seq: () => observer.getCurrentResult().data?.seq };
}

describe("mounted fallback guard", () => {
  test("work behind the clip list (a re-render) still refreshes without a stream, and its bar never ticks", async () => {
    runtime = makeRuntime();
    observeDetail();
    await mount(false);
    expect(displayTicks.size).toBe(0);
    const reads = runtime.reads();
    await tick();
    expect(runtime.reads()).toBeGreaterThan(reads);
  });

  test("stream flapping never cancels the pending detail and a rendered refresh converges", async () => {
    runtime = makeRuntime();
    const detail = observeDetail();
    const page = await mount();
    await tick();
    expect(detail.requests).toHaveLength(1);
    for (let i = 0; i < 3; i++) {
      await flap();
      await tick();
      expect(detail.requests).toHaveLength(1);
      expect(detail.aborts()).toBe(0);
    }
    detail.requests[0]!.resolve({ seq: 5 });
    await flush();
    expect(detail.seq()).toBe(5);
    await page.render(5);
    const reads = runtime.reads();
    // Invalidation made the snapshot stale. A new read proves the guard was released.
    await tick();
    expect(runtime.reads()).toBeGreaterThan(reads);
    expect(detail.requests).toHaveLength(1);
    expect(detail.aborts()).toBe(0);
  });

  for (const readThrows of [false, true]) {
    test(`a failed detail refresh releases the mounted guard, snapshot read throws=${readThrows}`, async () => {
      runtime = makeRuntime();
      if (readThrows) runtime.failReads();
      const detail = observeDetail();
      await mount();
      await tick();
      await flap();
      await tick();
      expect(detail.requests).toHaveLength(1);
      detail.requests[0]!.reject(new Error("detail failed"));
      await flush();
      await tick();
      expect(detail.requests).toHaveLength(2);
      expect(detail.aborts()).toBe(0);
      detail.requests[1]!.resolve({ seq: 5 });
      await flush();
    });
  }

  for (const oldRefreshFails of [false, true]) {
    test(`unmount clears the interval; remount starts while the old tick is pending, old refresh fails=${oldRefreshFails}`, async () => {
      runtime = makeRuntime();
      const old = observeDetail();
      const page = await mount();
      await tick();
      await page.unmount();
      expect(intervals.size).toBe(0);
      // A fresh client keeps the two mounts' requests independent, so this tests ref lifetime.
      runtime = makeRuntime();
      const next = observeDetail();
      await mount();
      await tick();
      expect(next.requests).toHaveLength(1);
      expect(old.aborts()).toBe(0);
      if (oldRefreshFails) old.requests[0]!.reject(new Error("old detail failed after unmount"));
      else old.requests[0]!.resolve({ seq: 5 });
      next.requests[0]!.resolve({ seq: 5 });
      await flush();
      expect(intervals.size).toBe(1);
    });
  }
});

// Direct assertions complement the mounted cases, including a refresh that actually rejects
// rather than QueryClient's default invalidateQueries behavior of swallowing terminal errors.
for (const readThrows of [false, true]) {
  for (const refreshRejects of [false, true]) {
    test(`finally releases the guard, read throws=${readThrows}, refresh rejects=${refreshRejects}`, async () => {
      const running = { current: false };
      const pending = deferred<void>();
      const tickPromise = refreshFromSnapshot({
        running, seen: { current: progressFingerprint(snapshot(4)) },
        read: async () => { if (readThrows) throw new Error("read failed"); return snapshot(5); },
        refresh: () => pending.promise,
      });
      // Attach rejection handling before settling the deferred.
      const settled = tickPromise.then(() => "resolved", () => "rejected");
      await flush();
      expect(running.current).toBe(true);
      if (refreshRejects) pending.reject(new Error("refresh failed"));
      else pending.resolve();
      expect(await settled).toBe(refreshRejects ? "rejected" : "resolved");
      expect(running.current).toBe(false);
    });
  }
}
