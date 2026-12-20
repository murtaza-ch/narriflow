/**
 * The overall percent on screen (`.scratch/progress/decision.md` §2). One value
 * per Project page, owned by the page's events provider so a remounted panel
 * keeps it. It rises toward the estimate by at most 2.5 points a tick and never
 * falls while work runs. It holds while the run is stopped or retrying.
 *
 * Once every stage is done it finishes under the same cap: from within 10
 * points of 100 it reaches 100 within a second and shows it for one tick before
 * the results take its place. Further away (a hidden tab, a very fast finish)
 * it does not animate: the panel gives way to the results at once, so the bar
 * never jumps.
 */
import { advanceDisplay, MAX_RISE_PER_TICK } from "./progress-estimate";

/** The largest gap to 100 the bar animates when every stage is done: four capped ticks. */
export const FINISH_GAP = 4 * MAX_RISE_PER_TICK;

export interface ProgressDisplay {
  value: number;
  /** Ticks the bar has shown 100 for, once every stage is done. */
  fullTicks: number;
}

/** A display that starts at `value`: the last value shown, or the estimate on a first view. */
export function startDisplay(value: number): ProgressDisplay {
  return { value, fullTicks: 0 };
}

/** One display tick. `target` is the estimate now; `complete` says every stage is done. */
export function stepDisplay(display: ProgressDisplay, input: { target: number; complete: boolean }): ProgressDisplay {
  if (!input.complete) return { value: advanceDisplay(display.value, input.target), fullTicks: 0 };
  if (display.value >= 100) return { value: 100, fullTicks: display.fullTicks + 1 };
  return { value: advanceDisplay(display.value, 100), fullTicks: 0 };
}

/** With every stage done, whether the bar animates to 100 or hands off at once. */
export function finishAnimates(display: ProgressDisplay): boolean {
  return 100 - display.value <= FINISH_GAP;
}

/** The bar has shown 100 for a tick: the panel can give way to the results. */
export function displayFinished(display: ProgressDisplay): boolean {
  return display.fullTicks >= 1;
}

/** Work resumed after a stop or a finish: the floor gives way to the new estimate. */
export function resumeDisplay(display: ProgressDisplay, target: number): ProgressDisplay {
  return startDisplay(Math.min(display.value, target));
}

/**
 * Where the saved value belongs: one processing journey of a Project, from an
 * ingest job through its stages. A new job starts a new journey.
 */
export function displayJourney(projectId: string, ingestJobId: string | null): string {
  return `narriflow:progress:${projectId}:${ingestJobId ?? "none"}`;
}

export interface StoredDisplay {
  value: number;
  /** The run was stopped when the value was shown. */
  stopped: boolean;
}

/** The value last shown for this journey in this tab, so a reload resumes from it. */
export function readStoredDisplay(journey: string): StoredDisplay | null {
  try {
    const raw = globalThis.sessionStorage?.getItem(journey);
    if (raw === null || raw === undefined) return null;
    const parsed = JSON.parse(raw) as { value?: unknown; stopped?: unknown };
    const value = Number(parsed?.value);
    if (!Number.isFinite(value) || value < 0 || value > 100) return null;
    return { value, stopped: parsed.stopped === true };
  } catch {
    return null;
  }
}

export function storeDisplay(journey: string, stored: StoredDisplay): void {
  try {
    globalThis.sessionStorage?.setItem(journey, JSON.stringify(stored));
  } catch {
    // Storage may be full or refused; a reload then starts from the estimate.
  }
}

/**
 * Where a mounting page starts: the stored value when it was shown in the same
 * state (running, or stopped) and the estimate has not fallen below it, else
 * the estimate. A failure since the value was shown separates the two views.
 */
export function seedDisplay(stored: StoredDisplay | null, current: { target: number; stopped: boolean }): number {
  return stored !== null && stored.stopped === current.stopped && stored.value <= current.target ? stored.value : current.target;
}
