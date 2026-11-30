import { describe, expect, test } from "bun:test";
import type { Measure, Piece } from "@narriflow/caption-scene";
import { motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { phases } from "../kit";
import { wholeShares } from "./share-chart";

/**
 * share-chart rules the conformance suite cannot state: the shares are whole percentages that add up
 * to 100, every printed share is that percentage and every geometry spans exactly it (a 1% lane is 1%
 * of its track, no minimum length), and every track and piece window holds still from the intro's end
 * to the outro for sparse field sets too, also compressed to one second.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const TEMPLATES = motionGraphicTemplates.filter((template) => template.family === "share-chart");

function pieces(templateId: string, fields: Record<string, string> = {}, toMs = 4000): Piece[] {
  const result = buildMotionGraphic(
    { id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: {} },
    { canvas: { width: 1080, height: 1920 }, measure, fromMs: 0, toMs, zBase: 0 },
  );
  if (!result) throw new Error(`no build for ${templateId}`);
  return result.pieces;
}

const texts = (list: readonly Piece[]) => list.flatMap((piece) => (piece.kind === "text" ? [piece.text] : []));
const blank = { share1Label: "", share1Value: "", share2Label: "", share2Value: "", share3Label: "", share3Value: "" };

describe("share-chart", () => {
  test("shares are whole percentages adding up to 100; negatives count as zero; all zero stays zero", () => {
    expect(wholeShares([50, 30, 20])).toEqual([50, 30, 20]);
    expect(wholeShares([1, 1, 1])).toEqual([34, 33, 33]);
    expect(wholeShares([2, 1, null])).toEqual([67, 33, null]);
    expect(wholeShares([-5, 10, null])).toEqual([0, 100, null]);
    expect(wholeShares([0, 0, null])).toEqual([0, 0, null]);
    expect(wholeShares([null, null, null])).toEqual([null, null, null]);
    expect(wholeShares([999999999999, 12345678, 500000000]).reduce((sum, value) => sum! + value!, 0)).toBe(100);
  });

  test("every variant prints the normalised shares, never the raw values", () => {
    for (const template of TEMPLATES) {
      const printed = texts(pieces(template.id, { share1Value: "2", share2Value: "1", share3Value: "1", share3Label: "Third" }));
      expect([template.id, printed.filter((text) => text.endsWith("%")).sort()]).toEqual([template.id, ["25%", "25%", "50%"]]);
    }
  });

  test("a 1% lane is exactly 1% of its track, from where the previous share ended", () => {
    const list = pieces("share-chart-where-the-budget-goes", { share1Value: "1", share2Value: "98", share3Value: "1" });
    const width = (piece: Piece) => {
      if (piece.kind !== "shape") return 0;
      const xs = piece.path.flatMap((command) => (command[0] === "M" || command[0] === "L" ? [command[1]] : command[0] === "C" ? [command[1], command[3], command[5]] : []));
      return Math.max(...xs) - Math.min(...xs);
    };
    const track = width(list.find((piece) => piece.id === "mg:g:lane1")!);
    const segments = [1, 2, 3].map((slot) => list.find((piece) => piece.id === `mg:g:segment${slot}`)!);
    expect(segments.map((segment) => width(segment) / track).map((ratio) => Math.round(ratio * 1e6) / 1e6)).toEqual([0.01, 0.98, 0.01]);
    const starts = segments.map((segment) => segment.track.x![0]![1] as number);
    expect(starts[1]! - starts[0]!).toBeCloseTo(track * 0.01, 6);
    expect(starts[2]! - starts[1]!).toBeCloseTo(track * 0.98, 6);
  });

  test("all-zero values leave the empty tracks and print 0%", () => {
    for (const template of TEMPLATES) {
      const list = pieces(template.id, { share1Value: "0", share2Value: "0", share3Value: "0" });
      expect([template.id, list.some((piece) => /^mg:g:(sector|wedge|arc|segment)/.test(piece.id))]).toEqual([template.id, false]);
      expect(texts(list).filter((text) => text.endsWith("%"))).toEqual(["0%", "0%", "0%"]);
    }
  });

  test("every track and piece window holds still through the reading hold, for sparse fields, at 1 s and 4 s", () => {
    const sets: Record<string, string>[] = [
      {},
      blank,
      { ...blank, share1Value: "40" },
      { ...blank, share2Label: "Edit" },
      { ...blank, share3Value: "5", share3Label: "Last" },
      { ...blank, share1Value: "10", share3Value: "30" },
      { share1Value: "1", share2Value: "98", share3Value: "1" },
      { title: "" },
    ];
    for (const toMs of [1000, 4000]) {
      const ph = phases(0, toMs, { introMs: 800, outroMs: 300 });
      const inHold = (t: number) => t > ph.introEnd + 1e-6 && t < ph.outroStart - 1e-6;
      for (const template of TEMPLATES) {
        for (const fields of sets) {
          const moving: string[] = [];
          for (const piece of pieces(template.id, fields, toMs)) {
            if (inHold(piece.fromMs) || inHold(piece.toMs)) moving.push(`${piece.id} window ${piece.fromMs}..${piece.toMs}`);
            for (const [channel, frames] of Object.entries({ ...piece.track, ...(piece.clip ?? {}) })) {
              if (!Array.isArray(frames)) continue;
              for (const [t] of frames as readonly (readonly [number, unknown])[]) if (inHold(t)) moving.push(`${piece.id} ${channel} @${t}`);
            }
          }
          expect([template.id, toMs, JSON.stringify(fields), moving]).toEqual([template.id, toMs, JSON.stringify(fields), []]);
        }
      }
    }
  });
});
