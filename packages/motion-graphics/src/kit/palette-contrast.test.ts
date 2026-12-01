import { describe, expect, test } from "bun:test";
import { MOTION_GRAPHIC_PALETTES, motionGraphicTemplates, resolveMotionGraphic } from "@narriflow/validators";
import { contrastRatio, contrastText, mixColour, mutedText, SMALL_TEXT_CONTRAST } from "./colour";

/** Large copy and non-text marks (WCAG 1.4.3 large text, 1.4.11). */
const LARGE = 3;
/** Yellow non-text marks kept on light panels for OpusClip parity (palettes.md); black labels stay on the panel. */
const PARITY_MARKS = new Set(["gauge-needle:accent", "bar-chart-classic:accent", "chat-classic:secondary"]);
/** The blends programs ask `mutedText` for, from the faintest meta line to the strongest. */
const MUTED_AMOUNTS = [0.1, 0.2, 0.3, 0.36, 0.38, 0.42, 0.45, 0.55];

describe("palette contrast", () => {
  test("every palette's text, accent and secondary reach 4.5:1 on its panel, and their plate ink 4.5:1 on them", () => {
    for (const [id, palette] of Object.entries(MOTION_GRAPHIC_PALETTES)) {
      for (const role of ["text", "accent", "secondary"] as const) expect([id, role, contrastRatio(palette[role], palette.panel) >= SMALL_TEXT_CONTRAST]).toEqual([id, role, true]);
      for (const role of ["accent", "secondary"] as const) expect([id, role, contrastRatio(contrastText(palette[role]), palette[role]) >= SMALL_TEXT_CONTRAST]).toEqual([id, role, true]);
    }
  });

  test("every template's default colours meet the copy and mark floors", () => {
    const failures: string[] = [];
    const check = (id: string, pair: string, a: string, b: string, floor: number) => {
      const ratio = contrastRatio(a, b);
      if (ratio < floor) failures.push(`${id} ${pair} ${a}/${b} ${ratio.toFixed(2)} < ${floor}`);
    };
    for (const template of motionGraphicTemplates) {
      const resolved = resolveMotionGraphic({ templateId: template.id, fields: {}, images: {}, fonts: {}, colours: {} })!;
      const { panel, text, accent, secondary } = resolved.colours;
      if (panel === undefined || text === undefined) continue;
      check(template.id, "text/panel", text, panel, SMALL_TEXT_CONTRAST);
      for (const amount of MUTED_AMOUNTS) check(template.id, `muted ${amount}/panel`, mutedText(text, panel, amount), panel, SMALL_TEXT_CONTRAST);
      for (const [role, colour] of [
        ["accent", accent],
        ["secondary", secondary],
      ] as const) {
        if (colour === undefined) continue;
        const ink = contrastText(colour);
        check(template.id, `ink/${role}`, ink, colour, SMALL_TEXT_CONTRAST);
        // A badge's subtitle: its ink blended towards the plate.
        check(template.id, `muted ink/${role}`, mutedText(ink, colour, 0.35), colour, SMALL_TEXT_CONTRAST);
        if (!PARITY_MARKS.has(`${template.id}:${role}`)) check(template.id, `${role}/panel`, colour, panel, LARGE);
      }
    }
    expect(failures).toEqual([]);
  });

  test("mutedText keeps a passing blend and pulls a failing one back towards the text until it passes", () => {
    // Passing blends are untouched.
    expect(mutedText("#111111", "#FFFFFF", 0.38)).toBe(mixColour("#111111", "#FFFFFF", 0.38));
    expect(mutedText("#FFFFFF", "#17221B", 0.4)).toBe(mixColour("#FFFFFF", "#17221B", 0.4));
    // Coral club at the standard blend is 3.59:1; clamped it passes, and only just (1% steps).
    const coral = mutedText("#27131C", "#FF927F", 0.38);
    expect(contrastRatio(mixColour("#27131C", "#FF927F", 0.38), "#FF927F")).toBeLessThan(SMALL_TEXT_CONTRAST);
    expect(contrastRatio(coral, "#FF927F")).toBeGreaterThanOrEqual(SMALL_TEXT_CONTRAST);
    expect(coral).not.toBe("#27131C");
    // Large copy may ask for the 3:1 floor instead.
    expect(mutedText("#27131C", "#FF927F", 0.38, LARGE)).toBe(mixColour("#27131C", "#FF927F", 0.38));
    // A pair that can never pass ends at the text colour itself.
    expect(mutedText("#777777", "#888888", 0.4)).toBe("#777777");
  });
});
