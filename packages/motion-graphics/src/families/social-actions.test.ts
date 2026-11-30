import { describe, expect, test } from "bun:test";
import type { Measure, Piece } from "@narriflow/caption-scene";
import { motionGraphicTemplates, type ResolvedGraphicField } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { phases } from "../kit";
import { actionGlyphKind, socialActions } from "./social-actions";

/**
 * social-actions rules the conformance suite cannot state: actions collapse only when label and count
 * are both blank (a count alone gets a numbered caption; all blank keeps the three glyphs), glyphs follow
 * the label's keyword, every entered text is drawn in every layout, every track holds still through the
 * reading hold (presses, checks and pointers all finish in the intro), and the rest box stays within
 * 900 u × 480 u (families.md: small action families placed at 68% Y).
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const text = (value: string): ResolvedGraphicField => ({ kind: "text", text: value, number: null });
const templates = motionGraphicTemplates.filter((template) => template.family === "social-actions");
const LONG = { action1Label: "Leave a heart now", action1Count: "1,234,567,89", action2Label: "Send to a friend!!", action2Count: "Shared today", action3Label: "Bookmark for later", action3Count: "99,999 saves", handle: "@extraordinary.editing.tips.now" };
const EMPTY = { action1Label: "", action1Count: "", action2Label: "", action2Count: "", action3Label: "", action3Count: "", handle: "" };
const PARTIAL = { action1Label: "", action2Count: "", action3Label: "", action3Count: "" };

function build(templateId: string, fields: Record<string, string> = {}, toMs = 4000) {
  const result = buildMotionGraphic(
    { id: "g", templateId, centerX: 50, centerY: 68, scale: 1, fields, images: {}, fonts: {}, colours: {} },
    { canvas: { width: 1080, height: 1920 }, measure, fromMs: 0, toMs, zBase: 0 },
  );
  if (!result) throw new Error(`no build for ${templateId}`);
  return result;
}
const texts = (list: readonly Piece[]) => list.flatMap((piece) => (piece.kind === "text" ? [piece.text] : []));

describe("social actions", () => {
  test("an action collapses only when label and count are blank; a count alone gets a caption", () => {
    const actions = socialActions({ action1Label: text(""), action1Count: text("1.2K"), action2Label: text("Share"), action2Count: text(""), action3Label: text(" "), action3Count: text("") });
    expect(actions.map((action) => [action.slot, action.label, action.count])).toEqual([[1, "Action 1", "1.2K"], [2, "Share", ""]]);
  });

  test("all blank keeps the three actions as glyphs without text", () => {
    const actions = socialActions({ action1Label: text(""), action1Count: text(""), action2Label: text(""), action2Count: text(""), action3Label: text(""), action3Count: text("") });
    expect(actions.map((action) => [action.slot, action.label, action.count, action.glyph])).toEqual([[1, "", "", "heart"], [2, "", "", "share"], [3, "", "", "bookmark"]]);
  });

  test("glyphs follow the label's keyword, else the slot", () => {
    expect(actionGlyphKind("Comment below", 1)).toBe("comment");
    expect(actionGlyphKind("Follow for more", 2)).toBe("plus");
    expect(actionGlyphKind("Turn on notifications", 3)).toBe("bell");
    expect(actionGlyphKind("Save this", 1)).toBe("bookmark");
    expect(actionGlyphKind("点赞", 1)).toBe("heart");
    expect(actionGlyphKind("分享", 2)).toBe("share");
  });
});

describe("social-actions programs", () => {
  test("every entered label, count and the handle are drawn in every layout", () => {
    for (const template of templates) {
      const drawn = texts(build(template.id).pieces);
      for (const value of ["Like", "1.2K", "Share", "32", "Save", "84", "@mayamakes"]) expect([template.id, value, drawn.includes(value)]).toEqual([template.id, value, true]);
      const partial = texts(build(template.id, PARTIAL).pieces);
      expect([template.id, partial.includes("Action 1"), partial.includes("Share"), partial.includes("Save")]).toEqual([template.id, true, true, false]);
      expect([template.id, texts(build(template.id, EMPTY).pieces)]).toEqual([template.id, []]);
    }
  });

  test("every track and clip holds still from the intro's end to the outro, also compressed to one second", () => {
    for (const toMs of [1000, 4000]) {
      const ph = phases(0, toMs, { introMs: 800, outroMs: 300 });
      const inHold = (t: number) => t > ph.introEnd + 1e-6 && t < ph.outroStart - 1e-6;
      for (const template of templates) {
        for (const fields of [{}, LONG, PARTIAL, EMPTY]) {
          for (const piece of build(template.id, fields, toMs).pieces) {
            const channels = [...Object.entries(piece.track), ...Object.entries(piece.clip ?? {}).filter(([key]) => key !== "radius" && key !== "inverse")];
            for (const [channel, frames] of channels) {
              const moving = (frames as readonly (readonly [number, unknown])[]).filter(([t]) => inHold(t)).map(([t]) => `${template.id} ${toMs}ms ${piece.id} ${channel} @${t}`);
              expect(moving).toEqual([]);
            }
            expect([template.id, piece.id, inHold(piece.fromMs) || inHold(piece.toMs)]).toEqual([template.id, piece.id, false]);
          }
        }
      }
    }
  });

  test("the rest box stays within 900 u wide and 480 u tall", () => {
    for (const template of templates) {
      for (const fields of [{}, LONG, PARTIAL, EMPTY]) {
        const { box } = build(template.id, fields);
        expect([template.id, box.x2 - box.x1 <= 900, box.y2 - box.y1 <= 480]).toEqual([template.id, true, true]);
      }
    }
  });
});
