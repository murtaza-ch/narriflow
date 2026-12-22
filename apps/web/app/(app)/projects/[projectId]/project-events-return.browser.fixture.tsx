import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import type { ApiRuntime } from "@narriflow/api-client";
import type { WorkflowStageUpdatedEvent } from "@narriflow/validators";

// The real provider, progress hub, socket client and query client. Only the
// server is faked: `fetch` counts GETs, and `WebSocket` replays the event log.
const browser = new Window({ url: "http://localhost:3000/projects/p" });
const scope = { userId: "user_test", workspaceId: "11111111-1111-4111-8111-111111111111" };
const PROJECT = "50000000-0000-4000-8000-000000000001";
const RUN = "60000000-0000-4000-8000-000000000001";
let runtime: ApiRuntime;
mock.module("@/app/_components/api-provider", () => ({ useApiRuntime: () => runtime, useWorkspaceScope: () => scope }));

/** `replay`: sockets replay and open. `hang`: they never answer. `refuse`: they fail at once. */
const server = { seq: 4, log: [] as WorkflowStageUpdatedEvent[], sockets: "replay" as "replay" | "hang" | "refuse", reads: {} as Record<string, number> };
/** What a return costs: Project detail on return and at the finish, render states (always stale) with the tab's focus and at the finish, the rest at the finish. */
const RETURN_READS = { detail: 2, "render-states": 2, "spare-moments": 1, bootstrap: 1 };
const total = () => Object.values(server.reads).reduce((sum, count) => sum + count, 0);
/** The run ends; its last event is in the log. */
function finish() {
  server.seq += 1;
  server.log.push({ event: "workflow.stage.updated", projectId: PROJECT, workflowRunId: RUN, seq: server.seq, stage: "clip_rendering", status: "completed", progress: 100, errorCode: null, emittedAt: "2026-12-22T00:00:00.000Z" });
}

const sockets: ServerSocket[] = [];
class ServerSocket extends EventTarget {
  readyState = 1;
  readonly sinceSeq: number;
  constructor(url: string) {
    super();
    this.sinceSeq = Number(new URL(url).searchParams.get("sinceSeq"));
    sockets.push(this);
    const { sockets: mode } = server;
    queueMicrotask(() => { if (mode === "refuse") this.fail(); else if (mode === "replay") this.replay(); });
  }
  send() {}
  close() { if (this.readyState === 3) return; this.readyState = 3; this.dispatchEvent(new Event("close")); }
  fail() { this.dispatchEvent(new Event("error")); }
  replay() {
    const frames = [...server.log.filter((event) => event.seq > this.sinceSeq).map((event) => ({ type: "event", event })), { type: "connected", projectId: PROJECT, cursor: Math.max(this.sinceSeq, server.seq) }];
    for (const frame of frames) this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) }));
  }
}

const globals: Record<string, unknown> = {
  window: browser, document: browser.document, navigator: browser.navigator, HTMLElement: browser.HTMLElement,
  sessionStorage: browser.sessionStorage, WebSocket: ServerSocket, IS_REACT_ACT_ENVIRONMENT: true,
};
const descriptors = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
let visibility = "visible";
beforeAll(() => {
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  Object.defineProperty(browser.document, "visibilityState", { configurable: true, get: () => visibility });
});
let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  runtime.queryClient.clear();
});
afterAll(async () => {
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  await browser.happyDOM.close();
});

const wait = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
/** Hides or shows the tab, as the browser tells the page (and TanStack Query) about it. */
const show = (state: "visible" | "hidden") => act(async () => {
  visibility = state;
  browser.document.dispatchEvent(new browser.Event("visibilitychange", { bubbles: true }));
});
/** Long enough for the unused connection to close. */
const LINGERED_MS = 3_200;

/** A Project page showing a running render, its stream open, then hidden while the run finishes. */
async function finishedWhileHidden() {
  const { createRoot } = await import("react-dom/client");
  const { QueryClientProvider, useQuery } = await import("@tanstack/react-query");
  const { createApiRuntime } = await import("@narriflow/api-client");
  const { createProjectsClient, projectQueries } = await import("@narriflow/api-client/projects");
  const { clipQueries, createClipsClient } = await import("@narriflow/api-client/clips");
  const { createExportsClient, exportQueries } = await import("@narriflow/api-client/exports");
  const { workspaceBootstrapQuery } = await import("@narriflow/api-client/workspace");
  const { ProjectEventsProvider } = await import("./project-events-provider");
  Object.assign(server, { seq: 4, log: [], sockets: "replay", reads: {} });
  sockets.length = 0;
  visibility = "visible";
  runtime = createApiRuntime({
    baseUrl: "https://api.example.test",
    getToken: async () => "token",
    fetch: (async (input: unknown, init: RequestInit = {}) => {
      const path = new URL(String(input)).pathname;
      const respond = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json", "X-Workspace-Id": scope.workspaceId } });
      if (init.method === "POST") return respond({ ticket: "ticket", ticketExpiresAt: Date.now() + 30_000, subscriptionExpiresAt: Date.now() + 60_000 });
      const read = path.split("/").at(-1)!;
      server.reads[read] = (server.reads[read] ?? 0) + 1;
      const running = server.log.length === 0;
      return respond(read === "detail"
        ? { snapshot: { project: { ingestStatus: "ready", createdAt: "2026-12-22T00:00:00.000Z" }, lastSeq: server.seq, progress: { status: running ? "processing" : "ready" }, activeRun: running ? { workflowRunId: RUN, stage: "clip_rendering", status: "running" } : null }, clips: [] }
        : {});
    }) as typeof fetch,
  });
  runtime.setIdentity(scope.userId);
  runtime.selectWorkspace(scope.workspaceId);
  const transport = runtime.transport.scoped(scope);
  const stage = { status: "running", progress: 0, errorCode: null } as const;
  function Page() {
    const detail = useQuery(projectQueries.detail(createProjectsClient(transport), scope, PROJECT, "clips"));
    // Other reads the page mounts that a finished run changes.
    useQuery(clipQueries.spareMoments(createClipsClient(transport), scope, PROJECT));
    useQuery(exportQueries.renderStates(createExportsClient(transport), scope, PROJECT));
    useQuery(workspaceBootstrapQuery(runtime.transport, scope));
    if (!detail.data) return null;
    const { snapshot } = detail.data;
    const working = snapshot.activeRun !== null;
    return (
      <ProjectEventsProvider projectId={PROJECT} snapshot={snapshot as never} initialEvents={[]} working={working} progressShown={false}
        pipeline={{ ingestStatus: "ready", ingestErrorCode: null, transcribe: stage, detect: stage, render: stage, mode: "clip", sourceSeconds: 600 } as never}>
        <p>{working ? "Rendering" : "Ready"}</p>
      </ProjectEventsProvider>
    );
  }
  const node = document.createElement("div");
  document.body.replaceChildren(node);
  root = createRoot(node);
  await act(async () => root!.render(<QueryClientProvider client={runtime.queryClient}><Page /></QueryClientProvider>));
  await wait(50);
  expect(node.textContent).toBe("Rendering");
  expect(sockets).toHaveLength(1);
  await show("hidden");
  await wait(LINGERED_MS);
  finish();
  server.reads = {};
  return { text: () => node.textContent };
}

describe("coming back to a Project that finished while the tab was hidden", () => {
  test("the return and the replayed finish read it twice, not three times", async () => {
    const page = await finishedWhileHidden();
    // The return's read lands while the stream is still connecting.
    server.sockets = "hang";
    await show("visible");
    await wait(50);
    expect(page.text()).toBe("Ready");
    expect(server.reads.detail).toBe(1);
    await act(async () => sockets.at(-1)!.replay());
    await wait(500);
    console.warn(JSON.stringify({ scenario: "return_after_finish", ...server.reads, total: total() }));
    // The finish refreshed everything the run produced, once.
    expect(server.reads).toEqual(RETURN_READS);
  }, 20_000);

  test("a stream that never opens still brings in the results, once", async () => {
    const page = await finishedWhileHidden();
    server.sockets = "hang";
    await show("visible");
    await wait(50);
    expect(page.text()).toBe("Ready");
    expect(server.reads.detail).toBe(1);
    // It turns out down, and stays down through more attempts.
    server.sockets = "refuse";
    await act(async () => sockets.at(-1)!.fail());
    await wait(2_500);
    expect(sockets.length).toBeGreaterThan(2);
    expect(server.reads).toEqual(RETURN_READS);
  }, 20_000);

  test("hidden again before the stream opened: the next one still replays the finish", async () => {
    await finishedWhileHidden();
    server.sockets = "hang";
    await show("visible");
    await wait(50);
    await show("hidden");
    await wait(LINGERED_MS);
    server.sockets = "replay";
    server.reads = {};
    await show("visible");
    await wait(500);
    expect(sockets.at(-1)!.sinceSeq).toBe(4);
    expect(server.reads).toEqual(RETURN_READS);
  }, 20_000);
});
