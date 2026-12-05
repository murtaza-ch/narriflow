import { useCallback, useRef, useSyncExternalStore } from "react";

interface Clock {
  getSnapshot: () => number;
  subscribe: (listener: () => void) => () => void;
}

/**
 * What a component shows of the playhead, read during render: `select` maps the clock's time to a value, and the
 * value changes only when `keep(previous, next)` is false.
 *
 * Never copy a clock value into state from an effect. Such an effect re-runs whenever its inputs change, and when a
 * held slider rebuilds those inputs on every synchronously committed step, each run queues a Default-priority update
 * and React throws #185 (see `useReportedState`). Here a new `select` is simply read during the same render.
 *
 * Memoize `select` on its inputs. A `select` that builds an object needs a `keep` that compares it; the default
 * `Object.is` suits primitives.
 */
export function useClockSelection<T>(
  clock: Clock,
  select: (timeSec: number) => T,
  keep: (previous: T, next: T) => boolean = Object.is,
): T {
  const last = useRef<{ value: T } | null>(null);
  const read = useCallback(() => {
    const next = select(clock.getSnapshot());
    const previous = last.current;
    if (previous && keep(previous.value, next)) return previous.value;
    last.current = { value: next };
    return next;
  }, [clock, select, keep]);
  return useSyncExternalStore(clock.subscribe, read, read);
}
