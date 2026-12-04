import manifest from "./motion-graphic-previews.json";

export interface MotionGraphicPreviewEntry {
  /** `motionGraphicPreviewSourceHash` of what the poster was rendered from; a mismatch means it is stale. */
  readonly hash: string;
  /** Hash of the recorded poster bytes, used to invalidate re-recorded posters in browser caches. */
  readonly assetHash: string;
}

/** Recorded Graphics panel posters by template id (`bun run --cwd apps/web graphics:render`). */
export const MOTION_GRAPHIC_PREVIEWS: Readonly<Record<string, MotionGraphicPreviewEntry>> = manifest.previews as Record<string, MotionGraphicPreviewEntry>;

/** A template's recorded poster, versioned by its bytes; null when it has none yet (the tile shows a plain card). */
export function motionGraphicPosterUrl(templateId: string): string | null {
  const entry = MOTION_GRAPHIC_PREVIEWS[templateId];
  return entry ? `/motion-graphics/${templateId}.webp?v=${entry.assetHash.slice(0, 12)}` : null;
}
