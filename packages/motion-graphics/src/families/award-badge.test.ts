import { describe, expect, test } from "bun:test";
import type { Measure, Piece } from "@narriflow/caption-scene";
import { captionFontFace, motionGraphicTemplates } from "@narriflow/validators";
import { captionFontFilePath, shapeCaptionRun } from "@narriflow/caption-fonts";
import { buildMotionGraphic } from "../build";
import { phases } from "../kit";
import { AWARD_BADGE_TIMING } from "./award-badge";

/**
 * award-badge rules the conformance suite cannot state: every track and clip holds still from the
 * intro's end to the outro for every sparse field set (all blank, each field alone, pairs), also at one
 * second; the 68% Y placement budget (rest box at most 480u tall, and 900u wide) with real measurement;
 * every non-blank field is drawn; and a right-to-left badge mirrors its layout but keeps its check upright.
 */

const fakeMeasure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const harfBuzz: Measure = (text, face, sizePx, letterSpacingEm) => {
  const font = captionFontFace(face);
  const run = shapeCaptionRun(captionFontFilePath(font.file), text);
  return { advance: run.advanceEm * sizePx + letterSpacingEm * sizePx * Math.max(0, run.clusters.length - 1), inkTop: -run.inkTopEm * sizePx, inkBottom: run.inkBottomEm * sizePx, ascent: font.ascent * sizePx, descent: font.descent * sizePx };
};
const templates = motionGraphicTemplates.filter((template) => template.family === "award-badge");
const ASPECTS = [{ width: 1080, height: 1920 }, { width: 1080, height: 1080 }, { width: 1920, height: 1080 }] as const;

function build(templateId: string, fields: Record<string, string> = {}, toMs = 4000, canvas: { width: number; height: number } = ASPECTS[0], measure = fakeMeasure) {
  const template = templates.find((entry) => entry.id === templateId)!;
  const result = buildMotionGraphic({ id: "g", templateId, centerX: template.defaults.centerX, centerY: template.defaults.centerY, scale: 1, fields, images: {}, fonts: {}, colours: {} }, { canvas, measure, fromMs: 0, toMs, zBase: 0 });
  if (!result) throw new Error(`no build for ${templateId}`);
  return result;
}
const pieces = (templateId: string, fields: Record<string, string> = {}, toMs = 4000): Piece[] => build(templateId, fields, toMs).pieces;

const LONG = { title: "Extraordinary editing ti", detail: "Extraordinary editing tips\nfor every creator Extraordinary editing tips\nfor every creator Extraordinary edit", tag: "Extraordinary ed" };
const SPARSE: Record<string, string>[] = [
  {},
  { title: "", detail: "", tag: "" },
  { title: "Only a title", detail: "", tag: "" },
  { title: "", detail: "Only the context line here", tag: "" },
  { title: "", detail: "", tag: "Only tag" },
  { title: "Title", detail: "", tag: "Tag" },
  { title: "", detail: "Context\nand more\nand more", tag: "Tag" },
  { title: "Title", detail: "Context", tag: "" },
  LONG,
  { title: "شارة مميزة", detail: "اختيار مجتمعنا", tag: "٢٠٢٦" },
];

describe("award-badge programs", () => {
  test("every track and clip holds still from the intro's end to the outro, for sparse fields, also at one second", () => {
    for (const toMs of [1000, 4000]) {
      for (const template of templates) {
        const ph = phases(0, toMs, AWARD_BADGE_TIMING[template.id]!);
        const inHold = (t: number) => t > ph.introEnd + 1e-6 && t < ph.outroStart - 1e-6;
        for (const fields of SPARSE) {
          for (const piece of pieces(template.id, fields, toMs)) {
            const channels = [...Object.entries(piece.track), ...Object.entries(piece.clip ?? {}).filter(([key]) => key !== "radius" && key !== "inverse")];
            for (const [channel, frames] of channels) {
              expect((frames as readonly (readonly [number, unknown])[]).filter(([t]) => inHold(t)).map(([t]) => `${template.id} ${JSON.stringify(fields)} ${toMs}ms ${piece.id} ${channel} @${t}`)).toEqual([]);
            }
            expect([template.id, piece.id, inHold(piece.fromMs) || inHold(piece.toMs)]).toEqual([template.id, piece.id, false]);
          }
        }
      }
    }
  });

  test("the rest box stays within 480u tall and 900u wide on every aspect, with real measurement", () => {
    for (const template of templates) {
      for (const canvas of ASPECTS) {
        const u = Math.min(canvas.width, canvas.height) / 1080;
        for (const fields of [{}, LONG, ...SPARSE.slice(1, 4)]) {
          for (const measure of [fakeMeasure, harfBuzz]) {
            const { box } = build(template.id, fields, 4000, canvas, measure);
            const size = [Math.round((box.x2 - box.x1) / u), Math.round((box.y2 - box.y1) / u)];
            expect([template.id, JSON.stringify(fields), size[0]! <= 900, size[1]! <= 480]).toEqual([template.id, JSON.stringify(fields), true, true]);
          }
        }
      }
    }
  });

  test("each non-blank field is drawn on its own", () => {
    for (const template of templates) {
      for (const key of ["title", "detail", "tag"] as const) {
        const fields = { title: "", detail: "", tag: "", [key]: "Zq" };
        const texts = pieces(template.id, fields).flatMap((piece) => (piece.kind === "text" ? [piece.text] : []));
        expect([template.id, key, texts]).toEqual([template.id, key, ["Zq"]]);
      }
    }
  });

  test("a right-to-left badge mirrors its layout but keeps its check upright", () => {
    const latin = pieces("award-badge-verified-ribbon", { title: "Best", detail: "", tag: "" });
    const arabic = pieces("award-badge-verified-ribbon", { title: "مقطع", detail: "", tag: "" });
    const get = (list: Piece[], id: string) => list.find((piece) => piece.id === `mg:g:${id}`)!;
    // The badge moves to the other side of the centre…
    const x = (piece: Piece) => piece.track.x![0]![1];
    expect(Math.round(x(get(arabic, "badge")) - 540)).toBe(Math.round(540 - x(get(latin, "badge"))));
    // …but its check strokes are drawn exactly as on the left-to-right badge.
    for (const id of ["check:short", "check:long"]) {
      const a = get(latin, id);
      const b = get(arabic, id);
      expect(b.kind === "shape" && a.kind === "shape" && b.path).toEqual(a.kind === "shape" ? a.path : []);
    }
  });
});
