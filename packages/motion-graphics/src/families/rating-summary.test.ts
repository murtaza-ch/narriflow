import { describe, expect, test } from "bun:test";
import type { Measure, Piece } from "@narriflow/caption-scene";
import { buildMotionGraphic } from "../build";

const measure: Measure = (text, _face, sizePx, letterSpacingEm) => ({
  advance: [...text].length * (0.55 + letterSpacingEm) * sizePx,
  inkTop: -0.72 * sizePx,
  inkBottom: 0.2 * sizePx,
  ascent: 1.1 * sizePx,
  descent: 0.3 * sizePx,
});

function build(templateId: string, fields: Record<string, string>): Piece[] {
  const result = buildMotionGraphic(
    { id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: {} },
    { canvas: { width: 1080, height: 1920 }, measure, fromMs: 0, toMs: 4000, zBase: 0 },
  );
  return result!.pieces;
}

const text = (pieces: Piece[], id: string) => pieces.flatMap((piece) => (piece.kind === "text" && piece.id === `mg:g:${id}` ? [piece.text] : []));
/** Gold fill pieces of a kit star row (`star:<i>:fill`). */
const fills = (pieces: Piece[]) => pieces.filter((piece) => /^mg:g:star:\d+:fill$/.test(piece.id)).length;

describe("rating-summary", () => {
  test("the score is clamped to 0..maximum; the stars show it normalised to five", () => {
    const over = build("rating-summary-frost-review-strip", { rating: "987", maximum: "5" });
    expect(text(over, "score")).toEqual(["5.0"]);
    expect(fills(over)).toBe(5);
    // 8 out of 10 is four stars, printed as typed.
    const outOfTen = build("rating-summary-frost-review-strip", { rating: "8", maximum: "10" });
    expect(text(outOfTen, "score")).toEqual(["8.0"]);
    expect(text(outOfTen, "out")).toEqual(["/10"]);
    expect(fills(outOfTen)).toBe(4);
    expect(text(build("rating-summary-frost-review-strip", { rating: "-3" }), "score")).toEqual(["0.0"]);
  });

  test("a typed x/d counts only on the graphic's own maximum", () => {
    expect(text(build("rating-summary-score-stamp", { rating: "6/10" }), "score")).toEqual(["6"]);
    // Another scale is invalid: the stamp draws its default 8/10, never 4/10.
    expect(text(build("rating-summary-score-stamp", { rating: "4/5" }), "score")).toEqual(["8"]);
    expect(text(build("rating-summary-five-star-score", { rating: "4.5/5" }), "score:0").length).toBe(1);
  });

  test("a stamp prints the score with the decimals typed", () => {
    expect(text(build("rating-summary-score-stamp", {}), "score")).toEqual(["8"]);
    expect(text(build("rating-summary-score-stamp", { rating: "7.5" }), "score")).toEqual(["7.5"]);
  });

  test("a blank or non-positive maximum reads as 5; only a blank one hides the readout", () => {
    const blank = build("rating-summary-frost-review-strip", { rating: "4", maximum: "" });
    expect(text(blank, "out")).toEqual([]);
    expect(fills(blank)).toBe(4);
    const zero = build("rating-summary-frost-review-strip", { rating: "4", maximum: "0" });
    expect(text(zero, "out")).toEqual(["/5"]);
  });

  test("a blank rating draws empty stars and no score; count and source stay", () => {
    const pieces = build("rating-summary-five-star-score", { rating: "" });
    expect(pieces.some((piece) => piece.id.startsWith("mg:g:score"))).toBe(false);
    expect(fills(pieces)).toBe(0);
    expect(pieces.filter((piece) => /^mg:g:star:\d+$/.test(piece.id))).toHaveLength(5);
    expect(text(pieces, "count")).toEqual(["128 reviews"]);
    expect(text(pieces, "source")).toEqual(["Creator feedback"]);
  });

  test("the five-star score counts up to the clamped score and ends on it", () => {
    const states = build("rating-summary-five-star-score", {}).filter((piece) => piece.id.startsWith("mg:g:score:"));
    expect(states.length).toBeGreaterThan(2);
    expect(states.length).toBeLessThanOrEqual(24);
    expect((states.at(-1) as Extract<Piece, { kind: "text" }>).text).toBe("4.8");
  });
});
