import { describe, expect, test } from "bun:test";
import { captionFontFilePath, shapeCaptionRun } from "@narriflow/caption-fonts";
import type { Measure } from "@narriflow/caption-scene";
import { captionFontFace } from "@narriflow/validators";
import { breaksWord, graphicFace, textBlock } from "./text";

/**
 * A single-line block shrinks to the size at which its whole line fits. Float roundoff in that size
 * must never tip a line that fits over the width (the wrapper compares strictly) and cut it with an
 * ellipsis, whatever the script; text that does not fit at the minimum size still truncates.
 */

/** HarfBuzz shaping in the face the renderers fall back to for the string's script (as the export's measurer does for one-script text). */
const measure: Measure = (text, face, sizePx, letterSpacingEm) => {
  const file = /\p{Script=Arabic}/u.test(text) ? "NotoSansArabic-Regular.ttf" : /\p{Script=Han}/u.test(text) ? "NotoSansSC-Regular.otf" : captionFontFace(face).file;
  const run = shapeCaptionRun(captionFontFilePath(file), text);
  return { advance: run.advanceEm * sizePx + letterSpacingEm * sizePx * Math.max(0, run.clusters.length - 1), inkTop: -run.inkTopEm * sizePx, inkBottom: run.inkBottomEm * sizePx, ascent: sizePx, descent: 0.3 * sizePx };
};

const CASES = [
  { text: "٤٠٪ خصم", font: graphicFace("Inter Tight", "bold") },
  { text: "Creator launch", font: graphicFace("Inter Tight", "bold") },
  { text: "Make it better", font: graphicFace("Inter Tight", "bold") },
  { text: "创作者限时优惠", font: graphicFace("Inter", "bold") },
  { text: "Make it better", font: graphicFace("Inter"), letterSpacingEm: 0.08 },
] as const;
const SIZE = 120;
const MIN = 48;

describe("single-line fit", () => {
  test("a line that fits at or above the minimum size is never cut, at any width", () => {
    const cut: string[] = [];
    for (const item of CASES) {
      const spacing = "letterSpacingEm" in item ? item.letterSpacingEm : 0;
      const natural = measure(item.text, item.font.face, SIZE, spacing).advance;
      const atMin = measure(item.text, item.font.face, MIN, spacing).advance;
      // Widths from the minimum fit up past the natural width, in irregular steps.
      for (let index = 0; index <= 600; index++) {
        const maxWidth = atMin + ((natural * 1.02 - atMin) * index) / 600 + index * 1e-7;
        const block = textBlock({ text: item.text, font: item.font, sizePx: SIZE, minSizePx: MIN, maxWidth, letterSpacingEm: spacing }, measure);
        if (block.truncated || block.lines.length !== 1 || block.lines[0]!.text !== item.text || block.width > maxWidth) cut.push(`${item.text} @ ${maxWidth}: ${block.lines.map((line) => line.text).join(" | ")}`);
      }
    }
    expect(cut).toEqual([]);
  });

  test("just above the natural width keeps the wanted size; just below shrinks a hair and keeps every word", () => {
    for (const item of CASES) {
      const spacing = "letterSpacingEm" in item ? item.letterSpacingEm : 0;
      const natural = measure(item.text, item.font.face, SIZE, spacing).advance;
      const above = textBlock({ text: item.text, font: item.font, sizePx: SIZE, minSizePx: MIN, maxWidth: natural + 1e-6, letterSpacingEm: spacing }, measure);
      expect([above.sizePx, above.lines[0]!.text, above.truncated]).toEqual([SIZE, item.text, false]);
      const below = textBlock({ text: item.text, font: item.font, sizePx: SIZE, minSizePx: MIN, maxWidth: natural - 1e-6, letterSpacingEm: spacing }, measure);
      expect([below.lines[0]!.text, below.truncated]).toEqual([item.text, false]);
      expect(below.sizePx).toBeLessThan(SIZE);
      expect(below.sizePx).toBeGreaterThan(SIZE * 0.999);
    }
  });

  test("text that does not fit at the minimum size still truncates with an ellipsis", () => {
    for (const item of CASES) {
      const spacing = "letterSpacingEm" in item ? item.letterSpacingEm : 0;
      const atMin = measure(item.text, item.font.face, MIN, spacing).advance;
      const block = textBlock({ text: item.text, font: item.font, sizePx: SIZE, minSizePx: MIN, maxWidth: atMin * 0.8, letterSpacingEm: spacing }, measure);
      expect(block.truncated).toBe(true);
      expect(block.sizePx).toBe(MIN);
      expect(block.lines).toHaveLength(1);
      expect(block.lines[0]!.text.endsWith("…")).toBe(true);
      expect(block.width).toBeLessThanOrEqual(atMin * 0.8);
    }
  });
});

/**
 * Several lines keep spaced-script words whole: a layout that breaks a word mid-word shrinks on
 * towards the minimum size until every word fits whole within the line count. A word too wide even
 * at the minimum breaks (or is cut) exactly as before; scripts written without spaces and emoji wrap
 * between characters at the wanted size.
 */
describe("whole words across lines", () => {
  const bold = graphicFace("Inter Tight", "bold");
  const advance = (text: string, sizePx: number, font = bold) => measure(text, font.face, sizePx, 0).advance;

  test("a run that fits whole at the minimum size is never split, at any width", () => {
    const split: string[] = [];
    for (const glyph of ["M", "W"]) {
      for (const count of [6, 9, 14]) {
        const text = glyph.repeat(count);
        const atMin = advance(text, MIN);
        const natural = advance(text, SIZE);
        for (let index = 0; index <= 120; index++) {
          const maxWidth = atMin + 1e-6 + ((natural - atMin) * index) / 120;
          for (const maxLines of [2, 3]) {
            const block = textBlock({ text, font: bold, sizePx: SIZE, minSizePx: MIN, maxWidth, maxLines }, measure);
            if (breaksWord(block) || block.truncated || block.lines.length !== 1 || block.sizePx < MIN || block.width > maxWidth) split.push(`${text} @ ${maxWidth}/${maxLines}: ${block.lines.map((line) => line.text).join(" | ")}`);
          }
        }
      }
    }
    expect(split).toEqual([]);
  });

  test("the wanted size splits the run, the shrunk block keeps it whole", () => {
    const text = "MMMMMMMMMM";
    const maxWidth = advance(text, (SIZE + MIN) / 2);
    expect(breaksWord(textBlock({ text, font: bold, sizePx: SIZE, maxWidth, maxLines: 2 }, measure))).toBe(true);
    const block = textBlock({ text, font: bold, sizePx: SIZE, minSizePx: MIN, maxWidth, maxLines: 2 }, measure);
    expect(block.lines.map((line) => line.text)).toEqual([text]);
    expect(block.sizePx).toBeLessThan(SIZE);
    expect(block.sizePx).toBeGreaterThanOrEqual(MIN);
  });

  test("a two-word phrase breaks between its words, not inside them", () => {
    for (const text of ["MMMMMM WWWWWW", "Learn Extraordinary"]) {
      const widest = Math.max(...text.split(" ").map((word) => advance(word, MIN)));
      for (const maxWidth of [widest + 1e-6, widest * 1.2, advance(text.split(" ")[1]!, SIZE) - 1]) {
        const block = textBlock({ text, font: bold, sizePx: SIZE, minSizePx: MIN, maxWidth, maxLines: 2 }, measure);
        expect(breaksWord(block)).toBe(false);
        expect(block.truncated).toBe(false);
        expect(block.lines.map((line) => line.text).join(" ")).toBe(text);
        expect(block.width).toBeLessThanOrEqual(maxWidth);
      }
    }
  });

  test("a word wider than the block at the minimum size breaks or is cut exactly as before", () => {
    const word = "Supercalifragilisticexpialidocious";
    const maxWidth = advance(word, MIN) * 0.4;
    // Room for its pieces at the wanted size: shrinking cannot keep it whole, so it breaks unshrunk.
    const roomy = textBlock({ text: word, font: bold, sizePx: SIZE, minSizePx: MIN, maxWidth, maxLines: 8 }, measure);
    expect(roomy.sizePx).toBe(SIZE);
    expect(breaksWord(roomy)).toBe(true);
    expect(roomy.truncated).toBe(false);
    expect(roomy).toEqual(textBlock({ text: word, font: bold, sizePx: SIZE, maxWidth, maxLines: 8 }, measure));
    // Too many pieces even at the minimum: the last kept line ends in an ellipsis at the minimum.
    const cut = textBlock({ text: word, font: bold, sizePx: SIZE, minSizePx: MIN, maxWidth, maxLines: 2 }, measure);
    expect(cut.sizePx).toBe(MIN);
    expect(cut.truncated).toBe(true);
    expect(cut.lines).toHaveLength(2);
    expect(cut.lines[1]!.text.endsWith("…")).toBe(true);
  });

  test("text in a script without spaces wraps between characters at the wanted size", () => {
    const font = graphicFace("Inter", "bold");
    const text = "创作者限时优惠创作者限时优惠";
    const maxWidth = advance(text, SIZE, font) * 0.6;
    const block = textBlock({ text, font, sizePx: SIZE, minSizePx: MIN, maxWidth, maxLines: 2 }, measure);
    expect(block.sizePx).toBe(SIZE);
    expect(block.lines).toHaveLength(2);
    expect(block.lines[1]!.continues).toBe(true);
    expect(breaksWord(block)).toBe(false);
  });

  test("a run of emoji wraps between emoji at the wanted size", () => {
    const font = graphicFace("Inter", "bold");
    const text = "🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥";
    const maxWidth = advance(text, SIZE, font) * 0.6;
    const block = textBlock({ text, font, sizePx: SIZE, minSizePx: MIN, maxWidth, maxLines: 2 }, measure);
    expect(block.sizePx).toBe(SIZE);
    expect(block.lines).toHaveLength(2);
    expect(breaksWord(block)).toBe(false);
  });

  test("keycap emoji wrap between keycaps at the wanted size; bare digits stay whole", () => {
    const font = graphicFace("Inter", "bold");
    for (const keycap of ["1️⃣", "#️⃣", "*️⃣", "1⃣"]) {
      const text = keycap.repeat(10);
      const maxWidth = advance(keycap.repeat(6), 48, font) + 1e-6;
      const block = textBlock({ text, font, sizePx: 48, minSizePx: 24, maxWidth, maxLines: 2 }, measure);
      expect(block.sizePx).toBe(48);
      expect(block.lines.map((line) => line.text)).toEqual([keycap.repeat(6), keycap.repeat(4)]);
      expect(breaksWord(block)).toBe(false);
    }
    const digits = "1111111111";
    const maxWidth = advance(digits, 36, font);
    const block = textBlock({ text: digits, font, sizePx: 48, minSizePx: 24, maxWidth, maxLines: 2 }, measure);
    expect(block.lines.map((line) => line.text)).toEqual([digits]);
    expect(block.sizePx).toBeLessThan(48);
  });

  test("a word too wide even at the minimum may break; a word beside it that fits stays whole", () => {
    // After the catalogue's partial-input rows: twitter-post body `W×18 W×27` at 42 px painted
    // `W×17 / W / W×17 / W×10` although at its 34 px floor the first word fits whole.
    for (const [first, second] of [
      ["W".repeat(18), "W".repeat(27)],
      ["M".repeat(25), "W".repeat(27)],
      ["M".repeat(18), "W".repeat(27)],
    ] as const) {
      const size = 42;
      const min = 34;
      const maxWidth = advance(first, min) * 1.02;
      expect(advance(second, min)).toBeGreaterThan(maxWidth);
      expect(advance(first, size)).toBeGreaterThan(maxWidth);
      const block = textBlock({ text: `${first} ${second}`, font: bold, sizePx: size, minSizePx: min, maxWidth, maxLines: 6 }, measure);
      expect(block.lines[0]!.text).toBe(first);
      expect(block.lines[1]!.continues).toBe(false);
      expect(block.lines.slice(1).map((line) => line.text).join("")).toBe(second);
      expect(block.truncated).toBe(false);
      expect(block.sizePx).toBeLessThan(size);
      expect(block.sizePx).toBeGreaterThanOrEqual(min);
      expect(block.width).toBeLessThanOrEqual(maxWidth);
    }
  });

  test("a typed newline stays a break; the run after it is kept whole", () => {
    const run = "MMMMMMMMMM";
    const maxWidth = advance(run, (SIZE + MIN) / 2);
    const block = textBlock({ text: `Hello\n${run}`, font: bold, sizePx: SIZE, minSizePx: MIN, maxWidth, maxLines: 3 }, measure);
    expect(block.lines.map((line) => line.text)).toEqual(["Hello", run]);
    expect(block.lines[1]!.continues).toBe(false);
    expect(block.sizePx).toBeLessThan(SIZE);
  });
});
