import type { QueryClient } from "@tanstack/query-core";
import type { ProgressChange } from "@narriflow/validators/api/progress";
import { type WorkspaceScope, invalidateScoped, scopedKey } from "../core";
import { invalidateAfterClipChange } from "../clips/mutations";
import { CLIP_RESOURCES } from "../clips/queries";
import { EXPORT_RESOURCES } from "../exports/queries";
import { invalidateProject } from "../projects/mutations";
import { PROJECT_RESOURCES } from "../projects/queries";

type ClipAspectRatio = Extract<ProgressChange, { kind: "render" }>["aspectRatio"];
type RenderStatus = Extract<ProgressChange, { kind: "render" }>["status"];

/**
 * The reads a burst of events still owes, after its changes were written into
 * the cache. Percent and stage owe nothing: the hub hands them to its
 * subscribers, which hold them.
 */
export interface ProgressWork {
  /** A run reached a terminal state, or the log has a gap: everything it produced. */
  terminal: boolean;
  /** The Project screen and clip list: a new run, a change past the cap, or a patch that could not land. */
  project: boolean;
  /** Preview grant formats a finished render made playable. */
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
  status: RenderStatus;
  hasAsset: boolean;
}
interface ClipsShape {
  clips: Array<{ id: string; renderVariants: RenderVariantShape[] }>;
}

/** The cached clips with one render's new status, the same data when it already shows it, or null when the read does not hold that render. */
function withRenderStatus<T extends ClipsShape>(data: T, change: Extract<ProgressChange, { kind: "render" }>): T | null {
  const clip = data.clips.find((candidate) => candidate.id === change.clipId);
  const variant = clip?.renderVariants.find((candidate) => candidate.aspectRatio === change.aspectRatio);
  if (!clip || !variant) return null;
  const hasAsset = change.status === "completed";
  if (variant.status === change.status && variant.hasAsset === hasAsset) return data;
  const renderVariants = clip.renderVariants.map((candidate) =>
    candidate === variant ? { ...candidate, status: change.status, hasAsset } : candidate,
  );
  return { ...data, clips: data.clips.map((candidate) => (candidate === clip ? { ...candidate, renderVariants } : candidate)) };
}

/**
 * Writes one render's status into every cached read that lists the Project's
 * clips (the Project screen's tabs and the clip list). A read that is in
 * flight could answer from before this change, and one that does not hold the
 * render is behind: either is re-read instead. Returns whether one must be.
 */
function patchRenderStatus(
  queryClient: QueryClient,
  scope: WorkspaceScope,
  projectId: string,
  change: Extract<ProgressChange, { kind: "render" }>,
): boolean {
  let stale = false;
  const keys = [
    scopedKey(scope, "projects", PROJECT_RESOURCES.detail, projectId),
    scopedKey(scope, "clips", CLIP_RESOURCES.list, projectId),
  ];
  for (const queryKey of keys) {
    for (const query of queryClient.getQueryCache().findAll({ queryKey: queryKey as unknown[] })) {
      const data = query.state.data as ClipsShape | undefined;
      if (!data || !Array.isArray(data.clips)) continue;
      if (query.state.fetchStatus === "fetching") stale = true;
      const next = withRenderStatus(data, change);
      if (next === null) stale = true;
      else if (next !== data) queryClient.setQueryData(query.queryKey, next);
    }
  }
  return stale;
}

/**
 * Applies the items an event names: a clip render's status is written into the
 * cache with no request; what cannot be written (a finished render's playable
 * URL, an export's files, a Project-wide change) is added to `work` for one
 * read per item.
 */
export function applyProgressChanges(
  queryClient: QueryClient,
  scope: WorkspaceScope,
  projectId: string,
  changes: readonly ProgressChange[],
  work: ProgressWork,
): void {
  for (const change of changes) {
    if (change.kind === "project") {
      work.project = true;
    } else if (change.kind === "render") {
      if (patchRenderStatus(queryClient, scope, projectId, change)) work.project = true;
      if (change.status === "completed") work.previews.add(change.aspectRatio);
    } else {
      work.exports.set(`${change.clipId}:${change.id}`, { clipId: change.clipId, exportId: change.id });
    }
  }
}

/** Preview grants of one format; a read with no format is 9:16, the server's default. */
function invalidatePreviews(queryClient: QueryClient, scope: WorkspaceScope, projectId: string, aspectRatio: ClipAspectRatio) {
  return queryClient.invalidateQueries({
    queryKey: scopedKey(scope, "clips", CLIP_RESOURCES.previews) as unknown[],
    predicate: (query) => {
      const filters = query.queryKey[5] as { id?: unknown; aspectRatio?: unknown } | undefined;
      return filters?.id === projectId && (filters.aspectRatio ?? "9:16") === aspectRatio;
    },
  });
}

/** One burst's reads, each once. A terminal outcome covers the rest. */
export async function refreshAfterProgress(
  queryClient: QueryClient,
  scope: WorkspaceScope,
  projectId: string,
  work: ProgressWork,
): Promise<void> {
  if (work.terminal) return invalidateAfterTerminalProgress(queryClient, scope, projectId);
  const exports = [...work.exports.values()];
  await Promise.all([
    work.project ? invalidateProject(queryClient, scope, projectId) : undefined,
    work.project ? invalidateScoped(queryClient, scope, "clips", CLIP_RESOURCES.list, projectId) : undefined,
    ...[...work.previews].map((aspectRatio) => invalidatePreviews(queryClient, scope, projectId, aspectRatio)),
    ...exports.map(({ clipId, exportId }) =>
      invalidateScoped(queryClient, scope, "exports", EXPORT_RESOURCES.detail, { id: projectId, clipId, exportId }),
    ),
    exports.length ? invalidateScoped(queryClient, scope, "exports", EXPORT_RESOURCES.renderStates, projectId) : undefined,
    exports.length ? invalidateScoped(queryClient, scope, "exports", EXPORT_RESOURCES.current, projectId) : undefined,
  ]);
}

/**
 * A run reached a terminal state: everything it produced. The Project detail
 * and clips, the Project's exports and dub allowance, the lists that show its
 * counts and Workspace usage (a finished render settles credits).
 */
export async function invalidateAfterTerminalProgress(
  queryClient: QueryClient,
  scope: WorkspaceScope,
  projectId: string,
): Promise<void> {
  await Promise.all([
    invalidateAfterClipChange(queryClient, scope, projectId),
    invalidateScoped(queryClient, scope, "exports"),
    invalidateScoped(queryClient, scope, "projects", PROJECT_RESOURCES.dubsAllowance, projectId),
    invalidateScoped(queryClient, scope, "ingest", "snapshot", projectId),
  ]);
}
