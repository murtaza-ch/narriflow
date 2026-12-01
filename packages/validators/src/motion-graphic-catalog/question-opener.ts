import type { GraphicTemplateSpec, MotionGraphicFamilyEntry } from "../motion-graphic";
import type { MotionGraphicPaletteId } from "../motion-graphic-palettes";

const KEYWORDS = ["question", "interview", "podcast", "host", "asked", "opener", "context"];

const template = (id: string, name: string, palette: MotionGraphicPaletteId): GraphicTemplateSpec => ({
  id,
  family: "question-opener",
  variant: id,
  name,
  category: "titles",
  palette,
  keywords: KEYWORDS,
  defaults: { centerX: 50, centerY: 22, scale: 1 },
});

/** The interviewer's question above a guest at the start of their answer (families-2.md §50). */
export const questionOpener: MotionGraphicFamilyEntry = {
  family: {
    id: "question-opener",
    fields: [
      { key: "eyebrow", label: "Label", kind: "text", maxChars: 20, default: "The question" },
      { key: "question", label: "Question", kind: "multiline", maxChars: 120, default: "What would you do differently if you started today?" },
      { key: "asker", label: "Asked by", kind: "text", maxChars: 32, default: "" },
    ],
    fonts: {
      title: { label: "Title font", default: "Inter Tight" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "panel", label: "Panel", default: "#FFFFFF" },
      { key: "text", label: "Text", default: "#171717" },
      { key: "accent", label: "Accent", default: "#F97316" },
    ],
    defaultDurationSec: 5,
  },
  templates: [
    template("question-opener-q-tab", "Q tab question", "midnight-pool"),
    template("question-opener-host-bubble", "Host bubble", "sunflower"),
    template("question-opener-quote-rail", "Question quote rail", "peach-punch"),
    template("question-opener-asked-card", "Asked card", "plum-electric"),
  ],
};
