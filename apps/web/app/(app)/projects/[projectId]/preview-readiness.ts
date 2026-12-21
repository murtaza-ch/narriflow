import { useEffect, useRef, useState } from "react";
import { type WorkspaceScope, invalidateScoped } from "@narriflow/api-client";
import type { QueryClient } from "@tanstack/react-query";
import type { ProjectPageClip } from "@narriflow/validators";
import { useClipApi } from "@/lib/clip-media";

/**
 * What decides which preview grant a clip gets: its proxy and when each
 * format's render last finished. A render the progress hub writes into the
 * cache carries the finish time the server stored, so the list re-reads its
 * grants once when the render lands, and the Project read at the run's end
 * agrees and moves nothing. A start or a queued retry changes neither.
 */
function readinessSignature(clips: readonly ProjectPageClip[]): string {
  return JSON.stringify(clips.map((clip) => [
    clip.id,
    clip.hasPreview,
    clip.renderVariants.map((render) => [render.aspectRatio, render.completedAt]),
  ]));
}

/** Calls `refresh` once per read whose readiness differs from the last one; the first read is the baseline. */
export function createPreviewReadinessWatcher(refresh: () => void) {
  let seen: string | null = null;
  return (clips: readonly ProjectPageClip[]) => {
    const next = readinessSignature(clips);
    if (seen !== null && seen !== next) refresh();
    seen = next;
  };
}

/** Re-reads the Project's preview grants a list shows, of every format. */
export function refreshProjectPreviews(queryClient: QueryClient, scope: WorkspaceScope, projectId: string): Promise<void> {
  return invalidateScoped(queryClient, scope, "clips", "previews", { id: projectId });
}

/**
 * Preview grants stay fresh for minutes, so a clip read or progress patch that
 * changes readiness (a proxy publishing after a Studio save, a render landing, a
 * focus refetch) renews the Project's grants. This is the only reader of the
 * grants a list shows while a run works; the progress hub marks the others
 * stale. One watcher per list: many clips changing in one read is one refetch.
 */
export function usePreviewReadinessRefresh(projectId: string, clips: readonly ProjectPageClip[]): void {
  const api = useClipApi();
  const target = useRef({ api, projectId });
  target.current = { api, projectId };
  const [watch] = useState(() => createPreviewReadinessWatcher(() => {
    const { api: current, projectId: id } = target.current;
    if (current) void refreshProjectPreviews(current.queryClient, current.scope, id);
  }));
  useEffect(() => watch(clips), [clips, watch]);
}
