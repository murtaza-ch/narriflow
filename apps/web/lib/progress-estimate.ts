/**
 * The processing panel's one overall percent (`.scratch/progress/decision.md`).
 *
 * Each stage runs on a clock against its expected duration `E`: linear to 85 at
 * `E`, then a steady pace of about one overall point per ten seconds up to 95,
 * then easing toward 97. A real percent from the server is a milestone that
 * moves that clock forward, never back. Only the real terminal event gives a
 * stage 100. The overall target is the weighted sum of the stages, kept below 98
 * until every stage is done.
 *
 * A stage's clock depends only on its start, the milestones known for its run
 * and `now`. The clock takes the furthest milestone, so a late or out-of-order
 * one never pulls it back. An automatic retry pauses the clock until the next
 * attempt starts. Each run keeps a small record (its milestone frontier and its
 * retry marks) that folds the same way from live events and from history, so a
 * reload lands on the same number as the live page.
 */

export type ProgressStage = "import" | "transcribe" | "detect" | "render";

export const PROGRESS_STAGES: readonly ProgressStage[] = ["import", "transcribe", "detect", "render"];

/** Measured time shares on dev (clip mode). A caption-only run has the same four stages. */
export const STAGE_WEIGHTS: Record<ProgressStage, number> = {
  import: 27,
  transcribe: 7,
  detect: 31,
  render: 35,
};

/** Expected seconds per stage: a floor, seconds per source-minute, and the measured p50 when the source length is unknown. */
const EXPECTED_DURATION: Record<ProgressStage, { floorSec: number; secPerSourceMinute: number; unknownSec: number }> = {
  import: { floorSec: 45, secPerSourceMinute: 9.3, unknownSec: 150 },
  transcribe: { floorSec: 10, secPerSourceMinute: 1.6, unknownSec: 36 },
  detect: { floorSec: 45, secPerSourceMinute: 12.4, unknownSec: 164 },
  render: { floorSec: 60, secPerSourceMinute: 11.6, unknownSec: 181 },
};

const LINEAR_END = 85;
const CEILING = 97;
/** Past `E` the curve keeps a steady pace up to here, then eases toward the ceiling with time constant `E`. */
const TAIL_STEADY_END = 95;
/**
 * The steady pace past `E`, in overall points per second: a little over one
 * point every ten seconds, so a stage running late still moves the bar. A
 * stage's band is its weight, so the pace lasts `10 × weight / 0.12` local
 * points' worth of seconds before the approach takes over.
 */
const TAIL_OVERALL_RATE = 0.12;

/** The display moves on this tick, by at most this much, and never down. */
export const DISPLAY_TICK_MS = 250;
export const MAX_RISE_PER_TICK = 2.5;
/** Once every stage is done, the display finishes in this many ticks (one second). */
export const FINISH_TICKS = 4;

/** Past this multiple of `E` the panel says the stage is taking longer than usual. */
export const OVERRUN_FACTOR = 2;

export function expectedStageSeconds(stage: ProgressStage, sourceSeconds: number | null): number {
  const expected = EXPECTED_DURATION[stage];
  if (sourceSeconds === null || !Number.isFinite(sourceSeconds) || sourceSeconds <= 0) return expected.unknownSec;
  return Math.max(expected.floorSec, expected.secPerSourceMinute * (sourceSeconds / 60));
}

/** The curve's shape for one stage: its expected duration and its steady tail pace in local points per second. */
export interface StageShape {
  E: number;
  tailRate: number;
}

export function stageShape(stage: ProgressStage, sourceSeconds: number | null): StageShape {
  const E = expectedStageSeconds(stage, sourceSeconds);
  // Never slower than the linear part would have been; a light stage never outpaces it.
  return { E, tailRate: Math.min(LINEAR_END / E, (TAIL_OVERALL_RATE * 100) / STAGE_WEIGHTS[stage]) };
}

/**
 * Local percent after `u` seconds: linear to 85 at `E`, then a steady pace to
 * 95, then an approach toward 97 with time constant `E`. Strictly increasing,
 * below 97.
 */
export function stageCurve(u: number, shape: StageShape): number {
  const { E, tailRate } = shape;
  if (u <= 0) return 0;
  if (u <= E) return (LINEAR_END * u) / E;
  const steadyFor = (TAIL_STEADY_END - LINEAR_END) / tailRate;
  if (u <= E + steadyFor) return LINEAR_END + tailRate * (u - E);
  return CEILING - (CEILING - TAIL_STEADY_END) * Math.exp(-(u - E - steadyFor) / E);
}

/** The clock time at which the curve reaches `percent`. A percent at or past 97 maps to the time the curve reaches 96.9. */
export function inverseStageCurve(percent: number, shape: StageShape): number {
  const { E, tailRate } = shape;
  const p = Math.min(Math.max(percent, 0), CEILING - 0.1);
  if (p <= LINEAR_END) return (p / LINEAR_END) * E;
  const steadyFor = (TAIL_STEADY_END - LINEAR_END) / tailRate;
  if (p <= TAIL_STEADY_END) return E + (p - LINEAR_END) / tailRate;
  return E + steadyFor + E * Math.log((CEILING - TAIL_STEADY_END) / (CEILING - p));
}

export type StageClockState = "done" | "active" | "failed" | "todo";

export interface Milestone {
  percent: number;
  /**
   * Epoch ms the percent was reported (`emittedAt`). `Infinity` when the
   * report's time is unknown: the clock is held at the percent without running
   * on from it.
   */
  at: number;
}

/** A backoff between an automatic retry and the next attempt's start; open while it lasts. */
export type Pause = readonly [start: number, end: number | null];

export interface StageClock {
  state: StageClockState;
  /** Epoch ms the stage started: the run's `createdAt`, the import job's newest start, or the Project's `createdAt`. */
  startedAt: number | null;
  /** The real percents known for this stage's run, none dominated by another. */
  milestones: readonly Milestone[];
  /** Automatic-retry backoffs; time inside them does not count. */
  pauses: readonly Pause[];
}

/** Milliseconds from `from` to `now` that fall outside every pause. */
function activeMs(from: number, now: number, pauses: readonly Pause[]): number {
  let span = Math.max(0, now - from);
  for (const [start, end] of pauses) {
    const overlap = Math.min(end ?? now, now) - Math.max(start, from);
    if (overlap > 0) span -= overlap;
  }
  return Math.max(0, span);
}

/** Seconds on the stage's clock: active time since the start, pushed forward by the furthest real milestone. */
export function stageClockSeconds(clock: StageClock, shape: StageShape, now: number): number {
  let seconds = clock.startedAt === null ? 0 : activeMs(clock.startedAt, now, clock.pauses) / 1000;
  for (const milestone of clock.milestones) {
    seconds = Math.max(seconds, inverseStageCurve(milestone.percent, shape) + activeMs(milestone.at, now, clock.pauses) / 1000);
  }
  return seconds;
}

/** A stage's own percent: 100 only when done, 0 before it starts, otherwise the clock's curve. */
export function stageLocalPercent(clock: StageClock, shape: StageShape, now: number): number {
  if (clock.state === "done") return 100;
  if (clock.state === "todo") return 0;
  const real = Math.min(Math.max(0, ...clock.milestones.map((milestone) => milestone.percent)), CEILING - 0.1);
  return Math.max(stageCurve(stageClockSeconds(clock, shape, now), shape), real);
}

/** Active time on the stage is past twice its expected duration. */
export function stageOverrunning(clock: StageClock, shape: StageShape, now: number): boolean {
  if (clock.state !== "active" || clock.startedAt === null) return false;
  return activeMs(clock.startedAt, now, clock.pauses) / 1000 > OVERRUN_FACTOR * shape.E;
}

/** The stage is in an automatic retry's backoff. */
export function stageRetrying(clock: StageClock): boolean {
  return clock.state === "active" && clock.pauses.at(-1)?.[1] === null;
}

/**
 * Keeps an unfinished run below 98 without flattening it: identity up to 95,
 * then a strictly increasing approach to 98 that it never reaches.
 */
function belowFinish(percent: number): number {
  const knee = 95;
  const headroom = 3;
  if (percent <= knee) return percent;
  return knee + headroom * (1 - Math.exp(-(percent - knee) / headroom));
}

/**
 * The overall target: each present stage's local percent weighted by its share,
 * normalised over the stages the run has. 100 only once every stage is done.
 */
export function overallTarget(
  stages: Partial<Record<ProgressStage, StageClock>>,
  sourceSeconds: number | null,
  now: number,
): number {
  let weightSum = 0;
  let weighted = 0;
  let allDone = true;
  for (const stage of PROGRESS_STAGES) {
    const clock = stages[stage];
    if (!clock) continue;
    const weight = STAGE_WEIGHTS[stage];
    weightSum += weight;
    weighted += weight * stageLocalPercent(clock, stageShape(stage, sourceSeconds), now);
    if (clock.state !== "done") allDone = false;
  }
  if (weightSum === 0) return 0;
  if (allDone) return 100;
  return belowFinish(weighted / weightSum);
}

/** One display tick: rise toward the target by at most 2.5 points, never fall. */
export function advanceDisplay(current: number, target: number): number {
  if (target <= current) return current;
  return Math.min(target, current + MAX_RISE_PER_TICK);
}

// --- Run records --------------------------------------------------------

/** The event fields a clock reads. */
export interface ClockEvent {
  seq: number;
  workflowRunId: string | null;
  ingestJobId?: string;
  stage: string;
  status: string;
  progress: number;
  emittedAt: string;
}

/** The snapshot's run fields a clock reads. */
export interface ClockRun {
  workflowRunId: string;
  progress: number;
  createdAt: string;
  updatedAt: string;
}

type MarkKind = "phase" | "retry" | "queued";

interface RunMark {
  seq: number;
  at: number;
  kind: MarkKind;
}

/**
 * What a run (or an ingest job) needs for its clock, bounded and lossless for
 * the estimate: the milestones no other dominates (a higher percent reported
 * earlier dominates), every retry with the phase event that ended it, and the
 * import's newest start.
 */
export interface RunRecord {
  frontier: readonly Milestone[];
  marks: readonly RunMark[];
  earliestAt: number | null;
  newestStart: { seq: number; at: number } | null;
}

export type RunRecords = Readonly<Record<string, RunRecord>>;

const EMPTY_RECORD: RunRecord = { frontier: [], marks: [], earliestAt: null, newestStart: null };

function epoch(iso: string): number | null {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

export function isIngestStage(stage: string): boolean {
  return stage === "ingest" || stage.startsWith("ingest_");
}

/** One record per Workflow Run per stage, and one per ingest job. */
export function runRecordKey(event: Pick<ClockEvent, "stage" | "workflowRunId" | "ingestJobId">): string {
  return isIngestStage(event.stage) ? `ingest:${event.ingestJobId ?? ""}` : `${event.stage}:${event.workflowRunId ?? ""}`;
}

const INGEST_START_STAGES = new Set(["ingest_queued", "ingest_downloading", "ingest_normalizing"]);
const INGEST_PHASE_STAGES = new Set(["ingest_downloading", "ingest_normalizing"]);

/** How an event moves its run's clock: a milestone, a mark, an import start. */
function classify(event: ClockEvent): { milestone: boolean; mark: MarkKind | null; start: boolean } {
  if (event.status === "failed") return { milestone: false, mark: null, start: false };
  if (isIngestStage(event.stage)) {
    // The retry's percent is not progress: the next attempt starts over.
    if (event.stage === "ingest_retrying") return { milestone: false, mark: "retry", start: false };
    return {
      milestone: true,
      mark: INGEST_PHASE_STAGES.has(event.stage) ? "phase" : null,
      start: INGEST_START_STAGES.has(event.stage),
    };
  }
  if (event.status === "queued") return { milestone: false, mark: "queued", start: false };
  if (event.status === "running" || event.status === "waiting") return { milestone: true, mark: "phase", start: false };
  return { milestone: true, mark: null, start: false };
}

function addMilestone(frontier: readonly Milestone[], next: Milestone): readonly Milestone[] {
  if (frontier.some((kept) => kept.percent >= next.percent && kept.at <= next.at)) return frontier;
  return [...frontier.filter((kept) => !(next.percent >= kept.percent && next.at <= kept.at)), next].sort(
    (left, right) => left.at - right.at,
  );
}

/**
 * Keeps every retry and admission (`queued`) mark and the phase events that
 * bound them: the first phase event, and the first after each retry or
 * admission. Whether a workflow `queued` is a retry depends on a phase event
 * before it, which another part of the history may hold, so the record keeps
 * it as it came and `runPauses` decides. Compacting a part keeps every phase
 * event the whole needs, so live and history records merge losslessly.
 */
function compactMarks(marks: readonly RunMark[]): RunMark[] {
  const bySeq = [...new Map(marks.map((mark) => [mark.seq, mark])).values()].sort((left, right) => left.seq - right.seq);
  const kept: RunMark[] = [];
  let boundary = true;
  for (const mark of bySeq) {
    if (mark.kind !== "phase") {
      kept.push(mark);
      boundary = true;
    } else if (boundary) {
      kept.push(mark);
      boundary = false;
    }
  }
  return kept;
}

function foldEvent(record: RunRecord, event: ClockEvent): RunRecord {
  const at = epoch(event.emittedAt);
  if (at === null) return record;
  const { milestone, mark, start } = classify(event);
  return {
    frontier: milestone ? addMilestone(record.frontier, { percent: event.progress, at }) : record.frontier,
    marks: mark ? compactMarks([...record.marks, { seq: event.seq, at, kind: mark }]) : record.marks,
    earliestAt: record.earliestAt === null ? at : Math.min(record.earliestAt, at),
    newestStart: start && (!record.newestStart || event.seq > record.newestStart.seq) ? { seq: event.seq, at } : record.newestStart,
  };
}

/** Folds events into their runs' records. Order-free and idempotent for the frontier and the start. */
export function foldRunEvents(records: RunRecords, events: readonly ClockEvent[]): RunRecords {
  if (events.length === 0) return records;
  const next: Record<string, RunRecord> = { ...records };
  for (const event of [...events].sort((left, right) => left.seq - right.seq)) {
    const key = runRecordKey(event);
    next[key] = foldEvent(next[key] ?? EMPTY_RECORD, event);
  }
  return next;
}

function mergeRecord(left: RunRecord, right: RunRecord): RunRecord {
  const starts = [left.newestStart, right.newestStart].filter((start) => start !== null);
  const earliest = [left.earliestAt, right.earliestAt].filter((at) => at !== null);
  return {
    frontier: right.frontier.reduce(addMilestone, left.frontier),
    marks: compactMarks([...left.marks, ...right.marks]),
    earliestAt: earliest.length ? Math.min(...earliest) : null,
    newestStart: starts.length ? starts.reduce((newest, start) => (start.seq > newest.seq ? start : newest)) : null,
  };
}

/** The records of history and of the live stream, joined as if every event had been folded once. */
export function mergeRunRecords(left: RunRecords, right: RunRecords): RunRecords {
  const merged: Record<string, RunRecord> = { ...left };
  for (const [key, record] of Object.entries(right)) {
    const existing = merged[key];
    merged[key] = existing ? mergeRecord(existing, record) : record;
  }
  return merged;
}

/**
 * A run's retry backoffs: from each retry to the next attempt's phase event,
 * open until it arrives. A workflow `queued` after the run has started is a
 * requeue, so a retry too; before it, it is the first admission.
 */
export function runPauses(record: RunRecord | undefined): Pause[] {
  const pauses: Pause[] = [];
  let start: number | null = null;
  let started = false;
  for (const mark of record?.marks ?? []) {
    if ((mark.kind === "retry" || (mark.kind === "queued" && started)) && start === null) start = mark.at;
    if (mark.kind === "phase") {
      started = true;
      if (start !== null) pauses.push([start, mark.at]);
      start = null;
    }
  }
  if (start !== null) pauses.push([start, null]);
  return pauses;
}

// --- Clocks from today's payload ----------------------------------------

const IDLE: Pick<StageClock, "startedAt" | "milestones" | "pauses"> = { startedAt: null, milestones: [], pauses: [] };

/**
 * A workflow stage's clock. The snapshot's run anchors the start (`createdAt`)
 * and its record supplies every known milestone and retry. The run's stored
 * percent counts only when no event of the run already accounts for it: a
 * render overlay carries the newest event's percent without that event's time.
 * A live event from another run (the next stage starting before the snapshot
 * refetch) puts the clock on that run, anchored at its earliest known event.
 */
export function workflowStageClock(input: {
  state: StageClockState;
  /** The workflow stage id (`stt`, `moment_detection`, `clip_rendering`). */
  stage: string;
  /** The stage's latest event. */
  live: ClockEvent | undefined;
  /** The latest event won the merge against the snapshot. */
  liveWins: boolean;
  /** The snapshot's run when it is this stage's run. */
  run: ClockRun | null;
  records: RunRecords;
}): StageClock {
  const { state, stage, live, liveWins, run, records } = input;
  if (state === "todo" || state === "done") return { state, ...IDLE };
  const runId = live && (liveWins || !run) ? live.workflowRunId : (run?.workflowRunId ?? null);
  const record = records[`${stage}:${runId ?? ""}`];
  const frontier = record?.frontier ?? [];
  const pauses = runPauses(record);
  if (run && run.workflowRunId === runId) {
    // The stored percent is the newest event's at or below the cursor, which the
    // history almost always holds. Without it the report's time is unknown, and
    // the run row's `updatedAt` would date it to the row's last write.
    const accounted = frontier.some((milestone) => milestone.percent >= run.progress);
    return {
      state,
      startedAt: epoch(run.createdAt),
      milestones: accounted || run.progress <= 0 ? frontier : addMilestone(frontier, { percent: run.progress, at: Infinity }),
      pauses,
    };
  }
  return { state, startedAt: record?.earliestAt ?? null, milestones: frontier, pauses };
}

/**
 * The import's clock covers the current ingest job: the one the newest ingest
 * event belongs to. It starts at that job's newest start or phase event, or
 * with the Project when none is known. A finished job's events say nothing
 * about a new import except that it started after them, so an import in
 * progress whose newest event is terminal starts from that event, with none of
 * the old job's milestones. A failed import keeps its job's clock, where it
 * stopped.
 */
export function ingestStageClock(input: {
  state: StageClockState;
  projectCreatedAt: string | null;
  /** The newest ingest event of any ingest stage. */
  latest: ClockEvent | null;
  records: RunRecords;
}): StageClock {
  const { state, projectCreatedAt, latest, records } = input;
  if (state === "todo" || state === "done") return { state, ...IDLE };
  const projectStart = projectCreatedAt === null ? null : epoch(projectCreatedAt);
  if (!latest) return { state, startedAt: projectStart, milestones: [], pauses: [] };
  if (state === "active" && (latest.status === "completed" || latest.status === "failed")) {
    return { state, startedAt: epoch(latest.emittedAt) ?? projectStart, milestones: [], pauses: [] };
  }
  const record = records[runRecordKey(latest)];
  return {
    state,
    startedAt: record?.newestStart?.at ?? projectStart,
    milestones: record?.frontier ?? [],
    pauses: runPauses(record),
  };
}
