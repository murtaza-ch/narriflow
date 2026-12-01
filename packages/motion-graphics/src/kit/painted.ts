import type { Measure } from "@narriflow/caption-scene";
import type { TextBlock } from "./text";

/**
 * Where text and popping marks actually paint, for layouts that must keep a positive gap between them.
 * A block's own box reads the requested face's cap height and a fixed descender allowance; a fallback
 * script (Arabic, say) can paint well beyond both, so a neighbour placed by the box alone can be covered.
 */

/** The largest scale an `outBack` pop reaches (1.0999…): a mark popping to scale 1 paints this far out on the way. */
export const POP_PEAK = 1.1;

/** One line's painted ink, px from its baseline (top negative, bottom positive), faux-bold outline included. */
export function lineInk(block: TextBlock, index: number, measure: Measure): { readonly top: number; readonly bottom: number } {
  const line = block.lines[index];
  if (!line) return { top: 0, bottom: 0 };
  const m = measure(line.text, block.font.face, block.sizePx, block.letterSpacingEm);
  const reach = block.font.fauxBoldEm * block.sizePx;
  return { top: m.inkTop - reach, bottom: m.inkBottom + reach };
}

/** The painted box of a block set with its first cap top at `top`, from `x1` across its width; null when it has no lines. */
export function blockInk(block: TextBlock, x1: number, top: number, measure: Measure): { x1: number; y1: number; x2: number; y2: number } | null {
  if (block.lines.length === 0) return null;
  const reach = block.font.fauxBoldEm * block.sizePx;
  const inks = block.lines.map((line, index) => {
    const ink = lineInk(block, index, measure);
    return { y1: top + line.baseline + ink.top, y2: top + line.baseline + ink.bottom };
  });
  return { x1: x1 - reach, y1: Math.min(...inks.map((ink) => ink.y1)), x2: x1 + block.width + reach, y2: Math.max(...inks.map((ink) => ink.y2)) };
}
