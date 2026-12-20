import { describe, expect, test } from "bun:test";
import {
  advanceDisplay,
  type ClockEvent,
  DISPLAY_TICK_MS,
  expectedStageSeconds,
  foldRunEvents,
  ingestStageClock,
  inverseStageCurve,
  MAX_RISE_PER_TICK,
  mergeRunRecords,
  OVERRUN_FACTOR,
  overallTarget,
  PROGRESS_STAGES,
  type ProgressStage,
  runPauses,
  type StageClock,
  stageClockSeconds,
  stageCurve,
  stageLocalPercent,
  stageOverrunning,
  stageRetrying,
  stageShape,
  STAGE_WEIGHTS,
  workflowStageClock,
} from "./progress-estimate";
import { displayFinished, finishAnimates, startDisplay, stepDisplay } from "./progress-display";

const clock = (partial: Partial<StageClock>): StageClock => ({ state: "active", startedAt: 0, milestones: [], pauses: [], ...partial });
const shape = (E: number, tailRate = 85 / E) => ({ E, tailRate });

describe("expected stage durations", () => {
  test("scale with the source and keep their floors", () => {
    expect(expectedStageSeconds("import", 600)).toBeCloseTo(93, 5);
    expect(expectedStageSeconds("transcribe", 600)).toBeCloseTo(16, 5);
    expect(expectedStageSeconds("detect", 600)).toBeCloseTo(124, 5);
    expect(expectedStageSeconds("render", 600)).toBeCloseTo(116, 5);
    expect(expectedStageSeconds("import", 60)).toBe(45);
    expect(expectedStageSeconds("transcribe", 60)).toBe(10);
    expect(expectedStageSeconds("detect", 60)).toBe(45);
    expect(expectedStageSeconds("render", 60)).toBe(60);
  });

  test("an unknown source length uses the measured p50", () => {
    expect(expectedStageSeconds("import", null)).toBe(150);
    expect(expectedStageSeconds("import", 0)).toBe(150);
    expect(expectedStageSeconds("render", Number.NaN)).toBe(181);
  });

  test("past E a stage keeps a little over one overall point per 10 s, never faster than its linear part", () => {
    const detect = stageShape("detect", 777);
    expect((detect.tailRate * STAGE_WEIGHTS.detect) / 100).toBeCloseTo(0.12, 9);
    // Transcription's 7% share would make 0.12 a second faster than its own linear part on an hour-long source.
    const transcribe = stageShape("transcribe", 3600);
    expect(transcribe.tailRate).toBeCloseTo(85 / 96, 9);
  });
});

describe("stage curve", () => {
  const s = shape(100, 0.5);

  test("is linear to 85 at E, steady to 95, then eases toward 97 without reaching it", () => {
    expect(stageCurve(0, s)).toBe(0);
    expect(stageCurve(-5, s)).toBe(0);
    expect(stageCurve(50, s)).toBeCloseTo(42.5, 9);
    expect(stageCurve(100, s)).toBeCloseTo(85, 9);
    expect(stageCurve(110, s)).toBeCloseTo(90, 9);
    expect(stageCurve(120, s)).toBeCloseTo(95, 9);
    expect(stageCurve(2_000, s)).toBeLessThan(97);
    let previous = -1;
    for (let u = 0; u <= 1_000; u += 0.25) {
      const value = stageCurve(u, s);
      if (u > 0) expect(value).toBeGreaterThan(previous);
      previous = value;
    }
  });

  test("inverse returns the clock time of a percent", () => {
    for (const percent of [0, 5, 40, 75, 85, 90, 95, 96.5]) {
      expect(stageCurve(inverseStageCurve(percent, s), s)).toBeCloseTo(percent, 6);
    }
    expect(Number.isFinite(inverseStageCurve(100, s))).toBe(true);
    expect(inverseStageCurve(-10, s)).toBe(0);
  });

  test("a real milestone moves the clock forward, never back", () => {
    const at = 10_000;
    const ahead = clock({ milestones: [{ percent: 72, at }] });
    // 72% maps past the 10 s already elapsed.
    expect(stageClockSeconds(ahead, s, at)).toBeCloseTo(inverseStageCurve(72, s), 6);
    expect(stageLocalPercent(ahead, s, at)).toBeCloseTo(72, 6);
    // A low milestone does not pull the clock behind elapsed time.
    expect(stageClockSeconds(clock({ milestones: [{ percent: 0, at: 60_000 }] }), s, 60_000)).toBe(60);
  });

  test("the furthest milestone wins, so a late or out-of-order one never pulls the clock back", () => {
    const early = { percent: 37, at: 0 };
    const late = { percent: 53, at: 30_000 };
    const s62 = shape(62);
    const both = clock({ milestones: [early, late] });
    expect(stageClockSeconds(both, s62, 30_000)).toBe(stageClockSeconds(clock({ milestones: [early] }), s62, 30_000));
    expect(stageClockSeconds(clock({ milestones: [late, early] }), s62, 30_000)).toBe(stageClockSeconds(both, s62, 30_000));
    expect(stageClockSeconds(both, s62, 30_000)).toBeGreaterThan(inverseStageCurve(53, s62));
  });

  test("a milestone of unknown time holds the clock at its percent without running on from it", () => {
    const held = clock({ startedAt: 0, milestones: [{ percent: 60, at: Infinity }] });
    expect(stageClockSeconds(held, s, 5_000)).toBeCloseTo(inverseStageCurve(60, s), 9);
    expect(stageClockSeconds(held, s, 20_000)).toBeCloseTo(inverseStageCurve(60, s), 9);
    // Elapsed time takes over once it passes the percent.
    expect(stageClockSeconds(held, s, 90_000)).toBe(90);
  });

  test("a pause takes its time off the clock and off the overrun", () => {
    const paused = clock({ pauses: [[10_000, 40_000]] });
    expect(stageClockSeconds(paused, s, 50_000)).toBe(20);
    const open = clock({ pauses: [[10_000, null]] });
    expect(stageClockSeconds(open, s, 10_000)).toBe(stageClockSeconds(open, s, 99_000));
    expect(stageRetrying(open)).toBe(true);
    expect(stageRetrying(paused)).toBe(false);
    expect(stageOverrunning(clock({ pauses: [[0, 100_000]] }), shape(60), 200_000)).toBe(false);
  });

  test("a clock anchored in the future counts from zero", () => {
    const future = clock({ startedAt: 5_000, milestones: [{ percent: 0, at: 6_000 }] });
    expect(stageClockSeconds(future, s, 1_000)).toBe(0);
    expect(stageLocalPercent(future, s, 1_000)).toBe(0);
  });

  test("only done gives 100; a real 100 on a running stage stays below 97", () => {
    expect(stageLocalPercent(clock({ state: "done" }), s, 0)).toBe(100);
    expect(stageLocalPercent(clock({ state: "todo" }), s, 0)).toBe(0);
    expect(stageLocalPercent(clock({ milestones: [{ percent: 100, at: 1_000 }] }), s, 1_000)).toBeLessThan(97);
  });

  test("past twice E the stage is overrunning", () => {
    const running = clock({});
    expect(stageOverrunning(running, shape(60), 120_000)).toBe(false);
    expect(stageOverrunning(running, shape(60), 120_001)).toBe(true);
    expect(stageOverrunning({ ...running, state: "done" }, shape(60), 999_000)).toBe(false);
    expect(stageOverrunning({ ...running, startedAt: null }, shape(60), 999_000)).toBe(false);
  });
});

describe("overall target", () => {
  const done = clock({ state: "done", startedAt: null });
  const todo = clock({ state: "todo", startedAt: null });

  test("weights the stages by their measured shares", () => {
    expect(overallTarget({ import: done, transcribe: done, detect: todo, render: todo }, 600, 0)).toBeCloseTo(34, 9);
    expect(overallTarget({ import: done, transcribe: done, detect: done, render: todo }, 600, 0)).toBeCloseTo(65, 9);
  });

  test("normalises over the stages a run has", () => {
    expect(overallTarget({ detect: done, render: todo }, 600, 0)).toBeCloseTo((31 / 66) * 100, 9);
    expect(overallTarget({}, 600, 0)).toBe(0);
  });

  test("is 100 only once every stage is done, and below 98 before", () => {
    expect(overallTarget({ import: done, transcribe: done, detect: done, render: done }, 600, 0)).toBe(100);
    const forever = clock({ milestones: [{ percent: 100, at: 0 }] });
    expect(overallTarget({ import: done, transcribe: done, detect: done, render: forever }, 600, 10_000_000)).toBeLessThan(98);
  });
});

describe("display", () => {
  test("rises at most 2.5 points a tick and never falls", () => {
    expect(advanceDisplay(10, 50)).toBe(12.5);
    expect(advanceDisplay(10, 11)).toBe(11);
    expect(advanceDisplay(10, 3)).toBe(10);
    expect(MAX_RISE_PER_TICK).toBe(2.5);
    expect(DISPLAY_TICK_MS).toBe(250);
  });
});

// --- Run records and clocks ---------------------------------------------

const RUN = "11111111-1111-4111-8111-111111111111";
const NEXT_RUN = "22222222-2222-4222-8222-222222222222";
const OLD_JOB = "33333333-3333-4333-8333-333333333333";
const NEW_JOB = "44444444-4444-4444-8444-444444444444";
const at = (iso: string) => Date.parse(iso);
const iso = (seconds: number) => new Date(Date.UTC(2026, 11, 21, 10) + seconds * 1000).toISOString();

function event(seq: number, seconds: number, progress: number, extra: Partial<ClockEvent> = {}): ClockEvent {
  return { seq, workflowRunId: RUN, stage: "moment_detection", status: "waiting", progress, emittedAt: iso(seconds), ...extra };
}
function ingest(seq: number, seconds: number, stage: string, progress: number, extra: Partial<ClockEvent> = {}): ClockEvent {
  const status = stage === "ingest_queued" || stage === "ingest_retrying" ? "queued" : stage === "ingest_ready" ? "completed" : "running";
  return { seq, workflowRunId: null, ingestJobId: OLD_JOB, stage, status, progress, emittedAt: iso(seconds), ...extra };
}

describe("run records", () => {
  test("fold to the same record in any order, with duplicates, and from history and live alike", () => {
    const events = [event(1, 0, 0, { status: "queued" }), event(2, 3, 5), event(3, 15, 13), event(4, 30, 22), event(5, 45, 35)];
    const once = foldRunEvents({}, events);
    expect(foldRunEvents({}, [...events].reverse().concat(events))).toEqual(once);
    expect(mergeRunRecords(foldRunEvents({}, events.slice(0, 3)), foldRunEvents({}, events.slice(2)))).toEqual(once);
  });

  test("keep only milestones no earlier, higher one dominates", () => {
    const record = foldRunEvents({}, [event(1, 0, 40), event(2, 10, 30), event(3, 20, 50)])[`moment_detection:${RUN}`]!;
    expect(record.frontier).toEqual([
      { percent: 40, at: at(iso(0)) },
      { percent: 50, at: at(iso(20)) },
    ]);
  });

  test("a failed event is not progress, and its 100 never counts", () => {
    const record = foldRunEvents({}, [event(1, 0, 20), event(2, 10, 100, { status: "failed" })])[`moment_detection:${RUN}`]!;
    expect(record.frontier).toEqual([{ percent: 20, at: at(iso(0)) }]);
  });

  test("a workflow requeue after work started is a retry: its backoff pauses the clock until the next phase event", () => {
    const events = [
      event(1, 0, 0, { stage: "clip_rendering", status: "queued" }),
      event(2, 2, 0, { stage: "clip_rendering", status: "running" }),
      event(3, 30, 40, { stage: "clip_rendering", status: "running" }),
      event(4, 40, 0, { stage: "clip_rendering", status: "queued" }),
    ];
    const open = foldRunEvents({}, events)[`clip_rendering:${RUN}`];
    expect(runPauses(open)).toEqual([[at(iso(40)), null]]);
    const resumed = foldRunEvents({}, [...events, event(5, 70, 0, { stage: "clip_rendering", status: "running" })])[`clip_rendering:${RUN}`];
    expect(runPauses(resumed)).toEqual([[at(iso(40)), at(iso(70))]]);
    // The first admission's queued event is not a retry.
    expect(runPauses(foldRunEvents({}, events.slice(0, 3))[`clip_rendering:${RUN}`])).toEqual([]);
  });

  test("a requeue whose run started in the history is a retry on the live page too", () => {
    const history = foldRunEvents({}, [
      event(1, 0, 0, { stage: "clip_rendering", status: "queued" }),
      event(2, 2, 0, { stage: "clip_rendering", status: "running" }),
    ]);
    const live = foldRunEvents({}, [event(3, 40, 0, { stage: "clip_rendering", status: "queued" })]);
    expect(runPauses(mergeRunRecords(history, live)[`clip_rendering:${RUN}`])).toEqual([[at(iso(40)), null]]);
    const resumed = foldRunEvents(live, [event(4, 70, 0, { stage: "clip_rendering", status: "running" })]);
    expect(runPauses(mergeRunRecords(history, resumed)[`clip_rendering:${RUN}`])).toEqual([[at(iso(40)), at(iso(70))]]);
  });

  test("a requeue only the history holds, and a restart only the stream delivered, join as one fold", () => {
    const render = (seq: number, seconds: number, status: string) => event(seq, seconds, 0, { stage: "clip_rendering", status });
    const all = [render(12, 0, "queued"), render(13, 2, "running"), render(14, 10, "running"), render(15, 20, "running"), render(16, 30, "queued"), render(17, 60, "running")];
    // The stream delivered 14, then the tab hid; the refetched detail reached 16; the stream resumed with 17.
    const history = foldRunEvents({}, all.slice(0, 5));
    const live = foldRunEvents({}, [all[2]!, all[5]!]);
    const joined = mergeRunRecords(history, live);
    expect(joined).toEqual(foldRunEvents({}, all));
    expect(runPauses(joined[`clip_rendering:${RUN}`])).toEqual([[at(iso(30)), at(iso(60))]]);
    expect(mergeRunRecords(live, history)).toEqual(joined);
  });

  test("an ingest retry's 40% is not a milestone, and the next attempt's phase event ends the pause", () => {
    const events = [
      ingest(1, 0, "ingest_queued", 5),
      ingest(2, 2, "ingest_downloading", 10),
      ingest(3, 20, "ingest_retrying", 40),
      ingest(4, 50, "ingest_downloading", 10),
    ];
    const record = foldRunEvents({}, events)[`ingest:${OLD_JOB}`]!;
    expect(record.frontier.map((milestone) => milestone.percent)).toEqual([5, 10]);
    expect(runPauses(record)).toEqual([[at(iso(20)), at(iso(50))]]);
  });
});

describe("clocks from the payload", () => {
  const run = { workflowRunId: RUN, progress: 20, createdAt: iso(0), updatedAt: iso(500) };

  test("the snapshot run anchors the start; every event of its run is a milestone", () => {
    const records = foldRunEvents({}, [event(3, 20, 37), event(4, 35, 90, { workflowRunId: NEXT_RUN }), event(5, 40, 53)]);
    expect(workflowStageClock({ state: "active", stage: "moment_detection", live: event(5, 40, 53), liveWins: true, run, records })).toEqual({
      state: "active",
      startedAt: at(run.createdAt),
      milestones: [
        { percent: 37, at: at(iso(20)) },
        { percent: 53, at: at(iso(40)) },
      ],
      pauses: [],
    });
  });

  test("the run's stored percent adds a milestone only when no event accounts for it, and never at the row's updatedAt", () => {
    const records = foldRunEvents({}, [event(3, 20, 13)]);
    const clockOf = (progress: number) =>
      workflowStageClock({ state: "active", stage: "moment_detection", live: undefined, liveWins: false, run: { ...run, progress }, records });
    expect(clockOf(13).milestones).toEqual([{ percent: 13, at: at(iso(20)) }]);
    expect(clockOf(30).milestones).toEqual([
      { percent: 13, at: at(iso(20)) },
      { percent: 30, at: Infinity },
    ]);
  });

  test("an old run's terminal event does not count for the snapshot's run", () => {
    const old = event(2, -100, 100, { status: "completed", workflowRunId: NEXT_RUN });
    const records = foldRunEvents({}, [old]);
    expect(workflowStageClock({ state: "active", stage: "moment_detection", live: old, liveWins: false, run: { ...run, progress: 0 }, records }).milestones).toEqual([]);
  });

  test("the next run starting before the snapshot refetch anchors on its earliest known event", () => {
    const queued = event(12, 300, 0, { status: "queued", workflowRunId: NEXT_RUN });
    const live = event(13, 330, 18, { status: "running", workflowRunId: NEXT_RUN });
    const records = foldRunEvents({}, [queued, live]);
    expect(workflowStageClock({ state: "active", stage: "moment_detection", live, liveWins: true, run, records })).toEqual({
      state: "active",
      startedAt: at(queued.emittedAt),
      milestones: [{ percent: 18, at: at(live.emittedAt) }],
      pauses: [],
    });
  });

  test("done and todo stages carry no clock", () => {
    const idle = { startedAt: null, milestones: [], pauses: [] };
    expect(workflowStageClock({ state: "done", stage: "stt", live: undefined, liveWins: false, run, records: {} })).toEqual({ state: "done", ...idle });
    expect(workflowStageClock({ state: "todo", stage: "stt", live: undefined, liveWins: false, run: null, records: {} })).toEqual({ state: "todo", ...idle });
  });

  test("the import starts at the current job's newest start or phase event, else at the job's creation", () => {
    const projectCreatedAt = iso(-10);
    const queued = ingest(1, 1, "ingest_queued", 5);
    const downloading = ingest(2, 20, "ingest_downloading", 10);
    const records = foldRunEvents({}, [downloading, queued]);
    const job = { id: OLD_JOB, createdAt: iso(0) };
    expect(ingestStageClock({ state: "active", projectCreatedAt, job, records })).toEqual({
      state: "active",
      startedAt: at(downloading.emittedAt),
      milestones: [
        { percent: 5, at: at(queued.emittedAt) },
        { percent: 10, at: at(downloading.emittedAt) },
      ],
      pauses: [],
    });
    expect(ingestStageClock({ state: "active", projectCreatedAt, job, records: {} }).startedAt).toBe(at(iso(0)));
    expect(ingestStageClock({ state: "active", projectCreatedAt, job: null, records: {} })).toEqual({ state: "active", startedAt: at(projectCreatedAt), milestones: [], pauses: [] });
    expect(ingestStageClock({ state: "active", projectCreatedAt: "not a date", job: null, records: {} }).startedAt).toBeNull();
  });

  test("a re-import starts at its own job, never at the previous job's failure or milestones", () => {
    const failedJob = [ingest(1, -3599, "ingest_queued", 5), ingest(2, -3300, "ingest_normalizing", 75), ingest(3, -3590, "ingest", 100, { status: "failed" })];
    const records = foldRunEvents({}, failedJob);
    // Job B was created an hour after A failed and has no event yet.
    const job = { id: NEW_JOB, createdAt: iso(0) };
    const current = ingestStageClock({ state: "active", projectCreatedAt: iso(-3600), job, records });
    expect(current).toEqual({ state: "active", startedAt: at(iso(0)), milestones: [], pauses: [] });
    expect(stageLocalPercent(current, stageShape("import", 600), at(iso(1)))).toBeLessThan(2);
    const started = foldRunEvents(records, [ingest(4, 0.5, "ingest_queued", 5, { ingestJobId: NEW_JOB })]);
    expect(ingestStageClock({ state: "active", projectCreatedAt: iso(-3600), job, records: started }).milestones).toEqual([{ percent: 5, at: at(iso(0.5)) }]);
  });

  test("a failed import keeps its job's clock where it stopped", () => {
    const normalizing = ingest(2, -100, "ingest_normalizing", 75);
    const failed = ingest(3, -60, "ingest", 100, { status: "failed" });
    const records = foldRunEvents({}, [normalizing, failed]);
    expect(ingestStageClock({ state: "failed", projectCreatedAt: iso(-3600), job: { id: OLD_JOB, createdAt: iso(-200) }, records }).milestones).toEqual([
      { percent: 75, at: at(normalizing.emittedAt) },
    ]);
  });
});

// --- Replay over Packet B's server schedule -----------------------------

/** One server event, `at` seconds after the Project was created. */
interface ReplayEvent {
  at: number;
  stage: ProgressStage;
  /** The wire stage id: an ingest phase, or the workflow stage. */
  wire: string;
  status: "queued" | "running" | "waiting" | "completed" | "failed";
  percent: number;
  /** When the page receives it, if later than it happened (out-of-order delivery). */
  arrives?: number;
}

interface ReplaySample {
  t: number;
  target: number;
  display: number;
  terminal: boolean;
  /** Every active stage is within twice its expected time. */
  withinTwiceExpected: boolean;
  /** Every active stage is still on its linear or steady part (below 95 locally). */
  onPace: boolean;
  overrunning: boolean;
  retrying: boolean;
  /** Every stage is done too far from 100 to animate: the results take over at once. */
  handedOff: boolean;
}

const WIRE: Record<ProgressStage, string> = { import: "ingest", transcribe: "stt", detect: "moment_detection", render: "clip_rendering" };

function toClockEvents(events: readonly ReplayEvent[]): (ClockEvent & { replay: ReplayEvent })[] {
  return events.map((replay, index) => ({
    seq: index + 1,
    workflowRunId: replay.stage === "import" ? null : `${replay.stage}-run`,
    ingestJobId: replay.stage === "import" ? "job" : undefined,
    stage: replay.wire,
    status: replay.status,
    progress: replay.percent,
    emittedAt: new Date(replay.at * 1000).toISOString(),
    replay,
  }));
}

function clocksAt(events: readonly (ClockEvent & { replay: ReplayEvent })[], t: number): Record<ProgressStage, StageClock> {
  const received = events.filter((event) => (event.replay.arrives ?? event.replay.at) <= t);
  const records = foldRunEvents({}, received);
  const clocks = {} as Record<ProgressStage, StageClock>;
  for (const stage of PROGRESS_STAGES) {
    // Like the page's latest-per-stage map: the newest event by sequence, whatever order it arrived in.
    const latest = received.filter((event) => event.replay.stage === stage).sort((left, right) => left.seq - right.seq).at(-1);
    const state = !latest ? (stage === "import" ? "active" : "todo") : latest.status === "completed" ? "done" : latest.status === "failed" ? "failed" : "active";
    clocks[stage] =
      stage === "import"
        ? ingestStageClock({ state, projectCreatedAt: new Date(0).toISOString(), job: { id: "job", createdAt: new Date(0).toISOString() }, records })
        : workflowStageClock({ state, stage: WIRE[stage], live: latest, liveWins: true, run: null, records });
  }
  return clocks;
}

/**
 * Plays a timeline through the estimator on the panel's 250 ms tick, as the
 * provider does: each tick rebuilds every clock from the events received so
 * far and moves the display one step; a retry's backoff holds it; once every
 * stage is done it finishes to 100 under the cap, or hands off to the results
 * at once when further than 10 points away. Ticks inside a `hidden` window do
 * not run.
 */
function replay(events: readonly ReplayEvent[], options: { sourceSeconds: number | null; hidden?: readonly [number, number][] }): ReplaySample[] {
  const clockEvents = toClockEvents(events);
  const lastAt = Math.max(...events.map((event) => event.arrives ?? event.at));
  const samples: ReplaySample[] = [];
  let display: ReturnType<typeof startDisplay> | null = null;
  for (let ms = 0; ms <= (lastAt + 5) * 1000; ms += DISPLAY_TICK_MS) {
    const t = ms / 1000;
    if (options.hidden?.some(([from, to]) => t > from && t < to)) continue;
    const clocks = clocksAt(clockEvents, t);
    const target = overallTarget(clocks, options.sourceSeconds, ms);
    const active = PROGRESS_STAGES.filter((stage) => clocks[stage].state === "active");
    const retrying = active.some((stage) => stageRetrying(clocks[stage]));
    const complete = PROGRESS_STAGES.every((stage) => clocks[stage].state === "done");
    const handedOff = display !== null && complete && !finishAnimates(display);
    if (display === null) display = startDisplay(target);
    else if (!retrying && !handedOff) display = stepDisplay(display, { target, complete });
    samples.push({
      t,
      target,
      display: display.value,
      terminal: complete,
      withinTwiceExpected: active.every((stage) => !stageOverrunning(clocks[stage], stageShape(stage, options.sourceSeconds), ms)),
      onPace: active.every((stage) => stageLocalPercent(clocks[stage], stageShape(stage, options.sourceSeconds), ms) < 95),
      overrunning: active.some((stage) => stageOverrunning(clocks[stage], stageShape(stage, options.sourceSeconds), ms)),
      retrying,
      handedOff,
    });
    if (displayFinished(display) || handedOff) break;
  }
  return samples;
}

interface ServerShape {
  /** Import wall time: download to 70% of it, then normalizing. */
  importSeconds: number;
  /** Detection's editing call, after its 45 s scan. */
  detectStall: number;
  /** Render: the time until the first clip finishes. */
  renderWait: number;
  /** Render: how long the last clip runs past the others. */
  renderHold: number;
}

/**
 * Packet B's server schedule: ingest reports real download percent (at most 6
 * reports), detection reports `5 + round(25 × settled/total)` while it scans
 * and 35 while it edits, render reports real per-clip encode fractions (at
 * most 3 reports per clip, 5 clips).
 */
function serverTimeline(shape: ServerShape, scale = 1): ReplayEvent[] {
  const events: ReplayEvent[] = [
    { at: 0, stage: "import", wire: "ingest_queued", status: "queued", percent: 5 },
    { at: 2, stage: "import", wire: "ingest_downloading", status: "running", percent: 10 },
  ];
  const download = shape.importSeconds * 0.7;
  let reported = 10;
  for (let report = 1; report <= 6; report += 1) {
    const percent = Math.round(10 + (60 * report) / 6);
    if (percent - reported < 10) continue;
    events.push({ at: 2 + ((download - 2) * report) / 6, stage: "import", wire: "ingest_downloading", status: "running", percent });
    reported = percent;
  }
  events.push(
    { at: download, stage: "import", wire: "ingest_normalizing", status: "running", percent: 75 },
    { at: shape.importSeconds, stage: "import", wire: "ingest_ready", status: "completed", percent: 100 },
  );
  let t = shape.importSeconds;
  events.push(
    { at: t, stage: "transcribe", wire: "stt", status: "queued", percent: 0 },
    { at: t + 1, stage: "transcribe", wire: "stt", status: "running", percent: 0 },
    { at: t + 12, stage: "transcribe", wire: "stt", status: "running", percent: 40 },
    { at: t + 25, stage: "transcribe", wire: "stt", status: "completed", percent: 100 },
  );
  t += 25;
  events.push({ at: t, stage: "detect", wire: "moment_detection", status: "queued", percent: 0 });
  for (const [settled, offset] of [3, 15, 30, 45].entries()) {
    events.push({ at: t + offset, stage: "detect", wire: "moment_detection", status: "waiting", percent: 5 + Math.round((25 * settled) / 3) });
  }
  events.push(
    { at: t + 45, stage: "detect", wire: "moment_detection", status: "waiting", percent: 35 },
    { at: t + 45 + shape.detectStall, stage: "detect", wire: "moment_detection", status: "completed", percent: 100 },
  );
  t += 45 + shape.detectStall;
  events.push(
    { at: t, stage: "render", wire: "clip_rendering", status: "queued", percent: 0 },
    { at: t + 2, stage: "render", wire: "clip_rendering", status: "running", percent: 0 },
  );
  const clips = 5;
  const reports: { at: number; clip: number; fraction: number }[] = [];
  for (let clip = 0; clip < clips; clip += 1) {
    const start = t + 0.4 * shape.renderWait;
    const end = clip < clips - 1 ? t + shape.renderWait + clip * 2 : t + shape.renderWait + 6 + shape.renderHold;
    for (const fraction of [1 / 3, 2 / 3, 1]) reports.push({ at: start + (end - start) * fraction, clip, fraction });
  }
  reports.sort((left, right) => left.at - right.at);
  const fractions = new Array<number>(clips).fill(0);
  let stored = 0;
  for (const report of reports) {
    fractions[report.clip] = report.fraction;
    const percent = Math.round((90 * fractions.reduce((sum, value) => sum + value, 0)) / clips);
    if (percent <= stored) continue;
    stored = percent;
    events.push({ at: report.at, stage: "render", wire: "clip_rendering", status: "running", percent });
  }
  events.push({ at: reports.at(-1)!.at + 0.5, stage: "render", wire: "clip_rendering", status: "completed", percent: 100 });
  return events.map((event) => ({ ...event, at: event.at * scale }));
}

const FIXTURES: { name: string; sourceSeconds: number; shape: ServerShape }[] = [
  { name: "p50 source (13 min)", sourceSeconds: 777, shape: { importSeconds: 90, detectStall: 100, renderWait: 70, renderHold: 50 } },
  { name: "mid source (10 min), fast shapes", sourceSeconds: 600, shape: { importSeconds: 60, detectStall: 80, renderWait: 45, renderHold: 30 } },
  { name: "p50 source, slowest shapes", sourceSeconds: 777, shape: { importSeconds: 135, detectStall: 115, renderWait: 100, renderHold: 80 } },
  { name: "8 min source", sourceSeconds: 480, shape: { importSeconds: 50, detectStall: 85, renderWait: 50, renderHold: 35 } },
  { name: "short source (5 min), detection twice its expected time", sourceSeconds: 300, shape: { importSeconds: 39, detectStall: 80, renderWait: 45, renderHold: 30 } },
  { name: "long source (20 min), slowest shapes", sourceSeconds: 1200, shape: { importSeconds: 135, detectStall: 115, renderWait: 100, renderHold: 80 } },
];

const TICKS_PER_10_SECONDS = 10_000 / DISPLAY_TICK_MS;

function windows(samples: readonly ReplaySample[]): ReplaySample[][] {
  const out: ReplaySample[][] = [];
  for (let index = TICKS_PER_10_SECONDS; index < samples.length; index += 1) out.push(samples.slice(index - TICKS_PER_10_SECONDS, index + 1));
  return out;
}

/** The invariants every timeline keeps, adversarial ones included. */
function expectCoreInvariants(samples: ReplaySample[]) {
  for (let index = 1; index < samples.length; index += 1) {
    const rise = samples[index]!.display - samples[index - 1]!.display;
    expect(rise).toBeGreaterThanOrEqual(0);
    expect(rise).toBeLessThanOrEqual(MAX_RISE_PER_TICK + 1e-9);
  }
  const firstTerminal = samples.findIndex((sample) => sample.terminal);
  expect(firstTerminal).toBeGreaterThan(0);
  for (const sample of samples.slice(0, firstTerminal)) {
    expect(sample.target).toBeLessThan(98);
    expect(sample.display).toBeLessThan(98);
  }
  const terminal = samples[firstTerminal]!;
  const last = samples.at(-1)!;
  if (100 - samples[firstTerminal - 1]!.display > 10) {
    // Too far to animate under the cap: the results take over at once, with no jump drawn.
    expect(last).toBe(terminal);
    expect(last.handedOff).toBe(true);
    return;
  }
  // Within 10 points: 100 within a second, shown for one tick, then the results.
  const finished = samples.find((sample) => sample.display === 100);
  expect(finished).toBeDefined();
  expect(finished!.t - samples[firstTerminal - 1]!.t).toBeLessThanOrEqual(1);
  expect(last.t - finished!.t).toBe(DISPLAY_TICK_MS / 1000);
}

describe("replay over Packet B's server schedule", () => {
  for (const { name, sourceSeconds, shape } of FIXTURES) {
    describe(name, () => {
      const samples = replay(serverTimeline(shape), { sourceSeconds });
      const running = samples.slice(0, samples.findIndex((sample) => sample.terminal));

      test("never moves backwards, rises at most 2.5 a tick, stays below 98 until done, then shows 100 within 1 s", () => {
        expectCoreInvariants(samples);
        expect(samples.at(-1)!.handedOff).toBe(false);
      });

      test("the target strictly increases while a stage is active", () => {
        for (let index = 1; index < running.length; index += 1) {
          expect(running[index]!.target).toBeGreaterThan(running[index - 1]!.target);
        }
      });

      // One point per 10 s holds while the bar has room for it: until a stage
      // passes twice its expected time, while it is on its linear or steady
      // part and the bar is below the 95 knee. A stage's share of the bar is
      // its weight, so a stage that runs long exhausts its steady part before
      // 2E, and the last few points before 98 cannot hold a point per 10 s for
      // a long final clip. There the bar still moves in every window.
      test("rises at least 1 point per 10 s while on pace, and moves in every 10 s window", () => {
        for (const window of windows(running)) {
          const rise = window.at(-1)!.display - window[0]!.display;
          expect(rise).toBeGreaterThan(0);
          if (window.every((sample) => sample.withinTwiceExpected && sample.onPace && sample.display < 95)) {
            expect(rise).toBeGreaterThanOrEqual(1);
          }
        }
      });

      test("is reload-stable: the same known events fix the target, in any order", () => {
        const events = toClockEvents(serverTimeline(shape));
        for (const sample of running.filter((_, index) => index % 97 === 0)) {
          const seen = events.filter((event) => event.replay.at <= sample.t);
          const reloaded = [...seen].reverse().concat(seen);
          expect(overallTarget(clocksAt(reloaded, sample.t), sourceSeconds, sample.t * 1000)).toBe(sample.target);
        }
      });
    });
  }

  test("a stage past twice its expected time says so, and the bar still moves", () => {
    const short = FIXTURES.find((fixture) => fixture.sourceSeconds === 300)!;
    const samples = replay(serverTimeline(short.shape), { sourceSeconds: 300 });
    const over = samples.filter((sample) => sample.overrunning && !sample.terminal);
    expect(over.length).toBeGreaterThan(0);
    expect(over.at(-1)!.display).toBeGreaterThan(over[0]!.display);
  });

  test("the p50 timeline reads like progress: past half by the end of detection, never near done early", () => {
    const samples = replay(serverTimeline(FIXTURES[0]!.shape), { sourceSeconds: 777 });
    const display = (t: number) => samples.find((sample) => sample.t === t)!.display;
    // Render queues at 260 s.
    expect(display(259)).toBeGreaterThan(55);
    expect(display(259)).toBeLessThan(70);
    expect(display(300)).toBeLessThan(85);
  });
});

describe("adversarial timelines", () => {
  const p50 = FIXTURES[0]!;

  test("2x slow keeps every invariant and says when a stage runs long", () => {
    const samples = replay(serverTimeline({ ...p50.shape, detectStall: 400 }, 2), { sourceSeconds: p50.sourceSeconds });
    expectCoreInvariants(samples);
    expect(samples.some((sample) => sample.overrunning)).toBe(true);
  });

  test("4x fast keeps every invariant", () => {
    const samples = replay(serverTimeline(p50.shape, 0.25), { sourceSeconds: p50.sourceSeconds });
    expectCoreInvariants(samples);
    expect(samples.some((sample) => sample.overrunning)).toBe(false);
  });

  test("an ingest retry holds the bar through its backoff and resumes on the next attempt", () => {
    const events: ReplayEvent[] = [
      { at: 0, stage: "import", wire: "ingest_queued", status: "queued", percent: 5 },
      { at: 2, stage: "import", wire: "ingest_downloading", status: "running", percent: 10 },
      { at: 15, stage: "import", wire: "ingest_downloading", status: "running", percent: 30 },
      { at: 20, stage: "import", wire: "ingest_retrying", status: "queued", percent: 40 },
      { at: 50, stage: "import", wire: "ingest_downloading", status: "running", percent: 10 },
      { at: 80, stage: "import", wire: "ingest_ready", status: "completed", percent: 100 },
      { at: 80, stage: "transcribe", wire: "stt", status: "running", percent: 0 },
      { at: 100, stage: "transcribe", wire: "stt", status: "completed", percent: 100 },
      { at: 100, stage: "detect", wire: "moment_detection", status: "waiting", percent: 5 },
      { at: 200, stage: "detect", wire: "moment_detection", status: "completed", percent: 100 },
      { at: 200, stage: "render", wire: "clip_rendering", status: "running", percent: 0 },
      { at: 320, stage: "render", wire: "clip_rendering", status: "completed", percent: 100 },
    ];
    const samples = replay(events, { sourceSeconds: 600 });
    expectCoreInvariants(samples);
    const sample = (t: number) => samples.find((candidate) => candidate.t === t)!;
    // The retry's 40 is not a milestone: the target does not jump.
    expect(sample(20).target - sample(19.75).target).toBeLessThan(0.5);
    // Held through the backoff, target and display.
    expect(sample(20.25).retrying).toBe(true);
    expect(sample(49.75).display).toBe(sample(20.25).display);
    expect(sample(49.75).target).toBeCloseTo(sample(20.25).target, 9);
    // The next attempt resumes the clock where it stopped.
    expect(sample(50.25).retrying).toBe(false);
    expect(sample(55).display).toBeGreaterThan(sample(49.75).display);
  });

  test("a same-run render requeue holds the bar until the next attempt runs", () => {
    const events: ReplayEvent[] = [
      { at: 0, stage: "import", wire: "ingest_ready", status: "completed", percent: 100 },
      { at: 0, stage: "transcribe", wire: "stt", status: "completed", percent: 100 },
      { at: 0, stage: "detect", wire: "moment_detection", status: "completed", percent: 100 },
      { at: 0, stage: "render", wire: "clip_rendering", status: "queued", percent: 0 },
      { at: 2, stage: "render", wire: "clip_rendering", status: "running", percent: 0 },
      { at: 30, stage: "render", wire: "clip_rendering", status: "running", percent: 36 },
      { at: 40, stage: "render", wire: "clip_rendering", status: "queued", percent: 0 },
      { at: 70, stage: "render", wire: "clip_rendering", status: "running", percent: 0 },
      { at: 150, stage: "render", wire: "clip_rendering", status: "completed", percent: 100 },
    ];
    const samples = replay(events, { sourceSeconds: 600 });
    expectCoreInvariants(samples);
    const sample = (t: number) => samples.find((candidate) => candidate.t === t)!;
    expect(sample(45).retrying).toBe(true);
    expect(sample(69.75).display).toBe(sample(40.25).display);
    expect(sample(75).display).toBeGreaterThan(sample(69.75).display);
  });

  test("a milestone later than the curve predicted never lowers the target", () => {
    const events: ReplayEvent[] = [
      { at: 0, stage: "import", wire: "ingest_ready", status: "completed", percent: 100 },
      { at: 0, stage: "transcribe", wire: "stt", status: "completed", percent: 100 },
      { at: 0, stage: "detect", wire: "moment_detection", status: "waiting", percent: 22 },
      { at: 30, stage: "detect", wire: "moment_detection", status: "waiting", percent: 30 },
      { at: 200, stage: "detect", wire: "moment_detection", status: "completed", percent: 100 },
      { at: 200, stage: "render", wire: "clip_rendering", status: "completed", percent: 100 },
    ];
    const samples = replay(events, { sourceSeconds: 300 });
    const sample = (t: number) => samples.find((candidate) => candidate.t === t)!;
    expect(sample(30).target).toBeGreaterThan(sample(29.75).target);
    expectCoreInvariants(samples);
    // Detection and render finish together, far from 100: the results take over without a jump.
    expect(samples.at(-1)!.handedOff).toBe(true);
  });

  test("duplicate and out-of-order events change nothing", () => {
    const base = serverTimeline(p50.shape);
    const reference = replay(base, { sourceSeconds: p50.sourceSeconds });
    const late = base.map((event) => (event.stage === "detect" && event.percent === 22 ? { ...event, arrives: event.at + 20 } : event));
    const shuffled = replay(late, { sourceSeconds: p50.sourceSeconds });
    expectCoreInvariants(shuffled);
    const afterBoth = base.find((event) => event.stage === "detect" && event.percent === 35)!.at + 25;
    expect(shuffled.find((sample) => sample.t === afterBoth)!.target).toBe(reference.find((sample) => sample.t === afterBoth)!.target);
  });

  test("a tab hidden for 60 s catches up at the same pace and never jumps", () => {
    const samples = replay(serverTimeline(p50.shape), { sourceSeconds: p50.sourceSeconds, hidden: [[150, 210]] });
    expectCoreInvariants(samples);
    const back = samples.findIndex((sample) => sample.t >= 210);
    expect(samples[back]!.display - samples[back - 1]!.display).toBeLessThanOrEqual(MAX_RISE_PER_TICK);
    expect(samples[back]!.target - samples[back - 1]!.target).toBeGreaterThan(MAX_RISE_PER_TICK);
    const caughtUp = samples.slice(back).find((sample) => sample.display === sample.target);
    expect(caughtUp).toBeDefined();
    expect(caughtUp!.t - 210).toBeLessThan(10);
  });

  test("the overrun threshold is twice E", () => {
    expect(OVERRUN_FACTOR).toBe(2);
  });
});
