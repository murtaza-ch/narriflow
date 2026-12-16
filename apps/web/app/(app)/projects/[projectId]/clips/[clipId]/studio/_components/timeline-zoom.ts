import type { TranscriptUtterance } from "@narriflow/validators";

// The timeline's zoom scale and its two presets, Fit · Word and Fit · Clip. Pure and DOM-free.

/** Mirrors timeline.tsx's own `TIMELINE_PX_PER_SEC = 80 * timelineZoom`.
 *  Duplicated (not imported) so this module has zero dependency on the
 *  component file and stays trivially unit-testable. */
export const TIMELINE_BASE_PX_PER_SEC = 80;

export const TIMELINE_ZOOM_MIN = 0.05;
export const TIMELINE_ZOOM_MAX = 8;

/** The furthest zoom-out still draws the whole clip this wide, so a clip over two minutes can zoom out past
 *  `TIMELINE_ZOOM_MIN` until all of it is in view in a narrow window. */
const WHOLE_CLIP_MIN_PX = 480;

export function timelineZoomMin(durationSec: number): number {
  return durationSec > 0 ? Math.min(TIMELINE_ZOOM_MIN, WHOLE_CLIP_MIN_PX / (TIMELINE_BASE_PX_PER_SEC * durationSec)) : TIMELINE_ZOOM_MIN;
}

/** Vizard's word preset sits at roughly 500px/s in the audited clip. */
export const FIT_WORD_TARGET_PX_PER_SEC = 500;

function clampZoom(zoom: number, min = TIMELINE_ZOOM_MIN): number {
  return Math.max(min, Math.min(TIMELINE_ZOOM_MAX, zoom));
}

/** Fit · Word: a stable time scale where single words read comfortably. One-shot preset — the caller
 *  passes the result straight to `setTimelineZoom`; the slider stays free afterwards. */
export function zoomForFitToWord(utterances: TranscriptUtterance[]): number {
  // A fast speaker should not make words less readable, so this targets a time scale, not the clip's
  // speaking rate; with no transcript it stays at 1.
  if (utterances.length === 0) return clampZoom(1);
  return clampZoom(FIT_WORD_TARGET_PX_PER_SEC / TIMELINE_BASE_PX_PER_SEC);
}

/** Zoom level that fits the complete edited clip inside the visible strip. */
export function zoomForFitToSentence(durationSec: number, viewportPx: number): number {
  if (durationSec <= 0 || viewportPx <= 0) return clampZoom(1);
  return clampZoom(viewportPx / (TIMELINE_BASE_PX_PER_SEC * durationSec), timelineZoomMin(durationSec));
}

/** One step out. After a cut the clip's furthest zoom-out can be above the current zoom; then it stays. */
export function zoomOutStep(current: number, durationSec: number): number {
  return Math.min(current, Math.max(timelineZoomMin(durationSec), current - 0.25));
}

/** Gentle, proportional pinch/Ctrl-wheel zoom, bounded even for a coarse mouse wheel. */
export function zoomForWheel(current: number, deltaPixels: number, durationSec: number): number {
  return clampZoom(current * Math.exp(-Math.max(-100, Math.min(100, deltaPixels)) * 0.001), Math.min(current, timelineZoomMin(durationSec)));
}
