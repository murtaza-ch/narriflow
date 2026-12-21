import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { QueryObserver } from "@tanstack/react-query";
import { createApiRuntime } from "@narriflow/api-client/core";
import { clipQueries, createClipsClient } from "@narriflow/api-client/clips";
import { type ProgressMessage, createProgressHub, type ProgressSocketOptions, type StreamEnd } from "@narriflow/api-client/progress";
import { createProjectsClient, projectQueries } from "@narriflow/api-client/projects";
import { workspaceBootstrapQuery } from "@narriflow/api-client/workspace";
import type { ProjectPageClip } from "@narriflow/validators";
import type { ProgressChange, WorkflowStageUpdatedEvent } from "@narriflow/validators/api/progress";
import { createPreviewReadinessWatcher, refreshProjectPreviews } from "./preview-readiness";

const USER = "user_budget";
const WORKSPACE = "11111111-1111-4111-8111-111111111111";
const PROJECT = "50000000-0000-4000-8000-000000000001";
const RUN = "60000000-0000-4000-8000-000000000001";
const scope = { userId: USER, workspaceId: WORKSPACE };
const clipId = (i: number) => `c0000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const renderId = (i: number) => `d0000000-0000-4000-8000-${String(i).padStart(12, "0")}`;

type Status = "pending" | "rendering" | "completed" | "failed";
type Variant = { aspectRatio: "9:16"; status: Status; hasAsset: boolean; completedAt: string | null; errorCode: string | null };
type Read = "detail" | "previews" | "spareMoments" | "bootstrap";

/** Lets every settled promise and fetch run; timers stay fake. */
async function settle() {
  for (let round = 0; round < 6; round += 1) await new Promise((resolve) => setImmediate(resolve));
}

/**
 * One viewer of a Project with the clips tab open (the Project read, the rows'
 * preview grants of one format with their readiness watcher, spare moments,
 * the shell's usage) and a server that keeps its own state and event log.
 * Each read answers with the state when it was received, however long it is
 * held. Requests and aborted requests are counted.
 */
async function clipsTab(clipCount: number) {
  let seq = 0;
  const clips = Array.from({ length: clipCount }, (_, i) => ({
    id: clipId(i), hasPreview: true,
    renderVariants: [{ aspectRatio: "9:16", status: "pending", hasAsset: false, completedAt: null, errorCode: null } as Variant],
  }));
  const server = {
    detail: () => structuredClone({ snapshot: { project: { id: PROJECT }, lastSeq: seq }, clips }),
    // A finished render's grant names its file; any other clip plays its proxy.
    previews: () => ({ previews: Object.fromEntries(clips.map((clip) => {
      const variant = clip.renderVariants[0]!;
      return [clip.id, variant.status === "completed" ? `render@${variant.completedAt}` : "proxy"];
    })) }),
  };
  const counts: Record<Read, number> = { detail: 0, previews: 0, spareMoments: 0, bootstrap: 0 };
  let aborted = 0;
  const holds = new Map<Read, Promise<void>>();
  const fetch = (async (input: unknown, init: RequestInit = {}) => {
    const path = new URL(String(input)).pathname;
    const read: Read = path.endsWith("/detail") ? "detail" : path.endsWith("/clips/previews") ? "previews"
      : path.endsWith("/spare-moments") ? "spareMoments" : "bootstrap";
    counts[read] += 1;
    const body = read === "detail" ? server.detail() : read === "previews" ? server.previews()
      : read === "spareMoments" ? { spares: [], selection: null } : { usage: { credits: 1 } };
    init.signal?.addEventListener("abort", () => { aborted += 1; }, { once: true });
    const held = holds.get(read);
    if (held) await held;
    if (init.signal?.aborted) throw init.signal.reason;
    return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json", "X-Workspace-Id": WORKSPACE } });
  }) as typeof globalThis.fetch;

  const runtime = createApiRuntime({ baseUrl: "https://api.example.test", getToken: async () => "token", fetch });
  runtime.setIdentity(USER);
  runtime.selectWorkspace(WORKSPACE);
  const transport = runtime.transport.scoped(scope);
  const { queryClient } = runtime;
  let stream: ProgressSocketOptions | undefined;
  const hub = createProgressHub({
    transport: runtime.transport,
    queryClient,
    runStream: ((options: ProgressSocketOptions) => {
      stream = options;
      return new Promise<StreamEnd>((resolve) => options.signal.addEventListener("abort", () => resolve({ reason: "aborted" }), { once: true }));
    }) as never,
  });
  const leave = hub.subscribe(scope, PROJECT, {});
  const stops: Array<() => void> = [];
  const mount = (options: object, onData?: (data: unknown) => void) => {
    const observer = new QueryObserver(queryClient, { ...(options as never), refetchInterval: false, retry: false, refetchOnWindowFocus: false });
    stops.push(observer.subscribe((result) => onData?.(result.data)));
  };
  const detailOptions = projectQueries.detail(createProjectsClient(transport), scope, PROJECT, "clips");
  const previewsOptions = clipQueries.previews(createClipsClient(transport), scope, PROJECT, { aspectRatio: "9:16" });
  const watch = createPreviewReadinessWatcher(() => void refreshProjectPreviews(queryClient, scope, PROJECT));

  let now = 0;
  const viewer = {
    counts, server,
    aborted: () => aborted,
    total: () => Object.values(counts).reduce((sum, count) => sum + count, 0),
    hold(read: Read) {
      let release!: () => void;
      holds.set(read, new Promise((resolve) => { release = resolve; }));
      return () => { holds.delete(read); release(); };
    },
    mount() {
      mount(detailOptions, (data) => { if (data) watch((data as { clips: ProjectPageClip[] }).clips); });
      mount(previewsOptions);
      mount(clipQueries.spareMoments(createClipsClient(transport), scope, PROJECT));
      mount(workspaceBootstrapQuery(runtime.transport, scope));
    },
    cached: () => ({ detail: queryClient.getQueryData(detailOptions.queryKey), previews: queryClient.getQueryData(previewsOptions.queryKey) }),
    /** Moves the clock forward in 10 ms steps, letting reads answer between them. */
    async advance(ms: number) {
      for (let step = 0; step < ms; step += 10) {
        jest.advanceTimersByTime(10);
        now += 10;
        await settle();
      }
    },
    async until(at: number) {
      if (at > now) await viewer.advance(at - now);
    },
    /** Commits one event to the server's log and its state, without sending it. */
    commit(over: Partial<WorkflowStageUpdatedEvent> & { changes?: ProgressChange[] } = {}): ProgressMessage {
      seq += 1;
      for (const change of over.changes ?? []) {
        if (change.kind !== "render") continue;
        const settledAt = change.status === "completed" || change.status === "failed" ? new Date(Date.now()).toISOString() : null;
        Object.assign(clips.find((clip) => clip.id === change.clipId)!.renderVariants[0]!, {
          status: change.status, hasAsset: change.status === "completed", completedAt: settledAt,
          errorCode: change.status === "failed" ? "hdr_dolby_vision_unsupported" : null,
        });
      }
      return { kind: "event", event: {
        event: "workflow.stage.updated", projectId: PROJECT, workflowRunId: RUN, seq, stage: "clip_rendering",
        status: "running", progress: 10, errorCode: null, emittedAt: new Date(Date.now()).toISOString(), ...over,
      } };
    },
    /** Sends one event as its own socket frame. */
    async deliver(message: ProgressMessage) {
      await stream!.onEvent(message);
      await settle();
    },
    push(over: Partial<WorkflowStageUpdatedEvent> & { changes?: ProgressChange[] } = {}) {
      return viewer.deliver(viewer.commit(over));
    },
    reset() {
      for (const key of Object.keys(counts) as Read[]) counts[key] = 0;
      aborted = 0;
    },
    stop() {
      for (const stop of stops) stop();
      leave();
    },
  };
  return viewer;
}

/** The viewer after its page loaded, with the counts from then on. */
async function loaded(clipCount: number) {
  const viewer = await clipsTab(clipCount);
  viewer.mount();
  await viewer.advance(100);
  viewer.reset();
  return viewer;
}

const render = (i: number, status: Status): ProgressChange => ({ kind: "render", id: renderId(i), clipId: clipId(i), aspectRatio: "9:16", status });
const newRun = { status: "queued" as const, progress: 0, changes: [{ kind: "project" as const }] };
const finished = { status: "completed" as const, progress: 100 };

describe("what a progress stream costs a viewer of the clips tab", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test("percent-only events cost no request", async () => {
    const viewer = await loaded(3);
    for (let progress = 1; progress <= 40; progress += 1) {
      await viewer.push({ progress });
      await viewer.advance(250);
    }
    await viewer.advance(6_000);
    expect(viewer.total()).toBe(0);
    viewer.stop();
  });

  test("20 clips rendered in parallel, finishing across 20 s, cost at most 16 requests", async () => {
    const viewer = await loaded(20);
    await viewer.push(newRun);
    for (let i = 0; i < 20; i += 1) await viewer.push({ changes: [render(i, "rendering")] });
    for (let i = 0; i < 20; i += 1) {
      await viewer.advance(500);
      await viewer.push({ progress: 20 + i * 4 });
      await viewer.advance(500);
      await viewer.push({ changes: [render(i, "completed")] });
    }
    await viewer.push(finished);
    await viewer.advance(6_000);
    console.warn(JSON.stringify({ scenario: "parallel_20", ...viewer.counts, total: viewer.total() }));
    expect(viewer.total()).toBeLessThanOrEqual(16);
    expect(viewer.cached().detail).toEqual(viewer.server.detail());
    expect(viewer.cached().previews).toEqual(viewer.server.previews());
    viewer.stop();
  });

  test("20 clips rendered one at a time cost at most 48 requests", async () => {
    const viewer = await loaded(20);
    await viewer.push(newRun);
    for (let i = 0; i < 20; i += 1) {
      await viewer.push({ changes: [render(i, "rendering")] });
      for (let tick = 0; tick < 6; tick += 1) {
        await viewer.advance(1_000);
        await viewer.push({ progress: Math.min(99, i * 5 + tick) });
      }
      await viewer.push({ changes: [render(i, "completed")] });
    }
    await viewer.push(finished);
    await viewer.advance(6_000);
    console.warn(JSON.stringify({ scenario: "sequential_20", ...viewer.counts, total: viewer.total() }));
    expect(viewer.total()).toBeLessThanOrEqual(48);
    expect(viewer.cached().detail).toEqual(viewer.server.detail());
    expect(viewer.cached().previews).toEqual(viewer.server.previews());
    viewer.stop();
  });

  test("500 completions over 60 s cost at most 32 requests, the preview grants at most 13", async () => {
    const viewer = await loaded(500);
    await viewer.push(newRun);
    for (let i = 0; i < 500; i += 1) {
      await viewer.until(Math.round((i + 1) * 120));
      await viewer.push({ changes: [render(i, "completed")] });
    }
    await viewer.push(finished);
    await viewer.advance(6_000);
    console.warn(JSON.stringify({ scenario: "completions_500", ...viewer.counts, total: viewer.total() }));
    expect(viewer.total()).toBeLessThanOrEqual(32);
    expect(viewer.counts.previews).toBeLessThanOrEqual(13);
    expect(viewer.cached().detail).toEqual(viewer.server.detail());
    expect(viewer.cached().previews).toEqual(viewer.server.previews());
    viewer.stop();
  }, 60_000);

  for (const terminalMidway of [false, true]) {
    test(`a replay of 50 events from cursor 0 reads the Project once${terminalMidway ? " with a terminal outcome midway" : ""}, aborts nothing and ends equal to the server`, async () => {
      // The page loads first; the run then moves on and its 50 events arrive together as the replay.
      const viewer = await loaded(10);
      const log: ProgressMessage[] = [viewer.commit(newRun)];
      for (let i = 1; i < 50; i += 1) {
        log.push(terminalMidway && i === 25 ? viewer.commit(finished)
          : i % 3 === 0 ? viewer.commit({ changes: [render(i % 10, i < 30 ? "rendering" : "completed")] })
          : viewer.commit({ progress: i }));
      }
      for (const message of log) await viewer.deliver(message);
      await viewer.advance(6_000);
      console.warn(JSON.stringify({ scenario: `replay_50${terminalMidway ? "_terminal" : ""}`, ...viewer.counts, aborted: viewer.aborted() }));
      expect(viewer.counts.detail).toBe(1);
      expect(viewer.aborted()).toBe(0);
      expect(viewer.cached().detail).toEqual(viewer.server.detail());
      expect(viewer.cached().previews).toEqual(viewer.server.previews());
      viewer.stop();
    });
  }

  test("20 failures in separate frames read the Project once, with each failure's reason", async () => {
    const viewer = await loaded(20);
    for (let i = 0; i < 20; i += 1) {
      await viewer.push({ changes: [render(i, "failed")] });
      await viewer.advance(100);
    }
    await viewer.advance(6_000);
    expect(viewer.counts.detail).toBe(1);
    const detail = viewer.cached().detail as { clips: Array<{ renderVariants: Variant[] }> };
    expect(detail.clips.every((clip) => clip.renderVariants[0]?.errorCode === "hdr_dolby_vision_unsupported")).toBe(true);
    viewer.stop();
  });

  test("an event during the first Project read in flight: the cache ends equal to the server", async () => {
    const viewer = await clipsTab(2);
    const release = viewer.hold("detail");
    viewer.mount();
    await viewer.advance(100);
    // The read was received before the render finished; it answers after the window closes.
    await viewer.push({ changes: [render(0, "completed")] });
    await viewer.advance(6_000);
    release();
    await viewer.advance(6_000);
    expect(viewer.cached().detail).toEqual(viewer.server.detail());
    expect(viewer.cached().previews).toEqual(viewer.server.previews());
    viewer.stop();
  });

  test("an event during the first preview grant read in flight: the cache ends equal to the server", async () => {
    const viewer = await clipsTab(2);
    const release = viewer.hold("previews");
    viewer.mount();
    await viewer.advance(100);
    await viewer.push({ changes: [render(0, "completed")] });
    // The Project read the window makes moves readiness while the grant read is still held.
    await viewer.advance(6_000);
    release();
    await viewer.advance(1_000);
    expect(viewer.cached().previews).toEqual(viewer.server.previews());
    expect(viewer.cached().detail).toEqual(viewer.server.detail());
    viewer.stop();
  });
});
