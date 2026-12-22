/**
 * Per-viewer conveniences only (column choices, saved views, sidebar state).
 * Storage can be missing, full or hold an old shape: every read is checked and
 * every failure falls back.
 */
import { useCallback, useState } from "react";
import type { z } from "zod";

const PREFIX = "narriflow-admin:";

export function readStored<T>(key: string, schema: z.ZodType<T>, fallback: T): T {
  try {
    const value = window.localStorage.getItem(PREFIX + key);
    if (value === null) return fallback;
    const parsed = schema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : fallback;
  } catch {
    return fallback;
  }
}

export function writeStored(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    // The choice still holds for this visit.
  }
}

/** State that survives a reload. `key` and `fallback` must be stable. */
export function useStoredState<T>(
  key: string,
  schema: z.ZodType<T>,
  fallback: T,
): [T, (next: T) => void] {
  const [value, setValue] = useState(() => readStored(key, schema, fallback));
  const store = useCallback(
    (next: T) => {
      writeStored(key, next);
      setValue(next);
    },
    [key],
  );
  return [value, store];
}
