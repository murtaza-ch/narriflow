import { describe, expect, test } from "bun:test";
import {
  advanceDisplay,
  DISPLAY_TICK_MS,
  expectedStageSeconds,
  ingestStageClock,
  inverseStageCurve,
  MAX_RISE_PER_TICK,
  overallTarget,
  PROGRESS_STAGES,
  type ProgressStage,
  type StageClock,
  stageClockSeconds,
  stageCurve,
  stageLocalPercent,
  stageOverrunning,
  workflowStageClock,
} from "./progress-estimate";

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
});

describe("stage curve", () => {
  test("is linear to 85 at E, then eases toward 97 without reaching it", () => {
    expect(stageCurve(0, 100)).toBe(0);
    expect(stageCurve(-5, 100)).toBe(0);
    expect(stageCurve(50, 100)).toBeCloseTo(42.5, 9);
    expect(stageCurve(100, 100)).toBeCloseTo(85, 9);
    expect(stageCurve(200, 100)).toBeGreaterThan(85);
    expect(stageCurve(2_000, 100)).toBeLessThan(97);
    let previous = -1;
    for (let u = 0; u <= 1_000; u += 0.25) {
      const value = stageCurve(u, 100);
      if (u > 0) expect(value).toBeGreaterThan(previous);
      previous = value;
    }
  });

  test("inverse returns the clock time of a percent", () => {
    for (const percent of [0, 5, 40, 75, 85, 90, 95]) {
      expect(stageCurve(inverseStageCurve(percent, 120), 120)).toBeCloseTo(percent, 6);
    }
    expect(Number.isFinite(inverseStageCurve(100, 120))).toBe(true);
    expect(inverseStageCurve(-10, 120)).toBe(0);
  });

  test("a real milestone moves the clock forward, never back", () => {
    const start = 0;
    const atMilestone = 10_000;
    const clock: StageClock = { state: "active", startedAt: start, milestones: [{ percent: 72, at: atMilestone }] };
    // 72% maps past the 10 s already elapsed.
    expect(stageClockSeconds(clock, 100, atMilestone)).toBeCloseTo(inverseStageCurve(72, 100), 6);
    expect(stageLocalPercent(clock, 100, atMilestone)).toBeCloseTo(72, 6);
    // A low milestone does not pull the clock behind elapsed time.
    const low: StageClock = { state: "active", startedAt: start, milestones: [{ percent: 0, at: 60_000 }] };
    expect(stageClockSeconds(low, 100, 60_000)).toBe(60);
  });

  test("the furthest milestone wins, so a late or out-of-order one never pulls the clock back", () => {
    const early = { percent: 37, at: 0 };
    const late = { percent: 53, at: 30_000 };
    const both: StageClock = { state: "active", startedAt: 0, milestones: [early, late] };
    const reversed: StageClock = { ...both, milestones: [late, early] };
    const onlyEarly: StageClock = { ...both, milestones: [early] };
    // On a 62 s stage the 37% milestone projects past 53% by the time 53% arrives.
    expect(stageClockSeconds(both, 62, 30_000)).toBe(stageClockSeconds(onlyEarly, 62, 30_000));
    expect(stageClockSeconds(reversed, 62, 30_000)).toBe(stageClockSeconds(both, 62, 30_000));
    expect(stageClockSeconds(both, 62, 30_000)).toBeGreaterThan(inverseStageCurve(53, 62));
  });

  test("a clock anchored in the future counts from zero", () => {
    const clock: StageClock = { state: "active", startedAt: 5_000, milestones: [{ percent: 0, at: 6_000 }] };
    expect(stageClockSeconds(clock, 100, 1_000)).toBe(0);
    expect(stageLocalPercent(clock, 100, 1_000)).toBe(0);
  });

  test("only done gives 100; a real 100 on a running stage stays below 97", () => {
    expect(stageLocalPercent({ state: "done", startedAt: null, milestones: [] }, 100, 0)).toBe(100);
    expect(stageLocalPercent({ state: "todo", startedAt: null, milestones: [] }, 100, 0)).toBe(0);
    const running: StageClock = { state: "active", startedAt: 0, milestones: [{ percent: 100, at: 1_000 }] };
    expect(stageLocalPercent(running, 100, 1_000)).toBeLessThanOrEqual(97);
  });

  test("past twice E the stage is overrunning", () => {
    const clock: StageClock = { state: "active", startedAt: 0, milestones: [] };
    expect(stageOverrunning(clock, 60, 120_000)).toBe(false);
    expect(stageOverrunning(clock, 60, 120_001)).toBe(true);
    expect(stageOverrunning({ ...clock, state: "done" }, 60, 999_000)).toBe(false);
    expect(stageOverrunning({ ...clock, startedAt: null }, 60, 999_000)).toBe(false);
  });
});

describe("overall target", () => {
  const done: StageClock = { state: "done", startedAt: null, milestones: [] };
  const todo: StageClock = { state: "todo", startedAt: null, milestones: [] };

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
    const lastStageForever: StageClock = { state: "active", startedAt: 0, milestones: [{ percent: 100, at: 0 }] };
    const almost = overallTarget({ import: done, transcribe: done, detect: done, render: lastStageForever }, 600, 10_000_000);
    expect(almost).toBeLessThan(98);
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

describe("anchors from the payload", () => {
  const RUN = "11111111-1111-4111-8111-111111111111";
  const NEXT_RUN = "22222222-2222-4222-8222-222222222222";
  const OLD_JOB = "33333333-3333-4333-8333-333333333333";
  const NEW_JOB = "44444444-4444-4444-8444-444444444444";
  const run = { workflowRunId: RUN, progress: 20, createdAt: "2026-12-21T10:00:00.000Z", updatedAt: "2026-12-21T10:00:30.000Z" };
  const at = (iso: string) => Date.parse(iso);
  const event = (seq: number, workflowRunId: string | null, progress: number, emittedAt: string, extra: Partial<{ stage: string; status: string; ingestJobId: string }> = {}) => ({
    seq,
    workflowRunId,
    stage: "moment_detection",
    status: "waiting",
    progress,
    emittedAt,
    ...extra,
  });

  test("the snapshot run anchors the start; its stored percent and every one of its events are milestones", () => {
    const first = event(3, RUN, 37, "2026-12-21T10:00:20.000Z");
    const live = event(5, RUN, 53, "2026-12-21T10:00:40.000Z");
    const other = event(4, NEXT_RUN, 90, "2026-12-21T10:00:35.000Z");
    expect(workflowStageClock({ state: "active", events: [first, other], live, liveWins: true, run })).toEqual({
      state: "active",
      startedAt: at(run.createdAt),
      milestones: [
        { percent: 20, at: at(run.updatedAt) },
        { percent: 37, at: at(first.emittedAt) },
        { percent: 53, at: at(live.emittedAt) },
      ],
    });
  });

  test("a stale snapshot run still counts its own newer events", () => {
    const stale = { ...run, progress: 0, updatedAt: run.createdAt };
    const live = event(9, RUN, 54, "2026-12-21T10:02:00.000Z");
    const clock = workflowStageClock({ state: "active", events: [], live, liveWins: true, run: stale });
    expect(clock.milestones).toContainEqual({ percent: 54, at: at(live.emittedAt) });
  });

  test("an old run's terminal event does not count for the snapshot's run", () => {
    const old = event(2, NEXT_RUN, 100, "2026-12-21T09:00:00.000Z", { status: "completed" });
    expect(workflowStageClock({ state: "active", events: [old], live: old, liveWins: false, run }).milestones).toEqual([
      { percent: 20, at: at(run.updatedAt) },
    ]);
  });

  test("the next run starting before the snapshot refetch anchors on its earliest known event", () => {
    const queued = event(12, NEXT_RUN, 0, "2026-12-21T10:05:00.000Z", { status: "queued" });
    const live = event(13, NEXT_RUN, 18, "2026-12-21T10:05:30.000Z", { status: "running" });
    expect(workflowStageClock({ state: "active", events: [queued], live, liveWins: true, run })).toEqual({
      state: "active",
      startedAt: at(queued.emittedAt),
      milestones: [
        { percent: 0, at: at(queued.emittedAt) },
        { percent: 18, at: at(live.emittedAt) },
      ],
    });
  });

  test("done and waiting stages carry no clock", () => {
    expect(workflowStageClock({ state: "done", events: [], live: undefined, liveWins: false, run })).toEqual({ state: "done", startedAt: null, milestones: [] });
    expect(workflowStageClock({ state: "todo", events: [], live: undefined, liveWins: false, run: null })).toEqual({ state: "todo", startedAt: null, milestones: [] });
  });

  test("the import starts at the current job's newest start or phase event, with the Project as fallback", () => {
    const projectCreatedAt = "2026-12-21T10:00:00.000Z";
    const queued = event(1, null, 5, "2026-12-21T10:00:01.000Z", { stage: "ingest_queued", status: "queued", ingestJobId: OLD_JOB });
    const downloading = event(2, null, 10, "2026-12-21T10:00:20.000Z", { stage: "ingest_downloading", status: "running", ingestJobId: OLD_JOB });
    expect(ingestStageClock({ state: "active", projectCreatedAt, events: [downloading, queued] })).toEqual({
      state: "active",
      startedAt: at(downloading.emittedAt),
      milestones: [
        { percent: 10, at: at(downloading.emittedAt) },
        { percent: 5, at: at(queued.emittedAt) },
      ],
    });
    expect(ingestStageClock({ state: "active", projectCreatedAt, events: [] })).toEqual({ state: "active", startedAt: at(projectCreatedAt), milestones: [] });
    expect(ingestStageClock({ state: "active", projectCreatedAt: "not a date", events: [] })).toEqual({ state: "active", startedAt: null, milestones: [] });
  });

  test("a manual re-import starts its import near 0, whatever the failed job had reached", () => {
    const projectCreatedAt = "2026-12-21T09:00:00.000Z";
    const oldJob = [
      event(1, null, 5, "2026-12-21T09:00:01.000Z", { stage: "ingest_queued", status: "queued", ingestJobId: OLD_JOB }),
      event(2, null, 75, "2026-12-21T09:05:00.000Z", { stage: "ingest_normalizing", status: "running", ingestJobId: OLD_JOB }),
      event(3, null, 100, "2026-12-21T09:09:00.000Z", { stage: "ingest", status: "failed", ingestJobId: OLD_JOB }),
    ];
    const retriedAt = "2026-12-21T11:00:00.000Z";
    const newQueued = event(4, null, 5, retriedAt, { stage: "ingest_queued", status: "queued", ingestJobId: NEW_JOB });
    const clock = ingestStageClock({ state: "active", projectCreatedAt, events: [...oldJob, newQueued] });
    expect(clock).toEqual({ state: "active", startedAt: at(retriedAt), milestones: [{ percent: 5, at: at(retriedAt) }] });
    const E = expectedStageSeconds("import", 600);
    expect(stageLocalPercent(clock, E, at(retriedAt) + 1_000)).toBeLessThan(7);
    // Anchored to the Project instead, the same moment would read near the top of the import.
    expect(stageLocalPercent({ ...clock, startedAt: at(projectCreatedAt) }, E, at(retriedAt) + 1_000)).toBeGreaterThan(90);
  });

  test("an import in progress whose newest event ended a job falls back to the Project", () => {
    const failed = event(3, null, 100, "2026-12-21T09:09:00.000Z", { stage: "ingest", status: "failed", ingestJobId: OLD_JOB });
    expect(ingestStageClock({ state: "active", projectCreatedAt: "2026-12-21T09:00:00.000Z", events: [failed] })).toEqual({
      state: "active",
      startedAt: at("2026-12-21T09:00:00.000Z"),
      milestones: [],
    });
  });
});

// --- Replay harness -----------------------------------------------------

/** One server event, `at` seconds after the Project was created. */
interface ReplayEvent {
  at: number;
  stage: ProgressStage;
  status: "queued" | "running" | "waiting" | "completed" | "failed";
  percent: number;
  /** A new run of the stage restarts its clock (a retry, or the next attempt). */
  run?: string;
  /** When the page receives it, if later than it happened (out-of-order delivery). */
  arrives?: number;
}

interface ReplaySample {
  t: number;
  target: number;
  display: number;
  terminal: boolean;
  /** Every active stage's clock is still within its expected duration. */
  withinExpected: boolean;
  overrunning: boolean;
}

/**
 * Plays a timeline through the estimator on the panel's 250 ms tick. Each tick
 * rebuilds every stage's clock from the events received so far, as the panel
 * does from the snapshot and the live events, and moves the display one step.
 * Ticks inside a `hidden` window do not run, like a throttled background tab.
 */
function replay(
  events: readonly ReplayEvent[],
  options: { sourceSeconds: number | null; hidden?: readonly [number, number][] },
): ReplaySample[] {
  const lastAt = Math.max(...events.map((event) => event.arrives ?? event.at));
  const samples: ReplaySample[] = [];
  let display: number | null = null;
  for (let ms = 0; ms <= (lastAt + 10) * 1000; ms += DISPLAY_TICK_MS) {
    const t = ms / 1000;
    if (options.hidden?.some(([from, to]) => t > from && t < to)) continue;
    const clocks = clocksAt(events, t);
    const target = overallTarget(clocks, options.sourceSeconds, ms);
    display = display === null ? target : advanceDisplay(display, target);
    const active = PROGRESS_STAGES.filter((stage) => clocks[stage].state === "active");
    samples.push({
      t,
      target,
      display,
      terminal: clocks.render.state === "done",
      withinExpected: active.every(
        (stage) => stageClockSeconds(clocks[stage], expectedStageSeconds(stage, options.sourceSeconds), ms) <= expectedStageSeconds(stage, options.sourceSeconds),
      ),
      overrunning: active.some((stage) => stageOverrunning(clocks[stage], expectedStageSeconds(stage, options.sourceSeconds), ms)),
    });
  }
  return samples;
}

function clocksAt(events: readonly ReplayEvent[], t: number): Record<ProgressStage, StageClock> {
  // Like the page's latest-per-stage map: the newest event by when it happened, whatever order it arrived in.
  const received = events.filter((event) => (event.arrives ?? event.at) <= t).sort((left, right) => left.at - right.at);
  const clocks: Record<ProgressStage, StageClock> = {
    import: { state: "active", startedAt: 0, milestones: [] },
    transcribe: { state: "todo", startedAt: null, milestones: [] },
    detect: { state: "todo", startedAt: null, milestones: [] },
    render: { state: "todo", startedAt: null, milestones: [] },
  };
  for (const stage of PROGRESS_STAGES) {
    const own = received.filter((event) => event.stage === stage);
    const latest = own.at(-1);
    if (!latest) continue;
    const run = latest.run ?? "first";
    const runStart = own.find((event) => (event.run ?? "first") === run)!.at;
    clocks[stage] = {
      state: latest.status === "completed" ? "done" : latest.status === "failed" ? "failed" : "active",
      // The import's clock starts with the Project; its automatic retries stay one job.
      startedAt: stage === "import" ? 0 : runStart * 1000,
      milestones: own
        .filter((event) => (event.run ?? "first") === run)
        .map((event) => ({ percent: event.percent, at: event.at * 1000 })),
    };
  }
  return clocks;
}

interface MeasuredShape {
  /** Ingest holds at 5% this long (measured 39–135 s). */
  importSeconds: number;
  /** Detection holds at 75% this long (measured 80–115 s). */
  detectStall: number;
  /** Render shows 0% this long (measured 45–100 s). */
  renderWait: number;
  /** Render holds at 72% this long (measured 30–80 s). */
  renderHold: number;
}

/** Today's server events in the shapes measured on dev. */
function measuredTimeline(shape: MeasuredShape, scale = 1): ReplayEvent[] {
  const events: ReplayEvent[] = [{ at: 0, stage: "import", status: "queued", percent: 5 }];
  let t = shape.importSeconds;
  events.push({ at: t, stage: "import", status: "completed", percent: 100 });
  // Speech-to-text: 0 -> 40 -> 100 over about 25 s.
  events.push(
    { at: t, stage: "transcribe", status: "queued", percent: 0 },
    { at: t + 1, stage: "transcribe", status: "running", percent: 0 },
    { at: t + 12, stage: "transcribe", status: "running", percent: 40 },
    { at: t + 25, stage: "transcribe", status: "completed", percent: 100 },
  );
  t += 25;
  // Detection: 20 -> 37 -> 53 -> 75, then the stall.
  events.push(
    { at: t, stage: "detect", status: "queued", percent: 0 },
    { at: t + 3, stage: "detect", status: "waiting", percent: 20 },
    { at: t + 15, stage: "detect", status: "waiting", percent: 37 },
    { at: t + 30, stage: "detect", status: "waiting", percent: 53 },
    { at: t + 45, stage: "detect", status: "waiting", percent: 75 },
    { at: t + 45 + shape.detectStall, stage: "detect", status: "completed", percent: 100 },
  );
  t += 45 + shape.detectStall;
  // Render: 0% for a while, a burst of 18-point steps, a hold at 72, then done.
  events.push({ at: t, stage: "render", status: "queued", percent: 0 }, { at: t + 2, stage: "render", status: "running", percent: 0 });
  t += shape.renderWait;
  for (const [index, percent] of [18, 36, 54, 72].entries()) {
    events.push({ at: t + index * 2, stage: "render", status: "running", percent });
  }
  t += 6 + shape.renderHold;
  events.push({ at: t, stage: "render", status: "completed", percent: 100 });
  return events.map((event) => ({ ...event, at: event.at * scale }));
}

const MEASURED: { name: string; sourceSeconds: number; shape: MeasuredShape }[] = [
  { name: "p50 source (13 min)", sourceSeconds: 777, shape: { importSeconds: 90, detectStall: 100, renderWait: 70, renderHold: 50 } },
  { name: "short source (5 min), fastest shapes", sourceSeconds: 300, shape: { importSeconds: 39, detectStall: 80, renderWait: 45, renderHold: 30 } },
  { name: "long source (20 min), slowest shapes", sourceSeconds: 1200, shape: { importSeconds: 135, detectStall: 115, renderWait: 100, renderHold: 80 } },
  { name: "mid source (10 min)", sourceSeconds: 600, shape: { importSeconds: 60, detectStall: 90, renderWait: 60, renderHold: 40 } },
];

const TICKS_PER_10_SECONDS = 10_000 / DISPLAY_TICK_MS;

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
  const terminalAt = samples[firstTerminal]!.t;
  const finished = samples.find((sample) => sample.display === 100);
  expect(finished).toBeDefined();
  expect(finished!.t - terminalAt).toBeLessThanOrEqual(4);
}

describe("replay over the measured timelines", () => {
  for (const { name, sourceSeconds, shape } of MEASURED) {
    describe(name, () => {
      const samples = replay(measuredTimeline(shape), { sourceSeconds });
      const running = samples.slice(0, samples.findIndex((sample) => sample.terminal));

      test("never moves backwards, rises at most 2.5 a tick, stays below 98 until done, then reaches 100 within 4 s", () => {
        expectCoreInvariants(samples);
      });

      test("the target strictly increases while a stage is active", () => {
        for (let index = 1; index < running.length; index += 1) {
          expect(running[index]!.target).toBeGreaterThan(running[index - 1]!.target);
        }
      });

      test("rises at least 1 point per 10 s while the stages run within their expected time", () => {
        for (let index = TICKS_PER_10_SECONDS; index < running.length; index += 1) {
          const window = running.slice(index - TICKS_PER_10_SECONDS, index + 1);
          if (!window.every((sample) => sample.withinExpected)) continue;
          expect(window.at(-1)!.display - window[0]!.display).toBeGreaterThanOrEqual(1);
        }
      });

      test("never holds flat, even through the detection and render stalls", () => {
        for (let index = TICKS_PER_10_SECONDS; index < running.length; index += 1) {
          expect(running[index]!.display - running[index - TICKS_PER_10_SECONDS]!.display).toBeGreaterThan(0);
        }
      });

      test("is reload-stable: the same known events fix the target, in any order", () => {
        const events = measuredTimeline(shape);
        for (const sample of running.filter((_, index) => index % 97 === 0)) {
          // A reloaded page reads the history again: reordered, with duplicates.
          const seen = events.filter((event) => event.at <= sample.t);
          const reloaded = [...seen].reverse().concat(seen);
          expect(overallTarget(clocksAt(reloaded, sample.t), sourceSeconds, sample.t * 1000)).toBe(sample.target);
        }
      });
    });
  }

  test("the p50 timeline reads like progress: past half by the end of detection, never near done early", () => {
    const samples = replay(measuredTimeline(MEASURED[0]!.shape), { sourceSeconds: 777 });
    const at = (t: number) => samples.find((sample) => sample.t === t)!.display;
    // Render queues at 260 s.
    expect(at(259)).toBeGreaterThan(55);
    expect(at(259)).toBeLessThan(70);
    expect(at(300)).toBeLessThan(85);
  });
});

describe("adversarial timelines", () => {
  const p50 = MEASURED[0]!;

  test("2x slow keeps every invariant and says when a stage runs long", () => {
    const samples = replay(measuredTimeline({ ...p50.shape, detectStall: 400 }, 2), { sourceSeconds: p50.sourceSeconds });
    expectCoreInvariants(samples);
    expect(samples.some((sample) => sample.overrunning)).toBe(true);
  });

  test("4x fast keeps every invariant", () => {
    const samples = replay(measuredTimeline(p50.shape, 0.25), { sourceSeconds: p50.sourceSeconds });
    expectCoreInvariants(samples);
    expect(samples.some((sample) => sample.overrunning)).toBe(false);
  });

  test("a retry reset to 0 holds the bar instead of dropping it", () => {
    const events: ReplayEvent[] = [
      { at: 0, stage: "import", status: "queued", percent: 5 },
      // Automatic ingest retry: the server reports 40, then the next attempt starts back at 5.
      { at: 20, stage: "import", status: "queued", percent: 40 },
      { at: 30, stage: "import", status: "queued", percent: 5 },
      { at: 80, stage: "import", status: "completed", percent: 100 },
      { at: 80, stage: "transcribe", status: "running", percent: 0 },
      { at: 100, stage: "transcribe", status: "completed", percent: 100 },
      { at: 100, stage: "detect", status: "waiting", percent: 20 },
      { at: 200, stage: "detect", status: "completed", percent: 100 },
      { at: 200, stage: "render", status: "running", percent: 54 },
      // The render run is retried as a new run at 0.
      { at: 230, stage: "render", status: "queued", percent: 0, run: "retry" },
      { at: 320, stage: "render", status: "completed", percent: 100, run: "retry" },
    ];
    const samples = replay(events, { sourceSeconds: 600 });
    expectCoreInvariants(samples);
    // The ingest retry is the same job: its 40% still counts, so the reset to 5 moves nothing back.
    const before = samples.find((sample) => sample.t === 29.75)!;
    const after = samples.find((sample) => sample.t === 30)!;
    expect(after.target).toBeGreaterThan(before.target);
    // The render retry is a new run with its own clock: the target falls, and the bar holds.
    const renderBefore = samples.find((sample) => sample.t === 229.75)!;
    const renderAfter = samples.find((sample) => sample.t === 230)!;
    expect(renderAfter.target).toBeLessThan(renderBefore.target);
    expect(renderAfter.display).toBe(renderBefore.display);
  });

  test("a milestone later than the curve predicted never lowers the target", () => {
    // Detection reports 53% at 30 s; on a 300 s source its clock had already passed that.
    const events: ReplayEvent[] = [
      { at: 0, stage: "import", status: "completed", percent: 100 },
      { at: 0, stage: "transcribe", status: "completed", percent: 100 },
      { at: 0, stage: "detect", status: "waiting", percent: 37 },
      { at: 30, stage: "detect", status: "waiting", percent: 53 },
      { at: 200, stage: "detect", status: "completed", percent: 100 },
      { at: 200, stage: "render", status: "completed", percent: 100 },
    ];
    const samples = replay(events, { sourceSeconds: 300 });
    const before = samples.find((sample) => sample.t === 29.75)!;
    const after = samples.find((sample) => sample.t === 30)!;
    expect(after.target).toBeGreaterThan(before.target);
    expectCoreInvariants(samples);
  });

  test("duplicate and out-of-order events change nothing", () => {
    const base = measuredTimeline(p50.shape);
    const reference = replay(base, { sourceSeconds: p50.sourceSeconds });
    const duplicated = replay([...base, ...base], { sourceSeconds: p50.sourceSeconds });
    expect(duplicated.map((sample) => sample.display)).toEqual(reference.map((sample) => sample.display));

    // The 53% milestone arrives after the 75% one.
    const late = base.map((event) => (event.stage === "detect" && event.percent === 53 ? { ...event, arrives: event.at + 20 } : event));
    const shuffled = replay(late, { sourceSeconds: p50.sourceSeconds });
    expectCoreInvariants(shuffled);
    const afterBoth = base.find((event) => event.stage === "detect" && event.percent === 75)!.at + 25;
    expect(shuffled.find((sample) => sample.t === afterBoth)!.target).toBe(reference.find((sample) => sample.t === afterBoth)!.target);
  });

  test("a tab hidden for 60 s catches up at the same pace and never jumps", () => {
    const samples = replay(measuredTimeline(p50.shape), { sourceSeconds: p50.sourceSeconds, hidden: [[150, 210]] });
    expectCoreInvariants(samples);
    const back = samples.findIndex((sample) => sample.t >= 210);
    expect(samples[back]!.display - samples[back - 1]!.display).toBeLessThanOrEqual(MAX_RISE_PER_TICK);
    expect(samples[back]!.target - samples[back - 1]!.target).toBeGreaterThan(MAX_RISE_PER_TICK);
    const caughtUp = samples.slice(back).find((sample) => sample.display === sample.target);
    expect(caughtUp).toBeDefined();
    expect(caughtUp!.t - 210).toBeLessThan(10);
  });
});
