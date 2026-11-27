import { describe, expect, test } from "bun:test";
import { CAPTION_PRESETS } from "@narriflow/validators";
import { filterLooks, lookCategoriesWithLooks, LOOK_CATEGORIES } from "./look-filter";

const ids = (looks: { id: string }[]) => looks.map((look) => look.id);

describe("look gallery filter", () => {
  test("every look under All, in catalog order", () => {
    expect(ids(filterLooks(CAPTION_PRESETS, { category: "all", query: "" }))).toEqual(ids(CAPTION_PRESETS));
  });

  test("the chips are the catalog's own categories", () => {
    expect(LOOK_CATEGORIES).toEqual(["all", "Dynamic", "Motion", "Bold", "Clean", "Expressive", "Effects"]);
  });

  test("a category chip narrows to its looks", () => {
    const bold = filterLooks(CAPTION_PRESETS, { category: "Bold", query: "" });
    expect(bold.length).toBeGreaterThan(0);
    expect(bold.every((look) => look.group === "Bold")).toBe(true);
    expect(ids(bold)).toContain("bold-pop");
  });

  test("search matches name, id or category, every word, any case", () => {
    expect(ids(filterLooks(CAPTION_PRESETS, { category: "all", query: "  BOLD pop " }))).toEqual(["bold-pop"]);
    expect(ids(filterLooks(CAPTION_PRESETS, { category: "all", query: "dynamic" }))).toEqual(ids(CAPTION_PRESETS.filter((look) => look.group === "Dynamic")));
    expect(filterLooks(CAPTION_PRESETS, { category: "all", query: "no such look" })).toEqual([]);
  });

  test("search works inside a category", () => {
    expect(filterLooks(CAPTION_PRESETS, { category: "Clean", query: "bold pop" })).toEqual([]);
    expect(ids(filterLooks(CAPTION_PRESETS, { category: "Bold", query: "pop" }))).toEqual(["bold-pop"]);
  });

  test("a caller's filter hides looks, and a chip with nothing left is not offered", () => {
    const noDynamic = (look: (typeof CAPTION_PRESETS)[number]) => look.group !== "Dynamic";
    expect(filterLooks(CAPTION_PRESETS, { category: "Dynamic", query: "", filter: noDynamic })).toEqual([]);
    expect(lookCategoriesWithLooks(CAPTION_PRESETS, noDynamic)).not.toContain("Dynamic");
    expect(lookCategoriesWithLooks(CAPTION_PRESETS)).toEqual([...LOOK_CATEGORIES]);
  });
});
