import type { MotionGraphicFamilyEntry } from "../motion-graphic";

/** An authored post with an avatar and a separate landscape photo. */
export const imagePost: MotionGraphicFamilyEntry = {
  family: {
    id: "image-post",
    fields: [
      { key: "name", label: "Name", kind: "text", maxChars: 32, default: "Maya Chen" },
      { key: "handle", label: "Handle", kind: "text", maxChars: 32, default: "@mayamakes" },
      { key: "body", label: "Post", kind: "multiline", maxChars: 150, default: "One idea. A week of useful content." },
      { key: "meta", label: "Metadata", kind: "text", maxChars: 32, default: "Today · 12:00" },
      { key: "avatar", label: "Avatar", kind: "image", default: "", imageShape: "circle" },
      { key: "photo", label: "Post photo", kind: "image", default: "", imageShape: "landscape" },
    ],
    fonts: {
      title: { label: "Title font", default: "Inter Tight" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "panel", label: "Panel", default: "#171717" },
      { key: "text", label: "Text", default: "#FFFFFF" },
      { key: "accent", label: "Accent", default: "#3B82F6" },
    ],
    defaultDurationSec: 6,
  },
  templates: [
    {
      id: "tweet-card-photo",
      family: "image-post",
      variant: "tweet-card-photo",
      name: "Tweet card",
      category: "social",
      palette: "paper-noir",
      keywords: ["tweet", "post", "photo", "account"],
      defaults: { colours: { panel: "#FFFFFF", text: "#111111" }, centerX: 50, centerY: 50, scale: 1 },
    },
  ],
};
