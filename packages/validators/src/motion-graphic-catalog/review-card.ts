import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const PLACEMENT = { centerX: 50, centerY: 50, scale: 1 } as const;
const KEYWORDS = ["review", "testimonial", "stars", "customer"];

/** A single attributed review with stars, role and a short quote. */
export const reviewCard: MotionGraphicFamilyEntry = {
  family: {
    id: "review-card",
    fields: [
      { key: "name", label: "Name", kind: "text", maxChars: 32, default: "Jordan Lee" },
      { key: "role", label: "Role", kind: "text", maxChars: 40, default: "Course creator" },
      { key: "quote", label: "Review", kind: "multiline", maxChars: 180, default: "I found the best moment in minutes." },
      { key: "rating", label: "Rating", kind: "number", maxChars: 5, default: "5", outOf: 5 },
      { key: "avatar", label: "Reviewer avatar", kind: "image", default: "", imageShape: "circle" },
    ],
    fonts: {
      title: { label: "Title font", default: "DM Serif Display" },
      body: { label: "Body font", default: "Inter" },
    },
    colours: [
      { key: "panel", label: "Panel", default: "#FFFFFF" },
      { key: "text", label: "Text", default: "#171717" },
      { key: "accent", label: "Accent", default: "#3B82F6" },
    ],
    defaultDurationSec: 6,
  },
  templates: [
    {
      id: "testimonial-card-classic",
      family: "review-card",
      variant: "testimonial-card-classic",
      name: "Testimonial card",
      category: "proof",
      palette: "paper-noir",
      keywords: KEYWORDS,
      defaults: { colours: { panel: "#FFFFFF", text: "#111111" }, ...PLACEMENT },
    },
    {
      id: "google-review-classic",
      family: "review-card",
      variant: "google-review-classic",
      name: "Google review",
      category: "proof",
      palette: "peach-punch",
      keywords: KEYWORDS,
      defaults: { colours: { panel: "#FFFFFF", text: "#111111" }, ...PLACEMENT },
    },
    {
      id: "testimonial-quote-classic",
      family: "review-card",
      variant: "testimonial-quote-classic",
      name: "Testimonial quote",
      category: "proof",
      palette: "mint-studio",
      keywords: KEYWORDS,
      defaults: { colours: { panel: "#FFFFFF", text: "#111111", accent: "#00644C" }, ...PLACEMENT },
    },
    {
      id: "glass-testimonial-classic",
      family: "review-card",
      variant: "glass-testimonial-classic",
      name: "Glass testimonial",
      category: "proof",
      palette: "chalk",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "review-card-circle-speech-review",
      family: "review-card",
      variant: "review-card-circle-speech-review",
      name: "Circle speech review",
      category: "proof",
      palette: "midnight-pool",
      keywords: KEYWORDS,
      defaults: { fields: { quote: "The advice was clear enough to use today.", role: "Creator", rating: "5" }, ...PLACEMENT },
    },
  ],
};
