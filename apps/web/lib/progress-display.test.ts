import { describe, expect, test } from "bun:test";
import { displayFinished, resumeDisplay, seedDisplay, startDisplay, stepDisplay } from "./progress-display";
import { FINISH_TICKS } from "./progress-estimate";

describe("progress display", () => {
  test("rises toward the estimate by at most 2.5 a tick and never falls", () => {
    expect(stepDisplay(startDisplay(10), { target: 50, complete: false }).value).toBe(12.5);
    expect(stepDisplay(startDisplay(10), { target: 4, complete: false }).value).toBe(10);
  });

  test("finishes to 100 within a second and then shows it for a tick", () => {
    let display = startDisplay(40);
    const values: number[] = [];
    while (!displayFinished(display)) {
      display = stepDisplay(display, { target: 100, complete: true });
      values.push(display.value);
    }
    expect(values).toHaveLength(FINISH_TICKS);
    expect(values.at(-2)).toBe(100);
    expect(values.at(-1)).toBe(100);
    expect(values[0]).toBeGreaterThan(40);
  });

  test("a reload resumes from the value shown, never jumping ahead to the estimate", () => {
    expect(seedDisplay(40, 70)).toBe(40);
    expect(seedDisplay(null, 70)).toBe(70);
    // A value from an earlier run that the estimate has fallen below gives way to the estimate.
    expect(seedDisplay(100, 30)).toBe(30);
  });

  test("resumed work starts from the new estimate when it is lower than the floor", () => {
    expect(resumeDisplay(startDisplay(60), 20).value).toBe(20);
    expect(resumeDisplay(startDisplay(10), 20).value).toBe(10);
  });
});
