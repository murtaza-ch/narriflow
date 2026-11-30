import { describe, expect, test } from "bun:test";
import { kf, type Measure } from "@narriflow/caption-scene";
import { parseGraphicNumber } from "@narriflow/validators";
import { initials } from "./avatar";
import { contrastText } from "./colour";
import { moveTrack, pop, rise, sink, wipeClip } from "./motion";
import { COUNT_UP_MAX_STATES, countUp, formatGraphicNumber, ROLLING_MAX_PIECES, ROLLING_MAX_POSITIONS, ROLLING_STATES_PER_POSITION, rollingDigits } from "./number";
import { phases } from "./phases";
import { fillNameToken, graphicFace, lineAnchor, textBlock } from "./text";

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.5 * sizePx, inkTop: -0.7 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1 * sizePx, descent: 0.3 * sizePx });
const inter = graphicFace("Inter");

describe("phases", () => {
  test("a long graphic keeps its intro and outro", () => {
    expect(phases(1000, 5000, { introMs: 600, outroMs: 300 })).toEqual({ fromMs: 1000, toMs: 5000, introMs: 600, introEnd: 1600, outroMs: 300, outroStart: 4700 });
  });
  test("a one-second graphic compresses both, keeping 40% as hold", () => {
    const ph = phases(0, 1000, { introMs: 600, outroMs: 300 });
    expect(ph.introMs).toBeCloseTo(400);
    expect(ph.outroMs).toBeCloseTo(200);
    expect(ph.outroStart - ph.introEnd).toBeCloseTo(400);
  });
});

describe("count-up", () => {
  const states = (text: string, durMs = 1000) => countUp(text, parseGraphicNumber(text), { startMs: 0, durMs, endMs: 4000 });

  test.each(["2.4M", "$87 M", "57%", "1,200", "+128%", "-5 pts"])("%s: ≤ 24 contiguous states ending on the typed text", (text) => {
    const run = states(text);
    expect(run.length).toBeGreaterThan(1);
    expect(run.length).toBeLessThanOrEqual(COUNT_UP_MAX_STATES);
    expect(run[run.length - 1]!.text).toBe(text);
    expect(run[run.length - 1]!.toMs).toBe(4000);
    for (let index = 1; index < run.length; index++) expect(run[index]!.fromMs).toBe(run[index - 1]!.toMs);
    expect(new Set(run.map((state) => state.text)).size).toBe(run.length);
  });

  test("states keep the prefix, suffix, decimals and grouping", () => {
    expect(states("2.4M").every((state) => /^\d\.\dM$/.test(state.text))).toBe(true);
    expect(states("$87 M").every((state) => /^\$\d+ M$/.test(state.text))).toBe(true);
    expect(states("57%").every((state) => /^\d+%$/.test(state.text))).toBe(true);
    expect(states("1,200").some((state) => state.text === "1,200")).toBe(true);
    expect(states("12,345,678").every((state) => /^\d{1,3}(,\d{3})*$/.test(state.text))).toBe(true);
  });

  test("small whole numbers count each value once; text without a number holds still", () => {
    expect(states("3").map((state) => state.text)).toEqual(["0", "1", "2", "3"]);
    expect(countUp("lots", null, { startMs: 0, durMs: 500, endMs: 900, wrap: (text) => `~${text}` })).toEqual([{ text: "~lots", fromMs: 0, toMs: 900 }]);
  });

  test("formatting is locale-independent", () => {
    expect(formatGraphicNumber(1234567.891, 2, true)).toBe("1,234,567.89");
    expect(formatGraphicNumber(-0.001, 1, false)).toBe("0.0");
    expect(formatGraphicNumber(-12.5, 0, false)).toBe("-13");
  });

  test("a rolling ticket rolls at most 6 positions of at most 12 states, the rightmost settling last", () => {
    const run = rollingDigits("$1,234,567", { startMs: 0, durMs: 2000, endMs: 4000 });
    expect(run.map((part) => part.final).join("")).toBe("$1,234,567");
    const rolling = run.filter((part) => part.rolling);
    expect(rolling.length).toBe(ROLLING_MAX_POSITIONS);
    for (const part of rolling) {
      expect(part.states.length).toBeLessThanOrEqual(ROLLING_STATES_PER_POSITION);
      expect(part.states[part.states.length - 1]!.text).toBe(part.final);
    }
    const settle = rolling.map((part) => part.states[part.states.length - 1]!.fromMs);
    expect([...settle].sort((a, b) => a - b)).toEqual(settle);
    // Still graphemes merge into runs: "$1,2", then "," between the rolling digits.
    expect(run.filter((part) => !part.rolling).map((part) => part.final)).toEqual(["$1,", ","]);
  });

  test.each(["1234567890123456", "$9999999999999999 views", "12345678901234567890123456", "1,2,3,4,5,6,7,8,9", "7", "no digits"])(
    "%s: never more than 72 pieces in all, still runs included",
    (text) => {
      const run = rollingDigits(text, { startMs: 0, durMs: 60_000, endMs: 90_000 });
      expect(run.map((part) => part.final).join("")).toBe(text);
      expect(run.reduce((sum, part) => sum + part.states.length, 0)).toBeLessThanOrEqual(ROLLING_MAX_PIECES);
    },
  );
});

describe("textBlock", () => {
  test("wraps with the Text Layer wrap and cuts the last kept line with an ellipsis", () => {
    const block = textBlock({ text: "one two three four five six seven eight", font: inter, sizePx: 10, maxWidth: 50, maxLines: 2 }, measure);
    expect(block.lines.map((line) => line.text)).toEqual(["one two", "three…"]);
    expect(block.truncated).toBe(true);
    expect(block.lines.every((line) => line.width <= 50)).toBe(true);
  });

  test("one line shrinks straight to the size that fits, down to the minimum", () => {
    const block = textBlock({ text: "abcdefghij", font: inter, sizePx: 20, minSizePx: 8, maxWidth: 60 }, measure);
    expect(block.sizePx).toBeCloseTo(12);
    expect(block.lines[0]!.text).toBe("abcdefghij");
    const floor = textBlock({ text: "abcdefghijklmnopqrstuvwxyz", font: inter, sizePx: 20, minSizePx: 8, maxWidth: 60 }, measure);
    expect(floor.sizePx).toBe(8);
    expect(floor.lines[0]!.text.endsWith("…")).toBe(true);
  });

  test("never cuts inside a grapheme; empty text is an empty block", () => {
    const block = textBlock({ text: "👨‍👩‍👧‍👦👨‍👩‍👧‍👦👨‍👩‍👧‍👦👨‍👩‍👧‍👦👨‍👩‍👧‍👦", font: inter, sizePx: 10, maxWidth: 20 }, measure);
    expect(block.lines[0]!.text.replace("…", "").length % "👨‍👩‍👧‍👦".length).toBe(0);
    expect(textBlock({ text: "  \n ", font: inter, sizePx: 10, maxWidth: 20 }, measure)).toMatchObject({ lines: [], height: 0 });
  });

  test("start alignment follows each line's direction", () => {
    const block = textBlock({ text: "مرحبا بكم", font: inter, sizePx: 10, maxWidth: 200 }, measure);
    expect(block.direction).toBe("rtl");
    expect(lineAnchor(block.lines[0]!, "start", 0, 200)).toEqual({ x: 200 - block.lines[0]!.width, anchor: "baseline-left" });
    const latin = textBlock({ text: "hello", font: inter, sizePx: 10, maxWidth: 200 }, measure);
    expect(lineAnchor(latin.lines[0]!, "start", 0, 200)).toEqual({ x: 0, anchor: "baseline-left" });
  });

  test("{name} tokens follow the name; an empty name closes up", () => {
    expect(fillNameToken("Reply to {name}'s comment", "Alice")).toBe("Reply to Alice's comment");
    expect(fillNameToken("Replying to {name}", " Shirley Gao ")).toBe("Replying to Shirley Gao");
    expect(fillNameToken("Reply to {name}'s comment", "")).toBe("Reply to comment");
    expect(fillNameToken("No token here", "Alice")).toBe("No token here");
  });

  test("a family without a heavy face draws bold with a fill outline", () => {
    expect(graphicFace("Inter", "bold")).toMatchObject({ face: "Inter", fauxBoldEm: 0 });
    expect(graphicFace("Anton", "bold").fauxBoldEm).toBeGreaterThan(0);
  });
});

describe("motion, avatar and colour", () => {
  test("an entrance goes from its off pose to rest and an exit back out", () => {
    const track = moveTrack({ x: 100, y: 200 }, { move: rise(40), beat: { startMs: 0, durMs: 400 } }, { move: sink(10), beat: { startMs: 3000, durMs: 300 } });
    expect(kf(0, track.y!)).toBe(240);
    expect(kf(400, track.y!)).toBe(200);
    expect(kf(3300, track.y!)).toBe(210);
    expect(kf(0, track.o!)).toBe(0);
    expect(kf(1000, track.o!)).toBe(1);
    expect(kf(3300, track.o!)).toBe(0);
    const popped = moveTrack({ x: 0, y: 0 }, { move: pop(0.4), beat: { startMs: 0, durMs: 300 } }, null);
    expect(kf(0, popped.sx!)).toBe(0.4);
    expect(Math.max(...[60, 120, 180, 240].map((t) => kf(t, popped.sx!)))).toBeGreaterThan(1);
  });

  test("a wipe reveals from its side", () => {
    const clip = wipeClip({ x1: 10, y1: 0, x2: 110, y2: 20 }, "left", { startMs: 0, durMs: 100 });
    expect([kf(0, clip.x2), kf(100, clip.x2), kf(100, clip.x1)]).toEqual([10, 110, 10]);
  });

  test("initials: first and last word, grapheme-safe, locale-free", () => {
    expect(initials("Shirley Gao")).toBe("SG");
    expect(initials("alex")).toBe("A");
    expect(initials("  Mary Jane van Dyke ")).toBe("MD");
    expect(initials("@@ !!")).toBe("");
    expect(initials("علي حسن")).toBe("عح");
  });

  test("text on a plate is white whenever it reaches 3:1", () => {
    expect(contrastText("#3B82F6")).toBe("#FFFFFF");
    expect(contrastText("#FFE066")).toBe("#111111");
    expect(contrastText("#171717")).toBe("#FFFFFF");
  });
});
