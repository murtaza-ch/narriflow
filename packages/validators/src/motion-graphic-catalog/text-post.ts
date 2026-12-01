import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["post", "tweet", "highlight", "account"];
const PLACEMENT = { centerX: 50, centerY: 50, scale: 1 } as const;

/** An editable authored post with a highlighted excerpt and account attribution. */
export const textPost: MotionGraphicFamilyEntry = {
  family: {
    id: "text-post",
    fields: [
      { key: "name", label: "Name", kind: "text", maxChars: 32, default: "Maya Chen" },
      { key: "handle", label: "Handle", kind: "text", maxChars: 32, default: "@mayamakes" },
      { key: "body", label: "Post", kind: "multiline", maxChars: 220, default: "The best hook makes one clear promise." },
      { key: "highlight", label: "Highlighted phrase", kind: "text", maxChars: 48, default: "one clear promise" },
      { key: "meta", label: "Metadata", kind: "text", maxChars: 32, default: "Today · 12:00" },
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
    defaultDurationSec: 6,
  },
  templates: [
    {
      id: "twitter-post-classic",
      family: "text-post",
      variant: "twitter-post-classic",
      name: "Twitter post",
      category: "social",
      palette: "peach-punch",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "tweet-highlight-classic",
      family: "text-post",
      variant: "tweet-highlight-classic",
      name: "Tweet highlight",
      category: "social",
      palette: "lemon-ink",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "text-tweet-classic",
      family: "text-post",
      variant: "text-tweet-classic",
      name: "Text tweet",
      category: "social",
      palette: "signal-red",
      keywords: KEYWORDS,
      defaults: { colours: { panel: "#FFFFFF", text: "#111111" }, ...PLACEMENT },
    },
    {
      id: "text-post-dark-post-card",
      family: "text-post",
      variant: "text-post-dark-post-card",
      name: "Dark post card",
      category: "social",
      palette: "night-lime",
      keywords: KEYWORDS,
      defaults: { fields: { body: "Make one clear promise, then deliver on it.", highlight: "one clear promise" }, ...PLACEMENT },
    },
  ],
};
