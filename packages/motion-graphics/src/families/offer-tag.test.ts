import { describe, expect, test } from "bun:test";
import type { Measure, Piece } from "@narriflow/caption-scene";
import { motionGraphicTemplates, type ResolvedGraphicField } from "@narriflow/validators";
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

function pieces(templateId: string, fields: Record<string, string> = {}, toMs = 4000): Piece[] {
  const result = buildMotionGraphic(
    { id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: {} },
    { canvas: { width: 1080, height: 1920 }, measure, fromMs: 0, toMs, zBase: 0 },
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
