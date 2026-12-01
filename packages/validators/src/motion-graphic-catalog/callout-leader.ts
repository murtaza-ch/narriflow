import type { MotionGraphicFamilyEntry } from "../motion-graphic";

const KEYWORDS = ["callout", "target", "label", "annotation"];
const PLACEMENT = { centerX: 50, centerY: 50, scale: 1 } as const;

/** A target connected to two short labels by a reusable leader geometry. */
export const calloutLeader: MotionGraphicFamilyEntry = {
  family: {
    id: "callout-leader",
    fields: [
      { key: "label1", label: "First label", kind: "text", maxChars: 32, default: "The hook" },
      { key: "detail1", label: "First detail", kind: "text", maxChars: 56, default: "Make one promise" },
      { key: "label2", label: "Second label", kind: "text", maxChars: 32, default: "The payoff" },
      { key: "detail2", label: "Second detail", kind: "text", maxChars: 56, default: "Deliver it clearly" },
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
      id: "callout-leader-elbow-feature-pointer",
      family: "callout-leader",
      variant: "callout-leader-elbow-feature-pointer",
      name: "Elbow feature pointer",
      category: "callouts",
      palette: "night-lime",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "callout-leader-dual-branch-comparison",
      family: "callout-leader",
      variant: "callout-leader-dual-branch-comparison",
      name: "Dual branch comparison",
      category: "callouts",
      palette: "coral-club",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "callout-leader-square-feature-tile",
      family: "callout-leader",
      variant: "callout-leader-square-feature-tile",
      name: "Square feature tile",
      category: "callouts",
      palette: "lilac-pop",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "callout-leader-corner-annotation",
      family: "callout-leader",
      variant: "callout-leader-corner-annotation",
      name: "Corner annotation",
      category: "callouts",
      palette: "mint-studio",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "callout-leader-zigzag-caveat",
      family: "callout-leader",
      variant: "callout-leader-zigzag-caveat",
      name: "Zigzag caveat",
      category: "callouts",
      palette: "night-lime",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
    {
      id: "callout-leader-scribble-bracket-note",
      family: "callout-leader",
      variant: "callout-leader-scribble-bracket-note",
      name: "Scribble bracket note",
      category: "callouts",
      palette: "lilac-pop",
      keywords: KEYWORDS,
      defaults: { ...PLACEMENT },
    },
  ],
};
