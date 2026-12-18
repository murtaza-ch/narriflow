import { expect, test } from "bun:test";
import { DIVIDER_POLICY, type Seam, shotDividers } from "./scene-dividers";

/** `count` samples, each with the seams `at(index)` returns. */
const samples = (count: number, at: (index: number) => Seam[]) => Array.from({ length: count }, (_, index) => at(index));
/** One bar's two edges, 0.006 apart around 0.5. */
const BAR: Seam[] = [{ x: 0.497, h: 1 }, { x: 0.503, h: 1 }];
const BAR_DIVIDER = { x: 0.5, w: 0.006 };
/** A host left of centre and a guest right of it. */
const TWO = [0.25, 0.72];

test("the policy: seams over 0.75 of the height, at one x (±0.004) in 0.8 of the samples, edges within 0.02 merge", () => {
  expect(DIVIDER_POLICY).toEqual({ minSeamHeight: 0.75, minPersistence: 0.8, jitter: 0.004, mergeSpan: 0.02 });
});

test("a black bar between two camera halves is one divider: its two edges merge into {x, w}", () => {
  // The Hindi podcast's bar: edges at 0.4951 and 0.5050 of the width.
  const seams = samples(40, () => [{ x: 0.4951, h: 1 }, { x: 0.505, h: 1 }, { x: 0.22, h: 0.9 }]);
  expect(shotDividers(seams, TWO)).toEqual([{ x: 0.5001, w: 0.0099 }]);
});

test("a lone persistent edge is not a divider: both edges of the bar must persist", () => {
  expect(shotDividers(samples(10, () => [{ x: 0.5, h: 0.8 }]), TWO)).toEqual([]);
  // The partner edge wanders between samples, so only one edge persists.
  const wandering = samples(10, (index) => [{ x: 0.443, h: 0.9 }, { x: 0.43 + (index % 3) * 0.006, h: 0.8 }]);
  expect(shotDividers(wandering, TWO)).toEqual([]);
});

test("persistence: an edge in 80% of the samples counts, one in 79% or in half of them does not", () => {
  const present = (share: number) => samples(100, (index) => (index < share * 100 ? BAR : []));
  expect(shotDividers(present(0.8), TWO)).toEqual([BAR_DIVIDER]);
  expect(shotDividers(present(0.79), TWO)).toEqual([]);
  expect(shotDividers(present(0.5), TWO)).toEqual([]);
});

test("a seam present in only half the samples does not persist even when the other half has a nearby one", () => {
  // Alternating bars 0.01 apart, beyond the ±0.004 jitter of either.
  const seams = samples(20, (index) => (index % 2 ? [{ x: 0.487, h: 1 }, { x: 0.493, h: 1 }] : BAR));
  expect(shotDividers(seams, TWO)).toEqual([]);
});

test("jitter: an edge wandering within ±0.004 of one x is the same edge, placed at its median", () => {
  // A 0.01-wide bar (the Hindi podcast's) whose edges each wander independently.
  const left = [-0.004, -0.002, 0, 0.002, 0.004, 0.001, -0.001, 0.003, -0.003, 0];
  const right = [0.003, 0, -0.004, 0.001, -0.002, 0.004, 0, -0.001, 0.002, -0.003];
  const seams = samples(left.length, (index) => [{ x: 0.495 + left[index]!, h: 1 }, { x: 0.505 + right[index]!, h: 1 }]);
  expect(shotDividers(seams, TWO)).toEqual([{ x: 0.5, w: 0.01 }]);
});

test("a thin coloured gap keeps both edges even though their jitter windows overlap", () => {
  // The Japanese split-screen's gap: edges 0.0073 apart, inside 2 × 0.004.
  const seams = samples(20, (index) => (index === 3 ? [] : [{ x: 0.4966, h: 0.81 }, { x: 0.5039, h: 0.81 }]));
  expect(shotDividers(seams, TWO)).toEqual([{ x: 0.5003, w: 0.0073 }]);
});

test("jitter: an edge that drifts by more than ±0.004 is not one edge", () => {
  const seams = samples(10, (index) => BAR.map((seam) => ({ ...seam, x: seam.x - 0.02 + index * 0.003 })));
  expect(shotDividers(seams, TWO)).toEqual([]);
});

test("merge: edges spanning at most 0.02 merge; further apart they stay separate dividers", () => {
  const merged = samples(10, () => [{ x: 0.49, h: 1 }, { x: 0.51, h: 1 }]);
  expect(shotDividers(merged, TWO)).toEqual([{ x: 0.5, w: 0.02 }]);
  const apart = samples(10, () => [{ x: 0.44, h: 1 }, { x: 0.45, h: 1 }, { x: 0.55, h: 1 }, { x: 0.56, h: 1 }]);
  expect(shotDividers(apart, [0.2, 0.5, 0.8])).toEqual([{ x: 0.445, w: 0.01 }, { x: 0.555, w: 0.01 }]);
  // 0.03 apart: two lone edges, neither a bar.
  expect(shotDividers(samples(10, () => [{ x: 0.485, h: 1 }, { x: 0.515, h: 1 }]), TWO)).toEqual([]);
});

test("a seam shorter than 0.75 of the height is ignored", () => {
  expect(shotDividers(samples(10, () => BAR.map((seam) => ({ ...seam, h: 0.74 }))), TWO)).toEqual([]);
  // One edge short, the other tall: the bar is gone.
  expect(shotDividers(samples(10, () => [{ x: 0.497, h: 0.74 }, { x: 0.503, h: 1 }]), TWO)).toEqual([]);
});

test("no subject on one side: a door frame or slide border is not a divider", () => {
  const seams = samples(10, () => BAR);
  expect(shotDividers(seams, TWO)).toEqual([BAR_DIVIDER]);
  expect(shotDividers(seams, [0.2, 0.35])).toEqual([]);
  expect(shotDividers(seams, [0.6, 0.8])).toEqual([]);
  expect(shotDividers(seams, [0.3])).toEqual([]);
  expect(shotDividers(seams, [])).toEqual([]);
  // A subject centred inside the divider's span sits on neither side.
  expect(shotDividers(samples(10, () => [{ x: 0.49, h: 1 }, { x: 0.51, h: 1 }]), [0.2, 0.5])).toEqual([]);
});

test("a shot with no samples has no dividers", () => {
  expect(shotDividers([], TWO)).toEqual([]);
});
