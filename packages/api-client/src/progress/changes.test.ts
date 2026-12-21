import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { QueryObserver } from "@tanstack/query-core";
import type { ProgressChange, WorkflowStageUpdatedEvent } from "@narriflow/validators/api/progress";
import { createApiRuntime } from "../core/runtime";
import { USER, WORKSPACE_A, fakeFetch, jsonResponse } from "../core/test-helpers";
import { createExportsClient } from "../exports";
import { exportQueries } from "../exports/queries";
import { createProjectsClient } from "../projects";
import { projectQueries } from "../projects/queries";
import type { ProgressMessage } from "./events";
import { PROGRESS_LINGER_MS, PROGRESS_REFRESH_WINDOW_MS, PROGRESS_TERMINAL_REFRESH_MS, createProgressHub } from "./hub";
import type { ProgressSocketOptions, StreamEnd } from "./socket";

const scope = { userId: USER, workspaceId: WORKSPACE_A };
const PROJECT = "50000000-0000-4000-8000-000000000001";
const RUN = "60000000-0000-4000-8000-000000000001";
const CLIP = "c0000000-0000-4000-8000-000000000001";
const EXPORT = "e0000000-0000-4000-8000-000000000001";
const rendering: ProgressChange = { kind: "render", id: "d0000000-0000-4000-8000-000000000001", clipId: CLIP, aspectRatio: "9:16", status: "rendering" };

async function settle() {
  for (let round = 0; round < 6; round += 1) await new Promise((resolve) => setImmediate(resolve));
}

/** A viewer of one Project's screen and one export, with the time of each request. */
async function viewer() {
  let now = 0, seq = 0;
  const reads: Array<{ at: number; read: string }> = [];
  const { fetch } = fakeFetch((call) => {
    const read = new URL(call.url).pathname.replace(`/api/projects/${PROJECT}`, "");
    reads.push({ at: now, read });
    const body = read === "/detail" ? { snapshot: { project: { id: PROJECT }, lastSeq: seq }, clips: [] } : {};
    return jsonResponse(body, { headers: { "X-Workspace-Id": WORKSPACE_A } });
  });
  const runtime = createApiRuntime({ baseUrl: "https://api.example.test", getToken: async () => "token", fetch });
  runtime.setIdentity(USER);
  runtime.selectWorkspace(WORKSPACE_A);
  const transport = runtime.transport.scoped(scope);
  let stream: ProgressSocketOptions | undefined;
  const hub = createProgressHub({
    transport: runtime.transport,
    queryClient: runtime.queryClient,
    runStream: ((options: ProgressSocketOptions) => {
      stream = options;
      return new Promise<StreamEnd>((resolve) => options.signal.addEventListener("abort", () => resolve({ reason: "aborted" }), { once: true }));
    }) as never,
  });
  const leave = hub.subscribe(scope, PROJECT, {});
  const stops = [
    projectQueries.detail(createProjectsClient(transport), scope, PROJECT, "clips"),
    exportQueries.detail(createExportsClient(transport), scope, PROJECT, CLIP, EXPORT),
  ].map((options) => new QueryObserver(runtime.queryClient, { ...(options as never), retry: false, refetchOnWindowFocus: false }).subscribe(() => undefined));
  const self = {
    /** Whether a read is marked to refetch when it is next shown. */
    stale(read: "detail" | "export") {
      const options = read === "detail"
        ? projectQueries.detail(createProjectsClient(transport), scope, PROJECT, "clips")
        : exportQueries.detail(createExportsClient(transport), scope, PROJECT, CLIP, EXPORT);
      return runtime.queryClient.getQueryState(options.queryKey as never)?.isInvalidated;
    },
    async advance(ms: number) {
      for (let step = 0; step < ms; step += 10) {
        jest.advanceTimersByTime(10);
        now += 10;
        await settle();
      }
    },
    async push(over: Partial<WorkflowStageUpdatedEvent> & { changes?: ProgressChange[] } = {}) {
      seq += 1;
      const message: ProgressMessage = { kind: "event", event: { event: "workflow.stage.updated", projectId: PROJECT, workflowRunId: RUN, seq,
        stage: "clip_rendering", status: "running", progress: 10, errorCode: null, emittedAt: "2026-12-21T00:00:00.000Z", ...over } };
      await stream!.onEvent(message);
      await settle();
    },
    async reset(cursor: number) {
      await stream!.onEvent({ kind: "reset", cursor });
      await settle();
    },
    /** Requests from now on, with their time. */
    since() {
      const from = reads.length;
      return () => reads.slice(from);
    },
    /** The last subscriber leaves the stream; the screen's reads stay mounted (a hidden tab). */
    leave() {
      leave();
    },
    stop() {
      for (const stop of stops) stop();
      leave();
    },
  };
  await self.advance(100);
  return self;
}

describe("the refresh window", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test("changes share one read, 5 s after the first; a later change does not push it back", async () => {
    const page = await viewer();
    const reads = page.since();
    await page.push({ changes: [rendering] });
    for (let i = 0; i < 4; i += 1) {
      await page.advance(1_000);
      await page.push({ changes: [rendering] });
    }
    await page.advance(1_100);
    expect(reads()).toEqual([{ at: 100 + PROGRESS_REFRESH_WINDOW_MS, read: "/detail" }]);
    // The change at 4 s opened no window of its own: it shared the read.
    await page.advance(6_000);
    expect(reads()).toHaveLength(1);
    page.stop();
  });

  test("a terminal outcome cuts the wait to 250 ms, and the open window's reads go with it", async () => {
    const page = await viewer();
    const reads = page.since();
    await page.push({ changes: [{ kind: "export", id: EXPORT, clipId: CLIP, status: "completed" }] });
    await page.advance(1_000);
    await page.push({ status: "completed", progress: 100 });
    await page.advance(6_000);
    expect(reads().map(({ read }) => read).sort()).toEqual(["/detail", `/clips/${CLIP}/exports/${EXPORT}`].sort());
    expect(new Set(reads().map(({ at }) => at))).toEqual(new Set([1_100 + PROGRESS_TERMINAL_REFRESH_MS]));
    page.stop();
  });

  test("a log reset refreshes after 250 ms too", async () => {
    const page = await viewer();
    const reads = page.since();
    await page.reset(40);
    await page.advance(1_000);
    expect(reads().map(({ at }) => at)).toEqual([100 + PROGRESS_TERMINAL_REFRESH_MS, 100 + PROGRESS_TERMINAL_REFRESH_MS]);
    page.stop();
  });

  test("percent and stage open no window", async () => {
    const page = await viewer();
    const reads = page.since();
    for (let progress = 1; progress <= 20; progress += 1) await page.push({ progress, stage: progress > 10 ? "moment_detection" : "clip_rendering" });
    await page.advance(6_000);
    expect(reads()).toEqual([]);
    page.stop();
  });

  test("work owed when the connection closes is marked stale, not dropped, and costs no request", async () => {
    const page = await viewer();
    const reads = page.since();
    await page.push({ changes: [rendering, { kind: "export", id: EXPORT, clipId: CLIP, status: "completed" }] });
    // The last subscriber leaves before the window closes; the linger then closes the connection.
    page.leave();
    await page.advance(PROGRESS_LINGER_MS + 100);
    expect(reads()).toEqual([]);
    // A resubscription starts after these events, so only the marks carry them: the reads refetch when shown again.
    expect([page.stale("detail"), page.stale("export")]).toEqual([true, true]);
    await page.advance(PROGRESS_REFRESH_WINDOW_MS);
    expect(reads()).toEqual([]);
    page.stop();
  });
});
