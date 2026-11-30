import type { GraphicTemplateSpec, MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["chapter", "episode", "title", "section"];

const template = (id: string, name: string): GraphicTemplateSpec => ({
  id,
  family: "chapter-title",
  variant: id,
  name,
  category: "titles",
  keywords: KEYWORDS,
  defaults: { centerX: 50, centerY: 50, scale: 1 },
});

/** A chapter or episode number with title and a guest or section footer. */
export const chapterTitle: MotionGraphicFamilyEntry = {
  family: {
    id: "chapter-title",
    fields: [
      { key: "number", label: "Section number", kind: "text", maxChars: 8, default: "03" },
      { key: "title", label: "Title", kind: "multiline", maxChars: 72, default: "Make the first cut" },
      { key: "footer", label: "Guest or section", kind: "text", maxChars: 48, default: "A practical creator guide" },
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
    template("chapter-title-chapter-tabs", "Chapter tabs"),
    template("chapter-title-episode-pass", "Episode pass"),
    template("chapter-title-ribbon-headline", "Ribbon headline"),
    template("chapter-title-lesson-border-title", "Lesson border title"),
    template("chapter-title-folder-chapter", "Folder chapter"),
    template("chapter-title-underline-thesis", "Underline thesis"),
    template("chapter-title-outline-echo-title", "Outline echo title"),
    template("chapter-title-step-slash-divider", "Step slash divider"),
  ],
};
