import { describe, expect, test } from "bun:test";
import { ARC_MAX_STATES, arcStates, capsuleArcPath, easedTimeAt, ringPath } from "./ring";

describe("arcStates", () => {
  test("bounded, contiguous, monotonic, ending whole at endMs", () => {
    for (const durMs of [0, 30, 300, 560, 5000]) {
      const states = arcStates({ startMs: 100, durMs, endMs: 4000 });
      expect(states.length).toBeGreaterThanOrEqual(1);
      expect(states.length).toBeLessThanOrEqual(ARC_MAX_STATES);
      expect(states[0]!.fromMs).toBe(100);
      expect(states.at(-1)!.progress).toBe(1);
      expect(states.at(-1)!.toMs).toBe(4000);
      for (let index = 1; index < states.length; index++) {
        expect(states[index]!.fromMs).toBeCloseTo(states[index - 1]!.toMs, 9);
        expect(states[index]!.progress).toBeGreaterThanOrEqual(states[index - 1]!.progress);
      }
    }
  });

  test("honours a smaller state cap", () => {
    expect(arcStates({ startMs: 0, durMs: 5000, endMs: 6000, maxStates: 18 })).toHaveLength(18);
  });
});

describe("ring paths", () => {
  test("a ring is two closed contours; a capsule arc one", () => {
    const moves = (path: readonly (readonly unknown[])[]) => path.filter((command) => command[0] === "M").length;
    expect(moves(ringPath(0, 0, 100, 80))).toBe(2);
    expect(moves(capsuleArcPath(0, 0, 100, 80, 270, 400))).toBe(1);
    expect(moves(capsuleArcPath(0, 0, 100, 80, 270, 270))).toBe(1);
  });

  test("a capsule arc stays within the band plus its round caps", () => {
    for (const command of capsuleArcPath(0, 0, 100, 80, 135, 405)) {
      if (command[0] !== "M" && command[0] !== "L" && command[0] !== "C") continue;
      const [x, y] = command[0] === "C" ? [command[5], command[6]] : [command[1], command[2]];
      const r = Math.hypot(x, y);
      expect(r).toBeGreaterThan(80 - 1e-6);
      expect(r).toBeLessThan(100 + 1e-6);
    }
  });
});

test("easedTimeAt inverts the ease", () => {
  expect(easedTimeAt(0, 100, 400)).toBeCloseTo(100, 3);
  expect(easedTimeAt(1, 100, 400)).toBeCloseTo(500, 3);
  // Ease out: half the way is reached in well under half the time.
  expect(easedTimeAt(0.5, 0, 1000)).toBeLessThan(300);
});
