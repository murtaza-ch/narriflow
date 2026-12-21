import type { InvalidateQueryFilters, Query, QueryClient } from "@tanstack/query-core";
import type { ProgressChange } from "@narriflow/validators/api/progress";
import { type ApiDomain, type WorkspaceScope, isWorkspaceKey, scopedKey } from "../core";
import { CLIP_RESOURCES } from "../clips/queries";
import { EXPORT_RESOURCES } from "../exports/queries";
import { projectCollectionReads, projectReads } from "../projects/mutations";
import { PROJECT_RESOURCES } from "../projects/queries";
import { workspaceUsageReads } from "../workspace/queries";

type ClipAspectRatio = Extract<ProgressChange, { kind: "render" }>["aspectRatio"];

/**
 * The reads a burst of events owes. Events only choose what to invalidate:
 * nothing here writes into the cache, so no read can be overtaken by a write
 * that emits no event (a Studio save). Percent and stage owe nothing: the hub
 * hands them to its subscribers.
 */
export interface ProgressWork {
  /** A run reached a terminal state, or the log has a gap: everything it produced. */
  terminal: boolean;
  /** The Project, its clip list, spare moments, preview grants and exports: a new run, an import's state, a change past the cap. */
  project: boolean;
  /** The Project screen and its clip list: a clip render changed. */
  clips: boolean;
  /** Preview grant formats a render changed; only grants off screen are marked (`previewGrants`). */
  previews: Set<ClipAspectRatio>;
  /** Exports one of whose formats changed, keyed `clipId:exportId`. */
  exports: Map<string, { clipId: string; exportId: string }>;
}

export function emptyProgressWork(): ProgressWork {
  return { terminal: false, project: false, clips: false, previews: new Set(), exports: new Map() };
}

export function progressWorkIsEmpty(work: ProgressWork): boolean {
  return !work.terminal && !work.project && !work.clips && work.previews.size === 0 && work.exports.size === 0;
}

/** Adds the reads the items one event names owe to `work`. */
export function applyProgressChanges(changes: readonly ProgressChange[], work: ProgressWork): void {
  for (const change of changes) {
    if (change.kind === "project") {
      work.project = true;
    } else if (change.kind === "render") {
      work.clips = true;
      // Any status: a render admitted elsewhere supersedes the grant a list cached, not only a finished one.
      work.previews.add(change.aspectRatio);
    } else {
      work.exports.set(`${change.clipId}:${change.id}`, { clipId: change.clipId, exportId: change.id });
    }
  }
}

const scoped = (scope: WorkspaceScope, domain: ApiDomain, resource?: string, idOrFilters?: unknown): InvalidateQueryFilters =>
  ({ queryKey: scopedKey(scope, domain, resource, idOrFilters) as unknown[] });

/**
 * Preview grants, of one format or of every format, marked stale without
 * being read. Only grants no screen shows are marked. A clip list re-reads the
 * ones it shows when its clips' readiness moves in the Project read, so reading
 * them here too would read them twice. A grant marked here is read when a list
 * shows it again.
 */
function previewGrants(scope: WorkspaceScope, projectId: string, aspectRatio?: ClipAspectRatio): InvalidateQueryFilters {
  return {
    queryKey: scopedKey(scope, "clips", CLIP_RESOURCES.previews) as unknown[],
    type: "inactive",
    refetchType: "none",
    predicate: (query) => {
      const filters = query.queryKey[5] as { id?: unknown; aspectRatio?: unknown } | undefined;
      // A read with no format is 9:16, the server's default.
      return filters?.id === projectId && (aspectRatio === undefined || (filters.aspectRatio ?? "9:16") === aspectRatio);
    },
  };
}

/** Every export read of one Project: its exports, current exports, render states and bundles. */
function projectExports(scope: WorkspaceScope, projectId: string): InvalidateQueryFilters {
  return {
    predicate: (query) => {
      if (!isWorkspaceKey(query.queryKey, scope.userId, scope.workspaceId) || query.queryKey[3] !== "exports") return false;
      const target = query.queryKey[5];
      return target === projectId || (typeof target === "object" && target !== null && (target as { id?: unknown }).id === projectId);
    },
  };
}

/**
 * The reads one burst owes, each once. A terminal outcome covers the rest.
 * The Project marker covers every Project read, its spare moments, preview
 * grants and exports. A clip render owes the Project screen, its clip list and
 * that format's grants. An export owes that export, the Project's render
 * states and current exports, and the Project screen (a dub renders as an
 * export and shows there).
 */
export function progressReads(scope: WorkspaceScope, projectId: string, work: ProgressWork): InvalidateQueryFilters[] {
  if (work.terminal) return terminalReads(scope, projectId);
  if (work.project) {
    return [
      ...projectReads(scope, projectId),
      scoped(scope, "clips", CLIP_RESOURCES.list, projectId),
      scoped(scope, "clips", CLIP_RESOURCES.spareMoments, projectId),
      previewGrants(scope, projectId),
      projectExports(scope, projectId),
    ];
  }
  const exports = [...work.exports.values()];
  return [
    ...(work.clips || exports.length ? [scoped(scope, "projects", PROJECT_RESOURCES.detail, projectId)] : []),
    ...(work.clips ? [scoped(scope, "clips", CLIP_RESOURCES.list, projectId)] : []),
    ...[...work.previews].map((aspectRatio) => previewGrants(scope, projectId, aspectRatio)),
    ...exports.map(({ clipId, exportId }) => scoped(scope, "exports", EXPORT_RESOURCES.detail, { id: projectId, clipId, exportId })),
    ...(exports.length
      ? [scoped(scope, "exports", EXPORT_RESOURCES.renderStates, projectId), scoped(scope, "exports", EXPORT_RESOURCES.current, projectId)]
      : []),
  ];
}

/**
 * A run reached a terminal state: everything it produced. The Project detail
 * and clips, the Project's exports and dub allowance, the lists that show its
 * counts and Workspace usage (a finished render settles credits). Preview
 * grants on screen follow the clips the Project read brings; the rest are
 * marked stale.
 */
function terminalReads(scope: WorkspaceScope, projectId: string): InvalidateQueryFilters[] {
  return [
    ...projectReads(scope, projectId),
    scoped(scope, "clips", CLIP_RESOURCES.list, projectId),
    scoped(scope, "clips", CLIP_RESOURCES.spareMoments, projectId),
    scoped(scope, "clips", CLIP_RESOURCES.campaignOperations, projectId),
    previewGrants(scope, projectId),
    // Home and explorer show each Project's clip count.
    ...projectCollectionReads(scope),
    ...workspaceUsageReads(scope),
    scoped(scope, "exports"),
    scoped(scope, "projects", PROJECT_RESOURCES.dubsAllowance, projectId),
    scoped(scope, "ingest", "snapshot", projectId),
  ];
}

const invalidateEach = (queryClient: QueryClient, reads: InvalidateQueryFilters[]) =>
  Promise.all(reads.map((filters) => queryClient.invalidateQueries(filters)));

/**
 * Runs a refresh, then re-reads each query it invalidated while that query's
 * first read was in flight. TanStack Query joins such a read rather than
 * restarting it (it has no data to keep showing), so its answer can predate
 * the change that invalidated it. Only the invalidations `refresh` makes before
 * it first waits are its own; one made elsewhere while it waits is not.
 */
export async function rereadingJoinedFirstReads(queryClient: QueryClient, refresh: () => Promise<unknown>): Promise<void> {
  const joined = new Set<Query>();
  const stop = queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "invalidate") return;
    if (event.query.state.data === undefined && event.query.state.fetchStatus === "fetching") joined.add(event.query);
  });
  let refreshed: Promise<unknown>;
  try {
    refreshed = refresh();
  } finally {
    stop();
  }
  await refreshed;
  await Promise.all([...joined].map((query) => queryClient.invalidateQueries({ queryKey: query.queryKey, exact: true })));
}

/** Makes one burst's reads, each once. */
export function refreshAfterProgress(
  queryClient: QueryClient,
  scope: WorkspaceScope,
  projectId: string,
  work: ProgressWork,
): Promise<void> {
  return rereadingJoinedFirstReads(queryClient, () => invalidateEach(queryClient, progressReads(scope, projectId, work)));
}

/**
 * Marks the reads a burst owes stale and makes none: a connection closed
 * before its window did. Nothing replays those events to a later
 * subscription, so the marks carry them; each read refetches when shown again.
 */
export function markProgressStale(queryClient: QueryClient, scope: WorkspaceScope, projectId: string, work: ProgressWork): void {
  for (const filters of progressReads(scope, projectId, work)) {
    void queryClient.invalidateQueries({ ...filters, refetchType: "none" });
  }
}

/** A run reached a terminal state: refreshes everything it produced (`terminalReads`). */
export function invalidateAfterTerminalProgress(queryClient: QueryClient, scope: WorkspaceScope, projectId: string): Promise<void> {
  return rereadingJoinedFirstReads(queryClient, () => invalidateEach(queryClient, terminalReads(scope, projectId)));
}
