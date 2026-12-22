import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { InfiniteQueryObserver, type QueryClient, QueryObserver, type QueryObserverOptions, environmentManager, focusManager } from "@tanstack/query-core";
import type { WorkflowStageUpdatedEvent } from "@narriflow/validators/api/progress";
import { generatedJobsFollowQuery } from "../brand/queries";
import { createApiQueryClient, scopedKey } from "../core";
import type { ExportsClient } from "../exports";
import { exportQueries } from "../exports/queries";
import type { ProjectsClient } from "../projects";
import { projectQueries } from "../projects/queries";
import type { ProgressMessage } from "./events";
import { liveRead } from "./live-read";
import type { ProgressSocketOptions, StreamEnd } from "./socket";
import { fakeTransport } from "./test-support";
import { createWorkspaceProgressHub } from "./workspace";

const scope = { userId: "user_1", workspaceId: "ws_1" };
const PROJECT = "50000000-0000-4000-8000-000000000001";
const EXPORT = "80000000-0000-4000-8000-000000000001";
const CLIP = "70000000-0000-4000-8000-000000000001";
const MINUTE = 60_000;

/** Lets every settled promise run; timers stay fake. */
async function settle() {
  for (let round = 0; round < 6; round += 1) await new Promise((resolve) => setImmediate(resolve));
}
async function advance(ms: number, each?: (elapsed: number) => void | Promise<void>) {
  for (let step = 0; step < ms; step += 250) {
    await each?.(step);
    jest.advanceTimersByTime(250);
    await settle();
  }
}

const patch = (seq: number, over: Partial<WorkflowStageUpdatedEvent> = {}): ProgressMessage =>
  ({ kind: "patch", event: { event: "workflow.stage.updated", projectId: PROJECT, workflowRunId: "60000000-0000-4000-8000-000000000001", seq, stage: "clip_rendering", status: "completed", progress: 100, errorCode: null, emittedAt: "2026-12-22T00:00:00.000Z", ...over } });

/**
 * The app's own query client with a Workspace's screens mounted on it as they
 * mount them, counting GETs by read, and their shared Workspace socket.
 */
function tab({ active = true, thumbnailExpiresInMs = null, pages = 1 }: { active?: boolean; thumbnailExpiresInMs?: number | null; pages?: number } = {}) {
  const queryClient: QueryClient = createApiQueryClient();
  // What QueryClientProvider does: the client starts listening for focus.
  queryClient.mount();
  const reads: Record<string, number> = {};
  const held = new Map<string, Promise<void>>();
  const answer = <T>(read: string, body: () => T) => async () => {
    reads[read] = (reads[read] ?? 0) + 1;
    await held.get(read);
    return { json: async () => body() };
  };
  const card = () => ({
    id: PROJECT, seq: 0, clipCount: 3, progress: { status: active ? "processing" : "ready", label: "", active },
    thumbnail: thumbnailExpiresInMs === null ? null : { url: "u", expiresAt: new Date(Date.now() + thumbnailExpiresInMs).toISOString() },
  });
  const projects = {
    home: { $get: answer("home", () => ({ items: [card()] })) },
    projects: {
      $get: ({ query }: { query: { cursor?: string } }) => {
        const page = Number(query.cursor ?? 1);
        return answer(`list page ${page}`, () => ({ items: [card()], nextCursor: page < pages ? String(page + 1) : null, totalCount: pages, statusCounts: {} }))();
      },
      ":id": { finishing: { $get: answer("finishing", () => ({ runs: [] })) }, detail: { $get: answer("detail", () => ({ snapshot: { project: null } })) } },
    },
  } as unknown as ProjectsClient;
  const exports = {
    workspace: { exports: { $get: answer("exports", () => ({ items: [], nextCursor: null })) }, "export-projects": { $get: answer("export projects", () => ({ projects: [] })) } },
    projects: { ":id": { exports: { "render-states": { $get: answer("render states", () => ({ exports: [] })) } } } },
  } as unknown as ExportsClient;

  const runs: ProgressSocketOptions[] = [];
  const hub = createWorkspaceProgressHub({
    transport: fakeTransport(), queryClient,
    runStream: ((options: ProgressSocketOptions) => {
      runs.push(options);
      return new Promise<StreamEnd>((resolve) => options.signal.addEventListener("abort", () => resolve({ reason: "aborted" }), { once: true }));
    }) as never,
  });
  let down = false;
  const homeOptions = () => projectQueries.home(projects, scope, { down });
  const listOptions = () => projectQueries.list(projects, scope, {}, { down });
  const home = new QueryObserver(queryClient, homeOptions());
  const list = new InfiniteQueryObserver(queryClient, listOptions());
  const stops: Array<() => void> = [];
  return {
    queryClient, reads, list,
    mountLists() { stops.push(home.subscribe(() => {}), list.subscribe(() => {})); },
    /** Every kind of read a patch, a notice or a snapshot can name. */
    mountJobs() {
      // Its panel already holds its jobs, so mounting it reads nothing.
      reads["generated jobs"] = 0;
      const others = [
        exportQueries.workspaceList(exports, scope, {}),
        exportQueries.workspaceProjects(exports, scope),
        exportQueries.renderStates(exports, scope, PROJECT),
        projectQueries.finishing(projects, scope, PROJECT),
        generatedJobsFollowQuery(scope, PROJECT, CLIP, answer("generated jobs", () => null), { active: true, down: false }),
        ...["calendar", "queue"].map((resource) => ({ queryKey: scopedKey(scope, "publishing", resource, {}), queryFn: async () => (await answer(resource, () => ({ posts: [] }))()).json() })),
      ];
      for (const options of others) stops.push(new QueryObserver(queryClient, options as unknown as QueryObserverOptions).subscribe(() => {}));
    },
    /** The screens subscribe and pass what they hear to their reads, as `useWorkspaceProgress` does. */
    join() {
      stops.push(hub.subscribe(scope, (value) => { down = value; home.setOptions(homeOptions()); list.setOptions(listOptions()); }));
      runs[0]!.onStatus?.({ state: "open", attempt: 0 });
    },
    push: (message: ProgressMessage) => runs[0]!.onEvent(message),
    /** Every screen renders again with fresh options, as React does. */
    rerender() { home.setOptions(homeOptions()); list.setOptions(listOptions()); },
    status: (state: "open" | "reconnecting") => runs[0]!.onStatus?.(state === "open" ? { state, attempt: 0 } : { state, attempt: 1, retryInMs: 1_000, error: null }),
    hold(read: string) {
      let release!: () => void;
      held.set(read, new Promise((resolve) => { release = resolve; }));
      return () => { held.delete(read); release(); };
    },
    total: () => Object.values(reads).reduce((sum, count) => sum + count, 0),
    reset() { for (const read of Object.keys(reads)) reads[read] = 0; },
    stop() { for (const stop of stops) stop(); queryClient.unmount(); queryClient.clear(); },
  };
}

beforeEach(() => {
  jest.useFakeTimers();
  // Bun has no `window`, so query-core would treat it as a server and schedule no interval timers.
  environmentManager.setIsServer(() => false);
  focusManager.setFocused(true);
});
afterEach(() => {
  jest.useRealTimers();
  environmentManager.setIsServer(() => typeof window === "undefined");
  focusManager.setFocused(undefined);
});

describe("a hidden tab of a busy Workspace", () => {
  const busy = async (page: ReturnType<typeof tab>, step: number) => {
    const seq = step / 250 + 1;
    await page.push(patch(seq, { projectId: `50000000-0000-4000-8000-${String(seq).padStart(12, "0")}`, changes: [{ kind: "export", id: EXPORT, clipId: CLIP, status: "completed" }] }));
    for (const kind of ["publishing", "finishing", "generated_media", "clip", "project"] as const) await page.push({ kind: "notice", notice: { kind, id: PROJECT } });
  };
  const mounted = async () => {
    const page = tab();
    page.mountLists();
    page.mountJobs();
    page.join();
    await advance(1_000);
    page.reset();
    return page;
  };
  const once = { home: 1, "list page 1": 1, exports: 1, "export projects": 1, "render states": 1, finishing: 1, "generated jobs": 1, calendar: 1, queue: 1 };
  const none = Object.fromEntries(Object.keys(once).map((read) => [read, 0]));

  test("makes 0 GETs over 5 minutes of patches and notices, then each mounted read once on return", async () => {
    const page = await mounted();
    focusManager.setFocused(false);
    await advance(5 * MINUTE, (step) => busy(page, step));
    expect(page.reads).toEqual(none);
    // The return falls inside what would be a refresh window of the last change.
    focusManager.setFocused(true);
    await advance(20_000);
    expect(page.reads).toEqual(once);
    // Visible again, a change reads as before.
    await page.push({ kind: "notice", notice: { kind: "clip", id: PROJECT } });
    await advance(6_000);
    expect(page.reads).toEqual({ ...once, "render states": 2 });
    page.stop();
  });

  test("a socket that reopens while hidden reads its snapshot on return, once", async () => {
    const page = await mounted();
    focusManager.setFocused(false);
    for (let open = 0; open < 3; open += 1) { await page.push({ kind: "snapshot" }); await advance(1_000); }
    expect(page.reads).toEqual(none);
    focusManager.setFocused(true);
    await advance(20_000);
    expect(page.reads).toEqual(once);
    page.stop();
  });

  // Home stays fresh for 30 s, longer than these tabs are hidden: only a mark brings it back on return.
  test("a change owed before the tab hid is read on return, not while hidden", async () => {
    const page = await mounted();
    await page.push({ kind: "notice", notice: { kind: "project", id: PROJECT } });
    await advance(1_000);
    focusManager.setFocused(false);
    await advance(10_000);
    expect(page.reads).toEqual(none);
    focusManager.setFocused(true);
    await advance(20_000);
    // Reads past their own freshness come along; none is made twice.
    expect(page.reads.home).toBe(1);
    expect(Math.max(...Object.values(page.reads))).toBe(1);
    page.stop();
  });

  test("changes during a read still in flight when the tab hid: it is read once more, on return, however many there were", async () => {
    const page = await mounted();
    const release = page.hold("home");
    void page.queryClient.refetchQueries({ queryKey: scopedKey(scope, "projects", "home") });
    await settle();
    focusManager.setFocused(false);
    for (let i = 0; i < 20; i += 1) await page.push({ kind: "notice", notice: { kind: "project", id: PROJECT } });
    release();
    await advance(10_000);
    expect(page.reads.home).toBe(1);
    focusManager.setFocused(true);
    await advance(10_000);
    expect(page.reads.home).toBe(2);
    page.stop();
  });

  test("the tab returns while that read is still in flight: one more read covers every change", async () => {
    const page = await mounted();
    const release = page.hold("render states");
    void page.queryClient.refetchQueries({ queryKey: scopedKey(scope, "exports", "render-states", PROJECT) });
    await settle();
    focusManager.setFocused(false);
    for (let i = 0; i < 20; i += 1) await page.push({ kind: "notice", notice: { kind: "clip", id: PROJECT } });
    focusManager.setFocused(true);
    await advance(1_000);
    release();
    await advance(10_000);
    expect(page.reads["render states"]).toBe(2);
    page.stop();
  });
});

describe("Home and the explorer while the Workspace socket is down", () => {
  /** Ten minutes on both pages; the GET times of each read. */
  async function tenMinutes(page: ReturnType<typeof tab>) {
    const times: Record<string, number[]> = {};
    await advance(10 * MINUTE, (elapsed) => {
      for (const [read, count] of Object.entries(page.reads)) {
        const seen = times[read] ?? [];
        while (seen.length < count) seen.push(elapsed);
        times[read] = seen;
      }
    });
    return times;
  }
  const busiestMinute = (times: number[]) => Math.max(0, ...times.map((start) => times.filter((at) => at >= start && at < start + MINUTE).length));
  async function opened(options: Parameters<typeof tab>[0]) {
    const page = tab(options);
    page.mountLists();
    page.join();
    await advance(1_000);
    for (let loaded = 1; loaded < (options?.pages ?? 1); loaded += 1) { void page.list.fetchNextPage(); await advance(250); }
    page.reset();
    return page;
  }

  test("an active card is read every 30 to 45 s: at most 2 GETs a minute per list; an explorer's three pages share one timer", async () => {
    const page = await opened({ pages: 3 });
    page.status("reconnecting");
    const times = await tenMinutes(page);
    for (const read of ["home", "list page 1", "list page 2", "list page 3"]) {
      expect(busiestMinute(times[read]!)).toBeLessThanOrEqual(2);
      expect(times[read]!.length).toBeGreaterThanOrEqual(13);
      expect(times[read]!.length).toBeLessThanOrEqual(20);
    }
    // One refetch reads the loaded pages in order.
    expect(times["list page 2"]).toEqual(times["list page 1"]!);
    expect(times["list page 3"]).toEqual(times["list page 1"]!);
    // The socket opens again: the timer ends.
    page.status("open");
    page.reset();
    await advance(10 * MINUTE);
    expect(page.total()).toBe(0);
    page.stop();
  });

  test("0 GETs with the socket healthy, with nothing active, or hidden", async () => {
    const healthy = await opened({});
    await advance(10 * MINUTE);
    expect(healthy.total()).toBe(0);
    healthy.stop();

    const idle = await opened({ active: false });
    idle.status("reconnecting");
    await advance(10 * MINUTE);
    expect(idle.total()).toBe(0);
    idle.stop();

    const hidden = await opened({});
    hidden.status("reconnecting");
    focusManager.setFocused(false);
    await advance(10 * MINUTE);
    expect(hidden.total()).toBe(0);
    // Back in front, the same page reads again.
    focusManager.setFocused(true);
    await advance(10 * MINUTE);
    expect(hidden.reads.home).toBeGreaterThanOrEqual(13);
    hidden.stop();
  });

  test("signed thumbnails still renew a minute before they expire, and the sooner of the two applies", async () => {
    // Healthy: only the renewal, 4 minutes after each read.
    const healthy = await opened({ thumbnailExpiresInMs: 5 * MINUTE });
    await advance(10 * MINUTE);
    expect(healthy.reads).toEqual({ home: 2, "list page 1": 2 });
    // Down: the live read is the sooner one.
    healthy.status("reconnecting");
    healthy.reset();
    await advance(10 * MINUTE);
    expect(healthy.reads.home).toBeGreaterThanOrEqual(13);
    healthy.stop();

    // Down, with thumbnails that last 80 s: they renew after 20 s, sooner than the live read.
    const short = await opened({ thumbnailExpiresInMs: 80_000 });
    short.status("reconnecting");
    await advance(5 * MINUTE);
    expect(short.reads.home).toBeGreaterThanOrEqual(14);
    short.stop();
  });

  test("a Home that renders again every 5 s still reads its active card on the down cadence", async () => {
    const page = await opened({});
    page.status("reconnecting");
    const times: number[] = [];
    await advance(10 * MINUTE, (elapsed) => {
      while (times.length < page.reads.home!) times.push(elapsed);
      if (elapsed % 5_000 === 0) page.rerender();
    });
    expect(times.length).toBeGreaterThanOrEqual(13);
    expect(busiestMinute(times)).toBeLessThanOrEqual(2);
    page.stop();
  });
});

describe("the live read's deadline", () => {
  /** One mounted live read whose options are set again, as fresh objects, as often as its component renders. */
  function reader(key: string) {
    const queryClient = createApiQueryClient();
    const reads: number[] = [];
    let down = false;
    let fail = false;
    const options = () => ({
      queryKey: [key], retry: false,
      queryFn: async () => { reads.push(Date.now()); if (fail) throw new Error("unavailable"); return { active: true }; },
      ...liveRead<{ active: boolean }>({ inFlight: () => true, down }),
    });
    const observer = new QueryObserver(queryClient, options());
    const stop = observer.subscribe(() => {});
    return {
      reads,
      rerender: () => observer.setOptions(options()),
      set(next: { down?: boolean; fail?: boolean }) { down = next.down ?? down; fail = next.fail ?? fail; observer.setOptions(options()); },
      stop() { stop(); queryClient.clear(); },
    };
  }
  const gaps = (times: number[]) => times.slice(1).map((at, index) => at - times[index]!);

  for (const every of [250, 750, 5_000]) {
    test(`a component that renders every ${every} ms still reads every 60 to 90 s, 30 to 45 s while down, failures included`, async () => {
      const read = reader("render");
      const render = (elapsed: number) => { if (elapsed % every === 0) read.rerender(); };
      await advance(10 * MINUTE, render);
      expect(read.reads.length).toBeGreaterThanOrEqual(6);
      expect(Math.min(...gaps(read.reads))).toBeGreaterThanOrEqual(60_000);
      // A read is late by at most the due window and one step of this clock.
      expect(Math.max(...gaps(read.reads))).toBeLessThanOrEqual(91_500);
      for (const fail of [false, true]) {
        read.set({ down: true, fail });
        await advance(2 * MINUTE, render);
        read.reads.length = 0;
        await advance(10 * MINUTE, render);
        expect(Math.min(...gaps(read.reads))).toBeGreaterThanOrEqual(30_000);
        expect(Math.max(...gaps(read.reads))).toBeLessThanOrEqual(46_500);
      }
      read.stop();
    });
  }

  test("sockets that drop 10 minutes after the last read: 40 tabs read across the whole period, not together", async () => {
    // The jitter comes from the clock, so the start is fixed: about one start in 40 puts 11 tabs inside 5 seconds.
    jest.setSystemTime(new Date("2026-12-22T00:00:00.000Z"));
    const tabs: ReturnType<typeof quiet>[] = [];
    /** A tab on a healthy page with nothing the live read follows, until its socket drops. */
    function quiet(index: number) {
      const queryClient = createApiQueryClient();
      const reads: number[] = [];
      let down = false;
      const options = () => ({ queryKey: ["tab", index], queryFn: async () => { reads.push(Date.now()); return {}; }, ...liveRead<object>({ inFlight: () => down, down }) });
      const observer = new QueryObserver(queryClient, options());
      const stop = observer.subscribe(() => {});
      return { reads, drop() { down = true; observer.setOptions(options()); }, stop() { stop(); queryClient.clear(); } };
    }
    for (let index = 0; index < 40; index += 1) {
      tabs.push(quiet(index));
      await settle();
      // The deploy's snapshot reached them within milliseconds of one another.
      jest.advanceTimersByTime(1 + (index % 7));
    }
    await advance(10 * MINUTE);
    expect(tabs.every((each) => each.reads.length === 1)).toBe(true);
    const dropped = Date.now();
    for (const each of tabs) each.drop();
    await advance(MINUTE);
    const first = tabs.map((each) => each.reads[1]! - dropped);
    expect(Math.max(...first)).toBeLessThanOrEqual(46_000);
    expect(Math.min(...first)).toBeLessThan(15_000);
    expect(Math.max(...first)).toBeGreaterThan(30_000);
    // No 5 seconds holds more than a quarter of them.
    for (const start of first) expect(first.filter((at) => at >= start && at < start + 5_000).length).toBeLessThanOrEqual(10);
    for (const each of tabs) each.stop();
  });
});
