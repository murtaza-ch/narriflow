import { describe, expect, test } from "bun:test";
import { balancedRows, clampToSafeArea, cueDirection, fitScale, greedyRows, rowVisualOrder, rowsFromRoles, rowWidth, sceneSpace, shiftPiece } from "./layout";
import type { TextPiece } from "./scene";
import { fakeMeasure, sceneInput } from "./test-support";

const cue = { index: 0, startMs: 0, endMs: 1000, speaker: null, language: "en", words: [{ text: "hi", startMs: 0, endMs: 100, role: "body" as const, key: null }] };

describe("layout helpers", () => {
  test("sceneSpace maps the sample's frame onto the canvas about the anchor", () => {
    const space = sceneSpace(sceneInput([cue], { canvas: { width: 1920, height: 1080 }, anchor: { xPct: 25, yPct: 50 }, scale: 1.5 }), 1300);
    expect(space.u).toBeCloseTo(1.5, 9);
    expect(space.x(540)).toBeCloseTo(480, 9);
    expect(space.y(1300)).toBeCloseTo(540, 9);
    expect(space.px(100)).toBeCloseTo(150, 9);
    expect(space.x(640)).toBeCloseTo(630, 9);
    expect(space.safe).toEqual({ x1: 96, y1: 54, x2: 1824, y2: 1026 });
  });

  test("rowsFromRoles splits around the hero span", () => {
    expect(rowsFromRoles(["minor", "body", "hero", "body"])).toEqual({ lead: [0, 1], hero: [2], tail: [3] });
    expect(rowsFromRoles(["body", "hero", "hero"])).toEqual({ lead: [0], hero: [1, 2], tail: [] });
    expect(rowsFromRoles(["body", "body"])).toEqual({ lead: [0, 1], hero: [], tail: [] });
  });

  test("greedy and balanced wrap", () => {
    const widths = [100, 100, 100, 100, 100, 100, 100];
    expect(greedyRows(widths, 10, 350)).toEqual([[0, 1, 2], [3, 4, 5], [6]]);
    const balanced = balancedRows(widths, 10, 350);
    expect(balanced.map((row) => row.length).sort()).toEqual([2, 2, 3]);
    expect(balanced.flat()).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(greedyRows([500], 10, 300)).toEqual([[0]]);
    expect(rowWidth(widths, [0, 1, 2], 10)).toBe(320);
    expect(balancedRows([100, 100], 10, 500)).toEqual([[0, 1]]);
  });

  test("fitScale never grows", () => {
    expect(fitScale(1000, 500)).toBe(0.5);
    expect(fitScale(400, 500)).toBe(1);
  });

  test("a right-to-left row reads from its right edge; a left-to-right row keeps its order", () => {
    expect(rowVisualOrder(["a", "b", "c"], "ltr")).toEqual([0, 1, 2]);
    expect(rowVisualOrder(["یہ", "بہت", "اچھا"], "rtl")).toEqual([2, 1, 0]);
    expect(cueDirection({ language: "ur", words: [{ text: "یہ", startMs: 0, endMs: 1, role: "body", key: null }] })).toBe("rtl");
    expect(cueDirection({ language: "en", words: [{ text: "hi", startMs: 0, endMs: 1, role: "body", key: null }] })).toBe("ltr");
  });

  test("a left-to-right run that wraps inside a right-to-left cue keeps its reading order on every row", () => {
    const read = (texts: string[], direction: "ltr" | "rtl") => rowVisualOrder(texts, direction).map((at) => texts[at]);
    // "میں آپ iPhone 18 Pro" wrapped after "iPhone": the weak "18" continues the Latin run of the row above.
    expect(read(["میں", "آپ", "iPhone"], "rtl")).toEqual(["iPhone", "آپ", "میں"]);
    expect(read(["18", "Pro"], "rtl")).toEqual(["18", "Pro"]);
    // Kept on one row, the run reads left to right inside the right-to-left row.
    expect(read(["میں", "آپ", "iPhone", "18", "Pro"], "rtl")).toEqual(["iPhone", "18", "Pro", "آپ", "میں"]);
    expect(read(["5G", "network", "والا"], "rtl")).toEqual(["والا", "5G", "network"]);
    expect(read(["COVID", "19"], "rtl")).toEqual(["COVID", "19"]);
    // A number between two right-to-left words, or before one, stays in the right-to-left run.
    expect(read(["میں", "18", "آپ"], "rtl")).toEqual(["آپ", "18", "میں"]);
    expect(read(["19", "کے", "بعد"], "rtl")).toEqual(["بعد", "کے", "19"]);
    // Arabic and Hebrew.
    expect(read(["15", "Pro", "جديد"], "rtl")).toEqual(["جديد", "15", "Pro"]);
    expect(read(["iPhone", "15"], "rtl")).toEqual(["iPhone", "15"]);
    expect(read(["18", "Pro", "גדול"], "rtl")).toEqual(["גדול", "18", "Pro"]);
    expect(read(["בעוד", "5", "דקות"], "rtl")).toEqual(["דקות", "5", "בעוד"]);
    // A neutral at the end of a wrapped Latin run stays with it.
    expect(read(["Tom", "&"], "rtl")).toEqual(["Tom", "&"]);
    // Pure rows are unchanged.
    expect(read(["the", "18", "Pro", "is", "here"], "ltr")).toEqual(["the", "18", "Pro", "is", "here"]);
    expect(read(["یہ", "بہت", "اچھا", "۱۸"], "rtl")).toEqual(["۱۸", "اچھا", "بہت", "یہ"]);
  });

  test("scene cue direction follows mixed speech independently on each cue", () => {
    const cue = (text: string, language: string) => ({ language, words: text.split(" ").map((text) => ({ text, startMs: 0, endMs: 1, role: "body" as const, key: null })) });
    expect(cueDirection(cue("45 degrees ہو یا 90 فون", "ur"))).toBe("rtl");
    expect(cueDirection(cue("پھر verdict first win ہے", "ur"))).toBe("ltr");
    expect(cueDirection(cue("say مرحبا بالعالم now", "en"))).toBe("ltr");
    expect(cueDirection(cue("שלום 2026 עולם", "he"))).toBe("rtl");
  });

  const piece = (x: number): TextPiece => ({
    id: "t",
    kind: "text",
    z: 1,
    fromMs: 0,
    toMs: 200,
    text: "hello",
    face: "Inter Tight Bold",
    sizePx: 100,
    letterSpacingEm: 0,
    fill: "#FFF",
    anchor: "baseline-left",
    track: { x: [[0, x]], y: [[0, 500]] },
    clip: { x1: [[0, x]], y1: [[0, 400]], x2: [[0, x + 300]], y2: [[0, 600]] },
  });

  test("clampToSafeArea shifts a group, clip included, and never scales", () => {
    const safe = { x1: 54, y1: 96, x2: 1026, y2: 1824 };
    const [moved] = clampToSafeArea([piece(-100)], safe, fakeMeasure);
    expect(moved!.sizePx).toBe(100);
    const shifted = shiftPiece(piece(-100), 154, 0);
    expect(moved!.track.x).toEqual(shifted.track.x);
    expect(moved!.track.x![0]![1]).toBeGreaterThanOrEqual(54);
    expect(moved!.clip!.x1[0]![1]).toBe(moved!.track.x![0]![1]);
    const [fine] = clampToSafeArea([piece(200)], safe, fakeMeasure);
    expect(fine!.track.x![0]![1]).toBe(200);
  });
});
