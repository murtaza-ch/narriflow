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

type Variant = { aspectRatio: string; status: string; hasAsset: boolean };
type Detail = { snapshot: { project: { id: string } }; clips: Array<{ id: string; renderVariants: Variant[] }> };

/** The API as a viewer of one Project sees it; every request is counted by path. */
function api(clipCount: number) {
  const detail = (): Detail => ({
    snapshot: { project: { id: PROJECT } },
    clips: Array.from({ length: clipCount }, (_, i) => ({
      id: clipId(i),
      renderVariants: [{ aspectRatio: "9:16", status: "pending", hasAsset: false }],
    })),
  });
  const { fetch, calls } = fakeFetch((call: RecordedCall) => {
    const path = new URL(call.url).pathname;
    const body = path.endsWith("/detail") ? detail()
      : path.endsWith("/clips/previews") ? { previews: {} }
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
  const push = async (message: ProgressMessage) => {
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
    push,
    stop: () => {
      for (const stop of stops) stop();
      leave();
    },
  };
}

let seq = 0;
function event(over: Partial<WorkflowStageUpdatedEvent> & { changes?: ProgressChange[] } = {}): ProgressMessage {
  seq += 1;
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
const render = (i: number, status: "rendering" | "completed" | "failed", aspectRatio: "9:16" | "1:1" = "9:16"): ProgressChange => ({
  kind: "render", id: renderId(i), clipId: clipId(i), aspectRatio, status,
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

describe("a progress event names what changed", () => {
  test("percent and stage events cost no request", async () => {
    const viewer = await projectPage(3);
    viewer.mount(exportQueries.detail(viewer.clients.exports, scope, PROJECT, clipId(0), EXPORT_1));
    await sleep(5);
    const reads = viewer.since();
    for (let progress = 1; progress <= 40; progress += 1) await viewer.push(event({ progress }));
    await viewer.push(event({ stage: "moment_detection", status: "waiting", progress: 50 }));
    expect(reads()).toEqual([]);
    viewer.stop();
  });

  test("an event naming one clip writes its status into the cache and re-reads only that clip's preview grant", async () => {
    const viewer = await projectPage(3);
    viewer.mount(clipQueries.previews(viewer.clients.clips, scope, PROJECT, { aspectRatio: "1:1" }));
    await sleep(5);
    const detailKey = projectQueries.detail(viewer.clients.projects, scope, PROJECT, "clips").queryKey;
    const statusOf = (i: number) => (viewer.runtime.queryClient.getQueryData(detailKey) as Detail).clips[i]?.renderVariants[0];

    let reads = viewer.since();
    await viewer.push(event({ changes: [render(1, "rendering")] }));
    expect(reads()).toEqual([]);
    expect(statusOf(1)).toEqual({ aspectRatio: "9:16", status: "rendering", hasAsset: false });

    reads = viewer.since();
    await viewer.push(event({ changes: [render(1, "completed")] }));
    expect(reads()).toEqual(["/clips/previews?aspectRatio=9%3A16"]);
    expect(statusOf(1)).toEqual({ aspectRatio: "9:16", status: "completed", hasAsset: true });
    expect(statusOf(0)?.status).toBe("pending");
    expect(statusOf(2)?.status).toBe("pending");
    viewer.stop();
  });

  test("an event naming one export re-reads that export and the render states, not another export", async () => {
    const viewer = await projectPage(3);
    viewer.mount(exportQueries.detail(viewer.clients.exports, scope, PROJECT, clipId(0), EXPORT_1));
    viewer.mount(exportQueries.detail(viewer.clients.exports, scope, PROJECT, clipId(2), EXPORT_2));
    await sleep(5);
    const reads = viewer.since();
    await viewer.push(event({ changes: [{ kind: "export", id: EXPORT_1, clipId: clipId(0), status: "completed" }] }));
    expect(reads().sort()).toEqual([`/clips/${clipId(0)}/exports/${EXPORT_1}`, "/exports/render-states"]);
    viewer.stop();
  });

  test("a render status that lands while the Project read is in flight re-reads it, so an older answer cannot win", async () => {
    const viewer = await projectPage(2);
    const detailKey = projectQueries.detail(viewer.clients.projects, scope, PROJECT, "clips").queryKey;
    const reads = viewer.since();
    void viewer.runtime.queryClient.refetchQueries({ queryKey: detailKey });
    await viewer.push(event({ changes: [render(0, "rendering")] }));
    // The read in flight, then one after the change.
    expect(reads()).toEqual(["/detail?tab=clips", "/detail?tab=clips"]);
    viewer.stop();
  });

  test("a simulated 20-clip render costs a viewer at most 25 requests end to end", async () => {
    const viewer = await projectPage(20);
    const reads = viewer.since();
    await viewer.push(event({ status: "queued", progress: 0, changes: [{ kind: "project" }] }));
    for (let i = 0; i < 20; i += 1) await viewer.push(event({ changes: [render(i, "rendering")] }));
    for (let step = 1; step <= 5; step += 1) {
      for (let i = 0; i < 20; i += 1) await viewer.push(event({ progress: Math.min(99, step * 15 + i) }));
    }
    for (let i = 0; i < 20; i += 1) {
      await viewer.push(event({ changes: [render(i, "completed")] }));
      await viewer.push(event({ progress: 60 + i })); // group_finished and the run's percent name nothing new
    }
    await viewer.push(event({ status: "completed", progress: 100 }));
    await sleep(10);

    const made = reads();
    const byRead = Object.fromEntries([...new Set(made)].map((read) => [read, made.filter((other) => other === read).length]));
    expect(byRead).toEqual({
      "/detail?tab=clips": 2, // the new run, then its terminal outcome
      "/clips/previews?aspectRatio=9%3A16": 21, // one per finished clip, then the terminal outcome
      "/exports/render-states": 1,
      "/api/workspace/bootstrap": 1,
    });
    expect(made.length).toBeLessThanOrEqual(25);
    viewer.stop();
  });

  test("a terminal outcome refreshes Project detail, clips, exports and usage once, and a replay of it nothing", async () => {
    const viewer = await projectPage(2);
    viewer.mount(clipQueries.list(viewer.clients.clips, scope, PROJECT));
    viewer.mount(exportQueries.detail(viewer.clients.exports, scope, PROJECT, clipId(0), EXPORT_1));
    await sleep(5);
    const reads = viewer.since();
    // In one socket message with a change the terminal refresh covers.
    const change = event({ changes: [render(0, "completed"), { kind: "project" }] });
    const terminal = event({ status: "completed", progress: 100 });
    void viewer.push(change);
    await viewer.push(terminal);
    await viewer.push(terminal); // replayed after a reconnect
    await sleep(10);
    expect(reads().sort()).toEqual([
      "/detail?tab=clips",
      "/clips",
      "/clips/previews?aspectRatio=9%3A16",
      `/clips/${clipId(0)}/exports/${EXPORT_1}`,
      "/exports/render-states",
      "/api/workspace/bootstrap",
    ].sort());
    viewer.stop();
  });
});
