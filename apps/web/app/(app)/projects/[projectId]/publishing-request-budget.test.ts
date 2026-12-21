import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { QueryClient, QueryObserver, environmentManager } from "@tanstack/react-query";
import { CLIP_RESOURCES } from "@narriflow/api-client/clips";
import { scopedKey } from "@narriflow/api-client/core";
import {
  type ProgressMessage,
  type ProgressSocketOptions,
  type StreamEnd,
  createProgressHub,
  createWorkspaceProgressHub,
  streamDownFallback,
} from "@narriflow/api-client/progress";
import { publishingKeys } from "@narriflow/api-client/publishing";

const scope = { userId: "user_budget", workspaceId: "11111111-1111-4111-8111-111111111111" };
const PROJECT = "50000000-0000-4000-8000-000000000001";
const RUN = "60000000-0000-4000-8000-000000000001";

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
 * The Project page with one live Social Post and the campaign drawer following
 * a running operation, both streams connected. `before` mounts the two reads
 * with the cadences they had before Workspace notices (the publishing panel's
 * 5 s live-post poll, the drawer's 2 s operation poll); otherwise they carry
 * only the stream-down fallback, which stays quiet while both streams are up.
 */
function projectPage(before: boolean) {
  const queryClient = new QueryClient();
  const reads = { posts: 0, operations: 0 };
  const projectRuns: ProgressSocketOptions[] = [];
  const workspaceRuns: ProgressSocketOptions[] = [];
  const projectHub = createProgressHub({ transport: { scoped: () => ({}) } as never, queryClient, runStream: idleStream(projectRuns) });
  const workspaceHub = createWorkspaceProgressHub({ transport: { scoped: () => ({}) } as never, queryClient, runStream: idleStream(workspaceRuns) });
  const leaveProject = projectHub.subscribe(scope, PROJECT, {});
  const leaveWorkspace = workspaceHub.subscribe(scope);
  for (const run of [...projectRuns, ...workspaceRuns]) run.onStatus?.({ state: "open", attempt: 0 });
  const posts = new QueryObserver(queryClient, {
    queryKey: [...publishingKeys.projectPosts(scope, PROJECT), "active"],
    queryFn: async () => { reads.posts += 1; return [{ id: "post", status: "publishing" }]; },
    staleTime: 0,
    retry: false,
    ...(before ? { refetchInterval: 5_000 } : streamDownFallback(false)),
  });
  const operations = new QueryObserver(queryClient, {
    queryKey: scopedKey(scope, "clips", CLIP_RESOURCES.campaignOperations, PROJECT),
    queryFn: async () => { reads.operations += 1; return { operations: [{ id: "op", status: "running" }] }; },
    staleTime: 0,
    retry: false,
    ...(before ? { refetchInterval: 2_000 } : streamDownFallback(false)),
  });
  const stops = [posts.subscribe(() => {}), operations.subscribe(() => {})];
  return {
    reads,
    total: () => reads.posts + reads.operations,
    reset() { reads.posts = 0; reads.operations = 0; },
    async advance(ms: number) {
      for (let step = 0; step < ms; step += 100) {
        jest.advanceTimersByTime(100);
        await settle();
      }
    },
    workspace: (message: ProgressMessage) => workspaceRuns[0]!.onEvent(message),
    project: (message: ProgressMessage) => projectRuns[0]!.onEvent(message),
    stop() { for (const stop of stops) stop(); leaveProject(); leaveWorkspace(); },
  };
}

describe("a Project page with an active publishing post and a running campaign operation", () => {
  // Bun has no `window`, so query-core would treat it as a server and schedule no interval timers.
  beforeEach(() => { jest.useFakeTimers(); environmentManager.setIsServer(() => false); });
  afterEach(() => { jest.useRealTimers(); environmentManager.setIsServer(() => typeof window === "undefined"); });

  test("before: 42 periodic GETs a minute; after: none, and one read per notice or terminal event", async () => {
    const old = projectPage(true);
    await old.advance(1_000);
    old.reset();
    await old.advance(60_000);
    // 60 s / 5 s for the posts, 60 s / 2 s for the operation.
    expect(old.reads).toEqual({ posts: 12, operations: 30 });
    expect(old.total()).toBe(42);
    old.stop();

    const page = projectPage(false);
    await page.advance(1_000);
    page.reset();
    await page.advance(60_000);
    expect(page.total()).toBe(0);

    // A teammate's post settles: one publishing notice, one posts read inside the Workspace window.
    page.workspace({ kind: "notice", notice: { kind: "publishing", id: PROJECT } });
    await page.advance(6_000);
    expect(page.reads).toEqual({ posts: 1, operations: 0 });

    // The operation's workflow run ends: its terminal Project event re-reads the operation once.
    await page.project({ kind: "event", event: { event: "workflow.stage.updated", projectId: PROJECT, workflowRunId: RUN, seq: 1, stage: "clip_rendering", status: "completed", progress: 100, errorCode: null, emittedAt: "2026-12-22T00:00:00.000Z" } });
    await page.advance(6_000);
    expect(page.reads).toEqual({ posts: 1, operations: 1 });

    await page.advance(60_000);
    expect(page.total()).toBe(2);
    console.warn(JSON.stringify({ scenario: "publishing_and_campaign_minute", beforePerMinute: 42, afterPerMinute: 0, afterPerChange: 1 }));
    page.stop();
  });
});
