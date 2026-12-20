import { describe, expect, test } from "bun:test";
import {
  displayFinished,
  displayJourney,
  FINISH_GAP,
  finishAnimates,
  readStoredDisplay,
  resumeDisplay,
  seedDisplay,
  startDisplay,
  stepDisplay,
  storeDisplay,
} from "./progress-display";
import { DISPLAY_TICK_MS, MAX_RISE_PER_TICK } from "./progress-estimate";

describe("progress display", () => {
  test("rises toward the estimate by at most 2.5 a tick and never falls", () => {
    expect(stepDisplay(startDisplay(10), { target: 50, complete: false }).value).toBe(12.5);
    expect(stepDisplay(startDisplay(10), { target: 4, complete: false }).value).toBe(10);
  });

  test("from within 10 points, finishes to 100 under the cap within a second, then shows it for a tick", () => {
    let display = startDisplay(100 - FINISH_GAP);
    expect(finishAnimates(display)).toBe(true);
    const values: number[] = [];
    while (!displayFinished(display)) {
      const next = stepDisplay(display, { target: 100, complete: true });
      expect(next.value - display.value).toBeLessThanOrEqual(MAX_RISE_PER_TICK);
      expect(finishAnimates(next)).toBe(true);
      display = next;
      values.push(display.value);
    }
    expect(values.indexOf(100) * DISPLAY_TICK_MS).toBeLessThan(1000);
    expect(values.slice(-2)).toEqual([100, 100]);
  });

  test("further than 10 points from 100, it does not animate: the results take over at once", () => {
    expect(finishAnimates(startDisplay(100 - FINISH_GAP - 0.01))).toBe(false);
    expect(finishAnimates(startDisplay(65))).toBe(false);
  });

  test("a reload resumes from the value shown in the same state, never jumping ahead to the estimate", () => {
    const running = { target: 70, stopped: false };
    expect(seedDisplay({ value: 40, stopped: false }, running)).toBe(40);
    expect(seedDisplay(null, running)).toBe(70);
    // A value the estimate has fallen below gives way to the estimate.
    expect(seedDisplay({ value: 100, stopped: false }, { target: 30, stopped: false })).toBe(30);
    // A failure since the value was shown separates the two views, both ways.
    expect(seedDisplay({ value: 40, stopped: false }, { target: 70, stopped: true })).toBe(70);
    expect(seedDisplay({ value: 40, stopped: true }, running)).toBe(70);
  });

  test("the saved value belongs to one journey: the Project and its current ingest job", () => {
    expect(displayJourney("p", "job-a")).not.toBe(displayJourney("p", "job-b"));
    expect(displayJourney("p", "job-a")).not.toBe(displayJourney("q", "job-a"));
    const store = new Map<string, string>();
    const original = globalThis.sessionStorage;
    Object.defineProperty(globalThis, "sessionStorage", {
      configurable: true,
      value: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value) },
    });
    try {
      storeDisplay(displayJourney("p", "job-a"), { value: 41, stopped: false });
      expect(readStoredDisplay(displayJourney("p", "job-a"))).toEqual({ value: 41, stopped: false });
      expect(readStoredDisplay(displayJourney("p", "job-b"))).toBeNull();
    } finally {
      Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: original });
    }
  });

  test("resumed work starts from the new estimate when it is lower than the floor", () => {
    expect(resumeDisplay(startDisplay(60), 20).value).toBe(20);
    expect(resumeDisplay(startDisplay(10), 20).value).toBe(10);
  });
});
