import { expect, test } from "bun:test";
import { QueryObserver } from "@tanstack/react-query";
import { createApiRuntime } from "@narriflow/api-client/core";
import { clipQueries, createClipsClient } from "@narriflow/api-client/clips";
import { createExportsClient, exportQueries } from "@narriflow/api-client/exports";
import { type ProgressMessage, createProgressHub, type ProgressSocketOptions, type StreamEnd } from "@narriflow/api-client/progress";
import { createProjectsClient, projectQueries } from "@narriflow/api-client/projects";
import { workspaceBootstrapQuery } from "@narriflow/api-client/workspace";
import type { ProjectPageClip } from "@narriflow/validators";
import type { ProgressChange } from "@narriflow/validators/api/progress";
import { createPreviewReadinessWatcher, refreshProjectPreviews } from "./preview-readiness";

const USER = "user_budget";
const WORKSPACE = "11111111-1111-4111-8111-111111111111";
const PROJECT = "50000000-0000-4000-8000-000000000001";
const RUN = "60000000-0000-4000-8000-000000000001";
const scope = { userId: USER, workspaceId: WORKSPACE };
const clipId = (i: number) => `c0000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const renderId = (i: number) => `d0000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const finishedAt = (i: number) => `2026-12-21T10:00:${String(i).padStart(2, "0")}.000Z`;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Status = "pending" | "rendering" | "completed" | "failed";

/**
 * A viewer of a 20-clip Project with its clips tab open: the Project read, the
 * preview grants and their readiness watcher, the export render states and the
 * shell's usage. The server keeps the state each event commits, and every
 * request is counted by path.
 */
test("a simulated 20-clip render costs a viewer at most 25 requests end to end, the clips list's preview refresh included", async () => {
  let seq = 0;
  const clips = Array.from({ length: 20 }, (_, i) => ({
    id: clipId(i), hasPreview: true,
    renderVariants: [{ aspectRatio: "9:16", status: "pending" as Status, hasAsset: false, completedAt: null as string | null, errorCode: null }],
  }));
  const reads: string[] = [];
  const fetch = (async (input: unknown) => {
    const url = new URL(String(input));
    reads.push(`${url.pathname.replace(`/api/projects/${PROJECT}`, "")}${url.search}`);
    const body = url.pathname.endsWith("/detail") ? { snapshot: { project: { id: PROJECT }, lastSeq: seq }, clips: structuredClone(clips) }
      : url.pathname.endsWith("/clips/previews") ? { previews: {} }
      : url.pathname.endsWith("/render-states") ? { exports: [] }
      : url.pathname.endsWith("/workspace/bootstrap") ? { usage: { credits: 1 } }
      : {};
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
    const observer = new QueryObserver(queryClient, { ...(options as never), refetchInterval: false, retry: false });
    stops.push(observer.subscribe((result) => onData?.(result.data)));
  };
  // The clips panel: its rows' preview grants and the watcher over the clips the Project read (or a patch) brings.
  const watch = createPreviewReadinessWatcher(() => void refreshProjectPreviews(queryClient, scope, PROJECT));
  mount(projectQueries.detail(createProjectsClient(transport), scope, PROJECT, "clips"), (data) => {
    if (data) watch((data as { clips: ProjectPageClip[] }).clips);
  });
  mount(clipQueries.previews(createClipsClient(transport), scope, PROJECT, { aspectRatio: "9:16" }));
  mount(exportQueries.renderStates(createExportsClient(transport), scope, PROJECT, { streamCurrent: true }));
  mount(workspaceBootstrapQuery(runtime.transport, scope));
  await sleep(20);

  /** Commits one event (and the render state it names) to the server, then delivers it as its own socket message. */
  const push = async (over: { status?: "queued" | "running" | "completed"; progress?: number; changes?: ProgressChange[] } = {}) => {
    seq += 1;
    for (const change of over.changes ?? []) {
      if (change.kind !== "render") continue;
      Object.assign(clips.find((clip) => clip.id === change.clipId)!.renderVariants[0]!, {
        status: change.status, hasAsset: change.status === "completed", completedAt: change.completedAt,
      });
    }
    const message: ProgressMessage = { kind: "event", event: {
      event: "workflow.stage.updated", projectId: PROJECT, workflowRunId: RUN, seq, stage: "clip_rendering",
      status: over.status ?? "running", progress: over.progress ?? 10, errorCode: null, emittedAt: "2026-12-21T00:00:00.000Z",
      ...(over.changes ? { changes: over.changes } : {}),
    } };
    await stream!.onEvent(message);
    await sleep(3);
  };
  const render = (i: number, status: Status): ProgressChange =>
    ({ kind: "render", id: renderId(i), clipId: clipId(i), aspectRatio: "9:16", status, completedAt: status === "completed" ? finishedAt(i) : null });

  const from = reads.length;
  await push({ status: "queued", progress: 0, changes: [{ kind: "project" }] });
  for (let i = 0; i < 20; i += 1) await push({ changes: [render(i, "rendering")] });
  for (let step = 1; step <= 5; step += 1) {
    for (let i = 0; i < 20; i += 1) await push({ progress: Math.min(99, step * 15 + i) });
  }
  for (let i = 0; i < 20; i += 1) {
    await push({ changes: [render(i, "completed")] });
    await push({ progress: 60 + i }); // the run's percent names nothing
  }
  await push({ status: "completed", progress: 100 });
  await sleep(20);

  const made = reads.slice(from);
  const byRead = Object.fromEntries([...new Set(made)].map((read) => [read, made.filter((other) => other === read).length]));
  expect(byRead).toEqual({
    "/detail?tab=clips": 2, // the new run, then its terminal outcome
    "/clips/previews?aspectRatio=9%3A16": 20, // the watcher, once per finished clip; the terminal read agrees and moves nothing
    "/exports/render-states": 2, // the new run, then its terminal outcome
    "/api/workspace/bootstrap": 1, // credits settle at the terminal outcome
  });
  expect(made.length).toBeLessThanOrEqual(25);
  for (const stop of stops) stop();
  leave();
});
