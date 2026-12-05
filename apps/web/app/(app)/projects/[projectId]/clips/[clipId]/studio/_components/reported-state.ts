import { useCallback, useRef, useState } from "react";

/**
 * State a child reports from an effect, such as the preview reporting what its composition plan derived. A report
 * equal to the last one changes nothing and schedules nothing.
 *
 * Every edit rebuilds the plan, so a derived value arrives as a new object even when it is unchanged. Setting it
 * anyway, even through an updater that returns the current state, queues a render from the effect. While that render
 * is queued React counts each commit of a fast slider (keyboard steps or a drag, each flushed synchronously) as a
 * nested update, and after 50 it throws "Maximum update depth exceeded" (React #185).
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
