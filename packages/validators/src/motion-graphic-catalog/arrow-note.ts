import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["arrow", "direction", "pointer", "note"];
const PLACEMENT = { centerX: 50, centerY: 50, scale: 1 } as const;

/** A drawn directional path linking an origin label to a destination note. */
export const arrowNote: MotionGraphicFamilyEntry = {
  family: {
    id: "arrow-note",
    fields: [
      { key: "origin", label: "Start label", kind: "text", maxChars: 24, default: "Look here" },
      { key: "destination", label: "Destination label", kind: "text", maxChars: 40, default: "The useful part" },
      { key: "detail", label: "Note", kind: "text", maxChars: 56, default: "Keep this idea" },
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
    {
      id: "arrow-note-loopback-pointer",
      family: "arrow-note",
      variant: "arrow-note-loopback-pointer",
      name: "Loopback pointer",
      category: "callouts",
      palette: "midnight-pool",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "arrow-note-curved-benefit-arrow",
      family: "arrow-note",
      variant: "arrow-note-curved-benefit-arrow",
      name: "Curved benefit arrow",
      category: "callouts",
      palette: "sunflower",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "arrow-note-loose-hook-note",
      family: "arrow-note",
      variant: "arrow-note-loose-hook-note",
      name: "Loose hook note",
      category: "callouts",
      palette: "peach-punch",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "arrow-note-dashed-journey",
      family: "arrow-note",
      variant: "arrow-note-dashed-journey",
      name: "Dashed journey",
      category: "callouts",
      palette: "plum-electric",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "arrow-note-subscribe-arrow-note",
      family: "arrow-note",
      variant: "arrow-note-subscribe-arrow-note",
      name: "Subscribe arrow note",
      category: "callouts",
      palette: "midnight-pool",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
  ],
};
