import { describe, expect, test } from "bun:test";
import { captionFontFilePath, shapeCaptionRun } from "@narriflow/caption-fonts";
import type { Measure, Piece, TextPiece } from "@narriflow/caption-scene";
import { captionFontFace, motionGraphicTemplates, type ResolvedGraphicField } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { phases } from "../kit";
import { OFFER_TAG_TIMING, offerItems } from "./offer-tag";

/**
 * offer-tag rules the conformance suite cannot state: line items collapse only when both slots are
 * empty and appear in every layout; prices count as text (the final state is the typed value, a price
 * drop counts down from the previous price); a strike exists only with a previous price; and every
 * track, clip and text state holds still from the intro's end to the outro, for sparse field sets too.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const TEMPLATES = motionGraphicTemplates.filter((template) => template.family === "offer-tag");
const KEYS = ["headline", "value", "previous", "detail", "code", "deadline", "item1Label", "item1Value", "item2Label", "item2Value", "item3Label", "item3Value"] as const;
const BLANK = Object.fromEntries(KEYS.map((key) => [key, ""]));

/** HarfBuzz shaping of the requested face: proportional digits, as the export measures Latin text. */
const harfBuzz: Measure = (text, face, sizePx, letterSpacingEm) => {
  const run = shapeCaptionRun(captionFontFilePath(captionFontFace(face).file), text);
  return { advance: run.advanceEm * sizePx + letterSpacingEm * sizePx * Math.max(0, run.clusters.length - 1), inkTop: -run.inkTopEm * sizePx, inkBottom: run.inkBottomEm * sizePx, ascent: sizePx, descent: 0.3 * sizePx };
};

function pieces(templateId: string, fields: Record<string, string> = {}, toMs = 4000, by: Measure = measure): Piece[] {
  const result = buildMotionGraphic(
    { id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: {} },
    { canvas: { width: 1080, height: 1920 }, measure: by, fromMs: 0, toMs, zBase: 0 },
  );
  if (!result) throw new Error(`no build for ${templateId}`);
  return result.pieces;
}
const texts = (list: readonly Piece[]) => list.flatMap((piece) => (piece.kind === "text" ? [piece.text] : []));
const ids = (list: readonly Piece[]) => list.map((piece) => piece.id.replace(/^mg:g:/, ""));
const field = (text: string): ResolvedGraphicField => ({ kind: "text", text, number: null });

/** Sparse inputs: everything blank, each field alone, and items with a gap. */
const SPARSE: Record<string, string>[] = [
  BLANK,
  ...KEYS.map((key) => ({ ...BLANK, [key]: key.endsWith("Value") || key === "value" || key === "previous" ? "$12" : "Only this" })),
  { ...BLANK, item1Label: "First", item1Value: "$1", item3Label: "Third", item3Value: "$3" },
  { ...BLANK, value: "40% off", previous: "$49" },
];
const LONG = Object.fromEntries(KEYS.map((key) => [key, key.endsWith("Value") || key === "value" || key === "previous" ? "$1,299.99 today" : "Extraordinary editing tips for every"]));

describe("offer-tag items", () => {
  test("a pair collapses only when both slots are empty; a value alone gets a numbered caption", () => {
    const items = offerItems({ item1Label: field(" "), item1Value: field(""), item2Label: field(""), item2Value: field("$12"), item3Label: field("Editing"), item3Value: field("") });
    expect(items.map((item) => [item.n, item.label, item.value])).toEqual([
      [2, "Item 2", "$12"],
      [3, "Editing", ""],
    ]);
  });

  test("entered items appear in every layout, a label without a value too; none when blank", () => {
    for (const template of TEMPLATES) {
      const drawn = texts(pieces(template.id, { item1Label: "Planning", item1Value: "$7", item3Label: "Hosting", item3Value: "" }));
      expect({ id: template.id, drawn: ["Planning", "$7", "Hosting"].every((text) => drawn.includes(text)) }).toEqual({ id: template.id, drawn: true });
      expect(texts(pieces(template.id, { item1Label: "", item1Value: "", item2Label: "", item2Value: "$9", item3Label: "", item3Value: "" }))).toEqual(expect.arrayContaining(["Item 2", "$9"]));
      expect(ids(pieces(template.id, { item1Label: "", item1Value: "", item2Label: "", item2Value: "", item3Label: "", item3Value: "" })).some((id) => id.startsWith("item:"))).toBe(false);
    }
  });
});

describe("offer-tag programs", () => {
  test("ten promo templates centred on the frame, one per variant", () => {
    expect(TEMPLATES).toHaveLength(10);
    expect(TEMPLATES.map((template) => template.variant)).toEqual(TEMPLATES.map((template) => template.id));
    for (const template of TEMPLATES) expect([template.category, template.defaults.centerX, template.defaults.centerY]).toEqual(["promo", 50, 50]);
  });

  test("every field shows in every layout when entered alone", () => {
    for (const template of TEMPLATES) {
      for (const key of KEYS) {
        const value = key.endsWith("Value") || key === "value" || key === "previous" ? "$12" : "Only this";
        const drawn = texts(pieces(template.id, { ...BLANK, [key]: value }));
        expect({ id: template.id, key, shown: drawn.join(" ").includes(value) }).toEqual({ id: template.id, key, shown: true });
      }
    }
  });

  test("the value's last text state is the typed value; the price drop counts down from the previous price", () => {
    for (const template of TEMPLATES) {
      const values = pieces(template.id, { value: "$29", previous: "$49" }).filter((piece) => /(^|:)value:\d+$/.test(piece.id));
      expect(values.length).toBeGreaterThan(0);
      expect(values.at(-1)!.kind === "text" && values.at(-1)!.text).toBe("$29");
      expect(values.at(-1)!.toMs).toBe(4000);
    }
    const drop = pieces("offer-tag-price-drop-pennant", { value: "$29", previous: "$49" }).filter((piece) => /:value:\d+$/.test(piece.id));
    expect(drop[0]!.kind === "text" && drop[0]!.text).toBe("$49");
    // Text that holds no number never counts.
    expect(pieces("offer-tag-deadline-square", { value: "Free" }).filter((piece) => /:value:\d+$/.test(piece.id))).toHaveLength(1);
  });

  test("every countdown state of the price drop fits the pennant; a start that cannot fit at the minimum size shows only the final price", () => {
    // The pennant's inner width at u = 1: 580 − 2 × 56.
    const inner = 468;
    const values = (list: readonly Piece[]) => list.filter((piece): piece is TextPiece => piece.kind === "text" && /^mg:g:value:\d+$/.test(piece.id));
    for (const toMs of [1000, 4000]) {
      for (const by of [measure, harfBuzz]) {
        const counting = values(pieces("offer-tag-price-drop-pennant", { value: "$29", previous: "$9,999" }, toMs, by));
        expect(counting.length).toBeGreaterThan(2);
        expect(counting.length).toBeLessThanOrEqual(24);
        expect(new Set(counting.map((piece) => piece.sizePx)).size).toBe(1);
        expect(counting.at(-1)!.text).toBe("$29");
        for (const piece of counting) expect(by(piece.text, piece.face, piece.sizePx, piece.letterSpacingEm).advance).toBeLessThanOrEqual(inner);
        const huge = values(pieces("offer-tag-price-drop-pennant", { value: "$29", previous: "$999999999999999" }, toMs, by));
        expect(huge.map((piece) => piece.text)).toEqual(["$29"]);
      }
    }
  });

  test("counting from 0 with proportional digits, no state reaches the previous price beside it", () => {
    for (const id of ["offer-tag-pocket-percent", "offer-tag-coupon-stack", "offer-tag-offer-receipt", "offer-tag-show-the-receipt"]) {
      for (const toMs of [1000, 4000]) {
        const drawn = pieces(id, { value: "$111", previous: "$149" }, toMs, harfBuzz);
        const states = drawn.filter((piece): piece is TextPiece => piece.kind === "text" && /:value:\d+$/.test(piece.id));
        const previous = drawn.find((piece): piece is TextPiece => piece.kind === "text" && /price:previous$/.test(piece.id))!;
        expect(states.length).toBeGreaterThan(2);
        const start = previous.track.x![0]![1];
        // A previous price revealed by a wipe is whole once the wipe is done.
        if (previous.clip) expect(previous.clip.x1[0]![1] <= start && previous.clip.x2[1]![1] >= start + harfBuzz(previous.text, previous.face, previous.sizePx, previous.letterSpacingEm).advance).toBe(true);
        for (const state of states) {
          const right = state.track.x![0]![1] + harfBuzz(state.text, state.face, state.sizePx, state.letterSpacingEm).advance;
          expect({ id, text: state.text, clear: right <= start - 4 }).toEqual({ id, text: state.text, clear: true });
        }
      }
    }
  });

  test("a strike exists exactly when a previous price is entered", () => {
    for (const template of TEMPLATES) {
      expect(ids(pieces(template.id, { previous: "$49" })).some((id) => id.endsWith("strike"))).toBe(true);
      expect(ids(pieces(template.id, { previous: "" })).some((id) => id.endsWith("strike"))).toBe(false);
    }
  });

  test("every track, clip and text state holds still from the intro's end to the outro, for sparse and long fields, also at one second", () => {
    for (const toMs of [1000, 4000]) {
      const ph = phases(0, toMs, OFFER_TAG_TIMING);
      const inHold = (t: number) => t > ph.introEnd + 1e-6 && t < ph.outroStart - 1e-6;
      for (const template of TEMPLATES) {
        for (const fields of [{}, LONG, ...SPARSE]) {
          const moving: string[] = [];
          for (const piece of pieces(template.id, fields, toMs)) {
            for (const [channel, frames] of Object.entries(piece.track)) {
              for (const [t] of frames as readonly (readonly [number, unknown])[]) if (inHold(t)) moving.push(`${piece.id} ${channel} @${t}`);
            }
            for (const [edge, frames] of piece.clip ? Object.entries(piece.clip).filter(([key]) => key !== "radius" && key !== "inverse") : []) {
              for (const [t] of frames as readonly (readonly [number, unknown])[]) if (inHold(t)) moving.push(`${piece.id} clip ${edge} @${t}`);
            }
            if (inHold(piece.fromMs) || inHold(piece.toMs)) moving.push(`${piece.id} window ${piece.fromMs}..${piece.toMs}`);
          }
          expect({ id: template.id, toMs, fields, moving }).toEqual({ id: template.id, toMs, fields, moving: [] });
        }
      }
    }
  });
});
