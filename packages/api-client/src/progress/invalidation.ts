import type { Query, QueryClient } from "@tanstack/query-core";
import type { ProgressChange } from "@narriflow/validators/api/progress";
import { type WorkspaceScope, invalidateScoped, isWorkspaceKey, scopedKey } from "../core";
import { CLIP_RESOURCES } from "../clips/queries";
import { EXPORT_RESOURCES } from "../exports/queries";
import { invalidateProject, invalidateProjectCollections } from "../projects/mutations";
import { PROJECT_RESOURCES } from "../projects/queries";
import { invalidateWorkspaceUsage } from "../workspace/queries";

type RenderChange = Extract<ProgressChange, { kind: "render" }>;
type ClipAspectRatio = RenderChange["aspectRatio"];

/**
 * The reads a burst of events still owes, after its changes were written into
 * the cache. Percent and stage owe nothing: the hub hands them to its
 * subscribers, which hold them.
 */
export interface ProgressWork {
  /** A run reached a terminal state, or the log has a gap: everything it produced. */
  terminal: boolean;
  /** The Project screen, its clip list and its exports: a new run or absorbed work, a change past the cap, or a render the cache cannot take. */
  project: boolean;
  /** Preview grant formats a finished render changed; only grants off screen are marked (`markPreviewsStale`). */
  previews: Set<ClipAspectRatio>;
  /** Exports one of whose formats changed, keyed `clipId:exportId`. */
  exports: Map<string, { clipId: string; exportId: string }>;
}

export function emptyProgressWork(): ProgressWork {
  return { terminal: false, project: false, previews: new Set(), exports: new Map() };
}

export function progressWorkIsEmpty(work: ProgressWork): boolean {
  return !work.terminal && !work.project && work.previews.size === 0 && work.exports.size === 0;
}

interface RenderVariantShape {
  aspectRatio: string;
  status: RenderChange["status"];
  hasAsset: boolean;
  completedAt: string | null;
  errorCode: string | null;
}
interface ProjectDetailShape {
  snapshot?: { lastSeq?: number };
  clips: Array<{ id: string; renderVariants: RenderVariantShape[] }>;
}

/** The cached Project screen with one render's new state, the same data when it already shows it, or null when the read does not hold that render. */
function withRender<T extends ProjectDetailShape>(data: T, change: RenderChange): T | null {
  const clip = data.clips.find((candidate) => candidate.id === change.clipId);
  const variant = clip?.renderVariants.find((candidate) => candidate.aspectRatio === change.aspectRatio);
  if (!clip || !variant) return null;
  // What the server stored with the status: queued again, started and finished all clear the error.
  const state = { status: change.status, hasAsset: change.status === "completed", completedAt: change.completedAt, errorCode: null };
  if (variant.status === state.status && variant.hasAsset === state.hasAsset && variant.completedAt === state.completedAt && variant.errorCode === null) return data;
  const renderVariants = clip.renderVariants.map((candidate) => (candidate === variant ? { ...candidate, ...state } : candidate));
  return { ...data, clips: data.clips.map((candidate) => (candidate === clip ? { ...candidate, renderVariants } : candidate)) };
}

/**
 * Writes one render's state into every cached Project screen (each tab is its
 * own read). Returns whether the Project must be re-read instead, which is when
 * a read could disagree with the patch:
 * - it is in flight, and its answer may predate this change;
 * - it may already hold this event or a later one: its `lastSeq` is read before
 *   its clips, so an event at or below it may be in them, and an older status
 *   must not be written over a newer one (a replay);
 * - it does not hold the render (a new format or clip);
 * - the render failed: the reason decides what the row offers, and the frame
 *   does not carry it.
 * A read with nothing cached, or already marked stale, is left to its next use:
 * writing into a stale read would mark it fresh.
 */
function patchRender(queryClient: QueryClient, scope: WorkspaceScope, projectId: string, seq: number, change: RenderChange): boolean {
  let reread = false;
  const queryKey = scopedKey(scope, "projects", PROJECT_RESOURCES.detail, projectId) as unknown[];
  for (const query of queryClient.getQueryCache().findAll({ queryKey })) {
    const { fetchStatus, isInvalidated, dataUpdatedAt } = query.state;
    const data = query.state.data as ProjectDetailShape | undefined;
    if (fetchStatus === "fetching") reread = true;
    if (data === undefined || isInvalidated || !Array.isArray(data.clips)) continue;
    if (change.status === "failed" || (data.snapshot?.lastSeq ?? 0) >= seq) {
      reread = true;
      continue;
    }
    const next = withRender(data, change);
    if (next === null) reread = true;
    // The rest of the read is as old as it was: keep its age.
    else if (next !== data) queryClient.setQueryData(query.queryKey, next, { updatedAt: dataUpdatedAt });
  }
  return reread;
}

/**
 * Applies the items one event names: a clip render's state is written into the
 * cache with no request; what cannot be written (an export's files, a failure's
 * reason, a Project-wide change) is added to `work` for one read per item.
 */
export function applyProgressChanges(
  queryClient: QueryClient,
  scope: WorkspaceScope,
  projectId: string,
  seq: number,
  changes: readonly ProgressChange[],
  work: ProgressWork,
): void {
  for (const change of changes) {
    if (change.kind === "project") {
      work.project = true;
    } else if (change.kind === "render") {
      if (patchRender(queryClient, scope, projectId, seq, change)) work.project = true;
      if (change.status === "completed") work.previews.add(change.aspectRatio);
    } else {
      work.exports.set(`${change.clipId}:${change.id}`, { clipId: change.clipId, exportId: change.id });
    }
  }
}

/**
 * Marks preview grants stale without reading them: of one format, or of every
 * format. Only grants no screen shows are marked. A clip list re-reads the ones
 * it shows when its clips' readiness (proxy, finish time) moves, which the
 * patch above or the Project read brings, so reading them here too would read
 * them twice. A grant marked here is read when a list shows it again.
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
async function rereadingJoinedFirstReads(queryClient: QueryClient, refresh: () => Promise<unknown>): Promise<void> {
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
    work.project ? invalidateScoped(queryClient, scope, "clips", CLIP_RESOURCES.list, projectId) : undefined,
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
