import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { QueryClient, QueryObserver, environmentManager } from "@tanstack/query-core";
import { USER, WORKSPACE_A } from "../core/test-helpers";
import type { ExportsClient } from "../exports";
import { exportQueries, rendersActive } from "../exports/queries";
import { liveRead } from "./live-read";
import { createProgressHub } from "./hub";
import type { ProgressSocketOptions, StreamEnd } from "./socket";
import { fakeTransport } from "./test-support";
import { createWorkspaceProgressHub } from "./workspace";

const scope = { userId: USER, workspaceId: WORKSPACE_A };
const PROJECT = "50000000-0000-4000-8000-000000000001";
const OTHER_PROJECT = "50000000-0000-4000-8000-000000000002";
const RUN = "60000000-0000-4000-8000-000000000001";
type Exports = { exports: { id: string; status: string }[] };
const rendering: Exports = { exports: [{ id: "a", status: "rendering" }] };
const ready: Exports = { exports: [{ id: "a", status: "ready" }] };

/** A render-states endpoint whose answers the test scripts, one per read. */
function renderStatesClient(answer: (read: number) => Promise<Exports>) {
  const reads = { count: 0 };
  const client = {
    projects: { ":id": { exports: { "render-states": { $get: async () => { reads.count += 1; const body = await answer(reads.count); return { json: async () => body }; } } } } },
  } as unknown as ExportsClient;
  return { client, reads };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (done: () => boolean, ms = 2_000) => {
  const end = Date.now() + ms;
  while (!done()) { if (Date.now() > end) throw new Error("timed out"); await sleep(2); }
};

/** The stream-down wait, scaled from 30 s to 30 ms; the healthy live read stays a minute, past every test here. */
const FALLBACK_MS = 30;
const delayMs = (down: boolean) => (down ? FALLBACK_MS : 60_000);

/** The publishing drawer's render-states read, as the composer mounts it. */
function drawer(queryClient: QueryClient, client: ExportsClient, down = false, projectId = PROJECT) {
  const observer = new QueryObserver(queryClient, {
    ...exportQueries.renderStates(client, scope, projectId),
    ...liveRead<Exports>({ inFlight: rendersActive, down, delayMs }),
    retry: false,
  });
  const stop = observer.subscribe(() => {});
  return { observer, stop };
}

const idleStream = (runs: ProgressSocketOptions[]) =>
  ((options: ProgressSocketOptions) => {
    runs.push(options);
    return new Promise<StreamEnd>((resolve) => options.signal.addEventListener("abort", () => resolve({ reason: "aborted" }), { once: true }));
  }) as never;

function projectHubFor(queryClient: QueryClient) {
  const runs: ProgressSocketOptions[] = [];
  // The refresh window is covered by its own tests; here a refresh follows at once.
  const hub = createProgressHub({ transport: fakeTransport(), queryClient, refreshWindowMs: 1, terminalRefreshMs: 1, runStream: idleStream(runs) });
  const leave = hub.subscribe(scope, PROJECT, {});
  runs[0]!.onStatus?.({ state: "open", attempt: 0 });
  return { stream: runs[0]!, leave };
}

function workspaceHubFor(queryClient: QueryClient) {
  const runs: ProgressSocketOptions[] = [];
  const hub = createWorkspaceProgressHub({ transport: fakeTransport(), queryClient, refreshWindowMs: 5, lingerMs: 5, runStream: idleStream(runs) });
  const leave = hub.subscribe(scope);
  runs[0]!.onStatus?.({ state: "open", attempt: 0 });
  return { stream: runs[0]!, leave };
}

const completed = (seq: number) => ({ kind: "event" as const, event: { event: "workflow.stage.updated" as const, projectId: PROJECT, workflowRunId: RUN, seq, stage: "clip_rendering" as const, status: "completed" as const, progress: 100, errorCode: null, emittedAt: "2026-12-20T00:00:00.000Z" } });

describe("render states follow the streams; the live read stays a minute apart", () => {
  // Bun has no `window`, so query-core would treat it as a server and schedule no interval timers.
  beforeAll(() => environmentManager.setIsServer(() => false));
  afterAll(() => environmentManager.setIsServer(() => typeof window === "undefined"));

  test("a completion that lands during the first read is read again once that read lands, then nothing more", async () => {
    const queryClient = new QueryClient();
    const { stream, leave } = projectHubFor(queryClient);
    let release: (body: Exports) => void = () => {};
    const first = new Promise<Exports>((resolve) => { release = resolve; });
    const { client, reads } = renderStatesClient((read) => (read === 1 ? first : Promise.resolve(ready)));
    const { observer, stop } = drawer(queryClient, client);
    await until(() => reads.count === 1);

    // The server read "rendering"; completion arrives before that answer and joins the read in flight.
    await stream.onEvent(completed(1));
    await sleep(10);
    release(rendering);
    await until(() => observer.getCurrentResult().data?.exports[0]?.status === "ready");
    expect(reads.count).toBe(2);
    await sleep(FALLBACK_MS * 3);
    expect(reads.count).toBe(2);
    stop(); leave();
  });

  test("a clip revision saved in another session reaches the drawer through the Workspace clip notice, for that Project only", async () => {
    const queryClient = new QueryClient();
    const { stream, leave } = workspaceHubFor(queryClient);
    // Clip A renders; clip B's export is ready until a teammate saves B, which drops that export from the read.
    let saved = false;
    const { client, reads } = renderStatesClient(async () => ({
      exports: saved ? [{ id: "a", status: "rendering" }] : [{ id: "a", status: "rendering" }, { id: "b", status: "ready" }],
    }));
    const { observer, stop } = drawer(queryClient, client);
    const other = renderStatesClient(async () => rendering);
    const otherDrawer = drawer(queryClient, other.client, false, OTHER_PROJECT);
    await until(() => observer.getCurrentResult().data !== undefined && other.reads.count === 1);
    // Nothing repeats while the streams are up, however long the drawer stays open.
    await sleep(FALLBACK_MS * 3);
    expect(reads.count).toBe(1);

    saved = true;
    await stream.onEvent({ kind: "notice", notice: { kind: "clip", id: PROJECT } });
    await until(() => observer.getCurrentResult().data?.exports.length === 1);
    await sleep(20);
    expect(reads.count).toBe(2);
    expect(other.reads.count).toBe(1);
    stop(); otherDrawer.stop(); leave();
  });

  test("a gap past the log's retention refetches at once", async () => {
    const queryClient = new QueryClient();
    const { stream, leave } = projectHubFor(queryClient);
    const { client, reads } = renderStatesClient(async () => rendering);
    const { observer, stop } = drawer(queryClient, client);
    await until(() => observer.getCurrentResult().data !== undefined);
    await stream.onEvent({ kind: "reset", cursor: 99 });
    await until(() => reads.count === 2, 500);
    stop(); leave();
  });

  test("only while the stream is known down does a rendering read repeat, and it stops once every format settles", async () => {
    const queryClient = new QueryClient();
    let settled = false;
    const { client, reads } = renderStatesClient(async () => (settled ? ready : rendering));
    const { observer, stop } = drawer(queryClient, client, true);
    await until(() => reads.count >= 3);
    settled = true;
    await until(() => observer.getCurrentResult().data?.exports[0]?.status === "ready");
    const after = reads.count;
    await sleep(FALLBACK_MS * 3);
    expect(reads.count).toBe(after);
    stop();
  });
});
