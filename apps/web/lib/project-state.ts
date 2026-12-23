import {
  ingestStageWord,
  type PipelineStepState,
  type ProcessingStageInput,
  workflowStageUpdatedEventSchema,
  type WorkflowStageUpdatedEvent,
} from "@narriflow/validators";

export const PROJECT_EVENT_ROW_LIMIT = 20;

export const PROJECT_EVENT_IDENTITY_LIMIT = 100;

/**
 * Machine stage id -> the label the pipeline stepper already shows. The
 * Activity list used to print raw ids (`stt`, `moment_detection`), so one page
 * spoke two vocabularies for the same pipeline. Keep this in sync with the
 * stepper in `projects/[projectId]/project-view-model.ts`.
 */
const WORKFLOW_STAGE_LABELS: Record<string, string> = {
  ingest: "Ingest",
  ingest_queued: "Ingest",
  ingest_downloading: "Ingest",
  ingest_normalizing: "Ingest",
  ingest_retrying: "Ingest",
  stt: "Transcribe",
  moment_detection: "Detect",
  clip_rendering: "Render",
  dubbing: "Dub",
  publish: "Publish",
};

/** Falls back to a humanised form of the raw id so a new stage is still
 *  readable rather than disappearing. */
export function workflowStageLabel(stage: string): string {
  const known = WORKFLOW_STAGE_LABELS[stage];
  if (known) return known;
  return stage
    .split("_")
    .map((part) => (part ? part[0]!.toUpperCase() + part.slice(1) : part))
    .join(" ");
}

export interface PipelineStepView {
  label: string;
  state: PipelineStepState;
  status?: string | null;
}

const PIPELINE_STEP_LIVE_STAGE: Partial<Record<string, string>> = {
  Transcribe: "stt",
  Detect: "moment_detection",
  Render: "clip_rendering",
};

/**
 * Projects fresh SSE state into the compact header stepper. Events are fenced
 * to the server snapshot's current Workflow Run so terminal history from an
 * older render cannot overwrite a newer attempt's state.
 */
export function mergePipelineStepsWithLiveEvents(
  steps: PipelineStepView[],
  latestByStage: Record<string, WorkflowStageUpdatedEvent>,
  workflowRunId: string | null,
): PipelineStepView[] {
  if (!workflowRunId) return steps;

  return steps.map((step) => {
    const stage = PIPELINE_STEP_LIVE_STAGE[step.label];
    const live = stage ? latestByStage[stage] : undefined;
    if (!live || live.workflowRunId !== workflowRunId) return step;

    const state: PipelineStepState =
      live.status === "completed" || live.status === "partial"
        ? "done"
        : live.status === "failed"
          ? "failed"
          : "active";

    return { ...step, state, status: live.status };
  });
}

export function pipelineStepStateWord(
  state: PipelineStepState,
  workflowStatus?: string | null,
): string | null {
  if (state === "failed") return "failed";
  if (state !== "active") return null;
  if (
    workflowStatus === "queued" ||
    workflowStatus === "waiting" ||
    workflowStatus === "running"
  ) {
    return workflowStatus;
  }
  return "running";
}

export function parseWorkflowEventMessage(
  message: string,
): WorkflowStageUpdatedEvent | null {
  try {
    const parsed = workflowStageUpdatedEventSchema.safeParse(JSON.parse(message));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function workflowEventRowIdentity(
  event: Pick<WorkflowStageUpdatedEvent, "projectId" | "seq">,
): string {
  return `${event.projectId}:${event.seq}`;
}

export function workflowTerminalEventIdentity(
  event: Pick<WorkflowStageUpdatedEvent, "workflowRunId" | "ingestJobId" | "seq">,
): string {
  return `${event.ingestJobId ?? event.workflowRunId}:${event.seq}`;
}

function workflowActivityStateIdentity(event: WorkflowStageUpdatedEvent): string {
  return [
    event.ingestJobId ?? event.workflowRunId,
    event.stage,
    event.status,
    event.progress,
    event.errorCode ?? "",
  ].join(":");
}

/**
 * Converts durable workflow events into user-visible Activity milestones.
 * A render child completion and its aggregate progress event can describe the
 * exact same state; adjacent duplicates collapse to the later timestamp while
 * events from separate runs remain distinct.
 */
export function projectActivityRows(
  events: WorkflowStageUpdatedEvent[],
): WorkflowStageUpdatedEvent[] {
  const collapsed: WorkflowStageUpdatedEvent[] = [];
  for (const event of [...events].sort((left, right) => left.seq - right.seq)) {
    const previous = collapsed.at(-1);
    if (
      previous &&
      workflowActivityStateIdentity(previous) ===
        workflowActivityStateIdentity(event)
    ) {
      collapsed[collapsed.length - 1] = event;
    } else {
      collapsed.push(event);
    }
  }
  return collapsed.reverse();
}

/**
 * Records an identity once while bounding memory. Set iteration order is
 * insertion order, so the oldest identity is evicted first.
 */
export function rememberBoundedIdentity(
  identities: Set<string>,
  identity: string,
  limit = PROJECT_EVENT_IDENTITY_LIMIT,
): boolean {
  if (identities.has(identity)) return false;

  identities.add(identity);
  const boundedLimit = Math.max(1, limit);
  while (identities.size > boundedLimit) {
    const oldest = identities.values().next().value;
    if (typeof oldest !== "string") break;
    identities.delete(oldest);
  }

  return true;
}

// --- Processing checklist (Phase 2a) ---------------------------------

export type IngestRecoveryAction = "retry" | "new_upload";

/** A source file no retry can read: only a different file helps. */
const UNREADABLE_SOURCE_CODES: ReadonlySet<string> = new Set(["source_media_invalid", "source_audio_video_mismatch"]);

/** Provider access denials and a missing or private linked video are
 * deterministic for the same link and worker runtime, an unreadable file stays
 * unreadable, a changed upload can't be re-verified, and a Google Drive Picker
 * import (`fromDrivePicker`, decided by the source, not the error) keeps its
 * token only until its job ends, so no failure of it can be retried. Repeating
 * the same import is false recovery; start from a file. */
export function ingestRecoveryAction(
  errorCode: string | null | undefined,
  fromDrivePicker = false,
): IngestRecoveryAction {
  return fromDrivePicker ||
    errorCode === "source_provider_access_denied" ||
    errorCode === "source_link_unavailable" ||
    errorCode === "upload_source_changed" ||
    (errorCode != null && UNREADABLE_SOURCE_CODES.has(errorCode))
    ? "new_upload"
    : "retry";
}

/** A failed import's processing panel shows its failure and the one way on,
 * for a draft or a committed upload alike; the Project header repeats neither
 * while that panel shows. */
export function headerShowsIngestFailure(
  ingestErrorCode: string | null | undefined,
  view: { isIngestFailed: boolean },
  processingPanelVisible: boolean,
): boolean {
  return Boolean(ingestErrorCode) && !(view.isIngestFailed && processingPanelVisible);
}

/** The button that starts over from a new source. */
export function ingestRecoveryLabel(fromDrivePicker = false, errorCode?: string | null): string {
  if (fromDrivePicker) return "Choose the file again";
  return errorCode != null && UNREADABLE_SOURCE_CODES.has(errorCode) ? "Upload a different file" : "Upload video instead";
}

/** What an ingest event says the import is doing, as the Project's `ingestStatus`. */
const INGEST_EVENT_STATUS: Partial<Record<string, string>> = {
  ingest_queued: "queued",
  ingest_downloading: "downloading",
  ingest_normalizing: "normalizing",
  ingest_retrying: "queued",
  ingest_ready: "ready",
};

const INGEST_EVENT_WORDS: Partial<Record<string, string>> = {
  ingest_queued: "Queued",
  ingest_downloading: "Downloading",
  ingest_normalizing: "Normalizing",
  ingest_retrying: "Retrying",
};

const INGEST_EVENT_STAGES = [
  "ingest_queued",
  "ingest_downloading",
  "ingest_normalizing",
  "ingest_retrying",
  "ingest_ready",
  "ingest",
] as const;

/** The newest ingest event of any ingest stage. */
export function latestIngestEvent(
  latestByStage: Record<string, WorkflowStageUpdatedEvent>,
): WorkflowStageUpdatedEvent | null {
  let latest: WorkflowStageUpdatedEvent | null = null;
  for (const id of INGEST_EVENT_STAGES) {
    const candidate = latestByStage[id];
    if (candidate && (!latest || candidate.seq > latest.seq)) latest = candidate;
  }
  return latest;
}

export interface IngestPhase {
  /** The import's status: the snapshot's, or a newer live event's. */
  status: string;
  /** The phase word for an import in progress (Queued, Downloading, Normalizing, Retrying). */
  word: string;
  /** The ingest job the import follows: the snapshot's, or a newer job a live event started. */
  jobId: string | null;
}

/**
 * The import's status and phase word under the same sequence rule as the
 * workflow stages: an event the snapshot already covers (`seq <= lastSeq`)
 * loses to it. The snapshot names the current ingest job. Ingest has one job
 * at a time: a re-admission takes the Project row lock before it checks the
 * failed status and writes the fresh job and its event
 * (`packages/services/src/ingest-job-lifecycle.ts`, the `FOR UPDATE` near line
 * 796), so two jobs' events never interleave. The snapshot's reads can still
 * straddle a re-admission: its cursor may stop before the previous job's
 * failure while its job is already the new one. So another job's event counts
 * only when it is newer than the snapshot and starts or moves a job (a newer
 * job admitted since); another job's terminal is a previous job's ending. The
 * snapshot's "queued" says nothing about an automatic retry, so a retry event
 * it covers still names the phase.
 */
export function mergeIngestWithLiveEvent(
  serverStatus: string,
  live: WorkflowStageUpdatedEvent | null,
  snapshot: { lastSeq: number; ingestJobId: string | null },
): IngestPhase {
  const otherJob = live?.ingestJobId !== undefined && snapshot.ingestJobId !== null && live.ingestJobId !== snapshot.ingestJobId;
  const counts = live !== null && !(otherJob && (live.seq <= snapshot.lastSeq || TERMINAL_STAGE_STATUSES.has(live.status)));
  const event = counts ? live : null;
  const newer = event !== null && event.seq > snapshot.lastSeq;
  const liveStatus = event ? (event.status === "failed" ? "failed" : INGEST_EVENT_STATUS[event.stage]) : undefined;
  const status = newer && liveStatus ? liveStatus : serverStatus;
  const liveWord = event && liveStatus === status ? INGEST_EVENT_WORDS[event.stage] : undefined;
  return {
    status,
    word: liveWord ?? ingestStageWord(status),
    jobId: otherJob && event ? (event.ingestJobId ?? null) : (snapshot.ingestJobId ?? live?.ingestJobId ?? null),
  };
}

const TERMINAL_STAGE_STATUSES = new Set(["completed", "partial", "failed"]);

/**
 * Live/snapshot merge for one workflow stage, against the snapshot's sequence:
 * 1. `seq <= lastSeq`: the snapshot already covers the event, so it wins.
 * 2. Same run and newer: the live event wins.
 * 3. Another run's terminal event: the snapshot wins; the hub refetches on terminal.
 * 4. Another run's non-terminal event: the live event wins; it is the next stage starting.
 */
export function liveEventWins(
  live: WorkflowStageUpdatedEvent | undefined,
  snapshot: { lastSeq: number; workflowRunId: string | null },
): live is WorkflowStageUpdatedEvent {
  if (!live || live.seq <= snapshot.lastSeq) return false;
  if (live.workflowRunId === snapshot.workflowRunId) return true;
  return !TERMINAL_STAGE_STATUSES.has(live.status);
}

/**
 * The stage events a page follows while the snapshot's render run is live. Exports render in runs
 * of their own beside it, and their percent is not the Project's. So that run's newest event stands
 * for the stage until it ends; the next render run may take over then.
 */
export function followRenderRun(
  latestByStage: Record<string, WorkflowStageUpdatedEvent>,
  events: readonly WorkflowStageUpdatedEvent[],
  activeRun: { workflowRunId: string; stage: string; status: string } | null,
): Record<string, WorkflowStageUpdatedEvent> {
  const newest = latestByStage.clip_rendering;
  if (!newest || activeRun?.stage !== "clip_rendering" || TERMINAL_STAGE_STATUSES.has(activeRun.status) || newest.workflowRunId === activeRun.workflowRunId) {
    return latestByStage;
  }
  const own = events.filter((event) => event.stage === "clip_rendering" && event.workflowRunId === activeRun.workflowRunId).at(-1);
  if (own && TERMINAL_STAGE_STATUSES.has(own.status)) return latestByStage;
  const { clip_rendering: _other, ...rest } = latestByStage;
  return own ? { ...rest, clip_rendering: own } : rest;
}

export function mergeStageWithLiveEvent(
  server: ProcessingStageInput,
  live: WorkflowStageUpdatedEvent | undefined,
  snapshot: { lastSeq: number; workflowRunId: string | null },
): ProcessingStageInput {
  if (!liveEventWins(live, snapshot)) return server;
  return { status: live.status, progress: live.progress, errorCode: live.errorCode };
}

// --- Ranked-row rank (Phase 3) ----------------------------------------

/**
 * The clip's immutable virality rank: position in `viralityScore desc, index
 * asc` ordering, computed ONCE from the full (unfiltered, unsorted-by-user)
 * clip list. Never derive rank from array position after a user-facing sort
 * or filter — that renumbers on every interaction, which is exactly what
 * this function exists to prevent. Callers should memoize on the stable
 * clip list (e.g. `useMemo(() => computeClipRanks(clips), [clips])`).
 */
export function computeClipRanks<
  T extends { id: string; viralityScore: number; index: number },
>(clips: readonly T[]): Map<string, number> {
  const ordered = [...clips].sort((a, b) => {
    if (b.viralityScore !== a.viralityScore) {
      return b.viralityScore - a.viralityScore;
    }
    return a.index - b.index;
  });

  const ranks = new Map<string, number>();
  ordered.forEach((clip, position) => {
    ranks.set(clip.id, position + 1);
  });
  return ranks;
}
