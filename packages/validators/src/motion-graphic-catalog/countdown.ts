import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["timer", "countdown", "seconds", "interval"];
const PLACEMENT = { centerX: 50, centerY: 50, scale: 1 } as const;

/** A bounded countdown with a final action and optional work/rest handoff. */
export const countdown: MotionGraphicFamilyEntry = {
  family: {
    id: "countdown",
    fields: [
      { key: "seconds", label: "Seconds", kind: "number", maxChars: 2, default: "4" },
      { key: "restSeconds", label: "Rest seconds", kind: "number", maxChars: 2, default: "1" },
      { key: "label", label: "Label", kind: "text", maxChars: 28, default: "Get ready" },
      { key: "restLabel", label: "Rest label", kind: "text", maxChars: 28, default: "Reset" },
      { key: "completed", label: "End label", kind: "text", maxChars: 20, default: "Go!" },
    ],
    fonts: {
      title: { label: "Title font", default: "Inter Tight" },
      body: { label: "Body font", default: "Space Mono" },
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
      id: "countdown-quiet-ring-timer",
      family: "countdown",
      variant: "countdown-quiet-ring-timer",
      name: "Quiet ring timer",
      category: "data",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "countdown-tick-mark-timer",
      family: "countdown",
      variant: "countdown-tick-mark-timer",
      name: "Tick-mark timer",
      category: "data",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "countdown-minutes-and-seconds",
      family: "countdown",
      variant: "countdown-minutes-and-seconds",
      name: "Minutes and seconds",
      category: "data",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "countdown-fill-down-countdown",
      family: "countdown",
      variant: "countdown-fill-down-countdown",
      name: "Fill-down countdown",
      category: "data",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "countdown-work-and-reset",
      family: "countdown",
      variant: "countdown-work-and-reset",
      name: "Work and reset",
      category: "data",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
  ],
};
