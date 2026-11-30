import type { Measure } from "@narriflow/caption-scene";
import { breaksWord, type TextBlock, type TextBlockOptions, textBlock } from "./text";

/**
 * `textBlock` for narrow columns (a step label under a node, text inside a tab). `textBlock` already
 * shrinks towards `minSizePx` to keep spaced-script words whole; when even the minimum size cannot (a
 * word wider than the column), this block breaks it at the minimum size rather than at the size
 * `textBlock` settled on, so the break leaves the fewest pieces.
 */
export function wholeWordBlock(options: TextBlockOptions, measure: Measure): TextBlock {
  const min = Math.min(options.sizePx, options.minSizePx ?? options.sizePx);
  const block = textBlock(options, measure);
  return breaksWord(block) && block.sizePx > min ? textBlock({ ...options, sizePx: min, minSizePx: min }, measure) : block;
}
