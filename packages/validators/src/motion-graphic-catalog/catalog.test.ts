import { describe, expect, test } from "bun:test";
import {
  findMotionGraphicFamily,
  findMotionGraphicTemplate,
  MOTION_GRAPHIC_CATEGORIES,
  MOTION_GRAPHIC_FIELD_MAX_CHARS,
  MOTION_GRAPHIC_MIN_SEC,
  motionGraphicFamilies,
  motionGraphicTemplates,
  resolveMotionGraphic,
  studioMotionGraphicSchema,
} from "../motion-graphic";
import { TEXT_LAYER_FONTS } from "../text-layer";
import snapshotIds from "./ids.snapshot.json";

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HEX = /^#[0-9A-F]{6}$/i;
const graphemes = (text: string) => [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].length;
const duplicates = (values: readonly string[]) => values.filter((value, index) => values.indexOf(value) !== index);

describe("Motion Graphic catalogue", () => {
  test("template ids are unique and match the snapshot exactly", () => {
    const ids = motionGraphicTemplates.map((template) => template.id);
    expect(duplicates(ids)).toEqual([]);
    expect(snapshotIds.filter((id) => !ids.includes(id))).toEqual([]);
    // A new template's id is appended to ids.snapshot.json in the same change; a removed template's id leaves it in the same change.
    expect(ids.filter((id) => !snapshotIds.includes(id))).toEqual([]);
    expect(duplicates(snapshotIds)).toEqual([]);
  });

  test("a saved graphic naming a removed template still parses and resolves to nothing, with its values kept", () => {
    // Removed 2026-12-01 (rating-detail and review-receipt left whole). Painters and the export plan skip an unresolved graphic.
    for (const templateId of ["rating-detail-rating-distribution", "review-receipt-sunny-review-slab", "checklist-checklist-complete"]) {
      expect(findMotionGraphicTemplate(templateId)).toBeUndefined();
      const saved = studioMotionGraphicSchema.parse({ id: "g1", templateId, startSec: 1, endSec: 4, fields: { title: "Kept" } });
      expect([saved.templateId, saved.fields.title]).toEqual([templateId, "Kept"]);
      expect(resolveMotionGraphic(saved)).toBeNull();
    }
    for (const family of ["rating-detail", "review-receipt"]) expect(findMotionGraphicFamily(family)).toBeUndefined();
  });

  test("families are unique, with sound field, font and colour slots", () => {
    expect(duplicates(motionGraphicFamilies.map((family) => family.id))).toEqual([]);
    for (const family of motionGraphicFamilies) {
      expect(family.id).toMatch(KEBAB);
      expect(family.defaultDurationSec).toBeGreaterThanOrEqual(MOTION_GRAPHIC_MIN_SEC);
      expect(family.fields.length).toBeLessThanOrEqual(24);
      expect(family.colours.length).toBeLessThanOrEqual(8);
      expect(family.fields.filter((field) => field.kind === "image").length).toBeLessThanOrEqual(6);
      expect(duplicates(family.fields.map((field) => field.key))).toEqual([]);
      expect(duplicates(family.colours.map((slot) => slot.key))).toEqual([]);
      for (const field of family.fields) {
        expect([family.id, field.key, field.label.length > 0]).toEqual([family.id, field.key, true]);
        if (field.kind === "image") {
          expect([family.id, field.key, field.imageShape !== undefined, field.default]).toEqual([family.id, field.key, true, ""]);
        } else {
          expect(field.imageShape).toBeUndefined();
          const max = field.maxChars ?? MOTION_GRAPHIC_FIELD_MAX_CHARS;
          expect(max).toBeLessThanOrEqual(MOTION_GRAPHIC_FIELD_MAX_CHARS);
          expect(graphemes(field.default)).toBeLessThanOrEqual(max);
        }
      }
      for (const slot of family.colours) expect(slot.default).toMatch(HEX);
      for (const slot of Object.values(family.fonts)) expect(Object.hasOwn(TEXT_LAYER_FONTS, slot.default)).toBe(true);
    }
  });

  test("every template names a family, a category and defaults the family declares", () => {
    const categories: readonly string[] = MOTION_GRAPHIC_CATEGORIES.map((category) => category.id);
    const variants = new Set<string>();
    for (const template of motionGraphicTemplates) {
      const family = motionGraphicFamilies.find((candidate) => candidate.id === template.family);
      expect([template.id, family !== undefined]).toEqual([template.id, true]);
      expect(template.id).toMatch(KEBAB);
      // The variant string is exactly the template id (families.md).
      expect(template.variant).toBe(template.id);
      expect(variants.has(`${template.family}/${template.variant}`)).toBe(false);
      variants.add(`${template.family}/${template.variant}`);
      expect(template.name.length).toBeGreaterThan(0);
      expect(categories).toContain(template.category);
      const { defaults } = template;
      expect(defaults.centerX).toBeGreaterThanOrEqual(0);
      expect(defaults.centerX).toBeLessThanOrEqual(100);
      expect(defaults.centerY).toBeGreaterThanOrEqual(0);
      expect(defaults.centerY).toBeLessThanOrEqual(100);
      if (defaults.scale !== undefined) {
        expect(defaults.scale).toBeGreaterThanOrEqual(0.3);
        expect(defaults.scale).toBeLessThanOrEqual(2.5);
      }
      if (defaults.durationSec !== undefined) expect(defaults.durationSec).toBeGreaterThanOrEqual(MOTION_GRAPHIC_MIN_SEC);
      for (const [key, value] of Object.entries(defaults.fields ?? {})) {
        const field = family!.fields.find((candidate) => candidate.key === key);
        expect([template.id, key, field !== undefined && field.kind !== "image"]).toEqual([template.id, key, true]);
        expect(graphemes(value)).toBeLessThanOrEqual(field!.maxChars ?? MOTION_GRAPHIC_FIELD_MAX_CHARS);
      }
      for (const [key, value] of Object.entries(defaults.colours ?? {})) {
        expect([template.id, key, family!.colours.some((slot) => slot.key === key)]).toEqual([template.id, key, true]);
        expect(value).toMatch(HEX);
      }
      for (const role of Object.keys(defaults.fonts ?? {}) as ("title" | "body")[])
        expect([template.id, role, family!.fonts[role] !== undefined]).toEqual([template.id, role, true]);
    }
  });
});
