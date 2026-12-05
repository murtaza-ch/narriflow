import { useCallback, useRef, useState } from "react";

/**
 * State a child reports from an effect, such as the preview reporting what its composition plan derived. A report
 * equal to the last one changes nothing and schedules nothing.
 *
 * Report from a layout effect, never a passive one. A fast slider commits every step synchronously (keyboard steps or a
 * drag), and every edit rebuilds the plan. A state update from a passive effect waits at Default priority, and while
 * one waits React counts each following step as a nested update and throws "Maximum update depth exceeded" after 50
 * (React #185). An update from a layout effect is rendered at once in the same flush, so nothing is left waiting.
 * Skipping equal reports also spares the shell a render on every edit, since the rebuilt plan hands over new objects
 * even when nothing in them changed.
 *
 * `equal` must be a stable function, such as a module-level one.
 */
export function useReportedState<T>(initial: T, equal: (current: T, next: T) => boolean): readonly [T, (next: T) => void] {
  const [value, setValue] = useState(initial);
  const reported = useRef(initial);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `equal` is documented as stable.
  const report = useCallback((next: T) => {
    if (equal(reported.current, next)) return;
    reported.current = next;
    setValue(() => next);
  }, []);
  return [value, report] as const;
}

/** Equal plain data (primitives, arrays and plain objects, compared all the way down); anything else compares by identity. */
export function plainDataEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((item, index) => plainDataEqual(item, right[index]));
  }
  if (Object.getPrototypeOf(left) !== Object.prototype || Object.getPrototypeOf(right) !== Object.prototype) return false;
  const leftKeys = Object.keys(left);
  if (leftKeys.length !== Object.keys(right).length) return false;
  return leftKeys.every(
    (key) => Object.hasOwn(right, key) && plainDataEqual((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]),
  );
}
