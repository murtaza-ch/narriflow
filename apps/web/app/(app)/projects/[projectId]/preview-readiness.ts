import { useEffect, useRef, useState } from "react";
import { invalidateScoped } from "@narriflow/api-client";
import type { ProjectPageClip } from "@narriflow/validators";
import { useClipApi } from "@/lib/clip-media";

/** What decides which preview grant a clip gets: its proxy and each format's render. */
function readinessSignature(clips: readonly ProjectPageClip[]): string {
  return JSON.stringify(clips.map((clip) => [
    clip.id,
    clip.hasPreview,
    clip.renderVariants.map((render) => [render.aspectRatio, render.status, render.hasAsset, render.completedAt]),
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

/**
 * Preview grants stay fresh for minutes, so a clip read that changes readiness (a
 * proxy publishing after a Studio save, a render landing, a focus refetch) renews
 * the Project's grants. One watcher per list: many clips changing in one read is
 * one refetch. Progress events already refresh previews through the hub.
 */
export function usePreviewReadinessRefresh(projectId: string, clips: readonly ProjectPageClip[]): void {
  const api = useClipApi();
  const target = useRef({ api, projectId });
  target.current = { api, projectId };
  const [watch] = useState(() => createPreviewReadinessWatcher(() => {
    const { api: current, projectId: id } = target.current;
    if (current) void invalidateScoped(current.queryClient, current.scope, "clips", "previews", { id });
  }));
  useEffect(() => watch(clips), [clips, watch]);
}
