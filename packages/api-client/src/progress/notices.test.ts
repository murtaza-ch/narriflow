import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { QueryClient, QueryObserver, environmentManager } from "@tanstack/query-core";
import { WORKSPACE_NOTICE_KINDS } from "@narriflow/validators/api/progress";
import { scopedKey } from "../core";
import { USER, WORKSPACE_A } from "../core/test-helpers";
import { EXPORT_RESOURCES } from "../exports/queries";
import { PROJECT_RESOURCES } from "../projects/queries";
import { decodeProgressMessage } from "./events";
import { DOWN_READ_MS, FOLLOW_UP_READS_MS, LIVE_READ_MS, liveRead, liveReadDelayMs, nextStreamDown } from "./live-read";
import { PUBLISHING_PROJECT_RESOURCES, PUBLISHING_WORKSPACE_RESOURCES, workspaceNoticeReads } from "./notices";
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

  test("publishing re-reads the Workspace-wide post reads and only its own Project's; finishing re-reads that Project; a clip save its render states", () => {
    const publishing = keys(workspaceNoticeReads(scope, "publishing", PROJECT));
    expect(publishing).toEqual([...PUBLISHING_WORKSPACE_RESOURCES, ...PUBLISHING_PROJECT_RESOURCES].map((resource) => scopedKey(scope, "publishing", resource)));
    expect(keys(workspaceNoticeReads(scope, "finishing", PROJECT))).toContainEqual(scopedKey(scope, "projects", PROJECT_RESOURCES.finishing, PROJECT));
    expect(keys(workspaceNoticeReads(scope, "finishing", PROJECT))).toContainEqual(scopedKey(scope, "projects", PROJECT_RESOURCES.detail, PROJECT));
    expect(keys(workspaceNoticeReads(scope, "clip", PROJECT))).toEqual([
      scopedKey(scope, "exports", EXPORT_RESOURCES.renderStates, PROJECT),
      scopedKey(scope, "exports", EXPORT_RESOURCES.current, PROJECT),
    ]);
  });

  test("a snapshot's finishing set re-reads only the small finishing read, never Project detail", () => {
    expect(keys(workspaceNoticeReads(scope, "finishing"))).toEqual([scopedKey(scope, "projects", PROJECT_RESOURCES.finishing)]);
  });

  test("no notice kind names a delivery", () => {
    expect(WORKSPACE_NOTICE_KINDS).not.toContain("webhook_test" as never);
    expect(() => decodeProgressMessage({ type: "notice", kind: "webhook_test", id: PROJECT })).toThrow();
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
    const key = scopedKey(scope, "publishing", "queue");
    const read = mounted(queryClient, key);
    await until(() => read.counter.reads === 1);
    read.stop();
    const { hub, runs } = hubFor(queryClient, 10_000);
    const leave = hub.subscribe(scope);
    await runs[0]!.onEvent({ kind: "notice", notice: { kind: "publishing", id: PROJECT } });
    leave();
    await sleep(20);
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
    expect(read.counter.reads).toBe(1);
  });

  test("every snapshot re-reads each job family, covering notices sent while disconnected, but not Project detail", async () => {
    const queryClient = new QueryClient();
    const reads = [
      mounted(queryClient, scopedKey(scope, "publishing", "queue")),
      mounted(queryClient, scopedKey(scope, "projects", PROJECT_RESOURCES.finishing, PROJECT)),
      mounted(queryClient, scopedKey(scope, "brand", "generated-jobs", { projectId: PROJECT })),
      mounted(queryClient, scopedKey(scope, "exports", EXPORT_RESOURCES.renderStates, PROJECT)),
    ];
    const detail = mounted(queryClient, scopedKey(scope, "projects", PROJECT_RESOURCES.detail, PROJECT, "clips"));
    await until(() => [...reads, detail].every((read) => read.counter.reads === 1));
    const { hub, runs } = hubFor(queryClient);
    const leave = hub.subscribe(scope);
    await runs[0]!.onEvent({ kind: "snapshot" });
    await until(() => reads.every((read) => read.counter.reads === 2));
    await sleep(20);
    // A cold Project page: the first snapshot adds no second detail read.
    expect(detail.counter.reads).toBe(1);
    for (const read of [...reads, detail]) read.stop();
    leave();
  });

  test("a publishing notice for Project A re-reads A's posts and the calendar, nothing of Project B, nothing in another domain", async () => {
    const queryClient = new QueryClient();
    const mine = mounted(queryClient, scopedKey(scope, "publishing", "project-posts", { projectId: PROJECT }));
    const theirs = mounted(queryClient, scopedKey(scope, "publishing", "project-posts", { projectId: OTHER }));
    const calendar = mounted(queryClient, scopedKey(scope, "publishing", "calendar", { month: "2026-12" }));
    const otherDomain = [
      mounted(queryClient, scopedKey(scope, "exports", EXPORT_RESOURCES.renderStates, PROJECT)),
      mounted(queryClient, scopedKey(scope, "projects", PROJECT_RESOURCES.detail, PROJECT)),
      mounted(queryClient, scopedKey(scope, "brand", "generated-jobs", { projectId: PROJECT })),
    ];
    await until(() => [mine, theirs, calendar, ...otherDomain].every((read) => read.counter.reads === 1));
    const { hub, runs } = hubFor(queryClient);
    const leave = hub.subscribe(scope);
    await runs[0]!.onEvent({ kind: "notice", notice: { kind: "publishing", id: PROJECT } });
    await until(() => mine.counter.reads === 2 && calendar.counter.reads === 2);
    // A proposal route names the Workspace: the Workspace-wide reads only.
    await runs[0]!.onEvent({ kind: "notice", notice: { kind: "publishing", id: WORKSPACE_A } });
    await until(() => calendar.counter.reads === 3);
    await sleep(20);
    expect(mine.counter.reads).toBe(2);
    expect(theirs.counter.reads).toBe(1);
    expect(otherDomain.map((read) => read.counter.reads)).toEqual([1, 1, 1]);
    for (const read of [mine, theirs, calendar, ...otherDomain]) read.stop();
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

describe("the live read", () => {
  test("a known-down channel is a failed connection that has not opened since", () => {
    expect(nextStreamDown(false, { state: "connecting", attempt: 0 })).toBe(false);
    expect(nextStreamDown(false, { state: "reconnecting", attempt: 1, retryInMs: 1, error: null })).toBe(true);
    expect(nextStreamDown(true, { state: "connecting", attempt: 1 })).toBe(true);
    expect(nextStreamDown(true, { state: "open", attempt: 1 })).toBe(false);
    expect(nextStreamDown(true, { state: "closed" })).toBe(false);
  });

  test("waits 60 to 90 s while something is in flight, 30 to 45 s when the socket is down, never otherwise or in the background", () => {
    expect(liveReadDelayMs(false, () => 0)).toBe(LIVE_READ_MS);
    expect(liveReadDelayMs(false, () => 1)).toBe(90_000);
    expect(liveReadDelayMs(true, () => 0)).toBe(DOWN_READ_MS);
    expect(liveReadDelayMs(true, () => 1)).toBe(45_000);
    for (let i = 0; i < 50; i += 1) {
      const delay = liveReadDelayMs(false);
      expect(delay).toBeGreaterThanOrEqual(60_000);
      expect(delay).toBeLessThanOrEqual(90_000);
    }
    const inFlight = (data: number | undefined) => data === 1;
    // Just read: a whole period is left.
    const at = (data: number | undefined) => ({ state: { data, dataUpdatedAt: Date.now(), errorUpdatedAt: 0 } });
    expect(liveRead<number>({ inFlight }).refetchInterval(at(1))).toBeGreaterThan(59_000);
    expect(liveRead<number>({ inFlight, down: true }).refetchInterval(at(1))).toBeLessThanOrEqual(45_000);
    expect(liveRead<number>({ inFlight }).refetchInterval(at(2))).toBe(false);
    expect(liveRead<number>({ inFlight, down: true }).refetchInterval(at(2))).toBe(false);
    expect(liveRead({ inFlight: () => true }).refetchIntervalInBackground).toBe(false);
  });

  test("follows up 2, 5, 10 and 20 s after an action, then the shared cadence", () => {
    // Each follow-up has just been read.
    const after = (elapsed: number) => liveRead({ inFlight: () => true, since: 0, now: () => elapsed, delayMs: () => 60_000 }).refetchInterval({ state: { data: undefined, dataUpdatedAt: elapsed, errorUpdatedAt: 0 } });
    expect(FOLLOW_UP_READS_MS).toEqual([2_000, 5_000, 10_000, 20_000]);
    expect(after(0)).toBe(2_000);
    expect(after(2_000)).toBe(3_000);
    expect(after(5_010)).toBe(4_990);
    expect(after(10_000)).toBe(10_000);
    expect(after(20_000)).toBe(60_000);
  });
});
