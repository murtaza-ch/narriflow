import { useState } from "react";

/** Whether the import page's query moved to a link that opens a new import.
 * Commit's own rewrite from a fresh or link entry to `?project=` keeps the page. */
export function opensNewEntry(previous: string, next: string): boolean {
  if (previous === next) return false;
  const committed = !new URLSearchParams(previous).has("project") && new URLSearchParams(next).has("project");
  return !committed;
}

/** Counts the new imports the page was sent to. The page reads its link once,
 * so it remounts on each, e.g. "Upload video instead" from a failed import. */
export function useEntryGeneration(query: string): number {
  const [seen, setSeen] = useState({ query, generation: 0 });
  if (seen.query === query) return seen.generation;
  const generation = opensNewEntry(seen.query, query) ? seen.generation + 1 : seen.generation;
  setSeen({ query, generation });
  return generation;
}
