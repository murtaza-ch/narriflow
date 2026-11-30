import type { Measure } from "@narriflow/caption-scene";
import { type TextBlock, type TextBlockOptions, textBlock } from "./text";

/**
 * Text blocks for narrow columns (a step label under a node, text inside a tab): a word wider than the
 * column would be broken mid-word by the wrapper ("Extraordin / ary"), so the block shrinks first, in
 * steps towards `minSizePx`, until every word fits whole. Scripts written without spaces (Han, kana,
 * Hangul, Thai, …) break between characters by design and never trigger the shrink. Layout still goes
 * through `textBlock` alone.
 */

/** Characters of scripts that wrap between characters, not at spaces. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** True when a line of `block` continues a spaced-script word the line above broke. */
export function breaksWord(block: TextBlock): boolean {
  return block.lines.some((line, index) => {
    if (!line.continues) return false;
    const before = [...(block.lines[index - 1]?.text ?? "")].pop() ?? "";
    const after = [...line.text][0] ?? "";
    return !UNSPACED.test(before) && !UNSPACED.test(after);
  });
}

/** `textBlock`, shrunk in 8% steps (not below `minSizePx`) while it would break a word mid-word. */
export function wholeWordBlock(options: TextBlockOptions, measure: Measure): TextBlock {
  const min = Math.min(options.sizePx, options.minSizePx ?? options.sizePx);
  let size = options.sizePx;
  let block = textBlock(options, measure);
  while (breaksWord(block) && size > min) {
    size = Math.max(min, size * 0.92);
    block = textBlock({ ...options, sizePx: size, minSizePx: Math.min(size, min) }, measure);
  }
  return block;
}
