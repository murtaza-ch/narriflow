import type { GraphicTemplateSpec, MotionGraphicFamilyEntry } from "../motion-graphic";
import type { MotionGraphicPaletteId } from "../motion-graphic-palettes";

const KEYWORDS = ["checklist", "steps", "tasks", "complete"];

const template = (id: string, name: string, palette: MotionGraphicPaletteId, fields?: Readonly<Record<string, string>>): GraphicTemplateSpec => ({
  id,
  family: "checklist",
  variant: id,
  name,
  category: "steps",
  palette,
  keywords: KEYWORDS,
  defaults: { ...(fields ? { fields } : {}), centerX: 50, centerY: 50, scale: 1 },
});

/** Three actions with completion states, active detail and sequential reveals. */
export const checklist: MotionGraphicFamilyEntry = {
  family: {
    id: "checklist",
    fields: [
      { key: "title", label: "Title", kind: "text", maxChars: 40, default: "Before you publish" },
      { key: "item1Label", label: "Item 1", kind: "text", maxChars: 40, default: "Make one promise" },
      { key: "item1Detail", label: "Item detail 1", kind: "text", maxChars: 56, default: "" },
      { key: "item1State", label: "State 1", kind: "text", maxChars: 8, default: "done" },
      { key: "item2Label", label: "Item 2", kind: "text", maxChars: 40, default: "Cut the pause" },
      { key: "item2Detail", label: "Item detail 2", kind: "text", maxChars: 56, default: "" },
      { key: "item2State", label: "State 2", kind: "text", maxChars: 8, default: "done" },
      { key: "item3Label", label: "Item 3", kind: "text", maxChars: 40, default: "Add captions" },
      { key: "item3Detail", label: "Item detail 3", kind: "text", maxChars: 56, default: "" },
      { key: "item3State", label: "State 3", kind: "text", maxChars: 8, default: "pending" },
      { key: "activeItem", label: "Active item", kind: "number", maxChars: 2, default: "3" },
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
    defaultDurationSec: 5,
  },
  templates: [
    template("checklist-tick-the-essentials", "Tick the essentials", "plum-electric"),
    template("checklist-write-the-list", "Write the list", "mint-studio"),
    template("checklist-notes-that-stack", "Notes that stack", "peach-punch"),
    template("checklist-three-numbered-moves", "Three numbered moves", "sunflower"),
    template("checklist-open-the-steps", "Open the steps", "mint-studio"),
    template("checklist-checklist-answer-card", "Checklist answer card", "plum-electric"),
  ],
};
