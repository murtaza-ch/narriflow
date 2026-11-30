import { describe, expect, test } from "bun:test";
import type { Measure, Piece } from "@narriflow/caption-scene";
import { motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { DRAWN_PATH_MAX_CHUNKS, phases } from "../kit";
import { ARROW_NOTE_TIMING } from "./arrow-note";

/**
 * arrow-note rules the conformance suite cannot state: every track, clip and window holds still
 * through the reading hold (the hook's ticks and the subscribe nudge included, also for sparse
 * fields and a one-second graphic), every drawn path is cut into at most 24 chunks, and a blank
 * text removes its own plate while the others keep theirs.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const templates = motionGraphicTemplates.filter((template) => template.family === "arrow-note");
const CANVAS = { width: 1080, height: 1920 };
const BLANK = { origin: "", destination: "", detail: "" };

function pieces(templateId: string, fields: Record<string, string> = {}, toMs = 4000): Piece[] {
  const result = buildMotionGraphic({ id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: {} }, { canvas: CANVAS, measure, fromMs: 0, toMs, zBase: 0 });
  if (!result) throw new Error(`no build for ${templateId}`);
  return result.pieces;
}

describe("arrow-note programs", () => {
  test("every track, clip and window holds still from the intro's end to the outro, also sparse and at one second", () => {
    const sets: Record<string, string>[] = [
      {},
      BLANK,
      { ...BLANK, origin: "Look here" },
      { ...BLANK, destination: "The useful part" },
      { ...BLANK, detail: "Keep this idea" },
      { origin: "" },
      { origin: "Extraordinary editing tips", destination: "Extraordinary editing tips for every creator", detail: "Extraordinary editing tips for every creator who posts daily" },
      { origin: "انظر هنا", destination: "الجزء المفيد", detail: "احتفظ بهذه الفكرة" },
    ];
    for (const toMs of [1000, 4000]) {
      const ph = phases(0, toMs, ARROW_NOTE_TIMING);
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
        const match = /^mg:g:([a-z]+):\d+$/u.exec(piece.id);
        if (match && piece.kind === "shape" && piece.stroke && !piece.fill) counts.set(match[1]!, (counts.get(match[1]!) ?? 0) + 1);
      }
      for (const [path, count] of counts) expect([template.id, path, count <= DRAWN_PATH_MAX_CHUNKS]).toEqual([template.id, path, true]);
    }
  });

  test("a blank text removes only its own plate", () => {
    const ids = (templateId: string, fields: Record<string, string>) => pieces(templateId, fields).map((piece) => piece.id.slice("mg:g:".length));
    for (const template of templates) {
      const noOrigin = ids(template.id, { origin: "" });
      expect([template.id, noOrigin.some((id) => id === "origin" || id.startsWith("origin:") || id === "note")]).toEqual([template.id, false]);
      expect([template.id, noOrigin.some((id) => id.startsWith("dest:") || id.startsWith("chip"))]).toEqual([template.id, true]);
      const noNote = ids(template.id, { destination: "", detail: "" });
      expect([template.id, noNote.some((id) => id === "card" || id.startsWith("dest") || id.startsWith("detail") || id.startsWith("chip"))]).toEqual([template.id, false]);
    }
  });
});
