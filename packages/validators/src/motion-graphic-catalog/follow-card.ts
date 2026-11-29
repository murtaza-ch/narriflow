import type { MotionGraphicFamilyEntry } from "../motion-graphic";

/** Creator identity with one follow action and its completed state. */
export const followCard: MotionGraphicFamilyEntry = {
  family: {
    id: "follow-card",
    fields: [
      { key: "name", label: "Name", kind: "text", maxChars: 32, default: "Maya Chen" },
      { key: "handle", label: "Handle", kind: "text", maxChars: 32, default: "@mayamakes" },
      { key: "action", label: "Action", kind: "text", maxChars: 20, default: "Follow" },
      { key: "completed", label: "Completed label", kind: "text", maxChars: 20, default: "Following" },
      { key: "avatar", label: "Avatar", kind: "image", default: "", imageShape: "circle" },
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
      id: "follow-card-classic",
      family: "follow-card",
      variant: "follow-card-classic",
      name: "Follow card",
      category: "social",
      keywords: ["follow", "creator", "profile", "account"],
      defaults: { centerX: 50, centerY: 50, scale: 1 },
    },
    {
      id: "follow-card-creator-follow-row",
      family: "follow-card",
      variant: "follow-card-creator-follow-row",
      name: "Creator follow row",
      category: "social",
      keywords: ["follow", "creator", "profile", "account"],
      defaults: { fields: { action: "Follow", completed: "Following", name: "Maya Chen", handle: "@mayamakes" }, centerX: 50, centerY: 50, scale: 1 },
    },
  ],
};
