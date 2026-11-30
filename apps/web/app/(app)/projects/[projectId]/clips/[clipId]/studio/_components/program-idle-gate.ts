/**
 * Program-stage edits of a slow Scene Style wait for the editor to go idle (caption-customize spec, Studio performance). A font,
 * case, colour, element or size change rebuilds the template's whole program, which takes up to a second or more on a long clip
 * for the heaviest templates; dragging a colour or stepping a size would queue one such build per step. When the last program
 * build of the template took longer than `SLOW_PROGRAM_MS`, the preview keeps painting the scene it has and builds only the
 * latest input once it has stood for `PROGRAM_IDLE_MS`. A fast template builds at once, and the look stage (outline, shadow) is
 * never gated.
 */

export const SLOW_PROGRAM_MS = 50;
export const PROGRAM_IDLE_MS = 100;

const lastBuildMs = new Map<string, number>();

/** Records how long a program build of `template` took. */
export function recordProgramBuild(template: string, ms: number): void {
  lastBuildMs.set(template, ms);
}

/** Whether the last program build of `template` was slow enough to wait for the editor to go idle (unknown: not slow). */
export function programIsSlow(template: string): boolean {
  return (lastBuildMs.get(template) ?? 0) > SLOW_PROGRAM_MS;
}

/**
 * The program input the preview builds. `target` (pure, for render) is the latest input when it may build at once, else the
 * input settled before it. `offer` (from an effect) settles the latest input at once, or after it has stood for `idleMs`, and then
 * calls `onSettle` so the caller renders again. A different input offered before that time restarts the wait; the same input
 * does not; going back to the settled input cancels it. `offer` takes the target the render chose, so a template whose speed
 * was recorded between the render and the effect is settled as the render decided.
 */
export class ProgramIdleGate<I> {
  private settled: I | null = null;
  private pending: I | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly isSlow: (input: I) => boolean,
    private readonly onSettle: () => void,
    private readonly idleMs = PROGRAM_IDLE_MS,
  ) {}

  private immediate(latest: I | null): boolean {
    return latest === null || this.settled === null || latest === this.settled || !this.isSlow(latest);
  }

  target(latest: I | null): I | null {
    return this.immediate(latest) ? latest : this.settled;
  }

  offer(latest: I | null, target: I | null = this.target(latest)): void {
    if (target === latest || this.immediate(latest)) {
      this.cancel();
      // The render painted the settled input; settling the latest one now needs another render.
      const tell = target !== latest;
      this.settled = latest;
      if (tell) this.onSettle();
      return;
    }
    if (this.pending === latest) return;
    this.cancel();
    this.pending = latest;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.pending = null;
      this.settled = latest;
      this.onSettle();
    }, this.idleMs);
  }

  cancel(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.pending = null;
  }
}
