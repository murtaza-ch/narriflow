import type { GraphicTemplateSpec, MotionGraphicFamilyEntry } from "../motion-graphic";
import type { MotionGraphicPaletteId } from "../motion-graphic-palettes";

const KEYWORDS = ["menu", "settings", "path", "breadcrumb", "navigation", "tutorial"];

const template = (id: string, name: string, palette: MotionGraphicPaletteId): GraphicTemplateSpec => ({
  id,
  family: "menu-path",
  variant: id,
  name,
  category: "callouts",
  palette,
  keywords: KEYWORDS,
  defaults: { centerX: 50, centerY: 30, scale: 1 },
});

/** The menu route to a setting, revealed in order. */
export const menuPath: MotionGraphicFamilyEntry = {
  family: {
    id: "menu-path",
    fields: [
      { key: "item1", label: "Step 1", kind: "text", maxChars: 20, default: "Settings" },
      { key: "item2", label: "Step 2", kind: "text", maxChars: 20, default: "Privacy" },
      { key: "item3", label: "Step 3", kind: "text", maxChars: 20, default: "Downloads" },
      { key: "item4", label: "Step 4", kind: "text", maxChars: 20, default: "" },
      { key: "hint", label: "Hint", kind: "text", maxChars: 40, default: "" },
    ],
    fonts: {
      title: { label: "Title font", default: "Inter Tight" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "panel", label: "Panel", default: "#FFFFFF" },
      { key: "text", label: "Text", default: "#111827" },
      { key: "accent", label: "Accent", default: "#0EA5E9" },
    ],
    defaultDurationSec: 5,
  },
  templates: [
    template("menu-path-breadcrumb", "Breadcrumb", "midnight-pool"),
    template("menu-path-cascade", "Menu cascade", "lilac-pop"),
    template("menu-path-numbered", "Numbered path", "peach-punch"),
  ],
};
