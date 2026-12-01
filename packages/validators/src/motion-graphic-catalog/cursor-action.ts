import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["cursor", "click", "tap", "instruction"];
const PLACEMENT = { centerX: 50, centerY: 50, scale: 1 } as const;

/** A pointer demonstrating a click, drag, hover or next action on an editable label. */
export const cursorAction: MotionGraphicFamilyEntry = {
  family: {
    id: "cursor-action",
    fields: [
      { key: "action", label: "Action label", kind: "text", maxChars: 28, default: "Try this" },
      { key: "detail", label: "Instruction", kind: "text", maxChars: 48, default: "Choose your next step" },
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
      id: "cursor-action-click-ripple-pointer",
      family: "cursor-action",
      variant: "cursor-action-click-ripple-pointer",
      name: "Click ripple pointer",
      category: "callouts",
      palette: "midnight-pool",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "cursor-action-drag-to-reveal-handle",
      family: "cursor-action",
      variant: "cursor-action-drag-to-reveal-handle",
      name: "Drag-to-reveal handle",
      category: "callouts",
      palette: "sunflower",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "cursor-action-hand-tap-target",
      family: "cursor-action",
      variant: "cursor-action-hand-tap-target",
      name: "Hand tap target",
      category: "callouts",
      palette: "peach-punch",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "cursor-action-double-click-label",
      family: "cursor-action",
      variant: "cursor-action-double-click-label",
      name: "Double-click label",
      category: "callouts",
      palette: "plum-electric",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "cursor-action-hover-reveal-action",
      family: "cursor-action",
      variant: "cursor-action-hover-reveal-action",
      name: "Hover reveal action",
      category: "callouts",
      palette: "midnight-pool",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "cursor-action-next-step-icon",
      family: "cursor-action",
      variant: "cursor-action-next-step-icon",
      name: "Next-step icon",
      category: "callouts",
      palette: "sunflower",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
  ],
};
