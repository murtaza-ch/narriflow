/**
 * What the upload page shows for its options read. Only a first load that
 * fails replaces the page; once the form is open, a failed refresh (a Recipe
 * save invalidates the read) keeps it, with its source, edits and any
 * transfer, and offers a quiet retry.
 */
export function configurationState(query: { data: unknown; isError: boolean }): "loading" | "failed" | "ready" | "stale" {
  if (query.data === undefined) return query.isError ? "failed" : "loading";
  return query.isError ? "stale" : "ready";
}
