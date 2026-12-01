import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["progress", "loading", "goal", "completion"];

/** A completion value drawn as a capsule, cells, chevrons, hatches or dots. */
export const progressTrack: MotionGraphicFamilyEntry = {
  family: {
    id: "progress-track",
    fields: [
      { key: "value", label: "Percent", kind: "number", maxChars: 16, default: "70" },
      { key: "label", label: "Label", kind: "text", maxChars: 40, default: "Goal progress" },
      { key: "status", label: "Status", kind: "text", maxChars: 28, default: "Almost there" },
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
      id: "progress-track-label-inside-the-fill",
      family: "progress-track",
      variant: "progress-track-label-inside-the-fill",
      name: "Label inside the fill",
      category: "data",
      palette: "midnight-pool",
      keywords: KEYWORDS,
      defaults: { centerX: 50, centerY: 50, scale: 1 },
    },
    {
      id: "progress-track-ten-slot-goal",
      family: "progress-track",
      variant: "progress-track-ten-slot-goal",
      name: "Ten-slot goal",
      category: "data",
      palette: "peach-punch",
      keywords: KEYWORDS,
      defaults: { centerX: 50, centerY: 50, scale: 1 },
    },
    {
      id: "progress-track-chevron-momentum",
      family: "progress-track",
      variant: "progress-track-chevron-momentum",
      name: "Chevron momentum",
      category: "data",
      palette: "lilac-pop",
      keywords: KEYWORDS,
      defaults: { centerX: 50, centerY: 50, scale: 1 },
    },
    {
      id: "progress-track-hatched-loading-ticket",
      family: "progress-track",
      variant: "progress-track-hatched-loading-ticket",
      name: "Hatched loading ticket",
      category: "data",
      palette: "night-lime",
      keywords: KEYWORDS,
      defaults: { centerX: 50, centerY: 50, scale: 1 },
    },
    {
      id: "progress-track-percent-above-the-rail",
      family: "progress-track",
      variant: "progress-track-percent-above-the-rail",
      name: "Percent above the rail",
      category: "data",
      palette: "peach-punch",
      keywords: KEYWORDS,
      defaults: { centerX: 50, centerY: 50, scale: 1 },
    },
    {
      id: "progress-track-dot-ladder",
      family: "progress-track",
      variant: "progress-track-dot-ladder",
      name: "Dot ladder",
      category: "data",
      palette: "midnight-pool",
      keywords: KEYWORDS,
      defaults: { centerX: 50, centerY: 50, scale: 1 },
    },
  ],
};
