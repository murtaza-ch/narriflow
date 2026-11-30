import { describe, expect, test } from "bun:test";
import type { Measure, Piece } from "@narriflow/caption-scene";
import { motionGraphicTemplates, parseGraphicNumber, type ResolvedGraphicField } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { phases } from "../kit";
import { activeItemNumber, checklistItems } from "./checklist";

/**
 * checklist rules the conformance suite cannot state: states parse case-insensitively with unknown
 * text kept as a pending tag, a row collapses only when all three of its slots are blank, the active
 * item rounds and clamps (blank: none), counts read the present rows, and every track and clip holds
 * still through the reading hold.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const text = (value: string): ResolvedGraphicField => ({ kind: "text", text: value, number: null });
const templates = motionGraphicTemplates.filter((template) => template.family === "checklist");

function pieces(templateId: string, fields: Record<string, string> = {}, toMs = 5000): Piece[] {
  const result = buildMotionGraphic(
    { id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: {} },
    { canvas: { width: 1080, height: 1920 }, measure, fromMs: 0, toMs, zBase: 0 },
  );
  if (!result) throw new Error(`no build for ${templateId}`);
  return result.pieces;
}
const texts = (list: readonly Piece[]) => list.flatMap((piece) => (piece.kind === "text" ? [piece.text] : []));

describe("checklist items", () => {
  test("states read done/pending/no in any case; other text is pending and kept as a tag", () => {
    const items = checklistItems({
      item1Label: text("A"), item1State: text(" DONE "),
      item2Label: text("B"), item2State: text("No"),
      item3Label: text("C"), item3State: text("Later"),
    });
    expect(items.map((item) => [item.state, item.tag])).toEqual([["done", ""], ["no", ""], ["pending", "Later"]]);
    expect(checklistItems({ item1Label: text("A"), item1State: text("Pending") })[0]!.tag).toBe("");
  });

  test("a row collapses only when label, detail and state are all blank", () => {
    const items = checklistItems({ item1Label: text(""), item1State: text("done"), item2Detail: text("Only a detail"), item3Label: text("  ") });
    expect(items.map((item) => item.n)).toEqual([1, 2]);
  });

  test("the active item rounds and clamps to 1..3; blank is none", () => {
    const active = (value: string) => activeItemNumber({ activeItem: { kind: "number", text: value, number: parseGraphicNumber(value) } });
    expect(active("2")).toBe(2);
    expect(active("2.6")).toBe(3);
    expect(active("0")).toBe(1);
    expect(active("99")).toBe(3);
    expect(active("")).toBe(0);
  });
});

describe("checklist programs", () => {
  test("a nameless row gets a neutral caption; an unknown state shows its text", () => {
    for (const template of templates) {
      const drawn = texts(pieces(template.id, { item2Label: "", item2Detail: "Detail only", item3State: "Later" }));
      expect([template.id, drawn.includes("Item 2"), drawn.includes("Later"), drawn.some((line) => line.includes("Detail"))]).toEqual([template.id, true, true, true]);
    }
  });

  test("an active item above 3 builds as 3; the done counts read the present rows", () => {
    for (const template of templates) expect(pieces(template.id, { activeItem: "99" })).toEqual(pieces(template.id, { activeItem: "3" }));
    expect(texts(pieces("checklist-survey-result-list"))).toContain("2/3");
    expect(texts(pieces("checklist-survey-result-list", { item3Label: "", item3State: "" }))).toContain("2/2");
    expect(texts(pieces("checklist-checklist-completion"))).toContain("DONE");
    expect(texts(pieces("checklist-checklist-completion", { item2State: "no" }))).toContain("2/3");
  });

  test("every track and clip holds still from the intro's end to the outro, also compressed to one second", () => {
    const sets: Record<string, string>[] = [{}, { activeItem: "1", item1Detail: "Say the payoff first", item2Detail: "Trim long gaps", item2State: "no", item3State: "Later" }, { activeItem: "" }];
    for (const toMs of [1000, 5000]) {
      const ph = phases(0, toMs, { introMs: 800, outroMs: 300 });
      const moving = (frames: readonly (readonly [number, unknown])[]) => frames.filter(([t]) => t > ph.introEnd + 1e-6 && t < ph.outroStart - 1e-6);
      for (const template of templates) {
        for (const fields of sets) {
          for (const piece of pieces(template.id, fields, toMs)) {
            const channels = [...Object.entries(piece.track), ...Object.entries(piece.clip ?? {}).filter(([key]) => key !== "radius" && key !== "inverse")];
            for (const [channel, frames] of channels) {
              expect(moving(frames as readonly (readonly [number, unknown])[]).map(([t]) => `${template.id} ${toMs}ms ${piece.id} ${channel} @${t}`)).toEqual([]);
            }
            // A piece that starts or ends inside the hold would pop in or out while the viewer reads.
            const inHold = (t: number) => t > ph.introEnd + 1e-6 && t < ph.outroStart - 1e-6;
            expect([template.id, piece.id, inHold(piece.fromMs) || inHold(piece.toMs)]).toEqual([template.id, piece.id, false]);
          }
        }
      }
    }
  });
});
