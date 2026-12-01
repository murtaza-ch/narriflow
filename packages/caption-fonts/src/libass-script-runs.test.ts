import { describe, expect, test } from "bun:test";
import { libassDrawnText, libassScriptBreaks } from "./libass-script-runs";
import { CAPTION_FONTS_DIRECTORY } from "./paths";
import { layoutCaptionLine } from "./shaping";

const EMOJI = `${CAPTION_FONTS_DIRECTORY}/NotoEmoji-Regular.ttf`;
const widthEm = (text: string) => layoutCaptionLine([{ parts: [{ text, fontPath: EMOJI, spaced: true, inked: true }], gap: null, gapExtraEm: 0 }], 0, "ltr").widthEm;

describe("libass's script runs (ass_shaper_determine_script)", () => {
  test("an emoji-only event is cut at every change between Common and Inherited code points", () => {
    // 👩 | ZWJ | 💻
    expect(libassScriptBreaks("👩‍💻")).toEqual([2, 3]);
    // 1 | VS16 U+20E3
    expect(libassScriptBreaks("1️⃣")).toEqual([1]);
    expect(libassScriptBreaks("❤️")).toEqual([1]);
  });

  test("skin tones, flags and plain emoji are Common throughout", () => {
    expect(libassScriptBreaks("👍🏽🇵🇰🔥 🔥")).toEqual([]);
  });

  test("one real-script letter anywhere resolves every Common and Inherited code point", () => {
    expect(libassScriptBreaks("a👩‍💻")).toEqual([]);
    expect(libassScriptBreaks("👩‍💻 a")).toEqual([]);
    expect(libassScriptBreaks("1️⃣ ب")).toEqual([]);
  });

  test("the browser text carries a ZWNJ at each cut and is unchanged otherwise", () => {
    expect(libassDrawnText("👩‍💻")).toBe("👩‌‍‌💻");
    expect(libassDrawnText("1️⃣")).toBe("1‌️⃣");
    expect(libassDrawnText("Go 👩‍💻")).toBe("Go 👩‍💻");
  });
});

describe("the HarfBuzz line measures the runs libass shapes", () => {
  const one = widthEm("👩");

  test("an emoji-only ZWJ sequence or keycap advances by each picture drawn", () => {
    expect(widthEm("👩‍💻")).toBeCloseTo(2 * one, 4);
    expect(widthEm("👨‍👩‍👧")).toBeCloseTo(3 * one, 4);
    expect(widthEm("🏳️‍🌈")).toBeCloseTo(2 * one, 4);
    expect(widthEm("1️⃣")).toBeCloseTo(2 * one, 4);
    expect(widthEm("👩‍💻".repeat(5))).toBeCloseTo(10 * one, 4);
  });

  test("Common-only sequences and sequences beside a real-script letter still draw as one picture", () => {
    for (const text of ["👍🏽", "🇵🇰", "🔥", "❤️"]) expect(widthEm(text)).toBeCloseTo(one, 4);
    expect(widthEm("a👩‍💻") - widthEm("a")).toBeCloseTo(one, 4);
  });

  test("the browser text measures the same as the event text (ZWNJ forms no ligature and draws nothing)", () => {
    for (const text of ["👩‍💻", "👨‍👩‍👧", "1️⃣", "❤️‍🔥"]) expect(widthEm(libassDrawnText(text))).toBeCloseTo(widthEm(text), 4);
  });
});
