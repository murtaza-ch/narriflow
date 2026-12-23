import { describe, expect, test } from "bun:test";
import {
  computeClipRanks,
  headerShowsIngestFailure,
  ingestRecoveryAction,
  ingestRecoveryLabel,
  latestIngestEvent,
  followRenderRun,
  liveEventWins,
  mergeIngestWithLiveEvent,
  mergePipelineStepsWithLiveEvents,
  mergeStageWithLiveEvent,
  parseWorkflowEventMessage,
  pipelineStepStateWord,
  projectActivityRows,
  rememberBoundedIdentity,
  workflowEventRowIdentity,
  workflowTerminalEventIdentity,
} from "./project-state";

describe("ingest recovery action", () => {
  test("provider access rejection directs the user to a new upload", () => {
    expect(ingestRecoveryAction("source_provider_access_denied")).toBe(
      "new_upload",
    );
  });

  test("a source no retry can fix directs the user to a different file, never to a retry", () => {
    for (const code of ["source_media_invalid", "source_audio_video_mismatch"]) {
      expect(ingestRecoveryAction(code)).toBe("new_upload");
      expect(ingestRecoveryLabel(false, code)).toBe("Upload a different file");
    }
    expect(ingestRecoveryAction("source_link_unavailable")).toBe("new_upload");
    expect(ingestRecoveryLabel(false, "source_link_unavailable")).toBe("Upload video instead");
    // A transient failure keeps its retry.
    expect(ingestRecoveryAction("worker_stalled")).toBe("retry");
    expect(ingestRecoveryAction("source_download_failed")).toBe("retry");
  });

  test("a failed import's processing panel owns its failure and recovery; the header shows them only when the panel is hidden", () => {
    expect(headerShowsIngestFailure("source_link_unavailable", { isIngestFailed: true }, true)).toBe(false);
    expect(headerShowsIngestFailure("source_link_unavailable", { isIngestFailed: true }, false)).toBe(true);
    // A committed upload of an unreadable file: one "Upload a different file", in the panel.
    expect(headerShowsIngestFailure("source_media_invalid", { isIngestFailed: true }, true)).toBe(false);
    // An error code left from an import that is no longer failed is not the panel's to show.
    expect(headerShowsIngestFailure("worker_stalled", { isIngestFailed: false }, true)).toBe(true);
    expect(headerShowsIngestFailure(null, { isIngestFailed: false }, false)).toBe(false);
  });

  test("a transient exhausted import remains manually retryable", () => {
    expect(ingestRecoveryAction("ingest_retries_exhausted")).toBe("retry");
  });

  test("a Drive Picker import can't be retried whatever failed, because its token is gone", () => {
    for (const code of [
      "ingest_retries_exhausted",
      "worker_stalled",
      "media_duration_unavailable",
      "credits_exhausted",
      "credits_reservation_released",
      "workspace_processing_capacity_reached",
      "drive_token_expired",
    ]) {
      expect(ingestRecoveryAction(code, true)).toBe("new_upload");
    }
    expect(ingestRecoveryLabel(true)).toBe("Choose the file again");
  });

  test("recovery follows the source, so other imports keep their existing paths", () => {
    expect(ingestRecoveryAction("ingest_retries_exhausted", false)).toBe("retry");
    expect(ingestRecoveryAction("source_provider_access_denied", false)).toBe("new_upload");
    expect(ingestRecoveryLabel(false)).toBe("Upload video instead");
    expect(ingestRecoveryLabel()).toBe("Upload video instead");
  });
});

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const FIRST_RUN_ID = "22222222-2222-4222-8222-222222222222";
const SECOND_RUN_ID = "33333333-3333-4333-8333-333333333333";

function workflowEvent(workflowRunId: string, seq: number) {
  return {
    event: "workflow.stage.updated" as const,
    projectId: PROJECT_ID,
    workflowRunId,
    seq,
    stage: "clip_rendering" as const,
    status: "completed" as const,
    progress: 100,
    errorCode: null,
    emittedAt: `2026-07-10T00:00:0${seq}.000Z`,
  };
}

describe("workflow event state", () => {
  test("ingest identities preserve distinct jobs and reject mixed execution identities", () => {
    const first = { ...workflowEvent(FIRST_RUN_ID, 1), workflowRunId: null, ingestJobId: FIRST_RUN_ID, stage: "ingest" as const };
    const second = { ...first, ingestJobId: SECOND_RUN_ID, seq: 2 };
    expect(parseWorkflowEventMessage(JSON.stringify(first))).toEqual(first);
    expect(parseWorkflowEventMessage(JSON.stringify({ ...first, workflowRunId: FIRST_RUN_ID }))).toBeNull();
    expect(workflowTerminalEventIdentity(first)).toBe(`${FIRST_RUN_ID}:1`);
    expect(projectActivityRows([first, second]).map((event) => event.ingestJobId)).toEqual([SECOND_RUN_ID, FIRST_RUN_ID]);
  });

  test("parses the shared event shape and safely rejects malformed messages", () => {
    const event = workflowEvent(FIRST_RUN_ID, 1);

    expect(parseWorkflowEventMessage(JSON.stringify(event))).toEqual(event);
    expect(parseWorkflowEventMessage("not-json")).toBeNull();
    expect(parseWorkflowEventMessage(JSON.stringify({ event: "wrong" }))).toBeNull();
  });

  test("refreshes two completed runs of the same stage once each", () => {
    const refreshed = new Set<string>();
    const first = workflowEvent(FIRST_RUN_ID, 1);
    const second = workflowEvent(SECOND_RUN_ID, 2);

    expect(
      rememberBoundedIdentity(refreshed, workflowTerminalEventIdentity(first)),
    ).toBe(true);
    expect(
      rememberBoundedIdentity(refreshed, workflowTerminalEventIdentity(first)),
    ).toBe(false);
    expect(
      rememberBoundedIdentity(refreshed, workflowTerminalEventIdentity(second)),
    ).toBe(true);
  });

  test("deduplicates rows and evicts the oldest bounded identity", () => {
    const rows = new Set<string>();
    const first = workflowEvent(FIRST_RUN_ID, 1);
    const second = workflowEvent(FIRST_RUN_ID, 2);
    const third = workflowEvent(FIRST_RUN_ID, 3);

    expect(rememberBoundedIdentity(rows, workflowEventRowIdentity(first), 2)).toBe(
      true,
    );
    expect(rememberBoundedIdentity(rows, workflowEventRowIdentity(first), 2)).toBe(
      false,
    );
    expect(rememberBoundedIdentity(rows, workflowEventRowIdentity(second), 2)).toBe(
      true,
    );
    expect(rememberBoundedIdentity(rows, workflowEventRowIdentity(third), 2)).toBe(
      true,
    );
    expect([...rows]).toEqual([
      workflowEventRowIdentity(second),
      workflowEventRowIdentity(third),
    ]);
  });

  test("collapses duplicate render milestones but preserves distinct runs", () => {
    const progress = {
      ...workflowEvent(FIRST_RUN_ID, 1),
      status: "running" as const,
      progress: 18,
    };
    const childCompleted = { ...progress, seq: 2 };
    const nextMilestone = { ...progress, seq: 3, progress: 26 };
    const anotherRun = {
      ...progress,
      workflowRunId: SECOND_RUN_ID,
      seq: 4,
    };

    expect(
      projectActivityRows([
        progress,
        childCompleted,
        nextMilestone,
        anotherRun,
      ]).map((event) => event.seq),
    ).toEqual([4, 3, 2]);
  });
});

describe("pipeline status copy", () => {
  test("advances adjacent header stages from the same live workflow run", () => {
    const sttCompleted = {
      ...workflowEvent(FIRST_RUN_ID, 8),
      stage: "stt" as const,
    };
    const detectionRunning = {
      ...workflowEvent(FIRST_RUN_ID, 9),
      stage: "moment_detection" as const,
      status: "running" as const,
      progress: 20,
    };
    const oldRenderCompleted = workflowEvent(SECOND_RUN_ID, 10);

    expect(
      mergePipelineStepsWithLiveEvents(
        [
          { label: "Ingest", state: "done" },
          { label: "Transcribe", state: "active", status: "waiting" },
          { label: "Detect", state: "todo" },
          { label: "Render", state: "active", status: "running" },
        ],
        {
          stt: sttCompleted,
          moment_detection: detectionRunning,
          clip_rendering: oldRenderCompleted,
        },
        FIRST_RUN_ID,
      ),
    ).toEqual([
      { label: "Ingest", state: "done" },
      { label: "Transcribe", state: "done", status: "completed" },
      { label: "Detect", state: "active", status: "running" },
      { label: "Render", state: "active", status: "running" },
    ]);
  });

  test("preserves queued, waiting, and running instead of calling all active work running", () => {
    expect(pipelineStepStateWord("active", "queued")).toBe("queued");
    expect(pipelineStepStateWord("active", "waiting")).toBe("waiting");
    expect(pipelineStepStateWord("active", "running")).toBe("running");
  });

  test("shows an automatic ingest retry as retrying, even once the snapshot covers it", () => {
    const retrying = {
      ...workflowEvent(FIRST_RUN_ID, 2),
      workflowRunId: null,
      ingestJobId: FIRST_RUN_ID,
      stage: "ingest_retrying" as const,
      status: "queued" as const,
      progress: 40,
    };
    const at = (lastSeq: number) => ({ lastSeq, ingestJobId: FIRST_RUN_ID });
    expect(mergeIngestWithLiveEvent("queued", retrying, at(1))).toEqual({ status: "queued", word: "Retrying", jobId: FIRST_RUN_ID });
    expect(mergeIngestWithLiveEvent("queued", retrying, at(2))).toEqual({ status: "queued", word: "Retrying", jobId: FIRST_RUN_ID });
    // The snapshot moved past it: its own status names the phase.
    expect(mergeIngestWithLiveEvent("downloading", retrying, at(5))).toEqual({ status: "downloading", word: "Downloading", jobId: FIRST_RUN_ID });
  });
});



describe("live/snapshot merge by sequence", () => {
  const server = { status: "running" as const, progress: 20, errorCode: null };
  const running = (workflowRunId: string, seq: number, progress = 54) => ({
    ...workflowEvent(workflowRunId, seq),
    status: "running" as const,
    progress,
  });

  test("an event the snapshot already covers loses to it, whatever its run", () => {
    expect(mergeStageWithLiveEvent(server, running(FIRST_RUN_ID, 4), { lastSeq: 4, workflowRunId: FIRST_RUN_ID })).toEqual(server);
    expect(mergeStageWithLiveEvent(server, running(FIRST_RUN_ID, 3), { lastSeq: 4, workflowRunId: FIRST_RUN_ID })).toEqual(server);
    expect(mergeStageWithLiveEvent(server, running(SECOND_RUN_ID, 2), { lastSeq: 4, workflowRunId: FIRST_RUN_ID })).toEqual(server);
  });

  test("a newer event of the same run wins", () => {
    expect(mergeStageWithLiveEvent(server, running(FIRST_RUN_ID, 5), { lastSeq: 4, workflowRunId: FIRST_RUN_ID })).toEqual({
      status: "running",
      progress: 54,
      errorCode: null,
    });
    expect(mergeStageWithLiveEvent(server, workflowEvent(FIRST_RUN_ID, 5), { lastSeq: 4, workflowRunId: FIRST_RUN_ID })).toEqual({
      status: "completed",
      progress: 100,
      errorCode: null,
    });
  });

  test("an old run's terminal event arriving after a new run started loses to the snapshot", () => {
    const failedRender = { status: "failed" as const, progress: 20, errorCode: "render_failed" };
    const oldCompletion = workflowEvent(SECOND_RUN_ID, 10);
    expect(mergeStageWithLiveEvent(failedRender, oldCompletion, { lastSeq: 9, workflowRunId: FIRST_RUN_ID })).toEqual(failedRender);
    expect(mergeStageWithLiveEvent(failedRender, oldCompletion, { lastSeq: 9, workflowRunId: null })).toEqual(failedRender);
  });

  test("another run's non-terminal event wins: the next stage is starting before the snapshot refetch", () => {
    const todo = { status: null, progress: 0, errorCode: null };
    const queued = { ...running(SECOND_RUN_ID, 12, 0), status: "queued" as const };
    expect(mergeStageWithLiveEvent(todo, queued, { lastSeq: 11, workflowRunId: FIRST_RUN_ID })).toEqual({
      status: "queued",
      progress: 0,
      errorCode: null,
    });
    expect(liveEventWins(queued, { lastSeq: 11, workflowRunId: null })).toBe(true);
  });

  test("an export rendering beside the clips never moves the Project's percent", () => {
    const run = { workflowRunId: FIRST_RUN_ID, stage: "clip_rendering", status: "running" };
    const own = running(FIRST_RUN_ID, 12, 40), other = running(SECOND_RUN_ID, 13, 90), rest = { stt: workflowEvent(FIRST_RUN_ID, 3) };
    const latest = { ...rest, clip_rendering: other };
    expect(followRenderRun(latest, [own, other], run)).toEqual({ ...rest, clip_rendering: own });
    // Its own event is not on the page yet: the snapshot's percent stands.
    expect(followRenderRun(latest, [other], run)).toEqual(rest);
    // That run ended, or the snapshot's run already had: the next render run takes over.
    expect(followRenderRun(latest, [{ ...own, status: "completed" }, other], run)).toBe(latest);
    expect(followRenderRun(latest, [own, other], { ...run, status: "failed" })).toBe(latest);
    expect(followRenderRun(latest, [own, other], null)).toBe(latest);
  });

  test("a stale snapshot yields to every newer event, and duplicates change nothing", () => {
    const snapshot = { lastSeq: 2, workflowRunId: FIRST_RUN_ID };
    const latest = running(FIRST_RUN_ID, 9, 72);
    const once = mergeStageWithLiveEvent(server, latest, snapshot);
    expect(once).toEqual({ status: "running", progress: 72, errorCode: null });
    expect(mergeStageWithLiveEvent(server, { ...latest }, snapshot)).toEqual(once);
    expect(liveEventWins(undefined, snapshot)).toBe(false);
  });

  test("ingest events follow the same rule", () => {
    const ingest = (seq: number, stage: "ingest_queued" | "ingest_downloading" | "ingest_normalizing" | "ingest_ready" | "ingest", status: "queued" | "running" | "completed" | "failed") => ({
      ...workflowEvent(FIRST_RUN_ID, seq),
      workflowRunId: null,
      ingestJobId: FIRST_RUN_ID,
      stage,
      status,
      progress: 0,
    });
    const snapshot = { lastSeq: 3, ingestJobId: FIRST_RUN_ID };
    // Covered by the snapshot: the snapshot's status stands.
    expect(mergeIngestWithLiveEvent("queued", ingest(3, "ingest_ready", "completed"), snapshot).status).toBe("queued");
    // Newer: the event wins.
    expect(mergeIngestWithLiveEvent("queued", ingest(4, "ingest_downloading", "running"), snapshot)).toEqual({ status: "downloading", word: "Downloading", jobId: FIRST_RUN_ID });
    expect(mergeIngestWithLiveEvent("normalizing", ingest(4, "ingest_ready", "completed"), snapshot).status).toBe("ready");
    expect(mergeIngestWithLiveEvent("normalizing", ingest(4, "ingest", "failed"), snapshot).status).toBe("failed");
    expect(mergeIngestWithLiveEvent("pending", null, snapshot)).toEqual({ status: "pending", word: "Queued", jobId: FIRST_RUN_ID });
  });

  test("another ingest job's terminal never overrides the snapshot's job", () => {
    const failed = { ...workflowEvent(FIRST_RUN_ID, 10), workflowRunId: null, ingestJobId: FIRST_RUN_ID, stage: "ingest" as const, status: "failed" as const, progress: 100 };
    // The cursor stopped at 9, before job A failed at 10; the Project read already saw job B queued.
    const snapshot = { lastSeq: 9, ingestJobId: SECOND_RUN_ID };
    expect(mergeIngestWithLiveEvent("queued", failed, snapshot)).toEqual({ status: "queued", word: "Queued", jobId: SECOND_RUN_ID });
    // An earlier job's event the snapshot covers counts for nothing either.
    const oldPhase = { ...failed, seq: 8, stage: "ingest_downloading" as const, status: "running" as const };
    expect(mergeIngestWithLiveEvent("queued", oldPhase, snapshot)).toEqual({ status: "queued", word: "Queued", jobId: SECOND_RUN_ID });
    // A newer job's start after the snapshot moves the import to that job.
    const third = "44444444-4444-4444-8444-444444444444";
    const started = { ...failed, seq: 12, ingestJobId: third, stage: "ingest_downloading" as const, status: "running" as const };
    expect(mergeIngestWithLiveEvent("queued", started, snapshot)).toEqual({ status: "downloading", word: "Downloading", jobId: third });
  });

  test("the latest ingest event is the newest of any ingest stage", () => {
    const queued = { ...workflowEvent(FIRST_RUN_ID, 3), stage: "ingest_queued" as const };
    const downloading = { ...workflowEvent(FIRST_RUN_ID, 5), stage: "ingest_downloading" as const };
    expect(latestIngestEvent({ ingest_queued: queued, ingest_downloading: downloading, stt: workflowEvent(FIRST_RUN_ID, 9) })).toBe(downloading);
    expect(latestIngestEvent({})).toBeNull();
  });
});

test("a clip's rank follows its score, and editor order breaks a tie", () => {
  const clip = (id: string, viralityScore: number, index: number) => ({ id, viralityScore, index });
  expect([...computeClipRanks([clip("second", 80, 1), clip("first", 80, 0)])]).toEqual([["first", 1], ["second", 2]]);
  // The editor's second pick scored higher than its first.
  expect([...computeClipRanks([clip("first", 70, 0), clip("second", 82, 1)])]).toEqual([["second", 1], ["first", 2]]);
});
