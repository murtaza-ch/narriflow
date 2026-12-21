import { describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

let visible = true;
const streams: Array<{ enabled?: boolean }> = [];
// Only the stream is stubbed: a stubbed export replaces it for every module in the run, the progress hub included.
const progress = await import("@narriflow/api-client/progress");
mock.module("@narriflow/api-client/progress", () => ({
  ...progress,
  useProgressStream: (_runtime: unknown, _scope: unknown, _projectId: unknown, options: { enabled?: boolean }) => {
    streams.push(options);
  },
}));
mock.module("@/lib/use-document-visible", () => ({ useDocumentVisible: () => visible }));
mock.module("@/app/_components/api-provider", () => ({
  useApiRuntime: () => ({ queryClient: {} }),
  useWorkspaceScope: () => ({ userId: "u", workspaceId: "w" }),
}));
const { ProjectEventsProvider, progressFingerprint, refreshFromSnapshot, shouldRefreshWithoutStream, useProjectStreamDown } = await import(
  "./project-events-provider"
);

type Snapshot = Parameters<typeof progressFingerprint>[0];
function snapshot(overrides: { lastSeq?: number; runStatus?: string; stage?: string; ingestStatus?: string } = {}): Snapshot {
  return {
    project: { ingestStatus: overrides.ingestStatus ?? "ready" },
    progress: { status: "processing" },
    activeRun: { workflowRunId: "r1", stage: overrides.stage ?? "stt", status: overrides.runStatus ?? "running" },
    lastSeq: overrides.lastSeq ?? 4,
  } as unknown as Snapshot;
}

const pipeline = {
  ingestStatus: "ready",
  ingestErrorCode: null,
  transcribe: { status: "running", progress: 0, errorCode: null },
  detect: { status: null, progress: 0, errorCode: null },
  render: { status: null, progress: 0, errorCode: null },
  mode: "clip",
  sourceSeconds: 600,
} as const;

function render() {
  streams.length = 0;
  renderToStaticMarkup(
    <ProjectEventsProvider projectId="p" snapshot={snapshot()} initialEvents={[]} pipeline={pipeline} working={false} progressShown={false}>
      <span />
    </ProjectEventsProvider>,
  );
  return streams.at(-1)?.enabled;
}

describe("Project events stream", () => {
  test("a visible page listens even when it shows no active work, so work started elsewhere arrives", () => {
    visible = true;
    expect(render()).toBe(true);
  });

  test("a hidden tab keeps no socket open", () => {
    visible = false;
    expect(render()).toBe(false);
  });

  test("no read is told the stream is down before a connection fails, inside the Project page or out", () => {
    let current: boolean | null = null;
    function Probe() { current = useProjectStreamDown(); return null; }
    renderToStaticMarkup(<Probe />);
    expect(current).toBe(false);
    visible = true;
    renderToStaticMarkup(
      <ProjectEventsProvider projectId="p" snapshot={snapshot()} initialEvents={[]} pipeline={pipeline} working={false} progressShown={false}>
        <Probe />
      </ProjectEventsProvider>,
    );
    // Connecting is not down: nothing falls back until a connection fails.
    expect(current).toBe(false);
  });
});

describe("Refreshing without a live stream", () => {
  const running = { working: true, visible: true, streamDown: true };

  test("work in progress keeps updating when the socket cannot connect", () => {
    expect(shouldRefreshWithoutStream(running)).toBe(true);
  });

  test("a stream that is open or still connecting already covers updates", () => {
    expect(shouldRefreshWithoutStream({ ...running, streamDown: false })).toBe(false);
  });

  test("an idle page and a hidden tab make no requests", () => {
    expect(shouldRefreshWithoutStream({ ...running, working: false })).toBe(false);
    expect(shouldRefreshWithoutStream({ ...running, visible: false })).toBe(false);
  });
});

describe("The fallback poll reads the cheap snapshot and refreshes only on change", () => {
  /** `refreshLands` stands in for the page rendering the refetched detail, which moves `seen`. */
  function poll(next: Snapshot | Error, refreshLands = true) {
    const seen = { current: progressFingerprint(snapshot()) };
    const running = { current: false };
    let refreshes = 0;
    let hold: Promise<void> | null = null;
    const tick = () =>
      refreshFromSnapshot({
        read: async () => {
          if (next instanceof Error) throw next;
          return next;
        },
        seen,
        refresh: async () => {
          refreshes += 1;
          if (hold) await hold;
          if (refreshLands && !(next instanceof Error)) seen.current = progressFingerprint(next);
        },
        running,
      });
    /** Keeps each refresh pending until the returned function is called, like a slow detail read. */
    const slow = () => {
      let release = () => {};
      hold = new Promise<void>((resolve) => { release = resolve; });
      return () => { hold = null; release(); };
    };
    return { tick, refreshes: () => refreshes, slow };
  }

  test("nothing new since the last read refreshes nothing", async () => {
    const { tick, refreshes } = poll(snapshot());
    await tick();
    await tick();
    expect(refreshes()).toBe(0);
  });

  test("a new event refreshes once, and the next unchanged read does not", async () => {
    const { tick, refreshes } = poll(snapshot({ lastSeq: 5 }));
    await tick();
    await tick();
    expect(refreshes()).toBe(1);
  });

  test("a run that changes status, moves stage or an import that lands refreshes", async () => {
    for (const next of [snapshot({ runStatus: "completed" }), snapshot({ stage: "render" }), snapshot({ ingestStatus: "failed" })]) {
      const { tick, refreshes } = poll(next);
      await tick();
      expect(refreshes()).toBe(1);
    }
  });

  test("a refresh that never reached the page is retried on the next tick (Fable review 2)", async () => {
    const { tick, refreshes } = poll(snapshot({ lastSeq: 5 }), false);
    await tick();
    await tick();
    expect(refreshes()).toBe(2);
  });

  test("a tick while a slow refresh is still running skips, so it never cancels that read (Sol review)", async () => {
    const { tick, refreshes, slow } = poll(snapshot({ lastSeq: 5 }));
    const release = slow();
    const first = tick();
    await tick();
    await tick();
    expect(refreshes()).toBe(1);
    release();
    await first;
    await tick();
    expect(refreshes()).toBe(1);
  });

  test("a failed read falls back to refreshing, so the page still learns what the server says", async () => {
    const { tick, refreshes } = poll(new Error("offline"));
    await tick();
    expect(refreshes()).toBe(1);
  });
});
