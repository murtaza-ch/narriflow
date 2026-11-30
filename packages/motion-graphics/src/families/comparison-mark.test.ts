import { describe, expect, test } from "bun:test";
import type { Measure, Piece } from "@narriflow/caption-scene";
import { motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { phases } from "../kit";

/**
 * comparison-mark rules the conformance suite cannot state: a blank statement collapses its row and its
 * marks, and every track, clip and piece window holds still from the intro's end to the outro for every
 * sparse field set, also compressed to one second (fades that follow an arrival finish inside the intro).
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const TEMPLATES = motionGraphicTemplates.filter((template) => template.family === "comparison-mark");

function pieces(templateId: string, fields: Record<string, string> = {}, toMs = 4000): Piece[] {
  const result = buildMotionGraphic(
    { id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: {} },
    { canvas: { width: 1080, height: 1920 }, measure, fromMs: 0, toMs, zBase: 0 },
  );
  if (!result) throw new Error(`no build for ${templateId}`);
  return result.pieces;
}

const ids = (list: readonly Piece[]) => list.map((piece) => piece.id.replace(/^mg:g:/, ""));
const blank = { before: "", after: "", detail: "" };

describe("comparison-mark", () => {
  test("a blank statement collapses its row and its marks", () => {
    expect(ids(pieces("comparison-mark-yes-no-marker-verdict", { before: "" })).some((id) => id.startsWith("before:"))).toBe(false);
    expect(ids(pieces("comparison-mark-yes-no-marker-verdict", { detail: "" })).some((id) => id.startsWith("verdict:"))).toBe(false);
    expect(ids(pieces("comparison-mark-cross-out-replacement", { before: "" })).some((id) => id.startsWith("strike") || id === "arrow")).toBe(false);
    expect(ids(pieces("comparison-mark-four-corner-focus", { after: "" })).some((id) => id.startsWith("corner"))).toBe(false);
    for (const template of TEMPLATES) expect([template.id, ids(pieces(template.id, blank))]).toEqual([template.id, ["card"]]);
  });

  test("every track, clip and piece window holds still through the reading hold, for sparse fields, at 1 s and 4 s", () => {
    const sets: Record<string, string>[] = [{}, blank, { ...blank, before: "Old" }, { ...blank, after: "New" }, { ...blank, detail: "Verdict" }, { ...blank, before: "Old", detail: "Verdict" }];
    for (const toMs of [1000, 4000]) {
      const ph = phases(0, toMs, { introMs: 800, outroMs: 300 });
      const inHold = (t: number) => t > ph.introEnd + 1e-6 && t < ph.outroStart - 1e-6;
      for (const template of TEMPLATES) {
        for (const fields of sets) {
          const moving: string[] = [];
          for (const piece of pieces(template.id, fields, toMs)) {
            if (inHold(piece.fromMs) || inHold(piece.toMs)) moving.push(`${piece.id} window`);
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
