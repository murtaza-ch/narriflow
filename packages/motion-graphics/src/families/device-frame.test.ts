import { describe, expect, test } from "bun:test";
import { evaluatePiece, type Measure, type Piece } from "@narriflow/caption-scene";
import { motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { phases } from "../kit";
import { DEVICE_FRAME_TIMING } from "./device-frame";

/**
 * device-frame rules the conformance suite cannot state: every track and clip holds still through
 * the reading hold (the browser's cursor demonstration finishes in the intro and its cursor rests on
 * the button), and a right-to-left row puts its icon on the right.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const templates = motionGraphicTemplates.filter((template) => template.family === "device-frame");

function pieces(templateId: string, fields: Record<string, string> = {}, toMs = 4000): Piece[] {
  const result = buildMotionGraphic({ id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: {} }, { canvas: { width: 1080, height: 1920 }, measure, fromMs: 0, toMs, zBase: 0 });
  if (!result) throw new Error(`no build for ${templateId}`);
  return result.pieces;
}

describe("device-frame programs", () => {
  test("every track and clip holds still from the intro's end to the outro, also compressed to one second", () => {
    const sets: Record<string, string>[] = [{}, { title: "", address: "", row1: "", row2: "", action: "" }, { row1: "ابحث عن أفضل لحظة" }];
    for (const toMs of [1000, 4000]) {
      const ph = phases(0, toMs, DEVICE_FRAME_TIMING);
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

  test("the browser's cursor rests on the action button through the hold, its focus ring around it", () => {
    const built = pieces("device-frame-tiny-browser-demo");
    const ph = phases(0, 4000, DEVICE_FRAME_TIMING);
    const mid = (ph.introEnd + ph.outroStart) / 2;
    const at = (id: string) => evaluatePiece(built.find((piece) => piece.id === `mg:g:${id}`)!, mid);
    const cursor = at("cursor");
    const button = at("action");
    expect(cursor.o).toBe(1);
    expect(Math.abs(cursor.y - button.y)).toBeLessThan(40);
    expect(at("focus").sx).toBe(1);
  });

  test("a right-to-left row puts its icon on the right side of its card", () => {
    for (const template of templates) {
      const built = pieces(template.id, { row1: "ابحث عن أفضل لحظة", row2: "Make the message clear" });
      const iconX = (n: number) => {
        const piece = built.find((candidate) => candidate.id === `mg:g:${template.id.includes("browser") ? `row:${n}:icon` : `card:${n}:icon`}`)!;
        const frames = piece.track.x!;
        return frames.length > 2 ? frames[1]![1] : frames[0]![1];
      };
      expect([template.id, iconX(1) > 540, iconX(2) < 540]).toEqual([template.id, true, true]);
    }
  });
});
