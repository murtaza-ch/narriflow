import type { GraphicTemplateSpec, MotionGraphicFamilyEntry } from "../motion-graphic";
import type { MotionGraphicPaletteId } from "../motion-graphic-palettes";

const KEYWORDS = ["shortcut", "keyboard", "keys", "hotkey", "tutorial", "software"];

const template = (id: string, name: string, palette: MotionGraphicPaletteId): GraphicTemplateSpec => ({
  id,
  family: "key-combo",
  variant: id,
  name,
  category: "callouts",
  palette,
  keywords: KEYWORDS,
  defaults: { centerX: 50, centerY: 72, scale: 1 },
});

/** A keyboard shortcut drawn as keycaps, for software tutorials. */
export const keyCombo: MotionGraphicFamilyEntry = {
  family: {
    id: "key-combo",
    fields: [
      { key: "key1", label: "Key 1", kind: "text", maxChars: 8, default: "Ctrl" },
      { key: "key2", label: "Key 2", kind: "text", maxChars: 8, default: "Shift" },
      { key: "key3", label: "Key 3", kind: "text", maxChars: 8, default: "P" },
      { key: "key4", label: "Key 4", kind: "text", maxChars: 8, default: "" },
      { key: "action", label: "What it does", kind: "text", maxChars: 48, default: "Open the command palette" },
    ],
    fonts: {
      title: { label: "Title font", default: "Inter Tight" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "panel", label: "Keycap", default: "#FFFFFF" },
      { key: "text", label: "Text", default: "#111827" },
      { key: "accent", label: "Accent", default: "#6366F1" },
    ],
    defaultDurationSec: 4,
  },
  templates: [
    template("key-combo-keycap-row", "Keycap row", "mint-studio"),
    template("key-combo-press-sequence", "Press sequence", "plum-electric"),
    template("key-combo-flat-chips", "Flat chips", "peach-punch"),
  ],
};
