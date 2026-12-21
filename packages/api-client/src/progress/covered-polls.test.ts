import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { QueryClient, QueryObserver, environmentManager } from "@tanstack/query-core";
import { ApiError } from "../core";
import { USER, WORKSPACE_A } from "../core/test-helpers";
import type { ExportsClient } from "../exports";
import { RENDER_STATE_RETRY_CAP_MS, RENDER_STATE_SAFETY_POLL_MS, exportQueries, renderStatesPollMs } from "../exports/queries";
import { createProgressHub } from "./hub";
import type { ProgressSocketOptions, StreamEnd } from "./socket";
import { fakeTransport } from "./test-support";

const scope = { userId: USER, workspaceId: WORKSPACE_A };
const PROJECT = "50000000-0000-4000-8000-000000000001";
const RUN = "60000000-0000-4000-8000-000000000001";
type Exports = { exports: { id: string; status: string }[] };
const rendering: Exports = { exports: [{ id: "a", status: "rendering" }] };
const ready: Exports = { exports: [{ id: "a", status: "ready" }] };
const unavailable = () => new ApiError({ code: "service_unavailable", message: "Down", status: 503 });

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

/** The drawer's render-states read while the stream is current, its intervals scaled from seconds to milliseconds. */
function drawer(queryClient: QueryClient, client: ExportsClient) {
  const options = exportQueries.renderStates(client, scope, PROJECT, { streamCurrent: true });
  const interval = options.refetchInterval as (query: never) => number | false;
  const observer = new QueryObserver(queryClient, {
    ...options,
    retry: false,
    refetchInterval: (query) => { const ms = interval(query as never); return ms === false ? false : ms / 1_000; },
  });
  const stop = observer.subscribe(() => {});
  return { observer, stop };
}

function hubFor(queryClient: QueryClient) {
  const runs: ProgressSocketOptions[] = [];
  const hub = createProgressHub({
    transport: fakeTransport(),
    queryClient,
    // The refresh window is covered by its own tests; here a refresh follows at once.
    refreshWindowMs: 1,
    terminalRefreshMs: 1,
    runStream: ((options: ProgressSocketOptions) => {
      runs.push(options);
      return new Promise<StreamEnd>((resolve) => options.signal.addEventListener("abort", () => resolve({ reason: "aborted" }), { once: true }));
    }) as never,
  });
  const leave = hub.subscribe(scope, PROJECT, {});
  runs[0]!.onStatus?.({ state: "open", attempt: 0 });
  return { stream: runs[0]!, leave };
}

const completed = (seq: number) => ({ kind: "event" as const, event: { event: "workflow.stage.updated" as const, projectId: PROJECT, workflowRunId: RUN, seq, stage: "clip_rendering" as const, status: "completed" as const, progress: 100, errorCode: null, emittedAt: "2026-12-20T00:00:00.000Z" } });

describe("when render states are read again", () => {
  const at = (state: Partial<Parameters<typeof renderStatesPollMs>[0]>) => ({ status: "success" as const, error: null, dataUpdatedAt: 1_000, ...state });

  test("2 s without a current stream, a 30 s safety net with one, never once all have settled", () => {
    expect(renderStatesPollMs(at({ data: rendering }), false)).toBe(2_000);
    expect(renderStatesPollMs(at({ data: rendering }), true)).toBe(RENDER_STATE_SAFETY_POLL_MS);
    expect(renderStatesPollMs(at({ data: { exports: [{ status: "queued" }] } }), true)).toBe(RENDER_STATE_SAFETY_POLL_MS);
    expect(renderStatesPollMs(at({ data: ready }), true)).toBe(false);
    expect(renderStatesPollMs(at({ data: ready }), false)).toBe(false);
  });

  test("a failed read keeps retrying with backoff and Retry-After; a refusal stops", () => {
    const failed = (error: unknown, now: number) => renderStatesPollMs(at({ status: "error", data: rendering, error }), true, now);
    expect(failed(unavailable(), 2_000)).toBe(RENDER_STATE_SAFETY_POLL_MS);
    // Backs off to the time since the last good read, capped.
    expect(failed(unavailable(), 1_000 + 90_000)).toBe(90_000);
    expect(failed(unavailable(), 1_000 + 60 * 60_000)).toBe(RENDER_STATE_RETRY_CAP_MS);
    expect(failed(new ApiError({ code: "rate_limited", message: "Wait", status: 429, retryAfterSeconds: 120 }), 2_000)).toBe(120_000);
    expect(failed(new ApiError({ code: "network_error", message: "Offline", status: 0 }), 2_000)).toBe(RENDER_STATE_SAFETY_POLL_MS);
    // A failure after everything settled is still retried: the read that failed was meant to show a change.
    expect(renderStatesPollMs(at({ status: "error", data: ready, error: unavailable() }), true, 2_000)).toBe(RENDER_STATE_SAFETY_POLL_MS);
    for (const status of [403, 404]) expect(failed(new ApiError({ code: "project_inaccessible", message: "No", status }), 2_000)).toBe(false);
  });
});

describe("a render-states read the progress stream covers", () => {
  // Bun has no `window`, so query-core would treat it as a server and schedule no interval timers.
  beforeAll(() => environmentManager.setIsServer(() => false));
  afterAll(() => environmentManager.setIsServer(() => typeof window === "undefined"));

  test("a completion that lands during the first read is caught by the safety poll, which then stops", async () => {
    const queryClient = new QueryClient();
    const { stream, leave } = hubFor(queryClient);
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

    // Everything settled: no more reads.
    await sleep(RENDER_STATE_SAFETY_POLL_MS / 1_000 * 3);
    expect(reads.count).toBe(2);
    stop(); leave();
  });

  test("a refresh that keeps failing after the event recovers without another event, then stops", async () => {
    const queryClient = new QueryClient();
    const { stream, leave } = hubFor(queryClient);
    const { client, reads } = renderStatesClient(async (read) => {
      if (read === 1) return rendering;
      if (read <= 4) throw unavailable();
      return ready;
    });
    const { observer, stop } = drawer(queryClient, client);
    await until(() => observer.getCurrentResult().data !== undefined);

    // Completion is consumed by the stream; its refresh and the next two reads fail with 503.
    await stream.onEvent(completed(1));
    await until(() => observer.getCurrentResult().data?.exports[0]?.status === "ready");
    expect(reads.count).toBe(5);

    await sleep(RENDER_STATE_SAFETY_POLL_MS / 1_000 * 3);
    expect(reads.count).toBe(5);
    stop(); leave();
  });

  test("a clip revision saved in another session, with no Project event, shows within the safety poll", async () => {
    const queryClient = new QueryClient();
    const { leave } = hubFor(queryClient);
    // Clip A renders; clip B's export is ready until a teammate saves B, which drops that export from the read.
    let saved = false;
    const { client, reads } = renderStatesClient(async () => ({
      exports: saved ? [{ id: "a", status: "rendering" }] : [{ id: "a", status: "rendering" }, { id: "b", status: "ready" }],
    }));
    const { observer, stop } = drawer(queryClient, client);
    await until(() => observer.getCurrentResult().data !== undefined);
    expect(observer.getCurrentResult().data?.exports.map((item) => item.id)).toEqual(["a", "b"]);

    saved = true;
    await until(() => observer.getCurrentResult().data?.exports.length === 1);
    expect(reads.count).toBe(2);
    stop(); leave();
  });

  test("a gap past the log's retention refetches at once", async () => {
    const queryClient = new QueryClient();
    const { stream, leave } = hubFor(queryClient);
    const { client, reads } = renderStatesClient(async () => rendering);
    const { observer, stop } = drawer(queryClient, client);
    await until(() => observer.getCurrentResult().data !== undefined);
    await stream.onEvent({ kind: "reset", cursor: 99 });
    await until(() => reads.count === 2, RENDER_STATE_SAFETY_POLL_MS / 1_000 / 2);
    stop(); leave();
  });
});
