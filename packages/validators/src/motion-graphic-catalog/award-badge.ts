import type { GraphicTemplateSpec, MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["badge", "award", "availability", "announcement"];

const template = (id: string, name: string, fields?: Readonly<Record<string, string>>): GraphicTemplateSpec => ({
  id,
  family: "award-badge",
  variant: id,
  name,
  category: "promo",
  keywords: KEYWORDS,
  defaults: { ...(fields ? { fields } : {}), centerX: 50, centerY: 68, scale: 1 },
});

/** A creator-authored badge, announcement or availability ticket. Verification and certification are editable claims. */
export const awardBadge: MotionGraphicFamilyEntry = {
  family: {
    id: "award-badge",
    fields: [
      { key: "title", label: "Badge label", kind: "text", maxChars: 24, default: "Best pick" },
      { key: "detail", label: "Context", kind: "multiline", maxChars: 100, default: "Chosen by our community" },
      { key: "tag", label: "Extra label", kind: "text", maxChars: 16, default: "2026" },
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
    template("award-badge-verified-ribbon", "Verified ribbon"),
    template("award-badge-award-burst", "Award burst"),
    template("award-badge-open-for-bookings-sign", "Open-for-bookings sign", { title: "Bookings open", detail: "Creator sessions", tag: "December" }),
    template("award-badge-mini-feature-toggle", "Mini feature toggle"),
    template("award-badge-limited-seats-ticket", "Limited seats ticket", { title: "Limited seats", detail: "Creator workshop", tag: "12 left" }),
    template("award-badge-fold-corner-play-label", "Fold corner play label", { title: "Watch next", detail: "The next useful lesson", tag: "Part 2" }),
    template("award-badge-certified-note", "Certified note", { title: "Course complete", detail: "Clarity\nPractice\nConsistency", tag: "2026" }),
  ],
};
