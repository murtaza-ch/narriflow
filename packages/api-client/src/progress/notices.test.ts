import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { QueryClient, QueryObserver, environmentManager } from "@tanstack/query-core";
import { WORKSPACE_NOTICE_KINDS } from "@narriflow/validators/api/progress";
import { scopedKey } from "../core";
import { USER, WORKSPACE_A } from "../core/test-helpers";
import { EXPORT_RESOURCES } from "../exports/queries";
import { PROJECT_RESOURCES } from "../projects/queries";
import { decodeProgressMessage } from "./events";
import { PROGRESS_FALLBACK_POLL_MS, nextStreamDown, progressFallbackDelayMs, streamDownFallback } from "./fallback";
import { PUBLISHING_POST_RESOURCES, workspaceNoticeReads } from "./notices";
import type { ProgressSocketOptions, StreamEnd } from "./socket";
import { fakeTransport } from "./test-support";
import { createWorkspaceProgressHub } from "./workspace";

const scope = { userId: USER, workspaceId: WORKSPACE_A };
const PROJECT = "50000000-0000-4000-8000-000000000001";
const OTHER = "50000000-0000-4000-8000-000000000002";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (done: () => boolean, ms = 2_000) => {
  const end = Date.now() + ms;
  while (!done()) { if (Date.now() > end) throw new Error("timed out"); await sleep(2); }
};

/** One mounted read under `key`, counting reads; `hold` keeps the next answer until released. */
function mounted(queryClient: QueryClient, key: readonly unknown[], holdFirst = false) {
  const counter = { reads: 0, release: null as (() => void) | null };
  const observer = new QueryObserver(queryClient, {
    queryKey: key as unknown[],
    queryFn: async () => {
      counter.reads += 1;
      const read = counter.reads;
      if (holdFirst && read === 1) await new Promise<void>((resolve) => { counter.release = resolve; });
      return { read };
    },
    retry: false,
  });
  return { counter, observer, stop: observer.subscribe(() => {}) };
}

function hubFor(queryClient: QueryClient, refreshWindowMs = 5) {
  const runs: ProgressSocketOptions[] = [];
  const hub = createWorkspaceProgressHub({
    transport: fakeTransport(), queryClient, refreshWindowMs, lingerMs: 1,
    runStream: ((options: ProgressSocketOptions) => {
      runs.push(options);
      return new Promise<StreamEnd>((resolve) => options.signal.addEventListener("abort", () => resolve({ reason: "aborted" }), { once: true }));
    }) as never,
  });
  return { hub, runs };
}

describe("what a Workspace notice re-reads", () => {
  const keys = (filters: ReturnType<typeof workspaceNoticeReads>) => filters.map((filter) => filter.queryKey);

  test("a moved or deleted Project re-reads Home, the explorer and the Exports page", () => {
    const read = keys(workspaceNoticeReads(scope, "project", PROJECT));
    expect(read).toContainEqual(scopedKey(scope, "projects", PROJECT_RESOURCES.home));
    expect(read).toContainEqual(scopedKey(scope, "exports", EXPORT_RESOURCES.workspaceList));
  });

  test("publishing re-reads every Social Post read; finishing re-reads that Project; a clip save its render states", () => {
    expect(keys(workspaceNoticeReads(scope, "publishing", PROJECT))).toEqual(PUBLISHING_POST_RESOURCES.map((resource) => scopedKey(scope, "publishing", resource)));
    expect(keys(workspaceNoticeReads(scope, "finishing", PROJECT))).toContainEqual(scopedKey(scope, "projects", PROJECT_RESOURCES.finishing, PROJECT));
    expect(keys(workspaceNoticeReads(scope, "finishing", PROJECT))).toContainEqual(scopedKey(scope, "projects", PROJECT_RESOURCES.detail, PROJECT));
    expect(keys(workspaceNoticeReads(scope, "clip", PROJECT))).toEqual([
      scopedKey(scope, "exports", EXPORT_RESOURCES.renderStates, PROJECT),
      scopedKey(scope, "exports", EXPORT_RESOURCES.current, PROJECT),
    ]);
  });

  test("every kind has reads, with and without an id", () => {
    for (const kind of WORKSPACE_NOTICE_KINDS) {
      expect(workspaceNoticeReads(scope, kind, PROJECT).length).toBeGreaterThan(0);
      expect(workspaceNoticeReads(scope, kind).length).toBeGreaterThan(0);
    }
  });

  test("the wire frame decodes to a notice; a malformed one is a protocol fault", () => {
    expect(decodeProgressMessage({ type: "notice", kind: "clip", id: PROJECT })).toEqual({ kind: "notice", notice: { kind: "clip", id: PROJECT } });
    expect(() => decodeProgressMessage({ type: "notice", kind: "clips", id: PROJECT })).toThrow();
  });
});

describe("the Workspace hub and notices", () => {
  // Bun has no `window`, so query-core would treat it as a server and schedule no interval timers.
  beforeAll(() => environmentManager.setIsServer(() => false));
  afterAll(() => environmentManager.setIsServer(() => typeof window === "undefined"));

  test("a notice re-reads its Project's reads once inside the window, and leaves other Projects alone", async () => {
    const queryClient = new QueryClient();
    const mine = mounted(queryClient, scopedKey(scope, "exports", EXPORT_RESOURCES.renderStates, PROJECT));
    const theirs = mounted(queryClient, scopedKey(scope, "exports", EXPORT_RESOURCES.renderStates, OTHER));
    await until(() => mine.counter.reads === 1 && theirs.counter.reads === 1);
    const { hub, runs } = hubFor(queryClient);
    const leave = hub.subscribe(scope);
    // Three saves of the same Project inside one window: one read.
    for (let i = 0; i < 3; i += 1) await runs[0]!.onEvent({ kind: "notice", notice: { kind: "clip", id: PROJECT } });
    await until(() => mine.counter.reads === 2);
    await sleep(30);
    expect(mine.counter.reads).toBe(2);
    expect(theirs.counter.reads).toBe(1);
    mine.stop(); theirs.stop(); leave();
  });

  test("a notice during a first read in flight reads again once that read lands", async () => {
    const queryClient = new QueryClient();
    const key = scopedKey(scope, "publishing", "calendar", { month: "2026-12" });
    const read = mounted(queryClient, key, true);
    await until(() => read.counter.release !== null);
    const { hub, runs } = hubFor(queryClient);
    const leave = hub.subscribe(scope);
    await runs[0]!.onEvent({ kind: "notice", notice: { kind: "publishing", id: PROJECT } });
    await sleep(20);
    // The notice joined the read in flight instead of cancelling it.
    expect(read.counter.reads).toBe(1);
    read.counter.release!();
    await until(() => read.counter.reads === 2);
    expect(read.observer.getCurrentResult().data).toEqual({ read: 2 });
    read.stop(); leave();
  });

  test("a connection that closes with a notice owed marks its reads stale without reading", async () => {
    const queryClient = new QueryClient();
    const key = scopedKey(scope, "developer", "webhook-test", { deliveryId: PROJECT });
    const read = mounted(queryClient, key);
    await until(() => read.counter.reads === 1);
    read.stop();
    const { hub, runs } = hubFor(queryClient, 10_000);
    const leave = hub.subscribe(scope);
    await runs[0]!.onEvent({ kind: "notice", notice: { kind: "webhook_test", id: PROJECT } });
    leave();
    await sleep(20);
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
    expect(read.counter.reads).toBe(1);
  });

  test("every snapshot re-reads each job family, covering notices sent while disconnected", async () => {
    const queryClient = new QueryClient();
    const reads = [
      mounted(queryClient, scopedKey(scope, "publishing", "queue")),
      mounted(queryClient, scopedKey(scope, "projects", PROJECT_RESOURCES.detail, PROJECT, "clips")),
      mounted(queryClient, scopedKey(scope, "brand", "generated-jobs", { projectId: PROJECT })),
      mounted(queryClient, scopedKey(scope, "developer", "webhook-test", { deliveryId: PROJECT })),
      mounted(queryClient, scopedKey(scope, "exports", EXPORT_RESOURCES.renderStates, PROJECT)),
    ];
    await until(() => reads.every((read) => read.counter.reads === 1));
    const { hub, runs } = hubFor(queryClient);
    const leave = hub.subscribe(scope);
    await runs[0]!.onEvent({ kind: "snapshot" });
    await until(() => reads.every((read) => read.counter.reads === 2));
    for (const read of reads) read.stop();
    leave();
  });

  test("subscribers hear when the connection is known down: not while connecting, yes once one fails, no once it opens or ends", async () => {
    const queryClient = new QueryClient();
    const { hub, runs } = hubFor(queryClient);
    const heard: boolean[] = [];
    const leave = hub.subscribe(scope, (down) => heard.push(down));
    const status = runs[0]!.onStatus!;
    status({ state: "connecting", attempt: 0 });
    status({ state: "reconnecting", attempt: 1, retryInMs: 1_000, error: null });
    status({ state: "connecting", attempt: 1 });
    status({ state: "open", attempt: 1 });
    status({ state: "reconnecting", attempt: 2, retryInMs: 1_000, error: null });
    // Access ended: the connection is dropped, which is not down (no fallback reads against it).
    await runs[0]!.onEvent({ kind: "revoked", control: { reason: "workspace_inaccessible" } } as never);
    expect(heard).toEqual([false, true, false, true, false]);
    leave();
  });
});

describe("the stream-down fallback", () => {
  test("a known-down channel is a failed connection that has not opened since", () => {
    expect(nextStreamDown(false, { state: "connecting", attempt: 0 })).toBe(false);
    expect(nextStreamDown(false, { state: "reconnecting", attempt: 1, retryInMs: 1, error: null })).toBe(true);
    expect(nextStreamDown(true, { state: "connecting", attempt: 1 })).toBe(true);
    expect(nextStreamDown(true, { state: "open", attempt: 1 })).toBe(false);
    expect(nextStreamDown(true, { state: "closed" })).toBe(false);
  });

  test("waits 30 to 45 s, jittered, only while down and the read is active, never in the background", () => {
    expect(progressFallbackDelayMs(() => 0)).toBe(PROGRESS_FALLBACK_POLL_MS);
    expect(progressFallbackDelayMs(() => 1)).toBe(45_000);
    for (let i = 0; i < 50; i += 1) {
      const delay = progressFallbackDelayMs();
      expect(delay).toBeGreaterThanOrEqual(30_000);
      expect(delay).toBeLessThanOrEqual(45_000);
    }
    const active = (data: number | undefined) => data === 1;
    const at = (data: number | undefined) => ({ state: { data } });
    expect(streamDownFallback<number>(true, active).refetchInterval(at(1))).toBeGreaterThanOrEqual(30_000);
    expect(streamDownFallback<number>(true, active).refetchInterval(at(2))).toBe(false);
    expect(streamDownFallback<number>(false, active).refetchInterval(at(1))).toBe(false);
    expect(streamDownFallback(true).refetchIntervalInBackground).toBe(false);
  });
});
