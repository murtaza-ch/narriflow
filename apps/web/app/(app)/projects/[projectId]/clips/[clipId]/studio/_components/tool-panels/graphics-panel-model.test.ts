import { describe, expect, test } from "bun:test";
import { type GraphicTemplateSpec, MOTION_GRAPHIC_CATEGORIES, type MotionGraphicCategory, motionGraphicTemplates, motionGraphicFamilies } from "@narriflow/validators";
import { graphicInitials, graphicPlaceholderSource, graphicSettingsLayout, graphicsEmptyMessage, graphicsLibraryChips, graphicsLibrarySections } from "./graphics-panel-model";

// A small fixture catalogue: three categories, one of them without templates. Category ids are
// borrowed from the real list so the types hold whatever it grows to.
const [first, second, third] = MOTION_GRAPHIC_CATEGORIES.map((category) => category.id) as [MotionGraphicCategory, MotionGraphicCategory, MotionGraphicCategory];
const categories = [
  { id: first, label: "First" },
  { id: second, label: "Second" },
  { id: third, label: "Third" },
];
const row = (id: string, name: string, category: MotionGraphicCategory, keywords: string[] = []): GraphicTemplateSpec => ({ id, family: id, variant: "v", name, category, keywords, defaults: { centerX: 50, centerY: 50 } });
const fixture = [row("a", "Big number", first, ["stat"]), row("b", "Reply card", third, ["comment"]), row("c", "Gauge", first, ["meter"])];
const search = (query: string, category?: MotionGraphicCategory) =>
  fixture.filter((template) => (category === undefined || template.category === category) && [template.name, ...template.keywords].some((text) => text.toLowerCase().includes(query.trim().toLowerCase())));

describe("Graphics library", () => {
  test("chips: All, then the categories that have templates, in catalogue order", () => {
    expect(graphicsLibraryChips(fixture, categories)).toEqual([
      { id: "all", label: "All" },
      { id: first, label: "First" },
      { id: third, label: "Third" },
    ]);
  });

  test("the real categories: Doodles is the last chip once it has a template, and absent without one", () => {
    const callout = row("arrow", "Arrow", "callouts");
    const doodle = row("crown", "Tiny crown", "doodles");
    expect(graphicsLibraryChips([doodle, callout]).map((chip) => chip.label)).toEqual(["All", "Callouts", "Doodles"]);
    expect(graphicsLibraryChips([callout]).map((chip) => chip.label)).toEqual(["All", "Callouts"]);
  });

  test("All shows one headed section per category with a match, templates in catalogue order", () => {
    const sections = graphicsLibrarySections("", "all", search, categories);
    expect(sections.map((section) => [section.label, section.templates.map((template) => template.id)])).toEqual([
      ["First", ["a", "c"]],
      ["Third", ["b"]],
    ]);
  });

  test("a category chip shows its matches unheaded; the search narrows either view", () => {
    expect(graphicsLibrarySections("", first, search, categories)).toEqual([{ category: first, label: null, templates: [fixture[0]!, fixture[2]!] }]);
    expect(graphicsLibrarySections("gau", "all", search, categories).map((section) => section.templates.map((template) => template.id))).toEqual([["c"]]);
    expect(graphicsLibrarySections("comment", first, search, categories)).toEqual([]);
  });

  test("no match is an empty list and names the query", () => {
    expect(graphicsLibrarySections("zzz", "all", search, categories)).toEqual([]);
    expect(graphicsEmptyMessage("  zzz ")).toBe("No graphics match “zzz”");
  });

  test("the real catalogue: All lists every template exactly once, chips match the sections", () => {
    const sections = graphicsLibrarySections("", "all");
    expect(sections.flatMap((section) => section.templates.map((template) => template.id))).toEqual(
      MOTION_GRAPHIC_CATEGORIES.flatMap((category) => motionGraphicTemplates.filter((template) => template.category === category.id).map((template) => template.id)),
    );
    expect(graphicsLibraryChips().slice(1).map((chip) => chip.id)).toEqual(sections.map((section) => section.category));
    for (const template of motionGraphicTemplates) {
      const matches = graphicsLibrarySections(template.name.toUpperCase(), template.category);
      expect(matches[0]?.templates.some((candidate) => candidate.id === template.id)).toBe(true);
    }
  });
});

describe("Graphic settings layout", () => {
  test("every family's fields render in descriptor order", () => {
    for (const family of motionGraphicFamilies) {
      const layout = graphicSettingsLayout(family);
      expect(layout.fields.map((field) => field.key)).toEqual(family.fields.map((field) => field.key));
      expect(layout.hasStyle).toBe(Boolean(family.fonts.title || family.fonts.body || family.colours.length));
    }
  });

  test("an avatar placeholder takes initials from the name field, else the first text field", () => {
    expect(graphicInitials("Shirley Gao")).toBe("SG");
    expect(graphicInitials("émile")).toBe("É");
    expect(graphicInitials("   ")).toBe("?");
    const family = { id: "f", fields: [{ key: "title", label: "Title", kind: "text", default: "" }, { key: "name", label: "Name", kind: "text", default: "" }], fonts: {}, colours: [], defaultDurationSec: 3 } as const;
    expect(graphicPlaceholderSource(family)?.key).toBe("name");
    expect(graphicPlaceholderSource({ ...family, fields: [family.fields[0]] })?.key).toBe("title");
  });
});
