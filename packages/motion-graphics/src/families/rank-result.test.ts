import { describe, expect, test } from "bun:test";
import type { Measure, Piece } from "@narriflow/caption-scene";
import { buildMotionGraphic } from "../build";

/**
 * Rules of the rank-result program that the conformance suite cannot express: the selected rank is
 * clamped to 1..3 (a blank or numberless value means 1), score tracks are proportional to the largest
 * score typed, and empty leaderboard rows collapse.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const canvas = { width: 1080, height: 1920 };

function build(templateId: string, fields: Record<string, string> = {}): Piece[] {
  const graphic = { id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: {} };
  return buildMotionGraphic(graphic, { canvas, measure, fromMs: 0, toMs: 4000, zBase: 0 })!.pieces;
}

const ids = (pieces: readonly Piece[]) => pieces.map((piece) => piece.id.replace("mg:g:", ""));

describe("rank-result", () => {
  test.each(["rank-result-top-three-podium", "rank-result-moving-leaderboard", "rank-result-split-rank-number", "rank-result-winner-stamp"])("%s clamps the selected rank to 1..3", (id) => {
    expect(build(id, { selected: "0" })).toEqual(build(id, { selected: "1" }));
    expect(build(id, { selected: "" })).toEqual(build(id, { selected: "1" }));
    expect(build(id, { selected: "none" })).toEqual(build(id, { selected: "1" }));
    expect(build(id, { selected: "7" })).toEqual(build(id, { selected: "3" }));
    expect(build(id, { selected: "2" })).not.toEqual(build(id, { selected: "3" }));
  });

  test("the podium stars the selected column", () => {
    const star = (selected: string) => build("rank-result-top-three-podium", { selected }).find((piece) => piece.id === "mg:g:star")!.track.x![0]![1];
    const block = (rank: number) => build("rank-result-top-three-podium").find((piece) => piece.id === `mg:g:block:${rank}`)!.track.x![0]![1];
    for (const rank of [1, 2, 3]) expect(star(String(rank))).toBeCloseTo(block(rank));
  });

  test("leaderboard tracks are proportional to the largest score; a blank score draws none", () => {
    const pieces = build("rank-result-moving-leaderboard", { rank1Score: "50", rank2Score: "100", rank3Score: "" });
    const reach = (rank: number) => {
      const clip = pieces.find((piece) => piece.id === `mg:g:track:${rank}`)?.clip;
      // The track's grown length: the moving edge at the end of its growth.
      return clip ? clip.x2[1]![1] : null;
    };
    expect(reach(1)! / reach(2)!).toBeCloseTo(0.5);
    expect(reach(3)).toBeNull();
  });

  test("empty leaderboard rows collapse, unless every row is empty", () => {
    const some = ids(build("rank-result-moving-leaderboard", { rank2Name: "", rank2Score: "" }));
    expect(some).toContain("row:1");
    expect(some).not.toContain("row:2");
    const none = ids(build("rank-result-moving-leaderboard", { rank1Name: "", rank1Score: "", rank2Name: "", rank2Score: "", rank3Name: "", rank3Score: "" }));
    expect(none.filter((id) => id.startsWith("row:"))).toEqual(["row:1", "row:2", "row:3"]);
  });
});
