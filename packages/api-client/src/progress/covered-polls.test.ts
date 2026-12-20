import { describe, expect, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/query-core";
import type { ExportsClient } from "../exports";
import { exportQueries } from "../exports/queries";
import { USER, WORKSPACE_A } from "../core/test-helpers";
import { createProgressHub } from "./hub";
import type { ProgressSocketOptions, StreamEnd } from "./socket";
import { fakeTransport } from "./test-support";

const scope = { userId: USER, workspaceId: WORKSPACE_A };
const PROJECT = "50000000-0000-4000-8000-000000000001";
const RUN = "60000000-0000-4000-8000-000000000001";
const rendering = { exports: [{ id: "e1", status: "rendering" }] };

/** A render-states endpoint that counts its reads. */
function renderStatesClient() {
  const reads = { count: 0 };
  const client = {
    projects: { ":id": { exports: { "render-states": { $get: async () => { reads.count += 1; return { json: async () => rendering }; } } } } },
  } as unknown as ExportsClient;
  return { client, reads };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("a query the progress stream covers", () => {
  test("polls while a render runs only when the stream is not current", () => {
    const { client } = renderStatesClient();
    const query = { state: { data: rendering } } as never;
    const interval = (streamCurrent: boolean) =>
      (exportQueries.renderStates(client, scope, PROJECT, { streamCurrent }).refetchInterval as (query: never) => number | false)(query);
    expect(interval(true)).toBe(false);
    expect(interval(false)).toBe(2_000);
    const settled = { state: { data: { exports: [{ id: "e1", status: "ready" }] } } } as never;
    expect((exportQueries.renderStates(client, scope, PROJECT).refetchInterval as (query: never) => number | false)(settled)).toBe(false);
  });

  test("is not refetched while the stream is current, and is refetched after a gap", async () => {
    const queryClient = new QueryClient();
    const runs: ProgressSocketOptions[] = [];
    const hub = createProgressHub({
      transport: fakeTransport(),
      queryClient,
      throttleMs: 20,
      runStream: ((options: ProgressSocketOptions) => {
        runs.push(options);
        return new Promise<StreamEnd>((resolve) => options.signal.addEventListener("abort", () => resolve({ reason: "aborted" }), { once: true }));
      }) as never,
    });
    const { client, reads } = renderStatesClient();
    const observer = new QueryObserver(queryClient, { ...exportQueries.renderStates(client, scope, PROJECT, { streamCurrent: true }) });
    const stop = observer.subscribe(() => {});
    const leave = hub.subscribe(scope, PROJECT, {});
    runs[0]!.onStatus?.({ state: "open", attempt: 0 });
    await sleep(30);
    expect(reads.count).toBe(1);

    // Current and quiet: no reads at all.
    await sleep(60);
    expect(reads.count).toBe(1);

    // A render event mid-run refreshes it once, behind the throttle.
    await runs[0]!.onEvent({ kind: "event", event: { event: "workflow.stage.updated", projectId: PROJECT, workflowRunId: RUN, seq: 1, stage: "clip_rendering", status: "running", progress: 50, errorCode: null, emittedAt: "2026-12-20T00:00:00.000Z" } });
    await sleep(40);
    expect(reads.count).toBe(2);

    // A gap past the log's retention: the stream resets and the read is refetched.
    await runs[0]!.onEvent({ kind: "reset", cursor: 99 });
    await sleep(30);
    expect(reads.count).toBe(3);

    leave();
    stop();
  });
});
