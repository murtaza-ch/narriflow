import { describe, expect, test } from "bun:test";
import type { Measure, Piece } from "@narriflow/caption-scene";
import { motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { DRAWN_PATH_MAX_CHUNKS, phases } from "../kit";
import { CALLOUT_LEADER_TIMING } from "./callout-leader";

/**
 * callout-leader rules the conformance suite cannot state: every track, clip and window holds still
 * through the reading hold (sparse fields and a one-second graphic included), every drawn leader,
 * border and bracket is cut into at most 24 chunks, and a group whose label and detail are both
 * blank collapses (with its own branch and panel in the dual layout) while the other stays.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const templates = motionGraphicTemplates.filter((template) => template.family === "callout-leader");
const CANVAS = { width: 1080, height: 1920 };
const BLANK = { label1: "", detail1: "", label2: "", detail2: "" };

function pieces(templateId: string, fields: Record<string, string> = {}, toMs = 4000): Piece[] {
  const result = buildMotionGraphic({ id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: {} }, { canvas: CANVAS, measure, fromMs: 0, toMs, zBase: 0 });
  if (!result) throw new Error(`no build for ${templateId}`);
  return result.pieces;
}

const local = (piece: Piece) => piece.id.slice("mg:g:".length);

describe("callout-leader programs", () => {
  test("every track, clip and window holds still from the intro's end to the outro, also sparse and at one second", () => {
    const sets: Record<string, string>[] = [
      {},
      BLANK,
      { ...BLANK, label1: "The hook" },
      { ...BLANK, detail2: "Deliver it clearly" },
      { label1: "", detail2: "" },
      { ...BLANK, label1: "The hook", detail2: "Deliver it clearly" },
      { label1: "Extraordinary editing tips for a", detail1: "Extraordinary editing tips for every creator who posts d", label2: "Extraordinary editing tips for a", detail2: "Extraordinary editing tips for every creator who posts d" },
      { label1: "الخطاف", detail1: "قدم وعدا واحدا", label2: "المكافأة", detail2: "قدمها بوضوح" },
    ];
    for (const toMs of [1000, 4000]) {
      const ph = phases(0, toMs, CALLOUT_LEADER_TIMING);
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
        const match = /^([a-z]+\d?):\d+$/u.exec(local(piece));
        if (match && piece.kind === "shape" && piece.stroke && !piece.fill) counts.set(match[1]!, (counts.get(match[1]!) ?? 0) + 1);
      }
      expect([template.id, counts.size > 0]).toEqual([template.id, true]);
      for (const [path, count] of counts) expect([template.id, path, count <= DRAWN_PATH_MAX_CHUNKS]).toEqual([template.id, path, true]);
    }
  });

  test("a blank group collapses; the other group stays", () => {
    for (const template of templates) {
      const noFirst = pieces(template.id, { label1: "", detail1: "" }).map(local);
      expect([template.id, noFirst.some((id) => /^(label|detail)1:/u.test(id) || id === "card1" || id.startsWith("branch1") || id === "row1")]).toEqual([template.id, false]);
      expect([template.id, noFirst.some((id) => id.startsWith("label2:"))]).toEqual([template.id, true]);
      const noSecond = pieces(template.id, { label2: "", detail2: "" }).map(local);
      expect([template.id, noSecond.some((id) => /^(label|detail)2:/u.test(id) || id === "card2" || id.startsWith("branch2") || id === "row2" || id === "card:rule")]).toEqual([template.id, false]);
      // A detail without its label is still drawn.
      expect([template.id, pieces(template.id, { label1: "" }).map(local).some((id) => id.startsWith("detail1:"))]).toEqual([template.id, true]);
    }
  });
});
