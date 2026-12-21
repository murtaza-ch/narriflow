import type { Query, QueryClient } from "@tanstack/query-core";
import type { ProgressChange } from "@narriflow/validators/api/progress";
import { type WorkspaceScope, invalidateScoped, isWorkspaceKey, scopedKey } from "../core";
import { CLIP_RESOURCES } from "../clips/queries";
import { EXPORT_RESOURCES } from "../exports/queries";
import { invalidateProject, invalidateProjectCollections } from "../projects/mutations";
import { PROJECT_RESOURCES } from "../projects/queries";
import { invalidateWorkspaceUsage } from "../workspace/queries";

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
  /** The Project, its clip list and its exports: a new run, an import's state, a change past the cap. */
  project: boolean;
  /** The Project screen and its clip list: a clip render changed. */
  clips: boolean;
  /** Preview grant formats a finished render changed; only grants off screen are marked (`markPreviewsStale`). */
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
      if (change.status === "completed") work.previews.add(change.aspectRatio);
    } else {
      work.exports.set(`${change.clipId}:${change.id}`, { clipId: change.clipId, exportId: change.id });
    }
  }
}

/**
 * Marks preview grants stale without reading them: of one format, or of every
 * format. Only grants no screen shows are marked. A clip list re-reads the ones
 * it shows when its clips' readiness moves in the Project read, so reading them
 * here too would read them twice. A grant marked here is read when a list
 * shows it again.
 */
function markPreviewsStale(queryClient: QueryClient, scope: WorkspaceScope, projectId: string, aspectRatio?: ClipAspectRatio) {
  return queryClient.invalidateQueries({
    queryKey: scopedKey(scope, "clips", CLIP_RESOURCES.previews) as unknown[],
    type: "inactive",
    refetchType: "none",
    predicate: (query) => {
      const filters = query.queryKey[5] as { id?: unknown; aspectRatio?: unknown } | undefined;
      // A read with no format is 9:16, the server's default.
      return filters?.id === projectId && (aspectRatio === undefined || (filters.aspectRatio ?? "9:16") === aspectRatio);
    },
  });
}

/** Every export read of one Project: its exports, current exports, render states and bundles. */
function invalidateProjectExports(queryClient: QueryClient, scope: WorkspaceScope, projectId: string) {
  return queryClient.invalidateQueries({
    predicate: (query) => {
      if (!isWorkspaceKey(query.queryKey, scope.userId, scope.workspaceId) || query.queryKey[3] !== "exports") return false;
      const target = query.queryKey[5];
      return target === projectId || (typeof target === "object" && target !== null && (target as { id?: unknown }).id === projectId);
    },
  });
}

/**
 * Runs a refresh, then re-reads each query that was invalidated while its
 * first read was in flight. TanStack Query joins such a read rather than
 * restarting it (it has no data to keep showing), so its answer can predate
 * the change that invalidated it.
 */
export async function rereadingJoinedFirstReads(queryClient: QueryClient, refresh: () => Promise<unknown>): Promise<void> {
  const joined = new Set<Query>();
  const stop = queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "invalidate") return;
    if (event.query.state.data === undefined && event.query.state.fetchStatus === "fetching") joined.add(event.query);
  });
  try {
    await refresh();
  } finally {
    stop();
  }
  await Promise.all([...joined].map((query) => queryClient.invalidateQueries({ queryKey: query.queryKey, exact: true })));
}

/** One burst's reads, each once. A terminal outcome covers the rest. */
export function refreshAfterProgress(
  queryClient: QueryClient,
  scope: WorkspaceScope,
  projectId: string,
  work: ProgressWork,
): Promise<void> {
  if (work.terminal) return invalidateAfterTerminalProgress(queryClient, scope, projectId);
  // The Project's export reads cover each export named.
  const exports = work.project ? [] : [...work.exports.values()];
  return rereadingJoinedFirstReads(queryClient, () => Promise.all([
    work.project ? invalidateProject(queryClient, scope, projectId) : undefined,
    !work.project && work.clips ? invalidateScoped(queryClient, scope, "projects", PROJECT_RESOURCES.detail, projectId) : undefined,
    work.project || work.clips ? invalidateScoped(queryClient, scope, "clips", CLIP_RESOURCES.list, projectId) : undefined,
    work.project ? invalidateProjectExports(queryClient, scope, projectId) : undefined,
    ...[...work.previews].map((aspectRatio) => markPreviewsStale(queryClient, scope, projectId, aspectRatio)),
    ...exports.map(({ clipId, exportId }) =>
      invalidateScoped(queryClient, scope, "exports", EXPORT_RESOURCES.detail, { id: projectId, clipId, exportId }),
    ),
    exports.length ? invalidateScoped(queryClient, scope, "exports", EXPORT_RESOURCES.renderStates, projectId) : undefined,
    exports.length ? invalidateScoped(queryClient, scope, "exports", EXPORT_RESOURCES.current, projectId) : undefined,
  ]));
}

/**
 * A run reached a terminal state: everything it produced. The Project detail
 * and clips, the Project's exports and dub allowance, the lists that show its
 * counts and Workspace usage (a finished render settles credits). Preview
 * grants on screen follow the clips the Project read brings; the rest are
 * marked stale.
 */
export function invalidateAfterTerminalProgress(
  queryClient: QueryClient,
  scope: WorkspaceScope,
  projectId: string,
): Promise<void> {
  return rereadingJoinedFirstReads(queryClient, () => Promise.all([
    invalidateProject(queryClient, scope, projectId),
    invalidateScoped(queryClient, scope, "clips", CLIP_RESOURCES.list, projectId),
    invalidateScoped(queryClient, scope, "clips", CLIP_RESOURCES.spareMoments, projectId),
    invalidateScoped(queryClient, scope, "clips", CLIP_RESOURCES.campaignOperations, projectId),
    markPreviewsStale(queryClient, scope, projectId),
    // Home and explorer show each Project's clip count.
    invalidateProjectCollections(queryClient, scope),
    invalidateWorkspaceUsage(queryClient, scope),
    invalidateScoped(queryClient, scope, "exports"),
    invalidateScoped(queryClient, scope, "projects", PROJECT_RESOURCES.dubsAllowance, projectId),
    invalidateScoped(queryClient, scope, "ingest", "snapshot", projectId),
  ]));
}
