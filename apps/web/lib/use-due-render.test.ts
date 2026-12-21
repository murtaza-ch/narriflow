import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { armDue } from "./use-due-render";

const DAY = 24 * 60 * 60_000;

describe("the due-time timer", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test("a due time past the 24.8-day timeout cap fires once, at the due time", () => {
    const at = Date.now() + 40 * DAY;
    let fired = 0;
    armDue(at, () => { fired += 1; });
    jest.advanceTimersByTime(25 * DAY);
    expect(fired).toBe(0);
    jest.advanceTimersByTime(15 * DAY - 1);
    expect(fired).toBe(0);
    jest.advanceTimersByTime(1);
    expect(fired).toBe(1);
    jest.advanceTimersByTime(40 * DAY);
    expect(fired).toBe(1);
  });

  test("a timeout that fires early re-arms for the rest", () => {
    let clock = Date.now();
    const at = clock + 10_000;
    let fired = 0;
    // The host fires the timeout 5 ms early: the clock reads 5 ms short of the due time.
    armDue(at, () => { fired += 1; }, () => clock);
    clock = at - 5;
    jest.advanceTimersByTime(10_000);
    expect(fired).toBe(0);
    clock = at;
    jest.advanceTimersByTime(5);
    expect(fired).toBe(1);
  });

  test("a due time already passed fires on the next tick, never synchronously", () => {
    let fired = 0;
    armDue(Date.now() - 1_000, () => { fired += 1; });
    expect(fired).toBe(0);
    jest.advanceTimersByTime(1);
    expect(fired).toBe(1);
  });

  test("cancel (unmount, or a new due time) stops it, including a re-armed timer", () => {
    let fired = 0;
    const cancel = armDue(Date.now() + 40 * DAY, () => { fired += 1; });
    jest.advanceTimersByTime(30 * DAY);
    cancel();
    jest.advanceTimersByTime(20 * DAY);
    expect(fired).toBe(0);
    // Rescheduling is cancel-then-arm: only the new due time fires.
    const first = armDue(Date.now() + 1_000, () => { fired += 10; });
    first();
    armDue(Date.now() + 2_000, () => { fired += 1; });
    jest.advanceTimersByTime(2_000);
    expect(fired).toBe(1);
  });
});
