import type { GraphicTemplateSpec, MotionGraphicFamilyEntry } from "../motion-graphic";
import type { MotionGraphicPaletteId } from "../motion-graphic-palettes";

const KEYWORDS = ["recipe", "ingredients", "cooking", "food", "amounts", "list"];

const template = (id: string, name: string, palette: MotionGraphicPaletteId): GraphicTemplateSpec => ({
  id,
  family: "ingredient-measure",
  variant: id,
  name,
  category: "steps",
  palette,
  keywords: KEYWORDS,
  defaults: { centerX: 72, centerY: 40, scale: 1 },
});

/** Ingredients with their quantities, for recipe clips. */
export const ingredientMeasure: MotionGraphicFamilyEntry = {
  family: {
    id: "ingredient-measure",
    fields: [
      { key: "title", label: "Title", kind: "text", maxChars: 24, default: "You'll need" },
      { key: "item1", label: "Ingredient 1", kind: "text", maxChars: 24, default: "Flour" },
      { key: "qty1", label: "Amount 1", kind: "text", maxChars: 12, default: "200 g" },
      { key: "item2", label: "Ingredient 2", kind: "text", maxChars: 24, default: "Butter" },
      { key: "qty2", label: "Amount 2", kind: "text", maxChars: 12, default: "100 g" },
      { key: "item3", label: "Ingredient 3", kind: "text", maxChars: 24, default: "Sugar" },
      { key: "qty3", label: "Amount 3", kind: "text", maxChars: 12, default: "2 tbsp" },
      { key: "item4", label: "Ingredient 4", kind: "text", maxChars: 24, default: "" },
      { key: "qty4", label: "Amount 4", kind: "text", maxChars: 12, default: "" },
    ],
    fonts: {
      title: { label: "Title font", default: "Inter Tight" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "panel", label: "Panel", default: "#FFF7ED" },
      { key: "text", label: "Text", default: "#1C1917" },
      { key: "accent", label: "Accent", default: "#EA580C" },
    ],
    defaultDurationSec: 5,
  },
  templates: [
    template("ingredient-measure-recipe-card", "Recipe card", "lilac-pop"),
    template("ingredient-measure-amount-pills", "Amount pills", "night-lime"),
    template("ingredient-measure-checklist", "Ingredient checklist", "coral-club"),
  ],
};
