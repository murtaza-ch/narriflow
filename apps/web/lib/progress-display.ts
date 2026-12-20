/**
 * The overall percent on screen (`.scratch/progress/decision.md` §2). One value
 * per Project page, owned by the page's events provider so a remounted panel
 * keeps it. It rises toward the estimate by at most 2.5 points a tick and never
 * falls while work runs. It holds while the run is stopped or retrying. Once
 * every stage is done it finishes to 100 within a second, and the panel stays
 * until 100 has been on screen.
 */
import { advanceDisplay, FINISH_TICKS } from "./progress-estimate";

export interface ProgressDisplay {
  value: number;
  /** The value the finish started from, while finishing. */
  finishFrom: number | null;
  /** Ticks since the finish started. */
  finishTicks: number;
}

/** A display that starts at `value`: the last value shown, or the estimate on a first view. */
export function startDisplay(value: number): ProgressDisplay {
  return { value, finishFrom: null, finishTicks: 0 };
}

/** One display tick. `target` is the estimate now; `complete` says every stage is done. */
export function stepDisplay(display: ProgressDisplay, input: { target: number; complete: boolean }): ProgressDisplay {
  if (!input.complete) return { value: advanceDisplay(display.value, input.target), finishFrom: null, finishTicks: 0 };
  const finishFrom = display.finishFrom ?? display.value;
  const finishTicks = display.finishTicks + 1;
  // 100 on the tick before the last, so the last tick is spent showing it.
  const share = Math.min(1, finishTicks / (FINISH_TICKS - 1));
  return { value: finishFrom + (100 - finishFrom) * share, finishFrom, finishTicks };
}

/** The finish has shown 100 for a tick: the panel can give way to the results. */
export function displayFinished(display: ProgressDisplay): boolean {
  return display.finishTicks >= FINISH_TICKS;
}

/** Work resumed after a stop: the stop's floor gives way to the new estimate. */
export function resumeDisplay(display: ProgressDisplay, target: number): ProgressDisplay {
  return startDisplay(Math.min(display.value, target));
}

const STORAGE_PREFIX = "narriflow:progress:";

/** The value last shown for this Project in this tab, so a reload resumes from it. */
export function readStoredDisplay(projectId: string): number | null {
  try {
    const raw = globalThis.sessionStorage?.getItem(STORAGE_PREFIX + projectId);
    if (raw === null || raw === undefined) return null;
    const value = Number(JSON.parse(raw)?.value);
    return Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
  } catch {
    return null;
  }
}

export function storeDisplay(projectId: string, value: number): void {
  try {
    globalThis.sessionStorage?.setItem(STORAGE_PREFIX + projectId, JSON.stringify({ value }));
  } catch {
    // Storage may be full or refused; a reload then starts from the estimate.
  }
}

/** Where a mounting page starts: the stored value when the estimate has not fallen below it, else the estimate. */
export function seedDisplay(stored: number | null, target: number): number {
  return stored !== null && stored <= target ? stored : target;
}
