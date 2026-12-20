/**
 * The processing panel's one overall percent (`.scratch/progress/decision.md`).
 *
 * Each stage runs on a clock against its expected duration `E`: linear to 85 at
 * `E`, then easing toward 97 with time constant `E`. A real percent from the
 * server is a milestone that moves that clock forward, never back. Only the
 * real terminal event gives a stage 100. The overall target is the weighted sum
 * of the stages, kept below 98 until every stage is done.
 *
 * Every function here is pure and depends only on a stage's start, its latest
 * real event and `now`, so a reload lands on the same number.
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

/** The display moves on this tick, by at most this much, and never down. */
export const DISPLAY_TICK_MS = 250;
export const MAX_RISE_PER_TICK = 2.5;

/** Past this multiple of `E` the panel says the stage is taking longer than usual. */
const OVERRUN_FACTOR = 2;

export function expectedStageSeconds(stage: ProgressStage, sourceSeconds: number | null): number {
  const expected = EXPECTED_DURATION[stage];
  if (sourceSeconds === null || !Number.isFinite(sourceSeconds) || sourceSeconds <= 0) return expected.unknownSec;
  return Math.max(expected.floorSec, expected.secPerSourceMinute * (sourceSeconds / 60));
}

/** Local percent after `u` seconds on a stage expected to take `E` seconds. Strictly increasing, below 97. */
export function stageCurve(u: number, E: number): number {
  if (u <= 0) return 0;
  if (u <= E) return (LINEAR_END * u) / E;
  return CEILING - (CEILING - LINEAR_END) * Math.exp(-(u - E) / E);
}

/** The clock time at which the curve reaches `percent`. A percent at or past 97 maps to the time the curve reaches 96. */
export function inverseStageCurve(percent: number, E: number): number {
  const p = Math.min(Math.max(percent, 0), CEILING - 1);
  if (p <= LINEAR_END) return (p / LINEAR_END) * E;
  return E + E * Math.log((CEILING - LINEAR_END) / (CEILING - p));
}

export type StageClockState = "done" | "active" | "failed" | "todo";

export interface StageClock {
  state: StageClockState;
  /** Epoch ms the stage started: the run's `createdAt`, or `project.createdAt` for the import. */
  startedAt: number | null;
  /** The latest real percent the server reported for this stage, and when (`emittedAt`). */
  real: { percent: number; at: number } | null;
}

/** Seconds on the stage's clock: elapsed time, pushed forward by the latest real milestone. */
export function stageClockSeconds(clock: StageClock, E: number, now: number): number {
  const elapsed = clock.startedAt === null ? 0 : Math.max(0, now - clock.startedAt) / 1000;
  if (!clock.real) return elapsed;
  const sinceReal = Math.max(0, now - clock.real.at) / 1000;
  return Math.max(elapsed, inverseStageCurve(clock.real.percent, E) + sinceReal);
}

/** A stage's own percent: 100 only when done, 0 before it starts, otherwise the clock's curve. */
export function stageLocalPercent(clock: StageClock, E: number, now: number): number {
  if (clock.state === "done") return 100;
  if (clock.state === "todo") return 0;
  const real = clock.real ? Math.min(clock.real.percent, CEILING) : 0;
  return Math.max(stageCurve(stageClockSeconds(clock, E, now), E), real);
}

/** Wall time on the stage is past twice its expected duration. */
export function stageOverrunning(clock: StageClock, E: number, now: number): boolean {
  if (clock.state !== "active" || clock.startedAt === null) return false;
  return (now - clock.startedAt) / 1000 > OVERRUN_FACTOR * E;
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
    weighted += weight * stageLocalPercent(clock, expectedStageSeconds(stage, sourceSeconds), now);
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

// --- Anchors from today's payload -------------------------------------

/** The event fields a clock reads. */
export interface ClockEvent {
  workflowRunId: string | null;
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

function epoch(iso: string): number | null {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function milestone(percent: number, at: string): StageClock["real"] {
  const ms = epoch(at);
  return ms === null ? null : { percent, at: ms };
}

/**
 * A workflow stage's clock. The snapshot's run anchors the start
 * (`createdAt`); its own latest event is the real milestone, else the run's
 * stored percent. A live event from a newer run (the next stage starting
 * before the snapshot refetch) anchors on its own `emittedAt`.
 */
export function workflowStageClock(input: {
  state: StageClockState;
  /** The stage's latest event. */
  live: ClockEvent | undefined;
  /** The live event won the merge against the snapshot. */
  liveWins: boolean;
  /** The snapshot's run when it is this stage's run. */
  run: ClockRun | null;
}): StageClock {
  const { state, live, liveWins, run } = input;
  if (state === "todo" || state === "done") return { state, startedAt: null, real: null };
  if (live && liveWins && live.workflowRunId !== run?.workflowRunId) {
    return { state, startedAt: epoch(live.emittedAt), real: milestone(live.progress, live.emittedAt) };
  }
  if (run) {
    const ownEvent = live && live.workflowRunId === run.workflowRunId ? live : null;
    return {
      state,
      startedAt: epoch(run.createdAt),
      real: ownEvent ? milestone(ownEvent.progress, ownEvent.emittedAt) : milestone(run.progress, run.updatedAt),
    };
  }
  return live
    ? { state, startedAt: epoch(live.emittedAt), real: milestone(live.progress, live.emittedAt) }
    : { state, startedAt: null, real: null };
}

/** The import's clock starts with the Project; its latest ingest event is the milestone. */
export function ingestStageClock(input: {
  state: StageClockState;
  projectCreatedAt: string | null;
  live: ClockEvent | null;
}): StageClock {
  const { state, projectCreatedAt, live } = input;
  if (state === "todo" || state === "done") return { state, startedAt: null, real: null };
  return {
    state,
    startedAt: projectCreatedAt === null ? null : epoch(projectCreatedAt),
    real: live ? milestone(live.progress, live.emittedAt) : null,
  };
}
