import type { MotionGraphicFamilyEntry } from "../motion-graphic";
import type { MotionGraphicPaletteId } from "../motion-graphic-palettes";

const KEYWORDS = ["chat", "messages", "reply", "dialogue"];
const PLACEMENT = { centerX: 50, centerY: 50, scale: 1 } as const;

const row = (id: string, name: string, palette: MotionGraphicPaletteId) => ({
  id,
  family: "message-sequence",
  variant: id,
  name,
  category: "social" as const,
  palette,
  keywords: KEYWORDS,
  defaults: { ...PLACEMENT },
});

/** Four-message exchanges with optional attachment and voice-message treatments. */
export const messageSequence: MotionGraphicFamilyEntry = {
  family: {
    id: "message-sequence",
    fields: [
      { key: "title", label: "Conversation", kind: "text", maxChars: 32, default: "A useful exchange" },
      { key: "message1Text", label: "Message 1", kind: "multiline", maxChars: 80, default: "Where do I start?" },
      { key: "message2Text", label: "Message 2", kind: "multiline", maxChars: 80, default: "Choose one useful idea." },
      { key: "message3Text", label: "Message 3", kind: "multiline", maxChars: 80, default: "Then make a short clip." },
      { key: "message4Text", label: "Message 4", kind: "multiline", maxChars: 80, default: "Got it. Thanks!" },
      { key: "attachment", label: "Attachment title", kind: "text", maxChars: 32, default: "Quick-start guide" },
      { key: "duration", label: "Voice duration", kind: "text", maxChars: 8, default: "0:08" },
      { key: "status", label: "Status", kind: "text", maxChars: 16, default: "Read" },
    ],
    fonts: {
      title: { label: "Title font", default: "Inter Tight" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "panel", label: "Panel", default: "#FFFFFF" },
      { key: "text", label: "Text", default: "#171717" },
      { key: "accent", label: "Accent", default: "#3B82F6" },
      { key: "secondary", label: "Comparison", default: "#F59E0B" },
    ],
    defaultDurationSec: 5,
  },
  templates: [
    row("message-sequence-message-ladder", "Message ladder", "paper-noir"),
    row("message-sequence-voice-reply-capsule", "Voice reply capsule", "night-lime"),
    row("message-sequence-prompt-and-answer-pair", "Prompt and answer pair", "peach-punch"),
    row("message-sequence-document-message", "Document message", "lilac-pop"),
    row("message-sequence-typing-to-answer", "Typing to answer", "paper-noir"),
    row("message-sequence-forwarded-excerpt", "Forwarded excerpt", "night-lime"),
    row("message-sequence-question-then-answer", "Question then answer", "peach-punch"),
  ],
};
