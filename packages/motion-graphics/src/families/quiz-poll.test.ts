import { describe, expect, test } from "bun:test";
import { evaluatePiece, type Measure, type Piece } from "@narriflow/caption-scene";
import { motionGraphicTemplates, parseGraphicNumber, type ResolvedGraphicField } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { phases } from "../kit";
import { pollAnswers, selectedSlot } from "./quiz-poll";

/**
 * quiz-poll rules the conformance suite cannot state: percentages clamp to 0..100 in the fill and
 * the printed readout alike (never renormalised), pairs collapse only when both slots are empty,
 * a blank value draws no track, selection rounds and clamps, and every track holds still through
 * the reading hold.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const FAMILY = motionGraphicTemplates.filter((template) => template.family === "quiz-poll");

function pieces(templateId: string, fields: Record<string, string> = {}, toMs = 4000): Piece[] {
  const result = buildMotionGraphic(
    { id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: {} },
    { canvas: { width: 1080, height: 1920 }, measure, fromMs: 0, toMs, zBase: 0 },
  );
  if (!result) throw new Error(`no build for ${templateId}`);
  return result.pieces;
}

const ids = (list: readonly Piece[]) => list.map((piece) => piece.id.replace(/^mg:g:/, ""));
/** The final (last-state) readout of a slot. */
const readout = (list: readonly Piece[], slot: number) => {
  const states = list.filter((piece) => new RegExp(`^mg:g:pct${slot}:\\d+$`).test(piece.id));
  const last = states.at(-1);
  return last?.kind === "text" ? last.text : null;
};
/** A fill's drawn length at rest, from its rounded clip (local px). */
const fillLength = (list: readonly Piece[], slot: number, prefix = "bar") => {
  const fill = list.find((piece) => piece.id === `mg:g:${prefix}${slot}:fill`);
  if (!fill) return null;
  const clip = evaluatePiece(fill, 2000).clip!;
  return Math.abs(clip.x2 - clip.x1);
};
const field = (text: string, kind: ResolvedGraphicField["kind"] = "text"): ResolvedGraphicField => ({ kind, text, number: kind === "number" ? parseGraphicNumber(text) : null });

describe("quiz-poll answers", () => {
  test("pairs collapse only when both slots are empty; a value alone gets a neutral caption", () => {
    const answers = pollAnswers({
      answer1Label: field("Yes"),
      answer1Value: field("", "number"),
      answer2Label: field(""),
      answer2Value: field("40", "number"),
      answer3Label: field("  "),
      answer3Value: field("", "number"),
      answer4Label: field("Maybe"),
      answer4Value: field("12.5%", "number"),
    });
    expect(answers.map((answer) => [answer.slot, answer.label, answer.percent])).toEqual([
      [1, "Yes", null],
      [2, "Answer 2", "40%"],
      [4, "Maybe", "12.5%"],
    ]);
  });

  test("a percentage clamps to 0..100 with its typed decimals, never renormalised", () => {
    const [high, low] = pollAnswers({ answer1Label: field("A"), answer1Value: field("250.5", "number"), answer2Label: field("B"), answer2Value: field("-3", "number") });
    expect([high!.percent, high!.ratio]).toEqual(["100.0%", 1]);
    expect([low!.percent, low!.ratio]).toEqual(["0%", 0]);
    const [a, b] = pollAnswers({ answer1Label: field("A"), answer1Value: field("30", "number"), answer2Label: field("B"), answer2Value: field("30", "number") });
    expect([a!.ratio, b!.ratio]).toEqual([0.3, 0.3]);
  });

  test("selected rounds and clamps to 1..4; blank selects nothing", () => {
    const select = (text: string) => selectedSlot({ selected: field(text, "number") });
    expect([select("2"), select("2.6"), select("0"), select("99"), select("-4"), select("")]).toEqual([2, 3, 1, 4, 1, 0]);
  });
});

describe("quiz-poll programs", () => {
  test("every variant prints and fills one clamped value", () => {
    for (const template of FAMILY) {
      const over = pieces(template.id, { answer1Label: "A", answer1Value: "250", answer2Label: "B", answer2Value: "-20" });
      const bound = pieces(template.id, { answer1Label: "A", answer1Value: "100", answer2Label: "B", answer2Value: "0" });
      expect([template.id, over]).toEqual([template.id, bound]);
      expect(over.some((piece) => piece.kind === "text" && (piece.text.includes("250") || piece.text.includes("-20")))).toBe(false);
    }
  });

  test("a fill's length is its exact share of the track: 2% is never drawn longer", () => {
    const length = (value: string) => fillLength(pieces("quiz-poll-audience-poll-results", { answer1Value: value }), 1);
    const full = length("100")!;
    expect(full).toBeGreaterThan(500);
    for (const value of [0.5, 2, 37.5]) expect(length(String(value))!).toBeCloseTo((full * value) / 100, 6);
    expect(length("0")).toBeNull();
    expect(readout(pieces("quiz-poll-audience-poll-results", { answer1Value: "2" }), 1)).toBe("2%");
  });

  test("a blank value draws no track, fill or readout; its label stays", () => {
    for (const id of ["quiz-poll-audience-poll-results", "quiz-poll-audience-vote", "quiz-poll-recommend-survey"]) {
      const list = pieces(id, { answer2Label: "A long intro", answer2Value: "" });
      expect(ids(list).some((piece) => piece.startsWith("bar2:") || piece.startsWith("pct2:"))).toBe(false);
      expect(list.some((piece) => piece.kind === "text" && piece.text === "A long intro")).toBe(true);
    }
  });

  test("entered pairs render in two-choice layouts; a selected collapsed slot selects nothing", () => {
    const vote = pieces("quiz-poll-audience-vote", { answer3Label: "Version C", answer3Value: "12" });
    expect(readout(vote, 3)).toBe("12%");
    expect(ids(pieces("quiz-poll-audience-poll-results", { selected: "4" })).includes("check")).toBe(false);
    expect(ids(pieces("quiz-poll-audience-poll-results", { selected: "" })).includes("check")).toBe(false);
    expect(ids(pieces("quiz-poll-audience-poll-results")).includes("check")).toBe(true);
  });

  test("every track holds still from the intro's end to the outro, also compressed to one second", () => {
    const fields = { answer3Label: "Third", answer3Value: "18", answer4Label: "Fourth", answer4Value: "4", selected: "3" };
    for (const toMs of [1000, 4000]) {
      const ph = phases(0, toMs, { introMs: 800, outroMs: 300 });
      const inHold = (t: number) => t > ph.introEnd + 1e-6 && t < ph.outroStart - 1e-6;
      for (const template of FAMILY) {
        for (const piece of pieces(template.id, fields, toMs)) {
          const moving: string[] = [];
          for (const [channel, frames] of Object.entries(piece.track)) {
            for (const [t] of frames as readonly (readonly [number, unknown])[]) if (inHold(t)) moving.push(`${channel} @${t}`);
          }
          for (const [edge, frames] of Object.entries(piece.clip ?? {})) {
            if (Array.isArray(frames)) for (const [t] of frames as readonly (readonly [number, unknown])[]) if (inHold(t)) moving.push(`clip.${edge} @${t}`);
          }
          // A piece appearing or a count-up state changing is a change too.
          if (inHold(piece.fromMs)) moving.push(`from @${piece.fromMs}`);
          if (inHold(piece.toMs)) moving.push(`to @${piece.toMs}`);
          expect(moving.map((change) => `${template.id} ${toMs}ms ${piece.id} ${change}`)).toEqual([]);
        }
      }
    }
  });
});
