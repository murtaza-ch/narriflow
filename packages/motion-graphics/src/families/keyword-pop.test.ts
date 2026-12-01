import { describe, expect, test } from "bun:test";
import type { Measure, Piece } from "@narriflow/caption-scene";
import { motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { DRAWN_PATH_MAX_CHUNKS, phases } from "../kit";
import { KEYWORD_POP_TIMING } from "./keyword-pop";

/**
 * keyword-pop rules the conformance suite cannot state: every track, clip and window holds still
 * through the reading hold (also for sparse fields and a one-second graphic), every drawn path is
 * cut into at most 24 chunks, a blank phrase hands its marked place to the context line in the
 * emphasis variants, and the correction variant drops only the part whose field is blank.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const templates = motionGraphicTemplates.filter((template) => template.family === "keyword-pop");
const CANVAS = { width: 1080, height: 1920 };
const BLANK = { word: "", replacement: "" };

function pieces(templateId: string, fields: Record<string, string> = {}, toMs = 4000): Piece[] {
  const result = buildMotionGraphic({ id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: {} }, { canvas: CANVAS, measure, fromMs: 0, toMs, zBase: 0 });
  if (!result) throw new Error(`no build for ${templateId}`);
  return result.pieces;
}

const ids = (templateId: string, fields: Record<string, string>) => pieces(templateId, fields).map((piece) => piece.id.slice("mg:g:".length));
const texts = (templateId: string, fields: Record<string, string>, prefix: string) =>
  pieces(templateId, fields).filter((piece) => piece.kind === "text" && piece.id.startsWith(`mg:g:${prefix}:`)).map((piece) => (piece.kind === "text" ? piece.text : "")).join(" ");

describe("keyword-pop programs", () => {
  test("there are eight templates", () => {
    expect(templates.length).toBe(8);
  });

  test("every track, clip and window holds still from the intro's end to the outro, also sparse and at one second", () => {
    const sets: Record<string, string>[] = [
      {},
      BLANK,
      { ...BLANK, word: "Start here" },
      { ...BLANK, replacement: "Make one useful thing" },
      { word: "Extraordinary editing tips for", replacement: "Extraordinary editing tips for every creator who" },
      { word: "هذه خرافة", replacement: "تحقق من الدليل" },
      { word: "从这里开始", replacement: "做一件有用的事 🔥" },
    ];
    for (const toMs of [1000, 4000]) {
      const ph = phases(0, toMs, KEYWORD_POP_TIMING);
      const inHold = (t: number) => t > ph.introEnd + 1e-6 && t < ph.outroStart - 1e-6;
      for (const template of templates) {
        for (const fields of sets) {
          for (const piece of pieces(template.id, fields, toMs)) {
            const channels = [...Object.entries(piece.track), ...Object.entries(piece.clip ?? {}).filter(([key]) => key !== "radius" && key !== "inverse")];
            for (const [channel, frames] of channels) {
              expect((frames as readonly (readonly [number, unknown])[]).filter(([t]) => inHold(t)).map(([t]) => `${template.id} ${toMs}ms ${piece.id} ${channel} @${t}`)).toEqual([]);
            }
            expect([template.id, piece.id, inHold(piece.fromMs) || inHold(piece.toMs)]).toEqual([template.id, piece.id, false]);
          }
        }
      }
    }
  });

  test("every drawn path has at most 24 chunks", () => {
    for (const template of templates) {
      const counts = new Map<string, number>();
      for (const piece of pieces(template.id)) {
        const match = /^mg:g:(loop|crown):\d+$/u.exec(piece.id);
        if (match) counts.set(match[1]!, (counts.get(match[1]!) ?? 0) + 1);
      }
      for (const [path, count] of counts) expect([template.id, path, count <= DRAWN_PATH_MAX_CHUNKS]).toEqual([template.id, path, true]);
    }
  });

  test("a blank phrase hands its marked place to the context line in the emphasis variants", () => {
    for (const template of templates.filter((entry) => entry.id !== "keyword-pop-oops-correction")) {
      const fields = { word: "", replacement: "Make one useful thing" };
      expect([template.id, texts(template.id, fields, "word")]).toEqual([template.id, "Make one useful thing"]);
      expect([template.id, ids(template.id, fields).some((id) => id.startsWith("context"))]).toEqual([template.id, false]);
      // Both blank: the motif alone, still drawn.
      expect([template.id, ids(template.id, BLANK).length > 0]).toEqual([template.id, true]);
    }
  });

  test("the correction variant strikes the phrase and drops only the blank part", () => {
    const id = "keyword-pop-oops-correction";
    const full = ids(id, {});
    expect(full.filter((piece) => piece.startsWith("strike:")).length).toBeGreaterThan(0);
    expect(full.includes("pill") && full.includes("card")).toBe(true);
    const noWord = ids(id, { word: "" });
    expect(noWord.some((piece) => piece === "pill" || piece.startsWith("strike:") || piece.startsWith("word:"))).toBe(false);
    expect(noWord.includes("card")).toBe(true);
    const noReplacement = ids(id, { replacement: "" });
    expect(noReplacement.some((piece) => piece === "card" || piece.startsWith("replacement:"))).toBe(false);
    expect(noReplacement.includes("pill")).toBe(true);
    // Both blank: the empty struck pill stays as the mark.
    expect(ids(id, BLANK).filter((piece) => piece === "pill" || piece.startsWith("strike:")).length).toBe(2);
  });
});
