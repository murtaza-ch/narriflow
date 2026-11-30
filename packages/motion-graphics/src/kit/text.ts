import { type Measure, type TextPiece, type Track, wrapTextLayer } from "@narriflow/caption-scene";
import { type CaptionFontName, captionFontFace, captionTextDirection, resolveTextLayerFace, type TextLayerFontFamily } from "@narriflow/validators";

/**
 * Text blocks: a family's text wrapped to a width, shrunk to fit, cut with an ellipsis, measured with
 * the renderer's own `measure`. Wrapping is the Text Layer's (`wrapTextLayer`), never a second
 * implementation. Each line carries its direction, so `start` alignment follows right-to-left text;
 * the renderers order the runs inside a line and fall back per glyph (emoji, scripts the face lacks)
 * exactly as they do for captions.
 */

/** A font slot drawn at one weight. */
export interface GraphicFace {
  readonly face: CaptionFontName;
  /** Cap height, em. */
  readonly capHeight: number;
  /** A fill-coloured outline, em, when the family has no heavy face for a bold request. */
  readonly fauxBoldEm: number;
}

const FAUX_BOLD_EM = 0.02;

/** The vendored face a font slot draws in, regular or bold. */
export function graphicFace(family: TextLayerFontFamily, weight: "regular" | "bold" = "regular"): GraphicFace {
  const { face, fauxBold } = resolveTextLayerFace({ font: family, bold: weight === "bold", italic: false });
  return { face, capHeight: captionFontFace(face).capHeight, fauxBoldEm: fauxBold ? FAUX_BOLD_EM : 0 };
}

export interface TextBlockOptions {
  readonly text: string;
  readonly font: GraphicFace;
  /** Size wanted, px. */
  readonly sizePx: number;
  /** Smallest size the block may shrink to before it cuts (default: no shrinking). */
  readonly minSizePx?: number;
  readonly maxWidth: number;
  /** Lines kept; the last kept line ends in an ellipsis when text is cut (default 1). */
  readonly maxLines?: number;
  /** Baseline pitch, em (default 1.2). */
  readonly lineHeight?: number;
  readonly letterSpacingEm?: number;
}

export interface TextBlockLine {
  readonly text: string;
  readonly width: number;
  readonly direction: "ltr" | "rtl";
  /** Baseline, px below the block's top (the first line's cap top). */
  readonly baseline: number;
  /**
   * The line continues a word the line above broke (a word wider than the block, or a script written
   * without spaces): no space separates the two in the text. False for the first line.
   */
  readonly continues: boolean;
}

export interface TextBlock {
  readonly lines: readonly TextBlockLine[];
  readonly sizePx: number;
  readonly letterSpacingEm: number;
  readonly font: GraphicFace;
  /** Widest line, px. */
  readonly width: number;
  /** First cap top to last line's descender, px; 0 for no text. */
  readonly height: number;
  readonly direction: "ltr" | "rtl";
  /** The text did not fit and was cut. */
  readonly truncated: boolean;
}

/** How far below the baseline a block's box reaches, em: room for descenders. */
const DESCENT_EM = 0.24;
/** A single-line fit aims this share of the exact fitting size, then steps down `FIT_STEP` × 4^k (k < `FIT_STEPS`) while it still wraps. */
const FIT_SLACK = 1 - 1e-9;
const FIT_STEP = 1e-6;
const FIT_STEPS = 4;
/** Each multi-line shrink step scales the size by this. */
const SHRINK_STEP = 0.92;
const ELLIPSIS = "…";
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** Characters that wrap between characters, not at spaces: scripts written without spaces (Han, kana, Hangul, Thai, …) and emoji. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{Extended_Pictographic}\p{Regional_Indicator}]/u;
/** A complete keycap emoji (`1️⃣`, `#️⃣`, `*️⃣`): its base alone is an ordinary digit or sign. */
const KEYCAP = /^[0-9#*]\uFE0F?\u20E3$/u;

/**
 * `text` with every `{name}` token replaced by `name` (a template's context line follows the viewer
 * name field). With no name, the token and a possessive `'s` after it go, and the spaces close up.
 */
export function fillNameToken(text: string, name: string): string {
  const trimmed = name.trim();
  if (!text.includes("{name}")) return text;
  const filled = text.replace(/\{name\}(['’]s)?/gu, (_token, possessive: string | undefined) => (trimmed ? `${trimmed}${possessive ?? ""}` : ""));
  return trimmed ? filled : filled.replace(/ {2,}/gu, " ").trim();
}

/** Text as drawn: line breaks normalised, tabs as spaces, other control characters dropped (a raw NUL ends a libass line). */
export function drawableText(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/\t/g, " ").replace(/[^\P{Cc}\n]/gu, "");
}

/**
 * `line` with an ellipsis that fits `maxWidth`: whole words are dropped from its end first; a single
 * word too long for the width is shortened grapheme by grapheme.
 */
export function ellipsize(line: string, maxWidth: number, advance: (text: string) => number): string {
  const words = line.trimEnd().split(/ +/u);
  while (words.length > 1) {
    const candidate = `${words.join(" ")}${ELLIPSIS}`;
    if (advance(candidate) <= maxWidth) return candidate;
    words.pop();
  }
  const parts = [...graphemes.segment(words[0] ?? "")].map((segment) => segment.segment);
  while (parts.length > 0) {
    const candidate = `${parts.join("").trimEnd()}${ELLIPSIS}`;
    if (advance(candidate) <= maxWidth) return candidate;
    parts.pop();
  }
  return ELLIPSIS;
}

interface Wrapped {
  readonly lines: string[];
  readonly continues: boolean[];
  /** Each spaced-script word broken mid-word, once per break. */
  readonly brokenWords: string[];
  readonly advance: (text: string) => number;
}

function wrapAt(options: TextBlockOptions, sizePx: number, measure: Measure): Wrapped {
  const spacing = options.letterSpacingEm ?? 0;
  const advance = (text: string) => measure(text, options.font.face, sizePx, spacing).advance;
  const text = drawableText(options.text).trim();
  const lines = wrapTextLayer(text, options.maxWidth, advance);
  return { ...wordContinuations(text, lines), lines, advance };
}

/**
 * For each line `wrapTextLayer` made of `text`, whether it continues a word broken at the previous
 * line's end, and the spaced-script words so broken. The wrapper joins a paragraph's words with
 * single spaces and breaks between words, at a newline or inside an overlong word, so walking the
 * text with spaces collapsed the same way finds which: after each line comes a space or newline (a
 * break between words) or the word's next grapheme.
 */
function wordContinuations(text: string, lines: readonly string[]): { continues: boolean[]; brokenWords: string[] } {
  const collapsed = text.split("\n").map((paragraph) => paragraph.split(/ +/u).filter((word) => word.length > 0).join(" ")).join("\n");
  const brokenWords: string[] = [];
  let at = 0;
  const continues = lines.map((line, index) => {
    const between = collapsed[at] === " " || collapsed[at] === "\n";
    const continued = index > 0 && at < collapsed.length && !between;
    if (continued && splitsWordAt(lines[index - 1]!, line)) {
      let start = at;
      let end = at;
      while (start > 0 && collapsed[start - 1] !== " " && collapsed[start - 1] !== "\n") start -= 1;
      while (end < collapsed.length && collapsed[end] !== " " && collapsed[end] !== "\n") end += 1;
      brokenWords.push(collapsed.slice(start, end));
    }
    if (index > 0 && between) at += 1;
    at += line.length;
    return continued;
  });
  return { continues, brokenWords };
}

/** The grapheme at the end (`last`) or start of `text`. */
function edgeGrapheme(text: string, last: boolean): string {
  const parts = [...graphemes.segment(text)];
  return (last ? parts.at(-1) : parts[0])?.segment ?? "";
}

/** True for a grapheme that wraps between characters: a script written without spaces, or an emoji. */
function unspaced(grapheme: string): boolean {
  return UNSPACED.test(grapheme) || KEYCAP.test(grapheme);
}

/** True when a line continuing from `above` (no space between them) splits a spaced-script word. */
function splitsWordAt(above: string, line: string): boolean {
  return !unspaced(edgeGrapheme(above, true)) && !unspaced(edgeGrapheme(line, false));
}

/** True when a line of `block` continues a spaced-script word the line above broke. */
export function breaksWord(block: TextBlock): boolean {
  return block.lines.some((line, index) => line.continues && splitsWordAt(block.lines[index - 1]?.text ?? "", line.text));
}

/**
 * Lay out `options.text`: wrap at `maxWidth`; if it needs more than `maxLines`, shrink towards
 * `minSizePx` (one line: straight to the size that fits; several: in steps), then cut the last kept
 * line with an ellipsis. Several lines also keep spaced-script words whole: a layout that breaks a
 * word mid-word which would fit the width whole at the minimum size shrinks on, in the same steps,
 * to the first size whose lines fit `maxLines` with every such word whole. Only a word wider than
 * the block even at the minimum may break. When no size down to the minimum works, the breaking
 * layout stands. Empty text gives an empty block.
 */
export function textBlock(options: TextBlockOptions, measure: Measure): TextBlock {
  const maxLines = Math.max(1, options.maxLines ?? 1);
  const pitchEm = options.lineHeight ?? 1.2;
  const minSize = Math.min(options.sizePx, options.minSizePx ?? options.sizePx);
  const letterSpacingEm = options.letterSpacingEm ?? 0;
  const empty: TextBlock = { lines: [], sizePx: options.sizePx, letterSpacingEm, font: options.font, width: 0, height: 0, direction: "ltr", truncated: false };
  if (drawableText(options.text).trim() === "") return empty;

  let size = options.sizePx;
  let wrapped = wrapAt(options, size, measure);
  if (wrapped.lines.length > maxLines && minSize < size) {
    if (maxLines === 1) {
      // Advance is proportional to size: one measurement finds the size at which the whole line fits.
      // Aim a hair under it: float roundoff in the remeasure must never tip a line that fits over
      // `maxWidth` (the wrapper compares strictly) and cut it with an ellipsis.
      const drawn = drawableText(options.text).trim();
      const width = wrapped.advance(drawn.replace(/\s*\n\s*/g, " "));
      size = Math.max(minSize, Math.min(size, ((size * options.maxWidth) / Math.max(width, 1e-6)) * FIT_SLACK));
      wrapped = wrapAt(options, size, measure);
      // A measure that is not exactly proportional: a few bounded steps down, never below the minimum.
      for (let step = 0; step < FIT_STEPS && wrapped.lines.length > 1 && size > minSize && !drawn.includes("\n"); step++) {
        size = Math.max(minSize, size * (1 - FIT_STEP * 4 ** step));
        wrapped = wrapAt(options, size, measure);
      }
    } else {
      while (wrapped.lines.length > maxLines && size > minSize) {
        size = Math.max(minSize, size * SHRINK_STEP);
        wrapped = wrapAt(options, size, measure);
      }
    }
  }
  // A word may break only where it is wider than the block even at the minimum size.
  const mustBreak = new Map<string, boolean>();
  const avoidable = (words: readonly string[]) =>
    words.some((word) => {
      if (!mustBreak.has(word)) mustBreak.set(word, measure(word, options.font.face, minSize, letterSpacingEm).advance > options.maxWidth);
      return !mustBreak.get(word);
    });
  if (maxLines > 1 && wrapped.lines.length <= maxLines && avoidable(wrapped.brokenWords)) {
    for (let whole = size; whole > minSize; ) {
      whole = Math.max(minSize, whole * SHRINK_STEP);
      const candidate = wrapAt(options, whole, measure);
      if (candidate.lines.length <= maxLines && !avoidable(candidate.brokenWords)) {
        size = whole;
        wrapped = candidate;
        break;
      }
    }
  }
  const truncated = wrapped.lines.length > maxLines;
  const texts = wrapped.lines.slice(0, maxLines);
  if (truncated) texts[maxLines - 1] = ellipsize(texts[maxLines - 1]!, options.maxWidth, wrapped.advance);

  const cap = options.font.capHeight * size;
  const pitch = pitchEm * size;
  const blockDirection = captionTextDirection(options.text);
  const lines = texts.map((text, index): TextBlockLine => ({
    text,
    width: text === "" ? 0 : wrapped.advance(text),
    direction: text === "" ? blockDirection : captionTextDirection(text, blockDirection),
    baseline: cap + index * pitch,
    continues: wrapped.continues[index]!,
  }));
  return {
    lines,
    sizePx: size,
    letterSpacingEm,
    font: options.font,
    width: Math.max(0, ...lines.map((line) => line.width)),
    height: cap + (lines.length - 1) * pitch + DESCENT_EM * size,
    direction: blockDirection,
    truncated,
  };
}

export type TextAlign = "start" | "center" | "end";

/** Where a line's anchor sits between `x1` and `x2`: `start` and `end` follow the line's direction. */
export function lineAnchor(line: TextBlockLine, align: TextAlign, x1: number, x2: number): { x: number; anchor: TextPiece["anchor"] } {
  if (align === "center") return { x: (x1 + x2) / 2, anchor: "baseline-center" };
  const right = (align === "start") === (line.direction === "rtl");
  return { x: right ? x2 - line.width : x1, anchor: "baseline-left" };
}

/** A text piece of one block line (or any run in the block's style), with the face's faux bold applied. */
export function blockTextPiece(
  block: Pick<TextBlock, "font" | "sizePx" | "letterSpacingEm">,
  piece: { readonly id: string; readonly z: number; readonly fromMs: number; readonly toMs: number; readonly text: string; readonly fill: string; readonly anchor: TextPiece["anchor"]; readonly track: Track; readonly origin?: { dx: number; dy: number }; readonly language?: string | null },
): TextPiece {
  const fauxBold = block.font.fauxBoldEm * block.sizePx;
  return {
    id: piece.id,
    kind: "text",
    z: piece.z,
    fromMs: piece.fromMs,
    toMs: piece.toMs,
    track: piece.track,
    ...(piece.origin ? { origin: piece.origin } : {}),
    text: piece.text,
    face: block.font.face,
    sizePx: block.sizePx,
    letterSpacingEm: block.letterSpacingEm,
    fill: piece.fill,
    ...(fauxBold > 0 ? { stroke: { widthPx: fauxBold, colour: piece.fill } } : {}),
    anchor: piece.anchor,
    ...(piece.language !== undefined ? { language: piece.language } : {}),
  };
}
