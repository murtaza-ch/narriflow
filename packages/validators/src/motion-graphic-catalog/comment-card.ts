import type { MotionGraphicFamilyEntry } from "../motion-graphic";

/** A named viewer question with an attached creator reply. */
export const commentCard: MotionGraphicFamilyEntry = {
  family: {
    id: "comment-card",
    fields: [
      { key: "name", label: "Viewer name", kind: "text", maxChars: 32, default: "Alex" },
      { key: "comment", label: "Comment", kind: "multiline", maxChars: 160, default: "How do you find the best moments?" },
      { key: "reply", label: "Reply", kind: "multiline", maxChars: 120, default: "Start with a clear hook." },
      { key: "meta", label: "Context", kind: "text", maxChars: 40, default: "Replying to {name}", placeholder: "Use {name} for the viewer's name" },
      { key: "avatar", label: "Viewer avatar", kind: "image", default: "", imageShape: "circle" },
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
    defaultDurationSec: 4,
  },
  templates: [
    {
      id: "reply-to-comment-classic",
      family: "comment-card",
      variant: "reply-to-comment-classic",
      name: "Reply to comment",
      category: "social",
      palette: "lemon-ink",
      keywords: ["reply", "comment", "question", "viewer"],
      // OpusClip's card is a white bubble with the context line and the comment only; a typed reply still draws.
      defaults: {
        fields: { reply: "", meta: "Reply to {name}'s comment" },
        colours: { panel: "#FFFFFF", text: "#111111" },
        centerX: 50,
        centerY: 50,
        scale: 1,
      },
    },
    {
      id: "instagram-comment-classic",
      family: "comment-card",
      variant: "instagram-comment-classic",
      name: "Instagram comment",
      category: "social",
      palette: "lilac-pop",
      keywords: ["reply", "comment", "question", "viewer"],
      defaults: { fields: { meta: "Replying on Instagram" }, centerX: 50, centerY: 50, scale: 1 },
    },
    {
      id: "comment-card-anchored-reply",
      family: "comment-card",
      variant: "comment-card-anchored-reply",
      name: "Anchored reply",
      category: "social",
      palette: "midnight-pool",
      keywords: ["reply", "comment", "question", "viewer"],
      defaults: {
        fields: { name: "Alex", comment: "How did you make this?", reply: "Start with one useful idea.", meta: "Creator reply" },
        centerX: 50,
        centerY: 50,
        scale: 1,
      },
    },
  ],
};
