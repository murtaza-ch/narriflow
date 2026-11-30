import { describe, expect, test } from "bun:test";
import type { Measure } from "@narriflow/caption-scene";
import { breaksWord, wholeWordBlock } from "./fit";
import { graphicFace, textBlock } from "./text";

/** 0.55 em per character. */
const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const font = graphicFace("Inter");

describe("wholeWordBlock", () => {
  test("shrinks until a long word fits whole, instead of breaking it", () => {
    // "Extraordinary" is 13 characters: 13 × 0.55 × 32 = 228.8 px, wider than 160 px.
    const options = { text: "Extraordinary edit", font, sizePx: 32, minSizePx: 20, maxWidth: 160, maxLines: 2 };
    expect(breaksWord(textBlock(options, measure))).toBe(true);
    const block = wholeWordBlock(options, measure);
    expect(breaksWord(block)).toBe(false);
    expect(block.sizePx).toBeLessThan(32);
    expect(block.lines.map((line) => line.text)).toEqual(["Extraordinary", "edit"]);
  });

  test("stops at the minimum size, breaking the word only then", () => {
    const block = wholeWordBlock({ text: "Extraordinarily", font, sizePx: 32, minSizePx: 28, maxWidth: 120, maxLines: 2 }, measure);
    expect(block.sizePx).toBe(28);
  });

  test("leaves text in scripts without spaces at its size", () => {
    const options = { text: "这是一个关于剪辑的问题", font, sizePx: 32, minSizePx: 20, maxWidth: 120, maxLines: 2 };
    expect(wholeWordBlock(options, measure)).toEqual(textBlock(options, measure));
  });
});
