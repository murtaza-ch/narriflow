import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["chat", "dm", "reply", "conversation"];
const PLACEMENT = { centerX: 50, centerY: 50, scale: 1 } as const;

/** A short customer conversation with sequential message arrivals. */
export const chatPair: MotionGraphicFamilyEntry = {
  family: {
    id: "chat-pair",
    fields: [
      { key: "sender", label: "Sender", kind: "text", maxChars: 32, default: "Alex" },
      { key: "time", label: "Time", kind: "text", maxChars: 12, default: "12:42" },
      { key: "message1", label: "Question", kind: "multiline", maxChars: 90, default: "Is the course worth it?" },
      { key: "message2", label: "Reply", kind: "multiline", maxChars: 90, default: "Try one lesson today." },
      { key: "message3", label: "Follow-up", kind: "multiline", maxChars: 90, default: "Okay, I'm in." },
      { key: "status", label: "Status", kind: "text", maxChars: 20, default: "Delivered" },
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
    {
      id: "chat-classic",
      family: "chat-pair",
      variant: "chat-classic",
      name: "Chat",
      category: "social",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "chat-pair-screenshot-receipt",
      family: "chat-pair",
      variant: "chat-pair-screenshot-receipt",
      name: "Screenshot receipt",
      category: "social",
      keywords: KEYWORDS,
      defaults: {
        fields: { sender: "Alex", time: "12:42", message1: "Can I try it first?", message2: "Yes. Start with one lesson.", message3: "Thanks, I'm in.", status: "Read" },
        ...PLACEMENT,
      },
    },
  ],
};
