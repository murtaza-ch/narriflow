import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import { act, type ReactNode, useSyncExternalStore } from "react";
import type { Root } from "react-dom/client";
import type { ApiRuntime } from "@narriflow/api-client";
import type { ProcessingStageInput, WorkflowStageUpdatedEvent } from "@narriflow/validators";

// The real Clips tab, processing panel and events provider on a mocked progress
// stream, a hand-driven display tick and a hand-driven clock.
const browser = new Window({ url: "http://localhost:3000/projects/p1" });
const scope = { userId: "user_test", workspaceId: "11111111-1111-4111-8111-111111111111" };
const PROJECT = "22222222-2222-4222-8222-222222222222";
const JOB = "33333333-3333-4333-8333-333333333331";
const NEW_JOB = "33333333-3333-4333-8333-333333333332";
const DETECT_RUN = "44444444-4444-4444-8444-444444444441";
const RENDER_RUN = "44444444-4444-4444-8444-444444444442";
const NEXT_RENDER_RUN = "44444444-4444-4444-8444-444444444443";
const T0 = Date.UTC(2026, 11, 21, 10);
const iso = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();

let runtime: ApiRuntime;
let stream: { onEvent: (event: WorkflowStageUpdatedEvent) => void };
const visibility = { value: true, listeners: new Set<() => void>() };

mock.module("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {} }), usePathname: () => "/projects/p1", useSearchParams: () => new URLSearchParams() }));
mock.module("@/app/_components/api-provider", () => ({ useApiRuntime: () => runtime, useWorkspaceScope: () => scope }));
const realProgress = { ...(await import("@narriflow/api-client/progress")) };
mock.module("@narriflow/api-client/progress", () => ({
  ...realProgress,
  invalidateAfterProgress: async () => {},
  invalidateAfterTerminalProgress: async () => {},
  useProgressStream: (_runtime: unknown, _scope: unknown, _projectId: unknown, options: typeof stream) => {
    stream = options;
  },
}));
mock.module("@/lib/use-document-visible", () => ({
  useDocumentVisible: () =>
    useSyncExternalStore(
      (listener) => {
        visibility.listeners.add(listener);
        return () => visibility.listeners.delete(listener);
      },
      () => visibility.value,
    ),
}));
mock.module("./more-moments", () => ({ MoreMoments: () => null, SelectionNotice: () => null, useEmptyRunNotes: () => [] }));
mock.module("./clips-panel", () => ({ ClipsPanel: ({ clips }: { clips: unknown[] }) => <div data-clips>{clips.length} clips</div> }));
mock.module("./render-status-notice", () => ({ RenderStatusNotice: () => null }));
mock.module("./render-clips-button", () => ({ RetryIngestButton: () => <button type="button">Retry import</button> }));
mock.module("./advanced-clip-settings", () => ({ AdvancedClipSettings: () => null }));
mock.module("./use-project-generation", () => ({ useProjectGeneration: () => ({ pending: false, error: null, onSubmit: () => {} }) }));
mock.module("./source-thumb", () => ({ SourceThumb: () => null }));

const realNow = Date.now;
let now = T0;
const originalSetInterval = globalThis.setInterval;
const originalClearInterval = globalThis.clearInterval;
const displayTicks = new Map<number, () => void>();
const parked = new Set<number>();
let nextTimer = 1;

beforeAll(async () => {
  Object.assign(globalThis, {
    window: browser, document: browser.document, navigator: browser.navigator, HTMLElement: browser.HTMLElement,
    Element: browser.Element, Node: browser.Node, Event: browser.Event, MutationObserver: browser.MutationObserver,
    ResizeObserver: browser.ResizeObserver, IntersectionObserver: browser.IntersectionObserver, getComputedStyle: browser.getComputedStyle.bind(browser),
    sessionStorage: browser.sessionStorage,
    requestAnimationFrame: (callback: FrameRequestCallback) => browser.setTimeout(() => callback(0), 0),
    cancelAnimationFrame: (id: number) => browser.clearTimeout(id), IS_REACT_ACT_ENVIRONMENT: true,
  });
  Date.now = () => now;
  globalThis.setInterval = ((callback: () => void, delay: number, ...args: unknown[]) => {
    // The display tick runs by hand; the streamless refresh never fires here.
    if (delay !== 250 && delay !== 8_000) return originalSetInterval(callback, delay, ...args);
    const id = nextTimer++;
    if (delay === 250) displayTicks.set(id, callback);
    else parked.add(id);
    return id;
  }) as typeof setInterval;
  globalThis.clearInterval = ((id: number) => {
    if (!displayTicks.delete(id) && !parked.delete(id)) originalClearInterval(id);
  }) as typeof clearInterval;
  const { createApiRuntime } = await import("@narriflow/api-client");
  runtime = createApiRuntime({ baseUrl: "http://api.test", getToken: async () => "token", fetch: (async () => new Response(null, { status: 503 })) as unknown as typeof fetch });
  runtime.setIdentity(scope.userId);
  runtime.selectWorkspace(scope.workspaceId);
});

const roots = new Set<Root>();
beforeEach(() => {
  now = T0;
  visibility.value = true;
  browser.sessionStorage.clear();
});
afterEach(async () => {
  await act(async () => {
    for (const root of roots) root.unmount();
  });
  roots.clear();
  expect(displayTicks.size).toBe(0);
  browser.document.body.replaceChildren();
  runtime.queryClient.clear();
});
afterAll(async () => {
  Date.now = realNow;
  globalThis.setInterval = originalSetInterval;
  globalThis.clearInterval = originalClearInterval;
  await browser.happyDOM.close();
});

// --- Page state ---------------------------------------------------------

type Status = ProcessingStageInput["status"];
const stage = (status: Status, progress = 0, errorCode: string | null = null): ProcessingStageInput => ({ status, progress, errorCode });
const none = stage(null as unknown as Status);

interface PageState {
  ingestStatus: string;
  transcribe: ProcessingStageInput;
  detect: ProcessingStageInput;
  render: ProcessingStageInput;
  activeRun: { workflowRunId: string; stage: string; status: string; progress: number; createdAt: string; updatedAt: string } | null;
  lastSeq: number;
  history: WorkflowStageUpdatedEvent[];
  clips: number;
  showProcessingPanel: boolean;
  tab: "clips" | "activity";
}

let seq = 0;
function event(seconds: number, stageId: string, status: string, progress: number, extra: Partial<WorkflowStageUpdatedEvent> = {}): WorkflowStageUpdatedEvent {
  seq += 1;
  const ingest = stageId.startsWith("ingest");
  return {
    event: "workflow.stage.updated",
    projectId: PROJECT,
    workflowRunId: ingest ? null : stageId === "moment_detection" ? DETECT_RUN : RENDER_RUN,
    ...(ingest ? { ingestJobId: JOB } : {}),
    seq,
    stage: stageId,
    status,
    progress,
    errorCode: null,
    emittedAt: iso(seconds),
    ...extra,
  } as WorkflowStageUpdatedEvent;
}

/** The import and transcription finished: their events, at 0–40 s. */
function importedAndTranscribed(): WorkflowStageUpdatedEvent[] {
  return [
    event(0, "ingest_queued", "queued", 5),
    event(2, "ingest_downloading", "running", 10),
    event(30, "ingest_ready", "completed", 100),
    event(30, "stt", "running", 0, { workflowRunId: "55555555-5555-4555-8555-555555555555" }),
    event(40, "stt", "completed", 100, { workflowRunId: "55555555-5555-4555-8555-555555555555" }),
  ];
}

function detecting(): PageState {
  seq = 0;
  const history = [
    ...importedAndTranscribed(),
    event(40, "moment_detection", "queued", 0),
    event(43, "moment_detection", "waiting", 5),
    event(55, "moment_detection", "waiting", 13),
    event(70, "moment_detection", "waiting", 22),
    event(85, "moment_detection", "waiting", 30),
    event(85, "moment_detection", "waiting", 35),
  ];
  return {
    ingestStatus: "ready",
    transcribe: stage("completed", 100),
    detect: stage("waiting", 35),
    render: none,
    activeRun: { workflowRunId: DETECT_RUN, stage: "moment_detection", status: "waiting", progress: 35, createdAt: iso(40), updatedAt: iso(85) },
    lastSeq: seq,
    history,
    clips: 0,
    showProcessingPanel: true,
    tab: "clips",
  };
}

function rendering(): PageState {
  const state = detecting();
  const history = [
    ...state.history,
    event(150, "moment_detection", "completed", 100),
    event(150, "clip_rendering", "queued", 0),
    event(152, "clip_rendering", "running", 0),
    event(180, "clip_rendering", "running", 36),
  ];
  return {
    ...state,
    detect: stage("completed", 100),
    render: stage("running", 36),
    activeRun: { workflowRunId: RENDER_RUN, stage: "clip_rendering", status: "running", progress: 36, createdAt: iso(150), updatedAt: iso(180) },
    lastSeq: seq,
    history,
  };
}

function page(state: PageState): ReactNode {
  return <Page state={state} />;
}

let Page: (props: { state: PageState }) => ReactNode;

async function loadPage() {
  const { ChakraProvider } = await import("@chakra-ui/react");
  const { system } = await import("@narriflow/ui/theme");
  const { QueryClientProvider } = await import("@tanstack/react-query");
  const { ProjectClipsTab } = await import("./project-clips-tab");
  const { ProjectEventsProvider } = await import("./project-events-provider");
  const { UpgradeProvider } = await import("../../_components/upgrade");
  type Tab = Parameters<typeof ProjectClipsTab>[0];
  Page = ({ state }) => {
    const pipeline = {
      ingestStatus: state.ingestStatus,
      ingestErrorCode: null,
      transcribe: state.transcribe,
      detect: state.detect,
      render: state.render,
      mode: "clip" as const,
      sourceSeconds: 600,
    };
    const snapshot = {
      lastSeq: state.lastSeq,
      activeRun: state.activeRun,
      progress: { status: "processing", active: true },
      project: { ingestStatus: state.ingestStatus, createdAt: iso(0) },
    } as unknown as Parameters<typeof ProjectEventsProvider>[0]["snapshot"];
    const view = {
      isDraftPack: false,
      showProcessingPanel: state.showProcessingPanel,
      activeRun: state.activeRun,
      generationMode: "clip",
      canEdit: false,
      transcriptReady: true,
      pricingTier: "pro",
      ingestAttemptsExhausted: false,
      ingestFromDrivePicker: false,
      ingestRetryLimitMessage: "",
      quotaBlockedMessage: null,
      quotaUpgrade: null,
      advancedSettings: { sourceDurationSec: 600, sourceFrames: [], defaultProcessingStartSec: null, defaultProcessingEndSec: null, defaultCaptionPreset: "brand_default" },
    } as unknown as Tab["view"];
    return (
      <QueryClientProvider client={runtime.queryClient}>
        <ChakraProvider value={system}>
          <UpgradeProvider currentTier="pro" billingMode="change_plan" canManageBilling={false}>
            <ProjectEventsProvider projectId={PROJECT} snapshot={snapshot} initialEvents={state.history} pipeline={pipeline} working={state.showProcessingPanel}>
              {state.tab === "clips" ? (
                <ProjectClipsTab
                  projectId={PROJECT}
                  detail={{ clips: Array.from({ length: state.clips }, (_, index) => ({ id: `clip-${index}`, renderVariants: [] })) } as unknown as Tab["detail"]}
                  project={{ id: PROJECT, title: "Show", ingestStatus: state.ingestStatus, sourceDurationSeconds: 600, sourceType: "upload", sourceInput: null, sourceMediaUrl: "", thumbnail: null, notifyOnComplete: false, languageCode: "en" } as unknown as Tab["project"]}
                  view={view}
                  campaign={{ availability: {}, upgradePrompts: {} } as unknown as Tab["campaign"]}
                  sourceVideoUrl={null}
                  canManageBilling={false}
                />
              ) : (
                <p>Activity</p>
              )}
            </ProjectEventsProvider>
          </UpgradeProvider>
        </ChakraProvider>
      </QueryClientProvider>
    );
  };
}

interface Mounted {
  host: HTMLElement;
  /** Renders a refetched page; live events given here arrive in the same update. */
  show: (state: PageState, ...events: WorkflowStageUpdatedEvent[]) => Promise<void>;
  unmount: () => Promise<void>;
}

async function mount(state: PageState): Promise<Mounted> {
  if (!Page) await loadPage();
  const { createRoot } = await import("react-dom/client");
  const host = browser.document.createElement("div") as unknown as HTMLElement;
  browser.document.body.append(host as never);
  const root = createRoot(host);
  roots.add(root);
  const show = async (next: PageState, ...events: WorkflowStageUpdatedEvent[]) => {
    await act(async () => {
      for (const delivered of events) stream.onEvent(delivered);
      root.render(page(next));
    });
  };
  await show(state);
  return {
    host,
    show,
    unmount: async () => {
      await act(async () => root.unmount());
      roots.delete(root);
    },
  };
}

/** Advances the clock one display tick and runs the tick. */
async function tick(count = 1) {
  for (let index = 0; index < count; index += 1) {
    now += 250;
    await act(async () => {
      for (const callback of [...displayTicks.values()]) callback();
    });
  }
}

async function live(...events: WorkflowStageUpdatedEvent[]) {
  await act(async () => {
    for (const next of events) stream.onEvent(next);
  });
}

const bar = (host: HTMLElement) => host.querySelector('[role="progressbar"]');
const percent = (host: HTMLElement) => Number(bar(host)?.getAttribute("aria-valuenow"));
const width = (host: HTMLElement) => Number.parseFloat((bar(host)?.firstElementChild as HTMLElement | null)?.style.width ?? "NaN");
const status = (host: HTMLElement) => host.querySelector("[data-progress-status]")?.textContent ?? "";
const footer = (host: HTMLElement) => host.textContent?.includes("Safe to leave this page; processing keeps going.") ?? false;
const meter = (host: HTMLElement) =>
  Number.parseFloat((host.querySelector('[aria-current="step"] [aria-hidden="true"] > div') as HTMLElement | null)?.style.width ?? "NaN");

/** Widths across ticks never fall and rise at most 2.5. */
async function expectSmooth(host: HTMLElement, ticks: number) {
  let previous = width(host);
  for (let index = 0; index < ticks; index += 1) {
    await tick();
    const next = width(host);
    expect(next).toBeGreaterThanOrEqual(previous);
    expect(next - previous).toBeLessThanOrEqual(2.5 + 1e-9);
    previous = next;
  }
}

// --- Scenarios ----------------------------------------------------------

describe("the processing bar on the real Clips tab", () => {
  test("the Detect to Render snapshot swap, with live events in the same update, keeps the bar where it was", async () => {
    now = T0 + 120_000;
    const state = detecting();
    const page = await mount(state);
    await tick(40);
    const before = width(page.host);
    // Detection completes and rendering starts; the refetch lands in the same update as the live events.
    const done = event(150, "moment_detection", "completed", 100);
    const queued = event(150, "clip_rendering", "queued", 0, { workflowRunId: RENDER_RUN });
    const running = event(152, "clip_rendering", "running", 0, { workflowRunId: RENDER_RUN });
    now = T0 + 153_000;
    await page.show(
      {
        ...state,
        detect: stage("completed", 100),
        render: stage("queued", 0),
        activeRun: { workflowRunId: RENDER_RUN, stage: "clip_rendering", status: "queued", progress: 0, createdAt: iso(150), updatedAt: iso(150) },
        lastSeq: done.seq,
        history: [...state.history, done],
      },
      done,
      queued,
      running,
    );
    // The panel moved into the render layout (a remount); the bar did not jump to the new estimate.
    expect(status(page.host)).toStartWith("Rendering clips");
    expect(width(page.host) - before).toBeLessThanOrEqual(2.5 + 1e-9);
    expect(width(page.host)).toBeGreaterThanOrEqual(before);
    // The estimate is well ahead: the bar catches up at the capped pace.
    const swapped = width(page.host);
    await tick();
    expect(width(page.host) - swapped).toBeCloseTo(2.5, 9);
    await expectSmooth(page.host, 12);
  });

  test("switching tabs and back keeps the bar where it was", async () => {
    now = T0 + 120_000;
    const state = detecting();
    const page = await mount(state);
    // Detection completes: the estimate jumps ahead and the bar starts catching up.
    const done = event(150, "moment_detection", "completed", 100);
    now = T0 + 150_000;
    await live(done);
    await tick(2);
    const before = width(page.host);
    await page.show({ ...state, tab: "activity" });
    expect(bar(page.host)).toBeNull();
    await page.show({ ...state, tab: "clips" });
    expect(width(page.host)).toBe(before);
    await tick();
    expect(width(page.host) - before).toBeCloseTo(2.5, 9);
  });

  test("a reload mid-catch-up resumes from the value shown, then catches up at the capped pace", async () => {
    now = T0 + 120_000;
    const state = detecting();
    const first = await mount(state);
    const done = event(150, "moment_detection", "completed", 100);
    now = T0 + 150_000;
    await live(done);
    await tick(2);
    const shown = width(first.host);
    await first.unmount();
    // The reloaded page reads the history again, the completion included.
    const reloaded = await mount({ ...state, detect: stage("completed", 100), render: stage("queued", 0), lastSeq: done.seq, history: [...state.history, done] });
    expect(width(reloaded.host)).toBe(shown);
    await expectSmooth(reloaded.host, 8);
    expect(width(reloaded.host)).toBeGreaterThan(shown);
  });

  for (const firstSignal of ["a live completion", "the success refetch"] as const) {
    test(`a fast success shows 100% before the clips, within 1 s, after ${firstSignal}`, async () => {
      now = T0 + 230_000;
      const state = rendering();
      const page = await mount(state);
      await tick(8);
      const completed = event(231, "clip_rendering", "completed", 100);
      now = T0 + 231_000;
      if (firstSignal === "a live completion") await live(completed);
      // 100 ms later the refetch has the clips and no panel.
      now += 100;
      await page.show({
        ...state,
        render: stage("completed", 100),
        activeRun: { ...state.activeRun!, status: "completed", progress: 100, updatedAt: iso(231) },
        lastSeq: completed.seq,
        history: [...state.history, completed],
        clips: 3,
        showProcessingPanel: false,
      });
      expect(bar(page.host)).not.toBeNull();
      expect(page.host.querySelector("[data-clips]")).toBeNull();
      const seen: number[] = [];
      for (let index = 0; index < 4 && bar(page.host); index += 1) {
        await tick();
        if (bar(page.host)) seen.push(percent(page.host));
      }
      expect(seen).toContain(100);
      expect(bar(page.host)).toBeNull();
      expect(page.host.querySelector("[data-clips]")?.textContent).toBe("3 clips");
    });
  }

  test("a live failure stops the bar and the footer, the refetch agrees, and a retry starts from the new estimate", async () => {
    now = T0 + 230_000;
    const state = rendering();
    const page = await mount(state);
    await tick(8);
    expect(footer(page.host)).toBe(true);
    const failed = event(232, "clip_rendering", "failed", 100, { errorCode: "render_failed" });
    now = T0 + 232_000;
    await live(failed);
    const held = width(page.host);
    expect(status(page.host)).toStartWith("Stopped at");
    expect(footer(page.host)).toBe(false);
    await tick(20);
    expect(width(page.host)).toBe(held);
    // The refetch reports the same failure.
    const stopped = { ...state, render: stage("failed", 100, "render_failed"), activeRun: { ...state.activeRun!, status: "failed", updatedAt: iso(232) }, lastSeq: failed.seq, history: [...state.history, failed] };
    await page.show(stopped);
    await tick(4);
    expect(width(page.host)).toBe(held);
    expect(footer(page.host)).toBe(false);
    // A retry starts a new render run: the floor gives way to its estimate and the footer returns.
    const queued = event(300, "clip_rendering", "queued", 0, { workflowRunId: NEXT_RENDER_RUN });
    now = T0 + 300_000;
    await page.show({
      ...stopped,
      render: stage("queued", 0),
      activeRun: { workflowRunId: NEXT_RENDER_RUN, stage: "clip_rendering", status: "queued", progress: 0, createdAt: iso(300), updatedAt: iso(300) },
      lastSeq: queued.seq,
      history: [...stopped.history, queued],
    });
    expect(width(page.host)).toBeLessThan(held);
    expect(status(page.host)).toStartWith("Rendering clips");
    expect(footer(page.host)).toBe(true);
    await expectSmooth(page.host, 8);
  });

  test("a failed import re-imported by a refetch, with no live event, starts near 0 instead of the old job's floor", async () => {
    seq = 0;
    const failedImport: PageState = {
      ingestStatus: "failed",
      transcribe: none,
      detect: none,
      render: none,
      activeRun: null,
      lastSeq: 0,
      history: [
        event(0, "ingest_queued", "queued", 5),
        event(2, "ingest_downloading", "running", 10),
        event(40, "ingest_downloading", "running", 60),
        event(60, "ingest_normalizing", "running", 75),
        event(90, "ingest", "failed", 100, { errorCode: "ingest_failed" }),
      ],
      clips: 0,
      showProcessingPanel: true,
      tab: "clips",
    };
    failedImport.lastSeq = seq;
    now = T0 + 95_000;
    const page = await mount(failedImport);
    const floor = width(page.host);
    expect(floor).toBeGreaterThan(15);
    expect(status(page.host)).toStartWith("Stopped at");
    const retried = event(600, "ingest_queued", "queued", 5, { ingestJobId: NEW_JOB });
    now = T0 + 601_000;
    await page.show({ ...failedImport, ingestStatus: "queued", lastSeq: retried.seq, history: [...failedImport.history, retried] });
    expect(status(page.host)).toStartWith("Importing your video");
    expect(width(page.host)).toBeLessThan(5);
    await expectSmooth(page.host, 4);
  });

  test("past the Activity list's 20 rows, the live page and a fresh mount land on the same percent", async () => {
    now = T0 + 160_000;
    const state = rendering();
    const base = { ...state, history: state.history.slice(0, -1), render: stage("running", 0), activeRun: { ...state.activeRun!, progress: 0, updatedAt: iso(152) } };
    base.lastSeq = base.history.at(-1)!.seq;
    const page = await mount(base);
    // Render reports 40% early (fast), then creeps a point every 2 s: the early report keeps the clock ahead.
    const reports = [event(160, "clip_rendering", "running", 40)];
    for (let index = 1; index <= 25; index += 1) reports.push(event(160 + index * 2, "clip_rendering", "running", 40 + index));
    for (const report of reports) {
      now = Date.parse(report.emittedAt);
      await live(report);
    }
    now = T0 + 215_000;
    await tick(60);
    const livePercent = width(page.host);
    await page.unmount();
    browser.sessionStorage.clear();
    now = T0 + 215_000;
    const fresh = await mount({ ...base, render: stage("running", 65), lastSeq: reports.at(-1)!.seq, history: [...base.history, ...reports] });
    await tick(60);
    expect(width(fresh.host)).toBeCloseTo(livePercent, 9);
  });

  test("a same-run render requeue shows Retrying and holds the bar and the step meter until the next attempt runs", async () => {
    now = T0 + 185_000;
    const state = rendering();
    const page = await mount(state);
    await tick(8);
    const requeued = event(190, "clip_rendering", "queued", 0);
    now = T0 + 190_000;
    await live(requeued);
    expect(status(page.host)).toContain("Retrying");
    expect(page.host.querySelector('[aria-current="step"]')?.textContent).toContain("Retrying");
    const held = width(page.host);
    const heldMeter = meter(page.host);
    await tick(40);
    expect(width(page.host)).toBe(held);
    expect(meter(page.host)).toBe(heldMeter);
    const resumed = event(200, "clip_rendering", "running", 0);
    now = T0 + 200_000;
    await live(resumed);
    expect(status(page.host)).not.toContain("Retrying");
    await tick(8);
    expect(width(page.host)).toBeGreaterThan(held);
  });
});
