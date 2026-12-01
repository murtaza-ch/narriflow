import { describe, expect, test } from "bun:test";
import { evaluatePiece, kf, type ShapePiece, type Track } from "@narriflow/caption-scene";
import { decorativePhases, HOLD_MOTION_LIMITS, HOLD_MOTION_PERIOD_MS, holdCycles, withHoldMotion } from "./hold-motion";
import { moveTrack, popOpaque, shrinkOpaque } from "./motion";
import { introSpan, outroSpan } from "./phases";

const P = HOLD_MOTION_PERIOD_MS;
const ph4 = decorativePhases(1000, 5000);

/** A sticker-like piece pivoted at (500, 600), popping in and shrinking out by scale. */
function piece(id: string, track?: Partial<Track>, extra: Partial<ShapePiece> = {}): ShapePiece {
  const base = moveTrack({ x: 500, y: 600 }, { move: popOpaque(0.6), beat: introSpan(ph4, 0, 1) }, { move: shrinkOpaque(), beat: outroSpan(ph4, 0, 1) });
  return { kind: "shape", id, z: 0, fromMs: ph4.fromMs, toMs: ph4.toMs, track: { ...base, ...track }, path: [["M", -50, -50], ["L", 50, -50], ["L", 50, 50], ["Z"]], fill: { colour: "#FFFFFF" }, ...extra };
}

describe("hold cycles", () => {
  test("n = min(3, floor(H / 1600)) from introEnd; a short hold stays still", () => {
    // 4 s: H = 4000 - 400 - 250 = 3350 → 2 cycles.
    expect(holdCycles(ph4)).toEqual({ startMs: 1400, count: 2, endMs: 1400 + 2 * P });
    // 1 s compresses the intro and outro but never a cycle: H = 400 → none.
    expect(holdCycles(decorativePhases(0, 1000)).count).toBe(0);
    expect(holdCycles(decorativePhases(0, 30_000)).count).toBe(3);
    // Exactly one period of hold is one cycle; a millisecond less is none.
    expect(holdCycles(decorativePhases(0, 400 + P + 250)).count).toBe(1);
    expect(holdCycles(decorativePhases(0, 400 + P + 249)).count).toBe(0);
  });
});

describe("withHoldMotion", () => {
  test("rock: ±4° about the shared pivot at the quarter points, rest at every cycle boundary and after the last", () => {
    const [a, b] = withHoldMotion([piece("a"), piece("b")], { kind: "rock" }, ph4);
    const { startMs, count, endMs } = holdCycles(ph4);
    for (const moved of [a!, b!]) {
      for (let k = 0; k <= count; k++) expect(evaluatePiece(moved, startMs + k * P).rz).toBeCloseTo(0, 9);
      expect(evaluatePiece(moved, startMs + P / 4).rz).toBeCloseTo(4, 9);
      expect(evaluatePiece(moved, startMs + (3 * P) / 4).rz).toBeCloseTo(-4, 9);
      for (let t = startMs; t <= endMs; t += 7) expect(Math.abs(evaluatePiece(moved, t).rz)).toBeLessThanOrEqual(4 + 1e-9);
      for (let t = endMs; t < ph4.outroStart; t += 50) expect(evaluatePiece(moved, t).rz).toBe(0);
      // Rotation only: the pivot never moves, so the drawing turns as one.
      expect(moved.track.x).toEqual(piece("a").track.x);
      expect(moved.track.rz!.every((frame) => frame[0] >= ph4.introEnd && frame[0] <= endMs)).toBe(true);
    }
    // Smooth: no jump between neighbouring milliseconds anywhere in the swing.
    for (let t = startMs; t < endMs; t++) expect(Math.abs(evaluatePiece(a!, t + 1).rz - evaluatePiece(a!, t).rz)).toBeLessThan(0.05);
  });

  test("rock refuses pieces on different pivots and amplitudes over the limit", () => {
    const apart = piece("b", { x: [[0, 520]] });
    expect(() => withHoldMotion([piece("a"), apart], { kind: "rock" }, ph4)).toThrow(/shared pivot/);
    expect(() => withHoldMotion([piece("a")], { kind: "rock", degrees: 5 }, ph4)).toThrow(RangeError);
    const gentle = withHoldMotion([piece("a")], { kind: "rock", degrees: 1.5 }, ph4)[0]!;
    expect(evaluatePiece(gentle, ph4.introEnd + P / 4).rz).toBeCloseTo(1.5, 9);
  });

  test("bob: up first by 1.5% of the rest height, the intro and outro keys untouched", () => {
    const original = piece("a", { y: [[ph4.fromMs, 640], [ph4.introEnd, 600, "out"], [ph4.outroStart, 600], [ph4.toMs, 620, "in"]] });
    const moved = withHoldMotion([original], { kind: "bob", restHeight: 200 }, ph4)[0]!;
    expect(evaluatePiece(moved, ph4.introEnd + P / 4).y).toBeCloseTo(600 - 3, 9);
    expect(evaluatePiece(moved, ph4.introEnd + (3 * P) / 4).y).toBeCloseTo(600 + 3, 9);
    for (const t of [ph4.fromMs, ph4.fromMs + 200, ph4.outroStart + 100, ph4.toMs - 1]) expect(evaluatePiece(moved, t).y).toBe(evaluatePiece(original, t).y);
  });

  test("twinkle: a dip to 0.92 and back, never above rest, staggered by at most 200 ms inside each cycle", () => {
    const { startMs, count, endMs } = holdCycles(ph4);
    const moved = withHoldMotion([piece("a")], { kind: "twinkle", delayMs: 150 }, ph4)[0]!;
    let lowest = 1;
    for (let t = startMs; t <= ph4.outroStart; t += 5) {
      const pose = evaluatePiece(moved, t);
      expect(pose.sx).toBeLessThanOrEqual(1 + 1e-9);
      expect(pose.sy).toBe(pose.sx);
      lowest = Math.min(lowest, pose.sx);
    }
    expect(lowest).toBeCloseTo(HOLD_MOTION_LIMITS.twinkleLow, 3);
    for (let k = 0; k <= count; k++) expect(kf(startMs + k * P, moved.track.sx!)).toBe(1);
    expect(kf(startMs + 150 + 700, moved.track.sx!)).toBeCloseTo(0.92, 9);
    expect(moved.track.sx!.every((frame) => frame[0] <= ph4.introEnd || frame[0] >= ph4.outroStart || frame[0] <= endMs)).toBe(true);
    expect(() => withHoldMotion([piece("a")], { kind: "twinkle", delayMs: 250 }, ph4)).toThrow(RangeError);
    expect(() => withHoldMotion([piece("a")], { kind: "twinkle", low: 0.8 }, ph4)).toThrow(RangeError);
  });

  test("twinkle without a delay still rests at every cycle boundary", () => {
    const ph30 = decorativePhases(0, 30_000);
    const { startMs, count, endMs } = holdCycles(ph30);
    expect(count).toBe(3);
    const moved = withHoldMotion([piece("a", { sx: [[0, 1]], sy: [[0, 1]] })], { kind: "twinkle", delayMs: 0 }, ph30)[0]!;
    for (let k = 0; k <= count; k++) expect(evaluatePiece(moved, startMs + k * P).sx).toBeCloseTo(1, 9);
    for (let t = endMs; t < ph30.outroStart; t += 100) expect(evaluatePiece(moved, t).sx).toBe(1);
  });

  test("twinkle scales opaque accents only, at most six", () => {
    expect(() => withHoldMotion([piece("a", {}, { fill: { colour: "#FFFFFF", alpha: 0.5 } })], { kind: "twinkle" }, ph4)).toThrow(/opaque/);
    expect(() => withHoldMotion([piece("a", { o: [[0, 0.6]] })], { kind: "twinkle" }, ph4)).toThrow(/opaque/);
    expect(() => withHoldMotion(Array.from({ length: 7 }, (_, index) => piece(`p${index}`)), { kind: "twinkle" }, ph4)).toThrow(/at most 6/);
    expect(() => withHoldMotion(Array.from({ length: 13 }, (_, index) => piece(`p${index}`)), { kind: "rock" }, ph4)).toThrow(/at most 12/);
  });

  test("a hold under one period returns the pieces unchanged; a channel already moving in the hold is refused", () => {
    const ph1 = decorativePhases(0, 1000);
    const still = piece("a");
    expect(withHoldMotion([still], { kind: "rock" }, ph1)).toEqual([still]);
    const busy = piece("a", { rz: [[ph4.introEnd + 100, 0], [ph4.introEnd + 300, 10]] });
    expect(() => withHoldMotion([busy], { kind: "rock" }, ph4)).toThrow(/already moves during the hold/);
  });

  test("30 s: three cycles, then the rest pose until the outro", () => {
    const ph30 = decorativePhases(0, 30_000);
    const moved = withHoldMotion([piece("a", { x: [[0, 500]], y: [[0, 600]], sx: undefined, sy: undefined })], { kind: "rock" }, ph30)[0]!;
    const { endMs } = holdCycles(ph30);
    expect(endMs).toBe(ph30.introEnd + 3 * P);
    expect(moved.track.rz!.length).toBe(1 + 3 * 4);
    expect(evaluatePiece(moved, endMs + 10_000).rz).toBe(0);
  });
});
