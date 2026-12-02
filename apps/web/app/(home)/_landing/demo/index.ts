/**
 * Landing v6 demo kit (spec section 4). Import everything from here:
 * `import { useDemo, LiveCaption, MediaWell, … } from "../demo";`
 * The kit's README is `_landing/README.md`; contracts are on each export.
 */
export { DemoStopped, easeInOut, easeOut, type MediaTime } from "./clock";
export { DemoCursor } from "./cursor";
export { useDecoderSlot } from "./decoders";
export { useInView, useIsTouch, useReducedMotion } from "./hooks";
export {
  activeCueIndex,
  activeWordIndex,
  captionVars,
  cuesForStyle,
  LiveCaption,
  type LiveCaptionProps,
} from "./live-caption";
export { formatTimecode, PlanTag, Ruler, ScoreChip, Timecode, TwoToneHeading } from "./marks";
export { MediaWell, type MediaWellProps } from "./media-well";
export { type PageMotion, PageMotionProvider, usePageMotion } from "./page-motion";
export {
  type CursorMoveOptions,
  type Demo,
  type DemoContext,
  type DemoMediaOptions,
  type DemoPausedBy,
  type DemoStatus,
  type DemoTarget,
  type UseDemoOptions,
  useDemo,
  useDemoTime,
} from "./use-demo";
export { seededRandom, Waveform, type WaveformProps, waveformBars } from "./waveform";
