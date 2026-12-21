import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { InfiniteQueryObserver, QueryClient, QueryObserver, environmentManager } from "@tanstack/query-core";
import type { WorkflowStageUpdatedEvent } from "@narriflow/validators/api/progress";
import { ApiScope } from "../core/scope";
import { createApiTransport } from "../core/transport";
import type { ExportsClient } from "../exports";
import { exportQueries } from "../exports/queries";
import type { ProjectsClient } from "../projects";
import { type HomeData, projectQueries } from "../projects/queries";
import type { ProgressMessage } from "./events";
import { runProgressSocket, type ProgressSocketOptions, type StreamEnd } from "./socket";
import { fakeTransport } from "./test-support";
import { createWorkspaceProgressHub, workspacePatchWork } from "./workspace";

const scope = { userId: "user_1", workspaceId: "ws_1" };
const PROJECT = "50000000-0000-4000-8000-000000000001";
const RUN = "60000000-0000-4000-8000-000000000001";
const CLIP = "70000000-0000-4000-8000-000000000001";
const EXPORT = "80000000-0000-4000-8000-000000000001";

function patch(seq: number, over: Partial<WorkflowStageUpdatedEvent> = {}): ProgressMessage {
  return { kind: "patch", event: { event: "workflow.stage.updated", projectId: PROJECT, workflowRunId: RUN, seq, stage: "clip_rendering", status: "running", progress: 10, errorCode: null, emittedAt: "2026-12-22T00:00:00.000Z", ...over } };
}
type Card = HomeData["items"][number];
const card = (seq: number, status: "processing" | "ready" = "processing") => ({
  id: PROJECT, seq, thumbnail: null, clipCount: 3,
  progress: status === "processing" ? { status, label: "Rendering", active: true } : { status, label: "Ready", active: false },
}) as unknown as Card;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (done: () => boolean, ms = 2_000) => {
  const end = Date.now() + ms;
  while (!done()) { if (Date.now() > end) throw new Error("timed out"); await sleep(2); }
};

/** A Home endpoint whose answer is the server's current card, counting reads. */
function homeServer(initial: Card) {
  /** `reads` counts answered reads. */
  const server = { card: initial, reads: 0 };
  const client = { home: { $get: async () => { const body = { items: [server.card] } as unknown as HomeData; return { json: async () => { server.reads += 1; return body; } }; } } } as unknown as ProjectsClient;
  return { server, client };
}

/** The Home read as the dashboard mounts it, its intervals scaled from seconds to milliseconds. */
function home(queryClient: QueryClient, client: ProjectsClient) {
  const options = projectQueries.home(client, scope);
  const interval = options.refetchInterval as (query: never) => number | false;
  const observer = new QueryObserver(queryClient, { ...options, retry: false, refetchInterval: (query) => { const ms = interval(query as never); return ms === false ? false : ms / 1_000; } });
  return { observer, stop: observer.subscribe(() => {}) };
}

function hubFor(queryClient: QueryClient) {
  const runs: ProgressSocketOptions[] = [];
  const hub = createWorkspaceProgressHub({
    transport: fakeTransport(), queryClient, refreshWindowMs: 5, lingerMs: 5,
    runStream: ((options: ProgressSocketOptions) => {
      runs.push(options);
      return new Promise<StreamEnd>((resolve) => options.signal.addEventListener("abort", () => resolve({ reason: "aborted" }), { once: true }));
    }) as never,
  });
  const leave = hub.subscribe(scope);
  return { runs, leave, push: (message: ProgressMessage) => runs[0]!.onEvent(message) };
}

describe("workspace progress keeps lists current without polling", () => {
  // Bun has no `window`, so query-core would treat it as a server and schedule no interval timers.
  beforeAll(() => environmentManager.setIsServer(() => false));
  afterAll(() => environmentManager.setIsServer(() => typeof window === "undefined"));

  test("Home with an active project makes 0 periodic GETs: a snapshot on open, one read for the Project's first patch, nothing for percents", async () => {
    const queryClient = new QueryClient();
    const { server, client } = homeServer(card(10));
    const { stop } = home(queryClient, client);
    await until(() => server.reads === 1);
    const stream = hubFor(queryClient);
    expect(stream.runs[0]!.projectId).toBeNull();
    await stream.push({ kind: "snapshot" });
    await until(() => server.reads === 2);
    // 40 patches over about 200 ms: the old 5 s poll, scaled like the read's interval here, would read about 40 times.
    for (let seq = 11; seq <= 50; seq += 1) {
      await stream.push(patch(seq, { progress: seq, ...(seq % 5 === 0 ? { changes: [{ kind: "render", id: crypto.randomUUID(), clipId: CLIP, aspectRatio: "9:16", status: "completed" }] } : {}) }));
      await sleep(5);
    }
    await sleep(30);
    // Mount, snapshot, and the first patch this connection saw for the Project.
    expect(server.reads).toBe(3);
    // A run that ends changes the card: one read.
    server.card = card(51, "ready");
    await stream.push(patch(51, { status: "completed", progress: 100 }));
    await until(() => server.reads === 4);
    await sleep(30);
    expect(server.reads).toBe(4);
    stop(); stream.leave();
  });

  test("a patch with an older seq than the card is ignored; a newer one updates the card", async () => {
    const queryClient = new QueryClient();
    const { server, client } = homeServer(card(10));
    const { observer, stop } = home(queryClient, client);
    await until(() => observer.getCurrentResult().data !== undefined);
    const stream = hubFor(queryClient);
    await stream.push(patch(9, { status: "completed", progress: 100 }));
    await stream.push(patch(10, { status: "completed", progress: 100 }));
    await sleep(30);
    expect(server.reads).toBe(1);
    expect(observer.getCurrentResult().data?.items[0]?.progress.status).toBe("processing");
    server.card = card(11, "ready");
    await stream.push(patch(11, { status: "completed", progress: 100 }));
    await until(() => observer.getCurrentResult().data?.items[0]?.seq === 11);
    expect(observer.getCurrentResult().data?.items[0]?.progress.status).toBe("ready");
    expect(server.reads).toBe(2);
    // The same patch again, or one between, is already applied.
    await stream.push(patch(11, { status: "completed", progress: 100 }));
    await sleep(30);
    expect(server.reads).toBe(2);
    stop(); stream.leave();
  });

  test("every open re-reads the snapshot and forgets the patches it saw", async () => {
    const queryClient = new QueryClient();
    const { server, client } = homeServer(card(10));
    const { stop } = home(queryClient, client);
    await until(() => server.reads === 1);
    const stream = hubFor(queryClient);
    await stream.push({ kind: "snapshot" });
    await until(() => server.reads === 2);
    await stream.push(patch(12));
    await until(() => server.reads === 3);
    // A reconnect: the channel kept no log, so the lists are read again.
    await stream.push({ kind: "snapshot" });
    await until(() => server.reads === 4);
    await sleep(30);
    expect(server.reads).toBe(4);
    // What the old connection saw is forgotten: a patch older than seq 12 is this connection's first for the Project.
    await stream.push(patch(11));
    await until(() => server.reads === 5);
    stop(); stream.leave();
  });

  test("the Exports page re-reads on an export change, never on a percent", async () => {
    const queryClient = new QueryClient();
    let reads = 0;
    const client = { workspace: { exports: { $get: async () => { reads += 1; return { json: async () => ({ items: [], nextCursor: null }) }; } } } } as unknown as ExportsClient;
    const observer = new QueryObserver(queryClient, { ...exportQueries.workspaceList(client, scope, {}), retry: false });
    const stop = observer.subscribe(() => {});
    await until(() => reads === 1);
    expect(exportQueries.workspaceList(client, scope, {})).not.toHaveProperty("refetchInterval");
    const stream = hubFor(queryClient);
    for (let seq = 1; seq <= 10; seq += 1) await stream.push(patch(seq, { stage: "export", progress: seq * 5 }));
    await sleep(30);
    expect(reads).toBe(1);
    await stream.push(patch(11, { stage: "export", changes: [{ kind: "export", id: EXPORT, clipId: CLIP, status: "completed" }] }));
    await until(() => reads === 2);
    stop(); stream.leave();
  });

  test("an out-of-order older patch still re-reads the exports it names, and the export filter's Projects", async () => {
    const queryClient = new QueryClient();
    const reads = { list: 0, projects: 0 };
    const client = { workspace: {
      exports: { $get: async () => { reads.list += 1; return { json: async () => ({ items: [], nextCursor: null }) }; } },
      "export-projects": { $get: async () => { reads.projects += 1; return { json: async () => ({ projects: [] }) }; } },
    } } as unknown as ExportsClient;
    const list = new QueryObserver(queryClient, { ...exportQueries.workspaceList(client, scope, {}), retry: false });
    const projects = new QueryObserver(queryClient, { ...exportQueries.workspaceProjects(client, scope), retry: false });
    const stops = [list.subscribe(() => {}), projects.subscribe(() => {})];
    await until(() => reads.list === 1 && reads.projects === 1);
    const stream = hubFor(queryClient);
    await stream.push(patch(20));
    await sleep(30);
    await stream.push(patch(19, { stage: "export", changes: [{ kind: "export", id: EXPORT, clipId: CLIP, status: "completed" }] }));
    await until(() => reads.list === 2 && reads.projects === 2);
    for (const stop of stops) stop();
    stream.leave();
  });

  test("a snapshot that joins a first read already in flight reads again once it lands", async () => {
    const queryClient = new QueryClient();
    let release: (body: HomeData) => void = () => {};
    let reads = 0;
    const fresh = { items: [card(12, "ready")] } as unknown as HomeData;
    const client = { home: { $get: async () => {
      reads += 1;
      const body = reads === 1 ? new Promise<HomeData>((resolve) => { release = resolve; }) : Promise.resolve(fresh);
      return { json: () => body };
    } } } as unknown as ProjectsClient;
    const { observer, stop } = home(queryClient, client);
    await until(() => reads === 1);
    // Something else already marked the in-flight read stale, so the snapshot's invalidation emits no event.
    await queryClient.invalidateQueries({ queryKey: projectQueries.home(client, scope).queryKey, refetchType: "none" });
    const stream = hubFor(queryClient);
    await stream.push({ kind: "snapshot" });
    await sleep(10);
    release({ items: [card(10)] } as unknown as HomeData);
    await until(() => observer.getCurrentResult().data?.items[0]?.seq === 12);
    stop(); stream.leave();
  });

  test("a Workspace refresh never cancels a page being loaded", async () => {
    const queryClient = new QueryClient();
    let release: () => void = () => {};
    const reads: Array<string | null> = [];
    const page = (cursor: string | null) => ({ items: [card(10)], nextCursor: cursor === null ? "2" : null, totalCount: 2, statusCounts: {} });
    const client = { projects: { $get: async ({ query }: { query: { cursor?: string } }) => {
      const cursor = query.cursor ?? null;
      reads.push(cursor);
      if (cursor === "2" && reads.filter((value) => value === "2").length === 1) await new Promise<void>((resolve) => { release = resolve; });
      return { json: async () => page(cursor) };
    } } } as unknown as ProjectsClient;
    const observer = new InfiniteQueryObserver(queryClient, { ...projectQueries.list(client, scope, {}), retry: false });
    const stop = observer.subscribe(() => {});
    await until(() => observer.getCurrentResult().data?.pages.length === 1);
    const more = observer.fetchNextPage();
    await until(() => reads.includes("2"));
    const stream = hubFor(queryClient);
    await stream.push(patch(11, { status: "completed" }));
    await sleep(20);
    release();
    const result = await more;
    expect(result.isError).toBe(false);
    // Both pages, then the refresh re-reads both in order.
    await until(() => reads.length >= 4);
    expect(observer.getCurrentResult().data?.pages.length).toBe(2);
    stop(); stream.leave();
  });

  test("back-to-back load more while a refresh waits on another list leaves no page stale", async () => {
    const queryClient = new QueryClient();
    const server = { seq: 10, homeReads: 0 };
    const held = new Map<string, () => void>();
    const hold = (name: string) => new Promise<void>((resolve) => { held.set(name, resolve); });
    const page = (cursor: string | null) => ({ items: [card(server.seq)], nextCursor: cursor === null ? "2" : cursor === "2" ? "3" : null, totalCount: 3, statusCounts: {} });
    let listReads = 0;
    const client = {
      home: { $get: async () => { server.homeReads += 1; if (server.homeReads === 2) await hold("home"); const body = { items: [card(server.seq)] }; return { json: async () => body }; } },
      projects: { $get: async ({ query }: { query: { cursor?: string } }) => { listReads += 1; if (query.cursor === "2" && listReads === 2) await hold("page2"); if (query.cursor === "3" && !held.has("page3")) await hold("page3"); return { json: async () => page(query.cursor ?? null) }; } },
    } as unknown as ProjectsClient;
    const { stop: stopHome } = home(queryClient, client);
    const observer = new InfiniteQueryObserver(queryClient, { ...projectQueries.list(client, scope, {}), retry: false });
    const stop = observer.subscribe(() => {});
    await until(() => observer.getCurrentResult().data?.pages.length === 1 && server.homeReads === 1);
    const second = observer.fetchNextPage();
    await until(() => held.has("page2"));
    server.seq = 11;
    const stream = hubFor(queryClient);
    await stream.push(patch(11, { status: "completed" }));
    // The refresh joins page 2 and waits on Home's read.
    await until(() => held.has("home"));
    held.get("page2")!();
    await second;
    // The user loads the next page at once, before Home's read lands.
    const third = observer.fetchNextPage();
    await until(() => held.has("page3"));
    held.get("home")!();
    await sleep(10);
    held.get("page3")!();
    await third;
    await until(() => { const pages = observer.getCurrentResult().data?.pages ?? []; return pages.length === 3 && pages.every((value) => value.items[0]!.seq === 11); }, 500);
    stop(); stopHome(); stream.leave();
  });

  test("an inactive list showing the Project at the patch's seq does not excuse an active list that lacks it", async () => {
    const queryClient = new QueryClient();
    const { server, client } = homeServer({ ...card(5), id: "50000000-0000-4000-8000-000000000009" } as Card);
    const { stop } = home(queryClient, client);
    await until(() => server.reads === 1);
    // A prefetched, unmounted page that already shows the Project at seq 11.
    queryClient.setQueryData(projectQueries.list(client, scope, { status: "ready" } as never).queryKey, { pages: [{ items: [card(11)], nextCursor: null, totalCount: 1, statusCounts: {} }], pageParams: [null] });
    const stream = hubFor(queryClient);
    await stream.push(patch(11, { status: "completed" }));
    await until(() => server.reads === 2);
    stop(); stream.leave();
  });

  test("a busy Workspace costs one tab at most 12 list reads a minute: 50 Projects finishing stages", async () => {
    const queryClient = new QueryClient();
    const projects = Array.from({ length: 50 }, (_, index) => `50000000-0000-4000-8000-${String(index).padStart(12, "0")}`);
    const server = { reads: 0 };
    const client = { home: { $get: async () => { const body = { items: projects.map((id) => ({ ...card(0), id })) }; return { json: async () => { server.reads += 1; return body; } }; } } } as unknown as ProjectsClient;
    const { stop } = home(queryClient, client);
    await until(() => server.reads === 1);
    // One minute scaled to 600 ms: the 5 s window is 50 ms.
    const runs: ProgressSocketOptions[] = [];
    const hub = createWorkspaceProgressHub({ transport: fakeTransport(), queryClient, refreshWindowMs: 50, lingerMs: 5,
      runStream: ((options: ProgressSocketOptions) => { runs.push(options); return new Promise<StreamEnd>(() => {}); }) as never });
    const leave = hub.subscribe(scope);
    const stages = ["stt", "moment_detection", "clip_rendering"] as const;
    const end = Date.now() + 600;
    let seq = 0;
    while (Date.now() < end) {
      seq += 1;
      runs[0]!.onEvent(patch(seq, { projectId: projects[seq % 50]!, stage: stages[seq % 3]!, status: "completed", progress: 100 }));
      await sleep(2);
    }
    await sleep(60);
    expect(server.reads - 1).toBeLessThanOrEqual(12);
    expect(server.reads - 1).toBeGreaterThanOrEqual(6);
    stop(); leave();
  });

  test("a connection that closes with reads owed marks them stale without reading", async () => {
    const queryClient = new QueryClient();
    const { server, client } = homeServer(card(10));
    const { stop } = home(queryClient, client);
    await until(() => server.reads === 1);
    stop();
    const hub = createWorkspaceProgressHub({ transport: fakeTransport(), queryClient, refreshWindowMs: 10_000, lingerMs: 1,
      runStream: ((options: ProgressSocketOptions) => { void Promise.resolve().then(() => options.onEvent(patch(11, { status: "completed" }))); return new Promise<StreamEnd>(() => {}); }) as never });
    const leave = hub.subscribe(scope);
    await sleep(5);
    leave();
    await sleep(20);
    expect(queryClient.getQueryState(projectQueries.home(client, scope).queryKey)?.isInvalidated).toBe(true);
    expect(server.reads).toBe(1);
  });
});

describe("what a Workspace patch owes", () => {
  const event = (seq: number, over: Partial<WorkflowStageUpdatedEvent> = {}) => (patch(seq, over) as { event: WorkflowStageUpdatedEvent }).event;
  test("the first patch of a Project on a connection re-reads the Project lists, even with no card cached (a filtered explorer)", () => {
    expect(workspacePatchWork([card(10)], undefined, event(11))).toEqual({ projects: true, exports: false });
    expect(workspacePatchWork([], undefined, event(11))).toEqual({ projects: true, exports: false });
  });
  test("after that, a stage or status change re-reads them, a label change included; a percent does not", () => {
    const previous = { seq: 11, stage: "stt", status: "running" };
    // Transcribing -> Detecting: both "processing" on the card, but the label moves.
    expect(workspacePatchWork([card(10)], previous, event(12, { stage: "moment_detection" }))).toEqual({ projects: true, exports: false });
    expect(workspacePatchWork([card(10)], { ...previous, status: "queued" }, event(12, { stage: "stt" }))).toEqual({ projects: true, exports: false });
    expect(workspacePatchWork([card(10)], previous, event(12, { stage: "stt" }))).toEqual({ projects: false, exports: false });
  });
  test("a new run, an import's move or an ending owes every list; a card at or past the seq owes no Project list", () => {
    expect(workspacePatchWork([], undefined, event(12, { changes: [{ kind: "project" }] }))).toEqual({ projects: true, exports: true });
    expect(workspacePatchWork([], undefined, event(12, { status: "failed" }))).toEqual({ projects: true, exports: true });
    expect(workspacePatchWork([card(12)], undefined, event(12, { status: "failed" }))).toEqual({ projects: false, exports: true });
  });
  test("a card at the seq excuses the Project lists only when every active list shows it", () => {
    expect(workspacePatchWork([card(12), undefined], undefined, event(12, { status: "failed" }))).toEqual({ projects: true, exports: true });
    expect(workspacePatchWork([card(12), card(13)], undefined, event(12, { status: "failed" }))).toEqual({ projects: false, exports: true });
  });
  test("a patch older than the last one seen still owes its export, marker or ending; its stage and status decide nothing", () => {
    const previous = { seq: 20, stage: "clip_rendering", status: "running" };
    const exported = { kind: "export" as const, id: EXPORT, clipId: CLIP, status: "completed" as const };
    expect(workspacePatchWork([card(10)], previous, event(19, { stage: "export", changes: [exported] }))).toEqual({ projects: false, exports: true });
    expect(workspacePatchWork([card(10)], previous, event(19, { status: "completed" }))).toEqual({ projects: true, exports: true });
    expect(workspacePatchWork([card(10)], previous, event(19, { stage: "stt" }))).toEqual({ projects: false, exports: false });
  });
});

describe("the Workspace socket", () => {
  test("mints Workspace tickets, opens the Workspace path with no cursor, and reads a snapshot on every connection", async () => {
    const auth = new ApiScope(); auth.setUser("user"); auth.selectWorkspace("workspace");
    const posts: string[] = [];
    const urls: string[] = [];
    const bound = createApiTransport({ baseUrl: "https://api.example.test", scope: auth, getToken: async () => "bearer", fetch: async (url) => {
      posts.push(new URL(String(url)).pathname);
      return Response.json({ ticket: `ticket-${posts.length}`, ticketExpiresAt: Date.now() + 30_000, subscriptionExpiresAt: Date.now() + 60_000 });
    } }).scoped({ userId: "user", workspaceId: "workspace" });
    const frame = (seq: number) => ({ type: "patch", event: (patch(seq) as { event: unknown }).event });
    const scripts: unknown[][] = [[{ type: "snapshot" }, frame(4)], [{ type: "snapshot" }, frame(3), frame(9)]];
    const abort = new AbortController();
    const seen: string[] = [];
    const statuses: string[] = [];
    const end = await runProgressSocket({
      transport: bound, projectId: null, signal: abort.signal, sleep: async () => {},
      createSocket: (url) => {
        urls.push(url);
        const frames = scripts.shift() ?? [];
        const socket = Object.assign(new EventTarget(), { readyState: 1, send: () => {}, close() { if (socket.readyState === 3) return; socket.readyState = 3; socket.dispatchEvent(new Event("close")); } });
        queueMicrotask(() => { for (const value of frames) socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(value) })); socket.close(); });
        return socket as unknown as WebSocket;
      },
      onStatus: (status) => statuses.push(status.state),
      onEvent: (message) => { seen.push(message.kind === "patch" ? `patch:${message.event.seq}` : message.kind); if (message.kind === "patch" && message.event.seq === 9) abort.abort(); },
    });
    expect(end).toEqual({ reason: "aborted" });
    // Patches carry no cursor: the client's seq check, not the socket, orders them.
    expect(seen).toEqual(["snapshot", "patch:4", "snapshot", "patch:3", "patch:9"]);
    expect(posts).toEqual(["/api/workspace/progress-ticket", "/api/workspace/progress-ticket"]);
    expect(urls.map((url) => new URL(url).pathname)).toEqual(["/api/progress/workspace", "/api/progress/workspace"]);
    expect(urls.every((url) => !new URL(url).searchParams.has("sinceSeq"))).toBe(true);
    expect(statuses.filter((state) => state === "open")).toHaveLength(2);
  });

  test("a Project frame on the Workspace socket is a protocol fault", async () => {
    const auth = new ApiScope(); auth.setUser("user"); auth.selectWorkspace("workspace");
    const bound = createApiTransport({ baseUrl: "https://api.example.test", scope: auth, getToken: async () => "bearer",
      fetch: async () => Response.json({ ticket: "ticket", ticketExpiresAt: Date.now() + 30_000, subscriptionExpiresAt: Date.now() + 60_000 }) }).scoped({ userId: "user", workspaceId: "workspace" });
    const abort = new AbortController();
    const errors: string[] = [];
    await runProgressSocket({
      transport: bound, projectId: null, signal: abort.signal, sleep: async () => {},
      createSocket: () => {
        const socket = Object.assign(new EventTarget(), { readyState: 1, send: () => {}, close() { socket.readyState = 3; socket.dispatchEvent(new Event("close")); } });
        queueMicrotask(() => socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ type: "connected", projectId: PROJECT, cursor: 0 }) })));
        return socket as unknown as WebSocket;
      },
      onStatus: (status) => { if (status.state === "reconnecting") { errors.push(status.error?.code ?? ""); abort.abort(); } },
      onEvent: () => {},
    });
    expect(errors).toEqual(["stream_protocol"]);
  });
  test("a socket that opens and closes at once keeps backing off; one open for 10 s resets the backoff", async () => {
    const auth = new ApiScope(); auth.setUser("user"); auth.selectWorkspace("workspace");
    const bound = createApiTransport({ baseUrl: "https://api.example.test", scope: auth, getToken: async () => "bearer",
      fetch: async () => Response.json({ ticket: "ticket", ticketExpiresAt: Date.now() + 30_000, subscriptionExpiresAt: Date.now() + 60_000 }) }).scoped({ userId: "user", workspaceId: "workspace" });
    const abort = new AbortController();
    const attempts: number[] = [];
    let connections = 0;
    let clock = Date.now();
    setSystemTime(new Date(clock));
    try {
      await runProgressSocket({
        transport: bound, projectId: null, signal: abort.signal, sleep: async () => {}, random: () => 1,
        createSocket: () => {
          connections += 1;
          const stable = connections === 4;
          const socket = Object.assign(new EventTarget(), { readyState: 1, send: () => {}, close() { if (socket.readyState === 3) return; socket.readyState = 3; socket.dispatchEvent(new Event("close")); } });
          queueMicrotask(() => {
            socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ type: "snapshot" }) }));
            // After the client has read the snapshot, the fourth connection stays open for 11 s before it drops.
            setTimeout(() => { if (stable) { clock += 11_000; setSystemTime(new Date(clock)); } socket.close(); }, 1);
          });
          return socket as unknown as WebSocket;
        },
        onStatus: (status) => { if (status.state === "reconnecting") { attempts.push(status.attempt); if (attempts.length === 5) abort.abort(); } },
        onEvent: () => {},
      });
    } finally { setSystemTime(); }
    expect(attempts).toEqual([1, 2, 3, 0, 1]);
  });
});
