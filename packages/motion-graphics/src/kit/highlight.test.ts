import { describe, expect, test } from "bun:test";
import type { Measure } from "@narriflow/caption-scene";
import { MIN_TYPING_MS, messageSchedule, phraseSpans, splitBeat, typingDots } from "./highlight";
import { graphicFace, textBlock } from "./text";

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.5 * sizePx, inkTop: -0.7 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1 * sizePx, descent: 0.3 * sizePx });
const inter = graphicFace("Inter");
const block = (text: string, maxWidth: number) => textBlock({ text, font: inter, sizePx: 10, maxWidth, maxLines: 6 }, measure);

describe("phraseSpans", () => {
  test("finds the phrase on one line, ignoring case and spacing", () => {
    const spans = phraseSpans(block("Make one clear promise", 1000), "ONE   clear", measure);
    expect(spans).toEqual([{ line: 0, x1: 25, x2: 70, text: "one clear" }]);
  });

  test("a phrase that wraps gets one span per line", () => {
    // 5 px per character; 60 px holds "Make one" and "clear promise" on separate lines.
    const wrapped = block("Make one clear promise", 60);
    expect(wrapped.lines.map((line) => line.text)).toEqual(["Make one", "clear", "promise"]);
    expect(phraseSpans(wrapped, "one clear promise", measure)).toEqual([
      { line: 0, x1: 25, x2: 40, text: "one" },
      { line: 1, x1: 0, x2: 25, text: "clear" },
      { line: 2, x1: 0, x2: 35, text: "promise" },
    ]);
  });

  test("a phrase across a soft break with no space (CJK) is found, one span per line", () => {
    // 5 px per character; 40 px holds eight characters a line.
    const cjk = block("这是一个关于剪辑的非常好的问题吗", 40);
    expect(cjk.lines.map((line) => [line.text, line.continues])).toEqual([["这是一个关于剪辑", false], ["的非常好的问题吗", true]]);
    expect(phraseSpans(cjk, "剪辑的非常", measure)).toEqual([
      { line: 0, x1: 30, x2: 40, text: "剪辑" },
      { line: 1, x1: 0, x2: 15, text: "的非常" },
    ]);
    // A phrase made by joining the lines with a space is not in the text.
    expect(phraseSpans(cjk, "剪辑 的", measure)).toEqual([]);
  });

  test("a Latin word broken without whitespace still matches across the break", () => {
    const long = block("Go supercalifragilistic now", 50);
    expect(long.lines.map((line) => [line.text, line.continues])).toEqual([["Go", false], ["supercalif", false], ["ragilistic", true], ["now", false]]);
    expect(phraseSpans(long, "califragilistic now", measure)).toEqual([
      { line: 1, x1: 25, x2: 50, text: "calif" },
      { line: 2, x1: 0, x2: 50, text: "ragilistic" },
      { line: 3, x1: 0, x2: 15, text: "now" },
    ]);
  });

  test("an absent or empty phrase has no spans", () => {
    expect(phraseSpans(block("Make one clear promise", 1000), "missing", measure)).toEqual([]);
    expect(phraseSpans(block("Make one clear promise", 1000), "  ", measure)).toEqual([]);
  });

  test("a right-to-left line counts from its right edge", () => {
    const rtl = block("אחת שתיים שלוש", 1000);
    const [span] = phraseSpans(rtl, "אחת", measure);
    expect(span).toEqual({ line: 0, x1: rtl.lines[0]!.width - 15, x2: rtl.lines[0]!.width, text: "אחת" });
  });
});

describe("splitBeat", () => {
  test("cuts a beat in consecutive parts by weight", () => {
    expect(splitBeat({ startMs: 100, durMs: 300 }, [1, 2])).toEqual([{ startMs: 100, durMs: 100 }, { startMs: 200, durMs: 200 }]);
  });
});

describe("messageSchedule", () => {
  const timing = { typingMs: 600, arriveMs: 300, gapMs: 200, typed: (index: number) => index > 0 };

  test("natural timing when the messages fit", () => {
    const run = messageSchedule({ startMs: 0, endMs: 5000 }, 3, timing);
    expect(run).toEqual([
      { typing: null, arrive: { startMs: 0, durMs: 300 } },
      { typing: { startMs: 500, durMs: 600 }, arrive: { startMs: 1100, durMs: 300 } },
      { typing: { startMs: 1600, durMs: 600 }, arrive: { startMs: 2200, durMs: 300 } },
    ]);
  });

  test("every message arrives inside a tight window, short pauses dropped", () => {
    const run = messageSchedule({ startMs: 0, endMs: 600 }, 3, timing);
    for (const beat of run) {
      expect(beat.typing === null || beat.typing.durMs >= MIN_TYPING_MS).toBe(true);
      expect(beat.arrive.startMs + beat.arrive.durMs).toBeLessThanOrEqual(600 + 1e-6);
    }
    expect(run.every((beat) => beat.typing === null)).toBe(true);
  });
});

describe("typingDots", () => {
  test("three dots, inside the window, resting at the end", () => {
    const dots = typingDots({ id: "t", z: 0, x: 0, y: 50, startMs: 1000, endMs: 1800, radius: 4, spacing: 10, bounce: 5, colour: "#000000" });
    expect(dots.map((dot) => dot.id)).toEqual(["t:0", "t:1", "t:2"]);
    for (const dot of dots) {
      expect([dot.fromMs, dot.toMs]).toEqual([1000, 1800]);
      const y = dot.track.y!;
      expect(y[y.length - 1]![1]).toBe(50);
      expect(y.every((frame) => frame[0] <= 1800)).toBe(true);
    }
  });
});
