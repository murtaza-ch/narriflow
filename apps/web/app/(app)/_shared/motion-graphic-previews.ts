import manifest from "./motion-graphic-previews.json";

export interface MotionGraphicPreviewEntry {
  /** `motionGraphicPreviewSourceHash` of what the preview was rendered from; a mismatch means it is stale. */
  readonly hash: string;
  /** Hash of the recorded clip and poster bytes, used to invalidate re-recorded previews in browser caches. */
  readonly assetHash: string;
}

/** Recorded Graphics panel previews by template id (`bun run --cwd apps/web graphics:render`). */
export const MOTION_GRAPHIC_PREVIEWS: Readonly<Record<string, MotionGraphicPreviewEntry>> = manifest.previews as Record<string, MotionGraphicPreviewEntry>;

/** A template's recorded clip and poster, versioned by their bytes; null when it has none yet (the tile shows a plain card). */
export function motionGraphicPreviewUrls(templateId: string): { readonly video: string; readonly poster: string } | null {
  const entry = MOTION_GRAPHIC_PREVIEWS[templateId];
  if (!entry) return null;
  const version = `?v=${entry.assetHash.slice(0, 12)}`;
  return { video: `/motion-graphics/${templateId}.mp4${version}`, poster: `/motion-graphics/${templateId}.webp${version}` };
}
