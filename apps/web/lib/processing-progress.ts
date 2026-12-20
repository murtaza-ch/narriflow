import {
  deriveProcessingChecklist,
  type PipelineStepState,
  type ProcessingNode,
  type ProcessingNodeId,
  type ProcessingStageInput,
  processingStageState,
  type WorkflowStageUpdatedEvent,
} from "@narriflow/validators";
import {
  type ClockRun,
  ingestStageClock,
  type ProgressStage,
  type RunRecords,
  type StageClock,
  stageRetrying,
  workflowStageClock,
} from "./progress-estimate";
import { type IngestPhase, latestIngestEvent, liveEventWins, mergeIngestWithLiveEvent, mergeStageWithLiveEvent } from "./project-state";

/** The stored pipeline facts the Project screen resolved from its detail. */
export interface ProcessingPipelineInput {
  ingestStatus: string;
  ingestErrorCode: string | null;
  transcribe: ProcessingStageInput;
  detect: ProcessingStageInput;
  render: ProcessingStageInput;
  mode: "clip" | "caption_only";
  sourceSeconds: number | null;
}

/** The snapshot's run, as far as progress reads it. */
export type ProgressSnapshotRun = ClockRun & { stage: string };

export interface ProcessingProgressModel {
  ingest: IngestPhase;
  ingestErrorCode: string | null;
  transcribe: ProcessingStageInput;
  detect: ProcessingStageInput;
  render: ProcessingStageInput;
  /** The checklist, with each active step's phase word. */
  nodes: ProcessingNode[];
  clocks: Record<ProgressStage, StageClock>;
  sourceSeconds: number | null;
  /** A step failed: the bar holds and nothing continues in the background. */
  stopped: boolean;
  /** The step in progress is in an automatic retry's backoff: the bar holds. */
  retrying: boolean;
  /** The ingest job the run's import follows; the display's saved value belongs to it. */
  ingestJobId: string | null;
  /** The step the run is on, or stopped at, and how the header names it. */
  current: { node: ProcessingNode | null; stage: ProgressStage | null; label: string };
  /** Every stage is done. */
  complete: boolean;
}

const PROGRESS_STAGE_OF: Partial<Record<ProcessingNodeId, ProgressStage>> = {
  import: "import",
  transcribe: "transcribe",
  detect: "detect",
  render: "render",
};

function headerLabel(id: ProcessingNodeId, mode: ProcessingPipelineInput["mode"]): string {
  switch (id) {
    case "import":
      return "Importing your video";
    case "transcribe":
      return "Transcribing";
    case "detect":
      return mode === "caption_only" ? "Preparing your video" : "Finding the best moments";
    case "render":
      return mode === "caption_only" ? "Rendering your captioned video" : "Rendering clips";
    case "done":
      return "Finishing up";
  }
}

function ingestStepState(status: string): PipelineStepState {
  return status === "ready" ? "done" : status === "failed" ? "failed" : "active";
}

/**
 * Everything the processing panel shows, from the snapshot's stored facts, the
 * live events newer than it (`project-state.ts` merge rule) and each run's
 * record. Pure: the provider computes it once per data change, and the display
 * tick only re-reads the clocks.
 */
export function deriveProcessingProgress(input: {
  pipeline: ProcessingPipelineInput;
  lastSeq: number;
  activeRun: ProgressSnapshotRun | null;
  projectCreatedAt: string | null;
  /** The snapshot's current ingest job. */
  ingestJob: { id: string; createdAt: string } | null;
  latestByStage: Record<string, WorkflowStageUpdatedEvent>;
  records: RunRecords;
}): ProcessingProgressModel {
  const { pipeline, lastSeq, activeRun, projectCreatedAt, ingestJob, latestByStage, records } = input;
  const snapshot = { lastSeq, workflowRunId: activeRun?.workflowRunId ?? null };

  const ingestEvent = latestIngestEvent(latestByStage);
  const ingest = mergeIngestWithLiveEvent(pipeline.ingestStatus, ingestEvent, { lastSeq, ingestJobId: ingestJob?.id ?? null });
  const currentJob = ingest.jobId === null ? null : { id: ingest.jobId, createdAt: ingest.jobId === ingestJob?.id ? ingestJob.createdAt : null };
  const transcribe = mergeStageWithLiveEvent(pipeline.transcribe, latestByStage.stt, snapshot);
  const detect = mergeStageWithLiveEvent(pipeline.detect, latestByStage.moment_detection, snapshot);
  const render = mergeStageWithLiveEvent(pipeline.render, latestByStage.clip_rendering, snapshot);

  // Each stage's clock reads its own state, before the checklist folds an
  // import that is still finishing into the transcription that overlaps it.
  const workflowClock = (stage: string, merged: ProcessingStageInput) => {
    const live = latestByStage[stage];
    return workflowStageClock({
      state: processingStageState(merged),
      stage,
      live,
      liveWins: liveEventWins(live, snapshot),
      run: activeRun?.stage === stage ? activeRun : null,
      records,
    });
  };
  const clocks: Record<ProgressStage, StageClock> = {
    import: ingestStageClock({ state: ingestStepState(ingest.status), projectCreatedAt, job: currentJob, records }),
    transcribe: workflowClock("stt", transcribe),
    detect: workflowClock("moment_detection", detect),
    render: workflowClock("clip_rendering", render),
  };

  const nodes = deriveProcessingChecklist({
    ingestStatus: ingest.status,
    transcribe,
    detect,
    render,
    mode: pipeline.mode,
  }).map((node) => {
    if (node.state !== "active") return node;
    const stage = PROGRESS_STAGE_OF[node.id];
    if (stage && stageRetrying(clocks[stage])) return { ...node, detail: "Retrying" };
    // The import names its phase from the live merge too; Retrying lives only in events.
    return node.id === "import" ? { ...node, detail: ingest.word } : node;
  });

  const currentNode = nodes.find((node) => node.state === "failed" || node.state === "active") ?? null;
  const currentStage = currentNode ? (PROGRESS_STAGE_OF[currentNode.id] ?? null) : null;
  return {
    ingest,
    ingestErrorCode: pipeline.ingestErrorCode ?? ingestEvent?.errorCode ?? null,
    transcribe,
    detect,
    render,
    nodes,
    clocks,
    sourceSeconds: pipeline.sourceSeconds,
    stopped: nodes.some((node) => node.state === "failed"),
    ingestJobId: ingest.jobId,
    retrying: currentNode?.state === "active" && currentStage !== null && stageRetrying(clocks[currentStage]),
    current: { node: currentNode, stage: currentStage, label: headerLabel(currentNode?.id ?? "done", pipeline.mode) },
    complete: Object.values(clocks).every((clock) => clock.state === "done"),
  };
}
