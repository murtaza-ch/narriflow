import { describe, expect, test } from "bun:test";
import { evaluatePiece } from "@narriflow/caption-scene";
import { parseGraphicNumber, type ResolvedGraphicField } from "@narriflow/validators";
import { moveTrack } from "./motion";
import { photoSlot } from "./photo";
import { ratingReadout, ratingValue, starRating, starRowLayout } from "./stars";

const field = (text: string): ResolvedGraphicField => ({ kind: "number", text, number: parseGraphicNumber(text) });

describe("rating", () => {
  test("clamps to 0..5; a blank field is unset; text without a number falls back", () => {
    expect(ratingValue(field("4.5"))).toBe(4.5);
    expect(ratingValue(field("987"))).toBe(5);
    expect(ratingValue(field("-3"))).toBe(0);
    expect(ratingValue(field(""))).toBeNull();
    expect(ratingValue(field("great"))).toBe(5);
    expect(ratingValue(undefined)).toBeNull();
  });

  test("the readout prints the clamped score the stars draw, with a decimal", () => {
    expect(ratingReadout(field("5"))).toBe("5.0");
    expect(ratingReadout(field("4.75"))).toBe("4.75");
    expect(ratingReadout(field("987"))).toBe("5.0");
    expect(ratingReadout(field("-3"))).toBe("0.0");
    expect(ratingReadout(field("4.8 stars"))).toBe("4.8");
    expect(ratingReadout(field(""))).toBe("");
    // Text without a number reads as the stars draw it (the fallback score).
    expect(ratingReadout(field("great"))).toBe("5.0");
    expect(ratingValue(field("5/5"))).toBe(5);
  });
});

describe("starRating", () => {
  const { centres } = starRowLayout(5, 40, 8, 100, 500);
  const build = (value: number, opaque = false) =>
    starRating({
      id: "star",
      z: 3,
      fromMs: 0,
      toMs: 4000,
      centres,
      size: 40,
      value,
      fill: "#F5B400",
      empty: "#DDDDDD",
      geometry: (index) => moveTrack(centres[index]!, null, null),
      fadeIn: (index) => ({ startMs: 100 * index, durMs: 100 }),
      fillBeat: (index) => ({ startMs: 300 + 100 * index, durMs: 200 }),
      fadeOut: { startMs: 3600, durMs: 400 },
      opaque,
    });

  test("one empty star each, a filled star per scored star, the partial one clipped at its fraction", () => {
    const pieces = build(3.5);
    expect(pieces.filter((piece) => !piece.id.endsWith(":fill"))).toHaveLength(5);
    const fills = pieces.filter((piece) => piece.id.endsWith(":fill"));
    expect(fills.map((piece) => piece.id)).toEqual(["star:0:fill", "star:1:fill", "star:2:fill", "star:3:fill"]);
    const partial = evaluatePiece(fills[3]!, 3000).clip!;
    const whole = evaluatePiece(fills[2]!, 3000).clip!;
    const half = (10 / 24) * 40;
    expect(partial.x2 - (centres[3]!.x - half)).toBeCloseTo(half, 5);
    expect(whole.x2).toBeGreaterThan(centres[2]!.x + half);
  });

  test("a fill starts only once its empty star is opaque, and leaves before it", () => {
    for (const piece of build(5)) {
      if (!piece.id.endsWith(":fill")) continue;
      const index = Number(piece.id.split(":")[1]);
      expect(piece.fromMs).toBeGreaterThanOrEqual(100 * index + 100);
      expect(evaluatePiece(piece, 3800).o).toBeCloseTo(0, 5);
    }
    expect(evaluatePiece(build(5)[0]!, 3799).o).toBeCloseTo(1, 5);
  });

  test("a zero score draws no fill; opaque stars never fade", () => {
    expect(build(0).some((piece) => piece.id.endsWith(":fill"))).toBe(false);
    for (const piece of build(4, true)) expect(piece.track.o).toBeUndefined();
  });
});

describe("photoSlot", () => {
  test("a placeholder card and glyph, and a rounded window for the upload", () => {
    const track = moveTrack({ x: 540, y: 960 }, null, null);
    const { pieces, slot } = photoSlot({ id: "photo", z: 20, fromMs: 0, toMs: 1000, x: 540, y: 960, width: 720, height: 360, radius: 24, slot: "photo", image: null, fill: "#333333", ink: "#666666", track });
    expect(pieces.map((piece) => [piece.id, piece.z])).toEqual([["photo", 20], ["photo:glyph", 21]]);
    expect(slot).toEqual({ key: "photo", mask: { radius: 24 }, x: 540, y: 960, width: 720, height: 360, source: null });
  });
});
