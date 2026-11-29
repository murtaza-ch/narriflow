import type { MotionGraphicFamilyEntry } from "../motion-graphic";

/** A reply-to-comment card: avatar, name, header line and the comment. */
export const commentReply: MotionGraphicFamilyEntry = {
  family: {
    id: "comment-reply",
    fields: [
      { key: "avatar", label: "Avatar", kind: "image", default: "", imageShape: "circle" },
      { key: "name", label: "Name", kind: "text", maxChars: 40, default: "Shirley Gao" },
      { key: "header", label: "Header", kind: "text", maxChars: 60, default: "Reply to Shirley's comment" },
      { key: "comment", label: "Comment", kind: "multiline", maxChars: 180, default: "Love this! Could you show how you edit these so fast?" },
    ],
    fonts: {
      title: { label: "Title font", default: "Inter" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "background", label: "Card", default: "#FFFFFF" },
      { key: "text", label: "Text", default: "#161823" },
      { key: "muted", label: "Header", default: "#8A8B91" },
    ],
    defaultDurationSec: 5,
  },
  templates: [
    {
      id: "comment-reply-classic",
      family: "comment-reply",
      variant: "classic",
      name: "Reply to comment",
      category: "social",
      keywords: ["comment", "reply", "question", "tiktok", "card"],
      defaults: { centerX: 50, centerY: 30 },
    },
  ],
};
