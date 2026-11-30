import { describe, expect, test } from "bun:test";
import { captionFontFilePath, shapeCaptionRun } from "@narriflow/caption-fonts";
import type { Measure } from "@narriflow/caption-scene";
import { captionFontFace } from "@narriflow/validators";
import { graphicFace, textBlock } from "./text";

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
