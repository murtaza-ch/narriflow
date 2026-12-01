import type { GraphicTemplateSpec, MotionGraphicFamilyEntry } from "../motion-graphic";
import type { MotionGraphicPaletteId } from "../motion-graphic-palettes";

const KEYWORDS = ["browser", "phone", "demo", "app"];

const template = (id: string, name: string, palette: MotionGraphicPaletteId): GraphicTemplateSpec => ({
  id,
  family: "device-frame",
  variant: id,
  name,
  category: "promo",
  palette,
  keywords: KEYWORDS,
  defaults: { centerX: 50, centerY: 50, scale: 1 },
});

/** An editable vector browser or phone demo with two content rows and one action. */
export const deviceFrame: MotionGraphicFamilyEntry = {
  family: {
    id: "device-frame",
    fields: [
      { key: "title", label: "App or feature", kind: "text", maxChars: 32, default: "Creator workspace" },
      { key: "address", label: "Address", kind: "text", maxChars: 40, default: "narriflow.com" },
      { key: "row1", label: "First row", kind: "text", maxChars: 40, default: "Find the best moment" },
      { key: "row2", label: "Second row", kind: "text", maxChars: 40, default: "Make the message clear" },
      { key: "action", label: "Action", kind: "text", maxChars: 24, default: "Create a clip" },
    ],
    fonts: {
      title: { label: "Title font", default: "Inter Tight" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "panel", label: "Panel", default: "#FFFFFF" },
      { key: "text", label: "Text", default: "#171717" },
      { key: "accent", label: "Accent", default: "#3B82F6" },
    ],
    defaultDurationSec: 4,
  },
  templates: [
    template("device-frame-tiny-browser-demo", "Tiny browser demo", "mint-studio"),
  ],
};
