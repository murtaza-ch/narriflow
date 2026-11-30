import { describe, expect, test } from "bun:test";
import { type Measure, pathBounds, type Piece } from "@narriflow/caption-scene";
import { motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { DRAWN_PATH_MAX_CHUNKS, phases } from "../kit";
import { PLACE_DATE_TIMING, pinPath, pinRingPath } from "./place-date";

/**
 * place-date rules the conformance suite cannot state: every track, clip and window holds still from
 * the intro's end to the outro (sparse fields and a one-second graphic included), drawn routes and
 * leaders stay within the chunk budget, an empty slot collapses its own part while the rest stays, and
 * the pin drawings rest on their tip.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const templates = motionGraphicTemplates.filter((template) => template.family === "place-date");
const CANVAS = { width: 1080, height: 1920 };
const BLANK = { headline: "", detail: "", tag: "" };

function pieces(templateId: string, fields: Record<string, string> = {}, toMs = 4000): Piece[] {
  const result = buildMotionGraphic({ id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: {} }, { canvas: CANVAS, measure, fromMs: 0, toMs, zBase: 0 });
  if (!result) throw new Error(`no build for ${templateId}`);
  return result.pieces;
}

const local = (piece: Piece) => piece.id.slice("mg:g:".length);

describe("place-date programs", () => {
  test("there are the eight templates of families.md §47", () => {
    expect(templates.map((template) => template.id)).toEqual([
      "place-date-here-in-one-line",
      "place-date-pin-with-a-note",
      "place-date-from-here-to-there",
      "place-date-within-reach",
      "place-date-save-this-date",
      "place-date-weekday-marker",
      "place-date-meet-us-here",
      "place-date-date-location-rail",
    ]);
  });

  test("every track, clip and window holds still from the intro's end to the outro, also sparse and at one second", () => {
    const sets: Record<string, string>[] = [
      {},
      BLANK,
      { ...BLANK, headline: "Lahore" },
      { ...BLANK, detail: "Pakistan" },
      { ...BLANK, tag: "Meet us here" },
      { headline: "Lahore", detail: "", tag: "Meet us here" },
      { headline: "Extraordinary editing tips for e", detail: "Extraordinary editing tips for every crea", tag: "Extraordinary editing tips for e" },
      { headline: "لاهور", detail: "باكستان", tag: "قابلونا هنا" },
      { headline: "这是一个关于剪辑的非常好", detail: "这是一个关于剪辑的非常好的问题吗", tag: "Big win 🔥🚀" },
    ];
    for (const toMs of [1000, 4000]) {
      const ph = phases(0, toMs, PLACE_DATE_TIMING);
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

  test("drawn routes, leaders and radii have at most 24 chunks", () => {
    for (const template of templates) {
      const counts = new Map<string, number>();
      for (const piece of pieces(template.id)) {
        const match = /^(route|leader|radius):\d+$/u.exec(local(piece));
        if (match) counts.set(match[1]!, (counts.get(match[1]!) ?? 0) + 1);
      }
      for (const [path, count] of counts) expect([template.id, path, count <= DRAWN_PATH_MAX_CHUNKS]).toEqual([template.id, path, true]);
    }
    expect(pieces("place-date-from-here-to-there").some((piece) => local(piece).startsWith("route:"))).toBe(true);
    expect(pieces("place-date-pin-with-a-note").some((piece) => local(piece).startsWith("leader:"))).toBe(true);
  });

  test("an empty slot collapses its own part; the others stay", () => {
    const ids = (templateId: string, fields: Record<string, string>) => pieces(templateId, fields).map(local);
    for (const template of templates) {
      for (const key of ["headline", "detail", "tag"] as const) {
        const without = ids(template.id, { [key]: "" });
        expect([template.id, key, without.some((id) => id.startsWith(`${key}:`) || id === key)]).toEqual([template.id, key, false]);
        for (const other of ["headline", "detail", "tag"].filter((name) => name !== key)) {
          expect([template.id, key, other, without.some((id) => id.startsWith(`${other}:`) || id === other)]).toEqual([template.id, key, other, true]);
        }
      }
      // Nothing typed: the pin, calendar or plate still draws.
      expect([template.id, ids(template.id, BLANK).length > 0]).toEqual([template.id, true]);
    }
    // The note's leader goes with its card; the route's badge with its distance.
    expect(ids("place-date-pin-with-a-note", BLANK).some((id) => id.startsWith("leader:") || id === "card")).toBe(false);
    expect(ids("place-date-within-reach", { detail: "" }).some((id) => id.startsWith("radius:"))).toBe(false);
  });

  test("a pin rests on its tip; its ring keeps the outline and cuts a hole", () => {
    const solid = pathBounds(pinPath(100));
    expect(solid.y2).toBeCloseTo(0, 6);
    // Control-point bounds: the head's arc reaches 100 high and 72 wide, its handles a little past that.
    expect(solid.y1).toBeLessThanOrEqual(-100);
    expect(solid.y1).toBeGreaterThan(-104);
    expect(solid.x2 - solid.x1).toBeGreaterThanOrEqual(72);
    expect(solid.x2 - solid.x1).toBeLessThan(82);
    const ring = pinRingPath(100, 12);
    expect(ring.filter((command) => command[0] === "M")).toHaveLength(2);
    expect(pathBounds(ring)).toEqual(solid);
  });
});
