import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { QueryClient, QueryObserver, environmentManager, focusManager } from "@tanstack/react-query";
import { CLIP_RESOURCES } from "@narriflow/api-client/clips";
import { scopedKey } from "@narriflow/api-client/core";
import {
  type ProgressMessage,
  type ProgressSocketOptions,
  type StreamEnd,
  createProgressHub,
  createWorkspaceProgressHub,
  liveRead,
} from "@narriflow/api-client/progress";
import { PROJECT_RESOURCES } from "@narriflow/api-client/projects";
import { publishingKeys } from "@narriflow/api-client/publishing";
import { isLiveSocialPostSnapshot, isSocialPostInFlight, nextSocialPostDue } from "@/lib/social-post-status";
import { readTrackedPosts } from "./tracked-posts";

const scope = { userId: "user_budget", workspaceId: "11111111-1111-4111-8111-111111111111" };
const PROJECT = "50000000-0000-4000-8000-000000000001";
const OTHER = "50000000-0000-4000-8000-000000000002";
const MINUTE = 60_000;

type Post = { id: string; status: string; scheduledFor: string | null; providerProcessingStatus: string | null };
const post = (status: string, scheduledFor: string | null = null): Post => ({ id: "post", status, scheduledFor, providerProcessingStatus: null });

/** Lets every settled promise run; timers stay fake. */
async function settle() {
  for (let round = 0; round < 6; round += 1) await new Promise((resolve) => setImmediate(resolve));
}

const idleStream = (sink: ProgressSocketOptions[]) =>
  ((options: ProgressSocketOptions) => {
    sink.push(options);
    return new Promise<StreamEnd>((resolve) => options.signal.addEventListener("abort", () => resolve({ reason: "aborted" }), { once: true }));
  }) as never;

/**
 * The Project page with its Social Posts and the campaign drawer following an
 * operation, both streams connected (or `down`). `before` mounts the two reads
 * with their cadences before Workspace notices (5 s and 2 s); otherwise each
 * carries the shared live read with the predicate its screen uses.
 */
function projectPage({ posts, operation, before = false, down = false }: { posts: Post[]; operation: "running" | "completed"; before?: boolean; down?: boolean }) {
  const queryClient = new QueryClient();
  const server = { posts, operation };
  const reads = { posts: 0, operations: 0, detail: 0 };
  const projectRuns: ProgressSocketOptions[] = [];
  const workspaceRuns: ProgressSocketOptions[] = [];
  const projectHub = createProgressHub({ transport: { scoped: () => ({}) } as never, queryClient, runStream: idleStream(projectRuns) });
  const workspaceHub = createWorkspaceProgressHub({ transport: { scoped: () => ({}) } as never, queryClient, runStream: idleStream(workspaceRuns) });
  const leaveProject = projectHub.subscribe(scope, PROJECT, {});
  const leaveWorkspace = workspaceHub.subscribe(scope);
  for (const run of [...projectRuns, ...workspaceRuns]) run.onStatus?.({ state: "open", attempt: 0 });
  const postOptions = () => ({
    queryKey: [...publishingKeys.projectPosts(scope, PROJECT), "active"],
    // The provider's read: discovery, then the tracked posts it did not return; each GET counts.
    queryFn: () =>
      readTrackedPosts((postsObserver?.getCurrentResult().data ?? server.posts).filter((each) => isLiveSocialPostSnapshot(each)).map((each) => each.id), async (ids) => {
        reads.posts += 1;
        return ids.length ? server.posts.filter((each) => ids.includes(each.id)) : server.posts.filter((each) => isLiveSocialPostSnapshot(each) && each.status !== "posted");
      }),
    staleTime: 0,
    retry: false,
    ...(before ? { refetchInterval: 5_000 } : liveRead<Post[]>({ inFlight: (data) => (data ?? []).some((each) => isSocialPostInFlight(each)), down })),
  });
  let postsObserver: QueryObserver<Post[]> | undefined;
  postsObserver = new QueryObserver(queryClient, postOptions());
  const operations = new QueryObserver(queryClient, {
    queryKey: scopedKey(scope, "clips", CLIP_RESOURCES.campaignOperations, PROJECT),
    queryFn: async () => { reads.operations += 1; return { operations: [{ id: "op", status: server.operation }] }; },
    staleTime: 0,
    retry: false,
    ...(before ? { refetchInterval: 2_000 } : liveRead<{ operations: { status: string }[] }>({ inFlight: (data) => data?.operations.some((op) => op.status === "running") ?? false, down })),
  });
  const detail = new QueryObserver(queryClient, {
    queryKey: scopedKey(scope, "projects", PROJECT_RESOURCES.detail, PROJECT),
    queryFn: async () => { reads.detail += 1; return { id: PROJECT }; },
    staleTime: 0,
    retry: false,
  });
  const stops = [postsObserver.subscribe(() => {}), operations.subscribe(() => {}), detail.subscribe(() => {})];
  return {
    server,
    reads,
    postsObserver,
    /** The page re-renders (for example at a post's due time), which re-evaluates the cadence. */
    rerender: () => postsObserver!.setOptions(postOptions()),
    total: () => reads.posts + reads.operations,
    reset() { reads.posts = 0; reads.operations = 0; reads.detail = 0; },
    async advance(ms: number, each?: (elapsed: number) => void) {
      for (let step = 0; step < ms; step += 100) {
        each?.(step);
        jest.advanceTimersByTime(100);
        await settle();
      }
    },
    workspace: (message: ProgressMessage) => workspaceRuns[0]!.onEvent(message),
    stop() { for (const stop of stops) stop(); leaveProject(); leaveWorkspace(); },
  };
}

/** The most reads any one minute of `times` holds. */
function busiestMinute(times: number[]): number {
  return Math.max(0, ...times.map((start) => times.filter((at) => at >= start && at < start + MINUTE).length));
}

describe("the Project page with a live post and a running operation", () => {
  // Bun has no `window`, so query-core would treat it as a server and schedule no interval timers.
  beforeEach(() => { jest.useFakeTimers(); environmentManager.setIsServer(() => false); focusManager.setFocused(true); });
  afterEach(() => { jest.useRealTimers(); environmentManager.setIsServer(() => typeof window === "undefined"); focusManager.setFocused(undefined); });

  test("before: 42 periodic GETs a minute; after: at most 2 a minute in flight, plus one read per notice window", async () => {
    const old = projectPage({ posts: [post("publishing")], operation: "running", before: true });
    await old.advance(1_000);
    old.reset();
    await old.advance(MINUTE);
    expect(old.reads).toEqual({ posts: 12, operations: 30, detail: 0 });
    old.stop();

    const page = projectPage({ posts: [post("publishing")], operation: "running" });
    await page.advance(1_000);
    page.reset();
    const times: number[] = [];
    let seen = 0;
    await page.advance(10 * MINUTE, (elapsed) => { while (seen < page.total()) { times.push(elapsed); seen += 1; } });
    // Each in-flight read repeats every 60–90 s: never more than 2 in any minute, at least 6 each in ten.
    expect(busiestMinute(times)).toBeLessThanOrEqual(2);
    expect(page.reads.posts).toBeGreaterThanOrEqual(6);
    expect(page.reads.operations).toBeGreaterThanOrEqual(6);

    // A teammate's post settles: one publishing notice, one posts read inside the 5 s Workspace window.
    page.reset();
    page.workspace({ kind: "notice", notice: { kind: "publishing", id: PROJECT } });
    page.workspace({ kind: "notice", notice: { kind: "publishing", id: PROJECT } });
    await page.advance(5_500);
    expect(page.reads.posts).toBeLessThanOrEqual(2);
    expect(page.reads.posts).toBeGreaterThanOrEqual(1);
    console.warn(JSON.stringify({ scenario: "project_page_in_flight", beforePerMinute: 42, afterBusiestMinute: busiestMinute(times) }));
    page.stop();
  });

  test("nothing in flight, including a post scheduled for later: 0 GETs, until the due time passes", async () => {
    const due = Date.now() + 10 * MINUTE;
    const page = projectPage({ posts: [post("scheduled", new Date(due).toISOString())], operation: "completed" });
    await page.advance(1_000);
    page.reset();
    await page.advance(9 * MINUTE);
    expect(page.total()).toBe(0);
    // The page's one timeout at the earliest due time re-renders it; the post is now in flight.
    expect(nextSocialPostDue(page.server.posts, Date.now())).toBe(due);
    await page.advance(due - Date.now());
    page.rerender();
    await page.advance(2 * MINUTE);
    expect(page.reads.posts).toBeGreaterThanOrEqual(1);
    expect(page.reads.posts).toBeLessThanOrEqual(2);
    page.stop();
  });

  test("a hidden tab reads nothing", async () => {
    const page = projectPage({ posts: [post("publishing")], operation: "running" });
    await page.advance(1_000);
    page.reset();
    focusManager.setFocused(false);
    await page.advance(10 * MINUTE);
    expect(page.total()).toBe(0);
    page.stop();
  });

  test("with the socket down, each in-flight read repeats at most twice a minute; nothing else reads", async () => {
    const page = projectPage({ posts: [post("publishing")], operation: "running", down: true });
    await page.advance(1_000);
    page.reset();
    const times: number[] = [];
    let seen = 0;
    await page.advance(10 * MINUTE, (elapsed) => { while (seen < page.reads.posts) { times.push(elapsed); seen += 1; } });
    expect(busiestMinute(times)).toBeLessThanOrEqual(2);
    expect(page.reads.posts).toBeGreaterThanOrEqual(13);
    page.stop();

    const idle = projectPage({ posts: [post("posted")], operation: "completed", down: true });
    await idle.advance(1_000);
    idle.reset();
    await idle.advance(10 * MINUTE);
    expect(idle.total()).toBe(0);
    idle.stop();
  });

  test("a lost notice shows within 90 s", async () => {
    const page = projectPage({ posts: [post("publishing")], operation: "completed" });
    await page.advance(1_000);
    // The post settles; its notice never arrives.
    page.server.posts = [post("posted")];
    let shownAfter: number | null = null;
    await page.advance(2 * MINUTE, (elapsed) => {
      if (shownAfter === null && page.postsObserver.getCurrentResult().data?.[0]?.status === "posted") shownAfter = elapsed;
    });
    expect(shownAfter).not.toBeNull();
    expect(shownAfter!).toBeLessThanOrEqual(90_000);
    // Settled: nothing more reads.
    page.reset();
    await page.advance(5 * MINUTE);
    expect(page.total()).toBe(0);
    page.stop();
  });

  test("a cold Project page reads its detail once, whatever the first snapshot and stream opens bring", async () => {
    const page = projectPage({ posts: [], operation: "completed" });
    await page.advance(1_000);
    await page.workspace({ kind: "snapshot" });
    await page.advance(6_000);
    expect(page.reads.detail).toBe(1);
    page.stop();
  });

  test("a notice for another Project re-reads nothing of this one", async () => {
    const page = projectPage({ posts: [post("posted")], operation: "completed" });
    await page.advance(1_000);
    page.reset();
    for (const kind of ["publishing", "clip", "finishing", "generated_media"] as const) await page.workspace({ kind: "notice", notice: { kind, id: OTHER } });
    await page.advance(6_000);
    expect(page.reads).toEqual({ posts: 0, operations: 0, detail: 0 });
    page.stop();
  });
});

describe("calendar", () => {
  beforeEach(() => { jest.useFakeTimers(); environmentManager.setIsServer(() => false); focusManager.setFocused(true); });
  afterEach(() => { jest.useRealTimers(); environmentManager.setIsServer(() => typeof window === "undefined"); focusManager.setFocused(undefined); });

  /** The calendar's month read, with the predicate `calendar-screen.tsx` gives it. */
  function calendar(posts: Post[]) {
    const queryClient = new QueryClient();
    const reads = { count: 0 };
    const observer = new QueryObserver(queryClient, {
      queryKey: scopedKey(scope, "publishing", "calendar", { month: "2026-12" }),
      queryFn: async () => { reads.count += 1; return { posts }; },
      staleTime: 0,
      retry: false,
      ...liveRead<{ posts: Post[] }>({ inFlight: (data) => data?.posts.some((each) => isSocialPostInFlight(each)) ?? false }),
    });
    return { reads, stop: observer.subscribe(() => {}) };
  }

  test("0 GETs with nothing in flight; at most 1 a minute while a post publishes", async () => {
    const later = new Date(Date.now() + 24 * 60 * MINUTE).toISOString();
    const quiet = calendar([post("scheduled", later), post("posted"), post("failed")]);
    for (let step = 0; step < 10 * MINUTE; step += 100) { jest.advanceTimersByTime(100); await settle(); }
    expect(quiet.reads.count).toBe(1);
    quiet.stop();

    const busy = calendar([post("publishing")]);
    for (let step = 0; step < 10 * MINUTE; step += 100) { jest.advanceTimersByTime(100); await settle(); }
    // The first read, then one every 60–90 s: 7 to 10 more in ten minutes.
    expect(busy.reads.count - 1).toBeLessThanOrEqual(10);
    expect(busy.reads.count - 1).toBeGreaterThanOrEqual(6);
    busy.stop();
  });
});
