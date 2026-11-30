import { describe, expect, test } from "bun:test";
import type { Measure, Piece } from "@narriflow/caption-scene";
import { motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { phases } from "../kit";
import { REACTION_STICKER_TIMING, REACTION_STREAM_MAX_ICONS } from "./reaction-sticker";

/**
 * reaction-sticker rules the conformance suite cannot state: every track and window holds still
 * through the reading hold (streams, the wink, the glance, the nudge and the orbit hops included,
 * also for sparse fields and a one-second graphic), streams draw at most eighteen icons, and a blank
 * text removes its own card or pill while the motif stays.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const templates = motionGraphicTemplates.filter((template) => template.family === "reaction-sticker");
const CANVAS = { width: 1080, height: 1920 };

function pieces(templateId: string, fields: Record<string, string> = {}, toMs = 4000): Piece[] {
  const result = buildMotionGraphic({ id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: {} }, { canvas: CANVAS, measure, fromMs: 0, toMs, zBase: 0 });
  if (!result) throw new Error(`no build for ${templateId}`);
  return result.pieces;
}

const local = (piece: Piece) => piece.id.slice("mg:g:".length);

describe("reaction-sticker programs", () => {
  test("eleven templates", () => {
    expect(templates.length).toBe(11);
  });

  test("every track and window holds still from the intro's end to the outro, also sparse and at one second", () => {
    const sets: Record<string, string>[] = [
      {},
      { label: "", detail: "" },
      { label: "Wow", detail: "" },
      { label: "", detail: "That is the idea" },
      { label: "Absolutely incredible 12", detail: "Extraordinary editing tips for every cre" },
      { label: "أحببت هذا كثيرا", detail: "هذه هي الفكرة التي نحتاجها" },
    ];
    for (const toMs of [1000, 4000]) {
      const ph = phases(0, toMs, REACTION_STICKER_TIMING);
      const inHold = (t: number) => t > ph.introEnd + 1e-6 && t < ph.outroStart - 1e-6;
      for (const template of templates) {
        for (const fields of sets) {
          for (const piece of pieces(template.id, fields, toMs)) {
            for (const [channel, frames] of Object.entries(piece.track)) {
              expect((frames as readonly (readonly [number, unknown])[]).filter(([t]) => inHold(t)).map(([t]) => `${template.id} ${toMs}ms ${piece.id} ${channel} @${t}`)).toEqual([]);
            }
            expect([template.id, piece.id, inHold(piece.fromMs) || inHold(piece.toMs)]).toEqual([template.id, piece.id, false]);
          }
        }
      }
    }
  });

  test("streams draw at most eighteen icons", () => {
    for (const id of ["reaction-sticker-heart-and-like-drift", "reaction-sticker-edge-reaction-stream"]) {
      const icons = pieces(id).filter((piece) => /^(badge|drop)\d+$/u.test(local(piece)));
      expect([id, icons.length > 0 && icons.length <= REACTION_STREAM_MAX_ICONS]).toEqual([id, true]);
    }
  });

  test("the one-word patch keeps every word whole when it has to wrap", () => {
    // "Extraordinary reactions" fits two lines whole above the 72 px minimum; so does the 24-character maximum.
    for (const label of ["Extraordinary reactions", "Extraordinary editing ti"]) {
      const lines = pieces("reaction-sticker-one-word-reaction", { label }).filter((piece) => /^word:\d+$/u.test(local(piece))).map((piece) => (piece.kind === "text" ? piece.text : ""));
      expect([label, lines.length]).toEqual([label, 2]);
      expect([label, lines.join(" ")]).toEqual([label, label]);
    }
  });

  test("a blank text removes only its own card or pill; the motif stays", () => {
    for (const template of templates) {
      const blank = pieces(template.id, { label: "", detail: "" }).map(local);
      expect([template.id, blank.some((id) => id === "card" || id === "pill" || id === "patch" || id.startsWith("label:") || id.startsWith("detail:") || id.startsWith("word:"))]).toEqual([template.id, false]);
      expect([template.id, blank.length > 0]).toEqual([template.id, true]);
      const onlyDetail = pieces(template.id, { label: "" }).map(local);
      expect([template.id, onlyDetail.some((id) => id.startsWith("label:") || id.startsWith("word:")), onlyDetail.some((id) => id.startsWith("detail:"))]).toEqual([template.id, false, true]);
    }
  });
});
