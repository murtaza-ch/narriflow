import { describe, expect, test } from "bun:test";
import type { Measure, Piece } from "@narriflow/caption-scene";
import { motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { phases } from "../kit";

/**
 * compare-choice rules the conformance suite cannot state: every track holds still through the
 * reading hold, a value without a label is captioned "Option N", choice 3 adds its compact row only
 * when filled (and Pick one its third tile), the selected tile is the second, and a tick stays upright
 * when a right-to-left title reflects the layout.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const TEMPLATES = motionGraphicTemplates.filter((template) => template.family === "compare-choice");

/** The accent, pinned on every build so the rules do not depend on a template's palette. */
const ACCENT = "#3B82F6";

function pieces(templateId: string, fields: Record<string, string> = {}, toMs = 4000): Piece[] {
  const result = buildMotionGraphic(
    { id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: { accent: ACCENT } },
    { canvas: { width: 1080, height: 1920 }, measure, fromMs: 0, toMs, zBase: 0 },
  );
  if (!result) throw new Error(`no build for ${templateId}`);
  return result.pieces;
}

const ids = (list: readonly Piece[]) => list.map((piece) => piece.id.replace(/^mg:g:/, ""));
const texts = (list: readonly Piece[]) => list.flatMap((piece) => (piece.kind === "text" ? [piece.text] : []));
const third = { option3Label: "Hybrid", option3Value: "1 hour", option3Detail: "Mix both" };

describe("compare-choice", () => {
  test("there are nine templates, one per variant", () => {
    expect(TEMPLATES.map((template) => template.variant)).toEqual(TEMPLATES.map((template) => template.id));
    expect(TEMPLATES).toHaveLength(9);
  });

  test("every track holds still from the intro's end to the outro, also compressed to one second", () => {
    for (const toMs of [1000, 4000]) {
      for (const template of TEMPLATES) {
        // Every layout shares the family timing.
        const ph = phases(0, toMs, { introMs: 800, outroMs: 300 });
        for (const fields of [{}, third]) {
          for (const piece of pieces(template.id, fields, toMs)) {
            for (const [channel, frames] of Object.entries(piece.track)) {
              const moving = (frames as readonly (readonly [number, unknown])[]).filter(([t]) => t > ph.introEnd + 1e-6 && t < ph.outroStart - 1e-6);
              expect(moving.map(([t]) => `${template.id} ${toMs}ms ${piece.id} ${channel} @${t}`)).toEqual([]);
            }
            const clip = piece.clip ? Object.entries(piece.clip).filter(([key]) => key !== "radius" && key !== "inverse") : [];
            for (const [edge, frames] of clip) {
              const moving = (frames as readonly (readonly [number, unknown])[]).filter(([t]) => t > ph.introEnd + 1e-6 && t < ph.outroStart - 1e-6);
              expect(moving.map(([t]) => `${template.id} ${toMs}ms ${piece.id} clip ${edge} @${t}`)).toEqual([]);
            }
          }
        }
      }
    }
  });

  test("a choice with a value but no label is captioned Option N; an empty choice draws no caption", () => {
    for (const template of TEMPLATES) {
      const drawn = texts(pieces(template.id, { option1Label: "", option1Value: "2 hours" }));
      expect(drawn.some((text) => text.includes("Option 1"))).toBe(true);
      const empty = texts(pieces(template.id, { option1Label: "", option1Value: "", option1Detail: "" }));
      expect(empty.some((text) => text.includes("Option 1"))).toBe(false);
    }
  });

  test("choice 3 adds its compact row only when filled; Pick one adds a third tile instead", () => {
    for (const template of TEMPLATES.filter((candidate) => candidate.id !== "compare-choice-pick-one")) {
      expect(ids(pieces(template.id)).some((id) => id.startsWith("o3:"))).toBe(false);
      const withThird = pieces(template.id, third);
      expect(ids(withThird)).toContain("o3:plate");
      expect(texts(withThird)).toEqual(expect.arrayContaining(["Hybrid", "1 hour", "Mix both"]));
    }
    const pick = "compare-choice-pick-one";
    expect(ids(pieces(pick)).filter((id) => /^tile:\d$/.test(id))).toEqual(["tile:0", "tile:1", "tile:2"]);
    expect(ids(pieces(pick, { option3Label: "", option3Value: "", option3Detail: "" })).filter((id) => /^tile:\d$/.test(id))).toEqual(["tile:0", "tile:1"]);
  });

  test("Pick one selects the second tile: it alone fills with the accent", () => {
    const tiles = pieces("compare-choice-pick-one").filter((piece) => /^mg:g:tile:\d$/.test(piece.id));
    expect(tiles.filter((piece) => piece.track.colour).map((piece) => piece.id)).toEqual(["mg:g:tile:1"]);
    expect(tiles[1]!.track.colour!.at(-1)![1]).toBe(ACCENT);
  });

  test("the verdict shows in every layout when filled and is absent when blank", () => {
    for (const template of TEMPLATES) {
      expect(texts(pieces(template.id, { verdict: "Pick the faster one" })).join(" ")).toContain("Pick the faster one");
      expect(ids(pieces(template.id, { verdict: "" })).some((id) => id.startsWith("verdict"))).toBe(false);
    }
  });

  test("a right-to-left title reflects the layout but keeps every tick upright", () => {
    const rtl = { title: "اختر طريقتك المفضلة" };
    for (const [template, id] of [["compare-choice-pros-and-cons", "verdict:icon"], ["compare-choice-switch-the-approach", "thumb:tick"], ["compare-choice-replace-this-habit", "new:mark:glyph"]] as const) {
      const shapeOf = (list: readonly Piece[]) => list.find((piece) => piece.id === `mg:g:${id}`) as Extract<Piece, { kind: "shape" }>;
      expect(shapeOf(pieces(template, rtl)).path).toEqual(shapeOf(pieces(template)).path);
    }
    // The choices swap sides: choice 1 reads first, from the right.
    const valueX = (list: readonly Piece[], key: string) => list.find((piece) => piece.id === `mg:g:${key}:0`)!.track.x!.at(-1)![1];
    const ltr = pieces("compare-choice-two-options");
    const mirrored = pieces("compare-choice-two-options", rtl);
    expect(valueX(ltr, "o1:value")).toBeLessThan(valueX(ltr, "o2:value"));
    expect(valueX(mirrored, "o1:value")).toBeGreaterThan(valueX(mirrored, "o2:value"));
  });
});
