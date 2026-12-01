import { describe, expect, test } from "bun:test";
import { evaluatePiece, type Measure, mixColour, type Piece } from "@narriflow/caption-scene";
import { findMotionGraphicFamily, type GraphicTemplateSpec, motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { decorativePhases } from "../kit/hold-motion";
import { contrastRatio } from "../kit/colour";
import { pixelGridSize } from "../kit/pixel";
import { DOODLE_PIXEL_DESIGNS, LIGHT_SHARE } from "./doodle-pixel";

const measure: Measure = (text, _face, sizePx) => ({ advance: text.length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const TEMPLATES = motionGraphicTemplates.filter((template) => template.family === "doodle-pixel");

const build = (template: GraphicTemplateSpec, toMs: number) =>
  buildMotionGraphic(
    { id: "g", templateId: template.id, centerX: template.defaults.centerX, centerY: template.defaults.centerY, scale: 1, fields: {}, images: {}, fonts: {}, colours: {} },
    { canvas: { width: 1080, height: 1920 }, measure, fromMs: 0, toMs, zBase: 0 },
  )!.pieces;

const keyTimes = (piece: Piece) => Object.values(piece.track).flatMap((frames) => (frames ?? []).map((frame) => frame[0]));

describe("doodle-pixel", () => {
  test("twenty-three text-free icons; only the pixel sparkle, star, gem and flame declare hold motion", () => {
    expect(TEMPLATES).toHaveLength(23);
    expect(TEMPLATES.filter((template) => template.holdMotion === "decorative").map((template) => template.id)).toEqual(["doodle-pixel-sparkle", "doodle-pixel-star", "doodle-pixel-gem", "doodle-pixel-flame"]);
    expect(Object.keys(DOODLE_PIXEL_DESIGNS).sort()).toEqual(TEMPLATES.map((template) => template.id).sort());
  });

  test.each(Object.entries(DOODLE_PIXEL_DESIGNS))("%s: a rectangular grid of at most 24 x 24 cells", (_id, design) => {
    const { columns, rows } = pixelGridSize(design.grid);
    expect(columns).toBeLessThanOrEqual(24);
    expect(rows).toBeLessThanOrEqual(24);
    expect(design.grid.every((line) => line.length === columns && /^[.123]+$/.test(line))).toBe(true);
  });

  test.each(TEMPLATES.map((template) => [template.id, template] as const))("%s: two or three regions switch on in steps by the intro's end, off in reverse, nothing keyed in the hold", (_id, template) => {
    for (const toMs of [1000, 4000]) {
      const ph = decorativePhases(0, toMs);
      const pieces = build(template, toMs);
      const ons = [...new Set(pieces.map((piece) => piece.fromMs))].sort((a, b) => a - b);
      expect(ons.length >= 2 && ons.length <= 3).toBe(true);
      expect(ons.at(-1)!).toBeLessThanOrEqual(ph.introEnd);
      // A region that arrives later leaves earlier.
      for (const a of pieces) for (const b of pieces) if (a.fromMs < b.fromMs) expect(a.toMs).toBeGreaterThan(b.toMs);
      for (const piece of pieces) {
        expect(piece.toMs).toBeGreaterThanOrEqual(ph.outroStart);
        // No interpolated entrance: every piece is whole at its first instant.
        expect(evaluatePiece(piece, piece.fromMs).sx).toBe(1);
        if (template.holdMotion !== "decorative") expect(keyTimes(piece).filter((t) => t > ph.introEnd && t < ph.outroStart)).toEqual([]);
      }
      expect(pieces.length).toBeLessThanOrEqual(12);
    }
  });

  test.each([
    ["doodle-pixel-sparkle", ["mg:g:r2:accent", "mg:g:r3:accent"]],
    ["doodle-pixel-star", ["mg:g:r2:light", "mg:g:r3:ink", "mg:g:r3:accent", "mg:g:r4:ink", "mg:g:r4:accent"]],
    ["doodle-pixel-gem", ["mg:g:r3:ink", "mg:g:r3:accent", "mg:g:r4:ink", "mg:g:r4:accent"]],
    ["doodle-pixel-flame", ["mg:g:r3:ink", "mg:g:r3:accent", "mg:g:r4:ink", "mg:g:r4:accent"]],
  ] as const)("%s twinkles only its glints and detached cells, within 0.92..1, each about its own centre", (id, expected) => {
    const ph = decorativePhases(0, 4000);
    const pieces = build(TEMPLATES.find((template) => template.id === id)!, 4000);
    const scales = (piece: Piece) => Array.from({ length: 160 }, (_, k) => evaluatePiece(piece, ph.introEnd + k * 20).sx);
    const twinkling = pieces.filter((piece) => scales(piece).some((sx) => sx < 0.999));
    expect(twinkling.map((piece) => piece.id)).toEqual([...expected]);
    for (const piece of pieces) for (const sx of scales(piece)) expect(sx >= 0.92 - 1e-9 && sx <= 1 + 1e-9).toBe(true);
    // Each twinkling region pivots on its own centre, so no two regions share a pivot.
    const pivots = new Set(twinkling.map((piece) => `${piece.id.split(":")[2]}@${evaluatePiece(piece, ph.introEnd).x},${evaluatePiece(piece, ph.introEnd).y}`));
    expect(new Set([...pivots].map((key) => key.split("@")[1])).size).toBe(new Set(twinkling.map((piece) => piece.id.split(":")[2])).size);
  });

  test("the pixel battery lights its three charge bars in steps: shell with one bar, then the second, then the third", () => {
    const pieces = build(TEMPLATES.find((template) => template.id === "doodle-pixel-battery")!, 4000);
    const ons = [...new Set(pieces.map((piece) => piece.fromMs))].sort((a, b) => a - b);
    expect(ons).toHaveLength(3);
    expect(pieces.filter((piece) => piece.fromMs === ons[1]).map((piece) => piece.id)).toEqual(["mg:g:r2:accent"]);
    expect(pieces.filter((piece) => piece.fromMs === ons[2]).map((piece) => piece.id)).toEqual(["mg:g:r3:accent"]);
  });

  test.each([
    ["doodle-pixel-clock", ["mg:g:r2:ink", "mg:g:r2:accent"]],
    ["doodle-pixel-crown", ["mg:g:r3:light"]],
  ] as const)("%s: the last step lights only its details (hands, gems) over a slot the first step already filled", (id, expected) => {
    const pieces = build(TEMPLATES.find((template) => template.id === id)!, 4000);
    const ons = [...new Set(pieces.map((piece) => piece.fromMs))].sort((a, b) => a - b);
    expect(pieces.filter((piece) => piece.fromMs === ons.at(-1)).map((piece) => piece.id)).toEqual([...expected]);
  });

  /**
   * The main silhouette is the commonest colour of the cells inside the contour (every 4-neighbour filled). It must never be
   * the ink: an ink body vanishes on dark footage and on the dark panel tile. It contrasts at least 3:1 with the dark tile
   * (#2A2A2A); on a bright backdrop (#F2F1EC) the ink contour carries the light fills. The cat and the pointer, whose
   * silhouettes are large and semantic, keep their fill at 3:1 on both.
   */
  const DARK = "#2A2A2A";
  const BRIGHT = "#F2F1EC";
  test.each(TEMPLATES.map((template) => [template.id, template] as const))("%s: the main silhouette reads on dark and bright backdrops", (_id, template) => {
    const design = DOODLE_PIXEL_DESIGNS[template.id]!;
    const family = findMotionGraphicFamily("doodle-pixel")!;
    const slot = (key: string) => template.defaults.colours?.[key] ?? family.colours.find((colour) => colour.key === key)!.default;
    const roles: Record<string, string> = { "1": slot("ink"), "2": slot("accent"), "3": mixColour(slot("accent"), "#FFFFFF", LIGHT_SHARE) };
    const filled = (row: number, column: number) => (design.grid[row]?.[column] ?? ".") !== ".";
    const counts = new Map<string, number>();
    design.grid.forEach((line, row) => {
      [...line].forEach((char, column) => {
        if (char !== "." && filled(row - 1, column) && filled(row + 1, column) && filled(row, column - 1) && filled(row, column + 1)) counts.set(char, (counts.get(char) ?? 0) + 1);
      });
    });
    const main = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]![0];
    expect(main).not.toBe("1");
    expect(contrastRatio(roles[main]!, DARK)).toBeGreaterThanOrEqual(3);
    expect(Math.max(contrastRatio(roles[main]!, BRIGHT), contrastRatio(roles["1"]!, BRIGHT))).toBeGreaterThanOrEqual(3);
    if (template.id === "doodle-pixel-cat" || template.id === "doodle-pixel-pointer") expect(contrastRatio(roles[main]!, BRIGHT)).toBeGreaterThanOrEqual(3);
  });
});
