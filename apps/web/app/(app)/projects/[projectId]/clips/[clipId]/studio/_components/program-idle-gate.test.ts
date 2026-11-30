import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { PROGRAM_IDLE_MS, ProgramIdleGate, SLOW_PROGRAM_MS, programIsSlow, recordProgramBuild } from "./program-idle-gate";

/** Inputs by name; "slow:*" ones belong to a template whose last program build was slow. */
type Input = { readonly name: string };
const input = (name: string): Input => ({ name });

describe("ProgramIdleGate: a slow template's program edits wait for the editor to go idle", () => {
  let settles = 0;
  let gate: ProgramIdleGate<Input>;
  /** One render and its effect, as the hook runs them: the target is read, then the input is offered. */
  const render = (latest: Input | null) => {
    const target = gate.target(latest);
    gate.offer(latest, target);
    return target;
  };

  beforeEach(() => {
    jest.useFakeTimers();
    settles = 0;
    gate = new ProgramIdleGate<Input>((candidate) => candidate.name.startsWith("slow"), () => settles++);
  });
  afterEach(() => {
    gate.cancel();
    jest.useRealTimers();
  });

  test("the first input and a fast template's inputs build at once", () => {
    const first = input("slow:a");
    expect(render(first)).toBe(first);
    const fast = input("fast:b");
    expect(render(fast)).toBe(fast);
    expect(settles).toBe(0);
  });

  test("a slow template keeps the scene it has, then builds only the latest input once it has stood for the idle time", () => {
    const shown = input("slow:a");
    render(shown);
    const steps = [input("slow:b"), input("slow:c"), input("slow:d")];
    for (const step of steps) {
      expect(render(step), "the previous program stays up (never blank)").toBe(shown);
      jest.advanceTimersByTime(PROGRAM_IDLE_MS - 10);
    }
    expect(settles).toBe(0);
    jest.advanceTimersByTime(10);
    expect(settles).toBe(1);
    // Only the last step is built: the earlier ones were never the target.
    expect(gate.target(steps[2]!)).toBe(steps[2]!);
    expect(render(steps[2]!)).toBe(steps[2]!);
  });

  test("an input offered again in the same wait (a re-render) does not restart it", () => {
    render(input("slow:a"));
    const next = input("slow:b");
    render(next);
    jest.advanceTimersByTime(60);
    render(next);
    jest.advanceTimersByTime(PROGRAM_IDLE_MS - 60);
    expect(settles).toBe(1);
    expect(gate.target(next)).toBe(next);
  });

  test("going back to the scene on screen cancels the wait", () => {
    const shown = input("slow:a");
    render(shown);
    render(input("slow:b"));
    expect(render(shown)).toBe(shown);
    jest.advanceTimersByTime(PROGRAM_IDLE_MS * 2);
    expect(settles).toBe(0);
  });

  test("a template recorded fast between the render and its effect is settled as the render decided, then rendered", () => {
    let slow = true;
    const flipping = new ProgramIdleGate<Input>(() => slow, () => settles++);
    const shown = input("a");
    flipping.offer(shown, flipping.target(shown));
    const next = input("b");
    const target = flipping.target(next);
    expect(target).toBe(shown);
    slow = false;
    flipping.offer(next, target);
    expect(flipping.target(next)).toBe(next);
    expect(settles).toBe(1);
    flipping.cancel();
  });

  test("a template recorded slow between the render and its effect keeps the scene the render chose", () => {
    let slow = false;
    const flipping = new ProgramIdleGate<Input>(() => slow, () => settles++);
    const shown = input("a");
    flipping.offer(shown, flipping.target(shown));
    const next = input("b");
    const target = flipping.target(next);
    expect(target).toBe(next);
    slow = true;
    flipping.offer(next, target);
    expect(flipping.target(next)).toBe(next);
    jest.advanceTimersByTime(PROGRAM_IDLE_MS * 2);
    expect(flipping.target(next)).toBe(next);
    expect(settles).toBe(0);
    flipping.cancel();
  });

  test("a slow template is one whose last build took longer than the threshold", () => {
    expect(programIsSlow("never-built")).toBe(false);
    recordProgramBuild("ledge-test", SLOW_PROGRAM_MS + 1);
    expect(programIsSlow("ledge-test")).toBe(true);
    recordProgramBuild("ledge-test", SLOW_PROGRAM_MS);
    expect(programIsSlow("ledge-test")).toBe(false);
  });
});
