import { useCallback } from "react";
import type { CompositionCaptionVisualLayer } from "@narriflow/composition-plan";
import type { CaptionTimeSource } from "./caption-block-painter";
import { captionActiveWordIndex, captionLayerAt } from "./caption-cue-at";
import { useClockSelection } from "./clock-selection";

export type LiveCaptionLayer = { readonly layer: CompositionCaptionVisualLayer | null; readonly activeIndex: number };

const sameLiveCaptionLayer = (previous: LiveCaptionLayer, next: LiveCaptionLayer) =>
  previous.layer === next.layer && previous.activeIndex === next.activeIndex;

/**
 * The plan's caption layer under the playhead and its active word. It changes only when the cue or (for a classic
 * line) the active word changes; a block cue's poses are painted from the clock by the block painter.
 */
export function useLiveCaptionLayer(clock: CaptionTimeSource, layers: readonly CompositionCaptionVisualLayer[]): LiveCaptionLayer {
  const select = useCallback(
    (timeSec: number): LiveCaptionLayer => {
      const layer = captionLayerAt(layers, timeSec);
      return { layer, activeIndex: layer && !layer.block ? captionActiveWordIndex(layer, timeSec) : -1 };
    },
    [layers],
  );
  return useClockSelection(clock, select, sameLiveCaptionLayer);
}
