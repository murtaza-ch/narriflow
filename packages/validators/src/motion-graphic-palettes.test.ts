import { describe, expect, test } from "bun:test";
import { MOTION_GRAPHIC_CATEGORIES, motionGraphicFamilies, motionGraphicTemplates } from "./motion-graphic";
import { MOTION_GRAPHIC_CATALOG } from "./motion-graphic-catalog";
import { MOTION_GRAPHIC_PALETTES, type MotionGraphicPaletteId, paletteColours } from "./motion-graphic-palettes";

/** The rows as authored (with `palette`), in catalogue order. */
const rows = MOTION_GRAPHIC_CATALOG.flatMap((entry) => entry.templates);

/**
 * Palettes whose fixed hues the family draws over them would swallow (palettes.md): gold `#F5B400` stars,
 * the reaction stickers' heart pink, sun and coral, and the subscribe smile seal's yellow face.
 */
const FIXED_HUE_CLASHES: Readonly<Record<string, readonly MotionGraphicPaletteId[]>> = {
  "review-card": ["sunflower", "lemon-ink", "coral-club"],
  "rating-summary": ["sunflower", "lemon-ink", "coral-club"],
  "reaction-sticker": ["sunflower", "coral-club"],
  "subscribe-cta": ["sunflower"],
};

describe("Motion Graphic palettes", () => {
  test("every template outside Doodles names a palette", () => {
    expect(rows.filter((row) => row.category !== "doodles" && row.palette === undefined).map((row) => row.id)).toEqual([]);
    for (const row of rows) if (row.palette !== undefined) expect(Object.hasOwn(MOTION_GRAPHIC_PALETTES, row.palette)).toBe(true);
  });

  test("the catalogue expands a palette into the family's slots, under the row's own colours", () => {
    for (const template of motionGraphicTemplates) {
      const row = rows.find((candidate) => candidate.id === template.id)!;
      if (row.palette === undefined) {
        expect(template.defaults.colours).toBe(row.defaults.colours);
        continue;
      }
      const family = motionGraphicFamilies.find((candidate) => candidate.id === template.family)!;
      const palette: Readonly<Record<string, string>> = MOTION_GRAPHIC_PALETTES[row.palette];
      for (const slot of family.colours) expect([template.id, slot.key, template.defaults.colours?.[slot.key]]).toEqual([template.id, slot.key, row.defaults.colours?.[slot.key] ?? palette[slot.key]]);
    }
    expect(paletteColours("night-lime", ["panel", "text", "accent"], { accent: "#B91C1C" })).toEqual({ panel: "#17221B", text: "#FFFFFF", accent: "#B91C1C" });
    expect(paletteColours(undefined, ["panel"], { panel: "#FFFFFF" })).toEqual({ panel: "#FFFFFF" });
  });

  test("no two neighbouring tiles of the Graphics panel's two-column grid share a palette", () => {
    // One grid per category (the All view's sections, and each category chip), templates in catalogue order.
    const clashes: string[] = [];
    for (const category of MOTION_GRAPHIC_CATEGORIES) {
      const grid = rows.filter((row) => row.category === category.id);
      grid.forEach((row, index) => {
        const left = index % 2 === 1 ? grid[index - 1] : undefined;
        const above = grid[index - 2];
        for (const neighbour of [left, above])
          if (row.palette !== undefined && neighbour?.palette === row.palette) clashes.push(`${category.id}: ${neighbour.id} / ${row.id} (${row.palette})`);
      });
    }
    expect(clashes).toEqual([]);
  });

  test("families with fixed-hue motifs avoid the palettes that swallow them", () => {
    const clashes = rows.filter((row) => row.palette !== undefined && FIXED_HUE_CLASHES[row.family]?.includes(row.palette)).map((row) => `${row.id} (${row.palette})`);
    expect(clashes).toEqual([]);
  });
});
