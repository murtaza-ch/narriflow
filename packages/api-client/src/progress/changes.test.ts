import { describe, expect, test } from "bun:test";
import { QueryObserver } from "@tanstack/query-core";
import type { ProgressChange, WorkflowStageUpdatedEvent } from "@narriflow/validators/api/progress";
import { createClipsClient } from "../clips";
import { clipQueries } from "../clips/queries";
import { createApiRuntime } from "../core/runtime";
import { type RecordedCall, USER, WORKSPACE_A, fakeFetch, jsonResponse } from "../core/test-helpers";
import { createExportsClient } from "../exports";
import { exportQueries } from "../exports/queries";
import { createProjectsClient } from "../projects";
import { projectQueries } from "../projects/queries";
import { workspaceBootstrapQuery } from "../workspace/queries";
import type { ProgressMessage } from "./events";
import { createProgressHub } from "./hub";
import type { ProgressSocketOptions, StreamEnd } from "./socket";

const scope = { userId: USER, workspaceId: WORKSPACE_A };
const PROJECT = "50000000-0000-4000-8000-000000000001";
const RUN = "60000000-0000-4000-8000-000000000001";
const clipId = (i: number) => `c0000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const renderId = (i: number) => `d0000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const EXPORT_1 = "e0000000-0000-4000-8000-000000000001";
const EXPORT_2 = "e0000000-0000-4000-8000-000000000002";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Status = "pending" | "rendering" | "completed" | "failed";
type Variant = { aspectRatio: string; status: Status; hasAsset: boolean; completedAt: string | null; errorCode: string | null };
type Detail = { snapshot: { project: { id: string }; lastSeq: number }; clips: Array<{ id: string; renderVariants: Variant[] }> };

/**
 * The API as a viewer of one Project sees it. The server keeps its own state
 * and event log: a read answers with the state at the moment it was received,
 * however long it is held open. Every request is counted by path.
 */
function api(clipCount: number) {
  let seq = 0;
  const clips = Array.from({ length: clipCount }, (_, i) => ({
    id: clipId(i),
    renderVariants: [{ aspectRatio: "9:16", status: "pending", hasAsset: false, completedAt: null, errorCode: null } as Variant],
  }));
  const detail = (): Detail => structuredClone({ snapshot: { project: { id: PROJECT }, lastSeq: seq }, clips });
  /** While set, Project reads answer only once it resolves (with the state they were received at). */
  let hold: Promise<void> | null = null;
  const { fetch, calls } = fakeFetch(async (call: RecordedCall) => {
    const path = new URL(call.url).pathname;
    if (path.endsWith("/detail")) {
      const state = detail();
      if (hold) await hold;
      return jsonResponse(state, { headers: { "X-Workspace-Id": WORKSPACE_A } });
    }
    const body = path.endsWith("/clips/previews") ? { previews: {} }
      : path.endsWith("/render-states") ? { exports: [] }
      : path.endsWith("/workspace/bootstrap") ? { usage: { credits: 1 } }
      : path.includes("/exports/") ? { status: "rendering", variants: [] }
      : path.endsWith("/clips") ? { clips: detail().clips }
      : {};
    return jsonResponse(body, { headers: { "X-Workspace-Id": WORKSPACE_A } });
  });
  const runtime = createApiRuntime({ baseUrl: "https://api.example.test", getToken: async () => "token", fetch });
  runtime.setIdentity(USER);
  runtime.selectWorkspace(WORKSPACE_A);
  const transport = runtime.transport.scoped(scope);
  const clients = { projects: createProjectsClient(transport), clips: createClipsClient(transport), exports: createExportsClient(transport) };

  let stream: ProgressSocketOptions | undefined;
  const hub = createProgressHub({
    transport: runtime.transport,
    queryClient: runtime.queryClient,
    runStream: ((options: ProgressSocketOptions) => {
      stream = options;
      return new Promise<StreamEnd>((resolve) => options.signal.addEventListener("abort", () => resolve({ reason: "aborted" }), { once: true }));
    }) as never,
  });
  const stops: Array<() => void> = [];
  const mount = (options: object) => {
    stops.push(new QueryObserver(runtime.queryClient, { ...(options as never), refetchInterval: false, retry: false }).subscribe(() => undefined));
  };
  const reads = () => calls.map((call) => new URL(call.url)).map((url) => `${url.pathname.replace(`/api/projects/${PROJECT}`, "")}${url.search}`);
  /** Requests made from now on. */
  const since = () => {
    const from = calls.length;
    return () => reads().slice(from);
  };
  const deliver = async (message: ProgressMessage) => {
    await stream!.onEvent(message);
    // Each event is its own socket message: its burst ends and any read it owes completes.
    await sleep(3);
  };
  const leave = hub.subscribe(scope, PROJECT, {});
  return {
    runtime,
    clients,
    mount,
    since,
    deliver,
    /** Commits one event to the server's log; deliver it to send it. */
    commit(over: Partial<WorkflowStageUpdatedEvent> & { changes?: ProgressChange[] } = {}): ProgressMessage {
      seq += 1;
      for (const change of over.changes ?? []) {
        if (change.kind !== "render") continue;
        const variant = clips.find((clip) => clip.id === change.clipId)!.renderVariants[0]!;
        Object.assign(variant, { status: change.status, hasAsset: change.status === "completed", completedAt: change.completedAt,
          errorCode: change.status === "failed" ? "hdr_dolby_vision_unsupported" : null });
      }
      return event(seq, over);
    },
    /** Changes the server's state with no event, as a Studio save does. */
    write(i: number, status: Status) {
      Object.assign(clips[i]!.renderVariants[0]!, { status, hasAsset: false, completedAt: null, errorCode: null });
    },
    push(over: Partial<WorkflowStageUpdatedEvent> & { changes?: ProgressChange[] } = {}) {
      return deliver(this.commit(over));
    },
    holdReads() {
      let release!: () => void;
      hold = new Promise((resolve) => { release = resolve; });
      return () => { hold = null; release(); };
    },
    stop: () => {
      for (const stop of stops) stop();
      leave();
    },
  };
}

function event(seq: number, over: Partial<WorkflowStageUpdatedEvent> = {}): ProgressMessage {
  return {
    kind: "event",
    event: {
      event: "workflow.stage.updated",
      projectId: PROJECT,
      workflowRunId: RUN,
      seq,
      stage: "clip_rendering",
      status: "running",
      progress: 10,
      errorCode: null,
      emittedAt: "2026-12-21T00:00:00.000Z",
      ...over,
    },
  };
}
const finishedAt = (i: number) => `2026-12-21T10:00:${String(i).padStart(2, "0")}.000Z`;
const render = (i: number, status: Status): ProgressChange => ({
  kind: "render", id: renderId(i), clipId: clipId(i), aspectRatio: "9:16", status, completedAt: status === "completed" ? finishedAt(i) : null,
});

/** The Project page's clips tab with the shell, as a viewer has it open. */
async function projectPage(clipCount: number) {
  const viewer = api(clipCount);
  const { clients, runtime } = viewer;
  viewer.mount(projectQueries.detail(clients.projects, scope, PROJECT, "clips"));
  viewer.mount(clipQueries.previews(clients.clips, scope, PROJECT, { aspectRatio: "9:16" }));
  viewer.mount(exportQueries.renderStates(clients.exports, scope, PROJECT, { streamCurrent: true }));
  viewer.mount(workspaceBootstrapQuery(runtime.transport, scope));
  await sleep(10);
  return viewer;
}
const detailOf = (viewer: ReturnType<typeof api>) =>
  viewer.runtime.queryClient.getQueryData(projectQueries.detail(viewer.clients.projects, scope, PROJECT, "clips").queryKey) as Detail | undefined;

describe("a progress event names what changed", () => {
  test("percent and stage events cost no request", async () => {
    const viewer = await projectPage(3);
    viewer.mount(exportQueries.detail(viewer.clients.exports, scope, PROJECT, clipId(0), EXPORT_1));
    await sleep(5);
    const reads = viewer.since();
    for (let progress = 1; progress <= 40; progress += 1) await viewer.push({ progress });
    await viewer.push({ stage: "moment_detection", status: "waiting", progress: 50 });
    expect(reads()).toEqual([]);
    viewer.stop();
  });

  test("an event naming one clip writes the state the server stored into the cache and reads nothing", async () => {
    const viewer = await projectPage(3);
    const reads = viewer.since();
    await viewer.push({ changes: [render(1, "rendering")] });
    await viewer.push({ changes: [render(1, "completed")] });
    // Preview grants on screen follow the clips' readiness, which the clips list watches.
    expect(reads()).toEqual([]);
    expect(detailOf(viewer)?.clips[1]?.renderVariants[0]).toEqual({ aspectRatio: "9:16", status: "completed", hasAsset: true, completedAt: finishedAt(1), errorCode: null });
    expect(detailOf(viewer)?.clips[0]?.renderVariants[0]?.status).toBe("pending");
    viewer.stop();
  });

  test("an event naming one export re-reads that export and the render states, not another export", async () => {
    const viewer = await projectPage(3);
    viewer.mount(exportQueries.detail(viewer.clients.exports, scope, PROJECT, clipId(0), EXPORT_1));
    viewer.mount(exportQueries.detail(viewer.clients.exports, scope, PROJECT, clipId(2), EXPORT_2));
    await sleep(5);
    const reads = viewer.since();
    await viewer.push({ changes: [{ kind: "export", id: EXPORT_1, clipId: clipId(0), status: "completed" }] });
    expect(reads().sort()).toEqual([`/clips/${clipId(0)}/exports/${EXPORT_1}`, "/exports/render-states"]);
    viewer.stop();
  });

  test("a failed render is re-read, so the row offers what the server's reason allows", async () => {
    const viewer = await projectPage(2);
    await viewer.push({ changes: [render(0, "rendering")] });
    const reads = viewer.since();
    await viewer.push({ changes: [render(0, "failed")] });
    expect(reads()).toEqual(["/detail?tab=clips", "/exports/render-states"]);
    expect(detailOf(viewer)?.clips[0]?.renderVariants[0]).toMatchObject({ status: "failed", errorCode: "hdr_dolby_vision_unsupported" });
    viewer.stop();
  });

  test("a new run re-reads the Project's screen and its exports once", async () => {
    const viewer = await projectPage(2);
    viewer.mount(exportQueries.detail(viewer.clients.exports, scope, PROJECT, clipId(0), EXPORT_1));
    await sleep(5);
    const reads = viewer.since();
    await viewer.push({ status: "queued", progress: 0, changes: [{ kind: "project" }] });
    expect(reads().sort()).toEqual([`/clips/${clipId(0)}/exports/${EXPORT_1}`, "/detail?tab=clips", "/exports/render-states"]);
    viewer.stop();
  });

  test("a change that lands while the Project's first read is in flight is read again after it, so the older answer does not stay", async () => {
    const viewer = api(2);
    const release = viewer.holdReads();
    const reads = viewer.since();
    viewer.mount(projectQueries.detail(viewer.clients.projects, scope, PROJECT, "clips"));
    await sleep(5);
    // The read was received before the render started; its answer is held.
    await viewer.push({ changes: [render(0, "rendering")] });
    release();
    await sleep(10);
    expect(reads()).toEqual(["/detail?tab=clips", "/detail?tab=clips"]);
    expect(detailOf(viewer)?.clips[0]?.renderVariants[0]?.status).toBe("rendering");
    viewer.stop();
  });

  test("a terminal outcome that lands while the Project's first read is in flight is read again after it", async () => {
    const viewer = api(2);
    const release = viewer.holdReads();
    viewer.mount(projectQueries.detail(viewer.clients.projects, scope, PROJECT, "clips"));
    await sleep(5);
    // The tab was opened mid-finish: its read predates the settlement.
    const settled = viewer.commit({ changes: [render(0, "completed")] });
    await viewer.deliver(viewer.commit({ status: "completed", progress: 100 }));
    release();
    await sleep(10);
    expect(detailOf(viewer)?.clips[0]?.renderVariants[0]?.status).toBe("completed");
    expect(settled.kind).toBe("event");
    viewer.stop();
  });

  test("a replayed event older than the cached read is not written over it", async () => {
    const viewer = api(1);
    // The render finished, then a Studio save queued it again with no event.
    const finished = viewer.commit({ changes: [render(0, "completed")] });
    viewer.write(0, "pending");
    viewer.commit({ progress: 50 });
    viewer.mount(projectQueries.detail(viewer.clients.projects, scope, PROJECT, "clips"));
    await sleep(10);
    expect(detailOf(viewer)?.clips[0]?.renderVariants[0]?.status).toBe("pending");
    // A subscriber that joins from the start of the log replays the finish.
    const reads = viewer.since();
    await viewer.deliver(finished);
    expect(detailOf(viewer)?.clips[0]?.renderVariants[0]?.status).toBe("pending");
    expect(reads()).toEqual(["/detail?tab=clips"]);
    viewer.stop();
  });

  test("a terminal outcome refreshes Project detail, clips, exports and usage once, and a replay of it nothing", async () => {
    const viewer = await projectPage(2);
    viewer.mount(clipQueries.list(viewer.clients.clips, scope, PROJECT));
    viewer.mount(exportQueries.detail(viewer.clients.exports, scope, PROJECT, clipId(0), EXPORT_1));
    await sleep(5);
    const reads = viewer.since();
    // In one socket message with a change the terminal refresh covers.
    const change = viewer.commit({ changes: [render(0, "completed"), { kind: "project" }] });
    const terminal = viewer.commit({ status: "completed", progress: 100 });
    void viewer.deliver(change);
    await viewer.deliver(terminal);
    await viewer.deliver(terminal); // replayed after a reconnect
    await sleep(10);
    expect(reads().sort()).toEqual([
      "/detail?tab=clips",
      "/clips",
      `/clips/${clipId(0)}/exports/${EXPORT_1}`,
      "/exports/render-states",
      "/api/workspace/bootstrap",
    ].sort());
    viewer.stop();
  });
});
