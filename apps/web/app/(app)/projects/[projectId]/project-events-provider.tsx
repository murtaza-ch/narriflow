"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { CLIENT_ERROR_CODES } from "@narriflow/api-client/core";
import {
  type ProjectSnapshotData,
  clearProjectAccess,
  createProjectsClient,
  invalidateProject,
  projectQueries,
} from "@narriflow/api-client/projects";
import { invalidateProjectClips } from "@narriflow/api-client/clips";
import {
  invalidateAfterTerminalProgress,
  nextStreamDown,
  liveReadDelayMs,
  useProgressStream,
} from "@narriflow/api-client/progress";
import type { WorkflowStageUpdatedEvent } from "@narriflow/validators";
import { useApiRuntime, useWorkspaceScope } from "@/app/_components/api-provider";
import { useDocumentVisible } from "@/lib/use-document-visible";
import { followRenderRun, PROJECT_EVENT_ROW_LIMIT } from "@/lib/project-state";
import {
  displayFinished,
  displayJourney,
  finishAnimates,
  type ProgressDisplay,
  readStoredDisplay,
  resumeDisplay,
  seedDisplay,
  startDisplay,
  stepDisplay,
  storeDisplay,
} from "@/lib/progress-display";
import { DISPLAY_TICK_MS, foldRunEvents, mergeRunRecords, overallTarget, type RunRecords } from "@/lib/progress-estimate";
import {
  deriveProcessingProgress,
  type ProcessingPipelineInput,
  type ProcessingProgressModel,
} from "@/lib/processing-progress";

/** How often a page with work in progress reads the Project's snapshot while it has no stream. */
/**
 * Firewalls, proxies and browser extensions can block WebSockets, so progress
 * cannot depend on one. While the stream is known to be down the page reads
 * its snapshot on the live-read down cadence (`liveReadDelayMs(true)`, 30 to 45 s);
 * a stream that is open or still connecting makes this unnecessary, and an
 * idle page or a hidden tab has nothing to keep current.
 */
export function shouldRefreshWithoutStream(state: {
  working: boolean;
  visible: boolean;
  streamDown: boolean;
}): boolean {
  return state.working && state.visible && state.streamDown;
}

type ProgressSnapshot = Pick<ProjectSnapshotData, "lastSeq" | "activeRun" | "progress"> & {
  project: Pick<NonNullable<ProjectSnapshotData["project"]>, "ingestStatus"> | null;
};

/** The snapshot the page rendered from, with the anchors the progress estimate starts its clocks from. */
type ProviderSnapshot = ProgressSnapshot & {
  project: Pick<NonNullable<ProjectSnapshotData["project"]>, "ingestStatus" | "createdAt"> | null;
  /** The current ingest job: the import follows its events and its clock starts with it. */
  ingestJob?: ProjectSnapshotData["ingestJob"];
};

/**
 * What the Project page shows of a run, from the snapshot alone: the newest
 * event, the run, its stage and status, and the import. Progress percentages
 * are left out; the page refreshes on events, not on every percent.
 */
export function progressFingerprint(snapshot: ProgressSnapshot): string {
  const run = snapshot.activeRun;
  return JSON.stringify([
    snapshot.lastSeq,
    run?.workflowRunId ?? null,
    run?.stage ?? null,
    run?.status ?? null,
    snapshot.progress?.status ?? null,
    snapshot.project?.ingestStatus ?? null,
  ]);
}

/**
 * One tick of the streamless fallback: read the cheap snapshot and refresh the
 * Project's reads while it differs from what the page shows. `seen` moves only
 * when the page renders the newer detail, so a refresh that failed is retried on
 * the next tick. A failed read refreshes anyway, so the server's own answer
 * (gone, restricted) reaches the page. A tick that finds the previous one still
 * running skips: a new refresh would cancel a slow detail read in flight.
 */
export async function refreshFromSnapshot(deps: {
  read: () => Promise<ProgressSnapshot>;
  seen: { current: string };
  refresh: () => Promise<void>;
  running: { current: boolean };
}): Promise<void> {
  if (deps.running.current) return;
  deps.running.current = true;
  try {
    let fingerprint: string;
    try {
      fingerprint = progressFingerprint(await deps.read());
    } catch {
      await deps.refresh();
      return;
    }
    if (fingerprint === deps.seen.current) return;
    await deps.refresh();
  } finally {
    deps.running.current = false;
  }
}

/** The newest Activity rows of both lists, each event once. */
function activityRows(
  history: readonly WorkflowStageUpdatedEvent[],
  live: readonly WorkflowStageUpdatedEvent[],
): WorkflowStageUpdatedEvent[] {
  const bySeq = new Map<number, WorkflowStageUpdatedEvent>();
  for (const event of [...history, ...live]) bySeq.set(event.seq, event);
  return [...bySeq.values()].sort((left, right) => left.seq - right.seq).slice(-PROJECT_EVENT_ROW_LIMIT);
}

function latestStageMap(
  events: readonly WorkflowStageUpdatedEvent[],
  base: Record<string, WorkflowStageUpdatedEvent> = {},
): Record<string, WorkflowStageUpdatedEvent> {
  const map = { ...base };
  for (const event of events) {
    const existing = map[event.stage];
    if (!existing || existing.seq < event.seq) map[event.stage] = event;
  }
  return map;
}

/** What the stream delivered since the page mounted, bounded: the Activity rows, the newest event per stage, each run's record. */
interface LiveState {
  rows: WorkflowStageUpdatedEvent[];
  latest: Record<string, WorkflowStageUpdatedEvent>;
  records: RunRecords;
}

const NO_LIVE: LiveState = { rows: [], latest: {}, records: {} };

function withLiveEvent(live: LiveState, event: WorkflowStageUpdatedEvent): LiveState {
  if (live.rows.some((row) => row.seq === event.seq)) return live;
  return {
    rows: activityRows([], [...live.rows, event]),
    latest: latestStageMap([event], live.latest),
    records: foldRunEvents(live.records, [event]),
  };
}

interface ProjectEventsContextValue {
  /** The newest Activity rows (at most PROJECT_EVENT_ROW_LIMIT), ascending by seq: history and live, each once. */
  events: WorkflowStageUpdatedEvent[];
  /** Most recent event per workflow stage, for consumers (e.g. the
   *  processing checklist) that only care about "where is this stage right
   *  now" rather than the full timeline. Not capped by
   *  PROJECT_EVENT_ROW_LIMIT — a stage's latest event can fall off the
   *  bounded `events` list during a long-running burst on other stages,
   *  but this map must still reflect it. */
  latestByStage: Record<string, WorkflowStageUpdatedEvent>;
  /** The Project's progress stream is known to be down (`nextStreamDown`): reads it covers pass it to `liveRead`. */
  streamDown: boolean;
  /** The processing panel's model: the merged steps and each stage's clock. */
  progress: ProcessingProgressModel;
  /** Every stage just finished and the bar is still finishing to 100: the panel stays until it has shown it. */
  finishing: boolean;
}

/** The overall percent on screen and the display tick's time. Changes on every tick, so only the bar and the active meter read it. */
interface ProgressDisplayContextValue {
  value: number;
  now: number;
}

const ProjectEventsContext = createContext<ProjectEventsContextValue | null>(
  null,
);
const ProgressDisplayContext = createContext<ProgressDisplayContextValue | null>(null);

/**
 * Feeds the Project page's live workflow state. The connection belongs to the
 * shared progress stream (one per Project, also used by the upload and export
 * pages), which also keeps the Project's cached reads current: the items an
 * event names choose what it re-reads, once per refresh window, and each
 * terminal outcome refreshes everything once. This provider holds what
 * the stream delivered, joins it with the rendered history, and owns the
 * processing panel's displayed percent, so a panel that remounts (a tab
 * switch, a layout change) picks the bar up where it was.
 *
 * The socket is open whenever the tab is visible, so work started from another
 * tab, device or integration shows up on a page that was idle. A hidden tab
 * keeps none. Coming back to the tab refetches the Project, and the stream
 * resumes from the newest event this page holds. While work is in progress and
 * the stream is down, the page reads the Project's snapshot on a timer instead
 * and refreshes the rest only when the snapshot moved.
 */
export function ProjectEventsProvider(props: {
  projectId: string;
  /** The snapshot the page rendered from; the stream resumes after its `lastSeq`. */
  snapshot: ProviderSnapshot;
  /** The rendered detail's history, newest last (up to the API's fetch limit). */
  initialEvents: WorkflowStageUpdatedEvent[];
  /** The stored pipeline facts the progress model merges live events into. */
  pipeline: ProcessingPipelineInput;
  /** The Project has work in progress, so the page must keep updating. */
  working: boolean;
  /** The processing panel shows that work: only then does its bar tick and finish to 100. */
  progressShown: boolean;
  children: ReactNode;
}) {
  // A different Project starts from its own history.
  return <ProjectEventsState key={props.projectId} {...props} />;
}

function ProjectEventsState({
  projectId,
  snapshot,
  initialEvents,
  pipeline,
  working,
  progressShown,
  children,
}: {
  projectId: string;
  snapshot: ProviderSnapshot;
  initialEvents: WorkflowStageUpdatedEvent[];
  pipeline: ProcessingPipelineInput;
  working: boolean;
  progressShown: boolean;
  children: ReactNode;
}) {
  const initialSeq = snapshot.lastSeq;
  const runtime = useApiRuntime();
  const scope = useWorkspaceScope();
  const [live, setLive] = useState<LiveState>(NO_LIVE);
  const visible = useDocumentVisible();
  const [streamOpen, setStreamOpen] = useState(false);
  const [streamDown, setStreamDown] = useState(false);
  // The newest event this page holds, so a resumed stream replays only what it missed.
  const cursor = useRef(initialSeq);
  // The page saw the work finish while its stream was still connecting or the tab was hidden.
  const finishOwed = useRef(false);

  // History and live join in render, so the first render after a refetch
  // already reads the run the refetch reported, never the one before it. A
  // live event the refetch has not caught up with is kept.
  const historyRecords = useMemo(() => foldRunEvents({}, initialEvents), [initialEvents]);
  const records = useMemo(() => mergeRunRecords(historyRecords, live.records), [historyRecords, live.records]);
  const events = useMemo(() => activityRows(initialEvents, live.rows), [initialEvents, live.rows]);
  const activeRun = snapshot.activeRun;
  const latestByStage = useMemo(
    () => followRenderRun(latestStageMap(initialEvents, live.latest), events, activeRun),
    [initialEvents, live.latest, events, activeRun],
  );

  const onEvent = useCallback(
    (event: WorkflowStageUpdatedEvent) => {
      if (event.projectId !== projectId) return;
      cursor.current = Math.max(cursor.current, event.seq);
      setLive((current) => withLiveEvent(current, event));
    },
    [projectId],
  );

  // Access ended or the stream was refused: clear what the Project showed and
  // re-read it, so the server's own answer (missing, restricted, mismatch)
  // drives the existing recovery gates instead of the cached page.
  const reread = useCallback(() => {
    if (scope) void clearProjectAccess(runtime.queryClient, scope, projectId);
  }, [runtime, scope, projectId]);

  useProgressStream(runtime, scope, projectId, {
    enabled: visible,
    // A stream that must still replay the finish starts before it, though the snapshot already shows it.
    sinceSeq: finishOwed.current ? cursor.current : Math.max(initialSeq, cursor.current),
    onEvent,
    onStatus: (status) => {
      setStreamOpen(status.state === "open");
      setStreamDown((previous) => nextStreamDown(previous, status));
    },
    onRevoked: reread,
    onFatal: (error) => {
      if (error.code !== CLIENT_ERROR_CODES.scopeChanged) reread();
    },
  });

  // A hidden tab leaves its stream, which then reports nothing more to this page. The return
  // subscribes again and hears where the stream stands.
  useEffect(() => {
    if (visible) return;
    setStreamOpen(false);
    setStreamDown(false);
  }, [visible]);

  // Work may have started or finished while the tab was hidden and the socket closed.
  const wasVisible = useRef(visible);
  useEffect(() => {
    const returned = visible && !wasVisible.current;
    wasVisible.current = visible;
    if (returned && scope) void invalidateProject(runtime.queryClient, scope, projectId);
  }, [visible, runtime, scope, projectId]);

  // The last snapshot state the page knows of; a refetched detail moves it too.
  const seenProgress = useRef(progressFingerprint(snapshot));
  const renderedProgress = progressFingerprint(snapshot);
  useEffect(() => {
    seenProgress.current = renderedProgress;
  }, [renderedProgress]);

  // Outlives the interval: a stream or visibility flip re-creates it while a tick may still be refreshing.
  const refreshRunning = useRef(false);
  useEffect(() => {
    if (!scope || !shouldRefreshWithoutStream({ working, visible, streamDown })) return;
    const projects = createProjectsClient(runtime.transport.scoped(scope));
    const timer = setInterval(() => {
      void refreshFromSnapshot({
        read: () => runtime.queryClient.fetchQuery(projectQueries.snapshot(projects, scope, projectId)),
        seen: seenProgress,
        refresh: () => invalidateProjectClips(runtime.queryClient, scope, projectId),
        running: refreshRunning,
      });
    }, liveReadDelayMs(true));
    return () => clearInterval(timer);
  }, [working, visible, streamDown, runtime, scope, projectId]);

  // Work the page saw finish brings in its results once. A stream that opens replayed the
  // terminal event, which does it; only a stream known to be down leaves it to the page.
  // A finish seen while the tab is hidden waits for the return's stream.
  const wasWorking = useRef(working);
  useEffect(() => {
    if (wasWorking.current !== working) finishOwed.current = !working;
    wasWorking.current = working;
    if (!finishOwed.current || !scope || !visible || !(streamOpen || streamDown)) return;
    finishOwed.current = false;
    if (!streamOpen) void invalidateAfterTerminalProgress(runtime.queryClient, scope, projectId);
  }, [working, visible, streamOpen, streamDown, runtime, scope, projectId]);

  const lastSeq = snapshot.lastSeq;
  const projectCreatedAt = snapshot.project?.createdAt ?? null;
  const ingestJobId = snapshot.ingestJob?.id ?? null;
  const ingestJobCreatedAt = snapshot.ingestJob?.createdAt ?? null;
  const progress = useMemo(
    () =>
      deriveProcessingProgress({
        pipeline,
        lastSeq,
        activeRun,
        projectCreatedAt,
        ingestJob: ingestJobId && ingestJobCreatedAt ? { id: ingestJobId, createdAt: ingestJobCreatedAt } : null,
        latestByStage,
        records,
      }),
    [pipeline, lastSeq, activeRun, projectCreatedAt, ingestJobId, ingestJobCreatedAt, latestByStage, records],
  );
  // A re-render keeps the clip list, so it works without the panel: its bar neither ticks nor finishes.
  const { display, now, finishing } = useProgressDisplay({ projectId, progress, working: working && progressShown, visible });

  const value = useMemo<ProjectEventsContextValue>(
    () => ({ events, latestByStage, streamDown, progress, finishing }),
    [events, latestByStage, streamDown, progress, finishing],
  );
  const displayValue = useMemo<ProgressDisplayContextValue>(() => ({ value: display.value, now }), [display.value, now]);

  return (
    <ProjectEventsContext.Provider value={value}>
      <ProgressDisplayContext.Provider value={displayValue}>{children}</ProgressDisplayContext.Provider>
    </ProjectEventsContext.Provider>
  );
}

/**
 * The page's displayed percent. One 250 ms tick, only while the tab is visible
 * and the run moves; a stop or a retry's backoff holds it. A reload resumes
 * from the value this tab last showed, never jumping ahead of it to the
 * estimate. When work resumes after a stop or after finishing, the floor gives
 * way to the new estimate.
 */
function useProgressDisplay({
  projectId,
  progress,
  working,
  visible,
}: {
  projectId: string;
  progress: ProcessingProgressModel;
  working: boolean;
  visible: boolean;
}): { display: ProgressDisplay; now: number; finishing: boolean } {
  const targetAt = (at: number) => overallTarget(progress.clocks, progress.sourceSeconds, at);
  // The saved value belongs to this processing journey: a new ingest job starts another.
  const journey = displayJourney(projectId, progress.ingestJobId);
  const [state, setState] = useState(() => {
    const now = Date.now();
    const seed = seedDisplay(readStoredDisplay(journey), { target: targetAt(now), stopped: progress.stopped });
    return { now, display: startDisplay(seed) };
  });

  // Adjusted during render, so the first frame of resumed work already shows
  // the new floor: work resuming after a stop or a finish, or a new job.
  // The panel finishes to 100 only for work this page showed running: work that
  // resumes behind the clip list (a re-render after the first generation) does not.
  const [sawWork, setSawWork] = useState(working);
  const held = progress.stopped || progress.complete;
  const [seen, setSeen] = useState({ held, journey });
  if (seen.held !== held || seen.journey !== journey) {
    setSeen({ held, journey });
    if (!held) {
      const now = Date.now();
      setState((current) => ({ now, display: resumeDisplay(current.display, targetAt(now)) }));
      setSawWork(working);
    }
  }
  if (working && !sawWork) setSawWork(true);
  // Finished while the tab was hidden: the results took over unseen, so coming
  // back shows them instead of replaying the bar's finish. Only once the
  // snapshot agrees the work is over, or the line above would undo this.
  if (sawWork && !working && progress.complete && !visible) setSawWork(false);

  // Close to 100 the bar finishes under its cap; further away the results take over at once.
  const finishing =
    sawWork && visible && progress.complete && finishAnimates(state.display) && !displayFinished(state.display);
  const frozen = progress.stopped || progress.retrying;
  const ticking = visible && !frozen && (finishing || (working && !progress.complete));

  const latest = useRef(progress);
  useEffect(() => {
    latest.current = progress;
  });
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => {
      const now = Date.now();
      const model = latest.current;
      setState((current) => ({
        now,
        display: stepDisplay(current.display, {
          target: overallTarget(model.clocks, model.sourceSeconds, now),
          complete: model.complete,
        }),
      }));
    }, DISPLAY_TICK_MS);
    return () => clearInterval(timer);
  }, [ticking]);

  const stopped = progress.stopped;
  useEffect(() => {
    storeDisplay(journey, { value: state.display.value, stopped });
  }, [journey, state.display.value, stopped]);

  return { display: state.display, now: state.now, finishing };
}

/**
 * Whether the Project page's progress stream is known to be down, for the
 * live reads it covers. False outside the Project page.
 */
export function useProjectStreamDown(): boolean {
  return useContext(ProjectEventsContext)?.streamDown ?? false;
}

/** Every stage just finished and the bar is finishing to 100. False outside the Project page. */
export function useProjectProgressFinishing(): boolean {
  return useContext(ProjectEventsContext)?.finishing ?? false;
}

/** Every stage is done, by the snapshot or a newer live event. False outside the Project page. */
export function useProjectProgressComplete(): boolean {
  return useContext(ProjectEventsContext)?.progress.complete ?? false;
}

/** The displayed overall percent and the tick's time. Must be used within a ProjectEventsProvider. */
export function useProgressDisplayValue(): ProgressDisplayContextValue {
  const context = useContext(ProgressDisplayContext);
  if (!context) throw new Error("useProgressDisplayValue must be used within ProjectEventsProvider");
  return context;
}

/** Read the shared live workflow event stream. Must be used within a
 *  ProjectEventsProvider (mounted once per project page). */
export function useProjectEvents(): ProjectEventsContextValue {
  const context = useContext(ProjectEventsContext);
  if (!context) {
    throw new Error("useProjectEvents must be used within ProjectEventsProvider",
    );
  }
  return context;
}
