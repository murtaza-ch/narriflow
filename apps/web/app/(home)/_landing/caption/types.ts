import type { ReactNode } from "react";

/** One spoken word, clip time in ms. */
export type CaptionWord = { text: string; startMs: number; endMs: number };

/** An external clock in ms (the kit's `MediaTime` fits: `{ get: time.now, subscribe: time.subscribe }`). */
export type CaptionClock = { get(): number; subscribe(cb: () => void): () => void };

export interface ProductCaptionProps {
  /** Any id in `CAPTION_PRESETS`: Classic, Dynamic or Motion. An unknown id draws nothing. */
  presetId: string;
  /** The phrase, grouped into cues by the composition plan as the product groups a clip's words. */
  words: CaptionWord[];
  /** With no `time`, the phrase loops on its own clock every `loopMs` (default: last word end + 1.5 s). */
  loopMs?: number;
  /** External clock in ms; overrides `loopMs`. */
  time?: number | CaptionClock;
  /** Default true; false freezes the own clock where it is. */
  playing?: boolean;
  /** Vertical position of the caption in the frame, percent; default is the preset's own. */
  anchorYPct?: number;
  /**
   * "frame" (default): fills its positioned parent as a video frame, a 1080-wide canvas scaled to the parent's width.
   * "line": draws only the caption, centred, scaled so its drawn box fills the parent's height (and fits its width).
   */
  fit?: "frame" | "line";
  /**
   * "frame" only: draws the caption `boost` times larger than true frame scale, as the preset cards do (they use 1.5).
   * Default 1 (what the export draws).
   */
  boost?: number;
  /** Paused or reduced motion: the time (ms) of the still to show. Default: the preset's own still rule. */
  stillMs?: number;
  className?: string;
  /** Called once, when the first drawing for this mount is ready (fonts loaded, scene built). */
  onReady?: () => void;
}

export interface ProductCaptionLazyProps extends ProductCaptionProps {
  /** Shown until the painter's code has loaded and its first drawing is ready. Default: nothing. */
  fallback?: ReactNode;
}
